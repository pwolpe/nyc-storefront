import { cleanAcrisPartyName } from './acrisParties.ts';
import { classifyAssetClassFromPluto } from './realEstateGraph.ts';
import type {
	AdjacentAssemblageLot,
	AdjacentAssemblageSummary,
	AffordableHousingInfo,
	AirRightsTransferItem,
	CommercialFitoutFiling,
	HpdAepStatus,
	PopsSpaceInfo,
	RealEstateAssetClass,
	RentStabilizationInfo,
	ZapZoningAction
} from './types.ts';

function num(v: unknown): number | null {
	if (v == null || v === '') return null;
	const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
	return Number.isFinite(n) ? n : null;
}

function titleCase(s: string | null | undefined): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, d, suf) => `${d}${suf.toLowerCase()}`);
}

export interface BuildingArchetypePresentation {
	assetClass: RealEstateAssetClass;
	label: string;
	isNonRetailDominant: boolean;
	shouldPromoteRealEstateStrip: boolean;
	emptyStorefrontPolicy: 'hide_if_zero' | 'show';
}

/**
 * Determines how a building page should adapt its framing based on its actual NYC real estate archetype —
 * ensuring an office tower, condo, walk-up rental, development site, or auto/industrial lot
 * feels native rather than awkwardly storefront-centric.
 */
export function classifyBuildingArchetype(params: {
	bldgClass?: string | null;
	residentialUnits?: number | null;
	commercialUnits?: number | null;
	officeArea?: number | null;
	retailArea?: number | null;
	bldgArea?: number | null;
	storefrontCount?: number | null;
}): BuildingArchetypePresentation {
	const { assetClass, label } = classifyAssetClassFromPluto(params);
	const storefronts = params.storefrontCount ?? 0;
	const isNonRetailDominant =
		assetClass === 'office' ||
		assetClass === 'condo_coop' ||
		assetClass === 'multifamily' ||
		assetClass === 'hotel' ||
		assetClass === 'industrial_auto' ||
		assetClass === 'development_land';

	return {
		assetClass,
		label,
		isNonRetailDominant,
		shouldPromoteRealEstateStrip: true,
		emptyStorefrontPolicy: isNonRetailDominant && storefronts === 0 ? 'hide_if_zero' : 'show'
	};
}

/**
 * Formats NYC rent-stabilization unit history (e.g. 2018 -> 2024) into one crisp trajectory line.
 */
export function formatRentStabTrajectory(
	rs: RentStabilizationInfo | null | undefined,
	totalResUnits?: number | null
): {
	headline: string;
	deltaText: string | null;
	tone: 'loss' | 'steady' | 'gain';
} | null {
	if (!rs) return null;
	const latest = rs.latestUnits;
	const earliest = rs.earliestUnits;
	const denom = totalResUnits && totalResUnits > 0 ? ` of ${totalResUnits}` : '';

	if (rs.earliestYear < rs.latestYear && earliest !== latest) {
		const diff = latest - earliest;
		const pctChange = earliest > 0 ? Math.round((diff / earliest) * 100) : null;
		const pctTail = pctChange != null ? ` (${pctChange > 0 ? '+' : ''}${pctChange}%)` : '';
		if (diff < 0) {
			return {
				headline: `${latest}${denom} rent-stabilized · down from ${earliest} in ${rs.earliestYear}${pctTail}`,
				deltaText: `${earliest} (${rs.earliestYear}) → ${latest} (${rs.latestYear})${pctTail}`,
				tone: 'loss'
			};
		}
		return {
			headline: `${latest}${denom} rent-stabilized · up from ${earliest} in ${rs.earliestYear}${pctTail}`,
			deltaText: `${earliest} (${rs.earliestYear}) → ${latest} (${rs.latestYear})${pctTail}`,
			tone: 'gain'
		};
	}

	return {
		headline: `${latest}${denom} rent-stabilized (${rs.earliestYear < rs.latestYear ? `steady ${rs.earliestYear}–${rs.latestYear}` : rs.latestYear})`,
		deltaText: null,
		tone: 'steady'
	};
}

