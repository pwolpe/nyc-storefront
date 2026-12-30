/**
 * Pure helpers for matching and normalizing multi-decade NYC historical storefront tenants
 * from NYS SLA Active/Inactive Licenses (9s3h-dpkz, 6dg3-2z7i, 1981–present), NYC Historical
 * Sidewalk Cafés (qcdj-rwhu), and live web-grounded FORMER: lines.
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

const STREET_SUFFIX_WORD_RE = /^(?:st|str|street|ave|av|avenue|blvd|boulevard|pl|place|rd|road|dr|drive|ln|lane|sq|square|pkwy|parkway)$/i;

export function boroCodeToSlaCounty(boroCode: string): string {
	return BORO_TO_SLA_COUNTY[boroCode] || 'New York';
}

/**
 * Extracts a sub-unit / storefront bay hint from NYS SLA premises strings
 * (e.g. "79 81 MACDOUGAL ST SOUTH STORE" -> "South store", "79 81 MACDOUGAL ST N/STORE &" -> "North store").
 */
export function extractPremisesBayHint(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (/\b(?:s\/?store|south\s+store|so\.?\s+store)\b/i.test(s)) return 'South store';
	if (/\b(?:n\/?store|north\s+store|no\.?\s+store)\b/i.test(s)) return 'North store';
	if (/\b(?:e\/?store|east\s+store)\b/i.test(s)) return 'East store';
	if (/\b(?:w\/?store|west\s+store)\b/i.test(s)) return 'West store';
	if (/\bcorner\s+store\b/i.test(s)) return 'Corner store';
	const storeNum = s.match(/\bstore\s*(?:#|no\.?\s*)?([0-9]{1,2}|[A-F])\b/i);
	if (storeNum) return `Store ${storeNum[1].toUpperCase()}`;
	if (/\b(?:basement|bsmt|cellar)\b/i.test(s)) return 'Basement';
	return null;
}

/**
 * Detects NYS SLA space-separated house-number ranges like "79 81 MACDOUGAL ST"
 * while avoiding numbered streets like "100 8 AVENUE" or "10 12 AVE".
 */
function matchSpaceRangePrefix(s: string): { a: number; b: number; rest: string } | null {
	const m = s.match(/^(\d+)[a-z]?\s+(\d+)[a-z]?\s+(.+)$/i);
	if (!m) return null;
	// If the second number has an ordinal suffix (e.g. "230 9TH AVE"), it's a street name, not a range
	if (/^\d+[a-z]?\s+\d+(?:st|nd|rd|th)\b/i.test(s)) return null;
	const a = parseInt(m[1], 10);
	const b = parseInt(m[2], 10);
	if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || b - a > 16) return null;
	const firstRestWord = m[3].trim().split(/\s+/)[0] || '';
	// Reject "10 12 AVE" where "12" is the numbered avenue itself
	if (STREET_SUFFIX_WORD_RE.test(firstRestWord)) return null;
	return { a, b, rest: m[3].trim() };
}

function normalizeStreetCore(raw: string): string {
	let s = (raw || '')
		.trim()
		.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i)[0]
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\b([WENS])(\d+)/gi, '$1 $2')
		.replace(/\b(?:n\/store|s\/store|e\/store|w\/store|south\s+store|north\s+store|east\s+store|west\s+store|corner\s+store)\b.*$/i, '')
		.replace(/\b(?:apt|suite|ste|unit|fl|flr|floor|1st\s+flr?|2nd\s+flr?|store|stores|cellar|bsmt|basement|ground|grnd|grd|rear|front|corner)\b.*$/i, '')
		.trim();

	// Strip leading space-separated range (NYS SLA format: "79 81 MACDOUGAL ST") OR hyphen/slash range OR single number
	const spaceRange = matchSpaceRangePrefix(s);
	if (spaceRange) {
		s = spaceRange.rest;
	} else {
		s = s.replace(/^\d+[a-z]?(?:\s*[-&/]\s*\d+[a-z]?)?\s+/i, '');
	}

	s = s
		.toLowerCase()
		.replace(/\b(?:mac|mc)\s+dougal\b/g, 'macdougal')
		.replace(/\bmcdougal\b/g, 'macdougal')
		.replace(/\bla\s+guardia\b/g, 'laguardia')
		.replace(/\bde\s+kalb\b/g, 'dekalb')
		.replace(/\bde\s+lancey\b/g, 'delancey')
		.replace(/\bbleeker\b/g, 'bleecker')
		.replace(/\bsaint\b/g, 'st')
		.replace(/\bmount\b/g, 'mt')
		.replace(/\bfort\b/g, 'ft')
		.replace(/\bave(?:nue)?\s+of\s+(?:the\s+)?americas\b/g, '6 ave')
		.replace(/\bso\b\.?$/g, 's')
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

