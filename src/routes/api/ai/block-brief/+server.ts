import { json } from '@sveltejs/kit';
import {
	checkAiRateLimit,
	getClientIpSafe,
	getInFlight,
	isBotRequest,
	registerInFlight
} from '$lib/server/aiGuard';
import { getFastModel, getOpenRouterKey, streamOpenRouter } from '$lib/server/openrouter';
import { PersistentCache } from '$lib/server/cache';
import type { RequestHandler } from './$types';

const blockBriefCache = new PersistentCache<{ summary: string; model: string }>(
	'ai-block-brief-v4',
	1000 * 60 * 60 * 24, // 24h fresh
	2500,
	1000 * 60 * 60 * 24 * 14 // 14d SWR
);

interface BlockBriefBody {
	clusterId?: string;
	segmentId?: string;
	streetName?: string;
	between?: string;
	borough?: string;
	clusterName?: string;
	clusterRate?: number;
	rate?: number;
	vacant?: number;
	total?: number;
	dofVacant?: number;
	vacantDelta?: number | null;
	lengthFt?: number;
	lotCount?: number;
	rentStabCount?: number;
	chronicCount?: number;
	chronicList?: string[];
	reopenedList?: string[];
	closedList?: string[];
	filingList?: string[];
	notableLots?: string[];
	safetyCorridor?: {
		name: string;
		from?: string;
		to?: string;
		priorSips?: number;
		latestSipYear?: number | null;
	} | null;
	priorityCorner?: string | null;
	civicContext?: string | null;
}

