import test from 'node:test';
import assert from 'node:assert/strict';
import {
	CONTEXT_DEV_API_BASE,
	ContextDevApiError,
	buildFallbackListingQuery,
	buildListingSearchQuery,
	computeDaysOnMarket,
	dedupeListingCandidates,
	deriveAddressRangeFromFrontages,
	extractAskingRentFromText,
	extractCostarListingId,
	extractFlyerPdfUrlFromMarkdown,
	extractListingPhotos,
	extractListingPhotosFromHtml,
	extractNycAddressesFromText,
	extractSearchableOperatorName,
	extractSpecsDeterministicFromMarkdown,
	extractSqftFromText,
	extractWindowSignSearchTerm,
	lookupVacantStorefrontListings,
	normalizeScrapedSpecs,
	parseRentEconomics,
	scoreAndFilterSearchResults,
	textMatchesAddress,
	validateListingLookupInput
} from '../src/lib/server/contextListings.ts';
import { computeNearbyListingComps } from '../src/lib/server/listingsIndex.ts';
import {
	computePriceDropPct,
	getAllPersistedWindowSigns,
	getBuildingSqliteHistory,
	getPersistedLiveListing,
	getRecentlyRemovedBbls,
	markBblListingsRemoved,
	markListingRemoved,
	openSqliteAt,
	recordWindowSignSighting,
	upsertListingSighting
} from '../src/lib/server/listingsDb.ts';
import {
	cachedListingPhotoSrc,
	isAllowedListingPhotoUrl,
	orderListingPhotosForHero
} from '../src/lib/listingPhotoUrl.ts';
import {
	buildListingsHistoryUpdate,
	parseDirectBrokerListingHtml,
	parseFriedlandListingHtml,
	parseLoopNetDirectoryHtml,
	parseRipcoListingHtml
} from '../scripts/lib/listingParsers.mjs';
import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
	assert.equal(calls[1].body.formats.html, true);
	assert.equal(calls[1].body.sharedParams.mainContentOnly, false);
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

test('hyphenated NYC address ranges match interior same-side doors and preserve Queens house numbers', () => {
	// 115-125 W 30th St matches 115, 117, 125 (all odd inside 115..125)
	assert.equal(textMatchesAddress('115-125 West 30th Street Ground Floor Retail For Lease', ['115 W 30th St']), true);
	assert.equal(textMatchesAddress('115-125 W 30th St Retail Storefront', ['117 W 30th St']), true);
	assert.equal(textMatchesAddress('115–125 W 30th St Retail Storefront', ['125 W 30th St']), true);
	// Rejects opposite side of street (even) and out-of-range numbers
	assert.equal(textMatchesAddress('115-125 W 30th St Retail Storefront', ['116 W 30th St']), false);
	assert.equal(textMatchesAddress('115-125 W 30th St Retail Storefront', ['127 W 30th St']), false);
	// Reverse direction: target is a range, text has a single door inside it
	assert.equal(textMatchesAddress('117 W 30th St Retail For Lease', ['115-125 W 30th St']), true);
	// Queens hyphenated house numbers match exact only (lo > hi does not act as a span)
	assert.equal(textMatchesAddress('41-15 Main St Flushing Retail For Lease', ['41-15 Main St']), true);
	assert.equal(textMatchesAddress('41-15 Main St Flushing Retail For Lease', ['41 Main St']), false);

	assert.equal(
		deriveAddressRangeFromFrontages(['115 W 30th St', '117 W 30th St', '125 W 30th St']),
		'115-125 W 30th St'
	);
	assert.equal(deriveAddressRangeFromFrontages(['100 W 33rd St', '901 6th Ave']), null);

	const q = buildListingSearchQuery('115 W 30th St', 'Manhattan', ['117 W 30th St', '115-125 W 30th St']);
	assert.match(q, /"117 W 30th St"/);
	assert.match(q, /"115-125 W 30th St"/);
	assert.match(q, /"115 W 30th St"/);
});