function expandRange(a: number, b: number): string[] {
	const out: string[] = [];
	if (Number.isFinite(a)) out.push(String(a));
	if (Number.isFinite(b) && b !== a) {
		out.push(String(b));
		if (b > a && b - a <= 16) {
			const step = (b - a) % 2 === 0 ? 2 : 1;
			for (let n = a + step; n < b; n += step) out.push(String(n));
		}
	}
	return out;
}

function extractHouseNumbers(raw: string): string[] {
	const s = (raw || '').trim();
	// 1. Hyphen / slash / ampersand range like "230-234 9th Ave" or "79/81"
	const rangeMatch = s.match(/^(\d+)[a-z]?\s*[-/&]\s*(\d+)[a-z]?\b/i);
	if (rangeMatch) {
		const a = parseInt(rangeMatch[1], 10);
		const b = parseInt(rangeMatch[2], 10);
		// Keep Queens hyphenated numbers (e.g. "37-12") intact when b < a or diff > 20
		if (Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 16) {
			return [...new Set(expandRange(a, b))];
		}
	}
	// 2. NYS SLA space-separated range like "79 81 MACDOUGAL ST"
	const spaceRange = matchSpaceRangePrefix(s);
	if (spaceRange) {
		return [...new Set(expandRange(spaceRange.a, spaceRange.b))];
	}
	// 3. Single house number (plus Queens hyphenated form)
	const out: string[] = [];
	const single = s.match(/^(\d+)(?:-\d+)?[a-z]?\b/i);
	if (single) {
		out.push(single[1]);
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
	// Match street suffix at the END (allowing trailing compass like "7 ave s") so leading "st"
	// in "st marks pl" / "st nicholas ave" is never misread as Street.
	const typeA = a.match(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)(?:\s+[nesw])?$/)?.[1] || '';
	const typeB = b.match(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)(?:\s+[nesw])?$/)?.[1] || '';
	if (typeA && typeB && typeA !== typeB) return false;
	const stripType = (s: string) =>
		s.replace(/\b(st|ave|blvd|pl|rd|dr|ln|way|sq)(?=\s+[nesw]$|$)/g, '').replace(/\s+/g, ' ').trim();
	const ca = stripType(a);
	const cb = stripType(b);
	if (ca && cb && (ca === cb || ca.replace(/\s+/g, '') === cb.replace(/\s+/g, ''))) return true;
	// Require same compass direction if both have one (never match E 24 with W 24)
	const dirA = a.match(/^(w|e|n|s)\b/)?.[1] || '';
	const dirB = b.match(/^(w|e|n|s)\b/)?.[1] || '';
	if (dirA && dirB && dirA !== dirB) return false;
	const stripDir = (s: string) => s.replace(/^(w|e|n|s)\s+/, '').trim();
	const da = stripDir(ca);
	const db = stripDir(cb);
	return Boolean(da && (da === db || da.replace(/\s+/g, '') === db.replace(/\s+/g, '')));
}

/**
 * Strictly checks whether a historical archive address (e.g. "230 9TH AVENUE" or "79 81 MACDOUGAL ST SOUTH STORE")
 * matches any known street frontage on this NYC building, preventing across-the-street leaks like "231 9th Ave".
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
	if (/^(?:n\/a|none|null|unknown|same|dba|tbd|\.+|-+)$/i.test(raw)) {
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

const SLA_HOLDING_ENTITY_RE =
	/\b(MANAGEMENT|MGMT|HOLDINGS?|VENTURES?|PARTNERS|ASSOCIATES|ENTERPRISES?|OPERATING|HOSPITALITY|RESTAURANT\s+GROUP|FOOD\s+GROUP|PROPERTIES|REALTY|EQUITIES|CAPITAL)\b/i;

/**
 * NYS SLA Active (`9s3h-dpkz`) often leaves `dba` blank and lists only the restaurant's corporate
 * holding entity in `legalname` (e.g. `TAPESTRY MANAGEMENT LLC` for Semma at 60 Greenwich Ave).
 * When an active DOHMH/Dining Out restaurant already exists at that building — or the legal name
 * is clearly a holding/management/address LLC — skip creating a phantom second storefront.
 */
