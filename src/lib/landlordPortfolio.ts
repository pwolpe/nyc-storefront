import { cleanAcrisPartyName, type AcrisPartyRow } from './acrisParties.ts';
import type {
	LandlordAcrisActivityWindow,
	LandlordAcrisDeal,
	LandlordAcrisDealKind,
	LandlordAcrisResponse,
	LandlordBuildingCategory,
	LandlordLenderSummary,
	LandlordPortfolioScale,
	LandlordXrayResponse
} from './types.ts';

export interface RawAcrisLegalRow {
	document_id?: string;
	borough?: string;
	block?: string;
	lot?: string;
}

export interface RawAcrisMasterRow {
	document_id?: string;
	doc_type?: string;
	document_date?: string;
	recorded_datetime?: string;
	document_amt?: string | number | null;
}

export interface PlutoScaleRow {
	bbl: string;
	borough: string;
	bldgArea?: number | null;
	residentialUnits?: number | null;
	bldgClass?: string | null;
}

const CATEGORY_LABELS: Record<LandlordBuildingCategory, string> = {
	walkup: 'Walk-up',
	elevator: 'Elevator',
	commercial: 'Commercial',
	mixed: 'Mixed-use',
	other: 'Other'
};

export function classifyPlutoBuildingClass(
	bldgClass: string | null | undefined
): LandlordBuildingCategory {
	const code = (bldgClass || '').trim().toUpperCase();
	if (!code) return 'other';
	const prefix = code[0];
	if (prefix === 'C') return 'walkup';
	if (prefix === 'D') return 'elevator';
	if (prefix === 'S' || prefix === 'R') return 'mixed';
	if (['K', 'O', 'E', 'F', 'G', 'H', 'L', 'I', 'J', 'M', 'W'].includes(prefix)) {
		return 'commercial';
	}
	return 'other';
}

export function computePortfolioScale(rows: PlutoScaleRow[]): LandlordPortfolioScale {
	const boroughCounts: Record<string, number> = {};
	const categoryCounts: Record<LandlordBuildingCategory, number> = {
		walkup: 0,
		elevator: 0,
		commercial: 0,
		mixed: 0,
		other: 0
	};
	const categoryArea: Record<LandlordBuildingCategory, number> = {
		walkup: 0,
		elevator: 0,
		commercial: 0,
		mixed: 0,
		other: 0
	};

	let totalSqft = 0;
	let totalResidentialUnits = 0;
	let matchedPlutoBuildings = 0;

	for (const r of rows) {
		const boro = (r.borough || '').trim() || 'NYC';
		boroughCounts[boro] = (boroughCounts[boro] || 0) + 1;

		const area = r.bldgArea != null && Number.isFinite(r.bldgArea) && r.bldgArea > 0 ? Math.round(r.bldgArea) : 0;
		const res =
			r.residentialUnits != null && Number.isFinite(r.residentialUnits) && r.residentialUnits > 0
				? Math.round(r.residentialUnits)
				: 0;
		const hasClass = Boolean((r.bldgClass || '').trim());

		if (area > 0 || res > 0 || hasClass) {
			matchedPlutoBuildings++;
			const cat = classifyPlutoBuildingClass(r.bldgClass);
			categoryCounts[cat]++;
			categoryArea[cat] += area;
			totalSqft += area;
			totalResidentialUnits += res;
		}
	}

	const useAreaWeight = totalSqft > 0;
	const denom = useAreaWeight ? totalSqft : matchedPlutoBuildings;

	const categoryShares = (Object.keys(categoryCounts) as LandlordBuildingCategory[])
		.filter((cat) => categoryCounts[cat] > 0)
		.map((cat) => {
			const weight = useAreaWeight ? categoryArea[cat] : categoryCounts[cat];
			const pct = denom > 0 ? Math.round((weight / denom) * 100) : 0;
			return {
				category: cat,
				label: CATEGORY_LABELS[cat],
				count: categoryCounts[cat],
				pct
			};
		})
		.sort((a, b) => b.pct - a.pct || b.count - a.count);

	return {
		totalSqft,
		totalResidentialUnits,
		matchedPlutoBuildings,
		boroughCounts,
		categoryCounts,
		categoryShares
	};
}

