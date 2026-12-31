import type {
	BuildingDofYear,
	BuildingLivePlace,
	BuildingTenantItem,
	ClosingSignal,
	OpeningSignal
} from './types';
import { foldTenantName, tenantNamesMatch } from './tenantStatus.js';

export type AddressFloorHint = 'ground' | 'basement' | 'upper' | 'unknown';

export interface NormalizedFrontage {
	/** Compact display form, e.g. "262 W 15th St" or "89 MacDougal St" */
	display: string;
	/** Full editorial display form, e.g. "262 West 15th Street" or "89 MacDougal Street" */
	fullDisplay: string;
	/** Clean URL query slug, e.g. "262-w-15th-st" or "89-macdougal-st" */
	slug: string;
	/** Canonical comparison key, e.g. "262 w 15 st" */
	key: string;
	/** Canonical street-only key, e.g. "w 15 st" */
	streetKey: string;
	/** Space-collapsed street comparison key (handles "Mac Dougal" vs "MacDougal"), e.g. "macdougalst" */
	compactStreetKey: string;
	/** Space-collapsed full comparison key, e.g. "89:macdougalst" */
	compactKey: string;
	/** Raw normalized house number token, e.g. "89", "89a", or "87-89" */
	houseNum: string;
	/** Numeric house number range bounds if parseable (e.g. "87-89" -> [87, 89]) */
	houseRange: [number, number] | null;
}

export interface BuildingFrontage extends NormalizedFrontage {
	isPrimary: boolean;
	dofYearsSeen: number[];
	latestDofVacant: boolean | null;
	hasMarshalEviction: boolean;
	marshalDate: string | null;
	marshalDetail: string | null;
}

export interface BuildingSpaceSummary {
	frontage: BuildingFrontage;
	dofHistory: BuildingDofYear[];
	latestDofYear: number | null;
	latestDofVacant: boolean | null;
	activeTenants: BuildingTenantItem[];
	recentTenants: BuildingTenantItem[];
	formerTenants: BuildingTenantItem[];
	livePlaces: BuildingLivePlace[];
	hasStorefrontSignal: boolean;
}

export interface BuildingSpaceLedger {
	/** True when this tax lot has 2+ distinct storefront bays / doorways with retail/DOF/Marshal activity */
	isMultiSpace: boolean;
	primaryFrontage: BuildingFrontage | null;
	frontages: BuildingFrontage[];
	/** Distinct storefront spaces on this lot (primary first if present, then alternates) */
	spaces: BuildingSpaceSummary[];
	/** Active/recent/former tenants whose doorway could not be uniquely tied to one bay (or spans multiple bays) */
	lotWideActive: BuildingTenantItem[];
	lotWideRecent: BuildingTenantItem[];
	lotWideFormer: BuildingTenantItem[];
	lotWidePlaces: BuildingLivePlace[];
}

const WORD_TO_NUM: Record<string, string> = {
	FIRST: '1',
	SECOND: '2',
	THIRD: '3',
	FOURTH: '4',
	FIFTH: '5',
	SIXTH: '6',
	SEVENTH: '7',
	EIGHTH: '8',
	NINTH: '9',
	TENTH: '10',
	ELEVENTH: '11',
	TWELFTH: '12'
};

/** Pretty capitalization for canonicalized NYC compound street names. */
const SPECIAL_STREET_DISPLAY: Record<string, string> = {
	MACDOUGAL: 'MacDougal',
	LAGUARDIA: 'LaGuardia',
	DEKALB: 'DeKalb',
	DELANCEY: 'Delancey',
	BLEECKER: 'Bleecker',
	BROADWAY: 'Broadway'
};

const AUTHORITATIVE_TENANT_SOURCES = new Set<BuildingTenantItem['source']>([
	'DOHMH',
	'DCWP',
	'DINING_OUT',
	'OPEN_RESTAURANTS',
	'NYS_AG',
	'OCM'
]);

function ordinal(nStr: string): string {
	const n = parseInt(nStr, 10);
	if (!Number.isFinite(n)) return nStr;
	const mod100 = n % 100;
	if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
	switch (n % 10) {
		case 1:
			return `${n}st`;
		case 2:
			return `${n}nd`;
		case 3:
			return `${n}rd`;
		default:
			return `${n}th`;
	}
}

