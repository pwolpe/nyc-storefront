import test from 'node:test';
import assert from 'node:assert/strict';
import {
	generateBuildingQuestions,
	questionNeedsLiveWeb
} from '../src/lib/buildingQuestions.ts';

const sampleDossier = {
	bbl: '1008367501',
	borough: 'Manhattan',
	block: '836',
	lot: '7501',
	address: '15 West 34 Street',
	ownerName: 'Condo association',
	zipcode: '10001',
	zoning: 'C5-3',
	bldgClass: 'RC',
	landUseLabel: 'Mixed Residential & Commercial',
	yearBuilt: 1920,
	floors: 12,
	lotFrontFt: 100,
	lotDepthFt: 197,
	bldgAreaSqft: 200000,
	retailAreaSqft: 25000,
	resAreaSqft: 0,
	unitsRes: 0,
	unitsTotal: 5,
	assessedTotal: 35000000,
	assessedLand: 12000000,
	councilDistrict: '4',
	lat: 40.7492,
	lng: -73.9856,
	parcelGeometry: null,
	streetViewAvailable: true,
	streetViewDate: '2026-04',
	tenants: [],
	dofHistory: [{ year: 2025, total: 2, vacant: 2, occupied: 0, units: [] }],
	droppedSignal: null,
	consecutiveVacantYears: 3,
	oathCases: [],
	complaints311: [],
	permits: [],
	activeSidewalkShed: { issuedDate: '2024-03-01', expiredDate: '2027-03-01', daysUp: 650, monthsUp: 21 }
};

test('generateBuildingQuestions tailors 3 questions to scaffolding, debt, and vacancy', () => {
	const qs = generateBuildingQuestions({
		dossier: sampleDossier,
		latestMortgage: { date: '2025-02-01', amount: 110_000_000, label: 'Mortgage' }
	});
	assert.equal(qs.length, 3);
	assert.equal(qs[0].id, 'shed');
	assert.equal(qs[1].id, 'debt');
	assert.equal(qs[2].id, 'history');
});

test('questionNeedsLiveWeb triggers on asking rent/news and stays offline for pure record queries', () => {
	assert.equal(questionNeedsLiveWeb('What is the asking rent and who is moving in?'), true);
	assert.equal(questionNeedsLiveWeb('Summarize the recorded deeds and mortgages on file.'), false);
});

test('generateBuildingQuestions tailors to Historic District + LPC permit + named co-tenants (52 Gansevoort St)', () => {
	const gansevoortDossier = {
		...sampleDossier,
		bbl: '1006430049',
		address: '52 Gansevoort Street',
		historicDistrict: 'Gansevoort Market Historic District',
		builtFar: 1.3,
		maxAllowedFar: 4.0,
		unusedFarRatio: 0.67,
		activeSidewalkShed: null,
		dofHistory: [{ year: 2025, total: 3, vacant: 0, occupied: 3, units: [] }]
	};
	const qs = generateBuildingQuestions({
		dossier: gansevoortDossier,
		residential: {
			lpcPermits: [{ date: '2026-02-10', docket: 'LPC-26-001', workTypes: 'Signage', permitType: 'CNE' }],
			stats: { salesCount: 0 }
		},
		activeTenantNames: ['AP House New York', 'Pastis']
	});
	assert.equal(qs.length, 3);
	assert.equal(qs[0].id, 'lpc-permit');
	assert.match(qs[0].label, /2026 Landmarks permit/);
	assert.ok(!qs.some((q) => q.id === 'air-rights'), 'should not ask naive redevelopment play in Historic District');
	assert.ok(qs.some((q) => q.label.includes('AP House New York') && q.label.includes('Pastis')));
});

test('generateBuildingQuestions tailors to focused hospitality tenant (Pastis at 54 Gansevoort St)', () => {
	const qs = generateBuildingQuestions({
		dossier: { ...sampleDossier, address: '52 Gansevoort Street', activeSidewalkShed: null },
		focusedTenantName: 'Pastis',
		focusedTenantCategory: 'French Restaurant',
		focusedTenantHasGrade: true,
		focusedSpaceAddress: '54 Gansevoort St'
	});
	assert.equal(qs.length, 3);
	assert.equal(qs[0].id, 'tenant-lineage');
	assert.match(qs[0].label, /Pastis/);
	assert.equal(qs[1].id, 'tenant-inspections');
	assert.match(qs[1].label, /Pastis/);
});

test('generateBuildingQuestions tailors to evicted & re-leased side doorway (262 W 15th St)', () => {
	const qs = generateBuildingQuestions({
		dossier: { ...sampleDossier, address: '100 8 Avenue', activeSidewalkShed: null },
		focusedSpaceAddress: '262 W 15th St',
		isFocusedSpaceEvicted: true,
		isFocusedSpaceReopened: true,
		reopenedBusinessName: 'Compadre Flower Shop'
	});
	assert.equal(qs.length, 3);
	assert.equal(qs[0].id, 'space-eviction');
	assert.match(qs[0].label, /262 W 15th St/);
	assert.equal(qs[1].id, 'space-reopened');
	assert.match(qs[1].label, /Compadre Flower Shop/);
});
