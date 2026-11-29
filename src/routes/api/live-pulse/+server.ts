import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { buildLivePulsePayload } from '$lib/server/pulseIndex';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const payload = buildLivePulsePayload();
	return json(payload, {
		headers: {
			'Cache-Control': dev ? 'no-store' : 'public, max-age=60, stale-while-revalidate=300'
		}
	});
};
