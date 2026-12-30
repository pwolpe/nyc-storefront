import { normalizeFrontageAddress, type BuildingSpaceLedger, type BuildingSpaceSummary, type FocusedTenantScope } from './buildingSpaces.ts';
import {
	buildRoomLineage,
	isEligibleLineageFormer,
	type RoomLineage,
	type RoomLineageStep
} from './buildingTimeline.ts';
import type { ParsedFormerTenant } from './historicalTenants.ts';
import { effectiveTenantStatus, isAwaitingInspectionDohmh, tenantNamesMatch } from './tenantStatus.js';
import type { BuildingStoryBeat, BuildingTenantItem } from './types';

function foldKey(s: string): string {
	return (s || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

/**
 * Pure canonical merger of NYC city-archive tenants + live web-discovered FORMER: tenants.
 * Shared between `+page.svelte` and offline fixture tests so UI filtering cannot drift from unit tests.
 */
export function mergeWebFormerTenants(opts: {
	dossierTenants: BuildingTenantItem[];
	webFormerTenants: ParsedFormerTenant[];
	focusedFrontageDisplay?: string | null;
	focusedTenantDisplay?: string | null;
}): BuildingTenantItem[] {
	const list: BuildingTenantItem[] = opts.dossierTenants.map((t) => ({ ...t }));
	for (const wt of opts.webFormerTenants || []) {
		const k = foldKey(wt.name);
		if (!k) continue;
		const existingIdx = list.findIndex((t) => {
			const s = foldKey(t.name);
			return s === k || (s.length >= 4 && k.length >= 4 && (s.includes(k) || k.includes(s)));
		});
		const inferredAddr = wt.address || opts.focusedFrontageDisplay || null;
		const inferredReplacedBy = wt.replacedBy || opts.focusedTenantDisplay || null;
		if (existingIdx !== -1) {
			const ex = list[existingIdx];
			if ((inferredReplacedBy && !ex.replacedBy) || (inferredAddr && !ex.address)) {
				list[existingIdx] = {
					...ex,
					...(inferredAddr && !ex.address ? { address: inferredAddr } : {}),
					...(inferredReplacedBy && !ex.replacedBy ? { replacedBy: inferredReplacedBy } : {})
				};
			}
			continue;
		}
		list.push({
			name: wt.name,
			category: wt.category || 'Former Storefront',
			source: 'WEB_ARCHIVE',
			status: 'former',
			firstDate: wt.firstDate,
			lastDate: wt.lastDate,
			inspections: 0,
			...(inferredAddr ? { address: inferredAddr, addresses: [inferredAddr] } : {}),
			...(inferredReplacedBy ? { replacedBy: inferredReplacedBy } : {})
		});
	}
	return list;
}

/**
 * Selects the top tenants to transmit in the Field Note payload, guaranteeing that the focused
 * tenant and ALL records (including OATH former bakeries/retail) at the focused doorway survive
 * the 14-item truncation limit on large multi-storefront buildings.
 */
export function selectBriefPayloadTenants(opts: {
	tenants: BuildingTenantItem[];
	focusedFrontageCompactKey?: string | null;
	focusedTenantName?: string | null;
	limit?: number;
}): BuildingTenantItem[] {
	const focusKey = opts.focusedFrontageCompactKey ?? null;
	const focusedTenant = opts.focusedTenantName ?? null;
	const limit = opts.limit ?? 14;

	const score = (t: BuildingTenantItem): number => {
		const matchesFocusedTenant = Boolean(focusedTenant && tenantNamesMatch(t.name, focusedTenant));
		const matchesFocusedDoor = Boolean(
			focusKey &&
				t.address &&
				normalizeFrontageAddress(t.address)?.compactKey === focusKey
		);
		return (
			(matchesFocusedTenant ? 250 : 0) +
			(matchesFocusedDoor ? 200 : 0) +
			(effectiveTenantStatus(t) === 'active' ? 100 : 0) +
			(isAwaitingInspectionDohmh(t) ? 20 : 0) +
			(t.source === 'SLA_ARCHIVE' || t.source === 'SIDEWALK_CAFE' ? 50 : 0) +
			(t.source === 'OPEN_RESTAURANTS' ? 30 : 0)
		);
	};

	return [...opts.tenants].sort((a, b) => score(b) - score(a)).slice(0, limit);
}

/**
 * Selects former storefronts eligible for the Storefront Spotlight "Previously here" chip strip.
 */
export function selectHeroFormerStorefronts(opts: {
	isSpaceScopedView: boolean;
	focusedSpace: BuildingSpaceSummary | null;
	formerTenantsList: BuildingTenantItem[];
	limit?: number;
}): BuildingTenantItem[] {
	const sourceList =
		opts.isSpaceScopedView && opts.focusedSpace
			? opts.focusedSpace.formerTenants
			: opts.formerTenantsList;
	return sourceList
		.filter((t) => isEligibleLineageFormer(t, Boolean(opts.isSpaceScopedView)))
		.slice(0, opts.limit ?? 3);
}

/**
 * Canonical builder for the Storefront Spotlight "WHAT USED TO BE HERE" Room Lineage rail.
 * Enforces multi-space / shared-address gating and anchors active tenant start years against
 * verified Highlights / Field Note founding years rather than truncated rolling DOHMH windows.
 */
export function computeBuildingRoomLineage(opts: {
	isSpaceScopedView: boolean;
	isTenantScopedView: boolean;
	spaceLedger: BuildingSpaceLedger | null;
	focusedSpace: BuildingSpaceSummary | null;
	focusedTenantScope: FocusedTenantScope | null;
	activeTenantsList: BuildingTenantItem[];
	formerTenantsList: BuildingTenantItem[];
	sharedAddressTenants: BuildingTenantItem[];
	storyBeats?: BuildingStoryBeat[] | null;
	fieldNoteSummary?: string | null;
	maxFormer?: number;
}): RoomLineage | null {
	const scopedActive =
		opts.isSpaceScopedView && opts.focusedSpace
			? opts.focusedSpace.activeTenants
			: opts.activeTenantsList;
	const scopedFormer =
		opts.isSpaceScopedView && opts.focusedSpace
			? opts.focusedSpace.formerTenants
			: opts.formerTenantsList;

	// On whole-building view of a multi-address lot, skip a single collapsed lineage (each doorway has its own)
	if (!opts.isSpaceScopedView && !opts.isTenantScopedView && opts.spaceLedger?.isMultiSpace) {
		return null;
	}
	// On whole-building view of a shared-address multi-bay lot (2+ active restaurants, no ?tenant= selected),
	// don't collapse both bays into one ambiguous chain
	if (!opts.isTenantScopedView && opts.sharedAddressTenants.length >= 2) {
		return null;
	}

	return buildRoomLineage({
		activeTenants: scopedActive,
		formerTenants: scopedFormer,
		focusedTenantName:
			opts.isTenantScopedView && opts.focusedTenantScope
				? opts.focusedTenantScope.displayName
				: null,
		coTenants:
			opts.isTenantScopedView && opts.focusedTenantScope
				? opts.focusedTenantScope.coTenants
				: [],
		isExactSpace: Boolean(opts.isSpaceScopedView || !opts.spaceLedger?.isMultiSpace),
		maxFormer: opts.maxFormer ?? 4,
		storyBeats: opts.storyBeats,
		fieldNoteSummary: opts.fieldNoteSummary
	});
}

/**
 * Formats the subtle tenure badge ("29 yrs", "1 yr", "New") for a Room Lineage stop.
 * Never fabricates a tenure badge from a truncated rolling observation window (`datePrecision === 'observed'`).
 */
export function formatLineageStepTenure(
	step: Pick<RoomLineageStep, 'years' | 'current' | 'datePrecision'>,
	currentYear = new Date().getFullYear()
): string | null {
	if (step.datePrecision === 'observed') return null;
	if (step.datePrecision === 'new' || step.years === 'New') return null;
	const years = step.years;
	if (!years) return null;
	const yrs = [...years.matchAll(/\b(18\d{2}|19\d{2}|20\d{2})\b/g)].map((m) => parseInt(m[1], 10));
	if (yrs.length === 0) return null;
	const start = yrs[0];
	const end = yrs.length >= 2 ? yrs[1] : step.current ? currentYear : start;
	const span = end - start;
	if (step.current && span <= 0) return 'New';
	if (span >= 2) return `${span} yrs`;
	if (span === 1) return '1 yr';
	return null;
}
