import type { SourceId } from '$lib/dataSources';

export interface BlockOpenStreetInfo {
	org: string;
	days?: string;
	kind: 'community' | 'school';
}

export interface BlockPartyInfo {
	years: number;
	latestYear: number;
	association?: string;
}

export interface BlockCivicInfo {
	openStreet?: BlockOpenStreetInfo;
	blockParty?: BlockPartyInfo;
	farmersMarket?: { name: string; latestYear: number };
	streetFair?: { name: string; years: number; latestYear: number };
}

export interface BlockCivicIndex {
	generatedAt: string;
	counts: {
		totalBlocks: number;
		openStreetBlocks: number;
		blockPartyBlocks: number;
		namedAssociations: number;
		farmersMarketBlocks: number;
		streetFairBlocks: number;
	};
	bySegment: Record<string, BlockCivicInfo>;
}

export interface BlockCivicPill {
	key: string;
	label: string;
	source: SourceId;
	asOf?: string;
	detail: string;
	tone: 'open-street' | 'civic' | 'market';
}

const ASSOC_KEYWORD_RE =
	/\b(block\s+assoc(?:iation|\.?)|block\s+assn\.?|neighborhood\s+assoc(?:iation|\.?)|civic\s+assoc(?:iation|\.?)|residents?\s+assoc(?:iation|\.?)|tenants?\s+assoc(?:iation|\.?)|homeowners?\s+assoc(?:iation|\.?)|merchants?\s+assoc(?:iation|\.?)|community\s+assoc(?:iation|\.?)|block\s+club|block\s+committee|block\s+alliance|block\s+coalition|civic\s+council|civic\s+league|brooklyn\s+association)\b/i;

const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY_LABEL: Record<string, string> = {
	mon: 'Mon',
	tue: 'Tue',
	wed: 'Wed',
	thu: 'Thu',
	fri: 'Fri',
	sat: 'Sat',
	sun: 'Sun'
};

export function cleanOrgDisplayName(raw: string | null | undefined): string {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	// Prefer DBA name when an official corporate filing includes "dba ..."
	const dbaMatch = s.match(/\bdba\s+(.+)$/i);
	if (dbaMatch && dbaMatch[1].trim().length >= 3) {
		s = dbaMatch[1].trim();
	}
	// Prefer parenthetical "(aka Short Name)" when it is cleaner than a legal name with "Inc."
	const akaMatch = s.match(/\(\s*aka\.?\s+([^)]+)\)/i);
	if (akaMatch && /\b(?:inc\.?|management\s+association)\b/i.test(s) && akaMatch[1].trim().length >= 3) {
		s = akaMatch[1].trim();
	}
	// Strip boilerplate corporate suffixes & expand trailing "assoc."
	s = s
		.replace(/,?\s*a project of .*$/i, '')
		.replace(/,?\s*(?:inc\.?|llc\.?|corp\.?|ltd\.?)$/i, '')
		.replace(/\bassoc\.?(?=$|\s)/gi, 'Association')
		.replace(/\bassn\.?(?=$|\s)/gi, 'Association')
		.trim();
	// Convert ALL-CAPS or mostly-lowercase org names to clean Title Case while preserving acronyms
	const letters = s.replace(/[^a-zA-Z]/g, '');
	const upperCount = s.replace(/[^A-Z]/g, '').length;
	const upperRatio = letters.length > 0 ? upperCount / letters.length : 0;
	const needsTitleCase =
		(letters.length >= 6 && upperRatio > 0.78) ||
		/\b(?:place|ave|street|road|third|block|improvement)\s+(?:block|association|civic|avenue)\b/.test(s);
	if (needsTitleCase) {
		const KEEP_UPPER = new Set([
			'BID',
			'NYC',
			'LES',
			'NY',
			'PS',
			'IS',
			'MS',
			'HS',
			'YMCA',
			'YWCA',
			'TNT',
			'CDC',
			'LDC',
			'USA',
			'NBK',
			'OSCC',
			'CLOTH',
			'NYCPS',
			'NYCDOE'
		]);
		const SMALL = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'at', 'to', 'by']);
		s = s
			.split(/\s+/)
			.map((w, idx) => {
				const clean = w.replace(/[^a-z0-9]/gi, '').toUpperCase();
				if (KEEP_UPPER.has(clean)) return w.toUpperCase();
				const low = w.toLowerCase();
				if (idx > 0 && SMALL.has(low)) return low;
				// Preserve mixed-case brands like "il Buco" or "FABnyc" if not ALL-CAPS
				if (upperRatio <= 0.78 && /[A-Z]/.test(w)) return w;
				return low.replace(/^[a-z]/, (c) => c.toUpperCase());
			})
			.join(' ');
	}
	return s;
}

