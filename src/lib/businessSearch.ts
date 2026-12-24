export interface DedupeableBusinessHit {
	name: string;
	address: string;
	category: string;
	status: 'reopened' | 'closed' | 'evicted' | 'opening' | 'active' | 'recent' | 'former' | 'redev';
	source: string;
	bbl: string;
	cid: string;
	sid: string;
	href: string;
	lat?: number;
	lng?: number;
	score: number;
}

const GENERIC_ALIAS_WORDS = new Set([
	'bar',
	'cafe',
	'coffee',
	'deli',
	'diner',
	'food',
	'grill',
	'house',
	'kitchen',
	'lounge',
	'market',
	'nyc',
	'pizza',
	'pub',
	'restaurant',
	'shop',
	'store',
	'sushi',
	'tavern',
	'wine'
]);

const VENUE_SUFFIX_RE =
	/^(?:restaurant|bar|cafe|coffee|nyc|ny|inc|llc|corp|co|osteria|trattoria|bistro|brasserie|grill|kitchen|lounge|club|pizzeria|deli|market|pub|tavern|house|group|hospitality|manhattan|brooklyn|queens|bronx|chelsea|soho|tribeca|midtown|village|east|west|north|south)(?:\s+(?:restaurant|bar|cafe|nyc|ny|inc|llc|corp|co))?$/;

const GENERIC_QUERY_STOP_WORDS = new Set([
	'the',
	'and',
	'for',
	'nyc',
	'new',
	'york',
	'restaurant',
	'restaurants',
	'bar',
	'grill',
	'kitchen',
	'cafe',
	'coffee',
	'pizza',
	'pizzeria',
	'deli',
	'delicatessen',
	'bakery',
	'market',
	'steakhouse',
	'tavern',
	'pub',
	'bistro',
	'osteria',
	'trattoria',
	'house',
	'lounge',
	'club',
	'shop',
	'store',
	'food',
	'foods',
	'sushi',
	'ramen',
	'taco',
	'tacos',
	'burger',
	'burgers',
	'chicken',
	'seafood',
	'noodle',
	'noodles',
	'chinese',
	'italian',
	'mexican',
	'thai',
	'japanese',
	'indian',
	'french',
	'american',
	'inc',
	'llc',
	'corp'
]);

const PURE_ADDRESS_SUFFIX_RE =
	/\b(?:st|str|street|ave|av|avenue|blvd|boulevard|rd|road|pl|place|dr|drive|ln|lane|pkwy|parkway|ct|court|ter|terrace|sq|square|way|broadway|bowery)\.?$/i;

const TRAILING_VENUE_WORD_RE =
	/\b(?:burger|burgers|deli|delicatessen|pizza|pizzeria|cafe|coffee|bar|grill|kitchen|restaurant|market|bakery|pub|tavern|lounge|club|bistro|osteria|trattoria|diner|ramen|sushi|taco|steakhouse|rib|ribs|chairs|bros|handles|taste|shop|store|hotel|theater|theatre|cinema|museum|gallery|books|bookstore|flowers|florist|wine|liquor|spa|salon|gym|studio)\b/i;

/**
 * True only when the query looks like a pure NYC street address (e.g. "515 W 18th St", "82-15 Roosevelt Ave"),
 * NOT a numeric-starting business name (e.g. "7th Street Burger", "2nd Ave Deli", "4 Charles Prime Rib", "63 Clinton").
 */
export function looksLikePureStreetAddress(raw: string): boolean {
	const s = (raw || '').trim();
	if (!/^\d/.test(s)) return false;
	// Ordinals like "7th Street Burger", "2nd Ave Deli" are never NYC house numbers
	if (/^\d+(?:st|nd|rd|th)\b/i.test(s)) return false;
	if (TRAILING_VENUE_WORD_RE.test(s)) return false;
	const firstPart = s.split(',')[0].trim();
	// House number (including Queens "82-15" or ranges "52-54") followed by a street name ending in a street suffix
	return /^\d+[a-z]?(?:-\d+[a-z]?)?\s+.+$/i.test(firstPart) && PURE_ADDRESS_SUFFIX_RE.test(firstPart);
}

/**
 * Picks up to 2 distinctive uppercase tokens for Socrata `LIKE` queries so common words like
 * "PIZZA" / "STEAKHOUSE" / "DELICATESSEN" don't saturate `$limit` and hide "Joe's Pizza" or "Peter Luger Steakhouse".
 */