function titleCaseWord(w: string): string {
	if (!w) return '';
	const upper = w.toUpperCase();
	if (SPECIAL_STREET_DISPLAY[upper]) return SPECIAL_STREET_DISPLAY[upper];
	if (/^\d+(?:st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
	return w[0].toUpperCase() + w.slice(1).toLowerCase();
}

function parseHouseRange(houseNum: string): [number, number] | null {
	const m = houseNum.match(/^(\d+)(?:[a-z])?(?:-(\d+)(?:[a-z])?)?$/i);
	if (!m) return null;
	const a = parseInt(m[1], 10);
	const b = m[2] ? parseInt(m[2], 10) : a;
	if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
	// Ignore Queens hyphenated block-lot house numbers like "37-76" (difference > 20 or b < a)
	if (m[2] && (b < a || b - a > 20)) return null;
	return [a, b];
}

/**
 * Extracts a floor hint from a raw NYC address string before floor/suite suffixes are stripped.
 */
export function extractAddressFloorHint(raw: string | null | undefined): AddressFloorHint {
	const s = String(raw || '').trim();
	if (!s) return 'unknown';
	if (
		/\b(?:suite|ste|floor|fl|room|rm|apt)\s*\.?\s*(?:[2-9]\d*|1\d+)[a-z]?\b|\bunit\s*\.?\s*(?:[2-9]\d*|1\d{2,})[a-z]?\b|\b[2-9](?:nd|rd|th)\s+(?:floor|fl)\b|\b1\d(?:th)?\s+(?:floor|fl)\b|#\s*(?:[2-9]\d{0,3}|1\d{2,3})[a-z]?\b|\bmezzanine\b/i.test(
			s
		)
	) {
		return 'upper';
	}
	if (/\b(?:basement|bsmt|cellar|lower\s+level|sub-?cellar)\b/i.test(s)) {
		return 'basement';
	}
	if (
		/\b(?:ground|grd|street\s*level|1st\s*fl|first\s*fl|store\b|storefront|retail)\b/i.test(s)
	) {
		return 'ground';
	}
	return 'unknown';
}

/**
 * Normalizes a raw NYC street address (from PLUTO, DOF, DOHMH, DCWP, City Marshal, Google Places, or GeoSearch)
 * into canonical keys, clean display labels, and a stable URL slug.
 *
 * Resilient to NYC street spelling drift: "89 Mac Dougal St" === "89 Macdougal Street",
 * "Saint Marks Pl" === "St Marks Place", "100 8 Avenue" === "100 8th Ave", "W15th" === "West 15th".
 */
export function normalizeFrontageAddress(raw: string | null | undefined): NormalizedFrontage | null {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return null;

	// Strip trailing borough/city/state/zip if present (e.g. from GeoSearch or Google Places)
	s = s.split(',')[0].trim();

	// Keep first clause before A/K/A if a Marshal string lists multiple addresses
	const akaFirst = s.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i)[0]?.trim();
	if (akaFirst) s = akaFirst;

	// Preserve NYC fractional house numbers ("31 1/2 Greene St", "31½ Greene St") before stripping punctuation
	s = s
		.replace(/^(\d{1,4})\s*(?:1\/2|½)(?=\s)/i, '$1HALF')
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\bST\s+REET\b/gi, 'STREET')
		.replace(/\bAVE\s+NUE\b/gi, 'AVENUE')
		.replace(/\bSOURTH\b/gi, 'SOUTH')
		.replace(/\b([WENS])(\d+)/gi, '$1 $2')
		.replace(
			/\b(?:GROUND|GRD|STREET\s*LEVEL|1ST\s*FL|FIRST\s*FL|STORE|ST\d+[A-Z]?|STR\d+[A-Z]?|UNIT|SPACE|SUITE|STE|APT|PORTION|BASEMENT|BSMT|CELLAR|COMMERCIAL|RETAIL|FLOOR|FL|ROOM|RM)\b.*$/i,
			''
		)
		.replace(/#\s*[A-Za-z0-9-]+.*$/, '')
		.replace(/[^A-Za-z0-9 \-']/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	// Strip trailing directional/bay qualifiers AFTER a street suffix (e.g. "79 81 MacDougal St South",
	// "79 81 MacDougal St N", "100 8th Ave Rear") so SLA/OATH bay descriptors never spawn phantom frontages,
	// while preserving official NYC street names like "7 Avenue South" / "7th Ave South" and "Park Ave South".
	if (!/\b(?:7(?:TH)?|SEVENTH|PARK)\s+(?:AVE|AV|AVENUE)\s+(?:SOUTH|S)\b/i.test(s)) {
		s = s
			.replace(
				/\b(ST|STR|STREET|AVE|AV|AVENUE|BLVD|BOULEVARD|PL|PLACE|RD|ROAD|PKWY|LN|DR|SQ|BROADWAY|BWAY)\b\.?\s+(?:NORTH|SOUTH|EAST|WEST|N|S|E|W|REAR|FRONT|CORNER|LEFT|RIGHT|MIDDLE|CENTER|UPPER|LOWER)\b.*$/i,
				'$1'
			)
			.replace(/\s+/g, ' ')
			.trim();
	}

	// Collapse space-separated NYC house-number ranges ("54 56 GANSEVOORT ST" -> "54-56 GANSEVOORT ST",
	// "174 180 7TH AVE S" -> "174-180 7TH AVE S", "79 81 MACDOUGAL ST" -> "79-81 MACDOUGAL ST")
	// without mangling numbered streets like "10 12 AVE" or "54 56th St".
	const spaceRangeM = s.match(/^(\d{1,4})\s+(\d{1,4})(?:st|nd|rd|th)?\s+(.+)$/i);
	if (spaceRangeM) {
		const a = parseInt(spaceRangeM[1], 10);
		const b = parseInt(spaceRangeM[2], 10);
		const rest = spaceRangeM[3].trim();
		const firstRestWord = rest.split(/\s+/)[0]?.toUpperCase() || '';
		const isStreetTypeWord = /^(ST|STR|STREET|AVE|AV|AVENUE|BLVD|BOULEVARD|PL|PLACE|RD|ROAD|PKWY|LN|DR|SQ|ST\.|AVE\.)$/.test(
			firstRestWord
		);
		if (b > a && b - a <= 20 && !isStreetTypeWord) {
			s = `${a}-${b} ${rest}`;
		}
	}

	// Must begin with a house number (e.g. "262", "89A", "31HALF", or "127-129") followed by a street name
	const m = s.match(/^(\d+(?:HALF)?[A-Za-z]?(?:-\d+[A-Za-z]?)?)\s+(.+)$/i);
	if (!m) return null;
	const isHalfHouse = /^\d+HALF$/i.test(m[1]);
	const houseBaseDigits = isHalfHouse ? m[1].replace(/HALF$/i, '') : null;
	const houseNumRaw = isHalfHouse ? `${houseBaseDigits} 1/2` : m[1];
	const houseNum = isHalfHouse ? `${houseBaseDigits}.5` : houseNumRaw.toLowerCase();
	let streetRaw = m[2].trim().toUpperCase();
	if (!streetRaw || streetRaw.length < 2) return null;

	// Canonicalize common NYC street aliases & compound spacing variants
	streetRaw = streetRaw
		.replace(/\bAVE(?:NUE)?\s+OF\s+THE\s+AMER(?:ICA(?:S)?)?\b/g, '6 AVE')
		.replace(/\bFASHION\s+AVE(?:NUE)?\b/g, '7 AVE')
		.replace(/\b(?:MAC|MC)\s+DOUGAL\b/g, 'MACDOUGAL')
		.replace(/\bMCDOUGAL\b/g, 'MACDOUGAL')
		.replace(/\bLA\s+GUARDIA\b/g, 'LAGUARDIA')
		.replace(/\bDE\s+KALB\b/g, 'DEKALB')
		.replace(/\bDE\s+LANCEY\b/g, 'DELANCEY')
		.replace(/\bBLEEKER\b/g, 'BLEECKER')
		.replace(/^THE\s+BOWERY\b/g, 'BOWERY')
		.replace(/\bSAINT\b/g, 'ST')
		.replace(/\bMOUNT\b/g, 'MT')
		.replace(/\bFORT\b/g, 'FT')
		.replace(
			/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH)\b/g,
			(w) => WORD_TO_NUM[w] || w
		);

	// Collapse duplicated DOF/GeoSearch street phrases like "GREENWICH AVENUE GREENWICH AVE"
	// or "MACDOUGAL ST MACDOUGAL STREET" so they never spawn phantom duplicate frontages.
	const dedupeStreetStr = streetRaw
		.replace(/\bSTREET\b/g, 'ST')
		.replace(/\bAVENUE\b/g, 'AVE')
		.replace(/\bBOULEVARD\b/g, 'BLVD')
		.replace(/\bPLACE\b/g, 'PL')
		.replace(/\bROAD\b/g, 'RD');
	const dupHalf = dedupeStreetStr.match(/^(.{3,}?)\s+\1$/);
	if (dupHalf) {
		streetRaw = dupHalf[1].trim();
	}

	const rawTokens = streetRaw.split(/\s+/).filter(Boolean);
	if (rawTokens.length === 0) return null;

	const canonTokens: string[] = [];
	const shortTokens: string[] = [];
	const fullTokens: string[] = [];

	for (let i = 0; i < rawTokens.length; i++) {
		const tok = rawTokens[i];
		const isFirst = i === 0;
		const isLast = i === rawTokens.length - 1;

		if (isFirst && /^(W|WEST)$/.test(tok)) {
			canonTokens.push('w');
			shortTokens.push('W');
			fullTokens.push('West');
			continue;
		}
		if (isFirst && /^(E|EAST)$/.test(tok)) {
			canonTokens.push('e');
			shortTokens.push('E');
			fullTokens.push('East');
			continue;
		}
		if (isFirst && /^(N|NORTH)$/.test(tok)) {
			canonTokens.push('n');
			shortTokens.push('N');
			fullTokens.push('North');
			continue;
		}
		if (isFirst && /^(S|SOUTH)$/.test(tok)) {
			canonTokens.push('s');
			shortTokens.push('S');
			fullTokens.push('South');
			continue;
		}

		if (isLast && /^(S|SOUTH)$/.test(tok) && canonTokens.at(-1) === 'ave') {
			canonTokens.push('s');
			shortTokens.push('S');
			fullTokens.push('South');
			continue;
		}
		if (isLast && /^(ST|STR|STREET)$/.test(tok)) {
			canonTokens.push('st');
			shortTokens.push('St');
			fullTokens.push('Street');
			continue;
		}
		if (
			(isLast || (i === rawTokens.length - 2 && /^(S|SOUTH)$/.test(rawTokens[i + 1]))) &&
			/^(AVE|AV|AVENUE)$/.test(tok)
		) {
			canonTokens.push('ave');
			shortTokens.push('Ave');
			fullTokens.push('Avenue');
			continue;
		}
		if (isLast && /^(BLVD|BOULEVARD)$/.test(tok)) {
			canonTokens.push('blvd');
			shortTokens.push('Blvd');
			fullTokens.push('Boulevard');
			continue;
		}
		if (isLast && /^(PL|PLACE)$/.test(tok)) {
			canonTokens.push('pl');
			shortTokens.push('Pl');
			fullTokens.push('Place');
			continue;
		}
		if (isLast && /^(RD|ROAD)$/.test(tok)) {
			canonTokens.push('rd');
			shortTokens.push('Rd');
			fullTokens.push('Road');
			continue;
		}
		if (isLast && /^(PKWY|PARKWAY)$/.test(tok)) {
			canonTokens.push('pkwy');
			shortTokens.push('Pkwy');
			fullTokens.push('Parkway');
			continue;
		}
		if (isLast && /^(LN|LANE)$/.test(tok)) {
			canonTokens.push('ln');
			shortTokens.push('Ln');
			fullTokens.push('Lane');
			continue;
		}
		if (isLast && /^(SQ|SQUARE)$/.test(tok)) {
			canonTokens.push('sq');
			shortTokens.push('Sq');
			fullTokens.push('Square');
			continue;
		}
		if (tok === 'BDWY' || tok === 'BWAY' || tok === 'BROADWAY') {
			canonTokens.push('broadway');
			shortTokens.push('Broadway');
			fullTokens.push('Broadway');
			continue;
		}

		const numOrdMatch = tok.match(/^(\d+)(?:ST|ND|RD|TH)?$/);
		if (numOrdMatch) {
			const n = numOrdMatch[1];
			canonTokens.push(n);
			const ord = ordinal(n);
			shortTokens.push(ord);
			fullTokens.push(ord);
			continue;
		}

		canonTokens.push(tok.toLowerCase());
		const tc = titleCaseWord(tok);
		shortTokens.push(tc);
		fullTokens.push(tc);
	}

	const streetKey = canonTokens.join(' ');
	const compactStreetKey = canonTokens.join('').replace(/[^a-z0-9]/g, '');
	const key = `${houseNum} ${streetKey}`;
	const compactKey = `${houseNum}:${compactStreetKey}`;
	const displayHouse = isHalfHouse ? `${houseBaseDigits}½` : houseNumRaw.toUpperCase();
	const fullHouse = isHalfHouse ? `${houseBaseDigits} 1/2` : houseNumRaw.toUpperCase();
	const display = `${displayHouse} ${shortTokens.join(' ')}`;
	const fullDisplay = `${fullHouse} ${fullTokens.join(' ')}`;
	const slug = display
		.replace(/½/g, '-1-2')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return {
		display,
		fullDisplay,
		slug,
		key,
		streetKey,
		compactStreetKey,
		compactKey,
		houseNum,
		houseRange: isHalfHouse && houseBaseDigits
			? [parseInt(houseBaseDigits, 10), parseInt(houseBaseDigits, 10)]
			: parseHouseRange(houseNum)
	};
}

/**
 * Generates a clean `?space=` slug for a searched NYC street address (e.g. "262 West 15th Street" -> "262-w-15th-st").
 */
export function frontageSlugFromAddress(raw: string | null | undefined): string {
	return normalizeFrontageAddress(raw)?.slug ?? '';
}

/**
 * Matches a raw NYC street address to a unique BuildingFrontage on a lot.
 * Handles spelling/spacing drift ("Mac Dougal" == "MacDougal"), letter suffixes ("89A" -> "89"),
 * and house-number ranges ("87-89"):
 * - If a range address spans 2+ distinct bays on the lot, returns `null` (lot-wide / ambiguous)
 *   so we never falsely assign a shared/multi-bay record to only one doorway.
 */
export function matchAddressToFrontage(
	raw: string | null | undefined,
	frontages: BuildingFrontage[]
): BuildingFrontage | null {
	if (!raw || frontages.length === 0) return null;
	const parts = String(raw).split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i);
	const matched = new Map<string, BuildingFrontage>();

	for (const part of parts) {
		const norm = normalizeFrontageAddress(part);
		if (!norm) continue;

		// 1. Exact canonical match (handles Mac Dougal vs MacDougal, St vs Street, etc.)
		const exact = frontages.find((f) => f.compactKey === norm.compactKey);
		if (exact) {
			matched.set(exact.compactKey, exact);
			continue;
		}

		// 1b. Suffix-less or Ave/Ave-S fallback for same house number on the same tax lot
		// (e.g. "306 W 13th" -> "306 W 13th St", "117 7th Ave" -> "117 7th Ave S")
		const stripStem = (s: string) => s.replace(/(?:st|aves?|blvd|pl|rd|pkwy|ln|sq)$/, '');
		const normStem = stripStem(norm.compactStreetKey);
		const stemHits = frontages.filter(
			(f) => f.houseNum === norm.houseNum && stripStem(f.compactStreetKey) === normStem
		);
		if (stemHits.length === 1) {
			matched.set(stemHits[0].compactKey, stemHits[0]);
			continue;
		}

		// 2. Letter-suffix fallback on the same street (e.g. "89A MacDougal St" -> "89 MacDougal St")
		const baseDigits = norm.houseNum.match(/^(\d+)[a-z]$/i)?.[1];
		if (baseDigits) {
			const baseHit = frontages.find(
				(f) => f.compactStreetKey === norm.compactStreetKey && f.houseNum === baseDigits
			);
			if (baseHit) {
				matched.set(baseHit.compactKey, baseHit);
				continue;
			}
		}

		// 3. House-number range inclusion on the same street (preserving odd/even street parity)
		if (norm.houseRange) {
			const [lo, hi] = norm.houseRange;
			const sameStreet = frontages.filter(
				(f) => f.compactStreetKey === norm.compactStreetKey && f.houseRange
			);
			if (hi > lo) {
				// Input is a range (e.g. "87-89 MacDougal St"): if it covers multiple bays, treat as ambiguous (lot-wide)
				const covered = sameStreet.filter(
					(f) =>
						f.houseRange![0] % 2 === lo % 2 &&
						f.houseRange![0] >= lo &&
						f.houseRange![1] <= hi
				);
				if (covered.length === 1) {
					matched.set(covered[0].compactKey, covered[0]);
				} else if (covered.length > 1) {
					return null;
				}
			} else {
				// Input is a single number (e.g. "87 MacDougal St"): check if a single same-parity range bay covers it
				const covering = sameStreet.filter(
					(f) =>
						f.houseRange![1] > f.houseRange![0] &&
						f.houseRange![0] % 2 === lo % 2 &&
						lo >= f.houseRange![0] &&
						lo <= f.houseRange![1]
				);
				if (covering.length === 1) {
					matched.set(covering[0].compactKey, covering[0]);
				}
			}
		}
	}

	return matched.size === 1 ? [...matched.values()][0] : null;
}

