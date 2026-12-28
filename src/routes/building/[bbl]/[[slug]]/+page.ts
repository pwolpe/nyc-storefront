import { error } from '@sveltejs/kit';
import { browser } from '$app/environment';
import {
	blockLotsClientCache,
	buildingCache,
	getClusterShard,
	rememberBuildingRoute,
	resolveBuildingRouteClient
} from '$lib/clientCache';
import { getSingleClusterCorridorContext } from '$lib/staticDataCache';
import type { PageLoad } from './$types';
import type { BlockLot, BlockLotsResponse, BuildingDossier, ClusterShard } from '$lib/types';

export interface DoorNeighbor {
	bbl: string;
	address: string;
	label: string;
	kind: BlockLot['kind'];
	vacantCount: number;
}

function shortNeighborLabel(lot: BlockLot): string {
	return lot.address
		.replace(/\bAvenue Of The Americas\b/i, '6th Ave')
		.replace(/\bAvenue\b/i, 'Ave')
		.replace(/\bStreet\b/i, 'St')
		.replace(/\bWest\b(?=\s+\d)/i, 'W')
		.replace(/\bEast\b(?=\s+\d)/i, 'E');
}

export function _extractDoorNeighbors(
	lotsData: BlockLotsResponse | null,
	targetBbl: string
): {
	prevBuilding: DoorNeighbor | null;
	nextBuilding: DoorNeighbor | null;
	sidewalkLabel: string | null;
} {
	let prevBuilding: DoorNeighbor | null = null;
	let nextBuilding: DoorNeighbor | null = null;
	let sidewalkLabel: string | null = null;
	if (!lotsData) return { prevBuilding, nextBuilding, sidewalkLabel };

	try {
		const sides = [lotsData.sideA || [], lotsData.sideB || []];
		for (const side of sides) {
			const idx = side.findIndex(
				(l) =>
					l.bbl === targetBbl ||
					l.storefronts.some((sf) => (sf.bbl || '').split('.')[0].trim() === targetBbl)
			);
			if (idx === -1) continue;
			sidewalkLabel = side[idx].sideLabel;
			for (let i = idx - 1; i >= 0; i--) {
				if (/^[1-5]\d{9}$/.test(side[i].bbl) && side[i].bbl !== targetBbl) {
					prevBuilding = {
						bbl: side[i].bbl,
						address: side[i].address,
						label: shortNeighborLabel(side[i]),
						kind: side[i].kind,
						vacantCount: side[i].vacantCount
					};
					break;
				}
			}
			for (let i = idx + 1; i < side.length; i++) {
				if (/^[1-5]\d{9}$/.test(side[i].bbl) && side[i].bbl !== targetBbl) {
					nextBuilding = {
						bbl: side[i].bbl,
						address: side[i].address,
						label: shortNeighborLabel(side[i]),
						kind: side[i].kind,
						vacantCount: side[i].vacantCount
					};
					break;
				}
			}
			break;
		}
	} catch {
		// Ignore malformed response; stepper stays hidden
	}
	return { prevBuilding, nextBuilding, sidewalkLabel };
}

function findBblAliases(lots: BlockLotsResponse | null, targetBbl: string): string[] {
	if (!lots) return [];
	const all = [...(lots.sideA || []), ...(lots.sideB || [])];
	const lot = all.find(
		(l) =>
			l.bbl === targetBbl ||
			l.storefronts.some((sf) => (sf.bbl || '').split('.')[0].trim() === targetBbl)
	);
	if (!lot) return [];
	const set = new Set<string>();
	if (/^[1-5]\d{9}$/.test(lot.bbl) && lot.bbl !== targetBbl) set.add(lot.bbl);
	for (const sf of lot.storefronts) {
		const sb = (sf.bbl || '').split('.')[0].trim();
		if (/^[1-5]\d{9}$/.test(sb) && sb !== targetBbl) set.add(sb);
	}
	return [...set].sort().slice(0, 6);
}

