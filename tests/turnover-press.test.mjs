import test from 'node:test';
import assert from 'node:assert/strict';
import {
	applyTurnoverPressDecisionScores,
	buildTurnoverAddressQuery,
	collectTurnoverPressCandidates,
	lookupTurnoverPressLinks,
	matchesExactStreetAddress,
	selectTurnoverPressLinks
} from '../src/lib/server/turnoverPress.ts';
import { CONTEXT_DEV_SEARCH_URL } from '../src/lib/server/diningPress.ts';

test('matchesExactStreetAddress requires BOTH exact house number and street token (rejects neighbor buildings)', () => {
	assert.equal(matchesExactStreetAddress('New Boutique Leases 75 Grand Street in SoHo', '/2025/05/75-grand-street-lease', '75 Grand St'), true);
	assert.equal(matchesExactStreetAddress('La Pecora Bianca Coming to 115 Seventh Ave South', '/2026/02/la-pecora-bianca', '115 7th Ave S'), true);
	// Different house number on same street MUST fail!
	assert.equal(matchesExactStreetAddress('Gallery Opens at 77 Grand Street', '/2026/01/77-grand-street', '75 Grand St'), false);
	// Same house number on different street MUST fail!
	assert.equal(matchesExactStreetAddress('75 Broadway Office Lease Signed', '/2026/01/75-broadway', '75 Grand St'), false);
});

test('selectTurnoverPressLinks strips residential condo sales, crime blotters, pre-2020 noise, and wrong addresses', () => {
	const raw = [
		{
			url: 'https://therealdeal.com/new-york/2026/03/01/penthouse-at-75-grand-st-sells-for-12m/',
			title: 'Penthouse at 75 Grand St Sells for $12M',
			published_at: '2026-03-01T00:00:00.000Z'
		},
		{
			url: 'https://gothamist.com/news/robbery-reported-near-75-grand-st',
			title: 'Robbery Reported Near 75 Grand St',
			published_at: '2026-02-15T00:00:00.000Z'
		},
		{
			url: 'https://ny.eater.com/2017/04/10/15241234/75-grand-st-old-cafe',
			title: 'Cafe Opens at 75 Grand St',
			published_at: '2017-04-10T00:00:00.000Z'
		},
		{
			url: 'https://commercialobserver.com/2025/09/brand-signs-retail-lease-at-77-grand-st/',
			title: 'Brand Signs Retail Lease at 77 Grand St',
			published_at: '2025-09-12T00:00:00.000Z'
		},
		{
			url: 'https://commercialobserver.com/2026/04/design-brand-signs-retail-lease-75-grand-street/',
			title: 'Design Brand Signs Ground-Floor Retail Lease at 75 Grand Street',
			published_at: '2026-04-10T00:00:00.000Z'
		}
	];

	const press = selectTurnoverPressLinks(
		raw,
		{ address: '75 Grand St', kind: 'vacant', borough: 'Manhattan' },
		2026
	);
	assert.equal(press.length, 1);
	assert.equal(press[0].source, 'commercialobserver');
	assert.equal(press[0].url, 'https://commercialobserver.com/2026/04/design-brand-signs-retail-lease-75-grand-street');
});

test('applyTurnoverPressDecisionScores enforces strict double anti-slop gate (rel >= 0.65 AND val >= 1.85)', () => {
	const cands = collectTurnoverPressCandidates(
		[
			{
				url: 'https://ny.eater.com/2026/05/12/la-pecora-bianca-115-seventh-ave-south',
				title: 'La Pecora Bianca Is Opening at 115 Seventh Ave South',
				published_at: '2026-05-12T00:00:00.000Z'
			},
			{
				url: 'https://gothamist.com/news/west-village-street-notes-115-7th-ave',
				title: 'West Village Sidewalk Notes Near 115 7th Ave',
				published_at: '2026-05-01T00:00:00.000Z'
			},
			{
				url: 'https://evgrieve.com/2026/04/115-seventh-ave-mention.html',
				title: 'Quick Sighting Near 115 Seventh Ave',
				published_at: '2026-04-15T00:00:00.000Z'
			}
		],
		{ address: '115 7th Ave S', kind: 'opening', borough: 'Manhattan', tenantName: 'La Pecora Bianca' },
		2026
	);

	assert.equal(cands.length, 3);
	const kept = applyTurnoverPressDecisionScores(cands, {
		rel_0: { type: 'noul', noul: 0.96 },
		val_0: { type: 'score', score: 3.4 },
		// rel < 0.65 -> dropped!
		rel_1: { type: 'noul', noul: 0.52 },
		val_1: { type: 'score', score: 2.2 },
		// val < 1.85 -> dropped!
		rel_2: { type: 'noul', noul: 0.78 },
		val_2: { type: 'score', score: 1.4 }
	});

	assert.equal(kept.length, 1);
	assert.equal(kept[0].source, 'eater');
});

test('lookupTurnoverPressLinks strictly calls /v1/search with zero highlights and returns empty when Decision 2 rejects slop', async () => {
	const calls = [];
	const res = await lookupTurnoverPressLinks(
		{ address: '262 W 15th St', kind: 'closing', borough: 'Manhattan' },
		{
			apiKey: 'test-key',
			fetchImpl: async (url, init) => {
				const body = JSON.parse(String(init?.body || '{}'));
				calls.push({ url: String(url), body });
				return new Response(
					JSON.stringify({
						results: [
							{
								url: 'https://gothamist.com/news/chelsea-262-west-15th-street-scaffold-note',
								title: 'Chelsea Sidewalk Notes Around 262 West 15th Street',
								published_at: '2026-03-01T00:00:00.000Z'
							}
						]
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			},
			decisionRanker: async () => ({
				answers: {
					rel_0: { type: 'noul', noul: 0.14 },
					val_0: { type: 'score', score: 0.9 }
				}
			})
		}
	);

	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, CONTEXT_DEV_SEARCH_URL);
	assert.equal('highlights' in calls[0].body, false);
	assert.equal(buildTurnoverAddressQuery({ address: '262 W 15th St', kind: 'closing', borough: 'Manhattan' }), '"262 West 15th" New York');
	assert.deepEqual(res.press, []);
});