/**
 * Extracts distinct ground-floor street frontages on a corner or multi-frontage building
 * from PLUTO primary address, multi-year DOF storefront filings, City Marshal records,
 * and authoritative city-registered tenant addresses (DOHMH, DCWP, Dining Out, Open Restaurants, NYS Ag, OCM).
 */
export function extractBuildingFrontages(opts: {
	primaryAddress: string | null | undefined;
	dofHistory?: BuildingDofYear[];
	closingSignal?: ClosingSignal | null;
	openingSignal?: OpeningSignal | null;
	tenants?: BuildingTenantItem[];
	permitAddresses?: Array<string | null | undefined>;
}): BuildingFrontage[] {
	const map = new Map<string, BuildingFrontage>();
	const stripSuffix = (compactStreet: string) =>
		compactStreet.replace(/(?:st|aves?|blvd|pl|rd|pkwy|ln|sq)$/, '');

	const findExistingByStem = (norm: NormalizedFrontage): BuildingFrontage | undefined => {
		const exact = map.get(norm.compactKey);
		if (exact) return exact;
		// Merge suffix-less or Ave/Ave-S variants on the same lot
		// ("306 W 13th" <-> "306 W 13th St", "117 7th Ave" <-> "117 7th Ave S")
		const stem = stripSuffix(norm.compactStreetKey);
		for (const existing of map.values()) {
			if (existing.houseNum !== norm.houseNum) continue;
			const exStem = stripSuffix(existing.compactStreetKey);
			if (exStem !== stem) continue;
			if (norm.compactStreetKey.length > existing.compactStreetKey.length) {
				// Upgrade to the more complete street suffix in-place (e.g. "w13" -> "w13st", "7ave" -> "7aves")
				map.delete(existing.compactKey);
				existing.display = norm.display;
				existing.fullDisplay = norm.fullDisplay;
				existing.slug = norm.slug;
				existing.key = norm.key;
				existing.streetKey = norm.streetKey;
				existing.compactStreetKey = norm.compactStreetKey;
				existing.compactKey = norm.compactKey;
				map.set(existing.compactKey, existing);
			}
			return existing;
		}
		return undefined;
	};

	const ensure = (norm: NormalizedFrontage, isPrimary = false): BuildingFrontage => {
		let item = findExistingByStem(norm);
		if (!item) {
			item = {
				...norm,
				isPrimary,
				dofYearsSeen: [],
				latestDofVacant: null,
				hasMarshalEviction: false,
				marshalDate: null,
				marshalDetail: null
			};
			map.set(norm.compactKey, item);
		} else if (isPrimary) {
			item.isPrimary = true;
		}
		return item;
	};

	const primaryNorm = normalizeFrontageAddress(opts.primaryAddress);
	if (primaryNorm) {
		ensure(primaryNorm, true);
	}

	// Collect all distinct storefront frontages across DOF 2019-2025 filings
	const sortedDof = [...(opts.dofHistory || [])].sort((a, b) => b.year - a.year);
	for (const yr of sortedDof) {
		for (const u of yr.units || []) {
			const norm = normalizeFrontageAddress(u.address);
			if (!norm) continue;
			const item = ensure(norm, false);
			if (!item.dofYearsSeen.includes(yr.year)) {
				item.dofYearsSeen.push(yr.year);
			}
			if (item.latestDofVacant === null) {
				item.latestDofVacant = Boolean(u.vacant);
			}
		}
	}

	// Collect Marshal eviction frontage(s) — e.g. "262 WEST 15TH STREET GROUND FLOOR"
	if (opts.closingSignal?.kind === 'evicted') {
		for (const r of opts.closingSignal.raw || []) {
			if (!r.text) continue;
			const akaParts = r.text.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i);
			for (const part of akaParts) {
				const norm = normalizeFrontageAddress(part);
				if (!norm) continue;
				const item = ensure(norm, false);
				item.hasMarshalEviction = true;
				item.marshalDate = r.date || opts.closingSignal.date || item.marshalDate;
				item.marshalDetail = opts.closingSignal.detail || item.marshalDetail;
			}
		}
	}

	// Track DOF/primary house-number ranges per street (e.g. "52-58 Gansevoort St") so verified
	// active Google Places storefronts inside the building's real street range (like Bottega Veneta
	// at 58 Gansevoort St) also get their own clean doorway frontage without admitting off-lot pins.
	const lotRangesByStreet = new Map<string, Array<[number, number]>>();
	for (const f of map.values()) {
		if (f.houseRange && f.houseRange[1] > f.houseRange[0]) {
			const arr = lotRangesByStreet.get(f.compactStreetKey) || [];
			arr.push(f.houseRange);
			lotRangesByStreet.set(f.compactStreetKey, arr);
		}
	}

	// Discover additional doorway frontages from authoritative city-registered tenants (e.g. DOHMH/DCWP)
	// AND verified active Google Places storefronts whose address falls inside this lot's DOF range.
	// Skip upper-floor suites and ranges spanning existing bays.
	for (const t of opts.tenants || []) {
		const isAuth = AUTHORITATIVE_TENANT_SOURCES.has(t.source);
		const isInRangePlace = t.source === 'GOOGLE_PLACES' && t.status === 'active';
		if (!isAuth && !isInRangePlace) continue;
		const candidateAddrs = [
			...(t.address ? [t.address] : []),
			...(t.addresses || [])
		];
		for (const rawAddr of candidateAddrs) {
			if (extractAddressFloorHint(rawAddr) === 'upper') continue;
			const norm = normalizeFrontageAddress(rawAddr);
			if (!norm) continue;
			if (map.has(norm.compactKey)) continue;
			if (isInRangePlace) {
				if (!norm.houseRange || norm.houseRange[0] !== norm.houseRange[1]) continue;
				const ranges = lotRangesByStreet.get(norm.compactStreetKey) || [];
				const inLotRange = ranges.some(
					([lo, hi]) =>
						norm.houseRange![0] % 2 === lo % 2 &&
						norm.houseRange![0] >= lo &&
						norm.houseRange![0] <= hi
				);
				if (!inLotRange) continue;
			}
			// Do not create a synthetic range frontage if individual bays inside that range already exist
			if (norm.houseRange && norm.houseRange[1] > norm.houseRange[0]) {
				const [lo, hi] = norm.houseRange;
				const overlapsExisting = [...map.values()].some(
					(f) =>
						f.compactStreetKey === norm.compactStreetKey &&
						f.houseRange &&
						f.houseRange[0] >= lo &&
						f.houseRange[1] <= hi
				);
				if (overlapsExisting) continue;
			}
			// Do not create a letter-suffix frontage ("89A") if base bay ("89") already exists
			const baseDigits = norm.houseNum.match(/^(\d+)[a-z]$/i)?.[1];
			if (
				baseDigits &&
				[...map.values()].some(
					(f) => f.compactStreetKey === norm.compactStreetKey && f.houseNum === baseDigits
				)
			) {
				continue;
			}
			ensure(norm, false);
		}
	}

	// Discover distinct active ground-floor DOB permit doorways on this same tax lot
	// (e.g. "31 1/2 Greene Street" on a "75 Grand Street" corner loft lot).
	for (const rawAddr of opts.permitAddresses || []) {
		if (!rawAddr) continue;
		const norm = normalizeFrontageAddress(rawAddr);
		if (!norm || map.has(norm.compactKey)) continue;
		// Avoid creating a redundant range when single doorways already exist
		if (norm.houseRange && norm.houseRange[1] > norm.houseRange[0]) {
			const [lo, hi] = norm.houseRange;
			const overlapsExisting = [...map.values()].some(
				(f) =>
					f.compactStreetKey === norm.compactStreetKey &&
					f.houseRange &&
					f.houseRange[0] >= lo &&
					f.houseRange[1] <= hi
			);
			if (overlapsExisting) continue;
		}
		ensure(norm, false);
	}

	// Prune redundant non-primary overlapping range frontages on the same street (e.g. "52-56 Gansevoort"
	// or "54-56 Gansevoort St" when "52-58 Gansevoort St", "52 Gansevoort St", and "54 Gansevoort St" exist)
	// unless that range carries a unique City Marshal eviction.
	const streetStem = (f: BuildingFrontage) =>
		f.compactStreetKey.replace(/(st|ave|blvd|pl|rd|pkwy|ln|sq)$/, '');

	const allRaw = [...map.values()];
	const all = allRaw.filter((cand) => {
		if (cand.isPrimary || cand.hasMarshalEviction) return true;
		if (!cand.houseRange || cand.houseRange[1] <= cand.houseRange[0]) return true;
		const [cLo, cHi] = cand.houseRange;
		const cStem = streetStem(cand);
		const subsumedOrOverlapped = allRaw.some((other) => {
			if (other.compactKey === cand.compactKey || !other.houseRange) return false;
			if (streetStem(other) !== cStem) return false;
			const [oLo, oHi] = other.houseRange;
			// Overlapped by the primary range or by specific single-doorway bays inside this range
			const withinPrimary = other.isPrimary && cLo >= oLo && cHi <= oHi;
			const containsSingleDoor = oLo === oHi && oLo >= cLo && oLo <= cHi;
			return withinPrimary || containsSingleDoor;
		});
		return !subsumedOrOverlapped;
	});

	// Keep primary first, then sort alternates by Marshal relevance / most-recent DOF year / address order
	all.sort((a, b) => {
		if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
		if (a.hasMarshalEviction !== b.hasMarshalEviction) return a.hasMarshalEviction ? -1 : 1;
		const aMax = a.dofYearsSeen[0] ?? 0;
		const bMax = b.dofYearsSeen[0] ?? 0;
		if (bMax !== aMax) return bMax - aMax;
		return a.display.localeCompare(b.display, undefined, { numeric: true });
	});

	return all;
}

