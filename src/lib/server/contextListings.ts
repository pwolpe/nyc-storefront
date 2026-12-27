/**
 * Server-only Context.dev integration for finding posted NYC ground-floor retail
 * lease listings (with asking prices and optional broker-page / PDF spec extraction).
 *
 * Uses the official Context.dev HTTP API:
 * - POST https://api.context.dev/v1/search (web index + highlights)
 * - POST https://api.context.dev/v1/web/scrape (optional JSON Schema extraction on top broker hit)
 *
 * Pure module (no SvelteKit virtual imports) so `node --test` can run offline fixture tests directly.
 */

export const CONTEXT_DEV_API_BASE = 'https://api.context.dev/v1';

export interface ListingLookupInput {
	address: string;
	borough?: string | null;
	bbl?: string | null;
	alternateAddresses?: string[];
	/** Optional known landlord or managing-agent name from HPD/ACRIS to help uncover direct-by-owner listings. */
	managingAgent?: string | null;
	/** Optional already-discovered commercial listing URL (e.g. from AI Field Note) to scrape directly without re-searching. */
	listingUrl?: string | null;
	/** When true, runs one follow-up POST /v1/web/scrape (JSON extraction) on the top matched broker listing. */
	deepScrape?: boolean;
	timeoutMs?: number;
}

export interface ListingCandidate {
	url: string;
	title: string;
	broker: string | null;
	askingRent: string | null;
	sqft: number | null;
	snippet: string;
	isPdf: boolean;
	isKnownBroker: boolean;
	publishedAt: string | null;
	score: number;
}

export interface ScrapedListingSpecs {
	listingStatus: 'for_lease' | 'leased' | 'off_market' | 'unknown';
	isGroundFloorRetail: boolean | null;
	askingRent: string | null;
	rentPeriod: 'monthly' | 'per_sf_yr' | 'annual' | 'upon_request' | null;
	groundSqft: number | null;
	basementSqft: number | null;
	frontageFt: number | null;
	ceilingHeightFt: number | null;
	ventedForFood: boolean | null;
	floorLevel: string | null;
	brokerage: string | null;
	listingDate: string | null;
}

export interface StorefrontListingLookupResult {
	configured: boolean;
	status: 'for_lease' | 'off_market' | 'unknown';
	address: string;
	borough: string | null;
	bbl: string | null;
	askingRent: string | null;
	broker: string | null;
	url: string | null;
	specs: ScrapedListingSpecs | null;
	candidates: ListingCandidate[];
	deepScraped: boolean;
	scrapeSkippedReason?: string | null;
	query: string;
	requestIds: string[];
	creditsConsumed: number | null;
	checkedAt: number;
	message?: string;
}

export class ContextDevApiError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(code: string, message: string, status = 502) {
		super(message);
		this.name = 'ContextDevApiError';
		this.code = code;
		this.status = status;
	}
}

