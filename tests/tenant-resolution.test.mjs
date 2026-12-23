import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildTenantResolutionPlan,
	parseDecisionResolutionAnswers
} from '../src/lib/tenantResolutionPlan.ts';
import {
	areTenantsEquivalent,
	cleanPlaceDisplayName,
	isPlaceVerifiedGroundFloor,
	partitionBuildingTenants,
	tenantNamesMatch
} from '../src/lib/tenantStatus.js';
import { buildTenantEras } from '../src/lib/buildingTimeline.ts';
import { isRealGroundFloorPlace } from '../src/lib/stackingPlan.ts';

test('buildTenantResolutionPlan skips Decision 2 (returns null) on clean, unambiguous single-storefront lots', () => {
	const plan = buildTenantResolutionPlan({
		address: '551 Hudson St',
		borough: 'Manhattan',
		floors: 5,
		landUseLabel: 'Mixed Residential & Commercial',
		tenants: [
			{
				name: 'White Horse Tavern',
				category: 'American',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2018-01-01',
				lastDate: '2026-06-01',
				address: '551 Hudson St'
			}
		],
		livePlaces: [
			{
				name: 'White Horse Tavern',
				formattedAddress: '551 Hudson St, New York, NY 10014, USA',
				businessStatus: 'OPERATIONAL',
				rating: 4.3,
				reviewCount: 2400,
				primaryType: 'Pub',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=10'
			}
		]
	});

	assert.equal(plan, null, 'must spend 0 API calls when there is zero ambiguity');
});

