import type { BuildingLpcPermit, BuildingPermitItem } from './types';

export interface ActiveStorefrontPermit {
	id: string;
	permitNumber: string;
	jobFilingNumber: string | null;
	date: string;
	expiredDate: string | null;
	workType: string;
	extraTrades: string[];
	workOnFloor: string | null;
	permitAddress: string | null;
	scope: string;
	rawDescription: string;
	tenantClue: string | null;
	estimatedCost: number | null;
	contractor: string | null;
	architect: string | null;
	ownerName: string | null;
	ownerBusiness: string | null;
	isPendingFiling: boolean;
	filingStatusLabel: string | null;
}

export interface ActiveStorefrontWorkSummary {
	permits: ActiveStorefrontPermit[];
	lpcPermits: BuildingLpcPermit[];
	latestExpiry: string | null;
	totalEstimatedCost: number | null;
}

const INACTIVE_STATUS_RE =
	/\b(?:signed[\s-]?off|expired|revoked|withdrawn|cancel(?:led|ed)|disapproved|suspended|closed)\b/i;

const NON_STOREFRONT_WORK_RE =
	/\b(?:sidewalk\s*shed|construction\s*fence|supported\s*scaffold|suspended\s*scaffold|scaffold|boiler|elevator|escalator|solar|photovoltaic|antenna|telecomm|curb\s*cut|support\s*of\s*excavation|earthwork|crane|chute|protection\s*and\s*mechanical\s*methods|roof\s+replacement|parapet|bulkhead|fisp|facade\s+restoration\s+of\s+upper)\b/i;

const GROUND_FLOOR_RE =
	/\b(?:ground|grnd|gnd|1st|first|001|street\s*level|store(?:front)?|retail|comm(?:ercial)?|mezz(?:anine)?)\b|floor\s+number\(s\)\s+0*1\s+through\s+0*1\b/i;

const UPPER_ONLY_FLOOR_RE =
	/\b(?:(?:[2-9]|\d{2})(?:nd|rd|th)?\s*(?:fl(?:oor)?|story)?|apt\.?\s*[a-z0-9]+|penthouse|ph\b|roof|attic|bulkhead)\b/i;

const STOREFRONT_SCOPE_RE =
	/\b(?:storefront|ground[\s-]?floor|first[\s-]?floor|1st[\s-]?floor|retail\s+(?:space|store|unit|tenant|buildout|fit[\s-]?out)|restaurant\s+(?:space|renovation|buildout|fit[\s-]?out|alteration)?|commercial\s+(?:space|tenant|storefront|retail)|eating\s+and\s+drinking|cafe\b|bakery\b|coffee\s+shop|bar\s+space|show\s+window|awning|signage|storefront\s+infill|vanilla\s*box|white\s*box)\b/i;

