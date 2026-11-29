import test from 'node:test';
import assert from 'node:assert/strict';
import {
	computeLl33Grade,
	detectActiveSidewalkShed,
	parseBedbugRow,
	parseEnergyRow,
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
