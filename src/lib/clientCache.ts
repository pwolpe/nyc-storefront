import { ClientCache } from '$lib/ttlCache';
import { blockSlugParts } from '$lib/urls';

import type {
	BlockLotsResponse,
	BlockTenantsResponse,
	BuildingDossier,
	ClusterShard,
	LandlordXrayResponse,
	LiveReconciliation,
	StreetViewAlternatesResponse,
	StreetViewAuditResult
} from '$lib/types';

import { liveSignals } from '$lib/liveSignals.svelte';

export interface CachedFieldNote {
	bbl: string;
	verdictTag?: string;
	summary: string;
	storyBeats?: import('$lib/types').BuildingStoryBeat[];
	formerTenants?: import('$lib/historicalTenants').ParsedFormerTenant[];
	citations: Array<{ title: string; url: string }>;
	webGrounded: boolean;
	liveReconciliation?: LiveReconciliation | null;
	livePlaces?: import('$lib/types').BuildingLivePlace[];
	tenantResolution?: import('$lib/types').TenantResolutionResult | null;
	listing?: import('$lib/types').BuildingListingSignal | null;
}

export interface CachedLotTruthClient {
	bbl: string;
	places: import('$lib/types').BuildingLivePlace[];
	rec: LiveReconciliation | null;
	resolution: import('$lib/types').TenantResolutionResult | null;
}

export const liveReconciliationClientMap = new Map<string, LiveReconciliation>();

export function recordClientReconciliation(rec: LiveReconciliation | null | undefined): void {
	if (!rec?.bbl) return;
	const clean = rec.bbl.split('.')[0].trim();
	if (clean) {
		liveReconciliationClientMap.set(clean, { ...rec, bbl: clean });
		liveSignals.record(rec);
	}
}

export function clearClientReconciliation(bbl: string | null | undefined): void {
	if (!bbl) return;
	const clean = bbl.split('.')[0].trim();
	if (clean) {
		liveReconciliationClientMap.delete(clean);
		liveSignals.remove(clean);
	}
}

export function getMergedLiveReconciliations(
	serverMap?: Record<string, LiveReconciliation> | null
): Record<string, LiveReconciliation> {
	const merged: Record<string, LiveReconciliation> = {
		...(serverMap ?? {}),
		...liveSignals.liveReconciliations
	};
	for (const [k, v] of liveReconciliationClientMap.entries()) {
		merged[k] = v;
	}
	return merged;
}

export interface CachedClusterBrief {
	summary: string;
	citations: Array<{ title: string; url: string }>;
}

export const clusterShardCache = new ClientCache<ClusterShard>(1000 * 60 * 60, 80);
export const buildingCache = new ClientCache<BuildingDossier>(
	1000 * 60 * 20,
	120,
	(d) => !d.dofUnavailable
);
export const blockLotsClientCache = new ClientCache<BlockLotsResponse>(1000 * 60 * 30, 160);
export const blockTenantsClientCache = new ClientCache<BlockTenantsResponse>(1000 * 60 * 20, 160);
export const xrayClientCache = new ClientCache<LandlordXrayResponse>(1000 * 60 * 30, 120);
export const landlordAcrisClientCache = new ClientCache<import('$lib/types').LandlordAcrisResponse>(
	1000 * 60 * 30,
	120
);
export const managerClientCache = new ClientCache<import('$lib/types').ManagingAgentPortfolioResponse>(
	1000 * 60 * 30,
	80
);
export const architectClientCache = new ClientCache<import('$lib/types').ArchitectPortfolioResponse>(
	1000 * 60 * 60,
	80
);
export const acrisClientCache = new ClientCache<{
	bbl: string;
	items: import('$lib/types').BuildingAcrisItem[];
	lastSale: { date: string; amount: number; buyer?: string | null; seller?: string | null } | null;
	lastDeed?: {
		date: string;
		amount: number | null;
		isLegacy?: boolean;
		buyer?: string | null;
		seller?: string | null;
	} | null;
	latestMortgage: { date: string; amount: number; label: string; lender?: string | null } | null;
}>(1000 * 60 * 30, 120);
export const residentialClientCache = new ClientCache<import('$lib/types').ResidentialProfile>(
	1000 * 60 * 30,
	120
);
export const fieldNoteClientCache = new ClientCache<CachedFieldNote>(1000 * 60 * 30, 120);
export const lotTruthClientCache = new ClientCache<CachedLotTruthClient>(1000 * 60 * 30, 120);
export const visionAuditClientCache = new ClientCache<StreetViewAuditResult>(1000 * 60 * 30, 120);
export const heroPhotoClientCache = new ClientCache<
	import('$lib/types').HeroPhotoSelectionResponse
