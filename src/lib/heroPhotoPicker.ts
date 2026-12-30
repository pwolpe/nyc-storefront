export interface PlacePhotoCandidate {
	name: string;
	widthPx?: number | null;
	heightPx?: number | null;
	authorName?: string | null;
	isOwnerUpload?: boolean;
}

export interface RawPlacePhoto {
	name?: string;
	widthPx?: number;
	heightPx?: number;
	authorAttributions?: Array<{ displayName?: string }>;
}

export type HeroPhotoViewType =
	| 'storefront_exterior'
	| 'storefront_doorway'
	| 'building_exterior'
	| 'dining_interior'
	| 'food_or_unusable'
	| 'blocked_or_unusable';

export type BestPlacePhotoKind = 'exterior' | 'doorway' | 'interior' | 'other';

export interface HeroStreetViewChoice {
	provider: 'google' | 'mapillary' | 'kartaview';
	panoId?: string | null;
	heading?: number | null;
	pitch?: number | null;
	cameraLat?: number | null;
	cameraLng?: number | null;
	date?: string | null;
	label: string;
	imageUrl?: string | null;
	externalUrl?: string | null;
	isDoorwayTargeted?: boolean;
}

export interface ScoredHeroCandidate {
	id: string;
	kind:
		| 'streetview_primary'
		| 'streetview_doorway'
		| 'streetview_alt'
		| 'mapillary'
		| 'kartaview'
		| 'place_photo';
	viewType: HeroPhotoViewType;
	viewTypeConfidence: number;
	unobstructed: number; // 0..1 calibrated probability
	matchesTarget: number | null; // 0..1 calibrated probability (when tenant/place target exists)
	qualityScore: number; // 1..5 normalized score
	compositeScore: number;
	placePhotoName?: string | null;
	isOwnerUpload?: boolean;
	isLandscape?: boolean;
	streetView?: HeroStreetViewChoice | null;
}

export interface HeroPlaceMeta {
	name: string;
	rating: number | null;
	reviewCount: number | null;
	openNow: boolean | null;
	mapsUrl: string | null;
}

export interface HeroPhotoSelectionResponse {
	configured: boolean;
	bbl: string;
	recommendedMode: 'street' | 'live';
	reason: string;
	bestStreetView: HeroStreetViewChoice | null;
	bestStreetViewScore: number | null;
	bestPlacePhotoName: string | null;
	bestPlacePhotoIsExterior: boolean;
	bestPlacePhotoKind?: BestPlacePhotoKind;
	bestPlacePhotoMatchesTarget: boolean;
	bestPlaceMeta?: HeroPlaceMeta | null;
	primaryStreetViewBlocked: boolean;
	evaluatedCount: number;
}

function normalizeOwnerTokens(raw: string): string[] {
	return (raw || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9\s]+/g, ' ')
		.split(/\s+/)
		.filter(
			(t) =>
				t.length >= 2 &&
				!['the', 'nyc', 'new', 'york', 'restaurant', 'cafe', 'bar', 'llc', 'inc'].includes(t)
		);
}

export function isLikelyOwnerPhotoAuthor(
	authorName: string | null | undefined,
	placeName: string | null | undefined
): boolean {
	const a = (authorName || '').trim();
	const p = (placeName || '').trim();
	if (!a || !p) return false;
	const aNorm = a.toLowerCase().replace(/[^a-z0-9]/g, '');
	const pNorm = p.toLowerCase().replace(/[^a-z0-9]/g, '');
	if (aNorm.length >= 4 && pNorm.length >= 4 && (aNorm.includes(pNorm) || pNorm.includes(aNorm))) {
		return true;
	}
	const aToks = normalizeOwnerTokens(a);
	const pToks = normalizeOwnerTokens(p);
	if (aToks.length === 0 || pToks.length === 0) return false;
	const overlap = pToks.filter((t) => aToks.includes(t));
	return overlap.length >= Math.min(2, pToks.length) && overlap.length / pToks.length >= 0.6;
}

