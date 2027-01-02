import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import {
	buildLenderPortfolioSummary,
	resolveLenderBySlugOrName,
	type PlutoLotMeta
} from '$lib/realEstateGraph';
import type { RawAcrisLegalRow, RawAcrisMasterRow } from '$lib/landlordPortfolio';
import type { AcrisPartyRow } from '$lib/acrisParties';
import type { LenderPortfolioResponse } from '$lib/types';
import { buildingHref } from '$lib/urls';
import type { RequestHandler } from './$types';

const lenderCache = new PersistentCache<LenderPortfolioResponse>(
	'lender-v2',
	1000 * 60 * 60 * 24, // 24h fresh
	600,
	1000 * 60 * 60 * 24 * 7 // 7d SWR
);

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

function escSoql(s: string): string {
	return s.replace(/'/g, "''");
}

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
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 8000): Promise<T[]> {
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

interface PlutoRaw {
	bbl?: string;
	address?: string;
	bldgclass?: string;
	bldgarea?: string;
	unitsres?: string;
	unitstotal?: string;
	officearea?: string;
	retailarea?: string;
	latitude?: string;
	longitude?: string;
}

async function fetchFreshLenderPortfolio(slugOrName: string): Promise<LenderPortfolioResponse> {
	const resolved = resolveLenderBySlugOrName(slugOrName);
	if (!resolved) {
		throw error(400, 'Invalid lender identifier');
	}

	// 1. Query ACRIS Parties (636b-3b5g) across each prefix in parallel so dedicated CRE arms
	// (e.g. CITI REAL ESTATE FUNDING) aren't drowned out by retail home mortgages.
	const partyBatches = await Promise.all(
		resolved.acrisPrefixes.slice(0, 3).map((p) =>
			fetchJsonSafe<AcrisPartyRow>(
				'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
					new URLSearchParams({
						$select: 'document_id,party_type,name',
						$where: `party_type='2' AND starts_with(upper(name),'${escSoql(p)}') AND document_id >= '2022' AND document_id < '3'`,
						$order: 'document_id DESC',
						$limit: '180'
					}).toString(),
				9000
			)
		)
	);
	const partyHits = partyBatches.flat();

	const uniqueDocIds = [
		...new Set(
			partyHits
				.map((r) => (r.document_id || '').trim())
				.filter((id) => id.length >= 10 && !id.startsWith('FT_'))
		)
	].slice(0, 260);

	if (uniqueDocIds.length === 0) {
		return buildLenderPortfolioSummary({
			slug: resolved.slug,
			name: resolved.name,
			matchedPatterns: resolved.acrisPrefixes,
			masters: [],
			legals: [],
			parties: [],
			plutoByBbl: new Map(),
			buildBuildingHref: (bbl, address) => buildingHref(bbl, { address })
		});
	}

	// 2. Fetch ACRIS Master (filtered to MTGE/CEMA/AGMT) first so we can prioritize >= $1M commercial/multifamily loans
	const docChunks = chunkArray(uniqueDocIds, 45);
	const masterBatches = await Promise.all(
		docChunks.map((chunk) => {
			const inIds = chunk.map((id) => `'${escSoql(id)}'`).join(',');
			return fetchJsonSafe<RawAcrisMasterRow>(
				'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
					new URLSearchParams({
						$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
						$where: `document_id in (${inIds}) AND doc_type in ('MTGE','CEMA','AGMT')`,
						$limit: '120'
					}).toString(),
				8500
			);
		})
	);

	const allMasters = masterBatches.flat();
	const commercialMasters = allMasters.filter((m) => Number(m.document_amt || 0) >= 1_000_000);
	const masters = (commercialMasters.length >= 5 ? commercialMasters : allMasters).slice(0, 120);
	const masterIds = [...new Set(masters.map((m) => (m.document_id || '').trim()).filter(Boolean))];
	const masterChunks = chunkArray(masterIds, 45);

	const [legalBatches, borrowerBatches] = await Promise.all([
		Promise.all(
			masterChunks.map((chunk) => {
				const inIds = chunk.map((id) => `'${escSoql(id)}'`).join(',');
				return fetchJsonSafe<RawAcrisLegalRow>(
					'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
						new URLSearchParams({
							$select: 'document_id,borough,block,lot',
							$where: `document_id in (${inIds})`,
							$limit: '250'
						}).toString(),
					8500
				);
			})
		),
		Promise.all(
			masterChunks.map((chunk) => {
				const inIds = chunk.map((id) => `'${escSoql(id)}'`).join(',');
				return fetchJsonSafe<AcrisPartyRow>(
					'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
						new URLSearchParams({
							$select: 'document_id,party_type,name',
							$where: `document_id in (${inIds}) AND party_type='1'`,
							$limit: '200'
						}).toString(),
					8500
				);
			})
		)
	]);

	const masterIdSet = new Set(masterIds);
	const legals = legalBatches.flat().filter((l) => masterIdSet.has((l.document_id || '').trim()));
	const borrowers = borrowerBatches.flat().filter((p) => masterIdSet.has((p.document_id || '').trim()));

	// 3. Enrich unique BBLs with MapPLUTO metadata (address, asset class, sqft, units, coords)
	const bblSet = new Set<string>();
	for (const l of legals) {
		const b = (l.borough || '').trim();
		const blk = parseInt((l.block || '').trim(), 10);
		const lt = parseInt((l.lot || '').trim(), 10);
		if (/^[1-5]$/.test(b) && Number.isFinite(blk) && Number.isFinite(lt) && blk > 0 && lt > 0) {
			bblSet.add(`${b}${String(blk).padStart(5, '0')}${String(lt).padStart(4, '0')}`);
		}
	}

	const plutoByBbl = new Map<string, PlutoLotMeta>();
	const bblChunks = chunkArray([...bblSet].slice(0, 90), 45);
	const plutoBatches = await Promise.all(
		bblChunks.map((chunk) => {
			const inBbls = chunk.map((b) => `'${b}'`).join(',');
			return fetchJsonSafe<PlutoRaw>(
				'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
					new URLSearchParams({
						$select: 'bbl,address,bldgclass,bldgarea,unitsres,unitstotal,officearea,retailarea,latitude,longitude',
						$where: `bbl in (${inBbls})`,
						$limit: '60'
					}).toString(),
				7000
			);
		})
	);

	for (const r of plutoBatches.flat()) {
		const bbl = (r.bbl || '').split('.')[0].trim();
		if (!bbl || plutoByBbl.has(bbl)) continue;
		const res = r.unitsres ? parseInt(r.unitsres, 10) : null;
		const tot = r.unitstotal ? parseInt(r.unitstotal, 10) : null;
		const comm = res != null && tot != null && tot >= res ? tot - res : null;
		plutoByBbl.set(bbl, {
			bbl,
			address: titleCaseAddr(r.address || '') || `BBL ${bbl}`,
			borough: BORO_NAMES[bbl[0]] || 'NYC',
			bldgClass: r.bldgclass?.trim() || null,
			bldgArea: r.bldgarea ? Math.round(Number(r.bldgarea)) || null : null,
			residentialUnits: res != null && Number.isFinite(res) ? res : null,
			commercialUnits: comm,
			officeArea: r.officearea ? Math.round(Number(r.officearea)) || null : null,
			retailArea: r.retailarea ? Math.round(Number(r.retailarea)) || null : null,
			lat: r.latitude ? Number(r.latitude) || null : null,
			lng: r.longitude ? Number(r.longitude) || null : null
		});
	}

	return buildLenderPortfolioSummary({
		slug: resolved.slug,
		name: resolved.name,
		matchedPatterns: resolved.acrisPrefixes,
		masters,
		legals,
		parties: [...borrowers, ...partyHits],
		plutoByBbl,
		buildBuildingHref: (bbl, address) => buildingHref(bbl, { address })
	});
}

export const GET: RequestHandler = async ({ url }) => {
	const slugOrName = (url.searchParams.get('slug') || url.searchParams.get('name') || '').trim();
	if (!slugOrName || slugOrName.length < 2) {
		throw error(400, 'Missing lender slug or name');
	}

	const resolved = resolveLenderBySlugOrName(slugOrName);
	if (!resolved) {
		throw error(400, 'Invalid lender identifier');
	}

	const cached = lenderCache.getWithStatus(resolved.slug);
	if (cached) {
		if (cached.stale) {
			lenderCache.revalidate(resolved.slug, () => fetchFreshLenderPortfolio(resolved.slug));
		}
		return json(cached.data, {
			headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=43200' }
		});
	}

	const data = await fetchFreshLenderPortfolio(resolved.slug);
	lenderCache.set(resolved.slug, data);

	return json(data, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=43200' }
	});
};
