#!/usr/bin/env node
/**
 * Builds static/data/nyc-listings-index.json — verified, pre-scraped active NYC
 * commercial retail lease listings matched strictly to exact BBLs across all 349 clusters.
 *
 * Strategy:
 *   1. Loads all 68,519 mapped storefronts across 349 clusters into a fast NYC
 *      (borough + normalized street + house number / lot range) -> BBL index.
 *   2. Phase 1 (Supply-side harvest): Queries Context.dev /v1/search across major
 *      commercial portals (LoopNet, Crexi, Showcase, CommercialSearch, CommercialCafe)
 *      and direct NYC retail brokerages (RIPCO, Meridian, KSR, Winick, Verada, etc.).
 *      Strictly requires: known commercial brokerage host + address matched in TITLE/URL
 *      only (never body snippets!) + ground-floor retail signal + no residential/OCR/for-sale noise.
 *   3. Phase 2 (Targeted vacant sweep): Sweeps top multi-vacant and recently closed/evicted
 *      buildings using their actual vacant storefront addresses.
 *   4. Phase 3 (Pre-scrape verification & enrichment): Scrapes verified listings via
 *      Context.dev /v1/web/scrape + fast structured extraction to populate real asking rents,
 *      $/SF/yr, ground SF, frontage, kitchen venting, broker contact, and deduped interior
 *      photos — AND drops any page that turns out to be 404, leased, off-market, or office/residential!
 *
 * Usage:
 *   node scripts/build-listings-index.mjs [--max-queries=95] [--vacant-limit=60] [--scrape-limit=120] [--fresh]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const CLUSTERS_DIR = path.join(DATA_DIR, 'clusters');
const CLOSINGS_PATH = path.join(DATA_DIR, 'nyc-closings-index.json');
const OUT_PATH = path.join(DATA_DIR, 'nyc-listings-index.json');
const CONTEXT_DEV_API_BASE = 'https://api.context.dev/v1';

// Load .env locally if API keys not already in environment
if (!process.env.CONTEXT_DEV_API_KEY || !process.env.OPENROUTER_API_KEY) {
	const envPath = path.join(ROOT, '.env');
	if (fs.existsSync(envPath)) {
		for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
			if (!m) continue;
			const val = m[2].replace(/^['"]|['"]$/g, '').trim();
			if (!process.env[m[1]]) process.env[m[1]] = val;
		}
	}
}

const API_KEY = (process.env.CONTEXT_DEV_API_KEY || '').trim();
const OPENROUTER_API_KEY = (process.env.OPENROUTER_API_KEY || '').trim();
const OPENROUTER_MODEL = (process.env.OPENROUTER_FAST_MODEL || 'openai/gpt-6-luna').trim();
const FRESH = process.argv.includes('--fresh');
const RE_ENRICH = process.argv.includes('--re-enrich');
const MAX_QUERIES_ARG = process.argv.find((a) => a.startsWith('--max-queries='));
const MAX_QUERIES = MAX_QUERIES_ARG ? Math.max(0, parseInt(MAX_QUERIES_ARG.split('=')[1], 10) || 0) : 95;
const VACANT_LIMIT_ARG = process.argv.find((a) => a.startsWith('--vacant-limit='));
const VACANT_LIMIT = VACANT_LIMIT_ARG ? Math.max(0, parseInt(VACANT_LIMIT_ARG.split('=')[1], 10) || 0) : 50;
const SCRAPE_LIMIT_ARG = process.argv.find((a) => a.startsWith('--scrape-limit='));
const SCRAPE_LIMIT = SCRAPE_LIMIT_ARG ? Math.max(0, parseInt(SCRAPE_LIMIT_ARG.split('=')[1], 10) || 0) : 110;
const CONCURRENCY = 6;
const MAX_ENTRY_AGE_MS = 1000 * 60 * 60 * 24 * 18; // prune stale entries after 18 days

const BORO_CODE_TO_NAME = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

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

const KNOWN_BROKERS = [
	{ hostRe: /(?:^|\.)loopnet\.co(?:m|\.uk)$/i, label: 'LoopNet' },
	{ hostRe: /(?:^|\.)crexi\.com$/i, label: 'Crexi' },
	{ hostRe: /(?:^|\.)commercialsearch\.com$/i, label: 'CommercialSearch' },
	{ hostRe: /(?:^|\.)commercialcafe\.com$/i, label: 'CommercialCafe' },
	{ hostRe: /(?:^|\.)commercialedge\.com$/i, label: 'CommercialEdge' },
	{ hostRe: /(?:^|\.)showcase\.com$/i, label: 'Showcase' },
	{ hostRe: /(?:^|\.)cityfeet\.com$/i, label: 'CityFeet' },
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

const NON_LISTING_URL_RE =
	/(?:loopnet\.co(?:m|\.uk)\/(?:property|search|retail\/us|biz|for-lease|ny\/)\/|propertyshark\.com\/|(?:streeteasy|corcoran|compass|elliman|bhsusa)\.com\/|(?:crexi|commercialsearch|commercialcafe|showcase|cityfeet)\.com\/(?:search|retail\/us|ny\/new-york\/retail-space|cont\/)\/?|\/listing-demo\/?$|\/news\/|\/blog\/|\/press\/|\/about\/|\/team\/|\/agents?\/|\/careers\/)/i;

const GOV_OR_CIVIC_DOC_RE =
	/(?:\.gov(?:\/|$)|\b(?:community\s+board|cb\s?\d{1,2}|public\s+hearing|board\s+minutes|committee\s+agenda|designation\s+report|landmarks\s+preservation|zoning\s+resolution|certificate\s+of\s+occupancy)\b)/i;

const RETAIL_SIGNAL_RE =
	/\b(?:retail|storefront|ground\s*floor|commercial\s+(?:space|listing|lease|rental|property)|for\s+lease|for\s+rent|for\s+sublease|asking\s+rent|psf|\/sf|per\s+sq\.?\s*ft|triple\s+net|nnn|modified\s+gross|vented|venting|frontage|food\s+use|dry\s+use|key\s+money|turnkey\s+(?:restaurant|cafe|retail|pizzeria))\b/i;

const RESIDENTIAL_NOISE_RE =
	/\b(?:\d+\s*(?:bed|br|bedroom)s?\b|\d+(?:\.\d+)?\s*(?:bath|ba|bathroom)s?\b|beds\s*\|\s*baths|post-war\s+rental|studio\s+apartment|no[- ]fee\s+apartment|coop\s+for\s+sale|condo\s+for\s+sale|open\s+house|furnished\s+apartment|roommate|apt\.?\s*#?\d+[a-z]?\b|w\/c\s*pets|pets\s+allowed|luxury\s+apartments?|residential\s+rental)\b/i;

const OCR_JUNK_RE =
	/(?:no\s+previous\s+technical\s+training|printed\s+circuit|15%\s+off\s+for\s+adults|manchu\s+emperor|\b[A-Z]{4,}(?:\s+[A-Z]{4,}){5,}\b)/;

const FOR_SALE_ONLY_RE =
	/\b(?:multifamily\s+for\s+sale|mixed[- ]use\s+for\s+sale|building\s+for\s+sale|property\s+for\s+sale|commercial\s+for\s+sale|investment\s+sale|retail\s+(?:property|building)\s+for\s+sale|asking\s+price\s*\$[\d.,]+\s*m)\b/i;

const ACTIVE_LEASE_EXPLICIT_RE =
	/\b(?:retail\s+for\s+lease|storefront\s+for\s+lease|space\s+for\s+lease|available\s+for\s+lease|retail\s+for\s+rent|for\s+sublease|lease\s+assignment|asking\s+rent)\b/i;

const OFFICE_TITLE_NOISE_RE =
	/\b(?:office\s+(?:space|for\s+lease|suite|building|tower)|coworking|executive\s+suites?|shared\s+office)\b/i;

const UPPER_FLOOR_ONLY_RE =
	/\b(?:(?:2nd|3rd|4th|5th|6th|7th|8th|9th|\d{2}th)\s+floor|suite\s+#?[2-9]\d{1,3}|office\s+suite|penthouse)\b/i;

const GROUND_FLOOR_RE =
	/\b(?:ground\s*floor|street\s*level|storefront|retail\s+space|retail\s+for\s+(?:lease|rent|sublease)|grade\s+level)\b/i;

const HARD_STALE_RE =
	/\b(?:off[- ]market|no\s+longer\s+(?:available|being\s+advertised|active|listed)|listing\s+(?:expired|removed|inactive)|has\s+no\s+available\s+units|no\s+available\s+(?:units|spaces|listings)|0\s+available|not\s+currently\s+(?:listed|available))\b/i;

const STREET_ABBR = {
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

const WORD_TO_AVENUE_NUM = {
	first: '1',
	second: '2',
	third: '3',
	fourth: '4',
	fifth: '5',
	sixth: '6',
	seventh: '7',
	eighth: '8',
	ninth: '9',
	tenth: '10',
	eleventh: '11',
	twelfth: '12'
};

function normalizeStreetText(raw) {
	return (raw || '')
		.toLowerCase()
		.replace(/[\u2010-\u2015\u2212]/g, '-')
		.replace(/(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/[^a-z0-9\s-]/g, ' ')
		.split(/\s+/)
		.filter(Boolean)
		.map((tok) => WORD_TO_AVENUE_NUM[tok] ?? STREET_ABBR[tok] ?? tok)
		.join(' ');
}

function canonicalStreetKey(rawStreet) {
	const norm = normalizeStreetText(rawStreet);
	const joined = norm.split(' ').filter(Boolean).join(' ');
	if (joined === 'avenue of the americas') return '6 avenue';
	if (joined === 'frederick douglass boulevard') return '8 avenue';
	if (joined === 'adam clayton powell jr boulevard' || joined === 'adam clayton powell boulevard') return '7 avenue';
	if (joined === 'malcolm x boulevard') return 'lenox avenue';
	if (joined === 'st marks place' || joined === 'saint marks place') return 'st marks place';
	return joined;
}

function parseAddressParts(rawAddr) {
	const norm = normalizeStreetText(rawAddr);
	const m = norm.match(/^(\d+(?:-\d+)?)[a-z]?\s+(.+)$/);
	if (!m) return null;
	const house = m[1];
	const street = canonicalStreetKey(m[2]);
	if (!street) return null;
	return { house, street };
}

function detectBrokerFromUrl(url) {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		const isPdf = /\.pdf(?:$|\?)/i.test(parsed.pathname);
		for (const b of KNOWN_BROKERS) {
			if (b.hostRe.test(host)) {
				return { label: b.label, isKnown: true, isPdf, host };
			}
		}
		return { label: null, isKnown: false, isPdf, host };
	} catch {
		return { label: null, isKnown: false, isPdf: false, host: '' };
	}
}

function extractCostarListingId(url) {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		if (!/(?:^|\.)(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)$/i.test(host)) return null;
		const m = parsed.pathname.match(/\/(\d{6,10})\/?$/);
		return m ? m[1] : null;
	} catch {
		return null;
	}
}

function extractAskingRentFromText(text) {
	if (!text) return null;
	const patterns = [
		{
			re: /\$\s?(\d{1,3}(?:,\d{3})+|\d{4,6})\s*(?:USD\s*)?(?:\/\s*(?:mo(?:nth)?)|per\s+month|monthly)\b/i,
			format: (m) => `$${m[1]}/mo`
		},
		{
			re: /\$\s?(\d{2,4}(?:\.\d{1,2})?)\s*(?:USD\s*)?(?:\/\s*(?:sq\.?\s*ft\.?|sf)|per\s+sq\.?\s*ft\.?|psf)(?:\s*(?:\/\s*yr|per\s+year|annually))?\b/i,
			format: (m) => `$${m[1]}/SF`
		},
		{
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

function extractSqftFromText(text) {
	if (!text) return null;
	const m = text.match(/\b(\d{1,2},\d{3}|\d{3,5})\s*(?:sq\.?\s*ft\.?|sf|square\s+feet)\b/i);
	if (!m) return null;
	const val = Number(m[1].replace(/,/g, ''));
	if (!Number.isFinite(val) || val < 150 || val > 150000) return null;
	return val;
}

function parseRentEconomics(askingRent, rentPeriod, sqft) {
	if (!askingRent) return { monthlyRentUsd: null, annualPerSqftUsd: null };
	const numMatch = askingRent.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)/);
	if (!numMatch) return { monthlyRentUsd: null, annualPerSqftUsd: null };
	const amount = Number(numMatch[1].replace(/,/g, ''));
	if (!Number.isFinite(amount) || amount <= 0) return { monthlyRentUsd: null, annualPerSqftUsd: null };
	const validSqft = typeof sqft === 'number' && sqft >= 150 && sqft <= 150000 ? sqft : null;

	const isPerSf = rentPeriod === 'per_sf_yr' || /(?:\bpsf\b|\/\s*(?:sf|sq\.?\s*ft)|per\s+sq\.?\s*ft)/i.test(askingRent);
	const isMonthly = !isPerSf && (rentPeriod === 'monthly' || /(?:\/\s*mo(?:nth)?|per\s+month|monthly)/i.test(askingRent));
	const isAnnual = !isPerSf && !isMonthly && (rentPeriod === 'annual' || /(?:\/\s*yr|\/\s*year|per\s+year|annually)/i.test(askingRent));

	if (isPerSf) {
		if (amount < 15 || amount > 2500) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		return {
			annualPerSqftUsd: Math.round(amount),
			monthlyRentUsd: validSqft ? Math.round((amount * validSqft) / 12) : null
		};
	}
	if (isMonthly) {
		if (amount < 1200 || amount > 500000) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		const psf = validSqft ? Math.round((amount * 12) / validSqft) : null;
		return {
			monthlyRentUsd: Math.round(amount),
			annualPerSqftUsd: psf && psf >= 15 && psf <= 2500 ? psf : null
		};
	}
	if (isAnnual) {
		if (amount < 15000 || amount > 6000000) return { monthlyRentUsd: null, annualPerSqftUsd: null };
		const psf = validSqft ? Math.round(amount / validSqft) : null;
		return {
			monthlyRentUsd: Math.round(amount / 12),
			annualPerSqftUsd: psf && psf >= 15 && psf <= 2500 ? psf : null
		};
	}
	return { monthlyRentUsd: null, annualPerSqftUsd: null };
}

function inferBoroughFromText(text, queryBorough = null) {
	const t = (text || '').toLowerCase();
	const zipMatch = t.match(/\b(10[0-4]\d\d|11[1-46]\d\d)\b/);
	if (zipMatch) {
		const z = parseInt(zipMatch[1], 10);
		if (z >= 10001 && z <= 10299) return '1';
		if (z >= 10301 && z <= 10314) return '5';
		if (z >= 10451 && z <= 10475) return '2';
		if (z >= 11201 && z <= 11256) return '3';
		if ((z >= 11004 && z <= 11109) || (z >= 11351 && z <= 11697)) return '4';
	}
	if (/\b(?:brooklyn|williamsburg|greenpoint|park\s+slope|bushwick|bed-?stuy|dumbo|cobble\s+hill|boerum\s+hill|carroll\s+gardens|crown\s+heights|bay\s+ridge|fort\s+greene|clinton\s+hill|red\s+hook|gowanus|sunset\s+park|flatbush)\b/i.test(t)) return '3';
	if (/\b(?:queens|astoria|long\s+island\s+city|flushing|jackson\s+heights|forest\s+hills|sunnyside|woodside|jamaica|ridgewood|elmhurst|bayside|corona)\b/i.test(t)) return '4';
	if (/\b(?:bronx|fordham|mott\s+haven|riverdale|pelham|concourse|kingsbridge|morris\s+park|arthur\s+ave)\b/i.test(t)) return '2';
	if (/\b(?:staten\s+island|st\.?\s+george|new\s+dorp|tottenville)\b/i.test(t)) return '5';
	if (/\b(?:manhattan|new\s+york,\s*ny|soho|tribeca|chelsea|west\s+village|east\s+village|lower\s+east\s+side|midtown|flatiron|nomad|herald\s+square|garment\s+district|upper\s+east\s+side|upper\s+west\s+side|harlem|hell'?s\s+kitchen|murray\s+hill|gramercy|financial\s+district|fidi|chinatown|nolita|noho|kips\s+bay|lenox\s+hill|yorkville|washington\s+heights|inwood)\b/i.test(t)) return '1';
	return queryBorough;
}

function extractCandidateAddresses(text) {
	if (!text) return [];
	const cleaned = text
		.replace(/[\u2010-\u2015\u2212]/g, '-')
		.replace(/[_|]/g, ' ')
		.replace(/\/Listing\/([^/]+)\//gi, (_m, slug) => ` ${slug.replace(/-/g, ' ')} `);

	const re =
		/\b(\d{1,5}(?:-\d{1,5})?[A-Za-z]?)\s+((?:(?:E|W|N|S|East|West|North|South)\.?\s+)?(?:\d{1,3}(?:st|nd|rd|th)?\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Dr(?:ive)?|Blvd|Boulevard)|(?:Avenue\s+[A-D]|Ave\.?\s+[A-D]|First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth|Eleventh|Twelfth|Lexington|Madison|Park|Amsterdam|Columbus|Broadway|Bowery|Canal|Houston|Delancey|Bleecker|Christopher|Hudson|Greenwich|Mercer|Greene|Wooster|Spring|Broome|Grand|Prince|Mulberry|Mott|Lafayette|Fulton|Nassau|Wall|Water|Pearl|Stone|Cortlandt|Chambers|Warren|Murray|Barclay|Vesey|Liberty|Rector|St\.?\s*Marks|Bedford|Berry|Wythe|Kent|Franklin|Manhattan|Flatbush|Atlantic|Court|Smith|Bergen|Dean|Pacific|Myrtle|DeKalb|Nostrand|Knickerbocker|Graham|Metropolitan|Steinway|Northern|Queens|Roosevelt|Austin|Jamaica|Main|Kissena|Fordham|Arthur|Jerome|Concourse|Victory|Bay|Hylan|Forest|Lenox|Morningside|Riverside|York|West\s+End|Avenue\s+of\s+the\s+Americas)\b(?:\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Blvd|Boulevard|Pkwy|Parkway|Sq|Square|Ln|Lane|Ct|Court|Ter|Terrace|Way|South|North|East|West))?|[A-Z][a-z]{2,18}(?:\s+[A-Z][a-z]{2,18})?\s+(?:St(?:reet)?|Ave(?:nue)?|Pl(?:ace)?|Rd|Road|Blvd|Boulevard|Pkwy|Parkway|Sq|Square|Ln|Lane|Ct|Court|Ter|Terrace|Way)))\b/gi;

	const out = [];
	const seen = new Set();
	let m;
	while ((m = re.exec(cleaned)) !== null) {
		const rawNum = m[1];
		const rawStreet = m[2].replace(/\s+/g, ' ').trim();
		const cand = `${rawNum} ${rawStreet}`;
		const key = normalizeStreetText(cand);
		if (key && !seen.has(key)) {
			seen.add(key);
			out.push(cand);
			if (out.length >= 4) break;
		}
	}
	return out;
}

function extractListingPhotos(rawImages) {
	if (!Array.isArray(rawImages) || rawImages.length === 0) return [];
	const out = [];
	const seen = new Set();
	const seenAlts = new Set();
	const BAD_IMAGE_RE =
		/(?:\.svg(?:$|\?)|\/icons?\/|\/sprites?\/|avatar|headshot|agent|broker|logo|badge|marker|pin|mapavatar|maps\.googleapis|staticmap|recaptcha|pixel|1x1|spacer|placeholder|favicon|banner-ad|doubleclick|facebook|twitter|linkedin|instagram)/i;
	const COSTAR_THUMB_OR_AGENT_RE = /images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/[^/]+\/(?:105|106|107|108|110)\//i;
	const COSTAR_FULL_PHOTO_RE = /images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/([^/]+)\/(?:112|114|115|116|117|118)\//i;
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
		if (/images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)/i.test(url) && !costarMatch) continue;
		if (
			hasNumberedSlides &&
			alt &&
			(/^(?:primary\s+photo|image\s*1|photo\s*1)$/i.test(alt) ||
				(/\bfor\s+(?:lease|rent)\s*[-–]?\s*(?:primary\s+photo|image\s*1)$/i.test(alt) &&
					!/\bof\s+\d+/i.test(alt)))
		) {
			continue;
		}
		const key = costarMatch ? `costar:${costarMatch[1].toLowerCase()}` : url.split('?')[0].toLowerCase();
		if (seen.has(key)) continue;
		const normAlt = alt ? alt.toLowerCase().replace(/\s+/g, ' ').trim() : '';
		if (normAlt && !/(?:photo|image)\s*\d+/i.test(normAlt) && seenAlts.has(normAlt)) continue;
		seen.add(key);
		if (normAlt && !/(?:photo|image)\s*\d+/i.test(normAlt)) seenAlts.add(normAlt);
		out.push({ url, alt: alt ? alt.slice(0, 100) : null });
		if (out.length >= 6) break;
	}
	return out;
}

function extractListingPhotosFromHtml(html) {
	if (!html || html.length < 100) return [];
	const rawImages = [];
	const costarByHash = new Map();
	const costarRe =
		/https?:\/\/images\d*\.(?:loopnet\.co(?:m|\.uk)|(?:showcase|cityfeet)\.com)\/i2\/([^/"'\s<>]+)\/(117|116|118|115|114|112)\/image\.(?:jpe?g|png|webp)/gi;
	const SIZE_PRIORITY = { '117': 6, '116': 5, '118': 4, '115': 3, '114': 2, '112': 1 };
	let cm;
	while ((cm = costarRe.exec(html)) !== null) {
		const hash = cm[1].toLowerCase();
		const prio = SIZE_PRIORITY[cm[2]] ?? 1;
		const prev = costarByHash.get(hash);
		if (!prev || prio > prev.priority) {
			costarByHash.set(hash, { url: cm[0], priority: prio });
		}
	}
	if (costarByHash.size > 0) {
		let idx = 1;
		for (const { url } of costarByHash.values()) {
			rawImages.push({ url, alt: `Listing photo ${idx++}` });
			if (rawImages.length >= 12) break;
		}
	}
	if (rawImages.length === 0) {
		const ogRe = /<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/gi;
		let om;
		while ((om = ogRe.exec(html)) !== null) rawImages.push({ url: om[1], alt: 'Listing photo' });
		const crexiRe = /https?:\/\/images\.crexi\.com\/assets\/[^\s"'<>]+?\.(?:jpe?g|png|webp)(?:\?[^\s"'<>]*)?/gi;
		let xm;
		while ((xm = crexiRe.exec(html)) !== null) {
			rawImages.push({ url: xm[0], alt: null });
			if (rawImages.length >= 16) break;
		}
		const imgTagRe = /<img\b[^>]*>/gi;
		let im;
		while ((im = imgTagRe.exec(html)) !== null) {
			const tag = im[0];
			const srcMatch = tag.match(/\b(?:data-src|data-lazy-src|src)=["'](https?:\/\/[^"']+)["']/i);
			if (!srcMatch) continue;
			const altMatch = tag.match(/\balt=["']([^"']*)["']/i);
			rawImages.push({ url: srcMatch[1], alt: altMatch ? altMatch[1] : null });
			if (rawImages.length >= 30) break;
		}
	}
	return extractListingPhotos(rawImages);
}

function buildBblLookupIndex() {
	const exactLookup = new Map();
	const rangeLookup = new Map();
	const buildingsByBbl = new Map();

	const files = fs.readdirSync(CLUSTERS_DIR).filter((f) => f.endsWith('.json'));
	for (const f of files) {
		const j = JSON.parse(fs.readFileSync(path.join(CLUSTERS_DIR, f), 'utf8'));
		const clusterId = j.cluster?.id || f.replace(/\.json$/, '');
		for (const seg of Object.values(j.segmentDetails || {})) {
			for (const sf of seg.storefronts || []) {
				const bbl = String(sf.bbl || '').split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl)) continue;
				const boroCode = bbl[0];
				let rec = buildingsByBbl.get(bbl);
				if (!rec) {
					rec = {
						bbl,
						boroCode,
						borough: BORO_CODE_TO_NAME[boroCode] || 'Manhattan',
						address: sf.address || '',
						clusterId,
						lat: typeof sf.lat === 'number' ? sf.lat : null,
						lng: typeof sf.lng === 'number' ? sf.lng : null,
						vacantCount: 0,
						totalCount: 0,
						vacantAddresses: new Set(),
						allAddresses: new Set()
					};
					buildingsByBbl.set(bbl, rec);
				}
				rec.totalCount++;
				if (sf.vacant) {
					rec.vacantCount++;
					if (sf.address) rec.vacantAddresses.add(sf.address);
				}
				if (sf.address) rec.allAddresses.add(sf.address);
			}
		}
	}

	for (const rec of buildingsByBbl.values()) {
		const streetGroups = new Map();
		for (const addr of rec.allAddresses) {
			const parsed = parseAddressParts(addr);
			if (!parsed) continue;
			const exactKey = `${rec.boroCode}|${parsed.street}|${parsed.house}`;
			if (!exactLookup.has(exactKey) || rec.vacantCount > (exactLookup.get(exactKey).vacantCount || 0)) {
				exactLookup.set(exactKey, rec);
			}
			const intMatch = parsed.house.match(/^(\d+)$/);
			if (intMatch) {
				const n = parseInt(intMatch[1], 10);
				const g = streetGroups.get(parsed.street) || [];
				g.push(n);
				streetGroups.set(parsed.street, g);
			}
		}
		for (const [street, nums] of streetGroups.entries()) {
			const uniq = [...new Set(nums)].sort((a, b) => a - b);
			if (uniq.length >= 2) {
				const lo = uniq[0];
				const hi = uniq[uniq.length - 1];
				if (hi - lo >= 2 && hi - lo <= 40) {
					const rKey = `${rec.boroCode}|${street}`;
					const list = rangeLookup.get(rKey) || [];
					list.push({ lo, hi, parity: lo % 2, rec });
					rangeLookup.set(rKey, list);
				}
			}
		}
	}

	return { exactLookup, rangeLookup, buildingsByBbl };
}

function matchAddressToBbl(candAddr, boroHint, { exactLookup, rangeLookup }) {
	const parsed = parseAddressParts(candAddr);
	if (!parsed) return null;

	const borosToTry = boroHint ? [boroHint] : ['1', '3', '4', '2', '5'];
	for (const boro of borosToTry) {
		const exact = exactLookup.get(`${boro}|${parsed.street}|${parsed.house}`);
		if (exact) return exact;

		const rng = parsed.house.match(/^(\d+)-(\d+)$/);
		if (rng) {
			const lo = parseInt(rng[1], 10);
			const hi = parseInt(rng[2], 10);
			if (lo < hi && hi - lo <= 40 && lo % 2 === hi % 2) {
				for (let n = lo; n <= hi; n += 2) {
					const hit = exactLookup.get(`${boro}|${parsed.street}|${n}`);
					if (hit) return hit;
				}
			}
		}

		const single = parsed.house.match(/^(\d+)$/);
		if (single) {
			const n = parseInt(single[1], 10);
			const ranges = rangeLookup.get(`${boro}|${parsed.street}`);
			if (ranges) {
				for (const r of ranges) {
					if (n >= r.lo && n <= r.hi && n % 2 === r.parity) {
						return r.rec;
					}
				}
			}
		}
	}
	return null;
}

function buildSupplyQueries() {
	const queries = [];
	const add = (query, boro = null, tag = '') => queries.push({ query, boro, tag });

	const manhattanHoods = [
		'SoHo',
		'Chelsea',
		'West Village',
		'East Village',
		'Lower East Side',
		'Midtown',
		'Herald Square',
		'Garment District',
		'Flatiron',
		'NoMad',
		'Upper East Side',
		'Upper West Side',
		'Tribeca',
		'Financial District',
		'Murray Hill',
		'Hell\'s Kitchen',
		'Chinatown',
		'Harlem',
		'Washington Heights',
		'Gramercy'
	];
	for (const h of manhattanHoods) {
		add(`site:loopnet.com/Listing "New York, NY" "${h}" "Retail for Lease"`, '1', `loopnet:${h}`);
	}

	const brooklynHoods = [
		'Williamsburg',
		'Greenpoint',
		'Park Slope',
		'Brooklyn Heights',
		'Downtown Brooklyn',
		'Bushwick',
		'Bed-Stuy',
		'Crown Heights',
		'Cobble Hill',
		'Boerum Hill',
		'Fort Greene',
		'Bay Ridge',
		'Sunset Park'
	];
	for (const h of brooklynHoods) {
		add(`site:loopnet.com/Listing "Brooklyn, NY" "${h}" "Retail for Lease"`, '3', `loopnet:${h}`);
	}

	const queensHoods = [
		'Astoria',
		'Long Island City',
		'Flushing',
		'Jackson Heights',
		'Forest Hills',
		'Sunnyside',
		'Jamaica',
		'Ridgewood'
	];
	for (const h of queensHoods) {
		add(`site:loopnet.com/Listing "${h}" NY "Retail for Lease"`, '4', `loopnet:${h}`);
	}

	add('site:loopnet.com/Listing "Bronx, NY" "Retail for Lease"', '2', 'loopnet:Bronx');
	add('site:loopnet.com/Listing "Staten Island, NY" "Retail for Lease"', '5', 'loopnet:SI');

	add('site:crexi.com/lease/properties "New York, NY" retail storefront', '1', 'crexi:MN1');
	add('site:crexi.com/lease/properties "New York, NY" "ground floor" retail', '1', 'crexi:MN2');
	add('site:crexi.com/lease/properties "New York, NY" restaurant retail', '1', 'crexi:MN3');
	add('site:crexi.com/lease/properties "Brooklyn, NY" retail', '3', 'crexi:BK1');
	add('site:crexi.com/lease/properties "Queens" OR "Astoria" OR "Flushing" NY retail', '4', 'crexi:QN');
	add('site:crexi.com/lease/properties "Bronx, NY" retail', '2', 'crexi:BX');

	add('site:showcase.com "new-york-ny" "Retail - For Rent"', '1', 'showcase:MN1');
	add('site:showcase.com "brooklyn-ny" "Retail - For Rent"', '3', 'showcase:BK');
	add('site:commercialsearch.com "New York" "Retail for Lease"', '1', 'commsearch:MN');
	add('site:commercialsearch.com "Brooklyn" "Retail for Lease"', '3', 'commsearch:BK');
	add('site:commercialcafe.com "New York" "Retail for Lease"', '1', 'commcafe:MN');
	add('site:commercialcafe.com "Brooklyn" "Retail for Lease"', '3', 'commcafe:BK');

	const brokerSites = [
		{ site: 'ripcony.com', q: 'retail "New York" OR "Manhattan" OR "Brooklyn"', boro: null },
		{ site: 'meridiancapital.com', q: 'retail lease "New York" OR "Brooklyn" OR "Queens"', boro: null },
		{ site: 'kassinsabbagh.com', q: 'retail "for lease" OR "ground floor" "New York"', boro: null },
		{ site: 'winick.com', q: 'retail "ground floor" OR "storefront" "New York"', boro: '1' },
		{ site: 'verada.com', q: 'retail "New York" OR "Brooklyn" lease', boro: null },
		{ site: 'tri-statecr.com', q: 'retail "Brooklyn" OR "Queens" OR "Manhattan" lease', boro: null },
		{ site: 'crownretail.com', q: 'retail "New York" lease', boro: '1' },
		{ site: 'okadaco.com', q: 'retail "New York" "for lease"', boro: '1' },
		{ site: 'corbettdullea.com', q: 'retail "New York" OR "Brooklyn" lease', boro: null },
		{ site: 'highcapgroup.com', q: 'retail "New York" lease', boro: '1' },
		{ site: 'lee-associates.com', q: 'retail "New York" "for lease"', boro: '1' },
		{ site: 'friedlandproperties.com', q: 'retail "New York" available', boro: '1' }
	];
	for (const b of brokerSites) {
		add(`site:${b.site} ${b.q}`, b.boro, `broker:${b.site}`);
	}

	return queries;
}

async function runContextSearch(query, limit = 20) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 16000);
	try {
		const res = await fetch(`${CONTEXT_DEV_API_BASE}/search`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${API_KEY}`,
				'Content-Type': 'application/json',
				Accept: 'application/json'
			},
			body: JSON.stringify({
				query,
				index: { id: 'web', languages: ['en'], excludeDomains: EXCLUDED_DOMAINS },
				limit,
				timeoutOpts: { milliseconds: 13000, behavior: 'fail' }
			}),
			signal: controller.signal
		});
		if (!res.ok) return { ok: false, status: res.status, results: [], credits: 0 };
		const data = await res.json();
		return {
			ok: true,
			status: 200,
			results: Array.isArray(data.results) ? data.results : [],
			credits: typeof data.key_metadata?.credits_consumed === 'number' ? data.key_metadata.credits_consumed : 0,
			creditsRemaining: data.key_metadata?.credits_remaining ?? null
		};
	} catch {
		return { ok: false, status: 0, results: [], credits: 0 };
	} finally {
		clearTimeout(timer);
	}
}

async function runContextScrape(url) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 16000);
	try {
		const res = await fetch(`${CONTEXT_DEV_API_BASE}/web/scrape`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${API_KEY}`,
				'Content-Type': 'application/json',
				Accept: 'application/json'
			},
			body: JSON.stringify({
				url,
				formats: { markdown: true, html: true },
				sharedParams: {
					mainContentOnly: false,
					excludeSelectors: ['nav', 'footer']
				},
				maxAgeMs: 1000 * 60 * 60 * 72,
				timeoutOpts: { milliseconds: 13000, behavior: 'fail' }
			}),
			signal: controller.signal
		});
		if (!res.ok) return { ok: false, status: res.status, markdown: '', html: '', credits: 0 };
		const data = await res.json();
		return {
			ok: true,
			status: 200,
			markdown: data.markdown?.success ? (data.markdown.data || '').trim() : '',
			html: data.html?.success ? (data.html.data || '') : '',
			credits: typeof data.key_metadata?.credits_consumed === 'number' ? data.key_metadata.credits_consumed : 0,
			creditsRemaining: data.key_metadata?.credits_remaining ?? null
		};
	} catch {
		return { ok: false, status: 0, markdown: '', html: '', credits: 0 };
	} finally {
		clearTimeout(timer);
	}
}

function parseJsonLoose(raw) {
	const cleaned = (raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	try {
		const p = JSON.parse(cleaned);
		return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
	} catch {
		const m = cleaned.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			const p = JSON.parse(m[0]);
			return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
		} catch {
			return null;
		}
	}
}

async function extractSpecsWithOpenRouter({ address, borough, url, markdown }) {
	if (!OPENROUTER_API_KEY) return null;
	const system = `You are a neutral NYC commercial real-estate data extractor. Parse ONE commercial listing page (given as Markdown) into strict JSON.
Rules:
- Report ONLY facts explicitly stated on the page. Never guess or invent numbers; return null when unstated.
- Keep "summary" strictly factual, neutral, and informative (2-3 sentences, max 55 words). Capture EVERY concrete business/space fact stated on the page: turnkey business-for-sale or prior use (e.g., "Turnkey Chinese takeout restaurant for sale"), ground vs. basement SF split, key equipment/buildout (commercial kitchen, walk-in cooler/freezer, freight elevator, hood, kiosks), lease structure (e.g., "5+5 lease with ~4 years remaining"), and whether key money applies — without repeating the address, broker fluff, or meta-commentary ("The listing does not specify..."). Never contradict yourself.
- Capture "groundSqft" (ground floor only when split is stated, e.g. 800), "basementSqft" (basement SF when stated, e.g. 600), and "totalSqft" (combined leased SF when stated, e.g. 1400).
- If BOTH an explicit monthly rent (e.g. "$15,805/mo") and a $/SF/yr figure are stated, prefer the explicit monthly rent in "askingRent" with rentPeriod="monthly".
- Capture up to 4 concise factual "highlights" and up to 6 plain-English "infrastructureTags" (e.g. "Commercial kitchen", "Walk-in cooler", "Freight elevator").
- Set isGroundFloorRetail=false if this page is ONLY an upstairs office suite, residential apartment, or building-for-sale without an active retail lease.
- Set listingStatus="off_market" or "leased" if expired, leased, or no longer advertised.
- Return STRICT JSON:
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
  "infrastructureTags": string[]
}`;
	const modelsToTry = [...new Set([OPENROUTER_MODEL, 'google/gemini-3.5-flash-lite', 'anthropic/claude-haiku-5.5'])];
	for (const model of modelsToTry) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 18000);
		try {
			const reasoning = /^google\/gemini-3/i.test(model)
				? { effort: 'minimal' }
				: { enabled: false };
			const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${OPENROUTER_API_KEY}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					model,
					temperature: 0.05,
					max_tokens: 950,
					reasoning,
					response_format: { type: 'json_object' },
					messages: [
						{ role: 'system', content: system },
						{
							role: 'user',
							content: `Target NYC property: ${address}, ${borough || 'New York'}, NY\nSource URL: ${url}\n\nPage Markdown:\n${markdown.slice(0, 7500)}`
						}
					]
				}),
				signal: controller.signal
			});
			if (!res.ok) continue;
			const data = await res.json();
			const text = data?.choices?.[0]?.message?.content || '';
			const parsed = parseJsonLoose(text);
			if (parsed) return parsed;
		} catch {
			// try next fallback model
		} finally {
			clearTimeout(timer);
		}
	}
	return null;
}

function sanitizeStr(val, maxLen) {
	if (typeof val !== 'string') return null;
	const clean = val.replace(/\s+/g, ' ').trim();
	if (!clean || /^(?:none|n\/a|unknown|null|-|tbd)$/i.test(clean)) return null;
	return clean.slice(0, maxLen);
}

function sanitizeNum(val, min, max) {
	if (typeof val !== 'number' || !Number.isFinite(val)) return null;
	if (val < min || val > max) return null;
	return Math.round(val * 10) / 10;
}

function sanitizePhone(val) {
	if (typeof val !== 'string') return null;
	const m = val.match(/(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/);
	return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null;
}

function computeDaysOnMarket(listingDate) {
	if (!listingDate) return null;
	const ms = Date.parse(listingDate);
	if (!Number.isFinite(ms)) return null;
	const d = Math.floor((Date.now() - ms) / (1000 * 60 * 60 * 24));
	return d >= 0 && d <= 1825 ? d : null;
}

function extractFlyerPdfUrl(markdown, sourceUrl) {
	if (/\.pdf(?:$|\?)/i.test(sourceUrl)) return sourceUrl;
	const matches = (markdown || '').match(/https?:\/\/[^\s)"'<>]+\.pdf(?:\?[^\s)"'<>]*)?/gi) || [];
	for (const raw of matches) {
		const clean = raw.replace(/[.,;]+$/, '');
		if (GOV_OR_CIVIC_DOC_RE.test(clean)) continue;
		if (/privacy|terms|policy|fair-housing|sop|standard-operating/i.test(clean)) continue;
		return clean;
	}
	return null;
}

function extractDeterministicSpecs(markdown, url) {
	const text = (markdown || '').replace(/\s+/g, ' ').trim();
	const broker = detectBrokerFromUrl(url).label;
	if (HARD_STALE_RE.test(text)) {
		return { listingStatus: 'off_market', isGroundFloorRetail: null, brokerage: broker };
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
	const phoneMatch = text.match(/(?:\+?1[-.\s]?)?\(?\b([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/);
	const vented = /\b(?:vented|black\s+iron|cooking\s+allowed|gas\s+kitchen|exhaust\s+hood)\b/i.test(text)
		? true
		: /\b(?:dry\s+use\s+only|no\s+cooking|no\s+venting|unvented)\b/i.test(text)
			? false
			: null;
	return {
		listingStatus: isGroundFloorRetail === false ? 'off_market' : 'for_lease',
		listingType: /\bkey\s+money\b/i.test(text) ? 'key_money' : /\bsublease\b/i.test(text) ? 'sublease' : 'direct_lease',
		isGroundFloorRetail,
		summary: null,
		askingRent,
		rentPeriod: uponRequest ? 'upon_request' : null,
		leaseType: leaseTypeMatch ? leaseTypeMatch[1] : null,
		leaseTerm: null,
		keyMoney: null,
		groundSqft,
		basementSqft: null,
		basementNotes: null,
		frontageFt: null,
		ceilingHeightFt: null,
		ventedForFood: vented,
		useNotes: null,
		possession: null,
		floorLevel: GROUND_FLOOR_RE.test(text) ? 'Ground Floor' : null,
		brokerage: broker,
		brokerContact: null,
		brokerPhone: phoneMatch ? `(${phoneMatch[1]}) ${phoneMatch[2]}-${phoneMatch[3]}` : null,
		brokerEmail: null,
		listingDate: null,
		infrastructureTags: []
	};
}

function normalizeSpecs(raw, fallbackSqft, photos, flyerPdfUrl) {
	if (!raw || typeof raw !== 'object') return null;
	const listingStatus =
		raw.listingStatus === 'for_lease' || raw.listingStatus === 'leased' || raw.listingStatus === 'off_market'
			? raw.listingStatus
			: 'unknown';
	const listingType =
		raw.listingType === 'direct_lease' ||
		raw.listingType === 'sublease' ||
		raw.listingType === 'assignment' ||
		raw.listingType === 'key_money'
			? raw.listingType
			: 'unknown';
	const rentPeriod =
		raw.rentPeriod === 'monthly' ||
		raw.rentPeriod === 'per_sf_yr' ||
		raw.rentPeriod === 'annual' ||
		raw.rentPeriod === 'upon_request'
			? raw.rentPeriod
			: null;
	const rawRent = sanitizeStr(raw.askingRent, 40);
	const askingRent =
		rawRent && !/upon\s+request|request\s+info|call\s+for\s+pricing|contact\s+for\s+pric|negotiable|unpriced|inquire/i.test(rawRent) ? rawRent : null;
	const groundSqft = sanitizeNum(raw.groundSqft, 100, 150000);
	const basementSqft = sanitizeNum(raw.basementSqft, 50, 150000);
	const explicitTotalSqft = sanitizeNum(raw.totalSqft, 100, 150000);
	const summedSqft = groundSqft && basementSqft ? Math.round(groundSqft + basementSqft) : null;
	const totalSqft = explicitTotalSqft ?? summedSqft ?? groundSqft ?? fallbackSqft ?? null;
	const psfBasisSqft =
		basementSqft && totalSqft && totalSqft > (groundSqft ?? 0)
			? totalSqft
			: (groundSqft ?? totalSqft ?? fallbackSqft);
	const psfIsBlended = Boolean(basementSqft && psfBasisSqft === totalSqft && groundSqft && totalSqft > groundSqft);
	const econ = parseRentEconomics(askingRent, rentPeriod, psfBasisSqft);
	const listingDate = sanitizeStr(raw.listingDate, 32);
	const emailRaw = sanitizeStr(raw.brokerEmail, 80);
	const brokerEmail = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : null;
	const highlights = Array.isArray(raw.highlights)
		? raw.highlights.map((h) => sanitizeStr(h, 130)).filter(Boolean).slice(0, 4)
		: [];
	const infrastructureTags = Array.isArray(raw.infrastructureTags)
		? raw.infrastructureTags
				.map((t) => sanitizeStr(t, 44))
				.filter(Boolean)
				.map((t) => {
					const s = t.includes('_') ? t.replace(/_+/g, ' ') : t;
					return s.charAt(0).toUpperCase() + s.slice(1);
				})
				.slice(0, 6)
		: [];

	return {
		listingStatus,
		listingType,
		isGroundFloorRetail: typeof raw.isGroundFloorRetail === 'boolean' ? raw.isGroundFloorRetail : null,
		summary: sanitizeStr(raw.summary, 420),
		askingRent,
		rentPeriod,
		monthlyRentUsd: econ.monthlyRentUsd,
		annualPerSqftUsd: econ.annualPerSqftUsd,
		leaseType: sanitizeStr(raw.leaseType, 36),
		leaseTerm: sanitizeStr(raw.leaseTerm, 44),
		keyMoney: sanitizeStr(raw.keyMoney, 40),
		groundSqft,
		basementSqft,
		totalSqft,
		psfIsBlended,
		basementNotes: sanitizeStr(raw.basementNotes, 72),
		frontageFt: sanitizeNum(raw.frontageFt, 5, 500),
		ceilingHeightFt: sanitizeNum(raw.ceilingHeightFt, 7, 60),
		ventedForFood: typeof raw.ventedForFood === 'boolean' ? raw.ventedForFood : null,
		useNotes: sanitizeStr(raw.useNotes, 96),
		possession: sanitizeStr(raw.possession, 40),
		floorLevel: sanitizeStr(raw.floorLevel, 48),
		brokerage: sanitizeStr(raw.brokerage, 60),
		brokerContact: sanitizeStr(raw.brokerContact, 56),
		brokerPhone: sanitizePhone(raw.brokerPhone),
		brokerEmail,
		listingDate,
		daysOnMarket: computeDaysOnMarket(listingDate),
		highlights,
		infrastructureTags,
		spaces: [],
		photos,
		flyerPdfUrl
	};
}

async function runPool(items, concurrency, fn) {
	const results = [];
	let idx = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (idx < items.length) {
			const cur = idx++;
			results[cur] = await fn(items[cur], cur);
		}
	});
	await Promise.all(workers);
	return results;
}

function median(values) {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? Math.round(sorted[mid])
		: Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function scoreResult(r, queryBoro, lookupIndex) {
	const url = typeof r.url === 'string' ? r.url.trim() : '';
	if (!url || !/^https?:\/\//i.test(url)) return null;
	if (NON_LISTING_URL_RE.test(url)) return null;

	const brokerInfo = detectBrokerFromUrl(url);
	// Pre-scan strictly requires a known commercial brokerage portal/firm (no random OCR/archive/news domains)
	if (!brokerInfo.isKnown) return null;

	const title = typeof r.title === 'string' ? r.title.trim() : '';
	const desc = typeof r.description === 'string' ? r.description.trim() : '';
	const highlights = Array.isArray(r.highlights)
		? r.highlights.filter((h) => typeof h === 'string').join(' ')
		: '';
	let decodedUrl = url;
	try {
		decodedUrl = decodeURIComponent(url);
	} catch {
		// keep raw
	}
	const titleAndUrl = `${title} ${decodedUrl}`;
	const combined = `${title} ${desc} ${highlights} ${decodedUrl}`;

	if (GOV_OR_CIVIC_DOC_RE.test(`${url} ${title} ${desc}`)) return null;
	if (OCR_JUNK_RE.test(combined)) return null;
	if (RESIDENTIAL_NOISE_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) return null;
	if (FOR_SALE_ONLY_RE.test(combined) && !ACTIVE_LEASE_EXPLICIT_RE.test(combined)) return null;
	if (OFFICE_TITLE_NOISE_RE.test(titleAndUrl) && !/\b(?:retail|storefront|ground\s*floor)\b/i.test(titleAndUrl)) {
		return null;
	}
	if (UPPER_FLOOR_ONLY_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) return null;
	if (HARD_STALE_RE.test(combined)) return null;
	if (!RETAIL_SIGNAL_RE.test(combined)) return null;

	const askingRent = extractAskingRentFromText(combined);
	const sqft = extractSqftFromText(combined);
	if (
		/\b(?:recently\s+leased|space\s+leased)\b/i.test(combined) &&
		!askingRent &&
		!/\b(?:available\s+now|for\s+lease|for\s+rent|space\s+available)\b/i.test(combined)
	) {
		return null;
	}

	// STRICT TITLE/URL-ONLY ADDRESS MATCHING (never fall back to snippet body, which causes wrong-building cross-matches!)
	const boroHint = inferBoroughFromText(`${title} ${decodedUrl} ${desc}`, queryBoro);
	const primaryAddrs = extractCandidateAddresses(titleAndUrl);
	let matchedRec = null;
	for (const addr of primaryAddrs) {
		const hit = matchAddressToBbl(addr, boroHint, lookupIndex);
		if (hit) {
			matchedRec = hit;
			break;
		}
	}
	if (!matchedRec) return null;

	let score = 35;
	if (/(?:^|\.)loopnet\.co(?:m|\.uk)$/i.test(brokerInfo.host) || /(?:^|\.)crexi\.com$/i.test(brokerInfo.host)) score += 14;
	if (brokerInfo.isPdf) score += 8;
	if (GROUND_FLOOR_RE.test(combined)) score += 20;
	if (askingRent) score += 20;
	if (sqft) score += 8;
	if (matchedRec.vacantCount > 0) score += 12;

	const econ = parseRentEconomics(askingRent, null, sqft);
	const snippetSource = (highlights || desc || title).replace(/\s+/g, ' ').trim();

	return {
		bbl: matchedRec.bbl,
		address: matchedRec.address,
		borough: matchedRec.borough,
		clusterId: matchedRec.clusterId,
		lat: matchedRec.lat,
		lng: matchedRec.lng,
		url,
		title: (title || brokerInfo.label || url).slice(0, 140),
		broker: brokerInfo.label,
		askingRent,
		sqft,
		monthlyRentUsd: econ.monthlyRentUsd,
		annualPerSqftUsd: econ.annualPerSqftUsd,
		snippet: snippetSource.slice(0, 220),
		isPdf: brokerInfo.isPdf,
		publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
		costarId: extractCostarListingId(url),
		discoveredAt: new Date().toISOString(),
		score
	};
}

function mergeCandidateForBbl(existing, cand) {
	if (!existing) return { best: cand, alts: [] };
	const seenUrls = new Set([existing.best.url.toLowerCase(), ...existing.alts.map((a) => a.url.toLowerCase())]);
	if (seenUrls.has(cand.url.toLowerCase())) return existing;
	if (cand.costarId && existing.best.costarId && cand.costarId === existing.best.costarId) {
		if (cand.score > existing.best.score) return { best: cand, alts: existing.alts };
		return existing;
	}
	if (cand.score > existing.best.score) {
		const prevBest = existing.best;
		const nextAlts = [
			{ url: prevBest.url, broker: prevBest.broker, askingRent: prevBest.askingRent, isPdf: prevBest.isPdf },
			...existing.alts
		].slice(0, 3);
		return { best: cand, alts: nextAlts };
	}
	const nextAlts = [
		...existing.alts,
		{ url: cand.url, broker: cand.broker, askingRent: cand.askingRent, isPdf: cand.isPdf }
	].slice(0, 3);
	return { best: existing.best, alts: nextAlts };
}

async function main() {
	if (!API_KEY) {
		console.error('Missing CONTEXT_DEV_API_KEY in environment or .env');
		process.exit(1);
	}

	console.log('Loading NYC cluster address index...');
	const lookupIndex = buildBblLookupIndex();
	console.log(
		`Indexed ${lookupIndex.buildingsByBbl.size} BBLs (${lookupIndex.exactLookup.size} exact doors, ${lookupIndex.rangeLookup.size} multi-door ranges)`
	);

	const byBblBuckets = new Map();
	const nowMs = Date.now();
	if (!FRESH && fs.existsSync(OUT_PATH)) {
		try {
			const prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
			let kept = 0;
			for (const [bbl, entry] of Object.entries(prev.byBbl || {})) {
				const age = nowMs - (Date.parse(entry.discoveredAt || '') || 0);
				const brokerInfo = detectBrokerFromUrl(entry.url || '');
				if (age < MAX_ENTRY_AGE_MS && entry.url && brokerInfo.isKnown && !NON_LISTING_URL_RE.test(entry.url)) {
					byBblBuckets.set(bbl, {
						best: { ...entry, score: entry.specs ? 95 : entry.askingRent ? 75 : 55 },
						alts: Array.isArray(entry.altUrls) ? entry.altUrls : []
					});
					kept++;
				}
			}
			console.log(`Loaded ${kept} fresh existing verified listings (<18d) from ${path.basename(OUT_PATH)}`);
		} catch {
			// ignore corrupt previous file
		}
	}

	let totalCredits = 0;
	let lastCreditsRemaining = null;

	// Phase 1: Supply-side harvest
	const supplyQueries = buildSupplyQueries().slice(0, MAX_QUERIES);
	if (supplyQueries.length > 0) {
		console.log(`Phase 1: Running ${supplyQueries.length} supply-side NYC retail listing queries...`);
		let rawCount = 0;
		let matchedCount = 0;
		await runPool(supplyQueries, CONCURRENCY, async (qObj) => {
			const resp = await runContextSearch(qObj.query, 20);
			totalCredits += resp.credits || 0;
			if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
			if (!resp.ok) return;
			rawCount += resp.results.length;
			for (const r of resp.results) {
				const scored = scoreResult(r, qObj.boro, lookupIndex);
				if (!scored) continue;
				matchedCount++;
				byBblBuckets.set(scored.bbl, mergeCandidateForBbl(byBblBuckets.get(scored.bbl), scored));
			}
		});
		console.log(`Phase 1 complete: ${rawCount} raw results -> ${matchedCount} strict matches (${byBblBuckets.size} unique BBLs)`);
	}

	// Phase 2: Targeted high-signal vacant/closed sweep
	if (VACANT_LIMIT > 0) {
		const closingBbls = new Set();
		if (fs.existsSync(CLOSINGS_PATH)) {
			try {
				const cl = JSON.parse(fs.readFileSync(CLOSINGS_PATH, 'utf8'));
				for (const bbl of Object.keys(cl.byBbl || {})) closingBbls.add(bbl);
			} catch {
				// ignore
			}
		}

		const targets = [...lookupIndex.buildingsByBbl.values()]
			.filter((b) => b.vacantCount > 0 && !byBblBuckets.has(b.bbl))
			.map((b) => ({
				rec: b,
				priority:
					b.vacantCount * 20 +
					(closingBbls.has(b.bbl) ? 25 : 0) +
					(b.boroCode === '1' ? 10 : b.boroCode === '3' ? 5 : 0)
			}))
			.sort((a, b) => b.priority - a.priority)
			.slice(0, VACANT_LIMIT);

		console.log(`Phase 2: Sweeping top ${targets.length} high-signal vacant/closed buildings...`);
		let phase2Hits = 0;
		await runPool(targets, CONCURRENCY, async ({ rec }) => {
			const vacAddrs = [...rec.vacantAddresses].slice(0, 2);
			const primary = vacAddrs[0] || rec.address;
			const addrExpr = vacAddrs.length >= 2 ? `("${vacAddrs[0]}" OR "${vacAddrs[1]}")` : `"${primary}"`;
			const q = `${addrExpr} ${rec.borough} New York (retail OR storefront OR "ground floor") (lease OR rent OR available OR sublease)`;
			const resp = await runContextSearch(q, 10);
			totalCredits += resp.credits || 0;
			if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
			if (!resp.ok) return;
			for (const r of resp.results) {
				const scored = scoreResult(r, rec.boroCode, lookupIndex);
				if (!scored) continue;
				if (!byBblBuckets.has(scored.bbl)) phase2Hits++;
				byBblBuckets.set(scored.bbl, mergeCandidateForBbl(byBblBuckets.get(scored.bbl), scored));
			}
		});
		console.log(`Phase 2 complete: +${phase2Hits} additional strict BBL matches`);
	}

	// Phase 3: Pre-scrape verification & spec/rent/photo enrichment
	if (SCRAPE_LIMIT > 0) {
		const toScrape = [...byBblBuckets.entries()]
			.filter(([, bucket]) => {
				if (!bucket.best.url) return false;
				if (RE_ENRICH) return true;
				return !bucket.best.specs || !bucket.best.specs.summary || !bucket.best.photoUrl;
			})
			.map(([bbl, bucket]) => {
				const bRec = lookupIndex.buildingsByBbl.get(bbl);
				const isLoopNetOrCrexi = /(?:loopnet|crexi|showcase)/i.test(bucket.best.broker || '');
				return {
					bbl,
					bucket,
					priority:
						(bRec?.vacantCount > 0 ? 40 : 0) +
						(isLoopNetOrCrexi ? 25 : 10) +
						(bucket.best.askingRent ? 15 : 0) +
						(!bucket.best.specs ? 20 : 0)
				};
			})
			.sort((a, b) => b.priority - a.priority)
			.slice(0, SCRAPE_LIMIT);

		console.log(`Phase 3: Pre-scraping & verifying ${toScrape.length} broker listings (HTML photos + LLM summaries)...`);
		let verifiedCount = 0;
		let purgedCount = 0;
		let newlyPricedCount = 0;

		await runPool(toScrape, CONCURRENCY, async ({ bbl, bucket }) => {
			const entry = bucket.best;
			const scrape = await runContextScrape(entry.url);
			totalCredits += scrape.credits || 0;
			if (scrape.creditsRemaining != null) lastCreditsRemaining = scrape.creditsRemaining;

			if (!scrape.ok || !scrape.markdown || scrape.markdown.length < 50) {
				byBblBuckets.delete(bbl);
				purgedCount++;
				return;
			}

			const photos = extractListingPhotosFromHtml(scrape.html);
			const flyerPdfUrl = extractFlyerPdfUrl(scrape.markdown, entry.url);
			let rawSpecs = await extractSpecsWithOpenRouter({
				address: entry.address,
				borough: entry.borough,
				url: entry.url,
				markdown: scrape.markdown
			});
			if (!rawSpecs) {
				rawSpecs = extractDeterministicSpecs(scrape.markdown, entry.url);
			}

			const specs = normalizeSpecs(rawSpecs, entry.sqft, photos, flyerPdfUrl);
			const isInvalid =
				!specs ||
				specs.isGroundFloorRetail === false ||
				specs.listingStatus === 'leased' ||
				specs.listingStatus === 'off_market' ||
				(specs.listingStatus === 'unknown' &&
					specs.isGroundFloorRetail !== true &&
					!specs.askingRent &&
					!specs.groundSqft &&
					!specs.summary);

			if (isInvalid) {
				byBblBuckets.delete(bbl);
				purgedCount++;
				return;
			}

			const hadRent = Boolean(entry.askingRent || entry.monthlyRentUsd || entry.annualPerSqftUsd);
			const finalRent = specs.askingRent ?? entry.askingRent;
			const finalSqft = specs.totalSqft ?? specs.groundSqft ?? entry.sqft;
			const fallbackEcon = parseRentEconomics(finalRent, specs.rentPeriod, finalSqft);
			const finalMonthly = specs.monthlyRentUsd ?? fallbackEcon.monthlyRentUsd ?? entry.monthlyRentUsd;
			const finalPsf = specs.annualPerSqftUsd ?? fallbackEcon.annualPerSqftUsd ?? entry.annualPerSqftUsd;

			if (!hadRent && (finalRent || finalMonthly || finalPsf)) newlyPricedCount++;
			verifiedCount++;

			bucket.best = {
				...entry,
				askingRent: finalRent,
				sqft: finalSqft,
				monthlyRentUsd: finalMonthly,
				annualPerSqftUsd: finalPsf,
				broker: specs.brokerage ?? entry.broker,
				snippet: specs.summary || entry.snippet,
				photoUrl: photos[0]?.url ?? entry.photoUrl ?? null,
				ventedForFood: specs.ventedForFood ?? entry.ventedForFood ?? null,
				specs
			};
		});
		console.log(
			`Phase 3 complete: ${verifiedCount} verified & enriched (+${newlyPricedCount} newly priced), ${purgedCount} dead/leased/non-retail purged`
		);
	}

	// Build final index + per-cluster stats
	const byBbl = {};
	const clusterBuckets = new Map();
	let withRentCount = 0;
	let withPhotosCount = 0;
	let withSpecsCount = 0;
	let vacantMatchedCount = 0;

	for (const [bbl, { best, alts }] of byBblBuckets.entries()) {
		const { score: _dropScore, ...clean } = best;
		const entry = alts.length > 0 ? { ...clean, altUrls: alts } : clean;
		byBbl[bbl] = entry;

		if (entry.askingRent || entry.monthlyRentUsd || entry.annualPerSqftUsd) withRentCount++;
		if (entry.photoUrl) withPhotosCount++;
		if (entry.specs) withSpecsCount++;
		const bRec = lookupIndex.buildingsByBbl.get(bbl);
		if (bRec && bRec.vacantCount > 0) vacantMatchedCount++;

		if (entry.clusterId) {
			const cb = clusterBuckets.get(entry.clusterId) || {
				count: 0,
				withRentCount: 0,
				psfs: [],
				monthlies: []
			};
			cb.count++;
			if (entry.askingRent || entry.monthlyRentUsd || entry.annualPerSqftUsd) cb.withRentCount++;
			if (entry.annualPerSqftUsd && entry.annualPerSqftUsd >= 20 && entry.annualPerSqftUsd <= 1500) {
				cb.psfs.push(entry.annualPerSqftUsd);
			}
			if (entry.monthlyRentUsd && entry.monthlyRentUsd >= 1500 && entry.monthlyRentUsd <= 250000) {
				cb.monthlies.push(entry.monthlyRentUsd);
			}
			clusterBuckets.set(entry.clusterId, cb);
		}
	}

	const clusterStats = {};
	for (const [cid, cb] of clusterBuckets.entries()) {
		clusterStats[cid] = {
			count: cb.count,
			withRentCount: cb.withRentCount,
			medianPsf: median(cb.psfs),
			medianMonthly: median(cb.monthlies)
		};
	}

	const output = {
		generatedAt: new Date().toISOString(),
		count: Object.keys(byBbl).length,
		withRentCount,
		byBbl,
		clusterStats
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
	console.log(
		`Wrote ${OUT_PATH}: ${output.count} verified active BBLs (${vacantMatchedCount} DOF-vacant, ${withRentCount} with asking rent, ${withSpecsCount} pre-scraped, ${withPhotosCount} with photos, ${Object.keys(clusterStats).length} clusters). Credits used: ${totalCredits}${lastCreditsRemaining != null ? ` (remaining: ${lastCreditsRemaining})` : ''}.`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
