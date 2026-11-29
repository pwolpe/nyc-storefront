/**
 * Pure, neutral NYC building-fact helpers:
 * - Official NYC Local Law 33 Energy Letter Grade (from LL84 Energy Star Score)
 * - Active NYC DOB Sidewalk Shed / Scaffolding permit detection
 * - Clean NYC street address sanitization for malformed DOF storefront rows
 */

export type EnergyLetterGrade = 'A' | 'B' | 'C' | 'D';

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

		if (!latestExpired || exp > latestExpired) latestExpired = exp;
		if (iss && (!earliestIssued || iss < earliestIssued)) earliestIssued = iss;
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
		monthsUp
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
