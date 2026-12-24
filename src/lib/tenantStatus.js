/**
 * Canonical NYC storefront tenant lifecycle classification & multi-tenant helpers.
 *
 * Why this exists:
 * NYC DOHMH Restaurant Inspections (43nn-pn8j) ONLY lists currently permitted, active
 * food establishments (closed venues are purged). Newly permitted establishments that
 * have not yet received their first sanitary cycle inspection carry a placeholder
 * `inspection_date` of `1900-01-01T00:00:00.000`.
 *
 * Stripping `1900-*` to `null` and falling back to `status = 'recent'` previously
 * downgraded 1,100+ newly opened NYC restaurants (e.g. Somssi, Son Del North, Noglu)
 * out of Active Businesses and into "Former Tenants", hiding them from the hero strip,
 * tenant era chips, Google Places candidate lookup, and AI Field Note.
 *
 * Every script, API route, and UI view should import these helpers so active,
 * awaiting-inspection, recent, and former tenants stay 100% consistent.
 */

export const EXPLICIT_STOREFRONT_TYPE_RE =
	/\b(restaurant|cafe|coffee|bakery|patisserie|bar|pub|gastropub|tavern|lounge|brewery|winery|bistro|brasserie|trattoria|osteria|izakaya|taqueria|diner|pizzeria|pizza|steakhouse|deli|bagel|donut|ice\s+cream|dessert|juice|tea|sandwich|burger|sushi|ramen|taco|noodle|food|butcher|store|shop|market|supermarket|grocery|convenience|bodega|boutique|pharmacy|drugstore|salon|barber|spa|nail|beauty|tattoo|gym|fitness|yoga|pilates|bank|credit\s+union|dry\s+clean|laundr|florist|flower|bookstore|book\s+store|clothing|shoe|jewelry|optician|eyewear|hardware|pet\s+store|veterinar|dentist|dental|clinic|urgent\s+care|medical|doctor|chiropractor|gallery|art\s+gallery|museum|theater|theatre|cinema|hotel|inn|hostel|club|liquor|wine|thrift|vintage|tailor|shoe\s+repair|locksmith|print\s+shop|shipping|post\s+office|auto\s+repair|car\s+wash|gas\s+station|dispensary|cannabis|smoke|vape)\b/i;

/**
 * Returns true if a Google Places `primaryType` explicitly identifies a ground-floor retail/service storefront.
 * @param {string | null | undefined} primaryType
 * @returns {boolean}
 */
export function hasExplicitStorefrontType(primaryType) {
	return EXPLICIT_STOREFRONT_TYPE_RE.test(String(primaryType || '').trim());
}

const TRAILING_LEGAL_SUFFIX_RE =
	/[,.]?\s+\b(?:inc|incorporated|l\.?l\.?c|corp|corporation|ltd|limited|l\.?p|co|n\.?y)\b\.?(?:\s+(?:i|ii|iii|iv|v|\d{1,2}))?\s*$/i;

const TRAILING_NYC_LOCATION_RE =
	/\s+\b(?:on|at|of)\s+(?:\d+[a-z]?\s+)?(?:[ewns]\.?\s+)?(?:\d+(?:st|nd|rd|th)?\s+|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\s+)?(?:ave(?:nue)?|st(?:reet)?|blvd|boulevard|pl(?:ace)?|rd|road|broadway|bway|pkwy|sq(?:uare)?)\b.*$/i;

const SINGLE_GENERIC_WORD_RE =
	/^(?:deli|delicatessen|pizza|pizzeria|bakery|cafe|coffee|restaurant|bar|grill|kitchen|market|grocery|bodega|cleaners|laundry|laundromat|pharmacy|salon|barber|spa|nails|wine|liquor|store|shop|florist|flower|bank|gym|hotel|gallery)$/i;

const GENERIC_STOREFRONT_TOKENS = new Set([
	'the', 'and', 'of', 'on', 'at', 'in', 'by', 'for', 'to', 'a', 'an', 'n',
	'ny', 'nyc', 'new', 'york', 'manhattan', 'brooklyn', 'queens', 'bronx', 'staten', 'island', 'city',
	'best', 'fine', 'fresh', 'organic', 'natural', 'gourmet', 'express', 'super', 'mini', 'corner',
	'famous', 'original', 'royal', 'classic', 'quality', 'prime', 'choice', 'daily', 'local', 'neighborhood',
	'east', 'west', 'north', 'south', 'e', 'w', 's',
	'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eight', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth',
	'ave', 'avenue', 'st', 'street', 'pl', 'place', 'rd', 'road', 'blvd', 'boulevard', 'broadway', 'bway',
	'food', 'foods', 'corp', 'inc', 'llc', 'ltd', 'co', 'company', 'i', 'ii', 'iii', 'iv', 'v',
	'shop', 'store', 'market', 'mart', 'spot', 'house', 'place', 'center', 'corp',
	'deli', 'delicatessen', 'bodega', 'grocery', 'grocer', 'supermarket', 'convenience',
	'pizza', 'pizzeria', 'cafe', 'coffee', 'bakery', 'bagel', 'bagels', 'grill', 'kitchen',
	'bar', 'pub', 'lounge', 'restaurant', 'diner', 'bistro', 'sushi', 'thai', 'chinese', 'mexican',
	'taco', 'tacos', 'burger', 'burgers', 'chicken', 'seafood', 'wine', 'liquor', 'spirits',
	'smoke', 'vape', 'tobacco', 'candy', 'flower', 'flowers', 'florist',
	'cleaners', 'cleaner', 'laundry', 'laundromat', 'tailor', 'salon', 'barber', 'barbershop',
	'nails', 'nail', 'spa', 'massage', 'pharmacy', 'drugs', 'hardware', 'optical', 'eyewear',
	'dental', 'pet', 'pets', 'gift', 'gifts', 'dollar', 'cents', 'discount', 'station', 'stop'
]);

