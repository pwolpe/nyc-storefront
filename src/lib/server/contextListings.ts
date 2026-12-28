/**
 * Server-only commercial retail lease listing lookup and structured flyer extraction.
 *
 * Uses the official Context.dev HTTP API:
 * - POST https://api.context.dev/v1/search (web index + highlights)
 * - POST https://api.context.dev/v1/web/scrape (1-credit mainContentOnly Markdown + listing photos)
 *
 * Clean Markdown is parsed via our own injectable fast LLM extractor (or a deterministic fallback)
 * to stay resilient across messy NYC commercial portals (LoopNet, Showcase, Crexi, direct landlord
 * pages, and downloadable PDF flyers) while keeping copy strictly factual.
 *
 * Pure module (no SvelteKit virtual imports) so `node --test` can run offline fixture tests directly.
 */

export const CONTEXT_DEV_API_BASE = 'https://api.context.dev/v1';

export interface ListingLookupInput {
	address: string;
	borough?: string | null;
	bbl?: string | null;
	alternateAddresses?: string[];
	/** Vacant storefront door addresses on the same tax lot (prioritized over occupied primary lot address). */
	vacantAddresses?: string[];
	/** Optional known managing-agent name from HPD to uncover direct-by-owner listings. */
	managingAgent?: string | null;
	/** Optional recorded owner name from MapPLUTO/HPD. */
	ownerName?: string | null;
	/** Optional legible broker/phone text transcribed from a Street View "For Lease" window sign for 2nd-hop search. */
	windowSignText?: string | null;
	/** Optional already-discovered commercial listing URL to scrape directly without re-searching. */
	listingUrl?: string | null;
	/** Optional ordered list of pre-discovered candidate URLs (from Stage 1 search) for 404 fallback during Stage 2 scrape. */
	candidateUrls?: string[];
	/** When true, runs POST /v1/web/scrape on up to the top 2 matched broker listings. */
	deepScrape?: boolean;
	timeoutMs?: number;
}

export interface ListingCandidate {
	url: string;
	title: string;
	broker: string | null;
	askingRent: string | null;
	sqft: number | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	snippet: string;
	isPdf: boolean;
	isKnownBroker: boolean;
	publishedAt: string | null;
	costarId: string | null;
	score: number;
}

export interface ListingSpaceItem {
	label: string;
	floor: string | null;
	sqft: number | null;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	status: string | null;
}

export interface ListingPhotoItem {
	url: string;
	alt: string | null;
}

export interface ScrapedListingSpecs {
	listingStatus: 'for_lease' | 'leased' | 'off_market' | 'unknown';
	listingType: 'direct_lease' | 'sublease' | 'assignment' | 'key_money' | 'unknown';
	isGroundFloorRetail: boolean | null;
	summary: string | null;
	askingRent: string | null;
	rentPeriod: 'monthly' | 'per_sf_yr' | 'annual' | 'upon_request' | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	leaseType: string | null;
	leaseTerm: string | null;
	keyMoney: string | null;
	groundSqft: number | null;
	basementSqft: number | null;
	totalSqft: number | null;
	psfIsBlended: boolean;
	basementNotes: string | null;
	frontageFt: number | null;
	ceilingHeightFt: number | null;
	ventedForFood: boolean | null;
	useNotes: string | null;
	possession: string | null;
	floorLevel: string | null;
	brokerage: string | null;
	brokerContact: string | null;
	brokerPhone: string | null;
	brokerEmail: string | null;
	listingDate: string | null;
	daysOnMarket: number | null;
	highlights: string[];
	infrastructureTags: string[];
	spaces: ListingSpaceItem[];
	photos: ListingPhotoItem[];
	flyerPdfUrl: string | null;
}

export interface StorefrontListingLookupResult {
	configured: boolean;
	status: 'for_lease' | 'off_market' | 'unknown';
	address: string;
	borough: string | null;
	bbl: string | null;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	broker: string | null;
	url: string | null;
	specs: ScrapedListingSpecs | null;
	candidates: ListingCandidate[];
	deepScraped: boolean;
	fallbackSearched: boolean;
	scrapeSkippedReason?: string | null;
	query: string;
	requestIds: string[];
	creditsConsumed: number | null;
	checkedAt: number;
	message?: string;
}

export type MarkdownSpecsExtractor = (opts: {
	address: string;
	borough: string | null;
	url: string;
	markdown: string;
}) => Promise<Record<string, unknown> | null>;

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
	{ hostRe: /(?:^|\.)commercialcafe\.com$/i, label: 'CommercialCafe' },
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
	{ hostRe: /(?:^|\.)(?:kassinsabbagh|ksrny)\.com$/i, label: 'Kassin Sabbagh' },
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
	{ hostRe: /(?:^|\.)tri-?statecr\.com$/i, label: 'Tri State Commercial' },
	{ hostRe: /(?:^|\.)verada(?:retail)?\.com$/i, label: 'Verada Retail' },
	{ hostRe: /(?:^|\.)commercialacq\.com$/i, label: 'Commercial Acquisitions' },
	{ hostRe: /(?:^|\.)retailbymona\.com$/i, label: 'Retail by MONA' },
	{ hostRe: /(?:^|\.)katzretail\.com$/i, label: 'Katz & Associates' },
	{ hostRe: /(?:^|\.)schuckmanrealty\.com$/i, label: 'Schuckman Realty' },
	{ hostRe: /(?:^|\.)wonica\.com$/i, label: 'Wonica' },
	{ hostRe: /(?:^|\.)iprg\.com$/i, label: 'IPRG' },
	{ hostRe: /(?:^|\.)thorequities\.com$/i, label: 'Thor Equities' },
	{ hostRe: /(?:^|\.)esrtreit\.com$/i, label: 'Empire State Realty Trust' },
	{ hostRe: /(?:^|\.)tfc\.com$/i, label: 'TF Cornerstone' },
	{ hostRe: /(?:^|\.)twotreesny\.com$/i, label: 'Two Trees' },
	{ hostRe: /(?:^|\.)brodsky\.com$/i, label: 'Brodsky' },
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
	{ hostRe: /(?:^|\.)retailbymona\.com$/i, label: 'Retail by Mona' },
	{ hostRe: /(?:^|\.)craigslist\.org$/i, label: 'Craigslist NYC' }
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
	'pinterest.com',
	'nyc.gov',
	'ny.gov',
	'wikipedia.org',
	'nytimes.com',
	'curbed.com',
	'eater.com',
	'evgrieve.com',
	'westsiderag.com',
	'patch.com',
	'commercialobserver.com',
	'therealdeal.com',
	'crainsnewyork.com',
	'bisnow.com',
	'nypost.com',
	'newyorkyimby.com',
	'archive.org',
	'fultonhistory.com',
	'nyshistoricnewspapers.org',
	'books.google.com',
	'newspapers.com',
	'issuu.com',
	'scribd.com',
	'docplayer.net',
	'coursehero.com',
	'studocu.com',
	'jstor.org',
	'academia.edu',
	'researchgate.net',
	'slideshare.net'
];

const GOV_OR_CIVIC_DOC_RE =
	/(?:\.gov(?:\/|$)|\b(?:community\s+board|cb\s?\d{1,2}|public\s+hearing|board\s+minutes|committee\s+agenda|designation\s+report|landmarks\s+preservation|zoning\s+resolution|certificate\s+of\s+occupancy)\b)/i;

const RETAIL_SIGNAL_RE =
	/\b(?:retail|storefront|ground\s*floor|commercial\s+(?:space|listing|lease|rental|property)|for\s+lease|for\s+rent|for\s+sublease|asking\s+rent|psf|\/sf|per\s+sq\.?\s*ft|triple\s+net|nnn|modified\s+gross|vented|venting|frontage|food\s+use|dry\s+use|key\s+money|turnkey\s+(?:restaurant|cafe|retail|pizzeria)|broker|exclusive)\b/i;

