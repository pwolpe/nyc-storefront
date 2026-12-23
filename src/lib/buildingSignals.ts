/**
 * Pure, neutral NYC building-fact helpers:
 * - Official NYC Local Law 33 Energy Letter Grade (from LL84 Energy Star Score)
 * - Active NYC DOB Sidewalk Shed / Scaffolding permit detection
 * - Clean NYC street address sanitization for malformed DOF storefront rows
 */

export type EnergyLetterGrade = 'A' | 'B' | 'C' | 'D';
export type RestaurantHealthGrade = 'A' | 'B' | 'C' | 'Pending';

export function normalizeDohmhGrade(raw: string | null | undefined): RestaurantHealthGrade | null {
	const g = (raw || '').trim().toUpperCase();
	if (g === 'A' || g === 'B' || g === 'C') return g;
	if (g === 'P' || g === 'Z') return 'Pending';
	return null;
}

import type {
	BuildingBoilersSummary,
	BuildingCannabisEnforcement,
	BuildingCertificateOfOccupancy,
	BuildingDobComplaintsSummary,
	BuildingElevatorsSummary,
	BuildingHpdLitigationSummary,
	BuildingLl97Exposure,
	BuildingLpcArchitecture,
	BuildingLpcPermit,
	UnitRenovationInfo
} from './types';

export interface BuildingEnergyGrade {
	reportYear: string | null;
	score: number | null;
	grade: EnergyLetterGrade | null;
	ghgTons: number | null;
	siteEui: number | null;
}

export interface BuildingBedbugReport {
	filingDate: string;
	infestedUnits: number;
	eradicatedUnits: number;
	totalUnits: number | null;
}

export interface ActiveSidewalkShed {
	issuedDate: string;
	expiredDate: string;
	daysUp: number;
	monthsUp: number;
	renewals?: number;
	jobFilingNumber?: string | null;
}

export function formatShedAge(daysUp: number): string {
	if (!Number.isFinite(daysUp) || daysUp <= 0) return 'Active';
	if (daysUp >= 365) {
		const yrs = Math.floor(daysUp / 365.25);
		const remMos = Math.floor((daysUp - yrs * 365.25) / 30.4);
		if (yrs >= 2 && remMos === 0) return `${yrs} yrs`;
		if (remMos > 0) return `${yrs} ${yrs === 1 ? 'yr' : 'yrs'}, ${remMos} mo`;
		return `${yrs} ${yrs === 1 ? 'yr' : 'yrs'}`;
	}
	const mos = Math.max(1, Math.round(daysUp / 30.4));
	return `${mos} ${mos === 1 ? 'mo' : 'mos'}`;
}

export interface BuildingTaxAbatement {
	program: string;
	code: string;
	year: string | null;
	exemptAmount: number | null;
}

export interface BuildingTaxLien {
	month: string;
	cycle: string;
	waterDebtOnly: boolean;
}

export type FacadeSafetyStatus = 'SAFE' | 'SWARMP' | 'UNSAFE' | 'NO_REPORT';

export interface BuildingFacadeSafety {
	status: FacadeSafetyStatus;
	label: string;
	cycle: string | null;
	filingDate: string | null;
}

export interface BuildingEvictionsSummary {
	total: number;
	commercial: number;
	residential: number;
	latestDate: string | null;
}

/**
 * Official NYC Local Law 33 / 95 Energy Efficiency Letter Grade thresholds:
 *   A: 85–100
 *   B: 70–84
 *   C: 55–69
 *   D: 1–54
 */
export function computeLl33Grade(score: number | null | undefined): EnergyLetterGrade | null {
	if (score === null || score === undefined || !Number.isFinite(score) || score < 1 || score > 100) {
		return null;
	}
	if (score >= 85) return 'A';
	if (score >= 70) return 'B';
	if (score >= 55) return 'C';
	return 'D';
}

export function parseEnergyRow(row: Record<string, string> | undefined): BuildingEnergyGrade | null {
	if (!row) return null;
	const rawScore = (row.energy_star_score || '').trim();
	const scoreNum = /^\d+(?:\.\d+)?$/.test(rawScore) ? Math.round(parseFloat(rawScore)) : null;
	const grade = computeLl33Grade(scoreNum);

	const parseFloatPos = (v: string | undefined): number | null => {
		if (!v) return null;
		const n = parseFloat(String(v).replace(/,/g, '').trim());
		return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
	};

	const ghgTons = parseFloatPos(row.total_location_based_ghg);
	const siteEui = parseFloatPos(row.site_eui_kbtu_ft);
	if (grade === null && ghgTons === null && siteEui === null) return null;

	return {
		reportYear: (row.report_year || '').trim() || null,
		score: scoreNum,
		grade,
		ghgTons,
		siteEui
	};
}

export function parseBedbugRow(row: Record<string, string> | undefined): BuildingBedbugReport | null {
	if (!row) return null;
	const filingDate = (row.filing_date || '').slice(0, 10);
	if (!filingDate) return null;
	const infested = parseInt(String(row.infested_dwelling_unit_count ?? '').trim(), 10);
	if (!Number.isFinite(infested) || infested < 0) return null;
	const eradicatedRaw = parseInt(String(row.eradicated_unit_count ?? '0').trim(), 10);
	const totalRaw = parseInt(String(row.of_dwelling_units ?? '').trim(), 10);
	return {
		filingDate,
		infestedUnits: infested,
		eradicatedUnits: Number.isFinite(eradicatedRaw) && eradicatedRaw >= 0 ? eradicatedRaw : 0,
		totalUnits: Number.isFinite(totalRaw) && totalRaw > 0 ? totalRaw : null
	};
}

