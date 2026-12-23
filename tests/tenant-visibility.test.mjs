import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
	classifyDohmhTenant,
	cleanPlaceDisplayName,
	compactDohmhStatusCode,
	evaluateBriefWebSearchNeed,
	isGenericStorefrontName,
	isPlaceholderBusinessName,
	partitionBuildingTenants,
	selectPlacesCandidateNames,
	tenantNamesMatch
} from '../src/lib/tenantStatus.js';
import { buildTenantEras, buildUnifiedTimeline } from '../src/lib/buildingTimeline.ts';
import { isRealGroundFloorPlace } from '../src/lib/stackingPlan.ts';
import { explainSourceTag } from '../src/lib/nycGlossary.ts';

test('DOHMH 1900-01-01 placeholder dates classify as active + awaitingInspection (never recent/former)', () => {
	const somssi = classifyDohmhTenant({
		firstDateRaw: '1900-01-01T00:00:00.000',
		lastDateRaw: '1900-01-01T00:00:00.000',
		gradeDateRaw: '',
		nowYear: 2026
	});
	assert.equal(somssi.status, 'active');
	assert.equal(somssi.awaitingInspection, true);
	assert.equal(somssi.firstDate, null);
	assert.equal(somssi.lastDate, null);
	assert.equal(compactDohmhStatusCode('1900-01-01T00:00:00.000', 2026), 'a');
	assert.equal(compactDohmhStatusCode('', 2026), 'a');

	const dante = classifyDohmhTenant({
		firstDateRaw: '2020-06-19T00:00:00.000',
		lastDateRaw: '2026-08-25T00:00:00.000',
		gradeDateRaw: '2026-08-25T00:00:00.000',
		nowYear: 2026
	});
	assert.equal(dante.status, 'active');
	assert.equal(dante.awaitingInspection, false);
	assert.equal(dante.lastDate, '2026-08-25');
	assert.equal(compactDohmhStatusCode('2026-08-25', 2026), 'a');

	const olderDohmh = classifyDohmhTenant({
		firstDateRaw: '2020-01-10',
		lastDateRaw: '2022-05-01',
		nowYear: 2026
	});
	assert.equal(olderDohmh.status, 'recent');
	assert.equal(olderDohmh.awaitingInspection, false);
	assert.equal(compactDohmhStatusCode('2022-05-01', 2026), 'r');
});

test('partitionBuildingTenants keeps both Dante and Somssi active and separates recent from former', () => {
	const { active, recent, former } = partitionBuildingTenants({
		tenants: [
			{
				name: 'Dante',
				category: 'Italian',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2020-06-19',
				lastDate: '2026-08-25',
				inspections: 19,
				healthGrade: 'A',
				healthGradeDate: '2026-08-25'
			},
			// Simulate even a stale cached dossier row where Somssi had status: 'recent' + null dates
			{
				name: 'Somssi',
				category: 'Food & Drink',
				source: 'DOHMH',
				status: 'recent',
				firstDate: null,
				lastDate: null,
				inspections: 2,
				healthGrade: null,
				healthGradeDate: null
			},
			{
				name: 'Dante Grove St',
				category: 'Cafe / Bakery',
				source: 'OATH',
				status: 'recent',
				firstDate: '2016-05-24',
				lastDate: '2025-12-19',
				inspections: 0
			},
			{
				name: 'Mermaid Mexicana',
				category: 'Restaurant (SLA Archive)',
				source: 'SLA_ARCHIVE',
				status: 'former',
				firstDate: '2022-05-04',
				lastDate: '2024-04-30',
				inspections: 0
			}
		],
		livePlaces: [
			{
				name: 'Dante NYC',
				businessStatus: 'OPERATIONAL',
				rating: 4.5,
				reviewCount: 3100,
				primaryType: 'Cocktail bar',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=1'
			},
			{
				name: 'Somssi',
				businessStatus: 'OPERATIONAL',
				rating: 4.8,
				reviewCount: 95,
				primaryType: 'Restaurant',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=2'
			}
		],
		isGroundFloorPlace: isRealGroundFloorPlace,
		latestDofOccupied: 2,
		latestDofVacant: 0
	});

	assert.deepEqual(
		active.map((t) => t.name),
		['Dante', 'Somssi'],
		'both Dante and Somssi must appear in active without duplicates'
	);
	const somssiActive = active.find((t) => t.name === 'Somssi');
	assert.equal(somssiActive?.awaitingInspection, true);
	assert.equal(somssiActive?.rating, 4.8);
	assert.equal(somssiActive?.reviewCount, 95);

	assert.deepEqual(
		recent.map((t) => t.name),
		['Dante Grove St'],
		'recent OATH record stays in recent, not mislabeled as former'
	);
	assert.deepEqual(
		former.map((t) => t.name),
		['Mermaid Mexicana'],
		'only genuinely historical/closed tenants appear in former'
	);
});

