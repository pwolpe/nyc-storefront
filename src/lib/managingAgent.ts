import type { ManagingAgentOffice } from './types';

const LEGAL_SUFFIX_RE =
	/\b(INCORPORATED|INC|LIMITED|LTD|LLC|L\.L\.C|LLP|L\.L\.P|LP|L\.P|CORP|CORPORATION|COMPANY|CO|PC|P\.C|PLLC|P\.L\.L\.C|OF\s+NEW\s+YORK|OF\s+NY|NEW\s+YORK|NY|NYC|USA|THE)\b/g;

const GENERIC_PM_WORDS = new Set([
	'MANAGEMENT',
	'MGMT',
	'MGT',
	'MNGMT',
	'MNGT',
	'PROPERTIES',
	'PROPERTY',
	'PROP',
	'REALTY',
	'REAL',
	'ESTATE',
	'SERVICES',
	'SERVICE',
	'SVCS',
	'SVC',
	'GROUP',
	'GRP',
	'ASSOCIATES',
	'ASSOC',
	'PARTNERS',
	'ADVISORS',
	'HOLDINGS',
	'ENTERPRISES',
	'RESIDENTIAL',
	'COMMERCIAL',
	'RENTALS',
	'OPERATING',
	'OPERATIONS',
	'DEVELOPMENT',
	'EQUITIES',
	'EQUITY',
	'ASSET',
	'ASSETS',
	'SOLUTIONS',
	'CONSULTING',
	'BUILDING',
	'BUILDINGS',
	'HOUSING',
	'SYSTEMS'
]);

const TOO_GENERIC_SINGLE_ROOTS = new Set([
	'NEW',
	'NYC',
	'METRO',
	'CITY',
	'URBAN',
	'PRIME',
	'ROYAL',
	'PARK',
	'WEST',
	'EAST',
	'NORTH',
	'SOUTH',
	'FIRST',
	'UNITED',
	'GLOBAL',
	'ALPHA',
	'APEX',
	'BEST',
	'STAR',
	'GOLD',
	'BLUE',
	'RED',
	'GREEN',
	'AMERICAN',
	'NATIONAL',
	'EMPIRE',
	'MANHATTAN',
	'BROOKLYN',
	'QUEENS',
	'BRONX',
	'HUDSON',
	'CENTRAL',
	'MIDTOWN',
	'DOWNTOWN',
	'UPTOWN',
	'GRAND',
	'CROWN',
	'PREMIER',
	'CAPITAL',
	'SUMMIT',
	'LIBERTY',
	'LEGACY',
	'VISION',
	'APEX',
	'ALL'
]);

