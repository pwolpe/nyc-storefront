import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import {
	checkAiRateLimit,
	dedupeInFlight,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import { PersistentCache } from '$lib/server/cache';
import { normalizeFrontageAddress } from '$lib/buildingSpaces';
import { isRealGroundFloorPlace } from '$lib/stackingPlan';
import { areTenantsEquivalent } from '$lib/tenantStatus';
import { lookupBuildingPlaces, type LivePlaceSignal } from '$lib/server/places';
import {
	angularDiffDeg,
	computeAlternateProbePoints,
	computeCompassBearing,
	computeFacadeAimPoint,
	computeFacadeAimWithFacing,
	describeVantageLabel,
	distanceToParcelMeters,
	formatStreetViewAddress,
	haversineMeters,
	isGoogleCapturedPano,
	selectAlternateStreetViewCandidates,
	selectBestKartaViewImage,
	selectBestMapillaryImage,
	VALID_STREET_VIEW_PANO_RE,
	type KartaViewImageRaw,
	type MapillaryImageRaw,
	type ParcelGeometry,
	type StreetViewMetadataRaw
} from '$lib/streetView';
import {
	resolveSideBySideHeroSelection,
	type HeroPhotoSelectionResponse,
	type HeroPlaceMeta,
	type HeroStreetViewChoice,
	type PlacePhotoCandidate,
	type SideBySideCandidateDescriptor,
	type SideBySideModelChoice
} from '$lib/heroPhotoPicker';
import {
	extractJsonObject,
	getDefaultModel,
	getOpenRouterKey
} from '$lib/server/openrouter';

const heroPhotoCache = new PersistentCache<HeroPhotoSelectionResponse>(
	'ai-hero-photo-v5',
	1000 * 60 * 60 * 24 * 30, // 30 days fresh
	3000
);

const VALID_PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]{8,200}\/photos\/[A-Za-z0-9_=-]{8,1600}$/;

