import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlockTenantInfo, DiningRadarItem, TenantRecord, TenantRelocationLink } from '$lib/types';
import {
	cleanPlaceDisplayName,
	foldTenantName,
	isGenericStorefrontName,
	isPlaceVerifiedGroundFloor,
	tenantNamesMatch
} from '$lib/tenantStatus';
import { isRealGroundFloorPlace } from '$lib/stackingPlan';
import { lotTruthCache } from './briefCache';
import { expandCondoRelatedBbls } from './condoUnitsIndex';
import { getDiningHonorsIndex } from './diningHonorsIndex';
import { getDiningRadarIndex } from './diningRadarIndex';
import { buildingHref } from '$lib/urls';
import { getBblLocationMap } from './pulseIndex';

type CompactTenantSource = 'R' | 'L' | 'D' | 'G' | 'C';
type CompactTenantTuple = [string, string, CompactTenantSource, 'a' | 'r' | 'f', string];

const SOURCE_CODE_MAP: Record<CompactTenantSource, TenantRecord['source']> = {
	R: 'DOHMH',
	L: 'DCWP',
	D: 'DINING_OUT',
	G: 'NYS_AG',
	C: 'OCM'
};

const GENERIC_RELOCATION_NAME_RE =
	/^(?:pizza|pizzeria|deli|bakery|cafe|coffee|restaurant|bar|grill|kitchen|market|grocery|bodega|cleaners|laundromat|pharmacy|salon|barber|spa|nails|wine|liquor|smoke\s*shop|starbucks|dunkin|subway|mcdonalds|chipotle|sweetgreen|cvs|duane\s*reade|walgreens|chase|citibank|bank\s*of\s*america|td\s*bank|pret\s*a\s*manger|blank\s*street|joe\s*and\s*the\s*juice|van\s*leeuwen|dig|cava|shake\s*shack|just\s*salad|gregorys\s*coffee|blue\s*bottle|peets|domino|papa\s*johns|popeyes|wendys|burger\s*king|kfc|taco\s*bell|five\s*guys|panda\s*express|nypd|usps|fedex|ups)$/i;

let indexByBbl: Record<string, CompactTenantTuple[]> | null = null;
let loadAttempted = false;

interface ActiveNameEntry {
	bbl: string;
	name: string;
}

let activeByFoldedName: Map<string, ActiveNameEntry[]> | null = null;

function ensureLoaded(): Record<string, CompactTenantTuple[]> {
	if (indexByBbl) return indexByBbl;
	if (loadAttempted) return {};
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-tenants-index.json'),
		join(process.cwd(), 'build/client/data/nyc-tenants-index.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as { byBbl?: Record<string, CompactTenantTuple[]> };
			if (parsed?.byBbl) {
				indexByBbl = parsed.byBbl;
				return indexByBbl;
			}
		} catch {
			// try next path
		}
	}
	indexByBbl = {};
	return indexByBbl;
}

function ensureActiveNameIndex(): Map<string, ActiveNameEntry[]> {
	if (activeByFoldedName) return activeByFoldedName;
	const db = ensureLoaded();
	const map = new Map<string, ActiveNameEntry[]>();
	for (const [bbl, rows] of Object.entries(db)) {
		for (const [name, _cat, src, st, dt] of rows || []) {
			// Only index active hospitality / retail businesses (including awaiting-inspection DOHMH)
			const isActive = st === 'a' || (src === 'R' && !dt);
			if (!isActive || !name) continue;
			const k = foldTenantName(name);
			if (k.length < 5) continue;
			let list = map.get(k);
			if (!list) {
				list = [];
				map.set(k, list);
			}
			if (!list.some((e) => e.bbl === bbl)) {
				list.push({ bbl, name });
			}
		}
	}
	activeByFoldedName = map;
	return map;
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const dLat = (lat2 - lat1) * 111320;
	const dLng = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
	return Math.round(Math.hypot(dLat, dLng));
}

/**
 * Checks in 0ms whether a former NYC storefront business (e.g. "Mermaid Oyster Bar" formerly at
 * 79 MacDougal St, or "JG Melon" formerly at 89 MacDougal St) is currently active at another NYC
 * building. Automatically excludes chains (4+ locations) and generic names.
 */