export function managingAgentSlug(name: string): string {
	return (name || '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 80);
}

export function managingAgentHref(
	name: string,
	opts?: {
		office?: ManagingAgentOffice | null;
		bbl?: string | null;
	}
): string {
	const clean = (name || '').trim();
	const slug = managingAgentSlug(clean) || 'managing-agent';
	const params = new URLSearchParams();
	if (clean) params.set('name', clean);
	if (opts?.office?.houseNumber) params.set('house', opts.office.houseNumber);
	if (opts?.office?.zip) params.set('zip', opts.office.zip.slice(0, 5));
	if (opts?.bbl) params.set('bbl', opts.bbl.split('.')[0].trim());
	const qs = params.toString();
	return `/manager/${encodeURIComponent(slug)}${qs ? `?${qs}` : ''}`;
}

export function titleCaseAgentName(raw: string): string {
	return (raw || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bLlp\b/g, 'LLP')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLtd\b(?!\.)/g, 'Ltd.')
		.replace(/\bMgmt\b/g, 'Mgmt.')
		.replace(/\bNy\b/g, 'NY')
		.replace(/\bNyc\b/g, 'NYC')
		.replace(/\bAkam\b/g, 'AKAM')
		.replace(/\bBhs\b/g, 'BHS')
		.replace(/\bFirstservice\b/g, 'FirstService')
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

/**
 * Strips punctuation and legal suffixes (INC, LLC, CORP, NY, etc.) for exact-equivalence matching.
 */
export function normalizeAgentName(raw: string): string {
	return (raw || '')
		.toUpperCase()
		.replace(/&/g, ' AND ')
		.replace(/[^A-Z0-9\s]/g, ' ')
		.replace(LEGAL_SUFFIX_RE, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Strips trailing generic property-management words (Realty, Services, Management, etc.)
 * to produce a high-recall Socrata LIKE stem while avoiding overly broad 1-word stems.
 */
export function extractAgentCoreStem(raw: string): string {
	const norm = normalizeAgentName(raw);
	if (!norm) return '';
	const tokens = norm.split(' ').filter(Boolean);
	if (tokens.length <= 1) return norm;

	// Trim trailing generic PM words while keeping a distinctive root
	const kept = [...tokens];
	while (kept.length > 1 && GENERIC_PM_WORDS.has(kept[kept.length - 1])) {
		const next = kept.slice(0, -1);
		// Don't collapse down to a single short or overly generic NYC word (e.g. "METRO", "ALL", "PARK")
		if (
			next.length === 1 &&
			(next[0].length < 6 || TOO_GENERIC_SINGLE_ROOTS.has(next[0]) || GENERIC_PM_WORDS.has(next[0]))
		) {
			break;
		}
		kept.pop();
	}
	return kept.join(' ');
}

export function normalizeZip5(raw: string | null | undefined): string {
	const digits = (raw || '').replace(/\D/g, '');
	return digits.length >= 5 ? digits.slice(0, 5) : '';
}

export function normalizeHouseNumber(raw: string | null | undefined): string {
	return (raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Character-bigram Dice coefficient (0..1), resilient to transpositions & small typos
 * such as "FIRSTSERVICE RESIDNETIAL" vs "FIRSTSERVICE RESIDENTIAL" (~0.87).
 */
export function diceSimilarity(aRaw: string, bRaw: string): number {
	const a = normalizeAgentName(aRaw).replace(/\s+/g, '');
	const b = normalizeAgentName(bRaw).replace(/\s+/g, '');
	if (!a || !b) return 0;
	if (a === b) return 1;
	if (a.length < 2 || b.length < 2) return 0;

	const bigrams = new Map<string, number>();
	for (let i = 0; i < a.length - 1; i++) {
		const bg = a.slice(i, i + 2);
		bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
	}

	let overlap = 0;
	for (let i = 0; i < b.length - 1; i++) {
		const bg = b.slice(i, i + 2);
		const cnt = bigrams.get(bg) || 0;
		if (cnt > 0) {
			overlap++;
			bigrams.set(bg, cnt - 1);
		}
	}
	return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export function distinctiveTokens(raw: string): string[] {
	return normalizeAgentName(raw)
		.split(' ')
		.filter((t) => t.length >= 2 && !GENERIC_PM_WORDS.has(t));
}

export interface AgentCandidateInput {
	rawName: string;
	houseNumber: string | null;
	streetName: string | null;
	zip: string | null;
	officeDisplay: string | null;
	registrationCount: number;
}

export function isSameOfficeAddress(
	a: { houseNumber?: string | null; zip?: string | null } | null | undefined,
	b: { houseNumber?: string | null; zip?: string | null } | null | undefined
): boolean {
	if (!a || !b) return false;
	const ah = normalizeHouseNumber(a.houseNumber);
	const bh = normalizeHouseNumber(b.houseNumber);
	const az = normalizeZip5(a.zip);
	const bz = normalizeZip5(b.zip);
	return Boolean(ah && bh && az && bz && ah === bh && az === bz);
}

/**
 * Stage-2 pre-filter before sending ambiguous candidates to google/gemini-decision-2.
 * - 'auto_accept': exact legal-suffix-normalized string match (0 AI cost)
 * - 'ambiguous': worth adjudicating with the Decision Model (e.g., shorter/longer variant, typo, same office)
 * - 'reject': completely unrelated
 */
export function preclassifyAgentCandidate(
	seedName: string,
	seedOffice: { houseNumber?: string | null; zip?: string | null } | null,
	cand: AgentCandidateInput
): 'auto_accept' | 'ambiguous' | 'reject' {
	const seedNorm = normalizeAgentName(seedName);
	const candNorm = normalizeAgentName(cand.rawName);
	if (!seedNorm || !candNorm) return 'reject';
	if (seedNorm === candNorm) return 'auto_accept';

	const seedCore = extractAgentCoreStem(seedName);
	const candCore = extractAgentCoreStem(cand.rawName);
	if (seedCore && candCore && seedCore === candCore && seedCore.length >= 5) {
		return 'ambiguous';
	}

	const sameAddr = isSameOfficeAddress(seedOffice, cand);
	if (sameAddr) return 'ambiguous';

	const sim = diceSimilarity(seedNorm, candNorm);
	if (sim >= 0.65) return 'ambiguous';

	const seedToks = new Set(distinctiveTokens(seedName));
	const candToks = distinctiveTokens(cand.rawName);
	if (seedToks.size > 0 && candToks.some((t) => t.length >= 4 && seedToks.has(t))) {
		return 'ambiguous';
	}

	return 'reject';
}

/**
 * Deterministic fallback when OpenRouter Decision API is unavailable or times out.
 */
export function fallbackHeuristicAccept(
	seedName: string,
	seedOffice: { houseNumber?: string | null; zip?: string | null } | null,
	cand: AgentCandidateInput
): { accept: boolean; confidence: number } {
	const seedNorm = normalizeAgentName(seedName);
	const candNorm = normalizeAgentName(cand.rawName);
	if (!seedNorm || !candNorm) return { accept: false, confidence: 0 };
	if (seedNorm === candNorm) return { accept: true, confidence: 1 };

	const seedCore = extractAgentCoreStem(seedName);
	const candCore = extractAgentCoreStem(cand.rawName);
	const sameAddr = isSameOfficeAddress(seedOffice, cand);
	const sim = diceSimilarity(seedNorm, candNorm);

	// Exact core stem match (e.g., "ALL AREA REALTY" vs "ALL AREA REALTY SERVICES")
	if (seedCore && candCore && seedCore === candCore && seedCore.length >= 6) {
		return { accept: true, confidence: sameAddr ? 0.96 : 0.88 };
	}

	// Same office address + high bigram similarity (catches typos like FIRSTSERVICE RESIDNETIAL)
	if (sameAddr && sim >= 0.55) {
		return { accept: true, confidence: Math.min(0.95, Math.max(0.76, sim)) };
	}

	// Same office address + shared distinctive root token (e.g., "ALL AREA" at 99 Tulip Ave 11001)
	if (sameAddr) {
		const seedToks = distinctiveTokens(seedName);
		const candToks = new Set(distinctiveTokens(cand.rawName));
		const shared = seedToks.filter((t) => t.length >= 4 && candToks.has(t));
		if (shared.length >= 1 && (shared.length >= 2 || !TOO_GENERIC_SINGLE_ROOTS.has(shared[0]))) {
			return { accept: true, confidence: 0.84 };
		}
	}

	// Very high similarity across branch offices (e.g., "ALL AREA REALTY SERVICES" at 20 Clinton St vs 99 Tulip Ave)
	if (sim >= 0.84) {
		return { accept: true, confidence: sim };
	}

	return { accept: false, confidence: sim * 0.5 };
}

export function classifyManagedBuildingKind(
	bldgClass: string | null | undefined,
	lot: number | null | undefined
): 'coop' | 'condo' | 'rental' | 'mixed' | 'other' {
	const c = (bldgClass || '').trim().toUpperCase();
	if (lot && lot >= 7501) return 'condo';
	if (c.startsWith('R') && c !== 'R9') return 'condo';
	if (c === 'C6' || c === 'C8' || c === 'D0' || c === 'D4' || c === 'R9') return 'coop';
	if (c === 'C7' || c === 'D6' || c === 'D7' || c.startsWith('S') || c.startsWith('K')) return 'mixed';
	if (c.startsWith('C') || c.startsWith('D') || c.startsWith('A') || c.startsWith('B')) return 'rental';
	return 'other';
}