const KNOWN_BROKERS: Array<{ hostRe: RegExp; label: string }> = [
	{ hostRe: /(?:^|\.)loopnet\.com$/i, label: 'LoopNet' },
	{ hostRe: /(?:^|\.)crexi\.com$/i, label: 'Crexi' },
	{ hostRe: /(?:^|\.)commercialsearch\.com$/i, label: 'CommercialSearch' },
	{ hostRe: /(?:^|\.)commercialedge\.com$/i, label: 'CommercialEdge' },
	{ hostRe: /(?:^|\.)showcase\.com$/i, label: 'Showcase' },
	{ hostRe: /(?:^|\.)cityfeet\.com$/i, label: 'CityFeet' },
	{ hostRe: /(?:^|\.)propertyshark\.com$/i, label: 'PropertyShark' },
	{ hostRe: /(?:^|\.)streeteasy\.com$/i, label: 'StreetEasy' },
	{ hostRe: /(?:^|\.)compass\.com$/i, label: 'Compass' },
	{ hostRe: /(?:^|\.)ripcony\.com$/i, label: 'RIPCO' },
	{ hostRe: /(?:^|\.)meridiancapital\.com$/i, label: 'Meridian Retail' },
	{ hostRe: /(?:^|\.)meridianretail\.com$/i, label: 'Meridian Retail' },
	{ hostRe: /(?:^|\.)winick\.com$/i, label: 'Winick' },
	{ hostRe: /(?:^|\.)kassinsabbagh\.com$/i, label: 'Kassin Sabbagh' },
	{ hostRe: /(?:^|\.)cbre\.com$/i, label: 'CBRE' },
	{ hostRe: /(?:^|\.)cushmanwakefield\.com$/i, label: 'Cushman & Wakefield' },
	{ hostRe: /(?:^|\.)jll\.com$/i, label: 'JLL' },
	{ hostRe: /(?:^|\.)nmrk\.com$/i, label: 'Newmark' },
	{ hostRe: /(?:^|\.)newmark\.com$/i, label: 'Newmark' },
	{ hostRe: /(?:^|\.)colliers\.com$/i, label: 'Colliers' },
	{ hostRe: /(?:^|\.)savills\.us$/i, label: 'Savills' },
	{ hostRe: /(?:^|\.)corcoran\.com$/i, label: 'Corcoran' },
	{ hostRe: /(?:^|\.)elliman\.com$/i, label: 'Douglas Elliman' },
	{ hostRe: /(?:^|\.)realtymx\.com$/i, label: 'RealtyMX' },
	{ hostRe: /(?:^|\.)bhsusa\.com$/i, label: 'Brown Harris Stevens' },
	{ hostRe: /(?:^|\.)absre\.com$/i, label: 'ABS Partners' },
	{ hostRe: /(?:^|\.)lee-associates\.com$/i, label: 'Lee & Associates' },
	{ hostRe: /(?:^|\.)kaufmanorganization\.com$/i, label: 'Kaufman' },
	{ hostRe: /(?:^|\.)tri-statecr\.com$/i, label: 'Tri State Commercial' },
	{ hostRe: /(?:^|\.)verada\.com$/i, label: 'Verada' },
	{ hostRe: /(?:^|\.)okadaco\.com$/i, label: 'Okada & Co' },
	{ hostRe: /(?:^|\.)corbettdullea\.com$/i, label: 'Corbett & Dullea' },
	{ hostRe: /(?:^|\.)highcapgroup\.com$/i, label: 'Highcap Group' },
	{ hostRe: /(?:^|\.)crownretail\.com$/i, label: 'Crown Retail' },
	{ hostRe: /(?:^|\.)leapwise\.ai$/i, label: 'Leapwise' },
	{ hostRe: /(?:^|\.)42floors\.com$/i, label: '42Floors' },
	{ hostRe: /(?:^|\.)squarefoot\.com$/i, label: 'SquareFoot' },
	{ hostRe: /(?:^|\.)spacelist\.co$/i, label: 'Spacelist' },
	{ hostRe: /(?:^|\.)friedlandproperties\.com$/i, label: 'Friedland Properties' },
	{ hostRe: /(?:^|\.)ajclarke\.com$/i, label: 'A.J. Clarke' },
	{ hostRe: /(?:^|\.)retailbykona\.com$/i, label: 'Retail by Kona' },
	{ hostRe: /(?:^|\.)retailbymona\.com$/i, label: 'Retail by Mona' }
];

const EXCLUDED_DOMAINS = [
	'apartments.com',
	'zillow.com',
	'trulia.com',
	'realtor.com',
	'redfin.com',
	'hotpads.com',
	'renthop.com',
	'yelp.com',
	'tripadvisor.com',
	'facebook.com',
	'instagram.com',
	'tiktok.com',
	'youtube.com',
	'linkedin.com',
	'pinterest.com'
];

const RETAIL_SIGNAL_RE =
	/\b(?:retail|storefront|ground\s*floor|commercial\s+(?:space|listing|lease|rental|property)|for\s+lease|for\s+rent|asking\s+rent|psf|\/sf|per\s+sq\.?\s*ft|triple\s+net|nnn|vented|venting|frontage|food\s+use|dry\s+use|turnkey\s+(?:restaurant|cafe|retail)|broker|exclusive)\b/i;

const RESIDENTIAL_NOISE_RE =
	/\b(?:\d+\s*(?:bed|br|bedroom)s?\b|\d+(?:\.\d+)?\s*(?:bath|ba|bathroom)s?\b|beds\s*\|\s*baths|post-war\s+rental|studio\s+apartment|no[- ]fee\s+apartment|coop\s+for\s+sale|condo\s+for\s+sale|open\s+house|furnished\s+apartment|roommate)\b/i;

