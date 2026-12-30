import test from 'node:test';
import assert from 'node:assert/strict';
import {
	computeHeroCandidateScore,
	isLikelyOwnerPhotoAuthor,
	pickWholeBuildingRetailAnchor,
	rankPlacePhotoCandidates,
	resolveSideBySideHeroSelection,
	selectBestHeroCandidate
} from '../src/lib/heroPhotoPicker.ts';

test('isLikelyOwnerPhotoAuthor matches business owner uploads against place display names', () => {
	assert.equal(
		isLikelyOwnerPhotoAuthor('Peppercorn Station 青花椒 纽约', 'Peppercorn Station 青花椒 纽约'),
		true
	);
	assert.equal(isLikelyOwnerPhotoAuthor('Peppercorn Station', 'Peppercorn Station NYC'), true);
	assert.equal(isLikelyOwnerPhotoAuthor('Foodie Elite', 'Peppercorn Station'), false);
	assert.equal(isLikelyOwnerPhotoAuthor('Jenna Murray', 'Burger Mania'), false);
});

test('rankPlacePhotoCandidates keeps all 10 candidates and prioritizes landscape owner exteriors first', () => {
	const ranked = rankPlacePhotoCandidates(
		[
			{
				name: 'places/abc/photos/food_portrait_1',
				widthPx: 2188,
				heightPx: 2916,
				authorAttributions: [{ displayName: 'Foodie Elite' }]
			},
			{
				name: 'places/abc/photos/food_square_2',
				widthPx: 3000,
				heightPx: 3000,
				authorAttributions: [{ displayName: 'Rita L' }]
			},
			{
				name: 'places/abc/photos/customer_landscape_3',
				widthPx: 4800,
				heightPx: 3600,
				authorAttributions: [{ displayName: 'jenn' }]
			},
			{
				name: 'places/abc/photos/owner_storefront_4',
				widthPx: 1851,
				heightPx: 1280,
				authorAttributions: [{ displayName: 'Peppercorn Station 青花椒 纽约' }]
			}
		],
		'Peppercorn Station 青花椒 纽约'
	);

	assert.equal(ranked.length, 4);
	assert.equal(ranked[0].name, 'places/abc/photos/owner_storefront_4');
	assert.equal(ranked[0].isOwnerUpload, true);
	assert.equal(ranked[1].name, 'places/abc/photos/customer_landscape_3');
	assert.equal(ranked[3].name, 'places/abc/photos/food_portrait_1');
});

test('selectBestHeroCandidate promotes verified exterior Place photo for focused restaurant when Street View has parked SUV', () => {
	const svDoorway = {
		id: 'sv:doorway:CCR3v4dvdUDb9R5_tcsswg',
		kind: 'streetview_doorway',
		viewType: 'storefront_exterior',
		viewTypeConfidence: 0.9,
		unobstructed: 0.58,
		matchesTarget: 0.85,
		qualityScore: 3.1,
		compositeScore: computeHeroCandidateScore({
			kind: 'streetview_doorway',
			viewType: 'storefront_exterior',
			viewTypeConfidence: 0.9,
			unobstructed: 0.58,
			matchesTarget: 0.85,
			qualityScore: 3.1,
			hasFocusedTenant: true
		}),
		streetView: {
			provider: 'google',
			panoId: 'CCR3v4dvdUDb9R5_tcsswg',
			heading: 216.6,
			pitch: 3,
			cameraLat: 40.75276,
			cameraLng: -73.98508,
			date: '2026-04',
			label: '66 W 39th St',
			isDoorwayTargeted: true
		}
	};

	const placeStorefront = {
		id: 'place:0:storefront',
		kind: 'place_photo',
		viewType: 'storefront_exterior',
		viewTypeConfidence: 0.98,
		unobstructed: 0.96,
		matchesTarget: 0.97,
		qualityScore: 4.9,
		isOwnerUpload: true,
		placePhotoName: 'places/ChIJ5/photos/storefront_exterior_0',
		compositeScore: computeHeroCandidateScore({
			kind: 'place_photo',
			viewType: 'storefront_exterior',
			viewTypeConfidence: 0.98,
			unobstructed: 0.96,
			matchesTarget: 0.97,
			qualityScore: 4.9,
			hasFocusedTenant: true,
			isOwnerUpload: true
		})
	};

	const placeFood = {
		id: 'place:1:food',
		kind: 'place_photo',
		viewType: 'food_or_unusable',
		viewTypeConfidence: 0.99,
		unobstructed: 0.05,
		matchesTarget: 0.1,
		qualityScore: 1.0,
		placePhotoName: 'places/ChIJ5/photos/noodles_1',
		compositeScore: computeHeroCandidateScore({
			kind: 'place_photo',
			viewType: 'food_or_unusable',
			viewTypeConfidence: 0.99,
			unobstructed: 0.05,
			matchesTarget: 0.1,
			qualityScore: 1.0,
			hasFocusedTenant: true
		})
	};

	const res = selectBestHeroCandidate({
		bbl: '1008400004',
		candidates: [svDoorway, placeStorefront, placeFood],
		hasFocusedTenant: true,
		hasDifferentDoorwayAddress: true
	});

	assert.equal(res.recommendedMode, 'live');
	assert.equal(res.bestPlacePhotoName, 'places/ChIJ5/photos/storefront_exterior_0');
	assert.equal(res.bestPlacePhotoIsExterior, true);
	assert.equal(res.bestPlacePhotoKind, 'exterior');
	assert.equal(res.bestStreetView?.panoId, 'CCR3v4dvdUDb9R5_tcsswg');
});

