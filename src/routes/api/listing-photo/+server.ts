import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isAllowedListingPhotoUrl } from '$lib/listingPhotoUrl';

const PHOTO_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days on Railway /data volume
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB safety cap

function getPhotoCacheDir(): string | null {
	try {
		const base = process.env.CACHE_DIR || '/tmp/nycstorefront-cache';
		const dir = join(base, 'listing-photos');
		mkdirSync(dir, { recursive: true });
		return dir;
	} catch {
		return null;
	}
}

const memCache = new Map<string, { buf: Buffer; contentType: string; at: number }>();
const MAX_MEM_ITEMS = 120;

function rememberInMem(hash: string, buf: Buffer, contentType: string) {
	if (memCache.has(hash)) memCache.delete(hash);
	memCache.set(hash, { buf, contentType, at: Date.now() });
	while (memCache.size > MAX_MEM_ITEMS) {
		const oldest = memCache.keys().next().value;
		if (!oldest) break;
		memCache.delete(oldest);
	}
}

export const GET: RequestHandler = async ({ url }) => {
	// Scraped brokerage og:image URLs occasionally carry HTML-entity-encoded ampersands ("&amp;")
	const targetUrl = (url.searchParams.get('url') || '').replace(/&amp;/gi, '&').trim();
	if (!isAllowedListingPhotoUrl(targetUrl)) {
		throw error(400, 'Invalid or disallowed listing photo URL');
	}

	const hash = createHash('sha256').update(targetUrl).digest('hex').slice(0, 32);
	const now = Date.now();

	// 1. Hot in-memory hit (<1ms)
	const memHit = memCache.get(hash);
	if (memHit && now - memHit.at < PHOTO_CACHE_TTL_MS) {
		return new Response(new Uint8Array(memHit.buf), {
			headers: {
				'Content-Type': memHit.contentType,
				'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
				'X-Photo-Cache': 'mem'
			}
		});
	}

	// 2. Persistent disk hit on Railway /data volume (<5ms)
	const cacheDir = getPhotoCacheDir();
	const binPath = cacheDir ? join(cacheDir, `${hash}.bin`) : null;
	const metaPath = cacheDir ? join(cacheDir, `${hash}.type`) : null;

	if (binPath && metaPath) {
		try {
			const st = statSync(binPath);
			if (now - st.mtimeMs < PHOTO_CACHE_TTL_MS && st.size > 200 && st.size <= MAX_IMAGE_BYTES) {
				const buf = readFileSync(binPath);
				const contentType = readFileSync(metaPath, 'utf8').trim() || 'image/jpeg';
				rememberInMem(hash, buf, contentType);
				return new Response(new Uint8Array(buf), {
					headers: {
						'Content-Type': contentType,
						'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
						'X-Photo-Cache': 'disk'
					}
				});
			}
		} catch {
			// Cache miss — fetch upstream
		}
	}

	// 3. Fetch upstream and persist to disk + memory
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 9000);
	try {
		const upstream = await fetch(targetUrl, {
			signal: controller.signal,
			headers: {
				Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
				'User-Agent':
					'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
			}
		});
		if (!upstream.ok) {
			throw error(502, `Upstream image returned ${upstream.status}`);
		}
		const contentType = (upstream.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
		if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
			throw error(415, 'Upstream resource is not a raster image');
		}
		const arr = await upstream.arrayBuffer();
		if (arr.byteLength < 200 || arr.byteLength > MAX_IMAGE_BYTES) {
			throw error(502, 'Invalid upstream image size');
		}
		const buf = Buffer.from(arr);
		rememberInMem(hash, buf, contentType);
		if (binPath && metaPath) {
			try {
				writeFileSync(binPath, buf);
				writeFileSync(metaPath, contentType, 'utf8');
			} catch {
				// Non-fatal disk persistence failure
			}
		}
		return new Response(new Uint8Array(buf), {
			headers: {
				'Content-Type': contentType,
				'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
				'X-Photo-Cache': 'miss'
			}
		});
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		throw error(502, 'Unable to fetch listing photo');
	} finally {
		clearTimeout(timer);
	}
};
