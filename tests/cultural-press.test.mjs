import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCulturalVenueKind, isSkippedCulturalChain } from '../src/lib/culturalVenues.ts';
import {
	buildCulturalPressQuery,
	getCulturalDomainsForKind,
	lookupCulturalPressLinks,
	selectCulturalPressLinks
} from '../src/lib/server/culturalPress.ts';
import { CONTEXT_DEV_SEARCH_URL } from '../src/lib/server/diningPress.ts';

test('classifyCulturalVenueKind separates cultural venues from nested dining rooms and chains', () => {
	assert.equal(classifyCulturalVenueKind({ name: 'Yu & Me Books', category: 'Coffee/Tea' }), 'bookstore');
	assert.equal(classifyCulturalVenueKind({ name: 'Village Vanguard', category: 'American' }), 'music');
	assert.equal(classifyCulturalVenueKind({ name: 'Metrograph', category: 'Food & Drink' }), 'cinema');
	assert.equal(classifyCulturalVenueKind({ name: 'David Zwirner', primaryType: 'art_gallery' }), 'gallery');
	assert.equal(classifyCulturalVenueKind({ name: 'Comedy Cellar', category: 'Nightlife' }), 'comedy');
	assert.equal(classifyCulturalVenueKind({ name: 'Generation Records' }), 'records');

	// Nested restaurants stay in Dining mode!
	assert.equal(classifyCulturalVenueKind({ name: 'The Commissary At Metrograph', category: 'New American' }), null);
	// Non-cultural false positives rejected
	assert.equal(classifyCulturalVenueKind({ name: 'Gallery Hair Salon', category: 'Beauty Salon' }), null);
	assert.equal(classifyCulturalVenueKind({ name: 'Barnes & Noble', primaryType: 'book_store' }), null);
	assert.equal(isSkippedCulturalChain('AMC Lincoln Square 13'), true);
});

test('multi-location galleries tie-break Artforum Artguide by exact street address and dynamically rank fresh news above NYT topic', () => {
	const raw = [
		{
			url: 'https://www.artforum.com/venue/miguel-abreu-gallery-orchard-street/',
			title: 'Miguel Abreu Gallery | Orchard Street'
		},
		{
			url: 'https://www.artforum.com/venue/miguel-abreu-gallery-eldridge-street/',
			title: 'Miguel Abreu Gallery | Eldridge Street'
		},
		{
			url: 'https://www.nytimes.com/topic/miguel-abreu-gallery',
			title: 'Miguel Abreu Gallery'
		},
		{
			url: 'https://www.artforum.com/news/miguel-abreu-gallery-expands-eldridge-12345/',
			title: 'Miguel Abreu Gallery Expands on Eldridge Street',
			published_at: '2026-05-12T00:00:00.000Z'
		}
	];

	const { schedule, press } = selectCulturalPressLinks(
		raw,
		{
			name: 'Miguel Abreu Gallery',
			venueKind: 'gallery',
			borough: 'Manhattan',
			address: '88 Eldridge St'
		},
		2026
	);

	// Street-matched Eldridge St venue beats Orchard St!
	assert.equal(schedule?.label, 'Artforum');
	assert.equal(schedule?.url, 'https://www.artforum.com/venue/miguel-abreu-gallery-eldridge-street');
	// Fresh 2026 Artforum News dynamically outranks generic NYT Topic archive!
	assert.deepEqual(
		press.map((p) => p.label),
		['Artforum News', 'NY Times']
	);
	assert.ok(press[0].usefulnessScore > press[1].usefulnessScore);
});

test('indie cinemas surface Screen Slate as live schedule and reject links.newyorker.com tracking redirects', () => {
	const raw = [
		{
			url: 'https://links.newyorker.com/u/click?_t=9a84f632c984499f97f4fb666cbf1db1',
			title: 'Film Forum'
		},
		{
			url: 'https://www.screenslate.com/venues/film-forum',
			title: 'Film Forum | NYC Film Screenings & Showtimes'
		},
		{
			url: 'https://en.wikipedia.org/wiki/Film_Forum',
			title: 'Film Forum'
		},
		{
			url: 'https://www.nytimes.com/2026/02/23/movies/film-forum-tabitha-jackson.html',
			title: 'From Sundance Director to Head of Film Forum',
			published_at: '2026-02-23T00:00:00.000Z'
		}
	];

	const { schedule, press } = selectCulturalPressLinks(
		raw,
		{ name: 'Film Forum', venueKind: 'cinema', borough: 'Manhattan' },
		2026
	);
	assert.equal(schedule?.label, 'Screen Slate');
	assert.equal(schedule?.url, 'https://www.screenslate.com/venues/film-forum');
	assert.deepEqual(
		press.map((p) => p.source),
		['nytimes', 'wikipedia']
	);
});