test('partitionBuildingTenants promotes live Places retail on occupied lots but guards multi-year DOF-vacant lots', () => {
	const livePlace = {
		name: 'Three Lives & Company',
		businessStatus: 'OPERATIONAL',
		rating: 4.9,
		reviewCount: 840,
		primaryType: 'Book store',
		isGroundFloorRetail: true,
		mapsUrl: 'https://maps.google.com/?cid=3'
	};

	const occupiedLot = partitionBuildingTenants({
		tenants: [],
		livePlaces: [livePlace],
		isGroundFloorPlace: isRealGroundFloorPlace,
		latestDofOccupied: 1,
		latestDofVacant: 0
	});
	assert.equal(occupiedLot.active.length, 1);
	assert.equal(occupiedLot.active[0].name, 'Three Lives & Company');
	assert.equal(occupiedLot.active[0].source, 'GOOGLE_PLACES');
	assert.equal(explainSourceTag('GOOGLE_PLACES'), 'Google Places');

	const chronicVacantLot = partitionBuildingTenants({
		tenants: [],
		livePlaces: [livePlace],
		isGroundFloorPlace: isRealGroundFloorPlace,
		latestDofOccupied: 0,
		latestDofVacant: 1,
		consecutiveVacantYears: 4,
		reconciledReopened: false
	});
	assert.equal(
		chronicVacantLot.active.length,
		0,
		'must not auto-promote unverified Google Places pin on a multi-year all-vacant DOF lot'
	);
});

test('selectPlacesCandidateNames and evaluateBriefWebSearchNeed protect multi-tenant & newly permitted restaurants', () => {
	const tenants = [
		{ name: 'Dante', source: 'DOHMH', status: 'active', firstDate: '2020-06-19', lastDate: '2026-08-25' },
		{
			name: 'Somssi',
			source: 'DOHMH',
			status: 'active',
			firstDate: null,
			lastDate: null,
			awaitingInspection: true
		}
	];

	const candidates = selectPlacesCandidateNames({ tenants, maxCandidates: 4 });
	assert.ok(candidates.includes('Somssi'), 'awaiting-inspection restaurant must be queried in Places');
	assert.ok(candidates.includes('Dante'), 'anchor restaurant must also be queried in Places');
	assert.equal(candidates[0], 'Somssi', 'newly registered restaurant gets priority for Places verification');

	// Anchor tenant alone in livePlaces must NOT skip web search when a 2nd bay has an unconfirmed new restaurant
	const needWithUnconfirmedSomssi = evaluateBriefWebSearchNeed({
		isResidentialOnly: false,
		latestDofRow: { vacant: 0, total: 2 },
		hasPostDofSignal: false,
		hasRecentPermit: false,
		hasDroppedFiling: false,
		livePlaces: [
			{
				name: 'Dante',
				businessStatus: 'OPERATIONAL',
				isGroundFloorRetail: true,
				reviewCount: 3100
			}
		],
		isGroundFloorPlace: isRealGroundFloorPlace,
		tenants
	});
	assert.equal(needWithUnconfirmedSomssi.useOnlineSearch, true);
	assert.equal(needWithUnconfirmedSomssi.allowDecisionSkip, false);

	// Steady single-storefront lot fully confirmed by Places still uses fast path
	const steadySingle = evaluateBriefWebSearchNeed({
		isResidentialOnly: false,
		latestDofRow: { vacant: 0, total: 1 },
		hasPostDofSignal: false,
		hasRecentPermit: false,
		hasDroppedFiling: false,
		livePlaces: [
			{
				name: 'Dante',
				businessStatus: 'OPERATIONAL',
				isGroundFloorRetail: true,
				reviewCount: 3100
			}
		],
		isGroundFloorPlace: isRealGroundFloorPlace,
		tenants: [tenants[0]]
	});
	assert.equal(steadySingle.useOnlineSearch, false);
});

