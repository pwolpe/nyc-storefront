import { browser } from '$app/environment';
import type {
	ClosingsIndexFile,
	ListingsIndexFile,
	LiveReconciliation,
	OpeningsIndexFile
} from '$lib/types';
import type { LivePulseResponse } from '$lib/server/pulseIndex';

/**
 * Shared non-blocking client store for post-DOF openings/closings filings, live
 * verified reconciliations (reopened / demolished / redevelopment / closed),
 * pre-scanned NYC retail lease listings, and the citywide `/api/live-pulse` rollup.
 *
 * Loading these lazily off the root +layout.ts critical path keeps first paint fast
 * while keeping every page (City Map, Cluster, Block, Building, Pulse, Trends)
 * mathematically in sync.
 */
export interface LiveWindowSign {
	bbl: string;
	address: string | null;
	borough: string | null;
	clusterId: string | null;
	signageText: string;
	captureDate: string | null;
	observedAt: string;
}

class LiveSignalsStore {
	openings = $state<OpeningsIndexFile | null>(null);
	closings = $state<ClosingsIndexFile | null>(null);
	listings = $state<ListingsIndexFile | null>(null);
	windowSigns = $state<Record<string, LiveWindowSign>>({});
	liveReconciliations = $state<Record<string, LiveReconciliation>>({});
	livePulse = $state<LivePulseResponse | null>(null);
	loadedOpenings = $state(false);
	loadedClosings = $state(false);
	loadedListings = $state(false);
	loadedLive = $state(false);
	loadedPulse = $state(false);

	private openingsPromise: Promise<void> | null = null;
	private closingsPromise: Promise<void> | null = null;
	private listingsPromise: Promise<void> | null = null;
	private livePromise: Promise<void> | null = null;
	private pulsePromise: Promise<void> | null = null;
	private liveFetchedAt = 0;
	private pulseFetchedAt = 0;

	ensureOpenings(fetchFn: typeof fetch = fetch): Promise<void> {
		if (!browser) return Promise.resolve();
		if (this.loadedOpenings) return Promise.resolve();
		if (this.openingsPromise) return this.openingsPromise;

		this.openingsPromise = fetchFn('/data/nyc-openings-index.json', {
			priority: 'low' as RequestPriority
		})
			.then((r) => (r.ok ? (r.json() as Promise<OpeningsIndexFile>) : null))
			.then((data) => {
				if (data) this.openings = data;
				this.loadedOpenings = true;
			})
			.catch(() => {
				this.loadedOpenings = true;
			})
			.finally(() => {
				this.openingsPromise = null;
			});

		return this.openingsPromise;
	}

	ensureLiveReconciliations(fetchFn: typeof fetch = fetch, force = false): Promise<void> {
		if (!browser) return Promise.resolve();
		const FRESH_MS = 1000 * 60 * 2;
		if (!force && this.loadedLive && Date.now() - this.liveFetchedAt < FRESH_MS) {
			return Promise.resolve();
		}
		if (this.livePromise) return this.livePromise;

		this.livePromise = fetchFn('/api/live-reconciliations', {
			priority: 'low' as RequestPriority
		})
			.then((r) =>
				r.ok
					? (r.json() as Promise<{
							byBbl?: Record<string, LiveReconciliation>;
						}>)
					: null
			)
			.then((parsed) => {
				if (parsed?.byBbl) {
					// Preserve any client-recorded discoveries made during this session
					this.liveReconciliations = {
						...parsed.byBbl,
						...this.liveReconciliations
					};
				}
				this.loadedLive = true;
				this.liveFetchedAt = Date.now();
			})
			.catch(() => {
				this.loadedLive = true;
			})
			.finally(() => {
				this.livePromise = null;
			});

		return this.livePromise;
	}

	ensureClosings(fetchFn: typeof fetch = fetch): Promise<void> {
		if (!browser) return Promise.resolve();
		if (this.loadedClosings) return Promise.resolve();
		if (this.closingsPromise) return this.closingsPromise;

		this.closingsPromise = fetchFn('/data/nyc-closings-index.json?v=2', {
			cache: 'no-cache',
			priority: 'low' as RequestPriority
		})
			.then((r) => (r.ok ? (r.json() as Promise<ClosingsIndexFile>) : null))
			.then((data) => {
				if (data) this.closings = data;
				this.loadedClosings = true;
			})
			.catch(() => {
				this.loadedClosings = true;
			})
			.finally(() => {
				this.closingsPromise = null;
			});

		return this.closingsPromise;
	}