test('music venues pick BrooklynVegan Shows (rejecting /past_events) and filter unrelated Wikipedia person pages', () => {
	const raw = [
		{
			url: 'https://nyc-shows.brooklynvegan.com/venues/village-vanguard/past_events',
			title: 'Village Vanguard, Past Events'
		},
		{
			url: 'https://nyc-shows.brooklynvegan.com/venues/village-vanguard',
			title: 'Village Vanguard, Upcoming Events'
		},
		{
			url: 'https://en.wikipedia.org/wiki/Max_Gordon_(Village_Vanguard_founder)',
			title: 'Max Gordon (Village Vanguard founder)'
		},
		{
			url: 'https://en.wikipedia.org/wiki/Village_Vanguard',
			title: 'Village Vanguard'
		},
		{
			url: 'https://www.nytimes.com/topic/village-vanguard',
			title: 'Village Vanguard'
		}
	];

	const { schedule, press } = selectCulturalPressLinks(
		raw,
		{ name: 'Village Vanguard', venueKind: 'music', borough: 'Manhattan' },
		2026
	);
	assert.equal(schedule?.label, 'BrooklynVegan Shows');
	assert.equal(schedule?.url, 'https://nyc-shows.brooklynvegan.com/venues/village-vanguard');
	assert.equal(
		press.some((p) => p.url.includes('Max_Gordon')),
		false
	);
	assert.equal(
		press.some((p) => p.url === 'https://en.wikipedia.org/wiki/Village_Vanguard'),
		true
	);
});

test('former shuttered cultural venues omit live schedules and dynamically rank closure retrospectives first', () => {
	const raw = [
		{
			url: 'https://www.screenslate.com/venues/st-marks-bookshop',
			title: "St. Mark's Bookshop"
		},
		{
			url: 'https://en.wikipedia.org/wiki/St._Mark%27s_Bookshop',
			title: "St. Mark's Bookshop"
		},
		{
			url: 'https://www.newyorker.com/books/page-turner/what-went-wrong-at-st-marks-bookshop',
			title: "What Went Wrong at St. Mark's Bookshop",
			published_at: '2016-02-12T00:00:00.000Z'
		},
		{
			url: 'https://www.nytimes.com/2023/11/22/books/bob-contant-dead.html',
			title: "Bob Contant, St. Mark's Bookshop Co-Founder, Is Dead",
			published_at: '2023-11-22T00:00:00.000Z'
		}
	];

	const { schedule, press } = selectCulturalPressLinks(
		raw,
		{ name: "St. Mark's Bookshop", venueKind: 'bookstore', borough: 'Manhattan', isFormer: true },
		2026
	);
	assert.equal(schedule, null);
	assert.deepEqual(
		press.map((p) => p.source),
		['nytimes', 'newyorker', 'wikipedia']
	);
});

