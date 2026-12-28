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
import {
	buildListingsHistoryUpdate,
	parseDirectBrokerListingHtml,
	parseFriedlandListingHtml,
	parseLoopNetDirectoryHtml,
	parseRipcoListingHtml
} from './lib/listingParsers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const CLUSTERS_DIR = path.join(DATA_DIR, 'clusters');
const CLOSINGS_PATH = path.join(DATA_DIR, 'nyc-closings-index.json');
const OPENINGS_PATH = path.join(DATA_DIR, 'nyc-openings-index.json');
const OUT_PATH = path.join(DATA_DIR, 'nyc-listings-index.json');
const LITE_OUT_PATH = path.join(DATA_DIR, 'nyc-listings-lite.json');
const HISTORY_PATH = path.join(DATA_DIR, 'nyc-listings-history.json');
const SCRIPTS_DATA_DIR = path.join(ROOT, 'scripts', 'data');
const GEOSEARCH_CACHE_PATH = path.join(SCRIPTS_DATA_DIR, 'geosearch-bbl-cache.json');
const SWEEP_STATE_PATH = path.join(SCRIPTS_DATA_DIR, 'listings-sweep-state.json');
const CONTEXT_DEV_API_BASE = 'https://api.context.dev/v1';
const GEOSEARCH_API_BASE = 'https://geosearch.planninglabs.nyc/v2/search';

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
const DIR_PAGES_ARG = process.argv.find((a) => a.startsWith('--dir-pages='));
const DIR_PAGES = DIR_PAGES_ARG ? Math.max(0, parseInt(DIR_PAGES_ARG.split('=')[1], 10) || 0) : 60;
const ZIP_SWEEP_ARG = process.argv.find((a) => a.startsWith('--zip-sweep='));
const ZIP_SWEEP = ZIP_SWEEP_ARG ? ZIP_SWEEP_ARG.split('=')[1].toLowerCase() : 'off';
const QUERY_SHARD_ARG = process.argv.find((a) => a.startsWith('--query-shard='));
const QUERY_SHARD = QUERY_SHARD_ARG ? QUERY_SHARD_ARG.split('=')[1].toLowerCase() : 'all';
const INCLUDE_RESTAURANTS = process.argv.includes('--restaurants') || ZIP_SWEEP !== 'off';
const INCLUDE_SHOPPING_CENTERS = process.argv.includes('--shopping-centers') || ZIP_SWEEP !== 'off';
const RIPCO_LIMIT_ARG = process.argv.find((a) => a.startsWith('--ripco-limit='));
const RIPCO_LIMIT = RIPCO_LIMIT_ARG ? Math.max(0, parseInt(RIPCO_LIMIT_ARG.split('=')[1], 10) || 0) : 400;
const MAX_QUERIES_ARG = process.argv.find((a) => a.startsWith('--max-queries='));
const MAX_QUERIES = MAX_QUERIES_ARG ? Math.max(0, parseInt(MAX_QUERIES_ARG.split('=')[1], 10) || 0) : 65;
const VACANT_LIMIT_ARG = process.argv.find((a) => a.startsWith('--vacant-limit='));
const VACANT_LIMIT = VACANT_LIMIT_ARG ? Math.max(0, parseInt(VACANT_LIMIT_ARG.split('=')[1], 10) || 0) : 20;
const SCRAPE_LIMIT_ARG = process.argv.find((a) => a.startsWith('--scrape-limit='));
const SCRAPE_LIMIT = SCRAPE_LIMIT_ARG ? Math.max(0, parseInt(SCRAPE_LIMIT_ARG.split('=')[1], 10) || 0) : 60;
const CONCURRENCY = 6;
const MAX_ENTRY_AGE_MS = 1000 * 60 * 60 * 24 * 10; // expire listings not re-observed within 10 days (safely spans weekly rotating halves)
const REVERIFY_AGE_MS = 1000 * 60 * 60 * 24 * 12; // re-verify older scraped listings in Phase 3 to catch quiet removals
const SWEEP_COOLDOWN_MS = 1000 * 60 * 60 * 24 * 21; // avoid re-sweeping same vacant BBL within 21 days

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
	{ hostRe: /(?:^|\.)(?:kassinsabbagh|ksrny)\.com$/i, label: 'Kassin Sabbagh' },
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
	if (joined === 'st nicholas avenue' || joined === 'saint nicholas avenue') return 'saint nicholas avenue';
	if (joined === 'ft washington avenue' || joined === 'fort washington avenue') return 'fort washington avenue';
	if (joined === 'northern blvd') return 'northern boulevard';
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
			// Queens hyphen-insensitive alias: "41-15" <-> "4115"
			if (rec.boroCode === '4' && parsed.house.includes('-')) {
				const compact = parsed.house.replace(/-/g, '');
				const altKey = `${rec.boroCode}|${parsed.street}|${compact}`;
				if (!exactLookup.has(altKey)) exactLookup.set(altKey, rec);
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

		// Queens hyphen-insensitive fallback: "4115" <-> "41-15"
		if (boro === '4') {
			if (parsed.house.includes('-')) {
				const compact = exactLookup.get(`${boro}|${parsed.street}|${parsed.house.replace(/-/g, '')}`);
				if (compact) return compact;
			} else if (/^\d{4,5}$/.test(parsed.house)) {
				const hyph = `${parsed.house.slice(0, parsed.house.length - 2)}-${parsed.house.slice(-2)}`;
				const hit = exactLookup.get(`${boro}|${parsed.street}|${hyph}`);
				if (hit) return hit;
			}
		}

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

function getNycLoopNetZipTargets(mode) {
	// Complete NYC commercial ZIP list with exact USPS city slugs required by LoopNet URLs
	const all = [
		// Manhattan (42 commercial ZIPs)
		...['10001','10002','10003','10004','10005','10006','10007','10009','10010','10011','10012','10013','10014','10016','10017','10018','10019','10020','10021','10022','10023','10024','10025','10026','10027','10028','10029','10030','10031','10032','10033','10034','10035','10036','10037','10038','10039','10040','10065','10075','10128','10044'].map(
			(z) => ({ slug: `new-york-ny-${z}`, boro: '1', zip: z, core: ['10001','10002','10003','10010','10011','10012','10013','10014','10016','10017','10018','10019','10021','10022','10023','10024','10025','10027','10028','10029','10036','10038','10065','10128'].includes(z) })
		),
		// Brooklyn (37 commercial ZIPs)
		...['11201','11203','11204','11205','11206','11207','11208','11209','11210','11211','11212','11213','11214','11215','11216','11217','11218','11219','11220','11221','11222','11223','11224','11225','11226','11228','11229','11230','11231','11232','11233','11234','11235','11236','11237','11238','11249'].map(
			(z) => ({ slug: `brooklyn-ny-${z}`, boro: '3', zip: z, core: ['11201','11205','11206','11209','11211','11215','11216','11217','11220','11221','11222','11225','11226','11231','11237','11238','11249'].includes(z) })
		),
		// Queens (38 USPS neighborhood-ZIPs)
		...[
			['long-island-city','11101',true],['astoria','11102',true],['astoria','11103',true],['sunnyside','11104',true],['astoria','11105',true],['astoria','11106',true],
			['flushing','11354',true],['flushing','11355',true],['college-point','11356',false],['whitestone','11357',false],['flushing','11358',false],
			['bayside','11361',false],['fresh-meadows','11365',false],['corona','11368',true],['east-elmhurst','11369',false],['east-elmhurst','11370',false],
			['jackson-heights','11372',true],['elmhurst','11373',true],['rego-park','11374',true],['forest-hills','11375',true],['woodside','11377',true],
			['maspeth','11378',false],['middle-village','11379',false],['ridgewood','11385',true],
			['st-albans','11412',false],['howard-beach','11414',false],['kew-gardens','11415',false],['ozone-park','11416',false],['ozone-park','11417',false],
			['richmond-hill','11418',true],['south-richmond-hill','11419',false],['south-ozone-park','11420',false],['woodhaven','11421',false],
			['bellerose','11426',false],['queens-village','11428',false],['jamaica','11432',true],['jamaica','11433',false],['jamaica','11435',true],
			['far-rockaway','11691',false],['rockaway-park','11694',false]
		].map(([city, z, core]) => ({ slug: `${city}-ny-${z}`, boro: '4', zip: z, core })),
		// Bronx (25 commercial ZIPs)
		...['10451','10452','10453','10454','10455','10456','10457','10458','10459','10460','10461','10462','10463','10464','10465','10466','10467','10468','10469','10470','10471','10472','10473','10474','10475'].map(
			(z) => ({ slug: `bronx-ny-${z}`, boro: '2', zip: z, core: ['10451','10452','10453','10454','10455','10457','10458','10461','10462','10463','10467','10468'].includes(z) })
		),
		// Staten Island (12 commercial ZIPs)
		...['10301','10302','10303','10304','10305','10306','10307','10308','10309','10310','10312','10314'].map(
			(z) => ({ slug: `staten-island-ny-${z}`, boro: '5', zip: z, core: ['10301','10304','10305','10306','10310','10314'].includes(z) })
		)
	];
	if (mode === 'core') return all.filter((x) => x.core);
	if (mode === 'rotating' || mode === 'half0' || mode === 'half1') {
		// Split all 156 ZIPs cleanly across Monday (shard 0) and Thursday (shard 1) so every NYC ZIP refreshes every 7 days!
		const shard = mode === 'half0' ? 0 : mode === 'half1' ? 1 : new Date().getUTCDay() >= 4 ? 1 : 0;
		return all.filter((_, idx) => idx % 2 === shard);
	}
	return all;
}

function buildSupplyQueries() {
	const queries = [];
	const add = (query, boro = null, tag = '') => queries.push({ query, boro, tag });

	// Granular 5-borough Crexi saturation (high-yield non-CoStar NYC retail portal; rotates across Mon/Thu)
	const crexiMnQueries = [
		'site:crexi.com/lease/properties "New York, NY" ("SoHo" OR "NoHo") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Tribeca" OR "Civic Center") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Chelsea" OR "Hudson Yards") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Flatiron" OR "NoMad" OR "Union Square") retail',
		'site:crexi.com/lease/properties "New York, NY" ("West Village" OR "Greenwich Village") retail',
		'site:crexi.com/lease/properties "New York, NY" ("East Village" OR "Alphabet City") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Lower East Side" OR "Chinatown" OR "Two Bridges") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Financial District" OR "FiDi" OR "Seaport") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Midtown" OR "Times Square") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Herald Square" OR "Garment District" OR "Koreatown") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Midtown East" OR "Plaza District" OR "Turtle Bay") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Gramercy" OR "Murray Hill" OR "Kips Bay") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Hell\'s Kitchen" OR "Midtown West") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Upper East Side" OR "Yorkville" OR "Lenox Hill") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Upper West Side" OR "Lincoln Square" OR "Manhattan Valley") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Harlem" OR "East Harlem" OR "Morningside Heights") retail',
		'site:crexi.com/lease/properties "New York, NY" ("Washington Heights" OR "Inwood" OR "Hamilton Heights") retail',
		'site:crexi.com/lease/properties "New York, NY" storefront "ground floor"',
		'site:crexi.com/lease/properties "New York, NY" restaurant OR cafe OR bar retail',
		'site:crexi.com/lease/properties "New York, NY" "vented" OR "turnkey" retail',
		'site:crexi.com/lease/properties "New York, NY" "corner retail" OR "flagship"',
		'site:crexi.com/lease/properties "New York, NY" ("10001" OR "10002" OR "10003" OR "10009") retail',
		'site:crexi.com/lease/properties "New York, NY" ("10011" OR "10012" OR "10013" OR "10014") retail',
		'site:crexi.com/lease/properties "New York, NY" ("10016" OR "10017" OR "10018" OR "10019") retail',
		'site:crexi.com/lease/properties "New York, NY" ("10021" OR "10022" OR "10023" OR "10024") retail',
		'site:crexi.com/lease/properties "New York, NY" ("10025" OR "10027" OR "10028" OR "10029") retail'
	];
	for (const q of crexiMnQueries) add(q, '1', 'crexi:MN');

	const crexiBkQueries = [
		'site:crexi.com/lease/properties "Brooklyn, NY" "Williamsburg" retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Greenpoint" OR "East Williamsburg") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" "Bushwick" retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Park Slope" OR "Gowanus" OR "South Slope") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Downtown Brooklyn" OR "Brooklyn Heights" OR "DUMBO") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Cobble Hill" OR "Carroll Gardens" OR "Boerum Hill" OR "Red Hook") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Bed-Stuy" OR "Bedford-Stuyvesant") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Crown Heights" OR "Prospect Heights") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Fort Greene" OR "Clinton Hill") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Bay Ridge" OR "Dyker Heights" OR "Bensonhurst") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Sunset Park" OR "Borough Park") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Flatbush" OR "Ditmas Park" OR "Midwood") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Sheepshead Bay" OR "Brighton Beach" OR "Coney Island") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("Canarsie" OR "East New York" OR "Brownsville" OR "Cypress Hills") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" storefront OR "ground floor"',
		'site:crexi.com/lease/properties "Brooklyn, NY" restaurant OR cafe retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("11201" OR "11211" OR "11215" OR "11217") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("11206" OR "11216" OR "11221" OR "11237") retail',
		'site:crexi.com/lease/properties "Brooklyn, NY" ("11209" OR "11220" OR "11226" OR "11238") retail'
	];
	for (const q of crexiBkQueries) add(q, '3', 'crexi:BK');

	const crexiQnQueries = [
		'site:crexi.com/lease/properties ("Astoria" OR "Ditmars") NY retail',
		'site:crexi.com/lease/properties ("Long Island City" OR "LIC") NY retail',
		'site:crexi.com/lease/properties ("Sunnyside" OR "Woodside" OR "Maspeth") NY retail',
		'site:crexi.com/lease/properties "Flushing" NY retail',
		'site:crexi.com/lease/properties ("Jackson Heights" OR "East Elmhurst") NY retail',
		'site:crexi.com/lease/properties ("Elmhurst" OR "Corona") NY retail',
		'site:crexi.com/lease/properties ("Forest Hills" OR "Rego Park" OR "Kew Gardens") NY retail',
		'site:crexi.com/lease/properties ("Ridgewood" OR "Glendale" OR "Middle Village") NY retail',
		'site:crexi.com/lease/properties ("Jamaica" OR "Briarwood" OR "Hollis") NY retail',
		'site:crexi.com/lease/properties ("Bayside" OR "Whitestone" OR "College Point" OR "Fresh Meadows") NY retail',
		'site:crexi.com/lease/properties ("Ozone Park" OR "Richmond Hill" OR "Woodhaven" OR "Howard Beach") NY retail',
		'site:crexi.com/lease/properties ("Far Rockaway" OR "Rockaway" OR "Queens Village") NY retail',
		'site:crexi.com/lease/properties "Queens, NY" storefront OR restaurant OR "ground floor"'
	];
	for (const q of crexiQnQueries) add(q, '4', 'crexi:QN');

	const crexiBxSiQueries = [
		['site:crexi.com/lease/properties "Bronx, NY" ("Mott Haven" OR "Melrose" OR "South Bronx" OR "Concourse") retail', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Bronx, NY" ("Fordham" OR "Belmont" OR "Tremont" OR "University Heights") retail', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Bronx, NY" ("Riverdale" OR "Kingsbridge" OR "Norwood" OR "Pelham") retail', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Bronx, NY" ("Parkchester" OR "Morris Park" OR "Throgs Neck" OR "Westchester Square") retail', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Bronx, NY" storefront OR "ground floor" OR restaurant', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Bronx, NY" ("10451" OR "10454" OR "10455" OR "10458" OR "10461") retail', '2', 'crexi:BX'],
		['site:crexi.com/lease/properties "Staten Island, NY" retail', '5', 'crexi:SI'],
		['site:crexi.com/lease/properties "Staten Island, NY" storefront OR restaurant OR "shopping center"', '5', 'crexi:SI'],
		['site:crexi.com/lease/properties "Staten Island, NY" ("10301" OR "10304" OR "10305" OR "10306" OR "10314") retail', '5', 'crexi:SI']
	];
	for (const [q, b, t] of crexiBxSiQueries) add(q, b, t);

	// Yardi network: CommercialSearch + CommercialCafe across all 5 boroughs
	const yardiQueries = [
		['site:commercialsearch.com "New York" ("SoHo" OR "Chelsea" OR "Flatiron" OR "Midtown") "Retail for Lease"', '1', 'commsearch:MN'],
		['site:commercialsearch.com "New York" ("Village" OR "Lower East Side" OR "Upper East" OR "Upper West" OR "Harlem") "Retail for Lease"', '1', 'commsearch:MN'],
		['site:commercialsearch.com "New York" storefront OR "ground floor" retail', '1', 'commsearch:MN'],
		['site:commercialsearch.com "Brooklyn" ("Williamsburg" OR "Bushwick" OR "Park Slope" OR "Downtown") "Retail for Lease"', '3', 'commsearch:BK'],
		['site:commercialsearch.com "Brooklyn" "Retail for Lease"', '3', 'commsearch:BK'],
		['site:commercialsearch.com ("Queens" OR "Astoria" OR "Flushing" OR "Long Island City" OR "Jamaica") "Retail for Lease"', '4', 'commsearch:QN'],
		['site:commercialsearch.com "Bronx" "Retail for Lease"', '2', 'commsearch:BX'],
		['site:commercialsearch.com "Staten Island" "Retail for Lease"', '5', 'commsearch:SI'],
		['site:commercialcafe.com "New York" ("Midtown" OR "SoHo" OR "Chelsea" OR "Village") "Retail for Lease"', '1', 'commcafe:MN'],
		['site:commercialcafe.com "New York" ("Upper East" OR "Upper West" OR "Harlem" OR "Financial District") "Retail for Lease"', '1', 'commcafe:MN'],
		['site:commercialcafe.com "New York" storefront OR restaurant', '1', 'commcafe:MN'],
		['site:commercialcafe.com "Brooklyn" "Retail for Lease"', '3', 'commcafe:BK'],
		['site:commercialcafe.com ("Queens" OR "Astoria" OR "Flushing" OR "Ridgewood") "Retail for Lease"', '4', 'commcafe:QN'],
		['site:commercialcafe.com "Bronx" OR "Staten Island" "Retail for Lease"', null, 'commcafe:BXSI'],
		['site:showcase.com "new-york-ny" "Retail - For Rent"', '1', 'showcase:MN'],
		['site:showcase.com "brooklyn-ny" "Retail - For Rent"', '3', 'showcase:BK'],
		['site:showcase.com ("queens" OR "astoria" OR "flushing") "Retail - For Rent"', '4', 'showcase:QN'],
		['site:showcase.com ("bronx-ny" OR "staten-island-ny") "Retail - For Rent"', null, 'showcase:BXSI'],
		['site:cityfeet.com "new-york-ny" retail "for lease"', '1', 'cityfeet:MN'],
		['site:cityfeet.com "brooklyn-ny" retail "for lease"', '3', 'cityfeet:BK']
	];
	for (const [q, b, t] of yardiQueries) add(q, b, t);

	// Direct NYC retail brokerages whose sites block direct sitemap fetch (Cloudflare / JS SPA)
	// (RIPCO, Friedland, CommercialAcq, Verada, ESRT Retail, Tri State Commercial, Retail by MONA, Katz are harvested free via sitemaps in Phase 1B!)
	const brokerSites = [
		{ site: 'meridiancapital.com', q: 'retail lease "New York" OR "Manhattan"', boro: '1' },
		{ site: 'meridiancapital.com', q: 'retail lease "Brooklyn" OR "Queens" OR "Bronx"', boro: null },
		{ site: 'ksrny.com', q: 'retail "for lease" OR "ground floor" "New York" OR "Manhattan"', boro: '1' },
		{ site: 'ksrny.com', q: 'retail "Brooklyn" OR "Queens" OR "Bronx"', boro: null },
		{ site: 'schuckmanrealty.com', q: 'retail "for lease" "Brooklyn" OR "Queens" OR "Bronx" OR "New York"', boro: null },
		{ site: 'winick.com', q: 'retail "ground floor" OR "storefront" "New York"', boro: '1' },
		{ site: 'okadaco.com', q: 'retail "New York" "for lease"', boro: '1' },
		{ site: 'corbettdullea.com', q: 'retail "New York" OR "Brooklyn" lease', boro: null },
		{ site: 'highcapgroup.com', q: 'retail "New York" lease', boro: '1' },
		{ site: 'lee-associates.com', q: 'retail "New York" "for lease"', boro: '1' },
		{ site: 'absre.com', q: 'retail "New York" "ground floor" OR "storefront"', boro: '1' },
		{ site: 'cbre.com', q: 'retail "for lease" "New York, NY" OR "Brooklyn, NY"', boro: null },
		{ site: 'jll.com', q: 'retail "for lease" "New York" OR "Brooklyn"', boro: null },
		{ site: 'nmrk.com', q: 'retail "for lease" "New York" OR "Brooklyn"', boro: null },
		{ site: 'colliers.com', q: 'retail "for lease" "New York" OR "Brooklyn"', boro: null },
		{ site: 'cushmanwakefield.com', q: 'retail "for lease" "New York" OR "Brooklyn"', boro: null },
		{ site: 'ajclarke.com', q: 'retail "New York" available', boro: '1' }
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

async function runContextScrape(url, opts = {}) {
	const htmlOnly = Boolean(opts.htmlOnly);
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
				formats: htmlOnly ? { html: true } : { markdown: true, html: true },
				sharedParams: htmlOnly
					? { mainContentOnly: false }
					: { mainContentOnly: false, excludeSelectors: ['nav', 'footer'] },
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

function housesMatch(candHouse, geoHouse) {
	if (!candHouse || !geoHouse) return false;
	const c = String(candHouse).toLowerCase().trim();
	const g = String(geoHouse).toLowerCase().trim();
	if (c === g) return true;
	if (c.replace(/-/g, '') === g.replace(/-/g, '')) return true;
	// Hyphenated lot range like "229-235" matching "229".."235"
	const rng = c.match(/^(\d+)-(\d+)$/);
	const gNum = g.match(/^(\d+)$/);
	if (rng && gNum) {
		const lo = parseInt(rng[1], 10);
		const hi = parseInt(rng[2], 10);
		const gn = parseInt(gNum[1], 10);
		if (lo < hi && hi - lo <= 60 && gn >= lo && gn <= hi) return true;
	}
	return false;
}

function createGeoSearchResolver(lookupIndex) {
	let cacheObj = {};
	try {
		if (fs.existsSync(GEOSEARCH_CACHE_PATH)) {
			cacheObj = JSON.parse(fs.readFileSync(GEOSEARCH_CACHE_PATH, 'utf8')) || {};
		}
	} catch {
		cacheObj = {};
	}
	let dirty = false;
	let apiCalls = 0;

	async function resolve(candAddr, boroHint, postalCode = '') {
		const parsed = parseAddressParts(candAddr);
		if (!parsed) return null;
		const boroName = boroHint ? BORO_CODE_TO_NAME[boroHint] || '' : '';
		const queryText = `${candAddr}${boroName ? `, ${boroName}` : ''}, NY${postalCode ? ` ${postalCode}` : ''}`.trim();
		const cacheKey = `${boroHint || ''}|${parsed.house}|${parsed.street}|${postalCode || ''}`;

		let cached = Object.prototype.hasOwnProperty.call(cacheObj, cacheKey) ? cacheObj[cacheKey] : undefined;
		if (cached === undefined) {
			apiCalls++;
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), 7000);
			try {
				const res = await fetch(
					`${GEOSEARCH_API_BASE}?text=${encodeURIComponent(queryText)}&size=3`,
					{ headers: { Accept: 'application/json' }, signal: controller.signal }
				);
				if (res.ok) {
					const data = await res.json();
					const features = Array.isArray(data?.features) ? data.features : [];
					let best = null;
					for (const f of features) {
						const props = f?.properties || {};
						const bbl = String(props?.addendum?.pad?.bbl || '').trim();
						if (!/^[1-5]\d{9}$/.test(bbl)) continue;
						if (boroHint && bbl[0] !== boroHint) continue;
						if (typeof props.confidence === 'number' && props.confidence < 0.75) continue;
						if (!housesMatch(parsed.house, props.housenumber)) continue;
						const geoStreet = canonicalStreetKey(
							props.street || String(props.name || '').replace(/^\s*\d+(?:-\d+)?[a-z]?\s+/i, '')
						);
						const reqStreet = canonicalStreetKey(parsed.street);
						if (geoStreet && reqStreet && geoStreet !== reqStreet) {
							// Allow minor suffix differences (e.g. "broadway" vs "w broadway" only when directional matches, or "avenue" vs "place")
							const reqCore = reqStreet.replace(/\b(?:street|avenue|boulevard|road|place|drive|lane|way|court|terrace|plaza|parkway|square)\b/g, '').trim();
							const geoCore = geoStreet.replace(/\b(?:street|avenue|boulevard|road|place|drive|lane|way|court|terrace|plaza|parkway|square)\b/g, '').trim();
							if (!reqCore || !geoCore || reqCore !== geoCore) continue;
						}
						const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : null;
						best = {
							bbl,
							address: props.name || candAddr,
							borough: BORO_CODE_TO_NAME[bbl[0]] || boroName || 'Manhattan',
							lat: coords && typeof coords[1] === 'number' ? coords[1] : null,
							lng: coords && typeof coords[0] === 'number' ? coords[0] : null
						};
						break;
					}
					cached = best;
					cacheObj[cacheKey] = cached;
					dirty = true;
				}
			} catch {
				// transient network failure — do not poison cache
				return null;
			} finally {
				clearTimeout(timer);
			}
		}

		if (!cached || !cached.bbl) {
			// Range fallback: if hyphenated house range like "1410-1491 Metropolitan Ave" missed (not Queens single-lot "41-15"),
			// retry GeoSearch with just the low house number ("1410 Metropolitan Ave")
			const rng = parsed.house.match(/^(\d+)-(\d+)$/);
			if (rng) {
				const lo = parseInt(rng[1], 10);
				const hi = parseInt(rng[2], 10);
				const isLikelyRange = boroHint !== '4' || (lo < hi && hi - lo <= 120 && lo >= 100);
				if (isLikelyRange && lo > 0 && hi > lo) {
					const singleAddr = candAddr.replace(/^\s*\d+-\d+/, String(lo));
					if (singleAddr !== candAddr) {
						return resolve(singleAddr, boroHint, postalCode);
					}
				}
			}
			return null;
		}
		const existing = lookupIndex.buildingsByBbl.get(cached.bbl);
		if (existing) return existing;
		return {
			bbl: cached.bbl,
			boroCode: cached.bbl[0],
			borough: cached.borough || BORO_CODE_TO_NAME[cached.bbl[0]] || 'Manhattan',
			address: cached.address || candAddr,
			clusterId: null,
			lat: cached.lat ?? null,
			lng: cached.lng ?? null,
			vacantCount: 0,
			totalCount: 0,
			vacantAddresses: new Set(),
			allAddresses: new Set([cached.address || candAddr])
		};
	}

	function flush() {
		if (!dirty) return;
		try {
			fs.mkdirSync(SCRIPTS_DATA_DIR, { recursive: true });
			fs.writeFileSync(GEOSEARCH_CACHE_PATH, JSON.stringify(cacheObj), 'utf8');
			dirty = false;
		} catch {
			// ignore
		}
	}

	return { resolve, flush, getApiCalls: () => apiCalls };
}

async function fetchDirectText(url, timeoutMs = 9000) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, {
			headers: {
				'User-Agent': 'Mozilla/5.0 (compatible; NYCStorefrontBot/1.0; +https://nycstorefront.com)',
				Accept: 'text/html,application/xml,text/xml;q=0.9,*/*;q=0.8'
			},
			signal: controller.signal
		});
		if (!res.ok) return null;
		return await res.text();
	} catch {
		return null;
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
	const samePrimaryUrl = existing.best.url.toLowerCase() === cand.url.toLowerCase();
	const sameCostar = Boolean(cand.costarId && existing.best.costarId && cand.costarId === existing.best.costarId);
	if (samePrimaryUrl || sameCostar) {
		// Preserve deep-scraped LLM specs & authoritative rent/sqft when merging an unscraped directory card
		const keepExistingSpecs = Boolean(existing.best.specs && !cand.specs);
		const mergedPhotos =
			cand.photos?.length && (!existing.best.photos?.length || cand.photos.length > existing.best.photos.length)
				? cand.photos
				: existing.best.photos;
		const mergedBest = {
			...existing.best,
			discoveredAt: cand.discoveredAt || existing.best.discoveredAt,
			askingRent: keepExistingSpecs
				? (existing.best.specs?.askingRent ?? existing.best.askingRent ?? cand.askingRent)
				: (cand.askingRent ?? existing.best.askingRent),
			monthlyRentUsd: keepExistingSpecs
				? (existing.best.specs?.monthlyRentUsd ?? existing.best.monthlyRentUsd ?? cand.monthlyRentUsd)
				: (cand.monthlyRentUsd ?? existing.best.monthlyRentUsd),
			annualPerSqftUsd: keepExistingSpecs
				? (existing.best.specs?.annualPerSqftUsd ?? existing.best.annualPerSqftUsd ?? cand.annualPerSqftUsd)
				: (cand.annualPerSqftUsd ?? existing.best.annualPerSqftUsd),
			sqft: keepExistingSpecs
				? (existing.best.specs?.totalSqft ?? existing.best.specs?.groundSqft ?? existing.best.sqft ?? cand.sqft)
				: (existing.best.sqft ?? cand.sqft),
			photoUrl: existing.best.photoUrl ?? cand.photoUrl ?? mergedPhotos?.[0]?.url ?? null,
			...(mergedPhotos?.length ? { photos: mergedPhotos } : {}),
			specs: existing.best.specs ?? cand.specs ?? null,
			score: Math.max(existing.best.score || 0, cand.score || 0)
		};
		return { best: mergedBest, alts: existing.alts };
	}
	const seenUrls = new Set([existing.best.url.toLowerCase(), ...existing.alts.map((a) => a.url.toLowerCase())]);
	if (seenUrls.has(cand.url.toLowerCase())) return existing;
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

function buildDirectoryEntry(card, matchedRec, sourceScore = 62) {
	const econ = parseRentEconomics(card.askingRent, null, card.sqft);
	const photos = Array.isArray(card.photos) ? card.photos.slice(0, 6) : [];
	let score = sourceScore;
	if (card.askingRent) score += 16;
	if (card.sqft) score += 6;
	if (photos.length > 0) score += 8;
	if (matchedRec.vacantCount > 0) score += 14;
	if (matchedRec.clusterId) score += 5;

	return {
		bbl: matchedRec.bbl,
		address: matchedRec.address,
		borough: matchedRec.borough,
		clusterId: matchedRec.clusterId,
		lat: matchedRec.lat,
		lng: matchedRec.lng,
		url: card.url,
		title: (card.shareTitle || card.title || `${matchedRec.address} Retail for Lease`).slice(0, 140),
		broker: card.broker || 'LoopNet',
		askingRent: card.askingRent ?? null,
		sqft: card.sqft ?? null,
		monthlyRentUsd: econ.monthlyRentUsd,
		annualPerSqftUsd: econ.annualPerSqftUsd,
		snippet: (card.snippet || `${matchedRec.address} retail space for lease`).slice(0, 220),
		isPdf: false,
		publishedAt: null,
		costarId: card.listingId || extractCostarListingId(card.url),
		discoveredAt: new Date().toISOString(),
		photoUrl: photos[0]?.url ?? null,
		...(photos.length > 0 ? { photos } : {}),
		score
	};
}

function allocateBoroughTargets(candidates, limit) {
	// Proportional 5-borough allocation so outer boroughs are never starved
	const shares = { '1': 0.45, '3': 0.25, '4': 0.17, '2': 0.10, '5': 0.03 };
	const byBoro = { '1': [], '2': [], '3': [], '4': [], '5': [] };
	for (const c of candidates) {
		const code = c.boroCode || c.rec?.boroCode || '1';
		if (byBoro[code]) byBoro[code].push(c);
	}
	for (const arr of Object.values(byBoro)) {
		arr.sort((a, b) => b.priority - a.priority);
	}
	const picked = [];
	const pickedSet = new Set();
	for (const [code, share] of Object.entries(shares)) {
		const quota = Math.max(1, Math.round(limit * share));
		for (const item of byBoro[code].slice(0, quota)) {
			if (picked.length >= limit) break;
			picked.push(item);
			pickedSet.add(item);
		}
	}
	if (picked.length < limit) {
		const remaining = candidates.filter((c) => !pickedSet.has(c)).sort((a, b) => b.priority - a.priority);
		for (const item of remaining) {
			if (picked.length >= limit) break;
			picked.push(item);
		}
	}
	return picked.slice(0, limit);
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

	const geoSearch = createGeoSearchResolver(lookupIndex);
	const byBblBuckets = new Map();
	const explicitlyRemovedBbls = new Set();
	const nowMs = Date.now();

	let prevIndexData = null;
	if (fs.existsSync(OUT_PATH)) {
		try {
			prevIndexData = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
		} catch {
			prevIndexData = null;
		}
	}
	let prevHistoryData = null;
	if (fs.existsSync(HISTORY_PATH)) {
		try {
			prevHistoryData = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
		} catch {
			prevHistoryData = null;
		}
	}

	if (!FRESH && prevIndexData?.byBbl) {
		let kept = 0;
		for (const [bbl, entry] of Object.entries(prevIndexData.byBbl)) {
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
	}

	let totalCredits = 0;
	let lastCreditsRemaining = null;
	const creditsByPhase = { dir: 0, zip: 0, rest: 0, search: 0, vacant: 0, scrape: 0 };
	const globalSeenLoopNetIds = new Set();

	const ingestLoopNetCards = (cards, defaultBoro, geoPending) => {
		let newCards = 0;
		let localHits = 0;
		for (const card of cards) {
			const cid = card.listingId || card.url.toLowerCase();
			if (globalSeenLoopNetIds.has(cid)) continue;
			globalSeenLoopNetIds.add(cid);
			newCards++;

			const boroHint = inferBoroughFromText(`${card.addressText} ${card.postalCode} ${card.city}`, defaultBoro);
			const candAddrs = extractCandidateAddresses(`${card.addressText} ${card.url}`);
			let matchedRec = null;
			for (const addr of candAddrs) {
				const hit = matchAddressToBbl(addr, boroHint, lookupIndex);
				if (hit) {
					matchedRec = hit;
					break;
				}
			}
			if (matchedRec) {
				localHits++;
				const entry = buildDirectoryEntry(card, matchedRec, 66);
				byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
			} else if (candAddrs.length > 0) {
				geoPending.push({ card, candAddr: candAddrs[0], boroHint, postalCode: card.postalCode });
			}
		}
		return { newCards, localHits };
	};

	// Phase 1A: Paginated 5-borough LoopNet retail-for-lease directory crawl (40 cards/credit, 0 LLM credits!)
	const loopNetGeoPending = [];
	if (DIR_PAGES > 0) {
		const boroughConfigs = [
			{ slug: 'manhattan', boro: '1', name: 'Manhattan', maxPages: 20 },
			{ slug: 'brooklyn', boro: '3', name: 'Brooklyn', maxPages: 20 },
			{ slug: 'queens', boro: '4', name: 'Queens', maxPages: 14 },
			{ slug: 'bronx', boro: '2', name: 'Bronx', maxPages: 8 },
			{ slug: 'staten-island', boro: '5', name: 'Staten Island', maxPages: 4 }
		];
		const totalBudgetWeight = boroughConfigs.reduce((s, c) => s + c.maxPages, 0);
		let pagesUsed = 0;
		let totalCardsParsed = 0;
		let localMatched = 0;

		console.log(`Phase 1A: Crawling LoopNet 5-borough retail directories (budget up to ${DIR_PAGES} pages)...`);
		for (const cfg of boroughConfigs) {
			if (pagesUsed >= DIR_PAGES) break;
			const boroPageCap = Math.max(
				1,
				Math.min(cfg.maxPages, Math.round((cfg.maxPages / totalBudgetWeight) * DIR_PAGES), DIR_PAGES - pagesUsed)
			);
			let boroCards = 0;

			for (let page = 1; page <= boroPageCap; page++) {
				const url = `https://www.loopnet.com/search/retail-space/${cfg.slug}-ny/for-lease/${page === 1 ? '' : `${page}/`}`;
				const resp = await runContextScrape(url, { htmlOnly: true });
				pagesUsed++;
				totalCredits += resp.credits || 0;
				creditsByPhase.dir += resp.credits || 0;
				if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
				if (!resp.ok || !resp.html) break;

				const cards = parseLoopNetDirectoryHtml(resp.html, cfg.boro);
				const { newCards, localHits } = ingestLoopNetCards(cards, cfg.boro, loopNetGeoPending);
				boroCards += newCards;
				totalCardsParsed += newCards;
				localMatched += localHits;
				// Stop paginating this borough once we hit the end of its listings or LoopNet's 20-page repeat cap
				if (cards.length < 5 || newCards === 0) break;
			}
			console.log(`  LoopNet ${cfg.name}: ${boroCards} retail cards parsed`);
		}
		console.log(
			`Phase 1A borough crawl complete (${pagesUsed} pages, ${creditsByPhase.dir} credits): ${totalCardsParsed} unique cards (${localMatched} local matches, ${loopNetGeoPending.length} queued for GeoSearch)`
		);
	}

	// Phase 1A-ZIP: Exhaustive NYC ZIP-code LoopNet sweep — shatters LoopNet's 20-page/800-listing borough cap!
	if (ZIP_SWEEP === 'full' || ZIP_SWEEP === 'core' || ZIP_SWEEP === 'rotating' || ZIP_SWEEP === 'half0' || ZIP_SWEEP === 'half1') {
		const zipTargets = getNycLoopNetZipTargets(ZIP_SWEEP);
		console.log(
			`Phase 1A-ZIP (${ZIP_SWEEP}): Sweeping ${zipTargets.length} NYC commercial ZIP codes on LoopNet (0 LLM credits)...`
		);
		let zipPagesUsed = 0;
		let zipNewCards = 0;
		let zipLocalHits = 0;

		await runPool(zipTargets, CONCURRENCY, async (zt) => {
			for (let page = 1; page <= 3; page++) {
				const url = `https://www.loopnet.com/search/retail-space/${zt.slug}/for-lease/${page === 1 ? '' : `${page}/`}`;
				const resp = await runContextScrape(url, { htmlOnly: true });
				zipPagesUsed++;
				totalCredits += resp.credits || 0;
				creditsByPhase.zip += resp.credits || 0;
				if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
				if (!resp.ok || !resp.html) break;

				const cards = parseLoopNetDirectoryHtml(resp.html, zt.boro);
				const { newCards, localHits } = ingestLoopNetCards(cards, zt.boro, loopNetGeoPending);
				zipNewCards += newCards;
				zipLocalHits += localHits;
				// Stop paginating this ZIP as soon as we're below a full page (40) or saw zero new listings
				if (cards.length < 36 || newCards === 0) break;
			}
		});
		console.log(
			`Phase 1A-ZIP complete (${zipPagesUsed} pages, ${creditsByPhase.zip} credits): +${zipNewCards} new unique LoopNet cards (+${zipLocalHits} local matches)`
		);
	}

	// Phase 1A-Restaurants: LoopNet 5-borough turnkey restaurants/bars/cafes directory
	if (INCLUDE_RESTAURANTS) {
		const restBoros = [
			{ slug: 'manhattan', boro: '1', maxPages: 6 },
			{ slug: 'brooklyn', boro: '3', maxPages: 4 },
			{ slug: 'queens', boro: '4', maxPages: 3 },
			{ slug: 'bronx', boro: '2', maxPages: 2 },
			{ slug: 'staten-island', boro: '5', maxPages: 1 }
		];
		console.log('Phase 1A-Restaurants: Crawling LoopNet 5-borough restaurant-for-lease directories...');
		let restPages = 0;
		let restNewCards = 0;
		await runPool(restBoros, 5, async (cfg) => {
			for (let page = 1; page <= cfg.maxPages; page++) {
				const url = `https://www.loopnet.com/search/restaurants/${cfg.slug}-ny/for-lease/${page === 1 ? '' : `${page}/`}`;
				const resp = await runContextScrape(url, { htmlOnly: true });
				restPages++;
				totalCredits += resp.credits || 0;
				creditsByPhase.rest += resp.credits || 0;
				if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
				if (!resp.ok || !resp.html) break;

				const cards = parseLoopNetDirectoryHtml(resp.html, cfg.boro);
				const { newCards } = ingestLoopNetCards(cards, cfg.boro, loopNetGeoPending);
				restNewCards += newCards;
				if (cards.length < 5 || newCards === 0) break;
			}
		});
		console.log(
			`Phase 1A-Restaurants complete (${restPages} pages, ${creditsByPhase.rest} credits): +${restNewCards} new restaurant cards`
		);
	}

	// Phase 1A-ShoppingCenters: LoopNet 5-borough shopping-center & retail-strip directory
	if (INCLUDE_SHOPPING_CENTERS) {
		const scBoros = [
			{ slug: 'manhattan', boro: '1', maxPages: 2 },
			{ slug: 'brooklyn', boro: '3', maxPages: 3 },
			{ slug: 'queens', boro: '4', maxPages: 3 },
			{ slug: 'bronx', boro: '2', maxPages: 2 },
			{ slug: 'staten-island', boro: '5', maxPages: 2 }
		];
		console.log('Phase 1A-ShoppingCenters: Crawling LoopNet 5-borough shopping-center retail directories...');
		let scPages = 0;
		let scNewCards = 0;
		await runPool(scBoros, 5, async (cfg) => {
			for (let page = 1; page <= cfg.maxPages; page++) {
				const url = `https://www.loopnet.com/search/shopping-centers/${cfg.slug}-ny/for-lease/${page === 1 ? '' : `${page}/`}`;
				const resp = await runContextScrape(url, { htmlOnly: true });
				scPages++;
				totalCredits += resp.credits || 0;
				creditsByPhase.rest += resp.credits || 0;
				if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
				if (!resp.ok || !resp.html) break;

				const cards = parseLoopNetDirectoryHtml(resp.html, cfg.boro);
				const { newCards } = ingestLoopNetCards(cards, cfg.boro, loopNetGeoPending);
				scNewCards += newCards;
				if (cards.length < 5 || newCards === 0) break;
			}
		});
		console.log(
			`Phase 1A-ShoppingCenters complete (${scPages} pages): +${scNewCards} new shopping-center retail cards`
		);
	}

	if (loopNetGeoPending.length > 0) {
		console.log(`  Resolving ${loopNetGeoPending.length} unmatched LoopNet cards via free NYC GeoSearch...`);
		let geoMatched = 0;
		await runPool(loopNetGeoPending, 10, async (item) => {
			const rec = await geoSearch.resolve(item.candAddr, item.boroHint, item.postalCode);
			if (!rec) return;
			geoMatched++;
			const entry = buildDirectoryEntry(item.card, rec, 64);
			byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
		});
		geoSearch.flush();
		console.log(
			`  GeoSearch matched ${geoMatched}/${loopNetGeoPending.length} LoopNet cards (${byBblBuckets.size} unique BBLs total)`
		);
	}

	// Phase 1B: FREE direct NYC brokerage sitemap harvests (RIPCO + Friedland — 0 Context.dev credits!)
	if (RIPCO_LIMIT > 0) {
		console.log(`Phase 1B: Fetching free RIPCO + Friedland NYC sitemaps (limit ${RIPCO_LIMIT}, 0 credits)...`);
		const xml = await fetchDirectText('https://www.ripcony.com/property-listings-sitemap.xml', 10000);
		if (xml) {
			const locs = [...xml.matchAll(/<loc>(https?:\/\/www\.ripcony\.com\/property-listings\/[^<]+)<\/loc>/gi)].map(
				(m) => m[1].trim()
			);
			const nycSlugRe =
				/(?:new-york|manhattan|brooklyn|queens|bronx|staten-island|astoria|flushing|long-island-city|lic|jamaica|ridgewood|forest-hills|jackson-heights|sunnyside|woodside|williamsburg|greenpoint|bushwick|park-slope|harlem|soho|chelsea|tribeca|midtown|flatiron|west-village|east-village|lower-east-side|upper-east-side|upper-west-side|chinatown|bowery|broadway|bleecker|canal|fulton|atlantic|flatbush|nostrand|bedford|steinway|fordham|ny-10[0-4]|ny-11[1-4])/i;
			const rejectSuburbRe =
				/(?:-nj\/?$|new-jersey|-ct\/?$|connecticut|-fl\/?$|florida|westchester|white-plains|yonkers|scarsdale|nassau|suffolk|huntington|garden-city|manhasset|great-neck|hempstead|babylon|smithtown|hoboken|jersey-city|paramus|hackensack|stamford|greenwich|norwalk)/i;
			const nycUrls = locs
				.filter((u) => nycSlugRe.test(u) && !rejectSuburbRe.test(u))
				.slice(0, RIPCO_LIMIT);

			let ripcoMatched = 0;
			let ripcoGeoMatched = 0;
			await runPool(nycUrls, 8, async (u) => {
				const html = await fetchDirectText(u, 8000);
				if (!html) return;
				const parsed = parseRipcoListingHtml(html, u);
				if (!parsed) return;
				const boroHint = inferBoroughFromText(`${parsed.addressText} ${u}`, null);
				const candAddrs = extractCandidateAddresses(`${parsed.addressText} ${u}`);
				let matchedRec = null;
				for (const addr of candAddrs) {
					const hit = matchAddressToBbl(addr, boroHint, lookupIndex);
					if (hit) {
						matchedRec = hit;
						break;
					}
				}
				if (!matchedRec && candAddrs.length > 0) {
					matchedRec = await geoSearch.resolve(candAddrs[0], boroHint);
					if (matchedRec) ripcoGeoMatched++;
				} else if (matchedRec) {
					ripcoMatched++;
				}
				if (!matchedRec) return;
				const entry = buildDirectoryEntry(parsed, matchedRec, 68);
				byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
			});
			geoSearch.flush();
			console.log(
				`Phase 1B (RIPCO, 0 credits): checked ${nycUrls.length}/${locs.length} NYC pages -> ${ripcoMatched} local + ${ripcoGeoMatched} GeoSearch matches (${byBblBuckets.size} unique BBLs)`
			);
		}

		// Also harvest Friedland Properties NYC sitemap directly (0 credits!)
		const friedXml = await fetchDirectText('https://friedlandproperties.com/property_all-sitemap.xml', 10000);
		if (friedXml) {
			const friedUrls = [
				...friedXml.matchAll(/<loc>(https?:\/\/friedlandproperties\.com\/property_all\/[^<]+)<\/loc>/gi)
			].map((m) => m[1].trim());
			let friedMatched = 0;
			await runPool(friedUrls, 8, async (u) => {
				const html = await fetchDirectText(u, 8000);
				if (!html) return;
				const parsed = parseFriedlandListingHtml(html, u);
				if (!parsed) return;
				const boroHint = inferBoroughFromText(`${parsed.addressText} ${u}`, '1');
				const candAddrs = extractCandidateAddresses(`${parsed.addressText} ${u}`);
				let matchedRec = null;
				for (const addr of candAddrs) {
					const hit = matchAddressToBbl(addr, boroHint, lookupIndex);
					if (hit) {
						matchedRec = hit;
						break;
					}
				}
				if (!matchedRec && candAddrs.length > 0) {
					matchedRec = await geoSearch.resolve(candAddrs[0], boroHint);
				}
				if (!matchedRec) return;
				friedMatched++;
				const entry = buildDirectoryEntry(parsed, matchedRec, 68);
				byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
			});
			geoSearch.flush();
			console.log(
				`Phase 1B (Friedland, 0 credits): checked ${friedUrls.length} NYC pages -> ${friedMatched} matches (${byBblBuckets.size} unique BBLs)`
			);
		}

		// Harvest additional FREE direct NYC retail broker/landlord sitemaps (0 Context.dev credits!)
		const freeBrokerFeeds = [
			{
				name: 'Commercial Acquisitions',
				sitemapUrl:
					'https://www.commercialacq.com/dynamic-properties_p_98cebb6a_5de4_4f8b_9520_27037bb1637a_0_5000-sitemap.xml',
				urlFilter: (u) => /commercialacq\.com\/properties\//i.test(u),
				defaultBoro: '3',
				limit: 180
			},
			{
				name: 'Verada Retail',
				sitemapUrl:
					'https://www.veradaretail.com/dynamic-listings_p_5eb7e704_3e09_4057_920e_305f0b26ef6b_0_5000-sitemap.xml',
				urlFilter: (u) => /veradaretail\.com\/listings\//i.test(u) && !/(?:industrial|multifamily)/i.test(u),
				defaultBoro: '3',
				limit: 80
			},
			{
				name: 'Empire State Realty Trust',
				sitemapUrl: 'https://www.esrtreit.com/properties-sitemap.xml',
				urlFilter: (u) => /esrtreit\.com\/properties\/retail\//i.test(u),
				defaultBoro: '1',
				limit: 50
			},
			{
				name: 'Tri State Commercial',
				sitemapUrl: 'https://tristatecr.com/sitemap.xml',
				urlFilter: (u) => /tristatecr\.com\/properties\/.+/i.test(u),
				defaultBoro: '3',
				limit: 220
			},
			{
				name: 'Retail by MONA',
				sitemapUrl: 'https://retailbymona.com/availability-sitemap.xml',
				urlFilter: (u) => /retailbymona\.com\/availability\/.+/i.test(u),
				defaultBoro: '1',
				limit: 60
			},
			{
				name: 'Katz & Associates',
				sitemapUrl: 'https://katzretail.com/sitemaps-1-section-listing-1-sitemap.xml',
				urlFilter: (u) =>
					/katzretail\.com\/listings\//i.test(u) &&
					/(?:new-york|manhattan|brooklyn|queens|bronx|staten-island|astoria|flushing|jamaica|ridgewood|lic|williamsburg|bushwick|flatbush|fordham|harlem|soho|chelsea|midtown|broadway|ave|st\b|blvd)/i.test(
						u
					),
				defaultBoro: '1',
				limit: 40
			}
		];

		for (const feed of freeBrokerFeeds) {
			const feedXml = await fetchDirectText(feed.sitemapUrl, 10000);
			if (!feedXml) continue;
			const feedUrls = [...feedXml.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/gi)]
				.map((m) => m[1].trim())
				.filter(feed.urlFilter)
				.slice(0, feed.limit);
			let feedMatched = 0;
			await runPool(feedUrls, 8, async (u) => {
				const html = await fetchDirectText(u, 8000);
				if (!html) return;
				const parsed = parseDirectBrokerListingHtml(html, u, feed.name);
				if (!parsed) return;
				const boroHint = inferBoroughFromText(`${parsed.addressText} ${u}`, feed.defaultBoro);
				const candAddrs = extractCandidateAddresses(`${parsed.addressText} ${u}`);
				let matchedRec = null;
				for (const addr of candAddrs) {
					const hit = matchAddressToBbl(addr, boroHint, lookupIndex);
					if (hit) {
						matchedRec = hit;
						break;
					}
				}
				if (!matchedRec && candAddrs.length > 0) {
					matchedRec = await geoSearch.resolve(candAddrs[0], boroHint);
				}
				if (!matchedRec) return;
				feedMatched++;
				const entry = buildDirectoryEntry(parsed, matchedRec, 68);
				byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
			});
			geoSearch.flush();
			console.log(
				`Phase 1B (${feed.name}, 0 credits): checked ${feedUrls.length} pages -> ${feedMatched} NYC retail matches (${byBblBuckets.size} unique BBLs)`
			);
		}
	}

	// Phase 1C: Targeted non-LoopNet commercial portals & NYC brokerage search queries (with free GeoSearch fallback!)
	const allSupplyQueries = buildSupplyQueries();
	const shardedSupplyQueries =
		QUERY_SHARD === 'auto' || QUERY_SHARD === '0' || QUERY_SHARD === '1'
			? (() => {
					const s = QUERY_SHARD === '0' ? 0 : QUERY_SHARD === '1' ? 1 : new Date().getUTCDay() >= 4 ? 1 : 0;
					return allSupplyQueries.filter((_, idx) => idx % 2 === s);
				})()
			: allSupplyQueries;
	const supplyQueries = shardedSupplyQueries.slice(0, MAX_QUERIES);
	if (supplyQueries.length > 0) {
		console.log(`Phase 1C: Running ${supplyQueries.length} non-LoopNet portal & brokerage search queries...`);
		let rawCount = 0;
		let matchedCount = 0;
		const geoPending1C = [];
		await runPool(supplyQueries, CONCURRENCY, async (qObj) => {
			const resp = await runContextSearch(qObj.query, 20);
			totalCredits += resp.credits || 0;
			creditsByPhase.search += resp.credits || 0;
			if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
			if (!resp.ok) return;
			rawCount += resp.results.length;
			for (const r of resp.results) {
				const scored = scoreResult(r, qObj.boro, lookupIndex);
				if (scored) {
					matchedCount++;
					byBblBuckets.set(scored.bbl, mergeCandidateForBbl(byBblBuckets.get(scored.bbl), scored));
					continue;
				}
				// Free GeoSearch fallback for clean known-broker title/URL addresses outside exact local string match
				const url = typeof r.url === 'string' ? r.url.trim() : '';
				if (!url || NON_LISTING_URL_RE.test(url)) continue;
				const brokerInfo = detectBrokerFromUrl(url);
				if (!brokerInfo.isKnown) continue;
				const title = typeof r.title === 'string' ? r.title.trim() : '';
				const desc = typeof r.description === 'string' ? r.description.trim() : '';
				let decodedUrl = url;
				try {
					decodedUrl = decodeURIComponent(url);
				} catch {}
				const combined = `${title} ${desc} ${decodedUrl}`;
				if (
					GOV_OR_CIVIC_DOC_RE.test(combined) ||
					OCR_JUNK_RE.test(combined) ||
					(RESIDENTIAL_NOISE_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) ||
					(FOR_SALE_ONLY_RE.test(combined) && !ACTIVE_LEASE_EXPLICIT_RE.test(combined)) ||
					(OFFICE_TITLE_NOISE_RE.test(`${title} ${decodedUrl}`) && !/\b(?:retail|storefront|ground\s*floor)\b/i.test(`${title} ${decodedUrl}`)) ||
					(UPPER_FLOOR_ONLY_RE.test(combined) && !GROUND_FLOOR_RE.test(combined)) ||
					HARD_STALE_RE.test(combined) ||
					!RETAIL_SIGNAL_RE.test(combined)
				) {
					continue;
				}
				const boroHint = inferBoroughFromText(`${title} ${decodedUrl} ${desc}`, qObj.boro);
				const candAddrs = extractCandidateAddresses(`${title} ${decodedUrl}`);
				if (candAddrs.length > 0 && boroHint) {
					geoPending1C.push({ r, url, title, desc, brokerInfo, candAddr: candAddrs[0], boroHint });
				}
			}
		});
		let geoMatched1C = 0;
		if (geoPending1C.length > 0) {
			await runPool(geoPending1C, 10, async (item) => {
				const rec = await geoSearch.resolve(item.candAddr, item.boroHint);
				if (!rec) return;
				geoMatched1C++;
				const combined = `${item.title} ${item.desc} ${item.url}`;
				const askingRent = extractAskingRentFromText(combined);
				const sqft = extractSqftFromText(combined);
				const econ = parseRentEconomics(askingRent, null, sqft);
				const entry = {
					bbl: rec.bbl,
					address: rec.address,
					borough: rec.borough,
					clusterId: rec.clusterId,
					lat: rec.lat,
					lng: rec.lng,
					url: item.url,
					title: (item.title || item.brokerInfo.label || item.url).slice(0, 140),
					broker: item.brokerInfo.label,
					askingRent,
					sqft,
					monthlyRentUsd: econ.monthlyRentUsd,
					annualPerSqftUsd: econ.annualPerSqftUsd,
					snippet: (item.desc || item.title).replace(/\s+/g, ' ').trim().slice(0, 220),
					isPdf: item.brokerInfo.isPdf,
					publishedAt: typeof item.r.published_at === 'string' ? item.r.published_at : null,
					costarId: extractCostarListingId(item.url),
					discoveredAt: new Date().toISOString(),
					score: 52 + (askingRent ? 16 : 0) + (rec.vacantCount > 0 ? 12 : 0)
				};
				byBblBuckets.set(entry.bbl, mergeCandidateForBbl(byBblBuckets.get(entry.bbl), entry));
			});
			geoSearch.flush();
		}
		console.log(
			`Phase 1C complete (${creditsByPhase.search} credits): ${rawCount} raw results -> ${matchedCount} local + ${geoMatched1C} GeoSearch matches (${byBblBuckets.size} unique BBLs)`
		);
	}

	// Phase 2: Borough-balanced rolling vacant/closed sweep (skips reopened/demolished + 21-day cooldown)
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
		const reopenedOrDemoBbls = new Set();
		if (fs.existsSync(OPENINGS_PATH)) {
			try {
				const op = JSON.parse(fs.readFileSync(OPENINGS_PATH, 'utf8'));
				for (const [bbl, sig] of Object.entries(op.byBbl || {})) {
					if (sig?.kind === 'reopened' || sig?.kind === 'demolished' || sig?.kind === 'redevelopment') {
						reopenedOrDemoBbls.add(bbl);
					}
				}
			} catch {
				// ignore
			}
		}
		let sweepState = { lastCheckedAtByBbl: {} };
		if (!FRESH && fs.existsSync(SWEEP_STATE_PATH)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(SWEEP_STATE_PATH, 'utf8'));
				if (parsed && typeof parsed.lastCheckedAtByBbl === 'object') {
					sweepState = parsed;
				}
			} catch {
				// ignore
			}
		}

		const candidateVacant = [...lookupIndex.buildingsByBbl.values()]
			.filter((b) => {
				if (b.vacantCount <= 0) return false;
				if (byBblBuckets.has(b.bbl)) return false;
				if (reopenedOrDemoBbls.has(b.bbl)) return false;
				const lastChecked = Date.parse(sweepState.lastCheckedAtByBbl[b.bbl] || '') || 0;
				if (nowMs - lastChecked < SWEEP_COOLDOWN_MS) return false;
				return true;
			})
			.map((b) => ({
				rec: b,
				boroCode: b.boroCode,
				priority: b.vacantCount * 20 + (closingBbls.has(b.bbl) ? 25 : 0)
			}));

		const targets = allocateBoroughTargets(candidateVacant, VACANT_LIMIT);
		console.log(
			`Phase 2: Sweeping ${targets.length} borough-balanced vacant/closed buildings (skipped ${reopenedOrDemoBbls.size} reopened/demolished)...`
		);
		let phase2Hits = 0;
		const checkedIso = new Date().toISOString();
		await runPool(targets, CONCURRENCY, async ({ rec }) => {
			sweepState.lastCheckedAtByBbl[rec.bbl] = checkedIso;
			const vacAddrs = [...rec.vacantAddresses].slice(0, 2);
			const primary = vacAddrs[0] || rec.address;
			const addrExpr = vacAddrs.length >= 2 ? `("${vacAddrs[0]}" OR "${vacAddrs[1]}")` : `"${primary}"`;
			const q = `${addrExpr} ${rec.borough} New York (retail OR storefront OR "ground floor") (lease OR rent OR available OR sublease)`;
			const resp = await runContextSearch(q, 10);
			totalCredits += resp.credits || 0;
			creditsByPhase.vacant += resp.credits || 0;
			if (resp.creditsRemaining != null) lastCreditsRemaining = resp.creditsRemaining;
			if (!resp.ok) return;
			for (const r of resp.results) {
				const scored = scoreResult(r, rec.boroCode, lookupIndex);
				if (!scored) continue;
				if (!byBblBuckets.has(scored.bbl)) phase2Hits++;
				byBblBuckets.set(scored.bbl, mergeCandidateForBbl(byBblBuckets.get(scored.bbl), scored));
			}
		});
		try {
			fs.mkdirSync(SCRIPTS_DATA_DIR, { recursive: true });
			fs.writeFileSync(SWEEP_STATE_PATH, JSON.stringify(sweepState, null, 2) + '\n', 'utf8');
		} catch {
			// ignore
		}
		console.log(`Phase 2 complete (${creditsByPhase.vacant} credits): +${phase2Hits} additional strict BBL matches`);
	}

	// Phase 3: Economical borough-balanced selective deep LLM enrichment
	if (SCRAPE_LIMIT > 0) {
		const scrapeCandidates = [...byBblBuckets.entries()]
			.filter(([, bucket]) => {
				if (!bucket.best.url) return false;
				if (RE_ENRICH) return true;
				if (!bucket.best.specs || !bucket.best.specs.summary) return true;
				// Re-verify existing scraped listings older than 12 days to purge quietly leased 404s
				const age = nowMs - (Date.parse(bucket.best.discoveredAt || '') || 0);
				return age >= REVERIFY_AGE_MS;
			})
			.map(([bbl, bucket]) => {
				const bRec = lookupIndex.buildingsByBbl.get(bbl);
				const isLoopNetOrCrexi = /(?:loopnet|crexi|showcase)/i.test(bucket.best.broker || '');
				return {
					bbl,
					bucket,
					boroCode: bbl[0],
					priority:
						(bRec?.vacantCount > 0 ? 120 : 0) +
						(bRec?.clusterId ? 15 : 0) +
						(isLoopNetOrCrexi ? 20 : 10) +
						(bucket.best.askingRent ? 12 : 0) +
						(!bucket.best.photoUrl ? 8 : 0)
				};
			});

		const toScrape = allocateBoroughTargets(scrapeCandidates, SCRAPE_LIMIT);

		console.log(`Phase 3: Pre-scraping & verifying ${toScrape.length} broker listings (HTML photos + LLM summaries)...`);
		let verifiedCount = 0;
		let purgedCount = 0;
		let newlyPricedCount = 0;

		await runPool(toScrape, CONCURRENCY, async ({ bbl, bucket }) => {
			const entry = bucket.best;
			const scrape = await runContextScrape(entry.url);
			totalCredits += scrape.credits || 0;
			creditsByPhase.scrape += scrape.credits || 0;
			if (scrape.creditsRemaining != null) lastCreditsRemaining = scrape.creditsRemaining;

			if (!scrape.ok || !scrape.markdown || scrape.markdown.length < 50) {
				byBblBuckets.delete(bbl);
				explicitlyRemovedBbls.add(bbl);
				purgedCount++;
				return;
			}

			const scrapedPhotos = extractListingPhotosFromHtml(scrape.html);
			const photos = scrapedPhotos.length > 0 ? scrapedPhotos : entry.photos || [];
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
				explicitlyRemovedBbls.add(bbl);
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
				...(photos.length > 0 ? { photos } : {}),
				ventedForFood: specs.ventedForFood ?? entry.ventedForFood ?? null,
				specs
			};
		});
		console.log(
			`Phase 3 complete (${creditsByPhase.scrape} credits): ${verifiedCount} verified & enriched (+${newlyPricedCount} newly priced), ${purgedCount} dead/leased/non-retail purged`
		);
	}

	// Build final index + per-cluster stats
	const byBbl = {};
	const clusterBuckets = new Map();
	let withRentCount = 0;
	let withPhotosCount = 0;
	let withSpecsCount = 0;
	let vacantMatchedCount = 0;
	let clusterMatchedCount = 0;
	const boroStats = {
		'1': { name: 'Manhattan', total: 0, inCluster: 0, dofVacant: 0, withRent: 0, withPhotos: 0 },
		'3': { name: 'Brooklyn', total: 0, inCluster: 0, dofVacant: 0, withRent: 0, withPhotos: 0 },
		'4': { name: 'Queens', total: 0, inCluster: 0, dofVacant: 0, withRent: 0, withPhotos: 0 },
		'2': { name: 'Bronx', total: 0, inCluster: 0, dofVacant: 0, withRent: 0, withPhotos: 0 },
		'5': { name: 'Staten Island', total: 0, inCluster: 0, dofVacant: 0, withRent: 0, withPhotos: 0 }
	};

	for (const [bbl, { best, alts }] of byBblBuckets.entries()) {
		const { score: _dropScore, ...clean } = best;
		// Keep `photos` only when full `specs.photos` is absent to avoid JSON duplication
		if (clean.specs?.photos?.length && clean.photos) {
			delete clean.photos;
		}
		const entry = alts.length > 0 ? { ...clean, altUrls: alts } : clean;
		byBbl[bbl] = entry;

		const bs = boroStats[bbl[0]];
		if (bs) bs.total++;
		if (entry.askingRent || entry.monthlyRentUsd || entry.annualPerSqftUsd) {
			withRentCount++;
			if (bs) bs.withRent++;
		}
		if (entry.photoUrl) {
			withPhotosCount++;
			if (bs) bs.withPhotos++;
		}
		if (entry.specs) withSpecsCount++;
		const bRec = lookupIndex.buildingsByBbl.get(bbl);
		if (bRec) {
			clusterMatchedCount++;
			if (bs) bs.inCluster++;
			if (bRec.vacantCount > 0) {
				vacantMatchedCount++;
				if (bs) bs.dofVacant++;
			}
		}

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

	// Phase 4: Longitudinal history & price-drop tracking
	const nowIso = new Date().toISOString();
	const historyOutput = buildListingsHistoryUpdate({
		prevHistory: prevHistoryData,
		prevIndex: prevIndexData,
		currentByBbl: byBbl,
		explicitlyRemovedBbls,
		nowIso
	});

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
		generatedAt: nowIso,
		count: Object.keys(byBbl).length,
		withRentCount,
		byBbl,
		clusterStats
	};

	const liteByBbl = {};
	for (const [bbl, entry] of Object.entries(byBbl)) {
		const {
			specs: _s,
			photos: _p,
			altUrls: _a,
			priceHistory: _ph,
			costarId: _cid,
			publishedAt: _pub,
			isPdf: _pdf,
			firstSeenAt: _fs,
			title: _t,
			...lite
		} = entry;
		if (lite.snippet && lite.snippet.length > 135) {
			lite.snippet = lite.snippet.slice(0, 134).replace(/\s+\S*$/, '') + '…';
		}
		liteByBbl[bbl] = lite;
	}
	const liteOutput = {
		generatedAt: nowIso,
		count: output.count,
		withRentCount,
		byBbl: liteByBbl,
		clusterStats
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(output) + '\n', 'utf8');
	fs.writeFileSync(LITE_OUT_PATH, JSON.stringify(liteOutput) + '\n', 'utf8');
	fs.writeFileSync(HISTORY_PATH, JSON.stringify(historyOutput) + '\n', 'utf8');

	console.log('\n5-Borough Summary:');
	for (const code of ['1', '3', '4', '2', '5']) {
		const bs = boroStats[code];
		console.log(
			`  ${bs.name.padEnd(14)} total=${String(bs.total).padStart(4)}  inClusters=${String(bs.inCluster).padStart(4)}  dofVacant=${String(bs.dofVacant).padStart(3)}  priced=${String(bs.withRent).padStart(4)}  photos=${String(bs.withPhotos).padStart(4)}`
		);
	}
	console.log(
		`\nWrote ${OUT_PATH}: ${output.count} verified active BBLs (${clusterMatchedCount} in 349 clusters, ${vacantMatchedCount} DOF-vacant, ${withRentCount} with asking rent, ${withSpecsCount} LLM-enriched, ${withPhotosCount} with photos, ${Object.keys(clusterStats).length} clusters).`
	);
	console.log(
		`Wrote ${HISTORY_PATH}: ${historyOutput.trackedBbls} tracked BBLs (${historyOutput.priceDropCount} price drops, ${historyOutput.pastListingCount} archived past listings).`
	);
	console.log(
		`Credits used: ${totalCredits} (dir=${creditsByPhase.dir}, zip=${creditsByPhase.zip}, rest=${creditsByPhase.rest}, search=${creditsByPhase.search}, vacant=${creditsByPhase.vacant}, scrape=${creditsByPhase.scrape}, geoSearch=${geoSearch.getApiCalls()} free calls)${lastCreditsRemaining != null ? ` | Context.dev remaining: ${lastCreditsRemaining}` : ''}.`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