/**
 * Resolves a `?space=` query parameter to a non-primary BuildingFrontage.
 * Returns `null` when absent or when it matches the building's primary address (whole-building view).
 */
export function resolveFocusedFrontage(
	frontages: BuildingFrontage[],
	spaceParam: string | null | undefined
): BuildingFrontage | null {
	const raw = String(spaceParam || '').trim();
	if (!raw) return null;
	const cleanSlug = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '');
	// Match exact slug first (handles Queens hyphenated house numbers like "82-15-roosevelt-ave" cleanly)
	const slugMatch = frontages.find((f) => f.slug === cleanSlug);
	if (slugMatch) return slugMatch.isPrimary ? null : slugMatch;

	// Preserve leading Queens hyphenated numbers (e.g. "82-15-roosevelt-ave" -> "82-15 roosevelt ave")
	const queensPreserved = raw.replace(/^(\d+-\d+)-/, '$1 ').replace(/-/g, ' ');
	const normParam =
		normalizeFrontageAddress(queensPreserved) || normalizeFrontageAddress(raw.replace(/-/g, ' '));

	const matched = frontages.find(
		(f) => normParam && (f.key === normParam.key || f.compactKey === normParam.compactKey)
	);
	if (!matched || matched.isPrimary) return null;
	return matched;
}

