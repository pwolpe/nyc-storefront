import type { VacancyArchetype, VacancyDiagnosisResult } from './types';

export interface VacancyDiagnosisInput {
	bbl: string;
	address: string;
	borough: string;
	clusterName: string;
	streetName: string;
	between?: string;
	vacantUnits: number;
	totalUnits: number;
	consecutiveVacantYears: number;
	retailAreaSqft: number | null;
	yearBuilt: number | null;
	floors: number | null;
	zoning: string;
	bldgClass: string;
	historicDistrict: string | null;
	landmarkName: string | null;
	builtFar: number | null;
	maxAllowedFar: number | null;
	unusedFarRatio: number | null;
	activeSidewalkShed: { issuedDate?: string; daysActive?: number; address?: string } | null;
	recentPermits: Array<{ date: string; jobType: string; workType: string; description: string }>;
	lastSale: { date: string; amount: number } | null;
	oathCount: number;
	complaints311Count: number;
	taxLien: boolean;
	facadeUnsafe: boolean;
	evictionCount: number;
	openingSignal: { kind: string; label: string; detail?: string; date?: string } | null;
	closingSignal: { kind: string; label: string; detail?: string; date?: string } | null;
	listing: {
		status: string;
		askingRent?: string | null;
		broker?: string | null;
		annualPerSqftUsd?: number | null;
		daysOnMarket?: number | null;
	} | null;
	corridorMedianPsf?: number | null;
	streetViewSignText?: string | null;
	landlordPortfolio: {
		entityName: string;
		totalBuildings: number;
		totalStorefronts: number;
		vacantStorefronts: number;
		financingPosture?: string | null;
	} | null;
	formerTenants: string[];
	blockRate: number;
	clusterRate: number;
	subwayRecoveryPct?: number | null;
	fieldNoteVerdict?: string | null;
	fieldNoteSummary?: string | null;
	recentLpcPermit?: { docket: string; date: string; workTypes: string } | null;
	stopWorkOrders?: number;
	cannabisEnforcementCount?: number;
	coIssuedYear?: string | null;
}

export const VACANCY_ARCHETYPE_META: Record<
	VacancyArchetype,
	{ label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'indigo' }
> = {
	opening_soon: { label: 'Opening Soon / Active Buildout', tone: 'green' },
	land_bank_redev: { label: 'Redevelopment Potential', tone: 'indigo' },
	physical_legal_bottleneck: { label: 'Active Work / Compliance on File', tone: 'amber' },
	chronic_mismatch: { label: 'Multi-Year Vacancy', tone: 'red' },
	newly_vacant: { label: 'Newly Vacant / In Transition', tone: 'slate' }
};

export function isVacancyArchetype(value: unknown): value is VacancyArchetype {
	return (
		value === 'opening_soon' ||
		value === 'land_bank_redev' ||
		value === 'physical_legal_bottleneck' ||
		value === 'chronic_mismatch' ||
		value === 'newly_vacant'
	);
}

/**
 * Pure deterministic baseline classifier from already-fetched NYC records.
 * Used both as a strong signal anchor for the LLM and as a reliable zero-latency fallback.
 */
