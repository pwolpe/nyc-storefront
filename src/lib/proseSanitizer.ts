import { cleanStrayClosingParens } from './buildingTimeline.ts';

/**
 * AGENTS.md Rule #2: All AI commentary must be plain, neutral, and fact-driven —
 * never flowery or brochure phrasing.
 *
 * Enforce deterministically in code (not just via prompt instructions) so LLM drift
 * can never leak clichés into Field Notes, Building Notes, or Timeline Highlights.
 */
export const FLOWERY_CLICHE_RE =
	/\b(?:standing\s+proudly|boasts?\b|boasting\b|nestled\b|vibrant\b|charming\b|bustling\b|timeless\b|beloved\b|iconic\b|rich\s+(?:history|tradition)|long-running\s+tradition)\b/i;

const CLICHE_REPLACEMENTS: Array<[RegExp, string]> = [
	[/\bstanding\s+proudly\b/gi, 'standing'],
	[/\bboasts\b/gi, 'has'],
	[/\bboast\b/gi, 'have'],
	[/\bboasting\b/gi, 'featuring'],
	[/\bnestled\s+(in|on|at|between|along|near|within)\b/gi, 'located $1'],
	[/\bnestled\b/gi, 'located'],
	[/\ba\s+bustling\b/gi, 'a busy'],
	[/\bbustling\b/gi, 'busy'],
	[/\ba\s+vibrant\b/gi, 'an active'],
	[/\bvibrant\b/gi, 'active'],
	[/\ban?\s+charming\b/gi, 'a'],
	[/\bcharming\s+/gi, ''],
	[/\ban?\s+iconic\b/gi, 'a longtime'],
	[/\biconic\b/gi, 'longtime'],
	[/\ba\s+beloved\b/gi, 'a longtime'],
	[/\bbeloved\b/gi, 'longtime'],
	[/\ba\s+timeless\b/gi, 'a long-running'],
	[/\btimeless\b/gi, 'long-running'],
	[/\brich\s+history\b/gi, 'history'],
	[/\brich\s+tradition\b/gi, 'track record'],
	[/\blong-running\s+tradition\b/gi, 'long-running operation']
];

export function detectFloweryCliches(text: string | null | undefined): string[] {
	const s = text || '';
	const matches: string[] = [];
	const re = new RegExp(FLOWERY_CLICHE_RE.source, 'gi');
	let m: RegExpExecArray | null;
	while ((m = re.exec(s)) !== null) {
		matches.push(m[0]);
	}
	return matches;
}

function preserveInitialCap(original: string, replacement: string): string {
	if (!replacement) return '';
	if (original[0] && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
		return replacement[0].toUpperCase() + replacement.slice(1);
	}
	return replacement;
}

const HEADLESS_VERB_BASE: Record<string, string> = {
	reports: 'report',
	notes: 'note',
	shows: 'show',
	states: 'state',
	confirms: 'confirm',
	indicates: 'indicate',
	lists: 'list',
	cites: 'cite',
	records: 'record',
	details: 'detail',
	mentions: 'mention',
	highlights: 'highlight',
	describes: 'describe',
	estimates: 'estimate'
};

const BARE_DOMAIN_OR_NUM_RE = /^(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?|\d+)$/i;

/**
 * Strips inline web-search citation markup (`[domain.com](https://...)`, `[domain.com]`, `[1]`,
 * parenthesized citation links) while preserving non-domain prose link labels (`[Pastis](https://...)`)
 * so stripping citations never deletes grammatical subjects or business names.
 */