const RESIDENTIAL_APT_SCOPE_RE =
	/\b(?:apartment|apt\.?\s*#?[a-z0-9]+|dwelling\s+unit|penthouse|duplex\s+residence|residential\s+(?:unit|kitchen|bathroom|apartment)|combining\s+apartments|coop\s+unit|condo\s+unit)\b/i;

const GENERIC_PAREN_RE =
	/^(?:alt\.?\s*\d|gc|pl|mh|sp|sd|fo|ot|eq|fn|sh|bl|cc|dm|nb|new|existing|proposed|exterior|interior|non[\s-]?structural|structural|see\s+plans?|as\s+per\s+plans?|phase\s*\d+|typical|typ\.?|no\s+change|ground\s+floor|1st\s+floor|first\s+floor|cellar|basement|north|south|east|west|front|rear|left|right|side|roof|apt\.?|\d+(?:\s*(?:sf|sq\.?\s*ft\.?|ft))?)$/i;

const PRESERVED_ACRONYMS = new Set([
	'NYC',
	'DOB',
	'LPC',
	'FDNY',
	'DEP',
	'DOT',
	'HVAC',
	'ADA',
	'MEP',
	'GC',
	'LLC',
	'LLP',
	'INC',
	'CORP',
	'SF',
	'SQFT',
	'CO',
	'TCO',
	'TPP',
	'A/C',
	'AC',
	'LED',
	'II',
	'III',
	'IV',
	'CNE',
	'NO.'
]);

function isoDateDaysAgo(now: Date, days: number): string {
	const d = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
	return d.toISOString().slice(0, 10);
}

/**
 * Clean ALL-CAPS DOB NOW descriptions into readable sentence case while preserving
 * NYC acronyms and trimming repetitive boilerplate suffixes.
 */
export function formatPermitScope(raw: string): string {
	let text = (raw || '').replace(/\s+/g, ' ').trim();
	if (!text) return '';

	// Trim repetitive DOB boilerplate endings
	text = text
		.replace(/\s*No\s+change\s+(?:in|to)\s+(?:use|occupancy|egress)[^.]{0,110}\.?\s*$/i, '')
		.replace(/\s*(?:as\s+)?per\s+plans?\s*(?:filed\s+herewith)?\.?\s*$/i, '')
		.replace(/\bhvac\b/g, 'HVAC')
		.trim();

	// Only convert casing if the description is overwhelmingly UPPERCASE
	const letters = text.match(/[A-Za-z]/g) || [];
	const uppers = text.match(/[A-Z]/g) || [];
	const isAllCaps = letters.length >= 12 && uppers.length / letters.length >= 0.85;

	if (isAllCaps) {
		text = text.toLowerCase();
		// Capitalize start of text and starts after sentence/colon/semicolon boundaries
		text = text.replace(/(^|[.!?:;]\s+)([a-z])/g, (_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`);
		// Restore known acronyms
		text = text.replace(/\b([a-z0-9/]+\.?)\b/gi, (word) => {
			const up = word.toUpperCase();
			if (PRESERVED_ACRONYMS.has(up)) return up;
			return word;
		});
		// Title-case parenthetical tenant names if present
		text = text.replace(/\(([^()]{3,48})\)/g, (full, inner: string) => {
			const trimmed = inner.trim();
			if (GENERIC_PAREN_RE.test(trimmed)) return full;
			const titled = trimmed.replace(/\b([a-z])([a-z']*)/gi, (_, a: string, b: string) =>
				PRESERVED_ACRONYMS.has((a + b).toUpperCase())
					? (a + b).toUpperCase()
					: a.toUpperCase() + b.toLowerCase()
			);
			return `(${titled})`;
		});
	}

	if (text.length > 0 && /^[a-z]/.test(text)) {
		text = text[0].toUpperCase() + text.slice(1);
	}
	if (!/[.!?]$/.test(text)) text += '.';
	return text;
}

/**
 * Extracts an explicit named tenant/restaurant from a DOB job description
 * (e.g. "ground-floor restaurant space (La Pecora Bianca)").
 */
export function extractPermitTenantClue(raw: string): string | null {
	const desc = (raw || '').trim();
	if (!desc) return null;

	// 1. Parenthetical business name: "(La Pecora Bianca)", "(Blank Street Coffee)"
	const parenMatches = desc.matchAll(/\(([^()]{3,48})\)/g);
	for (const m of parenMatches) {
		const cand = m[1].trim().replace(/\s+/g, ' ');
		if (cand.length < 3 || cand.length > 46) continue;
		if (GENERIC_PAREN_RE.test(cand)) continue;
		if (/^\d[\d\s,./-]*$/.test(cand)) continue;
		if (/\b(?:floor|story|stories|cellar|basement|square\s+feet|sq\.?\s*ft|partition|sprinkler|plumbing|mechanical|electrical|structural|signage|general\s+construction|place\s+of\s+assembly|full\s+demolition|facade|alteration|fire\s+alarm|fire\s+suppression|hvac|egress|occupancy|work\s+only|filed\s+under|job\s*#?|dob\b|lpc\b|alt\s*\d|existing|proposed)\b/i.test(cand)) {
			continue;
		}
		// Must have at least one alphabetic word of 3+ chars
		if (!/[A-Za-z]{3,}/.test(cand)) continue;
		// Normalize ALL-CAPS parentheticals to clean Title Case
		const letters = cand.match(/[A-Za-z]/g) || [];
		const uppers = cand.match(/[A-Z]/g) || [];
		if (letters.length > 0 && uppers.length / letters.length >= 0.85) {
			return cand.replace(/\b([A-Za-z])([A-Za-z']*)/g, (_, a: string, b: string) =>
				PRESERVED_ACRONYMS.has((a + b).toUpperCase())
					? (a + b).toUpperCase()
					: a.toUpperCase() + b.toLowerCase()
			);
		}
		return cand;
	}

	// 2. Quoted tenant name: `for tenant "Sweetgreen"` or `DBA "Blue Bottle"`
	const quoted = desc.match(/\b(?:tenant|dba|for\s+new\s+(?:restaurant|cafe|store|shop|retail))\s+["“]([^"”]{3,44})["”]/i);
	if (quoted?.[1]) {
		return quoted[1].trim();
	}

	return null;
}

/**
 * True only for currently active (unexpired & non-signed-off) ground-floor / storefront
 * construction or renovation permits — intentionally strict so ~90%+ of buildings stay quiet.
 */
export function isActiveStorefrontPermit(p: BuildingPermitItem, now = new Date()): boolean {
	if (!p || !p.date) return false;
	if (INACTIVE_STATUS_RE.test(p.status || '')) return false;

	const todayIso = now.toISOString().slice(0, 10);
	if (p.isPendingFiling) {
		// Pending DOB NOW job filings: keep only recent active filings (within 12 months)
		if (p.date.slice(0, 10) < isoDateDaysAgo(now, 365)) return false;
	} else if (p.expiredDate && /^\d{4}-\d{2}-\d{2}/.test(p.expiredDate)) {
		if (p.expiredDate.slice(0, 10) < todayIso) return false;
	} else {
		// Legacy / undated expiry: require issued within last 270 days
		if (p.date.slice(0, 10) < isoDateDaysAgo(now, 270)) return false;
	}

	const combined = `${p.workType || ''} ${p.description || ''}`;
	const hasExplicitStorefrontScope =
		STOREFRONT_SCOPE_RE.test(p.description || '') ||
		/\b(?:place\s+of\s+assembly|full\s+demolition|new\s+building)\b/i.test(combined);

	// Reject routine building-wide equipment/scaffolding/shed permits unless storefront scope is explicit
	if (NON_STOREFRONT_WORK_RE.test(combined) && !hasExplicitStorefrontScope) {
		return false;
	}

	// Reject obvious residential apartment renovations unless storefront/ground-floor retail is explicit
	if (RESIDENTIAL_APT_SCOPE_RE.test(p.description || '') && !hasExplicitStorefrontScope) {
		return false;
	}

	const floor = (p.workOnFloor || '').trim();
	if (floor) {
		const isGround = GROUND_FLOOR_RE.test(floor);
		const isUpper = UPPER_ONLY_FLOOR_RE.test(floor);
		if (isGround) return true;
		if (isUpper && !hasExplicitStorefrontScope) return false;
	}

	return hasExplicitStorefrontScope;
}

function tradeRank(workType: string): number {
	const w = (workType || '').toLowerCase();
	if (w.includes('general construction')) return 0;
	if (w.includes('alteration') || w.includes('storefront')) return 1;
	if (w.includes('sign')) return 2;
	if (w.includes('mechanical')) return 3;
	if (w.includes('plumbing')) return 4;
	return 5;
}

function normalizePermitDoorway(addr: string | null | undefined): string {
	return (addr || '')
		.toLowerCase()
		.replace(/\bstreet\b/g, 'st')
		.replace(/\bavenue\b/g, 'ave')
		.replace(/\bboulevard\b/g, 'blvd')
		.replace(/\bplace\b/g, 'pl')
		.replace(/\broad\b/g, 'rd')
		.replace(/\bwest\b/g, 'w')
		.replace(/\beast\b/g, 'e')
		.replace(/\bnorth\b/g, 'n')
		.replace(/\bsouth\b/g, 's')
		.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/[^a-z0-9/]+/g, ' ')
		.trim();
}

/**
 * Selects, deduplicates, and bundles active ground-floor storefront DOB NOW permits
 * alongside any matching recent Landmarks (LPC) storefront/interior approvals.
 * When `focusAddress` is provided (multi-bay doorway lens), restricts to permits matching that doorway.
 */
export function selectActiveStorefrontWork(
	permits: BuildingPermitItem[] | undefined | null,
	lpcPermits: BuildingLpcPermit[] | undefined | null,
	now = new Date(),
	focusAddress?: string | null
): ActiveStorefrontWorkSummary | null {
	let activeRaw = (permits || []).filter((p) => isActiveStorefrontPermit(p, now));
	if (focusAddress && activeRaw.length > 0) {
		const targetNorm = normalizePermitDoorway(focusAddress);
		if (targetNorm) {
			activeRaw = activeRaw.filter((p) => {
				if (!p.permitAddress) return false;
				return normalizePermitDoorway(p.permitAddress) === targetNorm;
			});
		}
	}
	if (activeRaw.length === 0) return null;

	// Group related sub-permits (e.g. GC + Plumbing + Subsequent filings under the same base DOB job number)
	const groups = new Map<string, BuildingPermitItem[]>();
	for (const p of activeRaw) {
		const normDesc = (p.description || '')
			.toLowerCase()
			.replace(/[^a-z0-9]/g, '')
			.slice(0, 72);
		const jobRoot = p.jobFilingNumber
			? p.jobFilingNumber.toUpperCase().replace(/-(?:I|S|P)\d+$/i, '')
			: null;
		const key = jobRoot
			? `job:${jobRoot}`
			: `desc:${p.date.slice(0, 7)}:${normDesc || p.jobType}`;
		const arr = groups.get(key) || [];
		arr.push(p);
		groups.set(key, arr);
	}

	const bundled: ActiveStorefrontPermit[] = [];
	for (const [key, items] of groups.entries()) {
		items.sort((a, b) => {
			const rDiff = tradeRank(a.workType) - tradeRank(b.workType);
			if (rDiff !== 0) return rDiff;
			return (b.date || '').localeCompare(a.date || '');
		});
		const primary = items[0];
		const extraTrades = [
			...new Set(
				items
					.slice(1)
					.map((i) => i.workType)
					.filter((w) => Boolean(w) && w.toLowerCase() !== (primary.workType || '').toLowerCase())
			)
		];
		const bestExpiry = items
			.map((i) => i.expiredDate || null)
			.filter((d): d is string => Boolean(d))
			.sort((a, b) => b.localeCompare(a))[0] ?? null;
		const bestCost = items
			.map((i) => i.estimatedCost ?? null)
			.filter((c): c is number => typeof c === 'number' && c > 0)
			.sort((a, b) => b - a)[0] ?? null;
		const rawBestFloor = items.find((i) => i.workOnFloor)?.workOnFloor ?? null;
		const bestFloor = rawBestFloor
			? rawBestFloor
					.replace(/\bFloor Number\(s\)\s*0*1\s+through\s+0*1\b/gi, '1st Floor')
					.replace(/\s+/g, ' ')
					.trim()
			: null;
		const bestContractor = items.find((i) => i.contractor)?.contractor ?? null;
		const bestArchitect = items.find((i) => i.architect)?.architect ?? null;
		const bestOwnerName = items.find((i) => i.ownerName)?.ownerName ?? null;
		const bestAddr = items.find((i) => i.permitAddress)?.permitAddress ?? null;
		const isPendingFiling = items.every((i) => Boolean(i.isPendingFiling));

		bundled.push({
			id: key,
			permitNumber: primary.jobType || primary.jobFilingNumber || 'DOB NOW',
			jobFilingNumber: primary.jobFilingNumber || null,
			date: primary.date,
			expiredDate: bestExpiry,
			workType: primary.workType || 'Alteration',
			extraTrades,
			workOnFloor: bestFloor,
			permitAddress: bestAddr,
			scope: formatPermitScope(primary.description),
			rawDescription: primary.description,
			tenantClue: isPendingFiling ? null : extractPermitTenantClue(primary.description),
			estimatedCost: bestCost,
			contractor: bestContractor,
			architect: bestArchitect,
			ownerName: bestOwnerName,
			ownerBusiness: primary.owner || null,
			isPendingFiling,
			filingStatusLabel: isPendingFiling ? primary.status || 'Under DOB Review' : null
		});
	}

	bundled.sort((a, b) => {
		if (a.isPendingFiling !== b.isPendingFiling) return a.isPendingFiling ? 1 : -1;
		return b.date.localeCompare(a.date);
	});

	// Pair matching recent non-withdrawn LPC storefront / interior permits (within 18 months)
	const lpcCutoff = isoDateDaysAgo(now, 540);
	const matchedLpc = (lpcPermits || [])
		.filter((lp) => {
			if (!lp) return false;
			if (/withdrawn|denied|expired/i.test(lp.permitType || '')) return false;
			const dt = (lp.issueDate || lp.date || '').slice(0, 10);
			if (!dt || dt < lpcCutoff) return false;
			return /\b(?:storefront|infill|entrance|door|signage|awning|interior\s+alteration|ground|facade|window)\b/i.test(
				`${lp.workTypes || ''} ${lp.permitType || ''}`
			);
		})
		.slice(0, 2);

	const latestExpiry = bundled
		.map((p) => p.expiredDate)
		.filter((d): d is string => Boolean(d))
		.sort((a, b) => b.localeCompare(a))[0] ?? null;

	const costs = bundled
		.map((p) => p.estimatedCost)
		.filter((c): c is number => typeof c === 'number' && c > 0);
	const totalEstimatedCost = costs.length > 0 ? costs.reduce((s, c) => s + c, 0) : null;

	return {
		permits: bundled,
		lpcPermits: matchedLpc,
		latestExpiry,
		totalEstimatedCost
	};
}