test('Decision 2 resolves opaque NYC corporate-to-DBA aliases that regex can never match, while keeping distinct co-tenants separate', () => {
	const tenants = [
		{
			name: '8th Ave Food Holdings',
			category: 'Electronic Cigarette Dealer',
			source: 'DCWP',
			status: 'active',
			firstDate: '2019-03-01',
			lastDate: '2028-11-30',
			inspections: 0,
			address: '100 8th Ave'
		},
		{
			name: '8th Ave Corner Foods',
			category: 'Grocery / Market',
			source: 'OATH',
			status: 'former',
			firstDate: '2013-06-10',
			lastDate: '2022-04-01',
			inspections: 0,
			relocatedTo: {
				bbl: '2029330061',
				address: '649 E 169th St',
				href: '/cluster/c-172/block/seg-20704/building/2029330061',
				distanceM: 13267,
				kind: 'other_location'
			}
		},
		{
			name: 'Old Vintage Tailor',
			category: 'Cleaners / Services',
			source: 'DCWP',
			status: 'former',
			firstDate: '2010-01-01',
			lastDate: '2020-01-01',
			inspections: 0,
			address: '262 W 15th St',
			relocatedTo: {
				bbl: '3012340001',
				address: '200 Bedford Ave',
				href: '/cluster/c-10/block/seg-1/building/3012340001',
				distanceM: 5400,
				kind: 'other_location'
			}
		}
	];

	const livePlaces = [
		{
			name: 'Chelsea Sunrise Bodega',
			formattedAddress: '100 8th Ave, New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: 4.4,
			reviewCount: 64,
			primaryType: 'Deli',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=101'
		},
		{
			// Brand-new shop with 0 reviews and a niche Google Places primaryType not in static allowlists
			name: 'ATELIER LUMIERE LLC',
			formattedAddress: '262 W 15th St, New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: null,
			reviewCount: null,
			primaryType: 'Bespoke haberdashery',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=102'
		},
		{
			// Zero-review upstairs B2B firm that slipped into Places with a street address
			name: 'Hudson Peak Capital Partners',
			formattedAddress: '100 8th Ave, New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: null,
			reviewCount: null,
			primaryType: 'Consultant',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=103'
		},
		{
			// Obvious Lodging pin should be excluded before even generating a Decision 2 question
			name: 'Chelsea Corporate Apartments - Studio Apartment',
			formattedAddress: 'New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: null,
			reviewCount: null,
			primaryType: 'Lodging',
			isGroundFloorRetail: false,
			mapsUrl: 'https://maps.google.com/?cid=104'
		}
	];

	const plan = buildTenantResolutionPlan({
		address: '100 8th Ave',
		borough: 'Manhattan',
		floors: 3,
		landUseLabel: 'Mixed Residential & Commercial',
		frontages: ['100 8th Ave', '262 W 15th St'],
		tenants,
		livePlaces
	});

	assert.ok(plan, 'ambiguous corner building must generate a Decision 2 plan');
	// Must NOT ask about Lodging Airbnb pin
	assert.ok(
		!Object.values(plan.placeMeta).some((n) => n.includes('Chelsea Corporate Apartments')),
		'obvious lodging pin must be filtered without spending a question'
	);
	// Must NOT pair confirmed-different doorways (100 8th Ave vs 262 W 15th St)
	assert.ok(
		!Object.values(plan.samePairMeta).some(
			([a, b]) =>
				(a === '8th Ave Food Holdings' && b === 'ATELIER LUMIERE LLC') ||
				(b === '8th Ave Food Holdings' && a === 'ATELIER LUMIERE LLC')
		),
		'distinct confirmed doorways must not be paired'
	);
	// Must ask about opaque corporate DCWP <-> Google Places at 100 8th Ave
	const foodPairKey = Object.entries(plan.samePairMeta).find(
		([, [a, b]]) =>
			(a === '8th Ave Food Holdings' && b === 'Chelsea Sunrise Bodega') ||
			(b === '8th Ave Food Holdings' && a === 'Chelsea Sunrise Bodega')
	)?.[0];
	const oathPairKey = Object.entries(plan.samePairMeta).find(
		([, [a, b]]) =>
			(a === '8th Ave Food Holdings' && b === '8th Ave Corner Foods') ||
			(b === '8th Ave Food Holdings' && a === '8th Ave Corner Foods')
	)?.[0];
	const atelierPlaceKey = Object.entries(plan.placeMeta).find(
		([, name]) => name === 'ATELIER LUMIERE LLC'
	)?.[0];
	const capitalPlaceKey = Object.entries(plan.placeMeta).find(
		([, name]) => name === 'Hudson Peak Capital Partners'
	)?.[0];
	const genericRelocKey = Object.entries(plan.relocMeta).find(
		([, name]) => name === 'Old Vintage Tailor'
	)?.[0];

	assert.ok(foodPairKey, 'must ask whether opaque DCWP entity and Google Place at 100 8th Ave are same business');
	assert.ok(oathPairKey, 'must ask whether DCWP entity and OATH former record are same business');
	assert.ok(atelierPlaceKey, 'must ask Decision 2 to evaluate 0-review niche storefront');
	assert.ok(capitalPlaceKey, 'must ask Decision 2 to evaluate 0-review consultant pin');
	assert.ok(genericRelocKey, 'must ask Decision 2 to evaluate >600m relocation brand distinctiveness');

	// Simulate calibrated Decision 2 answers
	const mockAnswers = {};
	for (const k of Object.keys(plan.questions)) {
		mockAnswers[k] = { type: 'noul', noul: 0.05 };
	}
	mockAnswers[foodPairKey] = { type: 'noul', noul: 0.94 };
	mockAnswers[oathPairKey] = { type: 'noul', noul: 0.89 };
	mockAnswers[atelierPlaceKey] = { type: 'noul', noul: 0.91 };
	mockAnswers[capitalPlaceKey] = { type: 'noul', noul: 0.04 };
	mockAnswers[genericRelocKey] = { type: 'noul', noul: 0.22 };

	const resolution = parseDecisionResolutionAnswers(plan, mockAnswers, 'google/gemini-decision-2');

	// Transitive equivalence: 8th Ave Corner Foods == 8th Ave Food Holdings == Chelsea Sunrise Bodega
	assert.equal(areTenantsEquivalent('8th Ave Corner Foods', 'Chelsea Sunrise Bodega', resolution), true);
	assert.equal(areTenantsEquivalent('Chelsea Sunrise Bodega', 'ATELIER LUMIERE LLC', resolution), false);

	// Authoritative storefront verdicts
	assert.equal(isPlaceVerifiedGroundFloor(livePlaces[1], resolution, isRealGroundFloorPlace), true);
	assert.equal(isPlaceVerifiedGroundFloor(livePlaces[2], resolution, isRealGroundFloorPlace), false);

	const { active, former } = partitionBuildingTenants({
		tenants,
		livePlaces,
		isGroundFloorPlace: isRealGroundFloorPlace,
		resolution,
		latestDofOccupied: 2,
		latestDofVacant: 0
	});

	// Active collapses corporate DCWP + Google Places into one clean "Chelsea Sunrise Bodega",
	// admits Decision-2-confirmed 0-review "Atelier Lumiere", and rejects "Hudson Peak Capital Partners"!
	assert.deepEqual(
		active.map((t) => t.name),
		['Chelsea Sunrise Bodega', 'Atelier Lumiere']
	);
	assert.equal(active[0].category, 'Deli');
	assert.equal(active[0].firstDate, '2013-06-10', 'transitively inherits 2013 start date from merged OATH alias');
	assert.equal(active[0].rating, 4.4);
	assert.equal(active[1].address, '262 W 15th St');

	// OATH alias pruned from former; Old Vintage Tailor stays former with Decision-2-suppressed relocation link
	assert.deepEqual(
		former.map((t) => t.name),
		['Old Vintage Tailor']
	);
	assert.equal(former[0].relocatedTo, null, 'Decision 2 suppressed low-confidence generic relocation link');

	// buildTenantEras respects the exact same resolution (no duplicate corporate/bodega bars, no Capital Partners)
	const eras = buildTenantEras(
		{
			bbl: '1007640071',
			borough: 'Manhattan',
			block: '764',
			lot: '71',
			address: '100 8th Ave',
			ownerName: '100 and 8th LLC',
			zipcode: '10011',
			zoning: 'C1-6A',
			bldgClass: 'S2',
			landUseLabel: 'Mixed Residential & Commercial',
			yearBuilt: 1915,
			floors: 3,
			lotFrontFt: 25,
			lotDepthFt: 80,
			bldgAreaSqft: 4500,
			retailAreaSqft: 1500,
			resAreaSqft: 3000,
			unitsRes: 2,
			unitsTotal: 4,
			assessedTotal: 1000000,
			assessedLand: 300000,
			councilDistrict: '3',
			lat: 40.7404,
			lng: -74.0016,
			parcelGeometry: null,
			streetViewAvailable: true,
			streetViewDate: '2025-10',
			tenants,
			dofHistory: [{ year: 2025, total: 2, vacant: 0, occupied: 2, units: [] }],
			droppedSignal: null,
			consecutiveVacantYears: 0,
			oathCases: [],
			complaints311: [],
			permits: []
		},
		livePlaces,
		null,
		[2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026],
		[],
		resolution
	);

	assert.deepEqual(
		eras.map((e) => e.name),
		['Old Vintage Tailor', 'Chelsea Sunrise Bodega', 'Atelier Lumiere']
	);
	assert.equal(eras.find((e) => e.name === 'Chelsea Sunrise Bodega')?.rangeLabel, '2013–present');
});

