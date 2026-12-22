import test from 'node:test';
import assert from 'node:assert/strict';
import {
	addressMatchesBuildingFrontages,
	cleanArchiveBusinessName,
	extractPremisesBayHint,
	isDbaLessSlaHoldingEntity,
	parseFormerTenantLines
} from '../src/lib/historicalTenants.ts';
import { diffAndArchiveVanishedTenants } from '../src/lib/tenantHistoryDiff.js';
import { buildRoomLineage } from '../src/lib/buildingTimeline.ts';

test('addressMatchesBuildingFrontages matches exact side of street, SLA space ranges, and rejects across-the-street numbers', () => {
	const frontages = ['311 West 24 Street', '230 9 AVENUE', '236 9 AVENUE', '240 9 AVENUE'];

	assert.equal(addressMatchesBuildingFrontages('230 9TH AVENUE', frontages), true);
	assert.equal(addressMatchesBuildingFrontages('230 NINTH AVE', frontages), true);
	assert.equal(addressMatchesBuildingFrontages('240 9th St', frontages), false);
	// Across the street (odd numbers on west side of 9th Ave) must NEVER match
	assert.equal(addressMatchesBuildingFrontages('231 9TH AVENUE', frontages), false);
	assert.equal(addressMatchesBuildingFrontages('235 9TH AVENUE', frontages), false);
	// Small frontage range overlaps
	assert.equal(addressMatchesBuildingFrontages('230-232 9TH AVE', frontages), true);

	// NYS SLA space-separated ranges ("79 81 MACDOUGAL ST SOUTH STORE") & compound street spacing ("Mac Dougal")
	assert.equal(
		addressMatchesBuildingFrontages('79 81 MACDOUGAL ST SOUTH STORE', ['79 Mac Dougal Street']),
		true
	);
	assert.equal(
		addressMatchesBuildingFrontages('79 81 MACDOUGAL ST N/STORE &', ['79 Macdougal St']),
		true
	);
	// Do NOT treat numbered avenues like "10 12 AVE" as house range 10-12
	assert.equal(addressMatchesBuildingFrontages('10 12 AVE', ['12 MacDougal St']), false);
});

test('extractPremisesBayHint reads SLA store-position hints cleanly', () => {
	assert.equal(extractPremisesBayHint('79 81 MACDOUGAL ST SOUTH STORE'), 'South store');
	assert.equal(extractPremisesBayHint('79 81 MACDOUGAL ST N/STORE &'), 'North store');
	assert.equal(extractPremisesBayHint('188 BLEECKER ST STORE 2'), 'Store 2');
	assert.equal(extractPremisesBayHint('79 MACDOUGAL ST'), null);
});

test('cleanArchiveBusinessName preserves short iconic names like Co. and strips corporate boilerplate', () => {
	assert.equal(cleanArchiveBusinessName('CO', 'CO PIZZA LLC'), 'Co.');
	assert.equal(cleanArchiveBusinessName('GRAND SICHUAN INTL INC', null), 'Grand Sichuan Intl');
	assert.equal(cleanArchiveBusinessName('N/A', 'OXFORD CLEANERS CORP.'), 'Oxford Cleaners');
	assert.equal(cleanArchiveBusinessName('NULL', 'NULL'), '');
});

test('isDbaLessSlaHoldingEntity filters DBA-less SLA LLCs (like Semma / Tapestry Management LLC) while keeping real DBAs', () => {
	// Semma at 60 Greenwich Ave: SLA lists legalname TAPESTRY MANAGEMENT LLC with blank DBA
	assert.equal(isDbaLessSlaHoldingEntity(undefined, 'TAPESTRY MANAGEMENT LLC', true), true);
	assert.equal(isDbaLessSlaHoldingEntity('', 'TAPESTRY MANAGEMENT LLC', false), true);
	assert.equal(isDbaLessSlaHoldingEntity('', '60 GREENWICH HOSPITALITY LLC', false), true);
	assert.equal(isDbaLessSlaHoldingEntity(null, 'BLEECKER FOOD VENTURES LLC', true), true);
	// Real consumer DBAs are always kept even when another restaurant exists on the lot (Somssi + Dante)
	assert.equal(isDbaLessSlaHoldingEntity('SOMSSI', '79 MACDOUGAL HOSPITALITY LLC', true), false);
	assert.equal(isDbaLessSlaHoldingEntity('DANTE', 'CAFFE DANTE LLC', true), false);
	// Standalone real restaurant name in legalname with no existing food tenant at the door is still allowed
	assert.equal(isDbaLessSlaHoldingEntity('', 'LUPA OSTERIA ROMANA LLC', false), false);
});

test('parseFormerTenantLines extracts 3-field and 4-field FORMER records (including replacedBy & address)', () => {
	const raw = [
		'Somssi operates in the MacDougal Street bay formerly home to Acru.',
		'FORMER: 2024-2026 | Acru | Korean restaurant [eater.com] | before Somssi [pier.nyc]',
		'FORMER: 2009-2019 | Co. | Pizza restaurant',
		'FORMER: 2018-2020 | Fukurou | Ramen bar | 87 MacDougal St'
	].join('\n');

	const { body, formerTenants } = parseFormerTenantLines(raw);
	assert.equal(body, 'Somssi operates in the MacDougal Street bay formerly home to Acru.');
	assert.equal(formerTenants.length, 3);
	assert.deepEqual(formerTenants[0], {
		name: 'Acru',
		category: 'Korean restaurant',
		firstDate: '2024-01-01',
		lastDate: '2026-12-31',
		replacedBy: 'Somssi'
	});
	assert.deepEqual(formerTenants[1], {
		name: 'Co.',
		category: 'Pizza restaurant',
		firstDate: '2009-01-01',
		lastDate: '2019-12-31'
	});
	assert.equal(formerTenants[2].address, '87 MacDougal St');
});

