import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	buildBuildingSpaceLedger,
	findSpaceForTenant,
	normalizeFrontageAddress,
	resolveFocusedTenantScope
} from '../src/lib/buildingSpaces.ts';
import { extractTenantOpeningYear } from '../src/lib/buildingTimeline.ts';
import {
	computeBuildingRoomLineage,
	formatBuildingDeedSubtitle,
	formatBuildingUnitsTenureSub,
	formatHpdOfficersSummary,
	formatLineageStepTenure,
	isPlaceAddressOnLot,
	isSelfManagedByOwner,
	mergeWebFormerTenants,
	resolveHeroOwnerPrincipal,
	selectBriefPayloadTenants,
	selectBuildingCommercialLease,
	selectHeroFormerStorefronts,
	shouldShowHeroManagingAgent
} from '../src/lib/buildingViewModel.ts';
import { explainBldgClass, formatMonthYear } from '../src/lib/nycGlossary.ts';
import { detectFloweryCliches, sanitizeFactualProse, stripInlineWebCitations } from '../src/lib/proseSanitizer.ts';
import { partitionBuildingTenants } from '../src/lib/tenantStatus.js';

function loadFixture(name) {
	return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures', name), 'utf8'));
}

test('Fixture: Balthazar (1004830017) never shows fake 2020/6 yrs from rolling DOHMH window and anchors to 1997 when Field Note/Highlights confirm it', () => {
	const fx = loadFixture('balthazar-1004830017.json');
	const webFormer = [
		{ name: 'Tannery / Industrial Space', category: 'Wholesale', firstDate: '1980-01-01', lastDate: '1997-01-01', address: '80 Spring St', replacedBy: 'Balthazar' }
	];
	const merged = mergeWebFormerTenants({
		dossierTenants: fx.tenants,
		webFormerTenants: webFormer,
		focusedFrontageDisplay: '80 Spring St',
		focusedTenantDisplay: 'Balthazar'
	});
	const part = partitionBuildingTenants({ tenants: merged, livePlaces: [] });
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: fx.address,
		dofHistory: fx.dofHistory,
		activeTenants: part.active,
		recentTenants: part.recent,
		formerTenants: part.former
	});
	const focusedSpace = findSpaceForTenant(ledger, 'Balthazar');
	assert.ok(focusedSpace, 'Balthazar should resolve to its 80 Spring St space');
	const tenantScope = resolveFocusedTenantScope({
		focusedTenant: 'Balthazar',
		ledger,
		focusedSpace,
		latestDofTotal: fx.dofHistory[0]?.total ?? 0
	});

	// 1. BEFORE Field Note loads: rolling DOHMH/Open Restaurants 2020+ window MUST NOT produce "2020–" or "6 yrs"
	const preAiLineage = computeBuildingRoomLineage({
		isSpaceScopedView: true,
		isTenantScopedView: tenantScope.active,
		spaceLedger: ledger,
		focusedSpace,
		focusedTenantScope: tenantScope,
		activeTenantsList: part.active,
		formerTenantsList: part.former,
		sharedAddressTenants: [],
		storyBeats: null,
		fieldNoteSummary: null
	});
	assert.ok(preAiLineage);
	const preCur = preAiLineage.steps.find((s) => s.current);
	assert.equal(preCur.name, 'Balthazar');
	assert.equal(preCur.years, null, 'Truncated DOHMH 2020+ window must not render as a founding year');
	assert.equal(preCur.datePrecision, 'observed');
	assert.equal(formatLineageStepTenure(preCur, 2026), null, 'Observed rolling window must not fabricate a 6 yrs badge');
	assert.ok(
		!preAiLineage.steps.some((s) => s.name === 'Balthazar-Baker'),
		'Active-tenant OATH spelling variant Balthazar-Baker must not appear as former predecessor'
	);

	// 2. AFTER Field Note & Highlights load: anchors accurately to 1997– (29 yrs in 2026)
	const postAiLineage = computeBuildingRoomLineage({
		isSpaceScopedView: true,
		isTenantScopedView: tenantScope.active,
		spaceLedger: ledger,
		focusedSpace,
		focusedTenantScope: tenantScope,
		activeTenantsList: part.active,
		formerTenantsList: part.former,
		sharedAddressTenants: [],
		storyBeats: [
			{ year: '1997-04-21', headline: 'Balthazar restaurant and bakery opens at 80 Spring Street', tone: 'positive' },
			{ year: '1903', headline: 'Eleven-story store and loft building completed by Arthur H. Bowditch', tone: 'neutral' }
		],
		fieldNoteSummary:
			'Balthazar operates as a busy French brasserie at 80 Spring Street. Opened by restaurateur Keith McNally in April 1997, the establishment serves breakfast through late supper.'
	});
	assert.ok(postAiLineage);
	const postCur = postAiLineage.steps.find((s) => s.current);
	assert.equal(postCur.years, '1997–');
	assert.equal(postCur.datePrecision, 'verified');
	assert.equal(formatLineageStepTenure(postCur, 2026), '29 yrs');
});