const LENDER_BRAND_RULES: Array<{ re: RegExp; canonical: string }> = [
	{ re: /\b(?:citi\s+real\s+estate\s+funding|citibank|citicorp)\b/i, canonical: 'Citibank' },
	{ re: /\bcitizens\s+bank\b/i, canonical: 'Citizens Bank' },
	{ re: /\b(?:jpmorgan|jp\s*morgan|chase\s+manhattan)\b/i, canonical: 'JPMorgan Chase' },
	{ re: /\bsantander\s+bank\b/i, canonical: 'Santander Bank' },
	{ re: /\bbank\s+of\s+america\b/i, canonical: 'Bank of America' },
	{ re: /\bwells\s+fargo\b/i, canonical: 'Wells Fargo' },
	{ re: /\bfirst\s+republic\s+bank\b/i, canonical: 'First Republic Bank' },
	{ re: /\bsignature\s+bank\b/i, canonical: 'Signature Bank' },
	{ re: /\bnew\s+york\s+community\s+bank\b/i, canonical: 'New York Community Bank' },
	{ re: /\bflagstar\s+bank\b/i, canonical: 'Flagstar Bank' },
	{ re: /\b(?:m\s*&\s*t\s+bank|manufacturers\s+and\s+traders\s+trust)\b/i, canonical: 'M&T Bank' },
	{ re: /\bcapital\s+one\b/i, canonical: 'Capital One' },
	{ re: /\btd\s+bank\b/i, canonical: 'TD Bank' },
	{ re: /\bdime\s+community\s+bank\b/i, canonical: 'Dime Community Bank' },
	{ re: /\bapple\s+bank\b/i, canonical: 'Apple Bank' },
	{ re: /\bvalley\s+national\s+bank\b/i, canonical: 'Valley National Bank' },
	{ re: /\bflushing\s+bank\b/i, canonical: 'Flushing Bank' },
	{ re: /\bwebster\s+bank\b/i, canonical: 'Webster Bank' },
	{ re: /\bsterling\s+national\s+bank\b/i, canonical: 'Sterling National Bank' },
	{ re: /\bemigrant\s+(?:savings\s+)?bank\b/i, canonical: 'Emigrant Bank' },
	{ re: /\bpopular\s+bank\b/i, canonical: 'Popular Bank' },
	{ re: /\bcustomers\s+bank\b/i, canonical: 'Customers Bank' },
	{ re: /\bhsbc\s+bank\b/i, canonical: 'HSBC Bank' },
	{ re: /\bpeapack[\s-]+gladstone\b/i, canonical: 'Peapack-Gladstone Bank' },
	{ re: /\bgoldman\s+sachs\b/i, canonical: 'Goldman Sachs' },
	{ re: /\bmorgan\s+stanley\b/i, canonical: 'Morgan Stanley' },
	{ re: /\bdeutsche\s+bank\b/i, canonical: 'Deutsche Bank' },
	{ re: /\bfannie\s+mae\b|\bfederal\s+national\s+mortgage\b/i, canonical: 'Fannie Mae' },
	{ re: /\bfreddie\s+mac\b|\bfederal\s+home\s+loan\s+mortgage\b/i, canonical: 'Freddie Mac' }
];

const LENDER_SIGNAL_RE =
	/\b(bank|trust|credit\s+union|funding|lending|capital|mortgage|financial|finance|savings|bancorp|fannie\s+mae|freddie\s+mac|n\.a\.|fsb|life\s+insurance|reit)\b/i;

export function isLikelyLenderName(name: string | null | undefined): boolean {
	if (!name) return false;
	return LENDER_SIGNAL_RE.test(name);
}

/**
 * Normalizes ACRIS lender entity names (e.g. "CITI REAL ESTATE FUNDING INC." -> "Citibank",
 * "CITIZENS BANK, N.A." -> "Citizens Bank") while preserving distinct smaller lenders.
 */
export function normalizeLenderName(raw: string | null | undefined): string | null {
	const cleaned = cleanAcrisPartyName(raw);
	if (!cleaned) return null;

	for (const rule of LENDER_BRAND_RULES) {
		if (rule.re.test(cleaned)) {
			return rule.canonical;
		}
	}

	const stripped = cleaned
		.replace(/,?\s+as\s+(?:administrative\s+|collateral\s+)?agent\b.*$/i, '')
		.replace(/,?\s+as\s+trustee\b.*$/i, '')
		.replace(/,?\s+a\s+national\s+banking\s+association\b/i, '')
		.replace(/,?\s+(?:N\.A\.|NA|FSB|F\.S\.B\.|INC\.?|CORP\.?|LLC|L\.L\.C\.|LP|L\.P\.)$/i, '')
		.replace(/,\s*$/, '')
		.trim();

	return stripped.length >= 2 ? stripped : cleaned;
}

function classifyDocKind(docType: string): LandlordAcrisDealKind | null {
	const dt = (docType || '').trim().toUpperCase();
	if (dt === 'DEED' || dt === 'DEEDO' || dt === 'DEEDP') return 'sale';
	if (dt === 'MTGE' || dt === 'AGMT' || dt === 'CEMA' || dt === 'AL&R') return 'financing';
	if (dt === 'MLEA' || dt === 'LEAS') return 'lease';
	if (dt === 'LPNS') return 'foreclosure';
	return null;
}

function docTypePriority(docType: string): number {
	const dt = (docType || '').trim().toUpperCase();
	if (dt === 'CEMA') return 5;
	if (dt === 'AGMT') return 4;
	if (dt === 'MTGE') return 3;
	if (dt === 'AL&R') return 1;
	if (dt === 'DEED' || dt === 'DEEDO') return 4;
	if (dt === 'DEEDP') return 3;
	return 2;
}

function parseIsoDayMs(iso: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
	const ms = Date.parse(`${iso}T00:00:00Z`);
	return Number.isFinite(ms) ? ms : null;
}