const UPPER_FLOOR_ONLY_RE =
	/\b(?:(?:2nd|3rd|4th|5th|6th|7th|8th|9th|\d{2}th)\s+floor|suite\s+#?[2-9]\d{1,3}|office\s+suite|penthouse)\b/i;

const GROUND_FLOOR_RE = /\b(?:ground\s*floor|street\s*level|storefront|retail\s+space|grade\s+level)\b/i;

const STALE_LEASED_RE =
	/\b(?:off[- ]market|no\s+longer\s+(?:available|being\s+advertised|active|listed)|recently\s+leased|space\s+leased|listing\s+(?:expired|removed|inactive)|has\s+no\s+available\s+units|no\s+available\s+(?:units|spaces|listings)|0\s+available|not\s+currently\s+(?:listed|available))\b/i;

const NON_LISTING_URL_RE =
	/(?:loopnet\.com\/property\/|propertyshark\.com\/mason\/Property\/|(?:streeteasy|corcoran|compass|elliman|bhsusa)\.com\/building\/|(?:loopnet|crexi|commercialsearch|commercialcafe|showcase)\.com\/(?:search|retail\/us)\/)/i;

const NYC_BOROUGHS = new Set(['manhattan', 'brooklyn', 'queens', 'bronx', 'staten island']);

const STREET_ABBR: Record<string, string> = {
	st: 'street',
	str: 'street',
	ave: 'avenue',
	av: 'avenue',
	blvd: 'boulevard',
	pl: 'place',
	rd: 'road',
	dr: 'drive',
	ln: 'lane',
	pkwy: 'parkway',
	sq: 'square',
	ct: 'court',
	ter: 'terrace',
	e: 'east',
	w: 'west',
	n: 'north',
	s: 'south'
};

export function normalizeListingAddressInput(raw: unknown): string {
	if (typeof raw !== 'string') return '';
	const clean = raw
		.replace(/[\r\n\t]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 160);
	if (!clean || /^bbl\s+\d+$/i.test(clean)) return '';
	return clean;
}

export function normalizeBoroughInput(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const clean = raw.trim().replace(/\s+/g, ' ');
	if (!clean) return null;
	const lower = clean.toLowerCase();
	if (lower === 'mn' || lower === 'new york' || lower === 'ny') return 'Manhattan';
	if (lower === 'bk') return 'Brooklyn';
	if (lower === 'qn') return 'Queens';
	if (lower === 'bx' || lower === 'the bronx') return 'Bronx';
	if (lower === 'si') return 'Staten Island';
	if (NYC_BOROUGHS.has(lower)) {
		return lower.replace(/\b\w/g, (c) => c.toUpperCase());
	}
	return null;
}

const AVENUE_WORDS: Record<string, string> = {
	'1': 'first',
	'2': 'second',
	'3': 'third',
	'4': 'fourth',
	'5': 'fifth',
	'6': 'sixth',
	'7': 'seventh',
	'8': 'eighth',
	'9': 'ninth',
	'10': 'tenth',
	'11': 'eleventh',
	'12': 'twelfth'
};

const WORD_TO_AVENUE_NUM: Record<string, string> = Object.fromEntries(
	Object.entries(AVENUE_WORDS).map(([num, word]) => [word, num])
);

export function validateListingLookupInput(raw: Partial<ListingLookupInput> | null | undefined): {
	ok: true;
	value: Required<Pick<ListingLookupInput, 'address' | 'deepScrape' | 'timeoutMs'>> & {
		borough: string | null;
		bbl: string | null;
		alternateAddresses: string[];
		managingAgent: string | null;
		listingUrl: string | null;
	};
} | {
	ok: false;
	error: string;
} {
	if (!raw || typeof raw !== 'object') {
		return { ok: false, error: 'Request body must be a JSON object with an address.' };
	}

	const address = normalizeListingAddressInput(raw.address);
	if (address.length < 4 || !/\d/.test(address) || !/[a-z]/i.test(address)) {
		return {
			ok: false,
			error: 'Provide a valid NYC street address (for example, "262 West 15th Street").'
		};
	}

	const borough = normalizeBoroughInput(raw.borough);
	const rawBbl = typeof raw.bbl === 'string' ? raw.bbl.replace(/\D/g, '').slice(0, 10) : '';
	const bbl = /^[1-5]\d{9}$/.test(rawBbl) ? rawBbl : null;

	const alternateAddresses = Array.isArray(raw.alternateAddresses)
		? raw.alternateAddresses
				.map((a) => normalizeListingAddressInput(a))
				.filter((a) => a.length >= 4 && a.toLowerCase() !== address.toLowerCase())
				.slice(0, 3)
		: [];

	const managingAgent =
		typeof raw.managingAgent === 'string'
			? raw.managingAgent.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || null
			: null;

	let listingUrl: string | null = null;
	if (typeof raw.listingUrl === 'string' && raw.listingUrl.trim()) {
		try {
			const parsed = new URL(raw.listingUrl.trim());
			if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !NON_LISTING_URL_RE.test(parsed.toString())) {
				listingUrl = parsed.toString();
			}
		} catch {
			// ignore invalid optional URL
		}
	}

	const timeoutMs =
		typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
			? Math.min(45000, Math.max(3000, Math.round(raw.timeoutMs)))
			: 18000;

	return {
		ok: true,
		value: {
			address,
			borough,
			bbl,
			alternateAddresses,
			managingAgent,
			listingUrl,
			deepScrape: raw.deepScrape === true,
			timeoutMs
		}
	};
}

