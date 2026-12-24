import { PersistentCache } from './cache';
import { normalizeFrontageAddress } from '$lib/buildingSpaces';
import { tenantNamesMatch } from '$lib/tenantStatus';
import {
	rankPlacePhotoCandidates,
	type PlacePhotoCandidate,
	type RawPlacePhoto
} from '$lib/heroPhotoPicker';

export interface LivePlaceSignal {
	name: string;
	formattedAddress: string;
	businessStatus: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY' | 'UNKNOWN';
	rating: number | null;
	reviewCount: number | null;
	primaryType: string | null;
	isGroundFloorRetail: boolean;
	distanceM: number | null;
	mapsUrl: string | null;
	websiteUrl: string | null;
	openNow: boolean | null;
	photoName: string | null;
	photoCandidates: PlacePhotoCandidate[];
}

const placesCache = new PersistentCache<LivePlaceSignal[]>(
	'google-places-live-v14',
	1000 * 60 * 60 * 48, // 48h fresh
	2000
);

const FIELD_MASK =
	'places.displayName,places.formattedAddress,places.businessStatus,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.types,places.location,places.googleMapsUri,places.websiteUri,places.currentOpeningHours.openNow,places.photos.name,places.photos.widthPx,places.photos.heightPx,places.photos.authorAttributions.displayName';

const AGGREGATOR_HOST_RE =
	/(?:^|\.)(?:yelp\.com|mapquest\.com|yellowpages\.com|tripadvisor\.com|foursquare\.com|locu\.com|menupages\.com|seamless\.com|grubhub\.com|doordash\.com|ubereats\.com|postmates\.com|allmenus\.com|restaurantguru\.com|singleplatform\.com|groupon\.com|opentable\.com|resy\.com|zomato\.com|facebook\.com|google\.com|goo\.gl)$/i;

function sanitizeWebsiteUrl(raw: string | undefined): string | null {
	const s = (raw || '').trim();
	if (!s) return null;
	try {
		const u = new URL(s);
		if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
		const host = u.hostname.toLowerCase();
		if (!host || AGGREGATOR_HOST_RE.test(host)) return null;
		return u.toString();
	} catch {
		return null;
	}
}

const NON_STOREFRONT_TYPE_RE =
	/\b(wholesaler|wholesale|showroom|manufacturer|distributor|importer|exporter|supplier|apparel\s+company|garment|textile|fashion\s+design|logistics|freight|mover|moving\s+company|moving_company|courier|storage\s+facility|truck\s+rental|taxi|limousine|pest\s+control|plumber|electrician|handyman|contractor|cleaning\s+service|janitorial|corporate|office|employment|recruiting|staffing|consultant|consulting|lawyer|attorney|law\s+firm|legal|accounting|accountant|financial|investment|venture|real\s+estate\s+agency|marketing|advertising|public\s+relations|software|technology|media\s+company|holding|non-?profit|foundation|association|coworking|architect|engineering|insurance\s+agency|executive\s+search|talent\s+agency|public\s+bathroom|restroom|toilet|public_bath|tourist\s+attraction|tourist_attraction|park|playground|dog_park|historical_landmark|landmark|monument|scenic_spot|observation_deck|plaza|sports\s+school|martial\s+arts|dance\s+school|music\s+school|language\s+school)\b/i;

