import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { questionNeedsLiveWeb } from '$lib/buildingQuestions';
import {
	checkAiRateLimit,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import { PersistentCache } from '$lib/server/cache';
import {
	callOpenRouter,
	getDefaultModel,
	getFastModel,
	getOpenRouterKey,
	type OpenRouterCitation
} from '$lib/server/openrouter';

interface BuildingAskResponse {
	answer: string;
	citations: OpenRouterCitation[];
	webGrounded: boolean;
}

const askCache = new PersistentCache<BuildingAskResponse>(
	'ai-building-ask-v3',
	1000 * 60 * 60 * 12, // 12h
	1000
);

const SYSTEM_PROMPT = `You are a neutral NYC commercial real-estate & urban-data analyst answering a user's specific question about ONE NYC building, grounded strictly in the NYC public records provided (DOF storefront roll, MapPLUTO zoning/FAR, ACRIS deeds/mortgages/leases/co-op transfers & UCC-1 share loans, DOB permits, CO, elevators, boilers & sidewalk sheds, LPC landmarks permits, LL11 facade safety, LL33 energy grades, HPD violations/litigation/managing agents, OATH/Sheriff enforcement, 311, Owner Portfolio records, DOT pedestrian counts, and live Places/web context).

Rules:
- Strictly factual, direct, and plain-spoken — zero flowery or brochure adjectives ("proudly", "boasts", "nestled", "vibrant", "iconic", "charming"). Never editorialize, speculate on owner motives or financial distress, or allege wrongdoing; attribute violations, evictions, liens, and permits strictly to their official NYC agency records.
- Answer directly in 2–4 crisp, high-signal sentences (under 95 words unless a breakdown is explicitly asked for).
- Cite concrete numbers, dates, dollar amounts, permit descriptions, and exact building/business/street names from the dossier so our UI can cross-link them automatically.
- NEVER invent facts, never claim something is absent unless relevant to the question, and never include raw markdown links like [Title](url) or [1] footnotes in the prose (citations are rendered separately).
- If the user asks something off-topic (math homework, coding, unrelated trivia), politely decline in one short sentence and redirect back to this NYC building.`;

function cleanAnswer(raw: string): string {
	return raw
		.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
		.replace(/\s*\[[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\]]*)?\]/gi, '')
		.replace(/\s*\[\d+\]/g, '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/,?\s*\b(?:as\s+reported\s+by|according\s+to|per|via)\s*(?=[.,;:]|$)/gi, '')
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/,\s*\./g, '.')
		.replace(/\s+/g, ' ')
		.trim();
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	if (isBotRequest(request)) {
		return json({ error: 'Not allowed' }, { status: 403 });
	}

	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json({ error: 'AI is not configured on this server.' }, { status: 503 });
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('building-ask', ip, 25, 1000 * 60 * 10)) {
		return json({ error: 'Rate limit reached — please try again in a few minutes.' }, { status: 429 });
	}

	let body: {
		bbl?: string;
		question?: string;
		context?: string;
	};
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = String(body.bbl || '').replace(/\D/g, '').slice(0, 10);
	const question = String(body.question || '').trim().slice(0, 260);
	const context = String(body.context || '').trim().slice(0, 5500);

	if (!/^[1-5]\d{9}$/.test(bbl) || question.length < 3) {
		return json({ error: 'Missing building or question' }, { status: 400 });
	}

	const useOnline = questionNeedsLiveWeb(question);
	let ctxHash = 5381;
	for (let i = 0; i < context.length; i++) {
		ctxHash = ((ctxHash << 5) + ctxHash) ^ context.charCodeAt(i);
	}
	const cacheKey = `${bbl}:${useOnline ? 'web' : 'rec'}:${(ctxHash >>> 0).toString(36)}:${question.toLowerCase().replace(/\s+/g, ' ')}`;
	const hit = askCache.get(cacheKey);
	if (hit) return json(hit);

	try {
		const res = await callOpenRouter({
			apiKey,
			model: useOnline ? getDefaultModel(platform, true) : getFastModel(platform),
			fallbackModels: useOnline
				? [getDefaultModel(platform, false)]
				: [getDefaultModel(platform, false)],
			system: SYSTEM_PROMPT,
			user: `BUILDING RECORD CONTEXT:\n${context}\n\nUSER QUESTION:\n${question}`,
			temperature: 0.2,
			maxTokens: 340,
			timeoutMs: useOnline ? 15000 : 10000
		});

		const payload: BuildingAskResponse = {
			answer: cleanAnswer(res.text),
			citations: res.citations.slice(0, 4),
			webGrounded: useOnline && res.citations.length > 0
		};
		if (payload.answer) {
			askCache.set(cacheKey, payload);
		}
		return json(payload);
	} catch {
		return json({ error: 'Could not answer right now — please try again.' }, { status: 502 });
	}
};
