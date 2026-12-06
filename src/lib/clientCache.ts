/**
 * Lightweight browser-side in-memory cache so Back/Forward, Door-to-Door stepping,
 * and revisiting blocks or buildings render at 0ms with zero shimmer or re-fetch.
 */
class ClientCache<T> {
	private map = new Map<string, { at: number; data: T }>();
	private inflight = new Map<string, Promise<T | null>>();

	constructor(
		private readonly ttlMs = 1000 * 60 * 15,
		private readonly maxEntries = 200
	) {}

	get(key: string): T | null {
		const hit = this.map.get(key);
		if (!hit) return null;
		if (Date.now() - hit.at > this.ttlMs) {
			this.map.delete(key);
			return null;
		}
		return hit.data;
	}

	set(key: string, data: T): void {
		if (this.map.has(key)) this.map.delete(key);
		this.map.set(key, { at: Date.now(), data });
		while (this.map.size > this.maxEntries) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) break;
			this.map.delete(oldest);
		}
	}

	/** Deduplicates concurrent fetches (e.g. hover prefetch + click!) */
	async getOrFetch(key: string, fetcher: () => Promise<T | null>): Promise<T | null> {
		const hit = this.get(key);
		if (hit !== null) return hit;
		const existing = this.inflight.get(key);
		if (existing) return existing;
		const p = fetcher()
			.then((val) => {
				if (val !== null) this.set(key, val);
				return val;
			})
			.catch(() => null)
			.finally(() => {
				this.inflight.delete(key);
			});
		this.inflight.set(key, p);
		return p;
	}
}

import type {
	BlockLotsResponse,
	BlockTenantsResponse,
	BuildingDossier,
	ClusterShard,
	LandlordXrayResponse,
	LiveReconciliation,
	StreetViewAuditResult
} from '$lib/types';

import { liveSignals } from '$lib/liveSignals.svelte';

export interface CachedFieldNote {
	bbl: string;
	verdictTag?: string;
	summary: string;
	storyBeats?: import('$lib/types').BuildingStoryBeat[];
	citations: Array<{ title: string; url: string }>;
	webGrounded: boolean;
	liveReconciliation?: LiveReconciliation | null;
	livePlaces?: import('$lib/types').BuildingLivePlace[];
	listing?: import('$lib/types').BuildingListingSignal | null;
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
export const buildingCache = new ClientCache<BuildingDossier>(1000 * 60 * 20, 120);
export const blockLotsClientCache = new ClientCache<BlockLotsResponse>(1000 * 60 * 30, 160);
export const blockTenantsClientCache = new ClientCache<BlockTenantsResponse>(1000 * 60 * 20, 160);
export const xrayClientCache = new ClientCache<LandlordXrayResponse>(1000 * 60 * 30, 120);
export const acrisClientCache = new ClientCache<{
	bbl: string;
	items: import('$lib/types').BuildingAcrisItem[];
	lastSale: { date: string; amount: number } | null;
	latestMortgage: { date: string; amount: number; label: string } | null;
}>(1000 * 60 * 30, 120);
export const residentialClientCache = new ClientCache<import('$lib/types').ResidentialProfile>(
	1000 * 60 * 30,
	120
);
export const fieldNoteClientCache = new ClientCache<CachedFieldNote>(1000 * 60 * 30, 120);
export const visionAuditClientCache = new ClientCache<StreetViewAuditResult>(1000 * 60 * 30, 120);
export const clusterBriefClientCache = new ClientCache<CachedClusterBrief>(1000 * 60 * 30, 80);

export function getClusterShard(
	clusterId: string,
	fetchFn: typeof fetch = fetch
): Promise<ClusterShard | null> {
	if (!clusterId) return Promise.resolve(null);
	return clusterShardCache.getOrFetch(clusterId, async () => {
		const res = await fetchFn(`/data/clusters/${encodeURIComponent(clusterId)}.json`);
		if (!res.ok) return null;
		return (await res.json()) as ClusterShard;
	});
}

export function warmClusterShard(clusterId: string): void {
	if (!clusterId || clusterShardCache.get(clusterId)) return;
	void clusterShardCache.getOrFetch(clusterId, async () => {
		const res = await fetch(`/data/clusters/${encodeURIComponent(clusterId)}.json`, {
			priority: 'low' as RequestPriority
		});
		if (!res.ok) return null;
		return (await res.json()) as ClusterShard;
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
		const json = (await res.json()) as BuildingDossier;
		// Don't keep a dossier whose DOF lookup failed; the page will refetch it.
		return json.dofUnavailable ? null : json;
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
		return (await res.json()) as BlockLotsResponse;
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
		return (await res.json()) as BlockLotsResponse;
	});
}