const UPPER_FLOOR_ADDR_RE =
	/(?:\b(?:suite|ste|floor|fl|room|rm|apt)\s*\.?\s*(?:[2-9]\d*|1\d+)[a-z]?\b|\bunit\s*\.?\s*(?:[2-9]\d*|1\d{2,})[a-z]?\b|\b[2-9](?:nd|rd|th)\s+(?:floor|fl)\b|\b1\d(?:th)?\s+(?:floor|fl)\b|#\s*(?:[2-9]\d{1,3}|1\d{2,3})[a-z]?\b)/i;

function isLikelyGroundFloorRetail(p: RawPlace): boolean {
	const fmtAddr = p.formattedAddress?.trim() || '';
	if (UPPER_FLOOR_ADDR_RE.test(fmtAddr)) return false;

	const primary = (p.primaryTypeDisplayName?.text || '').trim();
	const types = (p.types || []).join(' ');
	const name = (p.displayName?.text || '').trim();
	const combinedType = `${primary} ${types}`;

	if (NON_STOREFRONT_TYPE_RE.test(primary)) return false;
	if (/\b(?:wholesaler|manufacturer|moving_company|courier_service|employment_agency|corporate_office|consultant|lawyer|accounting|insurance_agency|public_bath|restroom|tourist_attraction|park|playground|dog_park|historical_landmark|monument|plaza)\b/i.test(types)) {
		return false;
	}
	if (/\b(?:bathroom|restroom|toilet|washroom|moneygram|western\s+union|coinstar|keyme|minute\s*key|amazon\s+hub|ups\s+access\s+point|fedex\s+onsite|studio\s+apartment|careers|recruiting|staffing|partners\s+llc|capital|advisors|holdings|ventures|consulting)\b/i.test(name)) {
		return false;
	}
	if (/^apartment\s+\d+\b/i.test(name)) return false;
	if ((p.userRatingCount ?? 0) === 0 && /\b(?:art\s+studio|lodging|vacation\s+rental)\b/i.test(primary)) {
		return false;
	}
	if (!primary && !types && !/\b(?:bar|cafe|coffee|bakery|grill|kitchen|market|deli|pizza|bistro|restaurant|shop|store|salon|spa|gallery|wine|pub|tavern)\b/i.test(name)) {
		return false;
	}
	if (NON_STOREFRONT_TYPE_RE.test(combinedType) && !/\b(?:restaurant|bar|cafe|store|shop|gallery|bakery|salon|gym|fitness|pharmacy|bank|market|grocery|supermarket)\b/i.test(combinedType)) {
		return false;
	}
	return true;
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const dLat = (lat2 - lat1) * 111320;
	const dLng = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
	return Math.round(Math.hypot(dLat, dLng));
}

function extractHouseNum(address: string): string {
	const m = address.trim().match(/^(\d+[a-zA-Z]?(?:-\d+)?)\b/);
	return m ? m[1].toLowerCase() : '';
}

function sameStreetRangeOverlap(
	a: { compactStreetKey: string; houseRange: [number, number] | null },
	b: { compactStreetKey: string; houseRange: [number, number] | null }
): boolean {
	if (a.compactStreetKey !== b.compactStreetKey || !a.houseRange || !b.houseRange) return false;
	// Enforce odd/even street parity so even-side ranges (52-58 Gansevoort) never pull across-the-street odd numbers (53, 55, 57)
	if (a.houseRange[0] % 2 !== b.houseRange[0] % 2) return false;
	return (
		(b.houseRange[0] >= a.houseRange[0] && b.houseRange[1] <= a.houseRange[1]) ||
		(a.houseRange[0] >= b.houseRange[0] && a.houseRange[1] <= b.houseRange[1])
	);
}

interface RawPlace {
	displayName?: { text?: string };
	formattedAddress?: string;
	businessStatus?: string;
	rating?: number;
	userRatingCount?: number;
	primaryTypeDisplayName?: { text?: string };
	types?: string[];
	location?: { latitude?: number; longitude?: number };
	googleMapsUri?: string;
	websiteUri?: string;
	currentOpeningHours?: { openNow?: boolean };
	photos?: RawPlacePhoto[];
}

async function queryPlacesText(opts: {
	apiKey: string;
	textQuery: string;
	lat?: number | null;
	lng?: number | null;
	radiusM?: number;
	maxResults?: number;
	timeoutMs?: number;
}): Promise<RawPlace[]> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 3500);

	try {
		const body: Record<string, unknown> = {
			textQuery: opts.textQuery,
			maxResultCount: opts.maxResults ?? 6
		};
		if (
			opts.lat != null &&
			opts.lng != null &&
			Number.isFinite(opts.lat) &&
			Number.isFinite(opts.lng)
		) {
			body.locationBias = {
				circle: {
					center: { latitude: opts.lat, longitude: opts.lng },
					radius: opts.radiusM ?? 60
				}
			};
		}

		const res = await globalThis.fetch('https://places.googleapis.com/v1/places:searchText', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				'Content-Type': 'application/json',
				'X-Goog-Api-Key': opts.apiKey,
				'X-Goog-FieldMask': FIELD_MASK
			},
			body: JSON.stringify(body)
		});

		clearTimeout(timer);
		if (!res.ok) return [];
		const data = (await res.json()) as { places?: RawPlace[] };
		return Array.isArray(data.places) ? data.places : [];
	} catch {
		clearTimeout(timer);
		return [];
	}
}

