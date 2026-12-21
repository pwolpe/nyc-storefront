import test from 'node:test';
import assert from 'node:assert/strict';
import {
	build80sTaxPhotoUrl,
	buildHistoricCandidateBbls,
	parseBblParts
} from '../src/lib/historicPhoto.ts';

test('parseBblParts and build80sTaxPhotoUrl format 10-digit BBL cleanly', () => {
	const parts = parseBblParts('1005530028');
	assert.deepEqual(parts, {
		clean: '1005530028',
		boro: '1',
		block: '00553',
		lot: '0028'
	});
	assert.equal(
		build80sTaxPhotoUrl('1005530028'),
		'https://80snyc.bdon.org/photos/1/00553/0028.jpg'
	);
	assert.equal(build80sTaxPhotoUrl('invalid'), null);
});

test('buildHistoricCandidateBbls prioritizes non-75xx tax lots ahead of condo billing lots', () => {
	const cands = buildHistoricCandidateBbls('1005537501', ['1005530028', '1005537502']);
	assert.equal(cands[0], '1005530028');
	assert.equal(cands[1], '1005537501');
});