/**
 * Builds the canonical `Building -> Spaces[] -> Tenants[]` ledger for a tax lot.
 * Every UI surface (hero strip, directory cards, Tenants tab) and the AI Field Note prompt
 * should consume this single source of truth so lot scope and space scope never contradict.
 */
export function buildBuildingSpaceLedger(opts: {
	primaryAddress: string | null | undefined;
	dofHistory?: BuildingDofYear[];
	activeTenants?: BuildingTenantItem[];
	recentTenants?: BuildingTenantItem[];
	formerTenants?: BuildingTenantItem[];
	livePlaces?: BuildingLivePlace[];
	closingSignal?: ClosingSignal | null;
	openingSignal?: OpeningSignal | null;
	permitAddresses?: Array<string | null | undefined>;
}): BuildingSpaceLedger {
	const allTenants = [
		...(opts.activeTenants || []),
		...(opts.recentTenants || []),
		...(opts.formerTenants || [])
	];
	const frontages = extractBuildingFrontages({
		primaryAddress: opts.primaryAddress,
		dofHistory: opts.dofHistory,
		closingSignal: opts.closingSignal,
		openingSignal: opts.openingSignal,
		tenants: allTenants,
		permitAddresses: opts.permitAddresses
	});
	const primaryFrontage = frontages.find((f) => f.isPrimary) ?? null;

	const spaceMap = new Map<string, BuildingSpaceSummary>();
	for (const f of frontages) {
		// Filter DOF history specifically to units matching this doorway
		const spaceDof: BuildingDofYear[] = [];
		for (const yr of opts.dofHistory || []) {
			const matchingUnits = (yr.units || []).filter((u) => {
				const m = matchAddressToFrontage(u.address, frontages);
				return m?.compactKey === f.compactKey;
			});
			if (matchingUnits.length === 0) continue;
			const vacant = matchingUnits.filter((u) => u.vacant).length;
			const occupied = matchingUnits.length - vacant;
			spaceDof.push({
				year: yr.year,
				total: matchingUnits.length,
				vacant,
				occupied,
				units: matchingUnits
			});
		}
		spaceDof.sort((a, b) => b.year - a.year);
		const latestSpaceDof = spaceDof[0] ?? null;

		spaceMap.set(f.compactKey, {
			frontage: f,
			dofHistory: spaceDof,
			latestDofYear: latestSpaceDof?.year ?? null,
			latestDofVacant: latestSpaceDof ? latestSpaceDof.vacant > 0 : f.latestDofVacant,
			activeTenants: [],
			recentTenants: [],
			formerTenants: [],
			livePlaces: [],
			hasStorefrontSignal: false
		});
	}

	const livePlaces = opts.livePlaces || [];
	const lotWidePlaces: BuildingLivePlace[] = [];
	const placeSpaceByName = new Map<string, BuildingFrontage>();

	for (const p of livePlaces) {
		const matched = p.formattedAddress ? matchAddressToFrontage(p.formattedAddress, frontages) : null;
		if (matched) {
			spaceMap.get(matched.compactKey)?.livePlaces.push(p);
			placeSpaceByName.set(p.name.toLowerCase(), matched);
		} else {
			lotWidePlaces.push(p);
		}
	}

	const resolveTenantFrontage = (t: BuildingTenantItem): BuildingFrontage | null => {
		const addrs = [...(t.address ? [t.address] : []), ...(t.addresses || [])];
		const hits = new Map<string, BuildingFrontage>();
		for (const a of addrs) {
			const m = matchAddressToFrontage(a, frontages);
			if (m) hits.set(m.compactKey, m);
		}
		if (hits.size === 1) return [...hits.values()][0];
		if (hits.size > 1) {
			// If one hit is a specific side-street doorway and the other is the generic primary lot address,
			// prefer the specific doorway (e.g. a tenant filed once under 188 Bleecker and once under 89 MacDougal).
			const nonPrimary = [...hits.values()].filter((h) => !h.isPrimary);
			if (nonPrimary.length === 1) return nonPrimary[0];
			return null;
		}
		// Fallback: if a live Google Place matches this tenant's name and has an exact doorway address, inherit it
		for (const p of livePlaces) {
			if (!p.formattedAddress) continue;
			if (tenantNamesMatch(t.name, p.name)) {
				const m = placeSpaceByName.get(p.name.toLowerCase()) ?? matchAddressToFrontage(p.formattedAddress, frontages);
				if (m) return m;
			}
		}
		return null;
	};

	const lotWideActive: BuildingTenantItem[] = [];
	const lotWideRecent: BuildingTenantItem[] = [];
	const lotWideFormer: BuildingTenantItem[] = [];

	for (const t of opts.activeTenants || []) {
		const m = resolveTenantFrontage(t);
		if (m) spaceMap.get(m.compactKey)?.activeTenants.push(t);
		else lotWideActive.push(t);
	}
	for (const t of opts.recentTenants || []) {
		const m = resolveTenantFrontage(t);
		if (m) spaceMap.get(m.compactKey)?.recentTenants.push(t);
		else lotWideRecent.push(t);
	}
	for (const t of opts.formerTenants || []) {
		const m = resolveTenantFrontage(t);
		if (m) spaceMap.get(m.compactKey)?.formerTenants.push(t);
		else lotWideFormer.push(t);
	}

	// Reconcile Google Places pins filed under the building's primary lot address with tenants whose
	// authoritative city doorway is a specific bay on the same lot (e.g. Pastis: Google Maps lists
	// "52 Gansevoort St", while DOHMH lists "54 Gansevoort St"). Move the matching Place onto the
	// tenant's specific doorway so ?space=54-gansevoort-st gets Pastis's rating, website, and Live Photo.
	for (const sp of spaceMap.values()) {
		if (sp.frontage.isPrimary || sp.activeTenants.length === 0) continue;
		for (const t of sp.activeTenants) {
			if (sp.livePlaces.some((p) => tenantNamesMatch(t.name, p.name))) continue;
			let moved: BuildingLivePlace | null = null;
			if (primaryFrontage) {
				const primarySpace = spaceMap.get(primaryFrontage.compactKey);
				if (primarySpace) {
					const idx = primarySpace.livePlaces.findIndex((p) => tenantNamesMatch(t.name, p.name));
					if (idx !== -1) {
						moved = primarySpace.livePlaces.splice(idx, 1)[0];
					}
				}
			}
			if (!moved) {
				const lwIdx = lotWidePlaces.findIndex((p) => tenantNamesMatch(t.name, p.name));
				if (lwIdx !== -1) {
					moved = lotWidePlaces.splice(lwIdx, 1)[0];
				}
			}
			if (moved) {
				sp.livePlaces.push(moved);
			}
		}
	}

	const latestLotDofYear = (opts.dofHistory || [])[0]?.year ?? null;
	const spaces = [...spaceMap.values()].map((sp) => {
		const inLatestDof =
			latestLotDofYear != null && sp.latestDofYear === latestLotDofYear;
		const hasCurrentSignal =
			inLatestDof ||
			sp.activeTenants.length > 0 ||
			sp.livePlaces.some((p) => p.businessStatus === 'OPERATIONAL' && p.isGroundFloorRetail) ||
			sp.frontage.hasMarshalEviction;
		const hasAnySignal =
			hasCurrentSignal ||
			sp.dofHistory.length > 0 ||
			sp.recentTenants.length > 0 ||
			sp.formerTenants.length > 0;
		return {
			...sp,
			hasStorefrontSignal: hasCurrentSignal || (!sp.frontage.isPrimary && hasAnySignal)
		};
	});

	const distinctActiveBays = spaces.filter((s) => s.hasStorefrontSignal);
	const isMultiSpace = distinctActiveBays.length >= 2;

	return {
		isMultiSpace,
		primaryFrontage,
		frontages,
		spaces,
		lotWideActive,
		lotWideRecent,
		lotWideFormer,
		lotWidePlaces
	};
}

