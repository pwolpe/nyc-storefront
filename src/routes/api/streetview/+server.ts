import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { dev } from '$app/environment';
import { checkAiRateLimit, getClientIpSafe } from '$lib/server/aiGuard';
import {
	computeCompassBearing,
	haversineMeters,
	isGoogleCapturedPano,
	VALID_STREET_VIEW_PANO_RE,
	type StreetViewMetadataRaw
} from '$lib/streetView';
import type { RequestHandler } from './$types';

const NYC_ADDRESS_RE =
	/\b(?:new\s+york|manhattan|brooklyn|queens|bronx|staten\s+island|ny\b|10\d{3}|11\d{3})\b/i;

function isWithinNycBounds(lat: number, lng: number): boolean {
	return lat >= 40.47 && lat <= 40.95 && lng >= -74.28 && lng <= -73.68;
}

function parseBoundedNumber(raw: string | null, min: number, max: number): number | null {
	if (raw === null || raw.trim() === '') return null;
	const n = Number(raw);
	if (!Number.isFinite(n) || n < min || n > max) return null;
	return Math.round(n * 10) / 10;
}

async function fetchMetadataRaw(
	location: string,
	apiKey: string,
	source: 'outdoor' | 'google'
): Promise<StreetViewMetadataRaw | null> {
	const metaUrl =
		'https://maps.googleapis.com/maps/api/streetview/metadata?' +
		new URLSearchParams({ location, source, key: apiKey }).toString();
	try {
		const res = await globalThis.fetch(metaUrl, {
			signal: AbortSignal.timeout(3000),
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) return null;
		return (await res.json()) as StreetViewMetadataRaw;
	} catch {
		return null;
	}
}

async function fetchMetadata(location: string, apiKey: string): Promise<StreetViewMetadataRaw | null> {
	const outMeta = await fetchMetadataRaw(location, apiKey, 'outdoor');
	if (outMeta?.status === 'OK' && isGoogleCapturedPano(outMeta.copyright, outMeta.pano_id)) {
		return outMeta;
	}
	const gMeta = await fetchMetadataRaw(location, apiKey, 'google');
	if (gMeta?.status === 'OK' && isGoogleCapturedPano(gMeta.copyright, gMeta.pano_id)) {
		return gMeta;
	}
	return outMeta;
}

async function fetchStreetViewImage(params: URLSearchParams): Promise<{
	buf: ArrayBuffer;
	contentType: string;
} | null> {
	const svUrl = `https://maps.googleapis.com/maps/api/streetview?${params.toString()}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 8000);
	try {
		const res = await globalThis.fetch(svUrl, { signal: controller.signal });
		if (!res.ok) return null;
		const buf = await res.arrayBuffer();
		return {
			buf,
			contentType: res.headers.get('content-type') || 'image/jpeg'
		};
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

export const GET: RequestHandler = async ({ url, platform, request, getClientAddress }) => {
	const apiKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();

	if (!apiKey) {
		throw error(503, 'Street View API key not configured');
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('streetview', clientIp, 180, 10 * 60 * 1000)) {
		throw error(429, 'Too many imagery requests');
	}

	const rawPano = (url.searchParams.get('pano') || '').trim();
	const pano = VALID_STREET_VIEW_PANO_RE.test(rawPano) ? rawPano : '';
	const address = (url.searchParams.get('address') || '').trim().slice(0, 140);
	const latStr = (url.searchParams.get('lat') || '').trim();
	const lngStr = (url.searchParams.get('lng') || '').trim();
	const latNum = latStr ? Number(latStr) : NaN;
	const lngNum = lngStr ? Number(lngStr) : NaN;
	const hasCoords = Number.isFinite(latNum) && Number.isFinite(lngNum);

	if (hasCoords && !isWithinNycBounds(latNum, lngNum)) {
		throw error(400, 'Coordinates must be within New York City');
	}
	if (!pano && !hasCoords && address && !NYC_ADDRESS_RE.test(address)) {
		throw error(400, 'Address must be within New York City');
	}

	let heading = parseBoundedNumber(url.searchParams.get('heading'), 0, 360);
	const pitch = parseBoundedNumber(url.searchParams.get('pitch'), -30, 45) ?? 4;
	const fov = parseBoundedNumber(url.searchParams.get('fov'), 40, 100) ?? 78;

	if (!pano && !address && !hasCoords) {
		throw error(400, 'Missing pano, address, or coordinates');
	}

	const baseParams = () =>
		new URLSearchParams({
			size: '840x520',
			scale: '2',
			fov: String(fov),
			pitch: String(pitch),
			return_error_code: 'true',
			key: apiKey
		});

	let img: { buf: ArrayBuffer; contentType: string } | null = null;

	// 1. Primary path: lock onto a pre-validated panorama ID & facade-facing heading
	if (pano) {
		const params = baseParams();
		params.set('pano', pano);
		if (heading !== null) params.set('heading', String(heading));
		img = await fetchStreetViewImage(params);
	}

	// 2. Fallback / direct caller path (e.g., rotated pano ID or cold OG image URL without pano)
	if (!img && (address || hasCoords)) {
		let resolvedPano = '';
		let fallbackLocation = hasCoords ? `${latNum},${lngNum}` : address;

		// When both address and parcel coords are supplied without a pre-validated pano,
		// verify via free metadata that address geocoding didn't jump to another block.
		if (address && hasCoords && !pano) {
			const [addrMeta, coordMeta] = await Promise.all([
				fetchMetadata(address, apiKey),
				fetchMetadata(`${latNum},${lngNum}`, apiKey)
			]);
			const addrLoc = addrMeta?.status === 'OK' ? addrMeta.location : null;
			const coordLoc = coordMeta?.status === 'OK' ? coordMeta.location : null;
			const addrDist =
				addrLoc && typeof addrLoc.lat === 'number' && typeof addrLoc.lng === 'number'
					? haversineMeters(addrLoc.lat, addrLoc.lng, latNum, lngNum)
					: Infinity;
			const coordDist =
				coordLoc && typeof coordLoc.lat === 'number' && typeof coordLoc.lng === 'number'
					? haversineMeters(coordLoc.lat, coordLoc.lng, latNum, lngNum)
					: Infinity;
			const addrGoogle = isGoogleCapturedPano(addrMeta?.copyright, addrMeta?.pano_id);
			const coordGoogle = isGoogleCapturedPano(coordMeta?.copyright, coordMeta?.pano_id);

			const useCoord =
				coordMeta?.status === 'OK' &&
				coordMeta.pano_id &&
				coordLoc &&
				typeof coordLoc.lat === 'number' &&
				typeof coordLoc.lng === 'number' &&
				(addrDist > 45 ||
					(coordGoogle && addrDist > coordDist + 15) ||
					(!addrGoogle && coordGoogle));

			if (useCoord && coordMeta?.pano_id && coordLoc?.lat != null && coordLoc?.lng != null) {
				resolvedPano = coordMeta.pano_id;
				if (heading === null && haversineMeters(coordLoc.lat, coordLoc.lng, latNum, lngNum) >= 2) {
					heading = computeCompassBearing(coordLoc.lat, coordLoc.lng, latNum, lngNum);
				}
			} else if (
				addrMeta?.status === 'OK' &&
				addrMeta.pano_id &&
				addrLoc?.lat != null &&
				addrLoc?.lng != null &&
				addrDist <= 55
			) {
				resolvedPano = addrMeta.pano_id;
				if (heading === null && haversineMeters(addrLoc.lat, addrLoc.lng, latNum, lngNum) >= 2) {
					heading = computeCompassBearing(addrLoc.lat, addrLoc.lng, latNum, lngNum);
				}
			} else {
				fallbackLocation = `${latNum},${lngNum}`;
			}
		} else if (!address && hasCoords && heading === null) {
			const coordMeta = await fetchMetadata(`${latNum},${lngNum}`, apiKey);
			const cLoc = coordMeta?.status === 'OK' ? coordMeta.location : null;
			if (coordMeta?.pano_id && cLoc?.lat != null && cLoc?.lng != null) {
				resolvedPano = coordMeta.pano_id;
				if (haversineMeters(cLoc.lat, cLoc.lng, latNum, lngNum) >= 2) {
					heading = computeCompassBearing(cLoc.lat, cLoc.lng, latNum, lngNum);
				}
			}
		} else if (address && !hasCoords) {
			fallbackLocation = address;
		}

		const params = baseParams();
		if (resolvedPano) {
			params.set('pano', resolvedPano);
		} else {
			params.set('location', fallbackLocation);
			params.set('source', 'google');
		}
		if (heading !== null) params.set('heading', String(heading));
		img = await fetchStreetViewImage(params);
	}

	if (!img) {
		throw error(404, 'Street View imagery unavailable for this location');
	}

	return new Response(img.buf, {
		headers: {
			'Content-Type': img.contentType,
			'Cache-Control': dev
				? 'public, max-age=3600'
				: 'public, max-age=86400, s-maxage=604800'
		}
	});
};
