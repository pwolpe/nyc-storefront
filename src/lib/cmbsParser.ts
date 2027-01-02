import type { CmbsLoanIntel, CmbsTenantLease } from './types.ts';

function readXmlTag(xml: string, tag: string): string | null {
	const re = new RegExp(`<(?:[a-z0-9_]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_]+:)?${tag}>`, 'i');
	const m = xml.match(re);
	if (!m) return null;
	return m[1]
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/\s+/g, ' ')
		.trim();
}

function readNum(xml: string, tag: string): number | null {
	const v = readXmlTag(xml, tag);
	if (!v) return null;
	const n = Number(v.replace(/[^0-9.-]/g, ''));
	return Number.isFinite(n) ? n : null;
}

function readPct(xml: string, tag: string): number | null {
	const n = readNum(xml, tag);
	if (n == null || n < 0) return null;
	// SEC ABS-EE stores occupancy/rates as decimals (e.g. 0.77 = 77%, 0.036694 = 3.67%)
	if (n <= 1.5) return Math.round(n * 10000) / 100;
	if (n <= 100) return Math.round(n * 100) / 100;
	return null;
}

function parseSecDateToIso(raw: string | null): string | null {
	if (!raw) return null;
	const s = raw.trim();
	// MM-DD-YYYY -> YYYY-MM-DD
	const mdy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
	if (mdy) return `${mdy[3]}-${mdy[1]}-${mdy[2]}`;
	const ymd = s.match(/^(\d{4}-\d{2}-\d{2})/);
	return ymd ? ymd[1] : null;
}

function titleCaseTenant(raw: string | null): string | null {
	if (!raw) return null;
	const s = raw.replace(/\s+/g, ' ').trim();
	if (!s || /^vacant$/i.test(s) || /^n\/?a$/i.test(s) || /^none$/i.test(s)) return null;
	if (s === s.toUpperCase() && s.length > 3) {
		return s
			.toLowerCase()
			.replace(/\b([a-z])/g, (c) => c.toUpperCase())
			.replace(/\b(Llc|Llp|Lp|Inc|Corp|Usa|Nyc|Na|Plc)\b/g, (m) => m.toUpperCase());
	}
	return s;
}

