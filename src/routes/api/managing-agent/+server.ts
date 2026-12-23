import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { dedupeDofRows, parseDofVacant, parseDofYear } from '$lib/dofDedupe';
import {
	classifyManagedBuildingKind,
	diceSimilarity,
	extractAgentCoreStem,
	fallbackHeuristicAccept,
	isSameOfficeAddress,
	managingAgentSlug,
	normalizeAgentName,
	normalizeHouseNumber,
	normalizeZip5,
	parseManagerSearchQuery,
	preclassifyAgentCandidate,
	scoreManagerSearchCandidate,
	titleCaseAgentName,
	type AgentCandidateInput
} from '$lib/managingAgent';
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
	ClustersFile,
	ClusterShard,
	ManagingAgentBuilding,
	ManagingAgentPortfolioResponse,
	ManagingAgentVariantMatch
} from '$lib/types';
import type { RequestHandler } from './$types';

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const managerCache = new PersistentCache<ManagingAgentPortfolioResponse>(
	'managing-agent-v2',
	1000 * 60 * 60 * 48,
	500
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

function makeBbl(
	boroid: string | undefined,
	block: string | undefined,
	lot: string | undefined
): string {
	const b = String(boroid || '').trim();
	const blk = String(block || '').replace(/\D/g, '');
	const lt = String(lot || '').replace(/\D/g, '');
	if (!/^[1-5]$/.test(b) || !blk || !lt) return '';
	return `${b}${blk.padStart(5, '0')}${lt.padStart(4, '0')}`;
}

function formatOfficeDisplay(row: {
	businesshousenumber?: string;
	businessstreetname?: string;
	businesscity?: string;
	businessstate?: string;
	businesszip?: string;
}): string | null {
	const street = [row.businesshousenumber?.trim(), row.businessstreetname?.trim()]
		.filter(Boolean)
		.join(' ');
	const cityLine = [
		row.businesscity?.trim(),
		row.businessstate?.trim(),
		normalizeZip5(row.businesszip)
	]
		.filter(Boolean)
		.join(' ');
	const combined = [street, cityLine].filter(Boolean).join(', ');
	return combined ? titleCaseAgentName(combined) : null;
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

	for (const seg of shard.segments) {
		const det = shard.segmentDetails[seg.id];
		if (det?.storefronts?.some((sf) => (sf.bbl || '').split('.')[0] === bbl)) {
			return buildingHref(bbl);
		}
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

type ContactGroupRow = {
	corporationname?: string;
	businesshousenumber?: string;
	businessstreetname?: string;
	businesscity?: string;
	businessstate?: string;
	businesszip?: string;
	count?: string;
};

type HpdRegRow = {
	registrationid?: string;
	boroid?: string;
	block?: string;
	lot?: string;
	housenumber?: string;
	streetname?: string;
	zip?: string;
	lastregistrationdate?: string;
	registrationenddate?: string;
};

function chunkArray<T>(arr: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < arr.length; i += size) {
		out.push(arr.slice(i, i + size));
	}
	return out;
}

export const GET: RequestHandler = async ({ url, fetch, platform, cookies }) => {
	const slugParam = (url.searchParams.get('slug') || '').trim().toLowerCase().slice(0, 120);
	const nameParam = (url.searchParams.get('name') || '').trim().slice(0, 120);
	let houseParam = normalizeHouseNumber(url.searchParams.get('house'));
	let zipParam = normalizeZip5(url.searchParams.get('zip'));
	const seedBblParam = (url.searchParams.get('bbl') || '').replace(/\D/g, '');
	const seedBbl = /^[1-5]\d{9}$/.test(seedBblParam) ? seedBblParam : null;
	const refresh = url.searchParams.get('refresh') === '1' && isStatsAuthorized(cookies).authorized;

	let seedName = nameParam || slugParam.replace(/-/g, ' ').trim();
	let seedContactPerson: string | null = null;
	let seedOfficeDisplay: string | null = null;

	// If a seed BBL was provided and we don't have full office/name yet, resolve from the building's latest HPD registration
	if (seedBbl && (!seedName || !houseParam || !zipParam)) {
		const boro = seedBbl[0];
		const blockNum = String(parseInt(seedBbl.slice(1, 6), 10));
		const lotNum = String(parseInt(seedBbl.slice(6, 10), 10));
		const regs = await fetchJsonSafe<{ registrationid?: string }>(
			'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
				new URLSearchParams({
					$select: 'registrationid',
					boroid: boro,
					block: blockNum,
					lot: lotNum,
					$order: 'lastregistrationdate DESC',
					$limit: '1'
				}).toString(),
			4500
		);
		const regId = regs[0]?.registrationid?.trim();
		if (regId) {
			const contacts = await fetchJsonSafe<{
				type?: string;
				corporationname?: string;
				firstname?: string;
				lastname?: string;
				businesshousenumber?: string;
				businessstreetname?: string;
				businesscity?: string;
				businessstate?: string;
				businesszip?: string;
			}>(
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
					new URLSearchParams({
						registrationid: regId,
						$limit: '12'
					}).toString(),
				4500
			);
			const agent = contacts.find(
				(c) => (c.type || '').toLowerCase() === 'agent' && (c.corporationname || '').trim().length > 1
			);
			if (agent) {
				if (!nameParam && agent.corporationname) seedName = agent.corporationname.trim();
				if (!houseParam) houseParam = normalizeHouseNumber(agent.businesshousenumber);
				if (!zipParam) zipParam = normalizeZip5(agent.businesszip);
				seedOfficeDisplay = formatOfficeDisplay(agent);
				const person = [agent.firstname, agent.lastname].filter(Boolean).join(' ').trim();
				if (person) seedContactPerson = titleCaseAgentName(person);
			}
		}
	}

	if (!seedName || seedName.length < 2) {
		throw error(400, 'Managing agent name or slug is required');
	}

	const normSeed = normalizeAgentName(seedName);
	const coreStem = extractAgentCoreStem(seedName);
	const cacheKey = `${normSeed || managingAgentSlug(seedName)}|${houseParam}|${zipParam}`;
	if (!refresh) {
		const hit = managerCache.get(cacheKey);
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

	// Stage 1: Broad candidate retrieval from HPD Registration Contacts (feu5-w2e2, type='Agent')
	const stemQueries: Promise<ContactGroupRow[]>[] = [];

	const stemLike = coreStem.length >= 4 ? coreStem : normSeed;
	if (stemLike.length >= 3) {
		stemQueries.push(
			fetchJsonSafe<ContactGroupRow>(
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
					new URLSearchParams({
						$select:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
						$where: `type='Agent' AND upper(corporationname) like '${escSoql(stemLike)}%'`,
						$group:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
						$order: 'count DESC',
						$limit: '120'
					}).toString(),
				6500
			)
		);
	}

	// If no house/zip was provided (e.g., user visited /manager/all-area-realty directly), wait for stem query first
	// so we can discover the firm's primary office address and also pull spelling-typo variants at that office!
	let stemRows: ContactGroupRow[] = [];
	let addrRows: ContactGroupRow[] = [];

	if (houseParam && zipParam) {
		const [sRows, aRows] = await Promise.all([
			stemQueries[0] || Promise.resolve([]),
			fetchJsonSafe<ContactGroupRow>(
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
					new URLSearchParams({
						$select:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
						$where: `type='Agent' AND upper(businesshousenumber)='${escSoql(houseParam)}' AND starts_with(businesszip,'${escSoql(zipParam)}') AND corporationname IS NOT NULL`,
						$group:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
						$order: 'count DESC',
						$limit: '120'
					}).toString(),
				6500
			)
		]);
		stemRows = sRows;
		addrRows = aRows;
	} else {
		stemRows = stemQueries.length > 0 ? await stemQueries[0] : [];
		// Only consider stemRows that genuinely match the queried agent (avoids grabbing a 1-filing
		// unrelated LLC like "Wright85llc" when searching "Wright Realty Group").
		const plausibleStemRows = stemRows.filter((r) => {
			const rawName = (r.corporationname || '').trim();
			if (!rawName) return false;
			const candInput: AgentCandidateInput = {
				rawName,
				houseNumber: normalizeHouseNumber(r.businesshousenumber) || null,
				streetName: (r.businessstreetname || '').trim() || null,
				zip: normalizeZip5(r.businesszip) || null,
				officeDisplay: formatOfficeDisplay(r),
				registrationCount: parseInt(r.count || '0', 10) || 0
			};
			return (
				preclassifyAgentCandidate(seedName, null, candInput) === 'auto_accept' ||
				fallbackHeuristicAccept(seedName, null, candInput).accept
			);
		});

		// Infer primary office from the highest-count plausible stem match
		const bestOfficeRow = plausibleStemRows.find(
			(r) => normalizeHouseNumber(r.businesshousenumber) && normalizeZip5(r.businesszip)
		);
		if (bestOfficeRow) {
			houseParam = normalizeHouseNumber(bestOfficeRow.businesshousenumber);
			zipParam = normalizeZip5(bestOfficeRow.businesszip);
			if (!seedOfficeDisplay) seedOfficeDisplay = formatOfficeDisplay(bestOfficeRow);
			addrRows = await fetchJsonSafe<ContactGroupRow>(
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
					new URLSearchParams({
						$select:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
						$where: `type='Agent' AND upper(businesshousenumber)='${escSoql(houseParam)}' AND starts_with(businesszip,'${escSoql(zipParam)}') AND corporationname IS NOT NULL`,
						$group:
							'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
						$order: 'count DESC',
						$limit: '120'
					}).toString(),
				6000
			);
		} else if (plausibleStemRows.length === 0) {
			stemRows = [];
		}
	}

	// Fallback for DBA / brand names registered in HPD under an acronym (e.g., "Wright Realty Group" -> "WRG Property Management")
	if (stemRows.length === 0 && addrRows.length === 0) {
		const parsedQ = parseManagerSearchQuery(seedName);
		if (
			parsedQ.acronym &&
			(parsedQ.acronym.length >= 3 || (parsedQ.acronym.length === 2 && parsedQ.hasPmIntent))
		) {
			const acr = escSoql(parsedQ.acronym);
			const acrRows = await fetchJsonSafe<
				ContactGroupRow & { firstname?: string; lastname?: string }
			>(
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
					new URLSearchParams({
						$select:
							'corporationname,firstname,lastname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
						$where: `type='Agent' AND corporationname IS NOT NULL AND (upper(corporationname) like '${acr} %' OR upper(corporationname) = '${acr}')`,
						$group:
							'corporationname,firstname,lastname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
						$order: 'count DESC',
						$limit: '80'
					}).toString(),
				6000
			);
			const byCorp = new Map<
				string,
				{
					rawName: string;
					total: number;
					firsts: Set<string>;
					lasts: Set<string>;
					rows: ContactGroupRow[];
				}
			>();
			for (const r of acrRows) {
				const rawName = (r.corporationname || '').trim();
				const nk = normalizeAgentName(rawName);
				if (!nk) continue;
				const cnt = parseInt(r.count || '0', 10) || 1;
				const entry = byCorp.get(nk) || {
					rawName,
					total: 0,
					firsts: new Set<string>(),
					lasts: new Set<string>(),
					rows: []
				};
				entry.total += cnt;
				if (r.firstname) entry.firsts.add(r.firstname.trim().toUpperCase());
				if (r.lastname) entry.lasts.add(r.lastname.trim().toUpperCase());
				entry.rows.push(r);
				byCorp.set(nk, entry);
			}
			let bestEntry: { rawName: string; rows: ContactGroupRow[]; score: number } | null = null;
			for (const e of byCorp.values()) {
				const { score } = scoreManagerSearchCandidate(parsedQ, {
					rawName: e.rawName,
					registrationCount: e.total,
					officeDisplay: null,
					houseNumber: null,
					zip: null,
					contactFirstNames: [...e.firsts],
					contactLastNames: [...e.lasts]
				});
				if (score >= 82 && (!bestEntry || score > bestEntry.score)) {
					bestEntry = { rawName: e.rawName, rows: e.rows, score };
				}
			}
			if (bestEntry) {
				seedName = bestEntry.rawName;
				stemRows = bestEntry.rows;
				const bestOfficeRow = stemRows.find(
					(r) => normalizeHouseNumber(r.businesshousenumber) && normalizeZip5(r.businesszip)
				);
				if (bestOfficeRow) {
					houseParam = normalizeHouseNumber(bestOfficeRow.businesshousenumber);
					zipParam = normalizeZip5(bestOfficeRow.businesszip);
					if (!seedOfficeDisplay) seedOfficeDisplay = formatOfficeDisplay(bestOfficeRow);
					addrRows = await fetchJsonSafe<ContactGroupRow>(
						'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
							new URLSearchParams({
								$select:
									'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
								$where: `type='Agent' AND upper(businesshousenumber)='${escSoql(houseParam)}' AND starts_with(businesszip,'${escSoql(zipParam)}') AND corporationname IS NOT NULL`,
								$group:
									'corporationname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
								$order: 'count DESC',
								$limit: '120'
							}).toString(),
						6000
					);
				}
			}
		}
	}

	const seedOffice = houseParam && zipParam ? { houseNumber: houseParam, zip: zipParam } : null;

	// Aggregate raw HPD contact rows by exact raw corporationname (keeping primary office + total count per rawName)
	type AggregatedCandidate = AgentCandidateInput & {
		offices: Map<string, number>;
		rawNames: Set<string>;
	};
	const byExactRawName = new Map<string, AggregatedCandidate>();
	const seenRowKey = new Set<string>();

	for (const r of [...stemRows, ...addrRows]) {
		const rawName = (r.corporationname || '').trim();
		if (!rawName || rawName.length < 2) continue;
		const house = normalizeHouseNumber(r.businesshousenumber);
		const zip = normalizeZip5(r.businesszip);
		const officeDisp = formatOfficeDisplay(r);
		const cnt = parseInt(r.count || '0', 10) || 0;
		const rowKey = `${rawName}|${house}|${(r.businessstreetname || '').trim()}|${zip}`;
		if (seenRowKey.has(rowKey)) continue;
		seenRowKey.add(rowKey);

		const existing = byExactRawName.get(rawName);
		if (!existing) {
			const offices = new Map<string, number>();
			if (officeDisp) offices.set(officeDisp, cnt);
			byExactRawName.set(rawName, {
				rawName,
				houseNumber: house || null,
				streetName: (r.businessstreetname || '').trim() || null,
				zip: zip || null,
				officeDisplay: officeDisp,
				registrationCount: cnt,
				offices,
				rawNames: new Set([rawName])
			});
		} else {
			existing.registrationCount += cnt;
			if (officeDisp) existing.offices.set(officeDisp, (existing.offices.get(officeDisp) || 0) + cnt);
			// Prefer seed-matching office if present, otherwise highest-count office
			if (
				seedOffice &&
				isSameOfficeAddress(seedOffice, { houseNumber: house, zip }) &&
				!isSameOfficeAddress(seedOffice, existing)
			) {
				existing.houseNumber = house || existing.houseNumber;
				existing.zip = zip || existing.zip;
				existing.officeDisplay = officeDisp || existing.officeDisplay;
			}
		}
	}

	// Group exact-raw-name entries by (normalizedName + isSameOffice) so we don't ask the Decision Model
	// redundant questions for case-only variants like "All Area Realty" vs "ALL AREA REALTY"
	type DecisionGroup = {
		key: string;
		representative: AggregatedCandidate;
		members: AggregatedCandidate[];
		totalCount: number;
		preclass: 'auto_accept' | 'ambiguous' | 'reject';
	};
	const groupMap = new Map<string, DecisionGroup>();
	for (const cand of byExactRawName.values()) {
		const norm = normalizeAgentName(cand.rawName);
		if (!norm) continue;
		const sameAddr = isSameOfficeAddress(seedOffice, cand);
		const gKey = `${norm}|${sameAddr ? '1' : cand.zip || '0'}`;
		const pre = preclassifyAgentCandidate(seedName, seedOffice, cand);
		const existing = groupMap.get(gKey);
		if (!existing) {
			groupMap.set(gKey, {
				key: gKey,
				representative: cand,
				members: [cand],
				totalCount: cand.registrationCount,
				preclass: pre
			});
		} else {
			existing.members.push(cand);
			existing.totalCount += cand.registrationCount;
			if (cand.registrationCount > existing.representative.registrationCount) {
				existing.representative = cand;
			}
			if (pre === 'auto_accept') existing.preclass = 'auto_accept';
			else if (pre === 'ambiguous' && existing.preclass === 'reject') existing.preclass = 'ambiguous';
		}
	}

	const autoAccepted: DecisionGroup[] = [];
	let ambiguousGroups: DecisionGroup[] = [];
	let rejectedCount = 0;

	for (const g of groupMap.values()) {
		if (g.preclass === 'auto_accept') autoAccepted.push(g);
		else if (g.preclass === 'ambiguous') ambiguousGroups.push(g);
		else rejectedCount += g.members.length;
	}

	// Prioritize the most promising ambiguous candidates (max 24 in a single Decision Model call)
	ambiguousGroups.sort((a, b) => {
		const simA = diceSimilarity(seedName, a.representative.rawName);
		const simB = diceSimilarity(seedName, b.representative.rawName);
		const scoreA = simA * 2 + (isSameOfficeAddress(seedOffice, a.representative) ? 0.5 : 0) + Math.min(0.4, Math.log10(a.totalCount + 1) * 0.15);
		const scoreB = simB * 2 + (isSameOfficeAddress(seedOffice, b.representative) ? 0.5 : 0) + Math.min(0.4, Math.log10(b.totalCount + 1) * 0.15);
		return scoreB - scoreA;
	});
	if (ambiguousGroups.length > 24) {
		rejectedCount += ambiguousGroups.slice(24).reduce((s, g) => s + g.members.length, 0);
		ambiguousGroups = ambiguousGroups.slice(0, 24);
	}

	// Stage 2: Adjudicate ambiguous candidates in ONE batch call to google/gemini-decision-2
	const acceptedVariants: ManagingAgentVariantMatch[] = [];
	for (const g of autoAccepted) {
		for (const m of g.members) {
			acceptedVariants.push({
				rawName: m.rawName,
				displayName: titleCaseAgentName(m.rawName),
				office: m.officeDisplay,
				zip: m.zip,
				registrationCount: m.registrationCount,
				method: 'exact',
				confidence: 1
			});
		}
	}

	let usedAiDecision = false;
	let decisionModelUsed: string | null = null;
	const candidatesEvaluated = ambiguousGroups.length;

	if (ambiguousGroups.length > 0) {
		const apiKey = getOpenRouterKey(platform);
		let decisionAnswers: Record<string, DecisionNoulAnswer> | null = null;

		if (apiKey) {
			const candidateLines = ambiguousGroups.map((g, idx) => {
				const rep = g.representative;
				const sameTag = isSameOfficeAddress(seedOffice, rep) ? ' [SAME OFFICE ADDRESS]' : '';
				return `#${idx + 1}: "${rep.rawName}" | Office: ${rep.officeDisplay || 'Unknown'}${sameTag} | HPD filings: ${g.totalCount}`;
			});

			const stateText = [
				`Entity resolution task for NYC HPD Residential Managing Agents.`,
				`Target managing agent: "${seedName}"`,
				`Target primary office: ${seedOfficeDisplay || (houseParam && zipParam ? `${houseParam} (ZIP ${zipParam})` : 'Unknown')}`,
				seedContactPerson ? `Seed HPD contact person: ${seedContactPerson}` : '',
				``,
				`Candidate HPD Agent registrations to compare against the target:`,
				...candidateLines,
				``,
				`Rules:`,
				`- Answer YES if the candidate is the same NYC property management firm as the target, including spelling typos (e.g., RESIDNETIAL vs RESIDENTIAL), shorter/longer DBA variants (e.g., "All Area Realty" vs "All Area Realty Services Inc."), legal suffix changes, branch offices, or known subsidiaries/rebrands.`,
				`- Answer NO if the candidate is a distinct unrelated management company that merely happens to share a large commercial office building or a common word like "NYC", "Metro", or "Realty".`
			]
				.filter(Boolean)
				.join('\n');

			const questions: Record<string, DecisionQuestionSpec> = {};
			for (let i = 0; i < ambiguousGroups.length; i++) {
				const rep = ambiguousGroups[i].representative;
				questions[`c${i}`] = {
					type: 'noul',
					instructions: `Determine whether candidate #${i + 1} ("${rep.rawName}") is the same NYC property management company as "${seedName}".`,
					criteria: {
						true: 'Same NYC property management company, including typos, abbreviations, shorter/longer DBA variants, legal suffix changes, branch offices, or known subsidiaries/rebrands.',
						false: 'Distinct unrelated company that only happens to share a large commercial office building or a generic word.'
					}
				};
			}

			try {
				const dec = await callOpenRouterDecision({
					apiKey,
					model: 'google/gemini-decision-2',
					state: stateText,
					questions,
					timeoutMs: 7000
				});
				decisionAnswers = {};
				for (const [k, ans] of Object.entries(dec.answers || {})) {
					if (ans?.type === 'noul') {
						decisionAnswers[k] = ans;
					}
				}
				usedAiDecision = true;
				decisionModelUsed = dec.model;
			} catch (e) {
				console.warn('Managing agent Decision Model failed, falling back to heuristics:', e);
			}
		}

		for (let i = 0; i < ambiguousGroups.length; i++) {
			const g = ambiguousGroups[i];
			const aiAns = decisionAnswers?.[`c${i}`];
			let accepted = false;
			let confidence = 0;
			let method: ManagingAgentVariantMatch['method'] = 'heuristic';

			if (aiAns) {
				confidence = Math.round(aiAns.noul * 100) / 100;
				accepted = aiAns.noul >= 0.72;
				method = 'ai_decision';
			} else {
				const h = fallbackHeuristicAccept(seedName, seedOffice, g.representative);
				accepted = h.accept;
				confidence = Math.round(h.confidence * 100) / 100;
				method = 'heuristic';
			}

			if (accepted) {
				for (const m of g.members) {
					acceptedVariants.push({
						rawName: m.rawName,
						displayName: titleCaseAgentName(m.rawName),
						office: m.officeDisplay,
						zip: m.zip,
						registrationCount: m.registrationCount,
						method,
						confidence
					});
				}
			} else {
				rejectedCount += g.members.length;
			}
		}
	}

	acceptedVariants.sort((a, b) => b.registrationCount - a.registrationCount);

	// Stage 3: Fetch all HPD registration IDs for accepted corporationname variants
	const acceptedRawNames = [...new Set(acceptedVariants.map((v) => v.rawName))];
	const regIdToVariant = new Map<string, string>();

	if (acceptedRawNames.length > 0) {
		const nameChunks = chunkArray(acceptedRawNames, 25);
		const contactIdBatches = await Promise.all(
			nameChunks.map((names) => {
				const inList = names.map((n) => `'${escSoql(n)}'`).join(',');
				return fetchJsonSafe<{ registrationid?: string; corporationname?: string }>(
					'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
						new URLSearchParams({
							$select: 'registrationid,corporationname',
							$where: `type='Agent' AND corporationname in (${inList})`,
							$limit: '1500'
						}).toString(),
					7000
				);
			})
		);
		for (const batch of contactIdBatches) {
			for (const r of batch) {
				const rid = (r.registrationid || '').trim();
				const cname = (r.corporationname || '').trim();
				if (rid && !regIdToVariant.has(rid)) {
					regIdToVariant.set(rid, cname || seedName);
				}
			}
		}
	}

	const allRegIds = [...regIdToVariant.keys()].slice(0, 900);
	const regChunks = chunkArray(allRegIds, 100);
	const regBatches = await Promise.all(
		regChunks.map((ids) => {
			const inList = ids.map((id) => `'${escSoql(id)}'`).join(',');
			return fetchJsonSafe<HpdRegRow>(
				'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
					new URLSearchParams({
						$select:
							'registrationid,boroid,block,lot,housenumber,streetname,zip,lastregistrationdate,registrationenddate',
						$where: `registrationid in (${inList})`,
						$limit: '150'
					}).toString(),
				7000
			);
		})
	);

	// Deduplicate buildings by 10-digit BBL, keeping the most recent registration date
	const nowIso = new Date().toISOString().slice(0, 10);
	const cutoffCurrentIso = new Date(Date.now() - 1000 * 60 * 60 * 24 * 550)
		.toISOString()
		.slice(0, 10);

	type RawBuildingEntry = {
		bbl: string;
		boroid: string;
		block: string;
		lot: string;
		lotNum: number;
		address: string;
		borough: string;
		zipcode: string | null;
		matchedVariant: string;
		lastRegistrationDate: string | null;
		registrationEndDate: string | null;
		isRegistrationCurrent: boolean;
	};
	const buildingMap = new Map<string, RawBuildingEntry>();

	for (const batch of regBatches) {
		for (const r of batch) {
			const bbl = makeBbl(r.boroid, r.block, r.lot);
			if (!bbl) continue;
			const lastDate = (r.lastregistrationdate || '').slice(0, 10) || null;
			const endDate = (r.registrationenddate || '').slice(0, 10) || null;
			const isCurrent = Boolean(
				(endDate && endDate >= nowIso) || (lastDate && lastDate >= cutoffCurrentIso)
			);
			const prev = buildingMap.get(bbl);
			if (prev && (prev.lastRegistrationDate || '') >= (lastDate || '')) {
				continue;
			}
			const addr = titleCaseAgentName(`${r.housenumber || ''} ${r.streetname || ''}`.trim());
			const lotNum = parseInt((r.lot || '').replace(/\D/g, ''), 10) || 0;
			buildingMap.set(bbl, {
				bbl,
				boroid: String(r.boroid || '').trim(),
				block: String(parseInt((r.block || '').replace(/\D/g, ''), 10) || ''),
				lot: String(lotNum),
				lotNum,
				address: addr || `BBL ${bbl}`,
				borough: BORO_NAMES[bbl[0]] || 'NYC',
				zipcode: normalizeZip5(r.zip) || null,
				matchedVariant: titleCaseAgentName(
					regIdToVariant.get((r.registrationid || '').trim()) || seedName
				),
				lastRegistrationDate: lastDate,
				registrationEndDate: endDate,
				isRegistrationCurrent: isCurrent
			});
		}
	}

	const allBuildingsRaw = [...buildingMap.values()].sort((a, b) => {
		if (seedBbl) {
			if (a.bbl === seedBbl) return -1;
			if (b.bbl === seedBbl) return 1;
		}
		if (a.isRegistrationCurrent !== b.isRegistrationCurrent) return a.isRegistrationCurrent ? -1 : 1;
		return (b.lastRegistrationDate || '').localeCompare(a.lastRegistrationDate || '');
	});
	const allBbls = allBuildingsRaw.map((b) => b.bbl);

	// Stage 4: Parallel enrichment (MapPLUTO, HPD Open Violations, HPD Housing Litigation, DOF Storefronts)
	type PlutoRow = {
		bbl?: string;
		address?: string;
		borough?: string;
		bldgclass?: string;
		unitsres?: string;
		unitstotal?: string;
		yearbuilt?: string;
		numfloors?: string;
		ownername?: string;
		zipcode?: string;
		latitude?: string;
		longitude?: string;
	};
	type HpdViolAggRow = {
		boroid?: string;
		block?: string;
		lot?: string;
		class?: string;
		cnt?: string;
	};
	type HpdLitRow = {
		boroid?: string;
		block?: string;
		lot?: string;
		casestatus?: string;
	};
	type DofSfRow = {
		borough_block_lot?: string;
		reporting_year?: string;
		filing_due_date?: string;
		vacant_on_12_31?: string;
		vacant_6_30_or_date_sold?: string;
		property_street_address_or?: string;
		property_street?: string;
		unit_number?: string;
		unit?: string;
	};

	const enrichBbls = allBbls.slice(0, 220);
	const plutoChunks = chunkArray(enrichBbls, 55);
	const dofChunks = chunkArray(enrichBbls, 55);
	const hpdChunks = chunkArray(allBuildingsRaw.slice(0, 180), 40);

	const bblLocMap = getBblLocationMap();
	const [plutoBatches, violBatches, litBatches, dofBatches] = await Promise.all([
		Promise.all(
			plutoChunks.map((chunk) => {
				const inList = chunk.map((b) => `'${b}'`).join(',');
				return fetchJsonSafe<PlutoRow>(
					'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
						new URLSearchParams({
							$select:
								'bbl,address,borough,bldgclass,unitsres,unitstotal,yearbuilt,numfloors,ownername,zipcode,latitude,longitude',
							$where: `bbl in (${inList})`,
							$limit: '100'
						}).toString(),
					7000
				);
			})
		),
		Promise.all(
			hpdChunks.map((chunk) => {
				const cond = chunk
					.map((b) => `(boroid='${b.boroid}' AND block='${b.block}' AND lot='${b.lot}')`)
					.join(' OR ');
				return fetchJsonSafe<HpdViolAggRow>(
					'https://data.cityofnewyork.us/resource/wvxf-dwi5.json?' +
						new URLSearchParams({
							$select: 'boroid,block,lot,class,count(*) as cnt',
							$where: `violationstatus='Open' AND (${cond})`,
							$group: 'boroid,block,lot,class',
							$limit: '400'
						}).toString(),
					7000
				);
			})
		),
		Promise.all(
			hpdChunks.map((chunk) => {
				const cond = chunk
					.map((b) => `(boroid='${b.boroid}' AND block='${b.block}' AND lot='${b.lot}')`)
					.join(' OR ');
				return fetchJsonSafe<HpdLitRow>(
					'https://data.cityofnewyork.us/resource/59kj-x8nc.json?' +
						new URLSearchParams({
							$select: 'boroid,block,lot,casestatus',
							$where: `(${cond})`,
							$limit: '400'
						}).toString(),
					7000
				);
			})
		),
		Promise.all(
			dofChunks.map((chunk) => {
				const inList = chunk.map((b) => `'${b}'`).join(',');
				return fetchJsonSafe<DofSfRow>(
					'https://data.cityofnewyork.us/resource/92iy-9c3n.json?' +
						new URLSearchParams({
							$select:
								'borough_block_lot,reporting_year,filing_due_date,vacant_on_12_31,vacant_6_30_or_date_sold,property_street_address_or,property_street,unit_number,unit',
							$where: `borough_block_lot in (${inList}) AND reporting_year >= '2023'`,
							$order: 'reporting_year DESC',
							$limit: '600'
						}).toString(),
					7000
				);
			})
		)
	]);

	const plutoByBbl = new Map<string, PlutoRow>();
	for (const batch of plutoBatches) {
		for (const r of batch) {
			const bbl = (r.bbl || '').split('.')[0].trim();
			if (bbl) plutoByBbl.set(bbl, r);
		}
	}

	const violByBbl = new Map<string, { classC: number; total: number }>();
	for (const batch of violBatches) {
		for (const r of batch) {
			const bbl = makeBbl(r.boroid, r.block, r.lot);
			if (!bbl) continue;
			const cnt = parseInt(r.cnt || '0', 10) || 0;
			const cur = violByBbl.get(bbl) || { classC: 0, total: 0 };
			cur.total += cnt;
			if ((r.class || '').trim().toUpperCase() === 'C') cur.classC += cnt;
			violByBbl.set(bbl, cur);
		}
	}

	const litByBbl = new Map<string, { open: number; total: number }>();
	for (const batch of litBatches) {
		for (const r of batch) {
			const bbl = makeBbl(r.boroid, r.block, r.lot);
			if (!bbl) continue;
			const cur = litByBbl.get(bbl) || { open: 0, total: 0 };
			cur.total += 1;
			if ((r.casestatus || '').toUpperCase().includes('OPEN')) cur.open += 1;
			litByBbl.set(bbl, cur);
		}
	}

	// Deduplicate DOF Storefront rows per BBL using the canonical src/lib/dofDedupe.ts helper
	const dofRawByBbl = new Map<string, DofSfRow[]>();
	for (const batch of dofBatches) {
		for (const r of batch) {
			const bbl = (r.borough_block_lot || '').split('.')[0].trim();
			if (!bbl) continue;
			const list = dofRawByBbl.get(bbl) || [];
			list.push(r);
			dofRawByBbl.set(bbl, list);
		}
	}
	const dofLatestByBbl = new Map<string, { total: number; vacant: number }>();
	for (const [bbl, rows] of dofRawByBbl.entries()) {
		const deduped = dedupeDofRows(rows);
		let maxYr = 0;
		for (const r of deduped) {
			const yr = parseDofYear(r.reporting_year);
			if (yr && yr > maxYr) maxYr = yr;
		}
		if (!maxYr) continue;
		const latestRows = deduped.filter((r) => parseDofYear(r.reporting_year) === maxYr);
		const vacant = latestRows.filter((r) => parseDofVacant(r.vacant_on_12_31) === true).length;
		dofLatestByBbl.set(bbl, { total: latestRows.length, vacant });
	}

	// Build final buildings array with internal building links
	const buildings: ManagingAgentBuilding[] = await Promise.all(
		allBuildingsRaw.map(async (raw) => {
			const pl = plutoByBbl.get(raw.bbl);
			const lat = pl?.latitude ? parseFloat(pl.latitude) : null;
			const lng = pl?.longitude ? parseFloat(pl.longitude) : null;
			const locHit = bblLocMap.get(raw.bbl);
			const displayAddr = pl?.address ? titleCaseAgentName(pl.address) : raw.address;
			const href =
				(locHit ? buildingHref(raw.bbl, { address: displayAddr }) : null) ||
				(lat !== null && lng !== null ? await resolveBuildingHref(raw.bbl, lat, lng, fetch) : null);

			const bldgClass = (pl?.bldgclass || '').trim().toUpperCase() || null;
			const buildingKind = classifyManagedBuildingKind(bldgClass, raw.lotNum);
			const viol = violByBbl.get(raw.bbl) || { classC: 0, total: 0 };
			const lit = litByBbl.get(raw.bbl) || { open: 0, total: 0 };
			const sf = dofLatestByBbl.get(raw.bbl) || { total: 0, vacant: 0 };

			return {
				bbl: raw.bbl,
				address: pl?.address ? titleCaseAgentName(pl.address) : raw.address,
				borough: raw.borough,
				zipcode: normalizeZip5(pl?.zipcode) || raw.zipcode,
				buildingKind,
				buildingClass: bldgClass,
				residentialUnits: parseInt(pl?.unitsres || '0', 10) || 0,
				totalUnits: parseInt(pl?.unitstotal || '0', 10) || 0,
				yearBuilt: parseInt(pl?.yearbuilt || '0', 10) || null,
				stories: pl?.numfloors ? Math.round(parseFloat(pl.numfloors)) || null : null,
				ownerName: pl?.ownername ? titleCaseAgentName(pl.ownername) : null,
				matchedVariant: raw.matchedVariant,
				lastRegistrationDate: raw.lastRegistrationDate,
				registrationEndDate: raw.registrationEndDate,
				isRegistrationCurrent: raw.isRegistrationCurrent,
				openHpdClassC: viol.classC,
				openHpdTotal: viol.total,
				hpdLitigationOpen: lit.open,
				hpdLitigationTotal: lit.total,
				storefrontsTotal: sf.total,
				storefrontsVacant: sf.vacant,
				href,
				isSeed: raw.bbl === seedBbl
			};
		})
	);

	// Sort: active registrations first, then seed building, then largest residential unit count
	buildings.sort((a, b) => {
		if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
		if (a.isRegistrationCurrent !== b.isRegistrationCurrent) return a.isRegistrationCurrent ? -1 : 1;
		if (b.residentialUnits !== a.residentialUnits) return b.residentialUnits - a.residentialUnits;
		return a.address.localeCompare(b.address);
	});

	// Compute portfolio summary
	const boroughCounts: Record<string, number> = {};
	let currentRegistrations = 0;
	let totalResidentialUnits = 0;
	let coopCount = 0;
	let condoCount = 0;
	let rentalCount = 0;
	let otherCount = 0;
	let openHpdClassC = 0;
	let openHpdTotal = 0;
	let hpdLitigationOpen = 0;
	let hpdLitigationTotal = 0;
	let storefrontsTotal = 0;
	let storefrontsVacant = 0;
	let commercialBuildings = 0;

	for (const b of buildings) {
		boroughCounts[b.borough] = (boroughCounts[b.borough] || 0) + 1;
		if (b.isRegistrationCurrent) currentRegistrations++;
		totalResidentialUnits += b.residentialUnits;
		if (b.buildingKind === 'coop') coopCount++;
		else if (b.buildingKind === 'condo') condoCount++;
		else if (b.buildingKind === 'rental' || b.buildingKind === 'mixed') rentalCount++;
		else otherCount++;
		openHpdClassC += b.openHpdClassC;
		openHpdTotal += b.openHpdTotal;
		hpdLitigationOpen += b.hpdLitigationOpen;
		hpdLitigationTotal += b.hpdLitigationTotal;
		storefrontsTotal += b.storefrontsTotal;
		storefrontsVacant += b.storefrontsVacant;
		if (b.storefrontsTotal > 0) commercialBuildings++;
	}

	// Pick canonical display name (prefer longest clean variant among top-count matches, or seed name)
	const canonicalName =
		acceptedVariants[0]?.displayName || titleCaseAgentName(seedName);

	const officeTally = new Map<string, number>();
	for (const v of acceptedVariants) {
		if (!v.office) continue;
		officeTally.set(v.office, (officeTally.get(v.office) || 0) + v.registrationCount);
	}
	const allOffices = [...officeTally.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([o]) => o)
		.slice(0, 6);

	const result: ManagingAgentPortfolioResponse = {
		slug: managingAgentSlug(canonicalName) || slugParam || 'managing-agent',
		canonicalName,
		seedName: titleCaseAgentName(seedName),
		seedBbl,
		primaryOffice: allOffices[0] || seedOfficeDisplay || null,
		allOffices,
		resolution: {
			usedAiDecision,
			model: decisionModelUsed,
			candidatesEvaluated,
			variantsMerged: acceptedVariants.slice(0, 30),
			variantsRejectedCount: rejectedCount
		},
		summary: {
			totalBuildings: buildings.length,
			currentRegistrations,
			totalResidentialUnits,
			coopCount,
			condoCount,
			rentalCount,
			otherCount,
			boroughCounts,
			openHpdClassC,
			openHpdTotal,
			hpdLitigationOpen,
			hpdLitigationTotal,
			storefrontsTotal,
			storefrontsVacant,
			commercialBuildings
		},
		buildings
	};

	if (buildings.length > 0) {
		managerCache.set(cacheKey, result);
	}

	return json(result, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200' }
	});
};
