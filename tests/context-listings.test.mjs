import test from 'node:test';
import assert from 'node:assert/strict';
import {
	CONTEXT_DEV_API_BASE,
	ContextDevApiError,
	buildListingSearchQuery,
	extractAskingRentFromText,
	extractSqftFromText,
	lookupVacantStorefrontListings,
	normalizeScrapedSpecs,
	scoreAndFilterSearchResults,
	textMatchesAddress,
	validateListingLookupInput
} from '../src/lib/server/contextListings.ts';

function mockJsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

test('validateListingLookupInput rejects invalid input and normalizes NYC addresses', () => {
	assert.equal(validateListingLookupInput(null).ok, false);
	assert.equal(validateListingLookupInput({ address: '' }).ok, false);
	assert.equal(validateListingLookupInput({ address: 'BBL 1007650001' }).ok, false);
	assert.equal(validateListingLookupInput({ address: 'Manhattan' }).ok, false);

	const ok = validateListingLookupInput({
		address: '  262 West 15th Street\n',
		borough: 'MN',
		bbl: '1-00764-0075',
		alternateAddresses: ['100 8th Avenue', '262 West 15th Street'],
		deepScrape: true
	});
	assert.equal(ok.ok, true);
	if (ok.ok) {
		assert.equal(ok.value.address, '262 West 15th Street');
		assert.equal(ok.value.borough, 'Manhattan');
		assert.equal(ok.value.bbl, '1007640075');
		assert.deepEqual(ok.value.alternateAddresses, ['100 8th Avenue']);
		assert.equal(ok.value.deepScrape, true);
	}
});

test('extractAskingRentFromText and extractSqftFromText parse commercial retail pricing formats', () => {
	assert.equal(extractAskingRentFromText('Ground floor retail for lease at $14,500/mo'), '$14,500/mo');
	assert.equal(extractAskingRentFromText('Asking rent $135/SF with 20ft frontage'), '$135/SF');
	assert.equal(extractAskingRentFromText('Prime corner storefront $185 psf annually'), '$185/SF');
	assert.equal(extractAskingRentFromText('Retail lease $180,000/yr NNN'), '$180,000/yr');
	assert.equal(extractAskingRentFromText('Asking rent: Upon Request'), null);
	assert.equal(extractSqftFromText('1,850 SF ground floor plus lower level'), 1850);
	assert.equal(extractSqftFromText('50 sq ft closet'), null);
});

test('textMatchesAddress handles NYC street abbreviations, spelled-out avenues, and rejects neighboring numbers', () => {
	assert.equal(textMatchesAddress('262 W 15th St Retail For Lease', ['262 West 15th Street']), true);
	assert.equal(textMatchesAddress('264 W 15th St Retail For Lease', ['262 West 15th Street']), false);
	assert.equal(textMatchesAddress('147 Eighth Ave Ground Floor Retail', ['147 8th Avenue']), true);
	assert.equal(
		textMatchesAddress('100 8th Ave Corner Storefront Available', ['262 West 15th Street', '100 8th Avenue']),
		true
	);

	const q = buildListingSearchQuery('147 8th Avenue', 'Manhattan');
	assert.match(q, /147 8th Ave/);
	assert.match(q, /147 Eighth Ave/);
	assert.doesNotMatch(q, /loopnet/i);
});

