import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
	fetchJsonWithRetry,
	validateDiningRadarPayload
} from '../scripts/build-dining-radar-index.mjs';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'static', 'data');

test('nyc-dining-honors.json has verified Michelin & James Beard coverage with exact BBLs and cuisines', () => {
	const raw = fs.readFileSync(path.join(DATA_DIR, 'nyc-dining-honors.json'), 'utf8');
	const data = JSON.parse(raw);

	assert.ok(data.total >= 140, `expected >= 140 honored restaurants, got ${data.total}`);
	assert.ok(data.michelinCount >= 130, `expected >= 130 Michelin entries, got ${data.michelinCount}`);
	assert.ok(data.jamesBeardCount >= 15, `expected >= 15 James Beard entries, got ${data.jamesBeardCount}`);
	assert.equal(data.items.length, data.total);

	// Every entry must have a valid 10-digit NYC BBL, cluster routing context, and real cuisine
	for (const it of data.items) {
		assert.match(it.bbl, /^[1-5]\d{9}$/, `invalid BBL for ${it.name}: ${it.bbl}`);
		assert.ok(it.cid && it.sid, `missing cluster/segment context for ${it.name}`);
		assert.ok(it.cuisine && it.cuisine !== 'Restaurant', `generic cuisine fallback on ${it.name}`);
		assert.ok(it.michelin || it.jamesBeard, `missing distinction on ${it.name}`);
	}

	// Spot-check audited NYC landmarks map to their exact parcels (not across the street)
	const byName = (needle) =>
		data.items.find((x) => x.name.toLowerCase().includes(needle.toLowerCase()));
	assert.equal(byName('Semma')?.bbl, '1006060025');
	assert.equal(byName('Atomix')?.bbl, '1008850086');
	assert.equal(byName('Le Bernardin')?.bbl, '1010040020');
	assert.equal(byName('Torrisi')?.bbl, '1005107502');
	assert.ok(!byName('Semma')?.address.includes('Greenwich Ave Greenwich Ave'));

	// byBbl map matches items
	assert.ok(Array.isArray(data.byBbl['1006060025']));
	assert.equal(data.byBbl['1006060025'][0].michelin, '1-star');
});

test('nyc-dining-radar.json has Just Opened + Liquor Pending + room lineage without noisy tower false positives', () => {
	const raw = fs.readFileSync(path.join(DATA_DIR, 'nyc-dining-radar.json'), 'utf8');
	const data = JSON.parse(raw);

	assert.ok(data.totals.total >= 500, `expected >= 500 radar entries, got ${data.totals.total}`);
	assert.ok(data.totals.justOpened >= 300, 'expected >= 300 just_opened entries');
	assert.ok(data.totals.liquorPending >= 100, 'expected >= 100 liquor_pending entries');
	assert.ok(data.totals.withHistory >= 200, 'expected >= 200 entries with prior-tenant room lineage');
	assert.ok(data.topCorridors.length >= 10, 'expected >= 10 buzzing dining corridors');

	const currentYear = new Date().getUTCFullYear();
	for (const it of data.items) {
		assert.match(it.bbl, /^[1-5]\d{9}$/, `invalid BBL on radar item ${it.name}`);
		assert.ok(it.cid && it.sid, `missing cluster/segment on ${it.name}`);
		assert.ok(['just_opened', 'liquor_pending', 'buildout'].includes(it.stage));
		// Guard against future expiration years leaking into previousPeriod
		if (it.previousPeriod) {
			for (const m of String(it.previousPeriod).matchAll(/\b(20\d{2})\b/g)) {
				const yr = parseInt(m[1], 10);
				assert.ok(
					yr <= currentYear,
					`future year in previousPeriod for ${it.name}: ${it.previousPeriod} (>${currentYear})`
				);
			}
		}
		// Guard against active-neighbor mega-tower false positives
		if (it.formerHonor) {
			assert.ok(
				!/Le Rock|Gabriel Kreuther/i.test(it.formerHonor),
				`active tower restaurant falsely flagged as formerHonor on ${it.name}: ${it.formerHonor}`
			);
		}
	}
});

test('fetchJsonWithRetry retries transient network/5xx errors and throws instead of returning empty on exhaustion', async () => {
	let calls = 0;
	const rows = await fetchJsonWithRetry('https://data.ny.gov/resource/6dg3-2z7i.json', 'Test SLA', {
		attempts: 3,
		baseDelayMs: 0,
		fetchImpl: async () => {
			calls++;
			if (calls === 1) throw new TypeError('fetch failed');
			if (calls === 2) return { ok: false, status: 503 };
			return { ok: true, status: 200, json: async () => [{ dba: 'Rahi' }] };
		}
	});
	assert.equal(calls, 3);
	assert.deepEqual(rows, [{ dba: 'Rahi' }]);

	await assert.rejects(
		() =>
			fetchJsonWithRetry('https://data.ny.gov/resource/6dg3-2z7i.json', 'Test SLA', {
				attempts: 2,
				baseDelayMs: 0,
				fetchImpl: async () => {
					throw new TypeError('fetch failed');
				}
			}),
		/Test SLA failed after 2 attempts/
	);
});

test('validateDiningRadarPayload refuses degraded payloads before overwriting nyc-dining-radar.json', () => {
	assert.throws(
		() =>
			validateDiningRadarPayload({
				totals: { total: 3025, justOpened: 2636, liquorPending: 239, withHistory: 126 },
				topCorridors: Array.from({ length: 24 }, (_, i) => ({ cid: `c-${i}` }))
			}),
		/withHistory=126/
	);
	assert.doesNotThrow(() =>
		validateDiningRadarPayload({
			totals: { total: 3025, justOpened: 2636, liquorPending: 239, withHistory: 350 },
			topCorridors: Array.from({ length: 24 }, (_, i) => ({ cid: `c-${i}` }))
		})
	);
});
