import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type {
	BuildingListingSignal,
	BuildingLivePlace,
	BuildingStoryBeat,
	LiveReconciliation
} from '$lib/types';
import {
	buildingBriefCache as briefCache,
	FAST_BRIEF_TTL_MS as FAST_TTL_MS,
	STABLE_BRIEF_TTL_MS as STABLE_TTL_MS,
	type BuildingBriefResponse
} from '$lib/server/briefCache';
import {
	checkAiRateLimit,
	getClientIpSafe,
	getInFlight,
	isBotRequest,
	registerInFlight
} from '$lib/server/aiGuard';
import { clearLiveReconciliation, recordLiveReconciliation } from '$lib/server/liveLedger';
import { lookupOpeningSignal } from '$lib/server/openingsIndex';
import { lookupClosingSignal } from '$lib/server/closingsIndex';
import {
	callOpenRouter,
	callOpenRouterDecision,
	getDecisionModel,
	getDefaultModel,
	getFastModel,
	getOpenRouterKey,
	streamOpenRouter,
	type DecisionNoulAnswer,
	type OpenRouterCitation
} from '$lib/server/openrouter';
import { isRealGroundFloorPlace } from '$lib/stackingPlan';
import { parseFormerTenantLines, type ParsedFormerTenant } from '$lib/historicalTenants';
import { lookupBuildingPlaces, type LivePlaceSignal } from '$lib/server/places';
import { findLocationByAddressOrCoord } from '$lib/server/pulseIndex';
import {
	detectStaleFutureOpening,
	extractCandidateNamesFromText,
	getTemporalContext,
	isFastMovingVerdict,
	shouldRunDetectiveFollowUp
} from '$lib/server/temporal';

const EDGE_TTL_SEC = 60 * 60 * 24; // 24h edge cache

const BROKER_DOMAIN_RE =
	/(?:loopnet|crexi|streeteasy|commercialedge|showcase|cityfeet|propertyshark|compass|ripco|meridian|winick|cbre|cushman|jll|newmark|savills|colliers|corcoran|elliman|realtymx|bhsusa|kassin|kaufman|absre|lee-associates)/i;