test('extractAskingRentFromText handles LoopNet truncated SF.$price and Showcase USD formats, and drops building-for-sale noise', () => {
	assert.equal(
		extractAskingRentFromText('42-46 Avenue A New York, NY 10009 Retail for Lease 1,200 SF. $210.00 ...'),
		'$210/SF'
	);
	assert.equal(
		extractAskingRentFromText('55-61 Delancey St New York, NY 10002 Retail for Lease 783 SF. $136.00 ...'),
		'$136/SF'
	);
	assert.equal(
		extractAskingRentFromText('1807 Coney Island Ave. $72.00 USD /SF/yr. Retail - For Rent.'),
		'$72.00/SF'
	);

	const filtered = scoreAndFilterSearchResults(
		[
			{
				url: 'https://www.loopnet.com/Listing/49-Essex-St-New-York-NY/31694706/',
				title: '49 Essex St, New York, NY 10002 - Lower East Side',
				description: 'Lower East Side Multifamily + 2 Ground Retail 49 Essex St Multifamily for Sale 17 Units.',
				highlights: ['For Lease; Building or Condo ... Multifamily for Sale 17 Units']
			},
			{
				url: 'https://www.loopnet.com/Listing/49-Essex-St-New-York-NY/99999999/',
				title: '49 Essex St, New York, NY 10002 - Retail for Lease',
				description: '49 Essex St New York, NY 10002 Retail for Lease 950 SF. $145.00 ...',
				highlights: ['49 Essex St Retail for Lease 950 SF. $145.00']
			}
		],
		['49 Essex St']
	);
	assert.equal(filtered.length, 1);
	assert.equal(filtered[0].askingRent, '$145/SF');
	assert.equal(filtered[0].annualPerSqftUsd, 145);
	assert.equal(filtered[0].sqft, 950);

	const addrs = extractNycAddressesFromText('42-46 Avenue A, New York, NY - Retail for Lease near 115-125 W 30th St');
	assert.equal(addrs.some((a) => /42-46\s+Avenue\s+A/i.test(a)), true);
	assert.equal(addrs.some((a) => /115-125\s+W\s+30th\s+St/i.test(a)), true);
});

test('computeNearbyListingComps ranks same-corridor priced comps and computes corridor median $/SF/yr', () => {
	const listings = [
		{
			bbl: '1008060026',
			address: '115 W 30th St',
			borough: 'Manhattan',
			clusterId: 'c-61',
			lat: 40.74786,
			lng: -73.99051,
			url: 'https://example.com/self',
			title: 'Self',
			broker: 'LoopNet',
			askingRent: '$120/SF',
			sqft: 1000,
			monthlyRentUsd: 10000,
			annualPerSqftUsd: 120,
			snippet: '',
			isPdf: false,
			publishedAt: null,
			costarId: null,
			discoveredAt: '2026-12-27T00:00:00Z'
		},
		{
			bbl: '1008080040',
			address: '100 W 33rd',
			borough: 'Manhattan',
			clusterId: 'c-61',
			lat: 40.74915,
			lng: -73.98926,
			url: 'https://www.loopnet.com/Listing/100-W-33rd/1/',
			title: '100 W 33rd Retail',
			broker: 'LoopNet',
			askingRent: '$180/SF',
			sqft: 1500,
			monthlyRentUsd: 22500,
			annualPerSqftUsd: 180,
			snippet: '',
			isPdf: false,
			publishedAt: null,
			costarId: null,
			discoveredAt: '2026-12-27T00:00:00Z'
		},
		{
			bbl: '1008050011',
			address: '128 W 29th St',
			borough: 'Manhattan',
			clusterId: 'c-61',
			lat: 40.7471,
			lng: -73.9909,
			url: 'https://www.crexi.com/lease/properties/2/',
			title: '128 W 29th Retail',
			broker: 'Crexi',
			askingRent: '$140/SF',
			sqft: 1200,
			monthlyRentUsd: 14000,
			annualPerSqftUsd: 140,
			snippet: '',
			isPdf: false,
			publishedAt: null,
			costarId: null,
			discoveredAt: '2026-12-27T00:00:00Z'
		},
		{
			bbl: '3023450001',
			address: '200 Bedford Ave',
			borough: 'Brooklyn',
			clusterId: 'c-99',
			lat: 40.717,
			lng: -73.957,
			url: 'https://www.loopnet.com/Listing/200-Bedford/3/',
			title: '200 Bedford Ave',
			broker: 'LoopNet',
			askingRent: '$95/SF',
			sqft: 900,
			monthlyRentUsd: 7125,
			annualPerSqftUsd: 95,
			snippet: '',
			isPdf: false,
			publishedAt: null,
			costarId: null,
			discoveredAt: '2026-12-27T00:00:00Z'
		}
	];

	const res = computeNearbyListingComps(listings, {
		bbl: '1008060026',
		clusterId: 'c-61',
		lat: 40.74786,
		lng: -73.99051,
		limit: 3
	});
	assert.equal(res.comps.length, 2);
	assert.equal(res.comps[0].bbl, '1008050011'); // closer in same cluster
	assert.equal(res.comps[0].sameTaxBlock, false);
	assert.equal(res.comps[1].bbl, '1008080040');
	assert.equal(res.corridorListingCount, 3);
	assert.equal(res.corridorMedianPsf, 140);
});