test('explicit ground-floor storefront types (Florist) are never sent to Decision 2 for veto, and trailing "Corp." with period is stripped', () => {
	assert.equal(cleanPlaceDisplayName('Gourmet Deli On 8th Ave. Corp.'), 'Gourmet Deli On 8th Ave');
	assert.equal(tenantNamesMatch('Gourmet Deli On 8th Ave. Corp.', 'Gourmet Deli & Pizza'), true);

	const plan = buildTenantResolutionPlan({
		address: '100 8 Avenue',
		borough: 'Manhattan',
		floors: 3,
		landUseLabel: 'Mixed Residential & Commercial',
		frontages: ['100 8th Ave', '262 W 15th St'],
		tenants: [
			{
				name: 'Gourmet Deli On 8th Ave. Corp.',
				category: 'Electronic Cigarette Dealer',
				source: 'DCWP',
				status: 'active',
				address: '100 8th Ave'
			}
		],
		livePlaces: [
			{
				name: 'Gourmet Deli & Pizza',
				formattedAddress: '100 8th Ave, New York, NY 10011, USA',
				businessStatus: 'OPERATIONAL',
				rating: 4.2,
				reviewCount: 81,
				primaryType: 'Deli',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=1'
			},
			{
				name: 'COMPADRE FLOWER SHOP LLC',
				formattedAddress: '262 W 15th St, New York, NY 10011, USA',
				businessStatus: 'OPERATIONAL',
				rating: null,
				reviewCount: null,
				primaryType: 'Florist',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=2'
			}
		]
	});

	assert.ok(plan);
	assert.ok(
		!Object.values(plan.placeMeta).includes('COMPADRE FLOWER SHOP LLC'),
		'explicit Florist storefront must not be put up for probabilistic Decision 2 veto'
	);
});