>(1000 * 60 * 60, 160);
export const streetViewAlternatesClientCache = new ClientCache<StreetViewAlternatesResponse>(
	1000 * 60 * 30,
	120
);
export const vacancyDiagnosisClientCache = new ClientCache<
	import('$lib/types').VacancyDiagnosisResult
>(1000 * 60 * 30, 120);
export const leaseXrayClientCache = new ClientCache<import('$lib/types').LeaseXrayData>(
	1000 * 60 * 30,
	120
);
export const historicPhotoClientCache = new ClientCache<import('$lib/types').HistoricPhotoResponse>(
	1000 * 60 * 60,
	200
);
export const clusterBriefClientCache = new ClientCache<CachedClusterBrief>(1000 * 60 * 30, 80);

// Lightweight client-side route lookup caches so flat /block/... and /building/... navigations
// resolve their parent { cid, sid } in 0ms without hitting /api/resolve-route.
const blockRouteClientMap = new Map<string, { cid: string; sid: string }>();
const bblRouteClientMap = new Map<string, { cid: string; sid: string }>();

export function rememberBlockRoute(
	borough: string,
	streetName: string,
	between: string,
	cid: string,
	sid: string
): void {
	if (!borough || !streetName || !cid || !sid) return;
	const { key } = blockSlugParts({ borough, streetName, between });
	blockRouteClientMap.set(key, { cid, sid });
}

export function resolveBlockRouteClient(
	borough: string,
	street: string,
	between: string
): { cid: string; sid: string } | null {
	const { key } = blockSlugParts({ borough, streetName: street, between });
	return blockRouteClientMap.get(key) ?? null;
}

export function rememberBuildingRoute(bbl: string, cid: string, sid: string): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean) || !cid || !sid) return;
	bblRouteClientMap.set(clean, { cid, sid });
}

export function resolveBuildingRouteClient(bbl: string): { cid: string; sid: string } | null {
	const clean = (bbl || '').split('.')[0].trim();
	return bblRouteClientMap.get(clean) ?? null;
}

function indexShardRoutes(shard: ClusterShard | null): void {
	if (!shard?.cluster?.id || !shard.segmentDetails) return;
	const cid = shard.cluster.id;
	const borough = shard.cluster.borough || 'New York';
	for (const [sid, det] of Object.entries(shard.segmentDetails)) {
		rememberBlockRoute(borough, det.streetName, det.between, cid, sid);
		for (const sf of det.storefronts || []) {
			if (sf.bbl) rememberBuildingRoute(sf.bbl, cid, sid);
		}
	}
}

export function getClusterShard(
	clusterId: string,
	fetchFn: typeof fetch = fetch
): Promise<ClusterShard | null> {
	if (!clusterId) return Promise.resolve(null);
	return clusterShardCache.getOrFetch(clusterId, async () => {
		const res = await fetchFn(`/data/clusters/${encodeURIComponent(clusterId)}.json`);
		if (!res.ok) return null;
		const shard = (await res.json()) as ClusterShard;
		indexShardRoutes(shard);
		return shard;
	});
}

export function warmClusterShard(clusterId: string): void {
	if (!clusterId || clusterShardCache.get(clusterId)) return;
	void clusterShardCache.getOrFetch(clusterId, async () => {
		const res = await fetch(`/data/clusters/${encodeURIComponent(clusterId)}.json`, {
			priority: 'low' as RequestPriority
		});
		if (!res.ok) return null;
		const shard = (await res.json()) as ClusterShard;
		indexShardRoutes(shard);
		return shard;
	});
}

export function warmBuilding(bbl: string, aliases?: string[]): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean) || buildingCache.get(clean)) return;
	const cleanAliases = [
		...new Set(
			(aliases || [])
				.map((s) => (s || '').split('.')[0].trim())
				.filter((s) => /^[1-5]\d{9}$/.test(s) && s !== clean)
		)
	]
		.sort()
		.slice(0, 6);
	const url =
		`/api/building?bbl=${encodeURIComponent(clean)}` +
		(cleanAliases.length > 0 ? `&alias=${encodeURIComponent(cleanAliases.join(','))}` : '');
	void buildingCache.getOrFetch(clean, async () => {
		const res = await fetch(url, {
			priority: 'low' as RequestPriority
		});
		if (!res.ok) return null;
		// Return the dossier even if `dofUnavailable` is true so an active building page joining
		// this in-flight promise renders instead of erroring; `buildingCache`'s `shouldCache`
		// predicate ensures `dofUnavailable` responses are never persisted for future visits.
		return (await res.json()) as BuildingDossier;
	});
}