test('buildTenantEras and buildUnifiedTimeline include awaiting-inspection restaurants and all live ground-floor places', () => {
	const dossier = {
		bbl: '1005260028',
		borough: 'Manhattan',
		block: '526',
		lot: '28',
		address: '79 Mac Dougal Street',
		ownerName: 'Macdougal & Sixth Realty LLC',
		zipcode: '10012',
		zoning: 'R7-2',
		bldgClass: 'C7',
		landUseLabel: 'Mixed Residential & Commercial',
		yearBuilt: 1910,
		floors: 7,
		lotFrontFt: 40,
		lotDepthFt: 100,
		bldgAreaSqft: 18634,
		retailAreaSqft: 2130,
		resAreaSqft: 16504,
		unitsRes: 38,
		unitsTotal: 40,
		assessedTotal: 3489750,
		assessedLand: 378000,
		councilDistrict: '2',
		lat: 40.7288,
		lng: -74.0018,
		parcelGeometry: null,
		streetViewAvailable: true,
		streetViewDate: '2024-09',
		tenants: [
			{
				name: 'Dante',
				category: 'Italian',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2020-06-19',
				lastDate: '2026-08-25',
				inspections: 19,
				healthGrade: 'A',
				healthGradeDate: '2026-08-25'
			},
			{
				name: 'Somssi',
				category: 'Food & Drink',
				source: 'DOHMH',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				healthGrade: null,
				healthGradeDate: null,
				awaitingInspection: true
			}
		],
		dofHistory: [
			{
				year: 2025,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '79 Macdougal St', vacant: false, activity: 'Commercial', construction: false },
					{ address: '79 Macdougal St', vacant: false, activity: 'Commercial', construction: false }
				]
			}
		],
		droppedSignal: null,
		consecutiveVacantYears: 0,
		oathCases: [],
		complaints311: [],
		permits: []
	};

	const eras = buildTenantEras(dossier, [], null, [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
	const somssiEra = eras.find((e) => e.name === 'Somssi');
	assert.ok(somssiEra, 'Somssi must appear in tenant era chips even before its first inspection');
	assert.equal(somssiEra.status, 'active');

	const timeline = buildUnifiedTimeline({
		dossier,
		acrisItems: [],
		livePlaces: [
			{
				name: 'Dante',
				businessStatus: 'OPERATIONAL',
				rating: 4.5,
				reviewCount: 3100,
				primaryType: 'Cocktail bar',
				isGroundFloorRetail: true,
				mapsUrl: null
			},
			{
				name: 'Somssi',
				businessStatus: 'OPERATIONAL',
				rating: 4.8,
				reviewCount: 95,
				primaryType: 'Restaurant',
				isGroundFloorRetail: true,
				mapsUrl: null
			}
		],
		liveReconciliation: null,
		openingSignal: null,
		residential: null
	});
	const livePlaceTitles = timeline.filter((e) => e.badge === 'Live Places').map((e) => e.title);
	assert.ok(
		livePlaceTitles.some((t) => t.includes('Dante')) && livePlaceTitles.some((t) => t.includes('Somssi')),
		`expected both Dante and Somssi in Live Places timeline events, got: ${JSON.stringify(livePlaceTitles)}`
	);
});

test('static nyc-tenants-index.json classifies all awaiting-inspection DOHMH rows (including Somssi) as active', () => {
	const idx = JSON.parse(fs.readFileSync('static/data/nyc-tenants-index.json', 'utf8'));
	let misclassified = 0;
	for (const rows of Object.values(idx.byBbl)) {
		for (const row of rows) {
			if (row[2] === 'R' && !row[4] && row[3] !== 'a') {
				misclassified++;
			}
		}
	}
	assert.equal(misclassified, 0, 'no awaiting-inspection DOHMH restaurant should be marked non-active');

	const macdougal = idx.byBbl['1005260028'] || [];
	const somssi = macdougal.find((r) => r[0] === 'Somssi');
	const dante = macdougal.find((r) => r[0] === 'Dante');
	assert.ok(dante && dante[3] === 'a', 'Dante should be active on 1005260028');
	assert.ok(somssi && somssi[3] === 'a', 'Somssi should be active on 1005260028');
});

