import type { BuildingLivePlace } from './types';

export type ProseLinkKind = 'building' | 'block' | 'cluster' | 'business' | 'maps' | 'district';

export interface ProseLinkTarget {
	/** Canonical key for deduplicating first-mention links */
	key: string;
	/** Strings/aliases to match in prose (case-insensitive, word-boundary safe) */
	aliases: string[];
	href: string;
	external?: boolean;
	title?: string;
	kind: ProseLinkKind;
	/** Higher priority wins on exact same-length tie */
	priority?: number;
}

export type ProseToken =
	| { type: 'text'; text: string }
	| {
			type: 'link';
			text: string;
			href: string;
			external: boolean;
			title: string;
			kind: ProseLinkKind;
	  };

const AGGREGATOR_DOMAIN_RE =
	/(?:^|\.)(?:yelp\.com|mapquest\.com|yellowpages\.com|tripadvisor\.com|foursquare\.com|locu\.com|menupages\.com|seamless\.com|grubhub\.com|doordash\.com|ubereats\.com|postmates\.com|allmenus\.com|restaurantguru\.com|singleplatform\.com|groupon\.com|opentable\.com|resy\.com|zomato\.com|facebook\.com|google\.com|goo\.gl|nytimes\.com|eater\.com|timeout\.com|theinfatuation\.com|gothamist\.com|patch\.com|ny\.eater\.com|commercialobserver\.com|therealdeal\.com|crainsnewyork\.com|wikipedia\.org|reddit\.com|streeteasy\.com|loopnet\.com|crexi\.com|zillow\.com|propertyshark\.com|nyc\.gov|justfix\.org)$/i;

const GENERIC_BIZ_WORDS = new Set([
	'the',
	'and',
	'nyc',
	'new',
	'york',
	'bar',
	'cafe',
	'coffee',
	'grill',
	'kitchen',
	'deli',
	'market',
	'shop',
	'store',
	'bakery',
	'pizza',
	'wine',
	'pub',
	'salon',
	'spa',
	'llc',
	'inc',
	'corp',
	'restaurant',
	'bistro',
	'lounge',
	'house',
	'club',
	'studio'
]);

export function formatCleanDomain(url: string | null | undefined): string {
	if (!url) return '';
	try {
		const u = new URL(url);
		return u.hostname.replace(/^www\./i, '');
	} catch {
		return '';
	}
}

export function isSafeHttpUrl(url: string | null | undefined): boolean {
	if (!url) return false;
	try {
		const u = new URL(url);
		return u.protocol === 'https:' || u.protocol === 'http:';
	} catch {
		return false;
	}
}

/**
 * Direct Google Maps search link for a NYC building (address + borough, falling back to lat/lng).
 */
export function googleMapsBuildingUrl(opts: {
	address?: string | null;
	borough?: string | null;
	zipcode?: string | null;
	lat?: number | null;
	lng?: number | null;
}): string | null {
	const addr = (opts.address || '').trim();
	if (addr && !addr.startsWith('BBL ')) {
		const boro = (opts.borough || 'New York').trim();
		const q = [addr, boro, 'NY', (opts.zipcode || '').trim()].filter(Boolean).join(', ');
		return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
	}
	if (
		typeof opts.lat === 'number' &&
		typeof opts.lng === 'number' &&
		Number.isFinite(opts.lat) &&
		Number.isFinite(opts.lng)
	) {
		return `https://www.google.com/maps/search/?api=1&query=${opts.lat.toFixed(6)},${opts.lng.toFixed(6)}`;
	}
	return null;
}

/**
 * Matches a business name to a verified official website (Google Places `websiteUrl` first,
 * then a clean matching domain from web citations), falling back to Google Maps (`mapsUrl`).
 */
