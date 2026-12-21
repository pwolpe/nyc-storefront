import type {
	BlockLot,
	ClosingSignal,
	LiveReconciliation,
	OpeningSignal,
	SegmentDetail,
	SegmentSummary
} from './types';

export interface CurrentVacancySignals {
	openingsByBbl?: Record<string, OpeningSignal>;
	closingsByBbl?: Record<string, ClosingSignal>;
	liveByBbl?: Record<string, LiveReconciliation>;
}

export type LotLiveStatus =
	| 'reopened'
	| 'evicted'
	| 'closed'
	| 'demolished'
	| 'redevelopment'
	| 'filing'
	| null;

export interface AdjustedLotResult {
	lot: BlockLot;
	changed: boolean;
	dofVacantCount: number;
	dofOccupiedCount: number;
	liveStatus: LotLiveStatus;
	openingSignal: OpeningSignal | null;
	closingSignal: ClosingSignal | null;
	liveRec: LiveReconciliation | null;
	eventYear: number | null;
}

export interface LivePeriodLabels {
	dofYear: number;
	currentYear: number;
	/** Compact range label, e.g. "'26" in 2026, "'26–'27" in early 2027 (before DOF 2026), "'27" once DOF 2026 ships */
	shortRange: string;
	/** Full range label, e.g. "2026", "2026–2027", or "2027" */
	fullRange: string;
	/** Short single-year tag for latest calendar year, e.g. "'26" or "'27" */
	latestShort: string;
}

export function getLivePeriodLabels(dofYear = 2025, nowDate: Date = new Date()): LivePeriodLabels {
	const currentYear = Math.max(dofYear + 1, nowDate.getFullYear());
	const firstLiveYear = dofYear + 1;
	const firstShort = `'${String(firstLiveYear).slice(-2)}`;
	const latestShort = `'${String(currentYear).slice(-2)}`;
	if (currentYear > firstLiveYear) {
		return {
			dofYear,
			currentYear,
			shortRange: `${firstShort}–${latestShort}`,
			fullRange: `${firstLiveYear}–${currentYear}`,
			latestShort
		};
	}
	return {
		dofYear,
		currentYear,
		shortRange: latestShort,
		fullRange: String(currentYear),
		latestShort
	};
}

export function extractSignalYear(
	rawDate: string | null | undefined,
	fallbackYear: number
): number {
	const m = String(rawDate || '').trim().match(/^(\d{4})/);
	if (m) {
		const yr = parseInt(m[1], 10);
		if (yr >= 2019 && yr <= 2100) return yr;
	}
	return fallbackYear;
}

export interface AdjustedSegmentResult {
	vacant: number;
	total: number;
	rate: number;
	dofVacant: number;
	dofTotal: number;
	dofRate: number;
	reopenedCount: number;
	closedCount: number;
	evictedCount: number;
	redevCount: number;
	filingCount: number;
	activityCount: number;
	netVacantDelta: number;
	adjusted: boolean;
	topLabel: string;
	topSources: string;
	topKind: 'reopened' | 'evicted' | 'closed' | 'redev' | 'filing' | null;
}

function cleanBbl(raw: string | null | undefined): string {
	return (raw || '').split('.')[0].trim();
}

function collectLotBbls(lot: BlockLot): string[] {
	const set = new Set<string>();
	const main = cleanBbl(lot.bbl);
	if (main) set.add(main);
	for (const sf of lot.storefronts) {
		const sb = cleanBbl(sf.bbl);
		if (sb) set.add(sb);
	}
	return [...set];
}

function liveRecToOpeningSignal(rec: LiveReconciliation): OpeningSignal | null {
	const isCommunity = rec.source === 'user_photo';
	if (rec.status === 'reopened') {
		const ratingStr =
			rec.rating && rec.reviewCount ? ` · ${rec.rating}★ (${rec.reviewCount} reviews)` : '';
		return {
			label: rec.businessName,
			detail: isCommunity
				? `Community photo · AI-verified open${rec.note ? ` — ${rec.note}` : ''}`
				: `Verified open since DOF ${rec.dofYear}${ratingStr}`,
			kind: 'reopened',
			sources: ['PLACES'],
			date: (rec.verifiedAt || '').slice(0, 10),
			raw: [],
			rating: rec.rating,
			reviewCount: rec.reviewCount
		};
	}
	if (rec.status === 'demolished' || rec.status === 'redevelopment') {
		return {
			label: rec.status === 'demolished' ? 'Demolished' : 'Redevelopment',
			detail: isCommunity
				? `Community photo · AI-verified construction${rec.note ? ` — ${rec.note}` : ''}`
				: rec.status === 'demolished'
					? `Demolished for new construction (flagged vacant in DOF ${rec.dofYear})`
					: `Slated for redevelopment (flagged vacant in DOF ${rec.dofYear})`,
			kind: rec.status,
			sources: rec.source === 'dob_permit' ? ['DOB'] : ['PLACES'],
			date: (rec.verifiedAt || '').slice(0, 10),
			raw: []
		};
	}
	return null;
}

