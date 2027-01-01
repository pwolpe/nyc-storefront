import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { getBblLocationMap } from '$lib/server/pulseIndex';
import { socrataHeaders } from '$lib/server/socrata';
import {
	rollupLandlordAcris,
	type RawAcrisLegalRow,
	type RawAcrisMasterRow
} from '$lib/landlordPortfolio';
import type { AcrisPartyRow } from '$lib/acrisParties';
import type { LandlordAcrisResponse } from '$lib/types';
import type { RequestHandler } from './$types';

const landlordAcrisCache = new PersistentCache<LandlordAcrisResponse>(
	'landlord-acris-v1',
	1000 * 60 * 60 * 24 * 7, // 7 days fresh
	1200,
	1000 * 60 * 60 * 24 * 30 // 30 days SWR
);

const WANTED_DOC_TYPES = [
	'DEED',
	'DEEDO',
	'DEEDP',
	'MTGE',
	'AGMT',
	'CEMA',
	'AL&R',
	'MLEA',
	'LEAS',
	'LPNS'
];

function titleCaseAddr(s: string): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

function chunkArray<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		out.push(items.slice(i, i + size));
	}
	return out;
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 8500): Promise<T[]> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const res = await globalThis.fetch(url, {
			signal: controller.signal,
			headers: socrataHeaders(url)
		});
		clearTimeout(timer);
		if (!res.ok) return [];
		const data = await res.json();
		return Array.isArray(data) ? data : [];
	} catch {
		return [];
	}
}