const PLACEHOLDER_BIZ_NAME_RE =
	/^(?:re-?leased\s+storefront|open\s+storefront|new\s+tenant|redevelopment\s+site|demolished(?:\s*·.*)?)$/i;

/**
 * Returns true if a string is a generic system placeholder rather than a real business name.
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
export function isPlaceholderBusinessName(name) {
	return PLACEHOLDER_BIZ_NAME_RE.test(String(name || '').trim());
}

/**
 * Returns true if a business name contains ONLY generic NYC storefront/category/location words
 * (e.g. "Gourmet Deli Pizza", "Deli And Grocery", "100 Eight Avenue Deli Grocer") with no distinctive brand token.
 * Used to block bogus cross-borough relocation links and brandless OATH respondent stubs.
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
export function isGenericStorefrontName(name) {
	const raw = String(name || '').trim();
	if (!raw) return true;
	const tokens = raw
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	if (tokens.length === 0) return true;
	const distinctive = tokens.filter((t) => {
		if (/^\d+(?:st|nd|rd|th)?$/.test(t)) return false;
		if (GENERIC_STOREFRONT_TOKENS.has(t)) return false;
		return true;
	});
	return distinctive.length === 0;
}

/**
 * Tidy a live Google Places display name by stripping trailing legal suffixes (LLC, Inc., Corp.)
 * and normalizing shouting ALL-CAPS multi-word names (e.g. "COMPADRE FLOWER SHOP LLC" -> "Compadre Flower Shop")
 * while preserving genuine mixed-case names and short acronyms (CVS, B&H, KFC).
 * @param {string | null | undefined} raw
 * @returns {string}
 */
export function cleanPlaceDisplayName(raw) {
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	for (let i = 0; i < 2; i++) {
		const next = s.replace(TRAILING_LEGAL_SUFFIX_RE, '').trim();
		if (next.length >= 2 && next !== s) s = next;
		else break;
	}
	const letters = s.replace(/[^A-Za-z]/g, '');
	const hasLower = /[a-z]/.test(s);
	const words = s.split(/\s+/).filter(Boolean);
	if (!hasLower && letters.length >= 8 && words.length >= 2) {
		s = s
			.toLowerCase()
			.replace(/(^|[\s\-/&(])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
			.replace(/\b(Nyc|Bbq|Cvs|Atm|Usa|Dba|Pj|Ii|Iii)\b/g, (m) => m.toUpperCase())
			.replace(/(?<=\s)\b(Of|And|For|On|At|The)\b(?=\s)/g, (m) => m.toLowerCase());
	}
	return s;
}

/**
 * Fold a business name for accent- and punctuation-insensitive deduplication/matching.
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function foldTenantName(name) {
	return String(name || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function normalizeForTenantMatch(name) {
	let s = String(name || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	for (let i = 0; i < 2; i++) {
		const next = s.replace(TRAILING_LEGAL_SUFFIX_RE, '').trim();
		if (next.length >= 2 && next !== s) s = next;
		else break;
	}
	const withoutAnd = s
		.toLowerCase()
		.replace(/&/g, ' ')
		.replace(/\band\b/g, ' ')
		.replace(/[^a-z0-9]+/g, '');
	const locStripped = s.replace(TRAILING_NYC_LOCATION_RE, '').trim();
	const locWords = locStripped
		.toLowerCase()
		.replace(/&/g, ' ')
		.replace(/\band\b/g, ' ')
		.replace(/[^a-z0-9\s]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	const locCore =
		locStripped !== s &&
		locWords.length > 0 &&
		(locWords.length >= 2 ||
			(locWords[0].length >= 6 && !SINGLE_GENERIC_WORD_RE.test(locWords[0])))
			? locWords.join('')
			: '';
	return { full: withoutAnd, locCore };
}

const GENERIC_VENUE_MODIFIER_WORDS = new Set([
	'the',
	'a',
	'an',
	'of',
	'at',
	'on',
	'in',
	'by',
	'nyc',
	'ny',
	'new',
	'york',
	'manhattan',
	'brooklyn',
	'queens',
	'bronx',
	'chelsea',
	'soho',
	'tribeca',
	'midtown',
	'village',
	'east',
	'west',
	'north',
	'south',
	'uptown',
	'downtown',
	'restaurant',
	'restaurants',
	'bar',
	'cafe',
	'caffe',
	'coffee',
	'bakery',
	'bistro',
	'brasserie',
	'osteria',
	'trattoria',
	'pizzeria',
	'pizza',
	'grill',
	'kitchen',
	'pub',
	'tavern',
	'lounge',
	'club',
	'deli',
	'market',
	'grocery',
	'shop',
	'store',
	'house',
	'room',
	'inc',
	'llc',
	'corp',
	'co'
]);

function tokenizeForTenantMatch(name) {
	let s = String(name || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	for (let i = 0; i < 2; i++) {
		const next = s.replace(TRAILING_LEGAL_SUFFIX_RE, '').trim();
		if (next.length >= 2 && next !== s) s = next;
		else break;
	}
	return s
		.toLowerCase()
		.replace(/['’`]/g, '')
		.replace(/&/g, ' ')
		.replace(/\band\b/g, ' ')
		.replace(/[^a-z0-9\s]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
}

function tokensRepresentSameVenue(toksA, toksB) {
	if (toksA.length === 0 || toksB.length === 0) return false;
	const [short, long] = toksA.length <= toksB.length ? [toksA, toksB] : [toksB, toksA];
	if (short.join('') === long.join('')) return true;

	// Check if `short` is a contiguous whole-token subsequence of `long`
	let matchStart = -1;
	for (let i = 0; i <= long.length - short.length; i++) {
		let ok = true;
		for (let j = 0; j < short.length; j++) {
			if (long[i + j] !== short[j]) {
				ok = false;
				break;
			}
		}
		if (ok) {
			matchStart = i;
			break;
		}
	}
	if (matchStart === -1) return false;

	// Multi-token match (e.g. ["gourmet", "deli"] inside ["gourmet", "deli", "pizza"] or ["cucina", "alba"] inside ["cucina", "alba", "nyc"])
	if (short.length >= 2) {
		const shortNonGeneric = short.some((t) => !GENERIC_VENUE_MODIFIER_WORDS.has(t));
		if (shortNonGeneric || short.join('').length >= 7) {
			// For slash-separated multi-venue DBAs, handled before calling this; here allow prefix/suffix match
			return true;
		}
		return false;
	}

	// Single-token match (e.g. "Dante" <-> "Cafe Dante", "Pastis" <-> "Pastis Restaurant"):
	// require a distinctive >= 5-char token AND every extra token in `long` must be a generic venue/location modifier
	// so "Nami" never merges with "Nami Nori", "Mala" never merges with "Mala Project", and "Polo" never merges with "The Polo Bar".
	const tok = short[0];
	if (tok.length < 5 || GENERIC_VENUE_MODIFIER_WORDS.has(tok)) return false;
	const extras = [...long.slice(0, matchStart), ...long.slice(matchStart + short.length)];
	return extras.length > 0 && extras.every((w) => GENERIC_VENUE_MODIFIER_WORDS.has(w));
}

function splitSlashConcepts(raw) {
	const s = String(raw || '').trim();
	if (!/[\/|]/.test(s)) return null;
	const parts = s
		.split(/\s*[\/|]\s*/)
		.map((p) => p.trim())
		.filter((p) => p.length >= 2);
	return parts.length >= 2 ? parts : null;
}