test('diffAndArchiveVanishedTenants archives vanished DOHMH restaurants only when fetch succeeded', () => {
	const prevByBbl = {
		'1005260028': [
			['Dante', 'Italian', 'R', 'a', '2025-10-01'],
			['Acru', 'Korean', 'R', 'a', '2025-08-15']
		]
	};
	const nextByBbl = {
		'1005260028': [
			['Dante', 'Italian', 'R', 'a', '2026-08-25'],
			['Somssi', 'Korean', 'R', 'a', '']
		]
	};

	// If DOHMH fetch failed, nothing is falsely archived
	const failedRun = diffAndArchiveVanishedTenants({
		prevByBbl,
		nextByBbl,
		succeededSources: ['D'],
		todayIso: '2026-06-15'
	});
	assert.equal(failedRun.newlyArchived, 0);
	assert.equal(failedRun.totalEntries, 0);

	// When DOHMH succeeded, Acru is archived permanently while Dante stays active
	const okRun = diffAndArchiveVanishedTenants({
		prevByBbl,
		nextByBbl,
		succeededSources: ['R', 'D'],
		todayIso: '2026-06-15'
	});
	assert.equal(okRun.newlyArchived, 1);
	assert.equal(okRun.totalEntries, 1);
	assert.deepEqual(okRun.byBbl['1005260028'], [['Acru', 'Korean', 'R', '2025-08-15', '2026-06-15']]);
});

test('buildRoomLineage orders Somssi <- Acru <- Mermaid Mexicana <- Mermaid Oyster Bar and excludes co-tenant Dante', () => {
	const activeTenants = [
		{
			name: 'Dante',
			category: 'Italian',
			source: 'DOHMH',
			status: 'active',
			firstDate: '2020-06-19',
			lastDate: '2026-08-25',
			inspections: 19
		},
		{
			name: 'Somssi',
			category: 'Korean',
			source: 'DOHMH',
			status: 'active',
			firstDate: '2026-08-18',
			lastDate: '2026-08-18',
			inspections: 0,
			awaitingInspection: true
		}
	];
	const formerTenants = [
		{
			name: 'Caffe Dante',
			category: 'Restaurant (SLA Archive)',
			source: 'SLA_ARCHIVE',
			status: 'former',
			firstDate: '2015-01-29',
			lastDate: '2017-01-31',
			inspections: 0,
			bayNote: 'North store'
		},
		{
			name: 'Mermaid Mexicana',
			category: 'Restaurant (SLA Archive)',
			source: 'SLA_ARCHIVE',
			status: 'former',
			firstDate: '2022-05-04',
			lastDate: '2024-04-30',
			inspections: 0
		},
		{
			name: 'Mermaid Oyster Bar',
			category: 'Restaurant (SLA Archive)',
			source: 'SLA_ARCHIVE',
			status: 'former',
			firstDate: '2019-11-08',
			lastDate: '2021-11-30',
			inspections: 0,
			bayNote: 'South store',
			relocatedTo: {
				bbl: '1005260025',
				address: '188 Bleecker St',
				href: '/cluster/c-207/block/seg-58053/building/1005260025?tenant=Mermaid%20Oyster%20Bar',
				distanceM: 52,
				kind: 'nearby_move'
			}
		},
		{
			name: 'Mermaid Oyster Bar',
			category: 'Restaurant (Outdoor Dining Archive)',
			source: 'OPEN_RESTAURANTS',
			status: 'former',
			firstDate: '2022-01-18',
			lastDate: '2022-01-18',
			inspections: 0
		},
		{
			name: 'Acru',
			category: 'Korean restaurant',
			source: 'WEB_ARCHIVE',
			status: 'former',
			firstDate: '2024-01-01',
			lastDate: '2026-05-01',
			inspections: 0,
			replacedBy: 'Somssi'
		}
	];

	const lineage = buildRoomLineage({
		activeTenants,
		formerTenants,
		focusedTenantName: 'Somssi',
		coTenants: [activeTenants[0]]
	});

	assert.ok(lineage);
	assert.equal(lineage.scope, 'focused_tenant');
	assert.equal(lineage.earliestYear, 2019);
	assert.deepEqual(
		lineage.steps.map((s) => `${s.name} (${s.years})`),
		['Somssi (2026–)', 'Acru (2024–26)', 'Mermaid Mexicana (2022–24)', 'Mermaid Oyster Bar (2019–22)']
	);
	assert.deepEqual(
		lineage.chronologicalSteps.map((s) => s.name),
		['Mermaid Oyster Bar', 'Mermaid Mexicana', 'Acru', 'Somssi']
	);
	assert.equal(lineage.chronologicalSteps[0].relocatedTo?.kind, 'nearby_move');
	assert.equal(lineage.chronologicalSteps[0].relocatedTo?.bbl, '1005260025');
});
