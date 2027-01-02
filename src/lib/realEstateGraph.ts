import { cleanAcrisPartyName, type AcrisPartyRow } from './acrisParties.ts';
import { formatCompactMoney, normalizeLenderName, type RawAcrisLegalRow, type RawAcrisMasterRow } from './landlordPortfolio.ts';
import type {
	DealTapeItem,
	DealTapeKind,
	DealTapeResponse,
	LenderBorrowerSummary,
	LenderDealItem,
	LenderPortfolioResponse,
	LenderSearchHit,
	RealEstateAssetClass
} from './types.ts';

export const ASSET_CLASS_LABELS: Record<RealEstateAssetClass, string> = {
	office: 'Office',
	multifamily: 'Multifamily',
	condo_coop: 'Condo / Co-op',
	retail: 'Retail',
	mixed_use: 'Mixed-Use',
	hotel: 'Hotel',
	industrial_auto: 'Industrial / Auto',
	development_land: 'Development / Land',
	other: 'Commercial / Other'
};

export interface LenderCatalogEntry {
	name: string;
	slug: string;
	category: string;
	acrisPrefixes: string[];
	aliases: string[];
}

export const LENDER_CATALOG: LenderCatalogEntry[] = [
	{
		name: 'Citibank',
		slug: 'citibank',
		category: 'Money-Center Bank',
		acrisPrefixes: ['CITIBANK', 'CITI REAL ESTATE FUNDING', 'CITICORP'],
		aliases: ['citi', 'citigroup', 'citi real estate']
	},
	{
		name: 'JPMorgan Chase',
		slug: 'jpmorgan-chase',
		category: 'Money-Center Bank',
		acrisPrefixes: ['JPMORGAN CHASE', 'JP MORGAN CHASE', 'CHASE MANHATTAN'],
		aliases: ['chase', 'jpm', 'jp morgan']
	},
	{
		name: 'Wells Fargo',
		slug: 'wells-fargo',
		category: 'Money-Center Bank',
		acrisPrefixes: ['WELLS FARGO BANK', 'WELLS FARGO'],
		aliases: ['wells']
	},
	{
		name: 'Bank of America',
		slug: 'bank-of-america',
		category: 'Money-Center Bank',
		acrisPrefixes: ['BANK OF AMERICA'],
		aliases: ['bofa', 'boa']
	},
	{
		name: 'Signature Bank',
		slug: 'signature-bank',
		category: 'NYC Regional Bank (Legacy)',
		acrisPrefixes: ['SIGNATURE BANK'],
		aliases: ['signature']
	},
	{
		name: 'Flagstar Bank',
		slug: 'flagstar-bank',
		category: 'NYC Regional Bank',
		acrisPrefixes: ['FLAGSTAR BANK', 'NEW YORK COMMUNITY BANK'],
		aliases: ['flagstar', 'nycb']
	},
	{
		name: 'New York Community Bank',
		slug: 'new-york-community-bank',
		category: 'NYC Multifamily Lender',
		acrisPrefixes: ['NEW YORK COMMUNITY BANK', 'FLAGSTAR BANK'],
		aliases: ['nycb']
	},
	{
		name: 'First Republic Bank',
		slug: 'first-republic-bank',
		category: 'Private / CRE Bank (Legacy)',
		acrisPrefixes: ['FIRST REPUBLIC BANK'],
		aliases: ['first republic']
	},
	{
		name: 'Goldman Sachs',
		slug: 'goldman-sachs',
		category: 'Investment Bank',
		acrisPrefixes: ['GOLDMAN SACHS MORTGAGE', 'GOLDMAN SACHS BANK'],
		aliases: ['gs', 'goldman']
	},
	{
		name: 'Morgan Stanley',
		slug: 'morgan-stanley',
		category: 'Investment Bank',
		acrisPrefixes: ['MORGAN STANLEY MORTGAGE', 'MORGAN STANLEY BANK'],
		aliases: ['ms']
	},
	{
		name: 'Deutsche Bank',
		slug: 'deutsche-bank',
		category: 'Investment Bank',
		acrisPrefixes: ['DEUTSCHE BANK'],
		aliases: ['db']
	},
	{
		name: 'Santander Bank',
		slug: 'santander-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['SANTANDER BANK', 'SOVEREIGN BANK'],
		aliases: ['santander']
	},
	{
		name: 'M&T Bank',
		slug: 'm-t-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['MANUFACTURERS AND TRADERS TRUST', 'M&T BANK'],
		aliases: ['m&t', 'mt bank']
	},
	{
		name: 'Capital One',
		slug: 'capital-one',
		category: 'National Bank',
		acrisPrefixes: ['CAPITAL ONE'],
		aliases: ['cap one']
	},
	{
		name: 'TD Bank',
		slug: 'td-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['TD BANK'],
		aliases: ['td']
	},
	{
		name: 'Citizens Bank',
		slug: 'citizens-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['CITIZENS BANK'],
		aliases: ['citizens']
	},
	{
		name: 'Dime Community Bank',
		slug: 'dime-community-bank',
		category: 'NYC Community Bank',
		acrisPrefixes: ['DIME COMMUNITY BANK', 'DIME SAVINGS BANK'],
		aliases: ['dime']
	},
	{
		name: 'Apple Bank',
		slug: 'apple-bank',
		category: 'NYC Multifamily Lender',
		acrisPrefixes: ['APPLE BANK FOR SAVINGS', 'APPLE BANK'],
		aliases: ['apple bank for savings']
	},
	{
		name: 'Valley National Bank',
		slug: 'valley-national-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['VALLEY NATIONAL BANK'],
		aliases: ['valley bank', 'valley']
	},
	{
		name: 'Flushing Bank',
		slug: 'flushing-bank',
		category: 'NYC Community Bank',
		acrisPrefixes: ['FLUSHING BANK', 'FLUSHING SAVINGS BANK'],
		aliases: ['flushing']
	},
	{
		name: 'Webster Bank',
		slug: 'webster-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['WEBSTER BANK', 'STERLING NATIONAL BANK'],
		aliases: ['webster']
	},
	{
		name: 'Emigrant Bank',
		slug: 'emigrant-bank',
		category: 'NYC Regional Bank',
		acrisPrefixes: ['EMIGRANT BANK', 'EMIGRANT SAVINGS BANK'],
		aliases: ['emigrant']
	},
	{
		name: 'Popular Bank',
		slug: 'popular-bank',
		category: 'NYC Regional Bank',
		acrisPrefixes: ['POPULAR BANK', 'BANCO POPULAR'],
		aliases: ['banco popular']
	},
	{
		name: 'Customers Bank',
		slug: 'customers-bank',
		category: 'Regional Bank',
		acrisPrefixes: ['CUSTOMERS BANK'],
		aliases: ['customers']
	},
	{
		name: 'HSBC Bank',
		slug: 'hsbc-bank',
		category: 'Global Bank',
		acrisPrefixes: ['HSBC BANK'],
		aliases: ['hsbc']
	},
	{
		name: 'BankUnited',
		slug: 'bankunited',
		category: 'Regional Bank',
		acrisPrefixes: ['BANKUNITED'],
		aliases: ['bank united']
	},
	{
		name: 'Madison Realty Capital',
		slug: 'madison-realty-capital',
		category: 'NYC Debt Fund',
		acrisPrefixes: ['MADISON REALTY CAPITAL', 'MRC '],
		aliases: ['madison realty']
	},
	{
		name: 'Fannie Mae',
		slug: 'fannie-mae',
		category: 'Agency Multifamily Lender',
		acrisPrefixes: ['FEDERAL NATIONAL MORTGAGE', 'FANNIE MAE'],
		aliases: ['fnma']
	},
	{
		name: 'Freddie Mac',
		slug: 'freddie-mac',
		category: 'Agency Multifamily Lender',
		acrisPrefixes: ['FEDERAL HOME LOAN MORTGAGE', 'FREDDIE MAC'],
		aliases: ['fhlmc']
	},
	{
		name: 'Barclays',
		slug: 'barclays',
		category: 'Investment Bank',
		acrisPrefixes: ['BARCLAYS BANK', 'BARCLAYS CAPITAL'],
		aliases: ['barclays bank']
	},
	{
		name: 'Natixis',
		slug: 'natixis',
		category: 'Investment Bank',
		acrisPrefixes: ['NATIXIS REAL ESTATE'],
		aliases: ['natixis real estate']
	}
];

