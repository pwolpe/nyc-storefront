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
	'biz-search-ext-v3',
	1000 * 60 * 60 * 24 * 7, // 7d cache for resolved NYC businesses & historic venues
	1000
);

let staticIndex: IndexedBiz[] | null = null;

function normBiz(raw: string): string {
	return (raw || '')
		.toLowerCase()
		.replace(/['’`]/g, '')
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function bigrams(s: string): Set<string> {
	const set = new Set<string>();
	if (s.length < 2) {
		if (s) set.add(s);
		return set;
	}
	for (let i = 0; i < s.length - 1; i++) {
		set.add(s.slice(i, i + 2));
	}
	return set;
}

function diceSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const ba = bigrams(a);
	const bb = bigrams(b);
	let overlap = 0;
	for (const g of ba) {
		if (bb.has(g)) overlap++;
	}
	return (2 * overlap) / (ba.size + bb.size);
}

function scoreMatch(qNorm: string, qTokens: string[], item: IndexedBiz): number {
	if (!item.norm) return 0;
	if (item.norm === qNorm) return 120;
	if (item.norm.startsWith(qNorm)) return 105;
	if (item.norm.includes(qNorm)) return 92;

	// Token-level exact / prefix / typo-tolerant fuzzy matching
	if (qTokens.length === 0) return 0;
	let matched = 0;
	let fuzzySum = 0;

	for (const qt of qTokens) {
		let bestTok = 0;
		for (const it of item.tokens) {
			if (it === qt) {
				bestTok = 1.0;
				break;
			}
			if (it.startsWith(qt) && qt.length >= 2) {
				bestTok = Math.max(bestTok, 0.9);
			} else if (qt.length >= 4 && it.length >= 4) {
				const sim = diceSimilarity(qt, it);
				if (sim >= 0.64) {
					bestTok = Math.max(bestTok, sim * 0.85);
				}
			}
		}
		if (bestTok > 0) {
			matched++;
			fuzzySum += bestTok;
		}
	}

	if (matched < qTokens.length) {
		// Allow whole-string fuzzy similarity for slightly misspelled 1-2 word names (e.g. "billmarks west")
		if (qNorm.length >= 6) {
			const wholeSim = diceSimilarity(qNorm, item.norm);
			if (wholeSim >= 0.72) return Math.round(wholeSim * 85);
		}
		return 0;
	}

	return Math.round((fuzzySum / qTokens.length) * 88);
}

function buildingHrefWithTenant(
	cid: string,
	sid: string,
	bbl: string,
	name: string,
	spaceAddress?: string | null,
	primaryLotAddress?: string | null
): string {
	const base = `/cluster/${cid}/block/${sid}/building/${bbl}`;
	const params = new URLSearchParams();
	const spaceNorm = normalizeFrontageAddress(spaceAddress);
	const primaryNorm = normalizeFrontageAddress(primaryLotAddress);
	if (spaceNorm && (!primaryNorm || spaceNorm.compactKey !== primaryNorm.compactKey)) {
		params.set('space', spaceNorm.slug);
	}
	const clean = (name || '').trim();
	if (clean) params.set('tenant', clean);
	const qs = params.toString();
	return qs ? `${base}?${qs}` : base;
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

	// 1b. Post-DOF commercial closures (DOHMH, SLA) with named businesses.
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

	// 2. Prebaked NYC DOHMH + DCWP tenants across 11,600+ commercial BBLs
	const tenants = getAllPrebakedTenants();
	const stMap: Record<'a' | 'r' | 'f', BusinessSearchHit['status']> = {
		a: 'active',
		r: 'recent',
		f: 'former'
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
			push(name, cat || '', stMap[st] || 'active', src === 'R' ? 'DOHMH' : 'DCWP', bbl);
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
		let resolved = findLocationByAddressOrCoord(parsed.address);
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
							resolved = findLocationByAddressOrCoord(parsed.address, geoLat, geoLng);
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
						const isClosed =
							p.businessStatus === 'CLOSED_PERMANENTLY' ||
							p.businessStatus === 'CLOSED_TEMPORARILY';
						const sim = Math.max(
							diceSimilarity(qNorm, normBiz(name)),
							normBiz(name).includes(qNorm) ? 0.95 : 0
						);
						if (sim < 0.45) continue;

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
											targetCid = nearCtx.cid;
											targetSid = nearCtx.sid;
										}
									}
								} catch {
									// non-fatal
								}
							}
						}
						const isExact = normBiz(name) === qNorm;
						hits.push({
							name,
							address: targetAddr,
							category: p.primaryTypeDisplayName?.text?.trim() || 'NYC Venue',
							status: isClosed ? 'former' : 'active',
							source: isClosed ? 'Closed · Google Maps' : 'Google Maps',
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
							score: isExact ? 116 : Math.round(70 + sim * 25)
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
	if (qTokens.length > 0) {
		const mainTok = qTokens
			.slice()
			.sort((a, b) => b.length - a.length)[0]
			.replace(/'/g, "''")
			.toUpperCase();
		if (mainTok.length >= 3) {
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
								$where: `upper(dba) like '%${mainTok}%' AND bbl IS NOT NULL`,
								$group: 'bbl,dba,building,street,cuisine_description',
								$limit: '16'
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
						for (const r of rows) {
							const bbl = String(r.bbl || '').split('.')[0].trim();
							if (!/^[1-5]\d{9}$/.test(bbl)) continue;
							const rawDba = String(r.dba || '').trim();
							if (!rawDba) continue;
							const name = rawDba
								.toLowerCase()
								.replace(/(^|[\s\-/&('])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
							const norm = normBiz(name);
							const sim = diceSimilarity(qNorm, norm);
							const isExact = norm === qNorm;
							const isPrefix = norm.startsWith(qNorm);
							if (!isExact && !isPrefix && !norm.includes(qNorm) && sim < 0.55) continue;

							const rawAddr = `${String(r.building || '').trim()} ${String(r.street || '').trim()}`
								.trim()
								.toLowerCase()
								.replace(/\b([a-z])/g, (c) => c.toUpperCase());
							const lat = parseFloat(r.lat || '');
							const lng = parseFloat(r.lng || '');
							const loc = locMap.get(bbl);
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
							const score = isExact ? 118 : isPrefix ? 102 : Math.round(74 + sim * 20);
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
	}

	// B. NYC Open Restaurants Archive (2020–2023) — preserves closed restaurants/bars purged by DOHMH
	if (qTokens.length > 0) {
		const mainTok = qTokens
			.slice()
			.sort((a, b) => b.length - a.length)[0]
			.replace(/'/g, "''")
			.toUpperCase();
		if (mainTok.length >= 4) {
			tasks.push(
				(async () => {
					const controller = new AbortController();
					const timer = setTimeout(() => controller.abort(), 2400);
					try {
						const url =
							'https://data.cityofnewyork.us/resource/pitm-atqc.json?' +
							new URLSearchParams({
								$select: 'bbl,restaurant_name,doing_business_as_dba,business_address,borough',
								$where: `upper(restaurant_name) like '%${mainTok}%' OR upper(doing_business_as_dba) like '%${mainTok}%'`,
								$limit: '12'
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
							const norm = normBiz(name);
							const sim = diceSimilarity(qNorm, norm);
							if (!norm.includes(qNorm) && sim < 0.55) continue;
							const loc = locMap.get(bbl);
							const resolved = loc
								? { bbl, loc }
								: findLocationByAddressOrCoord(r.business_address || '');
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
								score: Math.round(68 + sim * 22)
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
	}

	const lists = await Promise.all(tasks);
	let merged = lists.flat().sort((a, b) => b.score - a.score);

	// C. Historic NYC Venue Resolver (catches shuttered dive bars & institutions purged by Google Maps,
	//    including typo variants like "Billmarks West" -> "Billymark's West" at 332 9th Ave!)
	if (merged.length === 0 && orKey && qNorm.length >= 5) {
		const historicHits = await resolveHistoricVenueViaAi(query, orKey, platform);
		merged = [...merged, ...historicHits];
	}

	const deduped: BusinessSearchHit[] = [];
	const seen = new Set<string>();
	for (const h of merged) {
		const k = `${normBiz(h.name)}:${h.bbl || normBiz(h.address)}`;
		if (seen.has(k)) continue;
		seen.add(k);
		deduped.push(h);
		if (deduped.length >= 4) break;
	}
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

export const GET: RequestHandler = async ({ url, platform, request, getClientAddress }) => {
	const rawQ = (url.searchParams.get('q') || '').trim().slice(0, 90);
	const qNorm = normBiz(rawQ);
	if (qNorm.length < 2) {
		return json({ hits: [] as BusinessSearchHit[] });
	}
	const qTokens = qNorm.split(' ').filter(Boolean);

	const locMap = getBblLocationMap();
	const hits: BusinessSearchHit[] = [];

	// 1. Live reconciliations first (always fresh from disk/RAM ledger)
	const live = getAllLiveReconciliations();
	for (const [bbl, rec] of Object.entries(live)) {
		if (!rec.businessName) continue;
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
						? 'former'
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
				href: buildingHrefWithTenant(item.cid, item.sid, item.bbl, item.name),
				lat: item.lat,
				lng: item.lng,
				score: s + 12
			});
		}
	}

	// 2. Fast in-memory NYC tenants + openings index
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
			href: buildingHrefWithTenant(item.cid, item.sid, item.bbl, item.name),
			lat: item.lat,
			lng: item.lng,
			score: s
		});
	}

	hits.sort((a, b) => b.score - a.score);
	const topLocalScore = hits[0]?.score ?? 0;

	// 3. When local active index doesn't have an exact match (score < 110), also query live DOHMH
	//    + Google Places + NYC Open Restaurants Archive so restaurants whose building wasn't in DOF
	//    (e.g. Pastis at 52–54 Gansevoort St) aren't shadowed by partial substring matches like "Fleur De Pastis"!
	if (qNorm.length >= 4 && topLocalScore < 110 && !/^\d/.test(qNorm) && !isBotRequest(request)) {
		const extKey = `ext:${qNorm}`;
		const missAt = extMissCache.get(extKey);
		const isRecentMiss = missAt !== undefined && Date.now() - missAt < EXT_MISS_TTL_MS;
		const clientIp = getClientIpSafe(getClientAddress, request);
		const isCachedHit = Boolean(extCache.get(extKey));
		if (!isRecentMiss && (isCachedHit || !checkAiRateLimit('biz-ext', clientIp, 45, 10 * 60 * 1000))) {
			const mapsKey = (
				env.GOOGLE_MAPS_API_KEY ||
				(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
				''
			).trim();
			const orKey = getOpenRouterKey(platform);
			const extHits = await dedupeInFlight(`biz-ext:${qNorm}`, () =>
				queryExternalPlacesAndArchive(rawQ, mapsKey, orKey, platform)
			);
			hits.push(...extHits);
			hits.sort((a, b) => b.score - a.score);
		}
	}

	const deduped: BusinessSearchHit[] = [];
	const seen = new Set<string>();
	for (const h of hits) {
		const hNorm = normBiz(h.name);
		const k = `${hNorm}:${h.bbl || normBiz(h.address)}`;
		if (seen.has(k)) continue;
		// Also collapse duplicate hits for the exact same business name within 100m (e.g. DOHMH exact BBL + Google Maps nearby snap)
		const nearDup = deduped.some((prev) => {
			if (normBiz(prev.name) !== hNorm) return false;
			if (prev.lat != null && prev.lng != null && h.lat != null && h.lng != null) {
				const d = Math.hypot((prev.lat - h.lat) * 111320, (prev.lng - h.lng) * 84000);
				return d <= 100;
			}
			return prev.cid === h.cid && Boolean(prev.cid);
		});
		if (nearDup) continue;
		seen.add(k);
		deduped.push(h);
		if (deduped.length >= 5) break;
	}

	return json(
		{ hits: deduped },
		{
			headers: {
				'Cache-Control': 'public, max-age=60'
			}
		}
	);
};