export function stripInlineWebCitations(raw: string | null | undefined): string {
	let s = (raw || '')
		.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
		.replace(/\(\s*\[[^\]]+\]\(https?:\/\/[^)]+\)\s*\)/g, '')
		.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, (_, label: string) => {
			const cleanLabel = label.trim();
			if (!cleanLabel || BARE_DOMAIN_OR_NUM_RE.test(cleanLabel)) return '';
			return cleanLabel;
		})
		.replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]*$/g, (_, label: string) => {
			const cleanLabel = label.trim();
			if (!cleanLabel || BARE_DOMAIN_OR_NUM_RE.test(cleanLabel)) return '';
			return cleanLabel;
		})
		.replace(/\[(?:[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\],]*)?(?:\s*,\s*)?)+\]/gi, '')
		.replace(/\[\d+\]/g, '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/\(\s*(?:per|via|from|on|by)?\s*\)/gi, '');

	// Repair sentence-initial attribution phrases whose domain target was stripped ("According to , the building...")
	s = s.replace(
		/(^|[.!?]\s+)(?:according\s+to|as\s+(?:reported|detailed|listed|noted|shown|seen|confirmed|published|cited)\s+(?:by|on|in|via)|per|via)\s*,\s*(\S)/gi,
		(_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`
	);

	// Remove trailing/dangling attribution phrases left before punctuation or end of string
	s = s
		.replace(
			/,?\s*\b(?:as\s+(?:reported|detailed|listed|noted|shown|seen|confirmed|published|cited)\s+(?:by|on|in|via)|matching\s+records\s+(?:on|at|in|via)|according\s+to|tracked\s+via|listed\s+(?:via|on)|reported\s+(?:by|on)|detailed\s+(?:on|in)|found\s+on|shown\s+on|available\s+on|per|via)(?:\s+(?:and|or|&))*\s*(?=[.,;:]|$)/gi,
			''
		)
		.replace(
			/\b(?:tracked\s+via|reported\s+by|listed\s+on|detailed\s+on|per|via)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states|list|lists)\b)/gi,
			''
		)
		.replace(
			/\b(data|records|filings|listings|documents|articles|coverage)\s+(?:from|on)\s+(?=(?:show|shows|indicate|indicates|note|notes|confirm|confirms|report|reports|state|states|list|lists)\b)/g,
			'$1 '
		)
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/(^|[.!?]\s+)[,;:]\s*(\S)/g, (_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`)
		.replace(/,\s*\./g, '.')
		.replace(/,\s*,+/g, ',')
		.replace(/\s+/g, ' ')
		.trim();

	return s;
}

/**
 * Deterministically removes AGENTS.md Rule #2 brochure clichés and stray citation artifacts
 * while preserving grammatical case and spacing.
 */
export function sanitizeFactualProse(text: string | null | undefined): string {
	let s = (text || '').trim();
	if (!s) return '';

	for (const [pattern, replacement] of CLICHE_REPLACEMENTS) {
		s = s.replace(pattern, (matched, ...args) => {
			let out = replacement;
			if (replacement.includes('$1') && typeof args[0] === 'string') {
				out = replacement.replace('$1', args[0]);
			}
			return preserveInitialCap(matched, out);
		});
	}

	// Fix sentence-initial / post-period dangling attribution phrases with comma ("According to , the building...")
	s = s.replace(
		/(^|[.!?]\s+)(?:according\s+to|as\s+(?:reported|detailed|listed|noted|shown|seen|confirmed|published|cited)\s+(?:by|on|in|via)|per|via)\s*,\s*(\S)/gi,
		(_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`
	);

	// Fix headless reporting clauses left when a sentence-subject domain citation was stripped
	// (e.g. "[domain.com] reports that the multi-story..." -> "reports that the multi-story..." -> "The multi-story...")
	s = s
		.replace(
			/(^|[.!?]\s+)(?:reports?|notes?|shows?|states?|confirms?|indicates?|says?|writes?|adds?|details?|found|finds?|mentions?|explains?|lists?|reveals?|highlights?|describes?|estimates?|suggests?)\s+that\s+(\S)/g,
			(_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`
		)
		.replace(
			/(^|[.!?]\s+)(reports|notes|shows|states|confirms|indicates|lists|cites|records|details|mentions|highlights|describes|estimates)\b(?!\s+that\b)/g,
			(_, prefix: string, verb: string) => `${prefix}Available records ${HEADLESS_VERB_BASE[verb] || verb}`
		);

	// Fix dangling prepositions left behind when an inline citation/architect link is stripped mid-sentence
	// (e.g. "built in 1963 by operates under..." -> "built in 1963 and operates under...")
	s = s
		.replace(
			/\b((?:built|constructed|designed|developed|completed|opened|founded)\s+(?:in\s+\d{4}\s+)?)by\s+(?=(?:operates?|is|are|was|were|has|have|features?|spans?|houses?|offers?|includes?|serves?|under)\b)/gi,
			'$1and '
		)
		.replace(/\b(?:by|from|via|per)\s+(?=[.,;:]|\s*$)/gi, '');

	// Fix "a an" / "an a" edge cases if an adjective was removed
	s = s
		.replace(/\b(a)\s+([aeiou][a-z]+)/gi, (_, art: string, word: string) => {
			if (/^(?:uni|use|eur|one|once)/i.test(word)) return `${art} ${word}`;
			return `${art === 'A' ? 'An' : 'an'} ${word}`;
		})
		.replace(/\b(an)\s+([^aeiou\s][a-z]+)/gi, (_, art: string, word: string) => {
			if (/^(?:hour|honest|honor|heir)/i.test(word)) return `${art} ${word}`;
			return `${art === 'An' ? 'A' : 'a'} ${word}`;
		});

	s = s
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/(^|[.!?]\s+)[,;:]\s*(\S)/g, (_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`)
		.replace(/,\s*\./g, '.')
		.replace(/\s+/g, ' ')
		.trim();

	return cleanStrayClosingParens(s);
}

