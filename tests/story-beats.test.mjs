import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildRoomLineage,
	cleanStrayClosingParens,
	isEligibleLineageFormer,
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
		'FORMER: 2012-2025 | Empire Cake | Bakery | before Luc\'s Pizzeria',
		'2007-2009 | Nooch Restaurant | Restaurant | before Bobwhite Counter'
	].join('\n');
	const { body, formerTenants } = parseFormerTenantLines(raw);
	assert.equal(body, 'Summary prose here.');
	assert.deepEqual(
		formerTenants.map((t) => t.name),
		['Leather warehouse', 'Empire Cake', 'Nooch Restaurant']
	);
});

test('isEligibleLineageFormer & buildRoomLineage include named OATH bakeries (Lulu Cake Boutique) + web-discovered Empire Cake while excluding landlord/contractor LLCs', () => {
	const lulu = {
		name: 'Lulu Cake Boutique',
		category: 'Cafe / Bakery',
		source: 'OATH',
		status: 'former',
		firstDate: '2011-07-25',
		lastDate: '2011-07-25',
		inspections: 0,
		address: '112 8th Ave'
	};
	const empire = {
		name: 'Empire Cake',
		category: 'Bakery',
		source: 'WEB_ARCHIVE',
		status: 'former',
		firstDate: '2012-01-01',
		lastDate: '2025-12-31',
		inspections: 0,
		address: '112 8th Ave',
		replacedBy: "Luc's Pizzeria"
	};
	const landlord = {
		name: '104 Eighth Ave Realty LLC',
		category: 'Commercial',
		source: 'OATH',
		status: 'former',
		firstDate: '2018-01-01',
		lastDate: '2018-01-01',
		inspections: 0,
		address: '112 8th Ave'
	};
	const lucs = {
		name: "Luc's Pizzeria",
		category: 'Pizza',
		source: 'DOHMH',
		status: 'active',
		awaitingInspection: true,
		firstDate: null,
		lastDate: null,
		inspections: 0,
		address: '112 8th Ave'
	};

	assert.equal(isEligibleLineageFormer(lulu, true), true);
	assert.equal(isEligibleLineageFormer(empire, true), true);
	assert.equal(isEligibleLineageFormer(landlord, true), false);

	const lineage = buildRoomLineage({
		activeTenants: [lucs],
		formerTenants: [landlord, lulu, empire],
		isExactSpace: true
	});
	assert.ok(lineage, 'Room lineage should build for bakery -> pizzeria transition');
	assert.deepEqual(
		lineage.chronologicalSteps.map((s) => s.name),
		['Lulu Cake Boutique', 'Empire Cake', "Luc's Pizzeria"]
	);

	// Active tenant OATH spelling variant ("Balthazar-Baker" vs active "Balthazar") must not appear as former predecessor
	const balthazarLineage = buildRoomLineage({
		activeTenants: [
			{
				name: 'Balthazar',
				category: 'French',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2020-01-01',
				lastDate: '2026-11-10',
				inspections: 8,
				address: '80 Spring St'
			}
		],
		formerTenants: [
			{
				name: 'Balthazar-Baker',
				category: 'Storefront Business',
				source: 'OATH',
				status: 'former',
				firstDate: '2022-12-17',
				lastDate: '2022-12-18',
				inspections: 0,
				address: '80 Spring St'
			},
			{
				name: 'Tannery / Industrial Space',
				category: 'Wholesale',
				source: 'WEB_ARCHIVE',
				status: 'former',
				firstDate: '1980-01-01',
				lastDate: '1996-12-31',
				inspections: 0,
				address: '80 Spring St'
			}
		],
		isExactSpace: true
	});
	assert.ok(balthazarLineage);
	assert.deepEqual(
		balthazarLineage.chronologicalSteps.map((s) => s.name),
		['Tannery / Industrial Space', 'Balthazar']
	);
});
