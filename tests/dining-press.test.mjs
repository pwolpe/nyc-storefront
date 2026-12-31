import test from 'node:test';
import assert from 'node:assert/strict';
import {
	BAR_PRESS_DOMAIN,
	CONTEXT_DEV_SEARCH_URL,
	buildDiningPressQuery,
	classifyInstagramCandidate,
	hasLocationConflict,
	isBarLikeVenue,
	isSkippedChainName,
	lookupDiningPressLinks,
	matchesArticleTitleOrSlug,
	matchesCompactVenueSlug,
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

test('SevenRooms matches NYC slugs and rejects non-NYC outposts; OpenTable supports legacy top-level slugs', () => {
	assert.equal(matchesCompactVenueSlug('carbonenyc', 'Carbone'), true);
	assert.equal(matchesCompactVenueSlug('carbonelv', 'Carbone'), false);
	assert.equal(matchesCompactVenueSlug('carbonedallas', 'Carbone'), false);
	assert.equal(matchesCompactVenueSlug('carboneriyadh', 'Carbone'), false);

	const carboneRows = [
		{ url: 'https://www.sevenrooms.com/reservations/carbonelv', title: 'Reservation at Carbone Las Vegas' },
		{ url: 'https://www.sevenrooms.com/explore/carbonedallas/reservations/create/search?date=2026-11-27', title: 'Carbone Dallas' },
		{ url: 'https://www.sevenrooms.com/reservations/carboneriviera', title: 'Reservation at Carbone Riviera' },
		{ url: 'https://www.sevenrooms.com/explore/carbonenyc/reservations/create/search?date=2026-12-31', title: 'Carbone New York' }
	];
	const { booking: srBooking } = selectDiningPressLinks(carboneRows, { name: 'Carbone', borough: 'Manhattan' });
	assert.deepEqual(srBooking, {
		source: 'sevenrooms',
		label: 'SevenRooms',
		url: 'https://www.sevenrooms.com/reservations/carbonenyc'
	});

	// OpenTable legacy top-level slug (e.g. Pastis)
	const { booking: otBooking } = selectDiningPressLinks(
		[
			{ url: 'https://www.opentable.com/new-york-restaurant-listings', title: 'Pastis NYC' },
			{ url: 'https://www.opentable.com/pastis', title: 'Pastis Restaurant - New York, NY' }
		],
		{ name: 'Pastis', borough: 'Manhattan' }
	);
	assert.deepEqual(otBooking, {
		source: 'opentable',
		label: 'OpenTable',
		url: 'https://www.opentable.com/pastis'
	});
});

test('Punch matches cocktail bar features only for bar-like venues and rejects paginated archives', async () => {
	assert.equal(isBarLikeVenue('Superbueno', 'Cocktail Bar'), true);
	assert.equal(isBarLikeVenue('Echo Lake Bar', 'Food & Drink'), true);
	assert.equal(isBarLikeVenue('Via Carota', 'Italian'), false);

	const rows = [
		{ url: 'https://punchdrink.com/articles/worlds-50-best-cocktail-bars-2025/', title: "The World's 50 Best Cocktail Bars - PUNCH" },
		{ url: 'https://punchdrink.com/article/high-concept/page/2/', title: 'Superbueno - Page 2 - PUNCH' },
		{ url: 'https://punchdrink.com/articles/vodka-soda-superbueno-cocktail/', title: "A Vodka-Soda That's Anything But Basic - PUNCH", published_at: '2023-07-28T00:00:00.000Z' },
		{ url: 'https://www.nytimes.com/2023/04/12/dining/drinks/superbueno-east-village-agave-mexican-american-bar.html', title: 'Superbueno, in the East Village, Wants to Redefine Mexican-American Bars', published_at: '2023-04-12T00:00:00.000Z' }
	];
	const { press } = selectDiningPressLinks(rows, { name: 'Superbueno', borough: 'Manhattan' });
	assert.deepEqual(
		press.map((p) => p.source),
		['nytimes', 'punch']
	);
	assert.equal(press[1].label, 'Punch');

	// Verify lookupDiningPressLinks only includes punchdrink.com for bar-like venues
	const seenDomains = [];
	const mockFetch = async (_u, init) => {
		const body = JSON.parse(String(init?.body || '{}'));
		seenDomains.push(body.index?.includeDomains || []);
		return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	};
	await lookupDiningPressLinks({ name: 'Via Carota', borough: 'Manhattan', category: 'Italian' }, { apiKey: 'k', fetchImpl: mockFetch });
	await lookupDiningPressLinks({ name: 'Superbueno', borough: 'Manhattan', category: 'Cocktail Bar' }, { apiKey: 'k', fetchImpl: mockFetch });
	assert.equal(seenDomains[0].includes(BAR_PRESS_DOMAIN), false);
	assert.equal(seenDomains[1].includes(BAR_PRESS_DOMAIN), true);
});

test('Instagram profile fallback matches clean handles and rejects reels, posts, and wrong places', () => {
	assert.equal(
		classifyInstagramCandidate({ url: 'https://www.instagram.com/diljanbakery/', title: 'Diljān (@diljanbakery) · New York, NY' }, 'Diljān', 'Brooklyn'),
		'https://www.instagram.com/diljanbakery/'
	);
	assert.equal(
		classifyInstagramCandidate({ url: 'https://www.instagram.com/reel/DfktXr0BMCS/', title: 'Diljan Bakery' }, 'Diljān', 'Brooklyn'),
		null
	);
	assert.equal(
		classifyInstagramCandidate({ url: 'https://www.instagram.com/p/DSkmBHhESTU/', title: 'Diljan Bakery' }, 'Diljān', 'Brooklyn'),
		null
	);
	assert.equal(
		classifyInstagramCandidate({ url: 'https://www.instagram.com/popular/diljan-bakery-brooklyn-menu/', title: 'Diljan Bakery' }, 'Diljān', 'Brooklyn'),
		null
	);
	assert.equal(
		classifyInstagramCandidate({ url: 'https://www.instagram.com/randomfoodie/', title: 'Foodie NYC' }, 'Diljān', 'Brooklyn'),
		null
	);
});

test('former restaurants return archive press only and never run booking or Instagram lookups', async () => {
	const calls = [];
	const res = await lookupDiningPressLinks(
		{ name: 'Uncle Boons', borough: 'Manhattan', category: 'Thai', isFormer: true, needInstagram: true },
		{
			apiKey: 'test-key',
			fetchImpl: async (_u, init) => {
				const body = JSON.parse(String(init?.body || '{}'));
				calls.push(body);
				return new Response(
					JSON.stringify({
						results: [
							{
								url: 'https://www.nytimes.com/2013/08/21/dining/reviews/restaurant-review-uncle-boons-in-nolita.html',
								title: 'Restaurant Review: Uncle Boons in NoLita',
								published_at: '2013-08-20T00:00:00.000Z'
							},
							{
								url: 'https://resy.com/cities/new-york-ny/venues/uncle-boons',
								title: 'Uncle Boons on Resy'
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
		}
	);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].index.includeDomains.includes('resy.com'), false);
	assert.equal(calls[0].index.includeDomains.includes('instagram.com'), false);
	assert.deepEqual(res.press.map((p) => p.source), ['nytimes']);
	assert.equal(res.booking, null);
	assert.equal(res.instagram, null);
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

	// Verify live lookup strictly hits /v1/search with no scrape/highlights and resolves booking + Instagram fallback
	const calls = [];
	const res = await lookupDiningPressLinks(
		{ name: 'Somssi', borough: 'Manhattan', category: 'Food & Drink', needInstagram: true },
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
				if (calls.length === 2) {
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
				return new Response(
					JSON.stringify({
						results: [
							{
								url: 'https://www.instagram.com/somssinyc/',
								title: 'Somssi (@somssinyc) · New York, NY'
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
		}
	);

	assert.equal(calls.length, 3);
	for (const c of calls) {
		assert.equal(c.url, CONTEXT_DEV_SEARCH_URL);
		assert.equal('highlights' in c.body, false);
	}
	assert.deepEqual(
		res.press.map((p) => p.source),
		['nytimes', 'infatuation']
	);
	assert.equal(res.booking?.label, 'Resy');
	assert.equal(res.instagram, 'https://www.instagram.com/somssinyc/');
	assert.equal(buildDiningPressQuery({ name: 'Diljān', borough: 'Brooklyn', category: 'Bakery' }), '"Diljān" Brooklyn New York bakery review');
});
