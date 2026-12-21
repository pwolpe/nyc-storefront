import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { HistoricPhotoResponse } from '$lib/types';
import {
	build80sTaxPhotoUrl,
	buildHistoricCandidateBbls,
	parseBblParts
} from '$lib/historicPhoto';
import { PersistentCache } from '$lib/server/cache';

const historicCache = new PersistentCache<{ matchedBbl: string | null }>(
	'historic-photo-80s-v1',
	1000 * 60 * 60 * 24 * 30, // 30 days
	3000
);

async function probe80sPhoto(bbl: string): Promise<boolean> {
	const url = build80sTaxPhotoUrl(bbl);
	if (!url) return false;
	try {
		const res = await globalThis.fetch(url, {
			method: 'HEAD',
			signal: AbortSignal.timeout(3500)
		});
		if (!res.ok) return false;
		const ct = (res.headers.get('content-type') || '').toLowerCase();
		return ct.startsWith('image/');
	} catch {
		return false;
	}
}

export const GET: RequestHandler = async ({ url, setHeaders }) => {
	const rawBbl = url.searchParams.get('bbl') || '';
	const parts = parseBblParts(rawBbl);
	if (!parts) {
		return json({ error: 'Invalid bbl' }, { status: 400 });
	}

	const isImageMode = url.searchParams.get('img') === '1';

	// Direct image proxy mode for a matched 10-digit BBL
	if (isImageMode) {
		const remoteUrl = build80sTaxPhotoUrl(parts.clean);
		if (!remoteUrl) {
			return new Response('Invalid BBL', { status: 400 });
		}
		try {
			const res = await globalThis.fetch(remoteUrl, {
				signal: AbortSignal.timeout(7000)
			});
			if (!res.ok) {
				return new Response('Not found', { status: 404 });
			}
			const ct = res.headers.get('content-type') || 'image/jpeg';
			if (!ct.toLowerCase().startsWith('image/')) {
				return new Response('Not an image', { status: 404 });
			}
			const buf = await res.arrayBuffer();
			return new Response(buf, {
				status: 200,
				headers: {
					'Content-Type': ct,
					'Cache-Control': 'public, max-age=2592000, stale-while-revalidate=86400'
				}
			});
		} catch {
			return new Response('Upstream error', { status: 502 });
		}
	}

	// JSON metadata lookup mode
	const aliasParam = url.searchParams.get('alias') || '';
	const aliases = aliasParam
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	const candidates = buildHistoricCandidateBbls(parts.clean, aliases);
	const cacheKey = candidates.join(',');

	let matchedBbl: string | null = null;
	const hit = historicCache.get(cacheKey);
	if (hit) {
		matchedBbl = hit.matchedBbl;
	} else {
		for (const cand of candidates) {
			if (await probe80sPhoto(cand)) {
				matchedBbl = cand;
				break;
			}
		}
		historicCache.set(cacheKey, { matchedBbl });
	}

	setHeaders({
		'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800'
	});

	const lat = url.searchParams.get('lat');
	const lng = url.searchParams.get('lng');
	const archiveUrl =
		lat && lng
			? `https://80s.nyc/#show/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}`
			: 'https://80s.nyc/';

	const payload: HistoricPhotoResponse = {
		available: Boolean(matchedBbl),
		bbl: parts.clean,
		matchedBbl,
		era: '1980s',
		yearLabel: '1980s Tax Photo',
		imageUrl: matchedBbl ? `/api/historic-photo?bbl=${encodeURIComponent(matchedBbl)}&img=1` : null,
		sourceLabel: 'NYC Municipal Archives · 1980s Tax Photo (via 80s.nyc)',
		archiveUrl
	};

	return json(payload);
};
