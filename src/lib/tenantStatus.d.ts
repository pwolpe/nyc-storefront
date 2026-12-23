import type { BuildingLivePlace, BuildingTenantItem, TenantResolutionResult } from './types';

export const EXPLICIT_STOREFRONT_TYPE_RE: RegExp;
export function hasExplicitStorefrontType(primaryType: string | null | undefined): boolean;
export function isPlaceholderBusinessName(name: string | null | undefined): boolean;
export function isGenericStorefrontName(name: string | null | undefined): boolean;
export function cleanPlaceDisplayName(raw: string | null | undefined): string;
export function foldTenantName(name: string | null | undefined): string;
export function tenantNamesMatch(
	a: string | null | undefined,
	b: string | null | undefined
): boolean;
export function areTenantsEquivalent(
	a: string | null | undefined,
	b: string | null | undefined,
	resolution?: TenantResolutionResult | null
): boolean;
export function lookupPlaceStorefrontVerdict(
	place: { name?: string | null },
	resolution?: TenantResolutionResult | null
): boolean | null;
export function isPlaceVerifiedGroundFloor(
	place: BuildingLivePlace,
	resolution?: TenantResolutionResult | null,
	fallbackCheck?: (p: BuildingLivePlace) => boolean
): boolean;
export function isRelocationSuppressedByResolution(
	tenantName: string | null | undefined,
	resolution?: TenantResolutionResult | null
): boolean;
export function isDohmhPlaceholderDate(raw: string | null | undefined): boolean;
export function parseRealDohmhDate(raw: string | null | undefined): string | null;

export interface ClassifiedDohmhTenant {
	status: 'active' | 'recent';
	firstDate: string | null;
	lastDate: string | null;
	gradeDate: string | null;
	awaitingInspection: boolean;
}

export function classifyDohmhTenant(input: {
	firstDateRaw?: string | null;
	lastDateRaw?: string | null;
	gradeDateRaw?: string | null;
	nowYear?: number;
}): ClassifiedDohmhTenant;

export function compactDohmhStatusCode(
	lastDateRaw: string | null | undefined,
	nowYear?: number
): 'a' | 'r';

export function isAwaitingInspectionDohmh(t: {
	source?: string;
	status?: string;
	firstDate?: string | null;
	lastDate?: string | null;
	awaitingInspection?: boolean;
}): boolean;

export function effectiveTenantStatus(t: {
	source?: string;
	status?: 'active' | 'recent' | 'former';
	firstDate?: string | null;
	lastDate?: string | null;
	awaitingInspection?: boolean;
}): 'active' | 'recent' | 'former';

export function isNamedBusinessCandidate(label: string | null | undefined): boolean;

export function selectPlacesCandidateNames(opts: {
	tenants?: Array<{
		name: string;
		source?: string;
		status?: string;
		firstDate?: string | null;
		lastDate?: string | null;
		awaitingInspection?: boolean;
	}>;
	openingLabel?: string | null;
	focusedTenant?: string | null;
	maxCandidates?: number;
}): string[];

export function partitionBuildingTenants(opts: {
	tenants: BuildingTenantItem[];
	livePlaces?: BuildingLivePlace[];
	isGroundFloorPlace?: (p: BuildingLivePlace) => boolean;
	resolution?: TenantResolutionResult | null;
	latestDofVacant?: number;
	latestDofOccupied?: number;
	consecutiveVacantYears?: number;
	reconciledReopened?: boolean;
}): {
	active: BuildingTenantItem[];
	recent: BuildingTenantItem[];
	former: BuildingTenantItem[];
};

export function evaluateBriefWebSearchNeed(opts: {
	isResidentialOnly?: boolean;
	focusAddress?: string | null;
	focusedTenant?: string | null;
	latestDofRow?: { vacant: number; total: number } | null;
	hasPostDofSignal?: boolean;
	hasRecentPermit?: boolean;
	hasDroppedFiling?: boolean;
	livePlaces?: Array<{
		name: string;
		businessStatus: string;
		isGroundFloorRetail?: boolean;
		reviewCount?: number | null;
	}>;
	isGroundFloorPlace?: (p: any) => boolean;
	tenants?: Array<{
		name: string;
		source?: string;
		status?: string;
		firstDate?: string | null;
		lastDate?: string | null;
		awaitingInspection?: boolean;
	}>;
}): {
	useOnlineSearch: boolean;
	allowDecisionSkip: boolean;
	reason: string;
};