/**
 * Pre-ranks all Google Places photo entries (up to 10) using $0 metadata (aspect ratio,
 * owner upload, and resolution) so the likeliest exterior shots come first while keeping
 * vertical iPhone storefront shots in the candidate pool for Vision AI inspection.
 */
export function rankPlacePhotoCandidates(
	rawPhotos: RawPlacePhoto[] | null | undefined,
	placeName?: string | null,
	maxCandidates = 10
): PlacePhotoCandidate[] {
	if (!Array.isArray(rawPhotos) || rawPhotos.length === 0) return [];

	const seen = new Set<string>();
	const scored: Array<{ cand: PlacePhotoCandidate; score: number; idx: number }> = [];

	rawPhotos.forEach((p, idx) => {
		const name = (p?.name || '').trim();
		if (!name || seen.has(name)) return;
		seen.add(name);

		const widthPx =
			typeof p.widthPx === 'number' && Number.isFinite(p.widthPx) && p.widthPx > 0
				? Math.round(p.widthPx)
				: null;
		const heightPx =
			typeof p.heightPx === 'number' && Number.isFinite(p.heightPx) && p.heightPx > 0
				? Math.round(p.heightPx)
				: null;
		const authorName =
			p.authorAttributions?.find((a) => Boolean(a?.displayName?.trim()))?.displayName?.trim() ||
			null;
		const isOwnerUpload = isLikelyOwnerPhotoAuthor(authorName, placeName);

		let score = 0;

		if (widthPx && heightPx) {
			const ratio = widthPx / heightPx;
			if (ratio >= 1.2 && ratio <= 2.15) score += 32;
			else if (ratio > 2.15 && ratio <= 2.8) score += 16;
			else if (ratio >= 1.02 && ratio < 1.2) score += 12;
			else if (ratio >= 0.92 && ratio < 1.02) score += 2; // square
			else score -= 10; // portrait
			if (widthPx >= 900) score += 5;
			else if (widthPx < 400) score -= 10;
		}

		if (isOwnerUpload) score += 26;
		score += Math.max(0, 10 - idx) * 1.1;

		scored.push({
			cand: {
				name,
				widthPx,
				heightPx,
				authorName,
				isOwnerUpload
			},
			score,
			idx
		});
	});

	scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
	return scored.slice(0, maxCandidates).map((s) => s.cand);
}

/**
 * Converts calibrated Decision 2 multimodal answers into a comparable 0..115 storefront score.
 */
