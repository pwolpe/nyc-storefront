import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanAcrisPartyName, summarizeAcrisParties } from '../src/lib/acrisParties.ts';

test('cleanAcrisPartyName formats ALL-CAPS ACRIS entities while preserving corporate acronyms and ordinals', () => {
	assert.equal(cleanAcrisPartyName('WEST 13TH RETAIL LLC'), 'West 13th Retail LLC');
	assert.equal(cleanAcrisPartyName('JPMORGAN CHASE BANK, N.A.'), 'JPMorgan Chase Bank, N.A.');
	assert.equal(cleanAcrisPartyName('FIRST REPUBLIC BANK, FSB'), 'First Republic Bank, FSB');
	assert.equal(cleanAcrisPartyName('119 WEST 3RD STREET REALTY LLC'), '119 West 3rd Street Realty LLC');
	assert.equal(cleanAcrisPartyName('MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.'), null);
	assert.equal(cleanAcrisPartyName('N/A'), null);
});

test('summarizeAcrisParties formats sales, mortgages, assignments of leases/rents, and commercial leases', () => {
	const sale = summarizeAcrisParties('DEED', 'sale', [
		{ party_type: '1', name: 'GREENWICH VILLAGE HOLDINGS LLC' },
		{ party_type: '2', name: 'SEVENTH AVENUE PARTNERS LP' }
	]);
	assert.equal(sale.party1, 'Greenwich Village Holdings LLC');
	assert.equal(sale.party2, 'Seventh Avenue Partners LP');
	assert.equal(sale.partySummary, 'Greenwich Village Holdings LLC → Seventh Avenue Partners LP');

	const mtge = summarizeAcrisParties('AGMT', 'mortgage', [
		{ party_type: '1', name: 'WEST 13TH RETAIL LLC' },
		{ party_type: '2', name: 'SIGNATURE BANK' }
	]);
	assert.equal(mtge.party1, 'West 13th Retail LLC');
	assert.equal(mtge.party2, 'Signature Bank');
	assert.equal(mtge.partySummary, 'Lender: Signature Bank');

	const mlea = summarizeAcrisParties('MLEA', 'lease', [
		{ party_type: '1', name: 'KCY DEVELOPING LLC' },
		{ party_type: '2', name: 'ARENA BILLY I ESR, LLC' }
	]);
	assert.equal(mlea.party2, 'Arena Billy I Esr, LLC');
	assert.equal(mlea.partySummary, 'Tenant: Arena Billy I Esr, LLC');

	const alr = summarizeAcrisParties('AL&R', 'other', [
		{ party_type: '1', name: 'WEST 13TH RETAIL LLC' },
		{ party_type: '2', name: 'SIGNATURE BANK' }
	]);
	assert.equal(alr.partySummary, 'Lender: Signature Bank');
});
