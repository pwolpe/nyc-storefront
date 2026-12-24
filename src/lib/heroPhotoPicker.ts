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
	| 'building_exterior'
	| 'interior_or_food'
	| 'blocked_or_unusable';

export interface HeroStreetViewChoice {
	provider: 'google' | 'mapillary';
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
	kind: 'streetview_primary' | 'streetview_doorway' | 'streetview_alt' | 'mapillary' | 'place_photo';
	viewType: HeroPhotoViewType;
	viewTypeConfidence: number;
	unobstructed: number; // 0..1 calibrated probability
	matchesTarget: number | null; // 0..1 calibrated probability (when tenant/place target exists)
	qualityScore: number; // 1..5 normalized score
	compositeScore: number;
	placePhotoName?: string | null;
	isOwnerUpload?: boolean;
	streetView?: HeroStreetViewChoice | null;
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
	bestPlacePhotoMatchesTarget: boolean;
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
		.filter((t) => t.length >= 2 && !['the', 'nyc', 'new', 'york', 'restaurant', 'cafe', 'bar', 'llc', 'inc'].includes(t));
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
 * Pre-ranks up to 10 Google Places photo entries using $0 metadata (aspect ratio, owner upload,
 * and resolution) so the Vision AI selector inspects the likeliest storefront exteriors first.
 */
export function rankPlacePhotoCandidates(
	rawPhotos: RawPlacePhoto[] | null | undefined,
	placeName?: string | null,
	maxCandidates = 6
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

		// Landscape framing strongly correlates with exterior storefront shots; portrait shots are overwhelmingly food/drinks.
		if (widthPx && heightPx) {
			const ratio = widthPx / heightPx;
			if (ratio >= 1.2 && ratio <= 2.15) score += 32;
			else if (ratio > 2.15 && ratio <= 2.8) score += 16;
			else if (ratio >= 1.02 && ratio < 1.2) score += 12;
			else if (ratio >= 0.92 && ratio < 1.02) score += 2; // square
			else score -= 14; // portrait
			if (widthPx >= 900) score += 5;
			else if (widthPx < 400) score -= 10;
		}

		// Business owners frequently upload clean exterior storefront photos as their top 1–2 assets.
		if (isOwnerUpload) score += 26;

		// Slight preference for Google's own top-ranked ordering as a tie-breaker.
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
 * Converts calibrated Decision 2 multimodal answers into a comparable 0..100 storefront score.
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
}): number {
	const unobstructed = Math.max(0, Math.min(1, opts.unobstructed));
	const qualityNorm = Math.max(0, Math.min(1, (opts.qualityScore - 1) / 4));
	const matchVal = opts.matchesTarget != null ? Math.max(0, Math.min(1, opts.matchesTarget)) : null;

	// Interior/food/rooftop photos are never valid storefront hero candidates.
	if (opts.viewType === 'interior_or_food') {
		return Math.round((qualityNorm * 12 + (matchVal ?? 0) * 6) * 10) / 10;
	}

	let base = 0;
	if (opts.viewType === 'storefront_exterior') {
		base = 44;
	} else if (opts.viewType === 'building_exterior') {
		base = 30;
	} else {
		// blocked_or_unusable
		base = 6;
	}

	let score = base + unobstructed * 28 + qualityNorm * 18;

	// Reward matching the focused tenant / doorway signage strongly when user is inspecting a specific tenant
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

	// Doorway-targeted street view (e.g. 66 W 39th St around the corner from PLUTO's 1026 6th Ave)
	if (opts.kind === 'streetview_doorway') {
		score += opts.hasFocusedTenant ? 10 : 6;
	}

	// Owner-uploaded verified exterior Place photos tend to have crisp lighting & zero parked cars
	if (opts.kind === 'place_photo' && opts.viewType === 'storefront_exterior' && opts.isOwnerUpload) {
		score += 4;
	}

	// Slight stability bonus for primary Street View on generic whole-building pages when it's already clean
	if (
		opts.kind === 'streetview_primary' &&
		!opts.hasFocusedTenant &&
		opts.viewType !== 'blocked_or_unusable' &&
		unobstructed >= 0.72
	) {
		score += 5;
	}

	// Mapillary photos can vary in framing; prefer clean Google Street View on ties
	if (opts.kind === 'mapillary') {
		score -= 4;
	}

	return Math.round(Math.max(0, Math.min(115, score)) * 10) / 10;
}

