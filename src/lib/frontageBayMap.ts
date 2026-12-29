import {
	matchAddressToFrontage,
	normalizeFrontageAddress,
	type BuildingFrontage,
	type BuildingSpaceLedger
} from './buildingSpaces.ts';
import type { ActiveStorefrontPermit } from './storefrontPermits';

export type BayTone = 'open' | 'buildout' | 'lease' | 'evicted' | 'vacant' | 'neutral';

export interface BayMapTile {
	key: string;
	slug: string | null;
	doorLabel: string;
	fullAddress: string;
	isPrimary: boolean;
	isSelected: boolean;
	tenantName: string | null;
	extraTenantCount: number;
	permitsCount: number;
	permitLabel: string | null;
	hasListingHere: boolean;
	tone: BayTone;
	statusLine: string;
	secondaryNote: string | null;
}

export interface StreetBayGroup {
	streetKey: string;
	streetLabel: string;
	isPrimaryStreet: boolean;
	roleLabel: string | null;
	bays: BayMapTile[];
}

export interface LotWideListingBadge {
	label: string;
	sub: string;
}

export interface LotWideTenantChip {
	name: string;
	sub: string;
	isSelected: boolean;
}

export interface FrontageBayMapModel {
	totalDoorways: number;
	streetCount: number;
	isWholeBuildingActive: boolean;
	lotSizeLabel: string | null;
	retailSqftLabel: string | null;
	streetGroups: StreetBayGroup[];
	lotWideListing: LotWideListingBadge | null;
	lotWideTenants: LotWideTenantChip[];
}

export interface FrontageBayMapListingInput {
	status: string;
	address?: string | null;
	groundSqft?: number | null;
	totalSqft?: number | null;
	askingRent?: string | null;
	monthlyRentUsd?: number | null;
	broker?: string | null;
	listingType?: string | null;
}

function moneyShort(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n) || n <= 0) return '';
	if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 10_000) return `$${Math.round(n / 1000)}k`;
	return `$${Math.round(n).toLocaleString('en-US')}`;
}

function formatStreetLabel(frontage: BuildingFrontage): string {
	// Extract the display street portion from `display` (e.g. "75 Grand St" -> "Grand St", "31½ Greene St" -> "Greene St")
	const stripped = frontage.display.replace(/^\S+\s+/, '').trim();
	return stripped || frontage.streetKey;
}

function formatDoorShort(frontage: BuildingFrontage): string {
	// Keep "St"/"Ave" on numbered streets/avenues ("100 8th Ave", "262 W 15th St", "115 7th Ave");
	// trim trailing suffix only on named streets ("75 Grand St" -> "75 Grand", "31½ Greene St" -> "31½ Greene").
	if (/\b\d+(?:st|nd|rd|th)\s+(?:St|Ave|Pl|Rd)\b/i.test(frontage.display)) {
		return frontage.display;
	}
	return frontage.display.replace(/\s+(?:St|Ave|Blvd|Pl|Rd|Ln|Sq)$/i, '').trim() || frontage.display;
}

function summarizeBayPermits(permits: ActiveStorefrontPermit[]): string | null {
	if (permits.length === 0) return null;
	const top = permits[0];
	if (top.isPendingFiling) {
		if (/sign/i.test(top.workType)) return 'Sign plans';
		return top.filingStatusLabel === 'Plans Approved (Pre-Permit)' ? 'Plans approved' : 'DOB review';
	}
	const cost = permits.reduce((max, p) => Math.max(max, p.estimatedCost ?? 0), 0);
	if (top.tenantClue) {
		return cost >= 10000 ? `${top.tenantClue} · ${moneyShort(cost)}` : `${top.tenantClue} buildout`;
	}
	if (/sign/i.test(top.workType)) return 'Sign permit';
	return cost >= 10000 ? `${moneyShort(cost)} buildout` : 'Active permit';
}

/**
 * Builds a clean, strictly honest architectural Street-Frontage Bay Map for
 * multi-doorway, corner, or mixed-signal NYC buildings.
 * Returns `null` on simple single-bay lots so standard pages stay completely uncluttered.
 */
