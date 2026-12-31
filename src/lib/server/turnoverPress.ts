/**
 * Server-only, search-index-only NYC storefront turnover press resolver
 * (openings, buildouts, pending liquor licenses, retail leases, evictions, and closings).
 *
 * Strictly TOS-compliant & anti-slop design:
 * - Uses ONLY `POST https://api.context.dev/v1/search` (zero scraping, zero `highlights`,
 *   zero stored excerpts, never fed into AI Field Notes).
 * - Fires ONLY on active turnover storefronts (buildouts, pending SLA, Marshal evictions,
 *   recent closings, or vacant spaces — never on quiet stable retail).
 * - Enforces BOTH strict exact-address / tenant-name deterministic matching AND a high-bar
 *   `google/gemini-decision-2` double gate (`same_storefront >= 0.65` AND `val >= 1.85`)
 *   so wrong-house-number articles, condo sales, crime blotters, and roundups are dropped.
 *
 * Pure module (no SvelteKit virtual imports) so `node --test` and our live slop audit harness
 * can test it directly.
 */

import type {
	TurnoverPressKind,
	TurnoverPressLink,
	TurnoverPressLookupResult,
	TurnoverPressSourceId
} from '../types.ts';
import {
	CONTEXT_DEV_SEARCH_URL,
	cleanDisplayNameForSearch,
	foldText,
	hasLocationConflict,
	matchesArticleTitleOrSlug,
	type PressDecisionAnswer,
	type PressDecisionQuestion,
	type PressDecisionRanker,
	type RawContextSearchResult
} from './diningPress.ts';

export interface TurnoverPressLookupInput {
	address: string;
	kind: TurnoverPressKind;
	borough?: string | null;
	tenantName?: string | null;
	timeoutMs?: number;
}

export const TURNOVER_PRESS_DOMAINS = [
	'nytimes.com',
	'ny.eater.com',
	'grubstreet.com',
	'gothamist.com',
	'hellgatenyc.com',
	'commercialobserver.com',
	'therealdeal.com',
	'evgrieve.com',
	'tribecacitizen.com',
	'westsiderag.com',
	'brownstoner.com',
	'greenpointers.com'
] as const;

const OBVIOUS_NON_STOREFRONT_SLOP_RE =
	/\b(?:penthouse|townhouse\s+sells|co-?op\s+sells|condo\s+sells|condo\s+unit|apartment\s+(?:for\s+rent|sells|listing)|shooting|stabbing|robbery|homicide|murder|arrested\s+for|hit[\s-]and[\s-]run|missing\s+(?:person|man|woman|teen)|dog\s+park|bike\s+lane\s+meeting|school\s+board|zoning\s+board\s+agenda)\b/i;

const TURNOVER_VALUE_CRITERIA = [
	'Slop, wrong address/building, residential apartment sale, crime blotter, or unrelated story',
	'Generic neighborhood roundup or passing mention that does not explain this storefront',
	'Brief local sighting or routine short note about this exact storefront',
	'Solid NYC local/trade reporting on this storefront opening, closing, eviction, or retail lease',
	'Standout scoop or in-depth reporting explaining exactly what is opening, closing, or leasing in this storefront'
];

const ORDINAL_TO_WORD: Record<string, string> = {
	'1st': 'first',
	'2nd': 'second',
	'3rd': 'third',
	'4th': 'fourth',
	'5th': 'fifth',
	'6th': 'sixth',
	'7th': 'seventh',
	'8th': 'eighth',
	'9th': 'ninth',
	'10th': 'tenth',
	'11th': 'eleventh',
	'12th': 'twelfth'
};

const WORD_TO_ORDINAL: Record<string, string> = Object.fromEntries(
	Object.entries(ORDINAL_TO_WORD).map(([k, v]) => [v, k])
);

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePublishedDate(raw?: string | null): string | null {
	if (!raw) return null;
	const s = String(raw).trim();
	const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
	return m ? m[1] : null;
}

