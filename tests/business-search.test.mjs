import assert from 'node:assert/strict';
import test from 'node:test';

import {
	areDuplicateBusinessHits,
	dedupeBusinessHits,
	normBiz,
	scoreBusinessNameMatch,
	splitBizAliases
} from '../src/lib/businessSearch.ts';
import { normalizeFrontageAddress } from '../src/lib/buildingSpaces.ts';

test('Cucina Alba query rejects partial single-word Cucina false positives', () => {
	const qNorm = normBiz('Cucina Alba');
	const qTokens = qNorm.split(' ');

	assert.equal(scoreBusinessNameMatch(qNorm, qTokens, 'Cucina Alba'), 120);
	assert.equal(scoreBusinessNameMatch(qNorm, qTokens, 'Cucina Alba / Enzo / Accanto'), 112);

	// Previously leaked from live DOHMH search via loose raw Dice >= 0.55
	assert.equal(scoreBusinessNameMatch(qNorm, qTokens, 'Alessa Cucina & Bar'), 0);
	assert.equal(scoreBusinessNameMatch(qNorm, qTokens, 'Royal Cucina'), 0);
	assert.equal(scoreBusinessNameMatch(qNorm, qTokens, 'Cucina Bene Pizzeria'), 0);
});

test('slash-delimited multi-venue DBAs match each constituent concept', () => {
	assert.deepEqual(splitBizAliases('Cucina Alba / Enzo / Accanto'), [
		'cucina alba',
		'enzo',
		'accanto'
	]);

	assert.equal(scoreBusinessNameMatch('accanto', ['accanto'], 'Cucina Alba / Enzo / Accanto'), 112);
	assert.equal(scoreBusinessNameMatch('enzo', ['enzo'], 'Cucina Alba / Enzo / Accanto'), 112);
});

test('typo tolerance and Google Places neighborhood suffix queries remain supported', () => {
	assert.ok(scoreBusinessNameMatch('billmarks west', ['billmarks', 'west'], "Billymark's West") >= 65);
	assert.ok(scoreBusinessNameMatch('cucina alva', ['cucina', 'alva'], 'Cucina Alba') >= 65);
	assert.equal(
		scoreBusinessNameMatch('cucina alba chelsea', ['cucina', 'alba', 'chelsea'], 'Cucina Alba', {
			allowQueryContainsCandidate: true
		}),
		88
	);
	// Do not allow short unrelated trailing word to match
	assert.equal(
		scoreBusinessNameMatch('cucina alba', ['cucina', 'alba'], 'Alba', {
			allowQueryContainsCandidate: true
		}),
		0
	);
});

test('dedupeBusinessHits collapses Cucina Alba (Google Places 511 W 18th St) and Cucina Alba / Enzo / Accanto (DOHMH 515 W 18th St)', () => {
	const googleHit = {
		name: 'Cucina Alba',
		address: '511 W 18th St',
		category: 'Italian Restaurant',
		status: 'active',
		source: 'Google Maps',
		bbl: '1006907503',
		cid: 'c-102',
		sid: 'seg-92890',
		href: '/building/1006907503/511-w-18th-st?tenant=Cucina+Alba',
		lat: 40.745136,
		lng: -74.00705,
		score: 116
	};

	const dohmhHit = {
		name: 'Cucina Alba / Enzo / Accanto',
		address: '515 West 18 Street',
		category: 'Italian',
		status: 'active',
		source: 'DOHMH',
		bbl: '1006900029',
		cid: 'c-102',
		sid: 'seg-92890',
		href: '/building/1006900029/515-west-18-street?tenant=Cucina+Alba',
		lat: 40.744973,
		lng: -74.007156,
		score: 112
	};

	assert.equal(areDuplicateBusinessHits(googleHit, dohmhHit), true);

	const deduped = dedupeBusinessHits([googleHit, dohmhHit], 5);
	assert.equal(deduped.length, 1);
	assert.equal(deduped[0].name, 'Cucina Alba');
	assert.equal(deduped[0].bbl, '1006907503');
});