test('filters OCR junk, residential consumer apartments, and dedupes LoopNet .co.uk Image 1 hero duplicates', () => {
	const junk = scoreAndFilterSearchResults(
		[
			{
				url: 'https://archive.org/stream/old-ad/115-w-30th-st.pdf',
				title: '115 W 30th St retail space',
				description: 'NO PREVIOUS TECHNICAL TRAINING NEEDED PRINTED CIRCUIT AD 115 W 30th St',
				highlights: ['NO PREVIOUS TECHNICAL TRAINING NEEDED PRINTED CIRCUIT']
			},
			{
				url: 'https://streeteasy.com/building/777-6-avenue-new_york/17g',
				title: '777 Sixth Ave Apt 17-G - $10,857',
				description: 'Luxury apartments at 777 Sixth Ave with ground floor retail in the building. Apt 17-G.',
				highlights: ['777 Sixth Ave Apt 17-G W/C Pets']
			}
		],
		['115 W 30th St', '777 6th Ave']
	);
	assert.equal(junk.length, 0);

	const dedupedPhotos = extractListingPhotos([
		{ url: 'https://images.loopnet.co.uk/i2/aaa111/112/image.jpg', alt: '55 Delancey St for Lease - Image 1' },
		{ url: 'https://images.loopnet.co.uk/i2/bbb222/112/image.jpg', alt: '55 Delancey St for Lease - Image 1 of 5' },
		{ url: 'https://images1.loopnet.com/i2/bbb222/116/image.jpg', alt: '55 Delancey St for Lease - Image 1 of 5' },
		{ url: 'https://images.loopnet.co.uk/i2/ccc333/112/image.jpg', alt: '55 Delancey St for Lease - Image 2 of 5' }
	]);
	assert.equal(dedupedPhotos.length, 2);
	assert.equal(dedupedPhotos[0].url, 'https://images.loopnet.co.uk/i2/bbb222/112/image.jpg');
});

