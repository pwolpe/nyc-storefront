import test from 'node:test';
import assert from 'node:assert/strict';
import {
	computeLl33Grade,
	computeLl97Exposure,
	detectActiveSidewalkShed,
	extractDobUnitRenovations,
	extractNotableBuildingSignals,
	normalizeDohmhGrade,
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
	parseTaxLienRow,
	sanitizePulseAddress
} from '../src/lib/buildingSignals.ts';

test('computeLl33Grade maps official NYC Local Law 33 score thresholds to A/B/C/D', () => {
	assert.equal(computeLl33Grade(96), 'A');
	assert.equal(computeLl33Grade(85), 'A');
	assert.equal(computeLl33Grade(84), 'B');
	assert.equal(computeLl33Grade(70), 'B');
	assert.equal(computeLl33Grade(69), 'C');
	assert.equal(computeLl33Grade(55), 'C');
	assert.equal(computeLl33Grade(54), 'D');
	assert.equal(computeLl33Grade(1), 'D');
	assert.equal(computeLl33Grade(0), null);
	assert.equal(computeLl33Grade(null), null);
});

test('normalizeDohmhGrade maps official NYC DOHMH restaurant grades cleanly', () => {
	assert.equal(normalizeDohmhGrade('A'), 'A');
	assert.equal(normalizeDohmhGrade('b'), 'B');
	assert.equal(normalizeDohmhGrade('C'), 'C');
	assert.equal(normalizeDohmhGrade('P'), 'Pending');
	assert.equal(normalizeDohmhGrade('Z'), 'Pending');
	assert.equal(normalizeDohmhGrade('N'), null);
	assert.equal(normalizeDohmhGrade(''), null);
});

test('parseEnergyRow parses LL84 rows and handles Not Available scores', () => {
	assert.deepEqual(
		parseEnergyRow({
			report_year: '2024',
			energy_star_score: '78',
			total_location_based_ghg: '216.14',
			site_eui_kbtu_ft: '58.52'
		}),
		{
			reportYear: '2024',
			score: 78,
			grade: 'B',
			ghgTons: 216.1,
			siteEui: 58.5
		}
	);

	const noScore = parseEnergyRow({
		report_year: '2024',
		energy_star_score: 'Not Available',
		total_location_based_ghg: '163.1'
	});
	assert.equal(noScore?.grade, null);
	assert.equal(noScore?.ghgTons, 163.1);
});

test('parseBedbugRow parses HPD annual bedbug reports including zero-infestation filings', () => {
	assert.deepEqual(
		parseBedbugRow({
			filing_date: '2026-04-30T00:00:00.000',
			infested_dwelling_unit_count: '0',
			eradicated_unit_count: '0',
			of_dwelling_units: '16'
		}),
		{
			filingDate: '2026-04-30',
			infestedUnits: 0,
			eradicatedUnits: 0,
			totalUnits: 16
		}
	);

	assert.equal(
		parseBedbugRow({
			filing_date: '2026-01-15T00:00:00.000',
			infested_dwelling_unit_count: '2',
			eradicated_unit_count: '2',
			of_dwelling_units: '44'
		})?.infestedUnits,
		2
	);
});

test('detectActiveSidewalkShed detects active DOB NOW sheds and ignores expired permits', () => {
	const active = detectActiveSidewalkShed(
		[
			{
				work_type: 'Sidewalk Shed',
				permit_status: 'Permit Issued',
				issued_date: '2025-10-01T00:00:00.000',
				expired_date: '2027-04-01T00:00:00.000'
			},
			{
				work_type: 'Sidewalk Shed',
				permit_status: 'Permit Renewed',
				issued_date: '2026-10-01T00:00:00.000',
				expired_date: '2027-10-01T00:00:00.000'
			}
		],
		'2026-11-29'
	);
	assert.ok(active);
	assert.equal(active.issuedDate, '2025-10-01');
	assert.equal(active.expiredDate, '2027-10-01');
	assert.ok(active.monthsUp >= 13);

	const expired = detectActiveSidewalkShed(
		[
			{
				work_type: 'Sidewalk Shed',
				permit_status: 'Permit Issued',
				issued_date: '2023-01-01',
				expired_date: '2024-06-01'
			}
		],
		'2026-11-29'
	);
	assert.equal(expired, null);
});

test('sanitizePulseAddress repairs malformed raw DOF addresses using the block street name', () => {
	assert.equal(sanitizePulseAddress('0011 Old Restaurant', 'E 36th St'), '11 E 36th St');
	assert.equal(sanitizePulseAddress('3023', 'Mermaid Ave'), '3023 Mermaid Ave');
	assert.equal(sanitizePulseAddress('1', 'Queens Blvd'), 'Queens Blvd');
	assert.equal(sanitizePulseAddress('E 56', 'E 56th St'), 'E 56th St');
	assert.equal(sanitizePulseAddress('158 8th Ave', '8th Ave'), '158 8th Ave');
});

