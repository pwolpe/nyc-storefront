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
	buildListingExtractionPrompt,
	lookupVacantStorefrontListings,
	validateListingLookupInput,
	type MarkdownSpecsExtractor,
	type StorefrontListingLookupResult
} from '$lib/server/contextListings';
import { callOpenRouter, getFastModel, getOpenRouterKey } from '$lib/server/openrouter';

const listingCache = new PersistentCache<StorefrontListingLookupResult>(
	'context-storefront-listing-v6',
	1000 * 60 * 60 * 72, // 72h fresh per storefront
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

function parseJsonObjectLoose(raw: string): Record<string, unknown> | null {
	const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	try {
		const parsed = JSON.parse(cleaned);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		const m = cleaned.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			const parsed = JSON.parse(m[0]);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as Record<string, unknown>)
				: null;
		} catch {
			return null;
		}
	}
}

function createOpenRouterMarkdownExtractor(platform?: App.Platform): MarkdownSpecsExtractor | undefined {
	const orKey = getOpenRouterKey(platform);
	if (!orKey) return undefined;
	const model = getFastModel(platform);
	return async ({ address, borough, url, markdown }) => {
		const { system, user } = buildListingExtractionPrompt({ address, borough, url, markdown });
		const res = await callOpenRouter({
			apiKey: orKey,
			model,
			system,
			user,
			temperature: 0.05,
			maxTokens: 900,
			jsonMode: true,
			timeoutMs: 14000,
			injectTemporalContext: false
		});
		return parseJsonObjectLoose(res.text);
	};
}

export const POST: RequestHandler = async ({ request, url, platform, getClientAddress }) => {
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
				error: 'Live commercial lease lookup is not configured on this server.'
			},
			{ status: 503 }
		);
	}

	const {
		address,
		borough,
		bbl,
		alternateAddresses,
		managingAgent,
		ownerName,
		listingUrl,
		candidateUrls,
		deepScrape
	} = validated.value;
	const baseKey = `${bbl || address.toLowerCase()}:${borough || ''}`;
	const fullCacheKey = `${baseKey}:full`;
	const searchCacheKey = `${baseKey}:search`;
	const deepCacheKey = `${baseKey}:deep:${listingUrl || ''}`;
	const cacheKey = deepScrape ? deepCacheKey : searchCacheKey;
	const bypassCache = rawBody?.refresh === true;

	if (!bypassCache) {
		// If a previous request already completed Stage 2 enrichment for this building,
		// return the full verified result immediately even on a Stage 1 request (<5ms).
		if (!deepScrape || !listingUrl) {
			const cachedFull = listingCache.get(fullCacheKey);
			if (cachedFull) {
				return json({ ...cachedFull, cached: true });
			}
		}
		const cached = listingCache.get(cacheKey);
		if (cached) {
			return json({ ...cached, cached: true });
		}
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('context-storefront-listing', ip, 35, 1000 * 60 * 10)) {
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
		const extractFromMarkdown = createOpenRouterMarkdownExtractor(platform);
		const rawResult = await dedupeInFlight(`ctx-listing:${cacheKey}`, () =>
			lookupVacantStorefrontListings(
				{
					address,
					borough,
					bbl,
					alternateAddresses,
					managingAgent,
					ownerName,
					listingUrl,
					candidateUrls,
					deepScrape
				},
				{ apiKey, extractFromMarkdown }
			)
		);

		let result = rawResult;
		if (deepScrape && result.status === 'for_lease' && result.candidates.length === 0) {
			const stage1 = listingCache.get(searchCacheKey);
			if (stage1 && stage1.candidates.length > 0) {
				// If Stage 2 fell back away from listingUrl (e.g. primary was 404), drop the dead listingUrl.
				const deadPrimary = listingUrl && result.url && listingUrl !== result.url ? listingUrl : null;
				result = {
					...result,
					candidates: stage1.candidates.filter((c) => !deadPrimary || c.url !== deadPrimary)
				};
			}
		}

		listingCache.set(cacheKey, result);
		// Store final verified results (enriched listings or off-market verdicts) under fullCacheKey
		// so future visits resolve in a single instant cache hit.
		if (deepScrape || result.status === 'off_market') {
			listingCache.set(fullCacheKey, result);
		}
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
				err.status === 401 || err.status === 403 || err.status === 402
					? 'Live commercial lease lookup is temporarily unavailable.'
					: 'Unable to check commercial lease listings right now.';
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
