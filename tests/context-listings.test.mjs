import test from 'node:test';
import assert from 'node:assert/strict';
import {
	CONTEXT_DEV_API_BASE,
	ContextDevApiError,
	buildListingSearchQuery,
	computeDaysOnMarket,
	dedupeListingCandidates,
	extractAskingRentFromText,
	extractCostarListingId,
	extractFlyerPdfUrlFromMarkdown,
	extractListingPhotos,
	extractSearchableOperatorName,
	extractSpecsDeterministicFromMarkdown,
	extractSqftFromText,
	lookupVacantStorefrontListings,
	normalizeScrapedSpecs,
	parseRentEconomics,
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

test('scoreAndFilterSearchResults ranks ground-floor broker hits, dedupes CoStar mirrors, and drops noise', () => {
	const results = [
		{
			url: 'https://www.nyc.gov/html/mancb2/downloads/pdf/2011_sla_agenda_262_w_15.pdf',
			title: 'CB2 Manhattan 2011 SLA Hearing Agenda — 262 West 15th Street',
			description: 'Community Board 2 liquor license hearing agenda for ground floor retail storefront.',
			highlights: ['262 West 15th Street ground floor retail lease review']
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
			url: 'https://streeteasy.com/building/262-west-15-street-new_york/apt-4b',
			title: '262 West 15th Street #4B - 2 Bed 1 Bath Apartment for Rent $4,900/mo',
			description: 'No-fee apartment with 2 bedrooms and 1 bath.',
			highlights: ['2 bed 1 bath apartment available immediately']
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
			url: 'https://www.showcase.com/262-w-15th-st-new-york-ny-10011/99887766/',
			title: '262 West 15th Street - Retail for Rent',
			description: 'Same CoStar listing ID 99887766 syndicated on Showcase.',
			highlights: ['262 West 15th Street · 1,400 SF ground floor retail']
		}
	];

	const ranked = scoreAndFilterSearchResults(results, ['262 West 15th Street']);
	assert.equal(ranked.length, 1);
	assert.equal(ranked[0].broker, 'LoopNet');
	assert.equal(ranked[0].costarId, '99887766');
	assert.equal(ranked[0].askingRent, '$16,500/mo');
	assert.equal(ranked[0].sqft, 1400);
});

test('extractCostarListingId, extractListingPhotos, and extractFlyerPdfUrlFromMarkdown clean messy broker media', () => {
	assert.equal(extractCostarListingId('https://www.showcase.com/501-hudson-st-new-york-ny-10014/41965563/'), '41965563');
	assert.equal(extractCostarListingId('https://www.loopnet.com/Listing/501-Hudson-St-New-York-NY/41965563/'), '41965563');
	assert.equal(extractCostarListingId('https://www.crexi.com/lease/properties/9001/184-thompson-st'), null);

	const photos = extractListingPhotos([
		{ url: 'https://images1.showcase.com/i2/abc/105/image.png', alt: 'The Agency logo' },
		{ url: 'https://www.showcase.com/images/icons/MapAvatarBlack.png', alt: null },
		{ url: 'https://images1.showcase.com/i2/def/105/image.jpg', alt: null },
		{ url: 'https://images1.showcase.com/i2/ghi/116/image.jpg', alt: '501 Hudson St, New York, NY for Rent' },
		{ url: 'https://images2.loopnet.com/i2/ghi/112/image.jpg', alt: '501 Hudson St, New York, NY for Rent, Photo 6 of 6' },
		{ url: 'https://images1.showcase.com/i2/dup/116/image.jpg', alt: '501 Hudson St, New York, NY for Rent' },
		{ url: 'https://images1.showcase.com/i2/jkl/116/image.jpg', alt: '501 Hudson St, New York, NY for Rent, Photo 2 of 9' }
	]);
	assert.equal(photos.length, 2);
	assert.equal(photos[0].url, 'https://images1.showcase.com/i2/ghi/116/image.jpg');

	assert.equal(
		extractFlyerPdfUrlFromMarkdown(
			'Download [Brochure](https://images1.showcase.com/d2/xyz/document.pdf) or [Privacy](https://example.com/privacy.pdf)',
			'https://www.showcase.com/47-8th-ave/42736375/'
		),
		'https://images1.showcase.com/d2/xyz/document.pdf'
	);
	assert.equal(
		extractFlyerPdfUrlFromMarkdown(
			'Agenda https://www.nyc.gov/html/mancb2/downloads/pdf/2011.pdf',
			'https://example.com/listing'
		),
		null
	);
});

test('extractSpecsDeterministicFromMarkdown parses real Showcase markdown with key money, Modified Gross, basement & phone', () => {
	const showcaseMd = `# 501 Hudson St - Retail For Rent
New York, NY 10014 | 1,000 SF
## OVERVIEW
45-Year Legacy Pizzeria | Prime West Village Corner | New Lease Available Key Money Upon Request.
The space features a fully vented gas kitchen equipped with a commercial pizza oven, Hobart mixer, and walk-in cooler in a large basement.
Reach out to Evan (917) 613-6374
### RENTAL DETAILS
SPACE AVAILABLE 1,000 SF
RENT RATE (MO) Request Info for Rent
LEASE TYPE Modified Gross
AVAILABLE Now`;

	const raw = extractSpecsDeterministicFromMarkdown(
		showcaseMd,
		'https://www.showcase.com/501-hudson-st-new-york-ny-10014/41965563/'
	);
	const specs = normalizeScrapedSpecs(raw);
	assert.equal(specs?.listingStatus, 'for_lease');
	assert.equal(specs?.listingType, 'key_money');
	assert.equal(specs?.groundSqft, 1000);
	assert.equal(specs?.rentPeriod, 'upon_request');
	assert.equal(specs?.leaseType, 'Modified Gross');
	assert.equal(specs?.keyMoney, 'Upon Request');
	assert.equal(specs?.ventedForFood, true);
	assert.equal(specs?.basementNotes, 'Large basement');
	assert.equal(specs?.brokerPhone, '(917) 613-6374');
	assert.equal(specs?.possession, 'Now');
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

test('lookupVacantStorefrontListings deepScrape uses 1-credit mainContentOnly markdown + images + LLM extractor', async () => {
	const calls = [];
	const mockFetch = async (url, init) => {
		const body = JSON.parse(String(init.body));
		calls.push({ url: String(url), body });
		if (String(url).endsWith('/search')) {
			return mockJsonResponse({
				results: [
					{
						url: 'https://www.showcase.com/501-hudson-st-new-york-ny-10014/41965563/',
						title: '501 Hudson St / 131 Christopher St - Retail For Rent',
						description: '1,000 SF ground floor retail pizzeria for rent.',
						highlights: ['131 Christopher St / 501 Hudson St 1,000 SF retail space']
					}
				],
				request_id: 'req-search-2',
				key_metadata: { credits_consumed: 2 }
			});
		}
		return mockJsonResponse({
			url: body.url,
			markdown: {
				requested: true,
				success: true,
				data: '# 501 Hudson St - Retail For Rent\n1,000 SF ground floor pizzeria with large basement, vented gas kitchen, Modified Gross, Key Money Upon Request. Contact Evan Franca (917) 613-6374.'
			},
			images: {
				requested: true,
				success: true,
				data: [
					{ url: 'https://images1.showcase.com/i2/logo/105/image.png', alt: 'The Agency logo' },
					{ url: 'https://images1.showcase.com/i2/p1/116/image.jpg', alt: '501 Hudson St, Photo 1 of 9' }
				]
			},
			request_id: 'req-scrape-2',
			key_metadata: { credits_consumed: 1 }
		});
	};

	const result = await lookupVacantStorefrontListings(
		{ address: '131 Christopher St', alternateAddresses: ['501 Hudson St'], borough: 'Manhattan', deepScrape: true },
		{
			apiKey: 'ctxt_secret_test_only',
			fetchImpl: mockFetch,
			extractFromMarkdown: async () => ({
				listingStatus: 'for_lease',
				listingType: 'key_money',
				isGroundFloorRetail: true,
				summary: '1,000 SF corner pizzeria with a large basement and vented gas kitchen. New Modified Gross lease with key money upon request.',
				askingRent: null,
				rentPeriod: 'upon_request',
				leaseType: 'Modified Gross',
				leaseTerm: null,
				keyMoney: 'Upon Request',
				groundSqft: 1000,
				basementSqft: null,
				basementNotes: 'Large basement with walk-in cooler',
				frontageFt: null,
				ceilingHeightFt: null,
				ventedForFood: true,
				useNotes: 'Fully vented gas kitchen',
				possession: 'Now',
				floorLevel: 'Ground Floor',
				brokerage: 'The Agency',
				brokerContact: 'Evan Franca',
				brokerPhone: '917-613-6374',
				brokerEmail: null,
				listingDate: null,
				highlights: ['Commercial pizza oven and Hobart mixer'],
				infrastructureTags: ['Vented gas kitchen', 'Pizza oven', 'Walk-in cooler'],
				spaces: []
			})
		}
	);

	assert.equal(calls.length, 2);
	assert.equal(calls[0].body.highlights, undefined);
	assert.equal(calls[1].url, `${CONTEXT_DEV_API_BASE}/web/scrape`);
	assert.equal(calls[1].body.formats.markdown, true);
	assert.equal(calls[1].body.formats.images, true);
	assert.equal(calls[1].body.sharedParams.mainContentOnly, true);
	assert.equal(calls[1].body.maxAgeMs, 1000 * 60 * 60 * 72);
	assert.equal(result.status, 'for_lease');
	assert.equal(result.broker, 'The Agency');
	assert.equal(result.specs?.brokerContact, 'Evan Franca');
	assert.equal(result.specs?.brokerPhone, '(917) 613-6374');
	assert.equal(result.specs?.leaseType, 'Modified Gross');
	assert.equal(result.specs?.photos.length, 1);
	assert.equal(result.creditsConsumed, 3);
});

test('lookupVacantStorefrontListings Stage 2 skips search and falls back across candidateUrls on 404', async () => {
	const calls = [];
	const mockFetch = async (url, init) => {
		const body = JSON.parse(String(init.body));
		calls.push({ url: String(url), body });
		if (body.url.includes('dead404')) {
			return mockJsonResponse({ error_code: 'WEBSITE_NOT_FOUND', message: '404' }, 404);
		}
		return mockJsonResponse({
			url: body.url,
			markdown: {
				requested: true,
				success: true,
				data: '# 47 8th Ave Retail For Lease\n1,100 SF ground floor retail at $15,000/mo, available now.'
			},
			images: { requested: true, success: true, data: [] },
			request_id: 'req-stage2-ok',
			key_metadata: { credits_consumed: 1 }
		});
	};

	const result = await lookupVacantStorefrontListings(
		{
			address: '47 8th Avenue',
			borough: 'Manhattan',
			deepScrape: true,
			listingUrl: 'https://www.loopnet.com/Listing/47-8th-Ave/dead404/',
			candidateUrls: [
				'https://www.loopnet.com/Listing/47-8th-Ave/dead404/',
				'https://www.crexi.com/lease/properties/999/47-8th-ave'
			]
		},
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);

	assert.equal(calls.every((c) => c.url.endsWith('/web/scrape')), true);
	assert.equal(calls.length, 2);
	assert.equal(result.status, 'for_lease');
	assert.equal(result.url, 'https://www.crexi.com/lease/properties/999/47-8th-ave');
	assert.equal(result.deepScraped, true);
});

test('normalizeScrapedSpecs drops upper-floor office suites from multi-space retail arrays and sanitizes fields', () => {
	const specs = normalizeScrapedSpecs({
		listingStatus: 'for_lease',
		listingType: 'direct_lease',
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
		listingDate: '2026-12-10',
		spaces: [
			{ label: 'Store A', floor: 'Ground Floor', sqft: 1200, askingRent: '$14,000/mo', status: 'Available' },
			{ label: 'Store B', floor: '1st Floor', sqft: 900, askingRent: '$9,500/mo', status: 'Available' },
			{ label: 'Suite 302', floor: '3rd Floor', sqft: 2500, askingRent: '$12,000/mo', status: 'Available' }
		]
	});
	assert.equal(specs?.askingRent, null);
	assert.equal(specs?.groundSqft, 1200);
	assert.equal(specs?.basementSqft, null);
	assert.equal(specs?.ceilingHeightFt, null);
	assert.equal(specs?.spaces.length, 2);
	assert.equal(specs?.spaces[0].label, 'Store A');
	assert.equal(specs?.spaces[0].annualPerSqftUsd, 140);
});

test('lookupVacantStorefrontListings drops 404 broker URLs and falls back to next live candidate (or off_market)', async () => {
	let scrapeCalls = 0;
	const mockFetch = async (url, init) => {
		const body = JSON.parse(String(init.body));
		if (String(url).endsWith('/search')) {
			return mockJsonResponse({
				results: [
					{
						url: 'https://www.loopnet.com/Listing/47-8th-Ave-New-York-NY/dead404/',
						title: '47 8th Ave Ground Floor Retail For Lease $15,000/mo',
						description: '47 8th Ave retail space for lease.',
						highlights: ['47 8th Ave $15,000/mo 1,100 SF']
					},
					{
						url: 'https://www.crexi.com/lease/properties/999/47-8th-ave',
						title: '47 8th Ave Retail For Lease',
						description: '47 8th Ave storefront for lease.',
						highlights: ['47 8th Ave ground floor retail']
					}
				],
				request_id: 'req-s-404'
			});
		}
		scrapeCalls++;
		if (body.url.includes('dead404')) {
			return mockJsonResponse({ error_code: 'WEBSITE_NOT_FOUND', message: '404 Not Found' }, 404);
		}
		return mockJsonResponse({
			url: body.url,
			markdown: {
				requested: true,
				success: true,
				data: '# 47 8th Ave Retail For Lease\n1,100 SF ground floor storefront at $15,000/mo, vented gas kitchen, available now.'
			},
			images: { requested: true, success: true, data: [] },
			request_id: 'req-ok-2'
		});
	};

	const recovered = await lookupVacantStorefrontListings(
		{ address: '47 8th Avenue', borough: 'Manhattan', deepScrape: true },
		{ apiKey: 'ctxt_secret_test_only', fetchImpl: mockFetch }
	);
	assert.equal(scrapeCalls, 2);
	assert.equal(recovered.status, 'for_lease');
	assert.equal(recovered.url, 'https://www.crexi.com/lease/properties/999/47-8th-ave');
	assert.equal(recovered.candidates.some((c) => c.url.includes('dead404')), false);

	const allDead = await lookupVacantStorefrontListings(
		{ address: '47 8th Avenue', borough: 'Manhattan', deepScrape: true },
		{
			apiKey: 'ctxt_secret_test_only',
			fetchImpl: async (url) => {
				if (String(url).endsWith('/search')) {
					return mockJsonResponse({
						results: [
							{
								url: 'https://www.loopnet.com/Listing/47-8th-Ave-New-York-NY/dead404/',
								title: '47 8th Ave Ground Floor Retail For Lease $15,000/mo',
								description: '47 8th Ave retail space for lease.',
								highlights: ['47 8th Ave $15,000/mo']
							}
						]
					});
				}
				return mockJsonResponse({ error_code: 'WEBSITE_NOT_FOUND', message: '404' }, 404);
			}
		}
	);
	assert.equal(allDead.status, 'off_market');
	assert.equal(allDead.url, null);
});

test('parseRentEconomics, computeDaysOnMarket, and operator extractor work accurately', () => {
	assert.deepEqual(parseRentEconomics('$15,000 per Month', 'monthly', 1100), {
		monthlyRentUsd: 15000,
		annualPerSqftUsd: 164
	});
	assert.deepEqual(parseRentEconomics('$15,000/mo', 'monthly', null), {
		monthlyRentUsd: 15000,
		annualPerSqftUsd: null
	});
	assert.equal(computeDaysOnMarket('2026-10-19', Date.parse('2026-12-27T00:00:00Z')), 69);
	assert.equal(extractSearchableOperatorName('A.J. Clarke Real Estate Corp.', '163 W 17TH ST LLC'), 'A.J. Clarke Real Estate');
	assert.equal(extractSearchableOperatorName(null, '147 8TH AVE LLC'), null);
	assert.equal(dedupeListingCandidates([]).length, 0);
});