export function buildListingSearchQuery(address: string, borough: string | null): string {
	const shortAddr = address
		.replace(/\bWest\b/gi, 'W')
		.replace(/\bEast\b/gi, 'E')
		.replace(/\bNorth\b/gi, 'N')
		.replace(/\bSouth\b/gi, 'S')
		.replace(/\bStreet\b/gi, 'St')
		.replace(/\bAvenue\b/gi, 'Ave')
		.replace(/\bBoulevard\b/gi, 'Blvd')
		.replace(/\s+/g, ' ')
		.trim();
	const loc = borough ? `${borough} New York` : 'New York NY';
	const aveMatch = shortAddr.match(/^(\d+[a-z]?)\s+(\d+)(?:st|nd|rd|th)?\s+Ave\b/i);
	if (aveMatch && AVENUE_WORDS[aveMatch[2]]) {
		const wordAve = AVENUE_WORDS[aveMatch[2]].replace(/^./, (c) => c.toUpperCase());
		return `("${shortAddr}" OR "${aveMatch[1]} ${wordAve} Ave") ${loc} retail OR storefront "for lease" OR "for rent"`;
	}
	return `"${shortAddr}" ${loc} retail OR storefront "for lease" OR "for rent"`;
}

export function detectBrokerFromUrl(url: string): { label: string | null; isKnown: boolean; isPdf: boolean } {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		const isPdf = /\.pdf(?:$|\?)/i.test(parsed.pathname);
		for (const b of KNOWN_BROKERS) {
			if (b.hostRe.test(host)) {
				return { label: b.label, isKnown: true, isPdf };
			}
		}
		return { label: null, isKnown: false, isPdf };
	} catch {
		return { label: null, isKnown: false, isPdf: false };
	}
}

function normalizeStreetText(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/[^a-z0-9\s-]/g, ' ')
		.split(/\s+/)
		.filter(Boolean)
		.map((tok) => WORD_TO_AVENUE_NUM[tok] ?? STREET_ABBR[tok] ?? tok)
		.join(' ');
}

function tokenizeAddress(addr: string): { houseNum: string; streetTokens: string[] } | null {
	const cleaned = normalizeStreetText(addr);
	const parts = cleaned.split(' ').filter(Boolean);
	if (parts.length < 2 || !/^\d/.test(parts[0])) return null;
	const houseNum = parts[0];
	const stopWords = new Set([
		'street',
		'avenue',
		'road',
		'place',
		'boulevard',
		'drive',
		'east',
		'west',
		'north',
		'south',
		'new',
		'york',
		'ny',
		'nyc'
	]);
	const streetTokens = parts
		.slice(1)
		.filter((tok) => (/^\d+$/.test(tok) || tok.length >= 2) && !stopWords.has(tok));
	if (streetTokens.length === 0) {
		return { houseNum, streetTokens: parts.slice(1, 3) };
	}
	return { houseNum, streetTokens };
}

export function textMatchesAddress(text: string, addresses: string[]): boolean {
	if (!text) return false;
	const normText = normalizeStreetText(text);

	for (const addr of addresses) {
		const parsed = tokenizeAddress(addr);
		if (!parsed) continue;
		const numRe = new RegExp(`(?:^|\\s)${parsed.houseNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
		if (!numRe.test(normText)) continue;
		const allCoreFound = parsed.streetTokens.every((tok) => {
			const re = new RegExp(`(?:^|\\s)${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
			return re.test(normText);
		});
		if (allCoreFound) return true;
	}
	return false;
}

