import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
	ListingsClusterStat,
	ListingsIndexFile,
	NearbyListingComp,
	PrebakedListingSignal
} from '$lib/types';

let cache: ListingsIndexFile | null = null;
let loadAttempted = false;
const runtimeByBbl = new Map<string, PrebakedListingSignal>();
const MAX_RUNTIME_ENTRIES = 600;

function ensureLoaded(): ListingsIndexFile {
	if (cache) return cache;
	if (loadAttempted) {
		return { generatedAt: '', count: 0, withRentCount: 0, byBbl: {}, clusterStats: {} };
	}
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-listings-index.json'),
		join(process.cwd(), 'build/client/data/nyc-listings-index.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as ListingsIndexFile;
			if (parsed && parsed.byBbl) {
				cache = parsed;
				return cache;
			}
		} catch {
			// try next path
		}
	}
	cache = { generatedAt: '', count: 0, withRentCount: 0, byBbl: {}, clusterStats: {} };
	return cache;
}

export function lookupPrebakedListing(bbl: string): PrebakedListingSignal | null {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return null;
	return runtimeByBbl.get(clean) ?? ensureLoaded().byBbl[clean] ?? null;
}

export function getListingsIndex(): ListingsIndexFile {
	return ensureLoaded();
}

export function getClusterListingStats(clusterId: string | null | undefined): ListingsClusterStat | null {
	if (!clusterId) return null;
	return ensureLoaded().clusterStats?.[clusterId] ?? null;
}

/**
 * Records a freshly verified live listing into the in-memory runtime overlay so
 * subsequent visitors and nearby off-market storefronts benefit immediately.
 */
export function recordLiveListingHit(entry: PrebakedListingSignal): void {
	const clean = (entry.bbl || '').split('.')[0].trim();
	if (!clean || !entry.url) return;
	if (runtimeByBbl.has(clean)) runtimeByBbl.delete(clean);
	runtimeByBbl.set(clean, { ...entry, bbl: clean });
	while (runtimeByBbl.size > MAX_RUNTIME_ENTRIES) {
		const oldest = runtimeByBbl.keys().next().value;
		if (!oldest) break;
		runtimeByBbl.delete(oldest);
	}
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const R = 6371000;
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const dLat = toRad(lat2 - lat1);
	const dLng = toRad(lng2 - lng1);
	const a =
		Math.sin(dLat / 2) * Math.sin(dLat / 2) +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
	return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function median(values: number[]): number | null {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? Math.round(sorted[mid])
		: Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Pure comp-matching helper: finds the closest active retail lease listings in the same
 * commercial cluster (or within 800m) and computes the local median asking $/SF/yr.
 */
export function computeNearbyListingComps(
	allListings: PrebakedListingSignal[],
	opts: {
		bbl: string;
		clusterId?: string | null;
		lat?: number | null;
		lng?: number | null;
		limit?: number;
		maxDistanceMeters?: number;
	}
): {
	comps: NearbyListingComp[];
	corridorMedianPsf: number | null;
	corridorListingCount: number;
} {
	const targetBbl = (opts.bbl || '').split('.')[0].trim();
	const targetCluster = opts.clusterId || null;
	const hasCoord =
		typeof opts.lat === 'number' &&
		Number.isFinite(opts.lat) &&
		typeof opts.lng === 'number' &&
		Number.isFinite(opts.lng);
	const maxDist = opts.maxDistanceMeters ?? 850;
	const limit = Math.max(1, Math.min(8, opts.limit ?? 3));

	const sameClusterPsfs: number[] = [];
	const nearbyPsfs: number[] = [];
	let corridorListingCount = 0;

	const scored: Array<{ comp: NearbyListingComp; rank: number }> = [];

	for (const item of allListings) {
		if (!item || !item.bbl || !item.url) continue;
		const cleanBbl = item.bbl.split('.')[0].trim();
		const sameCluster = Boolean(targetCluster && item.clusterId && item.clusterId === targetCluster);
		if (sameCluster) {
			corridorListingCount++;
			if (item.annualPerSqftUsd && item.annualPerSqftUsd >= 20 && item.annualPerSqftUsd <= 1500) {
				sameClusterPsfs.push(item.annualPerSqftUsd);
			}
		}

		if (cleanBbl === targetBbl) continue;

		const dist =
			hasCoord &&
			typeof item.lat === 'number' &&
			Number.isFinite(item.lat) &&
			typeof item.lng === 'number' &&
			Number.isFinite(item.lng)
				? haversineMeters(opts.lat!, opts.lng!, item.lat, item.lng)
				: null;

		if (!sameCluster && (dist == null || dist > maxDist)) continue;

		if (dist != null && dist <= maxDist && item.annualPerSqftUsd && item.annualPerSqftUsd >= 20 && item.annualPerSqftUsd <= 1500) {
			nearbyPsfs.push(item.annualPerSqftUsd);
		}

		const hasPrice = Boolean(item.monthlyRentUsd || item.annualPerSqftUsd || item.askingRent);
		const sameTaxBlock =
			/^[1-5]\d{9}$/.test(targetBbl) &&
			/^[1-5]\d{9}$/.test(cleanBbl) &&
			targetBbl.slice(0, 6) === cleanBbl.slice(0, 6);
		// Strongly prioritize priced comps so vacant storefronts get real $/SF & monthly benchmarks
		const rank =
			(hasPrice ? 0 : 750) +
			(sameTaxBlock ? -120 : 0) +
			(sameCluster ? 0 : 350) +
			(dist != null ? Math.min(dist, 2000) : 500);

		scored.push({
			rank,
			comp: {
				bbl: cleanBbl,
				address: item.address,
				borough: item.borough,
				clusterId: item.clusterId,
				askingRent: item.askingRent,
				monthlyRentUsd: item.monthlyRentUsd,
				annualPerSqftUsd: item.annualPerSqftUsd,
				sqft: item.sqft,
				broker: item.broker,
				url: item.url,
				distanceMeters: dist,
				sameCluster,
				sameTaxBlock
			}
		});
	}

	scored.sort((a, b) => a.rank - b.rank);
	const psfPool = sameClusterPsfs.length >= 2 ? sameClusterPsfs : [...sameClusterPsfs, ...nearbyPsfs];
	return {
		comps: scored.slice(0, limit).map((s) => s.comp),
		corridorMedianPsf: median(psfPool),
		corridorListingCount
	};
}

export function findNearbyListingComps(opts: {
	bbl: string;
	clusterId?: string | null;
	lat?: number | null;
	lng?: number | null;
	limit?: number;
}): {
	comps: NearbyListingComp[];
	corridorMedianPsf: number | null;
	corridorListingCount: number;
} {
	const merged = new Map<string, PrebakedListingSignal>();
	const idx = ensureLoaded();
	for (const [k, v] of Object.entries(idx.byBbl)) {
		merged.set(k, v);
	}
	for (const [k, v] of runtimeByBbl.entries()) {
		merged.set(k, v);
	}
	return computeNearbyListingComps([...merged.values()], opts);
}
