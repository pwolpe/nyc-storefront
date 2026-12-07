import test from 'node:test';
import assert from 'node:assert/strict';
import { ClientCache } from '../src/lib/ttlCache.ts';

test('ClientCache returns dofUnavailable dossier to concurrent callers without caching it', async () => {
	const cache = new ClientCache(60_000, 10, (d) => !d.dofUnavailable);

	let resolveFetch;
	const pending = new Promise((r) => {
		resolveFetch = r;
	});
	let fetchCalls = 0;

	// Caller 1: hover/block pre-warm
	const p1 = cache.getOrFetch('1007670001', () => {
		fetchCalls++;
		return pending;
	});
	// Caller 2: user clicks into the building page while pre-warm is still in flight
	const p2 = cache.getOrFetch('1007670001', () => {
		fetchCalls++;
		return Promise.resolve({ bbl: '1007670001' });
	});

	assert.equal(fetchCalls, 1, 'concurrent callers share one in-flight fetch');

	const degraded = { bbl: '1007670001', dofUnavailable: true };
	resolveFetch(degraded);

	const [r1, r2] = await Promise.all([p1, p2]);
	assert.deepEqual(r1, degraded);
	assert.deepEqual(r2, degraded, 'building page receives degraded dossier instead of null');
	assert.equal(cache.get('1007670001'), null, 'degraded dossier is not persisted in cache');

	// Next visit refetches and caches the complete dossier
	const complete = { bbl: '1007670001', dofUnavailable: false };
	const r3 = await cache.getOrFetch('1007670001', async () => {
		fetchCalls++;
		return complete;
	});
	assert.equal(fetchCalls, 2);
	assert.deepEqual(r3, complete);
	assert.deepEqual(cache.get('1007670001'), complete);
});

test('ClientCache.set respects shouldCache predicate', () => {
	const cache = new ClientCache(60_000, 10, (d) => !d.dofUnavailable);
	cache.set('1007670001', { bbl: '1007670001', dofUnavailable: true });
	assert.equal(cache.get('1007670001'), null);

	cache.set('1007670001', { bbl: '1007670001' });
	assert.deepEqual(cache.get('1007670001'), { bbl: '1007670001' });
});