export function buildFrontageBayMap(opts: {
	primaryAddress: string;
	frontages: BuildingFrontage[];
	spaceLedger: BuildingSpaceLedger;
	activePermits?: ActiveStorefrontPermit[];
	activeListing?: FrontageBayMapListingInput | null;
	retailAreaSqft?: number | null;
	lotFrontFt?: number | null;
	lotDepthFt?: number | null;
	focusedFrontageSlug?: string | null;
	focusedTenantName?: string | null;
	isEvictionReopened?: boolean;
	reopenedSpaceBizName?: string | null;
}): FrontageBayMapModel | null {
	const { frontages, spaceLedger } = opts;
	if (!frontages || frontages.length < 2) return null;

	const activePermits = opts.activePermits || [];
	const primaryStreetKey =
		frontages.find((f) => f.isPrimary)?.compactStreetKey ??
		normalizeFrontageAddress(opts.primaryAddress)?.compactStreetKey ??
		frontages[0].compactStreetKey;

	const distinctStreets = new Set(frontages.map((f) => f.compactStreetKey));
	const hasActiveLease = opts.activeListing?.status === 'for_lease';
	const hasActivePermits = activePermits.length > 0;
	const hasEviction = frontages.some((f) => f.hasMarshalEviction);
	const hasMixedSignals =
		distinctStreets.size >= 2 ||
		frontages.length >= 3 ||
		(hasActiveLease && (spaceLedger.spaces.some((s) => s.activeTenants.length > 0) || hasActivePermits)) ||
		(hasActivePermits && frontages.length >= 2) ||
		hasEviction;

	if (!hasMixedSignals) return null;

	// Map each active permit to its exact doorway frontage (only when uniquely matched!)
	const permitsByCompactKey = new Map<string, ActiveStorefrontPermit[]>();
	for (const pm of activePermits) {
		if (!pm.permitAddress) continue;
		const matched = matchAddressToFrontage(pm.permitAddress, frontages);
		if (!matched) continue;
		const arr = permitsByCompactKey.get(matched.compactKey) || [];
		arr.push(pm);
		permitsByCompactKey.set(matched.compactKey, arr);
	}

	// Check if active lease listing uniquely matches one specific doorway (never guess on ranges like "75-85 Grand St"!)
	const matchedListingFrontage =
		hasActiveLease && opts.activeListing?.address
			? matchAddressToFrontage(opts.activeListing.address, frontages)
			: null;
	// Also treat a listing whose raw address matches the primary building address ONLY when retailSqft is a whole single bay;
	// on multi-bay lots where listedSqft < 85% of total retailAreaSqft and the listing address is just the building's primary
	// address (e.g. "75 Grand St" representing the "75-85 Grand St" tax lot), keep it honestly in lot-wide!
	const listedSqft = opts.activeListing?.groundSqft ?? opts.activeListing?.totalSqft ?? null;
	const isPartialLotWideListing = Boolean(
		hasActiveLease &&
			matchedListingFrontage?.isPrimary &&
			listedSqft &&
			opts.retailAreaSqft &&
			listedSqft < opts.retailAreaSqft * 0.85 &&
			frontages.length >= 3
	);
	const pinnedListingKey =
		matchedListingFrontage && !isPartialLotWideListing ? matchedListingFrontage.compactKey : null;

	const spaceByKey = new Map(spaceLedger.spaces.map((s) => [s.frontage.compactKey, s]));

	// Group frontages by street
	const streetMap = new Map<string, BuildingFrontage[]>();
	for (const f of frontages) {
		const arr = streetMap.get(f.compactStreetKey) || [];
		arr.push(f);
		streetMap.set(f.compactStreetKey, arr);
	}

	const streetEntries = [...streetMap.entries()].sort(([keyA, listA], [keyB, listB]) => {
		if (keyA === primaryStreetKey) return -1;
		if (keyB === primaryStreetKey) return 1;
		return listB.length - listA.length;
	});

	const streetGroups: StreetBayGroup[] = streetEntries.map(([sKey, list]) => {
		const sorted = [...list].sort((a, b) => {
			const numA = a.houseRange?.[0] ?? Number.MAX_SAFE_INTEGER;
			const numB = b.houseRange?.[0] ?? Number.MAX_SAFE_INTEGER;
			if (numA !== numB) return numA - numB;
			return a.houseNum.localeCompare(b.houseNum);
		});

		const bays: BayMapTile[] = sorted.map((f) => {
			const sp = spaceByKey.get(f.compactKey);
			const activeTenants = sp?.activeTenants ?? [];
			const bayPermits = permitsByCompactKey.get(f.compactKey) ?? [];
			const permitLabel = summarizeBayPermits(bayPermits);
			const hasListingHere = pinnedListingKey === f.compactKey;
			const primaryTenant = activeTenants[0] ?? null;
			const extraTenantCount = Math.max(0, activeTenants.length - 1);

			const isSelected = Boolean(
				opts.focusedFrontageSlug
					? opts.focusedFrontageSlug === f.slug
					: opts.focusedTenantName &&
						primaryTenant &&
						primaryTenant.name.toLowerCase() === opts.focusedTenantName.toLowerCase()
			);

			let tone: BayTone = 'neutral';
			let statusLine = 'Commercial bay';
			let secondaryNote: string | null = null;

			const doorReopened = Boolean(f.hasMarshalEviction && opts.isEvictionReopened);

			if (primaryTenant) {
				tone = 'open';
				const gradeBit =
					primaryTenant.healthGrade && primaryTenant.healthGrade !== 'Pending'
						? ` · Grade ${primaryTenant.healthGrade}`
						: '';
				statusLine = `${primaryTenant.name}${extraTenantCount > 0 ? ` +${extraTenantCount}` : gradeBit}`;
				if (permitLabel) secondaryNote = permitLabel;
				else if (hasListingHere) secondaryNote = 'For lease';
			} else if (bayPermits.length > 0) {
				tone = 'buildout';
				statusLine = permitLabel || 'Active permit';
				if (hasListingHere) secondaryNote = 'For lease';
			} else if (hasListingHere) {
				tone = 'lease';
				statusLine = opts.activeListing?.askingRent
					? `For lease · ${opts.activeListing.askingRent}`
					: listedSqft
						? `For lease · ${Math.round(listedSqft).toLocaleString('en-US')} SF`
						: 'For lease';
			} else if (f.hasMarshalEviction && !doorReopened) {
				tone = 'evicted';
				statusLine = 'Commercial eviction';
			} else if (doorReopened) {
				tone = 'open';
				statusLine = opts.reopenedSpaceBizName || 'Re-leased · Open';
			} else if (f.latestDofVacant) {
				tone = 'vacant';
				statusLine = 'Vacant (DOF)';
			}

			return {
				key: `bay:${f.compactKey}`,
				slug: f.isPrimary ? null : f.slug,
				doorLabel: formatDoorShort(f),
				fullAddress: f.fullDisplay,
				isPrimary: f.isPrimary,
				isSelected,
				tenantName: extraTenantCount === 0 ? (primaryTenant?.name ?? null) : null,
				extraTenantCount,
				permitsCount: bayPermits.length,
				permitLabel,
				hasListingHere,
				tone,
				statusLine,
				secondaryNote
			};
		});

		const isPrimaryStreet = sKey === primaryStreetKey;
		return {
			streetKey: sKey,
			streetLabel: formatStreetLabel(sorted[0]),
			isPrimaryStreet,
			roleLabel:
				streetEntries.length > 1
					? isPrimaryStreet
						? 'Main frontage'
						: sorted.length === 1
							? 'Corner / side doorway'
							: 'Side street frontage'
					: null,
			bays
		};
	});

	let lotWideListing: LotWideListingBadge | null = null;
	if (hasActiveLease && !pinnedListingKey) {
		const rentBit = opts.activeListing?.monthlyRentUsd
			? `${moneyShort(opts.activeListing.monthlyRentUsd)}/mo`
			: opts.activeListing?.askingRent || null;
		const sfBit =
			listedSqft && opts.retailAreaSqft && listedSqft < opts.retailAreaSqft * 0.85
				? `${Math.round(listedSqft).toLocaleString('en-US')} of ${Math.round(opts.retailAreaSqft).toLocaleString('en-US')} SF`
				: listedSqft
					? `${Math.round(listedSqft).toLocaleString('en-US')} SF`
					: null;
		const labelParts = ['For Lease', rentBit, sfBit].filter(Boolean);
		const brokerBit = opts.activeListing?.broker ? `via ${opts.activeListing.broker}` : null;
		lotWideListing = {
			label: labelParts.join(' · '),
			sub: [brokerBit, 'Exact bay not specified by broker'].filter(Boolean).join(' · ')
		};
	}

	const lotWideTenants: LotWideTenantChip[] = spaceLedger.lotWideActive.slice(0, 4).map((t) => ({
		name: t.name,
		sub: t.healthGrade && t.healthGrade !== 'Pending' ? `Grade ${t.healthGrade}` : t.category || 'On lot',
		isSelected: Boolean(
			opts.focusedTenantName && t.name.toLowerCase() === opts.focusedTenantName.toLowerCase()
		)
	}));

	const lotSizeLabel =
		opts.lotFrontFt && opts.lotDepthFt
			? `${Math.round(opts.lotFrontFt)} × ${Math.round(opts.lotDepthFt)} ft`
			: null;
	const retailSqftLabel =
		opts.retailAreaSqft && opts.retailAreaSqft > 0
			? `${Math.round(opts.retailAreaSqft).toLocaleString('en-US')} SF retail`
			: null;

	const isWholeBuildingActive = !opts.focusedFrontageSlug && !opts.focusedTenantName;

	return {
		totalDoorways: frontages.length,
		streetCount: streetGroups.length,
		isWholeBuildingActive,
		lotSizeLabel,
		retailSqftLabel,
		streetGroups,
		lotWideListing,
		lotWideTenants
	};
}