const RESIDENTIAL_NOISE_RE =
	/\b(?:\d+\s*(?:bed|br|bedroom)s?\b|\d+(?:\.\d+)?\s*(?:bath|ba|bathroom)s?\b|beds\s*\|\s*baths|post-war\s+rental|studio\s+apartment|no[- ]fee\s+apartment|coop\s+for\s+sale|condo\s+for\s+sale|open\s+house|furnished\s+apartment|roommate|apt\.?\s*#?\d+[a-z]?\b|w\/c\s*pets|pets\s+allowed|luxury\s+apartments?|residential\s+rental)\b/i;

const OCR_JUNK_RE =
	/(?:no\s+previous\s+technical\s+training|printed\s+circuit|15%\s+off\s+for\s+adults|manchu\s+emperor|\b[A-Z]{4,}(?:\s+[A-Z]{4,}){5,}\b)/;

const FOR_SALE_ONLY_RE =
	/\b(?:multifamily\s+for\s+sale|mixed[- ]use\s+for\s+sale|building\s+for\s+sale|property\s+for\s+sale|commercial\s+for\s+sale|investment\s+sale|retail\s+(?:property|building)\s+for\s+sale|asking\s+price\s*\$[\d.,]+\s*m)\b/i;

const ACTIVE_LEASE_EXPLICIT_RE =
	/\b(?:retail\s+for\s+lease|storefront\s+for\s+lease|space\s+for\s+lease|available\s+for\s+lease|retail\s+for\s+rent|for\s+sublease|lease\s+assignment|asking\s+rent)\b/i;

const UPPER_FLOOR_ONLY_RE =
	/\b(?:(?:2nd|3rd|4th|5th|6th|7th|8th|9th|\d{2}th)\s+floor|suite\s+#?[2-9]\d{1,3}|office\s+suite|penthouse)\b/i;

const GROUND_FLOOR_RE = /\b(?:ground\s*floor|street\s*level|storefront|retail\s+space|retail\s+for\s+(?:lease|rent|sublease)|grade\s+level)\b/i;

const STALE_LEASED_RE =
	/\b(?:off[- ]market|no\s+longer\s+(?:available|being\s+advertised|active|listed)|recently\s+leased|space\s+leased|listing\s+(?:expired|removed|inactive)|has\s+no\s+available\s+units|no\s+available\s+(?:units|spaces|listings)|0\s+available|not\s+currently\s+(?:listed|available))\b/i;

const HARD_STALE_RE =
	/\b(?:off[- ]market|no\s+longer\s+(?:available|being\s+advertised|active|listed)|listing\s+(?:expired|removed|inactive)|has\s+no\s+available\s+units|no\s+available\s+(?:units|spaces|listings)|0\s+available|not\s+currently\s+(?:listed|available))\b/i;

const NON_LISTING_URL_RE =
	/(?:loopnet\.com\/property\/|propertyshark\.com\/mason\/Property\/|(?:streeteasy|corcoran|compass|elliman|bhsusa)\.com\/building\/|(?:loopnet|crexi|commercialsearch|commercialcafe|showcase|cityfeet)\.com\/(?:search|retail\/us|ny\/new-york\/retail-space|cont\/)\/?|\/listing-demo\/?$)/i;

const CONSUMER_PORTAL_HOST_RE =
	/(?:^|\.)(?:streeteasy\.com|compass\.com|corcoran\.com|elliman\.com|bhsusa\.com|propertyshark\.com|craigslist\.org)$/i;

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

/**
 * Extracts the shared CoStar numeric listing ID from LoopNet / Showcase / CityFeet URLs
 * (e.g. `.../41965563/` -> `"41965563"`) so duplicate cross-syndicated portals are merged cleanly.
 */
export function extractCostarListingId(url: string): string | null {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		if (!/(?:^|\.)(?:loopnet|showcase|cityfeet)\.com$/i.test(host)) return null;
		const m = parsed.pathname.match(/\/(\d{6,10})\/?$/);
		return m ? m[1] : null;
	} catch {
		return null;
	}
}

export function extractSearchableOperatorName(
	managingAgent: string | null | undefined,
	ownerName: string | null | undefined
): string | null {
	const candidates = [managingAgent, ownerName].filter(
		(v): v is string => typeof v === 'string' && v.trim().length >= 3
	);
	for (const raw of candidates) {
		const clean = raw
			.replace(/[\r\n\t]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (/^(?:unknown|unlisted|n\/a|none|-|city of new york|owner|self[- ]managed)$/i.test(clean)) {
			continue;
		}
		if (/^\d{1,5}(?:-\d{1,5})?\s+[a-z0-9.\s]+(?:llc|lp|corp|inc|realty|associates|partners|holdings)\b/i.test(clean)) {
			continue;
		}
		const stripped = clean
			.replace(/\b(?:l\.?l\.?c\.?|l\.?p\.?|inc\.?|corp\.?|co\.?|ltd\.?)\b\.?$/i, '')
			.replace(/[.,]+$/, '')
			.trim();
		if (stripped.length >= 4 && stripped.length <= 56 && /[a-z]{3}/i.test(stripped)) {
			return stripped;
		}
	}
	return null;
}

export function validateListingLookupInput(raw: Partial<ListingLookupInput> | null | undefined): {
	ok: true;
	value: Required<Pick<ListingLookupInput, 'address' | 'deepScrape' | 'timeoutMs'>> & {
		borough: string | null;
		bbl: string | null;
		alternateAddresses: string[];
		vacantAddresses: string[];
		managingAgent: string | null;
		ownerName: string | null;
		windowSignText: string | null;
		listingUrl: string | null;
		candidateUrls: string[];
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

	const seenAlt = new Set<string>([address.toLowerCase()]);
	const alternateAddresses: string[] = [];
	if (Array.isArray(raw.alternateAddresses)) {
		for (const item of raw.alternateAddresses) {
			const clean = normalizeListingAddressInput(item);
			const key = clean.toLowerCase();
			if (clean.length >= 4 && !seenAlt.has(key)) {
				seenAlt.add(key);
				alternateAddresses.push(clean);
				if (alternateAddresses.length >= 6) break;
			}
		}
	}

	const seenVac = new Set<string>();
	const vacantAddresses: string[] = [];
	if (Array.isArray(raw.vacantAddresses)) {
		for (const item of raw.vacantAddresses) {
			const clean = normalizeListingAddressInput(item);
			const key = clean.toLowerCase();
			if (clean.length >= 4 && !seenVac.has(key)) {
				seenVac.add(key);
				vacantAddresses.push(clean);
				if (vacantAddresses.length >= 4) break;
			}
		}
	}

	const managingAgent =
		typeof raw.managingAgent === 'string'
			? raw.managingAgent.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || null
			: null;

	const ownerName =
		typeof raw.ownerName === 'string'
			? raw.ownerName.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || null
			: null;

	const windowSignText =
		typeof raw.windowSignText === 'string'
			? raw.windowSignText.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || null
			: null;

	let listingUrl: string | null = null;
	if (typeof raw.listingUrl === 'string' && raw.listingUrl.trim()) {
		try {
			const parsed = new URL(raw.listingUrl.trim());
			if (
				(parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
				!NON_LISTING_URL_RE.test(parsed.toString()) &&
				!GOV_OR_CIVIC_DOC_RE.test(parsed.toString())
			) {
				listingUrl = parsed.toString();
			}
		} catch {
			// ignore invalid optional URL
		}
	}

	const candidateUrls: string[] = [];
	if (Array.isArray(raw.candidateUrls)) {
		for (const rawUrl of raw.candidateUrls) {
			if (typeof rawUrl !== 'string' || !rawUrl.trim()) continue;
			try {
				const parsed = new URL(rawUrl.trim());
				const str = parsed.toString();
				if (
					(parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
					!NON_LISTING_URL_RE.test(str) &&
					!GOV_OR_CIVIC_DOC_RE.test(str) &&
					!candidateUrls.includes(str)
				) {
					candidateUrls.push(str);
					if (candidateUrls.length >= 3) break;
				}
			} catch {
				// ignore
			}
		}
	}

	const timeoutMs =
		typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
			? Math.min(45000, Math.max(3000, Math.round(raw.timeoutMs)))
			: 20000;

	return {
		ok: true,
		value: {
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
			deepScrape: raw.deepScrape === true,
			timeoutMs
		}
	};
}

function abbreviateAddressForQuery(address: string): string {
	return address
		.replace(/\bWest\b/gi, 'W')
		.replace(/\bEast\b/gi, 'E')
		.replace(/\bNorth\b/gi, 'N')
		.replace(/\bSouth\b/gi, 'S')
		.replace(/\bStreet\b/gi, 'St')
		.replace(/\bAvenue\b/gi, 'Ave')
		.replace(/\bBoulevard\b/gi, 'Blvd')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Given multiple storefront door addresses on the same tax lot (e.g. 115, 117, 119, 125 W 30th St),
 * computes the standard NYC commercial brokerage range string ("115-125 W 30th St") when >= 2 doors
 * share a street and have a valid same-side span.
 */
export function deriveAddressRangeFromFrontages(addresses: string[]): string | null {
	const groups = new Map<string, { nums: number[]; displayStreet: string }>();
	for (const raw of addresses) {
		const short = abbreviateAddressForQuery(raw);
		const m = short.match(/^(\d+)[a-z]?\s+(.+)$/i);
		if (!m) continue;
		const num = parseInt(m[1], 10);
		if (!Number.isFinite(num) || num <= 0) continue;
		const streetDisplay = m[2].trim();
		const streetKey = normalizeStreetText(streetDisplay);
		if (!streetKey) continue;
		const g = groups.get(streetKey) ?? { nums: [], displayStreet: streetDisplay };
		g.nums.push(num);
		groups.set(streetKey, g);
	}

	let best: { span: number; label: string } | null = null;
	for (const g of groups.values()) {
		const uniq = [...new Set(g.nums)].sort((a, b) => a - b);
		if (uniq.length < 2) continue;
		const lo = uniq[0];
		const hi = uniq[uniq.length - 1];
		const span = hi - lo;
		if (span >= 2 && span <= 40) {
			const label = `${lo}-${hi} ${g.displayStreet}`;
			if (!best || span > best.span) {
				best = { span, label };
			}
		}
	}
	return best?.label ?? null;
}

export function buildListingSearchQuery(
	address: string,
	borough: string | null,
	extraAddresses: string[] = []
): string {
	const shortAddr = abbreviateAddressForQuery(address);
	const loc = borough ? `${borough} New York` : 'New York NY';
	const addrVariants: string[] = [];
	const pushVariant = (v: string) => {
		const clean = abbreviateAddressForQuery(v);
		if (clean && !addrVariants.some((x) => x.toLowerCase() === clean.toLowerCase())) {
			addrVariants.push(clean);
		}
	};

	// Prioritize any explicitly supplied vacant storefront address first, then primary address, then range/alt
	for (const ex of extraAddresses.slice(0, 2)) pushVariant(ex);
	pushVariant(shortAddr);

	const aveMatch = shortAddr.match(/^(\d+[a-z]?)\s+(\d+)(?:st|nd|rd|th)?\s+Ave\b/i);
	if (aveMatch && AVENUE_WORDS[aveMatch[2]]) {
		const wordAve = AVENUE_WORDS[aveMatch[2]].replace(/^./, (c) => c.toUpperCase());
		pushVariant(`${aveMatch[1]} ${wordAve} Ave`);
	}

	const addrExpr =
		addrVariants.length > 1
			? `(${addrVariants.slice(0, 3).map((a) => `"${a}"`).join(' OR ')})`
			: `"${addrVariants[0] || shortAddr}"`;

	return `${addrExpr} ${loc} (retail OR storefront OR "ground floor") (lease OR rent OR available OR sublease)`;
}

export function extractWindowSignSearchTerm(windowSignText: string | null | undefined): string | null {
	if (!windowSignText) return null;
	const clean = windowSignText.replace(/\s+/g, ' ').trim();
	if (clean.length < 4) return null;
	// Prefer exact phone number (massive precision boost for finding hidden broker flyers)
	const phoneMatch = clean.match(/(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/);
	if (phoneMatch) return `${phoneMatch[1]}-${phoneMatch[2]}-${phoneMatch[3]}`;
	// Next prefer a domain/URL on the sign
	const domainMatch = clean.match(/\b([a-z0-9-]{3,}\.(?:com|nyc|net|org|co|io))\b/i);
	if (domainMatch) return domainMatch[1].toLowerCase();
	// Otherwise extract a distinctive broker/firm name (strip generic "for lease / for rent / call" words)
	const stripped = clean
		.replace(/\b(?:for\s+(?:lease|rent|sale)|space\s+available|retail|storefront|commercial|call|contact|broker|available|immediately|now)\b/gi, ' ')
		.replace(/[^a-z0-9&\s'-]/gi, ' ')
		.replace(/^[-'\s]+|[-'\s]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (stripped.length >= 4 && stripped.length <= 42) return stripped;
	return null;
}

export function buildFallbackListingQuery(opts: {
	address: string;
	borough: string | null;
	alternateAddresses: string[];
	vacantAddresses?: string[];
	operatorName: string | null;
	windowSignText?: string | null;
}): string | null {
	const loc = opts.borough ? `${opts.borough} NYC` : 'NYC';
	const shortAddr = abbreviateAddressForQuery(opts.address);
	const allAddrs = [opts.address, ...(opts.vacantAddresses ?? []), ...opts.alternateAddresses];
	const rangeAddr = deriveAddressRangeFromFrontages(allAddrs);

	const alts: string[] = [];
	const pushAlt = (raw: string | null | undefined) => {
		if (!raw) return;
		const clean = abbreviateAddressForQuery(raw);
		if (
			clean &&
			clean.toLowerCase() !== shortAddr.toLowerCase() &&
			!alts.some((x) => x.toLowerCase() === clean.toLowerCase())
		) {
			alts.push(clean);
		}
	};
	pushAlt(rangeAddr);
	for (const v of opts.vacantAddresses ?? []) pushAlt(v);
	for (const a of opts.alternateAddresses) pushAlt(a);

	const topAlts = alts.slice(0, 2);
	const signTerm = extractWindowSignSearchTerm(opts.windowSignText);

	if (signTerm) {
		const addrGroup = [shortAddr, ...topAlts.slice(0, 1)].map((a) => `"${a}"`).join(' OR ');
		return `(${addrGroup}) ("${signTerm}" OR retail OR storefront OR flyer) (lease OR commercial OR available) ${loc}`;
	}
	if (opts.operatorName && topAlts.length > 0) {
		const addrGroup = [shortAddr, ...topAlts].map((a) => `"${a}"`).join(' OR ');
		return `(${addrGroup}) ("${opts.operatorName}" OR retail OR storefront OR flyer) (lease OR commercial OR available) ${loc}`;
	}
	if (opts.operatorName) {
		return `"${shortAddr}" "${opts.operatorName}" (retail OR commercial OR lease OR available OR flyer) ${loc}`;
	}
	if (topAlts.length > 0) {
		const addrGroup = topAlts.map((a) => `"${a}"`).join(' OR ');
		return `(${addrGroup}) ${loc} (retail OR storefront OR "ground floor" OR commercial) (lease OR rent OR available OR brochure)`;
	}
	return `"${shortAddr}" ${loc} (commercial OR retail OR storefront) (broker OR flyer OR loopnet OR crexi OR available)`;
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

export function normalizeStreetText(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/[\u2010-\u2015\u2212]/g, '-')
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

/**
 * Checks if a numeric NYC house number (e.g. "117") or range (e.g. "115-125") matches
 * any house number or same-side street range token present in normalized text.
 * Preserves Queens hyphenated numbers (e.g. "41-15") where lo >= hi or exact match is required.
 */
function houseNumberMatchesText(houseNum: string, normText: string): boolean {
	const escaped = houseNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const exactRe = new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`);
	if (exactRe.test(normText)) return true;

	// If target is a plain integer (or number+letter like 119a -> 119), check hyphenated street ranges in text (e.g. "115-125")
	const targetIntMatch = houseNum.match(/^(\d+)[a-z]?$/i);
	const targetRangeMatch = houseNum.match(/^(\d+)-(\d+)$/);

	const tokens = normText.split(' ');
	if (targetIntMatch) {
		const targetInt = parseInt(targetIntMatch[1], 10);
		if (!Number.isFinite(targetInt) || targetInt <= 0) return false;
		for (const tok of tokens) {
			// Match "115a" for "115"
			const plainTok = tok.match(/^(\d+)[a-z]$/i);
			if (plainTok && parseInt(plainTok[1], 10) === targetInt) return true;

			// Match NYC same-side address range "115-125" (lo < hi, span <= 40, same odd/even parity)
			const rng = tok.match(/^(\d+)-(\d+)$/);
			if (!rng) continue;
			const lo = parseInt(rng[1], 10);
			const hi = parseInt(rng[2], 10);
			if (lo < hi && hi - lo <= 40 && lo % 2 === hi % 2) {
				if (targetInt >= lo && targetInt <= hi && targetInt % 2 === lo % 2) {
					return true;
				}
			}
		}
		return false;
	}

	if (targetRangeMatch) {
		const tLo = parseInt(targetRangeMatch[1], 10);
		const tHi = parseInt(targetRangeMatch[2], 10);
		if (tLo < tHi && tHi - tLo <= 40 && tLo % 2 === tHi % 2) {
			for (const tok of tokens) {
				const single = tok.match(/^(\d+)[a-z]?$/i);
				if (single) {
					const n = parseInt(single[1], 10);
					if (n >= tLo && n <= tHi && n % 2 === tLo % 2) return true;
				}
				const rng = tok.match(/^(\d+)-(\d+)$/);
				if (rng) {
					const lo = parseInt(rng[1], 10);
					const hi = parseInt(rng[2], 10);
					if (lo < hi && hi - lo <= 40 && lo % 2 === hi % 2 && lo % 2 === tLo % 2) {
						if (Math.max(tLo, lo) <= Math.min(tHi, hi)) return true;
					}
				}
			}
		}
	}

	return false;
}

export function textMatchesAddress(text: string, addresses: string[]): boolean {
	if (!text) return false;
	const normText = normalizeStreetText(text);

	for (const addr of addresses) {
		const parsed = tokenizeAddress(addr);
		if (!parsed) continue;
		if (!houseNumberMatchesText(parsed.houseNum, normText)) continue;
		const allCoreFound = parsed.streetTokens.every((tok) => {
			const re = new RegExp(`(?:^|\\s)${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
			return re.test(normText);
		});
		if (allCoreFound) return true;
	}
	return false;
}

/**
 * Extracts candidate NYC street addresses (including hyphenated lot ranges like "115-125 W 30th St"
 * and Queens hyphenated house numbers like "41-15 Main St") from a listing title/URL/snippet.
 * Used by the supply-side pre-scan matcher to join discovered broker listings back to exact BBLs.
 */
export function extractNycAddressesFromText(text: string): string[] {
	if (!text) return [];
	const cleaned = text.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[_|]/g, ' ');
	const re =
		/\b(\d{1,5}(?:-\d{1,5})?[A-Za-z]?)\s+((?:(?:E|W|N|S|East|West|North|South)\.?\s+)?(?:\d{1,3}(?:st|nd|rd|th)\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Dr(?:ive)?|Blvd|Boulevard)|(?:Avenue\s+[A-D]|Ave\.?\s+[A-D]|First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth|Eleventh|Twelfth|Lexington|Madison|Park|Amsterdam|Columbus|Broadway|Bowery|Canal|Houston|Delancey|Bleecker|Christopher|Hudson|Greenwich|Mercer|Greene|Wooster|Spring|Broome|Grand|Prince|Mulberry|Mott|Lafayette|Fulton|Nassau|Wall|Water|Pearl|Stone|Cortlandt|Chambers|Warren|Murray|Barclay|Vesey|Liberty|Rector|St\.?\s*Marks|Bedford|Berry|Wythe|Kent|Franklin|Manhattan|Flatbush|Atlantic|Fulton|Court|Smith|Bergen|Dean|Pacific|Myrtle|DeKalb|Nostrand|Knickerbocker|Graham|Metropolitan|Grand|Steinway|Northern|Queens|Roosevelt|Austin|Jamaica|Main|Kissena|Fordham|Arthur|Third|Jerome|Concourse|Victory|Bay|Hylan|Forest)\b(?:\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Blvd|Boulevard|Pkwy|Parkway|Sq|Square|Ln|Lane|Ct|Court|Ter|Terrace|Way|South|North|East|West))?|[A-Z][a-z]{2,18}(?:\s+[A-Z][a-z]{2,18})?\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Blvd|Boulevard|Pkwy|Parkway|Sq|Square|Ln|Lane|Ct|Court|Ter|Terrace|Way)))\b/gi;

	const out: string[] = [];
	const seen = new Set<string>();
	let m: RegExpExecArray | null;
	while ((m = re.exec(cleaned)) !== null) {
		const rawNum = m[1];
		const rawStreet = m[2].replace(/\s+/g, ' ').trim();
		// Reject years like "2025 Street" or implausibly large phone prefixes
		if (/^(?:19|20)\d{2}$/.test(rawNum) && !/^(?:broadway|fifth|lexington|madison|park|amsterdam|columbus|second|third|first|atlantic|flatbush|fulton|queens|northern|jamaica|jerome)/i.test(rawStreet)) {
			continue;
		}
		const candidate = `${rawNum} ${rawStreet}`;
		const key = normalizeStreetText(candidate);
		if (key && !seen.has(key)) {
			seen.add(key);
			out.push(candidate);
			if (out.length >= 6) break;
		}
	}
	return out;
}

export function extractAskingRentFromText(text: string): string | null {
	if (!text) return null;
	const patterns: Array<{ re: RegExp; format: (m: RegExpMatchArray) => string }> = [
		{
			re: /\$\s?(\d{1,3}(?:,\d{3})+|\d{4,6})\s*(?:USD\s*)?(?:\/\s*(?:mo(?:nth)?)|per\s+month|monthly)\b/i,
			format: (m) => `$${m[1]}/mo`
		},
		{
			re: /\$\s?(\d{2,4}(?:\.\d{1,2})?)\s*(?:USD\s*)?(?:\/\s*(?:sq\.?\s*ft\.?|sf)|per\s+sq\.?\s*ft\.?|psf)(?:\s*(?:\/\s*yr|per\s+year|annually))?\b/i,
			format: (m) => `$${m[1]}/SF`
		},
		{
			// LoopNet snippet format: "Retail for Lease 1,200 SF. $210.00 ..." or "783 SF. $136.00 ..."
			re: /\b(?:\d{1,2},\d{3}|\d{3,5})\s*(?:sq\.?\s*ft\.?|sf)\.?\s*[-–|·,]?\s*\$\s?(\d{2,4}(?:\.\d{1,2})?)(?:\s*(?:\.{2,3}|\s|$))/i,
			format: (m) => {
				const num = Number(m[1]);
				if (!Number.isFinite(num) || num < 20 || num > 1500) return '';
				return `$${Math.round(num)}/SF`;
			}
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

export function parseRentEconomics(
	askingRent: string | null | undefined,
	rentPeriod: ScrapedListingSpecs['rentPeriod'] | null | undefined,
	listingSqft: number | null | undefined
): { monthlyRentUsd: number | null; annualPerSqftUsd: number | null } {
	if (!askingRent || typeof askingRent !== 'string') {
		return { monthlyRentUsd: null, annualPerSqftUsd: null };
	}
	const clean = askingRent.trim();
	const numMatch = clean.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)/);
	if (!numMatch) return { monthlyRentUsd: null, annualPerSqftUsd: null };
	const amount = Number(numMatch[1].replace(/,/g, ''));
	if (!Number.isFinite(amount) || amount <= 0) {
		return { monthlyRentUsd: null, annualPerSqftUsd: null };
	}

	const validSqft =
		typeof listingSqft === 'number' && Number.isFinite(listingSqft) && listingSqft >= 150 && listingSqft <= 150000
			? listingSqft
			: null;

	const isPerSf =
		rentPeriod === 'per_sf_yr' || /(?:\bpsf\b|\/\s*(?:sf|sq\.?\s*ft)|per\s+sq\.?\s*ft)/i.test(clean);
	const isMonthly =
		!isPerSf && (rentPeriod === 'monthly' || /(?:\/\s*mo(?:nth)?|per\s+month|monthly)/i.test(clean));
	const isAnnual =
		!isPerSf && !isMonthly && (rentPeriod === 'annual' || /(?:\/\s*yr|\/\s*year|per\s+year|annually)/i.test(clean));

	if (isPerSf) {
		if (amount < 15 || amount > 2500) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		const annualPerSqftUsd = Math.round(amount);
		const monthlyRentUsd = validSqft ? Math.round((amount * validSqft) / 12) : null;
		return { monthlyRentUsd, annualPerSqftUsd };
	}
	if (isMonthly) {
		if (amount < 1200 || amount > 500000) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		const monthlyRentUsd = Math.round(amount);
		const annualPerSqftUsd = validSqft ? Math.round((amount * 12) / validSqft) : null;
		return {
			monthlyRentUsd,
			annualPerSqftUsd: annualPerSqftUsd && annualPerSqftUsd >= 15 && annualPerSqftUsd <= 2500 ? annualPerSqftUsd : null
		};
	}
	if (isAnnual) {
		if (amount < 15000 || amount > 6000000) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		const monthlyRentUsd = Math.round(amount / 12);
		const annualPerSqftUsd = validSqft ? Math.round(amount / validSqft) : null;
		return {
			monthlyRentUsd,
			annualPerSqftUsd: annualPerSqftUsd && annualPerSqftUsd >= 15 && annualPerSqftUsd <= 2500 ? annualPerSqftUsd : null
		};
	}
	return { monthlyRentUsd: null, annualPerSqftUsd: null };
}

export function computeDaysOnMarket(listingDate: string | null | undefined, nowMs = Date.now()): number | null {
	if (!listingDate || typeof listingDate !== 'string') return null;
	const clean = listingDate.trim();
	if (!clean) return null;
	const parsedMs = Date.parse(clean);
	if (!Number.isFinite(parsedMs)) return null;
	const days = Math.floor((nowMs - parsedMs) / (1000 * 60 * 60 * 24));
	if (days < 0 || days > 1825) return null;
	return days;
}

interface RawSearchResult {
	url?: string;
	title?: string;
	description?: string;
	published_at?: string | null;
	highlights?: string[];
}

export function dedupeListingCandidates(candidates: ListingCandidate[]): ListingCandidate[] {
	const sorted = [...candidates].sort((a, b) => b.score - a.score);
	const out: ListingCandidate[] = [];
	const seenCostarIds = new Set<string>();
	const seenCanonical = new Set<string>();
	const seenHosts = new Set<string>();

	for (const c of sorted) {
		const canonical = c.url.split('#')[0].replace(/\/+$/, '').toLowerCase();
		if (seenCanonical.has(canonical)) continue;
		if (c.costarId && seenCostarIds.has(c.costarId)) continue;

		let host = '';
		try {
			host = new URL(c.url).hostname.replace(/^www\./, '').toLowerCase();
		} catch {
			host = '';
		}
		// Never return two duplicate URLs from the same broker host (e.g., two Showcase paths for the same property)
		if (host && seenHosts.has(host)) continue;

		seenCanonical.add(canonical);
		if (c.costarId) seenCostarIds.add(c.costarId);
		if (host) seenHosts.add(host);
		out.push(c);
	}
	return out.slice(0, 5);
}

export function scoreAndFilterSearchResults(
	results: RawSearchResult[],
	targetAddresses: string[]
): ListingCandidate[] {
	const rawOut: ListingCandidate[] = [];

	for (const r of results) {
		const url = typeof r.url === 'string' ? r.url.trim() : '';
		if (!url || !/^https?:\/\//i.test(url)) continue;

		const title = typeof r.title === 'string' ? r.title.trim() : '';
		const desc = typeof r.description === 'string' ? r.description.trim() : '';
		const highlights = Array.isArray(r.highlights)
			? r.highlights.filter((h): h is string => typeof h === 'string').join(' ')
			: '';
		const combined = `${title} ${desc} ${highlights} ${decodeURIComponentSafe(url)}`;

		const brokerInfo = detectBrokerFromUrl(url);
		if (NON_LISTING_URL_RE.test(url)) continue;
		if (GOV_OR_CIVIC_DOC_RE.test(`${url} ${title} ${desc}`)) continue;
		const matchesAddr = textMatchesAddress(combined, targetAddresses);
		if (!matchesAddr) continue;

		const hasRetailSignal = RETAIL_SIGNAL_RE.test(combined);
		let host = '';
		try {
			host = new URL(url).hostname.toLowerCase();
		} catch {
			host = '';
		}
		const isConsumerPortal = CONSUMER_PORTAL_HOST_RE.test(host);
		if (isConsumerPortal) {
			// Consumer residential portals (StreetEasy, Compass, Corcoran, Elliman, PropertyShark)
			// must explicitly state retail/commercial in the title or URL — never match apartment listings
			const titleOrUrl = `${title} ${decodeURIComponentSafe(url)}`;
			if (!/\b(?:retail|storefront|commercial|ground\s*floor)\b/i.test(titleOrUrl)) continue;
		}
		if (OCR_JUNK_RE.test(combined)) continue;
		if (!hasRetailSignal && !brokerInfo.isKnown) continue;
		if (!brokerInfo.isKnown && (!ACTIVE_LEASE_EXPLICIT_RE.test(combined) || !GROUND_FLOOR_RE.test(combined))) {
			continue;
		}

		if (RESIDENTIAL_NOISE_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) continue;
		if (FOR_SALE_ONLY_RE.test(combined) && !ACTIVE_LEASE_EXPLICIT_RE.test(combined)) continue;
		if (UPPER_FLOOR_ONLY_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) continue;
		if (/streeteasy\.com\/(?:building|rental)\/[^?]*\/(?:apt|unit)-/i.test(url)) continue;

		const askingRent = extractAskingRentFromText(combined);
		const sqft = extractSqftFromText(combined);
		// Hard stale phrases always reject; softer phrases ("recently leased" / "space leased")
		// only reject when no active rent or current availability signal is also present on a multi-space page.
		if (HARD_STALE_RE.test(combined)) continue;
		if (STALE_LEASED_RE.test(combined) && !askingRent && !/\b(?:available\s+now|for\s+lease|for\s+rent|space\s+available)\b/i.test(combined)) {
			continue;
		}

		let score = 0;
		if (brokerInfo.isKnown) score += 35;
		// Prefer live LoopNet / Crexi / Showcase web pages over static PDF flyers so we get latest price updates + interior photos
		if (/(?:^|\.)loopnet\.com$/i.test(host) || /(?:^|\.)crexi\.com$/i.test(host)) score += 12;
		if (brokerInfo.isPdf) score += 10;
		if (GROUND_FLOOR_RE.test(combined)) score += 20;
		if (hasRetailSignal) score += 10;
		if (askingRent) score += 20;
		if (sqft) score += 8;

		if (score < 15) continue;

		const econ = parseRentEconomics(askingRent, null, sqft);
		const snippetSource = (highlights || desc || title).replace(/\s+/g, ' ').trim();
		rawOut.push({
			url,
			title: title || brokerInfo.label || url,
			broker: brokerInfo.label,
			askingRent,
			sqft,
			monthlyRentUsd: econ.monthlyRentUsd,
			annualPerSqftUsd: econ.annualPerSqftUsd,
			snippet: snippetSource.slice(0, 260),
			isPdf: brokerInfo.isPdf,
			isKnownBroker: brokerInfo.isKnown,
			publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
			costarId: extractCostarListingId(url),
			score
		});
	}

	return dedupeListingCandidates(rawOut);
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Filters raw scraped page images down to real interior, kitchen, storefront, or floorplan photos
 * while dropping logos, agent headshots, map markers, and UI icons.
 */
export function extractListingPhotos(
	rawImages: Array<{ url?: string; alt?: string | null }> | null | undefined
): ListingPhotoItem[] {
	if (!Array.isArray(rawImages) || rawImages.length === 0) return [];
	const out: ListingPhotoItem[] = [];
	const seen = new Set<string>();
	const seenAlts = new Set<string>();

	const BAD_IMAGE_RE =
		/(?:\.svg(?:$|\?)|\/icons?\/|\/sprites?\/|avatar|headshot|agent|broker|logo|badge|marker|pin|mapavatar|maps\.googleapis|staticmap|recaptcha|pixel|1x1|spacer|placeholder|favicon|banner-ad|doubleclick|facebook|twitter|linkedin|instagram)/i;
	const COSTAR_THUMB_OR_AGENT_RE = /images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/[^/]+\/(?:105|106|107|108|110)\//i;
	const COSTAR_FULL_PHOTO_RE = /images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/([^/]+)\/(?:112|114|115|116|117|118)\//i;

	// Detect if LoopNet includes numbered carousel slides ("Image 1 of 5") so we drop duplicate unnumbered "Image 1" hero
	const hasNumberedSlides = rawImages.some(
		(img) => typeof img?.alt === 'string' && /\b(?:image|photo)\s*\d+\s*of\s*\d+/i.test(img.alt)
	);

	for (const img of rawImages) {
		const url = typeof img?.url === 'string' ? img.url.trim() : '';
		if (!url || !/^https?:\/\//i.test(url)) continue;
		const alt = typeof img?.alt === 'string' ? img.alt.replace(/\s+/g, ' ').trim() : null;
		const combined = `${url} ${alt || ''}`;

		if (BAD_IMAGE_RE.test(combined)) continue;
		if (COSTAR_THUMB_OR_AGENT_RE.test(url)) continue;
		if (!/\.(?:jpe?g|png|webp)(?:$|\?)/i.test(url) && !COSTAR_FULL_PHOTO_RE.test(url) && !/images\.crexi\.com/i.test(url)) {
			continue;
		}

		const costarMatch = url.match(COSTAR_FULL_PHOTO_RE);
		// On CoStar portals (LoopNet/Showcase), require full photo size (/112-/118)
		if (/images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)/i.test(url) && !costarMatch) {
			continue;
		}

		// Drop LoopNet's redundant unnumbered "Image 1" / "Primary Photo" duplicate when "Image 1 of N" exists
		if (
			hasNumberedSlides &&
			alt &&
			(/^(?:primary\s+photo|image\s*1|photo\s*1)$/i.test(alt) ||
				(/\bfor\s+(?:lease|rent)\s*[-–]?\s*(?:primary\s+photo|image\s*1)$/i.test(alt) &&
					!/\bof\s+\d+/i.test(alt)))
		) {
			continue;
		}

		// Dedupe CoStar images by asset hash so different size variants (112 vs 116 vs 118)
		// or .com vs .co.uk mirrors never show the exact same photo twice.
		const key = costarMatch ? `costar:${costarMatch[1].toLowerCase()}` : url.split('?')[0].toLowerCase();
		if (seen.has(key)) continue;

		// Also catch repeated hero images that share an identical non-numbered alt label
		const normAlt = alt ? alt.toLowerCase().replace(/\s+/g, ' ').trim() : '';
		if (normAlt && !/(?:photo|image)\s*\d+/i.test(normAlt) && seenAlts.has(normAlt)) continue;

		seen.add(key);
		if (normAlt && !/(?:photo|image)\s*\d+/i.test(normAlt)) seenAlts.add(normAlt);

		out.push({
			url,
			alt: alt ? alt.slice(0, 120) : null
		});
		if (out.length >= 6) break;
	}

	return out;
}

/**
 * Extracts high-resolution interior & storefront listing photos directly from scraped page HTML.
 * Using `formats: { markdown: true, html: true }` avoids Context.dev's slow `images` timeout on
 * JS-heavy broker galleries (LoopNet, Crexi, Showcase) and recovers the full photo carousel in <1s.
 */
export function extractListingPhotosFromHtml(html: string, sourceUrl: string): ListingPhotoItem[] {
	if (!html || html.length < 100) return [];
	const rawImages: Array<{ url: string; alt: string | null }> = [];

	// 1. CoStar portals (LoopNet / Showcase / CityFeet): extract all /i2/<hash>/<size>/image.jpg URLs
	// and prefer high-res sizes (/117, /116, /112) in document order!
	const costarByHash = new Map<string, { url: string; priority: number }>();
	const costarRe =
		/https?:\/\/images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/([^/"'\s<>]+)\/(117|116|118|115|114|112)\/image\.(?:jpe?g|png|webp)/gi;
	const SIZE_PRIORITY: Record<string, number> = {
		'117': 6,
		'116': 5,
		'118': 4,
		'115': 3,
		'114': 2,
		'112': 1
	};
	let cm: RegExpExecArray | null;
	while ((cm = costarRe.exec(html)) !== null) {
		const fullUrl = cm[0];
		const hash = cm[1].toLowerCase();
		const prio = SIZE_PRIORITY[cm[2]] ?? 1;
		const existing = costarByHash.get(hash);
		if (!existing || prio > existing.priority) {
			costarByHash.set(hash, { url: fullUrl, priority: prio });
		}
	}
	if (costarByHash.size > 0) {
		let idx = 1;
		for (const { url } of costarByHash.values()) {
			rawImages.push({ url, alt: `Listing photo ${idx++}` });
			if (rawImages.length >= 12) break;
		}
	}

	// 2. Crexi & direct broker portals: scan <meta property="og:image"> and <img src/data-src>
	if (rawImages.length === 0) {
		const ogRe = /<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/gi;
		let om: RegExpExecArray | null;
		while ((om = ogRe.exec(html)) !== null) {
			rawImages.push({ url: om[1], alt: 'Listing photo' });
		}

		const crexiRe = /https?:\/\/images\.crexi\.com\/assets\/[^\s"'<>]+?\.(?:jpe?g|png|webp)(?:\?[^\s"'<>]*)?/gi;
		let xm: RegExpExecArray | null;
		while ((xm = crexiRe.exec(html)) !== null) {
			rawImages.push({ url: xm[0], alt: null });
			if (rawImages.length >= 16) break;
		}

		const imgTagRe = /<img\b[^>]*>/gi;
		let im: RegExpExecArray | null;
		while ((im = imgTagRe.exec(html)) !== null) {
			const tag = im[0];
			const srcMatch = tag.match(/\b(?:data-src|data-lazy-src|src)=["'](https?:\/\/[^"']+)["']/i);
			if (!srcMatch) continue;
			const altMatch = tag.match(/\balt=["']([^"']*)["']/i);
			rawImages.push({ url: srcMatch[1], alt: altMatch ? altMatch[1] : null });
			if (rawImages.length >= 30) break;
		}
	}

	// Also allow relative sourceUrl fallback ignored — only absolute HTTPS/HTTP URLs
	void sourceUrl;
	return extractListingPhotos(rawImages);
}

export function extractFlyerPdfUrlFromMarkdown(markdown: string, sourceUrl: string): string | null {
	if (/\.pdf(?:$|\?)/i.test(sourceUrl) && !GOV_OR_CIVIC_DOC_RE.test(sourceUrl)) {
		return sourceUrl;
	}
	if (!markdown) return null;
	const matches = markdown.match(/https?:\/\/[^\s)"'<>]+\.pdf(?:\?[^\s)"'<>]*)?/gi) || [];
	for (const raw of matches) {
		const clean = raw.replace(/[.,;]+$/, '');
		if (GOV_OR_CIVIC_DOC_RE.test(clean)) continue;
		if (/privacy|terms|policy|fair-housing|sop|standard-operating/i.test(clean)) continue;
		return clean;
	}
	return null;
}

export function buildListingExtractionPrompt(opts: {
	address: string;
	borough: string | null;
	url: string;
	markdown: string;
}): { system: string; user: string } {
	const system = `You are a neutral NYC commercial real-estate data extractor. Parse ONE commercial listing page or broker PDF flyer (given as Markdown) into strict JSON.

Rules:
- Report ONLY facts explicitly stated on the page. Never guess or invent numbers, rents, or amenities; return null when unstated.
- Keep "summary" strictly factual, neutral, and informative (2-3 sentences, max 55 words). Capture EVERY concrete business/space fact on the page: turnkey business-for-sale or prior use (e.g., "Turnkey Chinese takeout restaurant for sale"), ground vs. basement SF split, key equipment/buildout (commercial kitchen, walk-in cooler/freezer, freight elevator, hood, kiosks), lease structure (e.g., "5+5 lease with ~4 years remaining"), and whether key money applies — without repeating the street address, broker fluff ("prime gem", "rare opportunity", "vibrant", "charming"), or filler meta-commentary ("The listing does not specify..."). Never contradict yourself.
- Keep "basementNotes", "leaseTerm", and "useNotes" ultra-short stat values (2-5 words, never full sentences): e.g. basementNotes="600 SF + freight elevator", leaseTerm="5+5 (~4 yrs left)" or "Thru Jan 2034", useNotes="Turnkey Chinese takeout" or "Dry use only".
- Capture "groundSqft" (ground floor only when split is stated, e.g. 800), "basementSqft" (basement/lower level SF when stated, e.g. 600), and "totalSqft" (total combined leased SF when stated, e.g. 1400).
- Capture up to 4 concise, factual "highlights" (concrete buildout/equipment/lease details not already shown in the stat chips) and up to 6 "infrastructureTags" (e.g. "Commercial kitchen", "Walk-in cooler", "Walk-in freezer", "Freight elevator", "Self-ordering kiosks", "Vented exhaust hood").
- Distinguish ground-floor retail/storefront spaces from upstairs office or residential units. If the page is ONLY an upstairs office suite, residential apartment, or building directory with no active retail lease, set isGroundFloorRetail=false.
- If the page says the listing is expired, leased, off-market, or no longer advertised, set listingStatus="off_market" or "leased".
- If asking rent says "Upon Request", "Request Info", or is unstated, set askingRent=null and rentPeriod="upon_request". If BOTH a monthly rent (e.g. "$15,805/mo") and a $/SF/yr figure are stated, prefer the explicit monthly rent in "askingRent" with rentPeriod="monthly".
- For multi-space buildings, list ONLY ground-floor / retail / retail+basement spaces in "spaces" (exclude 2nd+ floor office suites).
- Return STRICT JSON matching this shape:
{
  "listingStatus": "for_lease" | "leased" | "off_market" | "unknown",
  "listingType": "direct_lease" | "sublease" | "assignment" | "key_money" | "unknown",
  "isGroundFloorRetail": true | false | null,
  "summary": string | null,
  "askingRent": string | null,
  "rentPeriod": "monthly" | "per_sf_yr" | "annual" | "upon_request" | null,
  "leaseType": string | null,
  "leaseTerm": string | null,
  "keyMoney": string | null,
  "groundSqft": number | null,
  "basementSqft": number | null,
  "totalSqft": number | null,
  "basementNotes": string | null,
  "frontageFt": number | null,
  "ceilingHeightFt": number | null,
  "ventedForFood": true | false | null,
  "useNotes": string | null,
  "possession": string | null,
  "floorLevel": string | null,
  "brokerage": string | null,
  "brokerContact": string | null,
  "brokerPhone": string | null,
  "brokerEmail": string | null,
  "listingDate": string | null,
  "highlights": string[],
  "infrastructureTags": string[], // plain human-readable labels like "Commercial kitchen", "Walk-in cooler", "Freight elevator" (never snake_case)
  "spaces": [{ "label": string, "floor": string | null, "sqft": number | null, "askingRent": string | null, "status": string | null }]
}`;

	const user = `Target NYC property: ${opts.address}${opts.borough ? `, ${opts.borough}, NY` : ', NYC'}
Source URL: ${opts.url}

Page Markdown:
${opts.markdown.slice(0, 7500)}`;

	return { system, user };
}

/**
 * Deterministic zero-LLM parser for clean listing Markdown — used as a reliable fallback
 * when no LLM extractor is configured or during offline fixture tests.
 */
export function extractSpecsDeterministicFromMarkdown(markdown: string, url: string): Record<string, unknown> {
	const text = (markdown || '').replace(/\s+/g, ' ').trim();
	const brokerInfo = detectBrokerFromUrl(url);

	if (STALE_LEASED_RE.test(text)) {
		return {
			listingStatus: 'off_market',
			listingType: 'unknown',
			isGroundFloorRetail: null,
			brokerage: brokerInfo.label
		};
	}

	const isGroundFloorRetail =
		GROUND_FLOOR_RE.test(text) || RETAIL_SIGNAL_RE.test(text)
			? true
			: RESIDENTIAL_NOISE_RE.test(text) || UPPER_FLOOR_ONLY_RE.test(text)
				? false
				: null;

	const askingRent = extractAskingRentFromText(text);
	const uponRequest = !askingRent && /\b(?:upon\s+request|request\s+info\s+for\s+rent|call\s+for\s+pricing)\b/i.test(text);
	const groundSqft = extractSqftFromText(text);

	const leaseTypeMatch = text.match(/\b(Modified\s+Gross|Triple\s+Net|NNN|Full\s+Service|Gross\s+Lease|Net\s+Lease)\b/i);
	const keyMoneyMatch = text.match(/\bkey\s+money\s*(?::|-)?\s*(\$\s?[\d,]+|upon\s+request)\b/i);
	const phoneMatch = text.match(/(?:\+?1[-.\s]?)?\(?\b([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/);
	const availMatch = text.match(/\b(?:available|possession)\s*(?::|-)?\s*(now|immediate|immediately|arranged|q[1-4]\s*20\d\d|[a-z]{3,9}\s+20\d\d)\b/i);
	const vented = /\b(?:vented|black\s+iron|cooking\s+allowed|gas\s+kitchen|exhaust\s+hood)\b/i.test(text)
		? true
		: /\b(?:dry\s+use\s+only|no\s+cooking|no\s+venting|unvented)\b/i.test(text)
			? false
			: null;

	const listingType = /\bkey\s+money\b/i.test(text)
		? 'key_money'
		: /\bsublease\b/i.test(text)
			? 'sublease'
			: /\bassignment\b/i.test(text)
				? 'assignment'
				: 'direct_lease';

	return {
		listingStatus: isGroundFloorRetail === false ? 'off_market' : 'for_lease',
		listingType,
		isGroundFloorRetail,
		summary: null,
		askingRent,
		rentPeriod: uponRequest ? 'upon_request' : null,
		leaseType: leaseTypeMatch ? leaseTypeMatch[1] : null,
		leaseTerm: null,
		keyMoney: keyMoneyMatch ? keyMoneyMatch[1] : null,
		groundSqft,
		basementSqft: null,
		basementNotes: /\blarge\s+basement\b/i.test(text)
			? 'Large basement'
			: /\b(?:full\s+basement|lower\s+level)\b/i.test(text)
				? 'Lower level / basement included'
				: null,
		frontageFt: null,
		ceilingHeightFt: null,
		ventedForFood: vented,
		useNotes: null,
		possession: availMatch ? availMatch[1] : null,
		floorLevel: GROUND_FLOOR_RE.test(text) ? 'Ground Floor' : null,
		brokerage: brokerInfo.label,
		brokerContact: null,
		brokerPhone: phoneMatch ? `(${phoneMatch[1]}) ${phoneMatch[2]}-${phoneMatch[3]}` : null,
		brokerEmail: null,
		listingDate: null,
		highlights: [],
		infrastructureTags: [],
		spaces: []
	};
}

function sanitizePositiveNumber(val: unknown, min: number, max: number): number | null {
	if (typeof val !== 'number' || !Number.isFinite(val)) return null;
	if (val < min || val > max) return null;
	return Math.round(val * 10) / 10;
}

function sanitizeOptionalString(val: unknown, maxLen: number): string | null {
	if (typeof val !== 'string') return null;
	const clean = val.replace(/\s+/g, ' ').trim();
	if (!clean || /^(?:none|n\/a|unknown|null|-|tbd)$/i.test(clean)) return null;
	return clean.slice(0, maxLen);
}

function sanitizePhone(val: unknown): string | null {
	if (typeof val !== 'string') return null;
	const m = val.match(/(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/);
	return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null;
}

function sanitizeSpaces(raw: unknown): ListingSpaceItem[] {
	if (!Array.isArray(raw)) return [];
	const out: ListingSpaceItem[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const obj = item as Record<string, unknown>;
		const label = sanitizeOptionalString(obj.label, 48);
		const floor = sanitizeOptionalString(obj.floor, 32);
		const checkText = `${label || ''} ${floor || ''}`;
		// Drop upper-floor office suites that might have slipped into multi-space tables
		if (UPPER_FLOOR_ONLY_RE.test(checkText) && !GROUND_FLOOR_RE.test(checkText)) continue;
		const sqft = sanitizePositiveNumber(obj.sqft, 100, 150000);
		const rawRent = sanitizeOptionalString(obj.askingRent, 40);
		const askingRent =
			rawRent && !/upon\s+request|request\s+info|call\s+for\s+pricing/i.test(rawRent) ? rawRent : null;
		const econ = parseRentEconomics(askingRent, null, sqft);
		if (!label && !sqft && !askingRent) continue;
		out.push({
			label: label || floor || 'Ground Floor',
			floor,
			sqft,
			askingRent,
			monthlyRentUsd: econ.monthlyRentUsd,
			annualPerSqftUsd: econ.annualPerSqftUsd,
			status: sanitizeOptionalString(obj.status, 32)
		});
		if (out.length >= 6) break;
	}
	return out;
}

export function normalizeScrapedSpecs(
	raw: unknown,
	listingSqftHint: number | null = null,
	extras: {
		photos?: ListingPhotoItem[];
		flyerPdfUrl?: string | null;
		nowMs?: number;
	} = {}
): ScrapedListingSpecs | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const rawStatus = typeof obj.listingStatus === 'string' ? obj.listingStatus : 'unknown';
	const listingStatus =
		rawStatus === 'for_lease' || rawStatus === 'leased' || rawStatus === 'off_market'
			? rawStatus
			: 'unknown';

	const rawType = typeof obj.listingType === 'string' ? obj.listingType : 'unknown';
	const listingType: ScrapedListingSpecs['listingType'] =
		rawType === 'direct_lease' ||
		rawType === 'sublease' ||
		rawType === 'assignment' ||
		rawType === 'key_money'
			? rawType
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
		rawRent && !/upon\s+request|request\s+info|call\s+for\s+pricing|contact\s+for\s+pric|negotiable|unpriced|inquire/i.test(rawRent)
			? rawRent
			: null;

	const groundSqft = sanitizePositiveNumber(obj.groundSqft, 100, 150000);
	const basementSqft = sanitizePositiveNumber(obj.basementSqft, 50, 150000);
	const explicitTotalSqft = sanitizePositiveNumber(obj.totalSqft, 100, 150000);
	const summedSqft = groundSqft && basementSqft ? Math.round(groundSqft + basementSqft) : null;
	const totalSqft = explicitTotalSqft ?? summedSqft ?? groundSqft ?? listingSqftHint ?? null;
	// When monthly rent covers ground + basement (e.g. 800 SF ground + 600 SF basement = 1,400 SF),
	// use the combined leased SF for $/SF/yr so the math reconciles accurately with the listing!
	const psfBasisSqft =
		basementSqft && totalSqft && totalSqft > (groundSqft ?? 0)
			? totalSqft
			: (groundSqft ?? totalSqft ?? listingSqftHint);
	const psfIsBlended = Boolean(
		basementSqft && totalSqft !== null && psfBasisSqft === totalSqft && groundSqft !== null && totalSqft > groundSqft
	);
	const econ = parseRentEconomics(askingRent, rentPeriod, psfBasisSqft);
	const listingDate = sanitizeOptionalString(obj.listingDate, 32);
	const highlights = Array.isArray(obj.highlights)
		? obj.highlights
				.map((h) => sanitizeOptionalString(h, 130))
				.filter((h): h is string => Boolean(h))
				.slice(0, 4)
		: [];

	const infrastructureTags = Array.isArray(obj.infrastructureTags)
		? obj.infrastructureTags
				.map((t) => sanitizeOptionalString(t, 44))
				.filter((t): t is string => Boolean(t))
				.map((t) => {
					const spaced = t.includes('_') ? t.replace(/_+/g, ' ') : t;
					return spaced.charAt(0).toUpperCase() + spaced.slice(1);
				})
				.slice(0, 6)
		: [];

	const emailRaw = sanitizeOptionalString(obj.brokerEmail, 80);
	const brokerEmail = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : null;

	return {
		listingStatus,
		listingType,
		isGroundFloorRetail:
			typeof obj.isGroundFloorRetail === 'boolean' ? obj.isGroundFloorRetail : null,
		summary: sanitizeOptionalString(obj.summary, 420),
		askingRent,
		rentPeriod,
		monthlyRentUsd: econ.monthlyRentUsd,
		annualPerSqftUsd: econ.annualPerSqftUsd,
		leaseType: sanitizeOptionalString(obj.leaseType, 36),
		leaseTerm: sanitizeOptionalString(obj.leaseTerm, 44),
		keyMoney: sanitizeOptionalString(obj.keyMoney, 40),
		groundSqft,
		basementSqft,
		totalSqft,
		psfIsBlended,
		basementNotes: sanitizeOptionalString(obj.basementNotes, 96),
		frontageFt: sanitizePositiveNumber(obj.frontageFt, 5, 500),
		ceilingHeightFt: sanitizePositiveNumber(obj.ceilingHeightFt, 7, 60),
		ventedForFood: typeof obj.ventedForFood === 'boolean' ? obj.ventedForFood : null,
		useNotes: sanitizeOptionalString(obj.useNotes, 128),
		possession: sanitizeOptionalString(obj.possession, 40),
		floorLevel: sanitizeOptionalString(obj.floorLevel, 48),
		brokerage: sanitizeOptionalString(obj.brokerage, 60),
		brokerContact: sanitizeOptionalString(obj.brokerContact, 56),
		brokerPhone: sanitizePhone(obj.brokerPhone),
		brokerEmail,
		listingDate,
		daysOnMarket: computeDaysOnMarket(listingDate, extras.nowMs ?? Date.now()),
		highlights,
		infrastructureTags,
		spaces: sanitizeSpaces(obj.spaces),
		photos: extras.photos ?? [],
		flyerPdfUrl: extras.flyerPdfUrl ?? null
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
					: `Upstream listing request failed (${res.status}).`;
			throw new ContextDevApiError(errorCode, msg, res.status);
		}

		if (!parsed) {
			throw new ContextDevApiError('INVALID_RESPONSE', 'Upstream listing service returned an empty response.', 502);
		}
		return parsed as T;
	} catch (err) {
		if (err instanceof ContextDevApiError) throw err;
		if (err instanceof Error && err.name === 'AbortError') {
			throw new ContextDevApiError('REQUEST_TIMEOUT', 'Listing lookup timed out.', 504);
		}
		throw new ContextDevApiError(
			'NETWORK_ERROR',
			err instanceof Error ? err.message : 'Network error checking listings.',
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
	markdown?: {
		requested?: boolean;
		success?: boolean | null;
		data?: string | null;
		error_code?: string;
		message?: string;
	};
	html?: {
		requested?: boolean;
		success?: boolean | null;
		data?: string | null;
	};
	images?: {
		requested?: boolean;
		success?: boolean | null;
		data?: Array<{ url?: string; alt?: string | null }> | null;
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
		/** Injectable LLM extractor for turning clean scraped Markdown into structured listing facts. */
		extractFromMarkdown?: MarkdownSpecsExtractor;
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

	const {
		address,
		borough,
		bbl,
		alternateAddresses,
		vacantAddresses,
		managingAgent,
		ownerName,
		listingUrl,
		candidateUrls,
		deepScrape,
		timeoutMs
	} = validated.value;
	const allLotAddresses = [address, ...vacantAddresses, ...alternateAddresses];
	const derivedRange = deriveAddressRangeFromFrontages(allLotAddresses);
	const targetAddresses = [
		...new Set([
			...vacantAddresses,
			address,
			...(derivedRange ? [derivedRange] : []),
			...alternateAddresses
		])
	];
	const primaryExtras = [
		...vacantAddresses.filter((a) => a.toLowerCase() !== address.toLowerCase()),
		...(derivedRange ? [derivedRange] : [])
	];
	const query = buildListingSearchQuery(address, borough, primaryExtras);

	const requestIds: string[] = [];
	let creditsConsumed: number | null = null;
	let candidates: ListingCandidate[] = [];
	let topUrl: string | null = listingUrl;
	let topBroker: string | null = listingUrl ? detectBrokerFromUrl(listingUrl).label : null;
	let topAskingRent: string | null = null;
	let topSqft: number | null = null;
	let fallbackSearched = false;

	if (!(deepScrape && listingUrl)) {
		const searchResp = await contextPostJson<ContextSearchApiResponse>({
			path: '/search',
			apiKey,
			body: {
				query,
				index: {
					id: 'web',
					languages: ['en'],
					excludeDomains: EXCLUDED_DOMAINS
				},
				limit: 12,
				timeoutOpts: {
					milliseconds: Math.min(timeoutMs, 15000),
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
			const operatorName = extractSearchableOperatorName(managingAgent, ownerName);
			const fallbackQuery = buildFallbackListingQuery({
				address,
				borough,
				alternateAddresses,
				vacantAddresses,
				operatorName,
				windowSignText: input.windowSignText ?? null
			});
			if (fallbackQuery) {
				fallbackSearched = true;
				try {
					const fbResp = await contextPostJson<ContextSearchApiResponse>({
						path: '/search',
						apiKey,
						body: {
							query: fallbackQuery,
							index: {
								id: 'web',
								languages: ['en'],
								excludeDomains: EXCLUDED_DOMAINS
							},
							limit: 12,
							timeoutOpts: {
								milliseconds: Math.min(timeoutMs, 14000),
								behavior: 'fail'
							}
						},
						timeoutMs: timeoutMs + 2000,
						fetchImpl: opts.fetchImpl
					});
					if (typeof fbResp.request_id === 'string' && fbResp.request_id) {
						requestIds.push(fbResp.request_id);
					}
					if (typeof fbResp.key_metadata?.credits_consumed === 'number') {
						creditsConsumed = (creditsConsumed ?? 0) + fbResp.key_metadata.credits_consumed;
					}
					const fbResults = Array.isArray(fbResp.results) ? fbResp.results : [];
					candidates = scoreAndFilterSearchResults(fbResults, targetAddresses);
				} catch {
					// Fallback is best-effort
				}
			}
		}

		if (candidates.length === 0) {
			return {
				configured: true,
				status: 'off_market',
				address,
				borough,
				bbl,
				askingRent: null,
				monthlyRentUsd: null,
				annualPerSqftUsd: null,
				broker: null,
				url: null,
				specs: null,
				candidates: [],
				deepScraped: false,
				fallbackSearched,
				scrapeSkippedReason: null,
				query,
				requestIds,
				creditsConsumed,
				checkedAt: Date.now(),
				message: 'No active ground-floor retail lease listing found on public broker portals.'
			};
		}

		topUrl = candidates[0].url;
		topBroker = candidates[0].broker;
		topAskingRent = candidates[0].askingRent;
		topSqft = candidates[0].sqft;
	}

	let specs: ScrapedListingSpecs | null = null;
	let deepScraped = false;
	let scrapeSkippedReason: string | null = null;
	const deadCandidateUrls = new Set<string>();
	let rejectedReason: string | null = null;

	const DEAD_URL_ERROR_RE =
		/^(?:WEBSITE_NOT_FOUND|WEBSITE_ACCESS_ERROR|HTTP_404|HTTP_410|HTTP_403|SCRAPE_FAILED|CONTENT_TOO_LARGE)$/i;

	if (deepScrape && topUrl) {
		const explicitTargets = [topUrl, ...candidateUrls.filter((u) => u !== topUrl)].slice(0, 2);
		const targetsToTry =
			listingUrl || candidates.length === 0
				? explicitTargets.map((u) => ({
						url: u,
						broker: detectBrokerFromUrl(u).label,
						askingRent: u === topUrl ? topAskingRent : null,
						sqft: u === topUrl ? topSqft : null
					}))
				: candidates.slice(0, 2).map((c) => ({
						url: c.url,
						broker: c.broker,
						askingRent: c.askingRent,
						sqft: c.sqft
					}));

		let verifiedCandidate: (typeof targetsToTry)[number] | null = null;
		const perScrapeMs = Math.min(Math.max(timeoutMs, 8000), 11000);

		const attemptScrape = async (cand: (typeof targetsToTry)[number]) => {
			try {
				const scrapeResp = await contextPostJson<ContextScrapeApiResponse>({
					path: '/web/scrape',
					apiKey,
					body: {
						url: cand.url,
						formats: { markdown: true, html: true },
						sharedParams: {
							mainContentOnly: false,
							excludeSelectors: ['nav', 'footer']
						},
						maxAgeMs: 1000 * 60 * 60 * 72,
						timeoutOpts: {
							milliseconds: perScrapeMs,
							behavior: 'fail'
						}
					},
					timeoutMs: perScrapeMs + 2500,
					fetchImpl: opts.fetchImpl
				});

				if (typeof scrapeResp.request_id === 'string' && scrapeResp.request_id) {
					requestIds.push(scrapeResp.request_id);
				}
				if (typeof scrapeResp.key_metadata?.credits_consumed === 'number') {
					creditsConsumed = (creditsConsumed ?? 0) + scrapeResp.key_metadata.credits_consumed;
				}

				const md = scrapeResp.markdown?.success ? (scrapeResp.markdown.data || '').trim() : '';
				if (!md || md.length < 40) {
					const errCode = scrapeResp.markdown?.error_code || 'SCRAPE_FAILED';
					return {
						ok: false as const,
						cand,
						errCode,
						dead: true,
						reason: 'Indexed listing page is no longer live (removed or unreachable).'
					};
				}

				const htmlData = scrapeResp.html?.success ? (scrapeResp.html.data || '') : '';
				const htmlPhotos = htmlData ? extractListingPhotosFromHtml(htmlData, cand.url) : [];
				const apiPhotos = extractListingPhotos(scrapeResp.images?.success ? scrapeResp.images.data : null);
				const photos = htmlPhotos.length > 0 ? htmlPhotos : apiPhotos;
				const candidatePdfUrl =
					candidates.find((c) => c.isPdf)?.url ??
					candidateUrls.find((u) => /\.pdf(?:$|\?)/i.test(u)) ??
					null;
				const flyerPdfUrl = extractFlyerPdfUrlFromMarkdown(md, cand.url) || candidatePdfUrl;

				let rawExtracted: Record<string, unknown> | null = null;
				if (opts.extractFromMarkdown) {
					try {
						rawExtracted = await opts.extractFromMarkdown({
							address,
							borough,
							url: cand.url,
							markdown: md
						});
					} catch {
						rawExtracted = null;
					}
				}
				if (!rawExtracted) {
					rawExtracted = extractSpecsDeterministicFromMarkdown(md, cand.url);
				}

				const parsedSpecs = normalizeScrapedSpecs(rawExtracted, cand.sqft, {
					photos,
					flyerPdfUrl
				});

				const isUnverifiedEmpty =
					parsedSpecs !== null &&
					parsedSpecs.listingStatus === 'unknown' &&
					parsedSpecs.isGroundFloorRetail !== true &&
					!parsedSpecs.askingRent &&
					!parsedSpecs.groundSqft &&
					!parsedSpecs.summary &&
					!cand.askingRent &&
					!cand.sqft;

				const isInvalid =
					!parsedSpecs ||
					parsedSpecs.isGroundFloorRetail === false ||
					parsedSpecs.listingStatus === 'leased' ||
					parsedSpecs.listingStatus === 'off_market' ||
					isUnverifiedEmpty;

				if (!isInvalid) {
					return { ok: true as const, cand, specs: parsedSpecs };
				}

				return {
					ok: false as const,
					cand,
					errCode: null,
					dead: true,
					reason:
						parsedSpecs?.isGroundFloorRetail === false
							? 'Matched listing was for non-ground-floor or non-retail space.'
							: isUnverifiedEmpty
								? 'Matched page did not contain an active ground-floor retail lease listing.'
								: 'Matched listing is marked leased or off-market.'
				};
			} catch (err) {
				const errCode = err instanceof ContextDevApiError ? err.code : 'SCRAPE_FAILED';
				return {
					ok: false as const,
					cand,
					errCode,
					dead: DEAD_URL_ERROR_RE.test(errCode),
					reason: DEAD_URL_ERROR_RE.test(errCode)
						? 'Indexed listing page is no longer live (removed or unreachable).'
						: null
				};
			}
		};

		// Scrape primary first with a tight ~10s cap; only spend a second scrape credit if primary fails/is dead
		for (const cand of targetsToTry) {
			const res = await attemptScrape(cand);
			if (res.ok) {
				specs = res.specs;
				deepScraped = true;
				verifiedCandidate = res.cand;
				break;
			}
			if (res.errCode) scrapeSkippedReason = res.errCode;
			if (res.dead) deadCandidateUrls.add(res.cand.url);
			if (res.reason) rejectedReason = res.reason;
		}

		if (verifiedCandidate) {
			topUrl = verifiedCandidate.url;
			topBroker = verifiedCandidate.broker;
			topAskingRent = verifiedCandidate.askingRent;
			topSqft = verifiedCandidate.sqft;
		} else {
			const survivingCandidates = candidates.filter((c) => !deadCandidateUrls.has(c.url));
			return {
				configured: true,
				status: 'off_market',
				address,
				borough,
				bbl,
				askingRent: null,
				monthlyRentUsd: null,
				annualPerSqftUsd: null,
				broker: null,
				url: null,
				specs: null,
				candidates: survivingCandidates,
				deepScraped: false,
				fallbackSearched,
				scrapeSkippedReason,
				query,
				requestIds,
				creditsConsumed,
				checkedAt: Date.now(),
				message:
					rejectedReason || 'No verified active ground-floor retail listing found on public broker portals.'
			};
		}
	}

	const liveCandidates = candidates.filter((c) => !deadCandidateUrls.has(c.url));
	const finalRent = specs?.askingRent ?? topAskingRent;
	const listingSqft = specs?.groundSqft ?? topSqft;
	const fallbackEcon = parseRentEconomics(finalRent, specs?.rentPeriod ?? null, listingSqft);
	const monthlyRentUsd = specs?.monthlyRentUsd ?? fallbackEcon.monthlyRentUsd;
	const annualPerSqftUsd = specs?.annualPerSqftUsd ?? fallbackEcon.annualPerSqftUsd;

	return {
		configured: true,
		status: 'for_lease',
		address,
		borough,
		bbl,
		askingRent: finalRent,
		monthlyRentUsd,
		annualPerSqftUsd,
		broker: specs?.brokerage ?? topBroker,
		url: topUrl,
		specs,
		candidates: liveCandidates,
		deepScraped,
		fallbackSearched,
		scrapeSkippedReason,
		query,
		requestIds,
		creditsConsumed,
		checkedAt: Date.now()
	};
}
