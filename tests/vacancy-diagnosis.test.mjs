import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyVacancyDeterministic } from '../src/lib/vacancyDiagnosis.ts';

const baseInput = {
	bbl: '1005530028',
	address: '184 Thompson St',
	borough: 'Manhattan',
	clusterName: 'Greenwich Village: 6th Ave & W 8th St',
	streetName: 'Thompson St',
	between: 'W 3rd St – Bleecker St',
	vacantUnits: 1,
	totalUnits: 3,
	consecutiveVacantYears: 1,
	retailAreaSqft: 1400,
	yearBuilt: 1920,
	floors: 6,
	zoning: 'R7-2',
	bldgClass: 'D4',
	historicDistrict: null,
	landmarkName: null,
	builtFar: 4.0,
	maxAllowedFar: 4.0,
	unusedFarRatio: 0,
	activeSidewalkShed: null,
	recentPermits: [],
	lastSale: null,
	oathCount: 0,
	complaints311Count: 0,
	taxLien: false,
	facadeUnsafe: false,
	evictionCount: 0,
	openingSignal: null,
	closingSignal: null,
	listing: null,
	landlordPortfolio: null,
	formerTenants: [],
	blockRate: 0.14,
	clusterRate: 0.09
};

test('classifyVacancyDeterministic identifies opening_soon from active post-DOF buildout', () => {
	const res = classifyVacancyDeterministic({
		...baseInput,
		openingSignal: { kind: 'buildout', label: 'Commercial fit-out', date: '2026-04-01' }
	});
	assert.equal(res.archetype, 'opening_soon');
	assert.equal(res.confidence, 'high');
});

test('classifyVacancyDeterministic identifies land_bank_redev from high unused air rights', () => {
	const res = classifyVacancyDeterministic({
		...baseInput,
		consecutiveVacantYears: 4,
		builtFar: 1.5,
		maxAllowedFar: 6.0,
		unusedFarRatio: 0.75
	});
	assert.equal(res.archetype, 'land_bank_redev');
	assert.ok(res.evidence.some((e) => e.includes('75% unused air rights')));
});

test('classifyVacancyDeterministic identifies physical_legal_bottleneck from sidewalk shed', () => {
	const res = classifyVacancyDeterministic({
		...baseInput,
		activeSidewalkShed: { issuedDate: '2023-05-01', daysActive: 900 }
	});
	assert.equal(res.archetype, 'physical_legal_bottleneck');
	assert.ok(res.evidence.some((e) => e.includes('sidewalk shed')));
});

test('classifyVacancyDeterministic identifies chronic_mismatch for 4+ year empty oversized bay', () => {
	const res = classifyVacancyDeterministic({
		...baseInput,
		consecutiveVacantYears: 5,
		retailAreaSqft: 6200
	});
	assert.equal(res.archetype, 'chronic_mismatch');
	assert.ok(res.retailGapNote?.includes('subdivided'));
});