/**
 * Returns true if two business names refer to the same establishment.
 * Uses whole-token / modifier-aware matching (never raw 4-char substring `.includes()`)
 * so "Dame" never merges with "Madame Vo", "Rose" never merges with "Rosemary's", and
 * multi-venue DBAs like "Cucina Alba / Enzo / Accanto" match their lead concept without swallowing sister concepts.
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @returns {boolean}
 */
export function tenantNamesMatch(a, b) {
	const ka = foldTenantName(a);
	const kb = foldTenantName(b);
	if (!ka || !kb) return false;
	if (ka === kb) return true;

	const na = normalizeForTenantMatch(a);
	const nb = normalizeForTenantMatch(b);
	if (na.full && nb.full && na.full === nb.full) return true;

	// If one is a slash-delimited multi-venue DBA ("Cucina Alba / Enzo / Accanto"), compare the single
	// venue only against the lead concept ("Cucina Alba") so sister venues ("Enzo", "Accanto") stay distinct.
	const slashA = splitSlashConcepts(a);
	const slashB = splitSlashConcepts(b);
	if (slashA && !slashB) return tenantNamesMatch(slashA[0], b);
	if (slashB && !slashA) return tenantNamesMatch(a, slashB[0]);

	const toksA = tokenizeForTenantMatch(a);
	const toksB = tokenizeForTenantMatch(b);
	if (tokensRepresentSameVenue(toksA, toksB)) return true;

	const ca = na.locCore || na.full;
	const cb = nb.locCore || nb.full;
	if ((na.locCore || nb.locCore) && ca.length >= 6 && cb.length >= 6) {
		if (ca === cb) return true;
		const locToksA = na.locCore ? tokenizeForTenantMatch(String(a || '').replace(TRAILING_NYC_LOCATION_RE, '')) : toksA;
		const locToksB = nb.locCore ? tokenizeForTenantMatch(String(b || '').replace(TRAILING_NYC_LOCATION_RE, '')) : toksB;
		if (tokensRepresentSameVenue(locToksA, locToksB)) return true;
	}
	return false;
}

/**
 * Returns true if two business names refer to the same establishment, combining
 * deterministic normalization (`tenantNamesMatch`) with transitive equivalence pairs
 * confirmed by Decision 2 (`resolution.sameBusinessPairs`).
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @param {{ sameBusinessPairs?: Array<[string, string]> } | null | undefined} [resolution]
 * @returns {boolean}
 */
export function areTenantsEquivalent(a, b, resolution) {
	if (tenantNamesMatch(a, b)) return true;
	const pairs = resolution?.sameBusinessPairs;
	if (!Array.isArray(pairs) || pairs.length === 0) return false;
	const ka = foldTenantName(a);
	const kb = foldTenantName(b);
	if (!ka || !kb) return false;

	// Small BFS over confirmed equivalence pairs (at most ~10 pairs per building)
	const visited = new Set([ka]);
	const queue = [String(a || '')];
	while (queue.length > 0) {
		const cur = queue.shift();
		for (const pair of pairs) {
			if (!Array.isArray(pair) || pair.length < 2) continue;
			const [p1, p2] = pair;
			if (!p1 || !p2) continue;
			let next = null;
			if (tenantNamesMatch(cur, p1)) next = p2;
			else if (tenantNamesMatch(cur, p2)) next = p1;
			if (!next) continue;
			if (tenantNamesMatch(next, b)) return true;
			const kn = foldTenantName(next);
			if (kn && !visited.has(kn)) {
				visited.add(kn);
				queue.push(next);
			}
		}
	}
	return false;
}

