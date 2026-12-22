/**
 * Lightweight browser-side in-memory LRU/TTL cache with in-flight request deduplication
 * and an optional `shouldCache` predicate (so partial/degraded responses like
 * `dofUnavailable` can still be returned to waiting callers without poisoning the cache).
 */
export class ClientCache<T> {
	private map = new Map<string, { at: number; data: T }>();
	private inflight = new Map<string, Promise<T | null>>();
	private readonly ttlMs: number;
	private readonly maxEntries: number;
	private readonly shouldCache: (data: T) => boolean;

	constructor(
		ttlMs = 1000 * 60 * 15,
		maxEntries = 200,
		shouldCache: (data: T) => boolean = () => true
	) {
		this.ttlMs = ttlMs;
		this.maxEntries = maxEntries;
		this.shouldCache = shouldCache;
	}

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
		if (!this.shouldCache(data)) return;
		if (this.map.has(key)) this.map.delete(key);
		this.map.set(key, { at: Date.now(), data });
		while (this.map.size > this.maxEntries) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) break;
			this.map.delete(oldest);
		}
	}

	delete(key: string): void {
		this.map.delete(key);
	}

	deleteByPrefix(prefix: string): void {
		for (const k of this.map.keys()) {
			if (k === prefix || k.startsWith(`${prefix}:`)) {
				this.map.delete(k);
			}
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
				if (val !== null && this.shouldCache(val)) this.set(key, val);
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