/**
 * Returns true when an OpeningSignal represents a storefront verified as operating
 * (confirmed via Google Places, or post-DOF live NYC Health Dept. inspection / active DCWP license),
 * as opposed to a pending DOB construction permit or pending SLA application.
 */
export function isConfirmedOperatingOpening(sig: OpeningSignal | null | undefined): boolean {
	if (!sig) return false;
	if (sig.kind === 'reopened') return true;
	if (sig.kind === 'opening' && (sig.sources.includes('DOHMH') || sig.sources.includes('DCWP'))) {
		return true;
	}
	return false;
}

const ORDINAL_WORDS: Record<string, string> = {
	FIRST: '1st',
	SECOND: '2nd',
	THIRD: '3rd',
	FOURTH: '4th',
	FIFTH: '5th',
	SIXTH: '6th',
	SEVENTH: '7th',
	EIGHTH: '8th',
	NINTH: '9th',
	TENTH: '10th',
	ELEVENTH: '11th',
	TWELFTH: '12th'
};

function titleCaseMarshalChunk(s: string): string {
	return s
		.toLowerCase()
		.replace(/(^|[\s\-/&(#])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`)
		.replace(/\b(Nyc|Fl|Bs|Bsmt|St1|Gdfl)\b/gi, (m) => {
			const u = m.toUpperCase();
			if (u === 'FL') return 'Fl';
			if (u === 'BS' || u === 'BSMT') return 'Bsmt';
			if (u === 'GDFL') return 'Ground Fl';
			return u;
		});
}

/**
 * Formats raw NYC City Marshal commercial eviction address/unit text
 * (e.g. "262 WEST 15TH STREET GROUND FLOOR", "117-119 EAST 7TH  ST REET (WEST STORE)")
 * into a concise, human-readable storefront/space label.
 */
export function formatMarshalSpaceLabel(rawText: string | null | undefined): string {
	let s = String(rawText || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';

	// Fix common NYC Marshal typos & junk punctuation
	s = s
		.replace(/\(\s*[-–—./]+\s*\)/g, '')
		.replace(/\bST\s+REET\b/gi, 'STREET')
		.replace(/\bAVE\s+NUE\b/gi, 'AVENUE')
		.replace(/,\s*$/, '')
		.replace(/\s+/g, ' ')
		.trim();

	// Collapse redundant repeated A/K/A chains (keep first address + at most one distinct aka if short)
	const akaParts = s.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i).map((p) => p.trim()).filter(Boolean);
	if (akaParts.length > 1) {
		// Preserve any trailing parenthetical unit from the last part
		const lastParen = akaParts[akaParts.length - 1].match(/(\([^)]+\))\s*$/)?.[1] || '';
		const first = akaParts[0].replace(/\s*\([^)]+\)\s*$/, '').trim();
		const second = akaParts[1].replace(/\s*\([^)]+\)\s*$/, '').trim();
		const combined = first.length + second.length <= 36 ? `${first} / ${second}` : first;
		s = lastParen && !combined.includes(lastParen) ? `${combined} ${lastParen}` : combined;
	}

	// Normalize common NYC street words for compact display (preserve "West Store" / "Street Level")
	s = s
		.replace(/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH)\b/gi, (m) => ORDINAL_WORDS[m.toUpperCase()] || m)
		.replace(/\bPORTION OF GROUND FLOOR AND BASEMENT\b/gi, '(Ground Fl portion)')
		.replace(/\bPORTION OF GROUND FLOOR\b/gi, '(Ground Fl portion)')
		.replace(/\bFLOOR PLAN ANNEXED\b/gi, '')
		.replace(/\bIN CERTAIN PORTION\b/gi, 'Commercial space')
		.replace(/\bGROUND FLOOR\b(?![^()]*\))/gi, '(Ground Floor)')
		.replace(/\bSTREET LEVEL\b(?![^()]*\))/gi, '(Street Level)')
		.replace(/\bWEST\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'W')
		.replace(/\bEAST\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'E')
		.replace(/\bNORTH\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'N')
		.replace(/\bSOUTH\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'S')
		.replace(/\bSTREET\b(?!\s+LEVEL\b)/gi, 'St')
		.replace(/\bAVENUE\b/gi, 'Ave')
		.replace(/\bBOULEVARD\b/gi, 'Blvd')
		.replace(/\bPLACE\b/gi, 'Pl')
		.replace(/\bBROADWAY\b/gi, 'Broadway')
		.replace(/\(\s*\(/g, '(')
		.replace(/\)\s*\)/g, ')')
		.replace(/\s+/g, ' ')
		.trim();

	// Remove duplicate trailing "(B)" when "STORE B" is already right before it
	s = s.replace(/\b(STORE|UNIT|SPACE)\s*#?\s*([A-Z0-9-]+)\s*\(\s*\2\s*\)/gi, '$1 $2');
	// Remove awkward truncated tails like "(STORE #3, INCLUDING)" or "(COMMERCIAL SPACE AND)"
	s = s.replace(/,?\s*\b(?:INCLUDING|AND)\s*\)/gi, ')');

	s = titleCaseMarshalChunk(s)
		.replace(/\b([WENS])\.\s/g, '$1 ')
		.replace(/\s+/g, ' ')
		.trim();

	if (s.length > 44) {
		const trimmed = s.slice(0, 43).replace(/[\s,(/-]+$/, '');
		const openParens = (trimmed.match(/\(/g) || []).length;
		const closeParens = (trimmed.match(/\)/g) || []).length;
		s = openParens > closeParens ? `${trimmed})` : `${trimmed}…`;
	}
	return s;
}