export function computeHeroCandidateScore(opts: {
	kind: ScoredHeroCandidate['kind'];
	viewType: HeroPhotoViewType;
	viewTypeConfidence: number;
	unobstructed: number;
	matchesTarget: number | null;
	qualityScore: number; // 1..5
	hasFocusedTenant: boolean;
	isOwnerUpload?: boolean;
	isLandscape?: boolean;
}): number {
	const unobstructed = Math.max(0, Math.min(1, opts.unobstructed));
	const qualityNorm = Math.max(0, Math.min(1, (opts.qualityScore - 1) / 4));
	const matchVal = opts.matchesTarget != null ? Math.max(0, Math.min(1, opts.matchesTarget)) : null;

	// Food close-ups, menus, logos, and rooftop decks are never valid storefront hero candidates.
	if (opts.viewType === 'food_or_unusable') {
		return Math.round((qualityNorm * 10 + (matchVal ?? 0) * 4) * 10) / 10;
	}

	// Architectural dining/shop interiors are ranked below real exteriors, but cleanly above
	// food close-ups and scaffolding/dumpster-blocked Street View when focused on a tenant.
	// Favor landscape architectural shots (fit the 840x520 hero viewport cleanly) and owner uploads.
	if (opts.viewType === 'dining_interior') {
		const baseInt = opts.hasFocusedTenant ? 26 : 10;
		const landscapeBonus = opts.isLandscape ? 6 : 0;
		const ownerBonus = opts.isOwnerUpload ? 4 : 0;
		const intScore =
			baseInt +
			qualityNorm * 22 +
			(matchVal ?? 0.5) * (opts.hasFocusedTenant ? 10 : 0) +
			landscapeBonus +
			ownerBonus;
		return Math.round(Math.max(0, Math.min(68, intScore)) * 10) / 10;
	}

	let base = 0;
	if (opts.viewType === 'storefront_exterior') {
		base = 44;
	} else if (opts.viewType === 'storefront_doorway') {
		// Real entrance / doorway shot (even tight or partially under a sidewalk shed)
		base = 34;
	} else if (opts.viewType === 'building_exterior') {
		base = 30;
	} else {
		// blocked_or_unusable
		base = 6;
	}

	let score = base + unobstructed * 28 + qualityNorm * 18;

	if (matchVal !== null) {
		if (opts.hasFocusedTenant) {
			score += matchVal * 22;
			if (opts.kind === 'place_photo' && matchVal < 0.4) {
				score -= 14;
			}
		} else {
			score += matchVal * 10;
		}
	}

	if (opts.kind === 'streetview_doorway') {
		score += opts.hasFocusedTenant ? 10 : 6;
	}

	if (
		opts.kind === 'place_photo' &&
		(opts.viewType === 'storefront_exterior' || opts.viewType === 'storefront_doorway') &&
		opts.isOwnerUpload
	) {
		score += 4;
	}

	if (
		opts.kind === 'streetview_primary' &&
		!opts.hasFocusedTenant &&
		opts.viewType !== 'blocked_or_unusable' &&
		unobstructed >= 0.72
	) {
		score += 5;
	}

	if (opts.kind === 'mapillary' || opts.kind === 'kartaview') {
		score -= 4;
	}

	return Math.round(Math.max(0, Math.min(115, score)) * 10) / 10;
}

/**
 * Selects:
 *  1. The best Street View angle (primary, doorway-targeted, unobstructed alternate, Mapillary, or KartaView)
 *  2. The best Google Places photo (strictly prioritizing storefront exterior → doorway → architectural interior → fallback)
 *  3. Whether the default hero should open on `'street'` or `'live'`
 */