const HARD_NON_STOREFRONT_PLACE_RE =
	/\b(citi\s*bike|citibike|atm|bitcoin\s*atm|coinstar|redbox|keyme|minute\s*key|amazon\s+locker|amazon\s+hub|ups\s+drop|fedex\s+drop|usps\s+collection|mail\s*box|bus\s*stop|bus\s*station|subway\s*station|ev\s*charging|parking\s*meter|bathroom|bathrooms|restroom|restrooms|toilet|toilets|washroom)\b/i;

/**
 * Lookup a Decision 2 ground-floor storefront verdict for a live Google Place, if evaluated.
 * @param {{ name?: string | null }} place
 * @param {{ placeStorefrontVerdicts?: Record<string, boolean> } | null | undefined} [resolution]
 * @returns {boolean | null}
 */
export function lookupPlaceStorefrontVerdict(place, resolution) {
	const verdicts = resolution?.placeStorefrontVerdicts;
	if (!verdicts || typeof verdicts !== 'object') return null;
	const rawName = String(place?.name || '').trim();
	if (!rawName) return null;
	if (typeof verdicts[rawName] === 'boolean') return verdicts[rawName];
	const cleanName = cleanPlaceDisplayName(rawName);
	if (cleanName && typeof verdicts[cleanName] === 'boolean') return verdicts[cleanName];
	const targetKey = foldTenantName(rawName);
	for (const [k, v] of Object.entries(verdicts)) {
		if (typeof v === 'boolean' && foldTenantName(k) === targetKey) return v;
	}
	return null;
}

/**
 * Determines whether a live Google Place should be treated as a real walk-in ground-floor storefront.
 * When Decision 2 has explicitly evaluated the place (`resolution.placeStorefrontVerdicts`), its
 * calibrated verdict is authoritative (subject to OPERATIONAL status and hard infrastructure blocks);
 * otherwise falls back cleanly to the deterministic check + explicit storefront type regex.
 * @param {any} place
 * @param {{ placeStorefrontVerdicts?: Record<string, boolean> } | null | undefined} [resolution]
 * @param {(p: any) => boolean} [fallbackCheck]
 * @returns {boolean}
 */
export function isPlaceVerifiedGroundFloor(place, resolution, fallbackCheck) {
	if (!place || place.businessStatus !== 'OPERATIONAL') return false;
	const rawName = String(place.name || '').trim();
	if (!rawName || HARD_NON_STOREFRONT_PLACE_RE.test(rawName)) return false;

	const verdict = lookupPlaceStorefrontVerdict(place, resolution);
	if (verdict !== null) return verdict;

	const check =
		fallbackCheck || ((p) => p?.businessStatus === 'OPERATIONAL' && Boolean(p?.isGroundFloorRetail));
	if (!check(place)) return false;
	return (place.reviewCount ?? 0) >= 3 || hasExplicitStorefrontType(place.primaryType);
}

/**
 * Returns true if Decision 2 explicitly rejected a former tenant's cross-neighborhood relocation link
 * (e.g. generic NYC bodega name matched across boroughs).
 * @param {string | null | undefined} tenantName
 * @param {{ relocationVerdicts?: Record<string, boolean> } | null | undefined} [resolution]
 * @returns {boolean}
 */
export function isRelocationSuppressedByResolution(tenantName, resolution) {
	const verdicts = resolution?.relocationVerdicts;
	if (!verdicts || typeof verdicts !== 'object') return false;
	const raw = String(tenantName || '').trim();
	if (!raw) return false;
	if (verdicts[raw] === false) return true;
	const targetKey = foldTenantName(raw);
	for (const [k, v] of Object.entries(verdicts)) {
		if (v === false && foldTenantName(k) === targetKey) return true;
	}
	return false;
}

/**
 * Returns true if a raw Socrata/DOHMH date is the 1900-01-01 uninspected placeholder.
 * @param {string | null | undefined} raw
 * @returns {boolean}
 */
export function isDohmhPlaceholderDate(raw) {
	return String(raw || '').trim().startsWith('1900');
}

/**
 * Parse a real YYYY-MM-DD date from DOHMH, returning null for blanks and 1900-* placeholders.
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function parseRealDohmhDate(raw) {
	const s = String(raw || '').trim().slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith('1900')) return null;
	return s;
}

/**
 * Classify a NYC DOHMH (43nn-pn8j) establishment row.
 *
 * Rules:
 * - Placeholder `1900-01-01` (or blank inspection date on a live DOHMH permit):
 *   `status: 'active'`, `awaitingInspection: true` (newly permitted / awaiting first grade).
 * - Real inspection date within the last ~2 calendar years (e.g. >= 2024 in 2026):
 *   `status: 'active'`, `awaitingInspection: false`.
 * - Older real inspection date on an active DOHMH permit:
 *   `status: 'recent'`, `awaitingInspection: false` (still NOT `'former'`).
 *
 * @param {{
 *   firstDateRaw?: string | null;
 *   lastDateRaw?: string | null;
 *   gradeDateRaw?: string | null;
 *   nowYear?: number;
 * }} input
 */