test('parseTaxAbatements decodes structural NYC tax programs and ignores STAR/personal exemptions', () => {
	const out = parseTaxAbatements([
		{ exmp_code: '1015', year: '2026', pyexmptot: '15000' }, // STAR - ignored
		{ exmp_code: '5114', year: '2026', pyexmptot: '4200000' }, // 421-a
		{ exmp_code: '1920', year: '2026', pyexmptot: '850000' }, // J-51
		{ exmp_code: '1986', year: '2026', pyexmptot: '1250000' } // ICAP
	]);
	assert.equal(out.length, 3);
	assert.equal(out[0].program, '421-a Tax Abatement');
	assert.equal(out[0].exemptAmount, 4200000);
	assert.equal(out[1].program, 'J-51 Tax Abatement');
	assert.equal(out[2].program, 'ICAP Commercial Abatement');
});

test('parseTaxLienRow parses DOF Tax Lien Sale entries', () => {
	assert.deepEqual(
		parseTaxLienRow({
			month: '2025-06-01T00:00:00.000',
			cycle: 'Final Sale',
			water_debt_only: 'Y'
		}),
		{
			month: '2025-06-01',
			cycle: 'Final Sale',
			waterDebtOnly: true
		}
	);
	assert.equal(parseTaxLienRow(undefined), null);
});

test('parseFacadeRow maps DOB Local Law 11 (FISP) status values cleanly', () => {
	assert.deepEqual(
		parseFacadeRow({
			cycle: '9',
			current_status: 'SWARMP',
			filing_date: '2024-05-12T00:00:00.000'
		}),
		{
			status: 'SWARMP',
			label: 'SWARMP (Repairs Needed)',
			cycle: '9',
			filingDate: '2024-05-12'
		}
	);
	assert.equal(parseFacadeRow({ current_status: 'SAFE' })?.status, 'SAFE');
	assert.equal(parseFacadeRow({ current_status: 'UNSAFE' })?.status, 'UNSAFE');
	assert.equal(parseFacadeRow(undefined), null);
});

test('parseEvictionRows summarizes residential and commercial City Marshal evictions', () => {
	assert.deepEqual(
		parseEvictionRows([
			{ residential_commercial_ind: 'Commercial', cnt: '2', last_dt: '2025-11-10T00:00:00.000' },
			{ residential_commercial_ind: 'Residential', cnt: '1', last_dt: '2026-08-03T00:00:00.000' }
		]),
		{
			total: 3,
			commercial: 2,
			residential: 1,
			latestDate: '2026-08-03'
		}
	);
	assert.equal(parseEvictionRows([]), null);
});

test('extractNotableBuildingSignals stays silent on clean buildings and prioritizes true exceptions', () => {
	const clean = extractNotableBuildingSignals({
		facadeSafety: { status: 'SAFE', label: 'Safe', cycle: '9', filingDate: '2025-01-01' },
		energyGrade: { reportYear: '2024', score: 88, grade: 'A', ghgTons: 50, siteEui: 40 },
		bedbugInfested: 0,
		hpdClassC: 1,
		lastSale: { date: '2016-05-01', amount: 4500000 }
	});
	assert.deepEqual(clean, []);

	const notable = extractNotableBuildingSignals({
		facadeSafety: { status: 'UNSAFE', label: 'Unsafe', cycle: '9', filingDate: '2025-06-01' },
		taxLien: { month: '2025-06-01', cycle: 'Final Sale', waterDebtOnly: false },
		marshalEvictions: { total: 4, commercial: 2, residential: 2, latestDate: '2026-04-01' },
		hpdClassC: 7,
		lastSale: { date: '2024-09-12', amount: 12400000 },
		builtFar: 2.0,
		maxAllowedFar: 6.0,
		unusedFarRatio: 0.67,
		safetyCorridorName: 'Steinway Street'
	});
	assert.equal(notable.length, 5, 'caps signals to keep hero scannable');
	assert.equal(notable[0].key, 'll11-unsafe');
	assert.equal(notable[1].key, 'tax-lien');
	assert.equal(notable[2].key, 'evictions-comm');
	assert.equal(notable[3].key, 'hpd-c');
	assert.equal(notable[4].key, 'acris-sale');
	assert.equal(notable[4].label, 'Sold $12.4M (2024)');
	assert.equal(notable[4].action, 'acris');
});

test('parseCertificateOfOccupancy prefers latest DOB NOW CO and falls back to legacy CO', () => {
	const co = parseCertificateOfOccupancy(
		[
			{
				c_of_o_number: '1001905-0000002',
				c_of_o_status: 'CO Issued',
				c_of_o_issuance_date: '02/15/2022',
				job_type: 'ALTERATION TYPE 1',
				number_of_dwelling_units: '13'
			}
		],
		[]
	);
	assert.equal(co?.source, 'dob_now');
	assert.equal(co?.issuedDate, '2022-02-15');
	assert.equal(co?.dwellingUnits, 13);

	const leg = parseCertificateOfOccupancy([], [
		{ job_number: '220466350', c_o_issue_date: '2021-04-08T00:00:00.000', issue_type: 'Final', job_type: 'A1' }
	]);
	assert.equal(leg?.source, 'legacy');
	assert.equal(leg?.issuedDate, '2021-04-08');
	assert.equal(leg?.status, 'Final CO');
});