	ensurePulse(fetchFn: typeof fetch = fetch, force = false): Promise<void> {
		if (!browser) return Promise.resolve();
		const FRESH_MS = 1000 * 60 * 3;
		if (!force && this.loadedPulse && Date.now() - this.pulseFetchedAt < FRESH_MS) {
			return Promise.resolve();
		}
		if (this.pulsePromise && !force) return this.pulsePromise;

		this.pulsePromise = fetchFn('/api/live-pulse', {
			priority: 'low' as RequestPriority
		})
			.then((r) => (r.ok ? (r.json() as Promise<LivePulseResponse>) : null))
			.then((data) => {
				if (data) this.livePulse = data;
				this.loadedPulse = true;
				this.pulseFetchedAt = Date.now();
			})
			.catch(() => {
				this.loadedPulse = true;
			})
			.finally(() => {
				this.pulsePromise = null;
			});

		return this.pulsePromise;
	}

	ensureListings(fetchFn: typeof fetch = fetch): Promise<void> {
		if (!browser) return Promise.resolve();
		if (this.loadedListings) return Promise.resolve();
		if (this.listingsPromise) return this.listingsPromise;

		this.listingsPromise = Promise.all([
			fetchFn('/data/nyc-listings-lite.json', {
				priority: 'low' as RequestPriority
			})
				.then((r) =>
					r.ok
						? (r.json() as Promise<ListingsIndexFile>)
						: fetchFn('/data/nyc-listings-index.json', {
								priority: 'low' as RequestPriority
							}).then((r2) => (r2.ok ? (r2.json() as Promise<ListingsIndexFile>) : null))
				)
				.catch(() => null),
			fetchFn('/api/storefront-listing?live=1', {
				priority: 'low' as RequestPriority
			})
				.then((r) =>
					r.ok
						? (r.json() as Promise<{
								byBbl?: ListingsIndexFile['byBbl'];
								windowSigns?: Record<string, LiveWindowSign>;
								removedBbls?: string[];
							}>)
						: null
				)
				.catch(() => null)
		])
			.then(([staticData, liveOverlay]) => {
				if (liveOverlay?.windowSigns) {
					this.windowSigns = liveOverlay.windowSigns;
				}
				if (staticData || liveOverlay?.byBbl) {
					const mergedByBbl = {
						...(staticData?.byBbl ?? {}),
						...(liveOverlay?.byBbl ?? {})
					};
					// Strip any BBL live-verified as leased / off-market in SQLite
					if (Array.isArray(liveOverlay?.removedBbls)) {
						const liveActive = liveOverlay?.byBbl ?? {};
						for (const rb of liveOverlay.removedBbls) {
							if (!liveActive[rb]) delete mergedByBbl[rb];
						}
					}
					let withRentCount = 0;
					for (const item of Object.values(mergedByBbl)) {
						if (item.askingRent || item.monthlyRentUsd || item.annualPerSqftUsd) {
							withRentCount++;
						}
					}
					this.listings = {
						generatedAt: staticData?.generatedAt ?? new Date().toISOString(),
						count: Object.keys(mergedByBbl).length,
						withRentCount,
						byBbl: mergedByBbl,
						clusterStats: staticData?.clusterStats ?? {}
					};
				}
				this.loadedListings = true;
			})
			.catch(() => {
				this.loadedListings = true;
			})
			.finally(() => {
				this.listingsPromise = null;
			});

		return this.listingsPromise;
	}

	ensureAll(fetchFn: typeof fetch = fetch): void {
		if (!browser) return;
		void this.ensureOpenings(fetchFn);
		void this.ensureClosings(fetchFn);
		void this.ensureListings(fetchFn);
		void this.ensureLiveReconciliations(fetchFn);
		void this.ensurePulse(fetchFn);
	}

	record(rec: LiveReconciliation | null | undefined): void {
		if (!rec?.bbl) return;
		const clean = rec.bbl.split('.')[0].trim();
		if (!clean) return;
		this.liveReconciliations = {
			...this.liveReconciliations,
			[clean]: { ...rec, bbl: clean }
		};
		// Refresh citywide pulse rollup so Map, Pulse, Trends & Cluster comparisons stay in sync
		void this.ensurePulse(fetch, true);
	}

	markListingRemoved(bbl: string | null | undefined): void {
		if (!bbl || !this.listings?.byBbl) return;
		const clean = bbl.split('.')[0].trim();
		if (!clean || !(clean in this.listings.byBbl)) return;
		const nextByBbl = { ...this.listings.byBbl };
		delete nextByBbl[clean];
		let withRentCount = 0;
		for (const item of Object.values(nextByBbl)) {
			if (item.askingRent || item.monthlyRentUsd || item.annualPerSqftUsd) withRentCount++;
		}
		this.listings = {
			...this.listings,
			count: Object.keys(nextByBbl).length,
			withRentCount,
			byBbl: nextByBbl
		};
	}

	remove(bbl: string | null | undefined): void {
		if (!bbl) return;
		const clean = bbl.split('.')[0].trim();
		if (!clean || !(clean in this.liveReconciliations)) return;
		const next = { ...this.liveReconciliations };
		delete next[clean];
		this.liveReconciliations = next;
		void this.ensurePulse(fetch, true);
	}
}

export const liveSignals = new LiveSignalsStore();
