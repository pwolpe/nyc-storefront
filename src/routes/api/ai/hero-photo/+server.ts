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
	computeHeroCandidateScore,
	selectBestHeroCandidate,
	type HeroPhotoSelectionResponse,
	type HeroPhotoViewType,
	type HeroStreetViewChoice,
	type PlacePhotoCandidate,
	type ScoredHeroCandidate
} from '$lib/heroPhotoPicker';
import {
	callOpenRouterDecision,
	getDecisionModel,
	getOpenRouterKey,
	type DecisionChoiceAnswer,
	type DecisionNoulAnswer,
	type DecisionQuestionSpec
} from '$lib/server/openrouter';

const heroPhotoCache = new PersistentCache<HeroPhotoSelectionResponse>(
	'ai-hero-photo-v2',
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
	kind: ScoredHeroCandidate['kind'];
	thumbUrl: string;
	placePhotoName?: string | null;
	isOwnerUpload?: boolean;
	streetView?: HeroStreetViewChoice | null;
	sourceNote: string;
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
	const hasDifferentDoorwayAddress = Boolean(focusAddrKey && focusAddrKey !== primaryAddrKey);
	const tenantKey = (focusedTenant || placeName).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32);
	const photoSig = sanitizedPlacePhotos
		.map((p) => p.name.slice(-10))
		.join(',');

	const cacheKey = `${bbl}:${focusAddrKey || 'main'}:${tenantKey || 'none'}:${primaryPanoId || 'nopano'}:${photoSig || 'noplace'}`;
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
						kind: 'streetview_primary',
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
						const aim = computeFacadeAimPoint(dLat, dLng, parcelGeometry, lat, lng);
						const heading = aim ? computeCompassBearing(dLat, dLng, aim.lat, aim.lng) : null;
						if (!seenPanoIds.has(doorMeta.pano_id)) {
							seenPanoIds.add(doorMeta.pano_id);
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
									kind: 'streetview_doorway',
									thumbUrl,
									streetView: sv,
									sourceNote: `Google Street View directly outside doorway ${focusAddress}`
								});
							}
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
					primaryPanoId: primaryIsOfficial ? primaryPanoId : null,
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
							kind: isSameStreetAsDoorway ? 'streetview_doorway' : 'streetview_alt',
							thumbUrl,
							streetView: sv,
							sourceNote: `Google Street View alternate angle (${sv.label})`
						});
						addedAlts++;
						if (addedAlts >= 2) break;
					}
				}

				// If primary was missing or CAoS and we somehow have no doorway/alt yet, try one direct angle from probes
				if (rawCandidates.filter((c) => c.kind !== 'place_photo').length === 0) {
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
								kind: 'streetview_alt',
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
							kind: 'mapillary',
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
						kind: 'kartaview',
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
			for (let i = 0; i < sanitizedPlacePhotos.length; i++) {
				const ph = sanitizedPlacePhotos[i];
				rawCandidates.push({
					id: `place:${i}:${ph.name.slice(-12)}`,
					kind: 'place_photo',
					thumbUrl: `https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=400&key=${encodeURIComponent(mapsKey)}`,
					placePhotoName: ph.name,
					isOwnerUpload: Boolean(ph.isOwnerUpload),
					sourceNote: `Google Places photo #${i + 1}${ph.isOwnerUpload ? ' (business owner upload)' : ''} for ${placeName || focusedTenant || address}`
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
					bestPlacePhotoMatchesTarget: false,
					primaryStreetViewBlocked: false,
					evaluatedCount: 0
				} satisfies HeroPhotoSelectionResponse;
			}

			const targetLabel = focusedTenant || placeName;
			const targetAddress = focusAddress || address || `NYC BBL ${bbl}`;
			const hasFocusedTenant = Boolean(focusedTenant);

			// 5. Fetch compact thumbnails + evaluate EVERY candidate in parallel with Gemini Decision 2
			const decisionModel = getDecisionModel(platform);
			const scoredList = await Promise.all(
				rawCandidates.map(async (cand): Promise<ScoredHeroCandidate | null> => {
					const dataUrl = await fetchImageAsDataUrl(cand.thumbUrl, 5500);
					if (!dataUrl) return null;

					const questions: Record<string, DecisionQuestionSpec> = {
						view_type: {
							type: 'choice',
							instructions:
								'Classify what this photo primarily shows for an NYC street-level storefront directory.',
							criteria: {
								storefront_exterior:
									'Full street-level exterior photo clearly showing a ground-floor commercial storefront, awning, windows, entrance, or retail signage from the sidewalk or street',
								storefront_doorway:
									'Tight or close-up exterior entrance/doorway photo of the storefront facade (including shots taken right outside the door or partially under a sidewalk shed/scaffolding)',
								building_exterior:
									'Wider exterior photo of a building facade from the street where the ground floor is residential, office, or less prominent',
								dining_interior:
									'Wide architectural view of an indoor restaurant dining room, bar, cafe counter, or retail shop interior (NOT a close-up plate of food)',
								food_or_unusable:
									'Close-up of food, drinks, plates, menus, receipts, graphic logo, rooftop deck/patio, or portrait of people',
								blocked_or_unusable:
									'Exterior street view where the ground-floor storefront is heavily blocked by a bus, delivery truck, dumpster, scaffolding/shed with plywood, or blurry/unusable'
							}
						},
						unobstructed: {
							type: 'noul',
							instructions:
								'Is the ground-floor storefront facade clearly visible from outside with minimal or no obstruction from buses, trucks, dumpsters, parked vehicles, trees, or scaffolding?',
							criteria: {
								true: 'Clear, unobstructed street-level view of the ground-floor storefront or entrance',
								false:
									'Heavily obstructed by a bus, truck, dumpster, SUV/car, sidewalk shed/scaffolding, or not an exterior storefront view'
							}
						},
						quality: {
							type: 'choice',
							instructions:
								'Rate how suitable this photo is as the hero image for a storefront/restaurant listing.',
							criteria: {
								excellent:
									'Crisp, direct, well-framed, completely unobstructed exterior storefront photo (or exceptionally clean architectural interior)',
								good: 'Clear exterior storefront, doorway, or architectural interior with only minor distraction or angle',
								fair: 'Usable exterior/doorway photo, but partially obstructed by scaffolding, vehicles, or tight/awkward framing',
								poor: 'Plate of food, logo/menu, rooftop, severely blocked by a bus/truck/dumpster, wrong subject, or very low quality'
							}
						}
					};

					if (targetLabel) {
						questions.matches_target = {
							type: 'noul',
							instructions: `Does the exterior storefront signage, entrance, or space in this photo plausibly belong to "${targetLabel}" at "${targetAddress}"?`,
							criteria: {
								true: `Visible storefront signage, entrance/doorway, or dining space plausibly belongs to "${targetLabel}" at ${targetAddress}`,
								false: `Shows only food/menu/rooftop, is completely blocked by a bus/dumpster/scaffolding, or clearly shows a different unrelated business`
							}
						};
					}

					try {
						const dec = await callOpenRouterDecision({
							apiKey: orKey,
							model: decisionModel,
							timeoutMs: 8500,
							signal: request.signal,
							state: [
								`Evaluate this candidate hero storefront photo for ${targetLabel ? `"${targetLabel}" at ` : ''}${targetAddress} (${borough}, NYC). Source: ${cand.sourceNote}.`,
								{ type: 'image_url', image_url: { url: dataUrl } }
							],
							questions
						});

						const vtAns = dec.answers.view_type as DecisionChoiceAnswer | undefined;
						const unobsAns = dec.answers.unobstructed as DecisionNoulAnswer | undefined;
						const qualAns = dec.answers.quality as DecisionChoiceAnswer | undefined;
						const matchAns = dec.answers.matches_target as DecisionNoulAnswer | undefined;

						const rawVt = vtAns?.choice;
						const viewType: HeroPhotoViewType =
							rawVt === 'storefront_exterior' ||
							rawVt === 'storefront_doorway' ||
							rawVt === 'building_exterior' ||
							rawVt === 'dining_interior' ||
							rawVt === 'food_or_unusable' ||
							rawVt === 'blocked_or_unusable'
								? rawVt
								: 'blocked_or_unusable';

						const qProbs = qualAns?.probabilities || {};
						const qualityScore =
							typeof qProbs.excellent === 'number' ||
							typeof qProbs.good === 'number' ||
							typeof qProbs.fair === 'number' ||
							typeof qProbs.poor === 'number'
								? (qProbs.excellent ?? 0) * 5 +
									(qProbs.good ?? 0) * 4 +
									(qProbs.fair ?? 0) * 2.5 +
									(qProbs.poor ?? 0) * 1
								: qualAns?.choice === 'excellent'
									? 5
									: qualAns?.choice === 'good'
										? 4
										: qualAns?.choice === 'fair'
											? 2.5
											: 1;

						const unobstructed = unobsAns?.noul ?? 0;
						const matchesTarget = targetLabel ? (matchAns?.noul ?? 0.5) : null;

						const compositeScore = computeHeroCandidateScore({
							kind: cand.kind,
							viewType,
							viewTypeConfidence: vtAns?.confidence ?? 0.5,
							unobstructed,
							matchesTarget,
							qualityScore,
							hasFocusedTenant,
							isOwnerUpload: cand.isOwnerUpload
						});

						return {
							id: cand.id,
							kind: cand.kind,
							viewType,
							viewTypeConfidence: vtAns?.confidence ?? 0.5,
							unobstructed,
							matchesTarget,
							qualityScore: Math.round(qualityScore * 100) / 100,
							compositeScore,
							placePhotoName: cand.placePhotoName ?? null,
							isOwnerUpload: cand.isOwnerUpload,
							streetView: cand.streetView ?? null
						};
					} catch {
						return null;
					}
				})
			);

			const validScored = scoredList.filter((s): s is ScoredHeroCandidate => s !== null);
			const selected = selectBestHeroCandidate({
				bbl,
				candidates: validScored,
				hasFocusedTenant,
				hasDifferentDoorwayAddress,
				fallbackPlacePhotoName: sanitizedPlacePhotos[0]?.name ?? null
			});

			if (validScored.length > 0) {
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
