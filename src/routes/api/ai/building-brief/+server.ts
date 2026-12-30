import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type {
	BuildingDofYear,
	BuildingListingSignal,
	BuildingLivePlace,
	BuildingStoryBeat,
	BuildingTenantItem,
	LiveReconciliation,
	TenantResolutionResult
} from '$lib/types';
import {
	buildBriefCacheKey,
	buildBuildingSpaceLedger,
	normalizeFrontageAddress,
	resolveFocusedTenantScope
} from '$lib/buildingSpaces';
import { cleanStrayClosingParens, sortStoryBeatsNewestFirst } from '$lib/buildingTimeline';
import { isPlaceAddressOnLot } from '$lib/buildingViewModel';
import { sanitizeFactualProse } from '$lib/proseSanitizer';
import {
	buildingBriefCache as briefCache,
	FAST_BRIEF_TTL_MS as FAST_TTL_MS,
	lotTruthCache,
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
import {
	clearLiveReconciliation,
	getLiveReconciliation,
	recordLiveReconciliation
} from '$lib/server/liveLedger';
import { lookupOpeningSignal } from '$lib/server/openingsIndex';
import { lookupClosingSignal } from '$lib/server/closingsIndex';
import { lookupCannabisRaid } from '$lib/server/cannabisIndex';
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
import {
	areTenantsEquivalent,
	cleanPlaceDisplayName,
	effectiveTenantStatus,
	evaluateBriefWebSearchNeed,
	hasExplicitStorefrontType,
	isAwaitingInspectionDohmh,
	isPlaceVerifiedGroundFloor,
	lookupPlaceStorefrontVerdict,
	partitionBuildingTenants,
	selectPlacesCandidateNames,
	tenantNamesMatch
} from '$lib/tenantStatus';
import { resolveBuildingEntitiesWithDecision } from '$lib/server/tenantResolution';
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

function toClientPlaces(
	places: LivePlaceSignal[],
	resolution?: TenantResolutionResult | null
): BuildingLivePlace[] {
	return places
		.filter((p) => {
			if (p.businessStatus !== 'OPERATIONAL') return true;
			const verdict = lookupPlaceStorefrontVerdict(p, resolution);
			if (verdict !== null) return verdict;
			return !p.isGroundFloorRetail || isRealGroundFloorPlace(p);
		})
		.slice(0, 6)
		.map((p) => ({
			name: p.name,
			businessStatus: p.businessStatus,
			rating: p.rating,
			reviewCount: p.reviewCount,
			primaryType: p.primaryType,
			isGroundFloorRetail:
				lookupPlaceStorefrontVerdict(p, resolution) === true ? true : p.isGroundFloorRetail,
			mapsUrl: p.mapsUrl,
			websiteUrl: p.websiteUrl,
			openNow: p.openNow,
			photoName: p.photoName,
			photoCandidates: p.photoCandidates,
			formattedAddress: p.formattedAddress || null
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
			const headline = sanitizeFactualProse(
				m[2]
					.replace(/[*#"`]/g, '')
					.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
					.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
					.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
					.replace(/\s*\[\d+\]/g, '')
					.trim()
			).slice(0, 110);
			if (year && headline && beats.length < 5) {
				beats.push({ year, headline, tone: inferBeatTone(headline) });
			}
		} else {
			kept.push(line);
		}
	}
	return { body: kept.join('\n').trim(), storyBeats: sortStoryBeatsNewestFirst(beats) };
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

	const summary = sanitizeFactualProse(
		rest
			.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
			.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
			.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
			.replace(/\s*\[[^\]]+\]\(https?:\/\/[^\s)]*$/g, '')
			.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
			.replace(/\s*\[\d+\]/g, '')
			.replace(/\*\*([^*]+)\*\*/g, '$1')
			.replace(
				/,?\s*\b(?:as\s+(?:reported|detailed|listed|noted|shown|seen|confirmed|published|cited)\s+(?:by|on|in|via)|matching\s+records\s+(?:on|at|in|via)|according\s+to|tracked\s+via|listed\s+(?:via|on)|reported\s+(?:by|on)|detailed\s+(?:on|in)|found\s+on|shown\s+on|available\s+on|per|via)(?:\s+(?:and|or|&))*\s*(?=[.,;:]|$)/gi,
				''
			)
			.replace(/\b(?:tracked\s+via|reported\s+by|listed\s+on|detailed\s+on|per|via)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states)\b)/gi, '')
			.trimStart()
	);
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

	const summary = sanitizeFactualProse(
		body
			.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
			.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
			.replace(/\s*\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, (_, label: string) => {
				const cleanLabel = label.trim();
				// Strip bare domain/URL citation labels ("[yelp.com](...)") but preserve prose subjects ("[Somssi](...)")
				if (!cleanLabel || /^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(cleanLabel) || /^\d+$/.test(cleanLabel)) {
					return '';
				}
				return ` ${cleanLabel}`;
			})
			.replace(/\s*\[[^\]]+\]\(https?:\/\/[^\s)]*$/g, '')
			.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
			.replace(/\s*\[\d+\]/g, '')
			.replace(/\*\*([^*]+)\*\*/g, '$1')
			.replace(
				/,?\s*\b(?:as\s+(?:reported|detailed|listed|noted|shown|seen|confirmed|published|cited)\s+(?:by|on|in|via)|matching\s+records\s+(?:on|at|in|via)|according\s+to|tracked\s+via|listed\s+(?:via|on)|reported\s+(?:by|on)|detailed\s+(?:on|in)|found\s+on|shown\s+on|available\s+on|per|via)(?:\s+(?:and|or|&))*\s*(?=[.,;:]|$)/gi,
				''
			)
			.replace(/\b(?:tracked\s+via|reported\s+by|listed\s+on|detailed\s+on|per|via)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states)\b)/gi, '')
			.replace(/\s+([.,;:])/g, '$1')
			.replace(/,\s*\./g, '.')
			.replace(/[,;:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim()
	);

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

function deriveLiveReconciliation(opts: {
	bbl: string;
	dofYears?: Array<{ year: number; vacant: number; total: number }>;
	tenants?: Array<{ name: string; status: string }>;
	permits?: Array<{ date: string; jobType: string; workType: string; description: string }>;
	livePlaces: LivePlaceSignal[];
	tenantResolution?: TenantResolutionResult | null;
	verdictTag?: string;
	summary: string;
	hasPostDofClosing?: boolean;
}): LiveReconciliation | null {
	const latest = opts.dofYears?.[0];
	if ((!latest || latest.total <= 0) && !opts.hasPostDofClosing) return null;

	const dofYear = latest?.year || 2025;
	const verdict = (opts.verdictTag || '').trim();
	const summary = (opts.summary || '').trim();
	const verdictSaysOpen = /^(?:now\s+open|open\s*&\s*busy|reopened|newly\s+open)$/i.test(verdict);
	const verdictSaysNotOpen =
		/\b(?:dark|vacant|empty|listing|delayed|build-?out|closed|unconfirmed|demolish|redevelop|mixed)\b/i.test(
			verdict
		);

	const operationalPlaces = opts.livePlaces.filter(
		(p) =>
			isPlaceVerifiedGroundFloor(p, opts.tenantResolution, isRealGroundFloorPlace) &&
			(p.reviewCount ?? 0) >= 1
	);
	// Newly opened storefronts (e.g. a new florist replacing an evicted unit) may have 0/null Google reviews
	// yet still be confirmed by Decision 2 or an explicit ground-floor storefront type.
	const allVerifiedOperationalPlaces = opts.livePlaces.filter((p) =>
		isPlaceVerifiedGroundFloor(p, opts.tenantResolution, isRealGroundFloorPlace)
	);
	const closedPlaces = opts.livePlaces.filter(
		(p) => p.businessStatus === 'CLOSED_PERMANENTLY' && p.isGroundFloorRetail
	);

	// Case 1: Building was filed vacant in latest DOF — check for Demolished, Redevelopment, or Reopened
	if (latest && latest.total > 0 && latest.vacant > 0) {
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

	// Case 1.5: Post-DOF commercial eviction or closing recorded, but live web / Places confirms a new tenant is NOW OPEN
	if (opts.hasPostDofClosing && !verdictSaysNotOpen) {
		const existingTenants = opts.tenants || [];
		const matchesExisting = (candidate: string) =>
			existingTenants.some((t) => areTenantsEquivalent(t.name, candidate, opts.tenantResolution));
		const newOp =
			operationalPlaces.find((p) => p.name.trim().length >= 3 && !matchesExisting(p.name)) ||
			allVerifiedOperationalPlaces.find((p) => p.name.trim().length >= 3 && !matchesExisting(p.name));
		const summaryCandidate = extractCandidateNamesFromText(summary).find(
			(n) => n.trim().length >= 3 && !matchesExisting(n)
		);
		// Reconcile to reopened when EITHER the verdict explicitly says open OR a verified new
		// ground-floor business (not in pre-eviction city records) is already operational on Places.
		if (verdictSaysOpen || Boolean(newOp)) {
			const businessName =
				cleanPlaceDisplayName(newOp?.name || summaryCandidate || '') || 'Re-leased storefront';
			return {
				bbl: opts.bbl,
				status: 'reopened',
				businessName,
				rating: newOp?.rating ?? null,
				reviewCount: newOp?.reviewCount ?? null,
				primaryType: newOp?.primaryType ?? null,
				source: newOp ? 'google_places' : 'live_web',
				verifiedAt: new Date().toISOString(),
				dofYear
			};
		}
	}

	// Case 2: Single storefront filed OPEN in latest DOF, but confirmed CLOSED_PERMANENTLY today
	if (
		latest &&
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
			units?: Array<{ address: string; vacant: boolean; activity: string }>;
		}>;
		frontageAddresses?: string[];
		tenants?: Array<{
			name: string;
			category: string;
			source: string;
			status: string;
			firstDate: string | null;
			lastDate: string | null;
			address?: string | null;
			addresses?: string[];
			awaitingInspection?: boolean;
			healthGrade?: 'A' | 'B' | 'C' | 'Pending' | null;
			healthGradeDate?: string | null;
			relocatedTo?: { address?: string; distanceM?: number | null; kind?: string } | null;
		}>;
		permits?: Array<{
			date: string;
			expiredDate?: string | null;
			jobType: string;
			workType: string;
			workOnFloor?: string | null;
			status?: string;
			description: string;
			estimatedCost?: number | null;
			contractor?: string | null;
			architect?: string | null;
			ownerName?: string | null;
			permitAddress?: string | null;
			isPendingFiling?: boolean;
		}>;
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
		lastSale?: { date: string; amount: number; buyer?: string | null; seller?: string | null } | null;
		latestMortgage?: { date: string; amount: number; label: string; lender?: string | null } | null;
		acrisHighlights?: Array<{
			date: string;
			label: string;
			amount: number | null;
			partySummary?: string | null;
		}>;
		isResidentialOnly?: boolean;
		totalStorefrontUnits?: number;
		activeLeaseListing?: {
			status: string;
			askingRent?: string | null;
			monthlyRentUsd?: number | null;
			annualPerSqftUsd?: number | null;
			groundSqft?: number | null;
			totalSqft?: number | null;
			broker?: string | null;
			listingType?: string | null;
			address?: string | null;
		} | null;
		focusAddress?: string | null;
		focusSlug?: string | null;
		focusedTenant?: string | null;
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

	const bbl = String(payload.bbl || '').split('.')[0].replace(/\D/g, '').trim();
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json(
			{
				configured: true,
				summary: '',
				citations: [],
				webGrounded: false,
				error: 'Invalid BBL'
			} satisfies BuildingBriefResponse,
			{ status: 400 }
		);
	}

	const focusAddress = (payload.focusAddress || '').trim();
	const focusNorm = normalizeFrontageAddress(focusAddress || (payload.focusSlug || '').replace(/-/g, ' '));
	const focusSlug =
		focusNorm?.slug || (payload.focusSlug || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '');
	const shortFocusAddress =
		focusNorm?.display ||
		(focusAddress
			? focusAddress
					.replace(/\bWest\b/gi, 'W')
					.replace(/\bEast\b/gi, 'E')
					.replace(/\bNorth\b/gi, 'N')
					.replace(/\bSouth\b/gi, 'S')
					.replace(/\bStreet\b/gi, 'St')
					.replace(/\bAvenue\b/gi, 'Ave')
			: '');
	const targetAddress = focusNorm?.fullDisplay || focusAddress || payload.address || '';

	const aliasSet = new Set(
		(payload.aliases || [])
			.map((a) => a.split('.')[0].trim())
			.filter((a) => /^[1-5]\d{9}$/.test(a) && a !== bbl)
	);
	const serverVerifiedAliasSet = new Set<string>();
	// Auto-discover the DOF storefront unit BBL when visiting a condo billing BBL directly (e.g. 1007677501 -> 1007671001)
	if (payload.address || (payload.lat != null && payload.lng != null)) {
		// forBbl: a bare 32 m proximity match aliases a storefront-less building to a neighbour's storefront
		// (e.g. the back-to-back building on the next street) and writes that tenant's story and verdict onto it.
		const matchedLoc = findLocationByAddressOrCoord(payload.address, payload.lat, payload.lng, {
			forBbl: bbl
		});
		if (matchedLoc?.bbl && matchedLoc.bbl !== bbl) {
			aliasSet.add(matchedLoc.bbl);
			serverVerifiedAliasSet.add(matchedLoc.bbl);
		}
	}
	const aliasBbls = [...aliasSet];
	const serverVerifiedAliases = [...serverVerifiedAliasSet];
	const postDofFiling =
		lookupOpeningSignal(bbl) ??
		aliasBbls.map((a) => lookupOpeningSignal(a)).find((s): s is NonNullable<typeof s> => Boolean(s)) ??
		null;
	const postDofClosing =
		lookupClosingSignal(bbl) ??
		aliasBbls.map((a) => lookupClosingSignal(a)).find((s): s is NonNullable<typeof s> => Boolean(s)) ??
		null;
	const cannabisEnforcement =
		lookupCannabisRaid(bbl) ??
		aliasBbls.map((a) => lookupCannabisRaid(a)).find((c): c is NonNullable<typeof c> => Boolean(c)) ??
		null;
	const hasPostDofSignal = Boolean(postDofFiling || postDofClosing);

	// Partition tenants & DOF units by street doorway BEFORE cache lookup so shared-address
	// multi-bay tenant lenses (e.g. Somssi vs. Dante at 79 MacDougal St) get their own clean cache key.
	const normalizedPayloadTenants: BuildingTenantItem[] = (payload.tenants || []).map((t) => {
		const awaiting = isAwaitingInspectionDohmh(t);
		const effStatus = effectiveTenantStatus(t as Parameters<typeof effectiveTenantStatus>[0]);
		return {
			name: t.name,
			category: t.category,
			source: t.source as BuildingTenantItem['source'],
			status: effStatus,
			firstDate: t.firstDate,
			lastDate: t.lastDate,
			inspections: 0,
			...(t.address ? { address: t.address } : {}),
			...(t.addresses ? { addresses: t.addresses } : {}),
			...(t.healthGrade ? { healthGrade: t.healthGrade, healthGradeDate: t.healthGradeDate ?? null } : {}),
			...(awaiting ? { awaitingInspection: true } : {})
		};
	});
	const structuredDofForLedger: BuildingDofYear[] = (payload.dofYears || []).map((y) => ({
		year: y.year,
		total: y.total,
		vacant: y.vacant,
		occupied: Math.max(0, y.total - y.vacant),
		units: (y.units || []).map((u) => ({
			address: u.address,
			vacant: u.vacant,
			activity: u.activity,
			construction: y.construction,
			leaseExpiry: null
		}))
	}));
	const prePlacesLedger = buildBuildingSpaceLedger({
		primaryAddress: payload.address,
		dofHistory: structuredDofForLedger,
		activeTenants: normalizedPayloadTenants.filter((t) => t.status === 'active'),
		recentTenants: normalizedPayloadTenants.filter((t) => t.status === 'recent'),
		formerTenants: normalizedPayloadTenants.filter((t) => t.status === 'former'),
		closingSignal: postDofClosing,
		openingSignal: postDofFiling
	});
	const preFocusedSpace = focusSlug
		? prePlacesLedger.spaces.find(
				(s) =>
					s.frontage.slug === focusSlug ||
					(focusNorm && s.frontage.compactKey === focusNorm.compactKey)
			) ?? null
		: null;
	const preTenantScope = resolveFocusedTenantScope({
		focusedTenant: payload.focusedTenant,
		ledger: prePlacesLedger,
		focusedSpace: preFocusedSpace,
		latestDofTotal: payload.dofYears?.[0]?.total ?? 0
	});
	const activeTenantKey = preTenantScope.active ? preTenantScope.key : '';
	const cacheKey = buildBriefCacheKey(bbl, focusSlug, activeTenantKey);

	const isProtectedLedgerRecord = (targetBbl: string): boolean => {
		const existing = getLiveReconciliation(targetBbl);
		return existing?.source === 'user_photo' || existing?.source === 'admin';
	};

	const recordReconciliationWithAliases = (rec: LiveReconciliation | null | undefined) => {
		// Never overwrite the whole building's citywide live ledger when viewing a single space or tenant lens
		if (focusSlug || activeTenantKey) return;
		const targets = [bbl, ...serverVerifiedAliases];
		if (!rec) {
			for (const t of targets) {
				if (!isProtectedLedgerRecord(t)) clearLiveReconciliation(t);
			}
			return;
		}
		for (const t of targets) {
			if (!isProtectedLedgerRecord(t)) {
				recordLiveReconciliation(t === bbl ? rec : { ...rec, bbl: t });
			}
		}
	};

	const wantsStream = (request.headers.get('accept') || '').includes('application/x-ndjson');

	const applyCanonicalLotTruth = (entry: BuildingBriefResponse): BuildingBriefResponse => {
		const canonicalLot = lotTruthCache.get(bbl);
		const summary = cleanWebText(entry.summary).summary;
		const effectiveRec =
			entry.liveReconciliation ??
			(canonicalLot
				? deriveLiveReconciliation({
						bbl,
						dofYears: payload.dofYears,
						tenants: normalizedPayloadTenants,
						permits: payload.permits,
						livePlaces: canonicalLot.rawPlaces,
						tenantResolution: canonicalLot.tenantResolution,
						verdictTag: entry.verdictTag,
						summary,
						hasPostDofClosing: Boolean(postDofClosing)
					})
				: null);
		return {
			...entry,
			summary,
			...(effectiveRec !== entry.liveReconciliation ? { liveReconciliation: effectiveRec } : {}),
			...(canonicalLot
				? {
						livePlaces: canonicalLot.clientPlaces,
						tenantResolution: canonicalLot.tenantResolution
					}
				: {})
		};
	};

	// 1. Check persistent LRU cache (in-memory + disk-backed on Railway) with self-healing temporal check.
	//    Always overlay the canonical BBL-level lotTruth so every lens on the same building stays 100% consistent.
	const memHit = briefCache.get(cacheKey);
	if (memHit && isCacheEntryFresh(memHit, hasPostDofSignal)) {
		const cleanedHit = applyCanonicalLotTruth(memHit);
		recordReconciliationWithAliases(cleanedHit.liveReconciliation);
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
		`https://cache.nyc-storefront.internal/ai-brief/v31/${encodeURIComponent(cacheKey)}`
	);
	if (edgeCache) {
		try {
			const edgeHit = await edgeCache.match(edgeKey);
			if (edgeHit) {
				const cachedData = (await edgeHit.json()) as BuildingBriefResponse;
				if (isCacheEntryFresh(cachedData, hasPostDofSignal)) {
					const cleanedHit = applyCanonicalLotTruth(cachedData);
					briefCache.set(cacheKey, cleanedHit);
					recordReconciliationWithAliases(cleanedHit.liveReconciliation);
					if (wantsStream) {
						return new Response(JSON.stringify({ type: 'done', data: cleanedHit }) + '\n', {
							headers: {
								'Content-Type': 'application/x-ndjson; charset=utf-8',
								'Cache-Control': 'no-store'
							}
						});
					}
					return json(cleanedHit);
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
		} catch {
			const errResp: BuildingBriefResponse = {
				configured: true,
				summary: '',
				citations: [],
				webGrounded: false,
				error: 'Field note unavailable'
			};
			return wantsStream
				? new Response(JSON.stringify({ type: 'done', data: errResp }) + '\n', {
						headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }
					})
				: json(errResp);
		}
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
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
		// 3. Always fetch live Google Places for the WHOLE LOT (all doorways + all active candidates)
		// so focusing ?space=54-gansevoort-st never drops sibling storefronts from the switcher OR drops
		// a tenant whose Google Maps pin uses the primary lot address (e.g. Pastis pinned at 52 Gansevoort
		// while DOHMH uses 54 Gansevoort). buildBuildingSpaceLedger partitions Places cleanly per doorway.
		const initialCandidateNames = selectPlacesCandidateNames({
			tenants: normalizedPayloadTenants,
			openingLabel: postDofFiling?.label,
			focusedTenant: payload.focusedTenant,
			maxCandidates: 4
		});
		const allFrontageAddrs = [
			...new Set([
				...(payload.frontageAddresses || []),
				...prePlacesLedger.frontages.map((f) => f.display),
				...(focusAddress ? [focusAddress] : [])
			])
		];

		// 3. Resolve lot-level ground truth (live Google Places + Decision 2 entity resolution) ONCE per BBL
		//    and reuse it identically across Whole Building, ?space=, and ?tenant= lenses so switching tabs
		//    can never disagree about which businesses exist on this tax lot.
		const cachedLotTruth = !isResidentialOnly ? lotTruthCache.get(bbl) : null;
		let livePlaces: LivePlaceSignal[];
		let tenantResolution: TenantResolutionResult | null;
		let clientPlaces: BuildingLivePlace[];

		if (cachedLotTruth) {
			livePlaces = [...cachedLotTruth.rawPlaces];
			tenantResolution = cachedLotTruth.tenantResolution;
			clientPlaces = cachedLotTruth.clientPlaces;
		} else {
			livePlaces =
				mapsKey && !isResidentialOnly
					? await lookupBuildingPlaces({
							apiKey: mapsKey,
							bbl,
							address: payload.address || targetAddress,
							borough: payload.borough,
							zipcode: payload.zipcode,
							lat: payload.lat,
							lng: payload.lng,
							candidateNames: initialCandidateNames,
							alternateAddresses: allFrontageAddrs,
							strictSingleAddress: false
						})
					: [];

			tenantResolution = !isResidentialOnly
				? await resolveBuildingEntitiesWithDecision({
						apiKey,
						platform,
						address: payload.address || targetAddress,
						borough: payload.borough,
						floors: payload.floors,
						landUseLabel: payload.landUseLabel,
						frontages: allFrontageAddrs,
						tenants: payload.tenants || [],
						livePlaces
					})
				: null;

			clientPlaces = toClientPlaces(livePlaces, tenantResolution);

			if (!isResidentialOnly && (livePlaces.length > 0 || tenantResolution)) {
				lotTruthCache.set(bbl, {
					bbl,
					rawPlaces: livePlaces,
					clientPlaces,
					tenantResolution,
					updatedAt: Date.now()
				});
			}
		}

		// Emit ~250-450ms ground-truth Places + Decision 2 entity resolution immediately so the
		// Storefront Switcher, hero pill, Live Photo, and Tenants tab reconcile before the LLM streams!
		if (emit && !isResidentialOnly && (clientPlaces.length > 0 || tenantResolution)) {
			const preliminaryReconciliation = deriveLiveReconciliation({
				bbl,
				dofYears: payload.dofYears,
				tenants: payload.tenants,
				permits: payload.permits,
				livePlaces,
				tenantResolution,
				verdictTag: undefined,
				summary: '',
				hasPostDofClosing: Boolean(postDofClosing)
			});
			emit({
				type: 'places',
				livePlaces: clientPlaces,
				preliminaryReconciliation,
				tenantResolution
			});
		}

		const hasConfirmedPlace = livePlaces.some(
			(p) =>
				(p.businessStatus === 'OPERATIONAL' && (p.reviewCount ?? 0) > 0) ||
				p.businessStatus === 'CLOSED_PERMANENTLY'
		);

		const temporal = getTemporalContext();

		// Build final post-Places Space Ledger using the EXACT same Decision-2-resolved partition as the UI
		const latestDofForPart = structuredDofForLedger[0];
		const onLotClientPlaces =
			allFrontageAddrs.length > 0
				? clientPlaces.filter((p) => isPlaceAddressOnLot(p.formattedAddress, allFrontageAddrs))
				: clientPlaces;
		const resolvedPart = partitionBuildingTenants({
			tenants: normalizedPayloadTenants,
			livePlaces: onLotClientPlaces,
			isGroundFloorPlace: isRealGroundFloorPlace,
			resolution: tenantResolution,
			latestDofVacant: latestDofForPart?.vacant ?? 0,
			latestDofOccupied: latestDofForPart?.occupied ?? 0,
			consecutiveVacantYears: payload.consecutiveVacantYears ?? 0
		});
		const spaceLedger = buildBuildingSpaceLedger({
			primaryAddress: payload.address,
			dofHistory: structuredDofForLedger,
			activeTenants: resolvedPart.active,
			recentTenants: resolvedPart.recent,
			formerTenants: resolvedPart.former,
			livePlaces: clientPlaces,
			closingSignal: postDofClosing,
			openingSignal: postDofFiling
		});
		const focusedSpace = focusSlug
			? spaceLedger.spaces.find(
					(s) =>
						s.frontage.slug === focusSlug ||
						(focusNorm && s.frontage.compactKey === focusNorm.compactKey)
				) ?? null
			: null;
		const siblingSpaces = focusSlug
			? spaceLedger.spaces.filter(
					(s) =>
						(!focusedSpace || s.frontage.compactKey !== focusedSpace.frontage.compactKey) &&
						(s.activeTenants.length > 0 || s.frontage.hasMarshalEviction || (s.hasStorefrontSignal && !s.frontage.isPrimary))
				)
			: [];
		const isMultiSpaceScoped = Boolean(focusSlug && spaceLedger.isMultiSpace);
		const tenantScope = resolveFocusedTenantScope({
			focusedTenant: payload.focusedTenant,
			ledger: spaceLedger,
			focusedSpace,
			latestDofTotal: payload.dofYears?.[0]?.total ?? 0
		});
		const isTenantScoped = tenantScope.active;
		const focusedPlaceMatch = isTenantScoped
			? livePlaces.find((p) => tenantNamesMatch(p.name, tenantScope.displayName)) ?? null
			: null;

		const formatCompactTenant = (t: BuildingTenantItem) => ({
			name: t.name,
			category: t.category,
			source: t.source,
			status: t.status,
			...(t.address ? { doorway: t.address } : {}),
			...(t.healthGrade ? { healthGrade: t.healthGrade } : {}),
			firstDate: t.firstDate,
			lastDate: t.lastDate,
			...(t.awaitingInspection ? { awaitingFirstInspection: true } : {})
		});

		const formatFormerHospitality = (list: BuildingTenantItem[]) =>
			list
				.filter(
					(t) =>
						t.status === 'former' &&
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
					...(t.address ? { doorway: t.address } : {}),
					years:
						t.firstDate && t.lastDate && t.firstDate.slice(0, 4) !== t.lastDate.slice(0, 4)
							? `${t.firstDate.slice(0, 4)}–${t.lastDate.slice(0, 4)}`
							: (t.lastDate || t.firstDate || '').slice(0, 4) || null,
					source: t.source
				}));

		const scopedFormerRestaurants =
			isMultiSpaceScoped && focusedSpace
				? formatFormerHospitality(focusedSpace.formerTenants)
				: formatFormerHospitality(normalizedPayloadTenants);

		const compactFacts = {
			scope: isTenantScoped
				? 'focused_tenant_on_shared_address'
				: isMultiSpaceScoped
					? 'single_storefront_space'
					: spaceLedger.isMultiSpace
						? 'whole_multi_storefront_building'
						: 'single_building',
			address: targetAddress || payload.address,
			...(focusAddress ? { primaryCornerBuilding: payload.address } : {}),
			borough: payload.borough,
			zipcode: payload.zipcode,
			corridor: `${payload.streetName || ''} (${payload.between || ''})`.trim(),
			building: `${payload.floors || '?'}F ${payload.landUseLabel || ''}, built ${payload.yearBuilt || '?'}, ${payload.retailAreaSqft ? `${payload.retailAreaSqft} sqft retail` : 'retail size unrecorded'}`,
			owner: payload.isCondo ? 'Condo association' : payload.ownerName,
			consecutiveVacantYears: payload.consecutiveVacantYears,
			blockContext: payload.blockContext,
			...(isTenantScoped
				? {
						focusedBusiness: {
							name: tenantScope.displayName,
							statusInCityRecords: tenantScope.bucket,
							...(tenantScope.matchedTenant
								? formatCompactTenant(tenantScope.matchedTenant)
								: {}),
							liveGooglePlace: focusedPlaceMatch
								? {
										name: focusedPlaceMatch.name,
										status: focusedPlaceMatch.businessStatus,
										rating: focusedPlaceMatch.rating,
										reviews: focusedPlaceMatch.reviewCount,
										type: focusedPlaceMatch.primaryType,
										address: focusedPlaceMatch.formattedAddress?.split(',')[0]?.trim() || null
									}
								: null
						},
						coTenantsSharingThisAddress: tenantScope.coTenants.map((t) => ({
							name: t.name,
							category: t.category,
							status: t.status,
							...(t.healthGrade ? { healthGrade: t.healthGrade } : {})
						})),
						sharedAddressUnitCount: tenantScope.unitCount
					}
				: {}),
			liveGooglePlaces: (() => {
				const scopedPlaces =
					isMultiSpaceScoped && focusedSpace
						? focusedSpace.livePlaces.length > 0
							? focusedSpace.livePlaces
							: clientPlaces.filter((p) =>
									focusedSpace.activeTenants.some((t) =>
										areTenantsEquivalent(t.name, p.name, tenantResolution)
									)
								)
						: clientPlaces;
				return scopedPlaces.length
					? scopedPlaces.map((p) => ({
							name: p.name,
							address: p.formattedAddress ? p.formattedAddress.split(',')[0].trim() : null,
							status: p.businessStatus,
							rating: p.rating,
							reviews: p.reviewCount,
							type: p.primaryType,
							floorHint: p.isGroundFloorRetail
								? 'address-pin (verify street-level vs upper/basement floor)'
								: 'upper-floor/non-retail'
						}))
					: null;
			})(),
			...(isMultiSpaceScoped && focusedSpace
				? {
						focusedSpace: {
							address: focusedSpace.frontage.fullDisplay,
							latestDofYear: focusedSpace.latestDofYear,
							latestDofVacant: focusedSpace.latestDofVacant,
							hasMarshalEviction: focusedSpace.frontage.hasMarshalEviction,
							activeTenants: focusedSpace.activeTenants.map(formatCompactTenant),
							recentTenants: focusedSpace.recentTenants.map(formatCompactTenant),
							formerTenants: focusedSpace.formerTenants.slice(0, 6).map(formatCompactTenant)
						},
						otherSpacesOnSameLot: siblingSpaces.map((s) => ({
							address: s.frontage.display,
							latestDofVacant: s.latestDofVacant,
							hasMarshalEviction: s.frontage.hasMarshalEviction,
							activeTenants: s.activeTenants.map((t) => t.name)
						})),
						unassignedLotRecords: [
							...spaceLedger.lotWideActive,
							...spaceLedger.lotWideRecent,
							...spaceLedger.lotWideFormer.slice(0, 4)
						].map((t) => ({ name: t.name, status: t.status, category: t.category, note: 'doorway unspecified in city filings' }))
					}
				: spaceLedger.isMultiSpace
					? {
							storefrontSpacesOnLot: spaceLedger.spaces
								.filter((s) => s.hasStorefrontSignal || s.activeTenants.length > 0)
								.map((s) => ({
									address: s.frontage.display,
									isPrimaryLotAddress: s.frontage.isPrimary,
									latestDofYear: s.latestDofYear,
									latestDofVacant: s.latestDofVacant,
									hasMarshalEviction: s.frontage.hasMarshalEviction,
									activeTenants: s.activeTenants.map((t) => ({
										name: t.name,
										category: t.category,
										...(t.healthGrade ? { healthGrade: t.healthGrade } : {}),
										...(t.awaitingInspection ? { awaitingFirstInspection: true } : {})
									})),
									formerTenants: s.formerTenants.slice(0, 3).map((t) => t.name)
								}))
						}
					: {}),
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
			cannabisEnforcement: cannabisEnforcement
				? {
						agency: cannabisEnforcement.agency || 'NYC Sheriff',
						respondent: cannabisEnforcement.respondent,
						address: cannabisEnforcement.address || null,
						count: cannabisEnforcement.count,
						latestDate: cannabisEnforcement.latestDate,
						earliestDate: cannabisEnforcement.earliestDate || null,
						charge: cannabisEnforcement.charge || 'Unlicensed cannabis violation',
						totalPenalty: cannabisEnforcement.totalPenalty
					}
				: null,
			dofYears: (payload.dofYears || []).slice(0, 7).map((y) => ({
				year: y.year,
				vacant: y.vacant,
				total: y.total,
				activities: y.activities,
				leaseExpiries: y.leaseExpiries,
				construction: y.construction
			})),
			...(isMultiSpaceScoped
				? {}
				: {
						tenants: normalizedPayloadTenants.slice(0, 12).map(formatCompactTenant)
					}),
			formerRestaurants: scopedFormerRestaurants,
			permits: (payload.permits || []).slice(0, 4),
			retailFootprint:
				payload.totalStorefrontUnits || payload.retailAreaSqft || payload.activeLeaseListing
					? {
							totalStorefrontUnits: payload.totalStorefrontUnits ?? null,
							retailAreaSqft: payload.retailAreaSqft ?? null,
							activeLeaseListing: payload.activeLeaseListing ?? null
						}
					: null,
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
- NYC Sheriff / OATH unlicensed cannabis enforcement (cannabisEnforcement): when present, report it plainly and factually as part of the storefront's turnover history (naming the respondent business, street address, and date from OATH records, and noting if a new legal business has since replaced it or if the space remains closed).
- Active DOB NOW ground-floor / storefront work permits and pre-permit job filings (unexpired permits with ground/1st floor or storefront/restaurant scope, or pending filings with isPendingFiling: true): mention active renovation or pending DOB review concisely and factually (scope, any tenant explicitly named in the permit description, architect or estimated cost if significant, and distinguish filed pre-permit jobs from issued permits) without speculating about opening dates not in the record.
- MULTI-SIGNAL RECONCILIATION (open tenant + active retail lease listing +/or active DOB construction permits): NEVER leave these signals seeming contradictory! When retailFootprint.activeLeaseListing is present alongside an operating tenant or active permits: (a) on multi-bay buildings (totalStorefrontUnits >= 2), state plainly how the signals divide across separate bays (citing total storefronts/retail SF vs. the listed space's SF and exact permitAddress doorways; if a permit is on a cross street of the same corner/through-lot, call it the building's side-street entrance so readers know it is the same tax lot) and use VERDICT "Mixed ground floor" rather than "Now open"; (b) on single-bay buildings (totalStorefrontUnits <= 1), note honestly that the business is currently operating while an active retail listing (or sublease/permit) suggests possible upcoming turnover without speculating on a closing date.
- ACRIS recorded deeds, mortgages, and commercial leases: when buyer, seller, lender, or recorded commercial lease tenant names are provided in lastSale / latestMortgage / notableFilings, cite them factually when relevant without speculating about financial distress.
${isTenantScoped ? `- FOCUSED STOREFRONT / BUSINESS ON SHARED OR MULTI-BAY LOT: The reader specifically pulled up "${tenantScope.displayName}" at "${targetAddress}" — ONE of ${tenantScope.unitCount} ground-floor storefronts on this lot alongside ${tenantScope.coTenants.map((t) => t.name).join(', ')}. Lead directly with "${tenantScope.displayName}": its current status as of ${temporal.todayLabel}, concept/category, when it opened (or closed), and search BOTH "${tenantScope.displayName}" "${targetAddress}" AND "${targetAddress}" NYC on its own to confirm WHICH prior business of ANY type (bakery, cafe, retail shop, gallery, deli, pharmacy, restaurant, bar, or historic commercial/warehouse use) occupied "${targetAddress}" immediately before "${tenantScope.displayName}" (never conflate its bay with ${tenantScope.coTenants.map((t) => t.name).join(' / ')}'s bay!). Mention neutrally in one brief clause that it occupies one of the building's ${tenantScope.unitCount} ground-floor storefronts.` : ''}
${focusAddress ? `- FOCUSED STOREFRONT DOORWAY: The reader specifically navigated to "${targetAddress}"${shortFocusAddress && shortFocusAddress !== targetAddress ? ` (also written "${shortFocusAddress}")` : ''} — ONE street-level storefront space inside corner/multi-bay building "${payload.address || bbl}" (owned by ${payload.ownerName || 'the lot owner'}). Report strictly on "${targetAddress}" using focusedSpace + live web search for BOTH "${targetAddress}" AND "${shortFocusAddress || targetAddress}" in NYC. NEVER write "the building is fully occupied by X" when otherSpacesOnSameLot lists another doorway (e.g., if Dame occupies 87 MacDougal St while Mermaid Oyster Bar occupies 89 MacDougal St, say the 89 MacDougal St storefront is occupied by Mermaid Oyster Bar, optionally noting it shares the corner building with Dame at 87 MacDougal St). NEVER attribute a former tenant from another doorway or unassignedLotRecords to "${targetAddress}" unless live web search confirms it operated at that exact street number.` : ''}
- Former storefronts of ALL types & NYC space lineage (bakery -> pizzeria, shop -> cafe, warehouse -> brasserie, restaurant -> restaurant): NYC DOHMH deletes closed bakeries, cafes, and restaurants, and NYS SLA only archives liquor-licensed businesses — so city archives routinely miss bakeries (e.g. Empire Cake before Luc's Pizzeria), coffee shops, delis, bookstores, galleries, retail shops, and 2023–${temporal.year} closures! Whenever searching the live web for ANY storefront — especially a newly opening, awaiting-inspection, vacant, or focused storefront — ALWAYS search the exact street address itself ("${targetAddress}" NYC) for what business of ANY kind immediately preceded the current tenant in that specific bay, weave in one crisp factual mention when confirmed (e.g., "in the former Empire Cake bakery space" or "in a former leather warehouse"), and emit a FORMER: line for every verified predecessor not already listed in formerRestaurants. NEVER emit generic 1-word category labels like "Industrial" or "Commercial" as a business name on a FORMER: line; use the real business name (e.g. "Empire Cake") or a concrete historical use ("Leather warehouse"). On multi-storefront buildings, NEVER claim a long-standing active tenant occupies the space formerly held by a prior tenant from a *different* doorway.
- MULTI-STOREFRONT LOTS & NEWLY PERMITTED RESTAURANTS: When storefrontSpacesOnLot (or DOF/tenants/liveGooglePlaces) shows multiple distinct storefronts on the same tax lot (for example, 87 MacDougal St and 89 MacDougal St inside 188 Bleecker St, or two restaurants sharing the same address), name ALL confirmed active ground-floor businesses with their doorway addresses — never let one anchor tenant crowd out a second or newly opened neighbor. Any DOHMH tenant marked awaitingFirstInspection: true is a newly permitted, currently active food business awaiting its first health inspection — NEVER describe it as a former or closed restaurant.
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
FORMER: <include up to 5 lines for EVERY verified former ground-floor business/restaurant at this address not currently active — ESPECIALLY 2023–${temporal.year} closures or same-owner re-concepts missing from city records! Format "YYYY-YYYY | Business Name | Category | before <CurrentTenant or doorway>" when the bay/successor is confirmed, or "YYYY-YYYY | Business Name | Category", e.g. "2009-2019 | Co. | Pizza restaurant | before Shukette">`;

		const predecessorHint = isTenantScoped
			? `\nPredecessor check: search BOTH "${tenantScope.displayName}" "${targetAddress}" AND "${targetAddress}" NYC to verify which prior business of ANY type (bakery, cafe, retail shop, deli, gallery, restaurant, bar, or historic commercial/warehouse use) occupied "${targetAddress}" immediately before "${tenantScope.displayName}", mention it briefly if confirmed, and include it on a FORMER: line.`
			: normalizedPayloadTenants.some((t) => t.status === 'active' && (t.awaitingInspection || (t.firstDate || '') >= '2024-01-01'))
				? `\nPredecessor check: search "${targetAddress}" NYC via live web search to verify which prior storefront business of ANY type (bakery, cafe, shop, deli, restaurant, or bar — including 2023–${temporal.year} closures missing from city records) operated in this space immediately before the current tenant(s), mention it briefly if confirmed, and include it on a FORMER: line.`
				: '';

		const user = `Today's date: ${temporal.todayLabel} (${temporal.seasonLabel}).
NYC storefront: ${
			isTenantScoped
				? `${tenantScope.displayName} at ${targetAddress} (1 of ${tenantScope.unitCount} ground-floor storefronts sharing this address with ${tenantScope.coTenants.map((t) => t.name).join(', ')})`
				: focusAddress
					? `${targetAddress} (side-street retail space in corner building ${payload.address || bbl})`
					: payload.address || bbl
		}, ${payload.borough || 'New York'}, NY ${payload.zipcode || ''}.${predecessorHint}
Structured NYC public records & live ground truth:
${JSON.stringify(compactFacts)}`;

		// Thrift & Speed: skip :online web search ONLY when DOF + Places clearly account for all
		// ground-floor bays with no newly permitted/uninspected DOHMH restaurants or post-DOF changes.
		const latestDofRow = (payload.dofYears || [])[0];
		const hasRecent2025Permit = (payload.permits || []).some((p) => (p.date || '') >= '2025-01-01');
		const webNeed = evaluateBriefWebSearchNeed({
			isResidentialOnly,
			focusAddress,
			focusedTenant: payload.focusedTenant,
			latestDofRow,
			hasPostDofSignal,
			hasRecentPermit: hasRecent2025Permit,
			hasDroppedFiling: Boolean(payload.droppedFiling),
			livePlaces,
			isGroundFloorPlace: isRealGroundFloorPlace,
			tenants: payload.tenants
		});
		let useOnlineSearch = webNeed.useOnlineSearch;

		// Fast ~250ms Gemini Decision 2 gate: skip slow :online web search only when webNeed allows it
		if (useOnlineSearch && webNeed.allowDecisionSkip) {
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
			let webGrounded = useOnlineSearch && ai.citations.length > 0;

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
							bbl,
							address: payload.address || targetAddress,
							borough: payload.borough,
							zipcode: payload.zipcode,
							lat: payload.lat,
							lng: payload.lng,
							candidateNames: draftNames,
							alternateAddresses: allFrontageAddrs,
							strictSingleAddress: false
						});
						if (namePlaces.length > 0) {
							const seenNames = new Set(livePlaces.map((p) => p.name.toLowerCase()));
							let addedAny = false;
							for (const np of namePlaces) {
								if (!seenNames.has(np.name.toLowerCase())) {
									livePlaces = [...livePlaces, np];
									seenNames.add(np.name.toLowerCase());
									addedAny = true;
								}
							}
							if (addedAny) {
								clientPlaces = toClientPlaces(livePlaces, tenantResolution);
								lotTruthCache.set(bbl, {
									bbl,
									rawPlaces: livePlaces,
									clientPlaces,
									tenantResolution,
									updatedAt: Date.now()
								});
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
						parsed = {
							...verified,
							storyBeats: verified.storyBeats || parsed.storyBeats,
							formerTenants: verified.formerTenants || parsed.formerTenants
						};
						citations = mergeCitations(citations, verifyAi.citations, 5);
						webGrounded = true;
					}
				} catch {
					// Keep primary draft and let final tense safety net handle any stale phrasing
				}
			}

			// Address-Only Predecessor 2nd-Hop:
			// When a newly opening / awaiting-inspection / focused storefront has no recent (>=2016)
			// verified predecessor yet, the primary :online query often focuses solely on the new tenant's
			// press (e.g. "Luc's Pizzeria 112 8th Ave") and misses a closed bakery/café/retail shop
			// ("Empire Cake") missing from DOHMH & SLA archives. Run a tight address-only search to recover it.
			const scopedActiveTenants =
				isMultiSpaceScoped && focusedSpace ? focusedSpace.activeTenants : resolvedPart.active;
			const currentTenantLabel = isTenantScoped
				? tenantScope.displayName
				: scopedActiveTenants.length === 1
					? scopedActiveTenants[0].name
					: null;
			const isOperationalOnPlaces = (bizName: string) =>
				livePlaces.some(
					(p) =>
						p.businessStatus === 'OPERATIONAL' &&
						areTenantsEquivalent(p.name, bizName, tenantResolution) &&
						isPlaceAddressOnLot(p.formattedAddress, allFrontageAddrs)
				);
			const relocatedOffLotAddress = (bizName: string): string | null => {
				const offLot = livePlaces.find(
					(p) =>
						p.businessStatus === 'OPERATIONAL' &&
						areTenantsEquivalent(p.name, bizName, tenantResolution) &&
						Boolean(p.formattedAddress) &&
						!isPlaceAddressOnLot(p.formattedAddress, allFrontageAddrs)
				);
				return offLot?.formattedAddress?.split(',')[0]?.trim() || null;
			};
			// Detect stale DOHMH / SLA rows at the same doorway OR lot-wide unassigned pool
			// (NYC DOHMH takes 6–12 months to purge closed restaurants after a new tenant takes over,
			// e.g. Som Bo 2017–2025 -> Bobwhite Counter 2026).
			const candidateStalePool = [
				...scopedActiveTenants,
				...(isMultiSpaceScoped ? spaceLedger.lotWideActive : [])
			];
			const staleSameDoorCandidates: BuildingTenantItem[] = [];
			for (const t of candidateStalePool) {
				if (t.awaitingInspection) continue;
				if (currentTenantLabel && areTenantsEquivalent(t.name, currentTenantLabel, tenantResolution)) continue;
				if (isOperationalOnPlaces(t.name)) continue;
				if (staleSameDoorCandidates.some((s) => areTenantsEquivalent(s.name, t.name, tenantResolution))) continue;
				staleSameDoorCandidates.push(t);
			}
			const hasNewStorefrontInScope = scopedActiveTenants.some(
				(t) => t.awaitingInspection || (t.firstDate || '') >= '2023-01-01'
			);
			const hasRecentKnownPredecessor = (() => {
				const yearNum = (s: string | null | undefined) => {
					const m = (s || '').match(/\b(19\d{2}|20\d{2})\b/g);
					return m ? Math.max(...m.map((y) => parseInt(y, 10))) : 0;
				};
				const inParsed = (parsed.formerTenants || []).some(
					(f) => Math.max(yearNum(f.lastDate), yearNum(f.firstDate)) >= 2016
				);
				const inScoped = scopedFormerRestaurants.some((f) => yearNum(f.years) >= 2016);
				return inParsed || inScoped;
			})();
			const hasUnresolvedStaleCandidate =
				hasNewStorefrontInScope &&
				staleSameDoorCandidates.some(
					(s) =>
						!(parsed.formerTenants || []).some((f) =>
							areTenantsEquivalent(f.name, s.name, tenantResolution)
						)
				);
			const summaryIndicatesLongIncumbent =
				!hasNewStorefrontInScope &&
				/\b(?:since|opened\s+in|operating\s+since|dating\s+(?:back\s+)?to)\s+(?:[A-Z][a-z]+\s+)?(19\d{2}|200\d|201\d)\b/i.test(
					parsed.summary || ''
				);

			if (
				!isResidentialOnly &&
				useOnlineSearch &&
				parsed.summary &&
				targetAddress &&
				/^\d+/.test(targetAddress) &&
				(hasNewStorefrontInScope || isTenantScoped || Boolean(focusAddress)) &&
				(!hasRecentKnownPredecessor || hasUnresolvedStaleCandidate) &&
				!summaryIndicatesLongIncumbent
			) {
				try {
					const staleHint =
						staleSameDoorCandidates.length > 0
							? `\nNote: Older NYC health/license records still list ${staleSameDoorCandidates
									.map((t) => {
										const movedTo = relocatedOffLotAddress(t.name);
										return `"${t.name}" (${(t.firstDate || '').slice(0, 4)}–${(t.lastDate || '').slice(0, 4)}${movedTo ? `; Google Maps now places it at ${movedTo}` : ''})`;
									})
									.join(', ')} at "${targetAddress}". Verify whether ${staleSameDoorCandidates.length === 1 ? 'it' : 'any of them'} closed or relocated away from "${targetAddress}" before ${currentTenantLabel ? `"${currentTenantLabel}"` : 'the new tenant'} — if so, emit a FORMER: line for it with its operating years and mention it in NOTE:!`
							: '';

					const predSystem = `You are a strictly factual NYC commercial storefront researcher. Your ONLY job is to identify what ground-floor business(es) (bakery, cafe, restaurant, bar, deli, retail shop, bookstore, pharmacy, gallery, salon, or other commercial tenant) operated at the exact given NYC street address prior to the current/incoming tenant or vacancy.

RULES:
- Search strictly by the exact street address in NYC (e.g. "${targetAddress}" NYC ${payload.borough || 'Manhattan'}) — NEVER confuse it with neighboring house numbers on the same block.
- Report ONLY verified facts supported by web results. Never guess or invent a business name, and never output generic labels like "Industrial" or "Commercial".
- Keep prose plain, neutral, and concise (zero adjectives like beloved, iconic, vibrant, charming).
- Output strictly in this format (up to 3 FORMER: lines newest-first, or output only "NONE" if no prior business at this exact street number can be verified):
FORMER: YYYY-YYYY | Exact Business Name | Category
NOTE: <1 short factual sentence max 22 words naming the most recent prior business and approximate operating years or closing, e.g. "The storefront previously housed Empire Cake, a bakery that operated at 112 8th Avenue until 2025.">`;

					const predUser = `Exact NYC street address: "${targetAddress}"${shortFocusAddress && shortFocusAddress !== targetAddress ? ` (also written "${shortFocusAddress}")` : ''}, ${payload.borough || 'New York'}, NY ${payload.zipcode || ''}.
${currentTenantLabel ? `Do NOT report the current/incoming tenant "${currentTenantLabel}". Identify what ground-floor business(es) operated at "${targetAddress}" BEFORE "${currentTenantLabel}".` : `Identify the most recent prior ground-floor business(es) that operated at "${targetAddress}".`}${staleHint}`;

					const predAi = await callOpenRouter({
						apiKey,
						model: getDefaultModel(platform, true),
						system: predSystem,
						user: predUser,
						temperature: 0.1,
						maxTokens: 240,
						timeoutMs: 12000
					});

					const predRaw = (predAi.text || '').trim();
					if (predRaw && !/^NONE\b/i.test(predRaw)) {
						const { body: predBody, formerTenants: rawPredFormer } = parseFormerTenantLines(predRaw);
						// Only exclude the focused/current tenant and other tenants verified OPERATIONAL on Google Places;
						// NEVER exclude stale DOHMH rows at the same doorway (e.g. Som Bo before Bobwhite Counter).
						const verifiedActiveNames = [
							...(currentTenantLabel ? [currentTenantLabel] : []),
							...resolvedPart.active
								.filter(
									(t) =>
										t.awaitingInspection ||
										isOperationalOnPlaces(t.name) ||
										!staleSameDoorCandidates.some((s) =>
											areTenantsEquivalent(s.name, t.name, tenantResolution)
										)
								)
								.map((t) => t.name)
						];
						const validPredFormer = rawPredFormer
							.filter(
								(f) =>
									f.name &&
									!verifiedActiveNames.some((cur) => areTenantsEquivalent(cur, f.name, tenantResolution))
							)
							.map((f) => ({
								...f,
								address: f.address || targetAddress,
								replacedBy: f.replacedBy || currentTenantLabel
							}));

						if (validPredFormer.length > 0) {
							const mergedFormer = [...(parsed.formerTenants || [])];
							for (const f of validPredFormer) {
								if (!mergedFormer.some((ex) => tenantNamesMatch(ex.name, f.name))) {
									mergedFormer.push(f);
								}
							}
							parsed = { ...parsed, formerTenants: mergedFormer };

							const noteMatch = predBody.match(/(?:^|\n)\s*NOTE\s*:\s*([^\n]+)/i);
							if (noteMatch) {
								const cleanNote = sanitizeFactualProse(
									noteMatch[1]
										.replace(/[*#"`]/g, '')
										.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
										.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
										.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
										.replace(/\s*\[\d+\]/g, '')
										.trim()
								);
								const primaryPred = validPredFormer[0];
								const alreadyMentioned = (parsed.summary || '')
									.toLowerCase()
									.includes(primaryPred.name.toLowerCase());
								if (
									cleanNote &&
									cleanNote.length >= 16 &&
									!/^none\b/i.test(cleanNote) &&
									!alreadyMentioned &&
									cleanNote.toLowerCase().includes(primaryPred.name.toLowerCase())
								) {
									const baseSummary = parsed.summary.trim().replace(/[.\s]*$/, '.');
									const finalNote = /[.!?]$/.test(cleanNote) ? cleanNote : `${cleanNote}.`;
									parsed = {
										...parsed,
										summary: `${baseSummary} ${finalNote}`
									};
								}
							}

							citations = mergeCitations(citations, predAi.citations, 5);
							webGrounded = true;
						}
					}
				} catch {
					// Non-fatal: keep primary Field Note intact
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
						tenantResolution,
						verdictTag: parsed.verdictTag,
						summary: parsed.summary,
						hasPostDofClosing: Boolean(postDofClosing)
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
				livePlaces: clientPlaces,
				tenantResolution,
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
						tenantResolution,
						verdictTag: parsed.verdictTag,
						summary: parsed.summary,
						hasPostDofClosing: Boolean(postDofClosing)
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
				livePlaces: clientPlaces,
				tenantResolution,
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
