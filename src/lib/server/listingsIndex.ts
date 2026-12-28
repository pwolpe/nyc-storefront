import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
	ListingPricePoint,
	ListingsClusterStat,
	ListingsHistoryEntry,
	ListingsHistoryFile,
	ListingsIndexFile,
	NearbyListingComp,
	PastListingRecord,
	PrebakedListingSignal
} from '$lib/types';
import {
	computePriceDropPct,
	getAllPersistedLiveListings,
	getAllPersistedWindowSigns,
	getBuildingSqliteHistory,
	getPersistedLiveListing,
	getRecentlyRemovedBbls,
	markBblListingsRemoved,
	upsertListingSighting,
	type PersistedWindowSign
} from './listingsDb.ts';

let cache: ListingsIndexFile | null = null;
let loadAttempted = false;
let liteCache: ListingsIndexFile | null = null;
let liteLoadAttempted = false;
let historyCache: ListingsHistoryFile | null = null;
let historyLoadAttempted = false;
let staticWindowSignsCache: Record<string, PersistedWindowSign> | null = null;
let staticWindowSignsAttempted = false;
const runtimeByBbl = new Map<string, PrebakedListingSignal>();
const MAX_RUNTIME_ENTRIES = 600;

function ensureStaticWindowSignsLoaded(): Record<string, PersistedWindowSign> {
	if (staticWindowSignsCache) return staticWindowSignsCache;
	if (staticWindowSignsAttempted) return {};
	staticWindowSignsAttempted = true;
	const candidates = [
		join(process.cwd(), 'static/data/nyc-window-signs.json'),
		join(process.cwd(), 'build/client/data/nyc-window-signs.json')
	];
	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as { byBbl?: Record<string, PersistedWindowSign> };
			if (parsed && parsed.byBbl) {
				staticWindowSignsCache = parsed.byBbl;
				return staticWindowSignsCache;
			}
		} catch {
			// try next path
		}
	}
	staticWindowSignsCache = {};
	return staticWindowSignsCache;
}

function ensureHistoryLoaded(): ListingsHistoryFile {
	if (historyCache) return historyCache;
	if (historyLoadAttempted) {
		return { generatedAt: '', trackedBbls: 0, priceDropCount: 0, pastListingCount: 0, byBbl: {} };
	}
	historyLoadAttempted = true;
	const candidates = [
		join(process.cwd(), 'static/data/nyc-listings-history.json'),
		join(process.cwd(), 'build/client/data/nyc-listings-history.json')
	];
	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as ListingsHistoryFile;
			if (parsed && parsed.byBbl) {
				historyCache = parsed;
				return historyCache;
			}
		} catch {
			// try next path
		}
	}
	historyCache = { generatedAt: '', trackedBbls: 0, priceDropCount: 0, pastListingCount: 0, byBbl: {} };
	return historyCache;
}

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
	if (runtimeByBbl.has(clean)) return runtimeByBbl.get(clean) ?? null;
	const persisted = getPersistedLiveListing(clean);
	if (persisted) return persisted;
	// If this BBL was live-verified as leased/off-market in SQLite, suppress stale static index hits
	if (getRecentlyRemovedBbls().includes(clean)) return null;
	return ensureLoaded().byBbl[clean] ?? null;
}

export function getRemovedListingBbls(): string[] {
	return getRecentlyRemovedBbls();
}

export function recordLiveListingRemoved(
	bbl: string,
	fallbackEntry?: PrebakedListingSignal | null
): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return;
	const staticEntry = fallbackEntry ?? runtimeByBbl.get(clean) ?? ensureLoaded().byBbl[clean] ?? null;
	runtimeByBbl.delete(clean);
	markBblListingsRemoved(clean, staticEntry);
}

