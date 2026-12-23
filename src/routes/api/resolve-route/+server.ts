import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import {
	resolveBblRoute,
	resolveBlockBySid,
	resolveBlockBySlug
} from '$lib/server/routeIndex';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const cacheHeaders = {
		'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=86400'
	};

	const bbl = (url.searchParams.get('bbl') || '').split('.')[0].trim();
	if (bbl) {
		if (!/^[1-5]\d{9}$/.test(bbl)) {
			return json({ error: 'Invalid BBL' }, { status: 400 });
		}
		const hit = await resolveBblRoute(bbl);
		if (!hit) return json({ found: false }, { status: 404 });
		return json({ found: true, ...hit }, { headers: cacheHeaders });
	}

	const sid = (url.searchParams.get('sid') || '').trim();
	if (sid) {
		const hit = resolveBlockBySid(sid);
		if (!hit) return json({ found: false }, { status: 404 });
		return json({ found: true, ...hit }, { headers: cacheHeaders });
	}

	const borough = (url.searchParams.get('borough') || '').trim();
	const street = (url.searchParams.get('street') || '').trim();
	const between = (url.searchParams.get('between') || '').trim();
	if (borough && street && between) {
		const hit = resolveBlockBySlug(borough, street, between);
		if (!hit) return json({ found: false }, { status: 404 });
		return json({ found: true, ...hit }, { headers: cacheHeaders });
	}

	return json({ error: 'Specify bbl, sid, or borough+street+between' }, { status: 400 });
};