function toIsoDate(raw: string | undefined): string {
	const s = (raw || '').trim();
	if (!s) return '';
	// Already YYYY-MM-DD...
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	// MM/DD/YYYY
	const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
	if (m) {
		return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
	}
	return '';
}

/**
 * Detects an active NYC DOB Sidewalk Shed permit from DOB NOW permit rows (`rbx6-tga4`).
 * Finds the earliest issued date across active sheds (so renewals reflect total duration up)
 * and the furthest active expiration date.
 */
export function detectActiveSidewalkShed(
	dobNowRows: Array<Record<string, string | undefined>>,
	todayIso = new Date().toISOString().slice(0, 10),
	dobLegacyRows: Array<Record<string, string | undefined>> = []
): ActiveSidewalkShed | null {
	let earliestIssued = '';
	let latestExpired = '';
	const activeJobNumbers = new Set<string>();
	let primaryJobNumber: string | null = null;

	// Pass 1: find active sidewalk shed filings and their latest expiration date
	for (const row of dobNowRows) {
		const workType = (row.work_type || '').toLowerCase();
		if (!workType.includes('sidewalk shed')) continue;

		const status = (row.permit_status || '').toLowerCase();
		if (status.includes('revoked') || status.includes('cancelled') || status.includes('withdrawn')) {
			continue;
		}

		const exp = toIsoDate(row.expired_date);
		const iss = toIsoDate(row.issued_date);
		if (!exp || exp < todayIso) continue;

		const jobNum = (row.job_filing_number || '').trim();
		if (jobNum) activeJobNumbers.add(jobNum);
		if (!latestExpired || exp > latestExpired) {
			latestExpired = exp;
			if (jobNum) primaryJobNumber = jobNum;
		}
		if (iss && (!earliestIssued || iss < earliestIssued)) earliestIssued = iss;
	}

	// Pass 2: trace back across historical renewals of those active job filings to find true erection date
	let renewals = 0;
	if (activeJobNumbers.size > 0) {
		for (const row of dobNowRows) {
			const workType = (row.work_type || '').toLowerCase();
			if (!workType.includes('sidewalk shed')) continue;
			const jobNum = (row.job_filing_number || '').trim();
			if (!jobNum || !activeJobNumbers.has(jobNum)) continue;
			renewals++;
			const iss = toIsoDate(row.issued_date);
			if (iss && (!earliestIssued || iss < earliestIssued)) earliestIssued = iss;
		}
	}

	for (const row of dobLegacyRows) {
		const wt = (row.work_type || '').trim().toUpperCase();
		const sub = (row.permit_subtype || '').trim().toUpperCase();
		if (!(wt === 'EQ' && sub === 'SH') && !wt.includes('SHED')) continue;

		const status = (row.permit_status || '').toLowerCase();
		if (status.includes('revoked') || status.includes('cancelled') || status.includes('withdrawn')) {
			continue;
		}

		const exp = toIsoDate(row.expiration_date);
		const iss = toIsoDate(row.issuance_date);
		if (!exp || exp < todayIso) continue;

		if (!latestExpired || exp > latestExpired) latestExpired = exp;
		if (iss && (!earliestIssued || iss < earliestIssued)) earliestIssued = iss;
	}

	if (!latestExpired) return null;
	const refStart = earliestIssued || todayIso;
	const startMs = Date.parse(`${refStart}T00:00:00Z`);
	const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
	const daysUp =
		Number.isFinite(startMs) && Number.isFinite(todayMs) && todayMs >= startMs
			? Math.round((todayMs - startMs) / (1000 * 60 * 60 * 24))
			: 0;
	const monthsUp = Math.max(0, Math.round(daysUp / 30.4));

	return {
		issuedDate: refStart,
		expiredDate: latestExpired,
		daysUp,
		monthsUp,
		...(renewals > 1 ? { renewals } : {}),
		...(primaryJobNumber ? { jobFilingNumber: primaryJobNumber } : {})
	};
}

