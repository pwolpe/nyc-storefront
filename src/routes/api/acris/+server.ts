import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { findLocationByAddressOrCoord } from '$lib/server/pulseIndex';
import { expandCondoRelatedBbls, resolveCondoBillingBblLive } from '$lib/server/condoUnitsIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { summarizeAcrisParties, type AcrisPartyRow } from '$lib/acrisParties';
import type { RequestHandler } from './$types';
import type { BuildingAcrisItem } from '$lib/types';

export interface BuildingAcrisResponse {
	bbl: string;
	items: BuildingAcrisItem[];
	lastSale: { date: string; amount: number; buyer?: string | null; seller?: string | null } | null;
	lastDeed: {
		date: string;
		amount: number | null;
		isLegacy?: boolean;
		buyer?: string | null;
		seller?: string | null;
	} | null;
	latestMortgage: { date: string; amount: number; label: string; lender?: string | null } | null;
}

const ACRIS_DOC_META: Record<string, { label: string; kind: BuildingAcrisItem['kind'] }> = {
	DEED: { label: 'Property sale (Deed)', kind: 'sale' },
	DEEDO: { label: 'Property sale (Deed)', kind: 'sale' },
	DEEDP: { label: 'Property transfer (Deed)', kind: 'sale' },
	MTGE: { label: 'Mortgage', kind: 'mortgage' },
	AGMT: { label: 'Mortgage / financing agreement', kind: 'mortgage' },
	CEMA: { label: 'Refinance / mortgage consolidation', kind: 'mortgage' },
	MLEA: { label: 'Recorded commercial lease', kind: 'lease' },
	LEAS: { label: 'Recorded commercial lease', kind: 'lease' },
	'AL&R': { label: 'Assignment of leases & rents', kind: 'lease' },
	AIRR: { label: 'Air rights transfer', kind: 'zoning' },
	ZLA: { label: 'Zoning lot assemblage / merger', kind: 'zoning' },
	LDMK: { label: 'Landmark designation notice', kind: 'zoning' },
	LPNS: { label: 'Foreclosure notice (Lis Pendens)', kind: 'other' }
};

const acrisCache = new PersistentCache<BuildingAcrisResponse>(
	'acris-v4',
	1000 * 60 * 60 * 24 * 7, // 7 days fresh
	2500,
	1000 * 60 * 60 * 24 * 60 // 60 days SWR
);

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

