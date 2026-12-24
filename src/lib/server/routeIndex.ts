import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClusterProps, ClusterShard, ClustersFile } from '$lib/types';
import { blockHref, blockSlugParts, clusterSlug, slugifyUrlPart } from '$lib/urls';
import { getDiningHonorsIndex } from './diningHonorsIndex';
import { getDiningRadarIndex } from './diningRadarIndex';
import { getOpeningsIndex } from './openingsIndex';
import { getClosingsIndex } from './closingsIndex';
import {
	lookupCondoBillingBbl,
	lookupCondoUnitsForBillingBbl,
	resolveCondoBillingBblLive
} from './condoUnitsIndex';

export interface ResolvedBlockTarget {
	cid: string;
	sid: string;
	borough: string;
	streetName: string;
	between: string;
	href: string;
}

export interface ResolvedBblRoute {
	cid: string;
	sid: string;
	address: string;
	borough: string;
	streetName: string;
	between: string;
	blockHref: string;
}

interface SegmentGeoEntry {
	cid: string;
	sid: string;
	borough: string;
	streetName: string;
	between: string;
	line: [number, number][];
	total: number;
}

interface RouteIndexData {
	clusterById: Map<string, ClusterProps>;
	clusterBySlug: Map<string, ClusterProps>;
	clustersFeatures: ClustersFile['clusters']['features'];
	blockByKey: Map<string, ResolvedBlockTarget>;
	blockBySid: Map<string, ResolvedBlockTarget>;
	bblRoute: Map<string, ResolvedBblRoute>;
	segmentsByCid: Map<string, SegmentGeoEntry[]>;
}

let indexCache: RouteIndexData | null = null;
const dynamicBblCache = new Map<string, ResolvedBblRoute>();

function resolveDataDir(): string | null {
	const candidates = [
		join(process.cwd(), 'static/data'),
		join(process.cwd(), 'build/client/data')
	];
	for (const p of candidates) {
		if (existsSync(join(p, 'nyc-clusters.json'))) return p;
	}
	return null;
}

function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0],
			yi = ring[i][1];
		const xj = ring[j][0],
			yj = ring[j][1];
		const intersect =
			yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function pointInGeom(
	lng: number,
	lat: number,
	geom: GeoJSON.Polygon | GeoJSON.MultiPolygon
): boolean {
	const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
	for (const poly of polys) {
		if (!pointInRing(lng, lat, poly[0])) continue;
		let inHole = false;
		for (let i = 1; i < poly.length; i++) {
			if (pointInRing(lng, lat, poly[i])) {
				inHole = true;
				break;
			}
		}
		if (!inHole) return true;
	}
	return false;
}

function distToLine(lng: number, lat: number, line: [number, number][]): number {
	let best = Infinity;
	for (let i = 0; i < line.length - 1; i++) {
		const [ax, ay] = line[i];
		const [bx, by] = line[i + 1];
		const vx = bx - ax;
		const vy = by - ay;
		const l2 = vx * vx + vy * vy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, ((lng - ax) * vx + (lat - ay) * vy) / l2)) : 0;
		const d = Math.hypot(lng - (ax + t * vx), lat - (ay + t * vy));
		if (d < best) best = d;
	}
	return best;
}

