import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import {
	architectSlug,
	extractArchitectSearchPhrase,
	fallbackArchitectAccept,
	isCleanLpcField,
	normalizeArchitectName,
	preclassifyArchitectVariant
} from '$lib/architect';
import { PersistentCache } from '$lib/server/cache';
import {
	callOpenRouterDecision,
	getOpenRouterKey,
	type DecisionNoulAnswer,
	type DecisionQuestionSpec
} from '$lib/server/openrouter';
import { getBblLocationMap } from '$lib/server/pulseIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { buildingHref, clusterHref } from '$lib/urls';
import { isStatsAuthorized } from '$lib/server/statsAuth';
import type {
	ArchitectBuilding,
	ArchitectPortfolioResponse,
	ArchitectVariantMatch,
	ClustersFile,
	ClusterShard
} from '$lib/types';
import type { RequestHandler } from './$types';

const BORO_MAP: Record<string, string> = {
	MN: 'Manhattan',
	MANHATTAN: 'Manhattan',
	BK: 'Brooklyn',
	BROOKLYN: 'Brooklyn',
	QN: 'Queens',
	QUEENS: 'Queens',
	BX: 'Bronx',
	BRONX: 'Bronx',
	SI: 'Staten Island',
	'STATEN ISLAND': 'Staten Island',
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const architectCache = new PersistentCache<ArchitectPortfolioResponse>(
	'architect-v2',
	1000 * 60 * 60 * 72,
	400
);

let cachedClusters: ClustersFile | null = null;
const shardCache = new Map<string, ClusterShard>();

function escSoql(s: string): string {
	return (s || '').replace(/'/g, "''");
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500): Promise<T[]> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const res = await globalThis.fetch(url, {
			signal: controller.signal,
			headers: socrataHeaders(url)
		});
		clearTimeout(timer);
		if (!res.ok) return [];
		const data = await res.json();
		return Array.isArray(data) ? data : [];
	} catch {
		return [];
	}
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

function extractCentroid(geom: unknown): { lat: number; lng: number } | null {
	if (!geom || typeof geom !== 'object') return null;
	const g = geom as { type?: string; coordinates?: unknown };
	let ring: number[][] | null = null;
	if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
		const firstPoly = g.coordinates[0];
		if (Array.isArray(firstPoly) && Array.isArray(firstPoly[0])) {
			ring = firstPoly[0] as number[][];
		}
	} else if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
		if (Array.isArray(g.coordinates[0])) ring = g.coordinates[0] as number[][];
	}
	if (!ring || ring.length === 0) return null;
	let sx = 0;
	let sy = 0;
	let n = 0;
	for (const pt of ring) {
		if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
			sx += pt[0];
			sy += pt[1];
			n++;
		}
	}
	return n > 0 ? { lng: sx / n, lat: sy / n } : null;
}

async function resolveBuildingHref(
	bbl: string,
	lat: number | null,
	lng: number | null,
	fetchFn: typeof fetch
): Promise<string | null> {
	if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
	if (!cachedClusters) {
		const res = await fetchFn('/data/nyc-clusters.json');
		if (!res.ok) return null;
		cachedClusters = (await res.json()) as ClustersFile;
	}
	let hit = cachedClusters.clusters.features.find((f) => {
		const b = f.properties.bbox;
		if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) return false;
		return pointInGeom(lng, lat, f.geometry);
	});
	if (!hit) {
		let bestD = Infinity;
		for (const f of cachedClusters.clusters.features) {
			const d = Math.hypot(f.properties.center[0] - lng, f.properties.center[1] - lat);
			if (d < bestD) {
				bestD = d;
				hit = f;
			}
		}
		if (bestD > 0.025) return null;
	}
	if (!hit) return null;

	const cid = hit.properties.id;
	let shard = shardCache.get(cid);
	if (!shard) {
		const sRes = await fetchFn(`/data/clusters/${cid}.json`);
		if (!sRes.ok) return clusterHref(hit.properties);
		shard = (await sRes.json()) as ClusterShard;
		shardCache.set(cid, shard);
	}

	let bestSegId: string | null = null;
	let bestD = Infinity;
	for (const seg of shard.segments) {
		const d = distToLine(lng, lat, seg.line);
		if (d < bestD) {
			bestD = d;
			bestSegId = seg.id;
		}
	}
	if (bestSegId && bestD < 0.008) {
		return buildingHref(bbl);
	}
	return clusterHref(hit.properties);
}

