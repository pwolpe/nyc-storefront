import { browser } from '$app/environment';
import type { ClosingsIndexFile, LiveReconciliation, OpeningsIndexFile } from '$lib/types';

/**
 * Shared non-blocking client store for post-DOF openings/closings filings and live
 * verified reconciliations (reopened / demolished / redevelopment / closed).
 *
 * Loading these lazily off the root +layout.ts critical path keeps first paint fast
 * while keeping every page (City Map, Cluster, Block, Building) reactively in sync.
 */
class LiveSignalsStore {
	openings = $state<OpeningsIndexFile | null>(null);
	closings = $state<ClosingsIndexFile | null>(null);
	liveReconciliations = $state<Record<string, LiveReconciliation>>({});
	loadedOpenings = $state(false);
	loadedClosings = $state(false);
	loadedLive = $state(false);

	private openingsPromise: Promise<void> | null = null;
	private closingsPromise: Promise<void> | null = null;
	private livePromise: Promise<void> | null = null;
	private liveFetchedAt = 0;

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
				r.ok ? (r.json() as Promise<{ byBbl?: Record<string, LiveReconciliation> }>) : null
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

		this.closingsPromise = fetchFn('/data/nyc-closings-index.json', {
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

	ensureAll(fetchFn: typeof fetch = fetch): void {
		if (!browser) return;
		void this.ensureOpenings(fetchFn);
		void this.ensureClosings(fetchFn);
		void this.ensureLiveReconciliations(fetchFn);
	}

	record(rec: LiveReconciliation | null | undefined): void {
		if (!rec?.bbl) return;
		const clean = rec.bbl.split('.')[0].trim();
		if (!clean) return;
		this.liveReconciliations = {
			...this.liveReconciliations,
			[clean]: { ...rec, bbl: clean }
		};
	}

	remove(bbl: string | null | undefined): void {
		if (!bbl) return;
		const clean = bbl.split('.')[0].trim();
		if (!clean || !(clean in this.liveReconciliations)) return;
		const next = { ...this.liveReconciliations };
		delete next[clean];
		this.liveReconciliations = next;
	}
}

export const liveSignals = new LiveSignalsStore();
