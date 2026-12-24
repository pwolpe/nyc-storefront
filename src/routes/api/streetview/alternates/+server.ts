import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { StreetViewAlternatesResponse } from '$lib/types';
import {
	computeAlternateProbePoints,
	isGoogleCapturedPano,
	selectAlternateStreetViewCandidates,
	selectBestKartaViewImage,
	selectBestMapillaryImage,
	type KartaViewImageRaw,
	type MapillaryImageRaw,
	type ParcelGeometry,
	type StreetViewMetadataRaw
} from '$lib/streetView';
import {
	checkAiRateLimit,
	dedupeInFlight,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import { PersistentCache } from '$lib/server/cache';

// 6h TTL keeps Mapillary signed CDN thumbnail URLs fresh while avoiding repeat upstream probes
const alternatesCache = new PersistentCache<StreetViewAlternatesResponse>(
	'streetview-alternates-v3',
	1000 * 60 * 60 * 6,
	1500
);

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
	// Guard against oversized payloads
	try {
		if (JSON.stringify(g.coordinates).length > 24000) return null;
	} catch {
		return null;
	}
	return g as GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

async function fetchSvMeta(location: string, apiKey: string): Promise<StreetViewMetadataRaw | null> {
	if (!apiKey || !location) return null;
	const run = async (source: 'google' | 'outdoor') => {
		const url =
			'https://maps.googleapis.com/maps/api/streetview/metadata?' +
			new URLSearchParams({ location, source, radius: '30', key: apiKey }).toString();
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
	// ~55m radius bounding box around parcel
	const dLat = 0.0005;
	const dLng = 0.00065;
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
			limit: '40'
		}).toString();

	try {
		const res = await globalThis.fetch(url, {
			signal: AbortSignal.timeout(4000),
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

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const mapsKey = getMapsKey(platform);
	const mapillaryToken = getMapillaryToken(platform);

	let body: {
		bbl?: string;
		lat?: number | null;
		lng?: number | null;
		primaryPanoId?: string | null;
		cameraLat?: number | null;
		cameraLng?: number | null;
		primaryHeading?: number | null;
		pitch?: number | null;
		parcelGeometry?: unknown;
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

	if (!isValidNycCoord(body.lat, body.lng)) {
		return json({
			bbl,
			alternates: [],
			mapillaryConfigured: Boolean(mapillaryToken)
		} satisfies StreetViewAlternatesResponse);
	}
	const lat = body.lat;
	const lng = body.lng as number;

	if (!mapsKey && !mapillaryToken) {
		return json({
			bbl,
			alternates: [],
			mapillaryConfigured: false
		} satisfies StreetViewAlternatesResponse);
	}

	const primaryPanoId =
		typeof body.primaryPanoId === 'string' && body.primaryPanoId.trim()
			? body.primaryPanoId.trim().slice(0, 128)
			: '';
	const cacheKey = `${bbl}:${primaryPanoId || 'none'}:${mapillaryToken ? 'mly' : 'sv'}`;
	const hit = alternatesCache.get(cacheKey);
	if (hit) return json(hit);

	if (isBotRequest(request)) {
		return json({
			bbl,
			alternates: [],
			mapillaryConfigured: Boolean(mapillaryToken)
		} satisfies StreetViewAlternatesResponse);
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('sv-alternates', clientIp, 45, 1000 * 60 * 10)) {
		return json({ error: 'Rate limit reached' }, { status: 429 });
	}

	const parcelGeometry = sanitizeParcelGeometry(body.parcelGeometry);
	const cameraLat = isValidNycCoord(body.cameraLat, body.cameraLng) ? body.cameraLat : null;
	const cameraLng = cameraLat !== null ? (body.cameraLng as number) : null;
	const primaryHeading =
		typeof body.primaryHeading === 'number' && Number.isFinite(body.primaryHeading)
			? body.primaryHeading
			: null;
	const pitch =
		typeof body.pitch === 'number' && Number.isFinite(body.pitch) && body.pitch >= -30 && body.pitch <= 45
			? Math.round(body.pitch * 10) / 10
			: 4;

	const result = await dedupeInFlight(`sv-alt:${cacheKey}`, async () => {
		const probes = mapsKey
			? computeAlternateProbePoints({
					parcelGeometry,
					cameraLat,
					cameraLng,
					lat,
					lng
				})
			: [];

		const [probeMetas, mapillaryRaw, kartaviewRaw] = await Promise.all([
			Promise.all(
				probes.map(async (p) => ({
					kind: p.kind,
					meta: await fetchSvMeta(`${p.lat.toFixed(6)},${p.lng.toFixed(6)}`, mapsKey)
				}))
			),
			mapillaryToken ? fetchMapillaryNearby(lat, lng, mapillaryToken) : Promise.resolve([]),
			fetchKartaViewNearby(lat, lng)
		]);

		const svAlternates = selectAlternateStreetViewCandidates({
			candidates: probeMetas,
			primaryPanoId: primaryPanoId || null,
			primaryCameraLat: cameraLat,
			primaryCameraLng: cameraLng,
			primaryHeading,
			parcelGeometry,
			lat,
			lng,
			pitch,
			maxResults: 3
		});

		const mlyBest = selectBestMapillaryImage({
			images: mapillaryRaw,
			parcelGeometry,
			lat,
			lng
		});
		const kvBest = selectBestKartaViewImage({
			images: kartaviewRaw,
			parcelGeometry,
			lat,
			lng
		});

		const alternates = [
			...svAlternates,
			...(mlyBest ? [mlyBest] : []),
			...(kvBest ? [kvBest] : [])
		];
		const payload: StreetViewAlternatesResponse = {
			bbl,
			alternates,
			mapillaryConfigured: Boolean(mapillaryToken)
		};
		alternatesCache.set(cacheKey, payload);
		return payload;
	});

	return json(result);
};
