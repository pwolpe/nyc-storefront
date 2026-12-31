import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { CulturalPressLookupResult, CulturalVenueKind } from '$lib/types';
import { PersistentCache } from '$lib/server/cache';
import {
	checkAiRateLimit,
	getClientIpSafe,
	getInFlight,
	isBotRequest,
	registerInFlight
} from '$lib/server/aiGuard';
import { classifyCulturalVenueKind, isSkippedCulturalChain } from '$lib/culturalVenues';
import { cleanDisplayNameForSearch, foldText } from '$lib/server/diningPress';
import { lookupCulturalPressLinks, type CulturalDecisionRanker } from '$lib/server/culturalPress';
import { callOpenRouterDecision, getDecisionModel, getOpenRouterKey } from '$lib/server/openrouter';

// 14 days fresh, 45 days stale-while-revalidate on Railway volume (`CACHE_DIR/cultural-press-v3.json`)
const culturalCache = new PersistentCache<CulturalPressLookupResult>(
	'cultural-press-v3',
	1000 * 60 * 60 * 24 * 14,
	3000,
	1000 * 60 * 60 * 24 * 45
);

const CACHE_HEADERS = {
	'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
};

const VALID_KINDS = new Set<CulturalVenueKind>([
	'gallery',
	'cinema',
	'music',
	'theater',
	'comedy',
	'bookstore',
	'records',
	'museum'
]);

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

export const GET: RequestHandler = async ({ request, url, platform, getClientAddress }) => {
	const rawName = (url.searchParams.get('name') || '').trim();
	const rawKind = (url.searchParams.get('kind') || '').trim().toLowerCase() as CulturalVenueKind;
	const borough = (url.searchParams.get('borough') || '').trim() || null;
	const address = (url.searchParams.get('address') || '').trim() || null;
	const category = (url.searchParams.get('category') || '').trim() || null;
	const bbl = (url.searchParams.get('bbl') || '').replace(/\D/g, '').slice(0, 10) || null;
	const isFormer = url.searchParams.get('former') === '1';

	const cleanedName = cleanDisplayNameForSearch(rawName);
	const venueKind = VALID_KINDS.has(rawKind)
		? rawKind
		: classifyCulturalVenueKind({ name: cleanedName, category });

	if (!cleanedName || cleanedName.length < 2 || cleanedName.length > 100 || !venueKind) {
		return json(
			{
				configured: true,
				venueName: cleanedName,
				venueKind: venueKind ?? 'museum',
				schedule: null,
				press: []
			} satisfies CulturalPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	if (isSkippedCulturalChain(cleanedName)) {
		return json(
			{
				configured: true,
				skippedChain: true,
				venueName: cleanedName,
				venueKind,
				schedule: null,
				press: []
			} satisfies CulturalPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	const folded = foldText(cleanedName);
	const cacheKey = `${bbl || (borough || 'nyc').toLowerCase()}:${venueKind}:${folded}${isFormer ? ':former' : ''}`;
	const cached = culturalCache.getWithStatus(cacheKey);
	const apiKey = getContextDevApiKey(platform);
	const openRouterKey = getOpenRouterKey(platform);
	const decisionModel = getDecisionModel(platform);
	const decisionRanker: CulturalDecisionRanker | undefined = openRouterKey
		? async ({ state, questions, timeoutMs }) => {
				const dec = await callOpenRouterDecision({
					apiKey: openRouterKey,
					model: decisionModel,
					state,
					questions,
					timeoutMs: timeoutMs ?? 3500
				});
				return { answers: dec.answers, model: dec.model };
			}
		: undefined;

	if (cached) {
		if (cached.stale && apiKey && (isLocalHost(url) || !isBotRequest(request))) {
			culturalCache.revalidate(cacheKey, async () => {
				const fresh = await lookupCulturalPressLinks(
					{ name: cleanedName, venueKind, borough, address, isFormer },
					{ apiKey, decisionRanker }
				);
				return fresh.configured ? fresh : null;
			});
		}
		return json(
			{ ...cached.data, cached: true } satisfies CulturalPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	if (!apiKey) {
		return json(
			{
				configured: false,
				venueName: cleanedName,
				venueKind,
				schedule: null,
				press: []
			} satisfies CulturalPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	if (!isLocalHost(url) && isBotRequest(request)) {
		return json(
			{
				configured: true,
				venueName: cleanedName,
				venueKind,
				schedule: null,
				press: []
			} satisfies CulturalPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (!isLocalHost(url) && checkAiRateLimit('cultural-press', ip, 24, 10 * 60 * 1000)) {
		return json(
			{
				configured: true,
				venueName: cleanedName,
				venueKind,
				schedule: null,
				press: []
			} satisfies CulturalPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	const inflightKey = `cultural-press:${cacheKey}`;
	const existing = getInFlight<CulturalPressLookupResult>(inflightKey);
	if (existing) {
		const res = await existing;
		return json(res, { headers: CACHE_HEADERS });
	}

	const promise = registerInFlight(
		inflightKey,
		(async () => {
			const res = await lookupCulturalPressLinks(
				{ name: cleanedName, venueKind, borough, address, isFormer },
				{ apiKey, decisionRanker }
			);
			if (res.configured) {
				culturalCache.set(cacheKey, res);
			}
			return res;
		})()
	);

	const result = await promise;
	return json(result, { headers: CACHE_HEADERS });
};