test('dedupeBusinessHits keeps distinct businesses in the same building and separate distant locations', () => {
	const cucinaAlba = {
		name: 'Cucina Alba',
		address: '511 W 18th St',
		category: 'Italian Restaurant',
		status: 'active',
		source: 'Google Maps',
		bbl: '1006907503',
		cid: 'c-102',
		sid: 'seg-92890',
		href: '/building/1006907503/511-w-18th-st',
		lat: 40.745136,
		lng: -74.00705,
		score: 116
	};
	const laCabra = {
		name: 'La Cabra',
		address: '515 West 18 Street',
		category: 'Bakery',
		status: 'active',
		source: 'DOHMH',
		bbl: '1006907503',
		cid: 'c-102',
		sid: 'seg-92890',
		href: '/building/1006907503/515-west-18-street',
		lat: 40.744973,
		lng: -74.007156,
		score: 100
	};
	const picSpring = {
		name: 'Piccola Cucina Osteria',
		address: '196 Spring St',
		category: 'Italian',
		status: 'active',
		source: 'DOHMH',
		bbl: '1004890018',
		cid: 'c-142',
		sid: 'seg-25761',
		href: '/building/1004890018/196-spring-st',
		lat: 40.72498,
		lng: -74.0031,
		score: 105
	};
	const picPrince = {
		name: 'Piccola Cucina',
		address: '184 Prince St',
		category: 'Italian',
		status: 'active',
		source: 'DOHMH',
		bbl: '1004890028',
		cid: 'c-178',
		sid: 'seg-99999',
		href: '/building/1004890028/184-prince-st',
		lat: 40.7266,
		lng: -74.0011,
		score: 100
	};

	assert.equal(areDuplicateBusinessHits(cucinaAlba, laCabra), false);
	assert.equal(areDuplicateBusinessHits(picSpring, picPrince), false);
	assert.equal(dedupeBusinessHits([cucinaAlba, laCabra], 5).length, 2);
	assert.equal(dedupeBusinessHits([picSpring, picPrince], 5).length, 2);
});

test('dedupeBusinessHits inherits missing href/bbl from collapsed duplicate', () => {
	const missingHref = {
		name: 'Cucina Alba',
		address: '511 W 18th St',
		category: 'Italian Restaurant',
		status: 'active',
		source: 'Google Maps',
		bbl: '',
		cid: '',
		sid: '',
		href: '',
		lat: 40.745136,
		lng: -74.00705,
		score: 116
	};
	const withHref = {
		name: 'Cucina Alba / Enzo / Accanto',
		address: '515 West 18 Street',
		category: 'Italian',
		status: 'active',
		source: 'DOHMH',
		bbl: '1006907503',
		cid: 'c-102',
		sid: 'seg-92890',
		href: '/building/1006907503/515-west-18-street',
		lat: 40.744973,
		lng: -74.007156,
		score: 112
	};

	const deduped = dedupeBusinessHits([missingHref, withHref], 5);
	assert.equal(deduped.length, 1);
	assert.equal(deduped[0].bbl, '1006907503');
	assert.equal(deduped[0].href, '/building/1006907503/515-west-18-street');
});

test('condo frontage canonicalization aligns PLUTO 515 WEST 18TH STREET with DOHMH 515 WEST   18 STREET', () => {
	const pluto = normalizeFrontageAddress('515 WEST 18TH STREET');
	const dohmh = normalizeFrontageAddress('515 WEST   18 STREET');
	const neighbor = normalizeFrontageAddress('520 WEST 19 STREET');

	assert.ok(pluto && dohmh && neighbor);
	assert.equal(pluto.compactKey, dohmh.compactKey);
	assert.notEqual(pluto.compactKey, neighbor.compactKey);
});

import {
	looksLikePureStreetAddress,
	looksLikeQuestionQuery,
	pickDistinctiveSocrataTokens
} from '../src/lib/businessSearch.ts';
import { isOffTopicSearchQuery } from '../src/lib/searchGuard.ts';
import { partitionBuildingTenants, tenantNamesMatch } from '../src/lib/tenantStatus.js';
import {
	extractAddressFloorHint,
	extractBuildingFrontages,
	matchAddressToFrontage,
	resolveFocusedFrontage
} from '../src/lib/buildingSpaces.ts';
import { addressMatchesBuildingFrontages } from '../src/lib/historicalTenants.ts';
import { adjustLotForCurrentTruth } from '../src/lib/currentVacancy.ts';
import { resolveSideBySideHeroSelection } from '../src/lib/heroPhotoPicker.ts';
import { loadCondoUnitMap } from '../scripts/lib/condo-map.mjs';

test('looksLikeQuestionQuery and isOffTopicSearchQuery allow Queens addresses, ranges, Whole Foods, and Howard St', () => {
	for (const q of [
		'82-15 Roosevelt Ave',
		'31-10 Steinway St',
		'52-54 Gansevoort St',
		'79-81 MacDougal St',
		'82-15',
		'Whole Foods',
		'Wholesome Market',
		'Howard St',
		'Howard Beach'
	]) {
		assert.equal(looksLikeQuestionQuery(q), false, `"${q}" must not be treated as a question`);
		assert.equal(isOffTopicSearchQuery(q), false, `"${q}" must not be treated as off-topic`);
	}
	assert.equal(looksLikeQuestionQuery('2 + 2'), true);
	assert.equal(looksLikeQuestionQuery('10 - 3'), true);
	assert.equal(looksLikeQuestionQuery('What is the emptiest street in SoHo?'), true);
	assert.equal(isOffTopicSearchQuery('2 + 2'), true);
	assert.equal(isOffTopicSearchQuery('10 - 3'), true);
});

