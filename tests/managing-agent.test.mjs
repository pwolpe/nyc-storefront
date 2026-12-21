import test from 'node:test';
import assert from 'node:assert/strict';
import {
	classifyManagedBuildingKind,
	diceSimilarity,
	extractAgentCoreStem,
	fallbackHeuristicAccept,
	managingAgentHref,
	managingAgentSlug,
	normalizeAgentName,
	preclassifyAgentCandidate
} from '../src/lib/managingAgent.ts';

test('normalizeAgentName strips legal suffixes and punctuation', () => {
	assert.equal(normalizeAgentName('ALL AREA REALTY SERVICES, INC.'), 'ALL AREA REALTY SERVICES');
	assert.equal(normalizeAgentName('All Area Realty Services Inc'), 'ALL AREA REALTY SERVICES');
	assert.equal(
		normalizeAgentName('FIRSTSERVICE RESIDENTIAL NEW YORK, INC.'),
		'FIRSTSERVICE RESIDENTIAL'
	);
	assert.equal(normalizeAgentName('AKAM Associates, LLC'), 'AKAM ASSOCIATES');
});

test('extractAgentCoreStem extracts distinctive root without over-collapsing generic names', () => {
	assert.equal(extractAgentCoreStem('ALL AREA REALTY SERVICES INC.'), 'ALL AREA');
	assert.equal(extractAgentCoreStem('All Area Realty'), 'ALL AREA');
	assert.equal(extractAgentCoreStem('FIRSTSERVICE RESIDENTIAL NEW YORK, INC.'), 'FIRSTSERVICE');
	assert.equal(extractAgentCoreStem('DOUGLAS ELLIMAN PROPERTY MANAGEMENT'), 'DOUGLAS ELLIMAN');
	// Should NOT collapse to just "METRO" or "PARK"
	assert.equal(extractAgentCoreStem('METRO MANAGEMENT INC'), 'METRO MANAGEMENT');
	assert.equal(extractAgentCoreStem('PARK REALTY LLC'), 'PARK REALTY');
});

test('diceSimilarity catches real HPD typos like FIRSTSERVICE RESIDNETIAL', () => {
	const sim = diceSimilarity('FIRSTSERVICE RESIDENTIAL', 'FIRSTSERVICE RESIDNETIAL');
	assert.ok(sim >= 0.85, `Expected >= 0.85, got ${sim}`);

	const unrelated = diceSimilarity('ALL AREA REALTY SERVICES', 'ROSE ASSOCIATES');
	assert.ok(unrelated < 0.35, `Expected < 0.35, got ${unrelated}`);
});

test('preclassifyAgentCandidate auto-accepts exact normalized matches and flags variants as ambiguous', () => {
	const seedOffice = { houseNumber: '99', zip: '11001' };

	assert.equal(
		preclassifyAgentCandidate('All Area Realty Services', seedOffice, {
			rawName: 'ALL AREA REALTY SERVICES, INC.',
			houseNumber: '99',
			streetName: 'TULIP AVE',
			zip: '11001',
			officeDisplay: '99 Tulip Ave, Floral Park, NY 11001',
			registrationCount: 8
		}),
		'auto_accept'
	);

	assert.equal(
		preclassifyAgentCandidate('All Area Realty Services', seedOffice, {
			rawName: 'All Area Realty',
			houseNumber: '99',
			streetName: 'TULIP AVE',
			zip: '11001',
			officeDisplay: '99 Tulip Ave, Floral Park, NY 11001',
			registrationCount: 42
		}),
		'ambiguous'
	);

	assert.equal(
		preclassifyAgentCandidate('All Area Realty Services', seedOffice, {
			rawName: 'ROSE ASSOCIATES INC',
			houseNumber: '777',
			streetName: '3RD AVE',
			zip: '10017',
			officeDisplay: '777 3rd Ave, New York, NY 10017',
			registrationCount: 50
		}),
		'reject'
	);
});

test('fallbackHeuristicAccept merges All Area variants and rejects unrelated firms in same tower', () => {
	const seedOffice = { houseNumber: '99', zip: '11001' };

	// All Area Realty at 99 Tulip Ave (214 W 15th St!)
	const allAreaShort = fallbackHeuristicAccept('All Area Realty Services', seedOffice, {
		rawName: 'All Area Realty',
		houseNumber: '99',
		streetName: 'TULIP AVE',
		zip: '11001',
		officeDisplay: '99 Tulip Ave, Floral Park, NY 11001',
		registrationCount: 42
	});
	assert.equal(allAreaShort.accept, true);

	// Branch office at 20 Clinton St, 10002
	const allAreaBranch = fallbackHeuristicAccept('All Area Realty Services', seedOffice, {
		rawName: 'ALL AREA REALTY SERVICES INC.',
		houseNumber: '20',
		streetName: 'CLINTON STREET',
		zip: '10002',
		officeDisplay: '20 Clinton Street, New York, NY 10002',
		registrationCount: 2
	});
	assert.equal(allAreaBranch.accept, true);

	// Typo at same office
	const typo = fallbackHeuristicAccept(
		'FirstService Residential',
		{ houseNumber: '622', zip: '10017' },
		{
			rawName: 'FIRSTSERVICE RESIDNETIAL',
			houseNumber: '622',
			streetName: '3RD AVE',
			zip: '10017',
			officeDisplay: '622 3rd Ave, New York, NY 10017',
			registrationCount: 1
		}
	);
	assert.equal(typo.accept, true);

	// Unrelated company sharing a big Midtown office tower
	const towerNeighbor = fallbackHeuristicAccept(
		'Douglas Elliman Property Management',
		{ houseNumber: '675', zip: '10017' },
		{
			rawName: 'MERIDIAN CAPITAL GROUP',
			houseNumber: '675',
			streetName: '3RD AVE',
			zip: '10017',
			officeDisplay: '675 3rd Ave, New York, NY 10017',
			registrationCount: 12
		}
	);
	assert.equal(towerNeighbor.accept, false);
});

test('classifyManagedBuildingKind identifies condos, co-ops, and rentals', () => {
	assert.equal(classifyManagedBuildingKind('R4', 7505), 'condo');
	assert.equal(classifyManagedBuildingKind('', 7501), 'condo');
	assert.equal(classifyManagedBuildingKind('C6', 60), 'coop');
	assert.equal(classifyManagedBuildingKind('D4', 29), 'coop');
	assert.equal(classifyManagedBuildingKind('D1', 12), 'rental');
});

test('managingAgentSlug and managingAgentHref build clean shareable URLs', () => {
	assert.equal(managingAgentSlug('All Area Realty Services, Inc.'), 'all-area-realty-services-inc');
	const href = managingAgentHref('All Area Realty Services', {
		office: {
			houseNumber: '99',
			streetName: 'Tulip Ave',
			zip: '11001',
			display: '99 Tulip Ave, Floral Park, NY 11001'
		},
		bbl: '1007200060'
	});
	assert.equal(
		href,
		'/manager/all-area-realty-services?name=All+Area+Realty+Services&house=99&zip=11001&bbl=1007200060'
	);
});
