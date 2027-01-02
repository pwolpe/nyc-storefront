import test from 'node:test';
import assert from 'node:assert/strict';
import {
	classifyBuildingArchetype,
	detectAdjacentAssemblage,
	formatRentStabTrajectory,
	parseAffordableHousing,
	parseAirRightsTransfers,
	parseHpdAep,
	parseMajorDobFilings,
	parsePopsSpace,
	parseZapActions
} from '../src/lib/buildingIntel.ts';

test('classifyBuildingArchetype adapts empty storefront policy for office, condo, industrial/auto, and development lots', () => {
	const office = classifyBuildingArchetype({ bldgClass: 'O4', officeArea: 1_500_000, storefrontCount: 0 });
	assert.equal(office.assetClass, 'office');
	assert.equal(office.emptyStorefrontPolicy, 'hide_if_zero');

	const autoShop = classifyBuildingArchetype({ bldgClass: 'G2', bldgArea: 4500, storefrontCount: 0 });
	assert.equal(autoShop.assetClass, 'industrial_auto');
	assert.equal(autoShop.emptyStorefrontPolicy, 'hide_if_zero');

	const mixed = classifyBuildingArchetype({ bldgClass: 'C7', residentialUnits: 35, retailArea: 2058, storefrontCount: 1 });
	assert.equal(mixed.assetClass, 'mixed_use');
	assert.equal(mixed.emptyStorefrontPolicy, 'show');
});

test('formatRentStabTrajectory surfaces unit loss, steady count, and gains clearly', () => {
	const loss = formatRentStabTrajectory(
		{
			latestYear: 2024,
			latestUnits: 1,
			earliestYear: 2018,
			earliestUnits: 28,
			peakUnits: 28,
			netChange: -27,
			history: []
		},
		35
	);
	assert.ok(loss);
	assert.equal(loss.tone, 'loss');
	assert.match(loss.headline, /1 of 35 rent-stabilized · down from 28 in 2018 \(-96%\)/);

	const steady = formatRentStabTrajectory(
		{
			latestYear: 2024,
			latestUnits: 24,
			earliestYear: 2018,
			earliestUnits: 24,
			peakUnits: 24,
			netChange: 0,
			history: []
		},
		24
	);
	assert.ok(steady);
	assert.equal(steady.tone, 'steady');
	assert.match(steady.headline, /steady 2018–2024/);
});

test('detectAdjacentAssemblage finds contiguous same-owner or portfolio lots and sums unused FAR air rights', () => {
	const seed = {
		bbl: '1007640061',
		lot: 61,
		address: '240 WEST 15 STREET',
		ownername: '240 WEST 15TH STREET LLC',
		lotarea: 5000,
		bldgarea: 15000,
		builtfar: 3,
		residfar: 6,
		commfar: 0,
		facilfar: 0,
		lat: 40.7399,
		lng: -74.0005
	};
	const blockLots = [
		seed,
		{
			bbl: '1007640062',
			lot: 62,
			address: '242 WEST 15 STREET',
			ownername: '242 WEST 15TH STREET LLC',
			lotarea: 5000,
			bldgarea: 10000,
			builtfar: 2,
			residfar: 6,
			commfar: 0,
			facilfar: 0,
			lat: 40.73995,
			lng: -74.0007
		},
		{
			bbl: '1007640010',
			lot: 10,
			address: '200 WEST 15 STREET',
			ownername: '240 WEST 15TH STREET LLC',
			lotarea: 5000,
			bldgarea: 10000,
			builtfar: 2,
			residfar: 6,
			commfar: 0,
			facilfar: 0,
			lat: 40.7391,
			lng: -73.9985 // far away across block
		}
	];

	const assemblage = detectAdjacentAssemblage({
		seedLot: seed,
		blockLots,
		portfolioBbls: new Set(['1007640061', '1007640062']),
		buildHref: (bbl) => `/building/${bbl}`
	});

	assert.ok(assemblage);
	assert.equal(assemblage.adjacentLots.length, 1);
	assert.equal(assemblage.adjacentLots[0].bbl, '1007640062');
	assert.equal(assemblage.adjacentLots[0].matchReason, 'same_principal');
	assert.equal(assemblage.combinedLotAreaSqft, 10000);
	assert.equal(assemblage.combinedUnusedAirRightsSqft, 35000); // 15k + 20k
	assert.match(assemblage.summaryLine, /242 West 15 Street.*35,000 sq ft combined unused air rights/);
});

