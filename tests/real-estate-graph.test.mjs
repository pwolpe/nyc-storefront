import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildDealTapeItems,
	buildLenderPortfolioSummary,
	classifyAssetClassFromPluto,
	lenderToSlug,
	resolveLenderBySlugOrName,
	searchLendersLocal
} from '../src/lib/realEstateGraph.ts';

test('lenderToSlug, resolveLenderBySlugOrName, and searchLendersLocal resolve major banks and dynamic lenders', () => {
	assert.equal(lenderToSlug('M&T Bank'), 'm-t-bank');
	assert.equal(lenderToSlug('JPMorgan Chase'), 'jpmorgan-chase');

	const citi = resolveLenderBySlugOrName('citibank');
	assert.ok(citi);
	assert.equal(citi.name, 'Citibank');
	assert.ok(citi.acrisPrefixes.includes('CITIBANK'));

	const alias = resolveLenderBySlugOrName('bofa');
	assert.ok(alias);
	assert.equal(alias.slug, 'bank-of-america');

	const dynamic = resolveLenderBySlugOrName('acme-bridge-capital');
	assert.ok(dynamic);
	assert.equal(dynamic.slug, 'acme-bridge-capital');
	assert.deepEqual(dynamic.acrisPrefixes, ['ACME BRIDGE CAPITAL']);

	const localHits = searchLendersLocal('citi');
	assert.ok(localHits.some((h) => h.slug === 'citibank' && h.href === '/lender/citibank'));
	assert.ok(searchLendersLocal('nycb').some((h) => h.slug === 'flagstar-bank' || h.slug === 'new-york-community-bank'));
});

test('classifyAssetClassFromPluto accurately identifies every NYC real estate asset class including office, auto/industrial, condo, walk-up, and land', () => {
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'O4', officeArea: 1700000 }).assetClass, 'office');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'G2', bldgArea: 6500 }).assetClass, 'industrial_auto');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'R4', residentialUnits: 60 }).assetClass, 'condo_coop');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'D4', residentialUnits: 80 }).assetClass, 'condo_coop');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'C7', residentialUnits: 35, retailArea: 2058 }).assetClass, 'mixed_use');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'C1', residentialUnits: 20, retailArea: 0 }).assetClass, 'multifamily');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'K4', retailArea: 4500 }).assetClass, 'retail');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'H2', bldgArea: 90000 }).assetClass, 'hotel');
	assert.equal(classifyAssetClassFromPluto({ bldgClass: 'V1', bldgArea: 0 }).assetClass, 'development_land');
});

test('buildLenderPortfolioSummary CEMA-deduplicates same-closing financings and rolls up top borrowers and asset classes', () => {
	const plutoByBbl = new Map([
		[
			'1007640061',
			{
				bbl: '1007640061',
				address: '240 West 15th Street',
				borough: 'Manhattan',
				bldgClass: 'C7',
				bldgArea: 16200,
				residentialUnits: 35,
				retailArea: 2058,
				lat: 40.7399,
				lng: -74.0005
			}
		],
		[
			'1013010001',
			{
				bbl: '1013010001',
				address: '245 Park Avenue',
				borough: 'Manhattan',
				bldgClass: 'O4',
				bldgArea: 1723993,
				residentialUnits: 0,
				officeArea: 1650000,
				lat: 40.7549,
				lng: -73.9748
			}
		]
	]);

	const res = buildLenderPortfolioSummary({
		slug: 'citibank',
		name: 'Citibank',
		matchedPatterns: ['CITIBANK'],
		masters: [
			// Same closing CEMA + MTGE on 240 W 15th St (should collapse into 1 $12M refinance)
			{ document_id: '2025040100100001', doc_type: 'CEMA', document_date: '2025-04-01', document_amt: '12000000' },
			{ document_id: '2025040100100002', doc_type: 'MTGE', document_date: '2025-04-01', document_amt: '3500000' },
			// Separate office loan on 245 Park Ave
			{ document_id: '2025061500200001', doc_type: 'MTGE', document_date: '2025-06-15', document_amt: '150000000' }
		],
		legals: [
			{ document_id: '2025040100100001', borough: '1', block: '764', lot: '61' },
			{ document_id: '2025040100100002', borough: '1', block: '764', lot: '61' },
			{ document_id: '2025061500200001', borough: '1', block: '1301', lot: '1' }
		],
		parties: [
			{ document_id: '2025040100100001', party_type: '1', name: '240 WEST 15TH STREET LLC' },
			{ document_id: '2025040100100001', party_type: '2', name: 'CITIBANK, N.A.' },
			{ document_id: '2025061500200001', party_type: '1', name: '245 PARK JV LLC' },
			{ document_id: '2025061500200001', party_type: '2', name: 'CITIBANK, N.A.' }
		],
		plutoByBbl,
		buildBuildingHref: (bbl) => `/building/${bbl}`
	});

	assert.equal(res.totalDeals, 2);
	assert.equal(res.totalVolume, 162_000_000);
	assert.equal(res.uniqueBuildings, 2);
	assert.equal(res.deals[0].address, '245 Park Avenue');
	assert.equal(res.deals[0].assetClass, 'office');
	assert.equal(res.deals[1].collapsedDocCount, 2);
	assert.equal(res.deals[1].isRefinance, true);
	assert.equal(res.mapPoints.length, 2);
	assert.equal(res.topBorrowers[0].name, '245 Park Jv LLC');
	assert.match(res.summaryLine, /\$162(?:\.0)?M/);
});

