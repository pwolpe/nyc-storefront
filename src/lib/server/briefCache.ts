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

export const STABLE_BRIEF_TTL_MS = 1000 * 60 * 60 * 72; // 72h for steady storefronts
export const FAST_BRIEF_TTL_MS = 1000 * 60 * 60 * 24; // 24h for buildouts / planned openings

export const buildingBriefCache = new PersistentCache<BuildingBriefResponse>(
	'ai-building-brief-v28',
	STABLE_BRIEF_TTL_MS,
	1200
);

export function invalidateBuildingBriefCache(bbl: string): void {
	const clean = (bbl || '').split('.')[0].trim();
	if (clean) buildingBriefCache.delete(clean);
}