function buildSystemPrompt(hasSafetyInfo: boolean, hasCivicInfo: boolean): string {
	const safetyRule = hasSafetyInfo
		? ' Briefly mention its 2029 Vision Zero Priority Corridor or Priority Intersection status from the data.'
		: '';
	const civicRule = hasCivicInfo
		? ' If civic street-life context is provided (Open Street partner, block association, or farmers market), weave it in factually in a few words.'
		: '';
	return `You are a neutral NYC real estate and streetscape analyst writing a crisp 2-sentence "Block Note" for a single NYC block elevation.

Rules:
- Strictly factual and neutral — never editorialize, preach, speculate on owner motives, or use hype adjectives ("vibrant", "bustling", "charming", "struggling").
- Maximum 2 tight plain-text sentences (under 48 words total). No bullets, no markdown, no preamble.
- NEVER mention missing, unprovided, or absent datasets (e.g. never say "status was not provided" or "no data on file"). Only report facts explicitly present in the input.
- Sentence 1: Characterize the physical block mix (e.g. residential walk-ups, condos, offices, schools/civic sites, rent-stabilized count if notable).${safetyRule}${civicRule}
- Sentence 2: State the exact storefront VACANCY rate vs. 2024 or the surrounding area (CRITICAL: 0 of N vacant means 0% vacancy / 100% fully leased — NEVER say "0% occupancy"!). Name any confirmed 2026 reopenings, commercial evictions/closings, active filings, or 3+ yr chronic vacancies if provided (skip opaque LLC/address-only corporate names and just cite the street address instead; deduplicate repeated names).`;
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json({ configured: false, summary: '' });
	}

	let body: BlockBriefBody;
	try {
		body = (await request.json()) as BlockBriefBody;
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const cid = (body.clusterId || '').trim().slice(0, 24);
	const sid = (body.segmentId || '').trim().slice(0, 24);
	const street = (body.streetName || '').trim().slice(0, 80);
	const between = (body.between || '').trim().slice(0, 80);
	if (!/^seg-\d+$/.test(sid) || (cid && !/^c-\d+$/.test(cid)) || !street) {
		return json({ error: 'Invalid block identifier' }, { status: 400 });
	}

	const vzKey = body.safetyCorridor ? 'vz1' : body.priorityCorner ? 'vzc' : 'vz0';
	const civKey = body.civicContext ? 'civ1' : 'civ0';
	const cacheKey = `${cid}:${sid}:${body.reopenedList?.length ?? 0}:${body.closedList?.length ?? 0}:${body.chronicCount ?? 0}:${body.chronicList?.length ?? 0}:${body.rentStabCount ?? 0}:${vzKey}:${civKey}`;
	const cached = blockBriefCache.get(cacheKey);
	if (cached) {
		return json({ configured: true, summary: cached.summary, cached: true });
	}

	if (isBotRequest(request)) {
		return json({ configured: true, summary: '' });
	}

	const inFlightKey = `block-brief:${cid}:${sid}`;
	const existing = getInFlight<string>(inFlightKey);
	if (existing) {
		const summary = await existing.catch(() => '');
		return json({ configured: true, summary, cached: true });
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('block-brief', clientIp, 40, 1000 * 60 * 10)) {
		return json({ configured: true, summary: '' }, { status: 429 });
	}

	const vacCount = body.vacant ?? 0;
	const totCount = body.total ?? 0;
	const vacPct = typeof body.rate === 'number' ? `${(body.rate * 100).toFixed(1)}%` : '0.0%';
	const leasedNote = totCount > 0 && vacCount === 0 ? ' — 100% fully leased' : '';
	const clusterPct = typeof body.clusterRate === 'number' ? `${(body.clusterRate * 100).toFixed(1)}%` : '';
	const deltaStr =
		typeof body.vacantDelta === 'number'
			? body.vacantDelta === 0
				? 'unchanged vs 2024'
				: body.vacantDelta > 0
					? `+${body.vacantDelta} more empty vs 2024`
					: `${Math.abs(body.vacantDelta)} fewer empty vs 2024`
			: '';

	const lines = [
		`BLOCK: ${street} (${between}), ${body.borough || 'NYC'} — inside ${body.clusterName || cid}${clusterPct ? ` (${clusterPct} area vacancy)` : ''}.`,
		`SCALE: ${body.lengthFt || '?'} ft long, ${body.lotCount || '?'} buildings, ${body.rentStabCount || 0} with registered rent-stabilized units.`,
		`STOREFRONTS (CURRENT): ${vacCount} of ${totCount} vacant (${vacPct} vacancy${leasedNote})${typeof body.dofVacant === 'number' && body.dofVacant !== vacCount ? ` — updated from ${body.dofVacant}/${totCount} in DOF 2025` : ''}${deltaStr ? `, ${deltaStr}` : ''}.`
	];
	if ((body.chronicCount ?? 0) > 0) {
		const details = body.chronicList && body.chronicList.length > 0 ? `: ${body.chronicList.slice(0, 3).join('; ')}` : '';
		lines.push(`LONG-TERM EMPTY (3+ YRS): ${body.chronicCount} storefront${body.chronicCount === 1 ? '' : 's'}${details}.`);
	}
	if (body.reopenedList && body.reopenedList.length > 0) {
		lines.push(`CONFIRMED REOPENED SINCE DOF 2025: ${body.reopenedList.slice(0, 4).join('; ')}.`);
	}
	if (body.closedList && body.closedList.length > 0) {
		lines.push(`CONFIRMED CLOSED / EVICTED SINCE DOF 2025: ${body.closedList.slice(0, 4).join('; ')}.`);
	}
	if (body.filingList && body.filingList.length > 0) {
		lines.push(`ACTIVE POST-2025 FILINGS: ${body.filingList.slice(0, 4).join('; ')}.`);
	}
	if (body.notableLots && body.notableLots.length > 0) {
		lines.push(`SAMPLE BUILDINGS: ${body.notableLots.slice(0, 8).join('; ')}.`);
	}
	if (body.safetyCorridor?.name) {
		const sc = body.safetyCorridor;
		const limits = sc.from && sc.to ? ` (${sc.from} to ${sc.to})` : '';
		const sipNote =
			sc.priorSips && sc.priorSips > 0
				? `${sc.priorSips} prior DOT project${sc.priorSips === 1 ? '' : 's'}${sc.latestSipYear ? ` through ${sc.latestSipYear}` : ''}`
				: 'no prior DOT SIP redesign on file';
		lines.push(
			`NYC DOT STREET SAFETY (DEC 2026): Part of the ${sc.name} Vision Zero Priority Corridor${limits} (${sipNote}; untreated stretches slated for safety upgrades by 2029)${body.priorityCorner ? `; borders Priority Intersection at ${body.priorityCorner}` : ''}.`
		);
	} else if (body.priorityCorner) {
		lines.push(
			`NYC DOT STREET SAFETY (DEC 2026): Borders a Vision Zero Priority Intersection (${body.priorityCorner}).`
		);
	}
	if (body.civicContext) {
		lines.push(`CIVIC & STREET LIFE: ${body.civicContext.trim().slice(0, 220)}.`);
	}

	const hasSafetyInfo = Boolean(body.safetyCorridor?.name || body.priorityCorner);
	const hasCivicInfo = Boolean(body.civicContext);
	const systemPrompt = buildSystemPrompt(hasSafetyInfo, hasCivicInfo);
	const model = getFastModel(platform);
	const acceptsStream = (request.headers.get('accept') || '').includes('ndjson');

	if (!acceptsStream) {
		try {
			const summary = await registerInFlight(
				inFlightKey,
				streamOpenRouter({
					apiKey,
					model,
					system: systemPrompt,
					user: lines.join('\n'),
					temperature: 0.15,
					maxTokens: 140,
					timeoutMs: 10000,
					signal: request.signal,
					onToken: () => {}
				}).then((res) => {
					const s = res.text.trim();
					if (s) blockBriefCache.set(cacheKey, { summary: s, model: res.model });
					return s;
				})
			);
			return json({ configured: true, summary });
		} catch {
			return json({ configured: true, summary: '' });
		}
	}

	const encoder = new TextEncoder();
	let resolveShared!: (v: string) => void;
	const sharedPromise = new Promise<string>((res) => {
		resolveShared = res;
	});
	registerInFlight(inFlightKey, sharedPromise);

	const stream = new ReadableStream({
		async start(controller) {
			const emit = (obj: Record<string, unknown>) => {
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
				} catch {
					// stream closed
				}
			};
			try {
				const res = await streamOpenRouter({
					apiKey,
					model,
					system: systemPrompt,
					user: lines.join('\n'),
					temperature: 0.15,
					maxTokens: 140,
					timeoutMs: 10000,
					signal: request.signal,
					onToken: (delta) => emit({ type: 'token', delta })
				});
				const summary = res.text.trim();
				if (summary) blockBriefCache.set(cacheKey, { summary, model: res.model });
				resolveShared(summary);
				emit({ type: 'done', summary });
			} catch {
				resolveShared('');
				emit({ type: 'done', summary: '' });
			} finally {
				try {
					controller.close();
				} catch {
					// closed
				}
			}
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'no-store'
		}
	});
};