async function fetchFreshAcris(
	rawBbl: string,
	aliasBbls: string[],
	address: string,
	lat: number | null,
	lng: number | null
): Promise<BuildingAcrisResponse> {
	const boroCode = rawBbl[0];
	const blockNum = parseInt(rawBbl.slice(1, 6), 10);
	const lotNum = parseInt(rawBbl.slice(6, 10), 10);

	const bblSet = new Set<string>([rawBbl, ...aliasBbls, ...expandCondoRelatedBbls(rawBbl)]);
	if (lotNum >= 1001 && lotNum < 7500) {
		const liveParent = await resolveCondoBillingBblLive(rawBbl);
		if (liveParent) {
			bblSet.add(liveParent);
			for (const rel of expandCondoRelatedBbls(liveParent)) bblSet.add(rel);
		}
	}
	if (lotNum >= 7500 && (address || (lat != null && lng != null))) {
		const matched = findLocationByAddressOrCoord(address, lat, lng, { forBbl: rawBbl });
		if (matched?.bbl && /^[1-5]\d{9}$/.test(matched.bbl)) {
			bblSet.add(matched.bbl);
		}
	}

	const lots = [
		...new Set(
			[...bblSet]
				.filter((b) => b[0] === boroCode && parseInt(b.slice(1, 6), 10) === blockNum)
				.map((b) => String(parseInt(b.slice(6, 10), 10)))
				.filter((n) => /^\d+$/.test(n))
		)
	].slice(0, 12);

	// Keep BOTH condo unit lots AND the 7500+ billing lot (billing lot carries commercial leases MLEA,
	// air rights AIRR, and zoning lot mergers ZLA, while unit lots carry condo deeds/mortgages).
	const activeLots = lots;

	const lotWhere =
		activeLots.length > 1
			? `lot in (${activeLots.map((n) => `'${n}'`).join(',')})`
			: `lot='${activeLots[0] || lotNum}'`;

	const legalsUrl =
		'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
		new URLSearchParams({
			$select: 'document_id',
			$where: `borough='${boroCode}' AND block='${blockNum}' AND ${lotWhere} AND document_id >= '2003' AND document_id < '3'`,
			$order: 'document_id DESC',
			$limit: '35'
		}).toString();

	const legals = await fetchJsonSafe<{ document_id?: string }>(legalsUrl, 8500);
	const docIds = [...new Set(legals.map((r) => (r.document_id || '').trim()).filter(Boolean))].slice(0, 28);

	const seen = new Set<string>();
	const items: BuildingAcrisItem[] = [];

	if (docIds.length > 0) {
		const inIds = docIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
		const wantedTypes = Object.keys(ACRIS_DOC_META)
			.map((t) => `'${t}'`)
			.join(',');
		const masterUrl =
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
			new URLSearchParams({
				$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
				$where: `document_id in (${inIds}) AND doc_type in (${wantedTypes})`,
				$order: 'recorded_datetime DESC',
				$limit: '20'
			}).toString();

		const rows = await fetchJsonSafe<Record<string, string>>(masterUrl, 6000);
		for (const r of rows) {
			const id = (r.document_id || '').trim();
			const dt = (r.doc_type || '').trim().toUpperCase();
			if (!id || !ACRIS_DOC_META[dt] || seen.has(id)) continue;
			seen.add(id);
			const meta = ACRIS_DOC_META[dt];
			const amtNum = parseFloat(r.document_amt || '');
			const amount = Number.isFinite(amtNum) && amtNum > 0 ? Math.round(amtNum) : null;
			if (amount === null && (meta.kind === 'mortgage' || dt === 'AGMT')) continue;
			const date = (r.document_date || r.recorded_datetime || '').slice(0, 10);
			items.push({
				documentId: id,
				date,
				docType: dt,
				label: meta.label,
				kind: meta.kind,
				amount
			});
			if (items.length >= 12) break;
		}
	}

	// If no post-2003 deed was found (common for co-ops converted in the 1970s–90s or long-held family buildings),
	// run a targeted lookup for legacy pre-2003 microfilm deeds (FT_*) so we still know when the building last transferred.
	let hasAnyDeed = items.some((a) => a.kind === 'sale');
	if (!hasAnyDeed) {
		const legacyLegalsUrl =
			'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
			new URLSearchParams({
				$select: 'document_id',
				$where: `borough='${boroCode}' AND block='${blockNum}' AND ${lotWhere} AND document_id >= 'FT_'`,
				$limit: '30'
			}).toString();
		const legacyLegals = await fetchJsonSafe<{ document_id?: string }>(legacyLegalsUrl, 4500);
		const legacyIds = [
			...new Set(legacyLegals.map((r) => (r.document_id || '').trim()).filter((id) => id.startsWith('FT_')))
		].slice(0, 28);
		if (legacyIds.length > 0) {
			const inLegacy = legacyIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
			const legacyMasterUrl =
				'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: `document_id in (${inLegacy}) AND doc_type in ('DEED','DEEDO','DEEDP')`,
					$order: 'recorded_datetime DESC',
					$limit: '3'
				}).toString();
			const legacyRows = await fetchJsonSafe<Record<string, string>>(legacyMasterUrl, 4500);
			const topLegacy = legacyRows.find((r) => r.document_id && !seen.has(r.document_id.trim()));
			if (topLegacy) {
				const id = topLegacy.document_id.trim();
				const dt = (topLegacy.doc_type || 'DEED').trim().toUpperCase();
				const amtNum = parseFloat(topLegacy.document_amt || '');
				const amount = Number.isFinite(amtNum) && amtNum > 0 ? Math.round(amtNum) : null;
				const date = (topLegacy.document_date || topLegacy.recorded_datetime || '').slice(0, 10);
				if (date) {
					seen.add(id);
					items.push({
						documentId: id,
						date,
						docType: dt,
						label: 'Property transfer (Legacy deed)',
						kind: 'sale',
						amount
					});
					hasAnyDeed = true;
				}
			}
		}
	}

	if (items.length === 0) {
		return { bbl: rawBbl, items: [], lastSale: null, lastDeed: null, latestMortgage: null };
	}

	// Enrich kept ACRIS records with Real Property Parties (636b-3b5g: buyer/seller, lender, recorded retail lease tenant)
	if (items.length > 0) {
		const keptIds = items.map((it) => `'${it.documentId.replace(/'/g, '')}'`).join(',');
		const partiesUrl =
			'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
			new URLSearchParams({
				$select: 'document_id,party_type,name',
				$where: `document_id in (${keptIds})`,
				$limit: '80'
			}).toString();
		const partyRows = await fetchJsonSafe<AcrisPartyRow>(partiesUrl, 4500);
		const byDoc = new Map<string, AcrisPartyRow[]>();
		for (const pr of partyRows) {
			const did = (pr.document_id || '').trim();
			if (!did) continue;
			const list = byDoc.get(did) || [];
			list.push(pr);
			byDoc.set(did, list);
		}
		for (const it of items) {
			const rowsForDoc = byDoc.get(it.documentId);
			if (!rowsForDoc || rowsForDoc.length === 0) continue;
			const { party1, party2, partySummary } = summarizeAcrisParties(it.docType, it.kind, rowsForDoc);
			it.party1 = party1;
			it.party2 = party2;
			it.partySummary = partySummary;
		}
	}

	const lastSaleRow = items.find((a) => a.kind === 'sale' && (a.amount ?? 0) >= 10000);
	const lastDeedRow = items.find((a) => a.kind === 'sale');
	const latestMortgageRow = items.find((a) => a.kind === 'mortgage' && (a.amount ?? 0) >= 50000);

	return {
		bbl: rawBbl,
		items,
		lastSale: lastSaleRow
			? {
					date: lastSaleRow.date,
					amount: lastSaleRow.amount!,
					buyer: lastSaleRow.party2 ?? null,
					seller: lastSaleRow.party1 ?? null
				}
			: null,
		lastDeed: lastDeedRow
			? {
					date: lastDeedRow.date,
					amount: lastDeedRow.amount ?? null,
					isLegacy: lastDeedRow.documentId.startsWith('FT_'),
					buyer: lastDeedRow.party2 ?? null,
					seller: lastDeedRow.party1 ?? null
				}
			: null,
		latestMortgage: latestMortgageRow
			? {
					date: latestMortgageRow.date,
					amount: latestMortgageRow.amount!,
					label: latestMortgageRow.label,
					lender: latestMortgageRow.party2 ?? null
				}
			: null
	};
}

