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
	formatLineageStepTenure,
	mergeWebFormerTenants,
	selectBriefPayloadTenants,
	selectHeroFormerStorefronts
} from '../src/lib/buildingViewModel.ts';
import { detectFloweryCliches, sanitizeFactualProse } from '../src/lib/proseSanitizer.ts';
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
});

test('normalizeFrontageAddress strips DOF store-number suffixes (ST1..ST5) without mangling St Marks or 1st St', () => {
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST1')?.display, '2021 Lexington Ave');
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST5')?.display, '2021 Lexington Ave');
	assert.equal(normalizeFrontageAddress('2021 LEXINGTON AVE ST1')?.compactKey, normalizeFrontageAddress('2021 LEXINGTON AVE')?.compactKey);
	assert.equal(normalizeFrontageAddress('12 St Marks Pl')?.display, '12 St Marks Pl');
	assert.equal(normalizeFrontageAddress('45 E 1st St')?.display, '45 E 1st St');
});