function daysApart(isoA: string, isoB: string): number {
	const a = parseIsoDayMs(isoA);
	const b = parseIsoDayMs(isoB);
	if (a === null || b === null) return Infinity;
	return Math.abs(a - b) / 86_400_000;
}

function setsOverlap(a: Set<string>, b: Set<string>): boolean {
	for (const x of a) {
		if (b.has(x)) return true;
	}
	return false;
}

function extractPartiesForKind(
	kind: LandlordAcrisDealKind,
	rows: AcrisPartyRow[]
): { party1: string | null; party2: string | null; normalizedLender: string | null; rawLender: string | null } {
	const p1List: string[] = [];
	const p2List: string[] = [];
	for (const r of rows) {
		const name = cleanAcrisPartyName(r.name);
		if (!name) continue;
		const pt = (r.party_type || '').trim();
		if (pt === '1') {
			if (!p1List.includes(name)) p1List.push(name);
		} else if (pt === '2') {
			if (!p2List.includes(name)) p2List.push(name);
		}
	}

	let party1 = p1List[0] ?? null;
	let party2 = p2List[0] ?? null;

	if (kind === 'financing') {
		// ACRIS AGMT filings occasionally place the bank in party_type 1 and borrower LLC in party_type 2.
		if (party1 && (!party2 || (isLikelyLenderName(party1) && !isLikelyLenderName(party2)))) {
			const swappedBorrower = party2;
			party2 = party1;
			party1 = swappedBorrower;
		}
		const normalizedLender = normalizeLenderName(party2);
		return { party1, party2, normalizedLender, rawLender: party2 };
	}

	return { party1, party2, normalizedLender: null, rawLender: null };
}

function makeBblFromLegal(row: RawAcrisLegalRow): string | null {
	const b = String(row.borough || '').trim();
	const blk = String(row.block || '').replace(/\D/g, '');
	const lt = String(row.lot || '').replace(/\D/g, '');
	if (!/^[1-5]$/.test(b) || !blk || !lt) return null;
	return `${b}${blk.padStart(5, '0')}${lt.padStart(4, '0')}`;
}

export function formatCompactMoney(amount: number | null | undefined): string {
	if (amount == null || !Number.isFinite(amount) || amount <= 0) return '$0';
	if (amount >= 1_000_000_000) {
		return `$${(amount / 1_000_000_000).toFixed(amount >= 10_000_000_000 ? 1 : 2).replace(/\.0+$/, '')}B`;
	}
	if (amount >= 1_000_000) {
		const m = amount / 1_000_000;
		return `$${(m >= 100 ? m.toFixed(0) : m.toFixed(1)).replace(/\.0$/, '')}M`;
	}
	if (amount >= 1_000) {
		return `$${Math.round(amount / 1_000)}K`;
	}
	return `$${Math.round(amount).toLocaleString('en-US')}`;
}

/**
 * Deduplicates and rolls up raw ACRIS Legals + Master + Parties rows across a landlord's portfolio.
 *
 * Key invariants:
 * 1. Blanket multi-lot documents sharing one document_id are grouped once with all affected BBLs.
 * 2. Same-closing financing bundles (MTGE gap loan + AGMT/CEMA consolidated loan + AL&R collateral
 *    within ±3 days for the same lender on overlapping BBLs) collapse into ONE deal using max(amount),
 *    never summing MTGE + AGMT + AL&R.
 * 3. Same-day financings on NON-overlapping BBLs with the same lender remain distinct deals.
 * 4. $0 / intra-entity restructuring deeds (< $10,000) and unpriced financing agreements (< $50,000)
 *    are excluded from priced deals and 24-month volume totals.
 */