test('scoreAndFilterSearchResults ranks ground-floor broker hits and drops apartments & upper-floor offices', () => {
	const results = [
		{
			url: 'https://streeteasy.com/building/262-west-15-street-new_york/apt-4b',
			title: '262 West 15th Street #4B - 2 Bed 1 Bath Apartment for Rent $4,900/mo',
			description: 'No-fee apartment with 2 bedrooms and 1 bath.',
			highlights: ['2 bed 1 bath apartment available immediately']
		},
		{
			url: 'https://www.loopnet.com/Listing/44-Willoughby-St-Brooklyn-NY/10015591/',
			title: '262 West 15th Street Retail',
			description: '262 West 15th Street is no longer being advertised on LoopNet.com.',
			highlights: ['The property at 262 West 15th Street is no longer being advertised on LoopNet.com.']
		},
		{
			url: 'https://www.loopnet.com/property/262-W-15TH-ST-NEW-YORK-NY-10011/36061-07640075/',
			title: '262 W 15th St, New York, NY 10011 - APN/Parcel ID: 0764-0075',
			description: 'View assessor data and see if the property is available for sale or lease.',
			highlights: ['262 W 15th St property record']
		},
		{
			url: 'https://www.propertyshark.com/mason/Property/10494/262-W-15-St-New-York-NY-10011/',
			title: '262 W 15th St, New York, NY 10011 - Owner, Sales, Taxes',
			description: 'Commercial For Sale. Commercial For Lease. Unlock info.',
			highlights: ['262 West 15th Street property report']
		},
		{
			url: 'https://www.corcoran.com/building/chelsea/7465369',
			title: '262 West 15th Street, Manhattan',
			description: 'Post-war Rental residences.',
			highlights: ['262 West 15th Street | Units | Price | Beds | Baths | 3J | $7,250']
		},
		{
			url: 'https://streeteasy.com/building/262-west-15-street-new_york',
			title: '262 West 15th Street, New York, NY, 10011',
			description: 'Mixed-use building in Chelsea.',
			highlights: ['262 West 15th Street has no available units.']
		},
		{
			url: 'https://www.loopnet.com/Listing/262-W-15th-St-New-York-NY/12345678/',
			title: '262 W 15th St, New York, NY - 5th Floor Office Suite for Lease',
			description: '5th floor office suite, 1,200 SF, $65/SF.',
			highlights: ['Suite 502 office space on 5th floor']
		},
		{
			url: 'https://www.loopnet.com/Listing/262-W-15th-St-New-York-NY/99887766/',
			title: '262 West 15th Street, New York, NY - Ground Floor Retail Storefront For Lease',
			description: '1,400 SF ground floor retail storefront for lease in Chelsea.',
			highlights: ['Asking rent $16,500/mo · 1,400 SF ground floor retail · vented for food']
		},
		{
			url: 'https://www.crexi.com/lease/properties/555/264-w-15th-st',
			title: '264 West 15th Street Ground Floor Retail For Lease',
			description: 'Different building next door at 264 W 15th St.',
			highlights: ['264 W 15th St retail $12,000/mo']
		}
	];

	const ranked = scoreAndFilterSearchResults(results, ['262 West 15th Street']);
	assert.equal(ranked.length, 1);
	assert.equal(ranked[0].broker, 'LoopNet');
	assert.equal(ranked[0].askingRent, '$16,500/mo');
	assert.equal(ranked[0].sqft, 1400);
});

test('lookupVacantStorefrontListings fails cleanly when API key is missing or input is invalid', async () => {
	let fetchCalled = false;
	const spyFetch = async () => {
		fetchCalled = true;
		return mockJsonResponse({});
	};

	await assert.rejects(
		() => lookupVacantStorefrontListings({ address: '262 West 15th Street' }, { apiKey: '', fetchImpl: spyFetch }),
		(err) => err instanceof ContextDevApiError && err.code === 'MISSING_API_KEY' && err.status === 503
	);

	await assert.rejects(
		() => lookupVacantStorefrontListings({ address: 'BBL 1007640075' }, { apiKey: 'test_key', fetchImpl: spyFetch }),
		(err) => err instanceof ContextDevApiError && err.code === 'INVALID_INPUT' && err.status === 400
	);

	assert.equal(fetchCalled, false);
});