test('Fixture: 104 / 112 8th Ave (1007650001) keeps Lulu Cake Boutique in 14-item AI payload and scopes 112 8th Ave lineage cleanly to bakeries -> Lucs Pizzeria', () => {
	const fx = loadFixture('lucs-104-8th-ave-1007650001.json');
	assert.ok(fx.tenants.length >= 20, 'Real fixture should have many storefronts across the block');

	const doorKey = normalizeFrontageAddress('112 8th Ave')?.compactKey;
	const payloadTenants = selectBriefPayloadTenants({
		tenants: fx.tenants,
		focusedFrontageCompactKey: doorKey,
		focusedTenantName: "Luc's Pizzeria",
		limit: 14
	});
	assert.ok(
		payloadTenants.some((t) => t.name === "Luc's Pizzeria"),
		'Payload must keep focused Lucs Pizzeria'
	);
	assert.ok(
		payloadTenants.some((t) => /lulu cake boutique/i.test(t.name)),
		'Payload must keep OATH former bakery Lulu Cake Boutique at 112 8th Ave despite 14-item cap'
	);

	const merged = mergeWebFormerTenants({
		dossierTenants: fx.tenants,
		webFormerTenants: [
			{
				name: 'Empire Cake',
				category: 'Bakery',
				firstDate: '2013-01-01',
				lastDate: '2025-12-31',
				address: '112 8th Avenue',
				replacedBy: "Luc's Pizzeria"
			}
		],
		focusedFrontageDisplay: '112 8th Ave',
		focusedTenantDisplay: "Luc's Pizzeria"
	});
	const part = partitionBuildingTenants({ tenants: merged, livePlaces: [] });
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: fx.address,
		dofHistory: fx.dofHistory,
		activeTenants: part.active,
		recentTenants: part.recent,
		formerTenants: part.former
	});
	const focusedSpace = findSpaceForTenant(ledger, "Luc's Pizzeria");
	assert.ok(focusedSpace);
	assert.equal(focusedSpace.frontage.display, '112 8th Ave');

	const lineage = computeBuildingRoomLineage({
		isSpaceScopedView: true,
		isTenantScopedView: false,
		spaceLedger: ledger,
		focusedSpace,
		focusedTenantScope: null,
		activeTenantsList: part.active,
		formerTenantsList: part.former,
		sharedAddressTenants: []
	});
	assert.ok(lineage);
	const names = lineage.chronologicalSteps.map((s) => s.name);
	assert.deepEqual(names, ['Lulu Cake Boutique', 'Empire Cake', "Luc's Pizzeria"]);
	// Zero neighbor-doorway leakage
	for (const forbidden of ['Blue Ginger', 'Tutto Bene', 'Bocaphe', 'Pad Thai', 'Brine']) {
		assert.ok(!names.some((n) => n.includes(forbidden)), `Sibling doorway tenant "${forbidden}" leaked into 112 8th Ave`);
	}
	const curStep = lineage.steps.find((s) => s.current);
	assert.equal(curStep.years, 'New');
	assert.equal(formatLineageStepTenure(curStep, 2026), null, 'New awaiting-inspection stop should not duplicate "New New"');

	const heroFormer = selectHeroFormerStorefronts({
		isSpaceScopedView: true,
		focusedSpace,
		formerTenantsList: part.former
	});
	assert.ok(heroFormer.some((t) => /empire cake/i.test(t.name)));
	assert.ok(heroFormer.some((t) => /lulu cake/i.test(t.name)));
});