export function rollupLandlordAcris(params: {
	bblCount: number;
	legals: RawAcrisLegalRow[];
	masters: RawAcrisMasterRow[];
	parties: AcrisPartyRow[];
	addressByBbl?: Record<string, string>;
	now?: Date;
}): LandlordAcrisResponse {
	const { bblCount, legals, masters, parties, addressByBbl = {}, now = new Date() } = params;

	const docBbls = new Map<string, Set<string>>();
	for (const row of legals) {
		const did = (row.document_id || '').trim();
		const bbl = makeBblFromLegal(row);
		if (!did || !bbl) continue;
		let set = docBbls.get(did);
		if (!set) {
			set = new Set();
			docBbls.set(did, set);
		}
		set.add(bbl);
	}

	const partiesByDoc = new Map<string, AcrisPartyRow[]>();
	for (const p of parties) {
		const did = (p.document_id || '').trim();
		if (!did) continue;
		const list = partiesByDoc.get(did) || [];
		list.push(p);
		partiesByDoc.set(did, list);
	}

	interface ParsedDoc {
		documentId: string;
		date: string;
		docType: string;
		kind: LandlordAcrisDealKind;
		amount: number | null;
		bblSet: Set<string>;
		party1: string | null;
		party2: string | null;
		normalizedLender: string | null;
		rawLender: string | null;
	}

	const seenDocIds = new Set<string>();
	const parsedDocs: ParsedDoc[] = [];

	for (const m of masters) {
		const did = (m.document_id || '').trim();
		const dt = (m.doc_type || '').trim().toUpperCase();
		const kind = classifyDocKind(dt);
		if (!did || !kind || seenDocIds.has(did)) continue;
		seenDocIds.add(did);

		const bblSet = docBbls.get(did);
		if (!bblSet || bblSet.size === 0) continue;

		const rawAmt = typeof m.document_amt === 'number' ? m.document_amt : parseFloat(String(m.document_amt || ''));
		const amount = Number.isFinite(rawAmt) && rawAmt > 0 ? Math.round(rawAmt) : null;

		// Skip $0 intra-entity LLC deeds and $0/nominal mortgage modifications from deal totals
		if (kind === 'sale' && (amount === null || amount < 10_000)) continue;
		if (kind === 'financing' && (amount === null || amount < 50_000)) continue;

		const date = String(m.document_date || m.recorded_datetime || '').slice(0, 10);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

		const p = extractPartiesForKind(kind, partiesByDoc.get(did) || []);
		parsedDocs.push({
			documentId: did,
			date,
			docType: dt,
			kind,
			amount,
			bblSet: new Set(bblSet),
			party1: p.party1,
			party2: p.party2,
			normalizedLender: p.normalizedLender,
			rawLender: p.rawLender
		});
	}

	// Sort deterministically: newest first, higher doc priority & larger amount first
	parsedDocs.sort(
		(a, b) =>
			b.date.localeCompare(a.date) ||
			(b.amount ?? 0) - (a.amount ?? 0) ||
			docTypePriority(b.docType) - docTypePriority(a.docType) ||
			b.documentId.localeCompare(a.documentId)
	);

	// 1. Deduplicate sales (same date ±3d, overlapping BBL, identical amount)
	const salesDocs = parsedDocs.filter((d) => d.kind === 'sale');
	const mergedSales: Array<{ primary: ParsedDoc; docs: ParsedDoc[]; bbls: Set<string> }> = [];
	for (const doc of salesDocs) {
		const hit = mergedSales.find(
			(g) =>
				daysApart(g.primary.date, doc.date) <= 3 &&
				g.primary.amount === doc.amount &&
				setsOverlap(g.bbls, doc.bblSet)
		);
		if (hit) {
			hit.docs.push(doc);
			for (const b of doc.bblSet) hit.bbls.add(b);
		} else {
			mergedSales.push({ primary: doc, docs: [doc], bbls: new Set(doc.bblSet) });
		}
	}

	// 2. Collapse financing bundles (MTGE gap loan + AGMT/CEMA + AL&R within ±3d, same lender, overlapping BBL)
	const financingDocs = parsedDocs.filter((d) => d.kind === 'financing');
	const mergedFinancings: Array<{
		docs: ParsedDoc[];
		bbls: Set<string>;
		lenderKey: string;
	}> = [];
	for (const doc of financingDocs) {
		const lenderKey = (doc.normalizedLender || doc.party2 || '').toLowerCase();
		const hit = mergedFinancings.find((g) => {
			if (!setsOverlap(g.bbls, doc.bblSet)) return false;
			if (!g.docs.some((existing) => daysApart(existing.date, doc.date) <= 3)) return false;
			// Match same lender, OR if one filing is missing lender metadata, still collapse by date+lot
			return !lenderKey || !g.lenderKey || g.lenderKey === lenderKey;
		});
		if (hit) {
			hit.docs.push(doc);
			for (const b of doc.bblSet) hit.bbls.add(b);
			if (!hit.lenderKey && lenderKey) hit.lenderKey = lenderKey;
		} else {
			mergedFinancings.push({
				docs: [doc],
				bbls: new Set(doc.bblSet),
				lenderKey
			});
		}
	}

	// 3. Deduplicate Lis Pendens (LPNS) within 30 days on overlapping BBLs
	const lpnsDocs = parsedDocs.filter((d) => d.kind === 'foreclosure');
	const mergedLpns: Array<{ primary: ParsedDoc; docs: ParsedDoc[]; bbls: Set<string> }> = [];
	for (const doc of lpnsDocs) {
		const hit = mergedLpns.find(
			(g) => daysApart(g.primary.date, doc.date) <= 30 && setsOverlap(g.bbls, doc.bblSet)
		);
		if (hit) {
			hit.docs.push(doc);
			for (const b of doc.bblSet) hit.bbls.add(b);
		} else {
			mergedLpns.push({ primary: doc, docs: [doc], bbls: new Set(doc.bblSet) });
		}
	}

	// 4. Commercial leases (MLEA / LEAS)
	const leaseDocs = parsedDocs.filter((d) => d.kind === 'lease');

	const formatAddresses = (bblSet: Set<string>): { bbls: string[]; addresses: string[] } => {
		const bbls = [...bblSet].sort();
		const addresses = [
			...new Set(bbls.map((b) => addressByBbl[b] || `BBL ${b}`))
		];
		return { bbls, addresses };
	};

	const deals: LandlordAcrisDeal[] = [];

	for (const s of mergedSales) {
		const { bbls, addresses } = formatAddresses(s.bbls);
		const d = s.primary;
		const counterpartySummary =
			d.party1 && d.party2 && d.party1.toLowerCase() !== d.party2.toLowerCase()
				? `${d.party1} → ${d.party2}`
				: d.party2
					? `Buyer: ${d.party2}`
					: d.party1
						? `Seller: ${d.party1}`
						: null;

		deals.push({
			documentId: d.documentId,
			date: d.date,
			kind: 'sale',
			docType: d.docType,
			label: 'Property purchase / sale',
			amount: d.amount,
			bbls,
			addresses,
			party1: d.party1,
			party2: d.party2,
			normalizedLender: null,
			counterpartySummary,
			collapsedDocCount: s.docs.length,
			isRefinance: false
		});
	}

	// Build raw lender tracking alongside collapsed financing deals
	const lenderMap = new Map<
		string,
		{ name: string; dealCount: number; totalAmount: number; latestDate: string; rawNames: Set<string> }
	>();

	for (const f of mergedFinancings) {
		// Pick representative doc: highest amount first, then CEMA/AGMT > MTGE > AL&R
		const sorted = [...f.docs].sort(
			(a, b) =>
				(b.amount ?? 0) - (a.amount ?? 0) ||
				docTypePriority(b.docType) - docTypePriority(a.docType) ||
				b.date.localeCompare(a.date)
		);
		const rep = sorted[0];
		const maxAmount = Math.max(...f.docs.map((d) => d.amount ?? 0));
		const amount = maxAmount > 0 ? maxAmount : null;
		const lenderDoc = sorted.find((d) => d.normalizedLender) ?? rep;
		const normalizedLender = lenderDoc.normalizedLender;
		const { bbls, addresses } = formatAddresses(f.bbls);

		const hasSameClosingSale = mergedSales.some(
			(s) => daysApart(s.primary.date, rep.date) <= 5 && setsOverlap(s.bbls, f.bbls)
		);
		const hasCemaOrAgmt = f.docs.some((d) => d.docType === 'CEMA' || d.docType === 'AGMT');
		const isRefinance = !hasSameClosingSale && (hasCemaOrAgmt || f.docs.length >= 2);
		const label = hasSameClosingSale
			? 'Acquisition loan'
			: isRefinance
				? 'Refinance / CEMA'
				: 'Mortgage';

		deals.push({
			documentId: rep.documentId,
			date: rep.date,
			kind: 'financing',
			docType: rep.docType,
			label,
			amount,
			bbls,
			addresses,
			party1: rep.party1,
			party2: lenderDoc.party2,
			normalizedLender,
			counterpartySummary: normalizedLender
				? `Lender: ${normalizedLender}`
				: rep.party2
					? `Lender: ${rep.party2}`
					: null,
			collapsedDocCount: f.docs.length,
			isRefinance
		});

		if (normalizedLender) {
			const key = normalizedLender.toLowerCase();
			let entry = lenderMap.get(key);
			if (!entry) {
				entry = {
					name: normalizedLender,
					dealCount: 0,
					totalAmount: 0,
					latestDate: rep.date,
					rawNames: new Set()
				};
				lenderMap.set(key, entry);
			}
			entry.dealCount += 1;
			entry.totalAmount += amount ?? 0;
			if (rep.date > entry.latestDate) entry.latestDate = rep.date;
			for (const d of f.docs) {
				if (d.rawLender) entry.rawNames.add(d.rawLender);
			}
		}
	}

	for (const lp of mergedLpns) {
		const { bbls, addresses } = formatAddresses(lp.bbls);
		const d = lp.primary;
		const counterpartySummary = d.party1
			? `Plaintiff / party: ${d.party1}`
			: d.party2
				? `Party: ${d.party2}`
				: null;
		deals.push({
			documentId: d.documentId,
			date: d.date,
			kind: 'foreclosure',
			docType: d.docType,
			label: 'Foreclosure notice (Lis Pendens)',
			amount: d.amount,
			bbls,
			addresses,
			party1: d.party1,
			party2: d.party2,
			normalizedLender: null,
			counterpartySummary,
			collapsedDocCount: lp.docs.length,
			isRefinance: false
		});
	}

	for (const ld of leaseDocs) {
		const { bbls, addresses } = formatAddresses(ld.bblSet);
		deals.push({
			documentId: ld.documentId,
			date: ld.date,
			kind: 'lease',
			docType: ld.docType,
			label: 'Recorded commercial lease',
			amount: ld.amount,
			bbls,
			addresses,
			party1: ld.party1,
			party2: ld.party2,
			normalizedLender: null,
			counterpartySummary: ld.party2
				? `Tenant: ${ld.party2}`
				: ld.party1
					? `Landlord: ${ld.party1}`
					: null,
			collapsedDocCount: 1,
			isRefinance: false
		});
	}

	deals.sort(
		(a, b) =>
			b.date.localeCompare(a.date) ||
			(b.amount ?? 0) - (a.amount ?? 0) ||
			b.documentId.localeCompare(a.documentId)
	);

	const lenders: LandlordLenderSummary[] = [...lenderMap.values()]
		.map((e) => ({
			name: e.name,
			dealCount: e.dealCount,
			totalAmount: e.totalAmount,
			latestDate: e.latestDate,
			rawNames: [...e.rawNames].sort()
		}))
		.sort((a, b) => b.dealCount - a.dealCount || b.totalAmount - a.totalAmount || a.name.localeCompare(b.name));

	const cutoffDate = new Date(now.getTime());
	cutoffDate.setUTCMonth(cutoffDate.getUTCMonth() - 24);
	const cutoffIso = cutoffDate.toISOString().slice(0, 10);

	const recent24m: LandlordAcrisActivityWindow = {
		months: 24,
		acquisitionsCount: 0,
		acquisitionsVolume: 0,
		financingsCount: 0,
		financingsVolume: 0,
		foreclosuresCount: 0,
		leasesCount: 0
	};

	for (const d of deals) {
		if (d.date < cutoffIso) continue;
		if (d.kind === 'sale') {
			recent24m.acquisitionsCount += 1;
			recent24m.acquisitionsVolume += d.amount ?? 0;
		} else if (d.kind === 'financing') {
			recent24m.financingsCount += 1;
			recent24m.financingsVolume += d.amount ?? 0;
		} else if (d.kind === 'foreclosure') {
			recent24m.foreclosuresCount += 1;
		} else if (d.kind === 'lease') {
			recent24m.leasesCount += 1;
		}
	}

	return {
		bblCount,
		deals,
		lenders,
		recent24m,
		latestFilingDate: deals[0]?.date ?? null
	};
}