export function extractAskingRentFromText(text: string): string | null {
	if (!text) return null;
	// Match patterns like "$14,500/mo", "$14,500 per month", "$135/SF", "$135 psf", "$180,000/yr"
	const patterns: Array<{ re: RegExp; format: (m: RegExpMatchArray) => string }> = [
		{
			re: /\$\s?(\d{1,3}(?:,\d{3})+|\d{4,6})\s*(?:\/\s*(?:mo(?:nth)?)|per\s+month|monthly)\b/i,
			format: (m) => `$${m[1]}/mo`
		},
		{
			re: /\$\s?(\d{2,4}(?:\.\d{1,2})?)\s*(?:\/\s*(?:sq\.?\s*ft\.?|sf)|per\s+sq\.?\s*ft\.?|psf)(?:\s*(?:\/\s*yr|per\s+year|annually))?\b/i,
			format: (m) => `$${m[1]}/SF`
		},
		{
			re: /\$\s?(\d{2,3}(?:,\d{3})+)\s*(?:\/\s*(?:yr|year)|per\s+year|annually)\b/i,
			format: (m) => `$${m[1]}/yr`
		},
		{
			re: /(?:asking\s+rent|rent|price)\s*(?:of|:|-)?\s*\$\s?(\d{1,3}(?:,\d{3})+)\s*(?:\/\s*mo(?:nth)?)?\b/i,
			format: (m) => {
				const num = Number(m[1].replace(/,/g, ''));
				if (!Number.isFinite(num) || num < 1500) return '';
				return num >= 80000 ? `$${m[1]}/yr` : `$${m[1]}/mo`;
			}
		}
	];

	for (const { re, format } of patterns) {
		const m = text.match(re);
		if (m) {
			const formatted = format(m).trim();
			if (formatted) return formatted;
		}
	}
	return null;
}

export function extractSqftFromText(text: string): number | null {
	if (!text) return null;
	const m = text.match(/\b(\d{1,2},\d{3}|\d{3,5})\s*(?:sq\.?\s*ft\.?|sf|square\s+feet)\b/i);
	if (!m) return null;
	const val = Number(m[1].replace(/,/g, ''));
	if (!Number.isFinite(val) || val < 150 || val > 150000) return null;
	return val;
}

interface RawSearchResult {
	url?: string;
	title?: string;
	description?: string;
	published_at?: string | null;
	highlights?: string[];
}