async function queryPlacesNearby(opts: {
	apiKey: string;
	lat: number;
	lng: number;
	radiusM?: number;
	maxResults?: number;
	timeoutMs?: number;
}): Promise<RawPlace[]> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 3500);

	try {
		const res = await globalThis.fetch('https://places.googleapis.com/v1/places:searchNearby', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				'Content-Type': 'application/json',
				'X-Goog-Api-Key': opts.apiKey,
				'X-Goog-FieldMask': FIELD_MASK
			},
			body: JSON.stringify({
				rankPreference: 'DISTANCE',
				maxResultCount: opts.maxResults ?? 20,
				locationRestriction: {
					circle: {
						center: { latitude: opts.lat, longitude: opts.lng },
						radius: opts.radiusM ?? 30
					}
				}
			})
		});

		clearTimeout(timer);
		if (!res.ok) return [];
		const data = (await res.json()) as { places?: RawPlace[] };
		return Array.isArray(data.places) ? data.places : [];
	} catch {
		clearTimeout(timer);
		return [];
	}
}

function foldMatchKey(s: string): string {
	return (s || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function mapAndFilterPlaces(
	raw: RawPlace[],
	address: string,
	lat?: number | null,
	lng?: number | null,
	strictRadiusM = 35,
	candidateNames: string[] = [],
	alternateAddresses: string[] = [],
	strictSingleAddress = false
): LivePlaceSignal[] {
	const targetNorm = normalizeFrontageAddress(address);
	const targetNum = extractHouseNum(address);
	const allowedFrontages = [
		...(targetNorm ? [targetNorm] : []),
		...(strictSingleAddress
			? []
			: alternateAddresses
					.map((a) => normalizeFrontageAddress(a))
					.filter((n): n is NonNullable<typeof n> => Boolean(n)))
	];
	const cleanCandidates = candidateNames.map((n) => n.trim()).filter((n) => foldMatchKey(n).length >= 4);
	const out: LivePlaceSignal[] = [];
	const seen = new Set<string>();

	for (const p of raw) {
		const name = p.displayName?.text?.trim();
		const fmtAddr = p.formattedAddress?.trim() || '';
		if (!name) continue;

		// Exclude bare street-address stubs (not actual businesses) and subway/bus stops
		if (!p.businessStatus && !p.primaryTypeDisplayName?.text) continue;
		if (/^(?:bus\s+stop|subway\s+station|transit\s+station)$/i.test(p.primaryTypeDisplayName?.text || '')) {
			continue;
		}
		if (targetNum && name.toLowerCase().startsWith(`${targetNum} `) && !p.businessStatus) {
			continue;
		}

		const key = name.toLowerCase();
		if (seen.has(key)) continue;

		const dist =
			lat != null &&
			lng != null &&
			p.location?.latitude != null &&
			p.location?.longitude != null
				? haversineM(lat, lng, p.location.latitude, p.location.longitude)
				: null;

		const placeNorm = normalizeFrontageAddress(fmtAddr);
		const placeNum = extractHouseNum(fmtAddr);
		const matchesAnyAllowedFrontage = Boolean(
			placeNorm &&
				allowedFrontages.some(
					(af) => af.compactKey === placeNorm.compactKey || sameStreetRangeOverlap(af, placeNorm)
				)
		);
		const numMatches = Boolean(targetNum && placeNum && placeNum === targetNum);
		const streetMatches = Boolean(
			targetNorm && placeNorm && targetNorm.compactStreetKey === placeNorm.compactStreetKey
		);
		const nameKey = foldMatchKey(name);
		// In strictSingleAddress mode (?space=89-macdougal-st), reject a place whose Google address
		// explicitly belongs to a different house number (e.g. 87 MacDougal St next door), while
		// still allowing same-parity sub-doors inside a range target (e.g. 54 inside 52-58 Gansevoort St).
		const hasConflictingDoorway = Boolean(
			strictSingleAddress &&
				targetNorm &&
				placeNorm &&
				placeNorm.compactKey !== targetNorm.compactKey &&
				!sameStreetRangeOverlap(targetNorm, placeNorm) &&
				!(
					placeNorm.compactStreetKey === targetNorm.compactStreetKey &&
					placeNorm.houseNum.replace(/[a-z]$/i, '') === targetNorm.houseNum.replace(/[a-z]$/i, '')
				)
		);
		if (hasConflictingDoorway) continue;

		// Corner lots often have two valid frontages (e.g. PLUTO "493 West 22 St" vs Empire Diner "210 10th Ave").
		// Allow a known BBL tenant (DOHMH/DCWP/opening) within 60m even if its Google address is the cross-street frontage!
		const matchesKnownTenantNearby =
			cleanCandidates.length > 0 &&
			nameKey.length >= 4 &&
			(dist === null || dist <= 60) &&
			cleanCandidates.some((cand) => tenantNamesMatch(cand, name));

		// Keep only businesses at this exact building/space — never let proximity override a mismatched street
		// (prevents parallel-street neighbor hijacking like 214 W 14th St <-> 214 W 15th St).
		const isExactBuilding =
			matchesAnyAllowedFrontage ||
			matchesKnownTenantNearby ||
			(numMatches && streetMatches) ||
			(dist !== null &&
				dist <= strictRadiusM &&
				(!targetNorm || !placeNorm || (streetMatches && (!targetNum || !placeNum || placeNum === targetNum))));

		if (!isExactBuilding) continue;

		seen.add(key);
		const rawStatus = p.businessStatus || '';
		const businessStatus: LivePlaceSignal['businessStatus'] =
			rawStatus === 'OPERATIONAL' ||
			rawStatus === 'CLOSED_TEMPORARILY' ||
			rawStatus === 'CLOSED_PERMANENTLY'
				? rawStatus
				: 'UNKNOWN';

		const photoCandidates = rankPlacePhotoCandidates(p.photos, name, 10);
		out.push({
			name,
			formattedAddress: fmtAddr,
			businessStatus,
			rating: typeof p.rating === 'number' ? p.rating : null,
			reviewCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : null,
			primaryType: p.primaryTypeDisplayName?.text?.trim() || null,
			isGroundFloorRetail: isLikelyGroundFloorRetail(p),
			distanceM: dist,
			mapsUrl: p.googleMapsUri?.trim() || null,
			websiteUrl: sanitizeWebsiteUrl(p.websiteUri),
			openNow:
				typeof p.currentOpeningHours?.openNow === 'boolean'
					? p.currentOpeningHours.openNow
					: null,
			photoName: photoCandidates[0]?.name || p.photos?.[0]?.name?.trim() || null,
			photoCandidates
		});
	}

	// Sort ground-floor retail operational places with most reviews first
	out.sort((a, b) => {
		const aScore = (a.businessStatus === 'OPERATIONAL' ? 2 : 0) + (a.isGroundFloorRetail ? 1 : 0);
		const bScore = (b.businessStatus === 'OPERATIONAL' ? 2 : 0) + (b.isGroundFloorRetail ? 1 : 0);
		if (aScore !== bScore) return bScore - aScore;
		return (b.reviewCount ?? -1) - (a.reviewCount ?? -1);
	});

	return out.slice(0, 8);
}

/**
 * Fetches live Google Places ground-truth businesses operating (or recently closed)
 * at a specific NYC storefront address using distance-ranked Nearby Search plus
 * targeted Text Search for any known incoming business name.
 */
export async function lookupBuildingPlaces(opts: {
	apiKey: string;
	bbl: string;
	address?: string;
	borough?: string;
	zipcode?: string;
	lat?: number | null;
	lng?: number | null;
	candidateNames?: string[];
	alternateAddresses?: string[];
	strictSingleAddress?: boolean;
}): Promise<LivePlaceSignal[]> {
	const apiKey = opts.apiKey.trim();
	const address = (opts.address || '').trim();
	if (!apiKey || !address || address.startsWith('BBL ')) return [];

	const cleanNames = [...new Set((opts.candidateNames || []).map((n) => n.trim()).filter((n) => n.length >= 3))].slice(0, 4);
	const altAddrs = [...new Set((opts.alternateAddresses || []).map((a) => a.trim()).filter((a) => a.length >= 4))].slice(0, 8);
	const addrKey = normalizeFrontageAddress(address)?.compactKey || address.toLowerCase();
	const altKey = altAddrs
		.map((a) => normalizeFrontageAddress(a)?.compactKey || a.toLowerCase())
		.sort()
		.join(',');
	const namesKey = cleanNames
		.map((n) => n.toLowerCase())
		.sort()
		.join('|');
	const cacheKey = `${opts.bbl}:${opts.strictSingleAddress ? 'strict:' : ''}${addrKey}:${altKey}:${namesKey}`;
	const hit = placesCache.get(cacheKey);
	if (hit) return hit;

	const tasks: Array<Promise<RawPlace[]>> = [];

	if (opts.lat != null && opts.lng != null && Number.isFinite(opts.lat) && Number.isFinite(opts.lng)) {
		tasks.push(
			queryPlacesNearby({
				apiKey,
				lat: opts.lat,
				lng: opts.lng,
				radiusM: 32,
				maxResults: 20
			})
		);
	}

	for (const name of cleanNames) {
		tasks.push(
			queryPlacesText({
				apiKey,
				textQuery: `${name}, ${opts.borough || 'New York'}, NY`,
				lat: opts.lat,
				lng: opts.lng,
				radiusM: 80,
				maxResults: 4
			})
		);
	}

	// Fallback address text search if no lat/lng was provided
	let ranAddressTextFallback = false;
	if (tasks.length === 0) {
		ranAddressTextFallback = true;
		const locStr = `${address}, ${opts.borough || 'New York'}, NY ${opts.zipcode || ''}`.trim();
		tasks.push(queryPlacesText({ apiKey, textQuery: locStr, maxResults: 6 }));
	}

	const rawLists = await Promise.all(tasks);
	let merged = mapAndFilterPlaces(
		rawLists.flat(),
		address,
		opts.lat,
		opts.lng,
		35,
		cleanNames,
		altAddrs,
		Boolean(opts.strictSingleAddress)
	);

	// In dense Midtown/SoHo towers, 20 upstairs offices near the centroid can saturate searchNearby.
	// If Nearby returned 0 ground-floor retail hits, run one targeted street-address Text Search.
	if (!ranAddressTextFallback && !merged.some((p) => p.isGroundFloorRetail)) {
		const locStr = `${address}, ${opts.borough || 'New York'}, NY ${opts.zipcode || ''}`.trim();
		const textFallback = await queryPlacesText({
			apiKey,
			textQuery: locStr,
			lat: opts.lat,
			lng: opts.lng,
			radiusM: 80,
			maxResults: 6
		});
		if (textFallback.length > 0) {
			merged = mapAndFilterPlaces(
				[...rawLists.flat(), ...textFallback],
				address,
				opts.lat,
				opts.lng,
				35,
				cleanNames,
				altAddrs,
				Boolean(opts.strictSingleAddress)
			);
		}
	}

	placesCache.set(cacheKey, merged);
	return merged;
}