/**
 * Cleans up multi-building HPD Head Officer entity names like
 * "A Sanieoff (240 West 15th Street LLC)" into { title: "A Sanieoff", seedEntity: "240 West 15th Street LLC" }
 * when the parenthetical just repeats the seed lot's single-purpose LLC.
 */
export function formatPortfolioEntityHeadline(
	xray: Pick<LandlordXrayResponse, 'entityName' | 'matchedVia' | 'totalBuildings' | 'plutoOwner'>
): { title: string; seedEntity: string | null } {
	const raw = (xray.entityName || '').trim();
	if (!raw) return { title: 'Owner', seedEntity: null };
	const m = raw.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
	if (m && xray.matchedVia === 'HPD Head Officer' && xray.totalBuildings >= 2) {
		const base = m[1].trim();
		const paren = m[2].trim();
		const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
		const plutoFold = fold(xray.plutoOwner || '');
		const parenFold = fold(paren);
		if (base.length >= 3 && plutoFold && parenFold && (plutoFold === parenFold || plutoFold.includes(parenFold) || parenFold.includes(plutoFold))) {
			return { title: base, seedEntity: paren };
		}
	}
	return { title: raw, seedEntity: null };
}

/**
 * Deterministic, strictly factual 1–2 sentence summary for the owner portfolio header.
 * Never uses promotional or flowery language.
 */