export function selectBestHeroCandidate(opts: {
	bbl: string;
	candidates: ScoredHeroCandidate[];
	hasFocusedTenant: boolean;
	hasDifferentDoorwayAddress: boolean;
	fallbackPlacePhotoName?: string | null;
}): HeroPhotoSelectionResponse {
	const svCands = opts.candidates
		.filter((c) => c.kind !== 'place_photo' && c.streetView)
		.sort((a, b) => b.compositeScore - a.compositeScore);
	const placeCands = opts.candidates
		.filter((c) => c.kind === 'place_photo' && c.placePhotoName)
		.sort((a, b) => b.compositeScore - a.compositeScore);

	const primarySv = opts.candidates.find((c) => c.kind === 'streetview_primary') ?? null;
	const primaryStreetViewBlocked = Boolean(
		primarySv &&
			(primarySv.viewType === 'blocked_or_unusable' ||
				primarySv.viewType === 'food_or_unusable' ||
				primarySv.viewType === 'dining_interior' ||
				primarySv.unobstructed < 0.45)
	);

	// Guard against drifting onto an adjacent building when the whole target building has scaffolding:
	// only allow a non-doorway street alternate (streetview_alt / mapillary / kartaview) to replace
	// the building's own primary Street View when it is genuinely clear and high-scoring.
	const bestSvCand =
		svCands.find((c) => {
			if (c.kind === 'streetview_primary' || c.kind === 'streetview_doorway') return true;
			if (!primarySv) return true;
			if (primaryStreetViewBlocked) {
				return (
					c.viewType !== 'blocked_or_unusable' &&
					c.viewType !== 'food_or_unusable' &&
					c.unobstructed >= 0.65 &&
					c.compositeScore >= 55
				);
			}
			return c.compositeScore >= primarySv.compositeScore + 8 && c.unobstructed >= 0.65;
		}) ?? primarySv ?? svCands[0] ?? null;

	// Tiered Places selection:
	//   Tier 1: Clean exterior storefront / building facade
	//   Tier 2: Real storefront doorway / entrance (e.g. tight or partially under sidewalk shed)
	//   Tier 3: Clean architectural dining/shop interior (never a plate of food!)
	const tier1Exterior = placeCands.filter(
		(c) =>
			(c.viewType === 'storefront_exterior' || c.viewType === 'building_exterior') &&
			c.unobstructed >= 0.58
	);
	const tier2Doorway = placeCands.filter(
		(c) =>
			c.viewType === 'storefront_doorway' ||
			(c.viewType === 'storefront_exterior' && c.unobstructed >= 0.25)
	);
	const tier3Interior = placeCands.filter(
		(c) => c.viewType === 'dining_interior' && c.qualityScore >= 2.2
	);

	const bestPlaceCand =
		tier1Exterior[0] ?? tier2Doorway[0] ?? tier3Interior[0] ?? placeCands[0] ?? null;

	let bestPlacePhotoKind: BestPlacePhotoKind = 'other';
	if (bestPlaceCand) {
		if (
			(bestPlaceCand.viewType === 'storefront_exterior' ||
				bestPlaceCand.viewType === 'building_exterior') &&
			bestPlaceCand.unobstructed >= 0.58
		) {
			bestPlacePhotoKind = 'exterior';
		} else if (
			bestPlaceCand.viewType === 'storefront_doorway' ||
			(bestPlaceCand.viewType === 'storefront_exterior' && bestPlaceCand.unobstructed >= 0.25)
		) {
			bestPlacePhotoKind = 'doorway';
		} else if (bestPlaceCand.viewType === 'dining_interior' && bestPlaceCand.qualityScore >= 2.2) {
			bestPlacePhotoKind = 'interior';
		}
	}

	const bestPlaceIsExterior = bestPlacePhotoKind === 'exterior' || bestPlacePhotoKind === 'doorway';
	const bestPlaceMatchesTarget = Boolean(
		bestPlaceCand && (bestPlaceCand.matchesTarget === null || bestPlaceCand.matchesTarget >= 0.55)
	);

	let recommendedMode: 'street' | 'live' = 'street';
	let reason = 'Primary Street View is clear';

	const svScore = bestSvCand?.compositeScore ?? -1;
	const svUnusable =
		!bestSvCand ||
		bestSvCand.viewType === 'blocked_or_unusable' ||
		bestSvCand.viewType === 'food_or_unusable' ||
		bestSvCand.viewType === 'dining_interior' ||
		bestSvCand.unobstructed < 0.48;

	// Tier 1 promotion: crisp, unobstructed exterior storefront photo
	const canPromoteCleanExterior =
		bestPlacePhotoKind === 'exterior' &&
		Boolean(bestPlaceCand?.placePhotoName) &&
		bestPlaceCand!.viewType === 'storefront_exterior' &&
		bestPlaceCand!.unobstructed >= 0.72 &&
		bestPlaceCand!.qualityScore >= 3.5 &&
		bestPlaceMatchesTarget;

	// Tier 2 promotion (?tenant= only, when Street View is blocked by shed/dumpster/bus):
	// real doorway/entrance shot (e.g., Somssi's actual olive-green entrance under scaffolding)
	const canPromoteDoorwayFallback =
		opts.hasFocusedTenant &&
		svUnusable &&
		bestPlacePhotoKind === 'doorway' &&
		Boolean(bestPlaceCand?.placePhotoName) &&
		bestPlaceCand!.qualityScore >= 2.0 &&
		bestPlaceMatchesTarget;

	// Tier 3 promotion (?tenant= only, when Street View is blocked AND no exterior/doorway exists):
	// clean architectural dining-room / bar interior (never food close-ups!)
	const canPromoteInteriorFallback =
		opts.hasFocusedTenant &&
		svUnusable &&
		bestPlacePhotoKind === 'interior' &&
		Boolean(bestPlaceCand?.placePhotoName) &&
		bestPlaceCand!.qualityScore >= 2.5 &&
		bestPlaceMatchesTarget;

	if (canPromoteCleanExterior) {
		if (svUnusable) {
			recommendedMode = 'live';
			reason = 'Street View obstructed; promoted verified exterior storefront photo';
		} else if (opts.hasFocusedTenant && bestPlaceCand!.compositeScore >= svScore - 4) {
			recommendedMode = 'live';
			reason = 'Verified unobstructed exterior photo of focused storefront';
		} else if (
			!opts.hasFocusedTenant &&
			bestPlaceCand!.qualityScore >= 4.0 &&
			bestPlaceCand!.compositeScore >= svScore + 12
		) {
			recommendedMode = 'live';
			reason = 'Verified exterior storefront photo clearer than Street View';
		}
	} else if (canPromoteDoorwayFallback) {
		recommendedMode = 'live';
		reason = 'Street View obstructed; promoted verified storefront entrance photo';
	} else if (canPromoteInteriorFallback) {
		recommendedMode = 'live';
		reason = 'Street View obstructed; promoted verified restaurant interior photo';
	}

	if (recommendedMode === 'street' && bestSvCand) {
		if (bestSvCand.kind === 'streetview_doorway') {
			reason = opts.hasDifferentDoorwayAddress
				? 'Targeted doorway Street View angle'
				: 'Doorway-matched Street View angle';
		} else if (
			bestSvCand.kind === 'streetview_alt' ||
			bestSvCand.kind === 'mapillary' ||
			bestSvCand.kind === 'kartaview'
		) {
			reason = primaryStreetViewBlocked
				? 'Auto-swapped to unobstructed alternate street angle'
				: 'Selected clearer alternate street angle';
		} else {
			reason = 'Primary Street View is clearest';
		}
	}

	let chosenSv: HeroStreetViewChoice | null = bestSvCand?.streetView ?? null;
	if (
		bestSvCand &&
		primarySv &&
		bestSvCand.kind !== 'streetview_primary' &&
		bestSvCand.kind !== 'streetview_doorway' &&
		!primaryStreetViewBlocked &&
		bestSvCand.compositeScore < primarySv.compositeScore + 8
	) {
		chosenSv = primarySv.streetView ?? bestSvCand.streetView ?? null;
		if (recommendedMode === 'street') {
			reason = 'Primary Street View is clearest';
		}
	}

	return {
		configured: true,
		bbl: opts.bbl,
		recommendedMode,
		reason,
		bestStreetView: chosenSv,
		bestStreetViewScore: bestSvCand ? bestSvCand.compositeScore : null,
		bestPlacePhotoName: bestPlaceCand?.placePhotoName ?? opts.fallbackPlacePhotoName ?? null,
		bestPlacePhotoIsExterior: bestPlaceIsExterior,
		bestPlacePhotoKind,
		bestPlacePhotoMatchesTarget: bestPlaceMatchesTarget,
		primaryStreetViewBlocked,
		evaluatedCount: opts.candidates.length
	};
}