test('Fixture: 79 MacDougal St (1005260028) anchors historic Dante to 1915 and isolates Somssi lineage from Dante', () => {
	const fx = loadFixture('dante-somssi-1005260028.json');
	const part = partitionBuildingTenants({ tenants: fx.tenants, livePlaces: [] });
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: fx.address,
		dofHistory: fx.dofHistory,
		activeTenants: part.active,
		recentTenants: part.recent,
		formerTenants: part.former
	});
	const danteScope = resolveFocusedTenantScope({
		focusedTenant: 'Dante',
		ledger,
		focusedSpace: null,
		latestDofTotal: fx.dofHistory[0]?.total ?? 0
	});
	assert.equal(danteScope.active, true);
	assert.equal(
		extractTenantOpeningYear(
			'Dante',
			[{ year: '1915', headline: 'Caffe Dante founded at 79 MacDougal Street', tone: 'positive' }],
			'Dante has operated at 79 MacDougal Street since 1915.'
		),
		1915
	);
	// Building construction year must never be misread as tenant opening year
	assert.equal(
		extractTenantOpeningYear(
			'Somssi',
			[{ year: '1900', headline: '79 MacDougal Street constructed as a five-story tenement', tone: 'neutral' }],
			'The building was built in 1900 and previously housed Acru until 2026.'
		),
		null
	);
});

test('sanitizeFactualProse deterministically removes AGENTS.md Rule #2 clichés while preserving grammar', () => {
	const sample =
		'Balthazar operates as a bustling French brasserie nestled in SoHo. The iconic, beloved corner building boasts a vibrant terrace and charming woodwork, standing proudly with a rich history.';
	const clean = sanitizeFactualProse(sample);
	assert.deepEqual(detectFloweryCliches(clean), [], `Expected 0 clichés after sanitizing, got: ${clean}`);
	assert.ok(clean.includes('busy French brasserie'));
	assert.ok(clean.includes('located in SoHo'));
	assert.ok(clean.includes('has an active terrace'));
	assert.ok(!/\ba\s+active\b/i.test(clean), 'Should fix indefinite article a -> an before active');

	const dangling = 'This 21-story residential co-op complex built in 1963 by operates under Mutual Redevelopment Houses Inc.';
	assert.equal(
		sanitizeFactualProse(dangling),
		'This 21-story residential co-op complex built in 1963 and operates under Mutual Redevelopment Houses Inc.'
	);
});

test('stripInlineWebCitations + sanitizeFactualProse repair stripped-subject citations (e.g. Pastis Field Note)', () => {
	// 1. Cached broken Pastis Field Note starting with headless "reports that..."
	const cachedBroken =
		'reports that the multi-story commercial building at 52-58 Gansevoort Street accommodates multiple active storefronts within the Gansevoort Market Historic District. The French brasserie Pastis operates with an active A health grade at 54 Gansevoort Street.';
	assert.equal(
		sanitizeFactualProse(stripInlineWebCitations(cachedBroken)),
		'The multi-story commercial building at 52-58 Gansevoort Street accommodates multiple active storefronts within the Gansevoort Market Historic District. The French brasserie Pastis operates with an active A health grade at 54 Gansevoort Street.'
	);

	// 2. Fresh web-grounded response using bare-domain markdown link as grammatical subject
	const domainSubject =
		'[propertyshark.com](https://www.propertyshark.com/mason/Property/123) reports that the multi-story commercial building at 52-58 Gansevoort Street accommodates multiple active storefronts. [eater.com] notes that Pastis reopened in 2019.';
	assert.equal(
		sanitizeFactualProse(stripInlineWebCitations(domainSubject)),
		'The multi-story commercial building at 52-58 Gansevoort Street accommodates multiple active storefronts. Pastis reopened in 2019.'
	);

	// 3. Non-domain prose markdown links keep their readable label (never deleted)
	assert.equal(
		sanitizeFactualProse(
			stripInlineWebCitations(
				'[Pastis](https://pastisnyc.com) operates at 54 Gansevoort Street ([eater.com](https://ny.eater.com/1)).'
			)
		),
		'Pastis operates at 54 Gansevoort Street.'
	);

	// 4. Sentence-initial "According to [domain]" and bare headless verb without "that"
	assert.equal(
		sanitizeFactualProse(
			stripInlineWebCitations(
				'According to [loopnet.com](https://loopnet.com/1), the corner retail unit is available. [loopnet.com](https://loopnet.com/1) lists 4,200 sq ft at $180/SF on State Street.'
			)
		),
		'The corner retail unit is available. Available records list 4,200 sq ft at $180/SF on State Street.'
	);
});

