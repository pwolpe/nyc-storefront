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
import {
	findNearbyListingComps,
	getAllWindowSignsMap,
	getLivePersistedListingsMap,
	getMergedListingsLitePayload,
	getRemovedListingBbls,
	lookupBuildingListingHistory,
	lookupPrebakedListing,
	recordLiveListingHit,
	recordLiveListingRemoved
} from '$lib/server/listingsIndex';
import { callOpenRouter, getFastModel, getOpenRouterKey } from '$lib/server/openrouter';
import type { PrebakedListingSignal } from '$lib/types';

const listingCache = new PersistentCache<StorefrontListingLookupResult>(
	'context-storefront-listing-v9',
	1000 * 60 * 60 * 72, // 72h fresh per storefront
	2000
);

const PEEK_CACHE_HEADERS = {
	'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
};

function prescanToLookupResult(hit: PrebakedListingSignal): StorefrontListingLookupResult {
	const hasPreScrapedSpecs = Boolean(hit.specs);
	const fallbackPhotos =
		hit.photos && hit.photos.length > 0
			? hit.photos
			: hit.photoUrl
				? [{ url: hit.photoUrl, alt: hit.title || 'Listing photo' }]
				: [];
	const specs: StorefrontListingLookupResult['specs'] = hit.specs
		? (hit.specs as StorefrontListingLookupResult['specs'])
		: fallbackPhotos.length > 0
			? {
					listingStatus: 'for_lease',
					listingType: 'direct_lease',
					isGroundFloorRetail: true,
					summary: null,
					askingRent: hit.askingRent,
					rentPeriod: null,
					monthlyRentUsd: hit.monthlyRentUsd,
					annualPerSqftUsd: hit.annualPerSqftUsd,
					leaseType: null,
					leaseTerm: null,
					keyMoney: null,
					groundSqft: hit.sqft,
					basementSqft: null,
					totalSqft: hit.sqft,
					psfIsBlended: false,
					basementNotes: null,
					frontageFt: null,
					ceilingHeightFt: null,
					ventedForFood: hit.ventedForFood ?? null,
					useNotes: null,
					possession: null,
					floorLevel: 'Ground Floor',
					brokerage: hit.broker,
					brokerContact: null,
					brokerPhone: null,
					brokerEmail: null,
					listingDate: hit.publishedAt,
					daysOnMarket: null,
					highlights: [],
					infrastructureTags: [],
					spaces: [],
					photos: fallbackPhotos,
					flyerPdfUrl: null
				}
			: null;
	const primaryCandidate = {
		url: hit.url,
		title: hit.title,
		broker: hit.broker,
		askingRent: hit.askingRent,
		sqft: hit.sqft,
		monthlyRentUsd: hit.monthlyRentUsd,
		annualPerSqftUsd: hit.annualPerSqftUsd,
		snippet: hit.snippet,
		isPdf: hit.isPdf,
		isKnownBroker: Boolean(hit.broker),
		publishedAt: hit.publishedAt,
		costarId: hit.costarId,
		score: 80
	};
	const altCandidates = (hit.altUrls ?? []).map((alt) => ({
		url: alt.url,
		title: alt.broker || alt.url,
		broker: alt.broker,
		askingRent: alt.askingRent,
		sqft: null,
		monthlyRentUsd: null,
		annualPerSqftUsd: null,
		snippet: '',
		isPdf: Boolean(alt.isPdf),
		isKnownBroker: Boolean(alt.broker),
		publishedAt: null,
		costarId: null,
		score: 60
	}));
	return {
		configured: true,
		status: 'for_lease',
		address: hit.address,
		borough: hit.borough,
		bbl: hit.bbl,
		askingRent: hit.specs?.askingRent ?? hit.askingRent,
		monthlyRentUsd: hit.specs?.monthlyRentUsd ?? hit.monthlyRentUsd,
		annualPerSqftUsd: hit.specs?.annualPerSqftUsd ?? hit.annualPerSqftUsd,
		broker: hit.specs?.brokerage ?? hit.broker,
		url: hit.url,
		specs,
		candidates: [primaryCandidate, ...altCandidates],
		deepScraped: hasPreScrapedSpecs,
		fallbackSearched: false,
		scrapeSkippedReason: null,
		query: '',
		requestIds: [],
		creditsConsumed: 0,
		checkedAt: Date.parse(hit.discoveredAt) || Date.now()
	};
}

