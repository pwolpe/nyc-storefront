/**
 * Persistent SQLite longitudinal store for commercial retail lease listings,
 * asking-rent price history (price drops), past/removed listings, and Street View
 * "For Lease" window-sign sightings.
 *
 * Uses Node's built-in `node:sqlite` (`DatabaseSync`, zero native npm deps) with
 * WAL mode on Railway's `/data` volume (`CACHE_DIR/listings.sqlite`). Gracefully
 * degrades to an in-memory map if `node:sqlite` or a writable disk is unavailable.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type {
	ListingPricePoint,
	PastListingRecord,
	PrebakedListingSignal
} from '$lib/types';

export interface PersistedWindowSign {
	bbl: string;
	address: string | null;
	borough: string | null;
	clusterId: string | null;
	signageText: string;
	captureDate: string | null;
	observedAt: string;
}

interface SqliteStatement {
	run(...params: unknown[]): unknown;
	get(...params: unknown[]): Record<string, unknown> | undefined;
	all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
	exec(sql: string): void;
	prepare(sql: string): SqliteStatement;
	close(): void;
}

let dbInstance: SqliteDatabase | null = null;
let dbInitAttempted = false;

// In-memory fallback when sqlite isn't available
const memListings = new Map<string, PrebakedListingSignal>();
const memRemovedBbls = new Set<string>();
const memSigns = new Map<string, PersistedWindowSign>();

// Process-level read caches for SQLite reads (invalidated strictly on writes, bypassed when dbOverride is set)
let cachedActiveListings: PrebakedListingSignal[] | null = null;
let cachedRemovedBbls: string[] | null = null;
let cachedWindowSigns: PersistedWindowSign[] | null = null;

function invalidateReadCaches(): void {
	cachedActiveListings = null;
	cachedRemovedBbls = null;
	cachedWindowSigns = null;
}

function getDb(overridePath?: string): SqliteDatabase | null {
	if (overridePath) {
		return openSqliteAt(overridePath);
	}
	if (dbInstance) return dbInstance;
	if (dbInitAttempted) return null;
	dbInitAttempted = true;

	try {
		const dir = process.env.CACHE_DIR || '/tmp/nycstorefront-cache';
		mkdirSync(dir, { recursive: true });
		dbInstance = openSqliteAt(join(dir, 'listings.sqlite'));
		return dbInstance;
	} catch {
		return null;
	}
}

export function openSqliteAt(filePath: string): SqliteDatabase | null {
	try {
		const req = createRequire(import.meta.url);
		const mod = req('node:sqlite') as { DatabaseSync?: new (p: string) => SqliteDatabase };
		if (!mod?.DatabaseSync) return null;
		const db = new mod.DatabaseSync(filePath);
		db.exec(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = NORMAL;
			CREATE TABLE IF NOT EXISTS listings (
				bbl TEXT NOT NULL,
				url TEXT NOT NULL,
				address TEXT,
				borough TEXT,
				cluster_id TEXT,
				lat REAL,
				lng REAL,
				broker TEXT,
				source TEXT NOT NULL DEFAULT 'live',
				status TEXT NOT NULL DEFAULT 'active',
				asking_rent TEXT,
				monthly_rent_usd INTEGER,
				annual_psf_usd INTEGER,
				sqft INTEGER,
				photo_url TEXT,
				vented_for_food INTEGER,
				payload_json TEXT,
				first_seen_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				removed_at TEXT,
				PRIMARY KEY (bbl, url)
			);
			CREATE INDEX IF NOT EXISTS idx_listings_bbl_status ON listings(bbl, status);
			CREATE INDEX IF NOT EXISTS idx_listings_cluster ON listings(cluster_id, status);
			CREATE TABLE IF NOT EXISTS price_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				bbl TEXT NOT NULL,
				url TEXT NOT NULL,
				observed_at TEXT NOT NULL,
				asking_rent TEXT,
				monthly_rent_usd INTEGER,
				annual_psf_usd INTEGER
			);
			CREATE INDEX IF NOT EXISTS idx_price_events_bbl ON price_events(bbl, observed_at);
			CREATE TABLE IF NOT EXISTS window_signs (
				bbl TEXT PRIMARY KEY,
				address TEXT,
				borough TEXT,
				cluster_id TEXT,
				signage_text TEXT NOT NULL,
				capture_date TEXT,
				observed_at TEXT NOT NULL
			);
		`);
		return db;
	} catch {
		return null;
	}
}

export function computePriceDropPct(points: ListingPricePoint[]): number | null {
	if (!points || points.length < 2) return null;
	const firstPt = points[0];
	const lastPt = points[points.length - 1];
	if (firstPt.date && lastPt.date && firstPt.date === lastPt.date) return null;
	// Prefer per-SF rate when both endpoints have it (immune to ground-vs-total SF basis drift)
	const psfPts = points.filter((p) => typeof p.annualPerSqftUsd === 'number' && p.annualPerSqftUsd > 0);
	if (psfPts.length >= 2) {
		const first = psfPts[0].annualPerSqftUsd!;
		const last = psfPts[psfPts.length - 1].annualPerSqftUsd!;
		const pct = Math.round(((last - first) / first) * 100);
		return pct <= -3 ? pct : null;
	}
	const monthlyPts = points.filter((p) => typeof p.monthlyRentUsd === 'number' && p.monthlyRentUsd > 0);
	if (monthlyPts.length >= 2) {
		const first = monthlyPts[0].monthlyRentUsd!;
		const last = monthlyPts[monthlyPts.length - 1].monthlyRentUsd!;
		const pct = Math.round(((last - first) / first) * 100);
		return pct <= -3 ? pct : null;
	}
	return null;
}

export function upsertListingSighting(
	entry: PrebakedListingSignal,
	source: 'prescan' | 'live' = 'live',
	dbOverride?: SqliteDatabase | null
): void {
	const cleanBbl = (entry.bbl || '').split('.')[0].trim();
	if (!cleanBbl || !entry.url) return;
	const nowIso = new Date().toISOString();

	memListings.set(cleanBbl, { ...entry, bbl: cleanBbl });
	memRemovedBbls.delete(cleanBbl);
	if (dbOverride === undefined) invalidateReadCaches();

	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (!db) return;

	try {
		const existing = db
			.prepare('SELECT first_seen_at, monthly_rent_usd, annual_psf_usd, asking_rent FROM listings WHERE bbl = ? AND url = ?')
			.get(cleanBbl, entry.url) as
			| {
					first_seen_at?: string;
					monthly_rent_usd?: number | null;
					annual_psf_usd?: number | null;
					asking_rent?: string | null;
			  }
			| undefined;

		const firstSeenAt = existing?.first_seen_at || entry.firstSeenAt || entry.discoveredAt || nowIso;

		db.prepare(`
			INSERT INTO listings (
				bbl, url, address, borough, cluster_id, lat, lng, broker, source, status,
				asking_rent, monthly_rent_usd, annual_psf_usd, sqft, photo_url, vented_for_food,
				payload_json, first_seen_at, last_seen_at, removed_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
			ON CONFLICT(bbl, url) DO UPDATE SET
				address = COALESCE(excluded.address, listings.address),
				borough = COALESCE(excluded.borough, listings.borough),
				cluster_id = COALESCE(excluded.cluster_id, listings.cluster_id),
				lat = COALESCE(excluded.lat, listings.lat),
				lng = COALESCE(excluded.lng, listings.lng),
				broker = COALESCE(excluded.broker, listings.broker),
				source = excluded.source,
				status = 'active',
				asking_rent = COALESCE(excluded.asking_rent, listings.asking_rent),
				monthly_rent_usd = COALESCE(excluded.monthly_rent_usd, listings.monthly_rent_usd),
				annual_psf_usd = COALESCE(excluded.annual_psf_usd, listings.annual_psf_usd),
				sqft = COALESCE(excluded.sqft, listings.sqft),
				photo_url = COALESCE(excluded.photo_url, listings.photo_url),
				vented_for_food = COALESCE(excluded.vented_for_food, listings.vented_for_food),
				payload_json = excluded.payload_json,
				last_seen_at = excluded.last_seen_at,
				removed_at = NULL
		`).run(
			cleanBbl,
			entry.url,
			entry.address || null,
			entry.borough || null,
			entry.clusterId || null,
			entry.lat ?? null,
			entry.lng ?? null,
			entry.broker || null,
			source,
			entry.askingRent || null,
			entry.monthlyRentUsd ?? null,
			entry.annualPerSqftUsd ?? null,
			entry.sqft ?? null,
			entry.photoUrl || null,
			entry.ventedForFood === true ? 1 : entry.ventedForFood === false ? 0 : null,
			JSON.stringify({ ...entry, bbl: cleanBbl }),
			firstSeenAt,
			nowIso
		);

		// Log a price event on first priced sighting or whenever the asking rent changes
		const hasPrice = Boolean(entry.askingRent || entry.monthlyRentUsd || entry.annualPerSqftUsd);
		const priceChanged =
			!existing ||
			(entry.monthlyRentUsd != null && existing.monthly_rent_usd !== entry.monthlyRentUsd) ||
			(entry.annualPerSqftUsd != null && existing.annual_psf_usd !== entry.annualPerSqftUsd);
		if (hasPrice && priceChanged) {
			const observedDate = (entry.discoveredAt || nowIso).slice(0, 10);
			db.prepare(
				'INSERT INTO price_events (bbl, url, observed_at, asking_rent, monthly_rent_usd, annual_psf_usd) VALUES (?, ?, ?, ?, ?, ?)'
			).run(
				cleanBbl,
				entry.url,
				observedDate,
				entry.askingRent || null,
				entry.monthlyRentUsd ?? null,
				entry.annualPerSqftUsd ?? null
			);
		}
	} catch {
		// Non-fatal persistence error
	}
}

export function markListingRemoved(
	bbl: string,
	url: string,
	dbOverride?: SqliteDatabase | null
): void {
	const cleanBbl = (bbl || '').split('.')[0].trim();
	if (!cleanBbl || !url) return;
	const nowIso = new Date().toISOString();
	memListings.delete(cleanBbl);
	memRemovedBbls.add(cleanBbl);
	if (dbOverride === undefined) invalidateReadCaches();
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (!db) return;
	try {
		db.prepare(
			"UPDATE listings SET status = 'removed', removed_at = COALESCE(removed_at, ?) WHERE bbl = ? AND url = ?"
		).run(nowIso, cleanBbl, url);
	} catch {
		// Non-fatal
	}
}

/**
 * Marks all listings for a BBL as removed/leased in SQLite (inserting an archived
 * tombstone row from `fallbackEntry` if the listing previously only lived in static JSON).
 */