test('normalizeFrontageAddress strips DOF store-number suffixes (ST1..ST5) without mangling St Marks or 1st St', () => {
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST1')?.display, '2021 Lexington Ave');
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST5')?.display, '2021 Lexington Ave');
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST1')?.compactKey, normalizeFrontageAddress('2021 LEXINGTON AVE')?.compactKey);
	assert.equal(normalizeFrontageAddress('12 St Marks Pl')?.display, '12 St Marks Pl');
	assert.equal(normalizeFrontageAddress('45 E 1st St')?.display, '45 E 1st St');
});

test('Fixture: Bobwhite Counter (1007410030) demotes stale DOHMH Som Bo (2017-25) to former predecessor while protecting operational co-tenants', () => {
	const fx = loadFixture('bobwhite-1007410030.json');
	const webFormer = [
		{
			name: 'Som Bo',
			category: 'Asian Fusion',
			firstDate: '2017-01-01',
			lastDate: '2025-12-31',
			address: '143 8th Ave',
			replacedBy: 'Bobwhite Counter'
		}
	];
	const livePlaces = [
		{ name: 'Bobwhite Counter', businessStatus: 'OPERATIONAL', isGroundFloorRetail: true, formattedAddress: '143 8th Ave, New York, NY 10011' },
		{ name: 'Electric Burrito', businessStatus: 'OPERATIONAL', isGroundFloorRetail: true, formattedAddress: '307 W 17th St, New York, NY 10011' }
	];

	// 1. When Places does NOT show Som Bo operational, stale DOHMH Som Bo is demoted cleanly to former (2017–25)
	const merged = mergeWebFormerTenants({
		dossierTenants: fx.tenants,
		webFormerTenants: webFormer,
		focusedFrontageDisplay: '143 8th Ave',
		focusedTenantDisplay: 'Bobwhite Counter',
		livePlaces
	});
	const somBo = merged.find((t) => t.name === 'Som Bo');
	assert.equal(somBo?.status, 'former');
	assert.equal(somBo?.source, 'DOHMH_ARCHIVE');

	const part = partitionBuildingTenants({ tenants: merged, livePlaces });
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: fx.address,
		dofHistory: fx.dofHistory,
		activeTenants: part.active,
		recentTenants: part.recent,
		formerTenants: part.former
	});
	const focusedSpace = findSpaceForTenant(ledger, 'Bobwhite Counter');
	assert.ok(focusedSpace);
	assert.equal(focusedSpace.frontage.display, '143 8th Ave');

	const lineage = computeBuildingRoomLineage({
		isSpaceScopedView: true,
		isTenantScopedView: false,
		spaceLedger: ledger,
		focusedSpace,
		focusedTenantScope: null,
		activeTenantsList: part.active,
		formerTenantsList: part.former,
		sharedAddressTenants: []
	});
	assert.ok(lineage);
	assert.deepEqual(
		lineage.chronologicalSteps.map((s) => s.name),
		['Nooch Restaurant', 'Som Bo', 'Bobwhite Counter']
	);
	const somBoStep = lineage.chronologicalSteps.find((s) => s.name === 'Som Bo');
	assert.equal(somBoStep?.years, '2017–25');

	// 2. Deterministic off-lot relocation demotion: even with ZERO web FORMER lines, if Google Places
	//    shows Som Bo is now OPERATIONAL at 153 8th Ave (off this lot), demote Som Bo to former (2017–25)
	//    AND ensure partitionBuildingTenants(onLotPlaces) keeps Som Bo in former (never re-promoting 153 8th Ave)!
	const lotFrontages = ['301 W 17th St', '307 W 17th St', '143 8th Ave'];
	const placesWithOffLotSomBo = [
		...livePlaces,
		{ name: 'Som Bo', businessStatus: 'OPERATIONAL', isGroundFloorRetail: true, formattedAddress: '153 8th Ave, New York, NY 10011' }
	];
	const autoRelocated = mergeWebFormerTenants({
		dossierTenants: fx.tenants,
		webFormerTenants: [],
		focusedFrontageDisplay: '143 8th Ave',
		focusedTenantDisplay: 'Bobwhite Counter',
		lotFrontages,
		livePlaces: placesWithOffLotSomBo
	});
	assert.equal(autoRelocated.find((t) => t.name === 'Som Bo')?.status, 'former');
	assert.equal(autoRelocated.find((t) => t.name === 'Som Bo')?.source, 'DOHMH_ARCHIVE');
	const autoPart = partitionBuildingTenants({
		tenants: autoRelocated,
		livePlaces: placesWithOffLotSomBo.filter((p) => isPlaceAddressOnLot(p.formattedAddress, lotFrontages))
	});
	assert.ok(!autoPart.active.some((t) => t.name === 'Som Bo'), 'Off-lot 153 8th Ave Som Bo must not re-enter active');
	assert.ok(autoPart.former.some((t) => t.name === 'Som Bo'), 'Demoted Som Bo (2017-25) must stay in former');

	// 3. Safety guardrail: if Places confirms Som Bo IS OPERATIONAL ON THIS LOT (143 8th Ave), never demote it!
	const guarded = mergeWebFormerTenants({
		dossierTenants: fx.tenants,
		webFormerTenants: webFormer,
		focusedFrontageDisplay: '143 8th Ave',
		focusedTenantDisplay: 'Bobwhite Counter',
		lotFrontages: ['301 W 17th St', '307 W 17th St', '143 8th Ave'],
		livePlaces: [
			...livePlaces,
			{ name: 'Som Bo', businessStatus: 'OPERATIONAL', isGroundFloorRetail: true, formattedAddress: '143 8th Ave, New York, NY 10011' }
		]
	});
	assert.equal(guarded.find((t) => t.name === 'Som Bo')?.status, 'active');
});