export function resolveBusinessLink(
	businessName: string,
	livePlaces: BuildingLivePlace[] = [],
	citations: Array<{ title: string; url: string }> = []
): {
	href: string;
	websiteUrl: string | null;
	mapsUrl: string | null;
	label: string;
	isOfficialSite: boolean;
} | null {
	const clean = businessName.trim();
	if (!clean || clean.length < 2) return null;
	const fold = (s: string) =>
		s
			.normalize('NFD')
			.replace(/[\u0300-\u036f]/g, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, ' ')
			.trim();
	const target = fold(clean);
	if (!target) return null;

	const place = livePlaces.find((p) => {
		const pn = fold(p.name);
		return pn === target || (pn.length >= 4 && target.length >= 4 && (pn.includes(target) || target.includes(pn)));
	});

	let websiteUrl: string | null =
		place?.websiteUrl && isSafeHttpUrl(place.websiteUrl) ? place.websiteUrl : null;
	const mapsUrl: string | null =
		place?.mapsUrl && isSafeHttpUrl(place.mapsUrl) ? place.mapsUrl : null;

	// Secondary fallback: match an official domain from web citations (skipping news/directories)
	if (!websiteUrl && citations.length > 0) {
		const nameTokens = target
			.split(' ')
			.filter((w) => w.length >= 3 && !GENERIC_BIZ_WORDS.has(w));
		const compactName = target.replace(/\s+/g, '');
		if (nameTokens.length > 0 || compactName.length >= 5) {
			for (const c of citations) {
				if (!isSafeHttpUrl(c.url)) continue;
				const host = formatCleanDomain(c.url).toLowerCase();
				if (!host || AGGREGATOR_DOMAIN_RE.test(host)) continue;
				const hostRoot = host.split('.')[0].replace(/[^a-z0-9]/g, '');
				if (hostRoot.length < 3) continue;
				const strongMatch =
					(compactName.length >= 5 && (hostRoot.includes(compactName) || compactName.includes(hostRoot))) ||
					(nameTokens.length >= 2 && nameTokens.every((t) => hostRoot.includes(t))) ||
					(nameTokens.length === 1 && nameTokens[0].length >= 5 && hostRoot.includes(nameTokens[0]));
				if (strongMatch) {
					websiteUrl = c.url;
					break;
				}
			}
		}
	}

	if (websiteUrl) {
		return {
			href: websiteUrl,
			websiteUrl,
			mapsUrl,
			label: formatCleanDomain(websiteUrl) || 'Official website',
			isOfficialSite: true
		};
	}
	if (mapsUrl) {
		return {
			href: mapsUrl,
			websiteUrl: null,
			mapsUrl,
			label: 'Google Maps',
			isOfficialSite: false
		};
	}
	return null;
}

const ORDINAL_WORDS: Array<[string, string]> = [
	['1st', 'First'],
	['2nd', 'Second'],
	['3rd', 'Third'],
	['4th', 'Fourth'],
	['5th', 'Fifth'],
	['6th', 'Sixth'],
	['7th', 'Seventh'],
	['8th', 'Eighth'],
	['9th', 'Ninth'],
	['10th', 'Tenth'],
	['11th', 'Eleventh'],
	['12th', 'Twelfth']
];

/**
 * Generates clean NYC address/street spelling variants so prose like "581 2nd Ave",
 * "581 Second Avenue", "W 14th Street", or "33rd Street" reliably matches PLUTO/DOF labels.
 */