export function classifyVacancyDeterministic(input: VacancyDiagnosisInput): VacancyDiagnosisResult {
	const evidence: string[] = [];

	const fieldNoteIndicatesBuildout = Boolean(
		(input.fieldNoteVerdict && /buildout|opening|coming\s+soon|leased|reopen/i.test(input.fieldNoteVerdict)) ||
			(input.fieldNoteSummary &&
				/\b(active\s+(?:interior\s+)?buildout|signed\s+a\s+lease|new\s+lease|opening\s+soon|reached\s+full\s+retail\s+occupancy|leased\s+to)\b/i.test(
					input.fieldNoteSummary
				))
	);
	const hasOpeningBuildout = Boolean(
		fieldNoteIndicatesBuildout ||
			(input.openingSignal &&
				['opening', 'license', 'sign', 'buildout'].includes(input.openingSignal.kind)) ||
			(input.recentLpcPermit && parseInt((input.recentLpcPermit.date || '').slice(0, 4), 10) >= 2025)
	);
	const hasActiveCommercialPermit = input.recentPermits.some((p) => {
		const yr = parseInt((p.date || '').slice(0, 4), 10);
		return (
			Number.isFinite(yr) &&
			yr >= 2024 &&
			!/demolition|full demo|scaffold|shed/i.test(`${p.jobType} ${p.workType} ${p.description}`)
		);
	});
	const hasDemoOrNb = Boolean(
		input.openingSignal && ['demolished', 'redevelopment'].includes(input.openingSignal.kind)
	) ||
		input.recentPermits.some((p) =>
			/\b(nb|new building|dm|demolition)\b/i.test(`${p.jobType} ${p.workType} ${p.description}`)
		);

	const highUnusedFar =
		input.unusedFarRatio != null &&
		input.unusedFarRatio >= 0.4 &&
		input.builtFar != null &&
		input.maxAllowedFar != null &&
		input.maxAllowedFar - input.builtFar >= 1.5;

	const portfolioVacRate =
		input.landlordPortfolio && input.landlordPortfolio.totalStorefronts >= 4
			? input.landlordPortfolio.vacantStorefronts / input.landlordPortfolio.totalStorefronts
			: 0;
	const multiEmptyLandlord =
		Boolean(input.landlordPortfolio && input.landlordPortfolio.vacantStorefronts >= 3 && portfolioVacRate >= 0.25);

	const hasPhysicalBottleneck = Boolean(
		input.activeSidewalkShed ||
			input.facadeUnsafe ||
			input.taxLien ||
			input.evictionCount > 0 ||
			(input.stopWorkOrders ?? 0) > 0 ||
			(input.cannabisEnforcementCount ?? 0) > 0 ||
			input.closingSignal?.kind === 'evicted'
	);

	// Collect top factual evidence bullets
	if (input.openingSignal) {
		evidence.push(`Post-DOF filing: ${input.openingSignal.label}`);
	}
	if (input.recentLpcPermit) {
		evidence.push(`LPC historic permit: ${input.recentLpcPermit.workTypes} (${input.recentLpcPermit.date.slice(0, 4)})`);
	}
	if ((input.stopWorkOrders ?? 0) > 0) {
		evidence.push('Active DOB Stop Work Order');
	}
	if ((input.cannabisEnforcementCount ?? 0) > 0) {
		evidence.push('NYC Sheriff / cannabis enforcement on record');
	}
	if (input.activeSidewalkShed) {
		const yrs =
			input.activeSidewalkShed.daysActive && input.activeSidewalkShed.daysActive >= 365
				? ` (${Math.round(input.activeSidewalkShed.daysActive / 365)}y)`
				: '';
		evidence.push(`Active sidewalk shed${yrs}`);
	}
	if (highUnusedFar && input.builtFar != null && input.maxAllowedFar != null && input.unusedFarRatio != null) {
		evidence.push(
			`${Math.round(input.unusedFarRatio * 100)}% unused air rights (${input.builtFar.toFixed(1)}/${input.maxAllowedFar.toFixed(1)} FAR)`
		);
	}
	if (input.consecutiveVacantYears >= 3) {
		evidence.push(`Empty ${input.consecutiveVacantYears} consecutive DOF years`);
	}
	if (multiEmptyLandlord && input.landlordPortfolio) {
		evidence.push(
			`Landlord holds ${input.landlordPortfolio.vacantStorefronts}/${input.landlordPortfolio.totalStorefronts} empty storefronts`
		);
	}
	if (input.taxLien) evidence.push('Active NYC tax lien on parcel');
	if (input.facadeUnsafe) evidence.push('DOB unsafe facade (FISP) flag');
	if (input.evictionCount > 0 || input.closingSignal?.kind === 'evicted') {
		evidence.push('Commercial marshal eviction on record');
	}
	if (input.historicDistrict || input.landmarkName) {
		evidence.push(`Landmark / historic review (${input.historicDistrict || input.landmarkName})`);
	}
	if (input.listing?.status === 'for_lease') {
		const spreadPct =
			input.listing.annualPerSqftUsd &&
			input.corridorMedianPsf &&
			input.corridorMedianPsf >= 20
				? Math.round(((input.listing.annualPerSqftUsd - input.corridorMedianPsf) / input.corridorMedianPsf) * 100)
				: null;
		const spreadNote =
			spreadPct !== null && Math.abs(spreadPct) >= 12
				? ` (${spreadPct > 0 ? '+' : ''}${spreadPct}% vs corridor median $${input.corridorMedianPsf}/SF)`
				: '';
		const domNote =
			input.listing.daysOnMarket != null && input.listing.daysOnMarket >= 45
				? `, ${input.listing.daysOnMarket}d on market`
				: '';
		evidence.push(
			`Actively marketed${input.listing.askingRent ? ` at ${input.listing.askingRent}` : ''}${spreadNote}${domNote}${input.listing.broker ? ` via ${input.listing.broker}` : ''}`
		);
	} else if (input.streetViewSignText) {
		evidence.push(`Street View For Lease sign (${input.streetViewSignText})`);
	}
	if (input.retailAreaSqft && input.retailAreaSqft >= 5000) {
		evidence.push(`Large ${input.retailAreaSqft.toLocaleString()} sq ft retail footprint`);
	}

	let archetype: VacancyArchetype = 'newly_vacant';
	let headline = 'Recent vacancy on DOF storefront roll';
	let explanation = `${input.address} shows a recent storefront vacancy on ${input.streetName} with no multi-year vacancy history on file.`;
	let confidence: 'high' | 'medium' | 'low' = 'medium';

	if (hasOpeningBuildout || (hasActiveCommercialPermit && !hasDemoOrNb && input.consecutiveVacantYears <= 4)) {
		archetype = 'opening_soon';
		headline = input.openingSignal
			? `Active commercial filing on record (${input.openingSignal.label})`
			: 'Recent commercial fit-out permit filed';
		explanation = `Active post-DOF commercial filings at ${input.address} indicate interior fit-out or tenant licensing activity on record.`;
		confidence = hasOpeningBuildout ? 'high' : 'medium';
	} else if (hasDemoOrNb || (highUnusedFar && (input.consecutiveVacantYears >= 2 || multiEmptyLandlord))) {
		archetype = 'land_bank_redev';
		headline = hasDemoOrNb
			? 'Demolition or new-building filings on record'
			: 'Underbuilt lot with substantial unused zoning FAR';
		explanation = highUnusedFar
			? `Per MapPLUTO, ${input.builtFar?.toFixed(1)} of ${input.maxAllowedFar?.toFixed(1)} maximum allowed FAR is currently built on this lot (${Math.round((input.unusedFarRatio || 0) * 100)}% unused zoning capacity).`
			: `Recent demolition or new-building filings appear in NYC DOB records for this parcel.`;
		confidence = hasDemoOrNb || (highUnusedFar && input.consecutiveVacantYears >= 3) ? 'high' : 'medium';
	} else if (hasPhysicalBottleneck) {
		archetype = 'physical_legal_bottleneck';
		headline = input.activeSidewalkShed
			? 'Active DOB sidewalk shed permit on record'
			: input.evictionCount > 0 || input.closingSignal?.kind === 'evicted'
				? 'Commercial marshal eviction on record'
				: 'Open building compliance or tax lien records on file';
		explanation = `Public records for ${input.address} list active building work or compliance filings (${evidence.slice(0, 2).join('; ')}).`;
		confidence = input.activeSidewalkShed || input.taxLien || input.facadeUnsafe ? 'high' : 'medium';
	} else if (input.consecutiveVacantYears >= 3) {
		archetype = 'chronic_mismatch';
		headline =
			input.retailAreaSqft && input.retailAreaSqft >= 4500
				? `${input.retailAreaSqft.toLocaleString()} sq ft space reported vacant ${input.consecutiveVacantYears}+ yrs`
				: `Reported vacant ${input.consecutiveVacantYears} consecutive DOF years`;
		explanation = `Reported vacant across ${input.consecutiveVacantYears} consecutive NYC DOF filings with no active commercial fit-out permits on record at ${input.streetName}.`;
		confidence = 'high';
	} else {
		archetype = 'newly_vacant';
		headline = input.closingSignal
			? `Recent post-DOF closing (${input.closingSignal.label})`
			: `Recent storefront vacancy on ${input.streetName}`;
		explanation = `${input.address} is a recent storefront vacancy on ${input.streetName} (block vacancy ${Math.round(input.blockRate * 100)}%) with no multi-year vacancy or redevelopment filings on record.`;
		confidence = 'medium';
	}

	const retailGapNote =
		input.retailAreaSqft && input.retailAreaSqft >= 5000
			? `Large ${input.retailAreaSqft.toLocaleString()} sq ft footprint often leases faster when subdivided into 2 smaller bays.`
			: input.retailAreaSqft && input.retailAreaSqft > 0 && input.retailAreaSqft <= 1200
				? `Compact ~${input.retailAreaSqft.toLocaleString()} sq ft footprint suits grab-and-go food, specialty retail, or neighborhood services.`
				: null;

	return {
		configured: true,
		bbl: input.bbl,
		archetype,
		archetypeLabel: VACANCY_ARCHETYPE_META[archetype].label,
		headline,
		explanation,
		evidence: evidence.slice(0, 3),
		retailGapNote,
		confidence
	};
}