export const GET: RequestHandler = async ({ url }) => {
	const rawBbl = (url.searchParams.get('bbl') || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(rawBbl)) {
		throw error(400, 'Invalid 10-digit NYC BBL');
	}

	const aliasBbls = [
		...new Set(
			(url.searchParams.get('alias') || '')
				.split(',')
				.map((s) => s.split('.')[0].trim())
				.filter((s) => /^[1-5]\d{9}$/.test(s) && s !== rawBbl)
		)
	]
		.sort()
		.slice(0, 6);

	const address = (url.searchParams.get('address') || '').trim();
	const latNum = parseFloat(url.searchParams.get('lat') || '');
	const lngNum = parseFloat(url.searchParams.get('lng') || '');
	const lat = Number.isFinite(latNum) ? latNum : null;
	const lng = Number.isFinite(lngNum) ? lngNum : null;

	const cacheKey = `${rawBbl}${aliasBbls.length ? `:${aliasBbls.join(',')}` : ''}`;
	const cached = acrisCache.getWithStatus(cacheKey);
	if (cached) {
		if (cached.stale) {
			acrisCache.revalidate(cacheKey, () => fetchFreshAcris(rawBbl, aliasBbls, address, lat, lng));
		}
		return json(cached.data, {
			headers: {
				'Cache-Control': dev
					? 'no-store'
					: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
			}
		});
	}

	const result = await fetchFreshAcris(rawBbl, aliasBbls, address, lat, lng);
	if (result.items.length > 0) {
		acrisCache.set(cacheKey, result);
	}

	return json(result, {
		headers: {
			'Cache-Control': dev
				? 'no-store'
				: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
		}
	});
};