test('ZAP, POPS, Affordable Housing, HPD AEP, Air Rights, and DOB Major Fitout/Conversion parsers handle real NYC schemas', () => {
	const zaps = parseZapActions([
		{
			project_id: '2025M0123',
			project_name: 'MIDTOWN SOUTH MIXED-USE REZONING',
			project_brief: 'Proposed rezoning from M1-6 to C6-4X for 28-story residential tower.',
			project_status: 'Active',
			ulurp_non: 'ULURP',
			actions: 'ZM; ZR',
			primary_applicant: 'Chelsea Dev LLC',
			app_filed_date: '2025-05-01T00:00:00.000'
		}
	]);
	assert.equal(zaps.length, 1);
	assert.equal(zaps[0].ulurpNon, 'ULURP');

	const pops = parsePopsSpace([
		{
			pops_number: 'M050022',
			public_space_type: 'Plaza',
			size_required: 'Plaza 5879.50 sf',
			hour_of_access_required: '24 Hours',
			amenities_required: 'Seating, Trees'
		}
	]);
	assert.equal(pops?.publicSpaceType, 'Plaza');
	assert.equal(pops?.hoursRequired, '24 Hours');

	const aff = parseAffordableHousing([
		{
			project_name: '177-06 WEXFORD TERRACE',
			reporting_construction_type: 'New Construction',
			project_start_date: '2026-06-30T00:00:00.000',
			all_counted_units: '24',
			total_units: '80',
			low_income_units: '18',
			very_low_income_units: '6',
			extended_affordability_status: 'Yes'
		}
	]);
	assert.equal(aff?.affordableUnits, 24);
	assert.equal(aff?.totalUnits, 80);
	assert.equal(aff?.extendedAffordability, true);

	const aep = parseHpdAep([
		{
			current_status: 'AEP Active',
			aep_start_date: '2025-01-31T00:00:00.000',
			aep_round: 'Aep Round 18',
			of_b_c_violations_at_start: '163'
		}
	]);
	assert.equal(aep?.isActive, true);
	assert.equal(aep?.bcViolationsAtStart, 163);

	const air = parseAirRightsTransfers(
		[{ document_id: '20250101001', doc_type: 'AIRRIGHT', document_date: '2025-01-15', document_amt: '8500000' }],
		new Map([['20250101001', 'Hudson Yards LLC']])
	);
	assert.equal(air[0].label, 'Air Rights Transfer');
	assert.equal(air[0].amount, 8500000);

	const filings = parseMajorDobFilings(
		[
			{
				job_filing_number: 'M00112233-I1',
				filing_status: 'Permit Issued',
				filing_date: '2025-11-12T00:00:00',
				job_type: 'Alteration CO',
				work_on_floor: '002-018',
				initial_cost: '14500000',
				proposed_dwelling_units: '180',
				existing_dwelling_units: '0',
				owner_s_business_name: 'WATER STREET CONVERSION LLC',
				applicant_first_name: 'JANE',
				applicant_last_name: 'ARCHITECT'
			},
			{
				job_filing_number: 'M00112234-I1',
				filing_status: 'Permit Issued',
				filing_date: '2025-12-01T00:00:00',
				job_type: 'Alteration',
				work_on_floor: '014, 015',
				initial_cost: '3200000',
				owner_s_business_name: '245 PARK JV LLC'
			}
		],
		'office'
	);
	assert.equal(filings.length, 2);
	assert.equal(filings[0].isConversionCandidate, true);
	assert.equal(filings[1].estimatedCost, 3200000);
});