test('100 8th Ave / 262 W 15th St corner-lot edge cases: merges Gourmet Deli variants, keeps 0-review florist, drops placeholder era', () => {
	// Name matching handles "&" vs "And", trailing "Corp. I", and DCWP street-location suffixes ("On 8th Ave")
	assert.equal(tenantNamesMatch('Gourmet Deli & Pizza', 'Gourmet Deli And Pizza'), true);
	assert.equal(tenantNamesMatch('Gourmet Deli & Pizza', 'Gourmet Deli Pizza'), true);
	assert.equal(tenantNamesMatch('Gourmet Deli On 8th Ave', 'Gourmet Deli & Pizza'), true);
	assert.equal(tenantNamesMatch('Gourmet Deli On 8th Ave Corp. I', 'Gourmet Deli & Pizza'), true);
	assert.equal(tenantNamesMatch('COMPADRE FLOWER SHOP LLC', 'Compadre Flower Shop'), true);
	// Must NOT false-match distinct businesses
	assert.equal(tenantNamesMatch("Joe's Deli On 8th Ave", "Mike's Deli & Pizza"), false);
	assert.equal(tenantNamesMatch('The Grill', 'The Pool'), false);

	assert.equal(cleanPlaceDisplayName('COMPADRE FLOWER SHOP LLC'), 'Compadre Flower Shop');
	assert.equal(cleanPlaceDisplayName('Gourmet Deli & Pizza'), 'Gourmet Deli & Pizza');
	assert.equal(cleanPlaceDisplayName('CVS'), 'CVS');

	assert.equal(isPlaceholderBusinessName('Re-leased storefront'), true);
	assert.equal(isPlaceholderBusinessName('Compadre Flower Shop'), false);

	// Generic NYC storefront names must not trigger cross-borough relocation false positives
	assert.equal(isGenericStorefrontName('Gourmet Deli Pizza'), true);
	assert.equal(isGenericStorefrontName('Deli And Grocery'), true);
	assert.equal(isGenericStorefrontName('100 Eight Avenue Deli Grocer'), true);
	assert.equal(isGenericStorefrontName('Mermaid Oyster Bar'), false);
	assert.equal(isGenericStorefrontName('JG Melon'), false);
	assert.equal(isGenericStorefrontName('Compadre Flower Shop'), false);

	const tenants = [
		{
			name: 'Gourmet Deli On 8th Ave',
			category: 'Electronic Cigarette Dealer',
			source: 'DCWP',
			status: 'active',
			firstDate: '2018-10-03',
			lastDate: '2028-11-30',
			inspections: 0,
			address: '100 8th Ave'
		},
		{
			name: 'Gourmet Deli Pizza',
			category: 'Restaurant',
			source: 'OATH',
			status: 'former',
			firstDate: '2024-05-09',
			lastDate: '2024-05-09',
			inspections: 0
		},
		{
			name: 'Gourmet Deli On 8th Ave Corp. I',
			category: 'Stoop Line Stand',
			source: 'DCWP',
			status: 'former',
			firstDate: '2012-03-21',
			lastDate: '2024-03-31',
			inspections: 0,
			address: '100 8th Ave'
		},
		{
			name: 'Gourmet Deli And Pizza',
			category: 'Restaurant',
			source: 'OATH',
			status: 'former',
			firstDate: '2023-05-25',
			lastDate: '2023-05-25',
			inspections: 0
		}
	];

	const livePlaces = [
		{
			name: 'Gourmet Deli & Pizza',
			formattedAddress: '100 8th Ave, New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: 4.2,
			reviewCount: 81,
			primaryType: 'Deli',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=10482308938043063099'
		},
		{
			name: 'COMPADRE FLOWER SHOP LLC',
			formattedAddress: '262 W 15th St, New York, NY 10011, USA',
			businessStatus: 'OPERATIONAL',
			rating: null,
			reviewCount: null,
			primaryType: 'Florist',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=3085705500429815659'
		}
	];

	const { active, former } = partitionBuildingTenants({
		tenants,
		livePlaces,
		isGroundFloorPlace: isRealGroundFloorPlace,
		latestDofOccupied: 1,
		latestDofVacant: 0
	});

	assert.deepEqual(
		active.map((t) => t.name),
		['Gourmet Deli & Pizza', 'Compadre Flower Shop'],
		'must collapse DCWP + Google Places into one Gourmet Deli & Pizza and retain 0-review Florist'
	);
	assert.equal(active[0].category, 'Deli');
	assert.equal(active[0].firstDate, '2012-03-21', 'inherits earliest DCWP license start date');
	assert.equal(active[0].rating, 4.2);
	assert.equal(active[1].address, '262 W 15th St');
	assert.equal(former.length, 0, 'must not list active deli variants as former tenants');

	const eras = buildTenantEras(
		{
			bbl: '1007640071',
			borough: 'Manhattan',
			block: '764',
			lot: '71',
			address: '100 8 Avenue',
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
			dofHistory: [{ year: 2025, total: 1, vacant: 0, occupied: 1, units: [] }],
			droppedSignal: null,
			consecutiveVacantYears: 0,
			oathCases: [],
			complaints311: [],
			permits: []
		},
		livePlaces,
		{
			bbl: '1007640071',
			status: 'reopened',
			businessName: 'Re-leased storefront',
			source: 'live_web',
			verifiedAt: '2026-12-22T23:35:11.753Z',
			dofYear: 2025
		},
		[2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]
	);

	assert.deepEqual(
		eras.map((e) => e.name),
		['Gourmet Deli & Pizza', 'Compadre Flower Shop'],
		'era strip must drop placeholder "Re-leased storefront" and deduplicate all Gourmet Deli variants'
	);
	assert.equal(eras[0].rangeLabel, '2012–present');
});
