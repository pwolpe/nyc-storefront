/**
 * Pure helpers for matching and normalizing multi-decade NYC historical storefront tenants
 * from NYS SLA Inactive Licenses (6dg3-2z7i, 1981–present), NYC Historical Sidewalk Cafés
 * (qcdj-rwhu), and live web-grounded FORMER: lines.
 */

export interface ParsedHistoricalAddress {
	houseNums: string[];
	streetCore: string;
}

const ORDINAL_TO_NUM: Record<string, string> = {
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

const BORO_TO_SLA_COUNTY: Record<string, string> = {
	'1': 'New York',
	'2': 'Bronx',
	'3': 'Kings',
	'4': 'Queens',
	'5': 'Richmond'
};

export function boroCodeToSlaCounty(boroCode: string): string {
	return BORO_TO_SLA_COUNTY[boroCode] || 'New York';
}

function normalizeStreetCore(raw: string): string {
	let s = (raw || '')
		.toLowerCase()
		.replace(/\b(?:apt|suite|ste|unit|fl|floor|store|stores|cellar|bsmt|basement|ground|grd)\b.*$/i, '')
		.trim();

	// Strip leading house number or range BEFORE stripping hyphens
	s = s
		.replace(/^\d+[a-z]?(?:\s*[-&/]\s*\d+[a-z]?)?\s+/, '')
		.replace(/[^a-z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	const words = s
		.split(' ')
		.filter(Boolean)
		.map((w) => {
			if (ORDINAL_TO_NUM[w]) return ORDINAL_TO_NUM[w];
			const ord = w.match(/^(\d+)(?:st|nd|rd|th)$/);
			if (ord) return ord[1];
			if (/^(west|w)$/.test(w)) return 'w';
			if (/^(east|e)$/.test(w)) return 'e';
			if (/^(north|n)$/.test(w)) return 'n';
			if (/^(south|s)$/.test(w)) return 's';
			if (/^(street|st)$/.test(w)) return 'st';
			if (/^(avenue|ave|av)$/.test(w)) return 'ave';
			if (/^(boulevard|blvd)$/.test(w)) return 'blvd';
			if (/^(place|pl)$/.test(w)) return 'pl';
			if (/^(road|rd)$/.test(w)) return 'rd';
			if (/^(broadway|bway|bdwy)$/.test(w)) return 'broadway';
			return w;
		});

	// Drop trailing street suffix noise when comparing, keeping direction + core name/number
	const filtered = words.filter((w) => !['the', 'of', 'new', 'york', 'ny'].includes(w));
	return filtered.join(' ');
}

function extractHouseNumbers(raw: string): string[] {
	const s = (raw || '').trim();
	const out: string[] = [];
	// Range like "230-234 9th Ave" or "230/232"
	const rangeMatch = s.match(/^(\d+)[a-z]?\s*[-/&]\s*(\d+)[a-z]?\b/i);
	if (rangeMatch) {
		const a = parseInt(rangeMatch[1], 10);
		const b = parseInt(rangeMatch[2], 10);
		if (Number.isFinite(a)) out.push(String(a));
		if (Number.isFinite(b) && b !== a) {
			out.push(String(b));
			// Expand small same-parity frontage ranges (e.g. 230-234 -> 230, 232, 234)
			if (b > a && b - a <= 12) {
				const step = (b - a) % 2 === 0 ? 2 : 1;
				for (let n = a + step; n < b; n += step) out.push(String(n));
			}
		}
		return out;
	}
	const single = s.match(/^(\d+)(?:-\d+)?[a-z]?\b/i);
	if (single) {
		out.push(single[1]);
		// Keep full Queens hyphenated house number (e.g. "37-12") too
		const hyphen = s.match(/^(\d+-\d+)\b/);
		if (hyphen) out.push(hyphen[1]);
	}
	return [...new Set(out)];
}

export function parseHistoricalAddress(raw: string): ParsedHistoricalAddress | null {
	const houseNums = extractHouseNumbers(raw);
	const streetCore = normalizeStreetCore(raw);
	if (houseNums.length === 0 || !streetCore) return null;
	return { houseNums, streetCore };
}

function streetsMatch(a: string, b: string): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	// Never confuse numbered Streets with numbered Avenues (e.g. "9th St" vs "9th Ave")
	const typeA = a.match(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)\b/)?.[1] || '';
	const typeB = b.match(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)\b/)?.[1] || '';
	if (typeA && typeB && typeA !== typeB) return false;
	const stripType = (s: string) => s.replace(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)\b/g, '').replace(/\s+/g, ' ').trim();
	const ca = stripType(a);
	const cb = stripType(b);
	if (ca && cb && ca === cb) return true;
	// Require same compass direction if both have one (never match E 24 with W 24)
	const dirA = a.match(/^(w|e|n|s)\b/)?.[1] || '';
	const dirB = b.match(/^(w|e|n|s)\b/)?.[1] || '';
	if (dirA && dirB && dirA !== dirB) return false;
	const stripDir = (s: string) => s.replace(/^(w|e|n|s)\s+/, '').trim();
	return Boolean(stripDir(ca) && stripDir(ca) === stripDir(cb));
}

