import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { findLocationByAddressOrCoord } from '$lib/server/pulseIndex';
import {
	expandCondoRelatedBbls,
	lookupCondoBillingBbl,
	resolveCondoBillingBblLive
} from '$lib/server/condoUnitsIndex';
import { lookupRentStabilization } from '$lib/server/rentStabIndex';
import { lookupCannabisRaid } from '$lib/server/cannabisIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { buildingHref } from '$lib/urls';
import {
	computeLl97Exposure,
	extractDobUnitRenovations,
	isFullTaxExempt,
	parseBedbugRow,
	parseBoilerRows,
	parseCannabisEnforcementRows,
	parseCertificateOfOccupancy,
	parseDobComplaintsRows,
	parseElevatorRows,
	parseEnergyRow,
	parseEvictionRows,
	parseFacadeRow,
	parseHpdLitigationRows,
	parseLpcArchitectureRow,
	parseLpcPermitRows,
	parseTaxAbatements,
	parseTaxLienRow
} from '$lib/buildingSignals';
import {
	buildStackingPlan,
	classifyUnitCategory,
	estimateAnnualPropertyTax,
	extractAptFromSalesRow,
	isEntityOwnerName,
	medianOf,
	normalizeUnitNumber,
	parseFloorAndLine
} from '$lib/stackingPlan';
import type { RequestHandler } from './$types';
import type {
	CoopIntelligence,
	DofComparableValuation,
	HpdViolationsSummary,
	NearbyBuildingComp,
	ResidentialOwnershipKind,
	ResidentialProfile,
	ResidentialUnit,
	UnitRenovationInfo,
	UnitSaleRecord
} from '$lib/types';

const residentialCache = new PersistentCache<ResidentialProfile>(
	'residential-v4',
	1000 * 60 * 60 * 24 * 7, // 7 days fresh
	2500,
	1000 * 60 * 60 * 24 * 30 // 30 days SWR
);
const residentialInflight = new Map<string, Promise<ResidentialProfile>>();

function parseNum(v: unknown): number | null {
	if (v === null || v === undefined || v === '') return null;
	const n = parseFloat(String(v).replace(/,/g, '').trim());
	return Number.isFinite(n) && n > 0 ? n : null;
}

function parseIntSafe(v: unknown): number | null {
	if (v === null || v === undefined || v === '') return null;
	const n = parseInt(String(v).replace(/,/g, '').trim(), 10);
	return Number.isFinite(n) && n > 0 ? n : null;
}

function cleanOwnerName(raw: string | null | undefined): string | null {
	const s = (raw || '').trim().replace(/\s+/g, ' ');
	if (!s || s === 'UNAVAILABLE OWNER' || s === 'UNKNOWN') return null;
	return s
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLp\b/g, 'LP')
		.replace(/\bLlp\b/g, 'LLP')
		.replace(/\bLtd\b(?!\.)/g, 'Ltd.')
		.replace(/\bNy\b/g, 'NY')
		.replace(/\bNj\b/g, 'NJ')
		.replace(/\bCt\b/g, 'CT');
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 8500, retries = 1): Promise<T[]> {
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			const res = await globalThis.fetch(url, {
				signal: controller.signal,
				headers: socrataHeaders(url)
			});
			clearTimeout(timer);
			if (res.ok) {
				const data = await res.json();
				return Array.isArray(data) ? data : [];
			}
			if (res.status < 500 && res.status !== 429) return [];
		} catch {
			// Retry transient abort / socket reset once
		}
	}
	return [];
}

function classifyOwnership(
	bldgClass: string,
	isCondoLot: boolean,
	condoNumber: string | null,
	coopNumber: string | null,
	taxClass: string | null,
	unitsRes: number
): { kind: ResidentialOwnershipKind; label: string } {
	const cls = (bldgClass || '').trim().toUpperCase();
	const isCoopClass = cls === 'C6' || cls === 'C8' || cls === 'D0' || cls === 'D4' || cls === 'R9';
	const hasValidCoopNum = Boolean(coopNumber && coopNumber !== '0' && coopNumber !== '000000');

	if (cls === 'R9') {
		return { kind: 'coop', label: 'Co-op (Condo-op)' };
	}
	if (isCondoLot || Boolean(condoNumber && condoNumber !== '0') || cls.startsWith('R')) {
		return {
			kind: 'condo',
			label:
				cls === 'R4'
					? 'Elevator Condominium'
					: cls === 'R2'
						? 'Walk-Up Condominium'
						: cls === 'R1'
							? 'Boutique Condominium'
							: 'Condominium'
		};
	}
	if (isCoopClass || (hasValidCoopNum && (taxClass || '').startsWith('2'))) {
		return {
			kind: 'coop',
			label: cls === 'D4' || cls === 'D0' ? 'Elevator Co-op' : cls === 'C6' || cls === 'C8' ? 'Walk-Up Co-op' : 'Co-op'
		};
	}
	if (cls.startsWith('A') || cls.startsWith('B') || cls === 'C0') {
		return {
			kind: 'townhouse',
			label: cls.startsWith('A') ? 'Single-Family Townhouse' : cls.startsWith('B') ? '2-Family Townhouse' : '3-Family Townhouse'
		};
	}
	if (cls.startsWith('S')) {
		return { kind: 'mixed', label: 'Mixed-Use Residence' };
	}
	if (cls.startsWith('C') || cls.startsWith('D') || unitsRes >= 4) {
		return {
			kind: 'rental',
			label: cls.startsWith('D') ? 'Elevator Rental Building' : 'Walk-Up Rental Building'
		};
	}
	if (cls.startsWith('W')) return { kind: 'civic', label: 'Public School / Educational' };
	if (cls.startsWith('M')) return { kind: 'civic', label: 'Religious Institution' };
	if (cls.startsWith('I')) return { kind: 'civic', label: 'Hospital / Health Facility' };
	if (cls.startsWith('P')) return { kind: 'civic', label: 'Cultural / Assembly' };
	if (cls.startsWith('Q')) return { kind: 'civic', label: 'Public Park / Open Space' };
	if (cls.startsWith('Y')) return { kind: 'civic', label: 'Municipal / Government Facility' };
	if (cls.startsWith('T') || cls.startsWith('Z')) return { kind: 'civic', label: 'Public / Civic Facility' };
	if (cls.startsWith('O')) return { kind: 'other', label: 'Office Building' };
	if (cls.startsWith('K')) return { kind: 'other', label: 'Commercial Retail Building' };
	if (cls.startsWith('L')) return { kind: 'other', label: 'Commercial Loft Building' };
	if (cls.startsWith('H')) return { kind: 'other', label: 'Hotel' };
	if (cls.startsWith('E') || cls.startsWith('F') || cls.startsWith('G')) {
		return { kind: 'other', label: 'Industrial / Commercial Building' };
	}
	if (unitsRes === 0) return { kind: 'other', label: 'Commercial Property' };
	return { kind: 'other', label: 'Residential Building' };
}

function parseComparableRow(row: Record<string, string> | undefined): DofComparableValuation | null {
	if (!row) return null;
	const estInc = parseNum(row.estimated_gross_income);
	const incPsf = parseNum(row.gross_income_per_sqft);
	const estExp = parseNum(row.estimated_expense);
	const expPsf = parseNum(row.expense_per_sqft);
	const noi = parseNum(row.net_operating_income);
	const mkt = parseNum(row.full_market_value);
	const mktPsf = parseNum(row.market_value_per_sqft);
	if (!estInc && !noi && !mkt) return null;
	return {
		reportYear: (row.report_year || '').trim() || null,
		estimatedGrossIncome: estInc ? Math.round(estInc) : null,
		grossIncomePerSqft: incPsf ? Math.round(incPsf * 100) / 100 : null,
		estimatedExpense: estExp ? Math.round(estExp) : null,
		expensePerSqft: expPsf ? Math.round(expPsf * 100) / 100 : null,
		netOperatingIncome: noi ? Math.round(noi) : null,
		fullMarketValue: mkt ? Math.round(mkt) : null,
		marketValuePerSqft: mktPsf ? Math.round(mktPsf * 100) / 100 : null
	};
}