export function lenderToSlug(name: string | null | undefined): string {
	const clean = (name || '')
		.trim()
		.toLowerCase()
		.replace(/&/g, ' ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return clean;
}

export function resolveLenderBySlugOrName(slugOrName: string): {
	name: string;
	slug: string;
	category: string;
	acrisPrefixes: string[];
} | null {
	const raw = (slugOrName || '').trim();
	if (!raw) return null;
	const normSlug = lenderToSlug(raw);
	const exact = LENDER_CATALOG.find(
		(c) =>
			c.slug === normSlug ||
			lenderToSlug(c.name) === normSlug ||
			c.aliases.some((a) => lenderToSlug(a) === normSlug)
	);
	if (exact) {
		return {
			name: exact.name,
			slug: exact.slug,
			category: exact.category,
			acrisPrefixes: exact.acrisPrefixes
		};
	}

	// Dynamic fallback for any NYC bank / debt fund not in catalog
	const cleaned = raw.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
	if (cleaned.length < 3) return null;
	const canonical = normalizeLenderName(cleaned) || cleanAcrisPartyName(cleaned) || cleaned;
	const upperPrefix = cleaned
		.toUpperCase()
		.replace(/[^A-Z0-9 &]/g, '')
		.trim();
	if (upperPrefix.length < 3) return null;
	return {
		name: canonical,
		slug: lenderToSlug(canonical),
		category: 'Commercial Lender',
		acrisPrefixes: [upperPrefix]
	};
}

/**
 * Instant zero-latency local lender search for TopBar autocomplete.
 */
export function searchLendersLocal(query: string): LenderSearchHit[] {
	const q = (query || '').trim().toLowerCase();
	if (q.length < 2) return [];
	const qClean = q.replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (!qClean) return [];

	const hits: LenderSearchHit[] = [];
	for (const entry of LENDER_CATALOG) {
		const nameLow = entry.name.toLowerCase();
		let score = 0;
		if (nameLow === qClean || entry.aliases.includes(qClean)) {
			score = 104;
		} else if (nameLow.startsWith(qClean) || entry.aliases.some((a) => a.startsWith(qClean))) {
			score = 97;
		} else if (qClean.length >= 4 && (nameLow.includes(qClean) || entry.aliases.some((a) => a.includes(qClean)))) {
			score = 90;
		}
		if (score > 0) {
			hits.push({
				name: entry.name,
				slug: entry.slug,
				href: `/lender/${entry.slug}`,
				category: entry.category,
				score
			});
		}
	}

	hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
	return hits.slice(0, 4);
}

/**
 * Classifies any NYC MapPLUTO lot into a clean real estate asset class —
 * covering Office, Multifamily, Condo/Co-op, Retail, Mixed-Use, Hotel,
 * Industrial/Auto (e.g. garages, car dealerships, warehouses), and Development/Land.
 */
export function classifyAssetClassFromPluto(params: {
	bldgClass?: string | null;
	landUse?: string | null;
	residentialUnits?: number | null;
	commercialUnits?: number | null;
	officeArea?: number | null;
	retailArea?: number | null;
	bldgArea?: number | null;
}): { assetClass: RealEstateAssetClass; label: string } {
	const code = (params.bldgClass || '').trim().toUpperCase();
	const prefix = code[0] || '';
	const resUnits = params.residentialUnits ?? 0;
	const commUnits = params.commercialUnits ?? 0;
	const officeArea = params.officeArea ?? 0;
	const retailArea = params.retailArea ?? 0;
	const bldgArea = params.bldgArea ?? 0;

	let assetClass: RealEstateAssetClass = 'other';

	if (prefix === 'V' || code === 'G7' || (bldgArea === 0 && resUnits === 0 && prefix === '')) {
		assetClass = 'development_land';
	} else if (prefix === 'O') {
		assetClass = 'office';
	} else if (prefix === 'H') {
		assetClass = 'hotel';
	} else if (prefix === 'R' || code === 'C6' || code === 'C8' || code === 'D0' || code === 'D4') {
		assetClass = 'condo_coop';
	} else if (prefix === 'G' || prefix === 'E' || prefix === 'F' || prefix === 'T' || prefix === 'U') {
		// G = Garages, auto dealerships, gas stations, car parts/repair; E = Warehouses; F = Factories
		assetClass = 'industrial_auto';
	} else if (prefix === 'K') {
		assetClass = 'retail';
	} else if (prefix === 'S' || code === 'C7' || code === 'D7' || code === 'D6') {
		assetClass = 'mixed_use';
	} else if (prefix === 'C' || prefix === 'D' || prefix === 'A' || prefix === 'B') {
		if (retailArea > 0 || commUnits > 0) {
			assetClass = 'mixed_use';
		} else {
			assetClass = 'multifamily';
		}
	} else if (prefix === 'L') {
		// Loft buildings
		assetClass = officeArea > 0 && resUnits === 0 ? 'office' : resUnits > 0 ? 'mixed_use' : 'office';
	} else if (officeArea > 0 && officeArea >= retailArea) {
		assetClass = 'office';
	} else if (retailArea > 0 && resUnits === 0) {
		assetClass = 'retail';
	} else if (resUnits > 0 && (retailArea > 0 || commUnits > 0)) {
		assetClass = 'mixed_use';
	} else if (resUnits > 0) {
		assetClass = 'multifamily';
	}

	return { assetClass, label: ASSET_CLASS_LABELS[assetClass] };
}

export interface PlutoLotMeta {
	bbl: string;
	address: string;
	borough: string;
	bldgClass: string | null;
	bldgArea: number | null;
	residentialUnits: number | null;
	commercialUnits?: number | null;
	officeArea?: number | null;
	retailArea?: number | null;
	lat: number | null;
	lng: number | null;
}

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

function makeBbl(borough?: string, block?: string, lot?: string): string | null {
	const b = (borough || '').trim();
	if (!/^[1-5]$/.test(b)) return null;
	const blk = parseInt((block || '').trim(), 10);
	const lt = parseInt((lot || '').trim(), 10);
	if (!Number.isFinite(blk) || !Number.isFinite(lt) || blk <= 0 || lt <= 0) return null;
	return `${b}${String(blk).padStart(5, '0')}${String(lt).padStart(4, '0')}`;
}

function isoDate(raw: string | null | undefined): string {
	const s = (raw || '').trim();
	if (!s) return '';
	const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
	return m ? m[1] : s.slice(0, 10);
}

function daysApart(d1: string, d2: string): number {
	const t1 = Date.parse(d1);
	const t2 = Date.parse(d2);
	if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 9999;
	return Math.abs(t1 - t2) / (1000 * 60 * 60 * 24);
}

function parseAmt(v: string | number | null | undefined): number | null {
	if (v == null || v === '') return null;
	const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
	return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/**
 * Builds a CEMA-deduplicated Lender Intelligence portfolio from raw ACRIS Master,
 * Legals, Parties, and MapPLUTO metadata.
 */
export function buildLenderPortfolioSummary(params: {
	slug: string;
	name: string;
	matchedPatterns: string[];
	masters: RawAcrisMasterRow[];
	legals: RawAcrisLegalRow[];
	parties: AcrisPartyRow[];
	plutoByBbl: Map<string, PlutoLotMeta>;
	buildBuildingHref: (bbl: string, address: string) => string;
}): LenderPortfolioResponse {
	const { slug, name, matchedPatterns, masters, legals, parties, plutoByBbl, buildBuildingHref } = params;

	const bblsByDoc = new Map<string, Set<string>>();
	for (const l of legals) {
		const id = (l.document_id || '').trim();
		const bbl = makeBbl(l.borough, l.block, l.lot);
		if (!id || !bbl) continue;
		let s = bblsByDoc.get(id);
		if (!s) {
			s = new Set();
			bblsByDoc.set(id, s);
		}
		s.add(bbl);
	}

	const borrowerByDoc = new Map<string, string>();
	for (const p of parties) {
		const id = (p.document_id || '').trim();
		const pt = (p.party_type || '').trim();
		const rawName = (p.name || '').trim();
		if (!id || !rawName || pt !== '1') continue;
		if (!borrowerByDoc.has(id)) {
			borrowerByDoc.set(id, cleanAcrisPartyName(rawName) || rawName);
		}
	}

	// Build financing records and collapse CEMA + MTGE + AGMT within 5 days on same BBL
	interface RawLoan {
		docId: string;
		date: string;
		docType: string;
		amount: number | null;
		bbl: string;
		borrower: string | null;
	}

	const rawLoans: RawLoan[] = [];
	const seenDoc = new Set<string>();
	for (const m of masters) {
		const id = (m.document_id || '').trim();
		if (!id || seenDoc.has(id)) continue;
		seenDoc.add(id);
		const docType = (m.doc_type || '').trim().toUpperCase();
		if (!['MTGE', 'CEMA', 'AGMT'].includes(docType)) continue;
		const date = isoDate(m.document_date || m.recorded_datetime);
		if (!date) continue;
		const bblSet = bblsByDoc.get(id);
		if (!bblSet || bblSet.size === 0) continue;
		const primaryBbl = [...bblSet][0];
		rawLoans.push({
			docId: id,
			date,
			docType,
			amount: parseAmt(m.document_amt),
			bbl: primaryBbl,
			borrower: borrowerByDoc.get(id) ?? null
		});
	}

	rawLoans.sort((a, b) => b.date.localeCompare(a.date) || (b.amount ?? 0) - (a.amount ?? 0));

	const clusters: Array<{ bbl: string; date: string; docs: RawLoan[] }> = [];
	for (const loan of rawLoans) {
		const match = clusters.find((c) => c.bbl === loan.bbl && daysApart(c.date, loan.date) <= 5);
		if (match) {
			match.docs.push(loan);
		} else {
			clusters.push({ bbl: loan.bbl, date: loan.date, docs: [loan] });
		}
	}

	const deals: LenderDealItem[] = [];
	const boroughCounts: Record<string, number> = {};
	const assetMap = new Map<RealEstateAssetClass, { label: string; count: number; volume: number }>();
	const borrowerMap = new Map<
		string,
		{ name: string; dealCount: number; totalAmount: number; latestDate: string; sampleBbl: string }
	>();
	const uniqueBbls = new Set<string>();
	const mapPointsByBbl = new Map<string, LenderPortfolioResponse['mapPoints'][number]>();
	const pricedAmounts: number[] = [];

	for (const c of clusters) {
		const sorted = [...c.docs].sort(
			(a, b) =>
				(b.amount ?? 0) - (a.amount ?? 0) ||
				(b.docType === 'CEMA' ? 3 : b.docType === 'AGMT' ? 2 : 1) -
					(a.docType === 'CEMA' ? 3 : a.docType === 'AGMT' ? 2 : 1)
		);
		const rep = sorted[0];
		const amount = Math.max(...c.docs.map((d) => d.amount ?? 0)) || null;
		const meta = plutoByBbl.get(c.bbl);
		const borough = meta?.borough || BORO_NAMES[c.bbl[0]] || 'NYC';
		const address = meta?.address || `BBL ${c.bbl}`;
		const { assetClass, label: assetClassLabel } = classifyAssetClassFromPluto({
			bldgClass: meta?.bldgClass,
			residentialUnits: meta?.residentialUnits,
			commercialUnits: meta?.commercialUnits,
			officeArea: meta?.officeArea,
			retailArea: meta?.retailArea,
			bldgArea: meta?.bldgArea
		});
		const isRefinance = c.docs.some((d) => d.docType === 'CEMA' || d.docType === 'AGMT') || c.docs.length >= 2;
		const borrower = sorted.find((d) => d.borrower)?.borrower ?? null;
		const bHref = buildBuildingHref(c.bbl, address);
		const borrowerHref = borrower ? `/landlord/${c.bbl}?owner=${encodeURIComponent(borrower)}` : null;

		deals.push({
			documentId: rep.docId,
			date: rep.date,
			docType: rep.docType,
			label: isRefinance ? 'Refinance / CEMA' : 'Mortgage',
			amount,
			bbl: c.bbl,
			address,
			borough,
			assetClass,
			assetClassLabel,
			bldgArea: meta?.bldgArea ?? null,
			residentialUnits: meta?.residentialUnits ?? null,
			borrower,
			borrowerHref,
			buildingHref: bHref,
			lat: meta?.lat ?? null,
			lng: meta?.lng ?? null,
			collapsedDocCount: c.docs.length,
			isRefinance
		});

		uniqueBbls.add(c.bbl);
		boroughCounts[borough] = (boroughCounts[borough] || 0) + 1;
		if (amount) pricedAmounts.push(amount);

		const aEntry = assetMap.get(assetClass) ?? { label: assetClassLabel, count: 0, volume: 0 };
		aEntry.count += 1;
		aEntry.volume += amount ?? 0;
		assetMap.set(assetClass, aEntry);

		if (borrower) {
			const bKey = borrower.toLowerCase();
			const existing = borrowerMap.get(bKey) ?? {
				name: borrower,
				dealCount: 0,
				totalAmount: 0,
				latestDate: rep.date,
				sampleBbl: c.bbl
			};
			existing.dealCount += 1;
			existing.totalAmount += amount ?? 0;
			if (rep.date > existing.latestDate) {
				existing.latestDate = rep.date;
				existing.sampleBbl = c.bbl;
			}
			borrowerMap.set(bKey, existing);
		}

		if (meta?.lat != null && meta?.lng != null && !mapPointsByBbl.has(c.bbl)) {
			mapPointsByBbl.set(c.bbl, {
				bbl: c.bbl,
				address,
				borough,
				lat: meta.lat,
				lng: meta.lng,
				vacant: 0,
				total: 0,
				bldgArea: meta.bldgArea ?? null,
				residentialUnits: meta.residentialUnits ?? null,
				href: bHref
			});
		}
	}

	deals.sort((a, b) => b.date.localeCompare(a.date) || (b.amount ?? 0) - (a.amount ?? 0));
	const totalVolume = deals.reduce((s, d) => s + (d.amount ?? 0), 0);
	pricedAmounts.sort((a, b) => a - b);
	const medianLoan =
		pricedAmounts.length > 0 ? pricedAmounts[Math.floor(pricedAmounts.length / 2)] : null;

	const assetClassCounts = [...assetMap.entries()]
		.map(([assetClass, v]) => ({ assetClass, ...v }))
		.sort((a, b) => b.volume - a.volume || b.count - a.count);

	const topBorrowers: LenderBorrowerSummary[] = [...borrowerMap.values()]
		.sort((a, b) => b.totalAmount - a.totalAmount || b.dealCount - a.dealCount)
		.slice(0, 10)
		.map((b) => ({
			...b,
			href: `/landlord/${b.sampleBbl}?owner=${encodeURIComponent(b.name)}`
		}));

	const topAsset = assetClassCounts[0]?.label;
	const topBoro = Object.entries(boroughCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
	const summaryLine =
		deals.length > 0
			? `${name} is recorded as lender on ${deals.length} recent NYC commercial/real estate ${
					deals.length === 1 ? 'financing' : 'financings'
				} totaling ${formatCompactMoney(totalVolume)} across ${uniqueBbls.size} ${
					uniqueBbls.size === 1 ? 'property' : 'properties'
				}${topBoro ? ` (most active in ${topBoro}${topAsset ? `, ${topAsset.toLowerCase()}` : ''})` : ''}.`
			: `No recent NYC ACRIS mortgage recordings matched ${name}.`;

	return {
		slug,
		name,
		matchedPatterns,
		summaryLine,
		totalDeals: deals.length,
		totalVolume,
		uniqueBuildings: uniqueBbls.size,
		medianLoan,
		latestFilingDate: deals[0]?.date ?? null,
		boroughCounts,
		assetClassCounts,
		topBorrowers,
		deals,
		mapPoints: [...mapPointsByBbl.values()]
	};
}

/**
 * Deduplicates and enriches citywide NYC ACRIS recordings into a clean live Deal Tape
 * spanning Sales, Refis/Mortgages, Foreclosures (Lis Pendens), and Air Rights Transfers.
 */
export function buildDealTapeItems(params: {
	masters: RawAcrisMasterRow[];
	legals: RawAcrisLegalRow[];
	parties: AcrisPartyRow[];
	plutoByBbl: Map<string, PlutoLotMeta>;
	buildBuildingHref: (bbl: string, address: string) => string;
	windowDays?: number;
}): DealTapeResponse {
	const { masters, legals, parties, plutoByBbl, buildBuildingHref, windowDays = 90 } = params;

	const bblsByDoc = new Map<string, Set<string>>();
	for (const l of legals) {
		const id = (l.document_id || '').trim();
		const bbl = makeBbl(l.borough, l.block, l.lot);
		if (!id || !bbl) continue;
		let s = bblsByDoc.get(id);
		if (!s) {
			s = new Set();
			bblsByDoc.set(id, s);
		}
		s.add(bbl);
	}

	const partiesByDoc = new Map<string, { p1: string | null; p2: string | null; rawP2: string | null }>();
	for (const p of parties) {
		const id = (p.document_id || '').trim();
		const pt = (p.party_type || '').trim();
		const rawName = (p.name || '').trim();
		if (!id || !rawName) continue;
		const entry = partiesByDoc.get(id) ?? { p1: null, p2: null, rawP2: null };
		if (pt === '1' && !entry.p1) entry.p1 = cleanAcrisPartyName(rawName);
		if (pt === '2' && !entry.p2) {
			entry.p2 = cleanAcrisPartyName(rawName);
			entry.rawP2 = rawName;
		}
		partiesByDoc.set(id, entry);
	}

	interface RawTapeDoc {
		docId: string;
		date: string;
		kind: DealTapeKind;
		docType: string;
		amount: number | null;
		bbl: string;
		party1: string | null;
		party2: string | null;
		rawP2: string | null;
	}

	const rawDocs: RawTapeDoc[] = [];
	const seen = new Set<string>();

	for (const m of masters) {
		const id = (m.document_id || '').trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const docType = (m.doc_type || '').trim().toUpperCase();
		let kind: DealTapeKind | null = null;
		if (['DEED', 'DEEDO', 'DEEDP'].includes(docType)) kind = 'sale';
		else if (['MTGE', 'CEMA', 'AGMT'].includes(docType)) kind = 'financing';
		else if (['LPNS', 'CTOR', 'BRUP'].includes(docType)) kind = 'foreclosure';
		else if (['AIRRIGHT', 'DEVR'].includes(docType)) kind = 'air_rights';
		if (!kind) continue;

		const date = isoDate(m.recorded_datetime || m.document_date);
		if (!date) continue;
		const bbls = bblsByDoc.get(id);
		if (!bbls || bbls.size === 0) continue;
		const primaryBbl = [...bbls][0];
		const amount = parseAmt(m.document_amt);
		if ((kind === 'sale' || kind === 'financing') && (!amount || amount < 1_000_000)) continue;

		const pInfo = partiesByDoc.get(id);
		rawDocs.push({
			docId: id,
			date,
			kind,
			docType,
			amount,
			bbl: primaryBbl,
			party1: pInfo?.p1 ?? null,
			party2: pInfo?.p2 ?? null,
			rawP2: pInfo?.rawP2 ?? null
		});
	}

	rawDocs.sort((a, b) => b.date.localeCompare(a.date) || (b.amount ?? 0) - (a.amount ?? 0));

	// Dedupe same-BBL same-kind closings within 5 days (e.g., CEMA + MTGE)
	const merged: Array<{ bbl: string; kind: DealTapeKind; date: string; docs: RawTapeDoc[] }> = [];
	for (const d of rawDocs) {
		const match = merged.find(
			(g) => g.bbl === d.bbl && g.kind === d.kind && daysApart(g.date, d.date) <= 5
		);
		if (match) match.docs.push(d);
		else merged.push({ bbl: d.bbl, kind: d.kind, date: d.date, docs: [d] });
	}

	const deals: DealTapeItem[] = [];
	const counts = { sale: 0, financing: 0, foreclosure: 0, air_rights: 0 };

	for (const g of merged) {
		const sorted = [...g.docs].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
		const rep = sorted[0];
		const amount = Math.max(...g.docs.map((d) => d.amount ?? 0)) || null;
		const meta = plutoByBbl.get(g.bbl);
		const borough = meta?.borough || BORO_NAMES[g.bbl[0]] || 'NYC';
		const address = meta?.address || `BBL ${g.bbl}`;
		const { assetClass, label: assetClassLabel } = classifyAssetClassFromPluto({
			bldgClass: meta?.bldgClass,
			residentialUnits: meta?.residentialUnits,
			commercialUnits: meta?.commercialUnits,
			officeArea: meta?.officeArea,
			retailArea: meta?.retailArea,
			bldgArea: meta?.bldgArea
		});

		const normalizedLender =
			g.kind === 'financing'
				? normalizeLenderName(rep.rawP2 || rep.party2) || rep.party2
				: null;
		const lenderSlug = normalizedLender ? lenderToSlug(normalizedLender) : null;
		const pricePerSqft =
			amount && meta?.bldgArea && meta.bldgArea >= 500
				? Math.round(amount / meta.bldgArea)
				: null;

		const label =
			g.kind === 'sale'
				? 'Property Sale'
				: g.kind === 'foreclosure'
					? 'Foreclosure (Lis Pendens)'
					: g.kind === 'air_rights'
						? 'Air Rights Transfer'
						: g.docs.some((d) => d.docType === 'CEMA' || d.docType === 'AGMT') || g.docs.length >= 2
							? 'Refinance / CEMA'
							: 'Mortgage';

		const ownerParam = g.kind === 'sale' ? rep.party2 || rep.party1 : rep.party1;
		const landlordHref = ownerParam
			? `/landlord/${g.bbl}?owner=${encodeURIComponent(ownerParam)}`
			: `/landlord/${g.bbl}`;

		counts[g.kind] += 1;
		deals.push({
			documentId: rep.docId,
			date: rep.date,
			kind: g.kind,
			docType: rep.docType,
			label,
			amount,
			pricePerSqft,
			bbl: g.bbl,
			address,
			borough,
			assetClass,
			assetClassLabel,
			bldgArea: meta?.bldgArea ?? null,
			residentialUnits: meta?.residentialUnits ?? null,
			party1: rep.party1,
			party2: rep.party2,
			normalizedLender,
			lenderSlug,
			buildingHref: buildBuildingHref(g.bbl, address),
			landlordHref,
			collapsedDocCount: g.docs.length
		});
	}

	deals.sort((a, b) => b.date.localeCompare(a.date) || (b.amount ?? 0) - (a.amount ?? 0));
	const totalVolume = deals.reduce((s, d) => s + (d.amount ?? 0), 0);

	return {
		generatedAt: new Date().toISOString(),
		windowDays,
		totalDeals: deals.length,
		totalVolume,
		counts,
		deals
	};
}
