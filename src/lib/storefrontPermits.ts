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
	plainSummary: string;
	rawDescription: string;
	tenantClue: string | null;
	estimatedCost: number | null;
	contractor: string | null;
	architect: string | null;
	ownerName: string | null;
	ownerBusiness: string | null;
	isPendingFiling: boolean;
	filingStatusLabel: string | null;
	filingCount: number;
	hasApprovedSubPlans: boolean;
}

export interface ActiveStorefrontWorkSummary {
	permits: ActiveStorefrontPermit[];
	lpcPermits: BuildingLpcPermit[];
	latestExpiry: string | null;
	totalEstimatedCost: number | null;
	/** Total number of individual DOB permit/filing records rolled into this summary */
	rawFilingCount: number;
	/** One-line plain-English takeaway synthesizing all active storefront filings */
	summaryHeadline: string;
	/** Concise plain-English status/trade breakdown shown beneath the headline */
	summarySubline: string;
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
 * Translates verbose NYC DOB floor strings into concise plain English
 * (e.g. "Cellar, Floor Number(s) 001 through 001" -> "1st floor & cellar").
 */
export function formatPermitFloorPlain(raw: string | null | undefined): string | null {
	const s = (raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return null;
	const hasCellar = /\bcellar\b/i.test(s);
	const hasBasement = /\b(?:sub-?basement|basement)\b/i.test(s);
	const hasRoof = /\broof\b/i.test(s);
	const hasMezz = /\bmezz(?:anine)?\b/i.test(s);
	const hasGround = /\b(?:ground|grnd|gnd|1st|first|001)\b|floor\s+number\(s\)\s+0*1\s+through\s+0*1\b/i.test(s);

	if (/^open\s+space$/i.test(s)) return 'Exterior';

	const parts: string[] = [];
	if (hasGround) parts.push('1st Floor');
	if (hasMezz) parts.push('Mezzanine');
	if (hasCellar) parts.push('Cellar');
	else if (hasBasement) parts.push('Basement');
	if (hasRoof) parts.push('Roof');

	if (parts.length > 0) {
		return parts.length === 1
			? parts[0]
			: parts.length === 2
				? `${parts[0]} & ${parts[1]}`
				: `${parts.slice(0, -1).join(', ')} & ${parts[parts.length - 1]}`;
	}

	return s
		.replace(/\bFloor Number\(s\)\s*0*(\d+)\s+through\s+0*\1\b/gi, 'Floor $1')
		.replace(/\bFloor Number\(s\)\s*0*(\d+)\s+through\s+0*(\d+)\b/gi, 'Floors $1–$2')
		.trim();
}

/**
 * Translates cryptic NYC DOB filing status text into plain English.
 */
export function formatDobStatusPlain(status: string | null | undefined, isPendingFiling = false): string {
	const raw = (status || '').trim();
	if (!raw) return isPendingFiling ? 'Under DOB review' : 'Permit active';
	if (/plans?\s+approved|approved\s+by\s+nyc\s+dob/i.test(raw)) return 'Plans approved (permit not yet pulled)';
	if (/objections?/i.test(raw)) return 'DOB requested revisions';
	if (/chief\s+plan\s+examiner|assistant\s+chief/i.test(raw)) return 'Under senior DOB review';
	if (/plan\s+examiner|under\s+dob\s+review|in\s+review|pending/i.test(raw)) return 'Under DOB review';
	if (/permit\s+issued|issued/i.test(raw)) return 'Permit active';
	return raw;
}

/**
 * Translates raw NYC DOB boilerplate into a concise, intelligible plain-English phrase
 * suitable for both the Active Storefront Permit summary and the Permits & Health log.
 */
export function translateDobScopePlain(
	raw: string | null | undefined,
	workType?: string | null,
	isPendingFiling = false
): string {
	const src = (raw || '').replace(/\s+/g, ' ').trim();
	const wt = (workType || '').trim();
	if (!src) {
		return wt ? `${wt.toLowerCase()} work` : 'storefront alteration';
	}

	const lower = src.toLowerCase();

	// 1. High-clarity pattern translations for common NYC DOB storefront jargon
	if (/pollution\s+control\s+precipit|precipitator/i.test(lower)) {
		if (/pizza\s+oven/i.test(lower)) return 'Pizza oven exhaust smoke & odor filter';
		if (/kitchen|exhaust|duct/i.test(lower)) return 'Commercial kitchen exhaust smoke & odor filter';
		return 'Exhaust smoke & odor filtration unit';
	}
	if (/\b(?:illuminated\s+)?business\s+accessory\s+sign\b|\baccessory\s+sign\b/i.test(lower)) {
		return /illuminated|lighted|neon|led/i.test(lower)
			? 'Illuminated storefront sign installation'
			: 'Storefront sign installation';
	}
	if (/\b(?:s\/s|stainless)?\s*hood\b.*\bductwork\b|\bkitchen\s+exhaust\s+system\b/i.test(lower)) {
		return 'Commercial kitchen hood & exhaust ductwork';
	}
	if (/\brelocation\s+and\s+installation\s+of\s+plumbing\s+fixtures\b|\bplumbing\s+fixtures\b/i.test(lower)) {
		return 'Plumbing fixture relocation & new hookups';
	}
	if (/\bstorefront\s+infill\b|\bnew\s+storefront\b|\breplace(?:ment)?\s+of\s+storefront\b/i.test(lower)) {
		return 'New storefront facade & glazing';
	}
	if (/\bawnings?\b.*\bsignage\b|\bsignage\b.*\bawnings?\b/i.test(lower)) {
		return 'New storefront awning & signage';
	}

	// Synthetic pre-permit filing descriptions generated by our /api/building endpoint
	if (isPendingFiling && /^filed\s+/i.test(src)) {
		const tradeWord = wt && !/^alteration$/i.test(wt) ? wt.toLowerCase() : 'storefront alteration';
		if (/objections?/i.test(lower)) return `${tradeWord} plans (DOB requested revisions)`;
		if (/plans?\s+approved/i.test(lower)) return `${tradeWord} plans approved (permit not yet pulled)`;
		if (/chief\s+plan\s+examiner/i.test(lower)) return `${tradeWord} plans under senior DOB review`;
		return `${tradeWord} plans filed for DOB review`;
	}

	// Interior demo + interior partitions/finishes combos
	const isDemo = /\bdemolition\s+of\s+interior\b|\binterior\s+demolition\b|\bpartial\s+demo/i.test(lower);
	const isPartitions = /\b(?:interior\s+)?partitions?\b/i.test(lower);
	const isFinishes = /\b(?:ceilings?|flooring|floors?|painting|doors?|frames?)\b/i.test(lower);
	const isRestaurant = /\brestaurant\b|\beating\s+and\s+drinking\b|\bkitchen\b|\bcafe\b|\bbakery\b/i.test(lower);

	if (isDemo && isPartitions) {
		return 'Interior demolition of walls, floors & ceilings';
	}
	if (!isDemo && isPartitions && isFinishes && /\bconstruction\s+of\s+interior\s+partitions/i.test(lower)) {
		return 'New interior walls, floors, ceilings & doors';
	}
	if (/\binterior\s+renovation\s+of\s+(?:an?\s+)?existing\s+(?:ground[\s-]?floor\s+)?(?:commercial|retail)\s+space\b/i.test(lower) && src.length < 130) {
		return 'Interior commercial space buildout';
	}
	if (/\binterior\s+renovation\s+of\s+(?:the\s+)?existing\s+(?:ground[\s-]?floor\s+)?restaurant\s+space\b/i.test(lower)) {
		const extras: string[] = [];
		if (isPartitions) extras.push('interior walls');
		if (/ceiling/i.test(lower)) extras.push('ceilings');
		if (/floor/i.test(lower)) extras.push('flooring');
		if (/paint/i.test(lower)) extras.push('painting');
		return extras.length >= 2
			? `Restaurant renovation (${extras.join(', ')})`
			: 'Ground-floor restaurant interior renovation';
	}

	// 2. Clean remaining DOB boilerplate from free-text descriptions
	let cleaned = formatPermitScope(src)
		.replace(/^Hereby\s+filing\s+(?:for|to)\s+(?:the\s+)?/i, '')
		.replace(/^Application\s+filed\s+(?:for|to)\s+(?:the\s+)?/i, '')
		.replace(/\s*,?\s*all\s+as\s+shown\s+on\s+(?:plans?|drawings?)\s*(?:filed\s+herewith)?/gi, '')
		.replace(/\s*,?\s*as\s+shown\s+on\s+(?:plans?|drawings?)\s*(?:filed\s+herewith)?/gi, '')
		.replace(/\s*under\s+this\s+application\.?/gi, '')
		.replace(/\s*no\s+change(?:s)?\s+(?:in|to)\s+use[^.]*\.?/gi, '')
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\.+$/, '');

	if (!cleaned) {
		cleaned = isRestaurant ? 'Restaurant interior renovation' : wt ? `${wt} work` : 'Storefront alteration';
	}
	return cleaned[0].toUpperCase() + cleaned.slice(1);
}

function moneyShort(n: number): string {
	if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 10_000) return `$${Math.round(n / 1000)}k`;
	return `$${Math.round(n).toLocaleString('en-US')}`;
}

