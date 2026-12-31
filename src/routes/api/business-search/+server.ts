import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import { PersistentCache } from '$lib/server/cache';
import { checkAiRateLimit, dedupeInFlight, getClientIpSafe, isBotRequest } from '$lib/server/aiGuard';
import { getAllLiveReconciliations } from '$lib/server/liveLedger';
import { getOpeningsIndex } from '$lib/server/openingsIndex';
import { getClosingsIndex } from '$lib/server/closingsIndex';
import { isConfirmedOperatingOpening } from '$lib/currentVacancy';
import {
	callOpenRouter,
	extractJsonObject,
	getFastModel,
	getOpenRouterKey
} from '$lib/server/openrouter';
import {
	findLocationByAddressOrCoord,
	findNearestClusterContext,
	getBblLocationMap
} from '$lib/server/pulseIndex';
import { getDiningHonorsIndex } from '$lib/server/diningHonorsIndex';
import { getDiningRadarIndex } from '$lib/server/diningRadarIndex';
import { getAllPrebakedTenants } from '$lib/server/tenantsIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { normalizeFrontageAddress } from '$lib/buildingSpaces';
import {
	dedupeBusinessHits,
	looksLikePureStreetAddress,
	normBiz,
	pickDistinctiveSocrataTokens,
	scoreBusinessNameMatch
} from '$lib/businessSearch';
import { normalizeNycAddressTypos } from '$lib/searchRescue';
import { buildingHref } from '$lib/urls';

export interface BusinessSearchHit {
	name: string;
	address: string;
	category: string;
	status: 'reopened' | 'closed' | 'evicted' | 'opening' | 'active' | 'recent' | 'former' | 'redev';
	source: string;
	bbl: string;
	cid: string;
	sid: string;
	href: string;
	lat?: number;
	lng?: number;
	score: number;
}

interface IndexedBiz {
	name: string;
	norm: string;
	tokens: string[];
	category: string;
	status: BusinessSearchHit['status'];
	source: string;
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	lat: number;
	lng: number;
}

const extCache = new PersistentCache<BusinessSearchHit[]>(
	'biz-search-ext-v5',
	1000 * 60 * 60 * 24 * 7, // 7d cache for resolved NYC businesses & historic venues
	1000
);

const BORO_NAME_BY_CODE: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

let staticIndex: IndexedBiz[] | null = null;

function scoreMatch(qNorm: string, qTokens: string[], item: IndexedBiz): number {
	return scoreBusinessNameMatch(qNorm, qTokens, item.name);
}

function buildingHrefWithTenant(
	_cid: string,
	_sid: string,
	bbl: string,
	name: string,
	spaceAddress?: string | null,
	primaryLotAddress?: string | null
): string {
	const spaceNorm = normalizeFrontageAddress(spaceAddress);
	const primaryNorm = normalizeFrontageAddress(primaryLotAddress);
	const space =
		spaceNorm && (!primaryNorm || spaceNorm.compactKey !== primaryNorm.compactKey)
			? spaceNorm.slug
			: null;
	const clean = (name || '').trim() || null;
	return buildingHref(bbl, {
		address: primaryLotAddress || spaceAddress || null,
		space,
		tenant: clean
	});
}