/**
 * Zero-credit passive peek: checks our persistent server cache and pre-scanned NYC listings index
 * for a BBL, plus returns nearest active retail rent comps in the same corridor.
 */
export const GET: RequestHandler = async ({ url }) => {
	// Single cached lite bundle for Pulse, Cluster & Block views (merges static lite + live SQLite + windowSigns + removedBbls)
	if (url.searchParams.get('lite') === '1') {
		return json(getMergedListingsLitePayload(), {
			headers: {
				'Cache-Control': 'public, max-age=120, s-maxage=300, stale-while-revalidate=3600'
			}
		});
	}

	// Lightweight overlay endpoint for /pulse?view=leases to merge live SQLite user discoveries, window signs & removals
	if (url.searchParams.get('live') === '1') {
		return json(
			{
				byBbl: getLivePersistedListingsMap(),
				windowSigns: getAllWindowSignsMap(),
				removedBbls: getRemovedListingBbls()
			},
			{ headers: { 'Cache-Control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=300' } }
		);
	}

	const rawBbl = (url.searchParams.get('bbl') || '').replace(/\D/g, '').slice(0, 10);
	const bbl = /^[1-5]\d{9}$/.test(rawBbl) ? rawBbl : '';
	const borough = (url.searchParams.get('borough') || '').trim();
	const address = (url.searchParams.get('address') || '').trim();
	const clusterId = (url.searchParams.get('clusterId') || '').trim() || null;
	const latRaw = Number(url.searchParams.get('lat'));
	const lngRaw = Number(url.searchParams.get('lng'));
	const lat = Number.isFinite(latRaw) && latRaw !== 0 ? latRaw : null;
	const lng = Number.isFinite(lngRaw) && lngRaw !== 0 ? lngRaw : null;

	if (!bbl && !address) {
		return json({
			found: false,
			listing: null,
			nearbyComps: [],
			corridorMedianPsf: null,
			corridorListingCount: 0,
			priceHistory: [],
			priceDropPct: null,
			pastListings: [],
			persistedWindowSign: null
		});
	}

	const baseKey = `${bbl || address.toLowerCase()}:${borough || ''}`;
	const fullCacheKey = `${baseKey}:full`;
	const searchCacheKey = `${baseKey}:search`;

	const prescanForCoords = bbl ? lookupPrebakedListing(bbl) : null;
	const compsInfo = findNearbyListingComps({
		bbl: bbl || address,
		clusterId: clusterId ?? prescanForCoords?.clusterId ?? null,
		lat: lat ?? prescanForCoords?.lat ?? null,
		lng: lng ?? prescanForCoords?.lng ?? null,
		limit: 3
	});
	const history = bbl
		? lookupBuildingListingHistory(bbl)
		: { priceHistory: [], priceDropPct: null, pastListings: [], windowSign: null };
	const historyFields = {
		priceHistory: history.priceHistory,
		priceDropPct: history.priceDropPct,
		pastListings: history.pastListings,
		persistedWindowSign: history.windowSign
			? {
					signageText: history.windowSign.signageText,
					captureDate: history.windowSign.captureDate,
					observedAt: history.windowSign.observedAt
				}
			: null
	};

	const cachedFull = listingCache.get(fullCacheKey);
	if (cachedFull) {
		return json(
			{
				found: true,
				source: 'cache',
				listing: {
					...cachedFull,
					source: 'cache',
					nearbyComps: compsInfo.comps,
					corridorMedianPsf: compsInfo.corridorMedianPsf,
					corridorListingCount: compsInfo.corridorListingCount,
					...historyFields
				},
				nearbyComps: compsInfo.comps,
				corridorMedianPsf: compsInfo.corridorMedianPsf,
				corridorListingCount: compsInfo.corridorListingCount,
				...historyFields
			},
			{ headers: PEEK_CACHE_HEADERS }
		);
	}

	const cachedSearch = listingCache.get(searchCacheKey);
	if (cachedSearch && cachedSearch.status === 'for_lease') {
		return json(
			{
				found: true,
				source: 'cache',
				listing: {
					...cachedSearch,
					source: 'cache',
					nearbyComps: compsInfo.comps,
					corridorMedianPsf: compsInfo.corridorMedianPsf,
					corridorListingCount: compsInfo.corridorListingCount,
					...historyFields
				},
				nearbyComps: compsInfo.comps,
				corridorMedianPsf: compsInfo.corridorMedianPsf,
				corridorListingCount: compsInfo.corridorListingCount,
				...historyFields
			},
			{ headers: PEEK_CACHE_HEADERS }
		);
	}

	if (bbl) {
		const prescan = lookupPrebakedListing(bbl);
		if (prescan) {
			return json(
				{
					found: true,
					source: 'prescan',
					listing: {
						...prescanToLookupResult(prescan),
						source: 'prescan',
						nearbyComps: compsInfo.comps,
						corridorMedianPsf: compsInfo.corridorMedianPsf,
						corridorListingCount: compsInfo.corridorListingCount,
						...historyFields
					},
					nearbyComps: compsInfo.comps,
					corridorMedianPsf: compsInfo.corridorMedianPsf,
					corridorListingCount: compsInfo.corridorListingCount,
					...historyFields
				},
				{ headers: PEEK_CACHE_HEADERS }
			);
		}
	}

	return json(
		{
			found: false,
			source: null,
			listing: null,
			nearbyComps: compsInfo.comps,
			corridorMedianPsf: compsInfo.corridorMedianPsf,
			corridorListingCount: compsInfo.corridorListingCount,
			...historyFields
		},
		{ headers: PEEK_CACHE_HEADERS }
	);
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
		vacantAddresses,
		managingAgent,
		ownerName,
		windowSignText,
		listingUrl,
		candidateUrls,
		deepScrape
	} = validated.value;
	const clusterId = typeof rawBody?.clusterId === 'string' ? rawBody.clusterId.trim() || null : null;
	const lat = typeof rawBody?.lat === 'number' && Number.isFinite(rawBody.lat) ? rawBody.lat : null;
	const lng = typeof rawBody?.lng === 'number' && Number.isFinite(rawBody.lng) ? rawBody.lng : null;
	const prescanForCoords = bbl ? lookupPrebakedListing(bbl) : null;
	const compsInfo = findNearbyListingComps({
		bbl: bbl || address,
		clusterId: clusterId ?? prescanForCoords?.clusterId ?? null,
		lat: lat ?? prescanForCoords?.lat ?? null,
		lng: lng ?? prescanForCoords?.lng ?? null,
		limit: 3
	});
	const baseKey = `${bbl || address.toLowerCase()}:${borough || ''}`;
	const fullCacheKey = `${baseKey}:full`;
	const searchCacheKey = `${baseKey}:search`;
	const deepCacheKey = `${baseKey}:deep:${listingUrl || ''}`;
	const cacheKey = deepScrape ? deepCacheKey : searchCacheKey;
	const bypassCache = rawBody?.refresh === true;

	const cachedHistory = bbl
		? lookupBuildingListingHistory(bbl)
		: { priceHistory: [], priceDropPct: null, pastListings: [], windowSign: null };
	const cachedHistoryFields = {
		priceHistory: cachedHistory.priceHistory,
		priceDropPct: cachedHistory.priceDropPct,
		pastListings: cachedHistory.pastListings,
		persistedWindowSign: cachedHistory.windowSign
			? {
					signageText: cachedHistory.windowSign.signageText,
					captureDate: cachedHistory.windowSign.captureDate,
					observedAt: cachedHistory.windowSign.observedAt
				}
			: null
	};

	if (!bypassCache) {
		// If a previous request already completed Stage 2 enrichment for this building,
		// return the full verified result immediately even on a Stage 1 request (<5ms).
		if (!deepScrape || !listingUrl) {
			const cachedFull = listingCache.get(fullCacheKey);
			if (cachedFull) {
				return json({
					...cachedFull,
					source: 'cache',
					nearbyComps: compsInfo.comps,
					corridorMedianPsf: compsInfo.corridorMedianPsf,
					corridorListingCount: compsInfo.corridorListingCount,
					...cachedHistoryFields,
					cached: true
				});
			}
		}
		const cached = listingCache.get(cacheKey);
		if (cached) {
			return json({
				...cached,
				source: 'cache',
				nearbyComps: compsInfo.comps,
				corridorMedianPsf: compsInfo.corridorMedianPsf,
				corridorListingCount: compsInfo.corridorListingCount,
				...cachedHistoryFields,
				cached: true
			});
		}
		// On Stage 1, if our pre-scan index already has a live listing for this BBL, serve it instantly (0 credits)
		if (!deepScrape && bbl) {
			const prescan = lookupPrebakedListing(bbl);
			if (prescan) {
				return json({
					...prescanToLookupResult(prescan),
					source: 'prescan',
					nearbyComps: compsInfo.comps,
					corridorMedianPsf: compsInfo.corridorMedianPsf,
					corridorListingCount: compsInfo.corridorListingCount,
					...cachedHistoryFields,
					cached: true
				});
			}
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
		const effectiveWindowSignText =
			windowSignText || cachedHistory.windowSign?.signageText || null;
		const rawResult = await dedupeInFlight(`ctx-listing:${cacheKey}`, () =>
			lookupVacantStorefrontListings(
				{
					address,
					borough,
					bbl,
					alternateAddresses,
					vacantAddresses,
					managingAgent,
					ownerName,
					windowSignText: effectiveWindowSignText,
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
			} else if (bbl) {
				const prescan = lookupPrebakedListing(bbl);
				if (prescan) {
					const preCands = prescanToLookupResult(prescan).candidates;
					const deadPrimary = listingUrl && result.url && listingUrl !== result.url ? listingUrl : null;
					result = {
						...result,
						candidates: preCands.filter((c) => !deadPrimary || c.url !== deadPrimary)
					};
				}
			}
		}

		listingCache.set(cacheKey, result);
		// Store final verified results (enriched listings or off-market verdicts) under fullCacheKey
		// so future visits resolve in a single instant cache hit.
		if (deepScrape || result.status === 'off_market') {
			listingCache.set(fullCacheKey, result);
		}
		// Feed live confirmed listings into SQLite + runtime overlay so they persist across deploys
		if (result.status === 'for_lease' && result.url && bbl) {
			recordLiveListingHit({
				bbl,
				address: result.address,
				borough: result.borough,
				clusterId,
				lat,
				lng,
				url: result.url,
				title: result.candidates[0]?.title || `${result.address} Retail Lease`,
				broker: result.broker,
				askingRent: result.askingRent,
				sqft: result.specs?.totalSqft ?? result.specs?.groundSqft ?? result.candidates[0]?.sqft ?? null,
				monthlyRentUsd: result.monthlyRentUsd,
				annualPerSqftUsd: result.annualPerSqftUsd,
				snippet: result.specs?.summary || result.candidates[0]?.snippet || '',
				isPdf: /\.pdf(?:$|\?)/i.test(result.url),
				publishedAt: result.specs?.listingDate ?? result.candidates[0]?.publishedAt ?? null,
				costarId: result.candidates[0]?.costarId ?? null,
				discoveredAt: new Date().toISOString(),
				photoUrl: result.specs?.photos?.[0]?.url ?? null,
				ventedForFood: result.specs?.ventedForFood ?? null,
				specs: result.specs ?? null
			});
		} else if (result.status === 'off_market' && bbl) {
			// If a previously listed space was live-verified as leased / off-market / 404,
			// immediately remove it from live Pulse overlays and archive it to "Previously Marketed".
			const existing = lookupPrebakedListing(bbl);
			if (existing || listingUrl) {
				recordLiveListingRemoved(bbl, existing);
			}
		}
		const postHistory = bbl
			? lookupBuildingListingHistory(bbl)
			: { priceHistory: [], priceDropPct: null, pastListings: [], windowSign: null };
		return json({
			...result,
			source: 'live',
			nearbyComps: compsInfo.comps,
			corridorMedianPsf: compsInfo.corridorMedianPsf,
			corridorListingCount: compsInfo.corridorListingCount,
			priceHistory: postHistory.priceHistory,
			priceDropPct: postHistory.priceDropPct,
			pastListings: postHistory.pastListings,
			persistedWindowSign: postHistory.windowSign
				? {
						signageText: postHistory.windowSign.signageText,
						captureDate: postHistory.windowSign.captureDate,
						observedAt: postHistory.windowSign.observedAt
					}
				: null,
			cached: false
		});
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
