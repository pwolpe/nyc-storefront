import { normalizeFrontageAddress } from './buildingSpaces.ts';
import {
	cleanPlaceDisplayName,
	effectiveTenantStatus,
	foldTenantName,
	hasExplicitStorefrontType,
	tenantNamesMatch
} from './tenantStatus.js';
import type { BuildingLivePlace, BuildingTenantItem, TenantResolutionResult } from './types';

export interface DecisionQuestionSpecLike {
	type: 'noul';
	instructions: string;
	criteria: { true: string; false: string };
}

export interface DecisionAnswerLike {
	type: string;
	noul?: number;
}

const HARD_INFRA_OR_LODGING_NAME_RE =
	/\b(citi\s*bike|citibike|atm|bitcoin\s*atm|coinstar|redbox|keyme|minute\s*key|amazon\s+locker|amazon\s+hub|ups\s+drop|fedex\s+drop|usps\s+collection|mail\s*box|bus\s*stop|bus\s*station|subway\s*station|ev\s*charging|parking\s*meter|bathroom|bathrooms|restroom|restrooms|toilet|toilets|washroom|studio\s+apartment|corporate\s+apartments?|one-bedroom\s+apartment|two-bedroom\s+apartment|three-bedroom\s+apartment|vacation\s+rental)\b/i;

const OBVIOUS_NON_STOREFRONT_TYPE_RE =
	/\b(lodging|vacation\s+rental|apartment\s+building|condominium|housing|transit\s+station|subway\s+station|bus\s+stop|parking\s+lot|parking\s+garage|public\s+bathroom|restroom|atm|park|playground|dog\s+park|historical\s+landmark|monument|plaza)\b/i;

const HARD_NON_RETAIL_WHEN_REJECTED_RE =
	/\b(corporate|office|coworking|law\s+firm|lawyer|attorney|legal|real\s+estate\s+agency|showroom|wholesaler|wholesale|manufacturer|accounting|accountant|insurance\s+agency|dance\s+school|martial\s+arts|music\s+school|language\s+school|software|marketing|advertising|public\s+relations|employment|recruiting|staffing)\b/i;