export function classifyDohmhTenant(input) {
	const nowYear = input.nowYear || new Date().getFullYear();
	const activeFloorYear = Math.max(2024, nowYear - 2);

	const firstDate = parseRealDohmhDate(input.firstDateRaw);
	const lastDate = parseRealDohmhDate(input.lastDateRaw);
	const gradeDate = parseRealDohmhDate(input.gradeDateRaw);

	const awaitingInspection =
		!lastDate &&
		(isDohmhPlaceholderDate(input.lastDateRaw) ||
			isDohmhPlaceholderDate(input.firstDateRaw) ||
			!String(input.lastDateRaw || '').trim());

	if (awaitingInspection) {
		return {
			status: /** @type {'active'} */ ('active'),
			firstDate: null,
			lastDate: null,
			gradeDate: null,
			awaitingInspection: true
		};
	}

	const lastYear = lastDate ? parseInt(lastDate.slice(0, 4), 10) : 0;
	const status = /** @type {'active' | 'recent'} */ (lastYear >= activeFloorYear ? 'active' : 'recent');

	return {
		status,
		firstDate,
		lastDate,
		gradeDate,
		awaitingInspection: false
	};
}

/**
 * Compact single-character status code for static/data/nyc-tenants-index.json DOHMH rows.
 * Both recently inspected AND newly registered (`1900-01-01`) DOHMH establishments get `'a'`.
 *
 * @param {string | null | undefined} lastDateRaw
 * @param {number} [nowYear]
 * @returns {'a' | 'r'}
 */
export function compactDohmhStatusCode(lastDateRaw, nowYear) {
	const { status } = classifyDohmhTenant({ lastDateRaw, nowYear });
	return status === 'active' ? 'a' : 'r';
}

/**
 * Detect whether an already-built DOHMH tenant record represents an active restaurant
 * awaiting its first sanitary inspection (works for both explicit `awaitingInspection: true`
 * and legacy/cached rows with `source === 'DOHMH' && !lastDate && !firstDate`).
 *
 * @param {{ source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }} t
 * @returns {boolean}
 */
export function isAwaitingInspectionDohmh(t) {
	if (!t || t.source !== 'DOHMH') return false;
	if (t.awaitingInspection) return true;
	return !t.lastDate && !t.firstDate;
}

/**
 * Normalize a tenant's effective lifecycle status (self-heals any stale cached DOHMH
 * uninspected row whose stored status was `'recent'`).
 *
 * @param {{ source?: string; status?: 'active' | 'recent' | 'former'; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }} t
 * @returns {'active' | 'recent' | 'former'}
 */
export function effectiveTenantStatus(t) {
	if (isAwaitingInspectionDohmh(t)) return 'active';
	return t?.status || 'former';
}

const GENERIC_PLACE_CANDIDATE_RE =
	/^(?:new\s+|ground-floor\s+|commercial\s+|retail\s+|restaurant\b|storefront\b|renovation\b)/i;

/**
 * Returns true if a business name is a concrete named business worth querying in Google Places.
 * @param {string | null | undefined} label
 * @returns {boolean}
 */
export function isNamedBusinessCandidate(label) {
	const clean = String(label || '').trim();
	if (clean.length < 3) return false;
	return !GENERIC_PLACE_CANDIDATE_RE.test(clean);
}

/**
 * Select prioritized business names to query via Google Places Text Search for a building.
 * Ensures newly opened / awaiting-inspection DOHMH restaurants (like Somssi) and searched
 * tenants are never dropped behind a single anchor tenant on multi-storefront lots.
 *
 * @param {{
 *   tenants?: Array<{ name: string; source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }>;
 *   openingLabel?: string | null;
 *   focusedTenant?: string | null;
 *   maxCandidates?: number;
 * }} opts
 * @returns {string[]}
 */
export function selectPlacesCandidateNames(opts) {
	const maxCandidates = opts.maxCandidates ?? 4;
	const out = [];
	const seen = [];

	const push = (raw) => {
		if (out.length >= maxCandidates) return;
		const clean = String(raw || '').trim();
		if (!isNamedBusinessCandidate(clean)) return;
		if (seen.some((s) => tenantNamesMatch(s, clean))) return;
		seen.push(clean);
		out.push(clean);
	};

	if (opts.focusedTenant) push(opts.focusedTenant);
	if (opts.openingLabel) push(opts.openingLabel);

	const tenants = opts.tenants || [];

	// 1. Newly registered / awaiting-inspection DOHMH restaurants first (most likely to be missed by generic Nearby Search or misclassified)
	for (const t of tenants) {
		if (isAwaitingInspectionDohmh(t)) push(t.name);
	}

	// 2. Active DOHMH / Dining Out / NYS Ag / OCM hospitality & retail tenants
	const activePriority = (t) => {
		if (t.source === 'DOHMH') return 0;
		if (t.source === 'DINING_OUT' || t.source === 'OCM') return 1;
		if (t.source === 'NYS_AG') return 2;
		if (t.source === 'DCWP') return 3;
		return 4;
	};
	const activeTenants = tenants
		.filter((t) => effectiveTenantStatus(t) === 'active' && !isAwaitingInspectionDohmh(t))
		.sort((a, b) => activePriority(a) - activePriority(b));

	for (const t of activeTenants) {
		push(t.name);
	}

	return out;
}

const ANCILLARY_DCWP_CATEGORY_RE =
	/\b(electronic\s+cigarette|tobacco|stoop\s+line|newsstand|games\s+cafe|sidewalk\s+cafe)\b/i;

const CORPORATE_ENTITY_NAME_RE =
	/\b(corp\.?|corporation|l\.?l\.?c\.?|inc\.?|ltd\.?|holdings|hospitality|management|mgmt|enterprises?|ventures|group|associates|partners)\b/i;

