/**
 * Server-only, search-index-only cultural storefront press & live-schedule resolver.
 *
 * Strictly TOS-compliant design:
 * - Uses ONLY `POST https://api.context.dev/v1/search` (search index lookup, 1 credit/10 results).
 * - NEVER calls `/v1/web/scrape` or `/v1/web/crawl`, NEVER requests `highlights`, NEVER stores or
 *   returns article excerpts, and NEVER feeds publisher text into AI Field Notes.
 * - Unlike restaurants (where NY Times is pinned first), cultural storefront links are **dynamically
 *   ranked by usefulness** for each venue type:
 *     - Row 2 (`schedule`, active venues only): live venue calendar / current exhibitions / showtimes
 *       (Screen Slate, Artforum Artguide, Artsy, BrooklynVegan Shows, Oh My Rockness, Playbill).
 *     - Row 3 (`press`): editorial features & reference links dynamically scored by category authority,
 *       recency, street-address match (for multi-location galleries), and search relevance.
 *
 * Pure module (no SvelteKit virtual imports) so `node --test` can run deterministic unit tests directly.
 */

import type {
	CulturalPressLink,
	CulturalPressLookupResult,
	CulturalPressSourceId,
	CulturalScheduleLink,
	CulturalVenueKind
} from '../types.ts';
import { isSkippedCulturalChain } from '../culturalVenues.ts';
import {
	CONTEXT_DEV_SEARCH_URL,
	cleanDisplayNameForSearch,
	extractNameTokens,
	foldText,
	hasLocationConflict,
	matchesArticleTitleOrSlug,
	matchesEntitySlug,
	type RawContextSearchResult
} from './diningPress.ts';

export interface CulturalPressLookupInput {
	name: string;
	venueKind: CulturalVenueKind;
	borough?: string | null;
	address?: string | null;
	isFormer?: boolean;
	timeoutMs?: number;
}

const UNIVERSAL_CULTURAL_DOMAINS = [
	'nytimes.com',
	'newyorker.com',
	'vulture.com',
	'gothamist.com',
	'en.wikipedia.org'
] as const;

export function getCulturalEditorialDomainsForKind(kind: CulturalVenueKind): string[] {
	const domains = new Set<string>(UNIVERSAL_CULTURAL_DOMAINS);
	if (kind === 'gallery' || kind === 'museum') {
		domains.add('artforum.com');
		domains.add('hyperallergic.com');
	} else if (kind === 'music' || kind === 'comedy' || kind === 'records') {
		domains.add('brooklynvegan.com');
	} else if (kind === 'bookstore') {
		domains.add('lithub.com');
	}
	return [...domains];
}

export function getCulturalScheduleDomainsForKind(kind: CulturalVenueKind, isFormer = false): string[] {
	if (isFormer) return [];
	if (kind === 'gallery' || kind === 'museum') {
		return ['artguide.artforum.com', 'artforum.com', 'artsy.net'];
	}
	if (kind === 'cinema') {
		return ['screenslate.com'];
	}
	if (kind === 'music' || kind === 'comedy') {
		return ['nyc-shows.brooklynvegan.com', 'ohmyrockness.com'];
	}
	if (kind === 'theater') {
		return ['playbill.com'];
	}
	return [];
}

export function getCulturalDomainsForKind(kind: CulturalVenueKind, isFormer = false): string[] {
	return [...new Set([...getCulturalEditorialDomainsForKind(kind), ...getCulturalScheduleDomainsForKind(kind, isFormer)])];
}

/**
 * Keeps cultural queries crisp without over-constraining keywords (our live tests showed
 * omitting words like "bookstore" or "cinema" dramatically improves recall for venues like
 * Metrograph, Yu & Me Books, and Strand).
 */
export function buildCulturalPressQuery(input: CulturalPressLookupInput): string {
	const name = cleanDisplayNameForSearch(input.name);
	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';

	// Only add a light disambiguator for short 1-word gallery/venue names
	const tokenCount = foldText(name).split(' ').filter(Boolean).length;
	if (tokenCount === 1 && input.venueKind === 'gallery') {
		return `"${name}" ${loc} gallery`;
	}
	return `"${name}" ${loc}`;
}

/**
 * Apostrophe-resilient venue slug matcher: handles BrooklynVegan's `baby-s-all-right`
 * for `Baby's All Right` in addition to standard `matchesEntitySlug`.
 */