test('lookupVacantStorefrontListings performs a single search request by default and extracts price', async () => {
	const calls = [];
	const mockFetch = async (url, init) => {
		calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
		return mockJsonResponse({
			results: [
				{
					url: 'https://www.ripcony.com/properties/262-west-15th-street-retail/',
					title: '262 West 15th Street — Chelsea Ground Floor Retail For Lease',
					description: '1,600 SF ground floor retail storefront with 20ft frontage.',
					published_at: '2026-12-01T00:00:00.000Z',
					highlights: ['Ground floor storefront available at $15,000/mo (1,600 SF).']
				}
			],
			request_id: 'req-search-1',
			key_metadata: { credits_consumed: 2, credits_remaining: 998 }
		});
	};

	const result = await lookupVacantStorefrontListings(
		{ address: '262 West 15th Street', borough: 'Manhattan', bbl: '1007640075' },
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);

	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, `${CONTEXT_DEV_API_BASE}/search`);
	assert.equal(calls[0].init.headers.Authorization, 'Bearer ctxt_secret_test_only');
	assert.equal(calls[0].body.index.id, 'web');
	assert.equal(result.status, 'for_lease');
	assert.equal(result.askingRent, '$15,000/mo');
	assert.equal(result.broker, 'RIPCO');
	assert.equal(result.deepScraped, false);
	assert.deepEqual(result.requestIds, ['req-search-1']);
	assert.equal(result.creditsConsumed, 2);
});

test('lookupVacantStorefrontListings deepScrape extracts typed JSON specs from top broker URL', async () => {
	const calls = [];
	const mockFetch = async (url, init) => {
		const body = JSON.parse(String(init.body));
		calls.push({ url: String(url), body });
		if (String(url).endsWith('/search')) {
			return mockJsonResponse({
				results: [
					{
						url: 'https://www.crexi.com/lease/properties/9001/184-thompson-st',
						title: '184 Thompson St, New York, NY - Ground Floor Retail For Lease',
						description: 'Greenwich Village storefront available for lease.',
						highlights: ['184 Thompson Street ground floor retail space available']
					}
				],
				request_id: 'req-search-2',
				key_metadata: { credits_consumed: 2, credits_remaining: 996 }
			});
		}
		return mockJsonResponse({
			url: body.url,
			json: {
				requested: true,
				success: true,
				data: {
					listingStatus: 'for_lease',
					isGroundFloorRetail: true,
					askingRent: '$18,500/mo',
					rentPeriod: 'monthly',
					groundSqft: 1450,
					basementSqft: 600,
					frontageFt: 22,
					ceilingHeightFt: 12,
					ventedForFood: true,
					floorLevel: 'Ground Floor',
					brokerage: 'Meridian Retail Leasing',
					listingDate: '2026-11-15'
				}
			},
			request_id: 'req-scrape-2',
			key_metadata: { credits_consumed: 3, credits_remaining: 993 }
		});
	};

	const result = await lookupVacantStorefrontListings(
		{ address: '184 Thompson Street', borough: 'Manhattan', deepScrape: true },
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);

	assert.equal(calls.length, 2);
	assert.equal(calls[1].url, `${CONTEXT_DEV_API_BASE}/web/scrape`);
	assert.equal(calls[1].body.formats.json, true);
	assert.equal(result.status, 'for_lease');
	assert.equal(result.deepScraped, true);
	assert.equal(result.askingRent, '$18,500/mo');
	assert.equal(result.broker, 'Meridian Retail Leasing');
	assert.equal(result.specs?.groundSqft, 1450);
	assert.equal(result.specs?.frontageFt, 22);
	assert.equal(result.specs?.ventedForFood, true);
	assert.deepEqual(result.requestIds, ['req-search-2', 'req-scrape-2']);
	assert.equal(result.creditsConsumed, 5);
});

test('lookupVacantStorefrontListings rejects upstairs office or leased listing when deepScrape proves it', async () => {
	const mockFetch = async (url) => {
		if (String(url).endsWith('/search')) {
			return mockJsonResponse({
				results: [
					{
						url: 'https://www.loopnet.com/Listing/500-Broadway-New-York-NY/4444/',
						title: '500 Broadway Retail / Commercial For Lease',
						description: '500 Broadway space for lease.',
						highlights: ['500 Broadway commercial space']
					}
				],
				request_id: 'req-search-3'
			});
		}
		return mockJsonResponse({
			json: {
				requested: true,
				success: true,
				data: {
					listingStatus: 'leased',
					isGroundFloorRetail: true,
					askingRent: null,
					rentPeriod: null,
					groundSqft: null,
					basementSqft: null,
					frontageFt: null,
					ceilingHeightFt: null,
					ventedForFood: null,
					floorLevel: 'Ground Floor',
					brokerage: 'CBRE',
					listingDate: null
				}
			},
			request_id: 'req-scrape-3'
		});
	};

	const result = await lookupVacantStorefrontListings(
		{ address: '500 Broadway', borough: 'Manhattan', deepScrape: true },
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);

	assert.equal(result.status, 'off_market');
	assert.equal(result.askingRent, null);
	assert.match(result.message || '', /leased or off-market/i);
});