/**
 * Formats a City Marshal commercial eviction label using ONLY the verified evicted
 * address/unit from the Marshal record — never guessing a tenant name from another
 * licensed business on the same tax lot.
 */
export function formatMarshalEvictionLabel(rawText: string | null | undefined): string {
	const space = formatMarshalSpaceLabel(rawText);
	if (!space) return 'Commercial eviction executed';
	return `Commercial eviction · ${space}`.slice(0, 68);
}

function normalizeFrontageKey(raw: string | null | undefined): { num: string; street: string } | null {
	let s = String(raw || '')
		.toUpperCase()
		.replace(/\bST\s+REET\b/g, 'STREET')
		.replace(/\bAVENUE OF THE AMERICAS\b/g, '6 AVE')
		.replace(/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH)\b/g, (m) => {
			const ord = ORDINAL_WORDS[m] || m;
			return ord.replace(/[A-Z]+$/i, '');
		})
		.replace(/\bWEST\b/g, 'W')
		.replace(/\bEAST\b/g, 'E')
		.replace(/\bNORTH\b/g, 'N')
		.replace(/\bSOUTH\b/g, 'S')
		.replace(/\bSTREET\b/g, 'ST')
		.replace(/\bAVENUE\b/g, 'AVE')
		.replace(/\bBOULEVARD\b/g, 'BLVD')
		.replace(/\bPLACE\b/g, 'PL')
		.replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1')
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\b(?:GROUND|GRD|STREET\s*LEVEL|1ST|FIRST|STORE|UNIT|SPACE|PORTION|BASEMENT|CELLAR|COMMERCIAL|RETAIL|FLOOR|FL)\b.*$/i, '')
		.replace(/[^A-Z0-9 -]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const m = s.match(/^(\d+(?:-\d+)?)\s+(.+)$/);
	if (!m) return null;
	return { num: m[1], street: m[2].trim() };
}

export interface PartialEvictionInfo {
	isPartial: boolean;
	evictedSpace: string | null;
	differentFrontage: boolean;
	unitSpecific: boolean;
}

