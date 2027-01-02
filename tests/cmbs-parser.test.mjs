import test from 'node:test';
import assert from 'node:assert/strict';
import {
	cmbsPropertyMatchesNycAddress,
	extractCmbsAssetForAddress,
	normalizeStreetForCmbsMatch
} from '../src/lib/cmbsParser.ts';

const SAMPLE_245_PARK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<assetData>
  <assets>
    <assetNumber>12</assetNumber>
    <property>
      <propertyName>245 PARK AVENUE</propertyName>
      <propertyAddress>245 PARK AVENUE</propertyAddress>
      <propertyCity>Worcester</propertyCity>
      <propertyState>MA</propertyState>
      <propertyZip>01609</propertyZip>
    </property>
  </assets>
  <assets>
    <assetNumber>27</assetNumber>
    <originatorName>JP Morgan Chase Bank, Natixis Real Estate Capital LLC</originatorName>
    <originalLoanAmount>15000000.00</originalLoanAmount>
    <maturityDate>06-01-2027</maturityDate>
    <originalInterestRatePercentage>0.036694</originalInterestRatePercentage>
    <interestOnlyIndicator>true</interestOnlyIndicator>
    <property>
      <propertyName>245 PARK AVENUE</propertyName>
      <propertyAddress>245 PARK AVENUE</propertyAddress>
      <propertyCity>New York</propertyCity>
      <propertyState>NY</propertyState>
      <propertyZip>10167</propertyZip>
      <propertyTypeCode>OF</propertyTypeCode>
      <netRentableSquareFeetNumber>1723993</netRentableSquareFeetNumber>
      <valuationSecuritizationAmount>2210000000.00</valuationSecuritizationAmount>
      <physicalOccupancySecuritizationPercentage>0.91</physicalOccupancySecuritizationPercentage>
      <mostRecentPhysicalOccupancyPercentage>0.77</mostRecentPhysicalOccupancyPercentage>
      <largestTenant>SOCIETE GENERALE</largestTenant>
      <squareFeetLargestTenantNumber>524212</squareFeetLargestTenantNumber>
      <leaseExpirationLargestTenantDate>10-31-2032</leaseExpirationLargestTenantDate>
      <secondLargestTenant>ARES MANAGEMENT</secondLargestTenant>
      <squareFeetSecondLargestTenantNumber>211358</squareFeetSecondLargestTenantNumber>
      <leaseExpirationSecondLargestTenantDate>06-30-2043</leaseExpirationSecondLargestTenantDate>
      <thirdLargestTenant>Houlihan Lokey Inc</thirdLargestTenant>
      <squareFeetThirdLargestTenantNumber>182291</squareFeetThirdLargestTenantNumber>
      <leaseExpirationThirdLargestTenantDate>06-30-2034</leaseExpirationThirdLargestTenantDate>
      <mostRecentFinancialsEndDate>09-30-2024</mostRecentFinancialsEndDate>
      <mostRecentRevenueAmount>105117859.00</mostRecentRevenueAmount>
      <operatingExpensesAmount>52647742.44</operatingExpensesAmount>
      <netOperatingIncomeSecuritizationAmount>115307942.00</netOperatingIncomeSecuritizationAmount>
      <mostRecentNetOperatingIncomeAmount>52470116.56</mostRecentNetOperatingIncomeAmount>
      <debtServiceCoverageNetOperatingIncomeSecuritizationPercentage>2.87</debtServiceCoverageNetOperatingIncomeSecuritizationPercentage>
      <mostRecentDebtServiceCoverageNetOperatingIncomePercentage>1.7088</mostRecentDebtServiceCoverageNetOperatingIncomePercentage>
    </property>
    <reportPeriodEndActualBalanceAmount>15000000.00</reportPeriodEndActualBalanceAmount>
    <reportPeriodInterestRatePercentage>0.036694</reportPeriodInterestRatePercentage>
    <paymentStatusLoanCode>0</paymentStatusLoanCode>
    <primaryServicerName>Wells Fargo Bank, NA</primaryServicerName>
    <mostRecentSpecialServicerTransferDate>11-18-2021</mostRecentSpecialServicerTransferDate>
    <mostRecentMasterServicerReturnDate>11-14-2022</mostRecentMasterServicerReturnDate>
  </assets>