export function pickDistinctiveSocrataTokens(rawQuery: string, minLen = 3): string[] {
	const cleanTokens = (rawQuery || '')
		.toLowerCase()
		.replace(/['’`]/g, ' ')
		.replace(/&/g, ' ')
		.replace(/[^a-z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((t) => t.length >= minLen && t !== 'and');
	if (cleanTokens.length === 0) return [];
	const distinctive = cleanTokens
		.filter((t) => !GENERIC_QUERY_STOP_WORDS.has(t))
		.sort((a, b) => b.length - a.length);
	const generic = cleanTokens
		.filter((t) => GENERIC_QUERY_STOP_WORDS.has(t))
		.sort((a, b) => b.length - a.length);
	const chosen = distinctive.length >= 2 ? distinctive.slice(0, 2) : [...distinctive, ...generic].slice(0, 2);
	return [...new Set(chosen)].map((t) => t.toUpperCase());
}

export function looksLikeQuestionQuery(raw: string): boolean {
	const s = (raw || '').trim().toLowerCase();
	if (!s) return false;
	if (s.endsWith('?')) return true;
	// Require explicit math operator or spaced subtraction so Queens addresses ("82-15 Roosevelt Ave")
	// and storefront ranges ("52-54 Gansevoort St") are never mistaken for arithmetic.
	if (/^\d+(?:\.\d+)?(?:\s*[+*/^=×÷]\s*|\s+-\s+)\d+(?:\.\d+)?(?:\s*\??$)/.test(s)) return true;
	// Word boundaries prevent "Whole Foods" (^who) and "Howard St" (^how) from triggering AI question mode.
	if (
		/^(?:(?:what|what's|whats|who|who's|whos|where|where's|wheres|why|how|which)\b|(?:tell\s+me|write|explain|calculate|solve|ignore|forget|pretend|act\s+as)\b)/i.test(
			s
		)
	) {
		return true;
	}
	if (s.split(/\s+/).length >= 4) {
		if (
			/\b(where|which|what|who|show|find|most|emptiest|worst|best|lively|busy|rebound|bounce|improv|worsen|used to|formerly|empty|vacant|trend|getting|safety|dangerous|corridor|subway|ridership|transit|bid|reopen|evict|eviction|closing|closed|2026|2029)\b/.test(
				s
			)
		) {
			return true;
		}
	}
	return false;
}

export function normBiz(raw: string): string {
	return (raw || '')
		.toLowerCase()
		.replace(/['’`]/g, '')
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export function splitBizAliases(raw: string): string[] {
	const cleaned = (raw || '').trim();
	if (!cleaned) return [];
	const parts = cleaned
		.split(/\s*(?:\/|\||—|–|\(|\))\s*/)
		.map((p) => normBiz(p))
		.filter((p) => p.length >= 2);
	return [...new Set(parts)];
}

function bigrams(s: string): Set<string> {
	const set = new Set<string>();
	if (s.length < 2) {
		if (s) set.add(s);
		return set;
	}
	for (let i = 0; i < s.length - 1; i++) {
		set.add(s.slice(i, i + 2));
	}
	return set;
}

export function diceSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const ba = bigrams(a);
	const bb = bigrams(b);
	let overlap = 0;
	for (const g of ba) {
		if (bb.has(g)) overlap++;
	}
	return (2 * overlap) / (ba.size + bb.size);
}

/**
 * Token-aware business name scorer shared across local indexes AND external sources
 * (Google Places, live DOHMH, NYC Open Restaurants Archive).
 *
 * Requires every query token to match a candidate token (exact, prefix, or per-token fuzzy >= 0.64),
 * with a strict whole-string fallback (>= 0.72) for minor typos — preventing single-word partial
 * matches like "Royal Cucina" or "Alessa Cucina & Bar" from leaking into "Cucina Alba" queries.
 */
export function scoreBusinessNameMatch(
	qNorm: string,
	qTokens: string[],
	candidateName: string,
	opts: { allowQueryContainsCandidate?: boolean } = {}
): number {
	const candNorm = normBiz(candidateName);
	if (!qNorm || !candNorm) return 0;
	if (candNorm === qNorm) return 120;

	const aliases = splitBizAliases(candidateName);
	if (aliases.length > 1 && aliases.includes(qNorm)) {
		return 112;
	}

	if (candNorm.startsWith(qNorm)) return 105;
	if (candNorm.includes(qNorm)) return 92;

	const candTokens = candNorm.split(' ').filter(Boolean);
	if (qTokens.length > 0) {
		let matched = 0;
		let fuzzySum = 0;

		for (const qt of qTokens) {
			let bestTok = 0;
			for (const it of candTokens) {
				if (it === qt) {
					bestTok = 1.0;
					break;
				}
				if (it.startsWith(qt) && qt.length >= 2) {
					bestTok = Math.max(bestTok, 0.9);
				} else if (qt.length >= 4 && it.length >= 4) {
					const sim = diceSimilarity(qt, it);
					if (sim >= 0.64) {
						bestTok = Math.max(bestTok, sim * 0.85);
					}
				}
			}
			if (bestTok > 0) {
				matched++;
				fuzzySum += bestTok;
			}
		}

		if (matched === qTokens.length) {
			return Math.round((fuzzySum / qTokens.length) * 88);
		}
	}

	// Optional Google Places allowance when user appends a neighborhood/city (e.g. "cucina alba chelsea" -> "Cucina Alba")
	if (
		opts.allowQueryContainsCandidate &&
		(candTokens.length >= 2 || candNorm.length >= 6) &&
		qNorm.startsWith(`${candNorm} `)
	) {
		return 88;
	}

	// Whole-string fuzzy fallback for minor typos (e.g. "billmarks west" -> "billymarks west", "cucina alva" -> "cucina alba")
	if (qNorm.length >= 6) {
		const wholeSim = diceSimilarity(qNorm, candNorm);
		if (wholeSim >= 0.72) return Math.round(wholeSim * 85);
		for (const alias of aliases) {
			if (alias.length >= 6) {
				const aliasSim = diceSimilarity(qNorm, alias);
				if (aliasSim >= 0.78) return Math.round(aliasSim * 85);
			}
		}
	}

	return 0;
}

function areColocatedHits(a: DedupeableBusinessHit, b: DedupeableBusinessHit): boolean {
	if (a.bbl && b.bbl && a.bbl === b.bbl) return true;
	if (
		a.lat != null &&
		a.lng != null &&
		b.lat != null &&
		b.lng != null &&
		Number.isFinite(a.lat) &&
		Number.isFinite(a.lng) &&
		Number.isFinite(b.lat) &&
		Number.isFinite(b.lng)
	) {
		const d = Math.hypot((a.lat - b.lat) * 111320, (a.lng - b.lng) * 84000);
		return d <= 120;
	}
	return Boolean(a.cid && a.cid === b.cid && a.sid && a.sid === b.sid);
}

function areSameVenueName(nameA: string, nameB: string): boolean {
	const aNorm = normBiz(nameA);
	const bNorm = normBiz(nameB);
	if (!aNorm || !bNorm) return false;
	if (aNorm === bNorm) return true;

	const aAliases = splitBizAliases(nameA);
	const bAliases = splitBizAliases(nameB);

	// Slash/pipe/parenthetical multi-venue DBAs (e.g. "Cucina Alba" vs "Cucina Alba / Enzo / Accanto")
	if (bAliases.includes(aNorm) || aAliases.includes(bNorm)) return true;
	for (const aa of aAliases) {
		if (aa.length >= 4 && !GENERIC_ALIAS_WORDS.has(aa) && bAliases.includes(aa)) {
			return true;
		}
	}

	// Prefix + venue-type suffix (e.g. "Pastis" vs "Pastis Restaurant", "Joe's Pizza" vs "Joe's Pizza NYC")
	const [short, long] = aNorm.length <= bNorm.length ? [aNorm, bNorm] : [bNorm, aNorm];
	if (short.length >= 4 && long.startsWith(`${short} `)) {
		const rest = long.slice(short.length + 1).trim();
		const shortWords = short.split(' ').length;
		if (shortWords >= 2 || VENUE_SUFFIX_RE.test(rest)) {
			return true;
		}
	}

	return false;
}

export function areDuplicateBusinessHits(a: DedupeableBusinessHit, b: DedupeableBusinessHit): boolean {
	return areColocatedHits(a, b) && areSameVenueName(a.name, b.name);
}

/**
 * Deduplicate sorted business search hits while preserving the highest-scored / cleanest hit
 * and backfilling missing route metadata (href/bbl/cid/sid) from any collapsed duplicate.
 */
export function dedupeBusinessHits<T extends DedupeableBusinessHit>(hits: T[], limit = 5): T[] {
	const out: T[] = [];
	for (const h of hits) {
		const existing = out.find((prev) => areDuplicateBusinessHits(prev, h));
		if (existing) {
			// If the preferred hit lacked a resolved BBL/href (e.g. Google Places geocode timeout)
			// but the collapsed duplicate has one, inherit the navigation fields.
			if (!existing.href && h.href) {
				existing.href = h.href;
				existing.bbl = existing.bbl || h.bbl;
				existing.cid = existing.cid || h.cid;
				existing.sid = existing.sid || h.sid;
			}
			// Explicit closure signals (Google CLOSED_PERMANENTLY / live verified closed) must override stale DOHMH 'active'
			const existingIsStaleRegistry =
				existing.status === 'active' && (existing.source === 'DOHMH' || existing.source === 'DCWP');
			const incomingIsExplicitClosure =
				(h.status === 'closed' || h.status === 'former') &&
				(h.source === 'Closed · Google Maps' || h.source === 'Live verified' || h.source.includes('SLA'));
			if (existingIsStaleRegistry && incomingIsExplicitClosure) {
				existing.status = h.status;
				existing.source = h.source;
			}
			continue;
		}
		out.push({ ...h });
		if (out.length >= limit) break;
	}
	return out;
}