test('explainBldgClass clearly distinguishes rental walk-ups/elevators from co-ops and small family homes', () => {
	assert.equal(explainBldgClass('C5'), 'Converted rental');
	assert.equal(explainBldgClass('C1'), 'Walk-up rental');
	assert.equal(explainBldgClass('C2'), '5–6 unit rental');
	assert.equal(explainBldgClass('C4'), 'Old-law rental tenement');
	assert.equal(explainBldgClass('C7'), 'Walk-up rental w/ retail');
	assert.equal(explainBldgClass('D1'), 'Elevator rental');
	assert.equal(explainBldgClass('D5'), 'Converted elev. rental');
	assert.equal(explainBldgClass('D6'), 'Elevator rental w/ retail');
	assert.equal(explainBldgClass('D7'), 'Elevator rental w/ retail');
	// Co-ops and 3–4 family walk-ups must never be mislabeled as rentals
	assert.equal(explainBldgClass('C6'), 'Walk-up co-op');
	assert.equal(explainBldgClass('C8'), 'Walk-up co-op');
	assert.equal(explainBldgClass('D0'), 'Elevator co-op');
	assert.equal(explainBldgClass('D4'), 'Elevator co-op');
	assert.equal(explainBldgClass('C0'), '3-family walk-up');
	assert.equal(explainBldgClass('C3'), '4-family walk-up');
});

