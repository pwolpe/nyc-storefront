import { explainPermitType, formatMonthYear } from './nycGlossary.ts';
import { isRealGroundFloorPlace } from './stackingPlan.ts';
import {
	areTenantsEquivalent,
	cleanPlaceDisplayName,
	effectiveTenantStatus,
	isAwaitingInspectionDohmh,
	isPlaceVerifiedGroundFloor,
	isPlaceholderBusinessName,
	tenantNamesMatch
} from './tenantStatus.js';
export { isRealGroundFloorPlace };
import type {
	BuildingAcrisItem,
	BuildingDossier,
	BuildingLivePlace,
	BuildingStoryBeat,
	BuildingTenantItem,
	LiveReconciliation,
	ResidentialProfile,
	TenantRelocationLink,
	TenantResolutionResult
} from './types';

const BEAT_MONTH_MAP: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
	q1: 3,
	q2: 6,
	q3: 9,
	q4: 12,
	spring: 4,
	summer: 7,
	fall: 10,
	autumn: 10,
	winter: 1
};

/**
 * Strips empty `()` and stray unmatched closing `)` left behind when inline markdown
 * citations inside parentheses are removed (e.g. "Keith McNally.)" -> "Keith McNally.").
 */
export function cleanStrayClosingParens(text: string): string {
	let s = (text || '').replace(/\(\s*\)/g, '');
	let depth = 0;
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === '(') {
			depth++;
			out += ch;
		} else if (ch === ')') {
			if (depth > 0) {
				depth--;
				out += ch;
			}
			// drop unmatched ')'
		} else {
			out += ch;
		}
	}
	return out.replace(/\s+([.,;:])/g, '$1').replace(/\s+/g, ' ').trim();
}

/**
 * Computes a comparable YYYYMM numeric sort key for a story beat date label
 * (e.g. "May 2021" -> 202105, "April 1997" -> 199704, "2019–2025" -> 202512, "1903" -> 190300).
 */
export function storyBeatSortKey(yearLabel: string): number {
	const raw = (yearLabel || '').trim();
	if (!raw) return 0;
	const years = [...raw.matchAll(/\b(1[6-9]\d{2}|20\d{2})\b/g)].map((m) => parseInt(m[1], 10));
	const isLiveNow = /\b(?:present|now|current|today|ongoing|live)\b/i.test(raw);
	if (isLiveNow) {
		return years.length > 0 ? Math.max(...years) * 100 + 99 : 999999;
	}
	if (years.length === 0) return 0;
	const latestYear = Math.max(...years);

	// Check for a month/quarter/season token next to the year
	let month = 0;
	const tokens = raw.toLowerCase().match(/\b[a-z]+\d?\b/g) || [];
	for (const tok of tokens) {
		if (BEAT_MONTH_MAP[tok] != null) {
			month = BEAT_MONTH_MAP[tok];
		}
	}
	return latestYear * 100 + month;
}

/**
 * Sorts editorial Timeline Highlights strictly newest-first and cleans any stray closing parens.
 */
export function sortStoryBeatsNewestFirst(beats: BuildingStoryBeat[]): BuildingStoryBeat[] {
	return beats
		.map((b, idx) => ({
			beat: { ...b, headline: cleanStrayClosingParens(b.headline) },
			key: storyBeatSortKey(b.year),
			idx
		}))
		.sort((a, b) => {
			if (b.key !== a.key) return b.key - a.key;
			return a.idx - b.idx;
		})
		.map((x) => x.beat);
}

export type TimelineEventKind = 'live' | 'tenant' | 'permit' | 'sale' | 'dof';

export interface UnifiedTimelineEvent {
	id: string;
	date: string; // YYYY-MM-DD (or YYYY-01-01 fallback)
	dateLabel: string;
	year: number;
	kind: TimelineEventKind;
	tone: 'positive' | 'negative' | 'warning' | 'neutral' | 'accent';
	title: string;
	detail?: string;
	badge: string;
	href?: string;
	hrefLabel?: string;
}

export interface TenantEraBar {
	id: string;
	name: string;
	category: string;
	status: 'live' | 'active' | 'recent' | 'former';
	startYear: number;
	endYear: number;
	startCol: number; // 1-based CSS grid column start
	endCol: number; // 1-based CSS grid column end (exclusive)
	rangeLabel: string;
	healthGrade?: 'A' | 'B' | 'C' | 'Pending' | null;
	healthGradeDate?: string | null;
}

export interface YearMilestoneBadge {
	kind: 'sale' | 'permit' | 'live';
	label: string;
	tone: 'positive' | 'warning' | 'accent' | 'negative';
}

function moneyCompact(n: number): string {
	if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
	if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
	return `$${n.toLocaleString()}`;
}

function parseYearFromDate(d: string | null | undefined): number | null {
	if (!d) return null;
	const m = d.match(/^(\d{4})/);
	if (!m) return null;
	const y = parseInt(m[1], 10);
	return y >= 1900 && y <= 2035 ? y : null;
}

function normalizeIsoDate(d: string | null | undefined, fallbackYear = 2020): string {
	if (!d) return `${fallbackYear}-01-01`;
	const clean = d.trim();
	if (/^\d{4}-\d{2}-\d{2}/.test(clean)) return clean.slice(0, 10);
	if (/^\d{4}-\d{2}$/.test(clean)) return `${clean}-01`;
	if (/^\d{4}$/.test(clean)) return `${clean}-06-15`;
	return `${fallbackYear}-01-01`;
}

function formatEventDate(iso: string, isYearOnly = false): string {
	if (isYearOnly) return iso.slice(0, 4);
	return formatMonthYear(iso) || iso.slice(0, 4);
}