function normStreet(raw: string): string {
	return (raw || '')
		.toLowerCase()
		.replace(/\bavenue of (?:the )?americas\b/g, '6 ave')
		.replace(/\bfirst\b/g, '1')
		.replace(/\bsecond\b/g, '2')
		.replace(/\bthird\b/g, '3')
		.replace(/\bfourth\b/g, '4')
		.replace(/\bfifth\b/g, '5')
		.replace(/\bsixth\b/g, '6')
		.replace(/\bseventh\b/g, '7')
		.replace(/\beighth\b/g, '8')
		.replace(/\bninth\b/g, '9')
		.replace(/\btenth\b/g, '10')
		.replace(/\beleventh\b/g, '11')
		.replace(/\btwelfth\b/g, '12')
		.replace(/(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/\bstreet\b/g, 'st')
		.replace(/\bavenue\b/g, 'ave')
		.replace(/\bboulevard\b/g, 'blvd')
		.replace(/\bplace\b/g, 'pl')
		.replace(/\broad\b/g, 'rd')
		.replace(/\bdrive\b/g, 'dr')
		.replace(/\bparkway\b/g, 'pkwy')
		.replace(/\bwest\b/g, 'w')
		.replace(/\beast\b/g, 'e')
		.replace(/\bnorth\b/g, 'n')
		.replace(/\bsouth\b/g, 's')
		.replace(/[^a-z0-9]/g, '');
}

function ensureIndex(): RouteIndexData {
	if (indexCache) return indexCache;

	const clusterById = new Map<string, ClusterProps>();
	const clusterBySlug = new Map<string, ClusterProps>();
	let clustersFeatures: ClustersFile['clusters']['features'] = [];
	const blockByKey = new Map<string, ResolvedBlockTarget>();
	const blockBySid = new Map<string, ResolvedBlockTarget>();
	const blockTotals = new Map<string, number>();
	const bblRoute = new Map<string, ResolvedBblRoute>();
	const segmentsByCid = new Map<string, SegmentGeoEntry[]>();

	const dataDir = resolveDataDir();
	if (!dataDir) {
		// Alias condo unit BBLs onto their parent billing BBLs (7501+) so all ~3,000 condo buildings
	// resolve at 0ms without hitting live ArcGIS MapPLUTO.
	for (const [unitBbl, route] of [...bblRoute.entries()]) {
		const billing = lookupCondoBillingBbl(unitBbl);
		if (billing && !bblRoute.has(billing)) {
			bblRoute.set(billing, route);
		}
	}

	indexCache = {
			clusterById,
			clusterBySlug,
			clustersFeatures,
			blockByKey,
			blockBySid,
			bblRoute,
			segmentsByCid
		};
		return indexCache;
	}

	try {
		const clustersFile = JSON.parse(
			readFileSync(join(dataDir, 'nyc-clusters.json'), 'utf8')
		) as ClustersFile;
		clustersFeatures = clustersFile.clusters?.features || [];
		for (const f of clustersFeatures) {
			const c = f.properties;
			if (!c?.id) continue;
			clusterById.set(c.id, c);
			clusterBySlug.set(clusterSlug(c), c);
		}
	} catch {
		// non-fatal
	}

	const shardsDir = join(dataDir, 'clusters');
	if (existsSync(shardsDir)) {
		for (const file of readdirSync(shardsDir)) {
			if (!file.endsWith('.json')) continue;
			try {
				const shard = JSON.parse(readFileSync(join(shardsDir, file), 'utf8')) as ClusterShard;
				const cid = shard.cluster?.id;
				const borough = shard.cluster?.borough || 'New York';
				if (!cid || !shard.segmentDetails) continue;
				const geoList: SegmentGeoEntry[] = [];

				for (const [sid, det] of Object.entries(shard.segmentDetails)) {
					const parts = blockSlugParts({
						borough,
						streetName: det.streetName,
						between: det.between
					});
					const href = blockHref({
						borough,
						streetName: det.streetName,
						between: det.between
					});
					const target: ResolvedBlockTarget = {
						cid,
						sid,
						borough,
						streetName: det.streetName,
						between: det.between,
						href
					};

					const prevTotal = blockTotals.get(parts.key) ?? -1;
					if (det.total > prevTotal) {
						blockTotals.set(parts.key, det.total);
						blockByKey.set(parts.key, target);
					}
					if (!blockBySid.has(sid) || det.total > prevTotal) {
						blockBySid.set(sid, target);
					}

					geoList.push({
						cid,
						sid,
						borough,
						streetName: det.streetName,
						between: det.between,
						line: det.line || [],
						total: det.total || 0
					});

					for (const sf of det.storefronts || []) {
						const bbl = (sf.bbl || '').split('.')[0].trim();
						if (!/^[1-5]\d{9}$/.test(bbl)) continue;
						if (!bblRoute.has(bbl)) {
							bblRoute.set(bbl, {
								cid,
								sid,
								address: sf.address || det.streetName,
								borough,
								streetName: det.streetName,
								between: det.between,
								blockHref: href
							});
						}
					}
				}
				segmentsByCid.set(cid, geoList);
			} catch {
				// skip malformed shard
			}
		}
	}

	// Enrich BBL route lookup from Dining Honors, Dining Radar, Openings, and Closings
	// so unfiled mixed-use buildings (e.g. Jeju Noodle Bar at 1006300030) resolve at 0ms too.
	const registerFromIndex = (bblRaw: string, cid: string, sid: string, address: string) => {
		const bbl = (bblRaw || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(bbl) || bblRoute.has(bbl)) return;
		const blk = blockBySid.get(sid);
		if (!blk) return;
		bblRoute.set(bbl, {
			cid: blk.cid || cid,
			sid: blk.sid,
			address: address || blk.streetName,
			borough: blk.borough,
			streetName: blk.streetName,
			between: blk.between,
			blockHref: blk.href
		});
	};

	for (const h of getDiningHonorsIndex().items) {
		registerFromIndex(h.bbl, h.cid, h.sid, h.address);
	}
	for (const r of getDiningRadarIndex().items) {
		registerFromIndex(r.bbl, r.cid, r.sid, r.address);
	}
	const openings = getOpeningsIndex();
	for (const [bbl, op] of Object.entries(openings.byBbl || {})) {
		if (op && typeof op === 'object' && 'cid' in op && 'sid' in op) {
			const rec = op as unknown as { cid?: string; sid?: string; address?: string };
			if (rec.cid && rec.sid) registerFromIndex(bbl, rec.cid, rec.sid, rec.address || '');
		}
	}
	const closings = getClosingsIndex();
	for (const [bbl, cl] of Object.entries(closings.byBbl || {})) {
		if (cl && typeof cl === 'object' && 'cid' in cl && 'sid' in cl) {
			const rec = cl as unknown as { cid?: string; sid?: string; address?: string };
			if (rec.cid && rec.sid) registerFromIndex(bbl, rec.cid, rec.sid, rec.address || '');
		}
	}

	// Alias condo unit BBLs onto their parent billing BBLs (7501+) so all ~3,000 condo buildings
	// resolve at 0ms without hitting live ArcGIS MapPLUTO.
	for (const [unitBbl, route] of [...bblRoute.entries()]) {
		const billing = lookupCondoBillingBbl(unitBbl);
		if (billing && !bblRoute.has(billing)) {
			bblRoute.set(billing, route);
		}
	}

	indexCache = {
		clusterById,
		clusterBySlug,
		clustersFeatures,
		blockByKey,
		blockBySid,
		bblRoute,
		segmentsByCid
	};
	return indexCache;
}

export function resolveClusterParam(param: string): ClusterProps | null {
	const idx = ensureIndex();
	const clean = String(param || '').trim();
	if (!clean) return null;
	return idx.clusterBySlug.get(slugifyUrlPart(clean)) ?? idx.clusterById.get(clean) ?? null;
}

export function resolveBlockBySlug(
	borough: string,
	street: string,
	between: string
): ResolvedBlockTarget | null {
	const idx = ensureIndex();
	const key = `${slugifyUrlPart(borough)}/${slugifyUrlPart(street)}/${slugifyUrlPart(between)}`;
	return idx.blockByKey.get(key) ?? null;
}

export function resolveBlockBySid(sid: string): ResolvedBlockTarget | null {
	return ensureIndex().blockBySid.get(sid) ?? null;
}

export function resolveBblRouteFast(bbl: string): ResolvedBblRoute | null {
	const clean = String(bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return null;
	const idx = ensureIndex();
	const direct = idx.bblRoute.get(clean);
	if (direct) return direct;
	const parent = lookupCondoBillingBbl(clean);
	if (parent) {
		const hit = idx.bblRoute.get(parent);
		if (hit) return hit;
	}
	for (const unit of lookupCondoUnitsForBillingBbl(clean)) {
		const hit = idx.bblRoute.get(unit);
		if (hit) return hit;
	}
	if (dynamicBblCache.has(clean)) return dynamicBblCache.get(clean) ?? null;
	return null;
}

export function resolveNearestBlockByCoord(
	lng: number,
	lat: number,
	streetHint = ''
): ResolvedBlockTarget | null {
	const idx = ensureIndex();
	let hitCluster = idx.clustersFeatures.find((f) => {
		const b = f.properties.bbox;
		if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) return false;
		return pointInGeom(lng, lat, f.geometry);
	});
	if (!hitCluster) {
		let bestD = Infinity;
		for (const f of idx.clustersFeatures) {
			const d = Math.hypot(f.properties.center[0] - lng, f.properties.center[1] - lat);
			if (d < bestD) {
				bestD = d;
				hitCluster = f;
			}
		}
		if (bestD > 0.03) return null;
	}
	if (!hitCluster) return null;

	const cid = hitCluster.properties.id;
	const segs = idx.segmentsByCid.get(cid) || [];
	if (segs.length === 0) return null;
	const streetNorm = normStreet(streetHint);
	let bestSeg: SegmentGeoEntry | null = null;
	let bestScore = Infinity;
	for (const seg of segs) {
		if (seg.line.length < 2) continue;
		const d = distToLine(lng, lat, seg.line);
		const sn = normStreet(seg.streetName);
		const sameStreet =
			streetNorm.length > 2 &&
			(sn === streetNorm || sn.includes(streetNorm) || streetNorm.includes(sn));
		const score = sameStreet ? d * 0.15 : d;
		if (score < bestScore) {
			bestScore = score;
			bestSeg = seg;
		}
	}
	if (!bestSeg) return null;
	return {
		cid: bestSeg.cid,
		sid: bestSeg.sid,
		borough: bestSeg.borough,
		streetName: bestSeg.streetName,
		between: bestSeg.between,
		href: blockHref({
			borough: bestSeg.borough,
			streetName: bestSeg.streetName,
			between: bestSeg.between
		})
	};
}

/**
 * Resolves ANY valid NYC 10-digit BBL (even pure residential or unfiled lots not in DOF)
 * to its containing cluster & street block using the in-memory index first, falling back
 * to a fast MapPLUTO ArcGIS centroid lookup cached in memory.
 */
export async function resolveBblRoute(bbl: string): Promise<ResolvedBblRoute | null> {
	const clean = String(bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return null;
	const fast = resolveBblRouteFast(clean);
	if (fast) return fast;

	const parentBbl = (await resolveCondoBillingBblLive(clean)) || lookupCondoBillingBbl(clean) || clean;
	if (parentBbl !== clean) {
		const parentFast = resolveBblRouteFast(parentBbl);
		if (parentFast) {
			dynamicBblCache.set(clean, parentFast);
			return parentFast;
		}
	}
	try {
		const url =
			'https://services5.arcgis.com/GfwWNkhOj9bNBqoJ/arcgis/rest/services/MAPPLUTO/FeatureServer/0/query?' +
			new URLSearchParams({
				where: `BBL=${parentBbl}`,
				outFields: 'Address,Latitude,Longitude',
				returnGeometry: 'false',
				f: 'json'
			}).toString();
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 3500);
		try {
			const res = await globalThis.fetch(url, {
				signal: ctrl.signal,
				headers: { Accept: 'application/json' }
			});
			if (!res.ok) return null;
			const json = (await res.json()) as {
				features?: Array<{ attributes?: { Address?: string; Latitude?: number; Longitude?: number } }>;
			};
			const attr = json.features?.[0]?.attributes;
			const lat = Number(attr?.Latitude);
			const lng = Number(attr?.Longitude);
			const addr = String(attr?.Address || '').trim();
			if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
			const streetPart = addr.replace(/^\d+[A-Z]?(?:-\d+[A-Z]?)?\s+/i, '').trim();
			const blk = resolveNearestBlockByCoord(lng, lat, streetPart);
			if (!blk) {
				return null;
			}
			const resolved: ResolvedBblRoute = {
				cid: blk.cid,
				sid: blk.sid,
				address: addr || blk.streetName,
				borough: blk.borough,
				streetName: blk.streetName,
				between: blk.between,
				blockHref: blk.href
			};
			dynamicBblCache.set(clean, resolved);
			if (parentBbl !== clean) dynamicBblCache.set(parentBbl, resolved);
			return resolved;
		} finally {
			clearTimeout(timer);
		}
	} catch {
		return null;
	}
}
