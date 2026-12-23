import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	DATA_SOURCES,
	ABOUT_GROUP_META,
	TRUST_TIER_META,
	getAboutDatasetGroups,
	isValidSourceId,
	sourceDatasetUrl,
	sourceForTenantRecord,
	sourcesForLiveSignal
} from '../src/lib/dataSources.ts';

function walkSvelteFiles(dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkSvelteFiles(full, out);
		else if (entry.isFile() && entry.name.endsWith('.svelte')) out.push(full);
	}
	return out;
}

test('DATA_SOURCES entries have valid metadata, trust tiers, and portal URLs', () => {
	const entries = Object.values(DATA_SOURCES);
	assert.ok(entries.length >= 35, 'expected at least 35 canonical sources');

	for (const def of entries) {
		assert.equal(def.id in DATA_SOURCES, true);
		assert.ok(def.name.trim().length > 2, `${def.id} missing name`);
		assert.ok(def.shortName.trim().length > 1, `${def.id} missing shortName`);
		assert.ok(def.agency.trim().length > 1, `${def.id} missing agency`);
		assert.ok(def.cadence.trim().length > 1, `${def.id} missing cadence`);
		assert.ok(def.trustTier in TRUST_TIER_META, `${def.id} invalid trustTier`);

		if (def.datasetId) {
			assert.match(def.datasetId, /^[a-z0-9]{4}-[a-z0-9]{4}$/, `${def.id} invalid Socrata 4x4`);
			const url = sourceDatasetUrl(def);
			if (def.portal === 'ny') {
				assert.equal(url, `https://data.ny.gov/d/${def.datasetId}`);
			} else {
				assert.equal(url, `https://data.cityofnewyork.us/d/${def.datasetId}`);
			}
		}
	}
});

test('getAboutDatasetGroups keeps all 5 /about groups populated and interpolates dofYear', () => {
	const groups = getAboutDatasetGroups(2025);
	assert.equal(groups.length, ABOUT_GROUP_META.length);
	for (const g of groups) {
		assert.ok(g.items.length >= 4, `group ${g.key} unexpectedly sparse`);
		for (const item of g.items) {
			assert.equal(isValidSourceId(item.id), true);
			assert.ok(!item.label.includes('{dofYear}'), `unreplaced {dofYear} in ${item.id}`);
		}
	}
	const dofChip = groups[0].items.find((i) => i.id === 'dof_storefronts');
	assert.ok(dofChip && dofChip.label.includes('2019–2025'));
});

test('sourceForTenantRecord and sourcesForLiveSignal map upstream tags to valid SourceIds', () => {
	assert.equal(sourceForTenantRecord('DOHMH'), 'dohmh_inspections');
	assert.equal(sourceForTenantRecord('DCWP'), 'dcwp_businesses');
	assert.equal(sourceForTenantRecord('SLA'), 'sla');
	assert.equal(sourceForTenantRecord('SLA_ARCHIVE'), 'sla_archive');
	assert.equal(sourceForTenantRecord('LIVE_PLACES'), 'google_places');
	assert.equal(sourceForTenantRecord('OPEN_RESTAURANTS'), 'open_restaurants');
	assert.equal(sourceForTenantRecord('SIDEWALK_CAFE'), 'sidewalk_cafes');

	assert.deepEqual(sourcesForLiveSignal(['MARSHAL']), ['marshal_evictions']);
	assert.deepEqual(sourcesForLiveSignal(['DOB', 'SLA']), ['dob_permits', 'sla']);
	assert.deepEqual(sourcesForLiveSignal(['GOOGLE_PLACES', 'USER_PHOTO']), [
		'google_places',
		'community_checkin'
	]);
});

test('all static data-cite, data-cite-scope, and use:cite references across src/ use valid SourceIds', () => {
	const files = walkSvelteFiles(path.resolve('src'));
	assert.ok(files.length > 10);

	const badRefs = [];
	const attrRe = /\bdata-cite(?:-scope)?="([^"]+)"/g;
	const actionSourceRe = /\buse:cite=\{\{[\s\S]*?\bsource:\s*'([a-z0-9_]+)'/g;

	for (const file of files) {
		const text = fs.readFileSync(file, 'utf8');
		let m;
		while ((m = attrRe.exec(text)) !== null) {
			const val = m[1].trim();
			if (!val || val === '1' || val === 'true' || val.includes('{')) continue;
			for (const token of val.split(/[,\s]+/).filter(Boolean)) {
				if (!isValidSourceId(token)) {
					badRefs.push(`${path.relative(process.cwd(), file)}: unknown data-cite "${token}"`);
				}
			}
		}
		while ((m = actionSourceRe.exec(text)) !== null) {
			const token = m[1];
			if (!isValidSourceId(token)) {
				badRefs.push(`${path.relative(process.cwd(), file)}: unknown use:cite source "${token}"`);
			}
		}
	}

	assert.deepEqual(badRefs, []);
});
