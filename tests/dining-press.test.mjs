import test from 'node:test';
import assert from 'node:assert/strict';
import {
	CONTEXT_DEV_SEARCH_URL,
	buildDiningPressQuery,
	hasLocationConflict,
	isSkippedChainName,
	lookupDiningPressLinks,
	matchesArticleTitleOrSlug,
	matchesEntitySlug,
	selectDiningPressLinks
} from '../src/lib/server/diningPress.ts';

test('selectDiningPressLinks always places NY Times first, dedupes per source, and picks Resy over OpenTable', () => {
	const raw = [
		{
			url: 'https://www.theinfatuation.com/new-york/reviews/via-carota',
			title: "There's always a wait at Via Carota, and it's always worth it",
			published_at: '2025-08-16T00:00:00.000Z'
		},
		{
			url: 'https://ny.eater.com/venue/12345/via-carota',
			title: 'Via Carota',
			published_at: null
		},
		{
			url: 'https://ny.eater.com/dining-report/412069/via-carota-nyc-italian-restaurant-review-west-village',
			title: 'Via Carota Serves the Best Tiramisu in NYC',
			published_at: '2026-06-10T00:00:00.000Z'
		},
		{
			url: 'https://www.newyorker.com/culture/tables-for-two/how-via-carota-quietly-became-new-yorks-most-perfect-restaurant',
			title: "How Via Carota Quietly Became New York's Most Perfect Restaurant",
			published_at: '2018-09-07T00:00:00.000Z'
		},
		{
			url: 'https://www.nytimes.com/2015/03/04/dining/restaurant-review-via-carota-in-the-west-village.html',
			title: 'Restaurant Review: Via Carota in the West Village',
			published_at: '2015-03-03T00:00:00.000Z'
		},
		{
			url: 'https://www.opentable.com/r/via-carota',
			title: 'Via Carota - New York, NY',
			published_at: null
		},
		{
			url: 'https://resy.com/cities/new-york-ny/venues/via-carota',
			title: 'Book Your Via Carota Reservation Now on Resy',
			published_at: null
		}
	];

	const { press, booking } = selectDiningPressLinks(raw, {
		name: 'Via Carota',
		borough: 'Manhattan'
	});

	assert.deepEqual(
		press.map((p) => p.source),
		['nytimes', 'infatuation', 'eater', 'newyorker']
	);
	assert.equal(press[0].label, 'NY Times');
	assert.equal(press[0].kindLabel, 'Review');
	assert.equal(press[0].publishedAt, '2015-03-03');
	// Eater Dining Report beats Eater Venue page
	assert.equal(press[2].kindLabel, 'Dining Report');
	assert.match(press[2].url, /dining-report/);
	// Resy beats OpenTable
	assert.deepEqual(booking, {
		source: 'resy',
		label: 'Resy',
		url: 'https://resy.com/cities/new-york-ny/venues/via-carota'
	});
});

test('handles diacritics and trailing qualifiers cleanly (Diljān, Echo Lake Bar)', () => {
	assert.equal(matchesEntitySlug('diljan', 'Diljān'), true);
	assert.equal(matchesEntitySlug('echo-lake-bar', 'Echo Lake'), true);
	assert.equal(matchesEntitySlug('teo', 'Toyo Ramen Bar'), false);
	assert.equal(matchesEntitySlug('joes-pizza', 'Jamaica Pizza'), false);
	assert.equal(
		matchesArticleTitleOrSlug(
			'Restaurant Review: Le Bernardin Holds On to Its Four Stars',
			'/2023/02/07/dining/le-bernardin-restaurant-review-pete-wells.html',
			'Le Bernardin'
		),
		true
	);
});