/**
 * Strictly checks whether a historical archive address (e.g. "230 9TH AVENUE") matches
 * any known street frontage on this NYC building (e.g. PLUTO "311 West 24 Street" or
 * DOF storefront "230 9th Avenue"), preventing across-the-street leaks like "231 9th Ave".
 */
export function addressMatchesBuildingFrontages(
	candidateAddr: string,
	buildingAddresses: string[]
): boolean {
	const cand = parseHistoricalAddress(candidateAddr);
	if (!cand) return false;
	for (const rawTarget of buildingAddresses) {
		const target = parseHistoricalAddress(rawTarget);
		if (!target) continue;
		const numOverlap = cand.houseNums.some((n) => target.houseNums.includes(n));
		if (!numOverlap) continue;
		if (streetsMatch(cand.streetCore, target.streetCore)) return true;
	}
	return false;
}

/**
 * Formats an SLA/archive DBA or legal name cleanly while preserving iconic short names like "Co.".
 */
export function cleanArchiveBusinessName(dba?: string | null, legalname?: string | null): string {
	const raw = (dba || legalname || '').trim().replace(/\s+/g, ' ');
	if (!raw) return '';
	// Strip pure placeholder DBA values
	if (/^(?:n\/a|none|unknown|same|dba|tbd|\.+|-+)$/i.test(raw)) {
		if (legalname && legalname.trim() !== raw) return cleanArchiveBusinessName(legalname, null);
		return '';
	}
	const upper = raw.toUpperCase();
	if (upper === 'CO' || upper === 'CO.') return 'Co.';

	let s = raw
		.replace(/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|CORPORATION|LTD\.?|LIMITED|L\.?P\.?|N\.?Y\.?)\s*$/i, '')
		.replace(/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|LTD\.?)\s*$/i, '')
		.trim();
	if (!s) s = raw;
	return s
		.toLowerCase()
		.replace(/(^|[\s\-/&('])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(Nyc|Bbq|Cvs|Usa|Dba|Ii|Iii)\b/g, (m) => m.toUpperCase());
}

export interface ParsedFormerTenant {
	name: string;
	category: string;
	firstDate: string | null;
	lastDate: string | null;
}

/**
 * Parses optional `FORMER: 2009-2019 | Co. (Pizza) | Pizza restaurant` lines emitted by
 * `building-brief` and strips them cleanly from the prose.
 */
export function parseFormerTenantLines(text: string): {
	body: string;
	formerTenants: ParsedFormerTenant[];
} {
	const lines = text.split('\n');
	const kept: string[] = [];
	const formerTenants: ParsedFormerTenant[] = [];

	for (const line of lines) {
		const m = line.match(/^\s*(?:[-*•]\s*)?FORMER\s*:\s*([^|]+)\|([^|]+)(?:\|(.+))?$/i);
		if (m) {
			const rawSpan = m[1].replace(/[*#"`]/g, '').trim();
			const name = m[2].replace(/[*#"`]/g, '').trim().slice(0, 64);
			const category = (m[3] || 'Former Storefront').replace(/[*#"`]/g, '').trim().slice(0, 44);
			const years = [...rawSpan.matchAll(/\b(19[5-9]\d|20[0-2]\d)\b/g)].map((x) => x[1]);
			const firstDate = years[0] ? `${years[0]}-01-01` : null;
			const lastDate = years[1] ? `${years[1]}-12-31` : years[0] ? `${years[0]}-12-31` : null;
			if (name.length >= 2 && formerTenants.length < 4) {
				formerTenants.push({ name, category, firstDate, lastDate });
			}
		} else {
			kept.push(line);
		}
	}

	return { body: kept.join('\n').trim(), formerTenants };
}