function getStaticBizIndex(): IndexedBiz[] {
	if (staticIndex) return staticIndex;
	const locMap = getBblLocationMap();
	const out: IndexedBiz[] = [];
	const seen = new Set<string>();

	const push = (
		name: string,
		category: string,
		status: BusinessSearchHit['status'],
		source: string,
		bbl: string
	) => {
		const cleanName = (name || '').trim();
		if (cleanName.length < 2) return;
		const loc = locMap.get(bbl);
		if (!loc) return;
		const norm = normBiz(cleanName);
		if (!norm) return;
		const dedupe = `${bbl}:${norm}`;
		if (seen.has(dedupe)) return;
		seen.add(dedupe);
		out.push({
			name: cleanName,
			norm,
			tokens: norm.split(' ').filter(Boolean),
			category: category || '',
			status,
			source,
			bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			lat: loc.lat,
			lng: loc.lng
		});
	};

	// 1b. Post-DOF commercial closures (DOHMH, SLA) with named businesses — indexed BEFORE openings
	// so a venue that opened earlier and subsequently closed does not keep a stale 'reopened' badge.
	// Skip unnamed City Marshal evictions (6z8x-wfk4 records only list address/unit, never tenant name)
	// so we never pollute business search or hide active neighboring tenants on corner/multi-bay lots.
	const closings = getClosingsIndex()?.byBbl ?? {};
	for (const [bbl, sig] of Object.entries(closings)) {
		if (!sig?.label || sig.kind === 'evicted') continue;
		const cleanTitle = sig.label
			.replace(/\s*·\s*(Commercial eviction|Closed|License inactive)\s*$/i, '')
			.trim();
		if (!cleanTitle || /^commercial eviction\b/i.test(cleanTitle)) continue;
		push(
			cleanTitle,
			sig.detail || sig.sources.join('+'),
			'closed',
			sig.sources.join('+'),
			bbl
		);
	}

	// 1. Post-DOF openings / liquor / buildouts with real business names
	const openings = getOpeningsIndex()?.byBbl ?? {};
	for (const [bbl, sig] of Object.entries(openings)) {
		if (!sig?.label) continue;
		if (/^(?:new\s+|ground-floor\s+|commercial\s+|retail\s+|renovation\b)/i.test(sig.label)) {
			continue;
		}
		const status: BusinessSearchHit['status'] =
			isConfirmedOperatingOpening(sig)
				? 'reopened'
				: sig.kind === 'demolished' || sig.kind === 'redevelopment'
					? 'redev'
					: 'opening';
		push(sig.label, sig.detail || sig.sources.join('+'), status, sig.sources.join('+'), bbl);
	}

	// 2. Prebaked NYC DOHMH + DCWP tenants across 11,600+ commercial BBLs
	const tenants = getAllPrebakedTenants();
	const stMap: Record<'a' | 'r' | 'f', BusinessSearchHit['status']> = {
		a: 'active',
		r: 'recent',
		f: 'former'
	};
	const srcLabelMap: Record<string, string> = {
		R: 'DOHMH',
		L: 'DCWP',
		D: 'Dining Out NYC',
		G: 'NYS Retail Food',
		C: 'NYS OCM'
	};
	for (const [bbl, rows] of Object.entries(tenants)) {
		const closing = closings[bbl];
		for (const [name, cat, src, st] of rows) {
			// If this BBL already has a named DOHMH/SLA 2026 closing matching this tenant name, skip stale 'active' duplicate
			if (closing && closing.kind !== 'evicted' && closing.label) {
				const nClean = normBiz(name);
				const cClean = normBiz(closing.label);
				const cFirst = cClean.split(' ')[0] || '';
				const GENERIC_FIRST = new Set([
					'the', 'la', 'le', 'el', 'new', 'nyc', 'east', 'west', 'north', 'south',
					'cafe', 'bar', 'deli', 'pizza', 'sushi', 'coffee', 'house', 'kitchen', 'club', 'little'
				]);
				const firstTokenMatch =
					cFirst.length >= 4 && !GENERIC_FIRST.has(cFirst) && nClean.split(' ').includes(cFirst);
				if (nClean.length >= 4 && (cClean.includes(nClean) || nClean.includes(cClean) || firstTokenMatch)) {
					continue;
				}
			}
			push(name, cat || '', stMap[st] || 'active', srcLabelMap[src] || 'DCWP', bbl);
		}
	}

	// 2b. Official Michelin Guide NYC & James Beard Awards (0ms instant lookup, including non-DOF BBLs!)
	const pushWithContext = (
		name: string,
		category: string,
		status: BusinessSearchHit['status'],
		source: string,
		bbl: string,
		cid: string,
		sid: string,
		address: string,
		lat: number,
		lng: number
	) => {
		const cleanName = (name || '').trim();
		if (cleanName.length < 2 || !bbl || !cid || !sid) return;
		const norm = normBiz(cleanName);
		if (!norm) return;
		const dedupe = `${bbl}:${norm}`;
		if (seen.has(dedupe)) return;
		seen.add(dedupe);
		out.push({
			name: cleanName,
			norm,
			tokens: norm.split(' ').filter(Boolean),
			category: category || '',
			status,
			source,
			bbl,
			cid,
			sid,
			address: address || '',
			lat,
			lng
		});
	};

	for (const h of getDiningHonorsIndex().items) {
		const badge =
			h.michelin === '3-star'
				? '★★★ Michelin'
				: h.michelin === '2-star'
					? '★★ Michelin'
					: h.michelin === '1-star'
						? '★ Michelin'
						: h.michelin === 'bib-gourmand'
							? 'Bib Gourmand'
							: 'James Beard';
		pushWithContext(
			h.name,
			`${h.cuisine} · ${badge}`,
			'active',
			badge,
			h.bbl,
			h.cid,
			h.sid,
			h.address,
			h.lat,
			h.lng
		);
	}

	for (const r of getDiningRadarIndex().items) {
		pushWithContext(
			r.name,
			r.cuisine || r.licenseType || 'Restaurant',
			r.stage === 'just_opened' ? 'active' : 'opening',
			r.stage === 'liquor_pending' ? 'SLA Pending' : 'Dining Radar',
			r.bbl,
			r.cid,
			r.sid,
			r.address,
			r.lat,
			r.lng
		);
	}

	// 3. Notable historic NYC storefronts purged from active registries
	push('Baden Baden (K-Town)', 'Former Korean Fried Chicken & Pub', 'former', 'NYC History', '1008330060');
	push('Grand Sichuan (9th Ave)', 'Former Sichuan Restaurant · Chelsea', 'former', 'NYC History', '1007220037');
	push("Billymark's West", 'Former Dive Bar · Chelsea', 'former', 'NYC History', '1007530001');

	staticIndex = out;
	return out;
}

interface RawPlaceHit {
	displayName?: { text?: string };
	formattedAddress?: string;
	businessStatus?: string;
	primaryTypeDisplayName?: { text?: string };
	location?: { latitude?: number; longitude?: number };
}