test('looksLikePureStreetAddress separates real street addresses from numeric-starting NYC venues', () => {
	assert.equal(looksLikePureStreetAddress('515 W 18th St'), true);
	assert.equal(looksLikePureStreetAddress('82-15 Roosevelt Ave'), true);
	assert.equal(looksLikePureStreetAddress('52-54 Gansevoort St'), true);

	for (const venue of [
		'7th Street Burger',
		'2nd Ave Deli',
		'4 Charles Prime Rib',
		'5 Napkin Burger',
		'63 Clinton',
		'12 Chairs Cafe',
		'2 Bros Pizza',
		'230 Fifth',
		'886'
	]) {
		assert.equal(looksLikePureStreetAddress(venue), false, `"${venue}" must run business search`);
	}
});

test('pickDistinctiveSocrataTokens avoids generic food words saturating Socrata queries', () => {
	assert.deepEqual(pickDistinctiveSocrataTokens("Peter Luger Steakhouse"), ['PETER', 'LUGER']);
	assert.ok(pickDistinctiveSocrataTokens("Joe's Pizza").includes('JOE'));
	assert.ok(pickDistinctiveSocrataTokens("Katz's Delicatessen").includes('KATZ'));
	assert.ok(pickDistinctiveSocrataTokens('Sey Coffee').includes('SEY'));
});

test('dedupeBusinessHits lets explicit Google CLOSED_PERMANENTLY override stale DOHMH active', () => {
	const dohmhActive = {
		name: 'Old Bistro',
		address: '100 Main St',
		category: 'French',
		status: 'active',
		source: 'DOHMH',
		bbl: '1005000001',
		cid: 'c-1',
		sid: 'seg-1',
		href: '/building/1005000001/100-main-st',
		lat: 40.73,
		lng: -74.0,
		score: 118
	};
	const googleClosed = {
		...dohmhActive,
		status: 'former',
		source: 'Closed · Google Maps',
		score: 116
	};
	const deduped = dedupeBusinessHits([dohmhActive, googleClosed], 5);
	assert.equal(deduped.length, 1);
	assert.equal(deduped[0].status, 'former');
});

test('tenantNamesMatch prevents 4-char substring collisions while preserving genuine venue variants', () => {
	assert.equal(tenantNamesMatch('Dame', 'Madame Vo'), false);
	assert.equal(tenantNamesMatch('Rose', "Rosemary's"), false);
	assert.equal(tenantNamesMatch('Polo', 'The Polo Bar'), false);
	assert.equal(tenantNamesMatch('Taco', 'Tacombi'), false);
	assert.equal(tenantNamesMatch('Nami', 'Nami Nori'), false);
	assert.equal(tenantNamesMatch('Cafe', 'Cafe Dante'), false);
	assert.equal(tenantNamesMatch('Cucina Alba / Enzo / Accanto', 'Cucina Alba'), true);
	assert.equal(tenantNamesMatch('Cucina Alba / Enzo / Accanto', 'Enzo'), false);
	assert.equal(tenantNamesMatch('Cucina Alba / Enzo / Accanto', 'Accanto'), false);

	assert.equal(tenantNamesMatch('Dante', 'Cafe Dante'), true);
	assert.equal(tenantNamesMatch('Pastis', 'Pastis Restaurant'), true);
	assert.equal(tenantNamesMatch('Gourmet Deli On 8th Ave. Corp.', 'Gourmet Deli & Pizza'), true);
});

test('partitionBuildingTenants demotes stale SLA_ACTIVE/DCWP when Google Places confirms CLOSED_PERMANENTLY and dedupes recent', () => {
	const res = partitionBuildingTenants({
		tenants: [
			{ name: 'Shuttered Bar', category: 'Bar', source: 'SLA_ACTIVE', status: 'active', lastDate: '2025-06-01' },
			{ name: 'Open Spot', category: 'Italian', source: 'DOHMH', status: 'active', lastDate: '2026-09-01' },
			{ name: 'Open Spot', category: 'OATH', source: 'OATH', status: 'recent', lastDate: '2025-11-01' }
		],
		livePlaces: [
			{
				name: 'Shuttered Bar',
				formattedAddress: '100 Main St, New York, NY',
				businessStatus: 'CLOSED_PERMANENTLY',
				isGroundFloorRetail: true
			}
		]
	});
	assert.deepEqual(res.active.map((t) => t.name), ['Open Spot']);
	assert.equal(res.recent.length, 0);
	assert.ok(res.former.some((t) => t.name === 'Shuttered Bar'));
});

