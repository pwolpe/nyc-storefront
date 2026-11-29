import { json } from '@sveltejs/kit';
import { getRecentVerifiedChanges } from '$lib/server/changeLog';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const hours = Math.min(24 * 90, Math.max(1, parseInt(url.searchParams.get('hours') || '720', 10) || 720));
	const events = getRecentVerifiedChanges(hours);
	return json(
		{ count: events.length, events },
		{ headers: { 'Cache-Control': 'no-store' } }
	);
};