async function fetchFreshPortfolioAcris(bbls: string[]): Promise<LandlordAcrisResponse> {
	const locMap = getBblLocationMap();
	const addressByBbl: Record<string, string> = {};
	const missingAddrBbls: string[] = [];

	for (const b of bbls) {
		const loc = locMap.get(b);
		if (loc?.address) {
			addressByBbl[b] = titleCaseAddr(loc.address);
		} else {
			missingAddrBbls.push(b);
		}
	}

	// 1. Query ACRIS Legals (8h5j-fqxa) in parallel chunks + fill any missing addresses from MapPLUTO
	const bblChunks = chunkArray(bbls, 14);
	const legalsPromises = bblChunks.map((chunk) => {
		const clauses = chunk
			.map((b) => `(borough='${b[0]}' AND block='${parseInt(b.slice(1, 6), 10)}' AND lot='${parseInt(b.slice(6, 10), 10)}')`)
			.join(' OR ');
		const url =
			'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
			new URLSearchParams({
				$select: 'document_id,borough,block,lot',
				$where: `(${clauses}) AND document_id >= '2016' AND document_id < '3'`,
				$order: 'document_id DESC',
				$limit: '150'
			}).toString();
		return fetchJsonSafe<RawAcrisLegalRow>(url, 9000);
	});

	const missingPlutoPromise =
		missingAddrBbls.length > 0
			? fetchJsonSafe<{ bbl?: string; address?: string }>(
					'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
						new URLSearchParams({
							$select: 'bbl,address',
							$where: `bbl in (${missingAddrBbls.map((b) => `'${b}'`).join(',')})`,
							$limit: '60'
						}).toString(),
					5500
				)
			: Promise.resolve([]);

	const [legalBatches, plutoAddrRows] = await Promise.all([
		Promise.all(legalsPromises),
		missingPlutoPromise
	]);

	for (const r of plutoAddrRows) {
		const bbl = (r.bbl || '').split('.')[0].trim();
		if (bbl && r.address && !addressByBbl[bbl]) {
			addressByBbl[bbl] = titleCaseAddr(r.address);
		}
	}

	const legals = legalBatches.flat();
	const uniqueDocIds = [
		...new Set(
			legals
				.map((r) => (r.document_id || '').trim())
				.filter((id) => id.length >= 10 && !id.startsWith('FT_'))
		)
	]
		.sort((a, b) => b.localeCompare(a))
		.slice(0, 120);

	if (uniqueDocIds.length === 0) {
		return {
			bblCount: bbls.length,
			deals: [],
			lenders: [],
			recent24m: {
				months: 24,
				acquisitionsCount: 0,
				acquisitionsVolume: 0,
				financingsCount: 0,
				financingsVolume: 0,
				foreclosuresCount: 0,
				leasesCount: 0
			},
			latestFilingDate: null
		};
	}

	// 2. Query ACRIS Master (bnx9-e6tj) in parallel chunks for relevant commercial/financing doc types
	const wantedIn = WANTED_DOC_TYPES.map((t) => `'${t}'`).join(',');
	const masterChunks = chunkArray(uniqueDocIds, 45);
	const masterBatches = await Promise.all(
		masterChunks.map((chunk) => {
			const inIds = chunk.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
			const url =
				'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: `document_id in (${inIds}) AND doc_type in (${wantedIn})`,
					$order: 'recorded_datetime DESC',
					$limit: '100'
				}).toString();
			return fetchJsonSafe<RawAcrisMasterRow>(url, 7000);
		})
	);
	const masters = masterBatches.flat();

	// Only fetch Parties (636b-3b5g) for kept documents that will survive amount filtering
	const keptDocIds = [
		...new Set(
			masters
				.filter((m) => {
					const dt = (m.doc_type || '').trim().toUpperCase();
					const amt = parseFloat(String(m.document_amt || '0'));
					if (dt === 'LPNS' || dt === 'MLEA' || dt === 'LEAS') return true;
					if (dt === 'DEED' || dt === 'DEEDO' || dt === 'DEEDP') return Number.isFinite(amt) && amt >= 10_000;
					return Number.isFinite(amt) && amt >= 50_000;
				})
				.map((m) => (m.document_id || '').trim())
				.filter(Boolean)
		)
	].slice(0, 90);

	let parties: AcrisPartyRow[] = [];
	if (keptDocIds.length > 0) {
		const partyChunks = chunkArray(keptDocIds, 40);
		const partyBatches = await Promise.all(
			partyChunks.map((chunk) => {
				const inIds = chunk.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
				const url =
					'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
					new URLSearchParams({
						$select: 'document_id,party_type,name',
						$where: `document_id in (${inIds})`,
						$limit: '300'
					}).toString();
				return fetchJsonSafe<AcrisPartyRow>(url, 6000);
			})
		);
		parties = partyBatches.flat();
	}

	return rollupLandlordAcris({
		bblCount: bbls.length,
		legals,
		masters,
		parties,
		addressByBbl
	});
}

export const GET: RequestHandler = async ({ url }) => {
	const rawList = (url.searchParams.get('bbls') || '')
		.split(',')
		.map((s) => s.split('.')[0].replace(/\D/g, '').trim())
		.filter((b) => /^[1-5]\d{9}$/.test(b));

	const bbls = [...new Set(rawList)].sort().slice(0, 35);
	if (bbls.length === 0) {
		throw error(400, 'At least one valid 10-digit NYC BBL is required');
	}

	const cacheKey = bbls.join(',');
	const cached = landlordAcrisCache.getWithStatus(cacheKey);
	if (cached) {
		if (cached.stale) {
			landlordAcrisCache.revalidate(cacheKey, () => fetchFreshPortfolioAcris(bbls));
		}
		return json(cached.data, {
			headers: {
				'Cache-Control': dev
					? 'no-store'
					: 'public, max-age=3600, s-maxage=43200, stale-while-revalidate=604800'
			}
		});
	}

	const result = await fetchFreshPortfolioAcris(bbls);
	if (result.deals.length > 0 || bbls.length > 0) {
		landlordAcrisCache.set(cacheKey, result);
	}

	return json(result, {
		headers: {
			'Cache-Control': dev
				? 'no-store'
				: 'public, max-age=3600, s-maxage=43200, stale-while-revalidate=604800'
		}
	});
};