export function markBblListingsRemoved(
	bbl: string,
	fallbackEntry?: PrebakedListingSignal | null,
	dbOverride?: SqliteDatabase | null
): void {
	const cleanBbl = (bbl || '').split('.')[0].trim();
	if (!cleanBbl) return;
	const nowIso = new Date().toISOString();
	memListings.delete(cleanBbl);
	memRemovedBbls.add(cleanBbl);
	if (dbOverride === undefined) invalidateReadCaches();
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (!db) return;
	try {
		db.prepare(
			"UPDATE listings SET status = 'removed', removed_at = COALESCE(removed_at, ?) WHERE bbl = ? AND status = 'active'"
		).run(nowIso, cleanBbl);
		if (fallbackEntry?.url) {
			db.prepare(`
				INSERT INTO listings (
					bbl, url, address, borough, cluster_id, lat, lng, broker, source, status,
					asking_rent, monthly_rent_usd, annual_psf_usd, sqft, photo_url, vented_for_food,
					payload_json, first_seen_at, last_seen_at, removed_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'prescan', 'removed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(bbl, url) DO UPDATE SET
					status = 'removed',
					removed_at = COALESCE(listings.removed_at, excluded.removed_at)
			`).run(
				cleanBbl,
				fallbackEntry.url,
				fallbackEntry.address || null,
				fallbackEntry.borough || null,
				fallbackEntry.clusterId || null,
				fallbackEntry.lat ?? null,
				fallbackEntry.lng ?? null,
				fallbackEntry.broker || null,
				fallbackEntry.askingRent || null,
				fallbackEntry.monthlyRentUsd ?? null,
				fallbackEntry.annualPerSqftUsd ?? null,
				fallbackEntry.sqft ?? null,
				fallbackEntry.photoUrl || null,
				fallbackEntry.ventedForFood === true ? 1 : fallbackEntry.ventedForFood === false ? 0 : null,
				JSON.stringify({ ...fallbackEntry, bbl: cleanBbl }),
				fallbackEntry.firstSeenAt || fallbackEntry.discoveredAt || nowIso,
				fallbackEntry.discoveredAt || nowIso,
				nowIso
			);
		}
	} catch {
		// Non-fatal
	}
}