function buildWorkOverview(permits: ActiveStorefrontPermit[]): {
	summaryHeadline: string;
	summarySubline: string;
} {
	if (permits.length === 0) {
		return { summaryHeadline: '', summarySubline: '' };
	}

	const first = permits[0];
	const allPending = permits.every((p) => p.isPendingFiling);
	const namedTenant = permits.find((p) => p.tenantClue)?.tenantClue ?? null;

	// Case 1: Single bundled project (may combine multiple trades / sub-filings under one DOB job)
	if (permits.length === 1) {
		const floor = first.workOnFloor ? first.workOnFloor.toLowerCase() : null;
		const tenantSuffix = namedTenant ? ` for ${namedTenant}` : '';
		let headline = first.plainSummary;

		// Make generic single-project headlines richer with floor & tenant context
		if (/^interior\s+commercial\s+space\s+buildout$/i.test(headline)) {
			headline = floor ? `${first.workOnFloor} interior storefront buildout` : 'Interior storefront buildout';
		} else if (/^new\s+interior\s+walls/i.test(headline)) {
			headline = floor ? `${first.workOnFloor} interior buildout — ${headline.toLowerCase()}` : headline;
		} else if (floor && !headline.toLowerCase().includes(floor) && !/sign/i.test(headline) && headline.length < 58) {
			headline = `${first.workOnFloor} ${headline[0].toLowerCase()}${headline.slice(1)}`;
		}
		if (tenantSuffix && !headline.toLowerCase().includes(namedTenant!.toLowerCase())) {
			headline = `${headline}${tenantSuffix}`;
		}

		const bits: string[] = [];
		if (allPending) {
			bits.push(formatDobStatusPlain(first.filingStatusLabel, true));
		} else {
			bits.push(`${first.workType} permit active`);
			if (first.extraTrades.length > 0) {
				bits.push(
					first.hasApprovedSubPlans
						? `${first.extraTrades.join(' & ')} plans approved`
						: `plus ${first.extraTrades.join(' & ')}`
				);
			}
		}
		if (first.filingCount > 1) {
			bits.push(`${first.filingCount} filings combined`);
		}
		return {
			summaryHeadline: headline,
			summarySubline: bits.join(' · ')
		};
	}

	// Case 2: Multiple distinct active storefront jobs on this building — synthesize into one scannable overview
	const shortClauses: string[] = [];
	const seenClause = new Set<string>();
	for (const p of permits) {
		const raw = p.plainSummary.replace(/\.$/, '').trim();
		const low = raw.toLowerCase();
		if (seenClause.has(low)) continue;
		seenClause.add(low);
		const costBit = p.estimatedCost && p.estimatedCost >= 1000 ? ` (${moneyShort(p.estimatedCost)})` : '';
		shortClauses.push(`${raw}${costBit}`);
		if (shortClauses.length >= 3) break;
	}

	const issuedCount = permits.filter((p) => !p.isPendingFiling).length;
	const pendingCount = permits.filter((p) => p.isPendingFiling).length;
	const uniqueDoors = [...new Set(permits.map((p) => p.permitAddress).filter(Boolean))];

	const headline =
		uniqueDoors.length === 1
			? `${permits.length} active storefront filings at ${uniqueDoors[0]}`
			: `${permits.length} active storefront projects across this building`;

	const statusPart =
		issuedCount > 0 && pendingCount > 0
			? `${issuedCount} active ${issuedCount === 1 ? 'permit' : 'permits'}, ${pendingCount} in DOB review`
			: allPending
				? `${pendingCount} filings in DOB review`
				: `${issuedCount} active permits`;

	const subline = `${shortClauses.join('; ')} · ${statusPart}`;
	return { summaryHeadline: headline, summarySubline: subline };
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
	let rawFilingCount = 0;
	for (const [key, items] of groups.entries()) {
		rawFilingCount += items.length;
		items.sort((a, b) => {
			// Prefer issued permits over pending sub-filings when choosing the primary description
			const aPend = a.isPendingFiling ? 1 : 0;
			const bPend = b.isPendingFiling ? 1 : 0;
			if (aPend !== bPend) return aPend - bPend;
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
		const bestFloor = formatPermitFloorPlain(rawBestFloor);
		const bestContractor = items.find((i) => i.contractor)?.contractor ?? null;
		const bestArchitect = items.find((i) => i.architect)?.architect ?? null;
		const bestOwnerName = items.find((i) => i.ownerName)?.ownerName ?? null;
		const bestAddr = items.find((i) => i.permitAddress)?.permitAddress ?? null;
		const isPendingFiling = items.every((i) => Boolean(i.isPendingFiling));
		const hasApprovedSubPlans = items.some(
			(i) => i.isPendingFiling && /plans?\s+approved/i.test(`${i.status || ''} ${i.description || ''}`)
		);

		// Combine interior demo + interior buildout within the same DOB job into one clearer phrase
		const hasDemoSub = items.some((i) => /\bdemolition\s+of\s+interior\b|\binterior\s+demolition\b/i.test(i.description || ''));
		const hasBuildSub = items.some((i) => /\bconstruction\s+of\s+interior\s+partitions\b|\binterior\s+renovation\b/i.test(i.description || ''));
		const plainSummary =
			hasDemoSub && hasBuildSub
				? 'Interior gut & buildout (demolition plus new walls, floors, ceilings & doors)'
				: translateDobScopePlain(primary.description, primary.workType, isPendingFiling);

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
			plainSummary,
			rawDescription: primary.description,
			tenantClue: isPendingFiling ? null : extractPermitTenantClue(primary.description),
			estimatedCost: bestCost,
			contractor: bestContractor,
			architect: bestArchitect,
			ownerName: bestOwnerName,
			ownerBusiness: primary.owner || null,
			isPendingFiling,
			filingStatusLabel: isPendingFiling ? formatDobStatusPlain(primary.status, true) : null,
			filingCount: items.length,
			hasApprovedSubPlans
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
	const { summaryHeadline, summarySubline } = buildWorkOverview(bundled);

	return {
		permits: bundled,
		lpcPermits: matchedLpc,
		latestExpiry,
		totalEstimatedCost,
		rawFilingCount,
		summaryHeadline,
		summarySubline
	};
}
