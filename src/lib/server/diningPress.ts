/**
 * Server-only, search-index-only dining press & booking deep-link resolver.
 *
 * Strictly TOS-compliant design:
 * - Uses ONLY `POST https://api.context.dev/v1/search` (search index lookup, 1 credit/10 results).
 * - NEVER calls `/v1/web/scrape` or `/v1/web/crawl`, NEVER requests `highlights`, NEVER stores or
 *   returns article excerpts/ratings/scores, and NEVER feeds publisher text into AI Field Notes.
 * - Returns at most 1 canonical outbound link per publication (ordered strictly with The New York
 *   Times first, followed by The Infatuation, Eater NY, Grub Street, and The New Yorker) plus at
 *   most 1 canonical reservation link (Resy > OpenTable > Tock).
 *
 * Pure module (no SvelteKit virtual imports) so `node --test` can run deterministic unit tests directly.
 */

import type {
	DiningBookingLink,
	DiningBookingSourceId,
	DiningPressLink,
	DiningPressLookupResult,
	DiningPressSourceId
} from '../types';

export const CONTEXT_DEV_SEARCH_URL = 'https://api.context.dev/v1/search';

export const DINING_PRESS_DOMAINS = [
	'nytimes.com',
	'theinfatuation.com',
	'ny.eater.com',
	'grubstreet.com',
	'newyorker.com'
] as const;

export const BAR_PRESS_DOMAIN = 'punchdrink.com';

export const DINING_BOOKING_DOMAINS = [
	'resy.com',
	'sevenrooms.com',
	'opentable.com',
	'exploretock.com'
] as const;

export const DINING_SEARCH_INCLUDE_DOMAINS = [
	...DINING_PRESS_DOMAINS,
	...DINING_BOOKING_DOMAINS
] as const;

/** Strict display order: NY Times first (honoring Pete Wells & NYT Dining), then NYC guides & critics. */
export const PRESS_SOURCE_ORDER: readonly DiningPressSourceId[] = [
	'nytimes',
	'infatuation',
	'eater',
	'grubstreet',
	'newyorker',
	'punch'
];

export const BOOKING_SOURCE_ORDER: readonly DiningBookingSourceId[] = [
	'resy',
	'sevenrooms',
	'opentable',
	'tock'
];

const BAR_VENUE_RE =
	/\b(bar|bars|pub|tavern|cocktail|cocktails|wine\s+bar|wine|lounge|speakeasy|brewery|taproom|spirits|drinks|saloon|ale\s+house|beer\s+hall|izakaya|sake|distillery)\b/i;

export function isBarLikeVenue(name: string, category?: string | null): boolean {
	return BAR_VENUE_RE.test(`${category || ''} ${name || ''}`);
}

export interface DiningPressLookupInput {
	name: string;
	borough?: string | null;
	neighborhood?: string | null;
	category?: string | null;
	/** True for closed/former storefronts: searches press archives only and suppresses booking/Instagram links. */
	isFormer?: boolean;
	/** True when an active dining spot has no official website: allows an Instagram profile fallback link. */
	needInstagram?: boolean;
	timeoutMs?: number;
}

export interface RawContextSearchResult {
	url?: string;
	title?: string;
	description?: string;
	published_at?: string | null;
	publishedAt?: string | null;
}