/**
 * Returns BBLs whose latest listing record in SQLite is marked `removed` (leased/off-market)
 * with no active listing newer than the removal, so static JSON overlays immediately hide them.
 */
export function getRecentlyRemovedBbls(dbOverride?: SqliteDatabase | null): string[] {
	if (dbOverride === undefined && cachedRemovedBbls !== null) {
		return cachedRemovedBbls;
	}
	const removed = new Set<string>(memRemovedBbls);
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (db) {
		try {
			const rows = db
				.prepare(`
					SELECT bbl FROM listings
					GROUP BY bbl
					HAVING SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) = 0
					   AND SUM(CASE WHEN status = 'removed' THEN 1 ELSE 0 END) > 0
					LIMIT 1500
				`)
				.all() as Array<{ bbl: string }>;
			for (const r of rows) {
				if (r.bbl) removed.add(r.bbl);
			}
			// Any BBL that currently has an active row in SQLite is NOT removed
			const activeRows = db
				.prepare("SELECT DISTINCT bbl FROM listings WHERE status = 'active'")
				.all() as Array<{ bbl: string }>;
			for (const r of activeRows) {
				if (r.bbl) removed.delete(r.bbl);
			}
		} catch {
			// fallback to memory set
		}
	}
	const out = [...removed];
	if (dbOverride === undefined) cachedRemovedBbls = out;
	return out;
}

