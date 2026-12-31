/**
 * Pure 0ms NYC search typo & fuzzy-matching helpers shared between TopBar (client)
 * and /api/business-search (server).
 *
 * Handles:
 * 1. Instant 0ms NYC street & neighborhood typo normalization ("52 gansevort" -> "52 gansevoort",
 *    "188 bleeker st" -> "188 bleecker st", "79 macdugal" -> "79 macdougal")
 * 2. Instant 0ms fuzzy cluster/neighborhood/street matching in TopBar's localClusters dropdown
 *    while preserving exact/substring matches strictly on top.
 */

export interface FuzzyClusterLike {
	name: string;
	borough: string;
	neighborhoods?: string[];
	top_streets?: string[];
	borders?: { summary?: string };
	total_storefronts: number;
}

/**
 * High-frequency NYC street & neighborhood spelling mistakes that trip up NYC GeoSearch
 * and strict substring matchers. Keys are lowercase single words.
 */
const NYC_WORD_TYPOS: Record<string, string> = {
	bleeker: 'bleecker',
	bleekr: 'bleecker',
	gansevort: 'gansevoort',
	gansefort: 'gansevoort',
	gansevoot: 'gansevoort',
	macdugal: 'macdougal',
	mcdugal: 'macdougal',
	mcdougal: 'macdougal',
	greenwhich: 'greenwich',
	grenwich: 'greenwich',
	williamsberg: 'williamsburg',
	wiliamsburg: 'williamsburg',
	williamsburgh: 'williamsburg',
	grammercy: 'gramercy',
	gramarcy: 'gramercy',
	delancy: 'delancey',
	delansy: 'delancey',
	housten: 'houston',
	bowry: 'bowery',
	cortland: 'cortlandt',
	schermerhon: 'schermerhorn',
	schermerhorne: 'schermerhorn',
	kosciusko: 'kosciuszko',
	koscuszko: 'kosciuszko',
	stuyvesent: 'stuyvesant',
	styvesant: 'stuyvesant',
	christofer: 'christopher',
	lafayete: 'lafayette',
	laffayette: 'lafayette',
	woster: 'wooster',
	crosbey: 'crosby',
	merser: 'mercer',
	tribeka: 'tribeca',
	chelse: 'chelsea',
	chelsa: 'chelsea',
	astorya: 'astoria',
	chinaton: 'chinatown',
	midton: 'midtown',
	harlam: 'harlem',
	bushwik: 'bushwick',
	greenpont: 'greenpoint',
	cobbel: 'cobble',
	carrol: 'carroll',
	carol: 'carroll',
	bedstuy: 'bed-stuy',
	nolitta: 'nolita',
	sohoe: 'soho',
	sourth: 'south',
	broudway: 'broadway',
	brodway: 'broadway',
	broadwy: 'broadway',
	lexinton: 'lexington',
	maddison: 'madison',
	amstardam: 'amsterdam',
	columbis: 'columbus',
	flatrion: 'flatiron',
	murry: 'murray',
	kipsbay: 'kips bay',
	sunyside: 'sunnyside',
	woodsyde: 'woodside',
	flusshing: 'flushing',
	ridgwood: 'ridgewood',
	parkslop: 'park slope',
	fortgreen: 'fort greene'
};

/**
 * Normalizes known NYC street & neighborhood typos in-place while preserving house numbers,
 * casing structure, and punctuation so NYC GeoSearch and local matching resolve cleanly in 0ms.
 */
export function normalizeNycAddressTypos(raw: string): {
	normalized: string;
	changed: boolean;
} {
	const trimmed = String(raw || '').trim();
	if (!trimmed) return { normalized: '', changed: false };

	let changed = false;
	const normalized = trimmed.replace(/\b([A-Za-z]{4,})\b/g, (word) => {
		const lower = word.toLowerCase();
		const replacement = NYC_WORD_TYPOS[lower];
		if (!replacement || replacement === lower) return word;
		changed = true;
		// Preserve initial capitalization when the user capitalized the word
		if (word[0] >= 'A' && word[0] <= 'Z') {
			return replacement.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
		}
		return replacement;
	});

	return { normalized, changed };
}

/**
 * Compact Levenshtein edit distance with early exit once `maxDist` is exceeded.
 */
export function boundedLevenshtein(a: string, b: string, maxDist = 3): number {
	if (a === b) return 0;
	const al = a.length;
	const bl = b.length;
	if (Math.abs(al - bl) > maxDist) return maxDist + 1;
	if (al === 0) return bl;
	if (bl === 0) return al;

	let prev = new Array<number>(bl + 1);
	let curr = new Array<number>(bl + 1);
	for (let j = 0; j <= bl; j++) prev[j] = j;

	for (let i = 1; i <= al; i++) {
		curr[0] = i;
		let rowMin = curr[0];
		const ac = a.charCodeAt(i - 1);
		for (let j = 1; j <= bl; j++) {
			const cost = ac === b.charCodeAt(j - 1) ? 0 : 1;
			const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
			curr[j] = v;
			if (v < rowMin) rowMin = v;
		}
		if (rowMin > maxDist) return maxDist + 1;
		[prev, curr] = [curr, prev];
	}
	return prev[bl];
}