/**
 * Selects:
 *  1. The best Street View angle (primary, doorway-targeted, ±14m unobstructed alternate, or Mapillary)
 *  2. The best Google Places photo (strongly preferring verified exterior storefront shots over food/interiors)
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
				primarySv.viewType === 'interior_or_food' ||
				primarySv.unobstructed < 0.45)
	);

	const bestSvCand = svCands[0] ?? null;

	// Best Place photo: prefer verified exterior storefront photos first; if none are exteriors,
	// still pick the highest-quality Place photo for the Live Photo tab (just marked non-exterior so
	// we never auto-promote a dish of food as the default storefront hero).
	const exteriorPlaceCands = placeCands.filter(
		(c) =>
			(c.viewType === 'storefront_exterior' || c.viewType === 'building_exterior') &&
			c.unobstructed >= 0.55
	);
	const bestPlaceCand = exteriorPlaceCands[0] ?? placeCands[0] ?? null;
	const bestPlaceIsExterior = Boolean(
		bestPlaceCand &&
			(bestPlaceCand.viewType === 'storefront_exterior' ||
				bestPlaceCand.viewType === 'building_exterior') &&
			bestPlaceCand.unobstructed >= 0.58
	);
	const bestPlaceMatchesTarget = Boolean(
		bestPlaceCand && (bestPlaceCand.matchesTarget === null || bestPlaceCand.matchesTarget >= 0.58)
	);

	// Decide default hero mode ('live' vs 'street')
	let recommendedMode: 'street' | 'live' = 'street';
	let reason = 'Primary Street View is clear';

	const svScore = bestSvCand?.compositeScore ?? -1;
	const svUnusable =
		!bestSvCand ||
		bestSvCand.viewType === 'blocked_or_unusable' ||
		bestSvCand.viewType === 'interior_or_food' ||
		bestSvCand.unobstructed < 0.48;

	// Promote verified exterior Google Places storefront photo as default when:
	// (a) No usable/unobstructed Street View angle exists, OR
	// (b) Focused tenant/restaurant view has a crisp, unobstructed, matching storefront photo that beats
	//     or matches Street View (e.g. Peppercorn Station's direct storefront photo vs parked-SUV Street View), OR
	// (c) Even on a building view, the verified storefront Place photo dramatically outscores Street View
	//     (e.g. primary/alt Street View is partially blocked or shadowed while Place photo is a crisp 5/5 facade).
	const canPromotePlacePhoto =
		bestPlaceIsExterior &&
		Boolean(bestPlaceCand?.placePhotoName) &&
		bestPlaceCand!.viewType === 'storefront_exterior' &&
		bestPlaceCand!.unobstructed >= 0.72 &&
		bestPlaceCand!.qualityScore >= 3.5 &&
		bestPlaceMatchesTarget;

	if (canPromotePlacePhoto) {
		if (svUnusable) {
			recommendedMode = 'live';
			reason = 'Street View obstructed; promoted verified exterior storefront photo';
		} else if (
			opts.hasFocusedTenant &&
			bestPlaceCand!.compositeScore >= svScore - 4
		) {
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
	}

	if (recommendedMode === 'street' && bestSvCand) {
		if (bestSvCand.kind === 'streetview_doorway') {
			reason = opts.hasDifferentDoorwayAddress
				? 'Targeted doorway Street View angle'
				: 'Doorway-matched Street View angle';
		} else if (bestSvCand.kind === 'streetview_alt' || bestSvCand.kind === 'mapillary') {
			reason = primaryStreetViewBlocked
				? 'Auto-swapped to unobstructed alternate street angle'
				: 'Selected clearer alternate street angle';
		} else {
			reason = 'Primary Street View is clearest';
		}
	}

	// Only override Street View when a non-primary angle is meaningfully better (avoid churn on ties)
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
		bestPlacePhotoMatchesTarget: bestPlaceMatchesTarget,
		primaryStreetViewBlocked,
		evaluatedCount: opts.candidates.length
	};
}