test('formatBuildingUnitsTenureSub surfaces rental + rent-stabilized counts while preserving co-op/condo sales links', () => {
	// 61A W 8th St (Shmone): C5 walk-up rental with 14 of 16 rent-stabilized units
	const rentalRs = formatBuildingUnitsTenureSub({
		ownershipKind: 'rental',
		unitsRes: 16,
		residentialUnitCount: 16,
		rentStabUnits: 14,
		rentStabYear: 2024
	});
	assert.ok(rentalRs);
	assert.equal(rentalRs.label, 'Rental · 14 of 16 rent-stabilized ↓');
	assert.equal(rentalRs.clickable, true);
	assert.match(rentalRs.title, /Single-owner rental building.*14 of 16 rent-stabilized apartments \(2024\)/);

	// Market-rate rental building (no rent-stabilized units)
	const rentalMarket = formatBuildingUnitsTenureSub({
		ownershipKind: 'rental',
		unitsRes: 10,
		residentialUnitCount: 10,
		rentStabUnits: 0
	});
	assert.equal(rentalMarket?.label, 'Rental building ↓');
	assert.equal(rentalMarket?.clickable, true);

	// Co-op with recorded unit sales (preserves 75 Grand St golden invariant "co-op sales")
	const coopSales = formatBuildingUnitsTenureSub({
		ownershipKind: 'coop',
		unitsRes: 20,
		salesCount: 8,
		latestSaleYear: '2025'
	});
	assert.equal(coopSales?.label, '8 co-op sales (2025) ↓');
	assert.equal(coopSales?.clickable, true);

	// Condo with no recent sales still shows unit roll count
	const condoNoSales = formatBuildingUnitsTenureSub({
		ownershipKind: 'condo',
		unitsRes: 11,
		mappedUnitsCount: 11,
		salesCount: 0
	});
	assert.equal(condoNoSales?.label, 'Condo · 11 units ↓');
	assert.equal(condoNoSales?.clickable, true);

	// Pure commercial / civic buildings return null
	assert.equal(formatBuildingUnitsTenureSub({ ownershipKind: 'other', unitsRes: 0 }), null);
	assert.equal(formatBuildingUnitsTenureSub({ ownershipKind: 'civic', unitsRes: 0 }), null);
});

test('formatBuildingDeedSubtitle clarifies Bldg scope on storefront-scoped views without breaking whole-building views', () => {
	const fmt = (v) => (v == null ? '—' : `$${(v / 1_000_000).toFixed(1)}M`);

	// 61A W 8th St (?tenant=Shmone): 2001 legacy deed + 2010 $3.1M mortgage
	const shmoneDeed = formatBuildingDeedSubtitle({
		lastSale: null,
		lastDeed: {
			date: '2001-11-15',
			amount: null,
			isLegacy: true,
			seller: 'GSL Enterprises Inc.',
			buyer: '61 Street 8th Streetllc'
		},
		latestMortgage: {
			date: '2010-11-17',
			amount: 3_113_000,
			lender: 'Sovereign Bank'
		},
		isStorefrontScoped: true,
		formatMoney: fmt
	});
	assert.ok(shmoneDeed);
	assert.equal(shmoneDeed.text, 'Bldg deed 2001 · $3.1M mtge');
	assert.match(shmoneDeed.citationDetail || '', /Applies to the entire building \/ tax lot/);
	assert.match(shmoneDeed.citationDetail || '', /GSL Enterprises Inc\./);

	// Whole-building view (e.g. 75 Grand St): preserves concise "Deed 1976" wording
	const wholeBldgDeed = formatBuildingDeedSubtitle({
		lastSale: null,
		lastDeed: { date: '1976-06-01', amount: null, isLegacy: true },
		latestMortgage: { date: '2018-04-01', amount: 4_500_000, lender: 'First Republic' },
		isStorefrontScoped: false,
		formatMoney: fmt
	});
	assert.equal(wholeBldgDeed?.text, "Deed 1976 · Mtge $4.5M ('18)");

	// Storefront-scoped priced sale & unpriced-deed-only cases
	const scopedSale = formatBuildingDeedSubtitle({
		lastSale: { date: '2022-03-10', amount: 12_500_000, seller: 'Alpha LLC', buyer: 'Beta LLC' },
		lastDeed: null,
		latestMortgage: null,
		isStorefrontScoped: true,
		formatMoney: fmt
	});
	assert.equal(scopedSale?.text, 'Bldg sale $12.5M (2022)');

	const scopedDeedOnly = formatBuildingDeedSubtitle({
		lastSale: null,
		lastDeed: { date: '2001-11-15', amount: null, isLegacy: true },
		latestMortgage: null,
		isStorefrontScoped: true,
		formatMoney: fmt
	});
	assert.equal(scopedDeedOnly?.text, 'Bldg deed 2001 (unpriced)');
});