/**
 * Given a searched business name (e.g. `?tenant=Dame`), returns the unique non-primary
 * storefront space on a multi-space lot that owns that tenant, or `null` if it belongs
 * to the primary frontage / is ambiguous / single-space lot.
 */
export function findSpaceForTenant(
	ledger: BuildingSpaceLedger,
	tenantName: string | null | undefined
): BuildingSpaceSummary | null {
	const target = String(tenantName || '').trim();
	if (!target || !ledger.isMultiSpace) return null;

	const findInTier = (
		getList: (s: BuildingSpaceSummary) => BuildingTenantItem[]
	): BuildingSpaceSummary | null => {
		const hits = ledger.spaces.filter((s) =>
			getList(s).some((t) => tenantNamesMatch(t.name, target))
		);
		if (hits.length !== 1) return null;
		return hits[0].frontage.isPrimary ? null : hits[0];
	};

	return (
		findInTier((s) => s.activeTenants) ||
		findInTier((s) => s.recentTenants) ||
		findInTier((s) => s.formerTenants)
	);
}

export interface FocusedTenantScope {
	/** True when `?tenant=` focuses one business on a shared-address multi-bay storefront */
	active: boolean;
	/** Folded stable cache key for the focused tenant (e.g. "somssi") */
	key: string;
	/** Display name (preferring the matched official tenant record's casing) */
	displayName: string;
	matchedTenant: BuildingTenantItem | null;
	bucket: 'active' | 'recent' | 'former' | 'unknown';
	/** Other active ground-floor tenants sharing this same doorway / building address */
	coTenants: BuildingTenantItem[];
	/** Estimated ground-floor storefront bay count at this doorway / building */
	unitCount: number;
}

