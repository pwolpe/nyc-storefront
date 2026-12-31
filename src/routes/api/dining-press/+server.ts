import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { DiningPressLookupResult } from '$lib/types';
import { PersistentCache } from '$lib/server/cache';
import {
	checkAiRateLimit,
	getClientIpSafe,
	getInFlight,
	isBotRequest,
	registerInFlight
} from '$lib/server/aiGuard';
import {
	cleanDisplayNameForSearch,
	foldText,
	isSkippedChainName,
	lookupDiningPressLinks,
	type PressDecisionRanker
} from '$lib/server/diningPress';
import { callOpenRouterDecision, getDecisionModel, getOpenRouterKey } from '$lib/server/openrouter';

// 14 days fresh, 45 days stale-while-revalidate on Railway volume (`CACHE_DIR/dining-press-v3.json`)
const pressCache = new PersistentCache<DiningPressLookupResult>(
	'dining-press-v3',
	1000 * 60 * 60 * 24 * 14,
	4000,
	1000 * 60 * 60 * 24 * 45
);

const CACHE_HEADERS = {
	'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
};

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
	const borough = (url.searchParams.get('borough') || '').trim() || null;
	const neighborhood = (url.searchParams.get('neighborhood') || '').trim() || null;
	const category = (url.searchParams.get('category') || '').trim() || null;
	const bbl = (url.searchParams.get('bbl') || '').replace(/\D/g, '').slice(0, 10) || null;
	const isFormer = url.searchParams.get('former') === '1';
	const needInstagram = !isFormer && url.searchParams.get('needInstagram') === '1';

	const cleanedName = cleanDisplayNameForSearch(rawName);
	if (!cleanedName || cleanedName.length < 2 || cleanedName.length > 100) {
		return json(
			{
				configured: true,
				restaurantName: cleanedName,
				press: [],
				booking: null,
				instagram: null
			} satisfies DiningPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	if (isSkippedChainName(cleanedName)) {
		return json(
			{
				configured: true,
				skippedChain: true,
				restaurantName: cleanedName,
				press: [],
				booking: null,
				instagram: null
			} satisfies DiningPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	const folded = foldText(cleanedName);
	const modeSuffix = isFormer ? ':former' : '';
	const cacheKey = `${bbl || (borough || 'nyc').toLowerCase()}:${folded}${modeSuffix}`;
	const cached = pressCache.getWithStatus(cacheKey);
	const apiKey = getContextDevApiKey(platform);
	const openRouterKey = getOpenRouterKey(platform);
	const decisionModel = getDecisionModel(platform);
	const decisionRanker: PressDecisionRanker | undefined = openRouterKey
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
			pressCache.revalidate(cacheKey, async () => {
				const fresh = await lookupDiningPressLinks(
					{ name: cleanedName, borough, neighborhood, category, isFormer, needInstagram },
					{ apiKey, decisionRanker }
				);
				return fresh.configured ? fresh : null;
			});
		}
		return json(
			{ ...cached.data, cached: true } satisfies DiningPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	if (!apiKey) {
		return json(
			{
				configured: false,
				restaurantName: cleanedName,
				press: [],
				booking: null,
				instagram: null
			} satisfies DiningPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	// Never burn search credits on uncached bot/crawler hits
	if (!isLocalHost(url) && isBotRequest(request)) {
		return json(
			{
				configured: true,
				restaurantName: cleanedName,
				press: [],
				booking: null,
				instagram: null
			} satisfies DiningPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	// Sliding-window rate limit on cache misses (24 lookups per 10 min per IP)
	const ip = getClientIpSafe(getClientAddress, request);
	if (!isLocalHost(url) && checkAiRateLimit('dining-press', ip, 24, 10 * 60 * 1000)) {
		return json(
			{
				configured: true,
				restaurantName: cleanedName,
				press: [],
				booking: null,
				instagram: null
			} satisfies DiningPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	const inflightKey = `dining-press:${cacheKey}`;
	const existing = getInFlight<DiningPressLookupResult>(inflightKey);
	if (existing) {
		const res = await existing;
		return json(res, { headers: CACHE_HEADERS });
	}

	const promise = registerInFlight(
		inflightKey,
		(async () => {
			const res = await lookupDiningPressLinks(
				{ name: cleanedName, borough, neighborhood, category, isFormer, needInstagram },
				{ apiKey, decisionRanker }
			);
			if (res.configured) {
				pressCache.set(cacheKey, res);
			}
			return res;
		})()
	);

	const result = await promise;
	return json(result, { headers: CACHE_HEADERS });
};