test('extractListingPhotosFromHtml recovers deduped CoStar galleries, blended PSF math reconciles, and photo proxy allowlist blocks SSRF', () => {
	const sampleHtml = `
		<html><body>
			<img src="https://images.loopnet.co.uk/i2/HhC7kUu1/106/image.jpg" />
			<img src="https://images.loopnet.co.uk/i2/HhC7kUu1/112/image.jpg" />
			<img src="https://images.loopnet.co.uk/i2/HhC7kUu1/117/image.jpg" />
			<img src="https://images.loopnet.co.uk/i2/TeOzP8PY/112/image.jpg" />
			<img src="https://images.loopnet.co.uk/i2/TeOzP8PY/117/image.jpg" />
		</body></html>
	`;
	const photos = extractListingPhotosFromHtml(sampleHtml, 'https://www.loopnet.com/Listing/818-820-6th-Ave/41551735/');
	assert.equal(photos.length, 2);
	assert.equal(photos[0].url, 'https://images.loopnet.co.uk/i2/HhC7kUu1/117/image.jpg');
	assert.equal(photos[1].url, 'https://images.loopnet.co.uk/i2/TeOzP8PY/117/image.jpg');

	// Blended ground (800 SF) + basement (600 SF) = 1,400 SF total reconciles $15,805/mo -> $135/SF blended
	const blended = normalizeScrapedSpecs({
		listingStatus: 'for_lease',
		listingType: 'key_money',
		isGroundFloorRetail: true,
		askingRent: '$15,805/mo',
		rentPeriod: 'monthly',
		groundSqft: 800,
		basementSqft: 600,
		totalSqft: 1400,
		summary: 'Turnkey Chinese takeout restaurant for sale with commercial kitchen and freight elevator.'
	});
	assert.equal(blended?.monthlyRentUsd, 15805);
	assert.equal(blended?.annualPerSqftUsd, 135);
	assert.equal(blended?.totalSqft, 1400);
	assert.equal(blended?.psfIsBlended, true);

	// Photo proxy SSRF allowlist
	assert.equal(isAllowedListingPhotoUrl('https://images.loopnet.co.uk/i2/HhC7kUu1/117/image.jpg'), true);
	assert.equal(isAllowedListingPhotoUrl('https://images.crexi.com/assets/1234/photo.jpg'), true);
	assert.equal(isAllowedListingPhotoUrl('http://169.254.169.254/latest/meta-data/'), false);
	assert.equal(isAllowedListingPhotoUrl('http://localhost:3000/secret.png'), false);
	assert.equal(isAllowedListingPhotoUrl('https://evil.example.com/pic.jpg'), false);
	assert.match(
		cachedListingPhotoSrc('https://images.loopnet.co.uk/i2/HhC7kUu1/117/image.jpg'),
		/^\/api\/listing-photo\?url=/
	);
});