test('selectBestHeroCandidate NEVER promotes food close-ups even when Street View is blocked', () => {
	const svBlocked = {
		id: 'sv:primary:SHED_79',
		kind: 'streetview_primary',
		viewType: 'blocked_or_unusable',
		viewTypeConfidence: 0.96,
		unobstructed: 0.05,
		matchesTarget: 0.2,
		qualityScore: 1.2,
		compositeScore: computeHeroCandidateScore({
			kind: 'streetview_primary',
			viewType: 'blocked_or_unusable',
			viewTypeConfidence: 0.96,
			unobstructed: 0.05,
			matchesTarget: 0.2,
			qualityScore: 1.2,
			hasFocusedTenant: true
		}),
		streetView: {
			provider: 'google',
			panoId: 'SHED_79',
			heading: 340,
			pitch: 5,
			date: '2024-09',
			label: 'Primary view'
		}
	};

	const foodOnly = {
		id: 'place:0:food',
		kind: 'place_photo',
		viewType: 'food_or_unusable',
		viewTypeConfidence: 0.99,
		unobstructed: 0.02,
		matchesTarget: 0.1,
		qualityScore: 1.1,
		placePhotoName: 'places/ChIJ5/photos/pasta_closeup',
		compositeScore: computeHeroCandidateScore({
			kind: 'place_photo',
			viewType: 'food_or_unusable',
			viewTypeConfidence: 0.99,
			unobstructed: 0.02,
			matchesTarget: 0.1,
			qualityScore: 1.1,
			hasFocusedTenant: true
		})
	};

	const res = selectBestHeroCandidate({
		bbl: '1005260028',
		candidates: [svBlocked, foodOnly],
		hasFocusedTenant: true,
		hasDifferentDoorwayAddress: false
	});

	assert.equal(res.recommendedMode, 'street');
	assert.equal(res.bestPlacePhotoIsExterior, false);
	assert.equal(res.bestPlacePhotoKind, 'other');
	assert.equal(res.bestStreetView?.panoId, 'SHED_79');
});