function matchesCulturalVenueSlug(slug: string, venueName: string): boolean {
	if (matchesEntitySlug(slug, venueName)) return true;
	const slugCompact = slug.toLowerCase().replace(/[^a-z0-9]/g, '');
	const nameCompact = foldText(venueName).replace(/[^a-z0-9]/g, '');
	if (nameCompact.length >= 6 && slugCompact.includes(nameCompact)) return true;
	const slugDespace = slug.toLowerCase().replace(/-s(?=-|$)/g, 's');
	return matchesEntitySlug(slugDespace, venueName);
}

/**
 * Possessive-resilient article title/slug matcher: matches "Metrograph's Virtual Cinema"
 * for "Metrograph" as well as standard token matches.
 */
function matchesCulturalPressTitleOrSlug(title: string, pathLow: string, venueName: string): boolean {
	if (matchesArticleTitleOrSlug(title, pathLow, venueName)) return true;
	const normalizedTitle = title.replace(/['’]s\b/gi, '');
	if (normalizedTitle !== title && matchesArticleTitleOrSlug(normalizedTitle, pathLow, venueName)) {
		return true;
	}
	const nameCompact = foldText(venueName).replace(/[^a-z0-9]/g, '');
	if (nameCompact.length >= 6) {
		const pathCompact = pathLow.replace(/[^a-z0-9]/g, '');
		if (pathCompact.includes(nameCompact)) return true;
	}
	return false;
}

/** Extracts street tokens (e.g. "533 W 19th St" -> ["19th", "533"], "88 Eldridge St" -> ["eldridge", "88"]). */
export function extractStreetMatchTokens(address?: string | null): string[] {
	if (!address) return [];
	const folded = foldText(address);
	const stop = new Set(['st', 'street', 'ave', 'avenue', 'rd', 'road', 'blvd', 'pl', 'place', 'ln', 'lane', 'w', 'e', 'n', 's', 'west', 'east', 'north', 'south', 'ny', 'nyc']);
	return folded
		.split(' ')
		.filter((t) => t.length >= 2 && !stop.has(t));
}

function addressMatchesCandidate(url: string, title: string, address?: string | null): boolean {
	const tokens = extractStreetMatchTokens(address);
	if (tokens.length === 0) return false;
	const hay = foldText(`${url.replace(/[-/_]/g, ' ')} ${title}`);
	// Match on street name token (non-numeric, >= 3 chars) or ordinal street ("19th")
	const streetTokens = tokens.filter((t) => !/^\d+$/.test(t) || /^\d+(?:st|nd|rd|th)$/.test(t));
	return streetTokens.some((tok) => new RegExp(`(?:^|\\s)${tok}(?:\\s|$)`).test(hay));
}

function normalizePublishedDate(raw?: string | null): string | null {
	if (!raw) return null;
	const s = String(raw).trim();
	const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
	return m ? m[1] : null;
}

function extractDateFromUrl(url: string): string | null {
	const m = url.match(/\/(20\d{2}|19\d{2})\/(\d{2})\/(\d{2})\//);
	return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function computeRecencyBonus(publishedAt: string | null, referenceYear = new Date().getFullYear()): number {
	if (!publishedAt) return 0;
	const year = Number(publishedAt.slice(0, 4));
	if (!Number.isFinite(year)) return 0;
	const age = referenceYear - year;
	if (age <= 2) return 12;
	if (age <= 5) return 6;
	return 0;
}

function computeRankNudge(rawIndex: number): number {
	if (rawIndex <= 1) return 6;
	if (rawIndex <= 3) return 3;
	return 0;
}

function matchesWikipediaTitle(title: string, slug: string, venueName: string): boolean {
	// Strip parenthetical disambiguator like "(bookstore)" or "(New York City)"
	const cleanTitle = title.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*[-–|]\s*Wikipedia.*$/i, '').trim();
	const titleFolded = foldText(cleanTitle);
	const slugClean = decodeURIComponent(slug).replace(/_/g, ' ').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
	const slugFolded = foldText(slugClean);

	const { full, core, foldedFull, foldedCore } = extractNameTokens(venueName);
	const fullNoThe = full.length > 1 && full[0] === 'the' ? full.slice(1).join(' ') : foldedFull;
	const coreNoThe = core.length > 1 && core[0] === 'the' ? core.slice(1).join(' ') : foldedCore;

	// Require the Wikipedia page itself to be ABOUT the venue (not a person like "Max Gordon (Village Vanguard founder)")
	const validTargets = new Set([foldedFull, fullNoThe, foldedCore, coreNoThe].filter((s) => s.length >= 3));
	// Also tolerate "bookstore" <-> "book store" compaction
	const compactTargets = new Set([...validTargets].map((s) => s.replace(/\s+/g, '')));

	if (validTargets.has(titleFolded) || validTargets.has(slugFolded)) return true;
	if (compactTargets.has(titleFolded.replace(/\s+/g, '')) || compactTargets.has(slugFolded.replace(/\s+/g, ''))) {
		return true;
	}
	return false;
}

interface ScoredCulturalSchedule extends CulturalScheduleLink {
	score: number;
}

function classifyScheduleCandidate(
	raw: RawContextSearchResult,
	input: Pick<CulturalPressLookupInput, 'name' | 'venueKind' | 'borough' | 'address'>,
	rawIndex: number
): ScoredCulturalSchedule | null {
	const rawUrl = String(raw.url || '').trim();
	const title = String(raw.title || '').trim();
	if (!rawUrl || !title) return null;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
	const pathLow = parsed.pathname.toLowerCase();

	if (parsed.searchParams.has('page') || /\/page\/\d+\/?$/.test(pathLow)) return null;
	if (/\/past_events\b/.test(pathLow)) return null;
	if (hasLocationConflict(title, rawUrl, input.borough)) return null;

	const addrBoost = addressMatchesCandidate(rawUrl, title, input.address) ? 16 : 0;
	const rankBoost = computeRankNudge(rawIndex);

	// 1. Screen Slate (NYC repertory film showtimes)
	if (host === 'screenslate.com') {
		const m = pathLow.match(/^\/venues\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesCulturalVenueSlug(m[1], input.name)) return null;
		return {
			source: 'screenslate',
			label: 'Screen Slate',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: 120 + addrBoost + rankBoost
		};
	}

	// 2. Artforum Artguide venue pages (current exhibitions at exact NYC gallery address)
	if (host === 'artguide.artforum.com' || host === 'artforum.com') {
		const m = pathLow.match(/^\/venue\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		// Artforum slugs often include street address: "david-zwirner-533-west-19th-street-242" or "miguel-abreu-gallery-eldridge-street"
		if (!matchesCulturalVenueSlug(m[1], input.name) && !matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) {
			return null;
		}
		return {
			source: 'artforum',
			label: 'Artforum',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: (host === 'artguide.artforum.com' ? 116 : 112) + addrBoost + rankBoost
		};
	}

	// 3. Artsy partner gallery profiles
	if (host === 'artsy.net') {
		const m = pathLow.match(/^\/partner\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesCulturalVenueSlug(m[1], input.name)) return null;
		return {
			source: 'artsy',
			label: 'Artsy',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: 102 + addrBoost + rankBoost
		};
	}

	// 4. BrooklynVegan NYC Shows (upcoming concert calendar)
	if (host === 'nyc-shows.brooklynvegan.com') {
		const m = pathLow.match(/^\/venues\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesCulturalVenueSlug(m[1], input.name)) return null;
		return {
			source: 'brooklynvegan',
			label: 'BrooklynVegan Shows',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: 116 + addrBoost + rankBoost
		};
	}

	// 5. Oh My Rockness (NYC indie concert calendar)
	if (host === 'ohmyrockness.com') {
		const m = pathLow.match(/^\/venues\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesCulturalVenueSlug(m[1], input.name)) return null;
		return {
			source: 'ohmyrockness',
			label: 'Oh My Rockness',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: 108 + addrBoost + rankBoost
		};
	}

	// 6. Playbill theater venue profiles
	if (host === 'playbill.com') {
		const m = pathLow.match(/^\/venue\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesCulturalVenueSlug(m[1], input.name) && !matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) {
			return null;
		}
		return {
			source: 'playbill',
			label: 'Playbill',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			score: 115 + addrBoost + rankBoost
		};
	}

	return null;
}

function classifyCulturalPressCandidate(
	raw: RawContextSearchResult,
	input: Pick<CulturalPressLookupInput, 'name' | 'venueKind' | 'borough' | 'address' | 'isFormer'>,
	rawIndex: number,
	referenceYear?: number
): CulturalPressLink | null {
	const rawUrl = String(raw.url || '').trim();
	const title = String(raw.title || '').trim();
	if (!rawUrl || !title) return null;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
	const pathLow = parsed.pathname.toLowerCase();

	// Explicitly reject email tracking subdomains (e.g. links.newyorker.com, link.newyorker.com) and paginated archives
	if (host.startsWith('links.') || host.startsWith('link.')) return null;
	if (parsed.searchParams.has('page') || parsed.searchParams.has('s')) return null;
	if (/\/page\/\d+\/?$/.test(pathLow)) return null;
	const isVultureVenueTag = host === 'vulture.com' && /^\/tags\/([a-z0-9-]+)\/?$/i.test(pathLow);
	if (!isVultureVenueTag && /\/(?:contributor|author|authors|tag|tags|section|column|by|search)\b/i.test(pathLow)) {
		return null;
	}

	if (hasLocationConflict(title, rawUrl, input.borough)) return null;

	const pubDate = normalizePublishedDate(raw.published_at ?? raw.publishedAt) ?? extractDateFromUrl(rawUrl);
	const recencyBoost = computeRecencyBonus(pubDate, referenceYear);
	const rankBoost = computeRankNudge(rawIndex);
	const addrBoost = addressMatchesCandidate(rawUrl, title, input.address) ? 10 : 0;
	const formerBoost =
		input.isFormer && /\b(?:clos(?:ed|ing|es)|shutter|wrong|end|farewell|dead|obit|last|final|remember)\b/i.test(title)
			? 10
			: 0;

	// 1. NY Times (cultural articles OR exact /topic/<slug> archive fallback)
	if (host === 'nytimes.com') {
		const isArticle = /^\/\d{4}\/\d{2}\/\d{2}\/(?:arts|movies|theater|books|music|nyregion|style|t-magazine|magazine)\/[^?#]+$/i.test(
			pathLow
		);
		const topicMatch = pathLow.match(/^\/topic\/([a-z0-9-]+)\/?$/);
		if (isArticle) {
			if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
			const base = 94;
			return {
				source: 'nytimes',
				label: 'NY Times',
				kindLabel: 'Article',
				url: `${parsed.origin}${parsed.pathname}`,
				title,
				publishedAt: pubDate,
				usefulnessScore: base + recencyBoost + rankBoost + addrBoost + formerBoost
			};
		}
		if (topicMatch && matchesCulturalVenueSlug(topicMatch[1], input.name)) {
			return {
				source: 'nytimes',
				label: 'NY Times',
				kindLabel: 'Archive',
				url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
				title: `${title} — New York Times archive`,
				publishedAt: null,
				usefulnessScore: 78 + rankBoost
			};
		}
		return null;
	}

	// 2. The New Yorker (strictly host === newyorker.com)
	if (host === 'newyorker.com') {
		const okPath = /^\/(?:goings-on-about-town|culture|books|magazine|news)\/[^?#]+$/i.test(pathLow);
		if (!okPath) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		const isGoingsOn = pathLow.startsWith('/goings-on-about-town/');
		return {
			source: 'newyorker',
			label: 'The New Yorker',
			kindLabel: isGoingsOn ? 'Goings On' : 'Feature',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: (isGoingsOn ? 98 : 94) + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 3. Artforum News / Features (distinct from /venue/ schedule pages)
	if (host === 'artforum.com') {
		const okPath = /^\/(?:news|columns|features|events|print)\/[^?#]+$/i.test(pathLow);
		if (!okPath) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		const base = input.venueKind === 'gallery' || input.venueKind === 'museum' ? 95 : 84;
		return {
			source: 'artforum',
			label: 'Artforum',
			kindLabel: 'News',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: base + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 4. Hyperallergic
	if (host === 'hyperallergic.com') {
		if (!/^\/\d+\/[^?#]+$|^\/[a-z0-9-]+\/[^?#]+$/i.test(pathLow)) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		const base = input.venueKind === 'gallery' || input.venueKind === 'museum' ? 93 : 82;
		return {
			source: 'hyperallergic',
			label: 'Hyperallergic',
			kindLabel: 'Review',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: base + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 5. Vulture (New York Magazine culture desk — articles OR exact /tags/<venue> archive fallback)
	if (host === 'vulture.com') {
		const isArticle = /^\/(?:article|\d{4}\/\d{2})\/[^?#]+$/i.test(pathLow);
		const tagMatch = pathLow.match(/^\/tags\/([a-z0-9-]+)\/?$/);
		if (isArticle) {
			if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
			return {
				source: 'vulture',
				label: 'Vulture',
				kindLabel: 'Feature',
				url: `${parsed.origin}${parsed.pathname}`,
				title,
				publishedAt: pubDate,
				usefulnessScore: 90 + recencyBoost + rankBoost + addrBoost + formerBoost
			};
		}
		if (tagMatch && matchesCulturalVenueSlug(tagMatch[1], input.name)) {
			return {
				source: 'vulture',
				label: 'Vulture',
				kindLabel: 'Archive',
				url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
				title: `${input.name} — Vulture coverage`,
				publishedAt: null,
				usefulnessScore: 74 + rankBoost
			};
		}
		return null;
	}

	// 6. Literary Hub (bookstores)
	if (host === 'lithub.com') {
		if (!/^\/[a-z0-9-]+\/?$/i.test(pathLow)) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		const base = input.venueKind === 'bookstore' ? 90 : 80;
		return {
			source: 'lithub',
			label: 'Literary Hub',
			kindLabel: 'Feature',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: base + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 7. BrooklynVegan articles (music / comedy / record shops)
	if (host === 'brooklynvegan.com') {
		if (!/^\/[a-z0-9-]+\/?$/i.test(pathLow)) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		const base = input.venueKind === 'music' || input.venueKind === 'records' || input.venueKind === 'comedy' ? 90 : 80;
		return {
			source: 'brooklynvegan',
			label: 'BrooklynVegan',
			kindLabel: 'Feature',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: base + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 8. Gothamist
	if (host === 'gothamist.com') {
		if (!/^\/(?:arts-entertainment|news|food)\/[^?#]+$/i.test(pathLow)) return null;
		if (!matchesCulturalPressTitleOrSlug(title, pathLow, input.name)) return null;
		return {
			source: 'gothamist',
			label: 'Gothamist',
			kindLabel: 'Article',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			usefulnessScore: 86 + recencyBoost + rankBoost + addrBoost + formerBoost
		};
	}

	// 9. Wikipedia (strictly verified canonical venue entry — useful background fallback, kept behind real journalism)
	if (host === 'en.wikipedia.org') {
		const m = parsed.pathname.match(/^\/wiki\/([^/?#]+)$/);
		if (!m) return null;
		if (/^(?:Category|File|Template|Special|Portal|List_of|Wikipedia|Talk):/i.test(m[1])) return null;
		if (!matchesWikipediaTitle(title, m[1], input.name)) return null;
		const base = input.venueKind === 'bookstore' || input.venueKind === 'museum' ? 66 : 64;
		return {
			source: 'wikipedia',
			label: 'Wikipedia',
			kindLabel: 'Reference',
			url: `${parsed.origin}${parsed.pathname}`,
			title,
			publishedAt: null,
			usefulnessScore: base + rankBoost
		};
	}

	return null;
}

export type CulturalDecisionQuestion =
	| {
			type: 'noul';
			instructions: string;
			criteria: { true: string; false: string };
	  }
	| {
			type: 'score';
			instructions: string;
			criteria: string[];
	  };

export type CulturalDecisionAnswer =
	| { type: 'noul'; noul: number; confidence?: number }
	| { type: 'score'; score: number; confidence?: number }
	| { type: 'choice'; choice: string; confidence?: number };

export type CulturalDecisionRanker = (opts: {
	state: string;
	questions: Record<string, CulturalDecisionQuestion>;
	timeoutMs?: number;
}) => Promise<{ answers: Record<string, CulturalDecisionAnswer>; model?: string }>;

const CULTURAL_VALUE_CRITERIA = [
	'Not useful, off-topic, or wrong venue',
	'Dry encyclopedia or reference stub (e.g. Wikipedia overview — solid context, not exciting journalism)',
	'Routine brief, topic archive page, listing, or minor local news item',
	'Strong cultural criticism, neighborhood feature, or dedicated outlet profile (Artforum, Hyperallergic, Vulture, Literary Hub, BrooklynVegan, NY Times, Gothamist)',
	'Standout critic review or iconic deeply reported feature about this venue (e.g. The New Yorker review/Goings On, flagship NYT/Vulture/Artforum/Hyperallergic feature)'
];

const VENUE_KIND_HUMAN: Record<CulturalVenueKind, string> = {
	gallery: 'art gallery',
	cinema: 'independent cinema',
	music: 'live music / jazz club',
	theater: 'theater / performing arts venue',
	comedy: 'comedy club',
	bookstore: 'independent bookstore',
	records: 'record shop',
	museum: 'museum / cultural institution'
};

function finalizeCulturalPressList(
	candidates: readonly CulturalPressLink[],
	schedule: CulturalScheduleLink | null
): CulturalPressLink[] {
	const bestBySource = new Map<CulturalPressSourceId, CulturalPressLink>();
	for (const item of candidates) {
		if (schedule && schedule.source === item.source && item.url === schedule.url) continue;
		const prev = bestBySource.get(item.source);
		const isBetter =
			!prev ||
			item.usefulnessScore > prev.usefulnessScore ||
			(item.usefulnessScore === prev.usefulnessScore &&
				(item.publishedAt || '') > (prev.publishedAt || ''));
		if (isBetter) bestBySource.set(item.source, item);
	}

	return [...bestBySource.values()]
		.map((item) =>
			schedule && schedule.source === item.source && item.source === 'artforum'
				? { ...item, label: 'Artforum News' }
				: item
		)
		.sort((a, b) => {
			if (b.usefulnessScore !== a.usefulnessScore) return b.usefulnessScore - a.usefulnessScore;
			return (b.publishedAt || '').localeCompare(a.publishedAt || '');
		})
		.slice(0, 4);
}

/**
 * Collects the best deterministic Row 2 schedule link and up to 2 press candidates per source
 * (capped at 10 total) so Decision 2 can reject off-topic mentions and pick the strongest piece per outlet.
 */
export function collectCulturalCandidates(
	results: readonly RawContextSearchResult[],
	input: Pick<CulturalPressLookupInput, 'name' | 'venueKind' | 'borough' | 'address' | 'isFormer'>,
	referenceYear?: number
): { schedule: CulturalScheduleLink | null; pressCandidates: CulturalPressLink[] } {
	let bestSchedule: ScoredCulturalSchedule | null = null;
	const seenUrls = new Set<string>();
	const countBySource = new Map<CulturalPressSourceId, number>();
	const pressCandidates: CulturalPressLink[] = [];

	for (let i = 0; i < results.length; i++) {
		const row = results[i];

		if (!input.isFormer) {
			const sched = classifyScheduleCandidate(row, input, i);
			if (sched) {
				if (!bestSchedule || sched.score > bestSchedule.score) {
					bestSchedule = sched;
				}
				continue;
			}
		}

		const pressHit = classifyCulturalPressCandidate(row, input, i, referenceYear);
		if (!pressHit) continue;
		if (seenUrls.has(pressHit.url)) continue;
		const prevCount = countBySource.get(pressHit.source) ?? 0;
		if (prevCount >= 4 || pressCandidates.length >= 10) continue;
		seenUrls.add(pressHit.url);
		countBySource.set(pressHit.source, prevCount + 1);
		pressCandidates.push(pressHit);
	}

	const schedule: CulturalScheduleLink | null = bestSchedule
		? {
				source: bestSchedule.source,
				label: bestSchedule.label,
				url: bestSchedule.url,
				title: bestSchedule.title
			}
		: null;

	return { schedule, pressCandidates };
}

/**
 * Builds a single-prefill google/gemini-decision-2 plan using ONLY public search-index metadata
 * (publication, title, URL, publish date — zero scraped text) to filter off-topic hits and rank
 * links by genuine reader usefulness (e.g. standout New Yorker/critic reviews well above dry Wikipedia pages).
 */
export function buildCulturalPressDecisionPlan(
	candidates: readonly CulturalPressLink[],
	input: Pick<CulturalPressLookupInput, 'name' | 'venueKind' | 'borough' | 'address' | 'isFormer'>
): { state: string; questions: Record<string, CulturalDecisionQuestion> } {
	const kindLabel = VENUE_KIND_HUMAN[input.venueKind] || input.venueKind;
	const locBits = [input.address, input.borough, 'New York'].filter(Boolean).join(', ');
	const statusNote = input.isFormer ? 'former / closed storefront (archive press mode)' : 'active storefront';
	const lines = [
		`NYC Cultural Storefront: ${input.name} (${kindLabel}; ${locBits}; ${statusNote}).`,
		'Rank these outbound search-index links for a curious visitor looking up this storefront:',
		...candidates.map((c, idx) => {
			const dateStr = c.publishedAt || 'undated';
			return `c${idx} | ${c.label} | ${c.kindLabel} | ${dateStr} | ${c.title} | ${c.url}`;
		})
	];

	const questions: Record<string, CulturalDecisionQuestion> = {};
	for (let i = 0; i < candidates.length; i++) {
		questions[`rel_${i}`] = {
			type: 'noul',
			instructions: input.isFormer
				? `Is c${i} genuinely about the venue ${input.name} itself (its closure, history, legacy, or a notable profile) rather than a review of one unrelated movie/show/artist or a different venue?`
				: `Is c${i} genuinely about the venue ${input.name} itself (a venue review, profile, history, notable exhibition/programming highlight, opening, or cultural significance) rather than a review of one individual movie/album/book that merely played there, a passing mention, or a different place?`,
			criteria: {
				true: `Primarily about ${input.name} itself`,
				false: 'Passing mention, review of one unrelated film/show/book, or a different venue'
			}
		};
		questions[`val_${i}`] = {
			type: 'score',
			instructions: `Rate how interesting and useful c${i} is as an outbound link for a NYC storefront visitor looking up ${input.name}. Standout journalism and reviews (like The New Yorker, NY Times, Vulture, Artforum, Hyperallergic) beat routine briefs, which beat dry reference pages like Wikipedia.`,
			criteria: CULTURAL_VALUE_CRITERIA
		};
	}

	return { state: lines.join('\n'), questions };
}

/**
 * Applies calibrated google/gemini-decision-2 answers to press candidates:
 * - Rejects off-topic hits (`rel_i < 0.50`, or `< 0.70` for Wikipedia)
 * - Rejects low-value non-Wikipedia slop (`val_i < 1.35`)
 * - Ranks surviving links by decision usefulness score (with subtle relevance & recency tie-breaks)
 * - Deduplicates to the single strongest link per publication and caps at 4 links.
 */
export function applyCulturalPressDecisionScores(
	candidates: readonly CulturalPressLink[],
	answers: Record<string, CulturalDecisionAnswer>,
	schedule: CulturalScheduleLink | null
): CulturalPressLink[] {
	const scored: CulturalPressLink[] = [];

	for (let i = 0; i < candidates.length; i++) {
		const cand = candidates[i];
		const rel = answers[`rel_${i}`];
		const val = answers[`val_${i}`];

		const relNoul = rel && rel.type === 'noul' && Number.isFinite(rel.noul) ? rel.noul : null;
		const valScore = val && val.type === 'score' && Number.isFinite(val.score) ? val.score : null;

		if (cand.source === 'wikipedia') {
			if (relNoul !== null && relNoul < 0.7) continue;
		} else {
			if (relNoul !== null && relNoul < 0.5) continue;
			if (valScore !== null && valScore < 1.35) continue;
		}

		if (valScore !== null) {
			// valScore is calibrated 0..4; map to ~0..100 + relevance confidence nudge + tiny deterministic tie-break
			const relAdj = relNoul !== null ? (relNoul - 0.5) * 14 : 0;
			const tieBreak = Math.min(6, Math.max(0, (cand.usefulnessScore - 60) * 0.1));
			const calibrated = Math.round(valScore * 25 + relAdj + tieBreak);
			scored.push({
				...cand,
				usefulnessScore: calibrated
			});
		} else {
			scored.push(cand);
		}
	}

	return finalizeCulturalPressList(scored, schedule);
}

/**
 * Pure deterministic reducer: selects the single best live schedule/exhibitions link
 * (for active venues) and dynamically ranks editorial & reference press links by usefulness score.
 */
export function selectCulturalPressLinks(
	results: readonly RawContextSearchResult[],
	input: Pick<CulturalPressLookupInput, 'name' | 'venueKind' | 'borough' | 'address' | 'isFormer'>,
	referenceYear?: number
): { schedule: CulturalScheduleLink | null; press: CulturalPressLink[] } {
	const { schedule, pressCandidates } = collectCulturalCandidates(results, input, referenceYear);
	return {
		schedule,
		press: finalizeCulturalPressList(pressCandidates, schedule)
	};
}

export async function lookupCulturalPressLinks(
	input: CulturalPressLookupInput,
	opts: {
		apiKey: string;
		fetchImpl?: typeof fetch;
		decisionRanker?: CulturalDecisionRanker;
	}
): Promise<CulturalPressLookupResult> {
	const name = cleanDisplayNameForSearch(input.name);
	if (!name || isSkippedCulturalChain(name)) {
		return {
			configured: true,
			skippedChain: true,
			venueName: name || input.name,
			venueKind: input.venueKind,
			schedule: null,
			press: []
		};
	}

	const apiKey = (opts.apiKey || '').trim();
	if (!apiKey) {
		return {
			configured: false,
			venueName: name,
			venueKind: input.venueKind,
			schedule: null,
			press: []
		};
	}

	const editorialQuery = buildCulturalPressQuery({ ...input, name });
	const editorialDomains = getCulturalEditorialDomainsForKind(input.venueKind);
	const scheduleDomains = getCulturalScheduleDomainsForKind(input.venueKind, Boolean(input.isFormer));
	const scheduleQuery = `"${name}"`;
	const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 10000, 3000), 15000);
	const fetchFn = opts.fetchImpl ?? fetch;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	const runContextSearch = async (
		query: string,
		includeDomains: string[],
		limit: number
	): Promise<RawContextSearchResult[]> => {
		try {
			const res = await fetchFn(CONTEXT_DEV_SEARCH_URL, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${apiKey}`,
					'Content-Type': 'application/json',
					Accept: 'application/json'
				},
				body: JSON.stringify({
					query,
					index: {
						id: 'web',
						languages: ['en'],
						includeDomains,
						excludeDomains: ['links.newyorker.com', 'link.newyorker.com']
					},
					limit,
					timeoutOpts: {
						milliseconds: Math.min(timeoutMs - 500, 12000),
						behavior: 'fail'
					}
				}),
				signal: controller.signal
			});
			if (!res.ok) return [];
			const parsed = (await res.json()) as { results?: RawContextSearchResult[] };
			return Array.isArray(parsed?.results) ? parsed.results : [];
		} catch {
			return [];
		}
	};

	try {
		const [editorialRows, scheduleRows] = await Promise.all([
			runContextSearch(editorialQuery, editorialDomains, 10),
			scheduleDomains.length > 0
				? runContextSearch(scheduleQuery, scheduleDomains, 5)
				: Promise.resolve([] as RawContextSearchResult[])
		]);

		const lookupMeta = {
			name,
			venueKind: input.venueKind,
			borough: input.borough,
			address: input.address,
			isFormer: input.isFormer
		};
		let mergedRows = [...scheduleRows, ...editorialRows];
		let { schedule, pressCandidates } = collectCulturalCandidates(mergedRows, lookupMeta);

		// Wikipedia-only fallback: when Call 1 returns only Wikipedia (or zero editorial press),
		// try one bare-name magazine/newspaper lookup excluding Wikipedia so iconic venues surface real journalism.
		const hasEditorialPress = pressCandidates.some((c) => c.source !== 'wikipedia');
		if (!hasEditorialPress) {
			const nonWikiDomains = editorialDomains.filter((d) => d !== 'en.wikipedia.org');
			if (nonWikiDomains.length > 0) {
				const extraRows = await runContextSearch(`"${name}"`, nonWikiDomains, 8);
				if (extraRows.length > 0) {
					mergedRows = [...mergedRows, ...extraRows];
					const next = collectCulturalCandidates(mergedRows, lookupMeta);
					if (!schedule) schedule = next.schedule;
					pressCandidates = next.pressCandidates;
				}
			}
		}

		let press = finalizeCulturalPressList(pressCandidates, schedule);

		if (opts.decisionRanker && pressCandidates.length > 0) {
			try {
				const plan = buildCulturalPressDecisionPlan(pressCandidates, lookupMeta);
				const dec = await opts.decisionRanker({
					state: plan.state,
					questions: plan.questions,
					timeoutMs: 3500
				});
				if (dec && dec.answers && Object.keys(dec.answers).length > 0) {
					press = applyCulturalPressDecisionScores(pressCandidates, dec.answers, schedule);
				}
			} catch {
				// Graceful fallback to deterministic usefulnessScore
			}
		}

		// If Decision 2 rejected all editorial gig/film-review hits (leaving 0 press) and Wikipedia wasn't in the top-10,
		// fetch a clean canonical Wikipedia fallback so landmark cultural venues still get an authoritative reference link.
		if (press.length === 0 && !pressCandidates.some((c) => c.source === 'wikipedia')) {
			const wikiRows = await runContextSearch(`"${name}"`, ['en.wikipedia.org'], 3);
			if (wikiRows.length > 0) {
				const wikiNext = collectCulturalCandidates(wikiRows, lookupMeta);
				press = finalizeCulturalPressList(wikiNext.pressCandidates, schedule);
			}
		}

		return {
			configured: true,
			venueName: name,
			venueKind: input.venueKind,
			schedule,
			press
		};
	} catch {
		return {
			configured: true,
			venueName: name,
			venueKind: input.venueKind,
			schedule: null,
			press: []
		};
	} finally {
		clearTimeout(timer);
	}
}