async function resolveHistoricVenueViaAi(
	query: string,
	orKey: string,
	platform?: App.Platform
): Promise<BusinessSearchHit[]> {
	if (!orKey || query.length < 5) return [];
	try {
		const ai = await callOpenRouter({
			apiKey: orKey,
			model: getFastModel(platform),
			system: `You are a New York City local history & retail directory expert.
Given a user search string (which may contain minor typos or dropped apostrophes, e.g. "Billmarks West" -> "Billymark's West", "Chumleys" -> "Chumley's"), identify if it refers to a real current or former NYC storefront business, bar, restaurant, theater, or shop.
Return strict JSON only:
{"found":true,"name":"Official Business Name","address":"332 9th Ave","borough":"Manhattan","category":"Dive Bar","status":"former","years":"1956–2021"}
or {"found":false} if you are not confident of the exact NYC street address.
NEVER guess or invent a street address — only return found:true when you are confident of the real house number and street.`,
			user: `NYC business/bar lookup: "${query}"`,
			jsonMode: true,
			temperature: 0.1,
			maxTokens: 160,
			timeoutMs: 5500,
			injectTemporalContext: false
		});

		const parsed = extractJsonObject<{
			found?: boolean;
			name?: string;
			address?: string;
			borough?: string;
			category?: string;
			status?: 'active' | 'former';
			years?: string;
		}>(ai.text);

		if (!parsed?.found || !parsed.name || !parsed.address) return [];

		// Resolve the street address to our exact NYC cluster/block/building BBL
		const parsedBoroCode = /manhattan|new york/i.test(parsed.borough || '')
			? '1'
			: /bronx/i.test(parsed.borough || '')
				? '2'
				: /brooklyn|kings/i.test(parsed.borough || '')
					? '3'
					: /queens/i.test(parsed.borough || '')
						? '4'
						: /staten/i.test(parsed.borough || '')
							? '5'
							: undefined;
		let resolved = findLocationByAddressOrCoord(parsed.address, null, null, {
			boroughCode: parsedBoroCode
		});
		let geoLat: number | undefined;
		let geoLng: number | undefined;
		let geoBbl = '';

		if (!resolved) {
			try {
				const geoUrl = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(`${parsed.address}, ${parsed.borough || 'New York'}, NY`)}&size=1`;
				const gRes = await globalThis.fetch(geoUrl, { signal: AbortSignal.timeout(2500) });
				if (gRes.ok) {
					const geo = (await gRes.json()) as {
						features?: Array<{
							geometry?: { coordinates?: [number, number] };
							properties?: { addendum?: { pad?: { bbl?: string } } };
						}>;
					};
					const feat = geo.features?.[0];
					const coords = feat?.geometry?.coordinates;
					if (coords && coords.length >= 2) {
						geoLng = coords[0];
						geoLat = coords[1];
						geoBbl = String(feat?.properties?.addendum?.pad?.bbl || '').replace(/\D/g, '');
						const locMap = getBblLocationMap();
						const directLoc = geoBbl ? locMap.get(geoBbl) : undefined;
						if (directLoc) {
							resolved = { bbl: geoBbl, loc: directLoc };
						} else {
							resolved = findLocationByAddressOrCoord(parsed.address, geoLat, geoLng, {
								forBbl: geoBbl || undefined,
								boroughCode: parsedBoroCode
							});
						}
					}
				}
			} catch {
				// non-fatal
			}
		}

		if (!resolved && (geoLat == null || geoLng == null)) return [];

		const catParts = [parsed.category || 'NYC Venue', parsed.years ? `(${parsed.years})` : ''].filter(Boolean);
		return [
			{
				name: parsed.name.trim(),
				address: resolved?.loc.address || parsed.address.trim(),
				category: catParts.join(' '),
				status: parsed.status === 'active' ? 'active' : 'former',
				source: parsed.status === 'active' ? 'NYC Directory' : 'Historic NYC',
				bbl: resolved?.bbl || geoBbl,
				cid: resolved?.loc.cid || '',
				sid: resolved?.loc.sid || '',
				href: resolved
					? buildingHrefWithTenant(
							resolved.loc.cid,
							resolved.loc.sid,
							resolved.bbl,
							parsed.name.trim(),
							parsed.address,
							resolved.loc.address
						)
					: '',
				lat: resolved?.loc.lat ?? geoLat,
				lng: resolved?.loc.lng ?? geoLng,
				score: 94
			}
		];
	} catch {
		return [];
	}
}

async function queryExternalPlacesAndArchive(
	query: string,
	mapsKey: string,
	orKey: string,
	platform?: App.Platform
): Promise<BusinessSearchHit[]> {
	const cacheKey = normBiz(query);
	const cached = extCache.get(cacheKey);
	if (cached) return cached;

	const qNorm = normBiz(query);
	const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);

	const tasks: Array<Promise<BusinessSearchHit[]>> = [];

	// A. Google Places Text Search (scoped to NYC — catches active AND permanently closed venues)
	if (mapsKey) {
		tasks.push(
			(async () => {
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 2800);
				try {
					const res = await globalThis.fetch('https://places.googleapis.com/v1/places:searchText', {
						method: 'POST',
						signal: controller.signal,
						headers: {
							'Content-Type': 'application/json',
							'X-Goog-Api-Key': mapsKey,
							'X-Goog-FieldMask':
								'places.displayName,places.formattedAddress,places.businessStatus,places.primaryTypeDisplayName,places.location'
						},
						body: JSON.stringify({
							textQuery: `${query} New York City`,
							maxResultCount: 4,
							locationBias: {
								circle: {
									center: { latitude: 40.7306, longitude: -73.9866 },
									radius: 22000
								}
							}
						})
					});
					clearTimeout(timer);
					if (!res.ok) return [];
					const data = (await res.json()) as { places?: RawPlaceHit[] };
					const hits: BusinessSearchHit[] = [];
					for (const p of data.places || []) {
						const name = p.displayName?.text?.trim() || '';
						const fmtAddr = p.formattedAddress?.trim() || '';
						if (!name || !fmtAddr) continue;
						if (!/\bNY\s+1(?:0[0-4]|1[0-46])\d{2}\b/.test(fmtAddr)) continue;
						const lat = p.location?.latitude ?? null;
						const lng = p.location?.longitude ?? null;
						const resolved = findLocationByAddressOrCoord(fmtAddr, lat, lng);
						const isPermClosed = p.businessStatus === 'CLOSED_PERMANENTLY';
						const isTempClosed = p.businessStatus === 'CLOSED_TEMPORARILY';
						const nameScore = scoreBusinessNameMatch(qNorm, qTokens, name, {
							allowQueryContainsCandidate: true
						});
						if (nameScore <= 0) continue;

						const shortAddr = fmtAddr.split(',')[0].trim();
						let targetBbl = resolved?.bbl || '';
						let targetCid = resolved?.loc.cid || '';
						let targetSid = resolved?.loc.sid || '';
						let targetAddr = resolved?.loc.address || shortAddr;
						if (!resolved && lat != null && lng != null) {
							const nearCtx = findNearestClusterContext(lat, lng);
							if (nearCtx) {
								try {
									const gRes = await globalThis.fetch(
										`https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(fmtAddr)}&size=1`,
										{ signal: AbortSignal.timeout(1800) }
									);
									if (gRes.ok) {
										const gData = (await gRes.json()) as {
											features?: Array<{ properties?: { addendum?: { pad?: { bbl?: string } } } }>;
										};
										const b = String(gData.features?.[0]?.properties?.addendum?.pad?.bbl || '').replace(/\D/g, '');
										if (/^[1-5]\d{9}$/.test(b)) {
											targetBbl = b;
											const locFromPad = getBblLocationMap().get(b);
											targetCid = locFromPad?.cid || nearCtx.cid;
											targetSid = locFromPad?.sid || nearCtx.sid;
										}
									}
								} catch {
									// non-fatal
								}
							}
						}
						hits.push({
							name,
							address: targetAddr,
							category: p.primaryTypeDisplayName?.text?.trim() || 'NYC Venue',
							status: isPermClosed ? 'former' : isTempClosed ? 'recent' : 'active',
							source: isPermClosed
								? 'Closed · Google Maps'
								: isTempClosed
									? 'Temporarily Closed · Google Maps'
									: 'Google Maps',
							bbl: targetBbl,
							cid: targetCid,
							sid: targetSid,
							href:
								targetCid && targetSid && targetBbl
									? buildingHrefWithTenant(
											targetCid,
											targetSid,
											targetBbl,
											name,
											shortAddr,
											resolved?.loc.address || shortAddr
										)
									: '',
							lat: resolved?.loc.lat ?? lat ?? undefined,
							lng: resolved?.loc.lng ?? lng ?? undefined,
							score: nameScore >= 120 ? 116 : Math.min(110, Math.max(72, nameScore - 2))
						});
					}
					return hits;
				} catch {
					clearTimeout(timer);
					return [];
				}
			})()
		);
	}

	// A2. Live NYC DOHMH Active Restaurant Registry (43nn-pn8j) — catches ANY permitted NYC restaurant
	//     even if its building wasn't filed in DOF's storefront registry (e.g. Pastis at 52–54 Gansevoort St!)
	const dohmhTokens = pickDistinctiveSocrataTokens(query, 3);
	if (dohmhTokens.length > 0) {
		const whereParts = dohmhTokens.map(
			(t) => `upper(dba) like '%${t.replace(/'/g, "''")}%'`
		);
		tasks.push(
			(async () => {
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 2400);
				try {
					const url =
						'https://data.cityofnewyork.us/resource/43nn-pn8j.json?' +
						new URLSearchParams({
							$select:
								'bbl,dba,building,street,cuisine_description,max(latitude) as lat,max(longitude) as lng',
							$where: `${whereParts.join(' AND ')} AND bbl IS NOT NULL`,
							$group: 'bbl,dba,building,street,cuisine_description',
							$limit: '40'
						}).toString();
						const res = await globalThis.fetch(url, {
							signal: controller.signal,
							headers: socrataHeaders(url)
						});
						clearTimeout(timer);
						if (!res.ok) return [];
						const rows = (await res.json()) as Array<{
							bbl?: string;
							dba?: string;
							building?: string;
							street?: string;
							cuisine_description?: string;
							lat?: string;
							lng?: string;
						}>;
						const locMap = getBblLocationMap();
						const hits: BusinessSearchHit[] = [];
						let padUpgrades = 0;
						for (const r of rows) {
							let bbl = String(r.bbl || '').split('.')[0].trim();
							if (!/^[1-5]\d{9}$/.test(bbl)) continue;
							const rawDba = String(r.dba || '').trim();
							if (!rawDba) continue;
							const name = rawDba
								.toLowerCase()
								.replace(/(^|[\s\-/&('])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
							const matchScore = scoreBusinessNameMatch(qNorm, qTokens, name);
							if (matchScore <= 0) continue;

							const rawAddr = `${String(r.building || '').trim()} ${String(r.street || '').trim()}`
								.replace(/\s+/g, ' ')
								.trim()
								.toLowerCase()
								.replace(/\b([a-z])/g, (c) => c.toUpperCase());
							const lat = parseFloat(r.lat || '');
							const lng = parseFloat(r.lng || '');
							let loc = locMap.get(bbl);

							// DOHMH occasionally stamps stale pre-condo or easement BBLs (e.g. 515 W 18th St ->
							// High Line lot 1006900029 instead of Lantern House condo billing lot 1006907503).
							// For non-DOF BBLs, verify canonical PAD BBL on the same tax block via NYC Geosearch.
							if (!loc && rawAddr && padUpgrades < 3) {
								padUpgrades++;
								try {
									const boroLabel = BORO_NAME_BY_CODE[bbl[0]] || 'New York';
									const gRes = await globalThis.fetch(
										`https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(`${rawAddr}, ${boroLabel}, NY`)}&size=1`,
										{ signal: AbortSignal.timeout(1400) }
									);
									if (gRes.ok) {
										const gData = (await gRes.json()) as {
											features?: Array<{ properties?: { addendum?: { pad?: { bbl?: string } } } }>;
										};
										const padBbl = String(
											gData.features?.[0]?.properties?.addendum?.pad?.bbl || ''
										).replace(/\D/g, '');
										if (/^[1-5]\d{9}$/.test(padBbl) && padBbl.slice(0, 6) === bbl.slice(0, 6)) {
											bbl = padBbl;
											loc = locMap.get(bbl);
										}
									}
								} catch {
									// non-fatal; keep DOHMH BBL
								}
							}

							const nearCtx =
								!loc && Number.isFinite(lat) && Number.isFinite(lng)
									? findNearestClusterContext(lat, lng)
									: null;
							const cid = loc?.cid || nearCtx?.cid || '';
							const sid = loc?.sid || nearCtx?.sid || '';
							if (!cid || !sid) continue;

							const cuisine =
								r.cuisine_description && !/^(other|not listed)/i.test(r.cuisine_description)
									? r.cuisine_description.trim()
									: 'Restaurant';
							const score = matchScore >= 120 ? 118 : Math.min(112, matchScore);
							hits.push({
								name,
								address: rawAddr || loc?.address || '',
								category: cuisine,
								status: 'active',
								source: 'DOHMH',
								bbl,
								cid,
								sid,
								href: buildingHrefWithTenant(
									cid,
									sid,
									bbl,
									name,
									rawAddr || null,
									loc?.address || rawAddr || null
								),
								lat: Number.isFinite(lat) ? lat : loc?.lat,
								lng: Number.isFinite(lng) ? lng : loc?.lng,
								score
							});
						}
						return hits;
					} catch {
						clearTimeout(timer);
						return [];
					}
				})()
			);
	}

	// B. NYC Open Restaurants Archive (2020–2023) — preserves closed restaurants/bars purged by DOHMH
	const archiveTokens = pickDistinctiveSocrataTokens(query, 4);
	if (archiveTokens.length > 0) {
		const archWhere = archiveTokens
			.map((t) => {
				const esc = t.replace(/'/g, "''");
				return `(upper(restaurant_name) like '%${esc}%' OR upper(doing_business_as_dba) like '%${esc}%')`;
			})
			.join(' AND ');
		tasks.push(
			(async () => {
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 2400);
				try {
					const url =
						'https://data.cityofnewyork.us/resource/pitm-atqc.json?' +
						new URLSearchParams({
							$select: 'bbl,restaurant_name,doing_business_as_dba,business_address,borough',
							$where: archWhere,
							$limit: '24'
						}).toString();
						const res = await globalThis.fetch(url, {
							signal: controller.signal,
							headers: socrataHeaders(url)
						});
						clearTimeout(timer);
						if (!res.ok) return [];
						const rows = (await res.json()) as Array<{
							bbl?: string;
							restaurant_name?: string;
							doing_business_as_dba?: string;
							business_address?: string;
						}>;
						const locMap = getBblLocationMap();
						const hits: BusinessSearchHit[] = [];
						for (const r of rows) {
							const bbl = (r.bbl || '').split('.')[0].trim();
							const name = (r.doing_business_as_dba || r.restaurant_name || '').trim();
							if (!name) continue;
							const matchScore = scoreBusinessNameMatch(qNorm, qTokens, name);
							if (matchScore <= 0) continue;
							const boroCode = /^[1-5]\d{9}$/.test(bbl) ? bbl[0] : undefined;
							const loc = locMap.get(bbl);
							const resolved = loc
								? { bbl, loc }
								: findLocationByAddressOrCoord(r.business_address || '', null, null, {
										boroughCode: boroCode
									});
							if (!resolved) continue;
							hits.push({
								name,
								address: resolved.loc.address || r.business_address || '',
								category: 'Former Restaurant / Bar',
								status: 'former',
								source: 'NYC Archive (2020–23)',
								bbl: resolved.bbl,
								cid: resolved.loc.cid,
								sid: resolved.loc.sid,
								href: buildingHrefWithTenant(
									resolved.loc.cid,
									resolved.loc.sid,
									resolved.bbl,
									name,
									r.business_address,
									resolved.loc.address
								),
								lat: resolved.loc.lat,
								lng: resolved.loc.lng,
								score: Math.min(92, Math.max(68, matchScore - 8))
							});
						}
						return hits;
					} catch {
						clearTimeout(timer);
						return [];
					}
				})()
			);
	}

	const lists = await Promise.all(tasks);
	let merged = lists.flat().sort((a, b) => b.score - a.score);

	// C. Historic NYC Venue Resolver (catches shuttered dive bars & institutions purged by Google Maps,
	//    including typo variants like "Billmarks West" -> "Billymark's West" at 332 9th Ave!)
	if (merged.length === 0 && orKey && qNorm.length >= 5) {
		const historicHits = await resolveHistoricVenueViaAi(query, orKey, platform);
		merged = [...merged, ...historicHits];
	}

	const deduped = dedupeBusinessHits(merged, 4);
	if (deduped.length > 0) {
		extCache.set(cacheKey, deduped);
	} else {
		// Short negative cache so repeated/bot misses don't re-hit paid Google Places / OpenRouter
		extMissCache.set(cacheKey, Date.now());
		if (extMissCache.size > 600) {
			const oldest = extMissCache.keys().next().value;
			if (oldest !== undefined) extMissCache.delete(oldest);
		}
	}
	return deduped;
}

const extMissCache = new Map<string, number>();
const EXT_MISS_TTL_MS = 1000 * 60 * 5;

interface AiSearchRescueDecision {
	found: boolean;
	corrected?: string;
	kind?: 'business' | 'address';
	address?: string;
	borough?: string;
}

const searchRescueCache = new PersistentCache<AiSearchRescueDecision>(
	'search-rescue-v1',
	1000 * 60 * 60 * 24 * 30,
	2500
);

const GENERIC_RESCUE_SKIP = new Set([
	'pizza',
	'coffee',
	'bakery',
	'deli',
	'bar',
	'bars',
	'hotel',
	'sushi',
	'ramen',
	'cafe',
	'restaurant',
	'restaurants',
	'pharmacy',
	'grocery',
	'gym',
	'bank',
	'store',
	'shop',
	'food',
	'wine',
	'tacos',
	'burger',
	'burgers',
	'bookstore',
	'cinema',
	'gallery',
	'museum'
]);

function boroughCodeFromName(borough?: string): string | undefined {
	if (!borough) return undefined;
	if (/manhattan|new york/i.test(borough)) return '1';
	if (/bronx/i.test(borough)) return '2';
	if (/brooklyn|kings/i.test(borough)) return '3';
	if (/queens/i.test(borough)) return '4';
	if (/staten island/i.test(borough)) return '5';
	return undefined;
}

async function resolveCorrectedAddressHit(
	addressStr: string,
	borough?: string,
	labelName?: string
): Promise<BusinessSearchHit | null> {
	const cleaned = addressStr.trim();
	if (!cleaned) return null;
	const boroCode = boroughCodeFromName(borough);
	let resolved = findLocationByAddressOrCoord(cleaned, null, null, { boroughCode: boroCode });
	let geoLat: number | undefined;
	let geoLng: number | undefined;
	let geoBbl = '';
	let geoLabel = cleaned;

	if (!resolved) {
		try {
			const geoUrl = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(`${cleaned}, ${borough || 'New York'}, NY`)}&size=1`;
			const gRes = await globalThis.fetch(geoUrl, { signal: AbortSignal.timeout(2500) });
			if (gRes.ok) {
				const geo = (await gRes.json()) as {
					features?: Array<{
						geometry?: { coordinates?: [number, number] };
						properties?: { name?: string; addendum?: { pad?: { bbl?: string } } };
					}>;
				};
				const feat = geo.features?.[0];
				const coords = feat?.geometry?.coordinates;
				if (coords && coords.length >= 2) {
					geoLng = coords[0];
					geoLat = coords[1];
					geoBbl = String(feat?.properties?.addendum?.pad?.bbl || '').replace(/\D/g, '');
					geoLabel = String(feat?.properties?.name || cleaned);
					const locMap = getBblLocationMap();
					const directLoc = geoBbl ? locMap.get(geoBbl) : undefined;
					if (directLoc) {
						resolved = { bbl: geoBbl, loc: directLoc };
					} else {
						resolved = findLocationByAddressOrCoord(geoLabel, geoLat, geoLng, {
							forBbl: geoBbl || undefined,
							boroughCode: boroCode
						});
					}
				}
			}
		} catch {
			// non-fatal
		}
	}

	if (!resolved && (geoLat == null || geoLng == null)) return null;
	const finalAddr = resolved?.loc.address || geoLabel;
	const finalName = labelName ? labelName.trim() : finalAddr;
	const href = resolved
		? labelName
			? buildingHrefWithTenant(
					resolved.loc.cid,
					resolved.loc.sid,
					resolved.bbl,
					finalName,
					cleaned,
					resolved.loc.address
				)
			: buildingHref(resolved.bbl, { address: resolved.loc.address })
		: '';

	return {
		name: finalName,
		address: finalAddr,
		category: labelName ? 'NYC Venue' : 'NYC Address',
		status: 'active',
		source: 'NYC Address',
		bbl: resolved?.bbl || geoBbl,
		cid: resolved?.loc.cid || '',
		sid: resolved?.loc.sid || '',
		href,
		lat: resolved?.loc.lat ?? geoLat,
		lng: resolved?.loc.lng ?? geoLng,
		score: 96
	};
}

/**
 * Ultra-fast cached AI spell & intent rescue (fires ONLY when normal search returns 0 strong hits).
 * Rewrites phonetic typos ("balthazaar" -> "Balthazar", "le bernadin" -> "Le Bernardin",
 * "peter looger" -> "Peter Luger", "52 gansevort" -> "52 Gansevoort St") or short descriptive
 * cues ("jazz club 7th ave" -> "Village Vanguard") into a canonical NYC lookup query, which
 * is then verified strictly against our own NYC tenant/Places/GeoSearch indexes.
 */
async function resolveSearchSpellOrIntentViaAi(
	query: string,
	orKey: string,
	platform?: App.Platform
): Promise<AiSearchRescueDecision> {
	const qNorm = normBiz(query);
	if (!orKey || qNorm.length < 4 || GENERIC_RESCUE_SKIP.has(qNorm)) {
		return { found: false };
	}

	const cached = searchRescueCache.get(qNorm);
	if (cached) return cached;

	try {
		const ai = await callOpenRouter({
			apiKey: orKey,
			model: getFastModel(platform),
			system: `You are a New York City storefront, restaurant, bar, cultural venue, and street-address spell-checker.
Given a user's search string (which may contain typos, phonetic spellings, dropped apostrophes, or a short descriptive cue like "balthazaar", "le bernadin", "peter looger", "katz delly", "via carotta", "lartuzi", "52 gansevort", "french bistro spring st", "jazz club 7th ave"), identify the single real NYC business, venue, or street address the user most likely meant.
Return strict JSON ONLY:
{"found":true,"corrected":"Official NYC Name or Street Address","kind":"business"|"address","address":"optional exact street address if helpful","borough":"optional NYC borough"}
or {"found":false} if it is gibberish, too generic (like "pizza" or "best bars"), or you are not confident.
NEVER invent a fake business or guess an uncertain house number.`,
			user: `NYC search rescue: "${query}"`,
			jsonMode: true,
			temperature: 0.0,
			maxTokens: 120,
			timeoutMs: 3200,
			injectTemporalContext: false
		});

		const parsed = extractJsonObject<AiSearchRescueDecision>(ai.text);
		const result: AiSearchRescueDecision =
			parsed?.found && typeof parsed.corrected === 'string' && parsed.corrected.trim().length >= 2
				? {
						found: true,
						corrected: parsed.corrected.trim().slice(0, 80),
						kind: parsed.kind === 'address' ? 'address' : 'business',
						address: typeof parsed.address === 'string' ? parsed.address.trim().slice(0, 80) : undefined,
						borough: typeof parsed.borough === 'string' ? parsed.borough.trim().slice(0, 30) : undefined
					}
				: { found: false };

		searchRescueCache.set(qNorm, result);
		return result;
	} catch {
		return { found: false };
	}
}

function searchLocalBusinessIndex(
	rawQ: string,
	locMap: ReturnType<typeof getBblLocationMap>
): BusinessSearchHit[] {
	const qNorm = normBiz(rawQ);
	if (qNorm.length < 2) return [];
	const qTokens = qNorm.split(' ').filter(Boolean);
	const hits: BusinessSearchHit[] = [];

	// 1. Live reconciliations first (always fresh from disk/RAM ledger)
	const live = getAllLiveReconciliations();
	for (const [bbl, rec] of Object.entries(live)) {
		if (!rec.businessName || rec.status === 'vacant') continue;
		const loc = locMap.get(bbl);
		if (!loc) continue;
		const norm = normBiz(rec.businessName);
		const item: IndexedBiz = {
			name: rec.businessName,
			norm,
			tokens: norm.split(' ').filter(Boolean),
			category: rec.primaryType || (rec.status === 'reopened' ? 'Reopened Storefront' : 'Live Update'),
			status:
				rec.status === 'reopened'
					? 'reopened'
					: rec.status === 'closed'
						? 'closed'
						: 'redev',
			source: 'Live verified',
			bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			lat: loc.lat,
			lng: loc.lng
		};
		const s = scoreMatch(qNorm, qTokens, item);
		if (s > 0) {
			hits.push({
				name: item.name,
				address: item.address,
				category: item.category,
				status: item.status,
				source: item.source,
				bbl: item.bbl,
				cid: item.cid,
				sid: item.sid,
				href: buildingHrefWithTenant(item.cid, item.sid, item.bbl, item.name, item.address, item.address),
				lat: item.lat,
				lng: item.lng,
				score: s >= 120 ? 124 : s + 4
			});
		}
	}

	// 2. Fast in-memory NYC tenants + openings + Michelin/Beard honors index
	const index = getStaticBizIndex();
	for (const item of index) {
		const s = scoreMatch(qNorm, qTokens, item);
		if (s <= 0) continue;
		hits.push({
			name: item.name,
			address: item.address,
			category: item.category,
			status: item.status,
			source: item.source,
			bbl: item.bbl,
			cid: item.cid,
			sid: item.sid,
			href: buildingHrefWithTenant(item.cid, item.sid, item.bbl, item.name, item.address, item.address),
			lat: item.lat,
			lng: item.lng,
			score: s
		});
	}

	hits.sort((a, b) => b.score - a.score);
	return hits;
}

export const GET: RequestHandler = async ({ url, platform, request, getClientAddress }) => {
	const rawQ = (url.searchParams.get('q') || '').trim().slice(0, 90);
	const allowAddress = url.searchParams.get('allowAddress') === '1';
	const qNorm = normBiz(rawQ);
	if (qNorm.length < 2) {
		return json({ hits: [] as BusinessSearchHit[] });
	}

	const locMap = getBblLocationMap();
	const hits: BusinessSearchHit[] = searchLocalBusinessIndex(rawQ, locMap);
	let correctedQuery: string | null = null;

	// Instant 0ms NYC street/neighborhood typo normalization (e.g. "bleeker st pizza" -> "bleecker st pizza")
	const typoFix = normalizeNycAddressTypos(rawQ);
	if (typoFix.changed && (hits.length === 0 || hits[0].score < 90)) {
		const normHits = searchLocalBusinessIndex(typoFix.normalized, locMap);
		if (normHits.length > 0 && normHits[0].score > (hits[0]?.score ?? 0)) {
			hits.push(...normHits);
			hits.sort((a, b) => b.score - a.score);
			correctedQuery = typoFix.normalized;
		}
	}

	const hasExactActiveLocal = hits.some(
		(h) =>
			h.score >= 120 &&
			(h.status === 'active' || h.status === 'reopened' || h.status === 'opening')
	);

	const mapsKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();
	const orKey = getOpenRouterKey(platform);
	const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
	const allowExternal = isLocal || !isBotRequest(request);
	const clientIp = getClientIpSafe(getClientAddress, request);

	// 3. Query live DOHMH + Google Places + NYC Open Restaurants Archive whenever we don't already have
	//    an exact active local match — so non-DOF buildings, relocated venues, and multi-location spots
	//    aren't shadowed by partial or shuttered local matches!
	if (
		qNorm.length >= 3 &&
		!hasExactActiveLocal &&
		!looksLikePureStreetAddress(rawQ) &&
		allowExternal
	) {
		const missAt = extMissCache.get(qNorm);
		const isRecentMiss = missAt !== undefined && Date.now() - missAt < EXT_MISS_TTL_MS;
		const isCachedHit = Boolean(extCache.get(qNorm));
		if (!isRecentMiss && (isCachedHit || isLocal || !checkAiRateLimit('biz-ext', clientIp, 45, 10 * 60 * 1000))) {
			const extHits = await dedupeInFlight(`biz-ext:${qNorm}`, () =>
				queryExternalPlacesAndArchive(rawQ, mapsKey, '', platform)
			);
			hits.push(...extHits);
			hits.sort((a, b) => b.score - a.score);
		}
	}

	// 4. Cached AI Spell & Intent Rescue: ONLY fires when normal search returned 0 strong hits (< 82)
	//    and re-queries our OWN verified NYC indexes so every returned link is grounded in a real BBL.
	const topScoreBeforeRescue = hits[0]?.score ?? 0;
	if (
		qNorm.length >= 4 &&
		(hits.length === 0 || topScoreBeforeRescue < 82) &&
		(!looksLikePureStreetAddress(rawQ) || allowAddress) &&
		orKey &&
		allowExternal
	) {
		const isCachedRescue = Boolean(searchRescueCache.get(qNorm));
		if (isCachedRescue || isLocal || !checkAiRateLimit('biz-rescue', clientIp, 30, 10 * 60 * 1000)) {
			const rescue = await dedupeInFlight(`biz-rescue:${qNorm}`, () =>
				resolveSearchSpellOrIntentViaAi(rawQ, orKey, platform)
			);
			if (rescue.found && rescue.corrected) {
				const rescuedHits: BusinessSearchHit[] = [];
				if (rescue.kind === 'address') {
					const addrHit = await resolveCorrectedAddressHit(rescue.corrected, rescue.borough);
					if (addrHit) rescuedHits.push(addrHit);
				} else if (normBiz(rescue.corrected) !== qNorm) {
					const localRescued = searchLocalBusinessIndex(rescue.corrected, locMap);
					rescuedHits.push(...localRescued);
					const hasStrongRescuedLocal = localRescued.some((h) => h.score >= 100);
					if (!hasStrongRescuedLocal) {
						const extRescued = await dedupeInFlight(`biz-ext:${normBiz(rescue.corrected)}`, () =>
							queryExternalPlacesAndArchive(rescue.corrected!, mapsKey, '', platform)
						);
						rescuedHits.push(...extRescued);
					}
					if (rescuedHits.length === 0 && rescue.address) {
						const histHit = await resolveCorrectedAddressHit(
							rescue.address,
							rescue.borough,
							rescue.corrected
						);
						if (histHit) rescuedHits.push(histHit);
					}
				}

				if (rescuedHits.length > 0) {
					rescuedHits.sort((a, b) => b.score - a.score);
					// Replace weak noisy hits (< 82) with the verified rescued hits
					hits.length = 0;
					hits.push(...rescuedHits);
					correctedQuery = rescue.corrected;
				}
			}
		}
	}

	const deduped = dedupeBusinessHits(hits, 5);

	return json(
		{
			hits: deduped,
			...(correctedQuery ? { correctedQuery } : {})
		},
		{
			headers: {
				'Cache-Control': 'public, max-age=60'
			}
		}
	);
};