const SKIP_CHAIN_PATTERNS: readonly RegExp[] = [
	/\bstarbucks\b/i,
	/\bdunkin(?:'|’)?(?:\s+donuts)?\b/i,
	/\bsubway\b/i,
	/\bmcdonald(?:'|’)?s\b/i,
	/\bburger\s+king\b/i,
	/\bwendy(?:'|’)?s\b/i,
	/\btaco\s+bell\b/i,
	/\bkfc\b/i,
	/\bpopeyes\b/i,
	/\bdomino(?:'|’)?s\b/i,
	/\bpapa\s+john(?:'|’)?s\b/i,
	/\bpizza\s+hut\b/i,
	/\bpanera\b/i,
	/\bchipotle\b/i,
	/\bsweetgreen\b/i,
	/\bpret\s+a\s+manger\b/i,
	/\b7[\s-]?eleven\b/i,
	/\bblank\s+street\b/i,
	/\bgregory(?:'|’)?s\s+coffee\b/i,
	/\blittle\s+caesars\b/i,
	/\bwingstop\b/i,
	/\bchick[\s-]?fil[\s-]?a\b/i,
	/\bpanda\s+express\b/i,
	/\btim\s+hortons\b/i,
	/\bbaskin[\s-]?robbins\b/i,
	/\bauntie\s+anne(?:'|’)?s\b/i,
	/\bcinnabon\b/i,
	/\bcarvel\b/i,
	/\bcold\s+stone\b/i,
	/\bjamba\b/i,
	/\bkrispy\s+kreme\b/i,
	/\bfive\s+guys\b/i,
	/\bjersey\s+mike(?:'|’)?s\b/i,
	/\bpotbelly\b/i,
	/\bjust\s+salad\b/i,
	/\bcava\b/i,
	/\bdig\s+inn\b/i,
	/\bparis\s+baguette\b/i,
	/\btous\s+les\s+jours\b/i,
	/\bblue\s+bottle\b/i,
	/\bpeet(?:'|’)?s\s+coffee\b/i,
	/\bcvs\b/i,
	/\bwalgreens\b/i,
	/\bduane\s+reade\b/i
];

const CORPORATE_OR_TRAILING_NOISE = new Set([
	'llc',
	'inc',
	'corp',
	'corporation',
	'ltd',
	'co',
	'company',
	'nyc',
	'ny',
	'new',
	'york',
	'manhattan',
	'brooklyn',
	'queens',
	'bronx',
	'restaurant',
	'restaurants',
	'ristorante',
	'trattoria',
	'osteria',
	'pizzeria',
	'bakery',
	'bakeshop',
	'cafe',
	'coffee',
	'bar',
	'pub',
	'tavern',
	'lounge',
	'bistro',
	'kitchen',
	'grill',
	'diner',
	'deli',
	'eatery',
	'cuisine',
	'dining',
	'house',
	'shop',
	'store',
	'market',
	'group',
	'hospitality'
]);

const ALLOWED_SLUG_QUALIFIERS = new Set([
	'nyc',
	'ny',
	'new',
	'york',
	'city',
	'manhattan',
	'brooklyn',
	'queens',
	'bronx',
	'staten',
	'island',
	'west',
	'east',
	'north',
	'south',
	'village',
	'soho',
	'tribeca',
	'chelsea',
	'midtown',
	'uptown',
	'downtown',
	'harlem',
	'williamsburg',
	'greenpoint',
	'bushwick',
	'dumbo',
	'astoria',
	'flushing',
	'sunnyside',
	'nomad',
	'nolita',
	'les',
	'ues',
	'uws',
	'fidi',
	'flatiron',
	'gramercy',
	'restaurant',
	'bar',
	'cafe',
	'bakery',
	'bistro',
	'kitchen',
	'grill',
	'pub',
	'tavern',
	'lounge',
	'pizzeria',
	'pizza',
	'ramen',
	'sushi',
	'tacos',
	'steakhouse',
	'oyster',
	'wine',
	'coffee',
	'house',
	'room',
	'club',
	'dining',
	'the',
	'at',
	'by',
	'in',
	'of',
	'on',
	'and'
]);

const BOROUGH_KEYWORDS: Record<string, string[]> = {
	manhattan: [
		'manhattan',
		'west village',
		'greenwich village',
		'east village',
		'lower east side',
		'soho',
		'noho',
		'nolita',
		'tribeca',
		'chinatown',
		'chelsea',
		'flatiron',
		'gramercy',
		'nomad',
		'midtown',
		'hell’s kitchen',
		"hell's kitchen",
		'hells kitchen',
		'upper west side',
		'upper east side',
		'harlem',
		'washington heights',
		'inwood',
		'financial district',
		'fidi',
		'murray hill',
		'kips bay',
		'bowery',
		'meatpacking'
	],
	brooklyn: [
		'brooklyn',
		'williamsburg',
		'greenpoint',
		'bushwick',
		'bed-stuy',
		'bedford-stuyvesant',
		'park slope',
		'cobble hill',
		'carroll gardens',
		'boerum hill',
		'brooklyn heights',
		'dumbo',
		'fort greene',
		'clinton hill',
		'crown heights',
		'prospect heights',
		'red hook',
		'gowanus',
		'sunset park',
		'bay ridge',
		'dyker heights',
		'flatbush',
		'ditmas park',
		'sheepshead bay',
		'bensonhurst',
		'brighton beach',
		'coney island'
	],
	queens: [
		'queens',
		'astoria',
		'long island city',
		'sunnyside',
		'woodside',
		'jackson heights',
		'elmhurst',
		'corona',
		'flushing',
		'forest hills',
		'ridgewood',
		'rego park',
		'bayside',
		'jamaica',
		'rockaway',
		'far rockaway',
		'whitestone',
		'glendale',
		'maspeth'
	],
	bronx: [
		'bronx',
		'the bronx',
		'mott haven',
		'riverdale',
		'arthur avenue',
		'belmont',
		'fordham',
		'pelham bay',
		'city island',
		'kingsbridge',
		'longwood',
		'morris park'
	],
	'staten island': ['staten island', 'st. george', 'tompkinsville', 'tottenville', 'new dorp']
};

const NON_NYC_CITIES = [
	'chicago',
	'los angeles',
	'san francisco',
	'london',
	'austin',
	'miami',
	'boston',
	'philadelphia',
	'seattle',
	'washington dc',
	'washington, d.c.',
	'atlanta',
	'denver',
	'houston',
	'dallas',
	'nashville',
	'new orleans',
	'portland',
	'las vegas',
	'paris',
	'tokyo',
	'toronto',
	'montreal',
	'san diego',
	'oakland',
	'berkeley',
	'jersey city',
	'hoboken',
	'montclair',
	'greenwich, ct',
	'westchester',
	'newburgh',
	'hudson valley',
	'hamptons',
	'montauk',
	'sag harbor'
];

export function foldText(input: string): string {
	return String(input || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[’'`]/g, '')
		.replace(/&/g, ' and ')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

export function isSkippedChainName(name: string): boolean {
	const cleaned = String(name || '').trim();
	if (cleaned.length < 2) return true;
	return SKIP_CHAIN_PATTERNS.some((re) => re.test(cleaned));
}

export function cleanDisplayNameForSearch(name: string): string {
	return String(name || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.replace(/\b(?:llc|inc|corp|corporation|ltd)\b\.?/gi, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Extracts normalized full tokens and distinctive core tokens for matching.
 * Example: "Toyo Ramen Bar" -> full: ["toyo", "ramen", "bar"], core: ["toyo", "ramen"].
 * Example: "Echo Lake" -> full: ["echo", "lake"], core: ["echo", "lake"].
 */
export function extractNameTokens(name: string): {
	full: string[];
	core: string[];
	foldedFull: string;
	foldedCore: string;
} {
	const cleaned = cleanDisplayNameForSearch(name);
	const foldedFull = foldText(cleaned);
	const full = foldedFull ? foldedFull.split(' ').filter(Boolean) : [];
	// Strip leading "the" only if other tokens remain
	const withoutLeadingThe = full.length > 1 && full[0] === 'the' ? full.slice(1) : full;
	const strippedTrailing = [...withoutLeadingThe];
	while (strippedTrailing.length > 1 && CORPORATE_OR_TRAILING_NOISE.has(strippedTrailing[strippedTrailing.length - 1])) {
		strippedTrailing.pop();
	}
	const core = strippedTrailing.length > 0 ? strippedTrailing : withoutLeadingThe;
	return {
		full,
		core,
		foldedFull,
		foldedCore: core.join(' ')
	};
}

/**
 * Builds a concise search query calibrated for NYT / Infatuation / Eater / Grub Street /
 * New Yorker / Resy recall.
 *
 * Notice: Omitting street numbers dramatically improves NYT Pete Wells & classic review recall
 * (street addresses rarely appear in NYT headlines/snippets), while outer boroughs include the
 * borough name for sharper disambiguation.
 */
export function buildDiningPressQuery(input: DiningPressLookupInput): string {
	const name = cleanDisplayNameForSearch(input.name);
	const cat = String(input.category || '').toLowerCase();
	const kindWord = /\bbakery|bake|pastry|bagel|donut\b/.test(cat)
		? 'bakery'
		: /\bbar|pub|tavern|cocktail|wine|lounge\b/.test(cat)
			? 'bar'
			: /\bcafe|coffee|tea\b/.test(cat)
				? 'cafe'
				: 'restaurant';

	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';

	return `"${name}" ${loc} ${kindWord} review`;
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(haystackFolded: string, phraseFolded: string): boolean {
	if (!haystackFolded || !phraseFolded) return false;
	const re = new RegExp(`(?:^|\\s)${escapeRegExp(phraseFolded)}(?:\\s|$)`);
	return re.test(haystackFolded);
}

/**
 * Strict matcher for dedicated entity slugs (`/reviews/<slug>`, `/venue/<id>/<slug>`, `/venues/<slug>`, `/r/<slug>`).
 * Prevents fuzzy lookalikes like `teo` matching `Toyo Ramen Bar` or `joes-pizza` matching `Jamaica Pizza`.
 */
export function matchesEntitySlug(slug: string, name: string): boolean {
	const slugFolded = foldText(slug.replace(/-/g, ' '));
	if (!slugFolded) return false;
	const slugTokens = slugFolded.split(' ').filter(Boolean);
	const { full, core } = extractNameTokens(name);
	if (core.length === 0) return false;

	const slugNoThe = slugTokens.length > 1 && slugTokens[0] === 'the' ? slugTokens.slice(1) : slugTokens;

	// Helper: check if `targetTokens` matches `slugTokens` contiguously, with any leftover tokens
	// limited to benign location/type qualifiers (e.g., "-bar", "-nyc", "-brooklyn").
	const checkMatch = (candidateSlugTokens: string[], targetTokens: string[]): boolean => {
		if (targetTokens.length === 0 || candidateSlugTokens.length < targetTokens.length) return false;
		// Find contiguous match starting at index 0 (or after "the")
		let startIdx = -1;
		for (let i = 0; i <= candidateSlugTokens.length - targetTokens.length; i++) {
			let ok = true;
			for (let j = 0; j < targetTokens.length; j++) {
				if (candidateSlugTokens[i + j] !== targetTokens[j]) {
					ok = false;
					break;
				}
			}
			if (ok) {
				startIdx = i;
				break;
			}
		}
		if (startIdx < 0) return false;
		const extras = [
			...candidateSlugTokens.slice(0, startIdx),
			...candidateSlugTokens.slice(startIdx + targetTokens.length)
		];
		// Every extra token in a dedicated review/venue slug must be a known benign qualifier
		// (e.g. "bar", "nyc", "brooklyn", "west-village") and at most 3 extras.
		if (extras.length > 3) return false;
		return extras.every((tok) => ALLOWED_SLUG_QUALIFIERS.has(tok) || /^\d+$/.test(tok));
	};

	// First try full tokens (minus leading "the"), then core tokens.
	const fullNoThe = full.length > 1 && full[0] === 'the' ? full.slice(1) : full;
	if (checkMatch(slugNoThe, fullNoThe) || checkMatch(slugTokens, full)) return true;

	// Only allow core-token fallback when core has strong specificity (>= 4 chars total or >= 2 tokens)
	// AND slug doesn't contradict an explicit non-generic token from full.
	const coreCharLen = core.join('').length;
	if (coreCharLen >= 4 || core.length >= 2) {
		// Make sure we didn't drop a distinctive cuisine/word that disagrees with the slug
		// e.g. "Toyo Ramen Bar" has full=["toyo","ramen","bar"], core=["toyo","ramen"] -> won't match "toyo-sushi"
		if (checkMatch(slugNoThe, core) || checkMatch(slugTokens, core)) return true;
	}

	// Apostrophe-hyphenated slugs (e.g. "joe-s-pizza" -> "joes-pizza", "baby-s-all-right" -> "babys-all-right")
	const despaceSlug = slug.toLowerCase().replace(/-s(?=-|$)/g, 's');
	if (despaceSlug !== slug.toLowerCase()) {
		return matchesEntitySlug(despaceSlug, name);
	}
	return false;
}

/**
 * Strict matcher for editorial articles (NYT, Eater dining-report/news, Grub Street, New Yorker).
 * Requires the full/core restaurant name as a whole phrase in the page title OR URL slug.
 */
export function matchesArticleTitleOrSlug(title: string, urlPath: string, name: string): boolean {
	const { full, core, foldedFull, foldedCore } = extractNameTokens(name);
	if (core.length === 0) return false;

	const titleFolded = foldText(title);
	const titleNoPossessive = foldText(title.replace(/['’]s\b/gi, ''));
	const slugSegment = urlPath.replace(/\.html?$/i, '').split('/').filter(Boolean).pop() || '';
	const slugFolded = foldText(slugSegment.replace(/-/g, ' '));
	const slugDespace = foldText(slugSegment.replace(/-s(?=-|$)/gi, 's').replace(/-/g, ' '));

	// Guard against ultra-short ambiguous 1-word names matching unrelated words
	const coreNoThe = core.length > 1 && core[0] === 'the' ? core.slice(1) : core;
	const fullNoThe = full.length > 1 && full[0] === 'the' ? full.slice(1) : full;

	const candidates = new Set<string>();
	if (foldedFull.length >= 3) candidates.add(foldedFull);
	if (fullNoThe.join(' ').length >= 3) candidates.add(fullNoThe.join(' '));
	if (coreNoThe.join(' ').length >= 4 || coreNoThe.length >= 2) candidates.add(coreNoThe.join(' '));
	if (foldedCore.length >= 4 || core.length >= 2) candidates.add(foldedCore);

	// Reject generic single-word common nouns if someone's DBA boiled down to e.g. "pizza" or "bistro"
	const genericOnly = new Set(['pizza', 'deli', 'cafe', 'bar', 'bistro', 'grill', 'kitchen', 'bakery', 'sushi', 'ramen', 'tacos', 'pub']);
	for (const phrase of candidates) {
		if (genericOnly.has(phrase)) continue;
		if (
			containsWholePhrase(titleFolded, phrase) ||
			containsWholePhrase(titleNoPossessive, phrase) ||
			containsWholePhrase(slugFolded, phrase) ||
			containsWholePhrase(slugDespace, phrase)
		) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether a title or URL explicitly places the restaurant in a conflicting NYC borough
 * or outside New York City entirely.
 */
export function hasLocationConflict(title: string, url: string, expectedBorough?: string | null): boolean {
	const combined = `${title} ${url.replace(/[-/_]/g, ' ')}`.toLowerCase();

	// Reject explicit non-NYC city reviews/listings (e.g. OpenTable Chicago or Infatuation London)
	for (const city of NON_NYC_CITIES) {
		const re = new RegExp(`(?:^|[^a-z])${escapeRegExp(city)}(?:$|[^a-z])`, 'i');
		if (re.test(combined)) {
			// Allow if the text also explicitly says New York / NYC / expected borough (e.g., "Paris-style bistro in New York")
			if (!/\b(?:new york|nyc|manhattan|brooklyn|queens|bronx|staten island)\b/i.test(combined)) {
				return true;
			}
			// For booking URLs, never tolerate a non-NYC city in the URL path itself
			if (/resy\.com|sevenrooms\.com|opentable\.com|exploretock\.com/i.test(url) && re.test(url.toLowerCase())) {
				return true;
			}
		}
	}

	const expected = String(expectedBorough || '').trim().toLowerCase();
	if (!expected || !BOROUGH_KEYWORDS[expected]) return false;

	// If expected borough or one of its neighborhoods is explicitly mentioned, no conflict.
	const expectedHits = BOROUGH_KEYWORDS[expected].some((kw) =>
		new RegExp(`(?:^|[^a-z])${escapeRegExp(kw)}(?:$|[^a-z])`, 'i').test(combined)
	);
	if (expectedHits) return false;

	// Otherwise, if a DIFFERENT NYC borough/neighborhood is explicitly named in the title, reject!
	const titleLow = title.toLowerCase();
	for (const [boro, kws] of Object.entries(BOROUGH_KEYWORDS)) {
		if (boro === expected) continue;
		for (const kw of kws) {
			if (new RegExp(`(?:^|[^a-z])${escapeRegExp(kw)}(?:$|[^a-z])`, 'i').test(titleLow)) {
				return true;
			}
		}
	}
	return false;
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

interface ScoredPressCandidate extends DiningPressLink {
	score: number;
}

interface ScoredBookingCandidate extends DiningBookingLink {
	score: number;
}

function classifyPressCandidate(
	raw: RawContextSearchResult,
	name: string,
	borough?: string | null
): ScoredPressCandidate | null {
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
	const path = parsed.pathname;
	const pathLow = path.toLowerCase();

	// Never accept paginated archive/tag/contributor/search pages
	if (parsed.searchParams.has('page') || parsed.searchParams.has('s')) return null;
	if (/\/page\/\d+\/?$/i.test(pathLow)) return null;
	if (/\/(?:contributor|author|authors|tag|tags|topic|topics|section|column|by|search|neighborhoods|cuisines|perfect-for)\b/i.test(pathLow)) {
		return null;
	}

	if (hasLocationConflict(title, rawUrl, borough)) return null;

	const pubDate = normalizePublishedDate(raw.published_at ?? raw.publishedAt) ?? extractDateFromUrl(rawUrl);

	// 1. The New York Times (Priority #1)
	if (host === 'nytimes.com') {
		// Only dining articles/reviews — exclude cooking.nytimes.com, recipes, generic lists
		if (!/^\/\d{4}\/\d{2}\/\d{2}\/dining\/[^?#]+$/i.test(pathLow)) return null;
		if (!matchesArticleTitleOrSlug(title, pathLow, name)) return null;
		const isReview = /\breview\b/i.test(pathLow) || /\breview\b/i.test(title);
		const isPeteWells = /pete[- ]wells/i.test(pathLow) || /pete\s+wells/i.test(title);
		return {
			source: 'nytimes',
			label: 'NY Times',
			kindLabel: isReview ? 'Review' : 'Dining',
			url: `${parsed.origin}${parsed.pathname}`,
			title,
			publishedAt: pubDate,
			score: (isReview ? 100 : 80) + (isPeteWells ? 5 : 0)
		};
	}

	// 2. The Infatuation
	if (host === 'theinfatuation.com') {
		const m = pathLow.match(/^\/new-york\/reviews\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesEntitySlug(m[1], name)) return null;
		return {
			source: 'infatuation',
			label: 'The Infatuation',
			kindLabel: 'Review',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			score: 100
		};
	}

	// 3. Eater NY
	if (host === 'ny.eater.com') {
		// 3a. Dedicated Eater Venue profile
		const venueMatch = pathLow.match(/^\/venue\/\d+\/([a-z0-9-]+)\/?$/);
		if (venueMatch) {
			if (!matchesEntitySlug(venueMatch[1], name)) return null;
			return {
				source: 'eater',
				label: 'Eater NY',
				kindLabel: 'Venue',
				url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
				title,
				publishedAt: pubDate,
				score: 75
			};
		}
		// 3b. Dedicated Dining Report / News / Feature article
		const isArticle = /^\/(?:dining-report|dining-out|dining-out-in-ny|news|restaurant-openings|restaurant-closings|\d{4}\/\d{1,2}\/\d{1,2})\/[^?#]+$/i.test(
			pathLow
		);
		if (!isArticle) return null;
		if (!matchesArticleTitleOrSlug(title, pathLow, name)) return null;
		const isReport = pathLow.startsWith('/dining-report/') || /\breview\b/i.test(title) || /\breview\b/i.test(pathLow);
		return {
			source: 'eater',
			label: 'Eater NY',
			kindLabel: isReport ? 'Dining Report' : 'Article',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			score: isReport ? 100 : 88
		};
	}

	// 4. Grub Street (New York Magazine)
	if (host === 'grubstreet.com') {
		if (!/^\/(?:article|\d{4}\/\d{2})\/[^?#]+$/i.test(pathLow)) return null;
		if (!matchesArticleTitleOrSlug(title, pathLow, name)) return null;
		const isReview = /\breview\b/i.test(pathLow) || /\breview\b/i.test(title);
		return {
			source: 'grubstreet',
			label: 'Grub Street',
			kindLabel: isReview ? 'Review' : 'Article',
			url: `${parsed.origin}${parsed.pathname}`,
			title,
			publishedAt: pubDate,
			score: isReview ? 100 : 85
		};
	}

	// 5. The New Yorker (Tables for Two / Magazine)
	if (host === 'newyorker.com') {
		const isTablesForTwo = pathLow.startsWith('/culture/tables-for-two/');
		const isMagazine = /^\/magazine\/\d{4}\/\d{2}\/\d{2}\//.test(pathLow);
		if (!isTablesForTwo && !isMagazine) return null;
		if (!matchesArticleTitleOrSlug(title, pathLow, name)) return null;
		return {
			source: 'newyorker',
			label: 'The New Yorker',
			kindLabel: isTablesForTwo ? 'Tables for Two' : 'Review',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			score: isTablesForTwo ? 100 : 85
		};
	}

	// 6. Punch (cocktail bars, wine bars, lounges)
	if (host === 'punchdrink.com') {
		const isPunchArticle = /^\/(?:articles|venues)\/[a-z0-9-]+\/?$/i.test(pathLow);
		if (!isPunchArticle) return null;
		if (!matchesArticleTitleOrSlug(title, pathLow, name)) return null;
		return {
			source: 'punch',
			label: 'Punch',
			kindLabel: pathLow.startsWith('/venues/') ? 'Bar Guide' : 'Feature',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			title,
			publishedAt: pubDate,
			score: pathLow.startsWith('/venues/') ? 95 : 88
		};
	}

	return null;
}

const SEVENROOMS_NON_NYC_SUFFIX_RE =
	/(?:lv|lasvegas|miami|dallas|london|riyadh|riviera|hongkong|hk|dubai|chicago|austin|boston|dc|nashville|palmbeach|westpalm|wynwood|toronto|paris|tokyo|la|sf|seattle|atlanta|denver|houston|vegas|malibu|aspen|boca|doha|abudhabi)$/;

const SEVENROOMS_NYC_SUFFIXES = new Set([
	'',
	'ny',
	'nyc',
	'newyork',
	'newyorkcity',
	'manhattan',
	'brooklyn',
	'bk',
	'queens',
	'soho',
	'tribeca',
	'westvillage',
	'eastvillage',
	'midtown',
	'restaurant',
	'bar',
	'bistro',
	'nyc1',
	'ny1'
]);

export function matchesCompactVenueSlug(slug: string, name: string): boolean {
	const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9]/g, '');
	if (!cleanSlug || cleanSlug.length < 2) return false;
	if (SEVENROOMS_NON_NYC_SUFFIX_RE.test(cleanSlug)) return false;

	const { full, core } = extractNameTokens(name);
	const fullNoThe = full.length > 1 && full[0] === 'the' ? full.slice(1) : full;
	const candidates = [
		full.join(''),
		fullNoThe.join(''),
		core.join('')
	].filter((c) => c.length >= 3);

	for (const base of candidates) {
		if (!cleanSlug.startsWith(base)) continue;
		const rest = cleanSlug.slice(base.length);
		if (SEVENROOMS_NYC_SUFFIXES.has(rest)) return true;
	}
	return false;
}

const OPENTABLE_RESERVED_SLUGS = new Set([
	'r',
	's',
	'c',
	'metro',
	'landmark',
	'neighborhood',
	'cuisine',
	'start',
	'about',
	'promo',
	'features',
	'blog',
	'press',
	'new-york-restaurant-listings',
	'manhattan-restaurants',
	'brooklyn-restaurants',
	'queens-restaurants'
]);

function classifyBookingCandidate(
	raw: RawContextSearchResult,
	name: string,
	borough?: string | null
): ScoredBookingCandidate | null {
	const rawUrl = String(raw.url || '').trim();
	const title = String(raw.title || '').trim();
	if (!rawUrl) return null;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
	const pathLow = parsed.pathname.toLowerCase();

	if (hasLocationConflict(title, rawUrl, borough)) return null;

	// 1. Resy (strictly NYC city path)
	if (host === 'resy.com') {
		const m = pathLow.match(/^\/cities\/(?:ny|nyc|new-york-ny)\/venues\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesEntitySlug(m[1], name)) return null;
		return {
			source: 'resy',
			label: 'Resy',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			score: 100
		};
	}

	// 2. SevenRooms (/reservations/<slug> or /explore/<slug>/reservations/...)
	if (host === 'sevenrooms.com') {
		const m =
			pathLow.match(/^\/reservations\/([a-z0-9-]+)\/?$/) ||
			pathLow.match(/^\/explore\/([a-z0-9-]+)\/reservations(?:\/|$)/);
		if (!m) return null;
		const slug = m[1];
		if (SEVENROOMS_NON_NYC_SUFFIX_RE.test(slug.replace(/-/g, ''))) return null;
		if (!matchesEntitySlug(slug, name) && !matchesCompactVenueSlug(slug, name)) return null;
		// Reject if title explicitly names a non-NYC location (e.g. "Carbone Las Vegas", "Carbone Riviera")
		if (/\b(?:las\s+vegas|riviera|dallas|miami|london|riyadh|hong\s+kong|dubai|doha|palm\s+beach|wynwood|nashville)\b/i.test(title)) {
			return null;
		}
		return {
			source: 'sevenrooms',
			label: 'SevenRooms',
			url: `https://www.sevenrooms.com/reservations/${slug}`,
			score: 92
		};
	}

	// 3. OpenTable (/r/<slug> or legacy top-level /<slug> like opentable.com/pastis)
	if (host === 'opentable.com') {
		const rMatch = pathLow.match(/^\/r\/([a-z0-9-]+)\/?$/);
		const topMatch = !rMatch ? pathLow.match(/^\/([a-z0-9-]+)\/?$/) : null;
		const slug = rMatch?.[1] || (topMatch && !OPENTABLE_RESERVED_SLUGS.has(topMatch[1]) ? topMatch[1] : null);
		if (!slug) return null;
		if (!matchesEntitySlug(slug, name)) return null;
		return {
			source: 'opentable',
			label: 'OpenTable',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			score: rMatch ? 85 : 80
		};
	}

	// 4. Tock
	if (host === 'exploretock.com') {
		const m = pathLow.match(/^\/([a-z0-9-]+)\/?$/);
		if (!m) return null;
		if (!matchesEntitySlug(m[1], name) && !matchesCompactVenueSlug(m[1], name)) return null;
		return {
			source: 'tock',
			label: 'Tock',
			url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
			score: 78
		};
	}

	return null;
}

const INSTAGRAM_RESERVED_PATHS = new Set([
	'p',
	'reel',
	'reels',
	'stories',
	'explore',
	'popular',
	'tags',
	'tv',
	'accounts',
	'about',
	'legal',
	'developer',
	'direct',
	'directory'
]);

const INSTAGRAM_HANDLE_SUFFIXES = new Set([
	'',
	'nyc',
	'ny',
	'newyork',
	'bk',
	'bklyn',
	'brooklyn',
	'queens',
	'manhattan',
	'bronx',
	'bakery',
	'bakeshop',
	'bar',
	'cafe',
	'coffee',
	'restaurant',
	'kitchen',
	'pizza',
	'pizzeria',
	'bistro',
	'dining',
	'eats',
	'food',
	'official',
	'the',
	'shop'
]);

/**
 * Strict matcher for official restaurant Instagram profiles (`https://www.instagram.com/<handle>/`).
 * Rejects individual posts/reels/explore pages and requires handle or profile title match.
 */
export function classifyInstagramCandidate(
	raw: RawContextSearchResult,
	name: string,
	borough?: string | null
): string | null {
	const rawUrl = String(raw.url || '').trim();
	const title = String(raw.title || '').trim();
	if (!rawUrl) return null;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
	if (host !== 'instagram.com') return null;

	const m = parsed.pathname.match(/^\/([a-zA-Z0-9._]{2,30})\/?$/);
	if (!m) return null;
	const handle = m[1].toLowerCase();
	if (INSTAGRAM_RESERVED_PATHS.has(handle)) return null;
	if (hasLocationConflict(title, rawUrl, borough)) return null;

	const handleCompact = handle.replace(/[._]/g, '');
	const { full, core } = extractNameTokens(name);
	const fullNoThe = full.length > 1 && full[0] === 'the' ? full.slice(1) : full;
	const bases = [full.join(''), fullNoThe.join(''), core.join('')].filter((b) => b.length >= 4);

	let handleMatches = false;
	for (const base of bases) {
		if (handleCompact === base) {
			handleMatches = true;
			break;
		}
		if (handleCompact.startsWith(base)) {
			const tail = handleCompact.slice(base.length);
			if (INSTAGRAM_HANDLE_SUFFIXES.has(tail)) {
				handleMatches = true;
				break;
			}
		}
	}

	// Also allow match when Instagram profile title explicitly starts with the restaurant name + (@handle)
	const titleMatches =
		Boolean(title) &&
		/\(@[a-z0-9._]+\)/i.test(title) &&
		matchesArticleTitleOrSlug(title.split('(@')[0] || title, '', name);

	if (!handleMatches && !titleMatches) return null;
	return `https://www.instagram.com/${m[1]}/`;
}

export type PressDecisionQuestion =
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

export type PressDecisionAnswer =
	| { type: 'noul'; noul: number; confidence?: number }
	| { type: 'score'; score: number; confidence?: number }
	| { type: 'choice'; choice: string; confidence?: number };

export type PressDecisionRanker = (opts: {
	state: string;
	questions: Record<string, PressDecisionQuestion>;
	timeoutMs?: number;
}) => Promise<{ answers: Record<string, PressDecisionAnswer>; model?: string }>;

const DINING_VALUE_CRITERIA = [
	'Slop, off-topic, wrong restaurant, recipe, or passing mention',
	'Thin brief, generic citywide roundup/listicle, or very minor old blurb',
	'Solid guide listing or straightforward opening/closing report',
	'Strong dedicated critic review or in-depth feature (The Infatuation review, Eater review/feature, Grub Street profile, Punch bar feature)',
	'Flagship critic review or iconic journalism dedicated to this restaurant (NY Times Pete Wells / star review, The New Yorker Tables for Two, landmark magazine feature)'
];

const NON_NYT_DINING_DOMAINS = [
	'theinfatuation.com',
	'ny.eater.com',
	'grubstreet.com',
	'newyorker.com'
] as const;

/**
 * Collects up to 3 verified press candidates per publication (max 12 total, deduped by URL)
 * alongside the best booking link and optional Instagram profile, so Decision 2 can reject
 * passing mentions/roundups and pick the single strongest review per publication.
 */
export function collectDiningPressCandidates(
	results: readonly RawContextSearchResult[],
	input: Pick<DiningPressLookupInput, 'name' | 'borough'>
): {
	pressCandidates: ScoredPressCandidate[];
	booking: DiningBookingLink | null;
	instagram: string | null;
} {
	const seenUrls = new Set<string>();
	const countBySource = new Map<DiningPressSourceId, number>();
	const pressCandidates: ScoredPressCandidate[] = [];
	const bestBookingBySource = new Map<DiningBookingSourceId, ScoredBookingCandidate>();
	let instagram: string | null = null;

	for (const row of results) {
		const pressHit = classifyPressCandidate(row, input.name, input.borough);
		if (pressHit) {
			if (!seenUrls.has(pressHit.url)) {
				const prevCount = countBySource.get(pressHit.source) ?? 0;
				if (prevCount < 3 && pressCandidates.length < 12) {
					seenUrls.add(pressHit.url);
					countBySource.set(pressHit.source, prevCount + 1);
					pressCandidates.push(pressHit);
				}
			}
			continue;
		}

		const bookingHit = classifyBookingCandidate(row, input.name, input.borough);
		if (bookingHit) {
			const prev = bestBookingBySource.get(bookingHit.source);
			if (!prev || bookingHit.score > prev.score) {
				bestBookingBySource.set(bookingHit.source, bookingHit);
			}
			continue;
		}

		if (!instagram) {
			instagram = classifyInstagramCandidate(row, input.name, input.borough);
		}
	}

	let booking: DiningBookingLink | null = null;
	for (const src of BOOKING_SOURCE_ORDER) {
		const item = bestBookingBySource.get(src);
		if (item) {
			booking = {
				source: item.source,
				label: item.label,
				url: item.url
			};
			break;
		}
	}

	return { pressCandidates, booking, instagram };
}

function finalizeDeterministicDiningPress(candidates: readonly ScoredPressCandidate[]): DiningPressLink[] {
	const bestBySource = new Map<DiningPressSourceId, ScoredPressCandidate>();
	for (const pressHit of candidates) {
		const prev = bestBySource.get(pressHit.source);
		const isBetter =
			!prev ||
			pressHit.score > prev.score ||
			(pressHit.score === prev.score &&
				(pressHit.publishedAt || '') > (prev.publishedAt || ''));
		if (isBetter) bestBySource.set(pressHit.source, pressHit);
	}

	const press: DiningPressLink[] = [];
	for (const src of PRESS_SOURCE_ORDER) {
		const item = bestBySource.get(src);
		if (item) {
			press.push({
				source: item.source,
				label: item.label,
				kindLabel: item.kindLabel,
				url: item.url,
				title: item.title,
				publishedAt: item.publishedAt
			});
		}
	}
	return press;
}

/**
 * Builds a single-prefill google/gemini-decision-2 anti-slop evaluation plan using ONLY public
 * search-index metadata (publication, title, URL, date — zero scraped text).
 */
export function buildDiningPressDecisionPlan(
	candidates: readonly DiningPressLink[],
	input: Pick<DiningPressLookupInput, 'name' | 'borough' | 'category' | 'isFormer'>
): { state: string; questions: Record<string, PressDecisionQuestion> } {
	const locBits = [input.borough || 'New York City', input.category || 'restaurant'].filter(Boolean).join(', ');
	const statusNote = input.isFormer ? 'former / closed restaurant (archive press mode)' : 'active NYC restaurant/bar';
	const lines = [
		`NYC Restaurant/Bar: ${input.name} (${locBits}; ${statusNote}).`,
		'Evaluate these search-index links strictly to eliminate link slop (passing mentions, roundups, recipes, chef-alumni spin-offs, or wrong venues) and pick the best review/feature per publication:',
		...candidates.map((c, idx) => {
			const dateStr = c.publishedAt || 'undated';
			return `c${idx} | ${c.label} | ${c.kindLabel} | ${dateStr} | ${c.title} | ${c.url}`;
		})
	];

	const questions: Record<string, PressDecisionQuestion> = {};
	for (let i = 0; i < candidates.length; i++) {
		questions[`rel_${i}`] = {
			type: 'noul',
			instructions: input.isFormer
				? `Is c${i} specifically about the NYC restaurant/bar ${input.name} itself (its closing, review, legacy, or profile) rather than a passing mention, recipe, chef spin-off elsewhere, or a different restaurant?`
				: `Is c${i} specifically about the NYC restaurant/bar ${input.name} itself (a dedicated critic review, guide review, profile, or opening/feature about ${input.name}) rather than a passing mention, a generic citywide roundup, a recipe, a former-chef spin-off, or a non-NYC outpost?`,
			criteria: {
				true: `Dedicated review, guide entry, or feature specifically about ${input.name} in NYC`,
				false: 'Passing mention, generic roundup, recipe, chef spin-off, or wrong/non-NYC venue'
			}
		};
		questions[`val_${i}`] = {
			type: 'score',
			instructions: `Rate how valuable and authoritative c${i} is for someone standing outside ${input.name} in NYC. Dedicated critic reviews (NY Times Pete Wells / star reviews, The New Yorker Tables for Two, full Infatuation/Eater/Grub Street/Punch reviews) score highest; generic roundups or passing mentions score 0-1.`,
			criteria: DINING_VALUE_CRITERIA
		};
	}

	return { state: lines.join('\n'), questions };
}

/**
 * Applies calibrated Decision 2 anti-slop filtering and ranking for restaurants:
 * - Drops link slop (`rel_i < 0.50` OR `val_i < 1.35`)
 * - Picks the single strongest article per publication (e.g. Pete Wells review over brief)
 * - Keeps NY Times ALWAYS pinned #1 whenever NYT survives, and dynamically ranks remaining
 *   outlets (Infatuation, Eater NY, Grub Street, New Yorker, Punch) by usefulness behind it.
 */
export function applyDiningPressDecisionScores(
	candidates: readonly ScoredPressCandidate[],
	answers: Record<string, PressDecisionAnswer>
): DiningPressLink[] {
	const bestBySource = new Map<DiningPressSourceId, { item: DiningPressLink; rankScore: number }>();

	for (let i = 0; i < candidates.length; i++) {
		const cand = candidates[i];
		const rel = answers[`rel_${i}`];
		const val = answers[`val_${i}`];

		const relNoul = rel && rel.type === 'noul' && Number.isFinite(rel.noul) ? rel.noul : null;
		const valScore = val && val.type === 'score' && Number.isFinite(val.score) ? val.score : null;

		// Strict anti-slop gates: empty is always better than weak filler or off-topic mentions
		if (relNoul !== null && relNoul < 0.5) continue;
		if (valScore !== null && valScore < 1.35) continue;

		const rankScore =
			valScore !== null
				? valScore * 25 + (relNoul !== null ? (relNoul - 0.5) * 14 : 0) + Math.min(4, cand.score * 0.03)
				: cand.score;

		const prev = bestBySource.get(cand.source);
		if (
			!prev ||
			rankScore > prev.rankScore ||
			(rankScore === prev.rankScore && (cand.publishedAt || '') > (prev.item.publishedAt || ''))
		) {
			bestBySource.set(cand.source, {
				item: {
					source: cand.source,
					label: cand.label,
					kindLabel: cand.kindLabel,
					url: cand.url,
					title: cand.title,
					publishedAt: cand.publishedAt
				},
				rankScore
			});
		}
	}

	const entries = [...bestBySource.values()];
	entries.sort((a, b) => {
		// Preserve Pete Wells / NYT-first preference for restaurants whenever NYT survives the anti-slop gate
		if (a.item.source === 'nytimes' && b.item.source !== 'nytimes') return -1;
		if (b.item.source === 'nytimes' && a.item.source !== 'nytimes') return 1;
		if (Math.abs(b.rankScore - a.rankScore) > 0.5) return b.rankScore - a.rankScore;
		return PRESS_SOURCE_ORDER.indexOf(a.item.source) - PRESS_SOURCE_ORDER.indexOf(b.item.source);
	});

	return entries.map((e) => e.item);
}

/**
 * Pure deterministic reducer: takes raw Context.dev search index rows (never scraped content)
 * and selects at most 1 verified canonical link per publication (ordered strictly with
 * NY Times first), at most 1 verified booking platform link, and an optional Instagram profile.
 */
export function selectDiningPressLinks(
	results: readonly RawContextSearchResult[],
	input: Pick<DiningPressLookupInput, 'name' | 'borough'>
): { press: DiningPressLink[]; booking: DiningBookingLink | null; instagram: string | null } {
	const { pressCandidates, booking, instagram } = collectDiningPressCandidates(results, input);
	return {
		press: finalizeDeterministicDiningPress(pressCandidates),
		booking,
		instagram
	};
}

export function buildDiningBookingQuery(input: DiningPressLookupInput): string {
	const name = cleanDisplayNameForSearch(input.name);
	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';
	return `"${name}" ${loc} reservations`;
}

export function buildDiningInstagramQuery(input: DiningPressLookupInput): string {
	const name = cleanDisplayNameForSearch(input.name);
	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';
	return `"${name}" ${loc}`;
}

export async function lookupDiningPressLinks(
	input: DiningPressLookupInput,
	opts: {
		apiKey: string;
		fetchImpl?: typeof fetch;
		decisionRanker?: PressDecisionRanker;
	}
): Promise<DiningPressLookupResult> {
	const name = cleanDisplayNameForSearch(input.name);
	if (!name || isSkippedChainName(name)) {
		return {
			configured: true,
			skippedChain: true,
			restaurantName: name || input.name,
			press: [],
			booking: null,
			instagram: null
		};
	}

	const apiKey = (opts.apiKey || '').trim();
	if (!apiKey) {
		return {
			configured: false,
			restaurantName: name,
			press: [],
			booking: null,
			instagram: null
		};
	}

	const isFormer = Boolean(input.isFormer);
	const needInstagram = !isFormer && Boolean(input.needInstagram);
	const includePunch = isBarLikeVenue(name, input.category);

	const primaryDomains: string[] = [
		...DINING_PRESS_DOMAINS,
		...(includePunch ? [BAR_PRESS_DOMAIN] : []),
		...(isFormer ? [] : DINING_BOOKING_DOMAINS)
	];

	const query = buildDiningPressQuery({ ...input, name });
	const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 10000, 3000), 15000);
	const fetchFn = opts.fetchImpl ?? fetch;

const EXCLUDED_DINING_SUBDOMAINS = [
	'blog.resy.com',
	'stories.opentable.com',
	'blog.exploretock.com',
	'links.newyorker.com',
	'link.newyorker.com'
] as const;

	const runSearch = async (
		q: string,
		domains: readonly string[],
		limit: number,
		excludeDomains: readonly string[] = EXCLUDED_DINING_SUBDOMAINS
	): Promise<RawContextSearchResult[] | null> => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const res = await fetchFn(CONTEXT_DEV_SEARCH_URL, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${apiKey}`,
					'Content-Type': 'application/json',
					Accept: 'application/json'
				},
				body: JSON.stringify({
					query: q,
					index: {
						id: 'web',
						languages: ['en'],
						includeDomains: [...domains],
						...(excludeDomains.length > 0 ? { excludeDomains: [...excludeDomains] } : {})
					},
					limit,
					timeoutOpts: {
						milliseconds: Math.min(timeoutMs - 500, 12000),
						behavior: 'fail'
					}
				}),
				signal: controller.signal
			});
			if (!res.ok) return null;
			const parsed = (await res.json()) as { results?: RawContextSearchResult[] };
			return Array.isArray(parsed?.results) ? parsed.results : [];
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
		}
	};

	const rows = await runSearch(query, primaryDomains, 10);
	if (!rows) {
		return {
			configured: true,
			restaurantName: name,
			press: [],
			booking: null,
			instagram: null
		};
	}

	let mergedRows = [...rows];
	let { pressCandidates, booking, instagram } = collectDiningPressCandidates(mergedRows, {
		name,
		borough: input.borough
	});

	// NYT-crowding guard: when a classic restaurant's 30-year NYT archive eats the top slots and crowds out
	// Infatuation / Eater / Grub Street / New Yorker, run one targeted 1-credit non-NYT guide supplement.
	const nytRawCount = rows.filter((r) => /nytimes\.com/i.test(String(r.url || ''))).length;
	const hasNonNytPress = pressCandidates.some((c) => c.source !== 'nytimes');
	if (nytRawCount >= 4 && !hasNonNytPress) {
		const guideDomains = [
			...NON_NYT_DINING_DOMAINS,
			...(includePunch ? [BAR_PRESS_DOMAIN] : [])
		];
		const guideRows = await runSearch(query, guideDomains, 6);
		if (guideRows && guideRows.length > 0) {
			mergedRows = [...mergedRows, ...guideRows];
			const next = collectDiningPressCandidates(mergedRows, {
				name,
				borough: input.borough
			});
			pressCandidates = next.pressCandidates;
			if (!booking) booking = next.booking;
			if (!instagram) instagram = next.instagram;
		}
	}

	let press = finalizeDeterministicDiningPress(pressCandidates);
	if (opts.decisionRanker && pressCandidates.length > 0) {
		try {
			const plan = buildDiningPressDecisionPlan(pressCandidates, {
				name,
				borough: input.borough,
				category: input.category,
				isFormer
			});
			const dec = await opts.decisionRanker({
				state: plan.state,
				questions: plan.questions,
				timeoutMs: 3500
			});
			if (dec && dec.answers && Object.keys(dec.answers).length > 0) {
				press = applyDiningPressDecisionScores(pressCandidates, dec.answers);
			}
		} catch {
			// Graceful fallback to deterministic ordering
		}
	}

	if (isFormer) {
		// Closed/former spots get archive press links only — never booking or Instagram links
		return {
			configured: true,
			restaurantName: name,
			press,
			booking: null,
			instagram: null
		};
	}

	// Clean booking-only fallback when verified editorial reviews filled the top 10
	if (press.length > 0 && !booking) {
		const bookingRows = await runSearch(
			buildDiningBookingQuery({ ...input, name }),
			DINING_BOOKING_DOMAINS,
			6
		);
		if (bookingRows && bookingRows.length > 0) {
			booking = selectDiningPressLinks(bookingRows, {
				name,
				borough: input.borough
			}).booking;
		}
	}

	// Clean Instagram-only fallback when an active covered spot has no official website
	if (press.length > 0 && needInstagram && !instagram) {
		const igRows = await runSearch(
			buildDiningInstagramQuery({ ...input, name }),
			['instagram.com'],
			4
		);
		if (igRows && igRows.length > 0) {
			instagram = selectDiningPressLinks(igRows, {
				name,
				borough: input.borough
			}).instagram;
		}
	}

	return {
		configured: true,
		restaurantName: name,
		press,
		booking,
		instagram
	};
}