function getMapsKey(platform?: App.Platform): string {
	return (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();
}

function getMapillaryToken(platform?: App.Platform): string {
	return (
		env.MAPILLARY_ACCESS_TOKEN ||
		(platform?.env as Record<string, string> | undefined)?.MAPILLARY_ACCESS_TOKEN ||
		''
	).trim();
}

function isValidNycCoord(lat: unknown, lng: unknown): lat is number {
	return (
		typeof lat === 'number' &&
		typeof lng === 'number' &&
		Number.isFinite(lat) &&
		Number.isFinite(lng) &&
		lat >= 40.47 &&
		lat <= 40.95 &&
		lng >= -74.28 &&
		lng <= -73.68
	);
}

function sanitizeParcelGeometry(raw: unknown): ParcelGeometry {
	if (!raw || typeof raw !== 'object') return null;
	const g = raw as { type?: unknown; coordinates?: unknown };
	if ((g.type !== 'Polygon' && g.type !== 'MultiPolygon') || !Array.isArray(g.coordinates)) {
		return null;
	}
	try {
		if (JSON.stringify(g.coordinates).length > 24000) return null;
	} catch {
		return null;
	}
	return g as GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

function normalizeAddrKey(raw: string | null | undefined): string {
	const norm = normalizeFrontageAddress(raw || '');
	if (norm?.compactKey) return norm.compactKey;
	return (raw || '')
		.toLowerCase()
		.replace(/\b(avenue of the americas|6th ave|sixth ave)\b/g, '6ave')
		.replace(/\b(street|st)\b/g, 'st')
		.replace(/\b(avenue|ave)\b/g, 'ave')
		.replace(/[^a-z0-9]/g, '');
}

async function fetchSvMeta(
	location: string,
	apiKey: string,
	radius?: number
): Promise<StreetViewMetadataRaw | null> {
	if (!apiKey || !location) return null;
	const run = async (source: 'google' | 'outdoor') => {
		const params: Record<string, string> = { location, source, key: apiKey };
		if (radius != null) params.radius = String(radius);
		const url =
			'https://maps.googleapis.com/maps/api/streetview/metadata?' +
			new URLSearchParams(params).toString();
		try {
			const res = await globalThis.fetch(url, {
				signal: AbortSignal.timeout(3000),
				headers: { Accept: 'application/json' }
			});
			if (!res.ok) return null;
			return (await res.json()) as StreetViewMetadataRaw;
		} catch {
			return null;
		}
	};
	const gMeta = await run('google');
	if (gMeta?.status === 'OK' && isGoogleCapturedPano(gMeta.copyright, gMeta.pano_id)) {
		return gMeta;
	}
	return run('outdoor');
}

async function fetchMapillaryNearby(
	lat: number,
	lng: number,
	token: string
): Promise<MapillaryImageRaw[]> {
	if (!token) return [];
	const dLat = 0.00045;
	const dLng = 0.00058;
	const bbox = [
		(lng - dLng).toFixed(6),
		(lat - dLat).toFixed(6),
		(lng + dLng).toFixed(6),
		(lat + dLat).toFixed(6)
	].join(',');
	const url =
		'https://graph.mapillary.com/images?' +
		new URLSearchParams({
			access_token: token,
			bbox,
			fields:
				'id,geometry,computed_geometry,compass_angle,computed_compass_angle,captured_at,is_pano,thumb_1024_url',
			limit: '30'
		}).toString();
	try {
		const res = await globalThis.fetch(url, {
			signal: AbortSignal.timeout(3500),
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) return [];
		const data = (await res.json()) as { data?: MapillaryImageRaw[] };
		return Array.isArray(data.data) ? data.data : [];
	} catch {
		return [];
	}
}

async function fetchKartaViewNearby(lat: number, lng: number): Promise<KartaViewImageRaw[]> {
	const url =
		'https://api.kartaview.org/2.0/photo/?' +
		new URLSearchParams({
			lat: lat.toFixed(6),
			lng: lng.toFixed(6),
			radius: '50'
		}).toString();
	try {
		const res = await globalThis.fetch(url, {
			signal: AbortSignal.timeout(3000),
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) return [];
		const data = (await res.json()) as { result?: { data?: KartaViewImageRaw[] } };
		return Array.isArray(data.result?.data) ? data.result.data.slice(0, 40) : [];
	} catch {
		return [];
	}
}

async function fetchImageAsDataUrl(url: string, timeoutMs = 5500): Promise<string | null> {
	try {
		const res = await globalThis.fetch(url, {
			signal: AbortSignal.timeout(timeoutMs),
			redirect: 'follow'
		});
		if (!res.ok) return null;
		const mime = res.headers.get('content-type') || 'image/jpeg';
		if (!mime.startsWith('image/')) return null;
		const buf = Buffer.from(await res.arrayBuffer());
		if (buf.byteLength < 1200 || buf.byteLength > 2_500_000) return null;
		return `data:${mime};base64,${buf.toString('base64')}`;
	} catch {
		return null;
	}
}

function buildStreetViewThumbUrl(sv: HeroStreetViewChoice, apiKey: string): string | null {
	if (sv.provider === 'mapillary' || sv.provider === 'kartaview') return sv.imageUrl || null;
	const params = new URLSearchParams({
		size: '480x300',
		scale: '1',
		fov: '78',
		pitch: String(sv.pitch ?? 3),
		return_error_code: 'true',
		key: apiKey
	});
	if (sv.panoId && VALID_STREET_VIEW_PANO_RE.test(sv.panoId)) {
		params.set('pano', sv.panoId);
	} else if (sv.cameraLat != null && sv.cameraLng != null) {
		params.set('location', `${sv.cameraLat},${sv.cameraLng}`);
		params.set('source', 'google');
	} else {
		return null;
	}
	if (sv.heading != null && Number.isFinite(sv.heading)) {
		params.set('heading', String(sv.heading));
	}
	return `https://maps.googleapis.com/maps/api/streetview?${params.toString()}`;
}

interface RawCandidateItem {
	id: string;
	type: 'street' | 'place';
	isPrimaryStreet?: boolean;
	thumbUrl: string;
	placePhotoName?: string | null;
	streetView?: HeroStreetViewChoice | null;
	sourceNote: string;
}

function pickTargetPlaceFromLookup(
	places: LivePlaceSignal[],
	focusedTenant: string,
	placeName: string,
	focusAddress = ''
): LivePlaceSignal | null {
	// Never fall back to rejected upstairs offices / corporate listings when ground-floor retail is empty.
	const retail = places.filter(
		(p) => p.isGroundFloorRetail && isRealGroundFloorPlace(p) && (p.photoCandidates.length > 0 || p.photoName)
	);
	if (retail.length === 0) return null;

	const target = focusedTenant || placeName;
	if (target) {
		const exact = retail.find((p) => areTenantsEquivalent(p.name, target));
		if (exact) return exact;
		const normTarget = target.toLowerCase().replace(/[^a-z0-9]/g, '');
		if (normTarget.length >= 4) {
			const partial = retail.find((p) => {
				const np = p.name.toLowerCase().replace(/[^a-z0-9]/g, '');
				return np.length >= 4 && (np.includes(normTarget) || normTarget.includes(np));
			});
			if (partial) return partial;
		}
		// When a specific tenant was requested (?tenant=Dante) and none of the lot's places match it,
		// do NOT steal another co-tenant's photos (e.g. never show Somssi's photos on Dante's page).
		if (focusedTenant) return null;
	}

	// When viewing a specific secondary doorway (?space=262-w-15th-st) without ?tenant=,
	// only pick a Place whose address matches that doorway — never bleed the primary-street tenant.
	if (focusAddress) {
		const focusNorm = normalizeFrontageAddress(focusAddress);
		if (focusNorm) {
			const doorMatch = retail.find((p) => {
				const pNorm = normalizeFrontageAddress(p.formattedAddress);
				if (!pNorm) return false;
				if (pNorm.compactKey === focusNorm.compactKey) return true;
				if (pNorm.compactStreetKey === focusNorm.compactStreetKey && pNorm.houseRange && focusNorm.houseRange) {
					return (
						pNorm.houseRange[0] % 2 === focusNorm.houseRange[0] % 2 &&
						pNorm.houseRange[0] >= focusNorm.houseRange[0] &&
						pNorm.houseRange[1] <= focusNorm.houseRange[1]
					);
				}
				return false;
			});
			return doorMatch ?? null;
		}
	}

	return retail[0] ?? null;
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const orKey = getOpenRouterKey(platform);
	const mapsKey = getMapsKey(platform);
	const mapillaryToken = getMapillaryToken(platform);

	if (!orKey || !mapsKey) {
		return json({
			configured: false,
			bbl: '',
			recommendedMode: 'street',
			reason: 'Not configured',
			bestStreetView: null,
			bestStreetViewScore: null,
			bestPlacePhotoName: null,
			bestPlacePhotoIsExterior: false,
			bestPlacePhotoMatchesTarget: false,
			primaryStreetViewBlocked: false,
			evaluatedCount: 0
		} satisfies HeroPhotoSelectionResponse);
	}

	let body: {
		bbl?: string;
		address?: string;
		borough?: string;
		zipcode?: string | null;
		lat?: number | null;
		lng?: number | null;
		parcelGeometry?: unknown;
		primaryPanoId?: string | null;
		primaryHeading?: number | null;
		primaryPitch?: number | null;
		primaryCameraLat?: number | null;
		primaryCameraLng?: number | null;
		primaryDate?: string | null;
		focusAddress?: string | null;
		focusedTenant?: string | null;
		retailAnchorAddress?: string | null;
		retailAnchorTenant?: string | null;
		placeName?: string | null;
		placePhotos?: PlacePhotoCandidate[];
		primaryStreetViewBlocked?: boolean;
	};
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = String(body.bbl || '').replace(/\D/g, '').slice(0, 10);
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json({ error: 'Invalid NYC BBL' }, { status: 400 });
	}

	const address = (body.address || '').trim().slice(0, 120);
	const borough = (body.borough || 'New York').trim().slice(0, 40);
	const zipcode = (body.zipcode || '').trim().slice(0, 10);
	const focusAddress = (body.focusAddress || '').trim().slice(0, 120);
	const focusedTenant = (body.focusedTenant || '').trim().slice(0, 90);
	const retailAnchorAddress = (body.retailAnchorAddress || '').trim().slice(0, 120);
	const retailAnchorTenant = (body.retailAnchorTenant || '').trim().slice(0, 90);
	const placeName = (body.placeName || '').trim().slice(0, 90);

	const rawPrimaryPano = (body.primaryPanoId || '').trim();
	const primaryPanoId = VALID_STREET_VIEW_PANO_RE.test(rawPrimaryPano) ? rawPrimaryPano : '';
	const primaryHeading =
		typeof body.primaryHeading === 'number' && Number.isFinite(body.primaryHeading)
			? Math.round(body.primaryHeading * 10) / 10
			: null;
	const primaryPitch =
		typeof body.primaryPitch === 'number' &&
		Number.isFinite(body.primaryPitch) &&
		body.primaryPitch >= -30 &&
		body.primaryPitch <= 45
			? Math.round(body.primaryPitch * 10) / 10
			: 3;

	const lat = isValidNycCoord(body.lat, body.lng) ? body.lat : null;
	const lng = lat !== null ? (body.lng as number) : null;
	const primaryCameraLat = isValidNycCoord(body.primaryCameraLat, body.primaryCameraLng)
		? body.primaryCameraLat
		: null;
	const primaryCameraLng = primaryCameraLat !== null ? (body.primaryCameraLng as number) : null;
	const parcelGeometry = sanitizeParcelGeometry(body.parcelGeometry);

	const sanitizedPlacePhotos: PlacePhotoCandidate[] = [];
	const seenPhotoNames = new Set<string>();
	for (const p of Array.isArray(body.placePhotos) ? body.placePhotos : []) {
		const name = (p?.name || '').trim();
		if (!name || seenPhotoNames.has(name) || !VALID_PHOTO_NAME_RE.test(name)) continue;
		seenPhotoNames.add(name);
		sanitizedPlacePhotos.push({
			name,
			widthPx: typeof p.widthPx === 'number' ? p.widthPx : null,
			heightPx: typeof p.heightPx === 'number' ? p.heightPx : null,
			authorName: typeof p.authorName === 'string' ? p.authorName.slice(0, 80) : null,
			isOwnerUpload: Boolean(p.isOwnerUpload)
		});
		if (sanitizedPlacePhotos.length >= 10) break;
	}

	const focusAddrKey = normalizeAddrKey(focusAddress);
	const primaryAddrKey = normalizeAddrKey(address);
	const retailAnchorKey = normalizeAddrKey(retailAnchorAddress);
	const hasDifferentDoorwayAddress = Boolean(focusAddrKey && focusAddrKey !== primaryAddrKey);
	const hasRetailAnchor = Boolean(
		!hasDifferentDoorwayAddress &&
			!focusedTenant &&
			retailAnchorKey &&
			retailAnchorKey !== primaryAddrKey
	);
	const tenantKey = (focusedTenant || placeName).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32);

	const cacheKey = `${bbl}:${focusAddrKey || 'main'}:${tenantKey || 'none'}:${primaryPanoId || 'nopano'}${hasRetailAnchor ? `:ra2=${retailAnchorKey}` : ''}`;
	const hit = heroPhotoCache.get(cacheKey);
	if (hit) return json(hit);

	if (isBotRequest(request)) {
		return json({
			configured: true,
			bbl,
			recommendedMode: 'street',
			reason: 'Bot request skipped',
			bestStreetView: null,
			bestStreetViewScore: null,
			bestPlacePhotoName: sanitizedPlacePhotos[0]?.name ?? null,
			bestPlacePhotoIsExterior: false,
			bestPlacePhotoMatchesTarget: false,
			primaryStreetViewBlocked: false,
			evaluatedCount: 0
		} satisfies HeroPhotoSelectionResponse);
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('hero-photo', clientIp, 45, 1000 * 60 * 10)) {
		return json({ error: 'Rate limit reached' }, { status: 429 });
	}

	try {
		const result = await dedupeInFlight(`hero-photo:${cacheKey}`, async () => {
			const rawCandidates: RawCandidateItem[] = [];
			const seenPanoIds = new Set<string>();

			// Authoritative server-side Google Places lookup (48h PersistentCache) so we ALWAYS get
			// all 10 fresh photoCandidates for the exact focused tenant — zero dependency on briefCache
			// or client-side timing races!
			let resolvedPlacePhotos: PlacePhotoCandidate[] = sanitizedPlacePhotos;
			let resolvedPlaceName = placeName;
			let bestPlaceMeta: HeroPlaceMeta | null = null;

			if (mapsKey && address && !address.startsWith('BBL ')) {
				const candidateNames = [
					...new Set(
						[focusedTenant, placeName, hasRetailAnchor ? retailAnchorTenant : ''].filter(
							(s) => s.length >= 2
						)
					)
				];
				const altAddresses = [
					focusAddress,
					hasRetailAnchor ? retailAnchorAddress : ''
				].filter(Boolean);
				const serverPlaces = await lookupBuildingPlaces({
					apiKey: mapsKey,
					bbl,
					address,
					borough,
					zipcode,
					lat,
					lng,
					candidateNames,
					alternateAddresses: altAddresses
				});
				const matchedPlace = pickTargetPlaceFromLookup(
					serverPlaces,
					focusedTenant,
					placeName,
					hasDifferentDoorwayAddress ? focusAddress : ''
				);
				if (matchedPlace) {
					resolvedPlaceName = matchedPlace.name;
					bestPlaceMeta = {
						name: matchedPlace.name,
						rating: matchedPlace.rating,
						reviewCount: matchedPlace.reviewCount,
						// Never freeze transient openNow inside the 30-day heroPhotoCache; live Places supplies it fresh.
						openNow: null,
						mapsUrl: matchedPlace.mapsUrl
					};
					const validFromServer = matchedPlace.photoCandidates.filter((p) =>
						VALID_PHOTO_NAME_RE.test(p.name)
					);
					if (validFromServer.length > 0) {
						resolvedPlacePhotos = validFromServer.slice(0, 10);
					} else if (matchedPlace.photoName && VALID_PHOTO_NAME_RE.test(matchedPlace.photoName)) {
						resolvedPlacePhotos = [{ name: matchedPlace.photoName }];
					}
				} else if (focusedTenant && serverPlaces.length > 0) {
					// Focused tenant did not match any returned Place at this building; don't bleed a co-tenant's photos.
					resolvedPlacePhotos = [];
				}
			}

			// 1. Primary Street View candidate (skip if it was a legacy CAoS user photosphere)
			const primaryIsOfficial = Boolean(primaryPanoId && !/^CAoS/i.test(primaryPanoId));
			if (primaryIsOfficial) {
				seenPanoIds.add(primaryPanoId);
				const sv: HeroStreetViewChoice = {
					provider: 'google',
					panoId: primaryPanoId,
					heading: primaryHeading,
					pitch: primaryPitch,
					cameraLat: primaryCameraLat,
					cameraLng: primaryCameraLng,
					date: body.primaryDate || null,
					label: 'Primary view'
				};
				const thumbUrl = buildStreetViewThumbUrl(sv, mapsKey);
				if (thumbUrl) {
					rawCandidates.push({
						id: `sv:primary:${primaryPanoId}`,
						type: 'street',
						isPrimaryStreet: true,
						thumbUrl,
						streetView: sv,
						sourceNote: `Google Street View primary building view (${address || 'NYC'})`
					});
				}
			}

			// 2. Doorway-targeted Street View (for corner/multi-doorway buildings like 66 W 39th St vs 1026 6th Ave)
			//    + ±14m lateral street probes so parked SUVs/buses right at the doorway can be cleared!
			let doorwayCamLat: number | null = null;
			let doorwayCamLng: number | null = null;
			let doorwayPanoId: string | null = null;
			if (hasDifferentDoorwayAddress && focusAddress) {
				const doorQuery = formatStreetViewAddress(focusAddress, borough, zipcode);
				const doorMeta = await fetchSvMeta(doorQuery, mapsKey);
				const dLat = doorMeta?.location?.lat;
				const dLng = doorMeta?.location?.lng;
				if (
					doorMeta?.status === 'OK' &&
					doorMeta.pano_id &&
					isGoogleCapturedPano(doorMeta.copyright, doorMeta.pano_id) &&
					typeof dLat === 'number' &&
					typeof dLng === 'number' &&
					Number.isFinite(dLat) &&
					Number.isFinite(dLng)
				) {
					const distM = distanceToParcelMeters(dLat, dLng, parcelGeometry, lat, lng);
					if (Number.isFinite(distM) && distM > 0 && distM <= 65) {
						doorwayCamLat = dLat;
						doorwayCamLng = dLng;
						doorwayPanoId = doorMeta.pano_id;
						const aim = computeFacadeAimPoint(dLat, dLng, parcelGeometry, lat, lng);
						const heading = aim ? computeCompassBearing(dLat, dLng, aim.lat, aim.lng) : null;
						if (!seenPanoIds.has(doorMeta.pano_id)) {
							seenPanoIds.add(doorMeta.pano_id);
							for (const rc of rawCandidates) {
								if (rc.type === 'street') rc.isPrimaryStreet = false;
							}
							const sv: HeroStreetViewChoice = {
								provider: 'google',
								panoId: doorMeta.pano_id,
								heading,
								pitch: primaryPitch,
								cameraLat: dLat,
								cameraLng: dLng,
								date: doorMeta.date || null,
								label: focusAddress,
								isDoorwayTargeted: true
							};
							const thumbUrl = buildStreetViewThumbUrl(sv, mapsKey);
							if (thumbUrl) {
								rawCandidates.push({
									id: `sv:doorway:${doorMeta.pano_id}`,
									type: 'street',
									isPrimaryStreet: true,
									thumbUrl,
									streetView: sv,
									sourceNote: `Google Street View directly outside doorway ${focusAddress}`
								});
							}
						}
					}
				}
			}

			// 2b. Retail-corridor Street View probe (+ ±12m lateral shifts to clear trucks/excavators)
			//     for whole-building superblocks / multi-street lots whose PLUTO primary address sits on
			//     a blank residential brick wall while active storefronts face another street
			//     (e.g. Penn South 212 9th Ave -> 8th Ave retail corridor).
			const retailStreetLabel = retailAnchorAddress.replace(/^\S+\s+/, '').trim();
			const retailDisplayLabel = retailStreetLabel ? `${retailStreetLabel} frontage` : retailAnchorAddress;
			if (hasRetailAnchor && retailAnchorAddress) {
				const retailQuery = formatStreetViewAddress(retailAnchorAddress, borough, zipcode);
				const retailMeta = await fetchSvMeta(retailQuery, mapsKey);
				const rLat = retailMeta?.location?.lat;
				const rLng = retailMeta?.location?.lng;
				const pushRetailSvCandidate = (
					meta: StreetViewMetadataRaw | null | undefined,
					idPrefix: string,
					noteSuffix: string
				) => {
					const mLat = meta?.location?.lat;
					const mLng = meta?.location?.lng;
					if (
						!meta ||
						meta.status !== 'OK' ||
						!meta.pano_id ||
						!isGoogleCapturedPano(meta.copyright, meta.pano_id) ||
						typeof mLat !== 'number' ||
						typeof mLng !== 'number' ||
						!Number.isFinite(mLat) ||
						!Number.isFinite(mLng) ||
						seenPanoIds.has(meta.pano_id)
					) {
						return null;
					}
					const distM = distanceToParcelMeters(mLat, mLng, parcelGeometry, lat, lng);
					if (!Number.isFinite(distM) || distM <= 0 || distM > 65) return null;
					const aim = computeFacadeAimPoint(mLat, mLng, parcelGeometry, lat, lng);
					const heading = aim ? computeCompassBearing(mLat, mLng, aim.lat, aim.lng) : null;
					seenPanoIds.add(meta.pano_id);
					const sv: HeroStreetViewChoice = {
						provider: 'google',
						panoId: meta.pano_id,
						heading,
						pitch: primaryPitch,
						cameraLat: mLat,
						cameraLng: mLng,
						date: meta.date || null,
						label: retailDisplayLabel,
						isDoorwayTargeted: true
					};
					const thumbUrl = buildStreetViewThumbUrl(sv, mapsKey);
					if (!thumbUrl) return null;
					rawCandidates.push({
						id: `${idPrefix}:${meta.pano_id}`,
						type: 'street',
						thumbUrl,
						streetView: sv,
						sourceNote: `Google Street View of the TARGET building's active retail storefront corridor on ${retailAnchorAddress}${retailAnchorTenant ? ` (${retailAnchorTenant})` : ''}${noteSuffix}`
					});
					return { mLat, mLng, aim };
				};

				const mainRetail = pushRetailSvCandidate(retailMeta, 'sv:retail-anchor', '');
				// Probe ±12m along the retail street tangent so parked trucks/excavators at the exact
				// anchor bay can be cleared cleanly (e.g. 269 8th Ave -> clear 273 8th Ave retail strip).
				if (mainRetail && mainRetail.aim && typeof rLat === 'number' && typeof rLng === 'number') {
					const kx = 111320 * Math.cos((rLat * Math.PI) / 180);
					const ky = 111320;
					let dx = (mainRetail.aim.lng - rLng) * kx;
					let dy = (mainRetail.aim.lat - rLat) * ky;
					const dLen = Math.hypot(dx, dy);
					if (dLen >= 1) {
						dx /= dLen;
						dy /= dLen;
						const tx = -dy;
						const ty = dx;
						const lateralMetas = await Promise.all(
							[12, -12].map((shift) => {
								const pLat = rLat + (ty * shift) / ky;
								const pLng = rLng + (tx * shift) / kx;
								return fetchSvMeta(`${pLat.toFixed(6)},${pLng.toFixed(6)}`, mapsKey, 18);
							})
						);
						for (const lm of lateralMetas) {
							pushRetailSvCandidate(lm, 'sv:retail-anchor-alt', ' (shifted along retail block)');
						}
					}
				}
			}

			// 3. Alternate Street View angles (±15m lateral offsets around doorway or primary camera + other parcel sides) + Mapillary
			if (lat !== null && lng !== null) {
				const anchorCamLat = doorwayCamLat ?? primaryCameraLat;
				const anchorCamLng = doorwayCamLng ?? primaryCameraLng;
				const probes = computeAlternateProbePoints({
					parcelGeometry,
					cameraLat: anchorCamLat,
					cameraLng: anchorCamLng,
					lat,
					lng
				});

				const [probeMetas, mapillaryRaw, kartaviewRaw] = await Promise.all([
					Promise.all(
						probes.map(async (p) => ({
							kind: p.kind,
							meta: await fetchSvMeta(`${p.lat.toFixed(6)},${p.lng.toFixed(6)}`, mapsKey, 24)
						}))
					),
					mapillaryToken ? fetchMapillaryNearby(lat, lng, mapillaryToken) : Promise.resolve([]),
					fetchKartaViewNearby(lat, lng)
				]);

				const svAlts = selectAlternateStreetViewCandidates({
					candidates: probeMetas,
					primaryPanoId: doorwayPanoId || (primaryIsOfficial ? primaryPanoId : null),
					primaryCameraLat: anchorCamLat,
					primaryCameraLng: anchorCamLng,
					primaryHeading: doorwayCamLat !== null ? null : primaryHeading,
					parcelGeometry,
					lat,
					lng,
					pitch: primaryPitch,
					maxResults: 3
				});

				let addedAlts = 0;
				for (const alt of svAlts) {
					if (!alt.panoId || seenPanoIds.has(alt.panoId)) continue;
					if (/^CAoS/i.test(alt.panoId)) continue;
					// If we already have a doorway Street View, prefer alternates on that same street frontage
					// (within 32m of the doorway camera) to clear parked cars/SUVs on the doorway's block.
					if (doorwayCamLat !== null && doorwayCamLng !== null) {
						const dDoor = haversineMeters(alt.cameraLat, alt.cameraLng, doorwayCamLat, doorwayCamLng);
						if (dDoor > 38 && addedAlts >= 1) continue;
					}
					seenPanoIds.add(alt.panoId);
					const isSameStreetAsDoorway = Boolean(
						hasDifferentDoorwayAddress &&
							doorwayCamLat !== null &&
							doorwayCamLng !== null &&
							haversineMeters(alt.cameraLat, alt.cameraLng, doorwayCamLat, doorwayCamLng) <= 22
					);
					const sv: HeroStreetViewChoice = {
						provider: 'google',
						panoId: alt.panoId,
						heading: alt.heading ?? null,
						pitch: alt.pitch ?? primaryPitch,
						cameraLat: alt.cameraLat,
						cameraLng: alt.cameraLng,
						date: alt.date,
						label: isSameStreetAsDoorway ? `${focusAddress} (alt)` : alt.label,
						isDoorwayTargeted: isSameStreetAsDoorway
					};
					const thumbUrl = buildStreetViewThumbUrl(sv, mapsKey);
					if (thumbUrl) {
						rawCandidates.push({
							id: `sv:alt:${alt.panoId}`,
							type: 'street',
							thumbUrl,
							streetView: sv,
							sourceNote: `Google Street View alternate angle (${sv.label})`
						});
						addedAlts++;
						if (addedAlts >= (hasDifferentDoorwayAddress ? 2 : 3)) break;
					}
				}

				// If primary was missing or CAoS and we somehow have no doorway/alt yet, try one direct angle from probes
				if (rawCandidates.filter((c) => c.type === 'street').length === 0) {
					for (const item of probeMetas) {
						const m = item.meta;
						if (
							!m ||
							m.status !== 'OK' ||
							!m.pano_id ||
							!isGoogleCapturedPano(m.copyright, m.pano_id) ||
							seenPanoIds.has(m.pano_id)
						) {
							continue;
						}
						const cLat = m.location?.lat;
						const cLng = m.location?.lng;
						if (typeof cLat !== 'number' || typeof cLng !== 'number') continue;
						const distM = distanceToParcelMeters(cLat, cLng, parcelGeometry, lat, lng);
						if (!Number.isFinite(distM) || distM === 0 || distM > 55) continue;
						const { aim, facingCosine } = computeFacadeAimWithFacing(
							cLat,
							cLng,
							parcelGeometry,
							lat,
							lng
						);
						if (facingCosine !== null && facingCosine < 0.62) continue;
						const heading = aim ? computeCompassBearing(cLat, cLng, aim.lat, aim.lng) : null;
						seenPanoIds.add(m.pano_id);
						const sv: HeroStreetViewChoice = {
							provider: 'google',
							panoId: m.pano_id,
							heading,
							pitch: primaryPitch,
							cameraLat: cLat,
							cameraLng: cLng,
							date: m.date || null,
							label: describeVantageLabel(cLat, cLng, lat, lng, item.kind)
						};
						const thumbUrl = buildStreetViewThumbUrl(sv, mapsKey);
						if (thumbUrl) {
							rawCandidates.push({
								id: `sv:alt:${m.pano_id}`,
								type: 'street',
								thumbUrl,
								streetView: sv,
								sourceNote: `Google Street View (${sv.label})`
							});
							break;
						}
					}
				}

				const mlyBest = selectBestMapillaryImage({
					images: mapillaryRaw,
					parcelGeometry,
					lat,
					lng
				});
				if (mlyBest?.imageUrl) {
					// Avoid near-duplicate angle if Google Street View already has same heading
					const dup = rawCandidates.some(
						(c) =>
							c.streetView?.heading != null &&
							mlyBest.heading != null &&
							angularDiffDeg(c.streetView.heading, mlyBest.heading) < 12 &&
							c.streetView.cameraLat != null &&
							c.streetView.cameraLng != null &&
							haversineMeters(
								c.streetView.cameraLat,
								c.streetView.cameraLng,
								mlyBest.cameraLat,
								mlyBest.cameraLng
							) < 8
					);
					if (!dup) {
						rawCandidates.push({
							id: mlyBest.id,
							type: 'street',
							thumbUrl: mlyBest.imageUrl,
							streetView: {
								provider: 'mapillary',
								heading: mlyBest.heading ?? null,
								pitch: 0,
								cameraLat: mlyBest.cameraLat,
								cameraLng: mlyBest.cameraLng,
								date: mlyBest.date,
								label: 'Mapillary street photo',
								imageUrl: mlyBest.imageUrl,
								externalUrl: mlyBest.externalUrl ?? null
							},
							sourceNote: 'Mapillary street-level photo'
						});
					}
				}

				const kvBest = selectBestKartaViewImage({
					images: kartaviewRaw,
					parcelGeometry,
					lat,
					lng
				});
				if (kvBest?.imageUrl) {
					rawCandidates.push({
						id: kvBest.id,
						type: 'street',
						thumbUrl: kvBest.imageUrl,
						streetView: {
							provider: 'kartaview',
							heading: kvBest.heading ?? null,
							pitch: 0,
							cameraLat: kvBest.cameraLat,
							cameraLng: kvBest.cameraLng,
							date: kvBest.date,
							label: 'KartaView street photo',
							imageUrl: kvBest.imageUrl,
							externalUrl: kvBest.externalUrl ?? null
						},
						sourceNote: 'KartaView street-level photo'
					});
				}
			}

			// 4. All pre-ranked Google Places photos (up to 10, fetched concurrently at compact 400px thumbnails)
			for (let i = 0; i < resolvedPlacePhotos.length; i++) {
				const ph = resolvedPlacePhotos[i];
				const dims = ph.widthPx && ph.heightPx ? `${ph.widthPx}x${ph.heightPx}` : 'unknown size';
				rawCandidates.push({
					id: `place:${i}:${ph.name.slice(-12)}`,
					type: 'place',
					thumbUrl: `https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=400&key=${encodeURIComponent(mapsKey)}`,
					placePhotoName: ph.name,
					sourceNote: `Google Places photo #${i + 1} (${dims}${ph.isOwnerUpload ? ', business owner upload' : ''}) for ${resolvedPlaceName || focusedTenant || address}`
				});
			}

			if (rawCandidates.length === 0) {
				return {
					configured: true,
					bbl,
					recommendedMode: 'street',
					reason: 'No candidate photos available',
					bestStreetView: null,
					bestStreetViewScore: null,
					bestPlacePhotoName: null,
					bestPlacePhotoIsExterior: false,
					bestPlacePhotoKind: 'other',
					bestPlacePhotoMatchesTarget: false,
					bestPlaceMeta,
					primaryStreetViewBlocked: false,
					evaluatedCount: 0
				} satisfies HeroPhotoSelectionResponse;
			}

			const targetLabel = focusedTenant || resolvedPlaceName;
			const targetAddress = focusAddress || address || `NYC BBL ${bbl}`;
			const hasFocusedTenant = Boolean(focusedTenant);

			// 5. Fetch compact thumbnails in parallel and let ONE side-by-side vision LLM compare ALL candidates directly
			const loaded = (
				await Promise.all(
					rawCandidates.map(async (cand) => {
						const dataUrl = await fetchImageAsDataUrl(cand.thumbUrl, 5500);
						return dataUrl ? { ...cand, dataUrl } : null;
					})
				)
			).filter((x): x is RawCandidateItem & { dataUrl: string } => x !== null);

			if (loaded.length === 0) {
				return {
					configured: true,
					bbl,
					recommendedMode: 'street',
					reason: 'No candidate thumbnails loaded',
					bestStreetView: null,
					bestStreetViewScore: null,
					bestPlacePhotoName: resolvedPlacePhotos[0]?.name ?? null,
					bestPlacePhotoIsExterior: false,
					bestPlacePhotoKind: 'other',
					bestPlacePhotoMatchesTarget: false,
					bestPlaceMeta,
					primaryStreetViewBlocked: false,
					evaluatedCount: 0
				} satisfies HeroPhotoSelectionResponse;
			}

			const descriptors: SideBySideCandidateDescriptor[] = loaded.map((item, idx) => ({
				idx,
				type: item.type,
				isPrimaryStreet: item.isPrimaryStreet,
				streetView: item.streetView ?? null,
				placePhotoName: item.placePhotoName ?? null
			}));

			const content: Array<
				{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
			> = [
				{
					type: 'text',
					text: `You are the photo editor for an NYC storefront directory (nycstorefront.com).
Target: ${hasFocusedTenant ? `Business "${targetLabel}" at ${targetAddress}` : hasRetailAnchor ? `Multi-street NYC building at ${targetAddress} (active retail storefront frontage on the SAME tax lot: ${retailAnchorAddress}${retailAnchorTenant ? ` — ${retailAnchorTenant}` : ''})` : `Building at ${targetAddress}`} (${borough}, NYC).
Page mode: ${hasFocusedTenant ? 'FOCUSED TENANT PAGE (user clicked this specific business)' : 'WHOLE BUILDING PAGE (user is inspecting the building facade)'}.

Compare ALL ${loaded.length} numbered candidate photos below side-by-side and return JSON ONLY:
{
  "bestStreetViewIndex": <integer index of best type="street" candidate, or null>,
  "streetViewBlocked": <boolean — true if even the best street photo of the target storefront is heavily blocked by a bus, truck, dumpster, or sidewalk shed/scaffolding>,
  "bestPlacePhotoIndex": <integer index of best type="place" candidate, or null>,
  "bestPlacePhotoKind": <"exterior" | "doorway" | "interior" | "other">,
  "recommendedMode": <"street" | "live">,
  "reason": <one brief plain factual sentence>
}

Strict editorial rules:
1. For Street View (type="street"): choose the clearest view of the TARGET building/doorway (preferring matching signage if visible). Never pick a street view that mainly frames a neighboring building.${hasRetailAnchor ? ` IMPORTANT: Both ${targetAddress} and ${retailAnchorAddress} are street frontages of the EXACT SAME NYC tax lot/building. Because nycstorefront.com is a storefront directory, if ${targetAddress} shows only a blank brick wall, residential side wall, or service door with no storefronts while a ${retailAnchorAddress} candidate shows the building's active ground-floor retail storefronts/awnings/signage, you MUST choose the clearest, least-obstructed retail storefront angle (avoiding construction excavators/trucks where a clearer angle along the retail block exists).` : ''}
2. For Google Places (type="place"): rank strictly in this order:
   (a) "exterior": clean, unobstructed street-level storefront facade photo of the target business (BEST)
   (b) "doorway": real close-up entrance/doorway photo of the target storefront (even if partially under scaffolding)
   (c) "interior": crisp, wide, well-lit architectural photo of the bar, dining room, or shop interior (strongly prefer landscape wide shots over vertical snapshots)
   (d) "other": close-up plates of food, drinks/cocktails, menus, logos, people portraits, or unrelated venues.
3. Choosing recommendedMode ("street" vs "live"):
   - NEVER pick "live" if bestPlacePhotoKind is "other" (never show a plate of food or cocktail close-up as the default hero).
   - On a WHOLE BUILDING page (no focused tenant): stay on "street" UNLESS Street View is severely blocked AND there is a clean "exterior" Place photo of the building. Never use "interior" or "doorway" on a whole building page.
   - On a FOCUSED TENANT page:
     - Pick "live" if bestPlacePhotoKind is "exterior" and it is cleaner/better-framed than Street View.
     - Pick "live" if streetViewBlocked is true AND bestPlacePhotoKind is "doorway" or a crisp architectural "interior" of the venue.
     - Otherwise pick "street".`
				}
			];

			for (let idx = 0; idx < loaded.length; idx++) {
				const item = loaded[idx];
				content.push({
					type: 'text',
					text: `Candidate #${idx} [type="${item.type}"]: ${item.sourceNote}`
				});
				content.push({
					type: 'image_url',
					image_url: { url: item.dataUrl }
				});
			}

			const primaryModel = getDefaultModel(platform, false);
			const models = [...new Set([primaryModel, 'google/gemini-3.5-flash-lite', 'openai/gpt-6-luna'])];

			const controller = new AbortController();
			const onAbort = () => controller.abort();
			if (request.signal.aborted) controller.abort();
			else request.signal.addEventListener('abort', onAbort, { once: true });
			const timer = setTimeout(() => controller.abort(), 14000);

			let modelChoice: SideBySideModelChoice | null = null;
			try {
				const bodyPayload: Record<string, unknown> = {
					model: models[0],
					models,
					messages: [{ role: 'user', content }],
					temperature: 0.1,
					max_tokens: 280,
					response_format: { type: 'json_object' }
				};
				if (/^google\/gemini-3/i.test(models[0])) {
					bodyPayload.reasoning = { effort: 'minimal' };
				}

				const orRes = await globalThis.fetch('https://openrouter.ai/api/v1/chat/completions', {
					method: 'POST',
					signal: controller.signal,
					headers: {
						Authorization: `Bearer ${orKey}`,
						'Content-Type': 'application/json',
						'HTTP-Referer': 'https://nycstorefront.com',
						'X-Title': 'NYC Storefront Vacancy'
					},
					body: JSON.stringify(bodyPayload)
				});
				if (orRes.ok) {
					const data = (await orRes.json()) as {
						choices?: Array<{ message?: { content?: string } }>;
					};
					const rawText = (data.choices?.[0]?.message?.content || '').trim();
					modelChoice = extractJsonObject<SideBySideModelChoice>(rawText);
				}
			} finally {
				clearTimeout(timer);
				request.signal.removeEventListener('abort', onAbort);
			}

			const selected = resolveSideBySideHeroSelection({
				bbl,
				candidates: descriptors,
				modelChoice,
				hasFocusedTenant,
				bestPlaceMeta,
				fallbackPlacePhotoName: resolvedPlacePhotos[0]?.name ?? null
			});

			if (modelChoice) {
				heroPhotoCache.set(cacheKey, selected);
			}
			return selected;
		});

		return json(result);
	} catch {
		return json({
			configured: true,
			bbl,
			recommendedMode: 'street',
			reason: 'Selection unavailable',
			bestStreetView: null,
			bestStreetViewScore: null,
			bestPlacePhotoName: sanitizedPlacePhotos[0]?.name ?? null,
			bestPlacePhotoIsExterior: false,
			bestPlacePhotoMatchesTarget: false,
			primaryStreetViewBlocked: false,
			evaluatedCount: 0
		} satisfies HeroPhotoSelectionResponse);
	}
};