const UPPER_FLOOR_ADDR_RE =
	/(?:\b(?:suite|ste|floor|fl|room|rm|apt)\s*\.?\s*(?:[2-9]\d*|1\d+)[a-z]?\b|\bunit\s*\.?\s*(?:[2-9]\d*|1\d{2,})[a-z]?\b|\b[2-9](?:nd|rd|th)\s+(?:floor|fl)\b|\b1\d(?:th)?\s+(?:floor|fl)\b|#\s*(?:[2-9]\d{1,3}|1\d{2,3})[a-z]?\b)/i;

const HISTORICAL_ARCHIVE_SOURCES = new Set([
	'SLA_ARCHIVE',
	'OPEN_RESTAURANTS',
	'SIDEWALK_CAFE',
	'WEB_ARCHIVE',
	'DOHMH_ARCHIVE'
]);

export const SAME_BUSINESS_THRESHOLD = 0.78;
export const STOREFRONT_PLACE_THRESHOLD = 0.65;
export const RELOCATION_BRAND_THRESHOLD = 0.72;

export interface TenantResolutionInputTenant {
	name: string;
	category?: string;
	source?: string;
	status?: string;
	firstDate?: string | null;
	lastDate?: string | null;
	address?: string | null;
	addresses?: string[];
	relocatedTo?: {
		address?: string;
		distanceM?: number | null;
		kind?: string;
	} | null;
}

export interface TenantResolutionPlan {
	state: string;
	questions: Record<string, DecisionQuestionSpecLike>;
	samePairMeta: Record<string, [string, string]>;
	placeMeta: Record<string, string>;
	relocMeta: Record<string, string>;
}

function doorwayKey(addr: string | null | undefined): string | null {
	if (!addr) return null;
	const norm = normalizeFrontageAddress(addr);
	return norm ? norm.compactKey : null;
}

function doorwaysCompatible(aAddr: string | null | undefined, bAddr: string | null | undefined): boolean {
	const ka = doorwayKey(aAddr);
	const kb = doorwayKey(bAddr);
	if (!ka || !kb) return true;
	return ka === kb;
}

function isTrivialNameMatch(a: string, b: string): boolean {
	const fa = foldTenantName(cleanPlaceDisplayName(a) || a);
	const fb = foldTenantName(cleanPlaceDisplayName(b) || b);
	if (!fa || !fb) return false;
	return fa === fb;
}

function isHardNonStorefrontPlace(p: BuildingLivePlace): boolean {
	const name = String(p.name || '').trim();
	const primary = String(p.primaryType || '').trim();
	const addr = String(p.formattedAddress || '').trim();
	if (!name) return true;
	if (HARD_INFRA_OR_LODGING_NAME_RE.test(name)) return true;
	if (OBVIOUS_NON_STOREFRONT_TYPE_RE.test(primary)) return true;
	if (!p.isGroundFloorRetail && HARD_NON_RETAIL_WHEN_REJECTED_RE.test(primary)) return true;
	if (UPPER_FLOOR_ADDR_RE.test(addr)) return true;
	return false;
}

/**
 * Builds a minimal, zero-waste Decision 2 question plan for genuinely ambiguous NYC storefront
 * entity-resolution problems on a single building:
 *   1. Unmatched (city tenant <-> Google Place), (active <-> active/DCWP/OATH), or (Place <-> Place) pairs
 *      that could represent the same establishment (e.g. corporate/license name vs. storefront DBA).
 *   2. Low-review (<5) operational Google Places whose ground-floor storefront legitimacy is ambiguous
 *      (e.g. a brand-new 0-review florist or bespoke tailor vs. an upstairs studio/B2B office).
 *   3. Cross-neighborhood (>600m) former-tenant relocation links that might be generic NYC shop names.
 *
 * Returns `null` when nothing on the building is ambiguous (0 API calls, 0ms).
 */
export function buildTenantResolutionPlan(opts: {
	address?: string | null;
	borough?: string | null;
	floors?: number | null;
	landUseLabel?: string | null;
	frontages?: string[];
	tenants: TenantResolutionInputTenant[];
	livePlaces: BuildingLivePlace[];
}): TenantResolutionPlan | null {
	const tenants = (opts.tenants || []).filter((t) => Boolean(t?.name?.trim()));
	const opPlaces = (opts.livePlaces || []).filter(
		(p) => p && p.businessStatus === 'OPERATIONAL' && !isHardNonStorefrontPlace(p)
	);

	const activeTenants = tenants.filter((t) => effectiveTenantStatus(t as BuildingTenantItem) === 'active');
	const recentTenants = tenants.filter((t) => effectiveTenantStatus(t as BuildingTenantItem) === 'recent');
	const formerTenants = tenants.filter((t) => effectiveTenantStatus(t as BuildingTenantItem) === 'former');

	const questions: Record<string, DecisionQuestionSpecLike> = {};
	const samePairMeta: Record<string, [string, string]> = {};
	const placeMeta: Record<string, string> = {};
	const relocMeta: Record<string, string> = {};
	const seenPairKeys = new Set<string>();

	const addSamePair = (nameA: string, descA: string, nameB: string, descB: string, maxPairs = 16) => {
		const idx = Object.keys(samePairMeta).length;
		if (idx >= maxPairs) return;
		if (!nameA || !nameB || isTrivialNameMatch(nameA, nameB)) return;
		const k1 = foldTenantName(nameA);
		const k2 = foldTenantName(nameB);
		if (!k1 || !k2 || k1 === k2) return;
		const pairKey = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
		if (seenPairKeys.has(pairKey)) return;
		seenPairKeys.add(pairKey);

		const qKey = `same_${idx}`;
		samePairMeta[qKey] = [nameA, nameB];
		questions[qKey] = {
			type: 'noul',
			instructions: `Are ${descA} and ${descB} on this building the SAME storefront business (for example: a DCWP/OATH corporate or street-address license name vs. the public storefront sign/DBA, or spelling/punctuation variants of the same shop)? Answer FALSE if they are two distinct neighboring businesses sharing the building (such as two separate restaurants) or an older unrelated predecessor.`,
			criteria: {
				true: 'Same business establishment (corporate/license alias, location-suffixed legal name, or DBA/spelling variant of the exact same shop).',
				false: 'Two distinct businesses, neighboring co-tenants, or an unrelated former concept.'
			}
		};
	};

	const fmtTenant = (t: TenantResolutionInputTenant) =>
		`"${t.name}" (${t.source || 'NYC'}${t.category ? `, ${t.category}` : ''}${t.status ? `, ${t.status}` : ''}${t.address ? `, ${t.address}` : ''}${t.firstDate || t.lastDate ? `, ${(t.firstDate || '').slice(0, 4)}-${(t.lastDate || '').slice(0, 4)}` : ''})`;

	const fmtPlace = (p: BuildingLivePlace) => {
		const addr = p.formattedAddress ? p.formattedAddress.split(',')[0].trim() : '';
		return `"${p.name}" (Google Places${p.primaryType ? `, ${p.primaryType}` : ''}${addr ? `, ${addr}` : ''}${p.reviewCount != null ? `, ${p.reviewCount} reviews` : ', 0 reviews'})`;
	};

	// 1a. Active/recent city tenants vs. operational Google Places at a compatible doorway
	//     Cap 1a at 8 pairs so dense multi-tenant buildings never starve 1b/1c/1d pairs.
	for (const t of [...activeTenants, ...recentTenants]) {
		const tAddr = t.address || t.addresses?.[0] || null;
		for (const p of opPlaces) {
			const pAddr = p.formattedAddress ? p.formattedAddress.split(',')[0].trim() : null;
			if (!doorwaysCompatible(tAddr, pAddr)) continue;
			addSamePair(t.name, fmtTenant(t), p.name, fmtPlace(p), 8);
		}
	}

	// 1b. Active city tenants vs. other active city tenants at a compatible doorway
	for (let i = 0; i < activeTenants.length; i++) {
		for (let j = i + 1; j < activeTenants.length; j++) {
			const a = activeTenants[i];
			const b = activeTenants[j];
			if (!doorwaysCompatible(a.address || a.addresses?.[0], b.address || b.addresses?.[0])) continue;
			addSamePair(a.name, fmtTenant(a), b.name, fmtTenant(b));
		}
	}

	// 1c. Operational Google Places vs. each other at a compatible doorway (duplicate Maps pins)
	for (let i = 0; i < opPlaces.length; i++) {
		for (let j = i + 1; j < opPlaces.length; j++) {
			const pa = opPlaces[i];
			const pb = opPlaces[j];
			const aAddr = pa.formattedAddress ? pa.formattedAddress.split(',')[0].trim() : null;
			const bAddr = pb.formattedAddress ? pb.formattedAddress.split(',')[0].trim() : null;
			if (!doorwaysCompatible(aAddr, bAddr)) continue;
			addSamePair(pa.name, fmtPlace(pa), pb.name, fmtPlace(pb));
		}
	}

	// 1d. Active tenants/Places vs. DCWP/OATH former records (catches legal-entity/citation aliases
	//     like "8th Ave Food Corp" or "Gourmet Deli And Pizza" without wasting questions on distinct
	//     historical hospitality eras like "Mermaid Mexicana" vs "Somssi").
	const formerLicenseOrOath = formerTenants.filter(
		(t) => !HISTORICAL_ARCHIVE_SOURCES.has(t.source || '')
	);
	const currentAnchors: Array<{ name: string; addr: string | null; desc: string }> = [
		...activeTenants.map((t) => ({ name: t.name, addr: t.address || t.addresses?.[0] || null, desc: fmtTenant(t) })),
		...opPlaces
			.filter((p) => !activeTenants.some((t) => isTrivialNameMatch(t.name, p.name)))
			.map((p) => ({
				name: p.name,
				addr: p.formattedAddress ? p.formattedAddress.split(',')[0].trim() : null,
				desc: fmtPlace(p)
			}))
	];
	for (const anchor of currentAnchors) {
		for (const f of formerLicenseOrOath.slice(0, 6)) {
			if (!doorwaysCompatible(anchor.addr, f.address || f.addresses?.[0])) continue;
			addSamePair(anchor.name, anchor.desc, f.name, fmtTenant(f));
		}
	}

	// 2. Ambiguous low-review operational Google Places: is this a real walk-in ground-floor storefront?
	//    NEVER ask Decision 2 to veto an unambiguous explicit storefront type on a clean street address
	//    (e.g. "Florist", "Deli", "Bakery", "Restaurant") — those are accepted deterministically so
	//    probabilistic noise around "LLC" in a Google Business name can never randomly delete a real shop.
	let placeIdx = 0;
	for (const p of opPlaces) {
		if (placeIdx >= 6) break;
		const matchedActiveCity = activeTenants.some((t) => tenantNamesMatch(t.name, p.name));
		if (matchedActiveCity) continue;
		const reviews = p.reviewCount ?? 0;
		const hasExplicitType = hasExplicitStorefrontType(p.primaryType);
		if (p.isGroundFloorRetail && hasExplicitType) continue;
		const isAmbiguous =
			(p.isGroundFloorRetail && (reviews < 5 || !p.primaryType)) ||
			(!p.isGroundFloorRetail && reviews >= 3);
		if (!isAmbiguous) continue;

		const qKey = `place_${placeIdx++}`;
		placeMeta[qKey] = p.name;
		const displayPlace = {
			...p,
			name: cleanPlaceDisplayName(p.name) || p.name
		};
		questions[qKey] = {
			type: 'noul',
			instructions: `Is ${fmtPlace(displayPlace)} a real walk-in ground-floor retail, food, or consumer storefront operating at street level in this NYC building (including newly opened shops with 0 reviews like a florist, bakery, boutique, tailor, salon, bodega, clinic, or cafe)? Answer FALSE for upstairs corporate/B2B offices, apartments/short-term rentals, residential studios, sidewalk kiosks/ATMs, or spam/placeholder listings.`,
			criteria: {
				true: 'Real walk-in street-level retail, food, or consumer service storefront.',
				false: 'Upstairs office/B2B suite, apartment/short-term rental, sidewalk kiosk, or non-storefront listing.'
			}
		};
	}

	// 3. Cross-neighborhood former-tenant relocation links (>600m away): distinctive brand vs. generic NYC name
	let relocIdx = 0;
	for (const f of formerTenants) {
		if (relocIdx >= 4) break;
		if (!f.relocatedTo?.address) continue;
		const dist = f.relocatedTo.distanceM;
		if (typeof dist === 'number' && dist <= 600) continue; // nearby moves are already high-precision
		const qKey = `reloc_${relocIdx++}`;
		relocMeta[qKey] = f.name;
		questions[qKey] = {
			type: 'noul',
			instructions: `Former tenant "${f.name}" at ${opts.address || 'this building'} matched an active NYC business with the same name at ${f.relocatedTo.address}${dist ? ` (${(dist / 1000).toFixed(1)} km away)` : ''}. Is "${f.name}" a distinctive brand name likely to be the same operator/sister location (e.g. "Mermaid Oyster Bar", "JG Melon", "Grand Sichuan"), rather than a generic NYC shop name routinely shared by unrelated owners (e.g. "Gourmet Deli Pizza", "Corner Deli", "Best Cleaners", "NY Pizza")?`,
			criteria: {
				true: 'Distinctive business/brand name likely operated by the same owner.',
				false: 'Generic NYC storefront name likely belonging to an unrelated owner.'
			}
		};
	}

	if (Object.keys(questions).length === 0) return null;

	const stateLines = [
		`NYC Building Entity Resolution`,
		`Building: ${opts.address || 'Unknown'}, ${opts.borough || 'New York'}${opts.floors ? ` (${opts.floors} floors` : ''}${opts.landUseLabel ? `${opts.floors ? ', ' : ' ('}${opts.landUseLabel})` : opts.floors ? ')' : ''}`,
		...(opts.frontages && opts.frontages.length > 1
			? [`Known street doorways on this tax lot: ${opts.frontages.join(' | ')}`]
			: []),
		``,
		`NYC registry tenant records (${tenants.length}):`,
		...(tenants.length > 0 ? tenants.slice(0, 16).map((t, i) => `  T${i + 1}: ${fmtTenant(t)}`) : ['  (none)']),
		``,
		`Live operational Google Places at this lot (${opPlaces.length}):`,
		...(opPlaces.length > 0 ? opPlaces.slice(0, 8).map((p, i) => `  P${i + 1}: ${fmtPlace(p)}`) : ['  (none)'])
	].join('\n');

	return {
		state: stateLines,
		questions,
		samePairMeta,
		placeMeta,
		relocMeta
	};
}

/**
 * Converts Decision 2 `noul` probabilities into a clean, serializable `TenantResolutionResult`.
 */
export function parseDecisionResolutionAnswers(
	plan: TenantResolutionPlan,
	answers: Record<string, DecisionAnswerLike> | null | undefined,
	model?: string
): TenantResolutionResult {
	const sameBusinessPairs: Array<[string, string]> = [];
	const placeStorefrontVerdicts: Record<string, boolean> = {};
	const relocationVerdicts: Record<string, boolean> = {};

	if (answers && typeof answers === 'object') {
		for (const [qKey, pair] of Object.entries(plan.samePairMeta)) {
			const ans = answers[qKey];
			if (ans?.type === 'noul' && typeof ans.noul === 'number' && ans.noul >= SAME_BUSINESS_THRESHOLD) {
				sameBusinessPairs.push(pair);
			}
		}
		for (const [qKey, placeName] of Object.entries(plan.placeMeta)) {
			const ans = answers[qKey];
			if (ans?.type === 'noul' && typeof ans.noul === 'number') {
				placeStorefrontVerdicts[placeName] = ans.noul >= STOREFRONT_PLACE_THRESHOLD;
			}
		}
		for (const [qKey, tenantName] of Object.entries(plan.relocMeta)) {
			const ans = answers[qKey];
			if (ans?.type === 'noul' && typeof ans.noul === 'number') {
				relocationVerdicts[tenantName] = ans.noul >= RELOCATION_BRAND_THRESHOLD;
			}
		}
	}

	return {
		sameBusinessPairs,
		placeStorefrontVerdicts,
		...(Object.keys(relocationVerdicts).length > 0 ? { relocationVerdicts } : {}),
		...(model ? { model } : {})
	};
}