export function isDbaLessSlaHoldingEntity(
	dba?: string | null,
	legalname?: string | null,
	hasExistingActiveFoodTenant = false
): boolean {
	const rawDba = (dba || '').trim();
	const hasRealDba = Boolean(
		rawDba && !/^(?:n\/a|none|null|unknown|same|dba|tbd|\.+|-+)$/i.test(rawDba)
	);
	if (hasRealDba) return false;
	const rawLegal = (legalname || '').trim();
	if (!rawLegal) return true;
	if (hasExistingActiveFoodTenant) return true;
	if (SLA_HOLDING_ENTITY_RE.test(rawLegal)) return true;
	if (/^\d+[A-Z]?(?:-\d+)?\s+[A-Z]/i.test(rawLegal)) return true;
	return false;
}

export interface ParsedFormerTenant {
	name: string;
	category: string;
	firstDate: string | null;
	lastDate: string | null;
	/** Optional doorway address if specified on the FORMER line (e.g. "89 MacDougal St") */
	address?: string | null;
	/** Optional successor business name if specified (e.g. "before Somssi" -> "Somssi") */
	replacedBy?: string | null;
}

/**
 * Parses `FORMER: 2024-2026 | Acru | Korean restaurant | before Somssi` (or 3-field
 * `FORMER: 2009-2019 | Co. | Pizza restaurant`) lines emitted by `building-brief`
 * and strips them cleanly from the prose.
 */
export function parseFormerTenantLines(text: string): {
	body: string;
	formerTenants: ParsedFormerTenant[];
} {
	const lines = text.split('\n');
	const kept: string[] = [];
	const formerTenants: ParsedFormerTenant[] = [];

	const stripCitations = (raw: string) =>
		raw
			.replace(/[*#"`]/g, '')
			.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
			.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
			.replace(/\s*\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
			.replace(/\s*\[\d+\]/g, '')
			.replace(/\s+/g, ' ')
			.trim();

	for (const line of lines) {
		const m =
			line.match(/^\s*(?:[-*•]\s*)?FORMER\s*:\s*([^|]+)\|([^|]+)(?:\|([^|]+))?(?:\|(.+))?$/i) ||
			line.match(/^\s*(?:[-*•]\s*)?((?:18|19|20)\d{2}(?:\s*[-–—]\s*(?:18|19|20)\d{2})?)\s*\|\s*([^|]+)\|([^|]+)(?:\|(.+))?$/i);
		if (m) {
			const rawSpan = stripCitations(m[1]);
			const name = stripCitations(m[2]).slice(0, 64);
			const category = stripCitations(m[3] || 'Former Storefront').slice(0, 44) || 'Former Storefront';
			const rawNote = stripCitations(m[4] || '').slice(0, 72);
			const years = [...rawSpan.matchAll(/\b(19[5-9]\d|20[0-2]\d)\b/g)].map((x) => x[1]);
			const firstDate = years[0] ? `${years[0]}-01-01` : null;
			const lastDate = years[1] ? `${years[1]}-12-31` : years[0] ? `${years[0]}-12-31` : null;

			let replacedBy: string | null = null;
			let address: string | null = null;
			if (rawNote) {
				const beforeMatch = rawNote.match(/(?:before|prior\s+to|replaced\s+by|predecessor\s+to)\s+([^,;()]+)/i);
				if (beforeMatch && beforeMatch[1].trim().length >= 2) {
					replacedBy = beforeMatch[1].trim().slice(0, 48);
				}
				const addrMatch = rawNote.match(/\b(\d+[A-Za-z]?(?:-\d+)?\s+[A-Za-z0-9 .'-]{3,36}(?:St|Street|Ave|Avenue|Pl|Place|Blvd|Rd|Broadway)\.?)\b/i);
				if (addrMatch) {
					address = addrMatch[1].trim();
				}
			}

			const GENERIC_FORMER_NAME_RE =
				/^(?:industrial|commercial|retail|storefront|restaurant|building|vacant|office|offices|residential|mixed[\s-]?use|unknown|none|n\/a|former\s+(?:tenant|business|space|use))$/i;

			if (name.length >= 2 && !GENERIC_FORMER_NAME_RE.test(name) && formerTenants.length < 6) {
				formerTenants.push({
					name,
					category,
					firstDate,
					lastDate,
					...(address ? { address } : {}),
					...(replacedBy ? { replacedBy } : {})
				});
			}
		} else {
			kept.push(line);
		}
	}

	return { body: kept.join('\n').trim(), formerTenants };
}