function normalizeOwnerForAssemblage(name: string | null | undefined): string {
	return (name || '')
		.toUpperCase()
		.replace(/\b(?:LLC|L\.L\.C\.|INC|CORP|CO|LP|L\.P\.|LLP|REALTY|PROPERTIES|HOLDINGS|ASSOCIATES|PARTNERS|GROUP|TRUST|ESTATE|MANAGEMENT|MGMT|EQUITIES|ENTERPRISES)\b/g, ' ')
		.replace(/[^A-Z0-9 ]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export interface SameBlockPlutoLot {
	bbl: string;
	lot: number;
	address: string;
	ownername: string;
	lotarea: number | null;
	bldgarea: number | null;
	builtfar: number | null;
	residfar: number | null;
	commfar: number | null;
	facilfar: number | null;
	lat: number | null;
	lng: number | null;
}

function computeUnusedFarSqft(lot: {
	lotarea: number | null;
	bldgarea: number | null;
	residfar: number | null;
	commfar: number | null;
	facilfar: number | null;
}): number {
	if (!lot.lotarea || lot.lotarea <= 0) return 0;
	const maxFar = Math.max(lot.residfar ?? 0, lot.commfar ?? 0, 0);
	if (maxFar <= 0) return 0;
	const maxBuildable = Math.round(lot.lotarea * maxFar);
	return Math.max(0, maxBuildable - (lot.bldgarea ?? 0));
}

function approxDistFeet(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const dLat = (lat2 - lat1) * 364000;
	const dLng = (lng2 - lng1) * 275000;
	return Math.hypot(dLat, dLng);
}

/**
 * Detects whether the same owner (or known portfolio BBLs from Landlord X-Ray) holds
 * physically adjacent lots on the same tax block — computing combined assemblage area
 * and combined unused FAR air rights.
 */
export function detectAdjacentAssemblage(params: {
	seedLot: SameBlockPlutoLot;
	blockLots: SameBlockPlutoLot[];
	portfolioBbls?: Set<string>;
	buildHref: (bbl: string, address: string) => string;
}): AdjacentAssemblageSummary | null {
	const { seedLot, blockLots, portfolioBbls, buildHref } = params;
	const seedNormOwner = normalizeOwnerForAssemblage(seedLot.ownername);
	const hasMeaningfulOwner =
		seedNormOwner.length >= 4 &&
		!/^(?:UNAVAILABLE|UNKNOWN|CITY OF NEW YORK|NYC|DEPARTMENT|BOARD OF|CONDOMINIUM|CONDO)/.test(
			seedNormOwner
		);

	const adjacent: AdjacentAssemblageLot[] = [];

	for (const other of blockLots) {
		if (other.bbl === seedLot.bbl) continue;
		// Check physical proximity on same block: adjacent lot number (within 3) OR within ~165 ft
		const lotDiff = Math.abs(other.lot - seedLot.lot);
		const distFt =
			seedLot.lat != null &&
			seedLot.lng != null &&
			other.lat != null &&
			other.lng != null
				? approxDistFeet(seedLot.lat, seedLot.lng, other.lat, other.lng)
				: null;
		const isPhysicallyAdjacent =
			lotDiff <= 2 || (distFt != null && distFt <= 165);
		if (!isPhysicallyAdjacent) continue;

		let matchReason: 'same_owner' | 'same_principal' | null = null;
		if (portfolioBbls && portfolioBbls.has(other.bbl)) {
			matchReason = 'same_principal';
		} else if (hasMeaningfulOwner) {
			const otherNorm = normalizeOwnerForAssemblage(other.ownername);
			if (otherNorm.length >= 4 && otherNorm === seedNormOwner) {
				matchReason = 'same_owner';
			}
		}

		if (!matchReason) continue;

		adjacent.push({
			bbl: other.bbl,
			lotNumber: other.lot,
			address: titleCase(other.address) || `Lot ${other.lot}`,
			ownerName: cleanAcrisPartyName(other.ownername) || other.ownername,
			lotAreaSqft: other.lotarea,
			bldgAreaSqft: other.bldgarea,
			unusedFarSqft: computeUnusedFarSqft(other),
			matchReason,
			href: buildHref(other.bbl, other.address)
		});
	}

	if (adjacent.length === 0) return null;

	adjacent.sort((a, b) => Math.abs(a.lotNumber - seedLot.lot) - Math.abs(b.lotNumber - seedLot.lot));

	const seedUnused = computeUnusedFarSqft(seedLot);
	const combinedLotAreaSqft =
		(seedLot.lotarea ?? 0) + adjacent.reduce((s, a) => s + (a.lotAreaSqft ?? 0), 0);
	const combinedExistingSqft =
		(seedLot.bldgarea ?? 0) + adjacent.reduce((s, a) => s + (a.bldgAreaSqft ?? 0), 0);
	const combinedUnusedAirRightsSqft =
		seedUnused + adjacent.reduce((s, a) => s + a.unusedFarSqft, 0);

	const addrList = adjacent
		.slice(0, 2)
		.map((a) => a.address)
		.join(' & ');
	const extraCount = adjacent.length > 2 ? ` + ${adjacent.length - 2} more` : '';
	const airTail =
		combinedUnusedAirRightsSqft >= 5000
			? ` · ${combinedUnusedAirRightsSqft.toLocaleString('en-US')} sq ft combined unused air rights`
			: '';

	return {
		adjacentLots: adjacent,
		combinedLotAreaSqft,
		combinedExistingSqft,
		combinedUnusedAirRightsSqft,
		summaryLine: `Adjacent ${adjacent.length === 1 ? 'lot' : 'lots'} held by same ${
			adjacent.some((a) => a.matchReason === 'same_principal') ? 'owner/principal' : 'owner'
		}: ${addrList}${extraCount}${airTail}`
	};
}

export function parseZapActions(rows: Array<Record<string, unknown>>): ZapZoningAction[] {
	const out: ZapZoningAction[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const id = String(r.project_id || '').trim();
		const name = String(r.project_name || '').trim();
		if (!id || !name || seen.has(id)) continue;
		seen.add(id);
		const brief = String(r.project_brief || '').trim() || null;
		const status = String(r.project_status || r.public_status || 'Filed').trim();
		out.push({
			projectId: id,
			projectName: titleCase(name),
			projectBrief: brief && brief.length > 260 ? brief.slice(0, 257).trimEnd() + '…' : brief,
			projectStatus: status,
			publicStatus: String(r.public_status || '').trim() || null,
			ulurpNon: String(r.ulurp_non || '').trim() || null,
			actions: String(r.actions || '').trim() || null,
			primaryApplicant: String(r.primary_applicant || '').trim() || null,
			certifiedDate: String(r.certified_referred || r.app_filed_date || '').slice(0, 10) || null,
			zapUrl: `https://zap.planning.nyc.gov/projects/${encodeURIComponent(id)}`
		});
	}
	// Prioritize Active/In Public Review before Completed
	out.sort((a, b) => {
		const aAct = /active|review|filed|certified/i.test(a.projectStatus) ? 1 : 0;
		const bAct = /active|review|filed|certified/i.test(b.projectStatus) ? 1 : 0;
		if (bAct !== aAct) return bAct - aAct;
		return (b.certifiedDate || '').localeCompare(a.certifiedDate || '');
	});
	return out.slice(0, 6);
}

export function parsePopsSpace(rows: Array<Record<string, unknown>>): PopsSpaceInfo | null {
	const r = rows[0];
	if (!r) return null;
	const popsNumber = String(r.pops_number || '').trim();
	const publicSpaceType = String(r.public_space_type || '').trim();
	if (!popsNumber && !publicSpaceType) return null;
	return {
		popsNumber: popsNumber || 'NYC POPS',
		publicSpaceType: publicSpaceType || 'Public Space',
		sizeRequired: String(r.size_required || '').trim() || null,
		hoursRequired: String(r.hour_of_access_required || '').trim() || null,
		amenitiesRequired:
			String(r.amenities_required || '').trim() && String(r.amenities_required || '').trim().toLowerCase() !== 'none'
				? String(r.amenities_required).trim()
				: null,
		yearCompleted: String(r.year_completed || '').trim() || null,
		developer: String(r.developer || '').trim() || null,
		architect: String(r.building_architect || '').trim() || null
	};
}

export function parseAffordableHousing(rows: Array<Record<string, unknown>>): AffordableHousingInfo | null {
	if (!rows.length) return null;
	// Aggregate if multiple project phases on same BBL, pick latest primary project
	const sorted = [...rows].sort((a, b) =>
		String(b.project_start_date || '').localeCompare(String(a.project_start_date || ''))
	);
	const r = sorted[0];
	const affordableUnits = num(r.all_counted_units) ?? 0;
	const totalUnits = num(r.total_units) ?? affordableUnits;
	if (affordableUnits <= 0 && totalUnits <= 0) return null;
	return {
		projectName: titleCase(String(r.project_name || '')) || 'HPD Affordable Housing',
		constructionType: String(r.reporting_construction_type || '').trim() || null,
		startDate: String(r.project_start_date || '').slice(0, 10) || null,
		totalUnits,
		affordableUnits,
		extremelyLowUnits: num(r.extremely_low_income_units) ?? 0,
		veryLowUnits: num(r.very_low_income_units) ?? 0,
		lowIncomeUnits: num(r.low_income_units) ?? 0,
		moderateIncomeUnits: num(r.moderate_income_units) ?? 0,
		middleIncomeUnits: num(r.middle_income_units) ?? 0,
		extendedAffordability: /^yes$/i.test(String(r.extended_affordability_status || '').trim())
	};
}

export function parseHpdAep(rows: Array<Record<string, unknown>>): HpdAepStatus | null {
	if (!rows.length) return null;
	const sorted = [...rows].sort((a, b) =>
		String(b.aep_start_date || '').localeCompare(String(a.aep_start_date || ''))
	);
	const r = sorted[0];
	const status = String(r.current_status || '').trim();
	if (!status) return null;
	return {
		status,
		startDate: String(r.aep_start_date || '').slice(0, 10) || null,
		round: String(r.aep_round || '').trim() || null,
		bcViolationsAtStart: num(r.of_b_c_violations_at_start),
		isActive: /active/i.test(status) && !/discharge/i.test(status)
	};
}

export function parseAirRightsTransfers(
	masters: Array<{ document_id?: string; doc_type?: string; document_date?: string; recorded_datetime?: string; document_amt?: string | number | null }>,
	partyByDoc: Map<string, string>
): AirRightsTransferItem[] {
	const out: AirRightsTransferItem[] = [];
	const seen = new Set<string>();
	for (const m of masters) {
		const id = (m.document_id || '').trim();
		const dt = (m.doc_type || '').trim().toUpperCase();
		if (!id || seen.has(id) || !['AIRRIGHT', 'DEVR', 'ZONE'].includes(dt)) continue;
		seen.add(id);
		const date = String(m.document_date || m.recorded_datetime || '').slice(0, 10);
		if (!date) continue;
		out.push({
			documentId: id,
			date,
			docType: dt,
			label:
				dt === 'AIRRIGHT'
					? 'Air Rights Transfer'
					: dt === 'DEVR'
						? 'Development Rights Transfer'
						: 'Zoning Lot Description / Merger',
			amount: num(m.document_amt),
			counterparty: partyByDoc.get(id) ?? null
		});
	}
	out.sort((a, b) => b.date.localeCompare(a.date));
	return out.slice(0, 8);
}

/**
 * Extracts major DOB NOW Build filings (New Building, Full Demolition, Office-to-Resi Conversions,
 * and high-value commercial interior fit-outs >= $250k).
 */
export function parseMajorDobFilings(
	rows: Array<Record<string, unknown>>,
	assetClass: RealEstateAssetClass
): CommercialFitoutFiling[] {
	const out: CommercialFitoutFiling[] = [];
	const seen = new Set<string>();

	for (const r of rows) {
		const jobNum = String(r.job_filing_number || '').trim();
		const status = String(r.filing_status || '').trim();
		if (!jobNum || seen.has(jobNum) || /withdrawn/i.test(status)) continue;
		const jobType = String(r.job_type || '').trim();
		const cost = num(r.initial_cost);
		const proposedUnits = num(r.proposed_dwelling_units);
		const existingUnits = num(r.existing_dwelling_units);
		const proposedStories = num(r.proposed_no_of_stories);
		const isNewBuildingOrDemo = /new building|full demolition/i.test(jobType);
		const isConversionCandidate =
			/alteration co/i.test(jobType) &&
			(assetClass === 'office' || assetClass === 'industrial_auto' || assetClass === 'retail' || assetClass === 'hotel') &&
			proposedUnits != null &&
			proposedUnits >= 5 &&
			(existingUnits == null || proposedUnits > existingUnits);
		const isMajorFitout = cost != null && cost >= 250_000;

		if (!isNewBuildingOrDemo && !isConversionCandidate && !isMajorFitout) continue;
		seen.add(jobNum);

		const appFirst = String(r.applicant_first_name || '').trim();
		const appLast = String(r.applicant_last_name || '').trim();
		const applicantName = titleCase(`${appFirst} ${appLast}`.trim()) || null;
		const ownerBusiness = cleanAcrisPartyName(String(r.owner_s_business_name || '').trim()) || null;

		out.push({
			jobFilingNumber: jobNum,
			filingDate: String(r.filing_date || '').slice(0, 10),
			jobType,
			filingStatus: status,
			workOnFloor: String(r.work_on_floor || '').trim() || null,
			estimatedCost: cost != null && cost > 0 ? Math.round(cost) : null,
			proposedStories,
			proposedDwellingUnits: proposedUnits,
			ownerBusiness,
			applicantName,
			isConversionCandidate,
			isNewBuildingOrDemo
		});
	}

	out.sort(
		(a, b) =>
			Number(b.isNewBuildingOrDemo) - Number(a.isNewBuildingOrDemo) ||
			Number(b.isConversionCandidate) - Number(a.isConversionCandidate) ||
			(b.estimatedCost ?? 0) - (a.estimatedCost ?? 0) ||
			b.filingDate.localeCompare(a.filingDate)
	);
	return out.slice(0, 8);
}
