import test from 'node:test';
import assert from 'node:assert/strict';
import {
	computeLl33Grade,
	detectActiveSidewalkShed,
	extractNotableBuildingSignals,
	parseBedbugRow,
	parseEnergyRow,
	parseEvictionRows,
	parseFacadeRow,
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
