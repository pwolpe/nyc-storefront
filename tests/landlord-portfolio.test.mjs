import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildLandlordPortfolioSummary,
	classifyPlutoBuildingClass,
	computeNearbyPortfolioBuildings,
	computePortfolioScale,
	formatCompactMoney,
	formatPortfolioEntityHeadline,
	formatPortfolioFinancingPosture,
	formatShortMiles,
	isLikelyLenderName,
	normalizeLenderName,
	parseOwnerSearchQuery,
	rollupLandlordAcris
} from '../src/lib/landlordPortfolio.ts';

const FLOWERY_CLICHE_RE =
	/\b(?:standing\s+proudly|boasts?\b|boasting\b|nestled\b|vibrant\b|charming\b|bustling\b|timeless\b|beloved\b|iconic\b|rich\s+(?:history|tradition))\b/i;

test('normalizeLenderName collapses bank subsidiaries and suffixes while ignoring MERS', () => {
	assert.equal(normalizeLenderName('CITI REAL ESTATE FUNDING INC.'), 'Citibank');
	assert.equal(normalizeLenderName('CITIBANK, N.A.'), 'Citibank');
	assert.equal(normalizeLenderName('CITIZENS BANK, N.A.'), 'Citizens Bank');
	assert.equal(normalizeLenderName('JPMORGAN CHASE BANK, N.A.'), 'JPMorgan Chase');
	assert.equal(normalizeLenderName('SANTANDER BANK, N.A.'), 'Santander Bank');
	assert.equal(normalizeLenderName('FIRST REPUBLIC BANK, FSB'), 'First Republic Bank');
	assert.equal(normalizeLenderName('MANUFACTURERS AND TRADERS TRUST COMPANY'), 'M&T Bank');
	assert.equal(normalizeLenderName('ACORE CAPITAL MORTGAGE, LP, AS ADMINISTRATIVE AGENT'), 'Acore Capital Mortgage');
	assert.equal(normalizeLenderName('ACORE CAPITAL MORTGAGE LLC'), 'Acore Capital Mortgage');
	assert.equal(normalizeLenderName('MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.'), null);
	assert.equal(normalizeLenderName('N/A'), null);
	assert.equal(isLikelyLenderName('Emigrant Savings Bank'), true);
	assert.equal(isLikelyLenderName('240 Associates, LLC'), false);
});

test('classifyPlutoBuildingClass and computePortfolioScale compute area-weighted shares and borough splits', () => {
	assert.equal(classifyPlutoBuildingClass('C7'), 'walkup');
	assert.equal(classifyPlutoBuildingClass('D7'), 'elevator');
	assert.equal(classifyPlutoBuildingClass('S5'), 'mixed');
	assert.equal(classifyPlutoBuildingClass('K4'), 'commercial');
	assert.equal(classifyPlutoBuildingClass('A4'), 'other');

	const scale = computePortfolioScale([
		{ bbl: '1007640061', borough: 'Manhattan', bldgArea: 23112, residentialUnits: 35, bldgClass: 'C7' },
		{ bbl: '1006080009', borough: 'Manhattan', bldgArea: 30000, residentialUnits: 32, bldgClass: 'D7' },
		{ bbl: '1004100044', borough: 'Manhattan', bldgArea: 16888, residentialUnits: 20, bldgClass: 'C4' }
	]);

	assert.equal(scale.totalSqft, 70000);
	assert.equal(scale.totalResidentialUnits, 87);
	assert.equal(scale.matchedPlutoBuildings, 3);
	assert.deepEqual(scale.boroughCounts, { Manhattan: 3 });
	assert.equal(scale.categoryCounts.walkup, 2);
	assert.equal(scale.categoryCounts.elevator, 1);
	assert.equal(scale.categoryShares[0].category, 'walkup');
	assert.equal(scale.categoryShares[0].pct, 57); // (23112+16888)/70000 = 57.1%
	assert.equal(scale.categoryShares[1].category, 'elevator');
	assert.equal(scale.categoryShares[1].pct, 43);
});

