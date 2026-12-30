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

	return cleanStrayClosingParens(s);
}
