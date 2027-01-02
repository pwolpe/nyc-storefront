import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import { buildDealTapeItems, type PlutoLotMeta } from '$lib/realEstateGraph';
import type { RawAcrisLegalRow, RawAcrisMasterRow } from '$lib/landlordPortfolio';
import type { AcrisPartyRow } from '$lib/acrisParties';
import type { DealTapeResponse } from '$lib/types';
import { buildingHref } from '$lib/urls';
import type { RequestHandler } from './$types';

const dealsTapeCache = new PersistentCache<DealTapeResponse>(
	'deals-tape-v2',
	1000 * 60 * 30, // 30m fresh
	12,
	1000 * 60 * 60 * 12 // 12h SWR
);

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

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

async function fetchFreshDealTape(): Promise<DealTapeResponse> {
	// Fetch latest major NYC deeds ($2M+), financings ($3M+), court orders/distress, and air rights transfers in parallel
	// Note: ordering by indexed `document_id DESC` (YYYYMMDD...) returns in ~400ms vs full-table sort on recorded_datetime.
	const [deeds, loans, foreclosures, airRights] = await Promise.all([
		fetchJsonSafe<RawAcrisMasterRow>(
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: "doc_type in ('DEED','DEEDO') AND document_amt >= 2000000 AND document_id >= '2025' AND document_id < '3'",
					$order: 'document_id DESC',
					$limit: '55'
				}).toString(),
			9000
		),
		fetchJsonSafe<RawAcrisMasterRow>(
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: "doc_type in ('MTGE','CEMA','AGMT') AND document_amt >= 3000000 AND document_id >= '2025' AND document_id < '3'",
					$order: 'document_id DESC',
					$limit: '65'
				}).toString(),
			9000
		),
		fetchJsonSafe<RawAcrisMasterRow>(
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: "doc_type in ('LPNS','CTOR','BRUP') AND document_id >= '2025' AND document_id < '3'",
					$order: 'document_id DESC',
					$limit: '25'
				}).toString(),
			8500
		),
		fetchJsonSafe<RawAcrisMasterRow>(
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: "doc_type in ('AIRRIGHT','DEVR') AND document_id >= '2023' AND document_id < '3'",
					$order: 'document_id DESC',
					$limit: '20'
				}).toString(),
			8500
		)
	]);

	const masters = [...deeds, ...loans, ...foreclosures, ...airRights];
	const docIds = [...new Set(masters.map((m) => (m.document_id || '').trim()).filter(Boolean))];
	if (docIds.length === 0) {
		return buildDealTapeItems({
			masters: [],
			legals: [],
			parties: [],
			plutoByBbl: new Map(),
			buildBuildingHref: (bbl, address) => buildingHref(bbl, { address })
		});
	}

	const chunks = chunkArray(docIds, 45);
	const [legalBatches, partyBatches] = await Promise.all([
		Promise.all(
			chunks.map((chunk) => {
				const inIds = chunk.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
				return fetchJsonSafe<RawAcrisLegalRow>(
					'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
						new URLSearchParams({
							$select: 'document_id,borough,block,lot',
							$where: `document_id in (${inIds})`,
							$limit: '220'
						}).toString(),
					8500
				);
			})
		),
		Promise.all(
			chunks.map((chunk) => {
				const inIds = chunk.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
				return fetchJsonSafe<AcrisPartyRow>(
					'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
						new URLSearchParams({
							$select: 'document_id,party_type,name',
							$where: `document_id in (${inIds})`,
							$limit: '300'
						}).toString(),
					8500
				);
			})
		)
	]);

	const legals = legalBatches.flat();
	const parties = partyBatches.flat();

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
	const bblChunks = chunkArray([...bblSet].slice(0, 140), 45);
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

	return buildDealTapeItems({
		masters,
		legals,
		parties,
		plutoByBbl,
		buildBuildingHref: (bbl, address) => buildingHref(bbl, { address })
	});
}

export const GET: RequestHandler = async () => {
	const cached = dealsTapeCache.getWithStatus('citywide');
	if (cached) {
		if (cached.stale) {
			dealsTapeCache.revalidate('citywide', fetchFreshDealTape);
		}
		return json(cached.data, {
			headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=600, s-maxage=1800' }
		});
	}
	const data = await fetchFreshDealTape();
	dealsTapeCache.set('citywide', data);
	return json(data, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=600, s-maxage=1800' }
	});
};