export function recordWindowSignSighting(
	opts: {
		bbl: string;
		address?: string | null;
		borough?: string | null;
		clusterId?: string | null;
		signageText: string;
		captureDate?: string | null;
	},
	dbOverride?: SqliteDatabase | null
): void {
	const cleanBbl = (opts.bbl || '').split('.')[0].trim();
	const text = (opts.signageText || '').trim().slice(0, 140);
	if (!cleanBbl || text.length < 4) return;
	const nowIso = new Date().toISOString();
	const rec: PersistedWindowSign = {
		bbl: cleanBbl,
		address: opts.address || null,
		borough: opts.borough || null,
		clusterId: opts.clusterId || null,
		signageText: text,
		captureDate: opts.captureDate || null,
		observedAt: nowIso
	};
	memSigns.set(cleanBbl, rec);
	if (dbOverride === undefined) invalidateReadCaches();

	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (!db) return;
	try {
		db.prepare(`
			INSERT INTO window_signs (bbl, address, borough, cluster_id, signage_text, capture_date, observed_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(bbl) DO UPDATE SET
				address = COALESCE(excluded.address, window_signs.address),
				borough = COALESCE(excluded.borough, window_signs.borough),
				cluster_id = COALESCE(excluded.cluster_id, window_signs.cluster_id),
				signage_text = excluded.signage_text,
				capture_date = COALESCE(excluded.capture_date, window_signs.capture_date),
				observed_at = excluded.observed_at
		`).run(
			rec.bbl,
			rec.address,
			rec.borough,
			rec.clusterId,
			rec.signageText,
			rec.captureDate,
			rec.observedAt
		);
	} catch {
		// Non-fatal
	}
}