function normalizeSalesRows(
	rollingRows: Record<string, string>[],
	annualRows: Record<string, string>[],
	allowedLots: Set<string> | null
): UnitSaleRecord[] {
	const seen = new Set<string>();
	const out: UnitSaleRecord[] = [];

	const ingest = (rows: Record<string, string>[], source: UnitSaleRecord['source']) => {
		for (const r of rows) {
			const lot = String(parseInt((r.lot || '').trim(), 10) || '');
			if (allowedLots && lot && !allowedLots.has(lot)) continue;
			const price = parseIntSafe(r.sale_price);
			if (!price || price < 10000) continue; // drop $0 / $10 nominal family/estate deeds
			const date = (r.sale_date || '').slice(0, 10);
			if (!date) continue;
			const unit = extractAptFromSalesRow(r.apartment_number, r.address);
			const key = `${lot}|${unit}|${date}|${price}`;
			if (seen.has(key)) continue;
			seen.add(key);

			const sqft = parseIntSafe(r.gross_square_feet);
			const validSqft = sqft && sqft >= 180 && sqft <= 50000 ? sqft : null;
			const psf = validSqft ? Math.round(price / validSqft) : null;
			out.push({
				date,
				price,
				unit,
				lot,
				sqft: validSqft,
				pricePerSqft: psf,
				bldgClass: (r.building_class_at_time_of || r.building_class_at_present || r.building_class_as_of_final || '').trim().toUpperCase(),
				source
			});
		}
	};

	// Rolling first (most up-to-date through late 2026), then Annualized (2016-2025)
	ingest(rollingRows, 'DOF_ROLLING');
	ingest(annualRows, 'DOF_ANNUAL');

	out.sort((a, b) => b.date.localeCompare(a.date));
	return out;
}