/**
 * Resolves the `?tenant=` Restaurant/Storefront Lens for same-address multi-bay lots
 * (e.g. Dante + Somssi both at 79 MacDougal St, where NYC DOF/DOHMH assign no unit IDs).
 *
 * Returns `active: false` on single-storefront lots and on multi-address lots already
 * cleanly isolated by a distinct `?space=` doorway (zero redundant briefs or extra chrome).
 */
export function resolveFocusedTenantScope(opts: {
	focusedTenant: string | null | undefined;
	ledger: BuildingSpaceLedger | null | undefined;
	focusedSpace?: BuildingSpaceSummary | null;
	latestDofTotal?: number;
}): FocusedTenantScope {
	const raw = String(opts.focusedTenant || '').trim();
	const key = foldTenantName(raw);
	const empty: FocusedTenantScope = {
		active: false,
		key: '',
		displayName: raw,
		matchedTenant: null,
		bucket: 'unknown',
		coTenants: [],
		unitCount: Math.max(0, opts.latestDofTotal ?? 0)
	};
	if (!raw || key.length < 2 || !opts.ledger) return empty;

	// If we are inside a distinct ?space= doorway, inspect only the tenants at THAT doorway;
	// otherwise inspect the whole lot's tenants (when not split across distinct street addresses).
	const scopeActive = opts.focusedSpace
		? opts.focusedSpace.activeTenants
		: [
				...opts.ledger.spaces.flatMap((s) => s.activeTenants),
				...opts.ledger.lotWideActive
			];
	const scopeRecent = opts.focusedSpace
		? opts.focusedSpace.recentTenants
		: [
				...opts.ledger.spaces.flatMap((s) => s.recentTenants),
				...opts.ledger.lotWideRecent
			];
	const scopeFormer = opts.focusedSpace
		? opts.focusedSpace.formerTenants
		: [
				...opts.ledger.spaces.flatMap((s) => s.formerTenants),
				...opts.ledger.lotWideFormer
			];

	// Deduplicate scopeActive by folded name
	const uniqueActive: BuildingTenantItem[] = [];
	for (const t of scopeActive) {
		if (!uniqueActive.some((u) => tenantNamesMatch(u.name, t.name))) {
			uniqueActive.push(t);
		}
	}

	let matchedTenant: BuildingTenantItem | null = null;
	let bucket: FocusedTenantScope['bucket'] = 'unknown';
	const actHit = uniqueActive.find((t) => tenantNamesMatch(t.name, raw));
	if (actHit) {
		matchedTenant = actHit;
		bucket = 'active';
	} else {
		const recHit = scopeRecent.find((t) => tenantNamesMatch(t.name, raw));
		if (recHit) {
			matchedTenant = recHit;
			bucket = 'recent';
		} else {
			const frmHit = scopeFormer.find((t) => tenantNamesMatch(t.name, raw));
			if (frmHit) {
				matchedTenant = frmHit;
				bucket = 'former';
			}
		}
	}

	const coTenants = uniqueActive.filter((t) => !tenantNamesMatch(t.name, raw));
	const lotWideActiveCount = new Set(
		[
			...opts.ledger.spaces.flatMap((s) => s.activeTenants),
			...opts.ledger.lotWideActive
		].map((t) => foldTenantName(t.name))
	).size;
	const doorwayDofTotal = opts.focusedSpace
		? (opts.focusedSpace.dofHistory[0]?.total ?? 0)
		: (opts.latestDofTotal ?? 0);
	const unitCount = Math.max(
		doorwayDofTotal,
		opts.latestDofTotal ?? 0,
		uniqueActive.length,
		lotWideActiveCount
	);

	// Activate the Tenant Lens when this doorway shares space with another active business
	// (e.g. Dante + Somssi both at 79 MacDougal St) OR when a multi-doorway / multi-unit building
	// explicitly focuses a matched tenant via ?tenant= (including ?space=54-gansevoort-st&tenant=Pastis).
	const hasOtherDoorways = opts.ledger.spaces.length >= 2 || opts.ledger.isMultiSpace;
	const isSharedAddressMultiBay =
		(coTenants.length >= 1 && (uniqueActive.length >= 2 || unitCount >= 2)) ||
		(hasOtherDoorways && Boolean(matchedTenant));
	if (!isSharedAddressMultiBay) {
		return {
			...empty,
			key,
			displayName: matchedTenant?.name || raw,
			matchedTenant,
			bucket,
			coTenants,
			unitCount
		};
	}

	return {
		active: true,
		key: foldTenantName(matchedTenant?.name || raw) || key,
		displayName: matchedTenant?.name || raw,
		matchedTenant,
		bucket,
		coTenants,
		unitCount
	};
}

/**
 * Canonical client+server cache key for the AI Field Note across Building, Doorway (?space=),
 * and Shared-Address Restaurant (?tenant=) lenses.
 */
export function buildBriefCacheKey(
	bbl: string,
	focusSlug?: string | null,
	focusedTenantKey?: string | null
): string {
	const cleanBbl = (bbl || '').trim();
	const cleanSpace = (focusSlug || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '');
	const cleanTenant = (focusedTenantKey || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
	if (cleanSpace && cleanTenant) return `${cleanBbl}:space:${cleanSpace}:tenant:${cleanTenant}`;
	if (cleanSpace) return `${cleanBbl}:space:${cleanSpace}`;
	if (cleanTenant) return `${cleanBbl}:tenant:${cleanTenant}`;
	return cleanBbl;
}