export function normalizeStreetForCmbsMatch(addr: string): { house: string; street: string } | null {
	const s = (addr || '')
		.toLowerCase()
		.replace(/\bavenue of (?:the )?americas\b/g, '6 ave')
		.replace(/\bwest\b/g, 'w')
		.replace(/\beast\b/g, 'e')
		.replace(/\bnorth\b/g, 'n')
		.replace(/\bsouth\b/g, 's')
		.replace(/\bfirst\b/g, '1')
		.replace(/\bsecond\b/g, '2')
		.replace(/\bthird\b/g, '3')
		.replace(/\bfourth\b/g, '4')
		.replace(/\bfifth\b/g, '5')
		.replace(/\bsixth\b/g, '6')
		.replace(/\bseventh\b/g, '7')
		.replace(/\beighth\b/g, '8')
		.replace(/\bninth\b/g, '9')
		.replace(/\btenth\b/g, '10')
		.replace(/\beleventh\b/g, '11')
		.replace(/\btwelfth\b/g, '12')
		.replace(/(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/\b(?:avenue|ave\.?)\b/g, 'ave')
		.replace(/\b(?:street|st\.?)\b/g, 'st')
		.replace(/\b(?:boulevard|blvd\.?)\b/g, 'blvd')
		.replace(/\b(?:place|pl\.?)\b/g, 'pl')
		.replace(/\b(?:plaza|plz\.?)\b/g, 'plaza')
		.replace(/\b(?:broadway|bdwy)\b/g, 'broadway')
		.replace(/[^a-z0-9-\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	const m = s.match(/^(\d+(?:-\d+)?)\s+(.+)$/);
	if (!m) return null;
	// If house is a range like 245-249, take leading number for comparison
	const house = m[1].split('-')[0];
	const street = m[2].trim();
	if (!house || street.length < 2) return null;
	return { house, street };
}

const NYC_CITIES = new Set([
	'new york',
	'manhattan',
	'brooklyn',
	'bronx',
	'queens',
	'staten island',
	'long island city',
	'astoria',
	'flushing',
	'jamaica',
	'forest hills',
	'jackson heights',
	'elmhurst',
	'ridgewood',
	'woodside',
	'sunnyside',
	'bayside',
	'brooklyn heights',
	'williamsburg',
	'harlem'
]);

export function cmbsPropertyMatchesNycAddress(
	targetAddress: string,
	propAddress: string | null,
	propName: string | null,
	propState: string | null,
	propCity: string | null,
	propZip: string | null
): boolean {
	if (propState && propState.trim().toUpperCase() !== 'NY') return false;
	const cityLow = (propCity || '').trim().toLowerCase();
	const zip = (propZip || '').trim().slice(0, 5);
	const isNycZip = /^(100|101|102|103|104|111|112|113|114|116)/.test(zip);
	if (!isNycZip && cityLow && !NYC_CITIES.has(cityLow)) return false;

	const target = normalizeStreetForCmbsMatch(targetAddress);
	if (!target) return false;

	for (const cand of [propAddress, propName]) {
		if (!cand) continue;
		const parsed = normalizeStreetForCmbsMatch(cand);
		if (!parsed) continue;
		if (parsed.house !== target.house) continue;
		if (
			parsed.street === target.street ||
			parsed.street.startsWith(target.street + ' ') ||
			target.street.startsWith(parsed.street + ' ')
		) {
			return true;
		}
	}
	return false;
}

/**
 * Parses a single `<assets>...</assets>` XML block from an SEC EDGAR ABS-EE EX-102 filing.
 */
export function parseCmbsAssetXml(
	assetXml: string,
	meta: {
		trustName: string;
		cik: string;
		accessionNumber: string;
		filingDate: string;
		secUrl: string;
	}
): CmbsLoanIntel | null {
	const propXml = readXmlTag(assetXml, 'property') || assetXml;
	const propertyName = readXmlTag(propXml, 'propertyName') || readXmlTag(propXml, 'propertyAddress') || '';
	const propertyAddress = readXmlTag(propXml, 'propertyAddress') || propertyName;
	if (!propertyAddress) return null;

	const originalLoanAmount = readNum(assetXml, 'originalLoanAmount');
	const currentBalance =
		readNum(assetXml, 'reportPeriodEndActualBalanceAmount') ??
		readNum(assetXml, 'reportPeriodEndScheduledLoanBalanceAmount') ??
		readNum(assetXml, 'reportPeriodBeginningScheduleLoanBalanceAmount') ??
		originalLoanAmount;

	const interestRatePct =
		readPct(assetXml, 'reportPeriodInterestRatePercentage') ??
		readPct(assetXml, 'originalInterestRatePercentage');

	const maturityDate = parseSecDateToIso(readXmlTag(assetXml, 'maturityDate'));
	const isInterestOnly = (readXmlTag(assetXml, 'interestOnlyIndicator') || '').toLowerCase() === 'true';

	const valuationAtSecuritization = readNum(propXml, 'valuationSecuritizationAmount');
	const mostRecentValuation = readNum(propXml, 'mostRecentValuationAmount');

	const occupancyAtSecuritizationPct = readPct(propXml, 'physicalOccupancySecuritizationPercentage');
	const mostRecentOccupancyPct = readPct(propXml, 'mostRecentPhysicalOccupancyPercentage');

	const noiAtSecuritization = readNum(propXml, 'netOperatingIncomeSecuritizationAmount');
	const mostRecentNoi = readNum(propXml, 'mostRecentNetOperatingIncomeAmount');
	const mostRecentRevenue = readNum(propXml, 'mostRecentRevenueAmount');
	const mostRecentOpex = readNum(propXml, 'operatingExpensesAmount');
	const financialsPeriodEnd = parseSecDateToIso(readXmlTag(propXml, 'mostRecentFinancialsEndDate'));

	const dscrAtSecuritization = readNum(propXml, 'debtServiceCoverageNetOperatingIncomeSecuritizationPercentage');
	const mostRecentDscr = readNum(propXml, 'mostRecentDebtServiceCoverageNetOperatingIncomePercentage');

	const specialServicerTransferDate = parseSecDateToIso(
		readXmlTag(assetXml, 'mostRecentSpecialServicerTransferDate')
	);
	const masterServicerReturnDate = parseSecDateToIso(
		readXmlTag(assetXml, 'mostRecentMasterServicerReturnDate')
	);
	const inSpecialServicing = Boolean(
		specialServicerTransferDate &&
			(!masterServicerReturnDate || specialServicerTransferDate > masterServicerReturnDate)
	);
	const paymentStatusCode = readXmlTag(assetXml, 'paymentStatusLoanCode');
	const isDelinquent = Boolean(paymentStatusCode && !['0', 'A', 'B'].includes(paymentStatusCode.toUpperCase()));
	const isWatchlistOrDistressed =
		inSpecialServicing ||
		isDelinquent ||
		(mostRecentDscr != null && mostRecentDscr > 0 && mostRecentDscr < 1.15) ||
		(mostRecentOccupancyPct != null && mostRecentOccupancyPct > 0 && mostRecentOccupancyPct < 75);

	const topTenants: CmbsTenantLease[] = [];
	const tenantDefs: Array<[string, string, string]> = [
		['largestTenant', 'squareFeetLargestTenantNumber', 'leaseExpirationLargestTenantDate'],
		['secondLargestTenant', 'squareFeetSecondLargestTenantNumber', 'leaseExpirationSecondLargestTenantDate'],
		['thirdLargestTenant', 'squareFeetThirdLargestTenantNumber', 'leaseExpirationThirdLargestTenantDate']
	];
	for (const [nameTag, sfTag, expTag] of tenantDefs) {
		const name = titleCaseTenant(readXmlTag(propXml, nameTag));
		if (!name) continue;
		topTenants.push({
			name,
			sqft: readNum(propXml, sfTag),
			leaseExpiration: parseSecDateToIso(readXmlTag(propXml, expTag))
		});
	}

	return {
		trustName: meta.trustName,
		cik: meta.cik,
		accessionNumber: meta.accessionNumber,
		filingDate: meta.filingDate,
		secUrl: meta.secUrl,
		propertyName,
		propertyAddress,
		propertyTypeCode: readXmlTag(propXml, 'propertyTypeCode'),
		netRentableSqft: readNum(propXml, 'netRentableSquareFeetNumber'),
		originators: readXmlTag(assetXml, 'originatorName'),
		primaryServicer: readXmlTag(assetXml, 'primaryServicerName'),
		originalLoanAmount,
		currentBalance,
		interestRatePct,
		maturityDate,
		isInterestOnly,
		valuationAtSecuritization,
		mostRecentValuation,
		occupancyAtSecuritizationPct,
		mostRecentOccupancyPct,
		noiAtSecuritization,
		mostRecentNoi,
		mostRecentRevenue,
		mostRecentOpex,
		financialsPeriodEnd,
		dscrAtSecuritization,
		mostRecentDscr,
		specialServicerTransferDate,
		masterServicerReturnDate,
		inSpecialServicing,
		paymentStatusCode,
		isWatchlistOrDistressed,
		topTenants
	};
}

/**
 * Scans a full SEC EDGAR ABS-EE EX-102 XML document for the `<assets>` block matching `targetAddress` in NYC.
 */
export function extractCmbsAssetForAddress(
	fullXml: string,
	targetAddress: string,
	meta: {
		trustName: string;
		cik: string;
		accessionNumber: string;
		filingDate: string;
		secUrl: string;
	}
): CmbsLoanIntel | null {
	if (!fullXml || !targetAddress) return null;
	const assetRe = /<(?:[a-z0-9_]+:)?assets(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z0-9_]+:)?assets>/gi;
	let m: RegExpExecArray | null;
	while ((m = assetRe.exec(fullXml)) !== null) {
		const block = m[1];
		const propXml = readXmlTag(block, 'property') || block;
		const propAddr = readXmlTag(propXml, 'propertyAddress');
		const propName = readXmlTag(propXml, 'propertyName');
		const propState = readXmlTag(propXml, 'propertyState');
		const propCity = readXmlTag(propXml, 'propertyCity');
		const propZip = readXmlTag(propXml, 'propertyZip');
		if (cmbsPropertyMatchesNycAddress(targetAddress, propAddr, propName, propState, propCity, propZip)) {
			return parseCmbsAssetXml(block, meta);
		}
	}
	return null;
}