export function buildLandlordPortfolioSummary(
	xray: Pick<
		LandlordXrayResponse,
		'entityName' | 'matchedVia' | 'totalBuildings' | 'totalStorefronts' | 'vacantStorefronts' | 'portfolioScale'
	> & { plutoOwner?: string },
	acris?: LandlordAcrisResponse | null
): string {
	const scale = xray.portfolioScale ?? null;
	const bldgCount = xray.totalBuildings;
	const bldgWord = bldgCount === 1 ? 'building' : 'buildings';
	const headline = formatPortfolioEntityHeadline({
		entityName: xray.entityName,
		matchedVia: xray.matchedVia,
		totalBuildings: xray.totalBuildings,
		plutoOwner: xray.plutoOwner ?? ''
	});

	let locationPhrase = `NYC ${bldgWord}`;
	if (scale && Object.keys(scale.boroughCounts).length > 0) {
		const boros = Object.entries(scale.boroughCounts).sort((a, b) => b[1] - a[1]);
		if (boros.length === 1) {
			locationPhrase = `${boros[0][0]} ${bldgWord}`;
		} else if (boros.length === 2) {
			locationPhrase = `NYC ${bldgWord} (${boros[0][0]}: ${boros[0][1]}, ${boros[1][0]}: ${boros[1][1]})`;
		} else {
			locationPhrase = `NYC ${bldgWord} across ${boros.length} boroughs`;
		}
	}

	const scaleBits: string[] = [];
	if (scale && scale.totalSqft > 0) {
		scaleBits.push(`${Math.round(scale.totalSqft).toLocaleString('en-US')} sq ft`);
	}
	if (scale && scale.totalResidentialUnits > 0) {
		scaleBits.push(
			`${Math.round(scale.totalResidentialUnits).toLocaleString('en-US')} residential ${
				scale.totalResidentialUnits === 1 ? 'unit' : 'units'
			}`
		);
	}

	const topMix = (scale?.categoryShares ?? [])
		.filter((s) => s.pct >= 10)
		.slice(0, 2)
		.map((s) => `${s.pct}% ${s.label.toLowerCase()}`);

	let s1 = `${headline.title} is linked via ${xray.matchedVia} records to ${bldgCount.toLocaleString('en-US')} ${locationPhrase}`;
	if (scaleBits.length > 0) {
		s1 += ` totaling ${scaleBits.join(' and ')}`;
	}
	if (topMix.length > 0) {
		s1 += ` (${topMix.join(', ')})`;
	}
	if (xray.totalStorefronts > 0) {
		s1 += `, with ${xray.vacantStorefronts} of ${xray.totalStorefronts} registered ${
			xray.totalStorefronts === 1 ? 'storefront' : 'storefronts'
		} reported empty`;
	}
	s1 += '.';

	if (!acris) return s1;

	const r = acris.recent24m;
	const parts: string[] = [];
	if (r.acquisitionsCount > 0) {
		parts.push(
			`${r.acquisitionsCount} ${r.acquisitionsCount === 1 ? 'purchase' : 'purchases'} (${formatCompactMoney(
				r.acquisitionsVolume
			)})`
		);
	}
	if (r.financingsCount > 0) {
		parts.push(
			`${r.financingsCount} ${r.financingsCount === 1 ? 'financing' : 'financings'} (${formatCompactMoney(
				r.financingsVolume
			)})`
		);
	}
	if (r.foreclosuresCount > 0) {
		parts.push(
			`${r.foreclosuresCount} foreclosure ${r.foreclosuresCount === 1 ? 'notice' : 'notices'} (Lis Pendens)`
		);
	}

	if (parts.length > 0) {
		const topLenders = acris.lenders.slice(0, 2).map((l) => l.name);
		const lenderTail =
			topLenders.length > 0 && r.financingsCount > 0
				? `, primarily with ${topLenders.join(' and ')}`
				: '';
		return `${s1} Over the past 24 months, ACRIS records ${parts.join(' and ')} across these lots${lenderTail}.`;
	}

	if (acris.latestFilingDate) {
		return `${s1} No priced deeds or mortgages were recorded in ACRIS on these lots in the past 24 months (most recent filing: ${acris.latestFilingDate.slice(
			0,
			4
		)}).`;
	}

	return s1;
}

