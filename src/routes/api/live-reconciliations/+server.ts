import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getAllLiveReconciliations } from '$lib/server/liveLedger';

export const GET: RequestHandler = ({ setHeaders }) => {
	setHeaders({
		'Cache-Control': 'no-store'
	});
	return json({
		byBbl: getAllLiveReconciliations()
	});
};
