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
import {
	ContextDevApiError,
	lookupVacantStorefrontListings,
	validateListingLookupInput,
	type StorefrontListingLookupResult
} from '$lib/server/contextListings';

const listingCache = new PersistentCache<StorefrontListingLookupResult>(
	'context-storefront-listing-v1',
	1000 * 60 * 60 * 72, // 72h fresh
	1200
);

function getContextDevApiKey(platform?: App.Platform): string {
	return (
		env.CONTEXT_DEV_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.CONTEXT_DEV_API_KEY ||
		''
	).trim();
}

function isLocalHost(url: URL): boolean {
	return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
}

export const POST: RequestHandler = async ({ request, url, platform, getClientAddress }) => {
	// Block automated crawlers in production while still allowing local curl verification during dev.
	if (!isLocalHost(url) && isBotRequest(request)) {
		return json({ configured: false, errorCode: 'FORBIDDEN', error: 'Not allowed.' }, { status: 403 });
	}

	let rawBody: Record<string, unknown> | null = null;
	try {
		const parsed = await request.json();
		rawBody = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return json(
			{ configured: false, errorCode: 'INVALID_INPUT', error: 'Request body must be valid JSON.' },
			{ status: 400 }
		);
	}

	const validated = validateListingLookupInput(rawBody);
	if (!validated.ok) {
		return json(
			{ configured: false, errorCode: 'INVALID_INPUT', error: validated.error },
			{ status: 400 }
		);
	}

	const apiKey = getContextDevApiKey(platform);
	if (!apiKey) {
		return json(
			{
				configured: false,
				errorCode: 'MISSING_API_KEY',
				error:
					'CONTEXT_DEV_API_KEY is not configured on the server. Add CONTEXT_DEV_API_KEY to .env (or your host environment) and restart.'
			},
			{ status: 503 }
		);
	}

	const { address, borough, bbl, alternateAddresses, listingUrl, deepScrape } = validated.value;
	const cacheKey = `${bbl || address.toLowerCase()}:${borough || ''}:${deepScrape ? 'deep' : 'search'}:${listingUrl || ''}`;
	const bypassCache = rawBody?.refresh === true;

	if (!bypassCache) {
		const cached = listingCache.get(cacheKey);
		if (cached) {
			return json({ ...cached, cached: true });
		}
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('context-storefront-listing', ip, 15, 1000 * 60 * 10)) {
		return json(
			{
				configured: true,
				errorCode: 'RATE_LIMITED',
				error: 'Rate limit reached — please wait a few minutes before checking more listings.'
			},
			{ status: 429 }
		);
	}

	try {
		const result = await dedupeInFlight(`ctx-listing:${cacheKey}`, () =>
			lookupVacantStorefrontListings(
				{ address, borough, bbl, alternateAddresses, listingUrl, deepScrape },
				{ apiKey }
			)
		);
		listingCache.set(cacheKey, result);
		return json({ ...result, cached: false });
	} catch (err) {
		if (err instanceof ContextDevApiError) {
			const safeStatus =
				err.status === 400 ||
				err.status === 401 ||
				err.status === 402 ||
				err.status === 403 ||
				err.status === 429 ||
				err.status === 503 ||
				err.status === 504
					? err.status
					: 502;
			const safeMessage =
				err.status === 401 || err.status === 403
					? 'Context.dev rejected the server API key or permissions.'
					: err.status === 402
						? 'Context.dev credit limit reached.'
						: err.message;
			return json(
				{
					configured: true,
					errorCode: err.code,
					error: safeMessage
				},
				{ status: safeStatus }
			);
		}
		return json(
			{
				configured: true,
				errorCode: 'UPSTREAM_ERROR',
				error: 'Unable to check commercial lease listings right now.'
			},
			{ status: 502 }
		);
	}
};