export function warmAcris(bbl: string, aliases?: string[]): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean) || acrisClientCache.get(clean)) return;
	const cleanAliases = [
		...new Set(
			(aliases || [])
				.map((s) => (s || '').split('.')[0].trim())
				.filter((s) => /^[1-5]\d{9}$/.test(s) && s !== clean)
		)
	]
		.sort()
		.slice(0, 6);
	const params = new URLSearchParams({ bbl: clean });
	if (cleanAliases.length > 0) params.set('alias', cleanAliases.join(','));
	void acrisClientCache.getOrFetch(clean, async () => {
		const res = await fetch(`/api/acris?${params.toString()}`, {
			priority: 'low' as RequestPriority
		});
		if (!res.ok) return null;
		return await res.json();
	});
}

export function warmResidential(
	bbl: string,
	hints?: { bldgClass?: string; unitsRes?: number; stories?: number | null }
): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean) || residentialClientCache.get(clean)) return;
	const params = new URLSearchParams({ bbl: clean });
	if (hints?.bldgClass) params.set('bldgClass', hints.bldgClass);
	if (hints?.unitsRes && hints.unitsRes > 0) params.set('unitsRes', String(hints.unitsRes));
	if (hints?.stories && hints.stories > 0) params.set('stories', String(Math.round(hints.stories)));
	void residentialClientCache.getOrFetch(clean, async () => {
		const res = await fetch(`/api/residential?${params.toString()}`, {
			priority: 'low' as RequestPriority
		});
		if (!res.ok) return null;
		return await res.json();
	});
}

export function getBlockLots(
	clusterId: string,
	segmentId: string,
	fetchFn: typeof fetch = fetch
): Promise<BlockLotsResponse | null> {
	const key = `${clusterId}:${segmentId}`;
	if (!clusterId || !segmentId) return Promise.resolve(null);
	return blockLotsClientCache.getOrFetch(key, async () => {
		const res = await fetchFn(
			`/api/block-lots?cluster=${encodeURIComponent(clusterId)}&segment=${encodeURIComponent(segmentId)}`
		);
		if (!res.ok) return null;
		const lots = (await res.json()) as BlockLotsResponse;
		for (const l of [...(lots.sideA || []), ...(lots.sideB || [])]) {
			if (l.bbl) rememberBuildingRoute(l.bbl, clusterId, segmentId);
			for (const sf of l.storefronts || []) {
				if (sf.bbl) rememberBuildingRoute(sf.bbl, clusterId, segmentId);
			}
		}
		return lots;
	});
}

export function warmBlock(clusterId: string, segmentId: string): void {
	const key = `${clusterId}:${segmentId}`;
	if (!clusterId || !segmentId || blockLotsClientCache.get(key)) return;
	void blockLotsClientCache.getOrFetch(key, async () => {
		const res = await fetch(
			`/api/block-lots?cluster=${encodeURIComponent(clusterId)}&segment=${encodeURIComponent(segmentId)}`,
			{ priority: 'low' as RequestPriority }
		);
		if (!res.ok) return null;
		const lots = (await res.json()) as BlockLotsResponse;
		for (const l of [...(lots.sideA || []), ...(lots.sideB || [])]) {
			if (l.bbl) rememberBuildingRoute(l.bbl, clusterId, segmentId);
			for (const sf of l.storefronts || []) {
				if (sf.bbl) rememberBuildingRoute(sf.bbl, clusterId, segmentId);
			}
		}
		return lots;
	});
}

let blockCivicPromise: Promise<import('$lib/blockCivic').BlockCivicIndex | null> | null = null;

export function getBlockCivicIndex(
	fetchFn: typeof fetch = fetch
): Promise<import('$lib/blockCivic').BlockCivicIndex | null> {
	if (typeof window !== 'undefined' && blockCivicPromise) return blockCivicPromise;
	const p = fetchFn('/data/nyc-block-civic.json')
		.then((r) => (r.ok ? (r.json() as Promise<import('$lib/blockCivic').BlockCivicIndex>) : null))
		.catch(() => null);
	if (typeof window !== 'undefined') {
		blockCivicPromise = p;
	}
	return p;
}
