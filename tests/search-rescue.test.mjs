import test from 'node:test';
import assert from 'node:assert/strict';
import {
	boundedLevenshtein,
	matchLocalClustersFuzzy,
	normalizeNycAddressTypos,
	tokenSimilarity
} from '../src/lib/searchRescue.ts';

test('normalizeNycAddressTypos fixes common NYC street and neighborhood misspellings while preserving casing', () => {
	assert.deepEqual(normalizeNycAddressTypos('52 gansevort'), {
		normalized: '52 gansevoort',
		changed: true
	});
	assert.deepEqual(normalizeNycAddressTypos('188 Bleeker St'), {
		normalized: '188 Bleecker St',
		changed: true
	});
	assert.deepEqual(normalizeNycAddressTypos('79 macdugal st'), {
		normalized: '79 macdougal st',
		changed: true
	});
	assert.deepEqual(normalizeNycAddressTypos('Greenwhich Village'), {
		normalized: 'Greenwich Village',
		changed: true
	});
	assert.deepEqual(normalizeNycAddressTypos('80 Spring St'), {
		normalized: '80 Spring St',
		changed: false
	});
});

test('matchLocalClustersFuzzy rescues misspelled neighborhoods and streets in 0ms while keeping exact matches first', () => {
	const clusters = [
		{
			name: 'West Village: Hudson St & Bleecker St',
			borough: 'Manhattan',
			neighborhoods: ['West Village', 'Greenwich Village'],
			top_streets: ['Bleecker St', 'Hudson St', 'Gansevoort St'],
			total_storefronts: 210
		},
		{
			name: 'Williamsburg: Bedford Ave & Berry St',
			borough: 'Brooklyn',
			neighborhoods: ['Williamsburg'],
			top_streets: ['Bedford Ave', 'N 7th St'],
			total_storefronts: 320
		},
		{
			name: 'Greenwich Village: 6th Ave & MacDougal St',
			borough: 'Manhattan',
			neighborhoods: ['Greenwich Village'],
			top_streets: ['MacDougal St', '6th Ave'],
			total_storefronts: 190
		}
	];

	// Known dictionary typos
	const bleeker = matchLocalClustersFuzzy('bleeker', clusters);
	assert.equal(bleeker[0]?.c.name, 'West Village: Hudson St & Bleecker St');
	assert.equal(bleeker[0]?.matchedStreet, 'Bleecker St');

	const gansevort = matchLocalClustersFuzzy('gansevort', clusters);
	assert.equal(gansevort[0]?.c.name, 'West Village: Hudson St & Bleecker St');

	// General Levenshtein typos NOT in the dictionary (e.g. "wiliamsburgg", "bedfrd")
	const williams = matchLocalClustersFuzzy('wiliamsburgg', clusters);
	assert.equal(williams[0]?.c.name, 'Williamsburg: Bedford Ave & Berry St');
	assert.equal(williams[0]?.fuzzyCorrected, true);

	// Exact match stays untouched and not flagged fuzzy
	const exact = matchLocalClustersFuzzy('Williamsburg', clusters);
	assert.equal(exact[0]?.c.name, 'Williamsburg: Bedford Ave & Berry St');
	assert.equal(exact[0]?.fuzzyCorrected, false);

	// Gibberish returns empty (zero slop)
	assert.deepEqual(matchLocalClustersFuzzy('zxqwkjhgf', clusters), []);
	assert.equal(boundedLevenshtein('bleecker', 'bleeker', 2), 1);
	assert.ok(tokenSimilarity('macdougal', 'macdugal') > 0.85);
});