export function getPersistedLiveListing(
	bbl: string,
	dbOverride?: SqliteDatabase | null
): PrebakedListingSignal | null {
	const cleanBbl = (bbl || '').split('.')[0].trim();
	if (!cleanBbl) return null;
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (db) {
		try {
			const row = db
				.prepare(
					"SELECT payload_json, first_seen_at FROM listings WHERE bbl = ? AND status = 'active' ORDER BY last_seen_at DESC LIMIT 1"
				)
				.get(cleanBbl) as { payload_json?: string; first_seen_at?: string } | undefined;
			if (row?.payload_json) {
				const parsed = JSON.parse(row.payload_json) as PrebakedListingSignal;
				const priceRows = db
					.prepare(
						'SELECT observed_at, asking_rent, monthly_rent_usd, annual_psf_usd FROM price_events WHERE bbl = ? ORDER BY observed_at ASC, id ASC LIMIT 24'
					)
					.all(cleanBbl) as Array<{
					observed_at: string;
					asking_rent: string | null;
					monthly_rent_usd: number | null;
					annual_psf_usd: number | null;
				}>;
				const priceHistory: ListingPricePoint[] = priceRows.map((r) => ({
					date: r.observed_at,
					askingRent: r.asking_rent,
					monthlyRentUsd: r.monthly_rent_usd,
					annualPerSqftUsd: r.annual_psf_usd
				}));
				const priceDropPct = computePriceDropPct(priceHistory) ?? parsed.priceDropPct ?? null;
				return {
					...parsed,
					firstSeenAt: row.first_seen_at || parsed.firstSeenAt,
					...(priceDropPct != null ? { priceDropPct } : {}),
					...(priceHistory.length >= 2 ? { priceHistory } : {})
				};
			}
		} catch {
			// fallback
		}
	}
	return memListings.get(cleanBbl) ?? null;
}

export function getAllPersistedLiveListings(
	dbOverride?: SqliteDatabase | null
): PrebakedListingSignal[] {
	if (dbOverride === undefined && cachedActiveListings !== null) {
		return cachedActiveListings;
	}
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (db) {
		try {
			const rows = db
				.prepare(
					"SELECT payload_json, first_seen_at FROM listings WHERE status = 'active' ORDER BY last_seen_at DESC LIMIT 1500"
				)
				.all() as Array<{ payload_json?: string; first_seen_at?: string }>;
			const out: PrebakedListingSignal[] = [];
			const seen = new Set<string>();
			for (const r of rows) {
				if (!r.payload_json) continue;
				try {
					const parsed = JSON.parse(r.payload_json) as PrebakedListingSignal;
					if (parsed.bbl && !seen.has(parsed.bbl)) {
						seen.add(parsed.bbl);
						out.push({ ...parsed, firstSeenAt: r.first_seen_at || parsed.firstSeenAt });
					}
				} catch {
					// skip corrupt row
				}
			}
			if (dbOverride === undefined) cachedActiveListings = out;
			return out;
		} catch {
			// fallback
		}
	}
	const memOut = [...memListings.values()];
	if (dbOverride === undefined) cachedActiveListings = memOut;
	return memOut;
}