test('parseLoopNetDirectoryHtml extracts 650w photos, asking rent range, SF, and skips non-retail/ForSale cards', () => {
	const html = `
		<article class="placard-card gold" data-listing-id="33741106" data-share-title="Parkchester Retail | 1410-1491 Metropolitan Ave, Bronx, NY 10462" data-automation-city="Bronx" data-automation-postal-code="10462" data-automation-listing-type="ShoppingCenterDirectSpaceForLease" data-automation-property-type="Retail" data-automation-transaction-type="ForLease">
			<a class="placard-link" href="https://www.loopnet.com/Listing/1410-1491-Metropolitan-Ave-Bronx-NY/33741106/" title="More details for 1410-1491 Metropolitan Ave, Bronx, NY - Retail for Lease"></a>
			<div class="placard-image" data-carousel-deferred="[{&quot;s&quot;:&quot;https://images.loopnet.co.uk/i2/AAA111/115/image.jpg&quot;,&quot;ss&quot;:&quot;https://images.loopnet.co.uk/i2/AAA111/115/image.jpg 325w, https://images.loopnet.co.uk/i2/AAA111/117/image.jpg 650w&quot;,&quot;a&quot;:&quot;1410 Metropolitan Ave - Retail for Lease - Building Photo&quot;},{&quot;s&quot;:&quot;https://images.loopnet.co.uk/i2/BBB222/117/image.jpg&quot;,&quot;ss&quot;:null,&quot;a&quot;:&quot;Interior Photo&quot;}]">
				<img class="embla__slide__img" src="https://images.loopnet.co.uk/i2/AAA111/117/image.jpg" alt="Storefront">
			</div>
			<div>2,400 SF Retail Available &#xb7; &#x24;65.00 - &#x24;75.00 SF/YR</div>
		</article>
		<article class="placard-card" data-listing-id="99900011" data-share-title="99 Warehouse Rd, Bronx, NY 10465" data-automation-property-type="Industrial" data-automation-transaction-type="ForLease">
			<a class="placard-link" href="https://www.loopnet.com/Listing/99-Warehouse-Rd-Bronx-NY/99900011/" title="More details for 99 Warehouse Rd, Bronx, NY - Industrial for Lease"></a>
			<div>12,000 SF Industrial</div>
		</article>
		<article class="placard-card" data-listing-id="88800022" data-share-title="500 Main St, Queens, NY 11354" data-automation-property-type="Retail" data-automation-transaction-type="ForSale">
			<a class="placard-link" href="https://www.loopnet.com/Listing/500-Main-St-Queens-NY/88800022/" title="More details for 500 Main St - Retail for Sale"></a>
		</article>
	`;
	const cards = parseLoopNetDirectoryHtml(html, '2');
	assert.equal(cards.length, 1);
	assert.equal(cards[0].listingId, '33741106');
	assert.equal(cards[0].askingRent, '$65–$75/SF');
	assert.equal(cards[0].sqft, 2400);
	assert.equal(cards[0].photos.length, 2);
	assert.equal(cards[0].photos[0].url, 'https://images.loopnet.co.uk/i2/AAA111/117/image.jpg');
});

test('parseRipcoListingHtml keeps NYC retail pages and rejects suburban NJ listings', () => {
	const nycHtml = `<html><head><title>41-15 Queens Blvd, Sunnyside NY 11104 | RIPCO</title><meta property="og:image" content="https://www.ripcony.com/wp-content/uploads/queens.jpg" /></head><body><h1>41-15 Queens Blvd</h1><p>1,600 SF ground floor retail space in Queens, NY 11104 asking $85/SF.</p></body></html>`;
	const njHtml = `<html><head><title>250 Route 4, Paramus, NJ | RIPCO</title></head><body><h1>250 Route 4, Paramus, NJ</h1><p>New Jersey shopping center retail space 3,000 SF.</p></body></html>`;

	const nyc = parseRipcoListingHtml(nycHtml, 'https://www.ripcony.com/property-listings/41-15-queens-blvd-queens-ny/');
	assert.ok(nyc);
	assert.equal(nyc.broker, 'RIPCO');
	assert.equal(nyc.askingRent, '$85/SF');
	assert.equal(nyc.sqft, 1600);
	assert.equal(nyc.photos.length, 1);

	const nj = parseRipcoListingHtml(njHtml, 'https://www.ripcony.com/property-listings/250-route-4-paramus-nj/');
	assert.equal(nj, null);

	const friedHtml = `<html><head><title>250 W 93rd St Retail | Friedland Properties</title><meta property="og:image" content="https://friedlandproperties.com/wp-content/uploads/250.jpg" /></head><body><h1>250 W 93rd St</h1><p>1,800 SF ground floor retail storefront available for lease.</p></body></html>`;
	const fried = parseFriedlandListingHtml(friedHtml, 'https://friedlandproperties.com/property_all/the-melar-250-w-93rd-street/');
	assert.ok(fried);
	assert.equal(fried.broker, 'Friedland Properties');
	assert.equal(fried.sqft, 1800);
});