export function findActiveRelocationForTenant(opts: {
	name: string;
	excludeBbls: Set<string>;
	lat?: number | null;
	lng?: number | null;
}): TenantRelocationLink | null {
	const rawName = (opts.name || '').trim();
	if (rawName.length < 5 || GENERIC_RELOCATION_NAME_RE.test(rawName) || isGenericStorefrontName(rawName)) {
		return null;
	}
	const k = foldTenantName(rawName);
	if (k.length < 5) return null;

	const entries = ensureActiveNameIndex().get(k);
	// Skip chains (4+ NYC locations) or missing matches
	if (!entries || entries.length === 0 || entries.length >= 4) return null;

	const locMap = getBblLocationMap();
	const candidates: Array<{
		bbl: string;
		name: string;
		address: string;
		cid: string;
		sid: string;
		distanceM: number | null;
	}> = [];

	for (const e of entries) {
		if (opts.excludeBbls.has(e.bbl)) continue;
		const loc = locMap.get(e.bbl);
		if (!loc || !loc.cid || !loc.sid) continue;
		const dist =
			opts.lat != null &&
			opts.lng != null &&
			Number.isFinite(opts.lat) &&
			Number.isFinite(opts.lng) &&
			Number.isFinite(loc.lat) &&
			Number.isFinite(loc.lng)
				? haversineM(opts.lat, opts.lng, loc.lat, loc.lng)
				: null;
		candidates.push({
			bbl: e.bbl,
			name: e.name,
			address: loc.address,
			cid: loc.cid,
			sid: loc.sid,
			distanceM: dist
		});
	}

	if (candidates.length === 0) return null;
	candidates.sort((a, b) => (a.distanceM ?? 999999) - (b.distanceM ?? 999999));
	const best = candidates[0];
	const kind: TenantRelocationLink['kind'] =
		best.distanceM !== null && best.distanceM <= 600 ? 'nearby_move' : 'other_location';

	return {
		bbl: best.bbl,
		address: best.address,
		href: buildingHref(best.bbl, { address: best.address, tenant: best.name }),
		distanceM: best.distanceM,
		kind
	};
}

export function getAllPrebakedTenants(): Record<string, CompactTenantTuple[]> {
	return ensureLoaded();
}

export function lookupPrebakedTenants(bbls: Iterable<string>): Record<string, BlockTenantInfo> {
	const db = ensureLoaded();
	const out: Record<string, BlockTenantInfo> = {};
	const statusMap: Record<'a' | 'r' | 'f', TenantRecord['status']> = {
		a: 'active',
		r: 'recent',
		f: 'former'
	};

	for (const raw of bbls) {
		const bbl = (raw || '').split('.')[0].trim();
		const related = expandCondoRelatedBbls(bbl);
		const merged: TenantRecord[] = [];
		const seenNames: string[] = [];
		for (const candidateBbl of related) {
			const rows = db[candidateBbl];
			if (!rows || rows.length === 0) continue;
			for (const [name, category, src, st, dt] of rows) {
				if (seenNames.some((prev) => tenantNamesMatch(prev, name))) continue;
				seenNames.push(name);
				merged.push({
					name,
					category,
					source: SOURCE_CODE_MAP[src] || 'DCWP',
					// Self-heal uninspected DOHMH rows (src === 'R' with blank date) as active
					status: src === 'R' && !dt ? 'active' : statusMap[st] || 'active',
					lastDate: dt || null
				});
			}
		}
		if (merged.length === 0) continue;
		out[bbl] = {
			tenants: merged,
			vacantYears: 0,
			vacantSinceYear: null,
			priorActivity: null
		};
	}
	return out;
}

let radarByBblCache: Map<string, DiningRadarItem[]> | null = null;

function getRadarByBbl(): Map<string, DiningRadarItem[]> {
	if (radarByBblCache) return radarByBblCache;
	const map = new Map<string, DiningRadarItem[]>();
	for (const it of getDiningRadarIndex().items) {
		if (!it.bbl || it.stage === 'buildout') continue;
		const clean = it.bbl.split('.')[0].trim();
		if (!clean) continue;
		let list = map.get(clean);
		if (!list) {
			list = [];
			map.set(clean, list);
		}
		list.push(it);
	}
	radarByBblCache = map;
	return map;
}