const CITY_SOURCE_AUTHORITY = {
	DOHMH: 0,
	DINING_OUT: 1,
	OCM: 1,
	NYS_AG: 2,
	DCWP: 3,
	SLA_ACTIVE: 4,
	GOOGLE_PLACES: 5,
	OATH: 6
};

function mergeTenantDates(a, b) {
	const firstDate =
		a.firstDate && b.firstDate
			? a.firstDate < b.firstDate
				? a.firstDate
				: b.firstDate
			: b.firstDate || a.firstDate || null;
	const lastDate =
		a.lastDate && b.lastDate
			? a.lastDate > b.lastDate
				? a.lastDate
				: b.lastDate
			: b.lastDate || a.lastDate || null;
	return { firstDate, lastDate };
}

/**
 * Partition & enrich a building's tenants for UI display:
 * - `active`: active city-registered businesses (including awaiting-inspection DOHMH!)
 *   plus verified `OPERATIONAL` ground-floor Google Places not already in city records
 *   (guarded against false-positive upstairs businesses on multi-year DOF-vacant lots).
 * - `recent`: recent non-active city records (e.g. recent OATH citations or older DOHMH permits)
 *   — kept strictly separate from `former` so they never receive a false "former" badge.
 * - `former`: genuinely historical/closed tenants (SLA Archive, Open Restaurants, Sidewalk Café,
 *   inactive DCWP, older OATH, web archive), deduplicated against active tenants and spelling variants.
 *
 * When `resolution` (from Decision 2) is provided, its confirmed `sameBusinessPairs`,
 * `placeStorefrontVerdicts`, and `relocationVerdicts` override regex-only heuristics.
 *
 * @template {Record<string, any>} T
 * @template {Record<string, any>} P
 * @param {{
 *   tenants: T[];
 *   livePlaces?: P[];
 *   isGroundFloorPlace?: (p: P) => boolean;
 *   resolution?: {
 *     sameBusinessPairs?: Array<[string, string]>;
 *     placeStorefrontVerdicts?: Record<string, boolean>;
 *     relocationVerdicts?: Record<string, boolean>;
 *   } | null;
 *   latestDofVacant?: number;
 *   latestDofOccupied?: number;
 *   consecutiveVacantYears?: number;
 *   reconciledReopened?: boolean;
 * }} opts
 */