export function tokenSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const maxLen = Math.max(a.length, b.length);
	const maxDist = maxLen >= 8 ? 3 : maxLen >= 5 ? 2 : 1;
	const d = boundedLevenshtein(a, b, maxDist);
	if (d > maxDist) return 0;
	return 1 - d / maxLen;
}

/**
 * Instant 0ms local matcher across all NYC clusters, neighborhoods, boroughs & top streets.
 * Exact / substring matches always outrank fuzzy matches so clean queries behave identically
 * to before, while misspelled queries ("bleeker", "gansevort", "williamsberg", "greenwhich")
 * seamlessly surface the intended corridor or neighborhood.
 */
export function matchLocalClustersFuzzy<T extends FuzzyClusterLike>(
	rawQuery: string,
	clusters: readonly T[],
	limit = 4
): Array<{ c: T; matchedStreet: string | null; fuzzyCorrected: boolean }> {
	const rawTrim = String(rawQuery || '').trim();
	if (rawTrim.length < 2) return [];

	const { normalized, changed } = normalizeNycAddressTypos(rawTrim);
	const q = normalized.toLowerCase();
	const tokens = q.split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return [];

	const scored: Array<{
		c: T;
		score: number;
		matchedStreet: string | null;
		fuzzyCorrected: boolean;
	}> = [];

	for (const c of clusters) {
		const nameL = c.name.toLowerCase();
		const boroL = c.borough.toLowerCase();
		const hoods = (c.neighborhoods || []).join(' ').toLowerCase();
		const streets = (c.top_streets || []).map((s) => s.toLowerCase());
		const borders = c.borders?.summary?.toLowerCase() || '';
		const hay = `${nameL} ${boroL} ${hoods} ${streets.join(' ')} ${borders}`;

		// Fast path: exact substring match on every token (100% identical to original TopBar behavior)
		if (tokens.every((t) => hay.includes(t))) {
			let score = 0;
			let matchedStreet: string | null = null;
			if (nameL.startsWith(q)) score += 120;
			else if (nameL.includes(q)) score += 80;
			if (hoods.includes(q)) score += 45;
			for (let i = 0; i < streets.length; i++) {
				if (streets[i].includes(q)) {
					score += 55 - i * 4;
					if (!matchedStreet) matchedStreet = c.top_streets?.[i] ?? null;
				}
			}
			if (boroL === q) score += 20;
			score += Math.min(20, c.total_storefronts / 40);
			scored.push({ c, score, matchedStreet, fuzzyCorrected: changed });
			continue;
		}

		// Fuzzy rescue path (only for tokens >= 4 chars so short prefixes never create noise)
		if (q.length < 4) continue;
		const hayWords = hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
		let simSum = 0;
		let allMatched = true;
		let matchedStreet: string | null = null;

		for (const tok of tokens) {
			if (hay.includes(tok)) {
				simSum += 1;
				continue;
			}
			if (tok.length < 4) {
				allMatched = false;
				break;
			}
			let best = 0;
			for (const w of hayWords) {
				// Avoid matching totally unrelated prefixes when first letter & second letter both differ on short words
				if (tok.length <= 5 && w[0] !== tok[0] && w[1] !== tok[1]) continue;
				const sim = tokenSimilarity(tok, w);
				if (sim > best) best = sim;
				if (best >= 0.92) break;
			}
			const minThreshold = tok.length >= 7 ? 0.72 : 0.75;
			if (best < minThreshold) {
				allMatched = false;
				break;
			}
			simSum += best;
		}

		if (!allMatched) continue;

		// Identify if a specific top street fuzzy-matched
		for (let i = 0; i < streets.length; i++) {
			const sWords = streets[i].split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
			const hit = tokens.some(
				(tok) =>
					streets[i].includes(tok) ||
					(tok.length >= 4 && sWords.some((w) => tokenSimilarity(tok, w) >= 0.75))
			);
			if (hit) {
				matchedStreet = c.top_streets?.[i] ?? null;
				break;
			}
		}

		const avgSim = simSum / tokens.length;
		const score = Math.round(avgSim * 62) + Math.min(12, c.total_storefronts / 50);
		scored.push({ c, score, matchedStreet, fuzzyCorrected: true });
	}

	return scored
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map(({ c, matchedStreet, fuzzyCorrected }) => ({ c, matchedStreet, fuzzyCorrected }));
}
