import test from 'node:test';
import assert from 'node:assert/strict';
import {
	expandStreetVariants,
	googleMapsBuildingUrl,
	linkifyProse,
	resolveBusinessLink
} from '../src/lib/proseLinks.ts';

test('expandStreetVariants handles NYC suffixes, ordinals, and optional compass stripping', () => {
	const addr = expandStreetVariants('581 2ND AVE');
	assert.ok(addr.some((v) => v.toLowerCase() === '581 2nd ave'));
	assert.ok(addr.some((v) => v.toLowerCase() === '581 2nd avenue'));
	assert.ok(addr.some((v) => v.toLowerCase() === '581 second ave'));

	const street = expandStreetVariants('E 33RD ST', true);
	assert.ok(street.some((v) => v.toLowerCase() === '33rd street'));
	assert.ok(street.some((v) => v.toLowerCase() === 'e 33rd st'));
});

test('linkifyProse links buildings and streets from cluster prose without overlapping or repeating', () => {
	const prose =
		'The towering vacancy rate along this industrial waterfront cluster is driven by large-scale commercial properties, led by 581 2nd Ave, which single-handedly accounts for nearly half of all empty bays. Despite recent leasing momentum, industrial side streets like 33rd Street continue to struggle, and 581 2nd Ave remains key.';

	const targets = [
		{
			key: 'bldg:3006820001',
			aliases: expandStreetVariants('581 2ND AVE'),
			href: '/building/3006820001/581-2nd-ave',
			kind: 'building',
			priority: 70
		},
		{
			key: 'street:2nd-ave',
			aliases: expandStreetVariants('2ND AVE'),
			href: '/block/brooklyn/2nd-ave/32nd-st-to-33rd-st',
			kind: 'block',
			priority: 40
		},
		{
			key: 'street:33rd-st',
			aliases: expandStreetVariants('33RD ST', true),
			href: '/block/brooklyn/33rd-st/2nd-ave-to-3rd-ave',
			kind: 'block',
			priority: 40
		}
	];

	const tokens = linkifyProse(prose, targets);
	const links = tokens.filter((t) => t.type === 'link');

	// First mention of "581 2nd Ave" linked to building, NOT "2nd Ave", and second mention NOT linked
	assert.equal(links.length, 2);
	assert.equal(links[0].text, '581 2nd Ave');
	assert.equal(links[0].href, '/building/3006820001/581-2nd-ave');
	assert.equal(links[1].text, '33rd Street');
	assert.equal(links[1].href, '/block/brooklyn/33rd-st/2nd-ave-to-3rd-ave');
});

test('linkifyProse never links street names immediately preceded by an unmapped house number', () => {
	const prose = 'Next door at 999 33rd Street is residential, while 33rd Street overall has high vacancy.';
	const targets = [
		{
			key: 'street:33rd-st',
			aliases: expandStreetVariants('33RD ST', true),
			href: '/block/brooklyn/33rd-st/2nd-ave-to-3rd-ave',
			kind: 'block',
			priority: 40
		}
	];
	const tokens = linkifyProse(prose, targets);
	const links = tokens.filter((t) => t.type === 'link');
	assert.equal(links.length, 1);
	// Should skip "999 33rd Street" and link the standalone "33rd Street"
	const reconstructed = tokens.map((t) => t.text).join('');
	assert.equal(reconstructed, prose);
	assert.ok(tokens[0].type === 'text' && tokens[0].text.includes('999 33rd Street'));
});

test('resolveBusinessLink prefers verified official website, falls back to clean citation, then Google Maps', () => {
	const places = [
		{
			name: 'Balthazar',
			businessStatus: 'OPERATIONAL',
			rating: 4.5,
			reviewCount: 4000,
			primaryType: 'French restaurant',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=123',
			websiteUrl: 'https://balthazarny.com/'
		},
		{
			name: 'Corner Bodega',
			businessStatus: 'OPERATIONAL',
			rating: 4.4,
			reviewCount: 42,
			primaryType: 'Deli',
			isGroundFloorRetail: true,
			mapsUrl: 'https://maps.google.com/?cid=456',
			websiteUrl: null
		}
	];

	const siteLink = resolveBusinessLink('Balthazar', places, []);
	assert.equal(siteLink?.isOfficialSite, true);
	assert.equal(siteLink?.href, 'https://balthazarny.com/');
	assert.equal(siteLink?.mapsUrl, 'https://maps.google.com/?cid=123');

	const mapsFallback = resolveBusinessLink('Corner Bodega', places, []);
	assert.equal(mapsFallback?.isOfficialSite, false);
	assert.equal(mapsFallback?.href, 'https://maps.google.com/?cid=456');

	// Citation fallback skips news/directories and picks matching official site
	const citeLink = resolveBusinessLink('Perros Y Vainas', [], [
		{ title: 'Yelp', url: 'https://www.yelp.com/biz/perros-y-vainas' },
		{ title: 'Perros Y Vainas Official', url: 'https://perrosyvainas.com/menu' }
	]);
	assert.equal(citeLink?.isOfficialSite, true);
	assert.equal(citeLink?.href, 'https://perrosyvainas.com/menu');
});

test('googleMapsBuildingUrl builds address or coordinate Maps URL cleanly', () => {
	const byAddr = googleMapsBuildingUrl({
		address: '184 Thompson St',
		borough: 'Manhattan',
		zipcode: '10012'
	});
	assert.ok(byAddr?.includes('google.com/maps/search'));
	assert.ok(byAddr?.includes('184%20Thompson%20St'));

	const byCoord = googleMapsBuildingUrl({
		address: 'BBL 1008340001',
		lat: 40.7485,
		lng: -73.9882
	});
	assert.equal(byCoord, 'https://www.google.com/maps/search/?api=1&query=40.748500,-73.988200');
});