export function expandStreetVariants(raw: string, includeUnprefixedDir = false): string[] {
	const cleaned = raw.replace(/\s+/g, ' ').trim();
	if (!cleaned || cleaned.length < 3) return [];

	const variants = new Set<string>();
	const add = (s: string) => {
		const t = s.replace(/\s+/g, ' ').trim();
		if (t.length >= 3) variants.add(t);
	};

	const titleLike = cleaned.replace(/\b([A-Za-z]+)\b/g, (m) => {
		if (/^(st|nd|rd|th)$/i.test(m)) return m.toLowerCase();
		return m[0].toUpperCase() + m.slice(1).toLowerCase();
	});
	add(cleaned);
	add(titleLike);

	// Expand/abbreviate suffixes and compass directions
	const seed = [...variants];
	for (const s of seed) {
		// St <-> Street, Ave <-> Avenue, Blvd <-> Boulevard, Pl <-> Place, Pkwy <-> Parkway, Sq <-> Square, Rd <-> Road, Dr <-> Drive, Ln <-> Lane
		add(s.replace(/\bSt\.?$/i, 'Street'));
		add(s.replace(/\bStreet$/i, 'St'));
		add(s.replace(/\bAve\.?$/i, 'Avenue'));
		add(s.replace(/\bAvenue$/i, 'Ave'));
		add(s.replace(/\bBlvd\.?$/i, 'Boulevard'));
		add(s.replace(/\bBoulevard$/i, 'Blvd'));
		add(s.replace(/\bPl\.?$/i, 'Place'));
		add(s.replace(/\bPlace$/i, 'Pl'));
		add(s.replace(/\bPkwy\.?$/i, 'Parkway'));
		add(s.replace(/\bParkway$/i, 'Pkwy'));
		add(s.replace(/\bSq\.?$/i, 'Square'));
		add(s.replace(/\bSquare$/i, 'Sq'));
		add(s.replace(/\bRd\.?$/i, 'Road'));
		add(s.replace(/\bRoad$/i, 'Rd'));
	}

	const afterSuffix = [...variants];
	for (const s of afterSuffix) {
		add(s.replace(/\bW\.?\s+/i, 'West '));
		add(s.replace(/\bWest\s+/i, 'W '));
		add(s.replace(/\bE\.?\s+/i, 'East '));
		add(s.replace(/\bEast\s+/i, 'E '));
		add(s.replace(/\bN\.?\s+/i, 'North '));
		add(s.replace(/\bNorth\s+/i, 'N '));
		add(s.replace(/\bS\.?\s+/i, 'South '));
		add(s.replace(/\bSouth\s+/i, 'S '));
		if (includeUnprefixedDir) {
			// e.g. "E 33rd St" -> also match "33rd St" / "33rd Street" when unambiguous in cluster
			const stripped = s.replace(/^(?:West|East|North|South|W|E|N|S)\.?\s+/i, '');
			if (stripped !== s && /\d+(?:st|nd|rd|th)\b/i.test(stripped)) {
				add(stripped);
			}
		}
	}

	// Ordinal numbers <-> words ("2nd Ave" <-> "Second Ave" / "2 Ave")
	const afterDir = [...variants];
	for (const s of afterDir) {
		for (const [ord, word] of ORDINAL_WORDS) {
			const ordRe = new RegExp(`\\b${ord}\\b`, 'i');
			const wordRe = new RegExp(`\\b${word}\\b`, 'i');
			if (ordRe.test(s)) {
				add(s.replace(ordRe, word));
				add(s.replace(ordRe, ord.replace(/(?:st|nd|rd|th)$/i, '')));
			} else if (wordRe.test(s)) {
				add(s.replace(wordRe, ord));
			}
		}
		// Bare number + St/Ave ("33 St" <-> "33rd St")
		const bareMatch = s.match(/\b(\d{1,3})\s+(St|Street|Ave|Avenue)\b/i);
		if (bareMatch) {
			const n = parseInt(bareMatch[1], 10);
			const suf =
				n % 100 >= 11 && n % 100 <= 13
					? 'th'
					: n % 10 === 1
						? 'st'
						: n % 10 === 2
							? 'nd'
							: n % 10 === 3
								? 'rd'
								: 'th';
			add(s.replace(/\b\d{1,3}\s+(?=St|Street|Ave|Avenue\b)/i, `${n}${suf} `));
		}
	}

	return [...variants];
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordChar(ch: string | undefined): boolean {
	return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

/**
 * Deterministically links the first mention of verified internal entities (buildings, blocks, clusters)
 * and external businesses inside plain prose, with strict overlap & clutter guards.
 */
export function linkifyProse(
	text: string,
	targets: ProseLinkTarget[],
	opts?: { maxInternal?: number; maxExternal?: number }
): ProseToken[] {
	if (!text || targets.length === 0) return text ? [{ type: 'text', text }] : [];

	const maxInternal = opts?.maxInternal ?? 6;
	const maxExternal = opts?.maxExternal ?? 2;

	interface Candidate {
		alias: string;
		aliasLower: string;
		target: ProseLinkTarget;
		regex: RegExp;
	}

	// Deduplicate aliases: longest alias first, then higher priority, then internal before external
	const aliasMap = new Map<string, Candidate>();
	for (const target of targets) {
		if (!target.href) continue;
		for (const rawAlias of target.aliases) {
			const alias = rawAlias.replace(/\s+/g, ' ').trim();
			if (alias.length < 3) continue;
			// Avoid matching single common short words like "Ave" or "New" (allow 3-char punctuated brand names like "Co.")
			if (
				alias.length < 4 &&
				!/^\d/.test(alias) &&
				!(alias.length === 3 && alias.endsWith('.') && target.kind === 'business')
			) {
				continue;
			}
			const aliasLower = alias.toLowerCase();
			const existing = aliasMap.get(aliasLower);
			const prio = target.priority ?? (target.kind === 'building' ? 50 : target.kind === 'business' ? 45 : target.kind === 'block' ? 35 : 30);
			const existingPrio = existing
				? existing.target.priority ??
					(existing.target.kind === 'building'
						? 50
						: existing.target.kind === 'business'
							? 45
							: existing.target.kind === 'block'
								? 35
								: 30)
				: -1;
			if (!existing || prio > existingPrio) {
				// Allow flexible whitespace in matches
				const pattern = escapeRegex(alias).replace(/\\ /g, '\\s+');
				aliasMap.set(aliasLower, {
					alias,
					aliasLower,
					target,
					regex: new RegExp(pattern, 'gi')
				});
			}
		}
	}

	const candidates = [...aliasMap.values()].sort(
		(a, b) =>
			b.alias.length - a.alias.length ||
			(b.target.priority ?? 0) - (a.target.priority ?? 0)
	);

	interface Span {
		start: number;
		end: number;
		text: string;
		target: ProseLinkTarget;
		priority: number;
	}

	const allMatches: Span[] = [];
	for (const cand of candidates) {
		cand.regex.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = cand.regex.exec(text)) !== null) {
			const start = m.index;
			const end = start + m[0].length;
			// Word boundary check so "33rd St" doesn't match inside "133rd St" and "Bar" doesn't match inside "Barber"
			const prevChar = start > 0 ? text[start - 1] : undefined;
			const nextChar = end < text.length ? text[end] : undefined;
			if (isWordChar(prevChar) || isWordChar(nextChar)) continue;
			// Don't match a street name immediately preceded by a house number (e.g. "581 2nd Ave" -> don't link just "2nd Ave")
			if (cand.target.kind === 'block') {
				const prefix = text.slice(Math.max(0, start - 10), start);
				if (/\b\d+[A-Za-z]?(?:-\d+)?\s+$/.test(prefix)) continue;
			}
			allMatches.push({
				start,
				end,
				text: m[0],
				target: cand.target,
				priority: cand.target.priority ?? 0
			});
		}
	}

	if (allMatches.length === 0) return [{ type: 'text', text }];

	// Select non-overlapping spans: earliest start? No — longest match wins at any overlapping position,
	// then earliest occurrence in the text wins for each target key!
	// First sort by start asc, then length desc, then priority desc so we scan left-to-right cleanly,
	// while still preferring a longer match that overlaps a shorter earlier one (e.g. "581 2nd Ave" over "581" or "2nd Ave").
	const byQuality = [...allMatches].sort(
		(a, b) =>
			b.end - b.start - (a.end - a.start) ||
			b.priority - a.priority ||
			a.start - b.start
	);

	// Pick non-overlapping matches prioritizing longer/higher-priority spans,
	// while enforcing first-mention-only per target key by picking the earliest valid span for each key.
	const chosen: Span[] = [];
	const usedKeys = new Set<string>();
	let internalCount = 0;
	let externalCount = 0;

	const overlapsChosen = (s: Span) =>
		chosen.some((c) => s.start < c.end && s.end > c.start);

	// Group by target key first? No, greedy by length ensures "581 2nd Ave" beats "2nd Ave"
	// and within equal length, earliest start wins. Let's sort by length desc, priority desc, start asc,
	// and when a target key has multiple non-overlapping occurrences, prefer the earliest occurrence!
	const bestBySpan: Span[] = [];
	for (const span of byQuality) {
		if (bestBySpan.some((c) => span.start < c.end && span.end > c.start)) continue;
		bestBySpan.push(span);
	}
	bestBySpan.sort((a, b) => a.start - b.start);

	for (const span of bestBySpan) {
		if (usedKeys.has(span.target.key)) continue;
		if (overlapsChosen(span)) continue;
		const isExt = Boolean(span.target.external);
		if (isExt) {
			if (externalCount >= maxExternal) continue;
			externalCount++;
		} else {
			if (internalCount >= maxInternal) continue;
			internalCount++;
		}
		usedKeys.add(span.target.key);
		chosen.push(span);
	}

	if (chosen.length === 0) return [{ type: 'text', text }];
	chosen.sort((a, b) => a.start - b.start);

	const tokens: ProseToken[] = [];
	let cursor = 0;
	for (const span of chosen) {
		if (span.start > cursor) {
			tokens.push({ type: 'text', text: text.slice(cursor, span.start) });
		}
		tokens.push({
			type: 'link',
			text: span.text,
			href: span.target.href,
			external: Boolean(span.target.external),
			title: span.target.title || '',
			kind: span.target.kind
		});
		cursor = span.end;
	}
	if (cursor < text.length) {
		tokens.push({ type: 'text', text: text.slice(cursor) });
	}
	return tokens;
}
