import test from 'node:test';
import assert from 'node:assert/strict';
import {
	cleanStrayClosingParens,
	sortStoryBeatsNewestFirst,
	storyBeatSortKey
} from '../src/lib/buildingTimeline.ts';
import { parseFormerTenantLines } from '../src/lib/historicalTenants.ts';

test('cleanStrayClosingParens removes unmatched closing parens left by stripped citations while keeping valid parens', () => {
	assert.equal(
		cleanStrayClosingParens('Balthazar opened in SoHo by Keith McNally.)'),
		'Balthazar opened in SoHo by Keith McNally.'
	);
	assert.equal(
		cleanStrayClosingParens('April 1997 under restaurateur Keith McNally.) The establishment continues.'),
		'April 1997 under restaurateur Keith McNally. The establishment continues.'
	);
	assert.equal(
		cleanStrayClosingParens('Renovation of restaurant (La Pecora Bianca) completed ().'),
		'Renovation of restaurant (La Pecora Bianca) completed.'
	);
});

test('sortStoryBeatsNewestFirst orders Balthazar highlights strictly newest-first', () => {
	const raw = [
		{ year: 'April 1997', headline: 'Balthazar opened in SoHo by Keith McNally.)', tone: 'positive' },
		{ year: 'October 2014', headline: 'Balthazar signed a 10-year lease extension.', tone: 'neutral' },
		{ year: 'May 2021', headline: 'Landmarks Preservation Commission reviewed awning plans.', tone: 'neutral' },
		{ year: '1903', headline: '524 Broadway constructed by architect Arthur H. Bowditch.', tone: 'neutral' }
	];
	const sorted = sortStoryBeatsNewestFirst(raw);
	assert.deepEqual(
		sorted.map((b) => b.year),
		['May 2021', 'October 2014', 'April 1997', '1903']
	);
	assert.equal(sorted[2].headline, 'Balthazar opened in SoHo by Keith McNally.');
	assert.ok(storyBeatSortKey('Live 2026') > storyBeatSortKey('Sep 2026'));
	assert.ok(storyBeatSortKey('Sep 2026') > storyBeatSortKey('2005–2026'));
	assert.ok(storyBeatSortKey('May 2021') > storyBeatSortKey('October 2014'));
	assert.ok(storyBeatSortKey('Nov 2025') > storyBeatSortKey('2019–2025'));
});

test('parseFormerTenantLines rejects generic 1-word placeholders like Industrial while preserving real predecessors', () => {
	const raw = [
		'Summary prose here.',
		'FORMER: 1980-1996 | Industrial | Warehouse',
		'FORMER: 1980-1996 | Leather warehouse | Wholesale tannery | before Balthazar',
		'FORMER: 2012-2025 | Empire Cake | Bakery | before Luc\'s Pizzeria'
	].join('\n');
	const { formerTenants } = parseFormerTenantLines(raw);
	assert.deepEqual(
		formerTenants.map((t) => t.name),
		['Leather warehouse', 'Empire Cake']
	);
});