export function lookupBuildingListingHistory(bbl: string): {
	priceHistory: ListingPricePoint[];
	priceDropPct: number | null;
	pastListings: PastListingRecord[];
	windowSign: PersistedWindowSign | null;
} {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return { priceHistory: [], priceDropPct: null, pastListings: [], windowSign: null };
	const staticEntry: ListingsHistoryEntry | undefined = ensureHistoryLoaded().byBbl[clean];
	const sqlEntry = getBuildingSqliteHistory(clean);

	// Merge static + SQLite price history chronologically without duplicates
	const priceMap = new Map<string, ListingPricePoint>();
	for (const p of [...(staticEntry?.priceHistory ?? []), ...sqlEntry.priceHistory]) {
		const key = `${p.date}|${p.monthlyRentUsd ?? ''}|${p.annualPerSqftUsd ?? ''}`;
		if (!priceMap.has(key)) priceMap.set(key, p);
	}
	const priceHistory = [...priceMap.values()].sort((a, b) => a.date.localeCompare(b.date));

	// Merge static + SQLite past/removed listings deduplicated by URL
	const pastMap = new Map<string, PastListingRecord>();
	for (const p of [...(staticEntry?.pastListings ?? []), ...sqlEntry.pastListings]) {
		const key = (p.url || '').toLowerCase();
		if (key && !pastMap.has(key)) pastMap.set(key, p);
	}
	const pastListings = [...pastMap.values()]
		.sort((a, b) => (b.lastSeenAt || '').localeCompare(a.lastSeenAt || ''))
		.slice(0, 4);

	return {
		priceHistory,
		priceDropPct: computePriceDropPct(priceHistory) ?? staticEntry?.priceDropPct ?? null,
		pastListings,
		windowSign: sqlEntry.windowSign ?? ensureStaticWindowSignsLoaded()[clean] ?? null
	};
}

export function getAllWindowSignsMap(): Record<string, PersistedWindowSign> {
	const out: Record<string, PersistedWindowSign> = { ...ensureStaticWindowSignsLoaded() };
	for (const s of getAllPersistedWindowSigns()) {
		out[s.bbl] = s;
	}
	return out;
}

function ensureLiteLoaded(): ListingsIndexFile {
	if (liteCache) return liteCache;
	if (liteLoadAttempted) return ensureLoaded();
	liteLoadAttempted = true;
	const candidates = [
		join(process.cwd(), 'static/data/nyc-listings-lite.json'),
		join(process.cwd(), 'build/client/data/nyc-listings-lite.json')
	];
	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as ListingsIndexFile;
			if (parsed && parsed.byBbl) {
				liteCache = parsed;
				return liteCache;
			}
		} catch {
			// try next path
		}
	}
	return ensureLoaded();
}

export function getMergedListingsLitePayload(): ListingsIndexFile & {
	windowSigns: Record<string, PersistedWindowSign>;
	removedBbls: string[];
} {
	const base = ensureLiteLoaded();
	const liveActive = getLivePersistedListingsMap();
	const removedBbls = getRecentlyRemovedBbls();
	const mergedByBbl: Record<string, PrebakedListingSignal> = { ...base.byBbl };
	for (const rb of removedBbls) {
		if (!liveActive[rb]) delete mergedByBbl[rb];
	}
	for (const [k, v] of Object.entries(liveActive)) {
		const { specs: _s, photos: _p, altUrls: _a, priceHistory: _ph, ...lite } = v;
		mergedByBbl[k] = lite;
	}
	let withRentCount = 0;
	for (const item of Object.values(mergedByBbl)) {
		if (item.askingRent || item.monthlyRentUsd || item.annualPerSqftUsd) withRentCount++;
	}
	return {
		generatedAt: base.generatedAt || new Date().toISOString(),
		count: Object.keys(mergedByBbl).length,
		withRentCount,
		byBbl: mergedByBbl,
		clusterStats: base.clusterStats ?? {},
		windowSigns: getAllWindowSignsMap(),
		removedBbls
	};
}

export function getListingsIndex(): ListingsIndexFile {
	return ensureLoaded();
}

export function getLivePersistedListingsMap(): Record<string, PrebakedListingSignal> {
	const out: Record<string, PrebakedListingSignal> = {};
	for (const item of getAllPersistedLiveListings()) {
		out[item.bbl] = item;
	}
	for (const [k, v] of runtimeByBbl.entries()) {
		out[k] = v;
	}
	return out;
}

export function getClusterListingStats(clusterId: string | null | undefined): ListingsClusterStat | null {
	if (!clusterId) return null;
	return ensureLoaded().clusterStats?.[clusterId] ?? null;
}

/**
 * Records a freshly verified live listing into both the in-memory runtime overlay
 * and the persistent SQLite ledger on Railway's /data volume so it survives deploys.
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
	upsertListingSighting({ ...entry, bbl: clean }, 'live');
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
	for (const item of getAllPersistedLiveListings()) {
		merged.set(item.bbl, item);
	}
	for (const [k, v] of runtimeByBbl.entries()) {
		merged.set(k, v);
	}
	return computeNearbyListingComps([...merged.values()], opts);
}