/**
 * Compact one-liner describing a portfolio's 24-month ACRIS financing posture,
 * used in the building-page Landlord X-Ray drawer and Vacancy Diagnosis context.
 */
export function formatPortfolioFinancingPosture(acris: LandlordAcrisResponse | null | undefined): string | null {
	if (!acris) return null;
	const r = acris.recent24m;
	const bits: string[] = [];
	if (r.financingsCount > 0) {
		const lenderList = acris.lenders
			.slice(0, 2)
			.map((l) => l.name)
			.join(' / ');
		bits.push(
			`${r.financingsCount} ${r.financingsCount === 1 ? 'loan' : 'loans'} (${formatCompactMoney(
				r.financingsVolume
			)}${lenderList ? `, ${lenderList}` : ''})`
		);
	}
	if (r.acquisitionsCount > 0) {
		bits.push(
			`${r.acquisitionsCount} ${r.acquisitionsCount === 1 ? 'purchase' : 'purchases'} (${formatCompactMoney(
				r.acquisitionsVolume
			)})`
		);
	}
	if (r.foreclosuresCount > 0) {
		bits.push(`${r.foreclosuresCount} Lis Pendens`);
	}
	if (bits.length === 0) return null;
	return `Past 24 mo ACRIS: ${bits.join(' · ')}`;
}