export interface SideBySideModelChoice {
	bestStreetViewIndex?: number | null;
	streetViewBlocked?: boolean;
	bestPlacePhotoIndex?: number | null;
	bestPlacePhotoKind?: string | null;
	recommendedMode?: string | null;
	reason?: string | null;
}

export interface SideBySideCandidateDescriptor {
	idx: number;
	type: 'street' | 'place';
	isPrimaryStreet?: boolean;
	streetView?: HeroStreetViewChoice | null;
	placePhotoName?: string | null;
}

/**
 * Deterministic guardrail layer over a single side-by-side multimodal LLM photo selection.
 * Validates returned indices against candidate types and enforces strict editorial invariants:
 *  - NEVER promotes food/drinks/logos (`other`) as the default hero.
 *  - NEVER promotes `interior` or `doorway` on whole-building pages (no focused tenant).
 *  - NEVER promotes `interior` or `doorway` when Street View is unobstructed.
 */
export function resolveSideBySideHeroSelection(opts: {
	bbl: string;
	candidates: SideBySideCandidateDescriptor[];
	modelChoice: SideBySideModelChoice | null;
	hasFocusedTenant: boolean;
	bestPlaceMeta?: HeroPlaceMeta | null;
	fallbackPlacePhotoName?: string | null;
}): HeroPhotoSelectionResponse {
	const byIdx = new Map(opts.candidates.map((c) => [c.idx, c]));
	const streetCands = opts.candidates.filter((c) => c.type === 'street' && c.streetView);
	const placeCands = opts.candidates.filter((c) => c.type === 'place' && c.placePhotoName);
	const primaryStreet = streetCands.find((c) => c.isPrimaryStreet) ?? streetCands[0] ?? null;

	const raw = opts.modelChoice ?? {};
	const pickedSv =
		typeof raw.bestStreetViewIndex === 'number' && Number.isInteger(raw.bestStreetViewIndex)
			? byIdx.get(raw.bestStreetViewIndex)
			: null;
	const chosenSvCand =
		pickedSv && pickedSv.type === 'street' && pickedSv.streetView ? pickedSv : primaryStreet;

	const modelExplicitlyRejectedPlaces =
		opts.modelChoice != null && raw.bestPlacePhotoIndex === null;
	const pickedPlace =
		typeof raw.bestPlacePhotoIndex === 'number' && Number.isInteger(raw.bestPlacePhotoIndex)
			? byIdx.get(raw.bestPlacePhotoIndex)
			: null;
	const chosenPlaceCand =
		pickedPlace && pickedPlace.type === 'place' && pickedPlace.placePhotoName
			? pickedPlace
			: modelExplicitlyRejectedPlaces
				? null
				: placeCands[0] ?? null;

	const rawKind = String(raw.bestPlacePhotoKind || '').toLowerCase().trim();
	const bestPlacePhotoKind: BestPlacePhotoKind =
		rawKind === 'exterior' || rawKind === 'doorway' || rawKind === 'interior' ? rawKind : 'other';

	const streetViewBlocked = Boolean(raw.streetViewBlocked) || !chosenSvCand;
	const bestPlacePhotoName =
		chosenPlaceCand?.placePhotoName ??
		(modelExplicitlyRejectedPlaces ? null : opts.fallbackPlacePhotoName ?? null);
	const bestPlaceIsExterior = bestPlacePhotoKind === 'exterior' || bestPlacePhotoKind === 'doorway';

	let recommendedMode: 'street' | 'live' =
		String(raw.recommendedMode || '').toLowerCase().trim() === 'live' ? 'live' : 'street';

	// Hard editorial guardrails (independent of model output):
	if (!bestPlacePhotoName) {
		recommendedMode = 'street';
	} else if (bestPlacePhotoKind === 'other') {
		recommendedMode = 'street';
	} else if (!opts.hasFocusedTenant) {
		// Whole-building page: exterior Place photo only (never an interior or single-tenant doorway)
		if (bestPlacePhotoKind !== 'exterior') {
			recommendedMode = 'street';
		}
	} else {
		// Focused tenant page: exterior can win anytime; doorway/interior only when Street View is blocked
		if (
			(bestPlacePhotoKind === 'doorway' || bestPlacePhotoKind === 'interior') &&
			!streetViewBlocked
		) {
			recommendedMode = 'street';
		}
	}

	const cleanReason =
		typeof raw.reason === 'string' && raw.reason.trim()
			? raw.reason.trim().slice(0, 180)
			: recommendedMode === 'live'
				? 'Selected verified storefront photo'
				: 'Selected clearest street view';

	return {
		configured: true,
		bbl: opts.bbl,
		recommendedMode,
		reason: cleanReason,
		bestStreetView: chosenSvCand?.streetView ?? null,
		bestStreetViewScore: null,
		bestPlacePhotoName,
		bestPlacePhotoIsExterior: bestPlaceIsExterior,
		bestPlacePhotoKind,
		bestPlacePhotoMatchesTarget: bestPlacePhotoKind !== 'other',
		bestPlaceMeta: opts.bestPlaceMeta ?? null,
		primaryStreetViewBlocked: streetViewBlocked,
		evaluatedCount: opts.candidates.length
	};
}