test('Somssi (79 MacDougal St): promotes doorway entrance over scaffolding dumpster AND refuses to drift onto low-scoring neighbor alternate', () => {
	const svPrimaryShed = {
		id: 'sv:primary:eAgyOIFtt_bNbUH5NbyvjA',
		kind: 'streetview_primary',
		viewType: 'blocked_or_unusable',
		viewTypeConfidence: 0.97,
		unobstructed: 0.04,
		matchesTarget: 0.2,
		qualityScore: 1.1,
		compositeScore: computeHeroCandidateScore({
			kind: 'streetview_primary',
			viewType: 'blocked_or_unusable',
			viewTypeConfidence: 0.97,
			unobstructed: 0.04,
			matchesTarget: 0.2,
			qualityScore: 1.1,
			hasFocusedTenant: true
		}),
		streetView: {
			provider: 'google',
			panoId: 'eAgyOIFtt_bNbUH5NbyvjA',
			heading: 340.4,
			pitch: 5,
			date: '2024-09',
			label: 'Primary view'
		}
	};

	// Weak/ambiguous alternate (score 30.5, low unobstructed) must NOT replace 79 MacDougal primary
	const svWeakAlt = {
		id: 'sv:alt:NEIGHBOR_WEAK',
		kind: 'streetview_alt',
		viewType: 'building_exterior',
		viewTypeConfidence: 0.7,
		unobstructed: 0.35,
		matchesTarget: 0.1,
		qualityScore: 2.0,
		compositeScore: 30.5,
		streetView: {
			provider: 'google',
			panoId: 'NEIGHBOR_WEAK',
			heading: 343.8,
			pitch: 5,
			date: '2024-09',
			label: 'East side (alt)'
		}
	};

	// Somssi's real olive-green doorway shot (partially under sidewalk shed)
	const somssiDoorway = {
		id: 'place:0:somssi_doorway',
		kind: 'place_photo',
		viewType: 'storefront_doorway',
		viewTypeConfidence: 0.93,
		unobstructed: 0.38,
		matchesTarget: 0.85,
		qualityScore: 3.1,
		placePhotoName: 'places/ChIJA952/photos/somssi_green_doorway',
		compositeScore: computeHeroCandidateScore({
			kind: 'place_photo',
			viewType: 'storefront_doorway',
			viewTypeConfidence: 0.93,
			unobstructed: 0.38,
			matchesTarget: 0.85,
			qualityScore: 3.1,
			hasFocusedTenant: true
		})
	};

	const res = selectBestHeroCandidate({
		bbl: '1005260028',
		candidates: [svPrimaryShed, svWeakAlt, somssiDoorway],
		hasFocusedTenant: true,
		hasDifferentDoorwayAddress: false
	});

	assert.equal(res.recommendedMode, 'live');
	assert.equal(res.bestPlacePhotoName, 'places/ChIJA952/photos/somssi_green_doorway');
	assert.equal(res.bestPlacePhotoKind, 'doorway');
	assert.equal(res.bestPlacePhotoIsExterior, true);
	// Must keep 79 MacDougal primary pano instead of weak neighbor alternate
	assert.equal(res.bestStreetView?.panoId, 'eAgyOIFtt_bNbUH5NbyvjA');
});

test('selectBestHeroCandidate promotes architectural dining interior ONLY on focused tenant when Street View is blocked and no exterior exists', () => {
	const svBlocked = {
		id: 'sv:primary:SHED',
		kind: 'streetview_primary',
		viewType: 'blocked_or_unusable',
		viewTypeConfidence: 0.96,
		unobstructed: 0.05,
		matchesTarget: 0.1,
		qualityScore: 1.1,
		compositeScore: 8,
		streetView: { provider: 'google', panoId: 'SHED', heading: 90, pitch: 3, date: '2024-09', label: 'Primary view' }
	};
	const interiorPhoto = {
		id: 'place:0:interior',
		kind: 'place_photo',
		viewType: 'dining_interior',
		viewTypeConfidence: 0.96,
		unobstructed: 0.1,
		matchesTarget: 0.85,
		qualityScore: 4.4,
		placePhotoName: 'places/ChIJ/photos/dining_room',
		compositeScore: computeHeroCandidateScore({
			kind: 'place_photo',
			viewType: 'dining_interior',
			viewTypeConfidence: 0.96,
			unobstructed: 0.1,
			matchesTarget: 0.85,
			qualityScore: 4.4,
			hasFocusedTenant: true
		})
	};

	const focusedRes = selectBestHeroCandidate({
		bbl: '1005260028',
		candidates: [svBlocked, interiorPhoto],
		hasFocusedTenant: true,
		hasDifferentDoorwayAddress: false
	});
	assert.equal(focusedRes.recommendedMode, 'live');
	assert.equal(focusedRes.bestPlacePhotoKind, 'interior');

	// Whole-building view (no focused tenant) must NEVER promote a restaurant dining room
	const buildingRes = selectBestHeroCandidate({
		bbl: '1005260028',
		candidates: [svBlocked, interiorPhoto],
		hasFocusedTenant: false,
		hasDifferentDoorwayAddress: false
	});
	assert.equal(buildingRes.recommendedMode, 'street');
});