/**
 * Extracts a clean block/neighborhood association name from a SAPO Block Party `event_name`
 * ONLY when the permit explicitly names an association/coalition/club (never generic party titles).
 */
export function extractBlockAssociationName(eventName: string | null | undefined): string | null {
	let raw = String(eventName || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw || raw.length < 6) return null;
	if (!ASSOC_KEYWORD_RE.test(raw)) return null;

	// If separated by slash/dash/colon before "Block Party", keep the org side
	const parts = raw.split(/\s*(?:\/|:|\s-\s|\s–\s)\s*/);
	const orgPart = parts.find((p) => ASSOC_KEYWORD_RE.test(p)) ?? raw;

	let cleaned = orgPart
		.replace(/^(?:summer\s+fun\s+with|annual|\d+(?:st|nd|rd|th)\s+anniversary\s+of)\s+/i, '')
		.replace(/\b(?:19|20)\d{2}\b/g, '')
		.replace(/\b(?:annual|summer|spring|fall|autumn|winter|community|neighborhood)?\s*block\s+party\b.*$/i, '')
		.replace(/\b(?:reunion|festival|celebration|fun\s+day|family\s+day|cookout|street\s+fair)\b.*$/i, '')
		.replace(/[\s,–—-]+$/g, '')
		.replace(/^[\s,–—-]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();

	cleaned = cleanOrgDisplayName(cleaned);
	// Reject if it collapsed to just "Block Association" with no street/neighborhood identifier
	if (cleaned.length < 8) return null;
	if (/^(?:the\s+)?(?:block|neighborhood|community|civic|tenants?|residents?)\s+association$/i.test(cleaned)) {
		return null;
	}
	return cleaned;
}

export function formatOpenStreetDays(raw: string | null | undefined): string {
	const tokens = String(raw || '')
		.toLowerCase()
		.split(/[^a-z]+/)
		.map((t) => t.slice(0, 3))
		.filter((t) => DAY_LABEL[t]);
	const unique = DAY_ORDER.filter((d) => tokens.includes(d));
	if (unique.length === 0) return '';
	if (unique.length === 7) return 'Daily';
	if (unique.length === 5 && !unique.includes('sat') && !unique.includes('sun')) return 'Weekdays';
	if (unique.length === 2 && unique[0] === 'sat' && unique[1] === 'sun') return 'Sat–Sun';
	// Check if contiguous range (3+ days)
	const idxs = unique.map((d) => DAY_ORDER.indexOf(d));
	const isContiguous = idxs.every((v, i) => i === 0 || v === idxs[i - 1] + 1);
	if (isContiguous && unique.length >= 3) {
		return `${DAY_LABEL[unique[0]]}–${DAY_LABEL[unique[unique.length - 1]]}`;
	}
	return unique.map((d) => DAY_LABEL[d]).join(', ');
}

function truncateLabel(s: string, maxLen: number): string {
	if (s.length <= maxLen) return s;
	return `${s.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Returns at most 2 quiet, high-signal civic context pills for a block hero.
 * Returns an empty array when the block has no civic records so unaffected blocks stay untouched.
 */
export function buildCivicPills(info: BlockCivicInfo | null | undefined): BlockCivicPill[] {
	if (!info) return [];
	const pills: BlockCivicPill[] = [];

	if (info.openStreet) {
		const os = info.openStreet;
		const isSchool = os.kind === 'school';
		const label = isSchool
			? 'School Open Street'
			: os.org
				? `Open Street · ${truncateLabel(os.org, 30)}`
				: os.days
					? `Open Street · ${os.days}`
					: 'Open Street';
		const detailParts = [
			isSchool ? 'NYC DOT School Open Street' : 'NYC DOT Open Street',
			os.days ? `Schedule: ${os.days}` : '',
			os.org ? `Partner: ${os.org}` : ''
		].filter(Boolean);
		pills.push({
			key: 'open-street',
			label,
			source: 'open_streets',
			asOf: 'NYC DOT',
			detail: detailParts.join(' · '),
			tone: 'open-street'
		});
	}

	if (info.blockParty) {
		const bp = info.blockParty;
		const yrWord = bp.years === 1 ? 'yr' : 'yrs';
		if (bp.association) {
			pills.push({
				key: 'block-party',
				label: truncateLabel(bp.association, 36),
				source: 'permitted_events',
				asOf: `${bp.latestYear} SAPO`,
				detail: `${bp.association} · ${bp.years} ${yrWord} of NYC SAPO block party permits (latest ${bp.latestYear})`,
				tone: 'civic'
			});
		} else if (bp.years >= 2) {
			pills.push({
				key: 'block-party',
				label: `Block party · ${bp.years} yrs`,
				source: 'permitted_events',
				asOf: `${bp.latestYear} SAPO`,
				detail: `${bp.years} distinct years of NYC SAPO block party permits on this block (latest ${bp.latestYear})`,
				tone: 'civic'
			});
		}
	}

	if (pills.length < 2 && info.farmersMarket) {
		const fm = info.farmersMarket;
		pills.push({
			key: 'farmers-market',
			label: 'Farmers Market',
			source: 'permitted_events',
			asOf: `${fm.latestYear} SAPO`,
			detail: `${fm.name} · NYC SAPO Farmers Market permit (${fm.latestYear})`,
			tone: 'market'
		});
	}

	if (pills.length < 2 && info.streetFair && info.streetFair.years >= 2) {
		const sf = info.streetFair;
		pills.push({
			key: 'street-fair',
			label: 'Annual Street Fair',
			source: 'permitted_events',
			asOf: `${sf.latestYear} SAPO`,
			detail: `${sf.name} · ${sf.years} yrs of NYC SAPO street fair permits (latest ${sf.latestYear})`,
			tone: 'civic'
		});
	}

	return pills.slice(0, 2);
}

/** Plain factual summary line for the AI Block Note prompt (returns null when no data). */
export function summarizeBlockCivicForPrompt(info: BlockCivicInfo | null | undefined): string | null {
	if (!info) return null;
	const parts: string[] = [];
	if (info.openStreet) {
		const os = info.openStreet;
		const label = os.kind === 'school' ? 'NYC DOT School Open Street' : 'NYC DOT Open Street';
		parts.push(
			`${label}${os.days ? ` (${os.days})` : ''}${os.org ? ` partnered with ${os.org}` : ''}`
		);
	}
	if (info.blockParty) {
		const bp = info.blockParty;
		if (bp.association) {
			parts.push(
				`active block association (${bp.association}, ${bp.years} ${bp.years === 1 ? 'year' : 'years'} of SAPO block party permits through ${bp.latestYear})`
			);
		} else if (bp.years >= 2) {
			parts.push(
				`recurring SAPO block party (${bp.years} years through ${bp.latestYear})`
			);
		}
	}
	if (info.farmersMarket) {
		parts.push(`SAPO-permitted Farmers Market (${info.farmersMarket.name}, ${info.farmersMarket.latestYear})`);
	}
	if (info.streetFair && info.streetFair.years >= 2) {
		parts.push(`recurring street fair (${info.streetFair.name}, ${info.streetFair.years} years)`);
	}
	return parts.length > 0 ? parts.join('; ') : null;
}