test('buildListingsHistoryUpdate tracks price drops and archives removed listings', () => {
	const prevIndex = {
		byBbl: {
			'1008300003': {
				bbl: '1008300003',
				url: 'https://www.loopnet.com/Listing/818-6th-Ave/41551735/',
				broker: 'Tru Realty',
				askingRent: '$16,000/mo',
				monthlyRentUsd: 16000,
				annualPerSqftUsd: 137,
				sqft: 1400,
				discoveredAt: '2026-11-01T00:00:00Z'
			},
			'4001420001': {
				bbl: '4001420001',
				url: 'https://www.loopnet.com/Listing/41-15-Queens-Blvd/99999999/',
				broker: 'LoopNet',
				askingRent: '$7,500/mo',
				monthlyRentUsd: 7500,
				annualPerSqftUsd: 75,
				sqft: 1200,
				discoveredAt: '2026-11-01T00:00:00Z'
			}
		}
	};
	const currentByBbl = {
		'1008300003': {
			bbl: '1008300003',
			url: 'https://www.loopnet.com/Listing/818-6th-Ave/41551735/',
			broker: 'Tru Realty',
			askingRent: '$14,000/mo',
			monthlyRentUsd: 14000,
			annualPerSqftUsd: 120,
			sqft: 1400,
			discoveredAt: '2026-12-28T00:00:00Z'
		}
	};

	const hist = buildListingsHistoryUpdate({
		prevHistory: null,
		prevIndex,
		currentByBbl,
		explicitlyRemovedBbls: new Set(['4001420001']),
		nowIso: '2026-12-28T00:00:00Z'
	});

	assert.equal(hist.priceDropCount, 1);
	assert.equal(hist.pastListingCount, 1);
	assert.equal(currentByBbl['1008300003'].priceDropPct, -12);
	assert.equal(hist.byBbl['1008300003'].priceHistory.length, 2);
	assert.equal(hist.byBbl['4001420001'].pastListings.length, 1);
	assert.equal(hist.byBbl['4001420001'].pastListings[0].monthlyRentUsd, 7500);
});