test('selectBuildingCommercialLease qualifies lot-level DOF lease expirations on tenant-scoped views', () => {
	const dofHistory = [
		{
			year: 2025,
			units: [{ address: '61A W 8th St', vacant: false, activity: 'EDUCATIONAL SERVICES', leaseExpiry: null }]
		},
		{
			year: 2023,
			units: [{ address: '64 WEST 9 STREET', vacant: false, activity: 'EDUCATIONAL SERVICES', leaseExpiry: '2031-08-31' }]
		}
	];

	const tenantScoped = selectBuildingCommercialLease({
		dofHistory,
		isResidentialOnly: false,
		isTenantScopedView: true,
		formatMonthYear,
		todayIso: '2026-12-30'
	});
	assert.ok(tenantScoped);
	assert.equal(tenantScoped.label, 'Lot lease thru Aug 2031');
	assert.equal(tenantScoped.reportingYear, 2023);
	assert.match(tenantScoped.detail, /2023 DOF filing/);
	assert.match(tenantScoped.detail, /64 WEST 9 STREET/);
	assert.match(tenantScoped.detail, /without tenant names/i);

	const buildingScoped = selectBuildingCommercialLease({
		dofHistory,
		isResidentialOnly: false,
		isTenantScopedView: false,
		formatMonthYear,
		todayIso: '2026-12-30'
	});
	assert.equal(buildingScoped?.label, 'Lease thru Aug 2031');

	// Residential-only buildings return null
	assert.equal(
		selectBuildingCommercialLease({
			dofHistory,
			isResidentialOnly: true,
			isTenantScopedView: false,
			formatMonthYear,
			todayIso: '2026-12-30'
		}),
		null
	);
});

test('resolveHeroOwnerPrincipal unmasks shell LLC head officers without duplicating individual owners or corporate names', () => {
	// 61 West 8th St.,LLC -> Jane Goldman (Head Officer · Secretary)
	const solil = resolveHeroOwnerPrincipal({
		ownerName: '61 West 8th St.,LLC',
		matchedVia: 'HPD Head Officer',
		entityName: 'Jane Goldman (61 West 8th Street LLC)',
		officers: [
			{ name: 'Jane Goldman', role: 'Head Officer', title: 'Secretary' },
			{ name: 'Louisa Little', role: 'Officer', title: 'Vice President' }
		]
	});
	assert.ok(solil);
	assert.equal(solil.name, 'Jane Goldman');
	assert.equal(solil.role, 'Head Officer · Secretary');
	assert.match(solil.citationDetail, /equity ownership percentages/i);

	// Never duplicate when the PLUTO owner is already the person's own name
	assert.equal(
		resolveHeroOwnerPrincipal({
			ownerName: 'Jane Goldman',
			officers: [{ name: 'Jane Goldman', role: 'Individual Owner' }]
		}),
		null
	);

	// Never surface a corporate/entity name as a human principal
	assert.equal(
		resolveHeroOwnerPrincipal({
			ownerName: '61 West 8th St.,LLC',
			officers: [{ name: 'Solil Management LLC', role: 'Head Officer' }]
		}),
		null
	);
});

