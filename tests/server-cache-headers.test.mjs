import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hasCacheControlHeader, staticCacheControlForPath } from '../server-headers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Production Static Asset Cache-Control Rules (Railway CDN)', () => {
	it('sets public edge-cacheable Cache-Control for /data/* prebuilt JSON datasets', () => {
		const cc = staticCacheControlForPath('/data/nyc-listings-index.json');
		assert.ok(cc, 'expected Cache-Control for /data/nyc-listings-index.json');
		assert.match(cc, /\bpublic\b/);
		assert.match(cc, /\bs-maxage=3600\b/);
		assert.match(cc, /\bstale-while-revalidate=86400\b/);

		assert.equal(staticCacheControlForPath('/data/clusters/101234.json?v=2'), cc);
	});

	it('sets long edge-cacheable Cache-Control for /art/* and /og-card.png', () => {
		const artCc = staticCacheControlForPath('/art/hero-pigeon.webp');
		assert.ok(artCc);
		assert.match(artCc, /\bpublic\b/);
		assert.match(artCc, /\bs-maxage=604800\b/);

		assert.equal(staticCacheControlForPath('/og-card.png'), artCc);
	});

	it('sets cache header for /robots.txt', () => {
		const cc = staticCacheControlForPath('/robots.txt');
		assert.ok(cc);
		assert.match(cc, /\bpublic\b/);
		assert.match(cc, /\bs-maxage=86400\b/);
	});

	it('leaves immutable build assets, API routes, and HTML pages untouched', () => {
		assert.equal(staticCacheControlForPath('/_app/immutable/entry/app.abc123.js'), null);
		assert.equal(staticCacheControlForPath('/api/building?bbl=1006991202'), null);
		assert.equal(staticCacheControlForPath('/api/stats'), null);
		assert.equal(staticCacheControlForPath('/api/v'), null);
		assert.equal(staticCacheControlForPath('/health'), null);
		assert.equal(staticCacheControlForPath('/stats'), null);
		assert.equal(staticCacheControlForPath('/building/1006991202'), null);
		assert.equal(staticCacheControlForPath('/'), null);
		assert.equal(staticCacheControlForPath(undefined), null);
	});

	it('detects existing Cache-Control headers case-insensitively in objects and raw arrays', () => {
		assert.equal(hasCacheControlHeader({ 'Cache-Control': 'no-store' }), true);
		assert.equal(hasCacheControlHeader({ 'cache-control': 'public, max-age=60' }), true);
		assert.equal(hasCacheControlHeader({ 'Content-Type': 'application/json' }), false);
		assert.equal(hasCacheControlHeader(['Content-Type', 'text/plain', 'CACHE-CONTROL', 'no-store']), true);
		assert.equal(hasCacheControlHeader(['Content-Type', 'text/plain']), false);
		assert.equal(hasCacheControlHeader(undefined), false);
	});

	it('never registers import-in-the-middle ESM hook in otel.mjs (breaks Svelte 5 SSR ssr_context on Node 26)', () => {
		const otelSrc = fs.readFileSync(path.join(ROOT, 'otel.mjs'), 'utf8');
		const serverSrc = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
		assert.doesNotMatch(otelSrc, /\bregister\s*\(/, 'otel.mjs must not call module.register()');
		assert.match(serverSrc, /createRequire\(import\.meta\.url\)/, 'server.mjs must load node:http via createRequire');
	});
});