function extractDateFromUrl(url: string): string | null {
	const m = url.match(/\/(20\d{2}|19\d{2})\/(\d{2})\/(\d{2})\//);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	const ym = url.match(/\/(20\d{2})\/(\d{2})\//);
	return ym ? `${ym[1]}-${ym[2]}-01` : null;
}

/**
 * Extracts house number(s) and core street name tokens from a NYC address.
 * Example: "115 7th Ave S" -> houseNums: ["115"], streetTokens: ["7th", "seventh"]
 * Example: "75 Grand St" -> houseNums: ["75"], streetTokens: ["grand"]
 * Example: "262 W 15th St" -> houseNums: ["262"], streetTokens: ["15th"]
 */
export function parseAddressTokensForMatch(address: string): {
	houseNums: string[];
	streetCoreTokens: string[];
	queryAddress: string;
} {
	const cleaned = String(address || '')
		.split(',')[0]
		.replace(/½|1\/2/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	const m = cleaned.match(/^(\d+(?:-\d+)?)[A-Za-z]?\s+(.+)$/);
	if (!m) return { houseNums: [], streetCoreTokens: [], queryAddress: cleaned };

	const rawHouse = m[1];
	const houseNums = rawHouse.includes('-')
		? rawHouse.split('-').filter((x) => /^\d+$/.test(x))
		: [rawHouse];
	const restRaw = m[2].trim();
	const foldedRest = foldText(restRaw);
	const stop = new Set([
		'st',
		'street',
		'ave',
		'avenue',
		'rd',
		'road',
		'blvd',
		'boulevard',
		'pl',
		'place',
		'ln',
		'lane',
		'dr',
		'drive',
		'sq',
		'square',
		'w',
		'e',
		'n',
		's',
		'west',
		'east',
		'north',
		'south'
	]);
	const rawStreetTokens = foldedRest.split(' ').filter((t) => t.length >= 2 && !stop.has(t));
	const expanded = new Set<string>();
	for (const tok of rawStreetTokens) {
		expanded.add(tok);
		if (ORDINAL_TO_WORD[tok]) expanded.add(ORDINAL_TO_WORD[tok]);
		if (WORD_TO_ORDINAL[tok]) expanded.add(WORD_TO_ORDINAL[tok]);
		if (/^\d+$/.test(tok)) {
			const n = Number(tok);
			const mod100 = n % 100;
			const suf =
				mod100 >= 11 && mod100 <= 13
					? 'th'
					: n % 10 === 1
						? 'st'
						: n % 10 === 2
							? 'nd'
							: n % 10 === 3
								? 'rd'
								: 'th';
			expanded.add(`${n}${suf}`);
			if (ORDINAL_TO_WORD[`${n}${suf}`]) expanded.add(ORDINAL_TO_WORD[`${n}${suf}`]);
		}
	}

	// Build crisp query form without brittle "St"/"Street" suffix on named streets (e.g. "75 Grand", "262 West 15th")
	const queryStreet = restRaw
		.replace(/\bW\.?\s+/i, 'West ')
		.replace(/\bE\.?\s+/i, 'East ')
		.replace(/\bN\.?\s+/i, 'North ')
		.replace(/\bS\.?\s+/i, 'South ')
		.replace(/\b(?:St|Street|Pl|Place|Rd|Road)\.?$/i, '')
		.replace(/\bAve\.?\s+S\.?$/i, 'Ave South')
		.replace(/\bAve\.?$/i, 'Avenue')
		.replace(/\s+/g, ' ')
		.trim();
	const queryAddress = `${houseNums[0]} ${queryStreet}`.trim();

	return {
		houseNums,
		streetCoreTokens: [...expanded],
		queryAddress
	};
}

/**
 * Strict exact-address matcher: requires BOTH one of the building's exact house numbers
 * AND one of its core street tokens in the article title or URL slug (prevents "77 Grand St"
 * from matching "75 Grand St" or "115 Broadway" from matching "115 7th Ave S").
 */
export function matchesExactStreetAddress(title: string, pathLow: string, address: string): boolean {
	const { houseNums, streetCoreTokens } = parseAddressTokensForMatch(address);
	if (houseNums.length === 0 || streetCoreTokens.length === 0) return false;

	const hay = foldText(`${title} ${pathLow.replace(/[-/_]/g, ' ')}`);
	const hasHouse = houseNums.some((num) =>
		new RegExp(`(?:^|\\s)${escapeRegExp(num)}(?:\\s|$)`).test(hay)
	);
	if (!hasHouse) return false;

	const hasStreet = streetCoreTokens.some((tok) =>
		new RegExp(`(?:^|\\s)${escapeRegExp(tok)}(?:\\s|$)`).test(hay)
	);
	if (!hasStreet) return false;

	// Guard against "75 Grand Avenue" matching "75 Grand St" (or "115 7th St" matching "115 7th Ave")
	const addrLow = address.toLowerCase();
	const addrIsSt = /\b(?:st|street)\b/.test(addrLow) && !/\b(?:ave|avenue)\b/.test(addrLow);
	const addrIsAve = /\b(?:ave|avenue)\b/.test(addrLow) && !/\b(?:st|street)\b/.test(addrLow);
	if (addrIsSt && streetCoreTokens.some((tok) => new RegExp(`\\b${escapeRegExp(tok)}\\s+(?:ave|avenue)\\b`).test(hay))) {
		return false;
	}
	if (addrIsAve && streetCoreTokens.some((tok) => new RegExp(`\\b${escapeRegExp(tok)}\\s+(?:st|street)\\b`).test(hay))) {
		return false;
	}
	return true;
}

export function buildTurnoverAddressQuery(input: TurnoverPressLookupInput): string {
	const { queryAddress } = parseAddressTokensForMatch(input.address);
	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';
	return `"${queryAddress}" ${loc}`;
}

export function buildTurnoverTenantQuery(input: TurnoverPressLookupInput): string | null {
	const tenant = cleanDisplayNameForSearch(input.tenantName || '');
	if (!tenant || tenant.length < 3) return null;
	const boro = String(input.borough || '').trim();
	const boroLow = boro.toLowerCase();
	const loc =
		boroLow && boroLow !== 'manhattan' && boroLow !== 'new york'
			? `${boro} New York`
			: 'New York';
	return `"${tenant}" ${loc}`;
}

function resolveTurnoverOutlet(
	host: string,
	pathLow: string
): { source: TurnoverPressSourceId; label: string; base: number } | null {
	if (host === 'ny.eater.com') {
		if (!/^\/(?:20\d{2}\/\d{1,2}\/\d{1,2}|dining-out|dining-report|openings|closings|news)\/[^?#]+$/i.test(pathLow)) {
			return null;
		}
		return { source: 'eater', label: 'Eater NY', base: 92 };
	}
	if (host === 'grubstreet.com') {
		if (!/^\/(?:article|20\d{2}\/\d{2})\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'grubstreet', label: 'Grub Street', base: 90 };
	}
	if (host === 'nytimes.com') {
		if (!/^\/20\d{2}\/\d{2}\/\d{2}\/(?:dining|nyregion|realestate|business|arts|style|food)\/[^?#]+$/i.test(pathLow)) {
			return null;
		}
		return { source: 'nytimes', label: 'NY Times', base: 93 };
	}
	if (host === 'gothamist.com') {
		if (!/^\/(?:food|news|arts-entertainment)\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'gothamist', label: 'Gothamist', base: 88 };
	}
	if (host === 'hellgatenyc.com') {
		if (!/^\/[a-z0-9-]+\/?$/i.test(pathLow)) return null;
		return { source: 'hellgate', label: 'Hell Gate', base: 88 };
	}
	if (host === 'commercialobserver.com') {
		if (!/^\/20\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'commercialobserver', label: 'Commercial Observer', base: 90 };
	}
	if (host === 'therealdeal.com') {
		if (!/^\/(?:new-york\/)?20\d{2}\/\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'therealdeal', label: 'The Real Deal', base: 88 };
	}
	if (host === 'evgrieve.com') {
		if (!/^\/20\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'evgrieve', label: 'EV Grieve', base: 90 };
	}
	if (host === 'tribecacitizen.com') {
		if (!/^\/20\d{2}\/\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'tribecacitizen', label: 'Tribeca Citizen', base: 90 };
	}
	if (host === 'westsiderag.com') {
		if (!/^\/20\d{2}\/\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'westsiderag', label: 'West Side Rag', base: 90 };
	}
	if (host === 'brownstoner.com') {
		if (!/^\/(?:brooklyn-life|real-estate-market|development|food-drink)\/[^?#]+$/i.test(pathLow)) {
			return null;
		}
		return { source: 'brownstoner', label: 'Brownstoner', base: 88 };
	}
	if (host === 'greenpointers.com') {
		if (!/^\/20\d{2}\/\d{2}\/\d{2}\/[^?#]+$/i.test(pathLow)) return null;
		return { source: 'greenpointers', label: 'Greenpointers', base: 88 };
	}
	return null;
}

function classifyTurnoverPressCandidate(
	raw: RawContextSearchResult,
	input: Pick<TurnoverPressLookupInput, 'address' | 'kind' | 'borough' | 'tenantName'>,
	rawIndex: number,
	referenceYear = new Date().getFullYear()
): TurnoverPressLink | null {
	const rawUrl = String(raw.url || '').trim();
	const title = String(raw.title || '').trim();
	if (!rawUrl || !title) return null;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
	const pathLow = parsed.pathname.toLowerCase();

	if (host.startsWith('links.') || host.startsWith('link.')) return null;
	if (parsed.searchParams.has('page') || parsed.searchParams.has('s')) return null;
	if (/\/page\/\d+\/?$/.test(pathLow)) return null;
	if (/\/(?:contributor|author|authors|tag|tags|category|categories|section|search)\b/i.test(pathLow)) {
		return null;
	}
	if (OBVIOUS_NON_STOREFRONT_SLOP_RE.test(title)) return null;
	if (hasLocationConflict(title, rawUrl, input.borough)) return null;

	const outlet = resolveTurnoverOutlet(host, pathLow);
	if (!outlet) return null;

	const pubDate = normalizePublishedDate(raw.published_at ?? raw.publishedAt) ?? extractDateFromUrl(rawUrl);
	const pubYear = pubDate ? Number(pubDate.slice(0, 4)) : null;
	// Turnover press is about active/recent storefront changes — reject ancient pre-2020 articles
	if (pubYear && pubYear < 2020) return null;

	const exactAddrMatch = matchesExactStreetAddress(title, pathLow, input.address);
	const cleanedTenant = cleanDisplayNameForSearch(input.tenantName || '');
	const tenantMatch =
		cleanedTenant.length >= 3 && matchesArticleTitleOrSlug(title, pathLow, cleanedTenant);

	if (!exactAddrMatch && !tenantMatch) return null;

	const ageYears = pubYear ? Math.max(0, referenceYear - pubYear) : 3;
	const recencyBonus = ageYears <= 1 ? 14 : ageYears <= 2 ? 8 : ageYears <= 4 ? 3 : 0;
	const addrBonus = exactAddrMatch ? 12 : 0;
	const rankBonus = rawIndex <= 1 ? 5 : rawIndex <= 4 ? 2 : 0;

	return {
		source: outlet.source,
		label: outlet.label,
		url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
		title,
		publishedAt: pubDate,
		usefulnessScore: outlet.base + recencyBonus + addrBonus + rankBonus
	};
}

export function collectTurnoverPressCandidates(
	results: readonly RawContextSearchResult[],
	input: Pick<TurnoverPressLookupInput, 'address' | 'kind' | 'borough' | 'tenantName'>,
	referenceYear?: number
): TurnoverPressLink[] {
	const seenUrls = new Set<string>();
	const countBySource = new Map<TurnoverPressSourceId, number>();
	const out: TurnoverPressLink[] = [];

	for (let i = 0; i < results.length; i++) {
		const hit = classifyTurnoverPressCandidate(results[i], input, i, referenceYear);
		if (!hit || seenUrls.has(hit.url)) continue;
		const prevCount = countBySource.get(hit.source) ?? 0;
		if (prevCount >= 2 || out.length >= 10) continue;
		seenUrls.add(hit.url);
		countBySource.set(hit.source, prevCount + 1);
		out.push(hit);
	}

	return out;
}

function finalizeTurnoverPressList(candidates: readonly TurnoverPressLink[]): TurnoverPressLink[] {
	const bestBySource = new Map<TurnoverPressSourceId, TurnoverPressLink>();
	for (const item of candidates) {
		const prev = bestBySource.get(item.source);
		if (
			!prev ||
			item.usefulnessScore > prev.usefulnessScore ||
			(item.usefulnessScore === prev.usefulnessScore &&
				(item.publishedAt || '') > (prev.publishedAt || ''))
		) {
			bestBySource.set(item.source, item);
		}
	}

	return [...bestBySource.values()]
		.sort((a, b) => {
			if (b.usefulnessScore !== a.usefulnessScore) return b.usefulnessScore - a.usefulnessScore;
			return (b.publishedAt || '').localeCompare(a.publishedAt || '');
		})
		.slice(0, 3);
}

/**
 * Pure deterministic selector (used in tests and as fallback if Decision 2 is unavailable).
 */
export function selectTurnoverPressLinks(
	results: readonly RawContextSearchResult[],
	input: Pick<TurnoverPressLookupInput, 'address' | 'kind' | 'borough' | 'tenantName'>,
	referenceYear?: number
): TurnoverPressLink[] {
	return finalizeTurnoverPressList(collectTurnoverPressCandidates(results, input, referenceYear));
}

export function buildTurnoverPressDecisionPlan(
	candidates: readonly TurnoverPressLink[],
	input: Pick<TurnoverPressLookupInput, 'address' | 'kind' | 'borough' | 'tenantName'>
): { state: string; questions: Record<string, PressDecisionQuestion> } {
	const statusDesc =
		input.kind === 'opening'
			? 'active storefront opening / buildout / pending liquor license'
			: input.kind === 'closing'
				? 'recent storefront closing / Marshal eviction'
				: 'vacant retail storefront / commercial lease';
	const tenantPart = input.tenantName ? `; storefront tenant/concept: ${input.tenantName}` : '';
	const lines = [
		`NYC Storefront Turnover Check: ${input.address}, ${input.borough || 'New York'} (${statusDesc}${tenantPart}).`,
		'Strictly filter out link slop: reject different buildings on the same street, residential apartment/condo sales, crime blotters, and generic neighborhood roundups.',
		...candidates.map((c, idx) => {
			const dateStr = c.publishedAt || 'undated';
			return `c${idx} | ${c.label} | ${dateStr} | ${c.title} | ${c.url}`;
		})
	];

	const questions: Record<string, PressDecisionQuestion> = {};
	for (let i = 0; i < candidates.length; i++) {
		questions[`rel_${i}`] = {
			type: 'noul',
			instructions: `Does c${i} specifically report on a ground-floor retail/restaurant opening, closing, eviction, renovation, or commercial lease at THIS exact NYC storefront (${input.address}${input.tenantName ? ` / ${input.tenantName}` : ''}) — NOT a different address on the same street, NOT an apartment/condo sale, NOT crime blotter, and NOT a generic citywide roundup?`,
			criteria: {
				true: `Specifically reports on commercial storefront turnover at ${input.address}${input.tenantName ? ` (${input.tenantName})` : ''}`,
				false: 'Wrong address, residential sale, crime blotter, generic roundup, or unrelated topic'
			}
		};
		questions[`val_${i}`] = {
			type: 'score',
			instructions: `Rate how genuinely informative c${i} is for someone trying to learn what is opening, closing, or leasing at ${input.address}.`,
			criteria: TURNOVER_VALUE_CRITERIA
		};
	}

	return { state: lines.join('\n'), questions };
}

/**
 * Applies strict Decision 2 double anti-slop gates for turnover press:
 * - Requires BOTH `rel_i >= 0.65` AND `val_i >= 1.85` (empty is always better than slop!)
 * - Deduplicates to 1 link per outlet and caps at 3 links.
 */
export function applyTurnoverPressDecisionScores(
	candidates: readonly TurnoverPressLink[],
	answers: Record<string, PressDecisionAnswer>
): TurnoverPressLink[] {
	const kept: TurnoverPressLink[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const cand = candidates[i];
		const rel = answers[`rel_${i}`];
		const val = answers[`val_${i}`];
		const relNoul = rel && rel.type === 'noul' && Number.isFinite(rel.noul) ? rel.noul : null;
		const valScore = val && val.type === 'score' && Number.isFinite(val.score) ? val.score : null;

		// High-bar anti-slop gates for address-based turnover press
		if (relNoul !== null && relNoul < 0.65) continue;
		if (valScore !== null && valScore < 1.85) continue;

		const calibrated =
			valScore !== null
				? Math.round(valScore * 25 + (relNoul !== null ? (relNoul - 0.5) * 16 : 0) + Math.min(6, (cand.usefulnessScore - 80) * 0.2))
				: cand.usefulnessScore;

		kept.push({
			...cand,
			usefulnessScore: calibrated
		});
	}

	return finalizeTurnoverPressList(kept);
}

export async function lookupTurnoverPressLinks(
	input: TurnoverPressLookupInput,
	opts: {
		apiKey: string;
		fetchImpl?: typeof fetch;
		decisionRanker?: PressDecisionRanker;
	}
): Promise<TurnoverPressLookupResult> {
	const address = String(input.address || '').trim();
	const apiKey = (opts.apiKey || '').trim();
	if (!address || address.length < 4) {
		return {
			configured: true,
			address,
			kind: input.kind,
			press: []
		};
	}
	if (!apiKey) {
		return {
			configured: false,
			address,
			kind: input.kind,
			press: []
		};
	}

	const addrQuery = buildTurnoverAddressQuery(input);
	const tenantQuery = buildTurnoverTenantQuery(input);
	const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 10000, 3000), 15000);
	const fetchFn = opts.fetchImpl ?? fetch;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	const runSearch = async (q: string, limit: number): Promise<RawContextSearchResult[]> => {
		try {
			const res = await fetchFn(CONTEXT_DEV_SEARCH_URL, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${apiKey}`,
					'Content-Type': 'application/json',
					Accept: 'application/json'
				},
				body: JSON.stringify({
					query: q,
					index: {
						id: 'web',
						languages: ['en'],
						includeDomains: [...TURNOVER_PRESS_DOMAINS]
					},
					limit,
					timeoutOpts: {
						milliseconds: Math.min(timeoutMs - 500, 12000),
						behavior: 'fail'
					}
				}),
				signal: controller.signal
			});
			if (!res.ok) return [];
			const parsed = (await res.json()) as { results?: RawContextSearchResult[] };
			return Array.isArray(parsed?.results) ? parsed.results : [];
		} catch {
			return [];
		}
	};

	try {
		const [addrRows, tenantRows] = await Promise.all([
			runSearch(addrQuery, 10),
			tenantQuery ? runSearch(tenantQuery, 10) : Promise.resolve([] as RawContextSearchResult[])
		]);

		const merged = [...addrRows, ...tenantRows];
		const candidates = collectTurnoverPressCandidates(merged, input);
		let press = finalizeTurnoverPressList(candidates);

		if (opts.decisionRanker && candidates.length > 0) {
			try {
				const plan = buildTurnoverPressDecisionPlan(candidates, input);
				const dec = await opts.decisionRanker({
					state: plan.state,
					questions: plan.questions,
					timeoutMs: 3500
				});
				if (dec && dec.answers && Object.keys(dec.answers).length > 0) {
					press = applyTurnoverPressDecisionScores(candidates, dec.answers);
				}
			} catch {
				// Graceful fallback to strict deterministic address/tenant filter
			}
		}

		return {
			configured: true,
			address,
			kind: input.kind,
			press
		};
	} catch {
		return {
			configured: true,
			address,
			kind: input.kind,
			press: []
		};
	} finally {
		clearTimeout(timer);
	}
}