</assetData>`;

test('normalizeStreetForCmbsMatch and cmbsPropertyMatchesNycAddress enforce exact NYC street + state match', () => {
	assert.deepEqual(normalizeStreetForCmbsMatch('245 Park Avenue'), { house: '245', street: 'park ave' });
	assert.deepEqual(normalizeStreetForCmbsMatch('1251 Avenue of the Americas'), { house: '1251', street: '6 ave' });

	assert.equal(
		cmbsPropertyMatchesNycAddress('245 Park Ave', '245 PARK AVENUE', null, 'NY', 'New York', '10167'),
		true
	);
	// Rejects Worcester, MA false positive even with identical street address
	assert.equal(
		cmbsPropertyMatchesNycAddress('245 Park Ave', '245 PARK AVENUE', null, 'MA', 'Worcester', '01609'),
		false
	);
	// Rejects different house number on Park Ave
	assert.equal(
		cmbsPropertyMatchesNycAddress('245 Park Ave', '200 PARK AVENUE', null, 'NY', 'New York', '10166'),
		false
	);
});

test('extractCmbsAssetForAddress parses 245 Park Ave SEC EDGAR EX-102 XML accurately and skips out-of-state assets', () => {
	const parsed = extractCmbsAssetForAddress(SAMPLE_245_PARK_XML, '245 Park Ave', {
		trustName: 'Citigroup Commercial Mortgage Trust 2017-P8',
		cik: '1715824',
		accessionNumber: '0001628297-25-000133',
		filingDate: '2025-03-03',
		secUrl: 'https://www.sec.gov/Archives/edgar/data/1715824/000162829725000133/ex102.xml'
	});

	assert.ok(parsed);
	assert.equal(parsed.propertyName, '245 PARK AVENUE');
	assert.equal(parsed.netRentableSqft, 1723993);
	assert.equal(parsed.valuationAtSecuritization, 2210000000);
	assert.equal(parsed.occupancyAtSecuritizationPct, 91);
	assert.equal(parsed.mostRecentOccupancyPct, 77);
	assert.equal(parsed.interestRatePct, 3.67);
	assert.equal(parsed.maturityDate, '2027-06-01');
	assert.equal(parsed.isInterestOnly, true);
	assert.equal(parsed.mostRecentDscr, 1.7088);
	// Returned to master servicer in 2022 after 2021 transfer -> NOT currently in special servicing
	assert.equal(parsed.inSpecialServicing, false);
	assert.equal(parsed.isWatchlistOrDistressed, false);
	assert.equal(parsed.topTenants.length, 3);
	assert.equal(parsed.topTenants[0].name, 'Societe Generale');
	assert.equal(parsed.topTenants[0].sqft, 524212);
	assert.equal(parsed.topTenants[0].leaseExpiration, '2032-10-31');
});

test('extractCmbsAssetForAddress flags active special servicing and low DSCR distress', () => {
	const distressedXml = SAMPLE_245_PARK_XML
		.replace('<mostRecentMasterServicerReturnDate>11-14-2022</mostRecentMasterServicerReturnDate>', '')
		.replace('<mostRecentDebtServiceCoverageNetOperatingIncomePercentage>1.7088</mostRecentDebtServiceCoverageNetOperatingIncomePercentage>', '<mostRecentDebtServiceCoverageNetOperatingIncomePercentage>0.94</mostRecentDebtServiceCoverageNetOperatingIncomePercentage>');

	const parsed = extractCmbsAssetForAddress(distressedXml, '245 Park Avenue', {
		trustName: 'Test Trust',
		cik: '1',
		accessionNumber: '0001',
		filingDate: '2026-01-01',
		secUrl: 'https://www.sec.gov/test'
	});

	assert.ok(parsed);
	assert.equal(parsed.inSpecialServicing, true);
	assert.equal(parsed.isWatchlistOrDistressed, true);
});
