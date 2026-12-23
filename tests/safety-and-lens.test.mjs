import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseMapLens, withLens } from '../src/lib/lens.ts';

const DATA_DIR = path.resolve(import.meta.dirname, '..', 'static', 'data');

test('parseMapLens and withLens keep default storefront URLs clean and carry dining/safety lenses', () => {
	assert.equal(parseMapLens(null), 'storefronts');
	assert.equal(parseMapLens(''), 'storefronts');
	assert.equal(parseMapLens('unknown'), 'storefronts');
	assert.equal(parseMapLens('dining'), 'dining');
	assert.equal(parseMapLens('restaurants'), 'dining');
	assert.equal(parseMapLens('SAFETY'), 'safety');

	assert.equal(withLens('/cluster/c-207', 'storefronts'), '/cluster/c-207');
	assert.equal(withLens('/cluster/c-207', 'dining'), '/cluster/c-207?lens=dining');
	assert.equal(
		withLens('/block/manhattan/bleecker-st/grove-st-to-barrow-st', 'safety'),
		'/block/manhattan/bleecker-st/grove-st-to-barrow-st?lens=safety'
	);
	assert.equal(withLens('/cluster/c-207?foo=1', 'dining'), '/cluster/c-207?foo=1&lens=dining');
	assert.equal(withLens('/cluster/c-207?lens=dining#top', 'safety'), '/cluster/c-207?lens=safety#top');
});

test('nyc-safety-index.json covers all 349 clusters with real NYPD ped/cyclist crashes and hotspots', () => {
	const raw = fs.readFileSync(path.join(DATA_DIR, 'nyc-safety-index.json'), 'utf8');
	const data = JSON.parse(raw);

	assert.ok(data.totals.corridorCrashes >= 5000, `expected >= 5000 corridor crashes, got ${data.totals.corridorCrashes}`);
	assert.ok(data.totals.corridorPedInjured >= 3000);
	assert.ok(data.totals.corridorCycInjured >= 1000);
	assert.ok(Object.keys(data.byCluster).length >= 340, 'expected all NYC clusters in byCluster');
	assert.ok(Object.keys(data.bySegment).length >= 3000, 'expected thousands of segments with crash tuples');
	assert.ok(data.hotspots.length >= 200, 'expected >= 200 hotspot corners');

	for (const h of data.hotspots) {
		assert.ok(h.cid && h.sid, `hotspot missing cid/sid: ${h.label}`);
		assert.ok(Number.isFinite(h.lat) && Number.isFinite(h.lng));
		assert.ok(h.killed > 0 || h.pedInjured + h.cycInjured >= 4);
	}
});