test('selectBestHeroCandidate auto-heals primary Street View blocked by an MTA bus with clear alternate angle', () => {
	const svBlockedByBus = {
		id: 'sv:primary:BUS_BLOCKED',
		kind: 'streetview_primary',
		viewType: 'blocked_or_unusable',
		viewTypeConfidence: 0.97,
		unobstructed: 0.08,
		matchesTarget: null,
		qualityScore: 1.2,
		compositeScore: computeHeroCandidateScore({
			kind: 'streetview_primary',
			viewType: 'blocked_or_unusable',
			viewTypeConfidence: 0.97,
			unobstructed: 0.08,
			matchesTarget: null,
			qualityScore: 1.2,
			hasFocusedTenant: false
		}),
		streetView: {
			provider: 'google',
			panoId: 'BUS_BLOCKED',
			heading: 110,
			pitch: 3,
			date: '2026-04',
			label: 'Primary view'
		}
	};

	const svClearAlt = {
		id: 'sv:alt:CLEAR_ALT_9M',
		kind: 'streetview_alt',
		viewType: 'storefront_exterior',
		viewTypeConfidence: 0.95,
		unobstructed: 0.91,
		matchesTarget: null,
		qualityScore: 4.5,
		compositeScore: computeHeroCandidateScore({
			kind: 'streetview_alt',
			viewType: 'storefront_exterior',
			viewTypeConfidence: 0.95,
			unobstructed: 0.91,
			matchesTarget: null,
			qualityScore: 4.5,
			hasFocusedTenant: false
		}),
		streetView: {
			provider: 'google',
			panoId: 'CLEAR_ALT_9M',
			heading: 95,
			pitch: 3,
			date: '2026-04',
			label: 'West side (alt)'
		}
	};

	const res = selectBestHeroCandidate({
		bbl: '1008400004',
		candidates: [svBlockedByBus, svClearAlt],
		hasFocusedTenant: false,
		hasDifferentDoorwayAddress: false
	});

	assert.equal(res.recommendedMode, 'street');
	assert.equal(res.primaryStreetViewBlocked, true);
	assert.equal(res.bestStreetView?.panoId, 'CLEAR_ALT_9M');
});

test('resolveSideBySideHeroSelection promotes Dante wide bar interior when Street View is blocked and enforces strict editorial guardrails', () => {
	const cands = [
		{
			idx: 0,
			type: 'street',
			isPrimaryStreet: true,
			streetView: { provider: 'google', panoId: 'eAgyOIFtt_bNbUH5NbyvjA', heading: 340.4, pitch: 5, date: '2024-09', label: 'Primary view' }
		},
		{
			idx: 1,
			type: 'place',
			placePhotoName: 'places/ChIJUw68/photos/dante_wide_bar'
		},
		{
			idx: 2,
			type: 'place',
			placePhotoName: 'places/ChIJUw68/photos/negroni_closeup'
		}
	];

	// 1. Focused tenant Dante with blocked Street View -> promotes interior bar photo
	const danteRes = resolveSideBySideHeroSelection({
		bbl: '1005260028',
		candidates: cands,
		hasFocusedTenant: true,
		bestPlaceMeta: { name: 'Dante NYC', rating: 4.5, reviewCount: 2893, openNow: true, mapsUrl: 'https://maps.google.com/?cid=1' },
		modelChoice: {
			bestStreetViewIndex: 0,
			streetViewBlocked: true,
			bestPlacePhotoIndex: 1,
			bestPlacePhotoKind: 'interior',
			recommendedMode: 'live',
			reason: 'Street View is obstructed by scaffolding; candidate 1 shows Dante bar interior.'
		}
	});
	assert.equal(danteRes.recommendedMode, 'live');
	assert.equal(danteRes.bestPlacePhotoName, 'places/ChIJUw68/photos/dante_wide_bar');
	assert.equal(danteRes.bestPlacePhotoKind, 'interior');
	assert.equal(danteRes.bestPlaceMeta?.name, 'Dante NYC');

	// 2. Whole-building page (no focused tenant) -> guardrail MUST override model even if it tries to pick live interior!
	const buildingRes = resolveSideBySideHeroSelection({
		bbl: '1005260028',
		candidates: cands,
		hasFocusedTenant: false,
		modelChoice: {
			bestStreetViewIndex: 0,
			streetViewBlocked: true,
			bestPlacePhotoIndex: 1,
			bestPlacePhotoKind: 'interior',
			recommendedMode: 'live'
		}
	});
	assert.equal(buildingRes.recommendedMode, 'street');

	// 3. Model tries to promote food ("other") -> guardrail MUST force street mode!
	const foodRes = resolveSideBySideHeroSelection({
		bbl: '1005260028',
		candidates: cands,
		hasFocusedTenant: true,
		modelChoice: {
			bestStreetViewIndex: 0,
			streetViewBlocked: true,
			bestPlacePhotoIndex: 2,
			bestPlacePhotoKind: 'other',
			recommendedMode: 'live'
		}
	});
	assert.equal(foodRes.recommendedMode, 'street');
});