test('SQLite listingsDb persists live discoveries, price cuts, removed listings, and window signs', () => {
	const tmpDbPath = join(tmpdir(), `nyc-storefront-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
	const db = openSqliteAt(tmpDbPath);
	assert.ok(db, 'node:sqlite DatabaseSync should open temp SQLite database');

	try {
		upsertListingSighting(
			{
				bbl: '3023450010',
				address: '210 Bedford Ave',
				borough: 'Brooklyn',
				clusterId: 'c-12',
				lat: 40.717,
				lng: -73.957,
				url: 'https://www.loopnet.com/Listing/210-Bedford-Ave/12345678/',
				title: '210 Bedford Ave Retail',
				broker: 'RIPCO',
				askingRent: '$20,000/mo',
				sqft: 1600,
				monthlyRentUsd: 20000,
				annualPerSqftUsd: 150,
				snippet: 'Corner retail storefront',
				isPdf: false,
				publishedAt: null,
				costarId: '12345678',
				discoveredAt: '2026-11-10T12:00:00Z'
			},
			'live',
			db
		);
		// Second sighting with a 15% asking rent cut
		upsertListingSighting(
			{
				bbl: '3023450010',
				address: '210 Bedford Ave',
				borough: 'Brooklyn',
				clusterId: 'c-12',
				lat: 40.717,
				lng: -73.957,
				url: 'https://www.loopnet.com/Listing/210-Bedford-Ave/12345678/',
				title: '210 Bedford Ave Retail',
				broker: 'RIPCO',
				askingRent: '$17,000/mo',
				sqft: 1600,
				monthlyRentUsd: 17000,
				annualPerSqftUsd: 128,
				snippet: 'Corner retail storefront',
				isPdf: false,
				publishedAt: null,
				costarId: '12345678',
				discoveredAt: '2026-12-20T12:00:00Z'
			},
			'live',
			db
		);
		recordWindowSignSighting(
			{ bbl: '3023450010', signageText: 'FOR LEASE 212-555-0199', captureDate: '2026-09' },
			db
		);

		const live = getPersistedLiveListing('3023450010', db);
		assert.ok(live);
		assert.equal(live.monthlyRentUsd, 17000);
		assert.equal(live.priceDropPct, -15);

		const hist = getBuildingSqliteHistory('3023450010', db);
		assert.equal(hist.priceHistory.length, 2);
		assert.equal(hist.priceDropPct, -15);
		assert.equal(hist.windowSign?.signageText, 'FOR LEASE 212-555-0199');
		assert.equal(computePriceDropPct(hist.priceHistory), -15);
		assert.equal(getAllPersistedWindowSigns(db).some((w) => w.bbl === '3023450010'), true);

		markListingRemoved('3023450010', 'https://www.loopnet.com/Listing/210-Bedford-Ave/12345678/', db);
		const afterRemove = getBuildingSqliteHistory('3023450010', db);
		assert.equal(afterRemove.pastListings.length, 1);
		assert.ok(afterRemove.pastListings[0].removedAt);
		assert.equal(getRecentlyRemovedBbls(db).includes('3023450010'), true);

		// Static-only listing verified off-market creates a tombstone + archives immediately to pastListings
		markBblListingsRemoved(
			'4004520001',
			{
				bbl: '4004520001',
				address: '44-15 Vernon Blvd',
				borough: 'Queens',
				clusterId: 'c-1',
				lat: 40.75,
				lng: -73.95,
				url: 'https://www.loopnet.com/Listing/44-15-Vernon-Blvd/11111111/',
				title: '44-15 Vernon Blvd Retail',
				broker: 'LoopNet',
				askingRent: '$12,917/mo',
				sqft: 2500,
				monthlyRentUsd: 12917,
				annualPerSqftUsd: 62,
				snippet: 'Retail space',
				isPdf: false,
				publishedAt: null,
				costarId: '11111111',
				discoveredAt: '2026-12-01T00:00:00Z'
			},
			db
		);
		assert.equal(getRecentlyRemovedBbls(db).includes('4004520001'), true);
		assert.equal(getBuildingSqliteHistory('4004520001', db).pastListings.length, 1);
	} finally {
		try {
			db.close?.();
		} catch {}
		for (const suffix of ['', '-wal', '-shm']) {
			try {
				unlinkSync(tmpDbPath + suffix);
			} catch {}
		}
	}
});

test('extractWindowSignSearchTerm and buildFallbackListingQuery turn window-sign phone/broker OCR into 2nd-hop queries', () => {
	assert.equal(extractWindowSignSearchTerm('KSR 917.210.1101'), '917-210-1101');
	assert.equal(extractWindowSignSearchTerm('FOR LEASE ripcony.com'), 'ripcony.com');
	assert.equal(extractWindowSignSearchTerm('For Lease - Meridian Retail'), 'Meridian');
	assert.equal(extractWindowSignSearchTerm('FOR LEASE SPACE AVAILABLE'), null);

	const q = buildFallbackListingQuery({
		address: '1709 Amsterdam Ave',
		borough: 'Manhattan',
		alternateAddresses: [],
		operatorName: null,
		windowSignText: 'KSR 917.210.1101'
	});
	assert.ok(q);
	assert.match(q, /"917-210-1101"/);
	assert.match(q, /"1709 Amsterdam Ave"/);
});

test('parseDirectBrokerListingHtml accepts NYC ground-floor retail and rejects non-NYC, office-only, and leased pages', () => {
	const brooklynRetail = `<html><head><title>445 Bergen St Retail For Lease | Commercial Acquisitions</title><meta property="og:image" content="https://www.commercialacq.com/uploads/445-bergen.jpg" /></head><body><h1>445 Bergen St, Brooklyn, NY 11217</h1><p>1,400 SF prime ground floor retail storefront for lease in Park Slope. Asking $9,500/mo.</p></body></html>`;
	const ok = parseDirectBrokerListingHtml(
		brooklynRetail,
		'https://www.commercialacq.com/listings/445-bergen-st-brooklyn-ny/',
		'Commercial Acquisitions'
	);
	assert.ok(ok);
	assert.equal(ok.broker, 'Commercial Acquisitions');
	assert.equal(ok.sqft, 1400);
	assert.equal(ok.askingRent, '$9,500/mo');
	assert.equal(ok.photos.length, 1);

	const officeOnly = `<html><head><title>100 Park Ave 14th Floor Office | ESRT</title></head><body><h1>100 Park Ave, New York, NY 10017</h1><p>14th floor Class A office suite for lease, 8,500 SF.</p></body></html>`;
	assert.equal(
		parseDirectBrokerListingHtml(officeOnly, 'https://www.esrtreit.com/properties/100-park-ave-office/', 'Empire State Realty Trust'),
		null
	);

	const miamiRetail = `<html><head><title>1200 Lincoln Rd Retail | Thor Equities</title></head><body><h1>1200 Lincoln Rd, Miami Beach, FL 33139</h1><p>2,000 SF ground floor retail storefront for lease in Miami, Florida.</p></body></html>`;
	assert.equal(
		parseDirectBrokerListingHtml(miamiRetail, 'https://www.thorequities.com/property/1200-lincoln-rd/', 'Thor Equities'),
		null
	);

	const alreadyLeased = `<html><head><title>55 Mercer St — Leased | Verada</title></head><body><h1>55 Mercer St, New York, NY</h1><p>Ground floor retail storefront. Status: Leased.</p></body></html>`;
	assert.equal(
		parseDirectBrokerListingHtml(alreadyLeased, 'https://veradaretail.com/listings/55-mercer-st/', 'Verada Retail'),
		null
	);

	const devSiteForSale = `<html><head><title>172 East 122nd Street | Development Site for Sale in Harlem</title></head><body><h1>172 East 122nd Street | Development Site for Sale</h1><p>Manhattan NY 10035 retail zoning development site for sale.</p></body></html>`;
	assert.equal(
		parseDirectBrokerListingHtml(devSiteForSale, 'https://tristatecr.com/properties/172-e-122nd/', 'Tri State Commercial'),
		null
	);

	const officeForLease = `<html><head><title>1,250 SF | Move-In Ready Office Space For Lease</title></head><body><h1>71 Saint Nicholas Ave | Move-In Ready Office Space For Lease</h1><p>New York, NY 10026 near retail corridor.</p></body></html>`;
	assert.equal(
		parseDirectBrokerListingHtml(officeForLease, 'https://tristatecr.com/properties/71-st-nicholas/', 'Tri State Commercial'),
		null
	);
});

test('orderListingPhotosForHero prioritizes exterior shots and pushes floorplans/maps to back', () => {
	const mixed = orderListingPhotosForHero([
		{ url: 'https://images.loopnet.co.uk/i2/A/117/image.jpg', alt: '100 Main St - Floor Plan' },
		{ url: 'https://images.loopnet.co.uk/i2/B/117/image.jpg', alt: '100 Main St - Interior' },
		{ url: 'https://images.loopnet.co.uk/i2/C/117/image.jpg', alt: '100 Main St - Building Photo' }
	]);
	assert.equal(mixed.hasSuitableHero, true);
	assert.equal(mixed.ordered[0].alt, '100 Main St - Building Photo');
	assert.equal(mixed.ordered[1].alt, '100 Main St - Interior');
	assert.equal(mixed.ordered[2].alt, '100 Main St - Floor Plan');

	const schematicOnly = orderListingPhotosForHero([
		{ url: 'https://images.loopnet.co.uk/i2/A/117/image.jpg', alt: 'Retail Location Map' },
		{ url: 'https://images.loopnet.co.uk/i2/B/117/image.jpg', alt: 'Ground Floor Plan' }
	]);
	assert.equal(schematicOnly.hasSuitableHero, false);
});
