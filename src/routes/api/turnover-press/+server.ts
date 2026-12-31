import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { TurnoverPressKind, TurnoverPressLookupResult } from '$lib/types';
import { PersistentCache } from '$lib/server/cache';
import {
	checkAiRateLimit,
	getClientIpSafe,
	getInFlight,
	isBotRequest,
	registerInFlight
} from '$lib/server/aiGuard';
import { cleanDisplayNameForSearch, foldText, type PressDecisionRanker } from '$lib/server/diningPress';
import { lookupTurnoverPressLinks } from '$lib/server/turnoverPress';
import { callOpenRouterDecision, getDecisionModel, getOpenRouterKey } from '$lib/server/openrouter';

// 14 days fresh, 45 days stale-while-revalidate on Railway volume (`CACHE_DIR/turnover-press-v1.json`)
const turnoverCache = new PersistentCache<TurnoverPressLookupResult>(
	'turnover-press-v1',
	1000 * 60 * 60 * 24 * 14,
	3000,
	1000 * 60 * 60 * 24 * 45
);

const CACHE_HEADERS = {
	'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
};

const VALID_KINDS = new Set<TurnoverPressKind>(['opening', 'closing', 'vacant']);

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
	const address = (url.searchParams.get('address') || '').trim();
	const rawKind = (url.searchParams.get('kind') || '').trim().toLowerCase() as TurnoverPressKind;
	const borough = (url.searchParams.get('borough') || '').trim() || null;
	const rawTenant = (url.searchParams.get('tenant') || '').trim();
	const tenantName = cleanDisplayNameForSearch(rawTenant) || null;
	const bbl = (url.searchParams.get('bbl') || '').replace(/\D/g, '').slice(0, 10) || null;

	const kind: TurnoverPressKind = VALID_KINDS.has(rawKind) ? rawKind : 'vacant';

	if (!address || address.length < 4 || address.length > 100) {
		return json(
			{
				configured: true,
				address,
				kind,
				press: []
			} satisfies TurnoverPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	const cacheKey = `${bbl || (borough || 'nyc').toLowerCase()}:${kind}:${foldText(address)}${tenantName ? `:${foldText(tenantName)}` : ''}`;
	const cached = turnoverCache.getWithStatus(cacheKey);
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
			turnoverCache.revalidate(cacheKey, async () => {
				const fresh = await lookupTurnoverPressLinks(
					{ address, kind, borough, tenantName },
					{ apiKey, decisionRanker }
				);
				return fresh.configured ? fresh : null;
			});
		}
		return json(
			{ ...cached.data, cached: true } satisfies TurnoverPressLookupResult,
			{ headers: CACHE_HEADERS }
		);
	}

	if (!apiKey) {
		return json(
			{
				configured: false,
				address,
				kind,
				press: []
			} satisfies TurnoverPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	if (!isLocalHost(url) && isBotRequest(request)) {
		return json(
			{
				configured: true,
				address,
				kind,
				press: []
			} satisfies TurnoverPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (!isLocalHost(url) && checkAiRateLimit('turnover-press', ip, 24, 10 * 60 * 1000)) {
		return json(
			{
				configured: true,
				address,
				kind,
				press: []
			} satisfies TurnoverPressLookupResult,
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}

	const inflightKey = `turnover-press:${cacheKey}`;
	const existing = getInFlight<TurnoverPressLookupResult>(inflightKey);
	if (existing) {
		const res = await existing;
		return json(res, { headers: CACHE_HEADERS });
	}

	const promise = registerInFlight(
		inflightKey,
		(async () => {
			const res = await lookupTurnoverPressLinks(
				{ address, kind, borough, tenantName },
				{ apiKey, decisionRanker }
			);
			if (res.configured) {
				turnoverCache.set(cacheKey, res);
			}
			return res;
		})()
	);

	const result = await promise;
	return json(result, { headers: CACHE_HEADERS });
};