export function getBuildingSqliteHistory(
	bbl: string,
	dbOverride?: SqliteDatabase | null
): {
	priceHistory: ListingPricePoint[];
	priceDropPct: number | null;
	pastListings: PastListingRecord[];
	windowSign: PersistedWindowSign | null;
} {
	const cleanBbl = (bbl || '').split('.')[0].trim();
	if (!cleanBbl) {
		return { priceHistory: [], priceDropPct: null, pastListings: [], windowSign: null };
	}
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (!db) {
		return {
			priceHistory: [],
			priceDropPct: null,
			pastListings: [],
			windowSign: memSigns.get(cleanBbl) ?? null
		};
	}

	try {
		const priceRows = db
			.prepare(
				'SELECT observed_at, asking_rent, monthly_rent_usd, annual_psf_usd FROM price_events WHERE bbl = ? ORDER BY observed_at ASC, id ASC LIMIT 24'
			)
			.all(cleanBbl) as Array<{
			observed_at: string;
			asking_rent: string | null;
			monthly_rent_usd: number | null;
			annual_psf_usd: number | null;
		}>;
		const priceHistory: ListingPricePoint[] = priceRows.map((r) => ({
			date: r.observed_at,
			askingRent: r.asking_rent,
			monthlyRentUsd: r.monthly_rent_usd,
			annualPerSqftUsd: r.annual_psf_usd
		}));

		const pastRows = db
			.prepare(
				"SELECT url, broker, asking_rent, monthly_rent_usd, annual_psf_usd, sqft, payload_json, first_seen_at, last_seen_at, removed_at FROM listings WHERE bbl = ? AND status = 'removed' ORDER BY last_seen_at DESC LIMIT 4"
			)
			.all(cleanBbl) as Array<{
			url: string;
			broker: string | null;
			asking_rent: string | null;
			monthly_rent_usd: number | null;
			annual_psf_usd: number | null;
			sqft: number | null;
			payload_json: string | null;
			first_seen_at: string;
			last_seen_at: string;
			removed_at: string | null;
		}>;

		const pastListings: PastListingRecord[] = pastRows.map((r) => {
			let summary: string | null = null;
			if (r.payload_json) {
				try {
					const p = JSON.parse(r.payload_json) as PrebakedListingSignal;
					summary = p.specs?.summary || p.snippet || null;
				} catch {
					// ignore
				}
			}
			return {
				url: r.url,
				broker: r.broker,
				askingRent: r.asking_rent,
				monthlyRentUsd: r.monthly_rent_usd,
				annualPerSqftUsd: r.annual_psf_usd,
				sqft: r.sqft,
				summary,
				firstSeenAt: r.first_seen_at,
				lastSeenAt: r.last_seen_at,
				removedAt: r.removed_at
			};
		});

		const signRow = db
			.prepare(
				'SELECT bbl, address, borough, cluster_id, signage_text, capture_date, observed_at FROM window_signs WHERE bbl = ?'
			)
			.get(cleanBbl) as
			| {
					bbl: string;
					address: string | null;
					borough: string | null;
					cluster_id: string | null;
					signage_text: string;
					capture_date: string | null;
					observed_at: string;
			  }
			| undefined;

		const windowSign: PersistedWindowSign | null = signRow
			? {
					bbl: signRow.bbl,
					address: signRow.address,
					borough: signRow.borough,
					clusterId: signRow.cluster_id,
					signageText: signRow.signage_text,
					captureDate: signRow.capture_date,
					observedAt: signRow.observed_at
				}
			: memSigns.get(cleanBbl) ?? null;

		return {
			priceHistory,
			priceDropPct: computePriceDropPct(priceHistory),
			pastListings,
			windowSign
		};
	} catch {
		return {
			priceHistory: [],
			priceDropPct: null,
			pastListings: [],
			windowSign: memSigns.get(cleanBbl) ?? null
		};
	}
}

export function getAllPersistedWindowSigns(
	dbOverride?: SqliteDatabase | null
): PersistedWindowSign[] {
	if (dbOverride === undefined && cachedWindowSigns !== null) {
		return cachedWindowSigns;
	}
	const byBbl = new Map<string, PersistedWindowSign>();
	for (const [k, v] of memSigns.entries()) byBbl.set(k, v);
	const db = dbOverride !== undefined ? dbOverride : getDb();
	if (db) {
		try {
			const rows = db
				.prepare(
					'SELECT bbl, address, borough, cluster_id, signage_text, capture_date, observed_at FROM window_signs ORDER BY observed_at DESC LIMIT 1500'
				)
				.all() as Array<{
				bbl: string;
				address: string | null;
				borough: string | null;
				cluster_id: string | null;
				signage_text: string;
				capture_date: string | null;
				observed_at: string;
			}>;
			for (const r of rows) {
				byBbl.set(r.bbl, {
					bbl: r.bbl,
					address: r.address,
					borough: r.borough,
					clusterId: r.cluster_id,
					signageText: r.signage_text,
					captureDate: r.capture_date,
					observedAt: r.observed_at
				});
			}
		} catch {
			// fallback to memory map
		}
	}
	const out = [...byBbl.values()];
	if (dbOverride === undefined) cachedWindowSigns = out;
	return out;
}