const PARTIAL_UNIT_RE =
	/\b(?:STORE\s*#?\s*[A-Z0-9]+|(?:NORTH|SOUTH|EAST|WEST|NORTHERLY|SOUTHERLY|EASTERLY|WESTERLY|CORNER|MIDDLE|CENTER|LEFT|RIGHT)\s+STORE|SPACE\s*#?\s*[A-Z0-9]+|UNIT\s*#?\s*[A-Z0-9]+|PORTION\s+OF|CERTAIN\s+PORTION|RETAIL\s+STORE\s*#?\s*[A-Z0-9]+)\b/i;

/**
 * Determines whether a City Marshal commercial eviction signal on a building
 * appears to affect only one bay/unit or side-street frontage (leaving another
 * ground-floor business open — e.g. 262 W 15th St on the 100 8th Ave corner lot).
 */
export function detectPartialMarshalEviction(opts: {
	closingSignal: ClosingSignal | null | undefined;
	buildingAddress: string | null | undefined;
	latestDofTotal: number;
	maxHistoricalDofTotal?: number;
	hasDroppedUnit?: boolean;
	liveOperationalCount?: number;
	activeTenantCount?: number;
}): PartialEvictionInfo {
	const sig = opts.closingSignal;
	if (!sig || sig.kind !== 'evicted') {
		return { isPartial: false, evictedSpace: null, differentFrontage: false, unitSpecific: false };
	}

	const rawText = sig.raw?.find((r) => r.src === 'MARSHAL')?.text || sig.raw?.[0]?.text || '';
	const evictedSpace = formatMarshalSpaceLabel(rawText) || null;

	// Check whether the Marshal eviction names a distinct street frontage vs. the building's primary address
	let differentFrontage = false;
	const bldgKey = normalizeFrontageKey(opts.buildingAddress);
	if (bldgKey && rawText) {
		const parts = rawText.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i).map((p) => normalizeFrontageKey(p)).filter(Boolean) as Array<{
			num: string;
			street: string;
		}>;
		if (parts.length > 0) {
			const matchesPrimaryStreet = parts.some((p) => p.street === bldgKey.street);
			if (!matchesPrimaryStreet) {
				differentFrontage = true;
			}
		}
	}

	const unitSpecific = PARTIAL_UNIT_RE.test(rawText);
	const isMultiStorefront =
		opts.latestDofTotal >= 2 ||
		((opts.maxHistoricalDofTotal ?? 0) >= 2 &&
			(Boolean(opts.hasDroppedUnit) ||
				(opts.liveOperationalCount ?? 0) > 0 ||
				(opts.activeTenantCount ?? 0) > 0));
	const hasLiveOpenBusiness = (opts.liveOperationalCount ?? 0) > 0;

	const isPartial =
		differentFrontage ||
		isMultiStorefront ||
		hasLiveOpenBusiness ||
		(unitSpecific && (opts.activeTenantCount ?? 0) > 0);

	return {
		isPartial,
		evictedSpace,
		differentFrontage,
		unitSpecific
	};
}

/**
 * Computes our single best understanding of a building's storefront vacancy,
 * folding verified post-DOF reopenings (vacant -> occupied) and post-DOF closings /
 * City Marshal commercial evictions (occupied -> vacant) directly onto the lot.
 *
 * When `opts.asOfYear` is supplied (e.g. `2026` while scrubbing the Time Machine in 2027),
 * only post-DOF signals dated on or before `asOfYear` are applied.
 */
