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
