import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { LiveReconciliation } from '$lib/types';
import {
	clearLiveReconciliation,
	getAllLiveReconciliations,
	getLiveReconciliation,
	recordLiveReconciliation,
	restorePreviousReconciliation
} from '$lib/server/liveLedger';
import { isStatsAuthorized } from '$lib/server/statsAuth';
import { invalidateBuildingBriefCache } from '$lib/server/briefCache';

const VALID_STATUSES = new Set<LiveReconciliation['status']>([
	'reopened',
	'closed',
	'vacant',
	'demolished',
	'redevelopment'
]);

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
	setHeaders({
		'Cache-Control': 'no-store'
	});
	return json({
		byBbl: getAllLiveReconciliations(),
		canModerate: isStatsAuthorized(cookies).authorized
	});
};

export const PATCH: RequestHandler = async ({ request, cookies }) => {
	if (!isStatsAuthorized(cookies).authorized) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	let body: {
		bbl?: string;
		status?: LiveReconciliation['status'];
		businessName?: string;
		note?: string | null;
		address?: string | null;
		borough?: string | null;
		clusterId?: string | null;
		segmentId?: string | null;
		dofYear?: number;
	};
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = String(body.bbl || '').split('.')[0].replace(/\D/g, '').trim();
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json({ error: 'Invalid BBL' }, { status: 400 });
	}
	if (!body.status || !VALID_STATUSES.has(body.status)) {
		return json({ error: 'Invalid status' }, { status: 400 });
	}

	const existing = getLiveReconciliation(bbl);
	const saved = recordLiveReconciliation({
		bbl,
		status: body.status,
		businessName: (body.businessName ?? existing?.businessName ?? '').trim().slice(0, 80),
		rating: existing?.rating ?? null,
		reviewCount: existing?.reviewCount ?? null,
		primaryType: existing?.primaryType ?? null,
		source: 'admin',
		verifiedAt: new Date().toISOString(),
		dofYear: body.dofYear ?? existing?.dofYear ?? 2025,
		note: typeof body.note === 'string' ? body.note.trim().slice(0, 240) || null : existing?.note ?? null,
		confidence: 'high',
		address: body.address ?? existing?.address ?? null,
		borough: body.borough ?? existing?.borough ?? null,
		clusterId: body.clusterId ?? existing?.clusterId ?? null,
		segmentId: body.segmentId ?? existing?.segmentId ?? null
	});

	if (!saved) {
		return json({ error: 'Could not save update (missing business name)' }, { status: 400 });
	}
	invalidateBuildingBriefCache(bbl);
	return json({ ok: true, record: saved });
};

export const DELETE: RequestHandler = ({ url, cookies }) => {
	if (!isStatsAuthorized(cookies).authorized) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const bbl = String(url.searchParams.get('bbl') || '').split('.')[0].replace(/\D/g, '').trim();
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json({ error: 'Invalid BBL' }, { status: 400 });
	}

	const restorePrev = url.searchParams.get('restorePrevious') === '1';
	if (restorePrev) {
		const restored = restorePreviousReconciliation(bbl);
		invalidateBuildingBriefCache(bbl);
		return json({ ok: true, bbl, restored });
	}

	clearLiveReconciliation(bbl);
	invalidateBuildingBriefCache(bbl);
	return json({ ok: true, bbl, restored: null });
};