export function adjustLotForCurrentTruth(
	lot: BlockLot,
	signals: CurrentVacancySignals,
	opts?: { asOfYear?: number; dofYear?: number }
): AdjustedLotResult {
	const openingsByBbl = signals.openingsByBbl ?? {};
	const closingsByBbl = signals.closingsByBbl ?? {};
	const liveByBbl = signals.liveByBbl ?? {};
	const baseDofYear = opts?.dofYear ?? 2025;
	const defaultLiveYear = baseDofYear + 1;
	const asOfYear = opts?.asOfYear;

	const withinAsOf = (rawDate: string | null | undefined): { ok: boolean; year: number } => {
		const year = Math.max(defaultLiveYear, extractSignalYear(rawDate, defaultLiveYear));
		return { ok: asOfYear === undefined || year <= asOfYear, year };
	};

	const bbls = collectLotBbls(lot);
	let liveRec: LiveReconciliation | null = null;
	let openingSignal: OpeningSignal | null = null;
	let closingSignal: ClosingSignal | null = null;

	for (const b of bbls) {
		if (!liveRec && liveByBbl[b]) {
			const candidate = liveByBbl[b];
			if (withinAsOf(candidate.verifiedAt).ok) liveRec = candidate;
		}
		if (!openingSignal && openingsByBbl[b]) {
			const candidate = openingsByBbl[b];
			if (withinAsOf(candidate.date || candidate.placesCheckedAt).ok) openingSignal = candidate;
		}
		if (!closingSignal && closingsByBbl[b]) {
			const candidate = closingsByBbl[b];
			if (withinAsOf(candidate.date).ok) closingSignal = candidate;
		}
	}

	// 1. DOF-vacant building with post-DOF reopening, redevelopment, or opening filing
	if (lot.vacantCount > 0) {
		const liveAsOpening = liveRec ? liveRecToOpeningSignal(liveRec) : null;
		const effOpening = liveAsOpening ?? openingSignal;
		const evYear = effOpening
			? withinAsOf(effOpening.date || effOpening.placesCheckedAt).year
			: null;

		if (isConfirmedOperatingOpening(effOpening) && effOpening) {
			const nextVacant = Math.max(0, lot.vacantCount - 1);
			const nextOccupied = lot.occupiedCount + 1;
			const nextKind: BlockLot['kind'] = nextVacant === 0 ? 'occupied' : 'mixed';
			const normalizedOpening: OpeningSignal =
				effOpening.kind === 'reopened' ? effOpening : { ...effOpening, kind: 'reopened' };
			return {
				lot: {
					...lot,
					vacantCount: nextVacant,
					occupiedCount: nextOccupied,
					kind: nextKind
				},
				changed: true,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: 'reopened',
				openingSignal: normalizedOpening,
				closingSignal: null,
				liveRec,
				eventYear: evYear
			};
		}

		if (effOpening?.kind === 'demolished' || effOpening?.kind === 'redevelopment') {
			return {
				lot,
				changed: false,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: effOpening.kind,
				openingSignal: effOpening,
				closingSignal: null,
				liveRec,
				eventYear: evYear
			};
		}

		if (effOpening) {
			return {
				lot,
				changed: false,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: 'filing',
				openingSignal: effOpening,
				closingSignal: null,
				liveRec,
				eventYear: evYear
			};
		}
	}

	// 2. DOF-occupied building with post-DOF confirmed closure, community-verified vacancy, or City Marshal eviction
	if (lot.occupiedCount > 0) {
		const liveClosed = liveRec?.status === 'closed' || liveRec?.status === 'vacant';
		if (liveClosed || closingSignal) {
			const isCommunity = liveRec?.source === 'user_photo';
			const effClosing: ClosingSignal = closingSignal ?? {
				label:
					liveRec?.status === 'vacant'
						? liveRec.businessName || 'Vacant storefront'
						: liveRec?.businessName
							? `${liveRec.businessName} · Closed`
							: 'Confirmed closed',
				detail: isCommunity
					? `Community photo · AI-verified vacant${liveRec?.note ? ` — ${liveRec.note}` : ''}`
					: `Verified closed since DOF ${liveRec?.dofYear ?? baseDofYear}`,
				kind: 'closed',
				sources: [],
				date: (liveRec?.verifiedAt || '').slice(0, 10),
				raw: []
			};
			const evYear = withinAsOf(effClosing.date || liveRec?.verifiedAt).year;
			const nextOccupied = Math.max(0, lot.occupiedCount - 1);
			const nextVacant = lot.vacantCount + 1;
			const nextKind: BlockLot['kind'] = nextOccupied === 0 ? 'vacant' : 'mixed';
			return {
				lot: {
					...lot,
					vacantCount: nextVacant,
					occupiedCount: nextOccupied,
					kind: nextKind
				},
				changed: true,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: effClosing.kind === 'evicted' ? 'evicted' : 'closed',
				openingSignal: null,
				closingSignal: effClosing,
				liveRec,
				eventYear: evYear
			};
		}
	}

	return {
		lot,
		changed: false,
		dofVacantCount: lot.vacantCount,
		dofOccupiedCount: lot.occupiedCount,
		liveStatus: null,
		openingSignal: null,
		closingSignal: null,
		liveRec,
		eventYear: null
	};
}

/**
 * Computes the ordered post-DOF calendar-year Time Machine stops (e.g. `[2026]` or `[2026, 2027]`)
 * for a block whenever any lot has post-DOF reopenings, closings, redevelopments, or filings.
 */
export function computePostDofTimelineYears(opts: {
	dofYear: number;
	lots: BlockLot[];
	signals: CurrentVacancySignals;
	currentYear?: number;
}): number[] {
	const firstLive = opts.dofYear + 1;
	const maxAllowed = Math.max(firstLive, opts.currentYear ?? new Date().getFullYear());
	let maxFound = 0;

	for (const lot of opts.lots) {
		const adj = adjustLotForCurrentTruth(lot, opts.signals, { dofYear: opts.dofYear });
		if (adj.liveStatus !== null) {
			const yr = Math.min(maxAllowed, Math.max(firstLive, adj.eventYear ?? firstLive));
			if (yr > maxFound) maxFound = yr;
		}
	}

	if (maxFound < firstLive) return [];
	const years: number[] = [];
	for (let y = firstLive; y <= maxFound; y++) {
		years.push(y);
	}
	return years;
}

