const ARCHITECT_NOISE_RE =
	/\b(ARCHITECTS?|ASSOCIATES?|ASSOC|SONS?|BROTHERS?|BROS|AND|WITH|PARTNERS?|DESIGNER|BUILDER|BUILDERS|ENGINEER|ENGINEERS|INC|LLC|LLP|PC|CO|COMPANY|FIRM|STUDIO)\b/g;

export function architectSlug(name: string): string {
	return (name || '')
		.toLowerCase()
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\[[^\]]*\]/g, ' ')
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 80);
}

export function architectHref(name: string, bbl?: string | null): string {
	const clean = (name || '').trim();
	const slug = architectSlug(clean) || 'architect';
	const params = new URLSearchParams();
	if (clean) params.set('name', clean);
	if (bbl) params.set('bbl', bbl.split('.')[0].trim());
	const qs = params.toString();
	return `/architect/${encodeURIComponent(slug)}${qs ? `?${qs}` : ''}`;
}

export function normalizeArchitectName(raw: string): string {
	return (raw || '')
		.replace(/\([^)]*\)/g, ' ')
		.replace(/\[[^\]]*\]/g, ' ')
		.toUpperCase()
		.replace(/&/g, ' AND ')
		.replace(/[^A-Z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Extracts a distinctive surname / firm search token for querying LPC's `arch_build` column.
 * E.g. "Emery Roth & Sons" -> "EMERY ROTH", "McKim, Mead & White" -> "MCKIM",
 * "Carrere & Hastings" -> "CARRERE".
 */
export function extractArchitectSearchPhrase(raw: string): string {
	const cleaned = normalizeArchitectName(raw);
	if (!cleaned) return '';
	const core = cleaned.replace(ARCHITECT_NOISE_RE, ' ').replace(/\s+/g, ' ').trim();
	const tokens = core.split(' ').filter((t) => t.length >= 2);
	if (tokens.length === 0) return cleaned;
	if (tokens.length <= 2) return tokens.join(' ');
	// For multi-partner firms like "MCKIM MEAD WHITE", first 2 distinctive names are very specific
	return tokens.slice(0, 2).join(' ');
}

/**
 * Extracts a primary distinctive surname for broader recall (e.g. "Roth, Emery" or "Stein, Cohen & Roth").
 */
export function extractArchitectAnchorSurname(raw: string): string {
	const cleaned = normalizeArchitectName(raw);
	if (!cleaned) return '';
	const core = cleaned.replace(ARCHITECT_NOISE_RE, ' ').replace(/\s+/g, ' ').trim();
	const tokens = core.split(' ').filter((t) => t.length >= 3);
	if (tokens.length === 0) return '';
	// If "FIRST LAST", surname is last token; if "LAST1 LAST2 LAST3" firm, first token is usually lead partner
	return tokens.length === 2 ? tokens[1] : tokens[0];
}

export function isCleanLpcField(val: string | null | undefined): string | null {
	const v = (val || '').trim();
	if (
		!v ||
		v === '0' ||
		/^not\s+determined$/i.test(v) ||
		/^unknown$/i.test(v) ||
		/^none$/i.test(v) ||
		/^n\/a$/i.test(v)
	) {
		return null;
	}
	return v;
}

export function preclassifyArchitectVariant(
	seedName: string,
	candidateRaw: string
): 'auto_accept' | 'ambiguous' | 'reject' {
	const seedNorm = normalizeArchitectName(seedName);
	const candNorm = normalizeArchitectName(candidateRaw);
	if (!seedNorm || !candNorm) return 'reject';
	if (seedNorm === candNorm) return 'auto_accept';
	// Exact containment of full seed name (e.g., "EMERY ROTH" inside "EMERY ROTH & SONS" or "EMERY ROTH (ARCHITECT)")
	if (candNorm.includes(seedNorm) && seedNorm.length >= 6) return 'ambiguous';
	if (seedNorm.includes(candNorm) && candNorm.length >= 6) return 'ambiguous';

	const seedToks = new Set(
		seedNorm
			.replace(ARCHITECT_NOISE_RE, ' ')
			.split(' ')
			.filter((t) => t.length >= 4)
	);
	const candToks = candNorm
		.replace(ARCHITECT_NOISE_RE, ' ')
		.split(' ')
		.filter((t) => t.length >= 4);
	if (candToks.some((t) => seedToks.has(t))) return 'ambiguous';
	return 'reject';
}

export function fallbackArchitectAccept(
	seedName: string,
	candidateRaw: string
): { accept: boolean; confidence: number } {
	const seedNorm = normalizeArchitectName(seedName);
	const candNorm = normalizeArchitectName(candidateRaw);
	if (!seedNorm || !candNorm) return { accept: false, confidence: 0 };
	if (seedNorm === candNorm) return { accept: true, confidence: 1 };
	const rawUpper = (candidateRaw || '').toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
	if ((candNorm.includes(seedNorm) || rawUpper.includes(seedNorm)) && seedNorm.length >= 6) {
		return { accept: true, confidence: 0.9 };
	}
	const seedToks = seedNorm
		.replace(ARCHITECT_NOISE_RE, ' ')
		.split(' ')
		.filter((t) => t.length >= 3);
	const candSet = new Set(
		candNorm
			.replace(ARCHITECT_NOISE_RE, ' ')
			.split(' ')
			.filter((t) => t.length >= 3)
	);
	if (seedToks.length >= 2 && seedToks.every((t) => candSet.has(t))) {
		return { accept: true, confidence: 0.88 };
	}
	return { accept: false, confidence: 0.3 };
}
