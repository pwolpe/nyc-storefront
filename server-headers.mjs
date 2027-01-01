/**
 * Static asset Cache-Control rules for the custom Node production server.
 *
 * `@sveltejs/adapter-node` serves `static/` via `sirv` BEFORE SvelteKit's `handle`
 * hook runs, and `sirv` only emits `Cache-Control` for `/_app/immutable/*`.
 * Because Railway CDN only caches `application/json` (non-static content types)
 * when the origin sends an explicit `max-age` or `s-maxage`, we attach explicit
 * `Cache-Control` headers at the HTTP layer for prebuilt `/data/*` datasets and
 * static artwork without overriding route-specific or immutable headers.
 */

/** @param {string | undefined} rawUrl */
export function staticCacheControlForPath(rawUrl) {
	if (!rawUrl) return null;
	const qIdx = rawUrl.indexOf('?');
	const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

	// Prebuilt static datasets refreshed by daily GitHub Actions syncs
	if (pathname.startsWith('/data/')) {
		return 'public, max-age=900, s-maxage=3600, stale-while-revalidate=86400';
	}

	// Static illustrations & OpenGraph card
	if (pathname.startsWith('/art/') || pathname === '/og-card.png') {
		return 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400';
	}

	// Crawler metadata
	if (pathname === '/robots.txt') {
		return 'public, max-age=86400, s-maxage=86400';
	}

	return null;
}

/**
 * Checks whether a header map (plain object or array) passed to `res.writeHead`
 * already contains a `Cache-Control` header (case-insensitive).
 *
 * @param {unknown} headerArg
 * @returns {boolean}
 */
export function hasCacheControlHeader(headerArg) {
	if (!headerArg || typeof headerArg !== 'object') return false;
	if (Array.isArray(headerArg)) {
		for (let i = 0; i < headerArg.length; i += 2) {
			if (typeof headerArg[i] === 'string' && headerArg[i].toLowerCase() === 'cache-control') {
				return true;
			}
		}
		return false;
	}
	for (const key of Object.keys(headerArg)) {
		if (key.toLowerCase() === 'cache-control') return true;
	}
	return false;
}
