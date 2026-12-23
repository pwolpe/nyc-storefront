import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	extractNotableBuildingSignals,
	parseCannabisEnforcementRows
} from '../src/lib/buildingSignals.ts';
import { generateBuildingQuestions } from '../src/lib/buildingQuestions.ts';

test('static/data/nyc-cannabis-raids.json ships valid citywide Sheriff cannabis enforcement index', () => {
	const raw = fs.readFileSync(path.resolve('static/data/nyc-cannabis-raids.json'), 'utf8');
	const data = JSON.parse(raw);

	assert.ok(data.bblCount >= 1800, `expected >= 1800 raided NYC buildings, got ${data.bblCount}`);
	assert.ok(data.matchedRows >= 2800, `expected >= 2800 matched summonses, got ${data.matchedRows}`);

	// Verify real Chelsea / 8th Ave neighbors are present with clean respondent names
	const bbl147 = data.byBbl['1007410032']; // 147 8 Avenue
	assert.ok(bbl147, 'expected 147 8 Avenue (1007410032) in cannabis raids index');
	assert.equal(bbl147.isCannabis, true);
	assert.ok(bbl147.count >= 2);
	assert.match(bbl147.respondent || '', /Elfand/i);

	const bbl220 = data.byBbl['1007710001']; // 220 8 Avenue ("Tree")
	assert.ok(bbl220, 'expected 220 8 Avenue (1007710001) in cannabis raids index');
	assert.equal(bbl220.isCannabis, true);
	assert.match(bbl220.respondent || '', /Tree/i);

	// Spot-check all keys are valid 10-digit NYC BBLs
	for (const bbl of Object.keys(data.byBbl).slice(0, 100)) {
		assert.match(bbl, /^[1-5]\d{9}$/);
	}
});

test('parseCannabisEnforcementRows classifies ABE* charges, cleans prefixes, and skips generic respondents', () => {
	const parsed = parseCannabisEnforcementRows([
		{
			issuing_agency: 'NYC SHERIFF',
			violation_date: '2025-10-25T00:00:00.000',
			respondent_last_name: 'TO THE BUSINESS OPERATING AT 249 E 115 ST',
			violation_location_house: '249',
			violation_location_street_name: 'EAST 115 STREET',
			charge_1_code: 'ABE1',
			charge_1_code_description: 'CANNABIS VIOLATION BY A PLACE OF BUSINESS',
			penalty_imposed: '10000'
		},
		{
			issuing_agency: 'NYC SHERIFF',
			violation_date: '2024-08-28T00:00:00.000',
			respondent_last_name: 'THE BUSINESS OPERATING AS TREE',
			violation_location_house: '220',
			violation_location_street_name: '8 AVENUE',
			charge_1_code: 'ABE1',
			charge_1_code_description: 'CANNABIS VIOLATION BY A PLACE OF BUSINESS',
			penalty_imposed: '15000'
		}
	]);
	assert.ok(parsed);
	assert.equal(parsed.isCannabis, true);
	assert.equal(parsed.count, 2);
	assert.equal(parsed.respondent, 'TREE');
	assert.equal(parsed.latestDate, '2025-10-25');
	assert.equal(parsed.earliestDate, '2024-08-28');
	assert.equal(parsed.totalPenalty, 25000);
});

test('extractNotableBuildingSignals and generateBuildingQuestions surface Unlicensed cannabis raid clearly', () => {
	const ce = {
		count: 3,
		latestDate: '2024-08-29',
		agency: 'NYC Sheriff',
		respondent: 'Elfand Organization LLC Empire',
		address: '147 8 Avenue',
		totalPenalty: 30000,
		isCannabis: true
	};
	const sigs = extractNotableBuildingSignals({ cannabisEnforcement: ce });
	const raidSig = sigs.find((s) => s.key === 'sheriff-cannabis');
	assert.ok(raidSig);
	assert.equal(raidSig.label, 'Unlicensed cannabis raid (2024)');
	assert.match(raidSig.detail, /Elfand Organization LLC Empire/);

	const qs = generateBuildingQuestions({
		dossier: {
			bbl: '1007410032',
			borough: 'Manhattan',
			block: '741',
			lot: '32',
			address: '147 8 Avenue',
			ownerName: 'Example LLC',
			zipcode: '10011',
			zoning: 'C2-6',
			bldgClass: 'C7',
			landUseLabel: 'Mixed',
			yearBuilt: 1920,
			floors: 4,
			lotFrontFt: 25,
			lotDepthFt: 100,
			bldgAreaSqft: 8000,
			retailAreaSqft: 2000,
			resAreaSqft: 6000,
			unitsRes: 6,
			unitsTotal: 7,
			assessedTotal: 1000000,
			assessedLand: 300000,
			councilDistrict: '3',
			lat: 40.741,
			lng: -74.0,
			parcelGeometry: null,
			streetViewAvailable: true,
			streetViewDate: null,
			tenants: [],
			dofHistory: [{ year: 2025, total: 1, vacant: 0, occupied: 1, units: [] }],
			droppedSignal: null,
			consecutiveVacantYears: 0,
			oathCases: [],
			complaints311: [],
			permits: [],
			cannabisEnforcement: ce
		}
	});
	assert.ok(qs.some((q) => q.id === 'cannabis-raid'));
});