test('shouldShowHeroManagingAgent keeps third-party managers visible while decluttering same-office in-house agents', () => {
	// Same office (1185 Sixth Ave) + already unmasked Head Officer (Jane Goldman) -> move John Cummings to Ownership & Money only
	assert.equal(
		shouldShowHeroManagingAgent({
			managingAgentName: 'John Cummings',
			managingAgentOffice: '1185 Sixth Avenue, New York NY 10036',
			ownerOffice: '1185 6th Ave New York NY 10036',
			hasHeroOwnerPrincipal: true
		}),
		false
	);

	// Distinct third-party management firm at a different office -> keep visible in hero
	assert.equal(
		shouldShowHeroManagingAgent({
			managingAgentName: 'FirstService Residential',
			managingAgentOffice: '622 Third Avenue, New York NY 10017',
			ownerOffice: '1185 Sixth Avenue New York NY 10036',
			hasHeroOwnerPrincipal: true
		}),
		true
	);

	// When no human principal was unmasked, always show managing agent in hero
	assert.equal(
		shouldShowHeroManagingAgent({
			managingAgentName: 'John Cummings',
			managingAgentOffice: '1185 Sixth Avenue, New York NY 10036',
			ownerOffice: '1185 Sixth Avenue New York NY 10036',
			hasHeroOwnerPrincipal: false
		}),
		true
	);
});

test('formatHpdOfficersSummary formats corporate officers cleanly with titles and cap overflow', () => {
	assert.equal(
		formatHpdOfficersSummary([
			{ name: 'Jane Goldman', role: 'Head Officer', title: 'Secretary' },
			{ name: 'Louisa Little', role: 'Officer', title: 'Vice President' }
		]),
		'Jane Goldman (Head Officer · Secretary) · Louisa Little (Vice President)'
	);

	assert.equal(
		formatHpdOfficersSummary([
			{ name: 'A Person', role: 'Head Officer' },
			{ name: 'B Person', role: 'Officer', title: 'Treasurer' },
			{ name: 'C Person', role: 'Shareholder' },
			{ name: 'D Person', role: 'Shareholder' }
		]),
		'A Person (Head Officer) · B Person (Treasurer) · C Person (Shareholder) · +1 more'
	);

	assert.equal(formatHpdOfficersSummary([]), null);
});

test('isSelfManagedByOwner detects self-managed owners while preserving third-party and separate management firms', () => {
	// 240 W 15th St: A Sanieoff is both HPD HeadOfficer and HPD Agent
	assert.equal(
		isSelfManagedByOwner({
			managingAgentName: 'A Sanieoff',
			entityName: 'A Sanieoff (240 West 15th Street LLC)',
			ownerName: '240 WEST 15TH STREET LLC',
			officers: [{ name: 'A Sanieoff', role: 'Head Officer' }],
			boardOfficer: 'A Sanieoff'
		}),
		true
	);

	// Works from boardOfficer alone even before xray resolves
	assert.equal(
		isSelfManagedByOwner({
			managingAgentName: 'A Sanieoff',
			boardOfficer: 'A Sanieoff'
		}),
		true
	);

	// Works when owning LLC lists itself as managing agent
	assert.equal(
		isSelfManagedByOwner({
			managingAgentName: '240 West 15th Street LLC',
			ownerName: '240 WEST 15TH STREET LLC'
		}),
		true
	);

	// 61A W 8th St: separate management firm (GSL Enterprises) for Jane Goldman -> NOT self-managed
	assert.equal(
		isSelfManagedByOwner({
			managingAgentName: 'GSL Enterprises',
			entityName: 'Jane Goldman (GSL Enterprises)',
			ownerName: '61 W 8TH LLC',
			officers: [
				{ name: 'Jane Goldman', role: 'Head Officer' },
				{ name: 'Louisa Little', role: 'Officer' }
			],
			boardOfficer: 'Jane Goldman'
		}),
		false
	);

	// Third-party managing agent (FirstService Residential) -> NOT self-managed
	assert.equal(
		isSelfManagedByOwner({
			managingAgentName: 'FirstService Residential',
			ownerName: '214 WEST 15TH CONDOMINIUM',
			boardOfficer: 'Alex Smith'
		}),
		false
	);

	// shouldShowHeroManagingAgent suppresses self-managed owner even if offices differ or hero principal is unset
	assert.equal(
		shouldShowHeroManagingAgent({
			managingAgentName: 'A Sanieoff',
			managingAgentOffice: 'PO Box 123, NY 10001',
			ownerOffice: '38 West 31st Street, NY 10001',
			hasHeroOwnerPrincipal: false,
			boardOfficer: 'A Sanieoff'
		}),
		false
	);
});



