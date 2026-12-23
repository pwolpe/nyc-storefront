import type {
	BuildingListingSignal,
	BuildingLivePlace,
	BuildingStoryBeat,
	LiveReconciliation,
	TenantResolutionResult
} from '$lib/types';
import type { ParsedFormerTenant } from '$lib/historicalTenants';
import { PersistentCache } from './cache';
import type { OpenRouterCitation } from './openrouter';
import type { LivePlaceSignal } from './places';

export interface BuildingBriefResponse {
	configured: boolean;
	verdictTag?: string;
	summary: string;
	storyBeats?: BuildingStoryBeat[];
	formerTenants?: ParsedFormerTenant[];
	citations: OpenRouterCitation[];
	webGrounded: boolean;
	liveReconciliation?: LiveReconciliation | null;
	livePlaces?: BuildingLivePlace[];
	tenantResolution?: TenantResolutionResult | null;
	listing?: BuildingListingSignal | null;
	generatedAt?: number;
	error?: string;
}

/**
 * Single authoritative lot-level ground truth (keyed strictly by BBL, NEVER by ?space= or ?tenant=).
 * Guarantees that switching between Whole Building, doorway (?space=), and business (?tenant=) lenses
 * on the same building can NEVER see conflicting Google Places or Decision 2 entity verdicts.
 */
export interface CachedLotTruth {
	bbl: string;
	rawPlaces: LivePlaceSignal[];
	clientPlaces: BuildingLivePlace[];
	tenantResolution: TenantResolutionResult | null;
	updatedAt: number;
}

export const STABLE_BRIEF_TTL_MS = 1000 * 60 * 60 * 72; // 72h for steady storefronts
export const FAST_BRIEF_TTL_MS = 1000 * 60 * 60 * 24; // 24h for buildouts / planned openings

export const buildingBriefCache = new PersistentCache<BuildingBriefResponse>(
	'ai-building-brief-v30',
	STABLE_BRIEF_TTL_MS,
	1200
);

export const lotTruthCache = new PersistentCache<CachedLotTruth>(
	'building-lot-truth-v1',
	FAST_BRIEF_TTL_MS,
	2000
);

export function invalidateBuildingBriefCache(bbl: string): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (clean) {
		buildingBriefCache.delete(clean);
		lotTruthCache.delete(clean);
	}
}