export interface RetailAnchorCandidate {
	address: string;
	tenantName: string;
	streetLabel: string;
}

export interface RetailAnchorBayLike {
	fullAddress: string;
	tenantName: string | null;
	hasListingHere: boolean;
	permitsCount: number;
	tone: string;
}

export interface RetailAnchorStreetGroupLike {
	streetLabel: string;
	isPrimaryStreet: boolean;
	bays: RetailAnchorBayLike[];
}

/**
 * For whole-building views of multi-street / superblock lots (like Penn South 212 9th Ave,
 * where the PLUTO primary address sits on a blank brick residential wall while all active
 * storefronts face 8th Ave), returns a central active retail doorway on the busiest non-primary
 * street so `/api/ai/hero-photo` includes a Street View probe of the real retail frontage.
 *
 * Returns `null` whenever the primary street already has a named tenant or active listing
 * (normal single-frontage and corner retail buildings stay untouched).
 */
export function pickWholeBuildingRetailAnchor(
	model: { streetGroups: RetailAnchorStreetGroupLike[] } | null | undefined
): RetailAnchorCandidate | null {
	if (!model || !Array.isArray(model.streetGroups) || model.streetGroups.length < 2) {
		return null;
	}

	const primaryGroup = model.streetGroups.find((g) => g.isPrimaryStreet);
	if (primaryGroup) {
		const primaryHasNamedTenant = primaryGroup.bays.some((b) => Boolean(b.tenantName?.trim()));
		const primaryHasListing = primaryGroup.bays.some((b) => b.hasListingHere);
		if (primaryHasNamedTenant || primaryHasListing) return null;
	}
	const primaryHasPermits = Boolean(primaryGroup?.bays.some((b) => b.permitsCount > 0));

	let bestGroup: {
		streetLabel: string;
		openBays: RetailAnchorBayLike[];
		activeBays: RetailAnchorBayLike[];
	} | null = null;

	for (const group of model.streetGroups) {
		if (group.isPrimaryStreet) continue;
		const activeBays = group.bays.filter(
			(b) =>
				Boolean(b.fullAddress?.trim()) &&
				Boolean(b.tenantName?.trim()) &&
				(b.tone === 'open' || b.tone === 'buildout')
		);
		if (activeBays.length === 0) continue;
		const openBays = activeBays.filter((b) => b.tone === 'open');
		if (
			!bestGroup ||
			openBays.length > bestGroup.openBays.length ||
			(openBays.length === bestGroup.openBays.length &&
				activeBays.length > bestGroup.activeBays.length)
		) {
			bestGroup = { streetLabel: group.streetLabel, openBays, activeBays };
		}
	}

	if (!bestGroup) return null;
	if (primaryHasPermits && bestGroup.openBays.length < 2) return null;

	const pool = bestGroup.openBays.length > 0 ? bestGroup.openBays : bestGroup.activeBays;
	const midIdx = Math.floor((pool.length - 1) / 2);
	const picked = pool[midIdx];
	if (!picked?.fullAddress?.trim() || !picked.tenantName?.trim()) return null;

	return {
		address: picked.fullAddress.trim(),
		tenantName: picked.tenantName.trim(),
		streetLabel: bestGroup.streetLabel
	};
}
