import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	architectHref,
	architectSlug,
	extractArchitectSearchPhrase,
	fallbackArchitectAccept,
	normalizeArchitectName,
	preclassifyArchitectVariant
} from '../src/lib/architect.ts';
import { detectActiveSidewalkShed, formatShedAge } from '../src/lib/buildingSignals.ts';

test('architect helpers normalize credits, extract search phrases, and build URLs', () => {
	assert.equal(normalizeArchitectName('Emery Roth (architect)'), 'EMERY ROTH');
	assert.equal(extractArchitectSearchPhrase('Emery Roth & Sons'), 'EMERY ROTH');
	assert.equal(extractArchitectSearchPhrase('McKim, Mead & White'), 'MCKIM MEAD');
	assert.equal(architectSlug('Emery Roth & Sons'), 'emery-roth-and-sons');
	assert.equal(
		architectHref('Emery Roth', '1011950029'),
		'/architect/emery-roth?name=Emery+Roth&bbl=1011950029'
	);
});

test('architect variant preclassification and fallback handle partner/successor credits cleanly', () => {
	assert.equal(preclassifyArchitectVariant('Emery Roth', 'Emery Roth'), 'auto_accept');
	assert.equal(preclassifyArchitectVariant('Emery Roth', 'Emery Roth & Sons'), 'ambiguous');
	assert.equal(preclassifyArchitectVariant('Emery Roth', 'Stanford White'), 'reject');

	assert.equal(fallbackArchitectAccept('Emery Roth', 'Emery Roth & Sons').accept, true);
	assert.equal(
		fallbackArchitectAccept('Emery Roth', 'Stein, Cohen & Roth (Emery Roth)').accept,
		true
	);
	assert.equal(fallbackArchitectAccept('Emery Roth', 'James Renwick Jr.').accept, false);
});

test('detectActiveSidewalkShed traces earliest initial issuance across consecutive renewals', () => {
	const rows = [
		{
			job_filing_number: 'M00001109-I1',
			work_type: 'Sidewalk Shed',
			permit_status: 'Permit Issued',
			issued_date: '2026-02-07T00:00:00.000',
			expired_date: '2027-02-07T00:00:00.000'
		},
		{
			job_filing_number: 'M00001109-I1',
			work_type: 'Sidewalk Shed',
			permit_status: 'Permit Issued',
			issued_date: '2020-02-07T00:00:00.000',
			expired_date: '2021-02-07T00:00:00.000'
		},
		{
			job_filing_number: 'M00001109-I1',
			work_type: 'Sidewalk Shed',
			permit_status: 'Permit Issued',
			issued_date: '2017-10-28T00:00:00.000',
			expired_date: '2018-10-28T00:00:00.000'
		},
		// Unrelated expired shed on another job filing should NOT be merged into active shed start date
		{
			job_filing_number: 'M00000001-I1',
			work_type: 'Sidewalk Shed',
			permit_status: 'Permit Issued',
			issued_date: '2015-01-01T00:00:00.000',
			expired_date: '2016-01-01T00:00:00.000'
		}
	];
	const shed = detectActiveSidewalkShed(rows, '2026-12-21');
	assert.ok(shed);
	assert.equal(shed.issuedDate, '2017-10-28');
	assert.equal(shed.expiredDate, '2027-02-07');
	assert.equal(shed.renewals, 3);
	assert.ok(shed.daysUp > 3300);
	assert.equal(formatShedAge(shed.daysUp), '9 yrs, 1 mo');
});

test('static/data/nyc-oldest-sheds.json ships valid ranked active sheds with site links', () => {
	const filePath = path.join(process.cwd(), 'static/data/nyc-oldest-sheds.json');
	const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
	assert.ok(Array.isArray(raw.sheds) && raw.sheds.length >= 40);
	const top = raw.sheds[0];
	assert.ok(/^[1-5]\d{9}$/.test(top.bbl));
	assert.ok(top.ageYears >= 5);
	assert.ok(top.renewals >= 2);
	assert.ok(top.href && top.href.startsWith('/building/'));
});
