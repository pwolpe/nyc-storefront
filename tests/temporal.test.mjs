import assert from 'node:assert/strict';
import test from 'node:test';

import {
	detectStaleFutureOpening,
	extractCandidateNamesFromText,
	getTemporalContext,
	isFastMovingVerdict,
	shouldRunDetectiveFollowUp
} from '../src/lib/server/temporal.ts';

const NOV_2026 = new Date('2026-11-28T18:00:00-05:00');
const APR_2026 = new Date('2026-04-15T12:00:00-04:00');

test('getTemporalContext computes accurate NYC season and elapsed periods within current year', () => {
	const nov = getTemporalContext(NOV_2026);
	assert.equal(nov.year, 2026);
	assert.equal(nov.month, 11);
	assert.equal(nov.todayLabel, 'November 28, 2026');
	assert.equal(nov.seasonLabel, 'late fall 2026');
	assert.deepEqual(nov.elapsedSeasons, ['winter 2026', 'spring 2026', 'summer 2026']);
	assert.equal(nov.elapsedMonthsLabel, 'January–October 2026');
	assert.match(nov.promptBlock, /November 28, 2026/);
	assert.match(nov.promptBlock, /summer 2026/);

	const apr = getTemporalContext(APR_2026);
	assert.equal(apr.seasonLabel, 'mid-spring 2026');
	assert.deepEqual(apr.elapsedSeasons, ['winter 2026']);
	assert.equal(apr.elapsedMonthsLabel, 'January–March 2026');
});

test('detectStaleFutureOpening catches past seasons, months, quarters, and prior years in future tense', () => {
	const barLento = detectStaleFutureOpening(
		'Bar Lento is slated to open in summer 2026 following a liquor license filing.',
		NOV_2026
	);
	assert.ok(barLento, 'should flag "is slated to open in summer 2026" in Nov 2026');
	assert.equal(barLento.matchedTime.toLowerCase(), 'summer 2026');

	assert.ok(
		detectStaleFutureOpening('The bakery is aiming to debut in July 2026.', NOV_2026),
		'should flag past month in current year'
	);
	assert.ok(
		detectStaleFutureOpening('A new cafe is scheduled for Q2 2026.', NOV_2026),
		'should flag past quarter in current year'
	);
	assert.ok(
		detectStaleFutureOpening('Opening in this summer with a full patio.', NOV_2026),
		'should flag unqualified past season in current year'
	);
	assert.ok(
		detectStaleFutureOpening('Expected to open in late 2025.', NOV_2026),
		'should flag prior year'
	);
	assert.ok(
		detectStaleFutureOpening('Bar Lento will open in early spring 2026.', NOV_2026),
		'should flag will open + past season'
	);
});

test('detectStaleFutureOpening allows valid past-tense reporting and genuine future dates', () => {
	assert.equal(
		detectStaleFutureOpening(
			'Bar Lento was slated to open in summer 2026, though no confirmed debut has materialized yet.',
			NOV_2026
		),
		null
	);
	assert.equal(
		detectStaleFutureOpening(
			'Originally scheduled for spring 2026, the restaurant finally opened in October 2026.',
			NOV_2026
		),
		null
	);
	assert.equal(
		detectStaleFutureOpening('Bar Lento is slated to open in December 2026.', NOV_2026),
		null
	);
	assert.equal(
		detectStaleFutureOpening('Bar Lento is slated to open in spring 2027.', NOV_2026),
		null
	);
	assert.equal(
		detectStaleFutureOpening('Bar Lento is slated to open in summer 2026.', APR_2026),
		null,
		'summer 2026 is still in the future in April 2026'
	);
});

test('shouldRunDetectiveFollowUp triggers on stale tense or unconfirmed openings, skips confirmed live places', () => {
	const stale = shouldRunDetectiveFollowUp(
		'Bar Lento is slated to open in summer 2026.',
		'Active buildout',
		true,
		NOV_2026
	);
	assert.equal(stale.needed, true);
	assert.equal(stale.reason, 'stale-future-tense');

	const unconfirmed = shouldRunDetectiveFollowUp(
		'Bar Lento applied for a liquor license and was targeting a summer 2026 debut here.',
		'Active buildout',
		false,
		NOV_2026
	);
	assert.equal(unconfirmed.needed, true);
	assert.equal(unconfirmed.reason, 'unconfirmed-opening');

	const confirmedByPlaces = shouldRunDetectiveFollowUp(
		'Bar Lento was targeting a summer 2026 debut and is now operating with 48 Google reviews.',
		'Now open',
		true,
		NOV_2026
	);
	assert.equal(confirmedByPlaces.needed, false);
});

test('isFastMovingVerdict separates dynamic buildouts/listings from steady storefronts', () => {
	assert.equal(isFastMovingVerdict('Active buildout'), true);
	assert.equal(isFastMovingVerdict('Delayed opening'), true);
	assert.equal(isFastMovingVerdict('Active listing'), true);
	assert.equal(isFastMovingVerdict('Recent turnover'), true);
	assert.equal(isFastMovingVerdict('Long-term dark'), false);
	assert.equal(isFastMovingVerdict('Open & busy'), false);
});

test('extractCandidateNamesFromText pulls named businesses from draft Field Notes', () => {
	const names = extractCandidateNamesFromText(
		'Bar Lento is slated to open in summer 2026 after replacing an earlier cafe. Meanwhile, Chelsea Wine Vault applied for a renewal.'
	);
	assert.deepEqual(names, ['Bar Lento', 'Chelsea Wine Vault']);
});