test('parseElevatorRows, parseBoilerRows, parseHpdLitigationRows, parseDobComplaintsRows, parseLpcPermitRows, parseCannabisEnforcementRows & extractDobUnitRenovations work cleanly', () => {
	const elev = parseElevatorRows([
		{ device_number: '1P101', device_type: 'Passenger', device_status: 'Active', status_date: '2025-10-01' },
		{ device_number: '1F102', device_type: 'Freight', device_status: 'Out of Service', status_date: '2026-01-12' },
		{ device_number: '1P103', device_type: 'Passenger', device_status: 'Dismantled', status_date: '2018-01-01' }
	]);
	assert.deepEqual(elev, {
		total: 2,
		active: 1,
		outOfService: 1,
		passenger: 1,
		freight: 1,
		latestStatusDate: '2026-01-12'
	});

	const boil = parseBoilerRows([
		{ boiler_id: 'B1', inspection_date: '2025-11-15', defects_exist: 'Yes' },
		{ boiler_id: 'B2', inspection_date: '2025-11-15', defects_exist: 'No' }
	]);
	assert.deepEqual(boil, { total: 2, defects: 1, latestInspection: '2025-11-15' });

	const lit = parseHpdLitigationRows([
		{ casetype: 'Heat and Hot Water', caseopendate: '2026-01-10T00:00:00.000', casestatus: 'OPEN', casejudgement: 'NO', respondent: 'TEST LLC' },
		{ casetype: 'Harassment', caseopendate: '2024-03-01T00:00:00.000', casestatus: 'CLOSED', casejudgement: 'YES', respondent: 'TEST LLC' }
	]);
	assert.equal(lit?.total, 2);
	assert.equal(lit?.open, 1);
	assert.equal(lit?.judgements, 1);

	const comp = parseDobComplaintsRows([
		{ status: 'ACTIVE', date_entered: '05/10/2026', complaint_category: '83', disposition_code: 'A8' },
		{ status: 'CLOSED', date_entered: '01/05/2025', complaint_category: '05', disposition_code: 'C2' }
	]);
	assert.equal(comp?.active, 1);
	assert.equal(comp?.stopWorkOrders, 1);

	const lpc = parseLpcPermitRows([
		{ docket: 'LPC-27-06139', received_date: '2026-12-18T00:00:00.000', worktypes: 'Storefront', regulation_type: 'CNE', applicant_co: 'Studio Arch' }
	]);
	assert.equal(lpc.length, 1);
	assert.equal(lpc[0].docket, 'LPC-27-06139');

	const cann = parseCannabisEnforcementRows([
		{ issuing_agency: 'NYC SHERIFF', violation_date: '2025-11-20', respondent_last_name: 'EXOTIC SHOP', total_violation_amount: '10000' },
		{ issuing_agency: 'SANITATION', violation_date: '2025-10-01', charge_1_code_description: 'DIRTY SIDEWALK', total_violation_amount: '50' }
	]);
	assert.equal(cann?.count, 1);
	assert.equal(cann?.totalPenalty, 10000);

	const renos = extractDobUnitRenovations([
		{ issued_date: '2024-06-12', work_type: 'OT', job_description: 'INTERIOR RENOVATION OF APT 4B INCLUDING KITCHEN AND BATH', estimated_job_costs: '185000' }
	]);
	assert.equal(renos['4B']?.year, '2024');
	assert.equal(renos['4B']?.cost, 185000);
});

test('computeLl97Exposure calculates 2024 and 2030 carbon fines for 25k+ sqft buildings', () => {
	const res = computeLl97Exposure({
		ghgTons: 800,
		grossSqft: 100000,
		bldgClass: 'D4',
		residentialUnits: 100
	});
	assert.ok(res);
	assert.equal(res.occupancyGroup, 'Residential (R-2)');
	assert.equal(res.limit2024Tons, 675);
	assert.equal(res.limit2030Tons, 407);
	assert.equal(res.estFine2024, 125 * 268);
	assert.equal(res.estFine2030, 393 * 268);
	assert.equal(res.estFinePerUnit2030, Math.round((393 * 268) / 100));
	assert.equal(res.compliant2024, false);
	// Buildings under 25k sq ft are exempt
	assert.equal(computeLl97Exposure({ ghgTons: 100, grossSqft: 18000, bldgClass: 'C6' }), null);
});

test('parseLpcArchitectureRow extracts official style, material, owner, and filters placeholder zeros', () => {
	const arch = parseLpcArchitectureRow({
		style_prim: 'Italianate',
		style_sec: '0',
		mat_prim: 'Brownstone',
		arch_build: 'Not determined',
		own_devel: 'William Menzies',
		build_type: 'Row House',
		date_combo: '1856',
		hist_dist: 'Chelsea Historic District Extension'
	});
	assert.deepEqual(arch, {
		style: 'Italianate',
		secondaryStyle: null,
		material: 'Brownstone',
		architect: null,
		originalOwner: 'William Menzies',
		buildType: 'Row House',
		dateBuilt: '1856',
		historicDistrict: 'Chelsea Historic District Extension'
	});
});