test('lookupCulturalPressLinks skips chains with zero fetch calls and strictly calls /v1/search with no highlights', async () => {
	let called = 0;
	const skipped = await lookupCulturalPressLinks(
		{ name: 'Barnes & Noble', venueKind: 'bookstore', borough: 'Manhattan' },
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

	let capturedUrl = '';
	let capturedBody = null;
	const res = await lookupCulturalPressLinks(
		{ name: 'Metrograph', venueKind: 'cinema', borough: 'Manhattan' },
		{
			apiKey: 'test-key',
			fetchImpl: async (url, init) => {
				capturedUrl = String(url);
				capturedBody = JSON.parse(String(init?.body || '{}'));
				return new Response(
					JSON.stringify({
						results: [
							{ url: 'https://www.screenslate.com/venues/metrograph', title: 'Metrograph | NYC Film Screenings & Showtimes' },
							{ url: 'https://en.wikipedia.org/wiki/Metrograph', title: 'Metrograph' }
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			}
		}
	);

	assert.equal(capturedUrl, CONTEXT_DEV_SEARCH_URL);
	assert.equal('highlights' in capturedBody, false);
	assert.equal(res.schedule?.label, 'Screen Slate');
	assert.equal(res.press[0]?.source, 'wikipedia');
	assert.equal(buildCulturalPressQuery({ name: 'Yu & Me Books', venueKind: 'bookstore', borough: 'Manhattan' }), '"Yu & Me Books" New York');
	assert.equal(getCulturalDomainsForKind('gallery', false).includes('artguide.artforum.com'), true);
	assert.equal(getCulturalDomainsForKind('cinema', true).includes('screenslate.com'), false);
});

test('Decision 2 ranker drops passing single-film mentions, picks better article from same outlet, and ranks New Yorker reviews well above Wikipedia', async () => {
	const rawResults = [
		{
			url: 'https://www.screenslate.com/venues/metrograph',
			title: 'Metrograph | NYC Film Screenings & Showtimes'
		},
		{
			url: 'https://www.nytimes.com/2025/02/14/movies/quiet-french-drama-review.html',
			title: 'Review: A Quiet French Drama Opens at Metrograph',
			published_at: '2025-02-14T00:00:00.000Z'
		},
		{
			url: 'https://www.nytimes.com/2024/08/10/movies/metrograph-repertory-cinema.html',
			title: 'How Metrograph Built a Cult Following on Ludlow Street',
			published_at: '2024-08-10T00:00:00.000Z'
		},
		{
			url: 'https://en.wikipedia.org/wiki/Metrograph',
			title: 'Metrograph'
		},
		{
			url: 'https://www.newyorker.com/goings-on-about-town/movies/metrograph',
			title: 'Metrograph: A Love Letter to 35mm Cinema',
			published_at: '2024-05-10T00:00:00.000Z'
		}
	];

	let capturedState = '';
	const res = await lookupCulturalPressLinks(
		{ name: 'Metrograph', venueKind: 'cinema', borough: 'Manhattan', address: '7 Ludlow St' },
		{
			apiKey: 'test-key',
			fetchImpl: async () =>
				new Response(JSON.stringify({ results: rawResults }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				}),
			decisionRanker: async ({ state }) => {
				capturedState = state;
				// c0: NYT passing single-film mention -> rejected (rel 0.01)
				// c1: NYT venue profile -> relevant (rel 0.96), score 3.2
				// c2: Wikipedia -> relevant (rel 0.98), score 1.1 (dry reference)
				// c3: New Yorker Goings On -> relevant (rel 0.95), score 3.7 (standout review)
				return {
					answers: {
						rel_0: { type: 'noul', noul: 0.01 },
						val_0: { type: 'score', score: 1.5 },
						rel_1: { type: 'noul', noul: 0.96 },
						val_1: { type: 'score', score: 3.2 },
						rel_2: { type: 'noul', noul: 0.98 },
						val_2: { type: 'score', score: 1.1 },
						rel_3: { type: 'noul', noul: 0.95 },
						val_3: { type: 'score', score: 3.7 }
					}
				};
			}
		}
	);

	assert.match(capturedState, /NYC Cultural Storefront: Metrograph/);
	assert.equal(res.schedule?.label, 'Screen Slate');
	assert.deepEqual(
		res.press.map((p) => p.source),
		['newyorker', 'nytimes', 'wikipedia']
	);
	// Kept the venue feature on NYT, dropped the single-film review!
	assert.equal(
		res.press.find((p) => p.source === 'nytimes')?.url,
		'https://www.nytimes.com/2024/08/10/movies/metrograph-repertory-cinema.html'
	);
	// New Yorker standout review outranks Wikipedia cleanly
	assert.ok(res.press[0].usefulnessScore > res.press[2].usefulnessScore + 40);

	// Graceful fallback if Decision 2 throws
	const fallback = await lookupCulturalPressLinks(
		{ name: 'Metrograph', venueKind: 'cinema', borough: 'Manhattan' },
		{
			apiKey: 'test-key',
			fetchImpl: async () =>
				new Response(JSON.stringify({ results: rawResults }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' }
				}),
			decisionRanker: async () => {
				throw new Error('Decision timeout');
			}
		}
	);
	assert.equal(fallback.schedule?.label, 'Screen Slate');
	assert.equal(fallback.press[fallback.press.length - 1]?.source, 'wikipedia');
});

test('handles apostrophe schedule slugs (baby-s-all-right), possessive headlines (Metrograph\'s), link.newyorker.com rejection, and Vulture venue tags', () => {
	const musicRes = selectCulturalPressLinks(
		[
			{
				url: 'https://nyc-shows.brooklynvegan.com/venues/baby-s-all-right',
				title: "Baby's All Right, Upcoming Events"
			}
		],
		{ name: "Baby's All Right", venueKind: 'music', borough: 'Brooklyn' },
		2026
	);
	assert.equal(musicRes.schedule?.label, 'BrooklynVegan Shows');
	assert.equal(musicRes.schedule?.url, 'https://nyc-shows.brooklynvegan.com/venues/baby-s-all-right');

	const cinemaRes = selectCulturalPressLinks(
		[
			{
				url: 'https://link.newyorker.com/external/12345/abc',
				title: "Metrograph's Wild Inside"
			},
			{
				url: 'https://www.newyorker.com/goings-on-about-town/movies/metrographs-virtual-cinema',
				title: "Metrograph's Virtual Cinema",
				published_at: '2020-08-14T00:00:00.000Z'
			},
			{
				url: 'https://www.vulture.com/tags/metrograph/',
				title: 'Metrograph'
			}
		],
		{ name: 'Metrograph', venueKind: 'cinema', borough: 'Manhattan' },
		2026
	);
	assert.deepEqual(
		cinemaRes.press.map((p) => p.source),
		['newyorker', 'vulture']
	);
	assert.equal(cinemaRes.press[0].url, 'https://www.newyorker.com/goings-on-about-town/movies/metrographs-virtual-cinema');
	assert.equal(cinemaRes.press[1].url, 'https://www.vulture.com/tags/metrograph');
});