test('floors 10-19 detection, odd/even range parity, Queens ?space= slug, and Saint street matching', () => {
	assert.equal(extractAddressFloorHint('515 W 18th St, Suite 1400'), 'upper');
	assert.equal(extractAddressFloorHint('100 Broadway Floor 12'), 'upper');
	assert.equal(extractAddressFloorHint('200 5th Ave #1102'), 'upper');
	assert.equal(extractAddressFloorHint('515 W 18th St Ground Floor'), 'ground');

	const frontages = extractBuildingFrontages({
		primaryAddress: '52-58 Gansevoort St',
		dofHistory: []
	});
	assert.ok(matchAddressToFrontage('54 Gansevoort St', frontages), 'even 54 fits even 52-58');
	assert.equal(matchAddressToFrontage('53 Gansevoort St', frontages), null, 'odd 53 across street must not match even 52-58');

	const queensFrontages = extractBuildingFrontages({
		primaryAddress: '40-01 82nd St',
		dofHistory: [
			{
				year: 2025,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '40-01 82nd St', vacant: false, activity: 'Retail', construction: false, leaseExpiry: null },
					{ address: '82-15 Roosevelt Ave', vacant: false, activity: 'Food', construction: false, leaseExpiry: null }
				]
			}
		]
	});
	const qFocused = resolveFocusedFrontage(queensFrontages, '82-15-roosevelt-ave');
	assert.ok(qFocused);
	assert.equal(qFocused.display, '82-15 Roosevelt Ave');

	assert.equal(addressMatchesBuildingFrontages('12 ST MARKS PL', ['12 Saint Marks Place']), true);
	assert.equal(addressMatchesBuildingFrontages('515 W 18TH ST (CORNER) 1ST FLR', ['515 West 18th Street']), true);
	assert.equal(addressMatchesBuildingFrontages('100 AVE OF AMERICAS', ['100 6th Avenue']), true);
});

test('adjustLotForCurrentTruth clears post-DOF eviction when live reconciliation confirms reopened', () => {
	const lot = {
		bbl: '1007670043',
		address: '100 8th Ave',
		vacantCount: 0,
		occupiedCount: 1,
		kind: 'occupied',
		storefronts: [{ bbl: '1007670043', address: '100 8th Ave', vacant: false }]
	};
	const adj = adjustLotForCurrentTruth(lot, {
		closingsByBbl: {
			'1007670043': {
				label: 'Commercial eviction · 262 W 15th St',
				detail: 'Marshal lockout',
				kind: 'evicted',
				sources: ['MARSHAL'],
				date: '2026-01-15',
				raw: []
			}
		},
		liveByBbl: {
			'1007670043': {
				status: 'reopened',
				businessName: 'Compadre Flower Shop',
				verifiedAt: '2026-05-01T00:00:00Z',
				source: 'google_places'
			}
		}
	});
	assert.equal(adj.closingSignal, null);
	assert.equal(adj.lot.vacantCount, 0);
	assert.equal(adj.lot.occupiedCount, 1);
});

test('resolveSideBySideHeroSelection respects explicit bestPlacePhotoIndex: null without falling back to placeCands[0]', () => {
	const res = resolveSideBySideHeroSelection({
		bbl: '1006907503',
		candidates: [
			{
				idx: 0,
				type: 'street',
				isPrimaryStreet: true,
				streetView: {
					provider: 'google',
					panoId: 'abc123',
					heading: 90,
					pitch: 0,
					cameraLat: 40.745,
					cameraLng: -74.007,
					date: '2026-08',
					label: 'Primary view'
				}
			},
			{ idx: 1, type: 'place', placePhotoName: 'places/xyz/photos/offtarget' }
		],
		hasFocusedTenant: true,
		modelChoice: {
			bestStreetViewIndex: 0,
			streetViewBlocked: false,
			bestPlacePhotoIndex: null,
			bestPlacePhotoKind: 'other',
			recommendedMode: 'street'
		}
	});
	assert.equal(res.recommendedMode, 'street');
	assert.equal(res.bestPlacePhotoName, null);
});

test('loadCondoUnitMap bridges condo unit BBLs and parent condo billing BBLs bidirectionally', () => {
	const cm = loadCondoUnitMap('static/data');
	assert.equal(cm.unitToBilling.get('1006901001'), '1006907501');
	const resolved = cm.resolveTargetBbls('1006907501', (b) => b === '1006901001');
	assert.deepEqual(resolved, ['1006901001']);
});