test('rejects 100% of noisy paginated archives, contributors, roundups, and wrong-borough lookalikes', () => {
	const noisy = [
		{
			url: 'https://www.theinfatuation.com/new-york/reviews?page=142',
			title: 'New York Restaurant Reviews - Page 142'
		},
		{
			url: 'https://www.theinfatuation.com/new-york/neighborhoods/queens?page=5',
			title: 'Queens - New York - Page 5'
		},
		{
			url: 'https://www.theinfatuation.com/contributor/will-hartman?page=24',
			title: 'Will Hartman - Contributor - The Infatuation - Page 24'
		},
		{
			url: 'https://www.theinfatuation.com/new-york/perfect-for/eating-at-the-bar?page=7',
			title: 'Eating At The Bar - New York - Page 7'
		},
		{
			url: 'https://www.theinfatuation.com/new-york/cuisines/bar?page=11',
			title: 'Bar - New York - Page 11'
		},
		{
			url: 'https://www.theinfatuation.com/new-york/reviews/teo',
			title: 'Teo - Review - Bushwick - New York'
		},
		{
			url: 'https://ny.eater.com/2016/12/27/14088512/the-top-restaurant-standbys-of-2016',
			title: 'The Top Restaurant Standbys of 2016'
		},
		{
			url: 'https://www.theinfatuation.com/new-york/guides/best-restaurants-greenwich-village',
			title: 'The 25 Best Restaurants In Greenwich Village - New York'
		},
		{
			url: 'https://resy.com/cities/chicago-il/venues/toyo-ramen-bar',
			title: 'Toyo Ramen Bar - Chicago'
		}
	];

	const { press, booking } = selectDiningPressLinks(noisy, {
		name: 'Toyo Ramen Bar',
		borough: 'Brooklyn'
	});
	assert.deepEqual(press, []);
	assert.equal(booking, null);
});

test('hasLocationConflict rejects wrong NYC borough or non-NYC city', () => {
	assert.equal(
		hasLocationConflict('Teo - Review - Bushwick - New York', 'https://www.theinfatuation.com/new-york/reviews/teo', 'Manhattan'),
		true
	);
	assert.equal(
		hasLocationConflict('Somssi - Review - Greenwich Village - New York', 'https://www.theinfatuation.com/new-york/reviews/somssi', 'Manhattan'),
		false
	);
	assert.equal(
		hasLocationConflict('Graciela - Chicago', 'https://www.opentable.com/r/graciela-chicago', 'Manhattan'),
		true
	);
});

test('skips national chains with zero network calls and never invokes scrape or highlights', async () => {
	assert.equal(isSkippedChainName('Dunkin'), true);
	assert.equal(isSkippedChainName('Starbucks Coffee'), true);
	assert.equal(isSkippedChainName('Via Carota'), false);

	let called = 0;
	const skipped = await lookupDiningPressLinks(
		{ name: "McDonald's", borough: 'Manhattan' },
		{
			apiKey: 'test-key',
			fetchImpl: async () => {
				called++;
				throw new Error('Should not fetch for chain');
			}
		}
	);
	assert.equal(called, 0);
	assert.equal(skipped.skippedChain, true);
	assert.deepEqual(skipped.press, []);

	// Verify live lookup strictly hits /v1/search with no scrape/highlights and resolves booking fallback
	const calls = [];
	const res = await lookupDiningPressLinks(
		{ name: 'Somssi', borough: 'Manhattan', category: 'Food & Drink' },
		{
			apiKey: 'test-key',
			fetchImpl: async (url, init) => {
				const body = JSON.parse(String(init?.body || '{}'));
				calls.push({ url: String(url), body });
				if (calls.length === 1) {
					return new Response(
						JSON.stringify({
							results: [
								{
									url: 'https://www.theinfatuation.com/new-york/reviews/somssi',
									title: 'Somssi is a bistro for the bistro fatigued - Review - New York',
									published_at: '2026-08-18T00:00:00.000Z'
								},
								{
									url: 'https://www.nytimes.com/2026/09/08/dining/restaurant-review-somssi-nyc.html',
									title: 'Restaurant Review: Somssi in New York',
									published_at: '2026-09-08T00:00:00.000Z'
								}
							]
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({
						results: [
							{
								url: 'https://resy.com/cities/new-york-ny/venues/somssi',
								title: 'Book Your Somssi Reservation Now on Resy'
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
		}
	);

	assert.equal(calls.length, 2);
	for (const c of calls) {
		assert.equal(c.url, CONTEXT_DEV_SEARCH_URL);
		assert.equal('highlights' in c.body, false);
	}
	assert.deepEqual(
		res.press.map((p) => p.source),
		['nytimes', 'infatuation']
	);
	assert.equal(res.booking?.label, 'Resy');
	assert.equal(buildDiningPressQuery({ name: 'Diljān', borough: 'Brooklyn', category: 'Bakery' }), '"Diljān" Brooklyn New York bakery review');
});