export function partitionBuildingTenants(opts) {
	const tenants = opts.tenants || [];
	const livePlaces = opts.livePlaces || [];
	const resolution = opts.resolution || null;
	const checkGroundFloor =
		opts.isGroundFloorPlace || ((p) => p?.businessStatus === 'OPERATIONAL' && Boolean(p?.isGroundFloorRetail));

	const active = [];
	const recent = [];
	const rawFormer = [];

	// Normalize each tenant once and collapse active duplicates (preferring higher-authority registries)
	for (const raw of tenants) {
		const awaiting = isAwaitingInspectionDohmh(raw);
		const status = effectiveTenantStatus(raw);
		const normalized = awaiting ? { ...raw, status: 'active', awaitingInspection: true } : { ...raw };

		if (status === 'active') {
			const dupIdx = active.findIndex((t) => areTenantsEquivalent(t.name, normalized.name, resolution));
			if (dupIdx !== -1) {
				const dup = active[dupIdx];
				const { firstDate, lastDate } = mergeTenantDates(dup, normalized);
				const dupRank = CITY_SOURCE_AUTHORITY[dup.source] ?? 9;
				const normRank = CITY_SOURCE_AUTHORITY[normalized.source] ?? 9;
				const primary = normRank < dupRank ? { ...normalized } : { ...dup };
				const secondary = normRank < dupRank ? dup : normalized;
				primary.firstDate = firstDate;
				primary.lastDate = lastDate;
				if (!primary.healthGrade && secondary.healthGrade) {
					primary.healthGrade = secondary.healthGrade;
					primary.healthGradeDate = secondary.healthGradeDate ?? null;
				}
				if (!primary.address && secondary.address) primary.address = secondary.address;
				const mergedAddrs = [
					...(Array.isArray(primary.addresses) ? primary.addresses : primary.address ? [primary.address] : []),
					...(Array.isArray(secondary.addresses) ? secondary.addresses : secondary.address ? [secondary.address] : [])
				].filter(Boolean);
				if (mergedAddrs.length > 0) primary.addresses = [...new Set(mergedAddrs)];
				active[dupIdx] = primary;
			} else {
				active.push(normalized);
			}
		} else if (status === 'recent') {
			const dupInActive = active.some((t) => areTenantsEquivalent(t.name, normalized.name, resolution));
			const dupInRecent = recent.some((t) => areTenantsEquivalent(t.name, normalized.name, resolution));
			if (!dupInActive && !dupInRecent) {
				recent.push(normalized);
			}
		} else {
			rawFormer.push(normalized);
		}
	}

	// Guardrail: on all-vacant multi-year DOF buildings, do NOT auto-promote unverified Google Places
	// pins into active ground-floor tenants (prevents upstairs salons/gyms from masquerading as open retail).
	const isMultiYearAllVacant =
		(opts.latestDofVacant ?? 0) > 0 &&
		(opts.latestDofOccupied ?? 0) === 0 &&
		(opts.consecutiveVacantYears ?? 0) >= 2 &&
		!opts.reconciledReopened;

	if (livePlaces.length > 0) {
		for (const p of livePlaces) {
			const rawName = String(p.name || '').trim();
			const name = cleanPlaceDisplayName(rawName);
			if (!name) continue;

			// Always allow matching an already-active city tenant (e.g. enriching rating/reviews or
			// demoting stale SLA/DCWP licenses when Google Maps confirms CLOSED_PERMANENTLY).
			const existingActiveIdx = active.findIndex(
				(t) =>
					areTenantsEquivalent(t.name, name, resolution) ||
					areTenantsEquivalent(t.name, rawName, resolution)
			);
			const existingActive = existingActiveIdx !== -1 ? active[existingActiveIdx] : null;
			const placeVerified = isPlaceVerifiedGroundFloor(p, resolution, checkGroundFloor);

			if (existingActive) {
				if (p.businessStatus === 'CLOSED_PERMANENTLY') {
					// Stale SLA_ACTIVE / DCWP licenses often stay active 6-18 months after closure.
					if (existingActive.source === 'SLA_ACTIVE' || existingActive.source === 'DCWP') {
						const [demoted] = active.splice(existingActiveIdx, 1);
						rawFormer.push({ ...demoted, status: 'former' });
					}
					continue;
				}
				if (p.businessStatus !== 'OPERATIONAL') continue;
				// Enrich existing active city tenant with live rating/reviews and doorway address if missing
				if (p.rating != null && existingActive.rating == null) {
					existingActive.rating = p.rating;
					existingActive.reviewCount = p.reviewCount ?? null;
				}
				// Upgrade display name & category to the consumer-facing storefront sign when the city
				// record is an ancillary DCWP license (e.g. "Gourmet Deli On 8th Ave" · Electronic Cigarette
				// Dealer) or an opaque corporate/holding name resolved via Decision 2 ("8th Ave Food Corp").
				const isAncillaryDcwp =
					existingActive.source === 'DCWP' && ANCILLARY_DCWP_CATEGORY_RE.test(existingActive.category || '');
				const isResolvedCorporateAlias =
					!tenantNamesMatch(existingActive.name, name) &&
					(existingActive.source === 'DCWP' ||
						existingActive.source === 'SLA_ACTIVE' ||
						CORPORATE_ENTITY_NAME_RE.test(existingActive.name || ''));
				if ((isAncillaryDcwp || isResolvedCorporateAlias) && (placeVerified || hasExplicitStorefrontType(p.primaryType))) {
					existingActive.name = name;
					if (p.primaryType) existingActive.category = p.primaryType;
				}
				if (p.formattedAddress) {
					const shortAddr = String(p.formattedAddress).split(',')[0].trim();
					if (shortAddr && !existingActive.address) {
						existingActive.address = shortAddr;
					}
					if (shortAddr) {
						const prevAddrs = Array.isArray(existingActive.addresses) ? existingActive.addresses : [];
						if (!prevAddrs.includes(shortAddr)) {
							existingActive.addresses = [...prevAddrs, shortAddr];
						}
					}
				}
				continue;
			}

			// On multi-year all-vacant DOF lots, only admit a new standalone Place when Decision 2
			// explicitly verified it as ground-floor retail (never unverified upstairs pins).
			if (isMultiYearAllVacant && lookupPlaceStorefrontVerdict(p, resolution) !== true) continue;
			if (!placeVerified) continue;

			// If a Google Place matches a 'recent' record, promote it to active!
			const recentIdx = recent.findIndex(
				(t) =>
					areTenantsEquivalent(t.name, name, resolution) ||
					areTenantsEquivalent(t.name, rawName, resolution)
			);
			if (recentIdx !== -1) {
				const promoted = recent.splice(recentIdx, 1)[0];
				const shortAddr = p.formattedAddress ? String(p.formattedAddress).split(',')[0].trim() : '';
				const mergedAddrs = [...(Array.isArray(promoted.addresses) ? promoted.addresses : [])];
				if (shortAddr && !mergedAddrs.includes(shortAddr)) mergedAddrs.push(shortAddr);
				active.push({
					...promoted,
					name: !tenantNamesMatch(promoted.name, name) ? name : promoted.name,
					category: p.primaryType || promoted.category,
					status: 'active',
					rating: p.rating ?? null,
					reviewCount: p.reviewCount ?? null,
					address: promoted.address || shortAddr || null,
					...(mergedAddrs.length > 0 ? { addresses: mergedAddrs } : {})
				});
				continue;
			}

			// Add as active live storefront (avoid duplicates if two Places map to the same entity)
			const shortAddr = p.formattedAddress ? String(p.formattedAddress).split(',')[0].trim() : '';
			active.push({
				name,
				category: p.primaryType || 'Ground-Floor Business',
				source: 'GOOGLE_PLACES',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				healthGrade: null,
				healthGradeDate: null,
				rating: p.rating ?? null,
				reviewCount: p.reviewCount ?? null,
				...(shortAddr ? { address: shortAddr, addresses: [shortAddr] } : {})
			});
		}
	}

	// Prune former records that are merely older OATH/expired-license/corporate variants of a currently
	// active business, inheriting their earlier start date onto the active record; also collapse former
	// spelling variants and suppress Decision-2-rejected generic relocation links.
	const former = [];
	for (const rawF of rawFormer) {
		const f =
			rawF.relocatedTo && isRelocationSuppressedByResolution(rawF.name, resolution)
				? { ...rawF, relocatedTo: null }
				: rawF;
		const activeHit = active.find((a) => areTenantsEquivalent(a.name, f.name, resolution));
		if (activeHit) {
			if (f.firstDate && (!activeHit.firstDate || f.firstDate < activeHit.firstDate)) {
				activeHit.firstDate = f.firstDate;
			}
			continue;
		}
		const dupFormer = former.find((existing) => areTenantsEquivalent(existing.name, f.name, resolution));
		if (dupFormer) {
			const { firstDate, lastDate } = mergeTenantDates(dupFormer, f);
			dupFormer.firstDate = firstDate;
			dupFormer.lastDate = lastDate;
			if (!dupFormer.address && f.address) dupFormer.address = f.address;
			if (!dupFormer.relocatedTo && f.relocatedTo) dupFormer.relocatedTo = f.relocatedTo;
			continue;
		}
		former.push(f);
	}

	// Sort active: DOHMH graded first, then awaiting-inspection DOHMH, then other active registries, then Google Places / DCWP-verified
	const activeRank = (t) => {
		if (t.source === 'DOHMH' && t.healthGrade) return 0;
		if (t.source === 'DOHMH' && t.awaitingInspection) return 1;
		if (t.source === 'DOHMH') return 2;
		if (t.source === 'DINING_OUT' || t.source === 'OCM' || t.source === 'NYS_AG') return 3;
		if (t.source === 'GOOGLE_PLACES' || t.rating != null || (t.reviewCount ?? 0) > 0) return 4;
		return 5;
	};
	active.sort(
		(a, b) =>
			activeRank(a) - activeRank(b) ||
			(b.reviewCount ?? 0) - (a.reviewCount ?? 0) ||
			String(b.lastDate || '').localeCompare(String(a.lastDate || ''))
	);

	// Sort recent & former newest-first
	const byNewest = (a, b) => {
		const da = a.lastDate || a.firstDate || '';
		const db = b.lastDate || b.firstDate || '';
		return db.localeCompare(da);
	};
	recent.sort(byNewest);
	former.sort(byNewest);

	return { active, recent, former };
}

