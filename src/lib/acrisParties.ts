import type { BuildingAcrisItem } from './types';

const ACRIS_UPPER_TOKENS = new Set([
	'LLC',
	'L.L.C.',
	'LP',
	'L.P.',
	'LLP',
	'INC',
	'INC.',
	'CORP',
	'CORP.',
	'N.A.',
	'NA',
	'FSB',
	'PC',
	'P.C.',
	'PA',
	'PLLC',
	'NYC',
	'NY',
	'US',
	'USA',
	'REIT',
	'MERS',
	'FDIC',
	'SBA',
	'HDFC',
	'II',
	'III',
	'IV',
	'V',
	'VI'
]);

const GENERIC_MERS_RE = /\bMORTGAGE\s+ELECTRONIC\s+REGISTRATION\s+SYSTEMS?\b/i;

export function cleanAcrisPartyName(raw: string | null | undefined): string | null {
	const cleaned = (raw || '')
		.replace(/\s+/g, ' ')
		.replace(/,\s*$/, '')
		.trim();
	if (!cleaned || cleaned.length < 2) return null;
	if (/^(?:n\/a|none|unknown|-+|see\s+attached)$/i.test(cleaned)) return null;
	if (GENERIC_MERS_RE.test(cleaned)) return null;

	// Normalize ALL-CAPS ACRIS names into clean Title Case while keeping corporate acronyms uppercase
	return cleaned
		.split(' ')
		.map((word, idx) => {
			if (!word) return '';
			const upperWord = word.replace(/^[(["']+|[,;:)\]"']+$/g, '').toUpperCase();
			if (ACRIS_UPPER_TOKENS.has(upperWord)) {
				const core = word.replace(/^[(["']+|[,;:)\]"']+$/g, '');
				return word.replace(core, upperWord);
			}
			const bare = word.replace(/^[(["']+|[,.;:)\]"']+$/g, '');
			const upper = bare.toUpperCase();
			if (upper === 'JPMORGAN') return word.replace(bare, 'JPMorgan');
			if (ACRIS_UPPER_TOKENS.has(upper)) {
				return word.replace(bare, upper);
			}
			// Keep short ordinals like 13TH / 3RD lowercase suffix
			if (/^\d+(?:ST|ND|RD|TH)$/i.test(bare)) {
				return word.replace(bare, bare.toLowerCase());
			}
			// Minor connector words (except first word)
			if (idx > 0 && /^(?:OF|THE|AND|FOR|AT|IN|ON|AS|BY|TO|&)$/i.test(bare)) {
				return word.replace(bare, bare.toLowerCase());
			}
			const titled = bare
				.split('-')
				.map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ''))
				.join('-');
			return word.replace(bare, titled);
		})
		.join(' ')
		.replace(/\s+,/g, ',');
}

export interface AcrisPartyRow {
	document_id?: string;
	party_type?: string;
	name?: string;
}

/**
 * Formats NYC ACRIS party rows (dataset 636b-3b5g) into clean Seller/Buyer,
 * Lender, or Commercial Lease Tenant labels for a recorded document.
 */
export function summarizeAcrisParties(
	docType: string,
	kind: BuildingAcrisItem['kind'],
	rows: AcrisPartyRow[]
): { party1: string | null; party2: string | null; partySummary: string | null } {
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

	const party1 = p1List[0] ?? null;
	const party2 = p2List[0] ?? null;
	const dt = (docType || '').trim().toUpperCase();

	let partySummary: string | null = null;
	if (kind === 'sale') {
		if (party1 && party2 && party1.toLowerCase() !== party2.toLowerCase()) {
			partySummary = `${party1} → ${party2}`;
		} else if (party2) {
			partySummary = `Buyer: ${party2}`;
		} else if (party1) {
			partySummary = `Seller: ${party1}`;
		}
	} else if (kind === 'mortgage' || dt === 'AL&R') {
		if (party2) {
			partySummary = `Lender: ${party2}`;
		} else if (party1) {
			partySummary = `Borrower: ${party1}`;
		}
	} else if (kind === 'lease') {
		if (party2) {
			partySummary = `Tenant: ${party2}`;
		} else if (party1) {
			partySummary = `Landlord: ${party1}`;
		}
	} else {
		const uniq = [...new Set([party1, party2].filter((v): v is string => Boolean(v)))];
		if (uniq.length > 0) {
			partySummary = uniq.join(' · ');
		}
	}

	return { party1, party2, partySummary };
}