test('pickWholeBuildingRetailAnchor targets active secondary retail avenue on superblocks like Penn South (212 9th Ave)', () => {
	const pennSouth = {
		streetGroups: [
			{
				streetLabel: '9th Ave',
				isPrimaryStreet: true,
				bays: [
					{ fullAddress: '212 9th Ave', tenantName: null, hasListingHere: false, permitsCount: 0, tone: 'neutral' },
					{ fullAddress: '214 9th Ave', tenantName: null, hasListingHere: false, permitsCount: 0, tone: 'neutral' }
				]
			},
			{
				streetLabel: '8th Ave',
				isPrimaryStreet: false,
				bays: [
					{ fullAddress: '261 8th Ave', tenantName: 'Dallas BBQ', hasListingHere: false, permitsCount: 0, tone: 'open' },
					{ fullAddress: '265 8th Ave', tenantName: 'The Pho 2', hasListingHere: false, permitsCount: 0, tone: 'open' },
					{ fullAddress: '267 8th Ave', tenantName: "Dunkin'", hasListingHere: false, permitsCount: 0, tone: 'open' }
				]
			}
		]
	};

	const anchor = pickWholeBuildingRetailAnchor(pennSouth);
	assert.deepEqual(anchor, {
		address: '265 8th Ave',
		tenantName: 'The Pho 2',
		streetLabel: '8th Ave'
	});

	// Normal corner building where primary street already has active retail (75 Grand St) -> returns null
	const grandCorner = {
		streetGroups: [
			{
				streetLabel: 'Grand St',
				isPrimaryStreet: true,
				bays: [
					{ fullAddress: '75 Grand St', tenantName: 'Hästens', hasListingHere: false, permitsCount: 0, tone: 'open' }
				]
			},
			{
				streetLabel: 'Greene St',
				isPrimaryStreet: false,
				bays: [
					{ fullAddress: '31½ Greene St', tenantName: 'New Store', hasListingHere: false, permitsCount: 1, tone: 'buildout' }
				]
			}
		]
	};
	assert.equal(pickWholeBuildingRetailAnchor(grandCorner), null);

	// Primary street with an active storefront listing -> returns null
	const listedPrimary = {
		streetGroups: [
			{
				streetLabel: '9th Ave',
				isPrimaryStreet: true,
				bays: [
					{ fullAddress: '212 9th Ave', tenantName: null, hasListingHere: true, permitsCount: 0, tone: 'lease' }
				]
			},
			{
				streetLabel: '8th Ave',
				isPrimaryStreet: false,
				bays: [
					{ fullAddress: '261 8th Ave', tenantName: 'Dallas BBQ', hasListingHere: false, permitsCount: 0, tone: 'open' }
				]
			}
		]
	};
	assert.equal(pickWholeBuildingRetailAnchor(listedPrimary), null);
});
