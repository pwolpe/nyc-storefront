import type { BuildingDofYear, ClosingSignal, OpeningSignal } from './types';

export interface NormalizedFrontage {
	/** Compact display form, e.g. "262 W 15th St" */
	display: string;
	/** Full editorial display form, e.g. "262 West 15th Street" */
	fullDisplay: string;
	/** Clean URL query slug, e.g. "262-w-15th-st" */
	slug: string;
	/** Canonical comparison key, e.g. "262 w 15 st" */
	key: string;
	/** Canonical street-only key, e.g. "w 15 st" */
	streetKey: string;
}

export interface BuildingFrontage extends NormalizedFrontage {
	isPrimary: boolean;
	dofYearsSeen: number[];
	latestDofVacant: boolean | null;
	hasMarshalEviction: boolean;
	marshalDate: string | null;
	marshalDetail: string | null;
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
	if (/^\d+(?:st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
	return w[0].toUpperCase() + w.slice(1).toLowerCase();
}

/**
 * Normalizes a raw NYC street address (from PLUTO, DOF, City Marshal, or NYC GeoSearch)
 * into canonical keys, clean display labels, and a stable URL slug.
 */
export function normalizeFrontageAddress(raw: string | null | undefined): NormalizedFrontage | null {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return null;

	// Strip trailing borough/city/state/zip if present (e.g. from GeoSearch label)
	s = s.split(',')[0].trim();

	// Keep first clause before A/K/A if a Marshal string lists multiple addresses
	const akaFirst = s.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i)[0]?.trim();
	if (akaFirst) s = akaFirst;

	// Fix typos & missing spaces ("W15th" -> "W 15th", "ST REET" -> "STREET")
	s = s
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\bST\s+REET\b/gi, 'STREET')
		.replace(/\bAVE\s+NUE\b/gi, 'AVENUE')
		.replace(/\b([WENS])(\d+)/gi, '$1 $2')
		.replace(
			/\b(?:GROUND|GRD|STREET\s*LEVEL|1ST\s*FL|FIRST\s*FL|STORE|UNIT|SPACE|SUITE|STE|APT|PORTION|BASEMENT|CELLAR|COMMERCIAL|RETAIL|FLOOR|FL|ROOM|RM)\b.*$/i,
			''
		)
		.replace(/[^A-Za-z0-9 \-']/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	// Must begin with a house number (e.g. "262" or "127-129") followed by a street name
	const m = s.match(/^(\d+(?:-\d+)?)\s+(.+)$/);
	if (!m) return null;
	const houseNum = m[1];
	let streetRaw = m[2].trim().toUpperCase();
	if (!streetRaw || streetRaw.length < 2) return null;

	streetRaw = streetRaw
		.replace(/\bAVENUE OF THE AMERICAS\b/g, '6 AVE')
		.replace(/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH)\b/g, (w) => WORD_TO_NUM[w] || w);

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

		if (isLast && /^(ST|STR|STREET)$/.test(tok)) {
			canonTokens.push('st');
			shortTokens.push('St');
			fullTokens.push('Street');
			continue;
		}
		if (isLast && /^(AVE|AV|AVENUE)$/.test(tok)) {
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
	const key = `${houseNum} ${streetKey}`;
	const display = `${houseNum} ${shortTokens.join(' ')}`;
	const fullDisplay = `${houseNum} ${fullTokens.join(' ')}`;
	const slug = display
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return { display, fullDisplay, slug, key, streetKey };
}

/**
 * Generates a clean `?space=` slug for a searched NYC street address (e.g. "262 West 15th Street" -> "262-w-15th-st").
 */
export function frontageSlugFromAddress(raw: string | null | undefined): string {
	return normalizeFrontageAddress(raw)?.slug ?? '';
}

/**
 * Extracts distinct ground-floor street frontages on a corner or multi-frontage building
 * from PLUTO primary address, multi-year DOF storefront filings, and City Marshal / Opening records.
 */
export function extractBuildingFrontages(opts: {
	primaryAddress: string | null | undefined;
	dofHistory?: BuildingDofYear[];
	closingSignal?: ClosingSignal | null;
	openingSignal?: OpeningSignal | null;
}): BuildingFrontage[] {
	const map = new Map<string, BuildingFrontage>();

	const ensure = (norm: NormalizedFrontage, isPrimary = false): BuildingFrontage => {
		let item = map.get(norm.key);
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
			map.set(norm.key, item);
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

	// Keep primary first, then sort alternates by most-recent DOF year / Marshal relevance
	const all = [...map.values()];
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
	const normParam = normalizeFrontageAddress(raw.replace(/-/g, ' '));

	const matched = frontages.find(
		(f) => f.slug === cleanSlug || (normParam && f.key === normParam.key)
	);
	if (!matched || matched.isPrimary) return null;
	return matched;
}