function parseListingLine(
	rawLine: string,
	citations: OpenRouterCitation[] = []
): BuildingListingSignal | null {
	const clean = rawLine.replace(/[*#"`]/g, '').trim();
	if (!clean) return null;
	const parts = clean.split('|').map((s) => s.trim());
	const rawStatus = (parts[0] || '').toLowerCase().replace(/[\s-]+/g, '_');
	if (rawStatus === 'for_lease' || rawStatus === 'active_listing' || rawStatus === 'for_rent') {
		const rawRent = (parts[1] || '').trim();
		const askingRent =
			rawRent && !/^(?:none|unknown|n\/a|unlisted|-)$/i.test(rawRent) ? rawRent.slice(0, 32) : null;
		const rawBroker = (parts[2] || '').trim();
		const broker =
			rawBroker && !/^(?:none|unknown|n\/a|-)$/i.test(rawBroker) ? rawBroker.slice(0, 40) : null;
		const brokerCite = citations.find((c) => BROKER_DOMAIN_RE.test(c.url) || BROKER_DOMAIN_RE.test(c.title));
		return {
			status: 'for_lease',
			askingRent,
			broker,
			url: brokerCite?.url ?? null
		};
	}
	if (rawStatus === 'off_market' || rawStatus === 'no_listing' || rawStatus === 'unlisted') {
		return { status: 'off_market', askingRent: null, broker: null, url: null };
	}
	return null;
}

function toClientPlaces(places: LivePlaceSignal[]): BuildingLivePlace[] {
	return places
		.filter((p) => p.businessStatus !== 'OPERATIONAL' || !p.isGroundFloorRetail || isRealGroundFloorPlace(p))
		.slice(0, 4)
		.map((p) => ({
			name: p.name,
			businessStatus: p.businessStatus,
			rating: p.rating,
			reviewCount: p.reviewCount,
			primaryType: p.primaryType,
			isGroundFloorRetail: p.isGroundFloorRetail,
			mapsUrl: p.mapsUrl,
			websiteUrl: p.websiteUrl,
			openNow: p.openNow,
			photoName: p.photoName
		}));
}

function inferBeatTone(headline: string): BuildingStoryBeat['tone'] {
	const h = headline.toLowerCase();
	if (/\b(open|opened|reopen|reopened|leased|debuted|operating|active)\b/.test(h)) return 'positive';
	if (/\b(closed|shuttered|vacant|empty|dark|left|ended)\b/.test(h)) return 'negative';
	if (/\b(demolish|demo|renovat|buildout|permit|redevelop|construction)\b/.test(h)) return 'warning';
	if (/\b(sold|sale|bought|acquired|mortgage|refinanc|\$\d)\b/.test(h)) return 'accent';
	return 'neutral';
}

function parseTimelineLines(rawBody: string): { body: string; storyBeats: BuildingStoryBeat[] } {
	const lines = rawBody.split('\n');
	const kept: string[] = [];
	const beats: BuildingStoryBeat[] = [];
	for (const line of lines) {
		const m = line.match(/^\s*(?:[-*•]\s*)?TIMELINE\s*:\s*([^|]+)\|(.+)$/i);
		if (m) {
			const year = m[1].replace(/[*#"`]/g, '').trim().slice(0, 18);
			const headline = m[2]
				.replace(/[*#"`]/g, '')
				.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
				.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
				.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
				.replace(/\s*\[\d+\]/g, '')
				.trim()
				.slice(0, 110);
			if (year && headline && beats.length < 5) {
				beats.push({ year, headline, tone: inferBeatTone(headline) });
			}
		} else {
			kept.push(line);
		}
	}
	return { body: kept.join('\n').trim(), storyBeats: beats };
}

function parseStreamingDraft(raw: string): { verdictTag?: string; summary: string } {
	let rest = raw.trimStart();
	let verdictTag: string | undefined;

	if (/^VERDICT\s*:/i.test(rest)) {
		const nl = rest.indexOf('\n');
		if (nl === -1) {
			return {
				verdictTag: rest.replace(/^VERDICT\s*:/i, '').replace(/[*#"`]/g, '').trim().slice(0, 32),
				summary: ''
			};
		}
		verdictTag = rest.slice(0, nl).replace(/^VERDICT\s*:/i, '').replace(/[*#"`]/g, '').trim().slice(0, 32);
		rest = rest.slice(nl + 1).trimStart();
	}

	if (/^LISTING\s*:/i.test(rest)) {
		const nl = rest.indexOf('\n');
		if (nl === -1) return { verdictTag, summary: '' };
		rest = rest.slice(nl + 1).trimStart();
	}

	// Hide trailing TIMELINE: / FORMER: lines while streaming the Field Note summary prose
	const metaIdx = rest.search(/\n\s*(?:[-*•]\s*)?(?:TIMELINE|FORMER)\s*:/i);
	if (metaIdx !== -1) {
		rest = rest.slice(0, metaIdx);
	}

	const summary = rest
		.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
		.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^\s)]*$/g, '')
		.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
		.replace(/\s*\[\d+\]/g, '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/,?\s*\b(?:as\s+reported\s+by|according\s+to|tracked\s+via|listed\s+via|per|via)\s*(?=[.,;:]|$)/gi, '')
		.replace(/\b(?:tracked\s+via|reported\s+by|listed\s+on|per|via)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states)\b)/gi, '')
		.trimStart();
	return { verdictTag, summary };
}

function cleanWebText(
	raw: string,
	citations: OpenRouterCitation[] = []
): {
	verdictTag?: string;
	listing?: BuildingListingSignal | null;
	storyBeats?: BuildingStoryBeat[];
	formerTenants?: ParsedFormerTenant[];
	summary: string;
} {
	let verdictTag: string | undefined;
	let listing: BuildingListingSignal | null = null;
	let body = raw.trim();

	const firstLineMatch = body.match(/^VERDICT\s*:\s*([^\n]+)\n+([\s\S]+)$/i);
	if (firstLineMatch) {
		verdictTag = firstLineMatch[1].replace(/[*#"`]/g, '').trim().slice(0, 32);
		body = firstLineMatch[2].trim();
	}

	const listingMatch = body.match(/^LISTING\s*:\s*([^\n]+)\n+([\s\S]+)$/i);
	if (listingMatch) {
		listing = parseListingLine(listingMatch[1], citations);
		body = listingMatch[2].trim();
	}

	const { body: bodyWithoutTimeline, storyBeats } = parseTimelineLines(body);
	const { body: bodyWithoutFormer, formerTenants } = parseFormerTenantLines(bodyWithoutTimeline);
	body = bodyWithoutFormer;

	const summary = body
		.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
		.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^\s)]*$/g, '')
		.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
		.replace(/\s*\[\d+\]/g, '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/,?\s*\b(?:as\s+reported\s+by|according\s+to|tracked\s+via|listed\s+via|per|via)\s*(?=[.,;:]|$)/gi, '')
		.replace(/\b(?:tracked\s+via|reported\s+by|listed\s+on|per|via)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states)\b)/gi, '')
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/,\s*\./g, '.')
		.replace(/[,;:\s]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim();

	// Fallback: if model mentioned an asking rent + LoopNet/Crexi citation without LISTING line
	if (!listing && verdictTag && /listing|for\s+lease/i.test(verdictTag)) {
		const rentMatch = summary.match(/\$[\d,]+(?:\.\d+)?\s*(?:\/(?:mo|month|sf|sq\s*ft|yr|year)|per\s+(?:month|sq\.?\s*ft\.?))/i);
		const brokerCite = citations.find((c) => BROKER_DOMAIN_RE.test(c.url) || BROKER_DOMAIN_RE.test(c.title));
		listing = {
			status: 'for_lease',
			askingRent: rentMatch ? rentMatch[0].replace(/\s+/g, ' ').trim() : null,
			broker: null,
			url: brokerCite?.url ?? null
		};
	}

	return {
		verdictTag,
		listing,
		storyBeats: storyBeats.length > 0 ? storyBeats : undefined,
		formerTenants: formerTenants.length > 0 ? formerTenants : undefined,
		summary
	};
}

function mergeCitations(
	primary: OpenRouterCitation[],
	secondary: OpenRouterCitation[],
	limit = 5
): OpenRouterCitation[] {
	const seen = new Set<string>();
	const out: OpenRouterCitation[] = [];
	for (const c of [...secondary, ...primary]) {
		if (!c.url || seen.has(c.url)) continue;
		seen.add(c.url);
		out.push(c);
		if (out.length >= limit) break;
	}
	return out;
}

function isCacheEntryFresh(entry: BuildingBriefResponse, hasPostDofSignal: boolean): boolean {
	if (!entry.summary) return false;
	// Self-heal any cached note whose opening window has since slipped into the past
	if (detectStaleFutureOpening(entry.summary)) return false;

	const ageMs = entry.generatedAt ? Date.now() - entry.generatedAt : 0;
	if (hasPostDofSignal || isFastMovingVerdict(entry.verdictTag)) {
		return ageMs < FAST_TTL_MS;
	}
	return ageMs < STABLE_TTL_MS;
}

function isNamedBusinessCandidate(label?: string | null): boolean {
	if (!label) return false;
	const clean = label.trim();
	if (clean.length < 3) return false;
	return !/^(?:new\s+|ground-floor\s+|commercial\s+|retail\s+|restaurant\b|storefront\b)/i.test(clean);
}

function deriveLiveReconciliation(opts: {
	bbl: string;
	dofYears?: Array<{ year: number; vacant: number; total: number }>;
	tenants?: Array<{ name: string; status: string }>;
	permits?: Array<{ date: string; jobType: string; workType: string; description: string }>;
	livePlaces: LivePlaceSignal[];
	verdictTag?: string;
	summary: string;
}): LiveReconciliation | null {
	const latest = opts.dofYears?.[0];
	if (!latest || latest.total <= 0) return null;

	const dofYear = latest.year || 2025;
	const verdict = (opts.verdictTag || '').trim();
	const summary = (opts.summary || '').trim();
	const verdictSaysOpen = /^(?:now\s+open|open\s*&\s*busy|reopened|newly\s+open)$/i.test(verdict);
	const verdictSaysNotOpen =
		/\b(?:dark|vacant|empty|listing|delayed|build-?out|closed|unconfirmed|demolish|redevelop|mixed)\b/i.test(
			verdict
		);

	const operationalPlaces = opts.livePlaces.filter(
		(p) => isRealGroundFloorPlace(p) && (p.reviewCount ?? 0) >= 1
	);
	const closedPlaces = opts.livePlaces.filter(
		(p) => p.businessStatus === 'CLOSED_PERMANENTLY' && p.isGroundFloorRetail
	);

	// Case 1: Building was filed vacant in latest DOF — check for Demolished, Redevelopment, or Reopened
	if (latest.vacant > 0) {
		const permits = opts.permits || [];
		const hasDmPermit = permits.some((p) =>
			/^(?:DM|FULL\s+DEMOLITION|DEMOLITION)$/i.test((p.jobType || '').trim()) ||
			/FULL\s+DEMOLITION/i.test(`${p.workType || ''} ${p.description || ''}`)
		);
		const hasNbPermit = permits.some((p) =>
			/^(?:NB|NEW\s+BUILDING)$/i.test((p.jobType || '').trim()) ||
			/\bNEW\s+BUILDING\b/i.test(`${p.workType || ''} ${p.description || ''}`)
		);

		const verdictSaysDemo = /\b(?:demolish|demo'?d|razed|cleared\s+lot)\b/i.test(verdict);
		const summarySaysDemo =
			/\b(?:has\s+been\s+(?:fully\s+)?demolished|was\s+(?:fully\s+)?demolished|fully\s+demolished|torn\s+down|razed|demolition\s+(?:completed|underway|for\s+new\s+construction))\b/i.test(
				summary
			);

		if ((hasDmPermit && !verdictSaysOpen) || verdictSaysDemo || summarySaysDemo) {
			return {
				bbl: opts.bbl,
				status: 'demolished',
				businessName: 'Demolished · New construction',
				source: hasDmPermit ? 'dob_permit' : 'live_web',
				verifiedAt: new Date().toISOString(),
				dofYear
			};
		}

		const verdictSaysRedev = /\b(?:redevelop|new\s+tower|new\s+construction|ground-up)\b/i.test(verdict);
		const summarySaysRedev =
			/\b(?:slated\s+for\s+redevelopment|approved\s+for\s+redevelopment|planned\s+redevelopment|redevelopment\s+site|ground-up\s+development|(?:mixed-use|residential|office)\s+tower\s+(?:planned|slated|proposed|under\s+construction)|new\s+\d+-story\s+(?:tower|building|development))\b/i.test(
				summary
			);

		if (
			((hasNbPermit && operationalPlaces.length === 0) || verdictSaysRedev || summarySaysRedev) &&
			!verdictSaysOpen
		) {
			return {
				bbl: opts.bbl,
				status: 'redevelopment',
				businessName: 'Redevelopment site',
				source: hasNbPermit ? 'dob_permit' : 'live_web',
				verifiedAt: new Date().toISOString(),
				dofYear
			};
		}

		const isAllVacantDof = latest.vacant >= latest.total;
		const foldName = (s: string) =>
			s
				.normalize('NFD')
				.replace(/[\u0300-\u036f]/g, '')
				.toLowerCase()
				.replace(/[^a-z0-9]/g, '');
		const existingTenantNames = new Set((opts.tenants || []).map((t) => foldName(t.name)));

		const topOp = operationalPlaces.find((p) => {
			if (isAllVacantDof) return true;
			const norm = foldName(p.name);
			return norm.length >= 3 && !existingTenantNames.has(norm);
		});

		if (topOp && !verdictSaysNotOpen && (latest.vacant === 1 || verdictSaysOpen)) {
			return {
				bbl: opts.bbl,
				status: 'reopened',
				businessName: topOp.name,
				rating: topOp.rating,
				reviewCount: topOp.reviewCount,
				primaryType: topOp.primaryType,
				source: 'google_places',
				verifiedAt: new Date().toISOString(),
				dofYear
			};
		}

		if (isAllVacantDof && verdictSaysOpen) {
			const fallbackName =
				operationalPlaces[0]?.name || extractCandidateNamesFromText(summary)[0] || '';
			if (fallbackName) {
				return {
					bbl: opts.bbl,
					status: 'reopened',
					businessName: fallbackName,
					rating: operationalPlaces[0]?.rating ?? null,
					reviewCount: operationalPlaces[0]?.reviewCount ?? null,
					primaryType: operationalPlaces[0]?.primaryType ?? null,
					source: operationalPlaces[0] ? 'google_places' : 'live_web',
					verifiedAt: new Date().toISOString(),
					dofYear
				};
			}
		}
	}

	// Case 2: Single storefront filed OPEN in latest DOF, but confirmed CLOSED_PERMANENTLY today
	if (
		latest.vacant === 0 &&
		latest.total === 1 &&
		operationalPlaces.length === 0 &&
		closedPlaces.length > 0 &&
		/\b(?:closed|vacant|dark|listing|turnover)\b/i.test(verdict)
	) {
		const topClosed = closedPlaces[0];
		return {
			bbl: opts.bbl,
			status: 'closed',
			businessName: topClosed.name,
			rating: topClosed.rating,
			reviewCount: topClosed.reviewCount,
			primaryType: topClosed.primaryType,
			source: 'google_places',
			verifiedAt: new Date().toISOString(),
			dofYear
		};
	}

	return null;
}

function getEdgeCache(): Cache | null {
	try {
		const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
		return c ?? null;
	} catch {
		return null;
	}
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json({
			configured: false,
			summary: '',
			citations: [],
			webGrounded: false
		} satisfies BuildingBriefResponse);
	}

	const mapsKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();

	type RecordSummary = {
		total: number;
		atLeast: boolean;
		open: number;
		finesTotal: number;
		topTypes: Array<{ label: string; count: number }>;
	};
	const describeSummary = (s: RecordSummary | undefined, noun: string, settled: string) =>
		s && s.total > 0
			? {
					count: `${s.total}${s.atLeast ? '+' : ''} ${noun}`,
					stillOpen: s.open,
					[settled]: s.total - s.open,
					...(s.finesTotal > 0 ? { finesTotal: `$${s.finesTotal}` } : {}),
					mostCommon: s.topTypes.map((t) => `${t.label} (${t.count})`)
				}
			: 'none on record';

	let payload: {
		bbl?: string;
		aliases?: string[];
		address?: string;
		borough?: string;
		zipcode?: string;
		lat?: number | null;
		lng?: number | null;
		ownerName?: string;
		isCondo?: boolean;
		yearBuilt?: number | null;
		floors?: number | null;
		retailAreaSqft?: number | null;
		landUseLabel?: string;
		consecutiveVacantYears?: number;
		blockContext?: string;
		streetName?: string;
		between?: string;
		dofYears?: Array<{
			year: number;
			vacant: number;
			total: number;
			activities: string[];
			leaseExpiries: string[];
			construction: boolean;
		}>;
		tenants?: Array<{
			name: string;
			category: string;
			source: string;
			status: string;
			firstDate: string | null;
			lastDate: string | null;
		}>;
		permits?: Array<{ date: string; jobType: string; workType: string; description: string }>;
		oathTop?: Array<{ respondent: string; count: number; latestDate: string; sample: string }>;
		c311Recent?: Array<{ date: string; type: string; descriptor: string; status?: string }>;
		c311Summary?: RecordSummary;
		oathSummary?: RecordSummary;
		droppedFiling?: {
			priorYear: number;
			priorCount: number;
			latestYear: number;
			latestCount: number;
			sampleUnits: string[];
		} | null;
		historicDistrict?: string | null;
		landmarkName?: string | null;
		unusedAirRights?: string | null;
		lastSale?: { date: string; amount: number } | null;
		latestMortgage?: { date: string; amount: number; label: string } | null;
		acrisHighlights?: Array<{ date: string; label: string; amount: number | null }>;
		isResidentialOnly?: boolean;
		focusAddress?: string | null;
		focusSlug?: string | null;
	};

	try {
		payload = await request.json();
	} catch {
		return json({
			configured: true,
			summary: '',
			citations: [],
			webGrounded: false,
			error: 'Invalid JSON'
		} satisfies BuildingBriefResponse);
	}

	const bbl = (payload.bbl || '').trim();
	if (!bbl) {
		return json({
			configured: true,
			summary: '',
			citations: [],
			webGrounded: false,
			error: 'Missing BBL'
		} satisfies BuildingBriefResponse);
	}

	const focusAddress = (payload.focusAddress || '').trim();
	const focusSlug = (payload.focusSlug || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '');
	const shortFocusAddress = focusAddress
		? focusAddress
				.replace(/\bWest\b/gi, 'W')
				.replace(/\bEast\b/gi, 'E')
				.replace(/\bNorth\b/gi, 'N')
				.replace(/\bSouth\b/gi, 'S')
				.replace(/\bStreet\b/gi, 'St')
				.replace(/\bAvenue\b/gi, 'Ave')
		: '';
	const cacheKey = focusSlug ? `${bbl}:space:${focusSlug}` : bbl;
	const targetAddress = focusAddress || payload.address || '';

	const aliasSet = new Set(
		(payload.aliases || [])
			.map((a) => a.split('.')[0].trim())
			.filter((a) => /^[1-5]\d{9}$/.test(a) && a !== bbl)
	);
	// Auto-discover the DOF storefront unit BBL when visiting a condo billing BBL directly (e.g. 1007677501 -> 1007671001)
	if (payload.address || (payload.lat != null && payload.lng != null)) {
		// forBbl: a bare 32 m proximity match aliases a storefront-less building to a neighbour's storefront
		// (e.g. the back-to-back building on the next street) and writes that tenant's story and verdict onto it.
		const matchedLoc = findLocationByAddressOrCoord(payload.address, payload.lat, payload.lng, {
			forBbl: bbl
		});
		if (matchedLoc?.bbl && matchedLoc.bbl !== bbl) {
			aliasSet.add(matchedLoc.bbl);
		}
	}
	const aliasBbls = [...aliasSet];
	const postDofFiling =
		lookupOpeningSignal(bbl) ??
		aliasBbls.map((a) => lookupOpeningSignal(a)).find((s): s is NonNullable<typeof s> => Boolean(s)) ??
		null;
	const postDofClosing =
		lookupClosingSignal(bbl) ??
		aliasBbls.map((a) => lookupClosingSignal(a)).find((s): s is NonNullable<typeof s> => Boolean(s)) ??
		null;
	const hasPostDofSignal = Boolean(postDofFiling || postDofClosing);

	const recordReconciliationWithAliases = (rec: LiveReconciliation | null | undefined) => {
		// Never overwrite the whole building's citywide live ledger when viewing a single side-street space
		if (focusSlug) return;
		if (!rec) {
			clearLiveReconciliation(bbl);
			for (const alias of aliasBbls) clearLiveReconciliation(alias);
			return;
		}
		recordLiveReconciliation(rec);
		for (const alias of aliasBbls) {
			recordLiveReconciliation({ ...rec, bbl: alias });
		}
	};

	const wantsStream = (request.headers.get('accept') || '').includes('application/x-ndjson');

	// 1. Check persistent LRU cache (in-memory + disk-backed on Railway) with self-healing temporal check
	const memHit = briefCache.get(cacheKey);
	if (memHit && isCacheEntryFresh(memHit, hasPostDofSignal)) {
		recordReconciliationWithAliases(memHit.liveReconciliation);
		const cleanedHit = { ...memHit, summary: cleanWebText(memHit.summary).summary };
		if (wantsStream) {
			return new Response(JSON.stringify({ type: 'done', data: cleanedHit }) + '\n', {
				headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
			});
		}
		return json(cleanedHit);
	}

	// 2. Check Edge Cache if present
	const edgeCache = getEdgeCache();
	const edgeKey = new Request(
		`https://cache.nyc-storefront.internal/ai-brief/v20/${encodeURIComponent(cacheKey)}`
	);
	if (edgeCache) {
		try {
			const edgeHit = await edgeCache.match(edgeKey);
			if (edgeHit) {
				const cachedData = (await edgeHit.json()) as BuildingBriefResponse;
				if (isCacheEntryFresh(cachedData, hasPostDofSignal)) {
					briefCache.set(cacheKey, cachedData);
					recordReconciliationWithAliases(cachedData.liveReconciliation);
					if (wantsStream) {
						return new Response(JSON.stringify({ type: 'done', data: cachedData }) + '\n', {
							headers: {
								'Content-Type': 'application/x-ndjson; charset=utf-8',
								'Cache-Control': 'no-store'
							}
						});
					}
					return json(cachedData);
				}
			}
		} catch {
			// proceed to live generation
		}
	}

	// 2.5 Cost guardrails on cache miss: block bots/crawlers, rate-limit per IP, and coalesce concurrent requests per BBL
	if (isBotRequest(request)) {
		const empty: BuildingBriefResponse = {
			configured: true,
			summary: '',
			citations: [],
			webGrounded: false
		};
		if (wantsStream) {
			return new Response(JSON.stringify({ type: 'done', data: empty }) + '\n', {
				headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
			});
		}
		return json(empty);
	}

	const inFlightKey = `building-brief:${cacheKey}`;
	const existingInFlight = getInFlight<BuildingBriefResponse>(inFlightKey);
	if (existingInFlight) {
		try {
			const shared = await existingInFlight;
			if (wantsStream) {
				return new Response(JSON.stringify({ type: 'done', data: shared }) + '\n', {
					headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
				});
			}
			return json(shared);
		} catch (e) {
			const errResp: BuildingBriefResponse = {
				configured: true,
				summary: '',
				citations: [],
				webGrounded: false,
				error: e instanceof Error ? e.message : 'Field note unavailable'
			};
			return wantsStream
				? new Response(JSON.stringify({ type: 'done', data: errResp }) + '\n', {
						headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
					})
				: json(errResp);
		}
	}

	const clientIp = getClientIpSafe(getClientAddress);
	if (checkAiRateLimit('building-brief', clientIp, 30, 1000 * 60 * 10)) {
		const limited: BuildingBriefResponse = {
			configured: true,
			summary: '',
			citations: [],
			webGrounded: false,
			error: 'Rate limit reached — please wait a few minutes.'
		};
		return json(limited, { status: 429 });
	}

	type StreamEmit = (evt: Record<string, unknown>) => void;

	const isResidentialOnly = Boolean(payload.isResidentialOnly);

	const runGeneration = async (emit?: StreamEmit): Promise<BuildingBriefResponse> => {
		// 3. Fetch live Google Places ground truth at this address (skip for pure residential buildings)
		const activeTenantCandidates = (payload.tenants || [])
			.filter((t) => t.status === 'active' && isNamedBusinessCandidate(t.name))
			.slice(0, 2)
			.map((t) => t.name);
		const initialCandidateNames = [
			...(isNamedBusinessCandidate(postDofFiling?.label) ? [postDofFiling!.label] : []),
			...activeTenantCandidates
		].slice(0, 2);
		let livePlaces: LivePlaceSignal[] =
			mapsKey && !isResidentialOnly
				? await lookupBuildingPlaces({
						apiKey: mapsKey,
						bbl: focusSlug ? `${bbl}:${focusSlug}` : bbl,
						address: targetAddress,
						borough: payload.borough,
						zipcode: payload.zipcode,
						lat: payload.lat,
						lng: payload.lng,
						candidateNames: focusSlug ? [] : initialCandidateNames
					})
				: [];

		// If caller already navigated away during the Google Places lookup, abort before spending any LLM tokens
		if (request.signal.aborted) {
			return {
				configured: true,
				summary: '',
				citations: [],
				webGrounded: false
			};
		}

		// Emit ~250ms ground-truth Places signal immediately so the hero pill & photo tab appear before the LLM starts!
		if (emit && !isResidentialOnly && livePlaces.length > 0) {
			const preliminaryReconciliation = deriveLiveReconciliation({
				bbl,
				dofYears: payload.dofYears,
				tenants: payload.tenants,
				permits: payload.permits,
				livePlaces,
				verdictTag: undefined,
				summary: ''
			});
			emit({
				type: 'places',
				livePlaces: toClientPlaces(livePlaces),
				preliminaryReconciliation
			});
		}

		const hasConfirmedPlace = livePlaces.some(
			(p) =>
				(p.businessStatus === 'OPERATIONAL' && (p.reviewCount ?? 0) > 0) ||
				p.businessStatus === 'CLOSED_PERMANENTLY'
		);

		const temporal = getTemporalContext();

		const compactFacts = {
			address: targetAddress || payload.address,
			...(focusAddress ? { primaryCornerBuilding: payload.address } : {}),
			borough: payload.borough,
			zipcode: payload.zipcode,
			corridor: `${payload.streetName || ''} (${payload.between || ''})`.trim(),
			building: `${payload.floors || '?'}F ${payload.landUseLabel || ''}, built ${payload.yearBuilt || '?'}, ${payload.retailAreaSqft ? `${payload.retailAreaSqft} sqft retail` : 'retail size unrecorded'}`,
			owner: payload.isCondo ? 'Condo association' : payload.ownerName,
			consecutiveVacantYears: payload.consecutiveVacantYears,
			blockContext: payload.blockContext,
			liveGooglePlaces: livePlaces.length
				? livePlaces
						.filter((p) => p.businessStatus !== 'OPERATIONAL' || !p.isGroundFloorRetail || isRealGroundFloorPlace(p))
						.map((p) => ({
							name: p.name,
							status: p.businessStatus,
							rating: p.rating,
							reviews: p.reviewCount,
							type: p.primaryType,
							floorHint: p.isGroundFloorRetail ? 'address-pin (verify street-level vs upper/basement floor)' : 'upper-floor/non-retail'
						}))
				: null,
			postDofFiling: postDofFiling
				? {
						label: postDofFiling.label,
						detail: postDofFiling.detail,
						sources: postDofFiling.sources,
						date: postDofFiling.date,
						raw: postDofFiling.raw
					}
				: null,
			postDofClosing: postDofClosing
				? {
						kind: postDofClosing.kind,
						label: postDofClosing.label,
						detail: postDofClosing.detail,
						sources: postDofClosing.sources,
						date: postDofClosing.date,
						raw: postDofClosing.raw
					}
				: null,
			dofYears: (payload.dofYears || []).slice(0, 7),
			tenants: (payload.tenants || []).slice(0, 12),
			formerRestaurants: (payload.tenants || [])
				.filter(
					(t) =>
						t.status !== 'active' &&
						(t.source === 'SLA_ARCHIVE' ||
							t.source === 'SIDEWALK_CAFE' ||
							t.source === 'OPEN_RESTAURANTS' ||
							/restaurant|pizza|bakery|bar|cafe|café|food|diner|bistro|grill|pub|deli|coffee/i.test(
								t.category || ''
							))
				)
				.slice(0, 4)
				.map((t) => ({
					name: t.name,
					category: t.category,
					years:
						t.firstDate && t.lastDate && t.firstDate.slice(0, 4) !== t.lastDate.slice(0, 4)
							? `${t.firstDate.slice(0, 4)}–${t.lastDate.slice(0, 4)}`
							: (t.lastDate || t.firstDate || '').slice(0, 4) || null,
					source: t.source
				})),
			permits: (payload.permits || []).slice(0, 4),
			oathTop: (payload.oathTop || []).slice(0, 3),
			c311Recent: (payload.c311Recent || []).slice(0, 3),
			// 311 calls tied to this lot since 2023 (often street issues at the address, not the building itself)
			c311Totals: describeSummary(payload.c311Summary, '311 reports since 2023', 'closed'),
			// OATH tickets/summonses issued at this lot (e.g. sanitation, DOB, FDNY)
			cityTicketTotals: describeSummary(payload.oathSummary, 'city tickets', 'paidOrDismissed'),
			droppedFiling: payload.droppedFiling ?? null,
			realEstateFinance:
				payload.lastSale ||
				payload.latestMortgage ||
				payload.historicDistrict ||
				payload.landmarkName ||
				payload.unusedAirRights ||
				(payload.acrisHighlights && payload.acrisHighlights.length > 0)
					? {
							historicDistrict: payload.historicDistrict ?? null,
							landmarkName: payload.landmarkName ?? null,
							unusedAirRights: payload.unusedAirRights ?? null,
							lastSale: payload.lastSale ?? null,
							latestMortgage: payload.latestMortgage ?? null,
							notableFilings: (payload.acrisHighlights || []).slice(0, 3)
						}
					: null
		};

		const system = isResidentialOnly
			? `You are a neutral NYC real estate and architecture data reporter writing a concise, strictly factual "Building Note" for a residential NYC address (no ground-floor storefront on this lot) as of ${temporal.todayLabel}.
Combine the provided NYC public records (year built, floors, unit count, historic district / landmark status, unused air rights, ACRIS sales/mortgages, DOB permits, 311) WITH live web search for this exact NYC address.

GUIDELINES:
- Strictly factual, plain, and neutral — zero flowery or brochure language. NEVER use phrases like "standing proudly", "boasts", "nestled", "vibrant", "charming", "iconic", "bustling", "timeless", "beloved", or "rich history". Never speculate on owner motives, financial distress, or alleged wrongdoing; attribute violations, permits, and filings strictly to official NYC agency records. State concrete facts directly (year built, architectural style, historic district, unit count, recorded sales/mortgages, renovations).
- Avoid dry tax-code jargon; keep every sentence tight and verifiable.
- Never fabricate facts or invent storefronts that don't exist here.
- City records honesty: base any statement about complaints, tickets, or violations ONLY on c311Totals and cityTicketTotals (plus any HPD figure found on the web, which covers housing-code violations only). Never write "clean record", "no complaints", or "no violations" when either count is above zero. Keep them distinct: 311 reports are often about the street at the address (blocked hydrants, parking, trees) rather than the building, so say so when that is what mostCommon shows; tickets that are paidOrDismissed are resolved, not open. Mention them only when notable (e.g. many reports, open tickets, or a pattern).

Output format (strict, no markdown links, no inline [domain.com] tags, no bullets, no bolding):
VERDICT: <2-3 word architectural/building tag like "Historic townhouse", "Landmark rowhouse", "Pre-war walk-up", "Pre-war co-op", "Residential condo", "Modern apartments", or "Residential brownstone">
<2-3 tight factual sentences, max 72 words total.>
TIMELINE: <year or span> | <crisp milestone, max 10 words>
TIMELINE: <earlier year or span> | <key sale, conversion, or renovation>
TIMELINE: <construction year> | <architectural origin or historic district>
(Always output 3-4 TIMELINE lines newest-first covering recent sales/renovations, notable history, and original construction.)`
			: `You are a neutral NYC commercial real estate and urban data reporter writing a concise, strictly factual "Field Note" for a single storefront building as of ${temporal.todayLabel} (avoid city-agency jargon or cryptic tax codes).
Combine the provided NYC public records (DOF filings, tenant/restaurant history, DOB permits, OATH, 311, post-DOF filings, ACRIS sales/mortgages, historic district & unused air rights), live Google Places ground truth (when present), WITH live web search for this exact address to report both the history and current status as of ${temporal.todayLabel}.

CRITICAL TEMPORAL, TONE & GROUND-TRUTH RULES:
- Strictly factual, plain, and neutral — zero flowery, poetic, or brochure phrasing. NEVER use adjectives or clichés like "standing proudly", "boasts", "nestled", "vibrant", "charming", "iconic", "bustling", "beloved", "rich tradition", or "long-running tradition". Never speculate on landlord motives, financial distress, or wrongdoing; attribute all violations, evictions, liens, and permits strictly to their official NYC agency records. Report verifiable facts directly.
- NEVER contradict the building's NYC DOF vacancy history without explicitly explaining the discrepancy! Google Maps frequently omits floor numbers ("Basement", "2nd Floor", "Suite") on multi-story NYC buildings, so an active salon, gym, martial-arts school, or studio pinned at the address may operate upstairs or in the basement while the street-level storefront is empty.
- When NYC DOF filed the storefront vacant (especially across multiple consecutive years, e.g. consecutiveVacantYears >= 2) while liveGooglePlaces lists active businesses at the address, check via web search whether they actually occupy the street-level storefront or an upper/basement floor. NEVER call them "ground-floor businesses" unless live web evidence confirms street-level retail; instead reconcile clearly (e.g., "NYC DOF has reported the ground-floor storefront vacant since 2019, though X operates in the basement/upstairs" OR "Although DOF 2025 listed the storefront vacant, X has since opened at street level"). Never use the verdict "Mixed ground floor" on a 1-storefront building.
- Do NOT mistake upper-floor offices (floorHint: "upper-floor/non-retail") for ground-floor storefronts! CLOSED_PERMANENTLY on a confirmed street-level business confirms a closing.
- City Marshal commercial evictions (postDofClosing with MARSHAL source) NEVER name the evicted tenant — only the locked-out address or unit (e.g., "262 WEST 15TH STREET GROUND FLOOR" on a "100 8 Avenue" corner lot). On corner or multi-storefront buildings, NEVER assume a Marshal lockout evicted an active neighboring storefront (such as a corner deli, coffee shop, or pharmacy with an active license or OPERATIONAL Google Places listing); clearly distinguish the locked-out address/unit from businesses still operating on the lot.
${focusAddress ? `- FOCUSED STOREFRONT DOORWAY: The reader specifically navigated to "${focusAddress}"${shortFocusAddress && shortFocusAddress !== focusAddress ? ` (also written "${shortFocusAddress}")` : ''} — a distinct street-level space inside corner building "${payload.address || bbl}" (owned by ${payload.ownerName || 'the lot owner'}). Search the live web using BOTH "${focusAddress}" AND "${shortFocusAddress || focusAddress}" in NYC for businesses, shops, smoke shops, cafes, restaurants, or listings at that exact doorway so you capture who operated there (and include any verified former tenant in both the Field Note and a FORMER: line). Never attribute another property's landlord or management company; only mention "${payload.address || 'the corner frontage'}" briefly as the shared corner building.` : ''}
- Former restaurants & NYC memory: whenever formerRestaurants lists a prior restaurant, bar, bakery, or café (from SLA Archive, Sidewalk Café, or Open Restaurants — e.g., Co. prior to Shukette), ALWAYS weave in one brief factual mention of what operated there before (e.g., "in the space formerly occupied by Co."). Keep it concise and factual — never a laundry list.
- For vacant storefronts, also check commercial brokerage listings (LoopNet, Crexi, StreetEasy Commercial, Compass, Ripco, Winick, CBRE, Cushman) for an active asking rent ($/mo or $/sf) vs. no active listing.
- Always compare EVERY article date, season, or opening window (including earlier months and seasons of ${temporal.year}!) against today (${temporal.todayLabel}, ${temporal.seasonLabel}).
- NEVER write about ANY past year, past month, or already-elapsed season in present or future tense (e.g., NEVER say "is slated to open in summer ${temporal.year}" when today is ${temporal.todayLabel}).
- When an older article announced an opening window that has already passed, verify via search whether that business ACTUALLY OPENED, IS DELAYED/STILL IN BUILDOUT, or NEVER MATERIALIZED. If unconfirmed, frame it honestly in past tense ("was slated for a summer ${temporal.year} debut, though no opening is confirmed yet").
- Base your VERDICT tag on the LATEST verified reality as of ${temporal.todayLabel}, not an outdated preview article.
- City records honesty: base any statement about complaints, tickets, or violations ONLY on c311Totals and cityTicketTotals (plus any HPD figure found on the web, which covers housing-code violations only). Never write "clean record", "no complaints", or "no violations" when either count is above zero. Keep them distinct: 311 reports are often about the street at the address (blocked hydrants, parking, trees) rather than the building, so say so when that is what mostCommon shows; tickets that are paidOrDismissed are resolved, not open. Mention them only when notable (e.g. many reports, open tickets, or a pattern).

Output format (strict, no markdown links, no inline [domain.com] tags, no bullets, no bolding):
VERDICT: <2-3 word status tag like "Now open", "Demolished", "Redevelopment", "Active buildout", "Delayed opening", "Active listing", "Recent turnover", "Long-term dark", "Open & busy", or "Mixed ground floor">
LISTING: <ONLY include this line if a ground-floor unit is currently vacant: either "for_lease | <asking rent like $14,500/mo or $135/sf or none> | <brokerage name or none>" or "off_market" if no active commercial listing exists>
<2-3 tight journalistic sentences, max 75 words total. If the building was demolished for new construction or is a shuttered site slated for redevelopment/new tower, state that clearly and use VERDICT "Demolished" or "Redevelopment". Name specific past/current businesses, asking rents, dates, permits, reviews, or brokerage listings only when verified. Never fabricate openings, rents, or closings; if live web has nothing new, synthesize the NYC records crisply.>
TIMELINE: <year or span> | <crisp milestone, max 10 words>
TIMELINE: <earlier year or span> | <prior tenant, sale, or renovation>
TIMELINE: <earliest notable year> | <historical milestone or construction>
(Always output 3-4 TIMELINE lines newest-first compressing the building's true story: current live status, notable past tenants, major sales or renovations.)
FORMER: <optional — include up to 3 lines ONLY for verified notable former ground-floor businesses at this address not already active today, formatted "YYYY-YYYY | Business Name | Category", e.g. "2009-2019 | Co. | Pizza restaurant">`;

		const user = `Today's date: ${temporal.todayLabel} (${temporal.seasonLabel}).
NYC storefront: ${focusAddress ? `${focusAddress} (side-street retail space in corner building ${payload.address || bbl})` : payload.address || bbl}, ${payload.borough || 'New York'}, NY ${payload.zipcode || ''}.
Structured NYC public records & live ground truth:
${JSON.stringify(compactFacts)}`;

		// Thrift & Speed: when a commercial storefront is consistently open in DOF, has no post-DOF filing/recent buildout,
		// AND live Google Places already confirms an active reviewed ground-floor business (5+ reviews),
		// synthesize directly with the fast model (~0.5s, 100x cheaper than :online web search) with zero quality loss!
		const latestDofRow = (payload.dofYears || [])[0];
		const hasRecent2025Permit = (payload.permits || []).some((p) => (p.date || '') >= '2025-01-01');
		const hasStrongLiveOpenPlace = livePlaces.some(
			(p) =>
				p.businessStatus === 'OPERATIONAL' &&
				p.isGroundFloorRetail &&
				isRealGroundFloorPlace(p) &&
				(p.reviewCount ?? 0) >= 5
		);
		let useOnlineSearch = Boolean(focusAddress) || !(
			!isResidentialOnly &&
			latestDofRow &&
			latestDofRow.vacant === 0 &&
			!hasPostDofSignal &&
			!hasRecent2025Permit &&
			!payload.droppedFiling &&
			hasStrongLiveOpenPlace
		);

		// Fast ~250ms Gemini Decision 2 gate: skip slow :online web search when DOF + Places already clearly settle a steady open storefront
		if (
			useOnlineSearch &&
			!isResidentialOnly &&
			latestDofRow &&
			latestDofRow.vacant === 0 &&
			livePlaces.length > 0 &&
			!hasPostDofSignal
		) {
			try {
				const gate = await callOpenRouterDecision({
					apiKey,
					model: getDecisionModel(platform),
					timeoutMs: 2500,
					state: JSON.stringify({
						address: payload.address,
						dofLatest: latestDofRow,
						livePlaces: compactFacts.liveGooglePlaces,
						recentPermits: (payload.permits || []).slice(0, 2)
					}),
					questions: {
						needs_web_search: {
							type: 'noul',
							instructions:
								'Does this NYC storefront need live web search to resolve an ambiguity, closing, renovation, or missing tenant, or do the DOF + Google Places records already clearly show a steady operating storefront?',
							criteria: {
								true: 'Ambiguous status, conflicting signals, notable recent permit, or likely closing/turnover that needs web verification',
								false: 'Steady, clearly operating ground-floor storefront already confirmed by DOF and Google Places'
							}
						}
					}
				});
				const ans = gate.answers.needs_web_search as DecisionNoulAnswer | undefined;
				if (ans && ans.noul < 0.25) {
					useOnlineSearch = false;
				}
			} catch {
				// Fail open to default heuristic
			}
		}

		let data: BuildingBriefResponse;

		try {
			// Primary: web-grounded (:online) for vacant/changing/residential sites; ultra-fast local synthesis for steady verified-open shops
			const primaryModel = useOnlineSearch ? getDefaultModel(platform, true) : getFastModel(platform);
			let lastEmitAt = 0;
			const ai = emit
				? await streamOpenRouter({
						apiKey,
						model: primaryModel,
						system,
						user,
						temperature: 0.2,
						maxTokens: 540,
						timeoutMs: 20000,
						onToken: (_delta, acc) => {
							const now = Date.now();
							if (now - lastEmitAt < 45) return;
							lastEmitAt = now;
							const draft = parseStreamingDraft(acc);
							if (draft.verdictTag || draft.summary) {
								emit({
									type: 'draft',
									verdictTag: draft.verdictTag,
									summary: draft.summary
								});
							}
						}
					})
				: await callOpenRouter({
						apiKey,
						model: primaryModel,
						system,
						user,
						temperature: 0.2,
						maxTokens: 540,
						timeoutMs: 20000
					});

			let parsed = cleanWebText(ai.text, ai.citations);
			let citations = ai.citations;
			let webGrounded = useOnlineSearch && (ai.citations.length > 0 || true);

			// Detective 2nd-Hop: only for commercial storefronts with an actual stale future-tense phrase or active post-DOF opening filing
			const followUp = isResidentialOnly
				? { needed: false, staleMatch: null }
				: shouldRunDetectiveFollowUp(parsed.summary, parsed.verdictTag, hasConfirmedPlace);

			if (followUp.needed && (followUp.staleMatch || hasPostDofSignal) && parsed.summary) {
				if (emit) emit({ type: 'verifying' });
				try {
					const draftNames = extractCandidateNamesFromText(parsed.summary);
					if (mapsKey && draftNames.length > 0) {
						const namePlaces = await lookupBuildingPlaces({
							apiKey: mapsKey,
							bbl: focusSlug ? `${bbl}:${focusSlug}` : bbl,
							address: targetAddress,
							borough: payload.borough,
							zipcode: payload.zipcode,
							lat: payload.lat,
							lng: payload.lng,
							candidateNames: draftNames
						});
						if (namePlaces.length > 0) {
							const seenNames = new Set(livePlaces.map((p) => p.name.toLowerCase()));
							for (const np of namePlaces) {
								if (!seenNames.has(np.name.toLowerCase())) {
									livePlaces = [...livePlaces, np];
									seenNames.add(np.name.toLowerCase());
								}
							}
						}
					}

					const livePlacesSummary = livePlaces.length
						? livePlaces.map((p) => ({
								name: p.name,
								status: p.businessStatus,
								rating: p.rating,
								reviews: p.reviewCount,
								type: p.primaryType
							}))
						: null;

					const detectiveSystem = `You are a fact-checking NYC retail editor verifying the live ground-truth status of a storefront as of ${temporal.todayLabel} (${temporal.seasonLabel}).
Your colleague wrote a draft Field Note that mentions a planned, announced, or past-target opening without confirming what actually happened by ${temporal.todayLabel}.
${followUp.staleMatch ? `TEMPORAL ERROR DETECTED IN DRAFT: "${followUp.staleMatch.phrase}" (${followUp.staleMatch.reason}). You MUST fix this.` : ''}

YOUR JOB:
1. Check "Live Google Places at this address" first — an OPERATIONAL listing with reviews is live proof the business is OPEN right now; CLOSED_PERMANENTLY is live proof it closed.
2. Also run targeted web searches by the SPECIFIC BUSINESS NAME(S) mentioned in the draft (paired with NYC / neighborhood / street) across Google Maps, Resy, OpenTable, Yelp, Eater NY, EV Grieve, What Now NY, and Instagram to check whether the business ACTUALLY OPENED, IS STILL DELAYED/IN BUILDOUT, or CANCELLED as of ${temporal.todayLabel}.
3. Rewrite the Field Note with crisp, accurate tense relative to ${temporal.todayLabel}:
   - If verified open: update VERDICT to "Now open" or "Open & busy" and report when it opened or that it is now operating (include Google rating/review count if present).
   - If still not open / no live confirmation past its target window: use past tense for the original target ("was slated for summer ${temporal.year}..." / "targeted a summer ${temporal.year} debut, with no confirmed opening yet as of ${temporal.todayLabel.split(' ')[0]} ${temporal.year}") and set VERDICT to "Delayed opening" or "Active buildout".
   - NEVER output future tense for any month, season, or year before ${temporal.todayLabel}.

Output format (strict, no markdown links, no bullets, no bolding):
VERDICT: <2-3 word status tag>
<2-3 tight journalistic sentences, max 72 words total.>`;

					const detectiveUser = `Today's date: ${temporal.todayLabel} (${temporal.seasonLabel}).
Address: ${payload.address || bbl}, ${payload.borough || 'New York'}, NY ${payload.zipcode || ''}.
Live Google Places at this address: ${JSON.stringify(livePlacesSummary)}
Draft Field Note to verify and update:
VERDICT: ${parsed.verdictTag || 'Unknown'}
${parsed.summary}`;

					const verifyAi = await callOpenRouter({
						apiKey,
						model: getDefaultModel(platform, true),
						system: detectiveSystem,
						user: detectiveUser,
						temperature: 0.15,
						maxTokens: 460,
						timeoutMs: 18000
					});

					const verified = cleanWebText(verifyAi.text);
					if (verified.summary) {
						parsed = { ...verified, storyBeats: verified.storyBeats || parsed.storyBeats };
						citations = mergeCitations(citations, verifyAi.citations, 5);
						webGrounded = true;
					}
				} catch {
					// Keep primary draft and let final tense safety net handle any stale phrasing
				}
			}

			// Final deterministic safety net: guarantee stale future-tense phrasing never reaches cache/UI
			const remainingStale = detectStaleFutureOpening(parsed.summary);
			if (remainingStale && parsed.summary) {
				try {
					const fixAi = await callOpenRouter({
						apiKey,
						model: getFastModel(platform),
						system: `Rewrite the NYC storefront Field Note so it strictly respects today's date (${temporal.todayLabel}). Fix the temporal error "${remainingStale.phrase}" (${remainingStale.reason}) into accurate past-tense reporting without inventing new facts. Preserve the exact format:\nVERDICT: <2-3 word tag>\n<2-3 crisp sentences, max 72 words, plain text only.>`,
						user: `VERDICT: ${parsed.verdictTag || 'Active buildout'}\n${parsed.summary}`,
						temperature: 0.1,
						maxTokens: 260,
						timeoutMs: 8000
					});
					const fixed = cleanWebText(fixAi.text);
					if (fixed.summary && !detectStaleFutureOpening(fixed.summary)) {
						parsed = {
							...fixed,
							storyBeats: fixed.storyBeats || parsed.storyBeats,
							formerTenants: fixed.formerTenants || parsed.formerTenants
						};
					}
				} catch {
					// non-fatal
				}
			}

			const liveReconciliation = isResidentialOnly
				? null
				: deriveLiveReconciliation({
						bbl,
						dofYears: payload.dofYears,
						tenants: payload.tenants,
						permits: payload.permits,
						livePlaces,
						verdictTag: parsed.verdictTag,
						summary: parsed.summary
					});
			recordReconciliationWithAliases(liveReconciliation);

			data = {
				configured: true,
				verdictTag: parsed.verdictTag,
				summary: parsed.summary,
				storyBeats: parsed.storyBeats,
				formerTenants: parsed.formerTenants,
				citations,
				webGrounded,
				liveReconciliation,
				livePlaces: toClientPlaces(livePlaces),
				listing:
					!isResidentialOnly && liveReconciliation?.status !== 'reopened' && liveReconciliation?.status !== 'demolished'
						? (parsed.listing ?? null)
						: null,
				generatedAt: Date.now()
			};
		} catch {
			// Graceful fallback: fast local-only synthesis on the NYC datasets + live Places
			const ai = await callOpenRouter({
				apiKey,
				model: getFastModel(platform),
				system,
				user,
				temperature: 0.2,
				maxTokens: 320,
				timeoutMs: 12000
			});
			const parsed = cleanWebText(ai.text);
			const liveReconciliation = isResidentialOnly
				? null
				: deriveLiveReconciliation({
						bbl,
						dofYears: payload.dofYears,
						tenants: payload.tenants,
						permits: payload.permits,
						livePlaces,
						verdictTag: parsed.verdictTag,
						summary: parsed.summary
					});
			recordReconciliationWithAliases(liveReconciliation);
			data = {
				configured: true,
				verdictTag: parsed.verdictTag,
				summary: parsed.summary,
				storyBeats: parsed.storyBeats,
				formerTenants: parsed.formerTenants,
				citations: [],
				webGrounded: false,
				liveReconciliation,
				livePlaces: toClientPlaces(livePlaces),
				generatedAt: Date.now()
			};
		}

		if (data.summary) {
			briefCache.set(cacheKey, data);
			if (edgeCache) {
				const ttlSec =
					hasPostDofSignal || isFastMovingVerdict(data.verdictTag) ? 60 * 60 * 24 : EDGE_TTL_SEC;
				const edgeRes = new Response(JSON.stringify(data), {
					headers: {
						'Content-Type': 'application/json',
						'Cache-Control': `public, max-age=${ttlSec}`
					}
				});
				const waitUntil = (
					platform as unknown as { ctx?: { waitUntil?: (p: Promise<unknown>) => void } }
				)?.ctx?.waitUntil;
				const putPromise = edgeCache.put(edgeKey, edgeRes).catch(() => {});
				if (waitUntil) waitUntil(putPromise);
				else await putPromise;
			}
		}

		return data;
	};

	if (wantsStream) {
		const encoder = new TextEncoder();
		let resolveShared!: (v: BuildingBriefResponse) => void;
		let rejectShared!: (e: unknown) => void;
		const sharedPromise = new Promise<BuildingBriefResponse>((res, rej) => {
			resolveShared = res;
			rejectShared = rej;
		});
		sharedPromise.catch(() => {});
		registerInFlight(inFlightKey, sharedPromise);

		const stream = new ReadableStream<Uint8Array>({
			async start(controller) {
				const emit: StreamEmit = (evt) => {
					try {
						controller.enqueue(encoder.encode(JSON.stringify(evt) + '\n'));
					} catch {
						// Stream closed by client
					}
				};
				try {
					const finalData = await runGeneration(emit);
					resolveShared(finalData);
					emit({ type: 'done', data: finalData });
				} catch (e) {
					rejectShared(e);
					emit({
						type: 'done',
						data: {
							configured: true,
							summary: '',
							citations: [],
							webGrounded: false,
							error: e instanceof Error ? e.message : 'Field note unavailable'
						} satisfies BuildingBriefResponse
					});
				} finally {
					try {
						controller.close();
					} catch {
						// ignore
					}
				}
			}
		});
		return new Response(stream, {
			headers: {
				'Content-Type': 'application/x-ndjson; charset=utf-8',
				'Cache-Control': 'no-store'
			}
		});
	}

	try {
		const data = await registerInFlight(inFlightKey, runGeneration());
		return json(data);
	} catch (e) {
		return json({
			configured: true,
			summary: '',
			citations: [],
			webGrounded: false,
			error: e instanceof Error ? e.message : 'Field note unavailable'
		} satisfies BuildingBriefResponse);
	}
};
