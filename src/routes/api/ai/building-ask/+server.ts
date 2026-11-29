import { json } from '@sveltejs/kit';
import {
	getDefaultModel,
	getFastModel,
	getOpenRouterKey,
	streamOpenRouter,
	type OpenRouterCitation
} from '$lib/server/openrouter';
import { PersistentCache } from '$lib/server/cache';
import type { RequestHandler } from './$types';

const askCache = new PersistentCache<{
	answer: string;
	citations: OpenRouterCitation[];
	webGrounded: boolean;
	model: string;
}>(
	'ai-building-ask-v2',
	1000 * 60 * 60 * 12, // 12h fresh
	1200
);

/**
 * Pure records questions (rent stab, tax, deeds, violations, units) run in ~400ms on flash-lite.
 * Open-ended neighborhood/history/architect/review/opening questions automatically unlock live web search (:online)!
 */
const NEEDS_WEB_RE =
	/\b(architect|history|built by|designed|opened|opening|coming soon|review|reviews|rating|menu|food|restaurant|bar|cafe|coffee|owner|who owns|who runs|news|lawsuit|landmark|famous|movie|filmed|school|principal|ps\s*\d+|p\.s\.|rent|listing|broker|asking|for lease|for sale|closed|why did|what happened|what was here|used to be)\b/i;

interface BuildingAskBody {
	bbl?: string;
	address?: string;
	borough?: string;
	question?: string;
	facts?: string;
}

const SYSTEM_PROMPT = `You are a strictly neutral NYC real estate records analyst answering a user's question about a single New York City building.

Rules:
- Just the facts. Be direct, crisp, and completely neutral — never editorialize, lecture, or take a political stance.
- Answer in 2–4 concise plain-text sentences (no markdown headers, no bullet spam, no inline URLs or markdown links, no filler phrases like "Based on the data provided").
- Cite exact figures, years, unit counts, dollar values, or business names directly from the supplied NYC records (DOF, PLUTO, ACRIS, DOB, HPD, OATH, 311, LL84, Google Places) or live web sources.
- If a detail is not present in the building's records, state that plainly in one short phrase rather than guessing.`;

function stripInlineLinks(text: string): string {
	return text
		.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
		.replace(/\s+([.,;:])/g, '$1')
		.trim();
}

export const POST: RequestHandler = async ({ request, platform }) => {
	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json({ configured: false, answer: '' });
	}

	let body: BuildingAskBody;
	try {
		body = (await request.json()) as BuildingAskBody;
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = (body.bbl || '').replace(/\D/g, '').slice(0, 10);
	const address = (body.address || '').trim().slice(0, 120);
	const borough = (body.borough || 'NYC').trim().slice(0, 40);
	const question = (body.question || '').trim().slice(0, 220);
	const facts = (body.facts || '').trim().slice(0, 4200);

	if (!question || !address) {
		return json({ error: 'Missing question or building address' }, { status: 400 });
	}

	const normQ = question.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
	const cacheKey = `${bbl || address}:${normQ}`;
	const cached = askCache.get(cacheKey);
	if (cached) {
		return json({
			configured: true,
			answer: cached.answer,
			citations: cached.citations,
			webGrounded: cached.webGrounded,
			cached: true
		});
	}

	const userPrompt = `BUILDING: ${address}, ${borough} (BBL ${bbl || 'unknown'})

VERIFIED NYC RECORDS:
${facts || 'No additional records loaded yet.'}

USER QUESTION: ${question}`;

	const useWeb = NEEDS_WEB_RE.test(question);
	const model = useWeb ? getDefaultModel(platform, true) : getFastModel(platform);
	const acceptsStream = (request.headers.get('accept') || '').includes('ndjson');

	if (!acceptsStream) {
		try {
			const res = await streamOpenRouter({
				apiKey,
				model,
				system: SYSTEM_PROMPT,
				user: userPrompt,
				temperature: 0.15,
				maxTokens: 280,
				timeoutMs: useWeb ? 16000 : 12000,
				onToken: () => {}
			});
			const answer = stripInlineLinks(res.text);
			const webGrounded = useWeb && res.citations.length > 0;
			if (answer) askCache.set(cacheKey, { answer, citations: res.citations, webGrounded, model: res.model });
			return json({ configured: true, answer, citations: res.citations, webGrounded });
		} catch {
			return json({ configured: true, answer: 'Unable to answer right now — try again in a moment.' }, { status: 502 });
		}
	}

	const encoder = new TextEncoder();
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
					system: SYSTEM_PROMPT,
					user: userPrompt,
					temperature: 0.15,
					maxTokens: 280,
					timeoutMs: useWeb ? 16000 : 12000,
					onToken: (delta) => {
						emit({ type: 'token', delta });
					}
				});
				const answer = stripInlineLinks(res.text);
				const webGrounded = useWeb && res.citations.length > 0;
				if (answer) askCache.set(cacheKey, { answer, citations: res.citations, webGrounded, model: res.model });
				emit({ type: 'done', answer, citations: res.citations, webGrounded });
			} catch {
				emit({ type: 'error', message: 'Unable to answer right now — try again in a moment.' });
			} finally {
				try {
					controller.close();
				} catch {
					// already closed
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