export const load: PageLoad = async ({ params, fetch }) => {
	if (!/^[1-5]\d{9}$/.test(params.bbl)) {
		throw error(400, `Invalid NYC BBL "${params.bbl}"`);
	}

	let route = browser ? resolveBuildingRouteClient(params.bbl) : null;
	if (!route) {
		const r = await fetch(`/api/resolve-route?bbl=${encodeURIComponent(params.bbl)}`);
		if (!r.ok) {
			throw error(404, `Building "${params.bbl}" is outside mapped NYC commercial corridors`);
		}
		const resolved = (await r.json()) as { found?: boolean; cid?: string; sid?: string };
		if (!resolved?.found || !resolved.cid || !resolved.sid) {
			throw error(404, `Building "${params.bbl}" is outside mapped NYC commercial corridors`);
		}
		route = { cid: resolved.cid, sid: resolved.sid };
		if (browser) rememberBuildingRoute(params.bbl, resolved.cid, resolved.sid);
	}

	const { cid, sid } = route;
	const lotsKey = `${cid}:${sid}`;
	const cachedLots = browser ? blockLotsClientCache.get(lotsKey) : null;
	const cachedDossier = browser ? buildingCache.get(params.bbl) : null;

	if (browser) {
		const [shard, corridorContext] = await Promise.all([
			getClusterShard(cid, fetch),
			getSingleClusterCorridorContext(cid, fetch)
		]);
		if (!shard) throw error(404, `Cluster "${cid}" not found`);
		const segment = shard.segmentDetails[sid];
		if (!segment) throw error(404, `Block "${sid}" not found in cluster "${cid}"`);

		const { prevBuilding, nextBuilding, sidewalkLabel } = _extractDoorNeighbors(
			cachedLots,
			params.bbl
		);
		const matchedLot =
			[...(cachedLots?.sideA || []), ...(cachedLots?.sideB || [])].find(
				(l) =>
					l.bbl === params.bbl ||
					l.storefronts.some((sf) => (sf.bbl || '').split('.')[0].trim() === params.bbl)
			) ?? null;

		return {
			shard,
			segment,
			bbl: params.bbl,
			prevBuilding,
			nextBuilding,
			sidewalkLabel,
			initialDossier: cachedDossier,
			initialLot: matchedLot,
			initialAliases: findBblAliases(cachedLots, params.bbl),
			initialLeasePeek: null as Record<string, unknown> | null,
			corridorContext
		};
	}

	const initialAliases = findBblAliases(cachedLots, params.bbl);
	const buildingApiUrl =
		`/api/building?bbl=${encodeURIComponent(params.bbl)}` +
		(initialAliases.length > 0 ? `&alias=${encodeURIComponent(initialAliases.join(','))}` : '');
	const leasePeekUrl = `/api/storefront-listing?bbl=${encodeURIComponent(params.bbl)}&clusterId=${encodeURIComponent(cid)}`;

	const raceFast = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
		Promise.race([
			p.catch(() => null),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))
		]);

	const [res, lotsRes, dossierRes, leasePeekRes, corridorContext] = await Promise.all([
		fetch(`/data/clusters/${encodeURIComponent(cid)}.json`),
		raceFast(
			fetch(`/api/block-lots?cluster=${encodeURIComponent(cid)}&segment=${encodeURIComponent(sid)}`),
			1400
		),
		raceFast(fetch(buildingApiUrl), 1400),
		raceFast(fetch(leasePeekUrl), 350),
		getSingleClusterCorridorContext(cid, fetch)
	]);

	if (!res.ok) throw error(404, `Cluster "${cid}" not found`);
	const shard: ClusterShard = await res.json();

	const segment = shard.segmentDetails[sid];
	if (!segment) {
		throw error(404, `Block "${sid}" not found in cluster "${cid}"`);
	}

	let initialDossier: BuildingDossier | null = null;
	if (dossierRes && dossierRes.ok) {
		try {
			const parsed = (await dossierRes.json()) as BuildingDossier;
			if (parsed?.bbl === params.bbl) initialDossier = parsed;
		} catch {
			// Fall back to client fetch if needed
		}
	}

	let lotsData: BlockLotsResponse | null = null;
	if (lotsRes && lotsRes.ok) {
		try {
			lotsData = (await lotsRes.json()) as BlockLotsResponse;
		} catch {
			lotsData = null;
		}
	}

	const matchedLot =
		[...(lotsData?.sideA || []), ...(lotsData?.sideB || [])].find(
			(l) =>
				l.bbl === params.bbl ||
				l.storefronts.some((sf) => (sf.bbl || '').split('.')[0].trim() === params.bbl)
		) ?? null;

	const { prevBuilding, nextBuilding, sidewalkLabel } = _extractDoorNeighbors(lotsData, params.bbl);

	let initialLeasePeek: Record<string, unknown> | null = null;
	if (leasePeekRes && leasePeekRes.ok) {
		try {
			const parsedPeek = (await leasePeekRes.json()) as Record<string, unknown>;
			if (parsedPeek && typeof parsedPeek === 'object') {
				initialLeasePeek = { ...parsedPeek, _bbl: params.bbl };
			}
		} catch {
			// Fall back to client peek
		}
	}

	return {
		shard,
		segment,
		bbl: params.bbl,
		prevBuilding,
		nextBuilding,
		sidewalkLabel,
		initialDossier,
		initialLot: matchedLot,
		initialAliases: findBblAliases(lotsData, params.bbl),
		initialLeasePeek,
		corridorContext
	};
};