type LpcVariantGroup = {
	arch_build?: string;
	count?: string;
};

type LpcBldgRow = {
	bbl?: string;
	bin?: string;
	borough?: string;
	des_addres?: string;
	date_low?: string;
	date_combo?: string;
	arch_build?: string;
	own_devel?: string;
	style_prim?: string;
	style_sec?: string;
	mat_prim?: string;
	build_type?: string;
	build_nme?: string;
	use_orig?: string;
	hist_dist?: string;
	the_geom?: unknown;
};

export const GET: RequestHandler = async ({ url, fetch, platform, cookies }) => {
	const slugParam = (url.searchParams.get('slug') || '').trim().toLowerCase().slice(0, 120);
	const nameParam = (url.searchParams.get('name') || '').trim().slice(0, 120);
	const seedBblParam = (url.searchParams.get('bbl') || '').replace(/\D/g, '');
	const seedBbl = /^[1-5]\d{9}$/.test(seedBblParam) ? seedBblParam : null;
	const refresh = url.searchParams.get('refresh') === '1' && isStatsAuthorized(cookies).authorized;

	const seedName = nameParam || slugParam.replace(/-/g, ' ').trim();
	if (!seedName || seedName.length < 2) {
		throw error(400, 'Architect name or slug is required');
	}

	const normSeed = normalizeArchitectName(seedName);
	const cacheKey = normSeed || architectSlug(seedName);
	if (!refresh) {
		const hit = architectCache.get(cacheKey);
		if (hit) {
			return json(
				seedBbl && hit.seedBbl !== seedBbl
					? {
							...hit,
							seedBbl,
							buildings: hit.buildings.map((b) => ({ ...b, isSeed: b.bbl === seedBbl }))
						}
					: hit,
				{
					headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200' }
				}
			);
		}
	}

	const searchPhrase = extractArchitectSearchPhrase(seedName);
	if (searchPhrase.length < 3) {
		throw error(400, 'Architect name too short');
	}

	// Stage 1: Pull all distinct arch_build strings matching the search phrase from LPC Architectural DB (gpmc-yuvp)
	const variantGroups = await fetchJsonSafe<LpcVariantGroup>(
		'https://data.cityofnewyork.us/resource/gpmc-yuvp.json?' +
			new URLSearchParams({
				$select: 'arch_build,count(*)',
				$where: `upper(arch_build) like '%${escSoql(searchPhrase)}%'`,
				$group: 'arch_build',
				$order: 'count DESC',
				$limit: '60'
			}).toString(),
		6500
	);

	const autoAccepted: ArchitectVariantMatch[] = [];
	const ambiguous: Array<{ rawName: string; count: number }> = [];
	let rejectedCount = 0;

	for (const g of variantGroups) {
		const rawName = (g.arch_build || '').trim();
		const count = parseInt(g.count || '0', 10) || 0;
		if (!rawName || count <= 0) continue;
		const pre = preclassifyArchitectVariant(seedName, rawName);
		if (pre === 'auto_accept') {
			autoAccepted.push({ rawName, buildingCount: count, method: 'exact', confidence: 1 });
		} else if (pre === 'ambiguous') {
			ambiguous.push({ rawName, count });
		} else {
			rejectedCount++;
		}
	}

	const evalAmbiguous = ambiguous.slice(0, 24);
	if (ambiguous.length > 24) rejectedCount += ambiguous.length - 24;

	// Stage 2: Adjudicate ambiguous architect credits via google/gemini-decision-2
	let usedAiDecision = false;
	let decisionModel: string | null = null;
	const accepted: ArchitectVariantMatch[] = [...autoAccepted];

	if (evalAmbiguous.length > 0) {
		const apiKey = getOpenRouterKey(platform);
		let aiAnswers: Record<string, DecisionNoulAnswer> | null = null;

		if (apiKey) {
			const stateLines = [
				`Entity resolution for NYC Landmarks Preservation Commission (LPC) architect credits.`,
				`Target architect / firm: "${seedName}"`,
				``,
				`Candidate LPC arch_build credits:`,
				...evalAmbiguous.map((c, idx) => `#${idx + 1}: "${c.rawName}" (${c.count} landmarked buildings)`),
				``,
				`Rules:`,
				`- Answer YES if the candidate credits the target architect, their successor/family firm (e.g. "Emery Roth & Sons" for "Emery Roth"), or a collaboration/partnership that explicitly includes the target architect.`,
				`- Answer NO if it is a completely different architect who merely happens to share a common first/last name or word.`
			].join('\n');

			const questions: Record<string, DecisionQuestionSpec> = {};
			for (let i = 0; i < evalAmbiguous.length; i++) {
				questions[`a${i}`] = {
					type: 'noul',
					instructions: `Determine whether LPC architect credit #${i + 1} ("${evalAmbiguous[i].rawName}") represents or directly credits "${seedName}" (including their firm, successor firm, or collaboration).`,
					criteria: {
						true: 'Credits the same architect, their firm/successor firm, or an explicit collaboration including them.',
						false: 'A different unrelated architect or firm.'
					}
				};
			}

			try {
				const dec = await callOpenRouterDecision({
					apiKey,
					model: 'google/gemini-decision-2',
					state: stateLines,
					questions,
					timeoutMs: 6500
				});
				aiAnswers = {};
				for (const [k, ans] of Object.entries(dec.answers || {})) {
					if (ans?.type === 'noul') aiAnswers[k] = ans;
				}
				usedAiDecision = true;
				decisionModel = dec.model;
			} catch (e) {
				console.warn('Architect Decision Model failed, using heuristic fallback:', e);
			}
		}

		for (let i = 0; i < evalAmbiguous.length; i++) {
			const cand = evalAmbiguous[i];
			const ans = aiAnswers?.[`a${i}`];
			let ok = false;
			let confidence = 0;
			let method: ArchitectVariantMatch['method'] = 'heuristic';

			if (ans) {
				confidence = Math.round(ans.noul * 100) / 100;
				ok = ans.noul >= 0.7;
				method = 'ai_decision';
			} else {
				const h = fallbackArchitectAccept(seedName, cand.rawName);
				ok = h.accept;
				confidence = h.confidence;
				method = 'heuristic';
			}

			if (ok) {
				accepted.push({ rawName: cand.rawName, buildingCount: cand.count, method, confidence });
			} else {
				rejectedCount++;
			}
		}
	}

	accepted.sort((a, b) => b.buildingCount - a.buildingCount);
	const acceptedNames = accepted.map((v) => v.rawName);

	// Stage 3: Fetch all landmarked buildings for accepted credits
	let rawRows: LpcBldgRow[] = [];
	if (acceptedNames.length > 0) {
		const inList = acceptedNames
			.slice(0, 30)
			.map((n) => `'${escSoql(n)}'`)
			.join(',');
		rawRows = await fetchJsonSafe<LpcBldgRow>(
			'https://data.cityofnewyork.us/resource/gpmc-yuvp.json?' +
				new URLSearchParams({
					$select:
						'bbl,bin,borough,des_addres,date_low,date_combo,arch_build,own_devel,style_prim,style_sec,mat_prim,build_type,build_nme,use_orig,hist_dist,the_geom',
					$where: `arch_build in (${inList})`,
					$order: 'date_low ASC',
					$limit: '300'
				}).toString(),
			7500
		);
	}

	const bblLocMap = getBblLocationMap();
	const seenBbl = new Set<string>();
	const dedupedRows: LpcBldgRow[] = [];
	for (const r of rawRows) {
		const bbl = String(r.bbl || '').replace(/\D/g, '').slice(0, 10);
		if (!bbl || seenBbl.has(bbl)) continue;
		seenBbl.add(bbl);
		dedupedRows.push(r);
	}

	const buildings: ArchitectBuilding[] = await Promise.all(
		dedupedRows.map(async (r) => {
			const bbl = String(r.bbl || '').replace(/\D/g, '').slice(0, 10);
			const locHit = bblLocMap.get(bbl);
			const centroid = locHit ? null : extractCentroid(r.the_geom);
			const addrHint = isCleanLpcField(r.des_addres) || locHit?.address || null;
			const href =
				(locHit ? buildingHref(bbl, { address: addrHint }) : null) ||
				(centroid ? await resolveBuildingHref(bbl, centroid.lat, centroid.lng, fetch) : null);

			const boroRaw = (r.borough || '').trim().toUpperCase();
			const borough = BORO_MAP[boroRaw] || BORO_MAP[bbl[0]] || 'NYC';
			const yearLowNum = parseInt(String(r.date_low || ''), 10);
			const yearLow = yearLowNum >= 1650 && yearLowNum <= 2030 ? yearLowNum : null;

			return {
				bbl,
				bin: isCleanLpcField(r.bin),
				address: isCleanLpcField(r.des_addres) || `BBL ${bbl}`,
				buildingName: isCleanLpcField(r.build_nme),
				borough,
				yearLow,
				yearDisplay: isCleanLpcField(r.date_combo) || (yearLow ? String(yearLow) : null),
				style: isCleanLpcField(r.style_prim),
				secondaryStyle: isCleanLpcField(r.style_sec),
				material: isCleanLpcField(r.mat_prim),
				buildType: isCleanLpcField(r.build_type),
				originalUse: isCleanLpcField(r.use_orig),
				originalOwner: isCleanLpcField(r.own_devel),
				historicDistrict: isCleanLpcField(r.hist_dist),
				creditRaw: (r.arch_build || '').trim(),
				href,
				isSeed: bbl === seedBbl
			};
		})
	);

	buildings.sort((a, b) => {
		if (a.yearLow && b.yearLow && a.yearLow !== b.yearLow) return a.yearLow - b.yearLow;
		if (a.yearLow && !b.yearLow) return -1;
		if (!a.yearLow && b.yearLow) return 1;
		return a.address.localeCompare(b.address);
	});

	const boroughCounts: Record<string, number> = {};
	const styleMap = new Map<string, number>();
	const districtMap = new Map<string, number>();
	let earliestYear: number | null = null;
	let latestYear: number | null = null;

	for (const b of buildings) {
		boroughCounts[b.borough] = (boroughCounts[b.borough] || 0) + 1;
		if (b.style) styleMap.set(b.style, (styleMap.get(b.style) || 0) + 1);
		if (b.historicDistrict) {
			districtMap.set(b.historicDistrict, (districtMap.get(b.historicDistrict) || 0) + 1);
		}
		if (b.yearLow) {
			if (earliestYear === null || b.yearLow < earliestYear) earliestYear = b.yearLow;
			if (latestYear === null || b.yearLow > latestYear) latestYear = b.yearLow;
		}
	}

	const topStyles = [...styleMap.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 6)
		.map(([style, count]) => ({ style, count }));

	const topDistricts = [...districtMap.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 6)
		.map(([district, count]) => ({ district, count }));

	const canonicalName = accepted[0]?.rawName || seedName;

	const result: ArchitectPortfolioResponse = {
		slug: architectSlug(canonicalName) || slugParam || 'architect',
		canonicalName,
		seedName,
		seedBbl,
		resolution: {
			usedAiDecision,
			model: decisionModel,
			variantsMerged: accepted,
			variantsRejectedCount: rejectedCount
		},
		summary: {
			totalBuildings: buildings.length,
			earliestYear,
			latestYear,
			boroughCounts,
			topStyles,
			topDistricts
		},
		buildings
	};

	if (buildings.length > 0) {
		architectCache.set(cacheKey, result);
	}

	return json(result, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200' }
	});
};