test('lookupVacantStorefrontListings handles empty results and upstream API errors safely', async () => {
	const emptyResult = await lookupVacantStorefrontListings(
		{ address: '77 Perry Street', borough: 'Manhattan' },
		{
			apiKey: 'ctxt_secret_test_only',
			fetchImpl: async () => mockJsonResponse({ results: [], request_id: 'req-empty' })
		}
	);
	assert.equal(emptyResult.status, 'off_market');
	assert.deepEqual(emptyResult.candidates, []);
	assert.equal(emptyResult.askingRent, null);

	await assert.rejects(
		() =>
			lookupVacantStorefrontListings(
				{ address: '77 Perry Street', borough: 'Manhattan' },
				{
					apiKey: 'ctxt_secret_never_leak',
					fetchImpl: async () =>
						mockJsonResponse({ error_code: 'UNAUTHORIZED', message: 'Invalid API key.' }, 401)
				}
			),
		(err) => {
			assert.ok(err instanceof ContextDevApiError);
			assert.equal(err.code, 'UNAUTHORIZED');
			assert.equal(err.status, 401);
			assert.ok(!err.message.includes('ctxt_secret_never_leak'));
			return true;
		}
	);
});

test('normalizeScrapedSpecs drops "Upon Request" rent strings and out-of-range numbers', () => {
	const specs = normalizeScrapedSpecs({
		listingStatus: 'for_lease',
		isGroundFloorRetail: true,
		askingRent: 'Upon Request',
		rentPeriod: 'upon_request',
		groundSqft: 1200,
		basementSqft: -50,
		frontageFt: 18,
		ceilingHeightFt: 200,
		ventedForFood: false,
		floorLevel: 'Ground Floor',
		brokerage: 'Winick',
		listingDate: '2026-12-10'
	});
	assert.equal(specs?.askingRent, null);
	assert.equal(specs?.rentPeriod, 'upon_request');
	assert.equal(specs?.groundSqft, 1200);
	assert.equal(specs?.basementSqft, null);
	assert.equal(specs?.frontageFt, 18);
	assert.equal(specs?.ceilingHeightFt, null);
});

test('lookupVacantStorefrontListings hybrid direct-scrape skips search when listingUrl + deepScrape are provided', async () => {
	const calls = [];
	const mockFetch = async (url, init) => {
		calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
		return mockJsonResponse({
			url: 'https://friedlandproperties.com/property_all/18-w-8th-street/',
			json: {
				requested: true,
				success: true,
				data: {
					listingStatus: 'for_lease',
					isGroundFloorRetail: true,
					askingRent: '$27,500/mo',
					rentPeriod: 'monthly',
					groundSqft: 2200,
					basementSqft: 1000,
					frontageFt: 25,
					ceilingHeightFt: 13,
					ventedForFood: false,
					floorLevel: 'Ground Floor',
					brokerage: 'Friedland Properties',
					listingDate: '2026-12-01'
				}
			},
			request_id: 'req-direct-scrape',
			key_metadata: { credits_consumed: 5, credits_remaining: 990 }
		});
	};

	const result = await lookupVacantStorefrontListings(
		{
			address: '18 W 8th St',
			borough: 'Manhattan',
			listingUrl: 'https://friedlandproperties.com/property_all/18-w-8th-street/',
			deepScrape: true
		},
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);

	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, `${CONTEXT_DEV_API_BASE}/web/scrape`);
	assert.equal(result.status, 'for_lease');
	assert.equal(result.askingRent, '$27,500/mo');
	assert.equal(result.broker, 'Friedland Properties');
	assert.equal(result.specs?.groundSqft, 2200);
	assert.equal(result.creditsConsumed, 5);
});