test('buildDealTapeItems deduplicates financings, computes $/sf, normalizes lenders, and preserves foreclosures & air rights', () => {
	const plutoByBbl = new Map([
		[
			'1007640061',
			{
				bbl: '1007640061',
				address: '240 West 15th Street',
				borough: 'Manhattan',
				bldgClass: 'C7',
				bldgArea: 17000,
				residentialUnits: 35,
				retailArea: 2058,
				lat: 40.7399,
				lng: -74.0005
			}
		]
	]);

	const tape = buildDealTapeItems({
		masters: [
			{ document_id: '2026110100100001', doc_type: 'DEED', recorded_datetime: '2026-11-05T00:00:00', document_amt: '17000000' },
			{ document_id: '2026110100100002', doc_type: 'CEMA', recorded_datetime: '2026-11-05T00:00:00', document_amt: '12000000' },
			{ document_id: '2026110100100003', doc_type: 'MTGE', recorded_datetime: '2026-11-05T00:00:00', document_amt: '4000000' },
			{ document_id: '2026110200100004', doc_type: 'LPNS', recorded_datetime: '2026-11-06T00:00:00', document_amt: '0' },
			{ document_id: '2026110300100005', doc_type: 'AIRRIGHT', recorded_datetime: '2026-11-07T00:00:00', document_amt: '5200000' }
		],
		legals: [
			{ document_id: '2026110100100001', borough: '1', block: '764', lot: '61' },
			{ document_id: '2026110100100002', borough: '1', block: '764', lot: '61' },
			{ document_id: '2026110100100003', borough: '1', block: '764', lot: '61' },
			{ document_id: '2026110200100004', borough: '1', block: '764', lot: '61' },
			{ document_id: '2026110300100005', borough: '1', block: '764', lot: '61' }
		],
		parties: [
			{ document_id: '2026110100100001', party_type: '1', name: 'SELLER CORP' },
			{ document_id: '2026110100100001', party_type: '2', name: '240 WEST 15TH STREET LLC' },
			{ document_id: '2026110100100002', party_type: '1', name: '240 WEST 15TH STREET LLC' },
			{ document_id: '2026110100100002', party_type: '2', name: 'CITIBANK, N.A.' }
		],
		plutoByBbl,
		buildBuildingHref: (bbl) => `/building/${bbl}`
	});

	assert.equal(tape.counts.sale, 1);
	assert.equal(tape.counts.financing, 1);
	assert.equal(tape.counts.foreclosure, 1);
	assert.equal(tape.counts.air_rights, 1);
	const sale = tape.deals.find((d) => d.kind === 'sale');
	assert.equal(sale?.pricePerSqft, 1000);
	const fin = tape.deals.find((d) => d.kind === 'financing');
	assert.equal(fin?.normalizedLender, 'Citibank');
	assert.equal(fin?.lenderSlug, 'citibank');
	assert.equal(fin?.collapsedDocCount, 2);
});