/**
 * Computes a block segment's current net vacancy count and rate by applying confirmed
 * post-DOF reopenings (-1 vacant per physical BBL) and confirmed post-DOF closings /
 * commercial evictions (+1 vacant per physical BBL).
 */
export function adjustSegmentForCurrentTruth(
	seg: SegmentSummary,
	det: SegmentDetail | undefined,
	signals: CurrentVacancySignals
): AdjustedSegmentResult {
	const openingsByBbl = signals.openingsByBbl ?? {};
	const closingsByBbl = signals.closingsByBbl ?? {};
	const liveByBbl = signals.liveByBbl ?? {};

	const seenVacantBbls = new Set<string>();
	const seenOccupiedBbls = new Set<string>();
	const seenActivityBbls = new Set<string>();

	let reopenedCount = 0;
	let closedCount = 0;
	let evictedCount = 0;
	let redevCount = 0;
	let filingCount = 0;

	let topLabel = '';
	let topSources = '';
	let topKind: AdjustedSegmentResult['topKind'] = null;

	const kindPrio: Record<NonNullable<AdjustedSegmentResult['topKind']>, number> = {
		evicted: 5,
		reopened: 4,
		closed: 3,
		redev: 2,
		filing: 1
	};

	const considerTop = (
		kind: NonNullable<AdjustedSegmentResult['topKind']>,
		label: string,
		sources: string
	) => {
		if (!topKind || kindPrio[kind] > kindPrio[topKind]) {
			topKind = kind;
			topLabel = label;
			topSources = sources;
		}
	};

	for (const sf of det?.storefronts ?? []) {
		const b = cleanBbl(sf.bbl);
		if (!b) continue;

		if (sf.vacant) {
			if (seenVacantBbls.has(b)) continue;
			const rec = liveByBbl[b];
			const sig = openingsByBbl[b];
			if (rec?.status === 'reopened' || isConfirmedOperatingOpening(sig)) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				reopenedCount++;
				considerTop(
					'reopened',
					`Reopened · ${rec?.businessName || sig?.label || 'Active business'}`,
					rec?.status === 'reopened' ? 'LIVE' : sig?.sources.join('+') || 'LIVE'
				);
			} else if (
				rec?.status === 'demolished' ||
				rec?.status === 'redevelopment' ||
				sig?.kind === 'demolished' ||
				sig?.kind === 'redevelopment'
			) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				redevCount++;
				considerTop(
					'redev',
					rec?.status === 'demolished' || sig?.kind === 'demolished'
						? 'Demolished · New construction'
						: 'Redevelopment site',
					rec?.source === 'dob_permit' || sig ? 'DOB' : 'LIVE'
				);
			} else if (sig) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				filingCount++;
				considerTop('filing', sig.label, sig.sources.join('+'));
			}
		} else {
			if (seenOccupiedBbls.has(b)) continue;
			const rec = liveByBbl[b];
			const csig = closingsByBbl[b];
			if (rec?.status === 'closed' || csig) {
				seenOccupiedBbls.add(b);
				seenActivityBbls.add(b);
				closedCount++;
				if (csig?.kind === 'evicted') {
					evictedCount++;
					considerTop(
						'evicted',
						csig.label,
						csig.sources.join('+') || 'MARSHAL'
					);
				} else {
					considerTop(
						'closed',
						csig?.label || (rec?.businessName ? `${rec.businessName} · Closed` : 'Confirmed closed'),
						csig?.sources.join('+') || 'LIVE'
					);
				}
			}
		}
	}

	const dofTotal = seg.total;
	const dofVacant = seg.vacant;
	const dofRate = seg.rate;

	const vacant = Math.max(0, Math.min(dofTotal, dofVacant - reopenedCount + closedCount));
	const rate = dofTotal > 0 ? vacant / dofTotal : 0;
	const netVacantDelta = vacant - dofVacant;

	return {
		vacant,
		total: dofTotal,
		rate,
		dofVacant,
		dofTotal,
		dofRate,
		reopenedCount,
		closedCount,
		evictedCount,
		redevCount,
		filingCount,
		activityCount: seenActivityBbls.size,
		netVacantDelta,
		adjusted: netVacantDelta !== 0,
		topLabel,
		topSources,
		topKind
	};
}
