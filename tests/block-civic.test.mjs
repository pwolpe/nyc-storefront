import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
	buildCivicPills,
	cleanOrgDisplayName,
	extractBlockAssociationName,
	formatOpenStreetDays,
	summarizeBlockCivicForPrompt
} from '../src/lib/blockCivic.ts';

test('extractBlockAssociationName keeps real associations and rejects generic party titles', () => {
	assert.equal(
		extractBlockAssociationName('Greene Avenue Block Association Block Party'),
		'Greene Avenue Block Association'
	);
	assert.equal(
		extractBlockAssociationName('Summer Fun with 3rd Decatur Street Block Association'),
		'3rd Decatur Street Block Association'
	);
	assert.equal(
		extractBlockAssociationName('80th Anniversary of 300 Halsey St. Block Association'),
		'300 Halsey St. Block Association'
	);
	assert.equal(
		extractBlockAssociationName('Hancock Neighborhood Association Block Party 2024'),
		'Hancock Neighborhood Association'
	);
	assert.equal(extractBlockAssociationName('HELLO SUMMER 2024'), null);
	assert.equal(extractBlockAssociationName('34th street block party'), null);
	assert.equal(extractBlockAssociationName('Annual Block Party'), null);
	assert.equal(extractBlockAssociationName('Block Association Block Party'), null);
});

test('cleanOrgDisplayName unwraps DBA/AKA names and normalizes casing', () => {
	assert.equal(cleanOrgDisplayName('RDK Restaurant Corp dba Bistro Les Amis'), 'Bistro Les Amis');
	assert.equal(
		cleanOrgDisplayName('Chinatown District Management Association, Inc. (aka Chinatown BID)'),
		'Chinatown BID'
	);
	assert.equal(cleanOrgDisplayName('MONTAGUE ST BID'), 'Montague St BID');
	assert.equal(cleanOrgDisplayName('il Buco'), 'il Buco');
});

test('formatOpenStreetDays formats day lists concisely', () => {
	assert.equal(formatOpenStreetDays('fri,sat,sun'), 'Fri–Sun');
	assert.equal(formatOpenStreetDays('sat,sun'), 'Sat–Sun');
	assert.equal(formatOpenStreetDays('mon,tue,wed,thu,fri'), 'Weekdays');
	assert.equal(formatOpenStreetDays('mon,tue,wed,thu,fri,sat,sun'), 'Daily');
	assert.equal(formatOpenStreetDays('sun'), 'Sun');
});

test('buildCivicPills stays empty when no data and caps at 2 understated pills', () => {
	assert.deepEqual(buildCivicPills(null), []);
	assert.deepEqual(buildCivicPills({}), []);
	assert.deepEqual(buildCivicPills({ blockParty: { years: 1, latestYear: 2024 } }), []);

	const pills = buildCivicPills({
		openStreet: { org: 'Lower East Side Partnership', days: 'Sat–Sun', kind: 'community' },
		blockParty: { years: 5, latestYear: 2025, association: 'Orchard Block Association' },
		farmersMarket: { name: 'LES Farmstand', latestYear: 2025 }
	});
	assert.equal(pills.length, 2);
	assert.equal(pills[0].source, 'open_streets');
	assert.equal(pills[0].label, 'Open Street · Lower East Side Partnership');
	assert.equal(pills[1].source, 'permitted_events');
	assert.equal(pills[1].label, 'Orchard Block Association');

	const summary = summarizeBlockCivicForPrompt({
		openStreet: { org: 'Kettle of Fish', days: 'Fri–Sun', kind: 'community' }
	});
	assert.ok(summary && summary.includes('Kettle of Fish') && summary.includes('Fri–Sun'));
});

test('static/data/nyc-block-civic.json ships valid block-level civic context', () => {
	const filePath = path.join(process.cwd(), 'static/data/nyc-block-civic.json');
	const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
	assert.ok(raw.counts.totalBlocks >= 350, `expected >=350 civic blocks, got ${raw.counts.totalBlocks}`);
	assert.ok(raw.counts.openStreetBlocks >= 150);
	assert.ok(raw.counts.blockPartyBlocks >= 150);
	assert.ok(raw.counts.namedAssociations >= 25);
	for (const [segId, info] of Object.entries(raw.bySegment)) {
		assert.match(segId, /^seg-\d+$/);
		assert.ok(
			info.openStreet || info.blockParty || info.farmersMarket || info.streetFair,
			`empty entry for ${segId}`
		);
	}
});
