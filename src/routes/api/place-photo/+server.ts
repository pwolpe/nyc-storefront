import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { dev } from '$app/environment';
import { checkAiRateLimit, getClientIpSafe } from '$lib/server/aiGuard';
import type { RequestHandler } from './$types';

const VALID_PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]{8,200}\/photos\/[A-Za-z0-9_=-]{8,1600}$/;

export const GET: RequestHandler = async ({ url, platform, request, getClientAddress }) => {
	const apiKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();

	if (!apiKey) {
		throw error(503, 'Google Maps API key not configured');
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('place-photo', clientIp, 180, 10 * 60 * 1000)) {
		throw error(429, 'Too many photo requests');
	}

	const name = (url.searchParams.get('name') || '').trim();
	if (!VALID_PHOTO_NAME_RE.test(name)) {
		throw error(400, 'Invalid Google Places photo reference');
	}

	const mediaUrl = `https://places.googleapis.com/v1/${name}/media?maxWidthPx=840&key=${encodeURIComponent(apiKey)}`;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 8000);

	try {
		const res = await globalThis.fetch(mediaUrl, {
			signal: controller.signal,
			redirect: 'follow'
		});
		if (!res.ok) {
			throw error(404, 'Place photo unavailable');
		}
		const buf = await res.arrayBuffer();
		return new Response(buf, {
			headers: {
				'Content-Type': res.headers.get('content-type') || 'image/jpeg',
				'Cache-Control': dev
					? 'public, max-age=3600'
					: 'public, max-age=86400, s-maxage=604800'
			}
		});
	} catch (e) {
		if (e && typeof e === 'object' && 'status' in e) throw e;
		throw error(502, 'Failed to fetch place photo');
	} finally {
		clearTimeout(timer);
	}
};
