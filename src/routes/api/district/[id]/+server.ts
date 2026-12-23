import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { getAllLiveReconciliations } from '$lib/server/liveLedger';
import { getOpeningsIndex } from '$lib/server/openingsIndex';
import { getBblLocationMap } from '$lib/server/pulseIndex';
import { buildingHref } from '$lib/urls';
import { socrataHeaders } from '$lib/server/socrata';
import type { RequestHandler } from './$types';

export interface DistrictScorecardResponse {
	district: number;
	boroughs: string[];
	totalStorefronts: number;
	vacantStorefronts: number;
	vacancyRate: number;
	reopenedCount: number;
	redevCount: number;
	filingCount: number;
	clusterIds: Array<{ id: string; storefronts: number; vacant: number }>;
	topVacantLandlords: Array<{
		owner: string;
		sampleBbl: string;
		buildings: number;
		vacantBuildings: number;
	}>;
	notableSites: Array<{
		bbl: string;
		address: string;
		owner: string;
		status: 'reopened' | 'redev' | 'filing' | 'vacant';
		label: string;
		href: string;
	}>;
}

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const districtCache = new PersistentCache<DistrictScorecardResponse>(
	'council-district-v3',
	1000 * 60 * 15, // 15m fresh so live reopenings reflect fast
	60,
	1000 * 60 * 60 * 24 * 7 // 7d SWR
);

function titleCase(s: string): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.');
}

async function buildDistrictScorecard(district: number): Promise<DistrictScorecardResponse> {
	const plutoUrl =
		'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
		new URLSearchParams({
			$select: 'bbl,address,ownername,retailarea',
			$where: `council='${district}' AND (retailarea > 0 OR comarea > 0)`,
			$limit: '5000'
		}).toString();

	let rows: Array<{ bbl?: string; address?: string; ownername?: string }> = [];
	try {
		const res = await globalThis.fetch(plutoUrl, {
			signal: AbortSignal.timeout(7000),
			headers: socrataHeaders(plutoUrl)
		});
		if (res.ok) {
			const parsed = await res.json();
			if (Array.isArray(parsed)) rows = parsed;
		}
	} catch {
		rows = [];
	}

	const locMap = getBblLocationMap();
	const openings = getOpeningsIndex()?.byBbl ?? {};
	const live = getAllLiveReconciliations();

	const boroSet = new Set<string>();
	const clusterCounts = new Map<string, { id: string; storefronts: number; vacant: number }>();
	const landlordMap = new Map<
		string,
		{ owner: string; sampleBbl: string; buildings: number; vacantBuildings: number }
	>();
	const notableSites: DistrictScorecardResponse['notableSites'] = [];

	let totalStorefronts = 0;
	let vacantStorefronts = 0;
	let reopenedCount = 0;
	let redevCount = 0;
	let filingCount = 0;
	const seenBbl = new Set<string>();

	for (const r of rows) {
		const bbl = (r.bbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(bbl) || seenBbl.has(bbl)) continue;
		seenBbl.add(bbl);

		const loc = locMap.get(bbl);
		if (!loc) continue;

		if (BORO_NAMES[bbl[0]]) boroSet.add(BORO_NAMES[bbl[0]]);
		totalStorefronts++;
		if (loc.vacant) vacantStorefronts++;

		const cc = clusterCounts.get(loc.cid) || { id: loc.cid, storefronts: 0, vacant: 0 };
		cc.storefronts++;
		if (loc.vacant) cc.vacant++;
		clusterCounts.set(loc.cid, cc);

		const ownerRaw = (r.ownername || '').trim().toUpperCase();
		if (
			ownerRaw.length >= 4 &&
			!/^(UNAVAILABLE OWNER|CITY OF NEW YORK|CONDOMINIUM|CONDO|NYCHA)/.test(ownerRaw)
		) {
			const cur = landlordMap.get(ownerRaw) || {
				owner: titleCase(ownerRaw),
				sampleBbl: bbl,
				buildings: 0,
				vacantBuildings: 0
			};
			cur.buildings++;
			if (loc.vacant) {
				cur.vacantBuildings++;
				cur.sampleBbl = bbl;
			}
			landlordMap.set(ownerRaw, cur);
		}

		const rec = live[bbl];
		const sig = openings[bbl];
		const href = buildingHref(bbl, { address: loc.address });

		if (rec?.status === 'reopened' || sig?.kind === 'reopened') {
			reopenedCount++;
			notableSites.push({
				bbl,
				address: loc.address || titleCase(r.address || ''),
				owner: titleCase(ownerRaw),
				status: 'reopened',
				label: `Reopened · ${rec?.businessName || sig?.label || 'Active business'}`,
				href
			});
		} else if (
			rec?.status === 'demolished' ||
			rec?.status === 'redevelopment' ||
			sig?.kind === 'demolished' ||
			sig?.kind === 'redevelopment'
		) {
			redevCount++;
			notableSites.push({
				bbl,
				address: loc.address || titleCase(r.address || ''),
				owner: titleCase(ownerRaw),
				status: 'redev',
				label: rec?.businessName || sig?.label || 'Demolished / Redevelopment',
				href
			});
		} else if (loc.vacant && sig) {
			filingCount++;
			notableSites.push({
				bbl,
				address: loc.address || titleCase(r.address || ''),
				owner: titleCase(ownerRaw),
				status: 'filing',
				label: `${sig.label} (${sig.sources.join('+')})`,
				href
			});
		} else if (loc.vacant && notableSites.length < 40) {
			notableSites.push({
				bbl,
				address: loc.address || titleCase(r.address || ''),
				owner: titleCase(ownerRaw),
				status: 'vacant',
				label: 'Reported empty in DOF 2025',
				href
			});
		}
	}

	const priority: Record<string, number> = { reopened: 4, redev: 3, filing: 2, vacant: 1 };
	notableSites.sort((a, b) => priority[b.status] - priority[a.status]);

	return {
		district,
		boroughs: [...boroSet],
		totalStorefronts,
		vacantStorefronts,
		vacancyRate: totalStorefronts > 0 ? vacantStorefronts / totalStorefronts : 0,
		reopenedCount,
		redevCount,
		filingCount,
		clusterIds: [...clusterCounts.values()]
			.sort((a, b) => b.storefronts - a.storefronts)
			.slice(0, 12),
		topVacantLandlords: [...landlordMap.values()]
			.filter((l) => l.vacantBuildings >= 2)
			.sort((a, b) => b.vacantBuildings - a.vacantBuildings || b.buildings - a.buildings)
			.slice(0, 10),
		notableSites: notableSites.slice(0, 30)
	};
}

export const GET: RequestHandler = async ({ params }) => {
	const num = parseInt(params.id || '', 10);
	if (!Number.isFinite(num) || num < 1 || num > 51) {
		throw error(400, 'NYC Council Districts range from 1 to 51');
	}

	const key = `d-${num}`;
	const cached = districtCache.getWithStatus(key);
	if (cached) {
		if (cached.stale) {
			districtCache.revalidate(key, () => buildDistrictScorecard(num));
		}
		return json(cached.data, {
			headers: {
				'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200'
			}
		});
	}

	const result = await buildDistrictScorecard(num);
	if (result.totalStorefronts > 0) {
		districtCache.set(key, result);
	}
	return json(result, {
		headers: {
			'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200'
		}
	});
};