export interface PortfolioSiblingPreview {
	bbl: string;
	address: string;
	borough: string;
	href: string;
	vacant: number;
	total: number;
	vacantYears: number;
	residentialUnits: number | null;
	bldgArea: number | null;
	distanceMiles: number | null;
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const R = 3958.7613;
	const dLat = toRad(lat2 - lat1);
	const dLng = toRad(lng2 - lng1);
	const a =
		Math.sin(dLat / 2) * Math.sin(dLat / 2) +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
	return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatShortMiles(miles: number | null | undefined): string | null {
	if (miles == null || !Number.isFinite(miles) || miles < 0) return null;
	if (miles < 0.08) return 'Same block';
	if (miles < 1) return `${miles.toFixed(1)} mi`;
	return `${miles.toFixed(1)} mi`;
}

/**
 * Computes distance from the seed building to all other linked buildings (both commercial
 * storefront lots AND residential/other HPD lots) with zero extra network calls.
 * Prioritizes vacant storefront lots first, then nearest geographic neighbors.
 */
export function computeNearbyPortfolioBuildings(params: {
	seedBbl: string;
	seedLat: number | null;
	seedLng: number | null;
	seedBorough?: string | null;
	buildings?: LandlordXrayResponse['buildings'];
	otherBuildings?: LandlordXrayResponse['otherBuildings'];
	buildHref: (bbl: string, address: string) => string;
}): {
	nearbyCount: number;
	radiusMiles: number;
	siblings: PortfolioSiblingPreview[];
} {
	const {
		seedBbl,
		seedLat,
		seedLng,
		seedBorough,
		buildings = [],
		otherBuildings = [],
		buildHref
	} = params;
	const cleanSeed = (seedBbl || '').split('.')[0].trim();
	const hasSeedCoord =
		seedLat != null && seedLng != null && Number.isFinite(seedLat) && Number.isFinite(seedLng);
	const radiusMiles = (seedBorough || '').toLowerCase() === 'manhattan' ? 0.5 : 0.75;

	const seen = new Set<string>([cleanSeed]);
	const siblings: PortfolioSiblingPreview[] = [];

	for (const b of buildings) {
		const id = (b.bbl || '').split('.')[0].trim();
		if (!id || seen.has(id) || b.isCurrent) continue;
		seen.add(id);
		const dist =
			hasSeedCoord && b.lat != null && b.lng != null && Number.isFinite(b.lat) && Number.isFinite(b.lng)
				? haversineMiles(seedLat!, seedLng!, b.lat, b.lng)
				: null;
		siblings.push({
			bbl: id,
			address: b.address,
			borough: b.borough,
			href: b.href || buildHref(id, b.address),
			vacant: b.vacant,
			total: b.total,
			vacantYears: b.vacantYears,
			residentialUnits: b.residentialUnits ?? null,
			bldgArea: b.bldgArea ?? null,
			distanceMiles: dist
		});
	}

	for (const b of otherBuildings ?? []) {
		const id = (b.bbl || '').split('.')[0].trim();
		if (!id || seen.has(id) || b.isCurrent) continue;
		seen.add(id);
		const dist =
			hasSeedCoord && b.lat != null && b.lng != null && Number.isFinite(b.lat) && Number.isFinite(b.lng)
				? haversineMiles(seedLat!, seedLng!, b.lat, b.lng)
				: null;
		siblings.push({
			bbl: id,
			address: b.address,
			borough: b.borough,
			href: b.href || buildHref(id, b.address),
			vacant: 0,
			total: 0,
			vacantYears: 0,
			residentialUnits: b.residentialUnits ?? null,
			bldgArea: b.bldgArea ?? null,
			distanceMiles: dist
		});
	}

	siblings.sort((a, b) => {
		if (b.vacant !== a.vacant) return b.vacant - a.vacant;
		const da = a.distanceMiles ?? 999;
		const db = b.distanceMiles ?? 999;
		if (Math.abs(da - db) > 0.03) return da - db;
		return (b.total || b.residentialUnits || 0) - (a.total || a.residentialUnits || 0);
	});

	const nearbyCount = siblings.filter(
		(s) => s.distanceMiles != null && s.distanceMiles <= radiusMiles
	).length;

	return { nearbyCount, radiusMiles, siblings };
}

export interface ParsedOwnerQuery {
	kind: 'person_full' | 'person_single' | 'entity' | 'skip';
	first?: string;
	last?: string;
	rawUpper: string;
}

const ENTITY_HINT_RE =
	/\b(llc|l\.l\.c|inc|corp|lp|l\.p|llp|realty|properties|holdings|associates|partners|management|mgmt|group|trust|equities|ventures|enterprises|development|estates)\b/i;

/**
 * Classifies a TopBar search query for live HPD owner/landlord lookup.
 * Supports full names ("Abraham Sanieoff" -> matches both ABRAHAM and initial A),
 * single surnames ("Sanieoff"), and corporate entities ("240 West 15th Street LLC").
 */
export function parseOwnerSearchQuery(raw: string): ParsedOwnerQuery {
	const cleaned = (raw || '')
		.trim()
		.replace(/\s+/g, ' ');
	const rawUpper = cleaned.toUpperCase();
	if (cleaned.length < 3 || cleaned.length > 72) {
		return { kind: 'skip', rawUpper };
	}
	if (/^https?:\/\//i.test(cleaned) || cleaned.includes('?') || /^\d+$/.test(cleaned)) {
		return { kind: 'skip', rawUpper };
	}

	if (ENTITY_HINT_RE.test(cleaned)) {
		return { kind: 'entity', rawUpper };
	}

	// Reject queries with digits unless they look like an entity (handled above)
	if (/\d/.test(cleaned)) {
		return { kind: 'skip', rawUpper };
	}

	const tokens = cleaned
		.replace(/[^a-zA-Z'\-\s]/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);

	if (tokens.length === 2 && tokens[0].length >= 1 && tokens[1].length >= 3) {
		return {
			kind: 'person_full',
			first: tokens[0].toUpperCase(),
			last: tokens[1].toUpperCase(),
			rawUpper
		};
	}

	if (tokens.length === 1 && tokens[0].length >= 4) {
		return {
			kind: 'person_single',
			last: tokens[0].toUpperCase(),
			rawUpper
		};
	}

	return { kind: 'skip', rawUpper };
}