test('rollupLandlordAcris collapses CEMA + gap MTGE + AL&R and blanket multi-lot filings without double-counting', () => {
	// Realistic Sanieoff portfolio fixture:
	// 1) 2026-06-11 blanket refi on 122 & 124 Ludlow: MTGE $5.2M + AGMT $18.5M + AL&R $18.5M + $0 DEED
	//    -> MUST become ONE $18.5M Citibank Refinance / CEMA covering both BBLs (NOT $42.2M!)
	// 2) 2025-02-07 three separate same-day Citibank refis on 3 DIFFERENT lots (37 7 Ave, 25 Grove, 37 King)
	//    -> MUST remain 3 distinct deals ($22.65M, $14M, $12M)
	// 3) 2024-09-19 acquisition of 5 Jones St ($7M DEED + $3.65M Citizens Bank AGMT + $101k MTGE + $3.65M AL&R)
	//    -> MUST become ONE $7M sale + ONE $3.65M Acquisition loan (Citizens Bank)
	const result = rollupLandlordAcris({
		bblCount: 6,
		now: new Date('2026-10-01T00:00:00Z'),
		addressByBbl: {
			'1004100043': '122 Ludlow Street',
			'1004100044': '124 Ludlow Street',
			'1006080009': '37 7th Avenue',
			'1005880077': '25 Grove Street',
			'1005200051': '37 King Street',
			'1005900075': '5 Jones Street'
		},
		legals: [
			// Blanket 122 + 124 Ludlow docs
			{ document_id: '20260611_DEED', borough: '1', block: '410', lot: '43' },
			{ document_id: '20260611_DEED', borough: '1', block: '410', lot: '44' },
			{ document_id: '20260611_MTGE', borough: '1', block: '410', lot: '43' },
			{ document_id: '20260611_MTGE', borough: '1', block: '410', lot: '44' },
			{ document_id: '20260611_AGMT', borough: '1', block: '410', lot: '43' },
			{ document_id: '20260611_AGMT', borough: '1', block: '410', lot: '44' },
			{ document_id: '20260611_ALR', borough: '1', block: '410', lot: '43' },
			{ document_id: '20260611_ALR', borough: '1', block: '410', lot: '44' },
			// Same-day Feb 7 2025 separate buildings
			{ document_id: '20250207_7A_MTGE', borough: '1', block: '608', lot: '9' },
			{ document_id: '20250207_7A_AGMT', borough: '1', block: '608', lot: '9' },
			{ document_id: '20250207_7A_ALR', borough: '1', block: '608', lot: '9' },
			{ document_id: '20250207_GR_AGMT', borough: '1', block: '588', lot: '77' },
			{ document_id: '20250207_GR_MTGE', borough: '1', block: '588', lot: '77' },
			{ document_id: '20250207_KG_AGMT', borough: '1', block: '520', lot: '51' },
			// 5 Jones St purchase + acquisition loan (older than 24m from 2026-10-01 -> outside 24m window!)
			{ document_id: '20240919_J_DEED', borough: '1', block: '590', lot: '75' },
			{ document_id: '20240919_J_MTGE', borough: '1', block: '590', lot: '75' },
			{ document_id: '20240919_J_AGMT', borough: '1', block: '590', lot: '75' },
			{ document_id: '20240919_J_ALR', borough: '1', block: '590', lot: '75' }
		],
		masters: [
			{ document_id: '20260611_DEED', doc_type: 'DEED', document_date: '2026-06-11', document_amt: '0' },
			{ document_id: '20260611_MTGE', doc_type: 'MTGE', document_date: '2026-06-11', document_amt: '5205534' },
			{ document_id: '20260611_AGMT', doc_type: 'AGMT', document_date: '2026-06-11', document_amt: '18500000' },
			{ document_id: '20260611_ALR', doc_type: 'AL&R', document_date: '2026-06-11', document_amt: '18500000' },
			{ document_id: '20250207_7A_MTGE', doc_type: 'MTGE', document_date: '2025-02-07', document_amt: '11195823' },
			{ document_id: '20250207_7A_AGMT', doc_type: 'AGMT', document_date: '2025-02-07', document_amt: '22650000' },
			{ document_id: '20250207_7A_ALR', doc_type: 'AL&R', document_date: '2025-02-07', document_amt: '22650000' },
			{ document_id: '20250207_GR_MTGE', doc_type: 'MTGE', document_date: '2025-02-07', document_amt: '5370720' },
			{ document_id: '20250207_GR_AGMT', doc_type: 'AGMT', document_date: '2025-02-07', document_amt: '14000000' },
			{ document_id: '20250207_KG_AGMT', doc_type: 'AGMT', document_date: '2025-02-07', document_amt: '12000000' },
			{ document_id: '20240919_J_DEED', doc_type: 'DEED', document_date: '2024-09-19', document_amt: '7000000' },
			{ document_id: '20240919_J_MTGE', doc_type: 'MTGE', document_date: '2024-09-19', document_amt: '101536' },
			{ document_id: '20240919_J_AGMT', doc_type: 'AGMT', document_date: '2024-09-19', document_amt: '3650000' },
			{ document_id: '20240919_J_ALR', doc_type: 'AL&R', document_date: '2024-09-19', document_amt: '3650000' }
		],
		parties: [
			{ document_id: '20260611_MTGE', party_type: '1', name: '122-124 LUDLOW STREET LLC' },
			{ document_id: '20260611_MTGE', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20260611_AGMT', party_type: '1', name: '122-124 LUDLOW STREET LLC' },
			{ document_id: '20260611_AGMT', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20260611_ALR', party_type: '1', name: '122-124 LUDLOW STREET LLC' },
			{ document_id: '20260611_ALR', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_7A_MTGE', party_type: '1', name: '162 WEST 13TH STREET LLC' },
			{ document_id: '20250207_7A_MTGE', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_7A_AGMT', party_type: '1', name: '162 WEST 13TH STREET LLC' },
			{ document_id: '20250207_7A_AGMT', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_7A_ALR', party_type: '1', name: '162 WEST 13TH STREET LLC' },
			{ document_id: '20250207_7A_ALR', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_GR_MTGE', party_type: '1', name: '25 GROVE STREET LLC' },
			{ document_id: '20250207_GR_MTGE', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_GR_AGMT', party_type: '1', name: '25 GROVE STREET LLC' },
			{ document_id: '20250207_GR_AGMT', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20250207_KG_AGMT', party_type: '1', name: '37 KING STREET LLC' },
			{ document_id: '20250207_KG_AGMT', party_type: '2', name: 'CITI REAL ESTATE FUNDING INC.' },
			{ document_id: '20240919_J_DEED', party_type: '1', name: '5 JONES STREET, LLC' },
			{ document_id: '20240919_J_DEED', party_type: '2', name: '5 JONES STREET NY LLC' },
			{ document_id: '20240919_J_MTGE', party_type: '1', name: '5 JONES STREET NY LLC' },
			{ document_id: '20240919_J_MTGE', party_type: '2', name: 'CITIZENS BANK, N.A.' },
			{ document_id: '20240919_J_AGMT', party_type: '1', name: '5 JONES STREET NY LLC' },
			{ document_id: '20240919_J_AGMT', party_type: '2', name: 'CITIZENS BANK, N.A.' },
			{ document_id: '20240919_J_ALR', party_type: '1', name: '5 JONES STREET NY LLC' },
			{ document_id: '20240919_J_ALR', party_type: '2', name: 'CITIZENS BANK, N.A.' }
		]
	});

	// Total collapsed deals: 1 Ludlow refi + 3 Feb 2025 refis + 1 Jones sale + 1 Jones acq loan = 6
	assert.equal(result.deals.length, 6);

	// Ludlow blanket refi is ONE $18.5M deal covering both lots with collapsedDocCount=3
	const ludlow = result.deals[0];
	assert.equal(ludlow.date, '2026-06-11');
	assert.equal(ludlow.amount, 18500000);
	assert.equal(ludlow.collapsedDocCount, 3);
	assert.equal(ludlow.normalizedLender, 'Citibank');
	assert.equal(ludlow.label, 'Refinance / CEMA');
	assert.deepEqual(ludlow.bbls, ['1004100043', '1004100044']);
	assert.deepEqual(ludlow.addresses, ['122 Ludlow Street', '124 Ludlow Street']);

	// 5 Jones St Citizens Bank financing paired with same-day deed is labeled "Acquisition loan"
	const jonesLoan = result.deals.find((d) => d.kind === 'financing' && d.date === '2024-09-19');
	assert.ok(jonesLoan);
	assert.equal(jonesLoan.amount, 3650000);
	assert.equal(jonesLoan.label, 'Acquisition loan');
	assert.equal(jonesLoan.normalizedLender, 'Citizens Bank');
	assert.equal(jonesLoan.collapsedDocCount, 3);

	// Lenders rollup: Citibank (4 deals, $67.15M) then Citizens Bank (1 deal, $3.65M)
	assert.equal(result.lenders.length, 2);
	assert.equal(result.lenders[0].name, 'Citibank');
	assert.equal(result.lenders[0].dealCount, 4);
	assert.equal(result.lenders[0].totalAmount, 18500000 + 22650000 + 14000000 + 12000000);
	assert.equal(result.lenders[1].name, 'Citizens Bank');
	assert.equal(result.lenders[1].dealCount, 1);

	// 24-month window from 2026-10-01 excludes 2024-09-19 (24m + 12d ago) and includes the 4 Citi refis
	assert.equal(result.recent24m.financingsCount, 4);
	assert.equal(result.recent24m.financingsVolume, 67150000);
	assert.equal(result.recent24m.acquisitionsCount, 0);
});

test('rollupLandlordAcris corrects reversed AGMT party_type 1/2 lender order and tracks LPNS foreclosures', () => {
	const result = rollupLandlordAcris({
		bblCount: 1,
		now: new Date('2026-10-01T00:00:00Z'),
		addressByBbl: { '1007640061': '240 West 15th Street' },
		legals: [
			{ document_id: 'DOC_REV', borough: '1', block: '764', lot: '61' },
			{ document_id: 'DOC_LPNS1', borough: '1', block: '764', lot: '61' },
			{ document_id: 'DOC_LPNS2', borough: '1', block: '764', lot: '61' }
		],
		masters: [
			{ document_id: 'DOC_REV', doc_type: 'AGMT', document_date: '2026-01-15', document_amt: '9300000' },
			{ document_id: 'DOC_LPNS1', doc_type: 'LPNS', document_date: '2026-08-01', document_amt: '0' },
			{ document_id: 'DOC_LPNS2', doc_type: 'LPNS', document_date: '2026-08-10', document_amt: '0' }
		],
		parties: [
			// Bank mistakenly filed as party_type 1, borrower LLC as party_type 2
			{ document_id: 'DOC_REV', party_type: '1', name: 'EMIGRANT SAVINGS BANK' },
			{ document_id: 'DOC_REV', party_type: '2', name: '240 ASSOCIATES, LLC' },
			{ document_id: 'DOC_LPNS1', party_type: '1', name: 'EMIGRANT SAVINGS BANK' }
		]
	});

	assert.equal(result.lenders.length, 1);
	assert.equal(result.lenders[0].name, 'Emigrant Bank');
	assert.equal(result.recent24m.foreclosuresCount, 1); // 2 LPNS within 10d collapsed into 1
	const lpns = result.deals.find((d) => d.kind === 'foreclosure');
	assert.ok(lpns);
	assert.equal(lpns.collapsedDocCount, 2);
});

test('buildLandlordPortfolioSummary and formatPortfolioFinancingPosture produce strictly factual prose', () => {
	const xray = {
		entityName: 'A Sanieoff',
		matchedVia: 'HPD Head Officer',
		totalBuildings: 12,
		totalStorefronts: 14,
		vacantStorefronts: 2,
		portfolioScale: computePortfolioScale([
			{ bbl: '1', borough: 'Manhattan', bldgArea: 108000, residentialUnits: 166, bldgClass: 'C7' },
			{ bbl: '2', borough: 'Manhattan', bldgArea: 78153, residentialUnits: 120, bldgClass: 'D7' }
		])
	};
	const acris = {
		bblCount: 12,
		deals: [],
		lenders: [
			{ name: 'Citibank', dealCount: 5, totalAmount: 87150000, latestDate: '2026-06-11', rawNames: ['Citi Real Estate Funding Inc.'] },
			{ name: 'Citizens Bank', dealCount: 3, totalAmount: 26450000, latestDate: '2024-09-19', rawNames: ['Citizens Bank, N.A.'] }
		],
		recent24m: {
			months: 24,
			acquisitionsCount: 3,
			acquisitionsVolume: 50500000,
			financingsCount: 7,
			financingsVolume: 110000000,
			foreclosuresCount: 0,
			leasesCount: 0
		},
		latestFilingDate: '2026-06-11'
	};

	const summary = buildLandlordPortfolioSummary(xray, acris);
	assert.match(summary, /A Sanieoff is linked via HPD Head Officer records to 12 Manhattan buildings/);
	assert.match(summary, /186,153 sq ft and 286 residential units/);
	assert.match(summary, /58% walk-up, 42% elevator/);
	assert.match(summary, /2 of 14 registered storefronts reported empty/);
	assert.match(summary, /3 purchases \(\$50\.5M\) and 7 financings \(\$110M\)/);
	assert.match(summary, /primarily with Citibank and Citizens Bank/);
	assert.equal(FLOWERY_CLICHE_RE.test(summary), false);

	const posture = formatPortfolioFinancingPosture(acris);
	assert.equal(posture, 'Past 24 mo ACRIS: 7 loans ($110M, Citibank / Citizens Bank) · 3 purchases ($50.5M)');

	// Dormant portfolio fallback
	const dormantSummary = buildLandlordPortfolioSummary(xray, {
		bblCount: 12,
		deals: [],
		lenders: [],
		recent24m: {
			months: 24,
			acquisitionsCount: 0,
			acquisitionsVolume: 0,
			financingsCount: 0,
			financingsVolume: 0,
			foreclosuresCount: 0,
			leasesCount: 0
		},
		latestFilingDate: '2016-04-12'
	});
	assert.match(dormantSummary, /No priced deeds or mortgages were recorded in ACRIS.*most recent filing: 2016/);
	assert.equal(formatCompactMoney(18500000), '$18.5M');
	assert.equal(formatCompactMoney(110000000), '$110M');
	assert.equal(formatCompactMoney(750000), '$750K');
});

test('formatPortfolioEntityHeadline strips single-building seed LLC suffix on multi-building HPD Head Officer portfolios', () => {
	assert.deepEqual(
		formatPortfolioEntityHeadline({
			entityName: 'A Sanieoff (240 West 15th Street LLC)',
			matchedVia: 'HPD Head Officer',
			totalBuildings: 12,
			plutoOwner: '240 WEST 15TH STREET LLC'
		}),
		{ title: 'A Sanieoff', seedEntity: '240 West 15th Street LLC' }
	);

	// Keeps umbrella management company parenthetical when distinct from plutoOwner
	assert.deepEqual(
		formatPortfolioEntityHeadline({
			entityName: 'Jane Goldman (GSL Enterprises)',
			matchedVia: 'HPD Head Officer',
			totalBuildings: 40,
			plutoOwner: '61 W 8TH LLC'
		}),
		{ title: 'Jane Goldman (GSL Enterprises)', seedEntity: null }
	);

	// Keeps full name on 1-building portfolios
	assert.deepEqual(
		formatPortfolioEntityHeadline({
			entityName: 'A Sanieoff (240 West 15th Street LLC)',
			matchedVia: 'HPD Head Officer',
			totalBuildings: 1,
			plutoOwner: '240 WEST 15TH STREET LLC'
		}),
		{ title: 'A Sanieoff (240 West 15th Street LLC)', seedEntity: null }
	);
});

test('computeNearbyPortfolioBuildings sorts vacant first then nearest across commercial and residential lots', () => {
	const res = computeNearbyPortfolioBuildings({
		seedBbl: '1007640061',
		seedLat: 40.7398,
		seedLng: -74.0011,
		seedBorough: 'Manhattan',
		buildings: [],
		otherBuildings: [
			{ bbl: '1007640061', address: '240 West 15 Street', borough: 'Manhattan', href: '/building/1007640061', isCurrent: true, lat: 40.7398, lng: -74.0011, residentialUnits: 35 },
			{ bbl: '1004100044', address: '124 Ludlow Street', borough: 'Manhattan', href: '/building/1004100044', isCurrent: false, lat: 40.7195, lng: -73.9885, residentialUnits: 18 },
			{ bbl: '1006080035', address: '106 West 13 Street', borough: 'Manhattan', href: '/building/1006080035', isCurrent: false, lat: 40.7372, lng: -73.9985, residentialUnits: 24 },
			{ bbl: '1006240041', address: '296 West 12 Street', borough: 'Manhattan', href: '/building/1006240041', isCurrent: false, lat: 40.7375, lng: -74.0040, residentialUnits: 28 }
		],
		buildHref: (bbl) => `/building/${bbl}`
	});

	assert.equal(res.radiusMiles, 0.5);
	assert.equal(res.nearbyCount, 2); // 106 W 13 & 296 W 12 within 0.5 mi; 124 Ludlow is ~1.5 mi away
	assert.equal(res.siblings.length, 3);
	assert.equal(res.siblings[0].address, '296 West 12 Street'); // ~0.22 mi
	assert.equal(res.siblings[1].address, '106 West 13 Street'); // ~0.23 mi
	assert.equal(res.siblings[2].address, '124 Ludlow Street');
	assert.equal(formatShortMiles(0.04), 'Same block');
	assert.equal(formatShortMiles(0.22), '0.2 mi');
});

test('parseOwnerSearchQuery classifies full names, surnames, LLC entities, and skips addresses/questions', () => {
	assert.deepEqual(parseOwnerSearchQuery('Abraham Sanieoff'), {
		kind: 'person_full',
		first: 'ABRAHAM',
		last: 'SANIEOFF',
		rawUpper: 'ABRAHAM SANIEOFF'
	});
	assert.deepEqual(parseOwnerSearchQuery('Sanieoff'), {
		kind: 'person_single',
		last: 'SANIEOFF',
		rawUpper: 'SANIEOFF'
	});
	assert.equal(parseOwnerSearchQuery('240 West 15th Street LLC').kind, 'entity');
	assert.equal(parseOwnerSearchQuery('240 West 15th Street').kind, 'skip');
	assert.equal(parseOwnerSearchQuery('Where are evictions spiking?').kind, 'skip');
	assert.equal(parseOwnerSearchQuery('ab').kind, 'skip');
});


