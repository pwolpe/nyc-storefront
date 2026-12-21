import test from 'node:test';
import assert from 'node:assert/strict';
import {
	addressMatchesBuildingFrontages,
	cleanArchiveBusinessName,
	parseFormerTenantLines
} from '../src/lib/historicalTenants.ts';

test('addressMatchesBuildingFrontages matches exact side of street and rejects across-the-street numbers', () => {
	const frontages = ['311 West 24 Street', '230 9 AVENUE', '236 9 AVENUE', '240 9 AVENUE'];

	assert.equal(addressMatchesBuildingFrontages('230 9TH AVENUE', frontages), true);
	assert.equal(addressMatchesBuildingFrontages('230 NINTH AVE', frontages), true);
	assert.equal(addressMatchesBuildingFrontages('240 9th St', frontages), false);
	// Across the street (odd numbers on west side of 9th Ave) must NEVER match
	assert.equal(addressMatchesBuildingFrontages('231 9TH AVENUE', frontages), false);
	assert.equal(addressMatchesBuildingFrontages('235 9TH AVENUE', frontages), false);
	// Small frontage range overlaps
	assert.equal(addressMatchesBuildingFrontages('230-232 9TH AVE', frontages), true);
});

test('cleanArchiveBusinessName preserves short iconic names like Co. and strips corporate boilerplate', () => {
	assert.equal(cleanArchiveBusinessName('CO', 'CO PIZZA LLC'), 'Co.');
	assert.equal(cleanArchiveBusinessName('GRAND SICHUAN INTL INC', null), 'Grand Sichuan Intl');
	assert.equal(cleanArchiveBusinessName('N/A', 'OXFORD CLEANERS CORP.'), 'Oxford Cleaners');
});

test('parseFormerTenantLines extracts FORMER records and strips them from prose', () => {
	const raw = [
		'Shukette operates in the lively Chelsea space formerly home to Co.',
		'FORMER: 2009-2019 | Co. | Pizza restaurant',
		'FORMER: 2006 | Oxford Cleaners | Dry cleaner'
	].join('\n');

	const { body, formerTenants } = parseFormerTenantLines(raw);
	assert.equal(body, 'Shukette operates in the lively Chelsea space formerly home to Co.');
	assert.equal(formerTenants.length, 2);
	assert.deepEqual(formerTenants[0], {
		name: 'Co.',
		category: 'Pizza restaurant',
		firstDate: '2009-01-01',
		lastDate: '2019-12-31'
	});
	assert.equal(formerTenants[1].firstDate, '2006-01-01');
	assert.equal(formerTenants[1].lastDate, '2006-12-31');
});