export function scoreAndFilterSearchResults(
	results: RawSearchResult[],
	targetAddresses: string[]
): ListingCandidate[] {
	const out: ListingCandidate[] = [];
	const seenUrls = new Set<string>();

	for (const r of results) {
		const url = typeof r.url === 'string' ? r.url.trim() : '';
		if (!url || !/^https?:\/\//i.test(url)) continue;
		const normUrl = url.split('#')[0];
		if (seenUrls.has(normUrl)) continue;
		seenUrls.add(normUrl);

		const title = typeof r.title === 'string' ? r.title.trim() : '';
		const desc = typeof r.description === 'string' ? r.description.trim() : '';
		const highlights = Array.isArray(r.highlights)
			? r.highlights.filter((h): h is string => typeof h === 'string').join(' ')
			: '';
		const combined = `${title} ${desc} ${highlights} ${decodeURIComponentSafe(url)}`;

		const brokerInfo = detectBrokerFromUrl(url);
		if (NON_LISTING_URL_RE.test(url)) continue;
		const matchesAddr = textMatchesAddress(combined, targetAddresses);
		if (!matchesAddr) continue;

		const hasRetailSignal = RETAIL_SIGNAL_RE.test(combined);
		let host = '';
		try {
			host = new URL(url).hostname.toLowerCase();
		} catch {
			host = '';
		}
		const isConsumerPortal = /(?:^|\.)(?:streeteasy\.com|compass\.com|corcoran\.com|elliman\.com|bhsusa\.com|propertyshark\.com)$/i.test(host);
		// Consumer/residential-heavy portals (StreetEasy, Compass, PropertyShark, etc.) MUST show explicit retail/lease signals
		if (isConsumerPortal && !hasRetailSignal) continue;
		if (!hasRetailSignal && !brokerInfo.isKnown && !brokerInfo.isPdf) continue;

		// Reject obvious residential apartment listings, building profile pages with no retail lease, or upper-floor-only office suites
		if (RESIDENTIAL_NOISE_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) continue;
		if (UPPER_FLOOR_ONLY_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) continue;
		if (/streeteasy\.com\/(?:building|rental)\/[^?]*\/(?:apt|unit)-/i.test(url)) continue;

		const askingRent = extractAskingRentFromText(combined);
		const sqft = extractSqftFromText(combined);
		const isStale = STALE_LEASED_RE.test(combined);
		// Hard-skip explicitly dead/expired listings so we don't spend scrape credits on them
		if (isStale) continue;

		let score = 0;
		if (brokerInfo.isKnown) score += 35;
		if (brokerInfo.isPdf) score += 20;
		if (GROUND_FLOOR_RE.test(combined)) score += 20;
		if (hasRetailSignal) score += 10;
		if (askingRent) score += 20;
		if (sqft) score += 8;

		if (score < 15) continue;

		const snippetSource = (highlights || desc || title).replace(/\s+/g, ' ').trim();
		out.push({
			url,
			title: title || brokerInfo.label || url,
			broker: brokerInfo.label,
			askingRent,
			sqft,
			snippet: snippetSource.slice(0, 260),
			isPdf: brokerInfo.isPdf,
			isKnownBroker: brokerInfo.isKnown,
			publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
			score
		});
	}

	out.sort((a, b) => b.score - a.score);
	return out.slice(0, 5);
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

export const LISTING_SCRAPE_JSON_SCHEMA = {
	type: 'object',
	properties: {
		listingStatus: {
			type: 'string',
			enum: ['for_lease', 'leased', 'off_market', 'unknown'],
			description: 'Current availability status stated on the page.'
		},
		isGroundFloorRetail: {
			type: ['boolean', 'null'],
			description: 'True if the listing is for ground-floor retail/storefront space; false if upstairs office or residential.'
		},
		askingRent: {
			type: ['string', 'null'],
			description: 'Exact asking rent as stated on the page (e.g. "$18,000/mo" or "$145/SF"), or null if upon request / unstated.'
		},
		rentPeriod: {
			type: ['string', 'null'],
			enum: ['monthly', 'per_sf_yr', 'annual', 'upon_request', null],
			description: 'Unit/period of askingRent, or "upon_request" if explicitly upon request.'
		},
		groundSqft: {
			type: ['number', 'null'],
			description: 'Ground-floor retail square footage if stated.'
		},
		basementSqft: {
			type: ['number', 'null'],
			description: 'Basement or lower-level square footage if stated.'
		},
		frontageFt: {
			type: ['number', 'null'],
			description: 'Street frontage width in feet if stated.'
		},
		ceilingHeightFt: {
			type: ['number', 'null'],
			description: 'Ceiling height in feet if stated.'
		},
		ventedForFood: {
			type: ['boolean', 'null'],
			description: 'Whether the space is vented or approved for food/restaurant cooking if stated.'
		},
		floorLevel: {
			type: ['string', 'null'],
			description: 'Floor or unit level stated on the listing (e.g. "Ground Floor", "Ground + Lower Level").'
		},
		brokerage: {
			type: ['string', 'null'],
			description: 'Commercial brokerage firm name if stated.'
		},
		listingDate: {
			type: ['string', 'null'],
			description: 'Listing or updated date if stated on the page.'
		}
	},
	required: [
		'listingStatus',
		'isGroundFloorRetail',
		'askingRent',
		'rentPeriod',
		'groundSqft',
		'basementSqft',
		'frontageFt',
		'ceilingHeightFt',
		'ventedForFood',
		'floorLevel',
		'brokerage',
		'listingDate'
	],
	additionalProperties: false
} as const;

function sanitizePositiveNumber(val: unknown, min: number, max: number): number | null {
	if (typeof val !== 'number' || !Number.isFinite(val)) return null;
	if (val < min || val > max) return null;
	return Math.round(val * 10) / 10;
}

function sanitizeOptionalString(val: unknown, maxLen: number): string | null {
	if (typeof val !== 'string') return null;
	const clean = val.replace(/\s+/g, ' ').trim();
	if (!clean || /^(?:none|n\/a|unknown|null|-)$/i.test(clean)) return null;
	return clean.slice(0, maxLen);
}

export function normalizeScrapedSpecs(raw: unknown): ScrapedListingSpecs | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const rawStatus = typeof obj.listingStatus === 'string' ? obj.listingStatus : 'unknown';
	const listingStatus =
		rawStatus === 'for_lease' || rawStatus === 'leased' || rawStatus === 'off_market'
			? rawStatus
			: 'unknown';

	const rawPeriod = typeof obj.rentPeriod === 'string' ? obj.rentPeriod : null;
	const rentPeriod =
		rawPeriod === 'monthly' ||
		rawPeriod === 'per_sf_yr' ||
		rawPeriod === 'annual' ||
		rawPeriod === 'upon_request'
			? rawPeriod
			: null;

	const rawRent = sanitizeOptionalString(obj.askingRent, 40);
	const askingRent =
		rawRent && !/upon\s+request|call\s+for\s+pricing|negotiable/i.test(rawRent) ? rawRent : null;

	return {
		listingStatus,
		isGroundFloorRetail:
			typeof obj.isGroundFloorRetail === 'boolean' ? obj.isGroundFloorRetail : null,
		askingRent,
		rentPeriod,
		groundSqft: sanitizePositiveNumber(obj.groundSqft, 100, 150000),
		basementSqft: sanitizePositiveNumber(obj.basementSqft, 50, 150000),
		frontageFt: sanitizePositiveNumber(obj.frontageFt, 5, 500),
		ceilingHeightFt: sanitizePositiveNumber(obj.ceilingHeightFt, 7, 60),
		ventedForFood: typeof obj.ventedForFood === 'boolean' ? obj.ventedForFood : null,
		floorLevel: sanitizeOptionalString(obj.floorLevel, 48),
		brokerage: sanitizeOptionalString(obj.brokerage, 60),
		listingDate: sanitizeOptionalString(obj.listingDate, 32)
	};
}

async function contextPostJson<T>(opts: {
	path: string;
	apiKey: string;
	body: Record<string, unknown>;
	timeoutMs: number;
	fetchImpl?: typeof fetch;
}): Promise<T> {
	const fetchFn = opts.fetchImpl ?? fetch;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

	try {
		const res = await fetchFn(`${CONTEXT_DEV_API_BASE}${opts.path}`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${opts.apiKey}`,
				'Content-Type': 'application/json',
				Accept: 'application/json'
			},
			body: JSON.stringify(opts.body),
			signal: controller.signal
		});

		const text = await res.text();
		let parsed: Record<string, unknown> | null = null;
		try {
			parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
		} catch {
			parsed = null;
		}

		if (!res.ok) {
			const errorCode =
				typeof parsed?.error_code === 'string' ? parsed.error_code : `HTTP_${res.status}`;
			const msg =
				typeof parsed?.message === 'string'
					? parsed.message
					: `Context.dev request failed (${res.status}).`;
			throw new ContextDevApiError(errorCode, msg, res.status);
		}

		if (!parsed) {
			throw new ContextDevApiError('INVALID_RESPONSE', 'Context.dev returned an empty response.', 502);
		}
		return parsed as T;
	} catch (err) {
		if (err instanceof ContextDevApiError) throw err;
		if (err instanceof Error && err.name === 'AbortError') {
			throw new ContextDevApiError('REQUEST_TIMEOUT', 'Context.dev request timed out.', 504);
		}
		throw new ContextDevApiError(
			'NETWORK_ERROR',
			err instanceof Error ? err.message : 'Network error calling Context.dev.',
			502
		);
	} finally {
		clearTimeout(timer);
	}
}

interface ContextSearchApiResponse {
	results?: RawSearchResult[];
	request_id?: string;
	key_metadata?: {
		credits_consumed?: number;
		credits_remaining?: number;
	};
}

interface ContextScrapeApiResponse {
	url?: string;
	json?: {
		requested?: boolean;
		success?: boolean | null;
		data?: unknown;
		error_code?: string;
		message?: string;
	};
	request_id?: string;
	key_metadata?: {
		credits_consumed?: number;
		credits_remaining?: number;
	};
}

export async function lookupVacantStorefrontListings(
	input: Partial<ListingLookupInput>,
	opts: {
		apiKey: string;
		fetchImpl?: typeof fetch;
	}
): Promise<StorefrontListingLookupResult> {
	const apiKey = (opts.apiKey || '').trim();
	if (!apiKey) {
		throw new ContextDevApiError(
			'MISSING_API_KEY',
			'CONTEXT_DEV_API_KEY is not configured on the server.',
			503
		);
	}

	const validated = validateListingLookupInput(input);
	if (!validated.ok) {
		throw new ContextDevApiError('INVALID_INPUT', validated.error, 400);
	}

	const { address, borough, bbl, alternateAddresses, listingUrl, deepScrape, timeoutMs } =
		validated.value;
	const targetAddresses = [address, ...alternateAddresses];
	const query = buildListingSearchQuery(address, borough);

	const requestIds: string[] = [];
	let creditsConsumed: number | null = null;
	let candidates: ListingCandidate[] = [];
	let topUrl: string | null = listingUrl;
	let topBroker: string | null = listingUrl ? detectBrokerFromUrl(listingUrl).label : null;
	let topAskingRent: string | null = null;

	// Hybrid direct-scrape mode: if caller already has a known listing URL (e.g. from AI Field Note)
	// and requested deepScrape, skip redundant search and scrape that page directly.
	if (!(deepScrape && listingUrl)) {
		const searchResp = await contextPostJson<ContextSearchApiResponse>({
			path: '/search',
			apiKey,
			body: {
				query,
				index: {
					id: 'web',
					languages: ['en'],
					excludeDomains: EXCLUDED_DOMAINS,
					highlights: { maxCharacters: 1200 }
				},
				limit: 6,
				timeoutOpts: {
					milliseconds: Math.min(timeoutMs, 20000),
					behavior: 'fail'
				}
			},
			timeoutMs: timeoutMs + 2000,
			fetchImpl: opts.fetchImpl
		});

		if (typeof searchResp.request_id === 'string' && searchResp.request_id) {
			requestIds.push(searchResp.request_id);
		}
		creditsConsumed =
			typeof searchResp.key_metadata?.credits_consumed === 'number'
				? searchResp.key_metadata.credits_consumed
				: null;

		const rawResults = Array.isArray(searchResp.results) ? searchResp.results : [];
		candidates = scoreAndFilterSearchResults(rawResults, targetAddresses);

		if (candidates.length === 0) {
			return {
				configured: true,
				status: 'off_market',
				address,
				borough,
				bbl,
				askingRent: null,
				broker: null,
				url: null,
				specs: null,
				candidates: [],
				deepScraped: false,
				scrapeSkippedReason: null,
				query,
				requestIds,
				creditsConsumed,
				checkedAt: Date.now(),
				message: 'No active ground-floor commercial lease listing found on the open web.'
			};
		}

		topUrl = candidates[0].url;
		topBroker = candidates[0].broker;
		topAskingRent = candidates[0].askingRent;
	}

	let specs: ScrapedListingSpecs | null = null;
	let deepScraped = false;
	let scrapeSkippedReason: string | null = null;

	if (deepScrape && topUrl) {
		try {
			const scrapeResp = await contextPostJson<ContextScrapeApiResponse>({
				path: '/web/scrape',
				apiKey,
				body: {
					url: topUrl,
					formats: { json: true },
					jsonParams: {
						schema: LISTING_SCRAPE_JSON_SCHEMA,
						instructions: `Extract factual ground-floor retail lease details for ${address}${borough ? `, ${borough}, NY` : ', NYC'} strictly from the page. Use null for any unstated field. Do not guess asking rent if the page says "Upon Request".`
					},
					timeoutOpts: {
						milliseconds: Math.min(Math.max(timeoutMs, 15000), 35000),
						behavior: 'fail'
					}
				},
				timeoutMs: Math.min(Math.max(timeoutMs, 15000), 35000) + 3000,
				fetchImpl: opts.fetchImpl
			});

			if (typeof scrapeResp.request_id === 'string' && scrapeResp.request_id) {
				requestIds.push(scrapeResp.request_id);
			}
			if (typeof scrapeResp.key_metadata?.credits_consumed === 'number') {
				creditsConsumed = (creditsConsumed ?? 0) + scrapeResp.key_metadata.credits_consumed;
			}

			if (scrapeResp.json?.success && scrapeResp.json.data) {
				specs = normalizeScrapedSpecs(scrapeResp.json.data);
				deepScraped = Boolean(specs);
			} else if (scrapeResp.json?.error_code) {
				scrapeSkippedReason = scrapeResp.json.error_code;
			}
		} catch (err) {
			scrapeSkippedReason =
				err instanceof ContextDevApiError ? err.code : 'SCRAPE_FAILED';
		}
	}

	// If deep scrape explicitly proved this page is NOT ground-floor retail or is already leased/off-market, honor that
	const rejectedByScrape =
		specs !== null &&
		(specs.isGroundFloorRetail === false ||
			specs.listingStatus === 'leased' ||
			specs.listingStatus === 'off_market');

	if (rejectedByScrape) {
		return {
			configured: true,
			status: 'off_market',
			address,
			borough,
			bbl,
			askingRent: null,
			broker: specs?.brokerage ?? topBroker,
			url: topUrl,
			specs,
			candidates,
			deepScraped,
			scrapeSkippedReason,
			query,
			requestIds,
			creditsConsumed,
			checkedAt: Date.now(),
			message:
				specs?.isGroundFloorRetail === false
					? 'Matched listing was for non-ground-floor or non-retail space.'
					: 'Matched listing is marked leased or off-market.'
		};
	}

	return {
		configured: true,
		status: 'for_lease',
		address,
		borough,
		bbl,
		askingRent: specs?.askingRent ?? topAskingRent,
		broker: specs?.brokerage ?? topBroker,
		url: topUrl,
		specs,
		candidates,
		deepScraped,
		scrapeSkippedReason,
		query,
		requestIds,
		creditsConsumed,
		checkedAt: Date.now()
	};
}