/**
 * Determines whether the AI Field Note MUST run live `:online` web search rather than
 * short-circuiting to the fast local synthesis (or letting the Decision 2 gate skip search).
 *
 * Closes the multi-tenant blind spot where one heavily-reviewed anchor tenant (e.g. Dante)
 * previously caused the Field Note to skip web search even when a second bay had an
 * uninspected new restaurant (e.g. Somssi) or unaccounted storefronts.
 *
 * @param {{
 *   isResidentialOnly?: boolean;
 *   focusAddress?: string | null;
 *   focusedTenant?: string | null;
 *   latestDofRow?: { vacant: number; total: number } | null;
 *   hasPostDofSignal?: boolean;
 *   hasRecentPermit?: boolean;
 *   hasDroppedFiling?: boolean;
 *   livePlaces?: Array<{ name: string; businessStatus: string; isGroundFloorRetail?: boolean; reviewCount?: number | null }>;
 *   isGroundFloorPlace?: (p: any) => boolean;
 *   tenants?: Array<{ name: string; source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }>;
 * }} opts
 * @returns {{ useOnlineSearch: boolean; allowDecisionSkip: boolean; reason: string }}
 */
export function evaluateBriefWebSearchNeed(opts) {
	if (opts.isResidentialOnly) {
		return { useOnlineSearch: true, allowDecisionSkip: false, reason: 'residential' };
	}
	if (opts.focusAddress || opts.focusedTenant) {
		return { useOnlineSearch: true, allowDecisionSkip: false, reason: 'focused_space_or_tenant' };
	}

	const checkGf =
		opts.isGroundFloorPlace || ((p) => p?.businessStatus === 'OPERATIONAL' && Boolean(p?.isGroundFloorRetail));
	const opPlaces = (opts.livePlaces || []).filter((p) => checkGf(p));
	const strongOpPlaces = opPlaces.filter((p) => (p.reviewCount ?? 0) >= 5);

	const tenants = opts.tenants || [];
	const awaitingTenants = tenants.filter((t) => isAwaitingInspectionDohmh(t));
	const hasUnconfirmedNewRestaurant = awaitingTenants.some(
		(t) => !strongOpPlaces.some((p) => tenantNamesMatch(p.name, t.name))
	);
	if (hasUnconfirmedNewRestaurant) {
		return {
			useOnlineSearch: true,
			allowDecisionSkip: false,
			reason: 'awaiting_inspection_restaurant'
		};
	}

	const latest = opts.latestDofRow;
	const activeCityTenants = tenants.filter((t) => effectiveTenantStatus(t) === 'active');

	// Multi-storefront lot where live Places hasn't accounted for all active retail bays yet
	if (
		latest &&
		latest.total >= 2 &&
		strongOpPlaces.length < Math.min(latest.total, 3) &&
		(activeCityTenants.length > strongOpPlaces.length || strongOpPlaces.length < 2)
	) {
		return {
			useOnlineSearch: true,
			allowDecisionSkip: false,
			reason: 'multi_storefront_coverage_gap'
		};
	}

	const steadyConfirmedOpen = Boolean(
		latest &&
			latest.vacant === 0 &&
			!opts.hasPostDofSignal &&
			!opts.hasRecentPermit &&
			!opts.hasDroppedFiling &&
			strongOpPlaces.length > 0
	);

	if (steadyConfirmedOpen) {
		return { useOnlineSearch: false, allowDecisionSkip: false, reason: 'steady_confirmed_open' };
	}

	const allowDecisionSkip = Boolean(
		latest && latest.vacant === 0 && opPlaces.length > 0 && !opts.hasPostDofSignal
	);

	return {
		useOnlineSearch: true,
		allowDecisionSkip,
		reason: 'needs_verification'
	};
}