const JUNK_STREET_RE =
	/\b(OLD\s+RESTAURANT|VACANT|STOREFRONT|STORE\s*#?\d*|EMPTY|COMMERCIAL|RETAIL|GROUND\s+FL|BASEMENT|CELLAR|UNKNOWN|N\/A|NONE|TBD|LOT\s+\d+)\b/i;

/**
 * Repairs malformed raw DOF storefront addresses (e.g., "0011 Old Restaurant", "1", "3023", "E 56")
 * using the clean block segment street name when available.
 */
export function sanitizePulseAddress(rawAddress: string | undefined, fallbackStreet: string | undefined): string {
	const street = (fallbackStreet || '').trim();
	const raw = (rawAddress || '').trim().replace(/\s+/g, ' ');

	if (!raw) return street || 'NYC Storefront';

	// Pure house number only (e.g. "3023", "1", "0042")
	if (/^\d+[A-Z]?(?:-\d+[A-Z]?)?$/i.test(raw)) {
		const cleanedNum = raw.replace(/^0+(?=\d)/, '');
		if (street) {
			// Single-digit "1" is often a DOF placeholder when house number is missing unless street is known plaza
			if (cleanedNum === '1' && !/plaza|square|center|ctr|way|chase|world|wall|battery|broadway/i.test(street)) {
				return street;
			}
			return `${cleanedNum} ${street}`;
		}
		return cleanedNum;
	}

	// Leading zero-padded house number + junk street text (e.g. "0011 Old Restaurant")
	const leadNum = raw.match(/^0*(\d+[A-Z]?(?:-\d+[A-Z]?)?)\s+(.+)$/i);
	if (leadNum) {
		const num = leadNum[1];
		const rest = leadNum[2].trim();
		if (JUNK_STREET_RE.test(rest) || rest.length < 3) {
			return street ? `${num} ${street}` : raw;
		}
		// Strip accidental leading zeros on valid addresses ("0011 E 36th St" -> "11 E 36th St")
		if (/^0\d/.test(raw)) {
			return `${num} ${rest}`;
		}
		return raw;
	}

	// Missing house number & truncated street token (e.g. "E 56" when street is "E 56th St")
	if (street && raw.length <= 6 && !/^\d/.test(raw)) {
		return street;
	}

	return raw;
}

/**
 * Official NYC DOF Exemption codes (`muvi-b6kx`) mapped to building-level real estate programs.
 * Intentionally excludes personal homeowner credits (STAR/Senior/Veteran: 1010, 1015, 1019, 1021)
 * so only structural building tax abatements/exemptions surface.
 */
const DOF_ABATEMENT_MAP: Record<string, string> = {
	'5112': '421-a Tax Abatement',
	'5113': '421-a Tax Abatement',
	'5114': '421-a Tax Abatement',
	'5116': '421-a Tax Abatement',
	'5118': '421-a Tax Abatement',
	'5121': '421-a Tax Abatement',
	'5129': '421-a Tax Abatement',
	'5130': '421-a Affordable NY',
	'5101': '421-b Tax Abatement',
	'1920': 'J-51 Tax Abatement',
	'1986': 'ICAP Commercial Abatement',
	'1985': 'ICIP Commercial Abatement',
	'6800': 'Co-op / Condo Abatement',
	'1501': 'Non-Profit Tax-Exempt',
	'1505': 'Religious Tax-Exempt',
	'1601': 'Educational Tax-Exempt',
	'2151': 'NYC Public School (Tax-Exempt)',
	'2201': 'NYC Public Property',
	'2202': 'NYC Public Property',
	'2231': 'NYC / Public Tax-Exempt',
	'2280': 'NYCHA / Public Housing'
};

const FULL_EXEMPT_CODES = new Set(['1501', '1505', '1601', '2151', '2201', '2202', '2231', '2280']);

export function isFullTaxExempt(abatements: BuildingTaxAbatement[]): boolean {
	return abatements.some((a) => FULL_EXEMPT_CODES.has(a.code));
}

export function parseTaxAbatements(
	rows: Array<Record<string, string | undefined>>
): BuildingTaxAbatement[] {
	const byProgram = new Map<string, BuildingTaxAbatement>();
	for (const r of rows) {
		const code = (r.exmp_code || '').trim();
		const program = DOF_ABATEMENT_MAP[code];
		if (!program) continue;
		const yr = (r.year || '').trim() || null;
		const amtRaw = parseFloat(String(r.curexmptot || r.tenexmptot || r.pyexmptot || '').replace(/,/g, ''));
		const exemptAmount = Number.isFinite(amtRaw) && amtRaw > 0 ? Math.round(amtRaw) : null;
		const prev = byProgram.get(program);
		if (!prev || (exemptAmount ?? 0) > (prev.exemptAmount ?? 0)) {
			byProgram.set(program, { program, code, year: yr, exemptAmount });
		}
	}
	return [...byProgram.values()].slice(0, 3);
}

export function parseTaxLienRow(row: Record<string, string | undefined> | undefined): BuildingTaxLien | null {
	if (!row) return null;
	const month = (row.month || '').slice(0, 10);
	if (!month) return null;
	return {
		month,
		cycle: (row.cycle || 'Tax Lien Sale').trim(),
		waterDebtOnly: (row.water_debt_only || '').trim().toUpperCase() === 'Y'
	};
}

export function parseFacadeRow(
	row: Record<string, string | undefined> | undefined
): BuildingFacadeSafety | null {
	if (!row) return null;
	const raw = (row.current_status || row.filing_status || '').trim().toUpperCase();
	if (!raw) return null;
	let status: FacadeSafetyStatus;
	let label: string;
	if (raw === 'SAFE') {
		status = 'SAFE';
		label = 'Safe';
	} else if (raw === 'SWARMP') {
		status = 'SWARMP';
		label = 'SWARMP (Repairs Needed)';
	} else if (raw === 'UNSAFE') {
		status = 'UNSAFE';
		label = 'Unsafe';
	} else if (raw.includes('NO REPORT')) {
		status = 'NO_REPORT';
		label = 'No Report Filed';
	} else {
		return null;
	}
	const cycle = (row.cycle || '').trim() || null;
	const filingDate = toIsoDate(row.filing_date) || null;
	return { status, label, cycle, filingDate };
}

export function parseEvictionRows(
	rows: Array<Record<string, string | undefined>>
): BuildingEvictionsSummary | null {
	let commercial = 0;
	let residential = 0;
	let latestDate = '';
	for (const r of rows) {
		const cnt = parseInt(String(r.cnt || '0'), 10);
		if (!Number.isFinite(cnt) || cnt <= 0) continue;
		const ind = (r.residential_commercial_ind || '').trim().toLowerCase();
		if (ind.startsWith('comm')) commercial += cnt;
		else residential += cnt;
		const dt = (r.last_dt || '').slice(0, 10);
		if (dt && dt > latestDate) latestDate = dt;
	}
	const total = commercial + residential;
	if (total <= 0) return null;
	return {
		total,
		commercial,
		residential,
		latestDate: latestDate || null
	};
}

export interface NotableBuildingSignal {
	key: string;
	label: string;
	tone: 'danger' | 'warn' | 'accent' | 'info';
	detail: string;
	action: 'acris' | 'health' | 'safety' | null;
}

export interface NotableSignalInput {
	facadeSafety?: BuildingFacadeSafety | null;
	taxLien?: BuildingTaxLien | null;
	marshalEvictions?: BuildingEvictionsSummary | null;
	hpdClassC?: number | null;
	energyGrade?: BuildingEnergyGrade | null;
	bedbugInfested?: number | null;
	rentStabUnits?: number | null;
	lastSale?: { date: string; amount: number } | null;
	builtFar?: number | null;
	maxAllowedFar?: number | null;
	unusedFarRatio?: number | null;
	historicLabel?: string | null;
	safetyCorridorName?: string | null;
	priorityCorner?: string | null;
	minSaleYear?: number;
	landLeaseCoop?: boolean;
	hpdLitigation?: BuildingHpdLitigationSummary | null;
	dobComplaints?: BuildingDobComplaintsSummary | null;
	elevators?: BuildingElevatorsSummary | null;
	boilers?: BuildingBoilersSummary | null;
	lpcPermits?: BuildingLpcPermit[] | null;
	cannabisEnforcement?: BuildingCannabisEnforcement | null;
	ll97Exposure?: BuildingLl97Exposure | null;
	floodRiskTier?: 'high' | 'moderate' | null;
}

const LL97_FINE_PER_TON = 268;

/**
 * Estimates NYC Local Law 97 carbon penalty exposure for buildings >= 25,000 sq ft
 * using official LL97 occupancy group emission caps (tCO2e / sq ft / yr) and LL84 GHG filings.
 */
export function computeLl97Exposure(opts: {
	ghgTons: number | null | undefined;
	grossSqft: number | null | undefined;
	bldgClass: string | null | undefined;
	residentialUnits?: number | null;
}): BuildingLl97Exposure | null {
	const ghg = opts.ghgTons ?? 0;
	const sqft = opts.grossSqft ?? 0;
	if (!Number.isFinite(ghg) || ghg <= 0 || !Number.isFinite(sqft) || sqft < 25000) return null;

	const cls = (opts.bldgClass || '').trim().toUpperCase();
	let occupancyGroup: BuildingLl97Exposure['occupancyGroup'] = 'Commercial / Office';
	let cap2024 = 0.00846;
	let cap2030 = 0.00453;

	if (cls.startsWith('H')) {
		occupancyGroup = 'Hotel';
		cap2024 = 0.00987;
		cap2030 = 0.00526;
	} else if (
		cls.startsWith('R') ||
		cls.startsWith('D') ||
		cls.startsWith('C') ||
		cls.startsWith('S')
	) {
		occupancyGroup = 'Residential (R-2)';
		cap2024 = 0.00675;
		cap2030 = 0.00407;
	}

	const limit2024Tons = Math.round(sqft * cap2024);
	const limit2030Tons = Math.round(sqft * cap2030);
	const excess2024 = Math.max(0, ghg - limit2024Tons);
	const excess2030 = Math.max(0, ghg - limit2030Tons);
	const estFine2024 = Math.round(excess2024 * LL97_FINE_PER_TON);
	const estFine2030 = Math.round(excess2030 * LL97_FINE_PER_TON);
	const resUnits = opts.residentialUnits && opts.residentialUnits > 0 ? opts.residentialUnits : null;

	return {
		ghgTons: Math.round(ghg),
		grossSqft: Math.round(sqft),
		occupancyGroup,
		limit2024Tons,
		limit2030Tons,
		estFine2024,
		estFine2030,
		estFinePerUnit2030: resUnits && estFine2030 > 0 ? Math.round(estFine2030 / resUnits) : null,
		compliant2024: estFine2024 === 0,
		compliant2030: estFine2030 === 0
	};
}

function cleanLpcField(v: string | undefined): string | null {
	const s = (v || '').trim();
	if (!s || s === '0' || /^not\s+determined$/i.test(s) || /^n\/?a$/i.test(s) || /^none$/i.test(s)) {
		return null;
	}
	return s;
}

export function parseLpcArchitectureRow(
	row: Record<string, string | undefined> | undefined
): BuildingLpcArchitecture | null {
	if (!row) return null;
	const style = cleanLpcField(row.style_prim);
	const secondaryStyle = cleanLpcField(row.style_sec);
	const material = cleanLpcField(row.mat_prim);
	const architect = cleanLpcField(row.arch_build);
	const originalOwner = cleanLpcField(row.own_devel);
	const buildType = cleanLpcField(row.build_type);
	const dateBuilt = cleanLpcField(row.date_combo) || cleanLpcField(row.date_low);
	const historicDistrict = cleanLpcField(row.hist_dist);
	if (!style && !material && !architect && !buildType && !historicDistrict) return null;
	return {
		style,
		secondaryStyle,
		material,
		architect,
		originalOwner,
		buildType,
		dateBuilt,
		historicDistrict
	};
}

const DOB_COMPLAINT_CATEGORIES: Record<string, string> = {
	'05': 'Work Without a Permit',
	'06': 'Construction Safety / Debris',
	'10': 'Debris / Building Condition',
	'12': 'Illegal Commercial Use in Residential',
	'14': 'Excavation / Underpinning',
	'16': 'Illegal Conversion / Rooming',
	'18': 'Work Contrary to Approved Plans',
	'31': 'Unlicensed Plumbing / Electrical',
	'45': 'Illegal Conversion',
	'49': 'Storefront / Sign Without Permit',
	'53': 'Vent / Exhaust / Odor',
	'55': 'Boiler / Heating Defect',
	'58': 'Sidewalk Shed / Scaffold Hazard',
	'59': 'Electrical Hazard',
	'62': 'Elevator Defect / Out of Service',
	'63': 'Elevator / Escalator Accident',
	'65': 'Gas Hook-Up / Piping',
	'73': 'Failure to Maintain Building',
	'79': 'Facade / Falling Masonry',
	'83': 'Stop Work Order Violation',
	'94': 'Plumbing Work Without Permit'
};

export function parseCertificateOfOccupancy(
	dobNowRows: Array<Record<string, string | undefined>>,
	legacyRows: Array<Record<string, string | undefined>>
): BuildingCertificateOfOccupancy | null {
	let bestNow: BuildingCertificateOfOccupancy | null = null;
	for (const r of dobNowRows) {
		const dt = toIsoDate(r.c_of_o_issuance_date || r.submitted_date);
		const num = (r.c_of_o_number || r.application_number || '').trim() || null;
		const status = (r.c_of_o_status || r.c_of_o_filing_type || '').trim() || null;
		const jobType = (r.job_type || '').trim() || null;
		const duRaw = parseInt(String(r.number_of_dwelling_units || ''), 10);
		const dwellingUnits = Number.isFinite(duRaw) && duRaw > 0 ? duRaw : null;
		if (!dt && !num && !status) continue;
		if (!bestNow || (dt && (!bestNow.issuedDate || dt > bestNow.issuedDate))) {
			bestNow = {
				number: num,
				issuedDate: dt || null,
				status,
				jobType,
				dwellingUnits,
				source: 'dob_now'
			};
		}
	}
	if (bestNow) return bestNow;

	let bestLegacy: BuildingCertificateOfOccupancy | null = null;
	for (const r of legacyRows) {
		const dt = toIsoDate(r.c_o_issue_date);
		const num = (r.job_number || '').trim() || null;
		const status = (r.issue_type || r.application_status_raw || '').trim() || null;
		const jobType = (r.job_type || '').trim() || null;
		if (!dt && !num) continue;
		if (!bestLegacy || (dt && (!bestLegacy.issuedDate || dt > bestLegacy.issuedDate))) {
			bestLegacy = {
				number: num,
				issuedDate: dt || null,
				status: status ? `${status} CO` : 'Issued',
				jobType,
				dwellingUnits: null,
				source: 'legacy'
			};
		}
	}
	return bestLegacy;
}

export function parseElevatorRows(
	rows: Array<Record<string, string | undefined>>
): BuildingElevatorsSummary | null {
	const seen = new Map<string, { type: string; status: string; date: string }>();
	for (const r of rows) {
		const id = (r.device_number || '').trim();
		if (!id) continue;
		const dt = toIsoDate(r.status_date);
		const prev = seen.get(id);
		if (!prev || (dt && dt > prev.date)) {
			seen.set(id, {
				type: (r.device_type || '').trim().toLowerCase(),
				status: (r.device_status || '').trim().toLowerCase(),
				date: dt
			});
		}
	}
	if (seen.size === 0) return null;
	let active = 0;
	let outOfService = 0;
	let passenger = 0;
	let freight = 0;
	let latestStatusDate = '';
	for (const d of seen.values()) {
		if (d.status.includes('dismantled') || d.status.includes('removed')) continue;
		if (d.status.includes('active')) active++;
		else if (d.status.includes('out') || d.status.includes('cease') || d.status.includes('suspend')) outOfService++;
		else active++;
		if (d.type.includes('freight') || d.type.includes('dumbwaiter') || d.type.includes('sidewalk')) freight++;
		else passenger++;
		if (d.date && d.date > latestStatusDate) latestStatusDate = d.date;
	}
	const total = active + outOfService;
	if (total === 0) return null;
	return {
		total,
		active,
		outOfService,
		passenger,
		freight,
		latestStatusDate: latestStatusDate || null
	};
}

export function parseBoilerRows(
	rows: Array<Record<string, string | undefined>>
): BuildingBoilersSummary | null {
	const byBoiler = new Map<string, { date: string; defect: boolean }>();
	for (const r of rows) {
		const id = (r.boiler_id || r.tracking_number || '').trim();
		if (!id) continue;
		const dt = toIsoDate(r.inspection_date);
		const defect = /^(yes|y|true|1)$/i.test((r.defects_exist || '').trim());
		const prev = byBoiler.get(id);
		if (!prev || (dt && dt > prev.date)) {
			byBoiler.set(id, { date: dt, defect });
		}
	}
	if (byBoiler.size === 0) return null;
	let defects = 0;
	let latestInspection = '';
	for (const b of byBoiler.values()) {
		if (b.defect) defects++;
		if (b.date && b.date > latestInspection) latestInspection = b.date;
	}
	return {
		total: byBoiler.size,
		defects,
		latestInspection: latestInspection || null
	};
}

export function parseHpdLitigationRows(
	rows: Array<Record<string, string | undefined>>
): BuildingHpdLitigationSummary | null {
	if (!rows.length) return null;
	let open = 0;
	let judgements = 0;
	const recentCases: BuildingHpdLitigationSummary['recentCases'] = [];
	for (const r of rows) {
		const status = (r.casestatus || '').trim();
		const isOpen = status !== '' && !/closed|dismiss|discontinued|settled/i.test(status);
		const judgement = /^(yes|y|true|1)$/i.test((r.casejudgement || '').trim());
		if (isOpen) open++;
		if (judgement) judgements++;
		recentCases.push({
			date: toIsoDate(r.caseopendate),
			type: (r.casetype || 'Housing Court').trim(),
			status: status || 'Recorded',
			judgement,
			respondent: (r.respondent || '').trim().slice(0, 80)
		});
	}
	recentCases.sort((a, b) => b.date.localeCompare(a.date));
	return {
		total: rows.length,
		open,
		judgements,
		recentCases: recentCases.slice(0, 6)
	};
}

export function parseDobComplaintsRows(
	rows: Array<Record<string, string | undefined>>
): BuildingDobComplaintsSummary | null {
	if (!rows.length) return null;
	let active = 0;
	let stopWorkOrders = 0;
	const recent: BuildingDobComplaintsSummary['recent'] = [];
	for (const r of rows) {
		const status = (r.status || '').trim().toUpperCase();
		const catCode = (r.complaint_category || '').trim().padStart(2, '0');
		const disp = (r.disposition_code || '').trim().toUpperCase();
		const isActive = status === 'ACTIVE' || status === 'OPEN';
		const isStopWork =
			catCode === '83' || disp === 'A8' || disp === 'B8' || disp === 'C8' || disp.includes('SWO');
		if (isActive) active++;
		if (isStopWork && isActive) stopWorkOrders++;
		recent.push({
			date: toIsoDate(r.date_entered),
			category: DOB_COMPLAINT_CATEGORIES[catCode] || (catCode ? `DOB Category ${catCode}` : 'DOB Complaint'),
			status: status || 'RECORDED',
			disposition: disp || '—',
			isStopWork
		});
	}
	recent.sort((a, b) => b.date.localeCompare(a.date));
	return {
		total: rows.length,
		active,
		stopWorkOrders,
		recent: recent.slice(0, 6)
	};
}

export function parseLpcPermitRows(
	rows: Array<Record<string, string | undefined>>
): BuildingLpcPermit[] {
	const out: BuildingLpcPermit[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const docket = (r.docket || '').trim();
		if (!docket || seen.has(docket)) continue;
		seen.add(docket);
		const date = toIsoDate(r.received_date || r.issue_date);
		const issueDate = toIsoDate(r.issue_date) || null;
		const workTypes = (r.worktypes || 'Historic Alteration').trim();
		const permitType = (r.regulation_type || 'LPC Permit').trim();
		const applicant = (r.applicant_co || r.applicant_name || '').trim() || null;
		out.push({ docket, date, issueDate, workTypes, permitType, applicant });
	}
	out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
	return out.slice(0, 8);
}

const CANNABIS_CHARGE_RE =
	/\b(cannabis|marijuana|unlicensed\s+cannabis|sealing\s+order|padlock|ocm|unlawful\s+sale\s+of\s+cannabis|flavored\s+vapor)\b/i;

function isGenericOathRespondent(raw: string): boolean {
	const s = raw.trim();
	if (!s || s.length < 3) return true;
	return /^(to\s+the\s+business|business\s+operating\s+at|owner\s+of|occupant|unknown|john\s+doe|jane\s+doe|premises\s+at|n\/a)/i.test(
		s
	);
}

export function parseCannabisEnforcementRows(
	oathRows: Array<Record<string, string | undefined>>
): BuildingCannabisEnforcement | null {
	let count = 0;
	let latestDate = '';
	let earliestDate = '';
	let agency: string | null = null;
	let respondent: string | null = null;
	let address: string | null = null;
	let chargeLabel: string | null = null;
	let isCannabisAny = false;
	let totalPenalty = 0;

	for (const r of oathRows) {
		const ag = (r.issuing_agency || '').trim();
		const codes = `${r.charge_1_code || ''} ${r.charge_2_code || ''} ${r.charge_3_code || ''}`;
		const charge = `${r.charge_1_code_description || ''} ${r.charge_2_code_description || ''} ${r.violation_details || ''}`;
		const isSheriff = /sheriff/i.test(ag);
		const isCannabis = /\bABE\d/i.test(codes) || CANNABIS_CHARGE_RE.test(charge) || /ocm|cannabis/i.test(ag);
		if (!isSheriff && !isCannabis) continue;
		count++;
		if (isCannabis) {
			isCannabisAny = true;
			if (!chargeLabel) {
				chargeLabel = /OWNER\s+OR\s+PERSON\s+IN\s+CHARGE/i.test(charge)
					? 'Unlicensed cannabis violation (owner/operator)'
					: 'Unlicensed cannabis sale by place of business';
			}
		}
		const dt = toIsoDate(r.violation_date);
		const rawResp = (r.respondent_last_name || '').trim().replace(/^THE\s+BUSINESS\s+OPERATING\s+AS\s+/i, '').trim();
		const cleanResp = rawResp && !isGenericOathRespondent(rawResp) ? rawResp : null;
		const house = (r.violation_location_house || '').trim();
		const street = (r.violation_location_street_name || '').trim();
		const rowAddr = house && street ? `${house} ${street}` : null;

		if (dt && dt > latestDate) {
			latestDate = dt;
			agency = ag || 'NYC Sheriff';
			if (cleanResp) respondent = cleanResp;
			if (rowAddr) address = rowAddr;
		}
		if (dt && (!earliestDate || dt < earliestDate)) {
			earliestDate = dt;
		}
		if (!respondent && cleanResp) respondent = cleanResp;
		if (!address && rowAddr) address = rowAddr;
		if (!agency && ag) agency = ag;
		const pen = parseFloat(
			String(r.penalty_imposed || r.total_violation_amount || r.balance_due || '0').replace(/,/g, '')
		);
		if (Number.isFinite(pen) && pen > 0) totalPenalty += pen;
	}

	if (count === 0) return null;
	return {
		count,
		latestDate: latestDate || null,
		earliestDate: earliestDate || null,
		agency: agency || 'NYC Sheriff',
		respondent,
		address,
		charge: chargeLabel,
		totalPenalty: Math.round(totalPenalty),
		isCannabis: isCannabisAny
	};
}

const DOB_APT_RE =
	/\b(?:APT\.?|APARTMENT|UNIT|PH)\s*#?\s*([A-Z0-9]{1,5}(?:[/-][A-Z0-9]{1,4})?)\b/i;

/**
 * Extracts apartment-level renovation records from DOB NOW / Legacy permit descriptions
 * so co-op stacking plans can surface units that haven't traded recently + show reno history.
 */
export function extractDobUnitRenovations(
	dobNowRows: Array<Record<string, string | undefined>>
): Record<string, UnitRenovationInfo> {
	const map: Record<string, UnitRenovationInfo> = {};
	for (const r of dobNowRows) {
		const desc = (r.job_description || '').trim();
		if (!desc) continue;
		const m = desc.match(DOB_APT_RE);
		if (!m) continue;
		const unit = m[1].toUpperCase().replace(/[^A-Z0-9-]/g, '');
		if (!unit || unit.length > 6) continue;
		const date = toIsoDate(r.issued_date);
		const year = date ? date.slice(0, 4) : '';
		const costRaw = parseFloat(String(r.estimated_job_costs || '').replace(/[^0-9.]/g, ''));
		const cost = Number.isFinite(costRaw) && costRaw >= 1000 ? Math.round(costRaw) : null;
		const scope = (r.work_type || 'Interior Renovation').trim();
		const prev = map[unit];
		if (!prev || (date && date > prev.date)) {
			map[unit] = { year: year || 'Recent', date, cost, scope };
		}
	}
	return map;
}

function fmtShortMoney(n: number): string {
	if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
	if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
	return `$${Math.round(n)}`;
}

/**
 * Exception-based building signal synthesizer:
 * Silent when records are normal/clean, unmistakable when something remarkable explains the property.
 * Caps output to the top 5 highest-signal exceptions so the hero stays calm and scannable.
 */
export function extractNotableBuildingSignals(
	input: NotableSignalInput,
	maxItems = 5
): NotableBuildingSignal[] {
	const out: NotableBuildingSignal[] = [];
	const minSaleYear = input.minSaleYear ?? 2021;

	if (input.facadeSafety?.status === 'UNSAFE') {
		out.push({
			key: 'll11-unsafe',
			label: 'Unsafe facade (LL11)',
			tone: 'danger',
			detail: `DOB Local Law 11 (FISP) facade status: Unsafe${input.facadeSafety.cycle ? ` (Cycle ${input.facadeSafety.cycle})` : ''}`,
			action: 'health'
		});
	} else if (input.facadeSafety?.status === 'SWARMP') {
		out.push({
			key: 'll11-swarmp',
			label: 'Facade repair needed (SWARMP)',
			tone: 'warn',
			detail: `DOB Local Law 11 (FISP): Safe With A Repair & Maintenance Program${input.facadeSafety.cycle ? ` (Cycle ${input.facadeSafety.cycle})` : ''}`,
			action: 'health'
		});
	}

	if (input.taxLien) {
		out.push({
			key: 'tax-lien',
			label: input.taxLien.waterDebtOnly ? 'Water tax lien' : 'Tax lien sale list',
			tone: 'danger',
			detail: `Appears on NYC DOF Tax Lien Sale List (${input.taxLien.cycle || input.taxLien.month})`,
			action: 'health'
		});
	}

	if (input.marshalEvictions && input.marshalEvictions.commercial > 0) {
		const c = input.marshalEvictions.commercial;
		out.push({
			key: 'evictions-comm',
			label: `${c} commercial ${c === 1 ? 'eviction' : 'evictions'}`,
			tone: 'danger',
			detail: `${c} executed commercial City Marshal ${c === 1 ? 'eviction' : 'evictions'} (${input.marshalEvictions.total} total${input.marshalEvictions.latestDate ? `, latest ${input.marshalEvictions.latestDate.slice(0, 7)}` : ''})`,
			action: 'health'
		});
	}

	if (input.dobComplaints && input.dobComplaints.stopWorkOrders > 0) {
		out.push({
			key: 'dob-swo',
			label: 'Active Stop Work Order',
			tone: 'danger',
			detail: `Active NYC DOB Stop Work Order complaint on record (${input.dobComplaints.active} active DOB complaints)`,
			action: 'health'
		});
	}

	if (input.hpdLitigation && input.hpdLitigation.open > 0) {
		const n = input.hpdLitigation.open;
		out.push({
			key: 'hpd-lit',
			label: `${n} open HPD court ${n === 1 ? 'case' : 'cases'}`,
			tone: 'danger',
			detail: `${n} open NYC HPD Housing Litigation ${n === 1 ? 'case' : 'cases'} (${input.hpdLitigation.total} total on record)`,
			action: 'health'
		});
	}

	if (input.landLeaseCoop) {
		out.push({
			key: 'land-lease',
			label: 'Land-lease co-op',
			tone: 'warn',
			detail: 'Recorded ground lease on co-op lot in NYC ACRIS records',
			action: 'acris'
		});
	}

	if (input.cannabisEnforcement && input.cannabisEnforcement.count > 0) {
		const ce = input.cannabisEnforcement;
		const isCannabis = ce.isCannabis !== false;
		const yr = ce.latestDate ? ce.latestDate.slice(0, 4) : '';
		out.push({
			key: 'sheriff-cannabis',
			label: isCannabis
				? `Unlicensed cannabis raid${yr ? ` (${yr})` : ''}`
				: 'Sheriff enforcement',
			tone: 'warn',
			detail: `${ce.count} ${ce.agency || 'NYC Sheriff'} ${isCannabis ? 'unlicensed cannabis enforcement' : 'enforcement'} ${ce.count === 1 ? 'summons' : 'summonses'}${ce.respondent ? ` · ${ce.respondent}` : ''}${ce.latestDate ? ` (latest ${ce.latestDate.slice(0, 7)})` : ''}${ce.totalPenalty > 0 ? ` · $${ce.totalPenalty.toLocaleString()} assessed` : ''}`,
			action: 'health'
		});
	}

	if (input.elevators && input.elevators.outOfService > 0) {
		const n = input.elevators.outOfService;
		out.push({
			key: 'elev-oos',
			label: `${n} elevator out of service`,
			tone: 'warn',
			detail: `${n} of ${input.elevators.total} registered NYC DOB elevators currently out of service`,
			action: 'health'
		});
	}

	if (input.boilers && input.boilers.defects > 0) {
		out.push({
			key: 'boiler-defect',
			label: 'Boiler defect on record',
			tone: 'warn',
			detail: `${input.boilers.defects} boiler inspection ${input.boilers.defects === 1 ? 'defect' : 'defects'} filed with NYC DOB`,
			action: 'health'
		});
	}

	if (input.lpcPermits && input.lpcPermits.length > 0) {
		const latestLpc = input.lpcPermits[0];
		const lpcYr = parseInt((latestLpc.date || '').slice(0, 4), 10);
		if (Number.isFinite(lpcYr) && lpcYr >= 2025) {
			out.push({
				key: 'lpc-recent',
				label: `LPC permit (${lpcYr})`,
				tone: 'info',
				detail: `Recent NYC Landmarks Preservation Commission filing (${latestLpc.docket}: ${latestLpc.workTypes})`,
				action: 'health'
			});
		}
	}

	if (input.hpdClassC && input.hpdClassC >= 3) {
		out.push({
			key: 'hpd-c',
			label: `${input.hpdClassC} open Class C HPD`,
			tone: 'danger',
			detail: `${input.hpdClassC} immediately hazardous open NYC HPD Class C housing violations`,
			action: 'health'
		});
	}

	if (input.lastSale && input.lastSale.amount >= 100_000) {
		const yr = parseInt(input.lastSale.date.slice(0, 4), 10);
		if (Number.isFinite(yr) && yr >= minSaleYear) {
			out.push({
				key: 'acris-sale',
				label: `Sold ${fmtShortMoney(input.lastSale.amount)} (${yr})`,
				tone: 'accent',
				detail: `Recorded NYC ACRIS deed transfer on ${input.lastSale.date} for ${fmtShortMoney(input.lastSale.amount)}`,
				action: 'acris'
			});
		}
	}

	if (
		input.builtFar != null &&
		input.maxAllowedFar != null &&
		input.unusedFarRatio != null &&
		input.unusedFarRatio >= 0.35 &&
		input.maxAllowedFar - input.builtFar >= 1.5
	) {
		out.push({
			key: 'unused-far',
			label: `${Math.round(input.unusedFarRatio * 100)}% unused air rights`,
			tone: 'info',
			detail: `Built FAR ${input.builtFar.toFixed(1)} of ${input.maxAllowedFar.toFixed(1)} allowed — major redevelopment air-rights headroom`,
			action: null
		});
	}

	if (input.ll97Exposure && input.ll97Exposure.estFine2024 >= 2500) {
		out.push({
			key: 'll97-fine',
			label: `LL97 fine risk ~${fmtShortMoney(input.ll97Exposure.estFine2024)}/yr`,
			tone: 'warn',
			detail: `Estimated NYC Local Law 97 carbon penalty (${input.ll97Exposure.ghgTons}t vs ${input.ll97Exposure.limit2024Tons}t cap; rises to ~${fmtShortMoney(input.ll97Exposure.estFine2030)}/yr in 2030)`,
			action: 'health'
		});
	}

	if (input.floodRiskTier === 'high') {
		out.push({
			key: 'flood-risk',
			label: 'High flood risk zone',
			tone: 'warn',
			detail: 'Located in a high-vulnerability NYC Flood Vulnerability Index census tract (coastal/stormwater risk)',
			action: null
		});
	}

	if (input.energyGrade?.grade === 'D') {
		out.push({
			key: 'll33-d',
			label: `Energy Grade D${input.energyGrade.score ? ` (${input.energyGrade.score})` : ''}`,
			tone: 'warn',
			detail: `NYC Local Law 33 building energy efficiency grade D (${input.energyGrade.reportYear || 'latest'})`,
			action: 'health'
		});
	}

	if (input.bedbugInfested && input.bedbugInfested > 0) {
		out.push({
			key: 'bedbugs',
			label: `${input.bedbugInfested} bedbug ${input.bedbugInfested === 1 ? 'unit' : 'units'}`,
			tone: 'warn',
			detail: `Reported in annual NYC HPD Bedbug filing`,
			action: 'health'
		});
	}

	if (input.historicLabel) {
		out.push({
			key: 'historic',
			label: input.historicLabel,
			tone: 'info',
			detail: `NYC Landmarks Preservation Commission historic designation`,
			action: null
		});
	}

	if (input.rentStabUnits && input.rentStabUnits > 0) {
		out.push({
			key: 'rent-stab',
			label: `${input.rentStabUnits} rent-stabilized`,
			tone: 'info',
			detail: `${input.rentStabUnits} registered NYC rent-stabilized residential units`,
			action: 'health'
		});
	}

	if (input.safetyCorridorName || input.priorityCorner) {
		out.push({
			key: 'vz-safety',
			label: input.safetyCorridorName ? '2029 Safety Corridor' : 'Priority Intersection',
			tone: 'warn',
			detail: input.safetyCorridorName
				? `Sits on the ${input.safetyCorridorName} Vision Zero Priority Corridor (slated for NYC DOT safety upgrades by 2029)`
				: `Borders a Vision Zero Priority Intersection (${input.priorityCorner})`,
			action: 'safety'
		});
	}

	return out.slice(0, maxItems);
}