function normTenantKey(name: string): string {
	return (name || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

/**
 * Build Named Tenant Era items (former → active/live) for the occupancy timeline card.
 * Keeps recent former tenants (up to 4 years prior to the DOF chart window) alongside active/live storefronts.
 */
export function buildTenantEras(
	dossier: BuildingDossier,
	livePlaces: BuildingLivePlace[],
	liveReconciliation: LiveReconciliation | null,
	chartYears: number[],
	extraFormerTenants: Array<{
		name: string;
		category: string;
		firstDate: string | null;
		lastDate: string | null;
	}> = [],
	resolution: TenantResolutionResult | null = null
): TenantEraBar[] {
	if (chartYears.length === 0) return [];
	const minYr = chartYears[0];
	const maxYr = chartYears[chartYears.length - 1];
	const historicalFloor = 1980; // surface multi-decade former storefronts (SLA Archive 1981+, Sidewalk Café, Web, OATH)
	const seenNames: string[] = [];
	const bars: TenantEraBar[] = [];

	const addBar = (
		name: string,
		category: string,
		status: TenantEraBar['status'],
		rawStart: number,
		rawEnd: number,
		rangeLabel: string,
		healthGrade: TenantEraBar['healthGrade'] = null,
		healthGradeDate: string | null = null
	) => {
		const cleanName = cleanPlaceDisplayName(name) || name;
		const norm = normTenantKey(cleanName);
		if (!norm || isPlaceholderBusinessName(cleanName)) return;
		const isDup = seenNames.some((existing) => areTenantsEquivalent(existing, cleanName, resolution));
		if (isDup) return;
		if (rawEnd < historicalFloor) return; // too far in the past
		const clampedStart = Math.max(minYr, Math.min(maxYr, rawStart));
		const clampedEnd = Math.max(clampedStart, Math.min(maxYr, rawEnd));
		seenNames.push(cleanName);
		const startCol = Math.max(1, chartYears.indexOf(clampedStart) + 1);
		const endCol = Math.max(startCol + 1, chartYears.indexOf(clampedEnd) + 2);
		bars.push({
			id: `${norm}:${rawStart}-${rawEnd}`,
			name: cleanName,
			category,
			status,
			startYear: rawStart,
			endYear: rawEnd,
			startCol,
			endCol,
			rangeLabel,
			...(healthGrade ? { healthGrade, healthGradeDate } : {})
		});
	};

	const findDossierTenantMatch = (bizName: string) => {
		const matches = dossier.tenants.filter((t) => areTenantsEquivalent(t.name, bizName, resolution));
		if (matches.length === 0) return undefined;
		// Combine earliest start year & latest health grade across all matching city records for this business
		let earliestFirst: string | null = null;
		let latestLast: string | null = null;
		let bestGrade: BuildingTenantItem['healthGrade'] = null;
		let bestGradeDate: string | null = null;
		for (const m of matches) {
			if (m.firstDate && (!earliestFirst || m.firstDate < earliestFirst)) earliestFirst = m.firstDate;
			if (m.lastDate && (!latestLast || m.lastDate > latestLast)) latestLast = m.lastDate;
			if (m.healthGrade && (!bestGrade || (m.healthGradeDate || '') > (bestGradeDate || ''))) {
				bestGrade = m.healthGrade;
				bestGradeDate = m.healthGradeDate ?? null;
			}
		}
		return {
			...matches[0],
			firstDate: earliestFirst ?? matches[0].firstDate,
			lastDate: latestLast ?? matches[0].lastDate,
			healthGrade: bestGrade,
			healthGradeDate: bestGradeDate
		};
	};

	// 1. Live verified reopening or operational ground-floor Google Places first
	const liveOpPlaces = livePlaces.filter((p) =>
		isPlaceVerifiedGroundFloor(p, resolution, isRealGroundFloorPlace)
	);
	if (
		liveReconciliation?.status === 'reopened' &&
		liveReconciliation.businessName &&
		!isPlaceholderBusinessName(liveReconciliation.businessName)
	) {
		const recName = cleanPlaceDisplayName(liveReconciliation.businessName);
		const match = findDossierTenantMatch(recName);
		const recYr =
			(match ? parseYearFromDate(match.firstDate || match.lastDate) : null) ||
			parseYearFromDate(liveReconciliation.verifiedAt) ||
			maxYr;
		addBar(
			recName,
			'Verified live opening',
			'live',
			recYr,
			maxYr,
			recYr < maxYr ? `${recYr}–present` : `Open ${maxYr}`,
			match?.healthGrade ?? null,
			match?.healthGradeDate ?? null
		);
	}
	for (const p of liveOpPlaces.slice(0, 5)) {
		const placeName = cleanPlaceDisplayName(p.name);
		// Check if this place also exists in dossier.tenants so we get its full start year & DOHMH grade!
		const match = findDossierTenantMatch(placeName);
		const startYr = match ? parseYearFromDate(match.firstDate || match.lastDate) || maxYr : maxYr;
		addBar(
			placeName,
			p.primaryType || 'Live business',
			'live',
			startYr,
			maxYr,
			startYr < maxYr ? `${startYr}–present` : `Live ${maxYr}`,
			match?.healthGrade ?? null,
			match?.healthGradeDate ?? null
		);
	}

	// 2. City-registered tenants: prioritize active storefronts (including newly permitted / awaiting-inspection DOHMH),
	//    then hospitality archives (SLA/Sidewalk Café/Open Restaurants), then OATH
	const tenantPriority = (t: BuildingDossier['tenants'][number]) => {
		if (effectiveTenantStatus(t) === 'active') return 0;
		if (t.source === 'SLA_ARCHIVE' || t.source === 'SIDEWALK_CAFE' || t.source === 'OPEN_RESTAURANTS') return 1;
		if (t.source === 'DOHMH' || t.source === 'DCWP') return 2;
		return 3;
	};
	const orderedTenants = [...dossier.tenants].sort((a, b) => tenantPriority(a) - tenantPriority(b));

	for (const t of orderedTenants) {
		const effStatus = effectiveTenantStatus(t);
		const awaiting = isAwaitingInspectionDohmh(t);
		const y1 = parseYearFromDate(t.firstDate) || parseYearFromDate(t.lastDate) || (awaiting ? maxYr : null);
		const y2 = parseYearFromDate(t.lastDate) || y1;
		if (!y1 || !y2) continue;
		const start = Math.min(y1, y2);
		const end = effStatus === 'active' ? Math.max(y2, maxYr) : Math.max(y1, y2);
		const rangeLabel = awaiting
			? 'New · awaiting grade'
			: effStatus === 'active'
				? start < maxYr
					? `${start}–present`
					: `Active ${maxYr}`
				: start === end
					? `${start}`
					: `${start}–${end}`;
		addBar(
			t.name,
			t.category,
			effStatus,
			start,
			end,
			rangeLabel,
			t.healthGrade ?? null,
			t.healthGradeDate ?? null
		);
		if (bars.length >= 14) break;
	}

	// 3. Verified web-grounded former tenants (fills pre-2012 or non-liquor gaps)
	for (const wt of extraFormerTenants) {
		const y1 = parseYearFromDate(wt.firstDate) || parseYearFromDate(wt.lastDate);
		const y2 = parseYearFromDate(wt.lastDate) || y1;
		if (!y1 || !y2) continue;
		const start = Math.min(y1, y2);
		const end = Math.max(y1, y2);
		const rangeLabel = start === end ? `${start}` : `${start}–${end}`;
		addBar(wt.name, wt.category || 'Former Storefront', 'former', start, end, rangeLabel);
		if (bars.length >= 14) break;
	}

	// Always preserve ALL current/active storefronts (up to 6) plus the most notable former tenants (up to 4)
	const isCurrent = (s: TenantEraBar['status']) => s === 'live' || s === 'active';
	const currentBars = bars
		.filter((b) => isCurrent(b.status))
		.sort((a, b) => a.startYear - b.startYear || a.name.localeCompare(b.name))
		.slice(0, 6);
	const formerBars = bars
		.filter((b) => b.status === 'former')
		.slice(0, Math.max(2, 9 - currentBars.length))
		.sort((a, b) => a.startYear - b.startYear || a.endYear - b.endYear);

	return [...formerBars, ...currentBars];
}

export interface RoomLineageStep {
	name: string;
	years: string | null;
	current: boolean;
	/**
	 * Distinguishes a verified founding/opening span ('verified') or newly permitted opening ('new')
	 * from a truncated rolling NYC observation window like DOHMH/Open Restaurants 2020+ ('observed').
	 */
	datePrecision?: 'verified' | 'observed' | 'new';
	bayNote?: string | null;
	replacedBy?: string | null;
	source?: BuildingTenantItem['source'];
	relocatedTo?: TenantRelocationLink | null;
}

export interface RoomLineage {
	scope: 'exact_space' | 'focused_tenant' | 'building_shared';
	/** Newest-first chain (current first, then reverse-chronological predecessors) */
	steps: RoomLineageStep[];
	/** Chronological left-to-right chain (oldest predecessor -> current storefront) for timeline rails */
	chronologicalSteps: RoomLineageStep[];
	/** Earliest observed year across the chain (e.g. 2019), for quiet "4 concepts since 2019" captions */
	earliestYear: number | null;
}

const LINEAGE_FORMER_SOURCES = new Set<BuildingTenantItem['source']>([
	'WEB_ARCHIVE',
	'DOHMH_ARCHIVE',
	'SLA_ARCHIVE',
	'SIDEWALK_CAFE',
	'OPEN_RESTAURANTS'
]);

const OATH_NON_STOREFRONT_ENTITY_RE =
	/\b(?:l\.?l\.?c\.?|realty|properties|property|management|mgmt|holdings?|ventures?|associates|partners|development|dev|construction|contracting|builders?|architects?|engineering|condo(?:minium)?|co-?op|trust|estate|owners?\s+corp|housing|authority|department|city\s+of\s+new\s+york|transit|mta|con\s+edison|corp\.?|inc\.?)\b/i;

const OATH_STOREFRONT_CATEGORY_RE =
	/\b(?:restaurant|pizza|pizzeria|bakery|cake|patisserie|pastry|bar|cafe|café|coffee|deli|bodega|food|diner|bistro|grill|pub|tavern|grocery|market|pharmacy|salon|barber|spa|cleaners|laundry|laundromat|flower|florist|book|clothing|boutique|apparel|shoe|jewelry|hardware|optical|wine|liquor|pet|shop|store|retail|gallery|studio|gym|fitness|theater|cinema)\b/i;

/**
 * Determines whether a former tenant record is a real, named ground-floor business
 * eligible to appear in "WHAT USED TO BE HERE" room lineage.
 * Allows named OATH retail/bakery/café/restaurant respondents (e.g. "Lulu Cake Boutique"
 * at 112 8th Ave) while keeping landlord LLCs, contractors, and placeholder labels out.
 */
export function isEligibleLineageFormer(t: BuildingTenantItem, isExactSpace = false): boolean {
	const name = (t.name || '').trim();
	if (name.length < 2 || isPlaceholderBusinessName(name)) return false;
	if (LINEAGE_FORMER_SOURCES.has(t.source)) return true;
	if (t.source === 'OATH') {
		if (/^\d+\s+/.test(name)) return false;
		if (OATH_NON_STOREFRONT_ENTITY_RE.test(name)) return false;
		const cat = (t.category || '').trim();
		if (OATH_STOREFRONT_CATEGORY_RE.test(cat) || OATH_STOREFRONT_CATEGORY_RE.test(name)) {
			return true;
		}
		if (isExactSpace && Boolean(t.address) && cat && !/^(?:other|municipal|unknown|commercial)$/i.test(cat)) {
			return true;
		}
	}
	return false;
}

function formatCompactSpan(
	firstDate: string | null | undefined,
	lastDate: string | null | undefined,
	isCurrent: boolean
): string | null {
	const y1 = parseYearFromDate(firstDate);
	const y2 = parseYearFromDate(lastDate);
	if (isCurrent) {
		const start = y1 || y2;
		return start ? `${start}–` : null;
	}
	const start = y1 && y2 ? Math.min(y1, y2) : y1 || y2;
	const end = y1 && y2 ? Math.max(y1, y2) : y2 || y1;
	if (!start) return null;
	if (!end || start === end) return String(start);
	const sameCentury = Math.floor(start / 100) === Math.floor(end / 100);
	return sameCentury ? `${start}–${String(end).slice(2)}` : `${start}–${end}`;
}

const ROLLING_OBSERVATION_SOURCES = new Set<BuildingTenantItem['source']>([
	'DOHMH',
	'OPEN_RESTAURANTS',
	'DINING_OUT',
	'DCWP',
	'OATH',
	'GOOGLE_PLACES'
]);

const OPENING_VERB_RE =
	/\b(?:open(?:ed|s|ing)?|debut(?:ed|s)?|founded|established|launched|operating\s+since|in\s+business\s+since|serving\s+.*?\bsince|since)\b/i;

const BUILDING_HISTORY_VERB_RE =
	/\b(?:built|constructed|completed|erected|designed|acquired|purchased|bought|sold|landmark(?:ed)?|designated|rezoned)\b/i;

/**
 * Extracts a verified opening/founding year for an active tenant from editorial Timeline Highlights
 * and/or the Field Note summary (e.g. "1997-04-21 | Balthazar opens at 80 Spring Street" or
 * "Opened by restaurateur Keith McNally in April 1997"), while rejecting building-construction years.
 */
export function extractTenantOpeningYear(
	tenantName: string | null | undefined,
	storyBeats?: BuildingStoryBeat[] | null,
	fieldNoteSummary?: string | null
): number | null {
	const name = (tenantName || '').trim();
	const curYear = new Date().getFullYear();
	const nameNorm = normTenantKey(name);
	const significantTokens = name
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length >= 4 && !['the', 'and', 'new', 'york', 'nyc', 'bar', 'cafe', 'restaurant', 'grill', 'pizza', 'pizzeria', 'bakery', 'shop', 'store'].includes(w));

	const mentionsTenant = (text: string): boolean => {
		if (!nameNorm) return false;
		const textNorm = normTenantKey(text);
		if (textNorm.includes(nameNorm)) return true;
		if (significantTokens.length > 0) {
			const low = text.toLowerCase();
			return significantTokens.some((tok) => low.includes(tok));
		}
		return false;
	};

	const candidates: number[] = [];

	// 1. Check Timeline Highlights (structured year + headline)
	for (const beat of storyBeats || []) {
		const hl = (beat.headline || '').trim();
		if (!hl) continue;
		if (BUILDING_HISTORY_VERB_RE.test(hl) && !OPENING_VERB_RE.test(hl)) continue;
		if (!OPENING_VERB_RE.test(hl)) continue;
		// Require tenant mention (or if headline is clearly about the restaurant opening without naming another tenant)
		if (name && !mentionsTenant(hl)) continue;
		const yrs = [...`${beat.year} ${hl}`.matchAll(/\b(18\d{2}|19\d{2}|20\d{2})\b/g)]
			.map((m) => parseInt(m[1], 10))
			.filter((y) => y >= 1850 && y <= curYear);
		if (yrs.length > 0) {
			candidates.push(Math.min(...yrs));
		}
	}

	// 2. Check Field Note sentences for explicit opening/founding years
	if (fieldNoteSummary) {
		const sentences = fieldNoteSummary.split(/(?<=[.!?])\s+/);
		for (const sent of sentences) {
			if (!sent || (BUILDING_HISTORY_VERB_RE.test(sent) && !OPENING_VERB_RE.test(sent))) continue;
			if (!OPENING_VERB_RE.test(sent)) continue;
			// Match explicit patterns like "opened ... in April 1997", "operating since 1915", "since 1997"
			const patterns = [
				/\b(?:opened|debuted|founded|established|launched)\b[^.]{0,65}?\b(?:in\s+)?(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+)?(18\d{2}|19\d{2}|20\d{2})\b/gi,
				/\b(?:operating|open|serving|at\s+this\s+(?:address|location|space)|here)\s+since\s+(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+)?(18\d{2}|19\d{2}|20\d{2})\b/gi
			];
			// Avoid misattributing a predecessor's or building's date: only accept sentences that either
			// mention the tenant or use pronouns/generic terms ("The restaurant", "The bakery", "Opened by...")
			// without saying "previously housed" / "formerly" / "before".
			if (/\b(?:previously\s+housed|formerly\s+occupied|prior\s+tenant|operated\s+.*\s+until)\b/i.test(sent)) {
				continue;
			}
			const hasTenantOrSubject =
				!name ||
				mentionsTenant(sent) ||
				/^(?:opened|founded|established|debuted|launched|the\s+(?:restaurant|brasserie|bakery|cafe|bar|pizzeria|shop|store|boutique|deli|diner|establishment))\b/i.test(
					sent.trim()
				);
			if (!hasTenantOrSubject) continue;
			for (const re of patterns) {
				let m: RegExpExecArray | null;
				while ((m = re.exec(sent)) !== null) {
					const y = parseInt(m[1], 10);
					if (y >= 1850 && y <= curYear) {
						candidates.push(y);
					}
				}
			}
		}
	}

	if (candidates.length === 0) return null;
	return Math.min(...candidates);
}

/**
 * Builds a concise, chronological newest-first "Room Lineage" chain
 * (e.g., `Somssi (2026–) ← Acru (2024–26) ← Mermaid Mexicana (2022–24) ← Mermaid Oyster Bar (2019–21)`)
 * strictly respecting doorway (?space=) and shared-address (?tenant=) scopes so neighboring bays
 * (like Dante / Caffe Dante) never leak into another restaurant's lineage.
 *
 * Enforces dataset-truncation honesty: rolling observation feeds (DOHMH ~2020+, Open Restaurants 2020+)
 * are never treated as founding dates unless anchored by an authoritative opening year or an immediately
 * preceding closed tenant.
 */
export function buildRoomLineage(opts: {
	activeTenants: BuildingTenantItem[];
	formerTenants: BuildingTenantItem[];
	focusedTenantName?: string | null;
	coTenants?: BuildingTenantItem[];
	isExactSpace?: boolean;
	maxFormer?: number;
	storyBeats?: BuildingStoryBeat[] | null;
	fieldNoteSummary?: string | null;
}): RoomLineage | null {
	const maxFormer = opts.maxFormer ?? 4;
	const focusedName = (opts.focusedTenantName || '').trim();
	const coTenants = opts.coTenants || [];
	const currentTenants = focusedName
		? opts.activeTenants.filter((t) => tenantNamesMatch(t.name, focusedName))
		: opts.activeTenants.slice(0, 1);

	// Deduplicate former storefront tenants & merge overlapping year spans (e.g. SLA 2019-21 + Open Rest 2022)
	const mergedFormer: BuildingTenantItem[] = [];
	for (const t of opts.formerTenants) {
		if (!isEligibleLineageFormer(t, Boolean(opts.isExactSpace))) continue;
		if (!t.name || t.name.length < 2) continue;
		// Skip former entries that are just earlier records or OATH spelling variants of a currently active tenant or co-tenant
		// (e.g. "Caffe Dante" vs "Dante", or OATH "Balthazar-Baker" vs active "Balthazar" / "Balthazar Bakery")
		const normFormer = normTenantKey(t.name);
		const isActiveVariant = (activeName: string) => {
			if (tenantNamesMatch(activeName, t.name)) return true;
			const normActive = normTenantKey(activeName);
			return (
				normActive.length >= 6 &&
				normFormer.length >= 6 &&
				(normFormer.startsWith(normActive) || normActive.startsWith(normFormer))
			);
		};
		if (opts.activeTenants.some((a) => isActiveVariant(a.name))) continue;
		if (coTenants.some((c) => isActiveVariant(c.name))) continue;
		// If focused on a specific restaurant on a shared-address lot, skip predecessors explicitly tagged for a co-tenant
		if (
			focusedName &&
			t.replacedBy &&
			!tenantNamesMatch(t.replacedBy, focusedName) &&
			coTenants.some((c) => tenantNamesMatch(c.name, t.replacedBy!))
		) {
			continue;
		}
		const existing = mergedFormer.find((m) => tenantNamesMatch(m.name, t.name));
		if (existing) {
			const mergedFirst =
				existing.firstDate && t.firstDate
					? existing.firstDate < t.firstDate
						? existing.firstDate
						: t.firstDate
					: t.firstDate || existing.firstDate;
			const mergedLast =
				existing.lastDate && t.lastDate
					? existing.lastDate > t.lastDate
						? existing.lastDate
						: t.lastDate
					: t.lastDate || existing.lastDate;
			existing.firstDate = mergedFirst;
			existing.lastDate = mergedLast;
			if (!existing.bayNote && t.bayNote) existing.bayNote = t.bayNote;
			if (!existing.replacedBy && t.replacedBy) existing.replacedBy = t.replacedBy;
			if (!existing.relocatedTo && t.relocatedTo) existing.relocatedTo = t.relocatedTo;
		} else {
			mergedFormer.push({ ...t });
		}
	}

	if (mergedFormer.length === 0) return null;
	if (currentTenants.length === 0 && mergedFormer.length < 2) return null;

	// Sort former tenants: direct verified predecessor of focusedTenant first, then newest-first by lastDate
	mergedFormer.sort((a, b) => {
		const aDirect = focusedName && a.replacedBy && tenantNamesMatch(a.replacedBy, focusedName) ? 1 : 0;
		const bDirect = focusedName && b.replacedBy && tenantNamesMatch(b.replacedBy, focusedName) ? 1 : 0;
		if (aDirect !== bDirect) return bDirect - aDirect;
		const aEnd = parseYearFromDate(a.lastDate || a.firstDate) || 0;
		const bEnd = parseYearFromDate(b.lastDate || b.firstDate) || 0;
		if (bEnd !== aEnd) return bEnd - aEnd;
		return (parseYearFromDate(b.firstDate) || 0) - (parseYearFromDate(a.firstDate) || 0);
	});

	const steps: RoomLineageStep[] = [];
	let verifiedCurrentStartYear: number | null = null;
	const latestFormerEndYear =
		mergedFormer.length > 0
			? Math.max(
					...mergedFormer.map((f) => parseYearFromDate(f.lastDate || f.firstDate) || 0)
				) || null
			: null;

	if (currentTenants.length > 0) {
		const cur = currentTenants[0];
		const extractedOpeningYr = extractTenantOpeningYear(
			cur.name,
			opts.storyBeats,
			opts.fieldNoteSummary
		);
		const curFirstYr = parseYearFromDate(cur.firstDate) || parseYearFromDate(cur.lastDate);
		const isRollingSource = ROLLING_OBSERVATION_SOURCES.has(cur.source);
		const predecessorJustClosed = Boolean(
			curFirstYr &&
				latestFormerEndYear &&
				latestFormerEndYear >= curFirstYr - 2 &&
				latestFormerEndYear <= curFirstYr
		);

		let years: string | null = null;
		let datePrecision: RoomLineageStep['datePrecision'] = 'observed';

		if (extractedOpeningYr !== null && (!curFirstYr || extractedOpeningYr <= curFirstYr)) {
			verifiedCurrentStartYear = extractedOpeningYr;
			years = `${extractedOpeningYr}–`;
			datePrecision = 'verified';
		} else if (cur.awaitingInspection) {
			if (curFirstYr) {
				verifiedCurrentStartYear = curFirstYr;
				years = `${curFirstYr}–`;
				datePrecision = 'verified';
			} else {
				years = 'New';
				datePrecision = 'new';
			}
		} else if (curFirstYr && (!isRollingSource || curFirstYr < 2019 || predecessorJustClosed)) {
			verifiedCurrentStartYear = curFirstYr;
			years = `${curFirstYr}–`;
			datePrecision = 'verified';
		} else {
			// Truncated rolling window (e.g. DOHMH / Open Restaurants 2020+) with no verified founding year:
			// show "Active" rather than inventing a fake founding year like "2020–now (6 yrs)".
			years = null;
			datePrecision = 'observed';
		}

		steps.push({
			name: cur.name,
			years,
			current: true,
			datePrecision,
			bayNote: cur.bayNote ?? null,
			source: cur.source
		});
	} else if (focusedName) {
		const extractedOpeningYr = extractTenantOpeningYear(
			focusedName,
			opts.storyBeats,
			opts.fieldNoteSummary
		);
		if (extractedOpeningYr !== null) verifiedCurrentStartYear = extractedOpeningYr;
		steps.push({
			name: focusedName,
			years: extractedOpeningYr !== null ? `${extractedOpeningYr}–` : null,
			current: true,
			datePrecision: extractedOpeningYr !== null ? 'verified' : 'observed'
		});
	}

	for (const f of mergedFormer.slice(0, maxFormer)) {
		steps.push({
			name: f.name,
			years: formatCompactSpan(f.firstDate, f.lastDate, false),
			current: false,
			datePrecision: 'verified',
			bayNote: f.bayNote ?? null,
			replacedBy: f.replacedBy ?? null,
			source: f.source,
			relocatedTo: f.relocatedTo ?? null
		});
	}

	if (steps.length < 2) return null;

	const scope: RoomLineage['scope'] = focusedName
		? 'focused_tenant'
		: opts.isExactSpace
			? 'exact_space'
			: 'building_shared';

	const allYears = [
		...(verifiedCurrentStartYear !== null ? [verifiedCurrentStartYear] : []),
		...mergedFormer.slice(0, maxFormer).flatMap((t) => [parseYearFromDate(t.firstDate), parseYearFromDate(t.lastDate)])
	].filter((y): y is number => y !== null);
	const earliestYear = allYears.length > 0 ? Math.min(...allYears) : null;
	const chronologicalSteps = [...steps].reverse();

	return { scope, steps, chronologicalSteps, earliestYear };
}

/**
 * Build per-year compact event markers (Sale, Permit, Reopened/Demo) for the 2019–2026 visual chart.
 */
export function buildYearEventsMap(
	dossier: BuildingDossier,
	acrisItems: BuildingAcrisItem[],
	liveReconciliation: LiveReconciliation | null,
	chartYears: number[]
): Record<number, YearMilestoneBadge[]> {
	const out: Record<number, YearMilestoneBadge[]> = {};
	const yearSet = new Set(chartYears);
	const push = (yr: number, badge: YearMilestoneBadge) => {
		if (!yearSet.has(yr)) return;
		const list = out[yr] || [];
		if (list.some((b) => b.kind === badge.kind)) return; // at most 1 marker per kind per year
		list.push(badge);
		out[yr] = list;
	};

	if (liveReconciliation) {
		const yr = parseYearFromDate(liveReconciliation.verifiedAt) || chartYears[chartYears.length - 1];
		if (yr) {
			if (liveReconciliation.status === 'reopened') {
				push(yr, { kind: 'live', label: 'Reopened', tone: 'positive' });
			} else if (liveReconciliation.status === 'demolished') {
				push(yr, { kind: 'live', label: 'Demolished', tone: 'warning' });
			} else if (liveReconciliation.status === 'redevelopment') {
				push(yr, { kind: 'live', label: 'Redev.', tone: 'warning' });
			} else if (liveReconciliation.status === 'closed') {
				push(yr, { kind: 'live', label: 'Closed', tone: 'negative' });
			}
		}
	}

	for (const doc of acrisItems) {
		const yr = parseYearFromDate(doc.date);
		if (!yr) continue;
		if (doc.kind === 'sale' && doc.amount && doc.amount >= 50000) {
			push(yr, { kind: 'sale', label: `Sold ${moneyCompact(doc.amount)}`, tone: 'accent' });
		}
	}

	for (const pm of dossier.permits) {
		const yr = parseYearFromDate(pm.date);
		if (!yr) continue;
		const jt = (pm.jobType || '').toUpperCase();
		if (jt === 'DM' || jt === 'NB' || jt === 'A1' || jt === 'ALT-CO' || jt === 'A2' || jt === 'ALT') {
			push(yr, {
				kind: 'permit',
				label: jt === 'DM' ? 'Demo permit' : jt === 'NB' ? 'New bldg' : 'Renovation',
				tone: jt === 'DM' ? 'warning' : 'accent'
			});
		}
	}

	return out;
}

/**
 * Build the Unified Building Timeline merging Live 2026 signals, ACRIS sales/mortgages,
 * DOF unit/building sales, DOB permits, Named Tenants, and meaningful DOF occupancy transitions.
 */
export function buildUnifiedTimeline(params: {
	dossier: BuildingDossier;
	acrisItems: BuildingAcrisItem[];
	livePlaces: BuildingLivePlace[];
	liveReconciliation: LiveReconciliation | null;
	openingSignal: {
		kind: string;
		label: string;
		date?: string | null;
		source?: string;
	} | null;
	residential: ResidentialProfile | null;
}): UnifiedTimelineEvent[] {
	const { dossier, acrisItems, livePlaces, liveReconciliation, openingSignal, residential } = params;
	const events: UnifiedTimelineEvent[] = [];

	// 1. Live Post-DOF Reconciliation / Opening Signal
	if (liveReconciliation) {
		const iso = normalizeIsoDate(liveReconciliation.verifiedAt, 2026);
		const yr = parseYearFromDate(iso) || 2026;
		const cleanRecBiz =
			liveReconciliation.businessName && !isPlaceholderBusinessName(liveReconciliation.businessName)
				? cleanPlaceDisplayName(liveReconciliation.businessName)
				: '';
		const statusTitle =
			liveReconciliation.status === 'reopened'
				? cleanRecBiz
					? `${cleanRecBiz} verified open`
					: 'Storefront verified reopened'
				: liveReconciliation.status === 'demolished'
					? 'Site demolished / cleared for redevelopment'
					: liveReconciliation.status === 'redevelopment'
						? 'Major redevelopment / site overhaul underway'
						: 'Storefront confirmed closed';
		events.push({
			id: `live-rec-${iso}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'live',
			tone:
				liveReconciliation.status === 'reopened'
					? 'positive'
					: liveReconciliation.status === 'closed'
						? 'negative'
						: 'warning',
			title: statusTitle,
			detail:
				liveReconciliation.rating && liveReconciliation.reviewCount
					? `Google Places: ${liveReconciliation.rating.toFixed(1)}★ (${liveReconciliation.reviewCount} reviews) · Post-DOF ${liveReconciliation.dofYear}`
					: `Verified post-DOF ${liveReconciliation.dofYear} update`,
			badge: 'Live Signal'
		});
	} else if (openingSignal && openingSignal.label) {
		const iso = normalizeIsoDate(openingSignal.date, 2026);
		const yr = parseYearFromDate(iso) || 2026;
		events.push({
			id: `live-open-${iso}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'live',
			tone: openingSignal.kind === 'demolished' ? 'warning' : 'positive',
			title: openingSignal.label,
			detail: openingSignal.source ? `Post-DOF filing (${openingSignal.source})` : 'Post-DOF activity signal',
			badge: 'Live Filing'
		});
	}

	// 2. ACRIS Deeds, Mortgages, Commercial Leases, Air Rights
	for (const doc of acrisItems) {
		if (!doc.date) continue;
		const iso = normalizeIsoDate(doc.date, 2020);
		const yr = parseYearFromDate(iso) || 2020;
		events.push({
			id: `acris-${doc.documentId}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'sale',
			tone: doc.kind === 'sale' ? 'accent' : 'neutral',
			title: doc.amount ? `${doc.label} — ${moneyCompact(doc.amount)}` : doc.label,
			detail: `Recorded NYC ACRIS filing (${doc.docType})`,
			badge: doc.kind === 'sale' ? 'Deed' : doc.kind === 'lease' ? 'Lease' : 'Financing',
			href: `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentImageView?doc_id=${encodeURIComponent(doc.documentId)}`,
			hrefLabel: 'ACRIS ↗'
		});
	}

	// 3. Top Residential Unit Sales (from /api/residential — adds condo/co-op closings that don't show on billing-lot ACRIS!)
	if (residential && residential.sales.length > 0) {
		// Include up to 8 most recent arms-length unit sales (skip duplicates already in ACRIS on exact date+price)
		const acrisKeys = new Set(acrisItems.map((a) => `${a.date}|${a.amount || 0}`));
		let added = 0;
		for (const s of residential.sales) {
			if (s.price < 50000) continue;
			if (acrisKeys.has(`${s.date}|${s.price}`)) continue;
			const yr = parseYearFromDate(s.date) || 2024;
			events.push({
				id: `res-sale-${s.date}-${s.unit || s.lot}-${s.price}`,
				date: s.date,
				dateLabel: formatEventDate(s.date),
				year: yr,
				kind: 'sale',
				tone: 'accent',
				title: s.unit
					? `Unit ${s.unit} sold for ${moneyCompact(s.price)}`
					: `Property sold for ${moneyCompact(s.price)}`,
				detail: [
					s.pricePerSqft ? `$${s.pricePerSqft.toLocaleString()}/sf` : null,
					s.sqft ? `${s.sqft.toLocaleString()} sq ft` : null,
					'NYC DOF Recorded Sale'
				]
					.filter(Boolean)
					.join(' · '),
				badge: s.unit ? 'Unit Sale' : 'Sale'
			});
			added += 1;
			if (added >= 8) break;
		}
	}

	// 4. DOB Renovation / Build-out / Demo Permits
	for (const pm of dossier.permits.slice(0, 10)) {
		if (!pm.date) continue;
		const iso = normalizeIsoDate(pm.date, 2020);
		const yr = parseYearFromDate(iso) || 2020;
		const label = explainPermitType(pm.jobType, pm.workType);
		const jt = (pm.jobType || '').toUpperCase();
		events.push({
			id: `permit-${iso}-${pm.jobType}-${pm.workType}-${events.length}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'permit',
			tone: jt === 'DM' ? 'warning' : 'neutral',
			title: label,
			detail:
				pm.description && pm.description.toUpperCase() !== pm.jobType.toUpperCase()
					? `${pm.description} · ${pm.status}`
					: pm.status,
			badge: 'DOB Permit'
		});
	}

	// 5. Named Tenant Licensing & Inspection Spans (including newly permitted / awaiting-inspection DOHMH restaurants)
	const currentYear = new Date().getFullYear();
	for (const t of dossier.tenants.slice(0, 12)) {
		const awaiting = isAwaitingInspectionDohmh(t);
		const effStatus = effectiveTenantStatus(t);
		const rawDate = t.lastDate || t.firstDate;
		if (!rawDate && !awaiting) continue;
		const iso = rawDate ? normalizeIsoDate(rawDate, 2020) : `${currentYear}-06-15`;
		const yr = parseYearFromDate(iso) || currentYear;
		const span =
			t.firstDate && t.lastDate && t.firstDate !== t.lastDate
				? `${t.firstDate} → ${t.lastDate}`
				: rawDate || 'awaiting first DOHMH inspection';
		events.push({
			id: `tenant-${t.name}-${iso}`,
			date: iso,
			dateLabel: awaiting ? 'Active · New' : formatEventDate(iso, (rawDate || '').length === 4),
			year: yr,
			kind: 'tenant',
			tone: effStatus === 'active' ? 'positive' : 'neutral',
			title: `${t.name} (${t.category})`,
			detail: awaiting
				? `Active restaurant · NYC DOHMH permit registered (awaiting first health grade)`
				: `${effStatus === 'former' ? 'Former tenant' : 'Registered business'} · ${t.source} records ${span}${t.inspections > 0 ? ` · ${t.inspections} inspections` : ''}`,
			badge: effStatus === 'former' ? 'Former Tenant' : awaiting ? 'New Permit' : 'Business'
		});
	}

	// 6. Meaningful DOF Occupancy Transitions (oldest -> newest so we detect state shifts cleanly)
	const dofAsc = [...dossier.dofHistory].sort((a, b) => a.year - b.year);
	let prevVac: number | null = null;
	let prevTot: number | null = null;
	for (let i = 0; i < dofAsc.length; i++) {
		const yrRec = dofAsc[i];
		const isFirst = i === 0;
		const isLast = i === dofAsc.length - 1;
		const statusChanged = prevVac !== yrRec.vacant || prevTot !== yrRec.total;
		const leaseEndedUnit = yrRec.units.find((u) => u.vacant && u.leaseExpiry);
		const constructionUnit = yrRec.units.find((u) => u.construction);

		if (isFirst || isLast || statusChanged || leaseEndedUnit || constructionUnit) {
			let title = '';
			let tone: UnifiedTimelineEvent['tone'] = 'neutral';
			if (yrRec.vacant > 0 && yrRec.occupied === 0) {
				title =
					prevVac === 0
						? `Storefront went vacant (${yrRec.vacant} of ${yrRec.total} empty)`
						: `Reported vacant (${yrRec.vacant} of ${yrRec.total} empty)`;
				tone = 'negative';
			} else if (yrRec.vacant === 0) {
				title =
					prevVac !== null && prevVac > 0
						? `Storefront leased — all ${yrRec.occupied} open`
						: `All ${yrRec.occupied} ${yrRec.occupied === 1 ? 'storefront' : 'storefronts'} open`;
				tone = 'positive';
			} else {
				title = `${yrRec.vacant} of ${yrRec.total} storefronts empty (${yrRec.occupied} open)`;
				tone = 'warning';
			}

			const detailParts: string[] = [];
			if (leaseEndedUnit?.leaseExpiry) {
				detailParts.push(`Lease ended ${formatMonthYear(leaseEndedUnit.leaseExpiry)}`);
			}
			if (constructionUnit) {
				detailParts.push('Active construction reported');
			}
			const namedAct = yrRec.units.find(
				(u) => !u.vacant && u.activity && u.activity !== 'Commercial' && u.activity !== 'No business reported'
			)?.activity;
			if (namedAct && yrRec.year <= 2022) {
				detailParts.push(`Category: ${namedAct}`);
			}

			events.push({
				id: `dof-${yrRec.year}`,
				date: `${yrRec.year}-12-31`,
				dateLabel: `DOF ${yrRec.year}`,
				year: yrRec.year,
				kind: 'dof',
				tone,
				title,
				detail: detailParts.length > 0 ? detailParts.join(' · ') : 'Annual NYC DOF storefront tax filing',
				badge: 'DOF Filing'
			});
		}
		prevVac = yrRec.vacant;
		prevTot = yrRec.total;
	}

	if (dossier.droppedSignal) {
		const ds = dossier.droppedSignal;
		events.push({
			id: `dof-dropped-${ds.latestYear}`,
			date: `${ds.latestYear}-12-31`,
			dateLabel: `DOF ${ds.latestYear}`,
			year: ds.latestYear,
			kind: 'dof',
			tone: 'warning',
			title:
				ds.latestCount === 0
					? `Dropped off DOF storefront roll (was ${ds.priorCount} in ${ds.priorYear})`
					: `Fewer storefronts filed (${ds.latestCount} vs ${ds.priorCount} in ${ds.priorYear})`,
			detail: 'Often signals residential conversion, unit combination, or an omitted filing',
			badge: 'DOF Filing'
		});
	}

	// 6b. LPC Historic District Permits, Certificate of Occupancy, HPD Litigation & Sheriff Enforcement
	for (const lpc of (residential?.lpcPermits || []).slice(0, 3)) {
		if (!lpc.date) continue;
		const yr = parseYearFromDate(lpc.date) || 2024;
		events.push({
			id: `lpc-${lpc.docket}`,
			date: lpc.date,
			dateLabel: formatEventDate(lpc.date),
			year: yr,
			kind: 'permit',
			tone: 'positive',
			title: `LPC Landmarks Permit · ${lpc.workTypes}`,
			detail: `${lpc.docket} (${lpc.permitType})${lpc.applicant ? ` · ${lpc.applicant}` : ''}${lpc.issueDate ? ` · Issued ${lpc.issueDate}` : ''}`,
			badge: 'LPC Permit'
		});
	}

	if (residential?.certificateOfOccupancy?.issuedDate) {
		const co = residential.certificateOfOccupancy;
		const yr = parseYearFromDate(co.issuedDate!) || 2020;
		events.push({
			id: `co-${co.number || co.issuedDate}`,
			date: co.issuedDate!,
			dateLabel: formatEventDate(co.issuedDate!),
			year: yr,
			kind: 'permit',
			tone: 'neutral',
			title: `Certificate of Occupancy ${co.status || 'Issued'}`,
			detail: `${co.number ? `CO ${co.number}` : 'NYC DOB CO'}${co.jobType ? ` · ${co.jobType}` : ''}${co.dwellingUnits ? ` · ${co.dwellingUnits} dwelling units` : ''}`,
			badge: 'DOB CO'
		});
	}

	for (const [idx, lit] of (residential?.hpdLitigation?.recentCases || []).slice(0, 2).entries()) {
		if (!lit.date) continue;
		const yr = parseYearFromDate(lit.date) || 2024;
		const isOpen = !/closed|dismiss|discontinued|settled/i.test(lit.status);
		events.push({
			id: `hpdlit-${lit.date}-${lit.type}-${idx}`,
			date: lit.date,
			dateLabel: formatEventDate(lit.date),
			year: yr,
			kind: 'permit',
			tone: isOpen || lit.judgement ? 'negative' : 'warning',
			title: `HPD Housing Litigation · ${lit.type}`,
			detail: `${lit.status}${lit.judgement ? ' · Court judgment entered' : ''}${lit.respondent ? ` · ${lit.respondent}` : ''}`,
			badge: 'HPD Court'
		});
	}

	const cannabisEnf = dossier.cannabisEnforcement ?? residential?.cannabisEnforcement ?? null;
	if (cannabisEnf && cannabisEnf.count > 0) {
		const ce = cannabisEnf;
		const dt = ce.latestDate || ce.earliestDate || '2024-06-01';
		const yr = parseYearFromDate(dt) || 2024;
		const isCannabis = ce.isCannabis !== false;
		events.push({
			id: `sheriff-${dt}`,
			date: dt,
			dateLabel: ce.latestDate ? formatEventDate(ce.latestDate) : 'OATH Record',
			year: yr,
			kind: 'permit',
			tone: 'warning',
			title: isCannabis
				? `NYC Sheriff Unlicensed Cannabis Raid${ce.respondent ? ` · ${ce.respondent}` : ''}`
				: `${ce.agency || 'NYC Sheriff'} Enforcement (${ce.count} ${ce.count === 1 ? 'record' : 'records'})`,
			detail: `${ce.count} OATH ${ce.count === 1 ? 'summons' : 'summonses'}${ce.address ? ` at ${ce.address}` : ''}${ce.totalPenalty > 0 ? ` · $${ce.totalPenalty.toLocaleString()} assessed` : ce.charge ? ` · ${ce.charge}` : ''}`,
			badge: isCannabis ? 'Cannabis Raid' : 'Sheriff'
		});
	}

	// Live operational ground-floor places not already covered by liveReconciliation (all active bays, up to 4)
	if (livePlaces.length > 0) {
		const opPlaces = livePlaces.filter(isRealGroundFloorPlace).slice(0, 4);
		for (const op of opPlaces) {
			const opName = cleanPlaceDisplayName(op.name);
			if (
				liveReconciliation?.businessName &&
				!isPlaceholderBusinessName(liveReconciliation.businessName) &&
				tenantNamesMatch(liveReconciliation.businessName, opName)
			) {
				continue;
			}
			events.push({
				id: `live-place-${normTenantKey(opName)}`,
				date: `${currentYear}-11-01`,
				dateLabel: `Live ${currentYear}`,
				year: currentYear,
				kind: 'live',
				tone: 'positive',
				title: `${opName} operating at ground floor`,
				detail: op.rating
					? `Google Places: ${op.rating.toFixed(1)}★ (${op.reviewCount || 0} reviews)${op.openNow === true ? ' · Open now' : ''}`
					: 'Verified active on Google Places',
				badge: 'Live Places',
				href: op.mapsUrl || undefined,
				hrefLabel: op.mapsUrl ? 'Maps ↗' : undefined
			});
		}
	}

	// 7. Original construction year milestone (guarantees even civic / quiet buildings have a real historical anchor)
	if (dossier.yearBuilt && dossier.yearBuilt >= 1750 && dossier.yearBuilt <= 2026) {
		const yrStr = String(dossier.yearBuilt);
		const floorBit = dossier.floors ? `${dossier.floors}-story ` : '';
		events.push({
			id: `built-${yrStr}`,
			date: `${yrStr}-01-01`,
			dateLabel: yrStr,
			year: dossier.yearBuilt,
			kind: 'permit',
			badge: 'Built',
			title: `Constructed (${floorBit}${dossier.landUseLabel.toLowerCase()})`,
			detail: dossier.bldgAreaSqft
				? `${dossier.bldgAreaSqft.toLocaleString()} sq ft${dossier.ownerName ? ` · ${dossier.ownerName}` : ''}`
				: dossier.ownerName || '',
			tone: 'neutral'
		});
	}

	// Sort newest first
	events.sort((a, b) => b.date.localeCompare(a.date));
	return events;
}

/**
 * Compress a verbose Unified Building Timeline (often 10–25 raw records) into 3–5 punchy,
 * zero-noise story beats for instant 0ms reading. Groups repetitive DOF streaks and clustered
 * condo/co-op unit closings while preserving live 2026 shifts, major deeds/renovations, and key tenants.
 */
export function compressTimelineHighlights(params: {
	events: UnifiedTimelineEvent[];
	dossier: BuildingDossier;
	residential: ResidentialProfile | null;
}): import('./types').BuildingStoryBeat[] {
	const { events, dossier, residential } = params;
	const beats: Array<{ sortKey: string; beat: import('./types').BuildingStoryBeat }> = [];

	// 1. Live 2026 / post-DOF headline (always top priority if present)
	const topLive = events.find((e) => e.kind === 'live');
	if (topLive) {
		beats.push({
			sortKey: topLive.date,
			beat: {
				year: topLive.dateLabel,
				headline: topLive.title,
				tone: topLive.tone
			}
		});
	}

	// 2. Compressed Condo / Co-op sales cluster OR top whole-building sale
	const unitSales = residential?.sales.filter((s) => s.price >= 50000) || [];
	if (residential && unitSales.length >= 3 && residential.stats.medianSalePrice) {
		const newestYr = unitSales[0].date.slice(0, 4);
		const oldestYr = unitSales[unitSales.length - 1].date.slice(0, 4);
		const span = newestYr === oldestYr ? newestYr : `${oldestYr}–${newestYr}`;
		const med = moneyCompact(residential.stats.medianSalePrice);
		const psf = residential.stats.medianPricePerSqft
			? ` ($${residential.stats.medianPricePerSqft.toLocaleString()}/sf)`
			: '';
		beats.push({
			sortKey: unitSales[0].date,
			beat: {
				year: span,
				headline: `${unitSales.length} unit closings · median ${med}${psf}`,
				tone: 'accent'
			}
		});
	} else {
		const majorSale = events.find((e) => e.kind === 'sale' && /sale|deed|sold/i.test(e.title));
		if (majorSale) {
			beats.push({
				sortKey: majorSale.date,
				beat: {
					year: majorSale.dateLabel,
					headline: majorSale.title,
					tone: 'accent'
				}
			});
		}
	}

	// 3. Storefront occupancy arc (1 crisp beat instead of 2–7 raw DOF rows)
	if (dossier.dofHistory.length > 0) {
		const asc = [...dossier.dofHistory].sort((a, b) => a.year - b.year);
		const first = asc[0];
		const latest = asc[asc.length - 1];
		const span = first.year === latest.year ? `${latest.year}` : `${first.year}–${latest.year}`;
		const everVacant = asc.some((y) => y.vacant > 0);
		if (!everVacant) {
			beats.push({
				sortKey: `${latest.year}-06-01`,
				beat: {
					year: span,
					headline: `Storefront consistently leased (${latest.occupied}/${latest.total} open)`,
					tone: 'positive'
				}
			});
		} else if (latest.vacant > 0) {
			const streakNote =
				dossier.consecutiveVacantYears >= 2
					? `vacant ${dossier.consecutiveVacantYears} yrs running`
					: `reported empty in ${latest.year}`;
			beats.push({
				sortKey: `${latest.year}-06-01`,
				beat: {
					year: span,
					headline: `${latest.vacant} of ${latest.total} storefronts empty (${streakNote})`,
					tone: 'negative'
				}
			});
		} else {
			const lastVacYr = [...asc].reverse().find((y) => y.vacant > 0)?.year;
			beats.push({
				sortKey: `${latest.year}-06-01`,
				beat: {
					year: span,
					headline: lastVacYr
						? `Recovered from ${lastVacYr} vacancy — all ${latest.occupied} open`
						: `All ${latest.occupied} storefronts open`,
					tone: 'positive'
				}
			});
		}
	}

	// 4. Key former or longtime named tenant (if not already named in topLive)
	const liveLower = (topLive?.title || '').toLowerCase();
	const notableTenant =
		events.find(
			(e) =>
				e.kind === 'tenant' &&
				e.badge === 'Former Tenant' &&
				!liveLower.includes(e.title.split('(')[0].trim().toLowerCase())
		) ||
		events.find(
			(e) =>
				e.kind === 'tenant' &&
				!liveLower.includes(e.title.split('(')[0].trim().toLowerCase())
		);
	if (notableTenant) {
		beats.push({
			sortKey: notableTenant.date,
			beat: {
				year: notableTenant.dateLabel,
				headline:
					notableTenant.badge === 'Former Tenant'
						? `Formerly ${notableTenant.title}`
						: notableTenant.title,
				tone: notableTenant.tone
			}
		});
	}

	// 5. Most significant DOB permit (skip minor plumbing/mechanical if we already have >= 3 beats)
	const majorPermit =
		events.find(
			(e) => e.kind === 'permit' && !/plumbing|boiler|sprinkler|mechanical|equipment/i.test(e.title)
		) || (beats.length < 3 ? events.find((e) => e.kind === 'permit') : undefined);
	if (majorPermit) {
		beats.push({
			sortKey: majorPermit.date,
			beat: {
				year: majorPermit.dateLabel,
				headline: majorPermit.title,
				tone: majorPermit.tone
			}
		});
	}

	// 6. Architectural birth beat when the building is quiet (e.g. classic townhouse with few filings)
	if (beats.length < 3 && dossier.yearBuilt) {
		beats.push({
			sortKey: `${dossier.yearBuilt}-01-01`,
			beat: {
				year: String(dossier.yearBuilt),
				headline: dossier.historicDistrict
					? `Built in ${dossier.historicDistrict}`
					: `Constructed (${dossier.floors ? `${dossier.floors}-story ` : ''}${dossier.landUseLabel.toLowerCase()})`,
				tone: 'neutral'
			}
		});
	}

	beats.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
	return beats.slice(0, 5).map((b) => b.beat);
}