function formatPlaceCategory(primaryType: string | null | undefined): string {
	if (!primaryType) return 'Storefront';
	const t = primaryType.toLowerCase();
	if (
		/(restaurant|cafe|coffee|bakery|bar|pub|pizza|sushi|ramen|steak|bistro|diner|ice_cream|dessert|juice|tea|bagel|sandwich|brunch|burger|seafood|noodle|taco|deli|food|meal|brewery|wine|cocktail)/.test(
			t
		)
	) {
		return primaryType
			.replace(/_/g, ' ')
			.replace(/\b([a-z])/g, (c) => c.toUpperCase());
	}
	return primaryType
		.replace(/_/g, ' ')
		.replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/**
 * Enriches block-level `tenantsByBbl` in ~0ms from in-memory/disk indexes:
 * 1. Michelin & James Beard honors (prioritized first with `honor` badge — rescues unfiled mixed-use lots like Jeju Noodle Bar at 679 Greenwich St)
 * 2. Dining Radar (just opened / liquor-pending spots)
 * 3. Cached verified ground-floor Google Places from previously visited building pages (fills in non-licensed retail like boutiques, galleries, bookstores)
 */
export function enrichBlockTenantsWithHonorsAndPlaces(
	byBbl: Record<string, BlockTenantInfo>,
	bbls: Iterable<string>
): Record<string, BlockTenantInfo> {
	const honorsDb = getDiningHonorsIndex().byBbl;
	const radarDb = getRadarByBbl();
	const out: Record<string, BlockTenantInfo> = {};
	for (const [k, v] of Object.entries(byBbl)) {
		out[k] = { ...v, tenants: [...v.tenants] };
	}

	const ensure = (bbl: string): BlockTenantInfo => {
		if (!out[bbl]) {
			out[bbl] = { tenants: [], vacantYears: 0, vacantSinceYear: null, priorActivity: null };
		}
		return out[bbl];
	};

	for (const raw of bbls) {
		const bbl = String(raw || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(bbl)) continue;

		const related = expandCondoRelatedBbls(bbl);
		const honors = related.flatMap((rb) => honorsDb[rb] || []);
		const radar = related.flatMap((rb) => radarDb.get(rb) || []);
		const lotTruth = related.map((rb) => lotTruthCache.get(rb)).find(Boolean) ?? null;

		if (!honors.length && !radar.length && !lotTruth?.clientPlaces?.length) continue;

		const info = ensure(bbl);
		const findExistingIdx = (name: string) => {
			if (!name) return -1;
			return info.tenants.findIndex((t) => tenantNamesMatch(t.name, name));
		};

		// 1. Michelin / James Beard honors — always bubble to front and tag with honor tier
		if (honors?.length) {
			for (const h of honors) {
				const honorKind: TenantRecord['honor'] = h.michelin
					? h.michelin === 'bib-gourmand'
						? 'bib'
						: 'michelin'
					: h.jamesBeard
						? 'beard'
						: null;
				const idx = findExistingIdx(h.name);
				if (idx !== -1) {
					const existing = info.tenants[idx];
					const upgraded: TenantRecord = {
						...existing,
						status: 'active',
						honor: honorKind
					};
					info.tenants.splice(idx, 1);
					info.tenants.unshift(upgraded);
				} else {
					info.tenants.unshift({
						name: h.name,
						category: h.cuisine || 'Restaurant',
						source: 'HONOR',
						status: 'active',
						lastDate: null,
						honor: honorKind
					});
				}
			}
		}

		// 2. Dining Radar (just opened / liquor pending)
		if (radar.length) {
			for (const r of radar) {
				if (!r.name || findExistingIdx(r.name) !== -1) continue;
				const isPending = r.stage === 'liquor_pending';
				info.tenants.push({
					name: r.name,
					category: isPending ? 'Restaurant (Liquor Pending)' : 'Restaurant',
					source: isPending ? 'SLA_PENDING' : 'DOHMH',
					status: isPending ? 'recent' : 'active',
					lastDate: r.date || null
				});
			}
		}

		// 3. Cached verified ground-floor Google Places (fills in non-licensed retail like boutiques, galleries, cafes)
		if (lotTruth?.clientPlaces?.length) {
			const verifiedPlaces = lotTruth.clientPlaces
				.filter((p) =>
					isPlaceVerifiedGroundFloor(p, lotTruth.tenantResolution, isRealGroundFloorPlace)
				)
				.sort((a, b) => (b.reviewCount ?? 0) - (a.reviewCount ?? 0));

			for (const p of verifiedPlaces) {
				const displayName = cleanPlaceDisplayName(p.name) || p.name;
				if (!displayName || displayName.length < 2 || findExistingIdx(displayName) !== -1) continue;
				info.tenants.push({
					name: displayName,
					category: formatPlaceCategory(p.primaryType),
					source: 'PLACES',
					status: 'active',
					lastDate: null
				});
			}
		}

		if (info.tenants.length > 4) {
			info.tenants = info.tenants.slice(0, 4);
		}
	}

	return out;
}