function cleanStreetAddrTitle(raw: string): string {
	const base = (raw || '').split(',')[0].trim().replace(/\s+/g, ' ');
	if (!base) return '';
	return base
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`)
		.replace(/\bWest\b/g, 'W')
		.replace(/\bEast\b/g, 'E')
		.replace(/\bStreet\b/g, 'St')
		.replace(/\bAvenue\b/g, 'Ave');
}

function inferCompKind(bldgClass: string): NearbyBuildingComp['kind'] | null {
	const c = (bldgClass || '').trim().toUpperCase();
	if (c.startsWith('R') && c !== 'R9') return 'condo';
	if (c === 'C6' || c === 'C8' || c === 'D0' || c === 'D4' || c === 'R9') return 'coop';
	if (c.startsWith('A') || c.startsWith('B') || c === 'C0') return 'townhouse';
	if (c.startsWith('C') || c.startsWith('D')) return 'rental';
	return null;
}

function buildBlockComps(
	rollingRows: Record<string, string>[],
	annualRows: Record<string, string>[],
	excludeLots: Set<string> | null,
	selfOwnership: ResidentialOwnershipKind,
	boroCode: string
): NearbyBuildingComp[] {
	const seenSale = new Set<string>();
	const groups = new Map<
		string,
		{
			address: string;
			kind: NearbyBuildingComp['kind'];
			prices: number[];
			psfs: number[];
			latestDate: string;
		}
	>();

	for (const r of [...rollingRows, ...annualRows]) {
		const lot = String(parseInt((r.lot || '').trim(), 10) || '');
		if (excludeLots && lot && excludeLots.has(lot)) continue;
		const price = parseIntSafe(r.sale_price);
		if (!price || price < 100000) continue;
		const date = (r.sale_date || '').slice(0, 10);
		if (!date) continue;
		const cls = (
			r.building_class_at_time_of ||
			r.building_class_at_present ||
			r.building_class_as_of_final ||
			''
		)
			.trim()
			.toUpperCase();
		const kind = inferCompKind(cls);
		if (!kind) continue;

		const addr = cleanStreetAddrTitle(r.address || '');
		if (!addr || !/^\d/.test(addr)) continue;
		const normKey = addr.toLowerCase().replace(/[^a-z0-9]/g, '');
		const saleKey = `${lot}|${date}|${price}`;
		if (seenSale.has(saleKey)) continue;
		seenSale.add(saleKey);

		const sqft = parseIntSafe(r.gross_square_feet);
		const psf = sqft && sqft >= 200 && sqft <= 30000 ? Math.round(price / sqft) : null;

		let g = groups.get(normKey);
		if (!g) {
			g = { address: addr, kind, prices: [], psfs: [], latestDate: date };
			groups.set(normKey, g);
		}
		g.prices.push(price);
		if (psf && psf >= 150 && psf <= 15000) g.psfs.push(psf);
		if (date > g.latestDate) g.latestDate = date;
	}

	const preferredKind: NearbyBuildingComp['kind'] | null =
		selfOwnership === 'condo' ||
		selfOwnership === 'coop' ||
		selfOwnership === 'townhouse' ||
		selfOwnership === 'rental'
			? selfOwnership
			: null;

	return [...groups.values()]
		.sort((a, b) => {
			const aMatch = preferredKind && a.kind === preferredKind ? 1 : 0;
			const bMatch = preferredKind && b.kind === preferredKind ? 1 : 0;
			if (aMatch !== bMatch) return bMatch - aMatch;
			if (b.prices.length !== a.prices.length) return b.prices.length - a.prices.length;
			return b.latestDate.localeCompare(a.latestDate);
		})
		.slice(0, 3)
		.map((g) => {
			const hit = findLocationByAddressOrCoord(g.address, null, null, { boroughCode: boroCode });
			return {
				address: g.address,
				kind: g.kind,
				salesCount: g.prices.length,
				medianPrice: medianOf(g.prices) || g.prices[0],
				medianPsf: medianOf(g.psfs),
				latestDate: g.latestDate,
				href: hit ? buildingHref(hit.bbl, { address: g.address }) : null
			};
		});
}

async function fetchFreshResidential(
	rawBbl: string,
	hintBldgClass: string,
	hintUnitsRes: number,
	hintStories: number | null
): Promise<ResidentialProfile> {
	const rawLotNum = parseInt(rawBbl.slice(6, 10), 10);
	// Resolve condo unit BBLs (1001-7499) to their parent billing BBL (7501+) for building-level datasets
	// (DOF assessment, HPD violations/litigation/registration, LL84 energy, bedbugs, FISP facade, DOB C of O, elevators).
	const condoBillingBbl =
		rawLotNum >= 1001 && rawLotNum < 7500
			? lookupCondoBillingBbl(rawBbl) || (await resolveCondoBillingBblLive(rawBbl))
			: null;
	const buildingBbl = condoBillingBbl || rawBbl;
	const boroCode = buildingBbl[0];
	const blockNum = parseInt(buildingBbl.slice(1, 6), 10);
	const lotNum = parseInt(buildingBbl.slice(6, 10), 10);
	const blockPad5 = String(blockNum).padStart(5, '0');
	const lotPad4 = String(lotNum).padStart(4, '0');
	const isCondoLot = lotNum >= 7500 || (rawLotNum >= 1001 && rawLotNum < 7500);
	const likelyCondo = isCondoLot || hintBldgClass.toUpperCase().startsWith('R');
	const relatedBbls = [...new Set([rawBbl, buildingBbl, ...expandCondoRelatedBbls(buildingBbl)])];
	const relatedBblIn = relatedBbls.map((b) => `'${b}'`).join(',');
	const relatedLotNums = [
		...new Set(
			relatedBbls
				.filter((b) => b[0] === boroCode && parseInt(b.slice(1, 6), 10) === blockNum)
				.map((b) => parseInt(b.slice(6, 10), 10))
				.filter((n) => Number.isFinite(n))
		)
	].slice(0, 12);

	// Stage 1: DOF Assessment for this BBL + HPD Open Violations + DOF Sales (Rolling + Annualized)
	const assessUrl =
		'https://data.cityofnewyork.us/resource/8y4t-faws.json?' +
		new URLSearchParams({
			$select:
				'parid,year,period,rectype,bldg_class,owner,condo_number,condo_sfx1,coop_apts,coop_num,units,bld_story,gross_sqft,curmkttot,tenmkttot,pymkttot,curtxbtot,tentxbtot,pytxbtot,curtaxclass,yralt1,yralt2',
			$where: `parid='${buildingBbl}' AND rectype='1' AND year >= '2026'`,
			$order: 'year DESC, period DESC',
			$limit: '3'
		}).toString();

	const hpdUrl =
		'https://data.cityofnewyork.us/resource/wvxf-dwi5.json?' +
		new URLSearchParams({
			$select: 'class,count(*) as cnt',
			$where: `boroid='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}' AND violationstatus='Open'`,
			$group: 'class'
		}).toString();

	const salesWhere = `borough='${boroCode}' AND block='${blockNum}' AND sale_price > 50000`;

	const annualSalesUrl =
		'https://data.cityofnewyork.us/resource/w2pb-icbu.json?' +
		new URLSearchParams({
			$select: 'lot,address,apartment_number,sale_price,sale_date,gross_square_feet,building_class_at_time_of',
			$where: salesWhere,
			$order: 'sale_date DESC',
			$limit: '550'
		}).toString();

	const rollingSalesUrl =
		'https://data.cityofnewyork.us/resource/usep-8jbt.json?' +
		new URLSearchParams({
			$select: 'lot,address,apartment_number,sale_price,sale_date,gross_square_feet,building_class_at_time_of,building_class_at_present',
			$where: salesWhere,
			$order: 'sale_date DESC',
			$limit: '180'
		}).toString();

	// NYC LL84 / LL33 Building Energy & Water Performance (25k+ sq ft buildings)
	const energyUrl =
		'https://data.cityofnewyork.us/resource/5zyy-y8am.json?' +
		new URLSearchParams({
			$select: 'report_year,energy_star_score,total_location_based_ghg,site_eui_kbtu_ft',
			$where: `nyc_borough_block_and_lot='${buildingBbl}'`,
			$order: 'report_year DESC',
			$limit: '1'
		}).toString();

	// NYC HPD Annual Bedbug Reporting (updated through 2026)
	const bedbugUrl =
		'https://data.cityofnewyork.us/resource/wz6d-d3jb.json?' +
		new URLSearchParams({
			$select: 'filing_date,infested_dwelling_unit_count,eradicated_unit_count,of_dwelling_units',
			$where: `bbl='${buildingBbl}'`,
			$order: 'filing_date DESC',
			$limit: '1'
		}).toString();

	// NYC DOF Tax Exemptions & Abatements (421-a, J-51, ICAP, Co-op/Condo Abatement — filed on condo unit lots too!)
	const abatementLotClause =
		relatedLotNums.length > 1
			? `lot in (${relatedLotNums.map((l) => `'${l}'`).join(',')})`
			: `lot='${lotNum}'`;
	const abatementUrl =
		'https://data.cityofnewyork.us/resource/muvi-b6kx.json?' +
		new URLSearchParams({
			$select: 'exmp_code,year,pyexmptot',
			$where: `boro='${boroCode}' AND block='${blockNum}' AND ${abatementLotClause} AND year >= '2024'`,
			$order: 'year DESC',
			$limit: '25'
		}).toString();

	// NYC DOF Tax Lien Sale List (unpaid tax / water debt distress signal)
	const taxLienUrl =
		'https://data.cityofnewyork.us/resource/9rz4-mjek.json?' +
		new URLSearchParams({
			$select: 'month,cycle,water_debt_only',
			$where: `borough='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}'`,
			$order: 'month DESC',
			$limit: '1'
		}).toString();

	// NYC DOB Local Law 11 / FISP Façade Safety Status (6+ story buildings: SAFE / SWARMP / UNSAFE)
	const boroTitleMap: Record<string, string> = {
		'1': 'Manhattan',
		'2': 'Bronx',
		'3': 'Brooklyn',
		'4': 'Queens',
		'5': 'Staten Island'
	};
	const boroTitle = boroTitleMap[boroCode] || 'Manhattan';
	const facadeUrl =
		'https://data.cityofnewyork.us/resource/xubg-57si.json?' +
		new URLSearchParams({
			$select: 'cycle,current_status,filing_status,filing_date,submitted_on',
			$where: `borough='${boroTitle}' AND block='${blockNum}' AND lot='${lotNum}'`,
			$order: 'cycle DESC, submitted_on DESC',
			$limit: '1'
		}).toString();

	// NYC Dept. of Investigation City Marshal Executed Evictions (2017–2026) — include condo unit + billing BBLs
	const evictionsUrl =
		'https://data.cityofnewyork.us/resource/6z8x-wfk4.json?' +
		new URLSearchParams({
			$select: 'residential_commercial_ind,count(*) as cnt,max(executed_date) as last_dt',
			$where: relatedBbls.length > 1 ? `bbl in (${relatedBblIn})` : `bbl='${buildingBbl}'`,
			$group: 'residential_commercial_ind'
		}).toString();

	// NYC DOB NOW & Legacy Certificates of Occupancy
	const dobCoNowUrl =
		'https://data.cityofnewyork.us/resource/pkdm-hqz6.json?' +
		new URLSearchParams({
			$select: 'bin,job_type,submitted_date,c_of_o_status,c_of_o_filing_type,c_of_o_issuance_date,application_number,number_of_dwelling_units,c_of_o_number',
			$where: `bbl='${rawBbl}'`,
			$order: 'submitted_date DESC',
			$limit: '5'
		}).toString();

	const dobCoLegacyUrl =
		'https://data.cityofnewyork.us/resource/bs8b-p36w.json?' +
		new URLSearchParams({
			$select: 'bin_number,job_number,job_type,c_o_issue_date,application_status_raw,issue_type',
			$where: `bbl='${rawBbl}'`,
			$order: 'c_o_issue_date DESC',
			$limit: '5'
		}).toString();

	// NYC DOB Registered Elevators (keyed by BBL, also returns BIN)
	const elevatorsUrl =
		'https://data.cityofnewyork.us/resource/e5aq-a4j2.json?' +
		new URLSearchParams({
			$select: 'device_number,device_type,device_status,status_date,bin',
			$where: `bbl='${rawBbl}'`,
			$limit: '80'
		}).toString();

	// NYC HPD Housing Litigation (Housing Court lawsuits against owners)
	const hpdLitUrl =
		'https://data.cityofnewyork.us/resource/59kj-x8nc.json?' +
		new URLSearchParams({
			$select: 'casetype,caseopendate,casestatus,casejudgement,respondent',
			$where: `boroid='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}'`,
			$order: 'caseopendate DESC',
			$limit: '25'
		}).toString();

	// NYC HPD Registration (provides BIN + registrationid for Managing Agent / Co-op Board Officer)
	const hpdRegUrl =
		'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
		new URLSearchParams({
			$select: 'registrationid,bin,lastregistrationdate',
			$where: `boroid='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}'`,
			$order: 'lastregistrationdate DESC',
			$limit: '1'
		}).toString();

	// NYC Landmarks Preservation Commission (LPC) Permits (storefront & facade filings in historic districts)
	const lpcPermitsUrl =
		'https://data.cityofnewyork.us/resource/dpm2-m9mq.json?' +
		new URLSearchParams({
			$select: 'docket,received_date,issue_date,worktypes,regulation_type,applicant_co,applicant_name',
			$where: `borough='${boroTitle}' AND block='${blockNum}' AND lot='${lotNum}'`,
			$order: 'received_date DESC',
			$limit: '10'
		}).toString();

	// NYC Landmarks Preservation Commission (LPC) Architectural Database (architect, style, material, build date)
	const lpcArchUrl =
		'https://data.cityofnewyork.us/resource/gpmc-yuvp.json?' +
		new URLSearchParams({
			$select: 'style_prim,style_sec,mat_prim,arch_build,own_devel,build_type,date_combo,date_low,hist_dist',
			$where: `bbl='${rawBbl}'`,
			$limit: '1'
		}).toString();

	// NYC Sheriff / OATH Cannabis & Padlock Enforcement (OATH truncates Staten Island to 'STATEN IS')
	const boroUpper = boroTitle.toUpperCase();
	const oathBoro = boroCode === '5' ? 'STATEN IS' : boroUpper;
	const sheriffOathUrl =
		'https://data.cityofnewyork.us/resource/jz4z-kudi.json?' +
		new URLSearchParams({
			$select: 'violation_date,issuing_agency,respondent_last_name,charge_1_code_description,violation_details,total_violation_amount,balance_due',
			$where: `violation_location_borough='${oathBoro}' AND violation_location_block_no='${blockPad5}' AND violation_location_lot_no='${lotPad4}' AND (issuing_agency like '%SHERIFF%' OR upper(charge_1_code_description) like '%CANNABIS%' OR upper(charge_1_code_description) like '%MARIJUANA%')`,
			$order: 'violation_date DESC',
			$limit: '10'
		}).toString();

	// Overlap DOF Comparable Valuation (co-op/condo NOI) directly in Stage 1 to eliminate sequential latency
	const dashedBbl = `${boroCode}-${blockPad5}-${lotPad4}`;
	const hintCls = hintBldgClass.toUpperCase();
	const likelyCoopHint = hintCls === 'C6' || hintCls === 'C8' || hintCls === 'D0' || hintCls === 'D4' || hintCls === 'R9';
	const stage1CompPromise = likelyCoopHint
		? fetchJsonSafe<Record<string, string>>(
				'https://data.cityofnewyork.us/resource/myei-c3fa.json?' +
					new URLSearchParams({
						$where: `boro_block_lot='${dashedBbl}'`,
						$order: 'report_year DESC',
						$limit: '1'
					}).toString(),
				3800,
				0
			)
		: likelyCondo
			? fetchJsonSafe<Record<string, string>>(
					'https://data.cityofnewyork.us/resource/9ck6-2jew.json?' +
						new URLSearchParams({
							$where: `boro_block_lot='${dashedBbl}'`,
							$order: 'report_year DESC',
							$limit: '1'
						}).toString(),
					3800,
					0
				)
			: Promise.resolve<Record<string, string>[]>([]);

	const [
		assessRows,
		hpdRows,
		annualRows,
		rollingRows,
		energyRows,
		bedbugRows,
		abatementRows,
		taxLienRows,
		facadeRows,
		evictionRows,
		dobCoNowRows,
		dobCoLegacyRows,
		elevatorRows,
		hpdLitRows,
		hpdRegRows,
		lpcRows,
		lpcArchRows,
		sheriffOathRows,
		stage1CompRows
	] = await Promise.all([
		fetchJsonSafe<Record<string, string>>(assessUrl, 6000, 1),
		fetchJsonSafe<{ class?: string; cnt?: string }>(hpdUrl, 4000, 0),
		fetchJsonSafe<Record<string, string>>(annualSalesUrl, 6500, 1),
		fetchJsonSafe<Record<string, string>>(rollingSalesUrl, 6500, 1),
		fetchJsonSafe<Record<string, string>>(energyUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(bedbugUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(abatementUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(taxLienUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(facadeUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(evictionsUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(dobCoNowUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(dobCoLegacyUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(elevatorsUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(hpdLitUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(hpdRegUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(lpcPermitsUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(lpcArchUrl, 3500, 0),
		fetchJsonSafe<Record<string, string>>(sheriffOathUrl, 3500, 0),
		stage1CompPromise
	]);

	const energyGrade = parseEnergyRow(energyRows[0]);
	const bedbugReport = parseBedbugRow(bedbugRows[0]);
	const taxAbatements = parseTaxAbatements(abatementRows);
	const taxLien = parseTaxLienRow(taxLienRows[0]);
	const facadeSafety = parseFacadeRow(facadeRows[0]);
	const marshalEvictions = parseEvictionRows(evictionRows);
	const certificateOfOccupancy = parseCertificateOfOccupancy(dobCoNowRows, dobCoLegacyRows);
	const elevators = parseElevatorRows(elevatorRows);
	const hpdLitigation = parseHpdLitigationRows(hpdLitRows);
	const lpcPermits = parseLpcPermitRows(lpcRows);
	const lpcArchitecture = parseLpcArchitectureRow(lpcArchRows[0]);
	const liveCannabis = parseCannabisEnforcementRows(sheriffOathRows);
	const indexedCannabis = lookupCannabisRaid(rawBbl);
	const cannabisEnforcement =
		indexedCannabis && liveCannabis
			? {
					...indexedCannabis,
					count: Math.max(indexedCannabis.count, liveCannabis.count),
					latestDate:
						(liveCannabis.latestDate || '') > (indexedCannabis.latestDate || '')
							? liveCannabis.latestDate
							: indexedCannabis.latestDate,
					respondent: indexedCannabis.respondent || liveCannabis.respondent,
					totalPenalty: Math.max(indexedCannabis.totalPenalty, liveCannabis.totalPenalty),
					isCannabis: Boolean(indexedCannabis.isCannabis || liveCannabis.isCannabis)
				}
			: indexedCannabis || liveCannabis;

	// Resolve 7-digit NYC BIN from HPD Registration, Elevators, or Certificates of Occupancy
	const resolvedBin = [
		hpdRegRows[0]?.bin,
		elevatorRows[0]?.bin,
		dobCoNowRows[0]?.bin,
		dobCoLegacyRows[0]?.bin_number
	]
		.map((v) => String(v || '').replace(/\D/g, ''))
		.find((v) => v.length === 7) || null;
	const hpdRegistrationId = (hpdRegRows[0]?.registrationid || '').trim() || null;

	const bldgRow = assessRows[0] || {};
	const assessYear = (bldgRow.year || '2027').trim();
	const bldgClass = (bldgRow.bldg_class || hintBldgClass || '').trim().toUpperCase();
	const condoNumber = (bldgRow.condo_number || '').trim() || null;
	const coopNumber = (bldgRow.coop_num || '').trim() || null;
	const coopApts = parseIntSafe(bldgRow.coop_apts) || 0;
	const assessUnits = parseIntSafe(bldgRow.units) || 0;
	const stories = parseNum(bldgRow.bld_story) ? Math.round(parseNum(bldgRow.bld_story)!) : hintStories;
	const grossSqft = parseIntSafe(bldgRow.gross_sqft);
	const taxClass = (bldgRow.curtaxclass || '').trim() || null;
	const bldgMarketVal = parseNum(bldgRow.curmkttot) || parseNum(bldgRow.tenmkttot) || parseNum(bldgRow.pymkttot);
	const bldgTaxableVal = parseNum(bldgRow.curtxbtot) || parseNum(bldgRow.tentxbtot) || parseNum(bldgRow.pytxbtot);
	const yralt2 = parseIntSafe(bldgRow.yralt2);
	const yralt1 = parseIntSafe(bldgRow.yralt1);
	const lastAlterationYear = yralt2 || yralt1 || null;

	const { kind: ownershipKind, label: ownershipLabel } = classifyOwnership(
		bldgClass,
		isCondoLot,
		condoNumber,
		coopNumber,
		taxClass,
		hintUnitsRes
	);

	// Parse HPD open violations (skip empty 0-violation badge on non-residential commercial/civic lots)
	let hpdViolations: HpdViolationsSummary | null = null;
	if (hpdRows.length > 0 || (ownershipKind !== 'other' && ownershipKind !== 'civic')) {
		let openClassC = 0;
		let openClassB = 0;
		let openClassA = 0;
		let openClassI = 0;
		for (const r of hpdRows) {
			const c = (r.class || '').trim().toUpperCase();
			const n = parseInt(r.cnt || '0', 10) || 0;
			if (c === 'C') openClassC += n;
			else if (c === 'B') openClassB += n;
			else if (c === 'A') openClassA += n;
			else if (c === 'I') openClassI += n;
		}
		hpdViolations = {
			openClassC,
			openClassB,
			openClassA,
			openClassI,
			openTotal: openClassC + openClassB + openClassA + openClassI
		};
	}

	// Stage 2: Condo unit roster + comparable + BIN-keyed Boilers/DOB Complaints + HPD Contacts + Co-op ACRIS & DOB Unit Renos
	const stage2Tasks: Promise<Record<string, string>[]>[] = [];

	const shouldFetchCondoUnits = ownershipKind === 'condo' && Boolean(condoNumber && condoNumber !== '0');
	if (shouldFetchCondoUnits) {
		const condoWhere = `boro='${boroCode}' AND block='${blockNum}' AND year='${assessYear}' AND rectype='1' AND condo_number='${condoNumber}' AND lot >= '1001' AND lot < '7500'`;
		const condoUnitsUrl =
			'https://data.cityofnewyork.us/resource/8y4t-faws.json?' +
			new URLSearchParams({
				$select:
					'parid,lot,aptno,bldg_class,condo_sfx1,owner,gross_sqft,residential_area_gross,retail_area_gross,curmkttot,tenmkttot,pymkttot,curtxbtot,tentxbtot,pytxbtot,curtaxclass,uaf_bldg',
				$where: condoWhere,
				$order: 'lot ASC',
				$limit: '1000'
			}).toString();
		stage2Tasks.push(fetchJsonSafe<Record<string, string>>(condoUnitsUrl, 7000, 1));
	} else {
		stage2Tasks.push(Promise.resolve([]));
	}

	const alreadyFetchedComp =
		(ownershipKind === 'coop' && likelyCoopHint) ||
		(ownershipKind === 'condo' && !likelyCoopHint && likelyCondo);
	if (alreadyFetchedComp) {
		stage2Tasks.push(Promise.resolve(stage1CompRows));
	} else if (ownershipKind === 'coop') {
		const coopCompUrl =
			'https://data.cityofnewyork.us/resource/myei-c3fa.json?' +
			new URLSearchParams({
				$where: `boro_block_lot='${dashedBbl}'`,
				$order: 'report_year DESC',
				$limit: '1'
			}).toString();
		stage2Tasks.push(fetchJsonSafe<Record<string, string>>(coopCompUrl, 3800, 0));
	} else if (ownershipKind === 'condo') {
		const condoCompUrl =
			'https://data.cityofnewyork.us/resource/9ck6-2jew.json?' +
			new URLSearchParams({
				$where: `boro_block_lot='${dashedBbl}'`,
				$order: 'report_year DESC',
				$limit: '1'
			}).toString();
		stage2Tasks.push(fetchJsonSafe<Record<string, string>>(condoCompUrl, 3800, 0));
	} else {
		stage2Tasks.push(Promise.resolve([]));
	}

	// DOB Boilers (by BIN)
	stage2Tasks.push(
		resolvedBin
			? fetchJsonSafe<Record<string, string>>(
					'https://data.cityofnewyork.us/resource/52dp-yji6.json?' +
						new URLSearchParams({
							$select: 'boiler_id,tracking_number,inspection_date,defects_exist,report_status',
							$where: `bin_number='${resolvedBin}'`,
							$order: 'inspection_date DESC',
							$limit: '20'
						}).toString(),
					3500,
					0
				)
			: Promise.resolve([])
	);

	// DOB Complaints (by BIN)
	stage2Tasks.push(
		resolvedBin
			? fetchJsonSafe<Record<string, string>>(
					'https://data.cityofnewyork.us/resource/eabe-havv.json?' +
						new URLSearchParams({
							$select: 'complaint_number,status,date_entered,complaint_category,disposition_code',
							$where: `bin='${resolvedBin}'`,
							$order: 'date_entered DESC',
							$limit: '25'
						}).toString(),
					3500,
					0
				)
			: Promise.resolve([])
	);

	// HPD Contacts (Managing Agent + Board / Head Officer)
	stage2Tasks.push(
		hpdRegistrationId
			? fetchJsonSafe<Record<string, string>>(
					'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
						new URLSearchParams({
							$select:
								'type,contactdescription,corporationname,firstname,lastname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
							$where: `registrationid='${hpdRegistrationId}'`,
							$limit: '15'
						}).toString(),
					3500,
					0
				)
			: Promise.resolve([])
	);

	// Co-op Supercharger: ACRIS Real Property Legals (building mortgages/ground leases + unit transfers),
	// ACRIS Personal Property Legals (UCC-1 co-op share loans by addr_unit), and DOB NOW apartment renovations
	const lotPad5 = String(lotNum).padStart(5, '0');
	if (ownershipKind === 'coop') {
		stage2Tasks.push(
			fetchJsonSafe<Record<string, string>>(
				'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
					new URLSearchParams({
						$select: 'document_id,unit,property_type',
						$where: `borough='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}' AND document_id >= '2003' AND document_id < '3'`,
						$order: 'document_id DESC',
						$limit: '260'
					}).toString(),
				5500,
				0
			)
		);
		stage2Tasks.push(
			fetchJsonSafe<Record<string, string>>(
				'https://data.cityofnewyork.us/resource/uqqa-hym2.json?' +
					new URLSearchParams({
						$select: 'document_id,addr_unit,property_type',
						$where: `borough='${boroCode}' AND block='${blockNum}' AND lot='${lotNum}' AND addr_unit IS NOT NULL`,
						$order: 'document_id DESC',
						$limit: '220'
					}).toString(),
				5500,
				0
			)
		);
		stage2Tasks.push(
			fetchJsonSafe<Record<string, string>>(
				'https://data.cityofnewyork.us/resource/rbx6-tga4.json?' +
					new URLSearchParams({
						$select: 'issued_date,work_type,job_description,estimated_job_costs',
						$where: `upper(borough)='${boroUpper}' AND block in ('${blockNum}','${blockPad5}') AND lot in ('${lotNum}','${lotPad4}','${lotPad5}')`,
						$order: 'issued_date DESC',
						$limit: '45'
					}).toString(),
				4000,
				0
			)
		);
	} else {
		stage2Tasks.push(Promise.resolve([]), Promise.resolve([]), Promise.resolve([]));
	}

	const [
		rawCondoUnitRows,
		compRows,
		boilerRows,
		dobComplaintRows,
		hpdContactRows,
		coopRpLegals,
		coopPpLegals,
		coopDobRows
	] = await Promise.all(stage2Tasks);
	const dofComparable = parseComparableRow(compRows[0]);
	const boilers = parseBoilerRows(boilerRows);
	const dobComplaints = parseDobComplaintsRows(dobComplaintRows);
	const dobUnitRenovations: Record<string, UnitRenovationInfo> =
		ownershipKind === 'coop' ? extractDobUnitRenovations(coopDobRows) : {};

	// Extract HPD Managing Agent & Head Officer / Co-op Board Officer (for co-ops, condos, and rentals)
	let managingAgent: string | null = null;
	let managingAgentContact: string | null = null;
	let managingAgentOffice: import('$lib/types').ManagingAgentOffice | null = null;
	let boardOfficer: string | null = null;
	for (const c of hpdContactRows) {
		const t = (c.type || '').trim().toLowerCase();
		const person = [c.firstname, c.lastname].filter(Boolean).join(' ').trim();
		const corp = (c.corporationname || '').trim();
		const display = cleanOwnerName(corp || person);
		if (!display) continue;
		if (!managingAgent && (t === 'agent' || t === 'managingagent' || t.includes('agent'))) {
			managingAgent = display;
			managingAgentContact = person ? cleanOwnerName(person) : null;
			const houseNumber = (c.businesshousenumber || '').trim() || null;
			const streetName = (c.businessstreetname || '').trim() || null;
			const city = (c.businesscity || '').trim() || null;
			const state = (c.businessstate || '').trim() || null;
			const zip = (c.businesszip || '').trim().slice(0, 5) || null;
			const parts = [
				[houseNumber, streetName].filter(Boolean).join(' '),
				[city, state, zip].filter(Boolean).join(' ')
			].filter(Boolean);
			if (houseNumber || streetName || zip) {
				managingAgentOffice = {
					houseNumber,
					streetName,
					city,
					state,
					zip,
					display: parts.length > 0 ? cleanOwnerName(parts.join(', ')) : null
				};
			}
		} else if (!boardOfficer && (t === 'headofficer' || t === 'officer' || t === 'individualowner')) {
			boardOfficer = cleanOwnerName(person || corp);
		}
	}
	const residentialManagingAgent: import('$lib/types').ResidentialManagingAgent | null = managingAgent
		? {
				name: managingAgent,
				office: managingAgentOffice,
				contactName: managingAgentContact,
				boardOfficer
			}
		: null;

	// Stage 3 (Co-ops only): Resolve ACRIS transfer prices/buyers, underlying mortgage/ground lease, and UCC-1 share loans
	const coopAcrisUnitData = new Map<
		string,
		{
			owner: string | null;
			lender: string | null;
			lenderDate: string | null;
			sales: UnitSaleRecord[];
			hasUcc: boolean;
		}
	>();
	let coopUnderlyingMortgage: CoopIntelligence['underlyingMortgage'] = null;
	let coopHasGroundLease = false;

	if (ownershipKind === 'coop' && (coopRpLegals.length > 0 || coopPpLegals.length > 0)) {
		const sortModernDocIds = (ids: string[]) =>
			[...ids].sort((a, b) => {
				const aNum = /^\d/.test(a) ? 1 : 0;
				const bNum = /^\d/.test(b) ? 1 : 0;
				if (aNum !== bNum) return bNum - aNum;
				return b.localeCompare(a);
			});

		const rpDocToUnit = new Map<string, string>();
		const rpBldgRaw: string[] = [];
		const rpUnitRaw: string[] = [];
		for (const r of coopRpLegals) {
			const id = (r.document_id || '').trim();
			if (!id) continue;
			const u = normalizeUnitNumber(r.unit);
			if (u) {
				if (!rpDocToUnit.has(id)) {
					rpDocToUnit.set(id, u);
					rpUnitRaw.push(id);
				}
			} else if (!rpBldgRaw.includes(id)) {
				rpBldgRaw.push(id);
			}
		}
		const rpBldgDocIds = sortModernDocIds(rpBldgRaw).slice(0, 30);
		const rpUnitDocIds = sortModernDocIds(rpUnitRaw).slice(0, 90);

		const ppDocToUnit = new Map<string, string>();
		const ppUnitRaw: string[] = [];
		for (const r of coopPpLegals) {
			const id = (r.document_id || '').trim();
			const u = normalizeUnitNumber(r.addr_unit);
			if (!id || !u || ppDocToUnit.has(id)) continue;
			ppDocToUnit.set(id, u);
			ppUnitRaw.push(id);
		}
		const ppUnitDocIds = sortModernDocIds(ppUnitRaw).slice(0, 100);

		const allRpIds = [...new Set([...rpBldgDocIds, ...rpUnitDocIds])].slice(0, 100);
		const rpIn = allRpIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',');
		const ppIn = ppUnitDocIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',');

		const [rpMasters, rpParties, ppMasters, ppParties] = await Promise.all([
			rpIn
				? fetchJsonSafe<Record<string, string>>(
						'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
							new URLSearchParams({
								$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
								$where: `document_id in (${rpIn}) AND doc_type in ('DEED','DEEDO','DEEDP','RPTT&RET','MTGE','CEMA','AGMT','MLEA','LEAS')`,
								$limit: '120'
							}).toString(),
						5500,
						0
					)
				: Promise.resolve([]),
			rpIn
				? fetchJsonSafe<Record<string, string>>(
						'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
							new URLSearchParams({
								$select: 'document_id,party_type,name',
								$where: `document_id in (${rpIn}) AND party_type='2'`,
								$limit: '150'
							}).toString(),
						5000,
						0
					)
				: Promise.resolve([]),
			ppIn
				? fetchJsonSafe<Record<string, string>>(
						'https://data.cityofnewyork.us/resource/sv7x-dduq.json?' +
							new URLSearchParams({
								$select: 'document_id,doc_type,recorded_datetime',
								$where: `document_id in (${ppIn}) AND doc_type in ('INIT','INIC','CONT','ASGN','AMND','TERM')`,
								$limit: '140'
							}).toString(),
						5000,
						0
					)
				: Promise.resolve([]),
			ppIn
				? fetchJsonSafe<Record<string, string>>(
						'https://data.cityofnewyork.us/resource/nbbg-wtuz.json?' +
							new URLSearchParams({
								$select: 'document_id,party_type,name',
								$where: `document_id in (${ppIn}) AND party_type in ('1','2')`,
								$limit: '180'
							}).toString(),
						5000,
						0
					)
				: Promise.resolve([])
		]);

		const rpPartyByDoc = new Map<string, string>();
		for (const p of rpParties) {
			const id = (p.document_id || '').trim();
			const nm = cleanOwnerName(p.name);
			if (id && nm && !rpPartyByDoc.has(id)) rpPartyByDoc.set(id, nm);
		}

		// Process RP masters: building-level underlying mortgage + ground lease, and unit-level transfers
		rpMasters.sort((a, b) =>
			String(b.recorded_datetime || b.document_date || '').localeCompare(
				String(a.recorded_datetime || a.document_date || '')
			)
		);
		for (const m of rpMasters) {
			const id = (m.document_id || '').trim();
			const dt = String(m.document_date || m.recorded_datetime || '').slice(0, 10);
			const amt = Math.round(parseFloat(String(m.document_amt || '0')) || 0);
			const docType = (m.doc_type || '').trim().toUpperCase();
			const u = rpDocToUnit.get(id);

			if (!u) {
				// Building-level record!
				if (docType === 'MLEA' || docType === 'LEAS') {
					// Large recorded lease on a co-op building lot can indicate ground lease (or master retail lease)
					if (amt >= 500_000 || docType === 'LEAS') coopHasGroundLease = true;
				}
				if (
					!coopUnderlyingMortgage &&
					(docType === 'MTGE' || docType === 'CEMA' || docType === 'AGMT') &&
					amt >= 250_000
				) {
					coopUnderlyingMortgage = {
						amount: amt,
						date: dt,
						label: docType === 'CEMA' ? 'Refinanced underlying mortgage' : 'Underlying mortgage',
						lender: rpPartyByDoc.get(id) || null
					};
				}
				continue;
			}

			// Unit-level co-op transfer (DEED / RPTT&RET)
			if (docType === 'DEED' || docType === 'DEEDO' || docType === 'DEEDP' || docType === 'RPTT&RET') {
				const buyer = rpPartyByDoc.get(id) || null;
				let entry = coopAcrisUnitData.get(u);
				if (!entry) {
					entry = { owner: null, lender: null, lenderDate: null, sales: [], hasUcc: false };
					coopAcrisUnitData.set(u, entry);
				}
				if (!entry.owner && buyer) entry.owner = buyer;
				if (amt >= 50_000 && dt) {
					entry.sales.push({
						date: dt,
						price: amt,
						unit: u,
						lot: String(lotNum),
						sqft: null,
						pricePerSqft: null,
						bldgClass,
						source: 'ACRIS_TRANSFER',
						buyer
					});
				}
			}
		}

		// Process Personal Property UCC-1 / UCC-3 co-op share loans (newest first; exclude terminated & superseded loans)
		ppMasters.sort((a, b) =>
			String(b.recorded_datetime || '').localeCompare(String(a.recorded_datetime || ''))
		);
		const cleanLenderName = (raw: string | null | undefined): string | null => {
			const nm = cleanOwnerName(raw);
			if (!nm) return null;
			return nm
				.replace(/,?\s*\b(?:isaoa|atima|as\s+nominee|as\s+agent)\b.*$/i, '')
				.replace(/\s+\bas$/i, '')
				.replace(/[,\s]+$/g, '')
				.trim() || null;
		};
		const ppMetaByDoc = new Map<string, { docType: string; date: string }>();
		for (const m of ppMasters) {
			const id = (m.document_id || '').trim();
			if (!id) continue;
			ppMetaByDoc.set(id, {
				docType: (m.doc_type || '').trim().toUpperCase(),
				date: String(m.recorded_datetime || '').slice(0, 10)
			});
		}
		const ppDebtorByDoc = new Map<string, string>();
		const ppLenderByDoc = new Map<string, string>();
		for (const p of ppParties) {
			const id = (p.document_id || '').trim();
			if (!id || (ppMetaByDoc.size > 0 && !ppMetaByDoc.has(id))) continue;
			if (p.party_type === '1' && !ppDebtorByDoc.has(id)) {
				const nm = cleanOwnerName(p.name);
				if (nm) ppDebtorByDoc.set(id, nm);
			}
			if (p.party_type === '2' && !ppLenderByDoc.has(id)) {
				const nm = cleanLenderName(p.name);
				if (nm) ppLenderByDoc.set(id, nm);
			}
		}

		// Group newest-first UCC filings per unit so TERM filings cancel prior loans for the same debtor
		const ppDocsByUnit = new Map<string, Array<{ id: string; docType: string; date: string }>>();
		for (const m of ppMasters) {
			const id = (m.document_id || '').trim();
			const u = ppDocToUnit.get(id);
			const meta = ppMetaByDoc.get(id);
			if (!id || !u || !meta) continue;
			let list = ppDocsByUnit.get(u);
			if (!list) {
				list = [];
				ppDocsByUnit.set(u, list);
			}
			list.push({ id, docType: meta.docType, date: meta.date });
		}
		const debtorLastName = (nm: string | null | undefined) =>
			(nm || '').toUpperCase().split(/[,\s]+/)[0].replace(/[^A-Z]/g, '');

		for (const [u, filings] of ppDocsByUnit.entries()) {
			let entry = coopAcrisUnitData.get(u);
			if (!entry) {
				entry = { owner: null, lender: null, lenderDate: null, sales: [], hasUcc: false };
				coopAcrisUnitData.set(u, entry);
			}
			entry.hasUcc = true;

			// Latest recorded transfer date for this unit (if any) so we don't attach a prior seller's loan to a new buyer
			const latestSaleDate = entry.sales
				.map((s) => s.date)
				.filter(Boolean)
				.sort()
				.pop() || null;

			// Collect termination dates per debtor surname
			const latestTermByDebtor = new Map<string, string>();
			for (const f of filings) {
				if (f.docType !== 'TERM') continue;
				const key = debtorLastName(ppDebtorByDoc.get(f.id));
				if (key && (!latestTermByDebtor.has(key) || f.date > latestTermByDebtor.get(key)!)) {
					latestTermByDebtor.set(key, f.date);
				}
			}

			for (const f of filings) {
				if (f.docType === 'TERM') continue;
				const debtor = ppDebtorByDoc.get(f.id) || null;
				const lender = ppLenderByDoc.get(f.id) || null;
				const key = debtorLastName(debtor);
				// Skip loans already terminated by a later TERM filing for the same debtor
				const termDt = key ? latestTermByDebtor.get(key) : null;
				if (termDt && f.date && termDt > f.date) continue;
				// If the unit sold more than 45 days AFTER this loan filing, this loan belonged to a previous owner
				if (latestSaleDate && f.date) {
					const diffDays =
						(Date.parse(latestSaleDate) - Date.parse(f.date)) / (1000 * 60 * 60 * 24);
					if (Number.isFinite(diffDays) && diffDays > 45) continue;
				}
				if (!entry.owner && debtor) entry.owner = debtor;
				if (!entry.lender && lender) {
					entry.lender = lender;
					entry.lenderDate = f.date || null;
				}
				if (entry.owner && entry.lender) break;
			}
		}
	}

	// Deduplicate condo rows by parid (keep richest market value row if multiple assessment periods)
	const condoByParid = new Map<string, Record<string, string>>();
	for (const r of rawCondoUnitRows) {
		const pid = (r.parid || '').trim();
		if (!pid) continue;
		const prev = condoByParid.get(pid);
		const curVal = parseNum(r.curmkttot) || parseNum(r.tenmkttot) || 0;
		const prevVal = prev ? parseNum(prev.curmkttot) || parseNum(prev.tenmkttot) || 0 : -1;
		if (!prev || curVal > prevVal) {
			condoByParid.set(pid, r);
		}
	}

	const condoLotSet =
		condoByParid.size > 0
			? new Set([...condoByParid.values()].map((r) => String(parseInt((r.lot || '').trim(), 10))))
			: null;

	// If a block has multiple condos and we couldn't isolate by condo_number, restrict sales to matching lot
	const allowedSalesLots =
		ownershipKind === 'condo'
			? condoLotSet && condoLotSet.size > 0
				? condoLotSet
				: lotNum < 7500
					? new Set([String(lotNum)])
					: null
			: new Set([String(lotNum)]);

	const sales = normalizeSalesRows(rollingRows, annualRows, allowedSalesLots);

	let units: ResidentialUnit[] = [];
	let isReconstructedFromSales = false;

	if (condoByParid.size > 0) {
		// Group sales by condo unit lot
		const salesByLot = new Map<string, UnitSaleRecord[]>();
		for (const s of sales) {
			if (!s.lot) continue;
			const list = salesByLot.get(s.lot) || [];
			list.push(s);
			salesByLot.set(s.lot, list);
		}

		// Count duplicate generic apt labels (e.g. multiple "RES" in small condos like 158 8th Ave)
		const aptCounts = new Map<string, number>();
		for (const r of condoByParid.values()) {
			const norm = normalizeUnitNumber(r.aptno || '');
			if (norm) aptCounts.set(norm, (aptCounts.get(norm) || 0) + 1);
		}

		let resSeq = 0;
		let comSeq = 0;
		for (const r of condoByParid.values()) {
			const lot = String(parseInt((r.lot || '').trim(), 10));
			const unitBbl = (r.parid || '').trim() || `${boroCode}${blockPad5}${lot.padStart(4, '0')}`;
			const unitClass = (r.bldg_class || '').trim().toUpperCase();
			const rawApt = normalizeUnitNumber(r.aptno || '');
			const category = classifyUnitCategory(unitClass, rawApt, r.condo_sfx1);

			let unitNumber = rawApt;
			if (!unitNumber || ((unitNumber === 'RES' || unitNumber === 'COM' || unitNumber === 'RET') && (aptCounts.get(unitNumber) || 0) > 1)) {
				if (category === 'residential') {
					resSeq += 1;
					unitNumber = `Res ${resSeq}`;
				} else if (category === 'retail') {
					comSeq += 1;
					unitNumber = comSeq === 1 ? 'Retail' : `Retail ${comSeq}`;
				} else {
					unitNumber = `Lot ${lot}`;
				}
			}

			const unitSales = (salesByLot.get(lot) || []).sort((a, b) => b.date.localeCompare(a.date));
			const sqft =
				parseIntSafe(r.gross_sqft) ||
				parseIntSafe(r.residential_area_gross) ||
				parseIntSafe(r.retail_area_gross) ||
				unitSales.find((s) => s.sqft)?.sqft ||
				null;
			const marketValue = parseNum(r.curmkttot) || parseNum(r.tenmkttot) || parseNum(r.pymkttot);
			const taxableValue = parseNum(r.curtxbtot) || parseNum(r.tentxbtot) || parseNum(r.pytxbtot);
			const unitTaxClass = (r.curtaxclass || taxClass || '2').trim();
			const estAnnualTax = estimateAnnualPropertyTax(taxableValue, unitTaxClass);
			const estMonthlyTax = estAnnualTax ? Math.round(estAnnualTax / 12) : null;
			const uaf = parseNum(r.uaf_bldg);
			const commonInterestPct = uaf && uaf <= 100 ? Math.round(uaf * 100) / 100 : null;
			const owner = cleanOwnerName(r.owner);
			const latest = unitSales[0] || null;
			const lastSalePsf = latest && sqft ? Math.round(latest.price / sqft) : latest?.pricePerSqft || null;

			// Attach computed psf back to sales when unit sqft is known
			const enrichedSales = unitSales.map((s) => ({
				...s,
				unit: s.unit || unitNumber,
				sqft: s.sqft || sqft,
				pricePerSqft: s.pricePerSqft || (sqft ? Math.round(s.price / sqft) : null)
			}));

			const parsed = parseFloorAndLine(unitNumber, category, stories);

			units.push({
				id: unitBbl,
				unitNumber,
				lot,
				unitBbl,
				floorKey: parsed.floorKey,
				floorOrder: parsed.floorOrder,
				lineKey: parsed.lineKey,
				category,
				bldgClass: unitClass,
				sqft,
				commonInterestPct,
				owner,
				isEntityOwner: isEntityOwnerName(owner),
				marketValue: marketValue ? Math.round(marketValue) : null,
				taxableValue: taxableValue ? Math.round(taxableValue) : null,
				estAnnualTax,
				estMonthlyTax,
				lastSalePrice: latest?.price || null,
				lastSaleDate: latest?.date || null,
				lastSalePsf,
				sales: enrichedSales
			});
		}
	} else if (
		ownershipKind === 'coop' &&
		(sales.some((s) => Boolean(s.unit)) ||
			coopAcrisUnitData.size > 0 ||
			Object.keys(dobUnitRenovations).length > 0)
	) {
		// Reconstruct rich Co-op Stacking Plan from DOF Sales + ACRIS 2003–present Transfers + UCC-1 Share Loans + DOB Unit Renos!
		isReconstructedFromSales = true;
		const byUnit = new Map<string, UnitSaleRecord[]>();
		for (const s of sales) {
			if (!s.unit) continue;
			const list = byUnit.get(s.unit) || [];
			list.push(s);
			byUnit.set(s.unit, list);
		}
		// Merge ACRIS transfer sales (deduplicated against DOF sales within +/- 30 days & same price)
		for (const [unitNumber, ac] of coopAcrisUnitData.entries()) {
			const list = byUnit.get(unitNumber) || [];
			for (const asale of ac.sales) {
				const dup = list.some(
					(ds) =>
						Math.abs(ds.price - asale.price) <= 5000 &&
						ds.date.slice(0, 7) === asale.date.slice(0, 7)
				);
				if (!dup) list.push(asale);
			}
			byUnit.set(unitNumber, list);
		}
		// Include apartments discovered purely via DOB apartment-level renovation permits
		for (const u of Object.keys(dobUnitRenovations)) {
			if (!byUnit.has(u)) byUnit.set(u, []);
		}

		for (const [unitNumber, unitSales] of byUnit.entries()) {
			unitSales.sort((a, b) => b.date.localeCompare(a.date));
			const latest = unitSales[0] || null;
			const ac = coopAcrisUnitData.get(unitNumber);
			const reno = dobUnitRenovations[unitNumber] || null;
			const sqft = unitSales.find((s) => s.sqft)?.sqft || null;
			const category = classifyUnitCategory(bldgClass, unitNumber, null);
			const parsed = parseFloorAndLine(unitNumber, category, stories);
			const owner = ac?.owner || latest?.buyer || null;
			const unitSource: ResidentialUnit['unitSource'] =
				latest?.source === 'DOF_ROLLING' || latest?.source === 'DOF_ANNUAL'
					? 'sales'
					: latest?.source === 'ACRIS_TRANSFER'
						? 'acris_transfer'
						: ac?.hasUcc
							? 'acris_ucc'
							: 'dob_permit';

			units.push({
				id: `${rawBbl}:${unitNumber}`,
				unitNumber,
				lot: String(lotNum),
				unitBbl: null,
				floorKey: parsed.floorKey,
				floorOrder: parsed.floorOrder,
				lineKey: parsed.lineKey,
				category,
				bldgClass,
				sqft,
				commonInterestPct: null,
				owner,
				isEntityOwner: isEntityOwnerName(owner),
				lender: ac?.lender || null,
				lenderDate: ac?.lenderDate || null,
				lastReno: reno,
				unitSource,
				marketValue: null,
				taxableValue: null,
				estAnnualTax: null,
				estMonthlyTax: null,
				lastSalePrice: latest?.price || null,
				lastSaleDate: latest?.date || null,
				lastSalePsf: latest ? latest.pricePerSqft || (sqft ? Math.round(latest.price / sqft) : null) : null,
				sales: unitSales
			});
		}
	}

	// Build stacking plan matrix
	const { floors: stackingFloors, lines: stackingLines, hasStructuredGrid } = buildStackingPlan(units);

	// Totals & Building-level rollups
	const resUnits = units.filter((u) => u.category === 'residential');
	const comUnits = units.filter((u) => u.category === 'retail' || u.category === 'commercial');

	// For condos, sum unit market values / taxable values when billing lot has 0
	const totalUnitMarketVal =
		units.length > 0 ? units.reduce((acc, u) => acc + (u.marketValue || 0), 0) : 0;
	const totalUnitTaxableVal =
		units.length > 0 ? units.reduce((acc, u) => acc + (u.taxableValue || 0), 0) : 0;
	const totalUnitAnnualTax =
		units.length > 0 ? units.reduce((acc, u) => acc + (u.estAnnualTax || 0), 0) : 0;

	const dofMarketValue =
		bldgMarketVal && bldgMarketVal > 0
			? Math.round(bldgMarketVal)
			: totalUnitMarketVal > 0
				? Math.round(totalUnitMarketVal)
				: null;
	const dofTaxableValue =
		bldgTaxableVal && bldgTaxableVal > 0
			? Math.round(bldgTaxableVal)
			: totalUnitTaxableVal > 0
				? Math.round(totalUnitTaxableVal)
				: null;
	const isTaxExempt = ownershipKind === 'civic' || isFullTaxExempt(taxAbatements);
	const estBuildingAnnualTax = isTaxExempt
		? null
		: totalUnitAnnualTax > 0
			? Math.round(totalUnitAnnualTax)
			: estimateAnnualPropertyTax(dofTaxableValue, taxClass);

	const resMonthlyTaxes = resUnits
		.map((u) => u.estMonthlyTax)
		.filter((n): n is number => n !== null && n > 0);
	const estMedianMonthlyUnitTax =
		resMonthlyTaxes.length > 0
			? medianOf(resMonthlyTaxes)
			: ownershipKind === 'coop' && estBuildingAnnualTax && (coopApts || hintUnitsRes) > 0
				? Math.round(estBuildingAnnualTax / 12 / (coopApts || hintUnitsRes))
				: null;

	// Compute Sponsor / Top Owner Concentration for Condos AND Co-ops (when ACRIS shareholder names recovered)
	let sponsorConcentration: ResidentialProfile['sponsorConcentration'] = null;
	if ((ownershipKind === 'condo' || ownershipKind === 'coop') && resUnits.length >= 4) {
		const ownerCounts = new Map<string, { display: string; count: number; uaf: number }>();
		for (const u of resUnits) {
			if (!u.owner) continue;
			const key = u.owner.toUpperCase().replace(/[^A-Z0-9]/g, '');
			if (!key) continue;
			const cur = ownerCounts.get(key) || { display: u.owner, count: 0, uaf: 0 };
			cur.count += 1;
			cur.uaf += u.commonInterestPct || 0;
			ownerCounts.set(key, cur);
		}
		const top = [...ownerCounts.values()].sort((a, b) => b.count - a.count || b.uaf - a.uaf)[0];
		if (top && top.count >= (ownershipKind === 'coop' ? 3 : 2)) {
			const denom = ownershipKind === 'coop' ? Math.max(coopApts, resUnits.length) : resUnits.length;
			const pct = Math.round((top.count / denom) * 100);
			if (pct >= 10 || (top.count >= 10 && pct >= 5)) {
				sponsorConcentration = {
					topOwner: top.display,
					unitCount: top.count,
					pctOfUnits: pct,
					commonInterestPct: top.uaf > 0 ? Math.round(top.uaf * 10) / 10 : null
				};
			}
		}
	}

	// Sales statistics (arms-length >= $50k)
	const enrichedAllSales: UnitSaleRecord[] =
		units.length > 0
			? units
					.flatMap((u) => u.sales)
					.sort((a, b) => b.date.localeCompare(a.date))
			: sales;

	const armsLength = enrichedAllSales.filter((s) => s.price >= 50000);
	const cutoff24m = new Date();
	cutoff24m.setMonth(cutoff24m.getMonth() - 24);
	const cutoffIso = cutoff24m.toISOString().slice(0, 10);

	const recentSales24m = armsLength.filter((s) => s.date >= cutoffIso).length;
	const salePrices = armsLength.map((s) => s.price);
	const salePsfs = armsLength
		.map((s) => s.pricePerSqft)
		.filter((n): n is number => n !== null && n >= 150 && n <= 15000);
	const unitSqfts = resUnits
		.map((u) => u.sqft)
		.filter((n): n is number => n !== null && n >= 180 && n <= 20000);

	const residentialUnitCount =
		ownershipKind === 'condo' && resUnits.length > 0
			? resUnits.length
			: coopApts > 0
				? coopApts
				: hintUnitsRes > 0
					? hintUnitsRes
					: ownershipKind === 'other' || ownershipKind === 'civic'
						? 0
						: assessUnits;
	const totalUnits =
		ownershipKind === 'condo' && units.length > 0
			? units.length
			: Math.max(residentialUnitCount, assessUnits, hintUnitsRes);

	const rentStabilization = lookupRentStabilization(rawBbl);
	const blockComps =
		ownershipKind === 'civic'
			? []
			: buildBlockComps(rollingRows, annualRows, allowedSalesLots, ownershipKind, boroCode);

	const coopAbatement = taxAbatements.find((a) => a.code === '6800');
	const coopUnitsDenom = coopApts || residentialUnitCount || hintUnitsRes;
	const coopIntel: CoopIntelligence | null =
		ownershipKind === 'coop'
			? {
					managingAgent,
					boardOfficer,
					underlyingMortgage: coopUnderlyingMortgage,
					estDebtPerUnit:
						coopUnderlyingMortgage && coopUnitsDenom > 0
							? Math.round(coopUnderlyingMortgage.amount / coopUnitsDenom)
							: null,
					hasGroundLease: coopHasGroundLease,
					acrisTransferUnitCount: [...coopAcrisUnitData.values()].filter((v) => v.sales.length > 0).length,
					uccLoanUnitCount: [...coopAcrisUnitData.values()].filter((v) => v.hasUcc).length,
					dobRenoUnitCount: Object.keys(dobUnitRenovations).length,
					hasCoopTaxAbatement: Boolean(coopAbatement),
					abatementAmount: coopAbatement?.exemptAmount ?? null
				}
			: null;

	const ll97Exposure = computeLl97Exposure({
		ghgTons: energyGrade?.ghgTons,
		grossSqft,
		bldgClass,
		residentialUnits: residentialUnitCount
	});

	return {
		bbl: rawBbl,
		ownershipKind,
		ownershipLabel,
		taxClass,
		condoNumber,
		coopNumber,
		totalUnits,
		residentialUnitCount,
		commercialUnitCount: comUnits.length,
		stories,
		grossSqft,
		lastAlterationYear,
		dofMarketValue,
		dofTaxableValue,
		isTaxExempt,
		estBuildingAnnualTax,
		estMedianMonthlyUnitTax,
		units,
		stackingFloors,
		stackingLines,
		hasStructuredGrid,
		isReconstructedFromSales,
		sales: enrichedAllSales.slice(0, 120),
		stats: {
			salesCount: armsLength.length,
			recentSales24m,
			medianSalePrice: medianOf(salePrices),
			medianPricePerSqft: medianOf(salePsfs),
			minSalePrice: salePrices.length > 0 ? Math.min(...salePrices) : null,
			maxSalePrice: salePrices.length > 0 ? Math.max(...salePrices) : null,
			medianUnitSqft: medianOf(unitSqfts)
		},
		sponsorConcentration,
		hpdViolations,
		dofComparable,
		rentStabilization,
		blockComps,
		energyGrade,
		bedbugReport,
		taxAbatements,
		taxLien,
		facadeSafety,
		marshalEvictions,
		coopIntel,
		certificateOfOccupancy,
		elevators,
		boilers,
		hpdLitigation,
		dobComplaints,
		lpcPermits,
		cannabisEnforcement,
		ll97Exposure,
		lpcArchitecture,
		managingAgent: residentialManagingAgent
	};
}

export const GET: RequestHandler = async ({ url }) => {
	const rawBbl = (url.searchParams.get('bbl') || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(rawBbl)) {
		throw error(400, 'Invalid 10-digit NYC BBL');
	}

	const hintBldgClass = (url.searchParams.get('bldgClass') || '').trim().toUpperCase();
	const hintUnitsRes = parseInt(url.searchParams.get('unitsRes') || '0', 10) || 0;
	const hintStories = parseInt(url.searchParams.get('stories') || '0', 10) || null;

	const cacheKey = `v19:${rawBbl}:${hintBldgClass || 'x'}`;
	const cached = residentialCache.getWithStatus(cacheKey);
	if (cached) {
		if (cached.stale) {
			residentialCache.revalidate(cacheKey, () =>
				fetchFreshResidential(rawBbl, hintBldgClass, hintUnitsRes, hintStories)
			);
		}
		return json(cached.data, {
			headers: {
				'Cache-Control': dev
					? 'no-store'
					: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
			}
		});
	}

	let inflight = residentialInflight.get(cacheKey);
	if (!inflight) {
		inflight = fetchFreshResidential(rawBbl, hintBldgClass, hintUnitsRes, hintStories)
			.then((profile) => {
				const isTransientEmptyCondo = profile.ownershipKind === 'condo' && profile.units.length === 0;
				if (
					!isTransientEmptyCondo &&
					(profile.units.length > 0 || profile.sales.length > 0 || profile.dofMarketValue !== null)
				) {
					residentialCache.set(cacheKey, profile);
				}
				return profile;
			})
			.finally(() => {
				residentialInflight.delete(cacheKey);
			});
		residentialInflight.set(cacheKey, inflight);
	}
	const profile = await inflight;

	return json(profile, {
		headers: {
			'Cache-Control': dev
				? 'no-store'
				: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
		}
	});
};
