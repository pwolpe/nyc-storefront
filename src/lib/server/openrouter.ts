import { env } from '$env/dynamic/private';
import { getTemporalContext } from './temporal';

export interface OpenRouterCitation {
	title: string;
	url: string;
}

export interface OpenRouterResult {
	text: string;
	citations: OpenRouterCitation[];
	model: string;
}

export function getOpenRouterKey(platform?: App.Platform): string {
	return (
		env.OPENROUTER_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.OPENROUTER_API_KEY ||
		''
	).trim();
}

export function getDefaultModel(platform?: App.Platform, online = false): string {
	const custom = (
		env.OPENROUTER_MODEL ||
		(platform?.env as Record<string, string> | undefined)?.OPENROUTER_MODEL ||
		''
	).trim();
	const base = custom || 'google/gemini-3.5-flash-lite';
	if (online && !base.endsWith(':online')) return `${base}:online`;
	return base;
}

/**
 * High-speed, ultra-low-cost model for deterministic JSON extraction, tense rewrites,
 * vision facade checks, and synthesis when Google Places + NYC records already provide full ground truth.
 */
export function getFastModel(platform?: App.Platform): string {
	const custom = (
		env.OPENROUTER_FAST_MODEL ||
		(platform?.env as Record<string, string> | undefined)?.OPENROUTER_FAST_MODEL ||
		''
	).trim();
	return custom || 'openai/gpt-6-luna';
}

export function getModelList(platform?: App.Platform, online = false): string[] {
	const custom = (
		env.OPENROUTER_MODEL ||
		(platform?.env as Record<string, string> | undefined)?.OPENROUTER_MODEL ||
		''
	).trim();
	const bases = custom
		? [custom, 'google/gemini-3.5-flash-lite', 'openai/gpt-6-luna']
		: ['google/gemini-3.5-flash-lite', 'openai/gpt-6-luna', 'anthropic/claude-haiku-5.5'];
	const uniq = [...new Set(bases)];
	return online ? uniq.map((m) => (m.endsWith(':online') ? m : `${m}:online`)) : uniq;
}

function defaultReasoningConfig(modelId: string): Record<string, unknown> | undefined {
	// Gemini 3.x requires reasoning to stay enabled (rejects enabled:false with 400); use minimal effort for speed.
	if (/^google\/gemini-3/i.test(modelId)) {
		return { effort: 'minimal' };
	}
	if (/^(?:google\/gemini-2\.5-|openai\/gpt-6-|anthropic\/claude-haiku-5|deepseek\/)/i.test(modelId)) {
		return { enabled: false };
	}
	return undefined;
}

export async function callOpenRouter(opts: {
	apiKey: string;
	model: string;
	fallbackModels?: string[];
	system: string;
	user: string;
	imageDataUrl?: string;
	temperature?: number;
	maxTokens?: number;
	jsonMode?: boolean;
	timeoutMs?: number;
	injectTemporalContext?: boolean;
	enableReasoning?: boolean;
	signal?: AbortSignal;
}): Promise<OpenRouterResult> {
	const controller = new AbortController();
	const onCallerAbort = () => controller.abort();
	if (opts.signal) {
		if (opts.signal.aborted) controller.abort();
		else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
	}
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 16000);

	try {
		const isOnline = opts.model.endsWith(':online');
		const fallbacks =
			opts.fallbackModels ??
			(isOnline
				? ['openai/gpt-6-luna:online', 'anthropic/claude-haiku-5.5:online']
				: ['openai/gpt-6-luna', 'anthropic/claude-haiku-5.5']);
		const models = [...new Set([opts.model, ...fallbacks])];

		const systemPrompt =
			opts.injectTemporalContext === false
				? opts.system
				: `${getTemporalContext().promptBlock}\n\n${opts.system}`;

		const userContent = opts.imageDataUrl
			? [
					{ type: 'text', text: opts.user },
					{ type: 'image_url', image_url: { url: opts.imageDataUrl } }
				]
			: opts.user;

		const body: Record<string, unknown> = {
			model: models[0],
			models,
			messages: [
				{ role: 'system', content: systemPrompt },
				{ role: 'user', content: userContent }
			],
			temperature: opts.temperature ?? 0.2,
			max_tokens: opts.maxTokens ?? 550
		};
		if (!opts.enableReasoning) {
			const rCfg = defaultReasoningConfig(models[0]);
			if (rCfg) body.reasoning = rCfg;
		}
		if (opts.jsonMode) {
			body.response_format = { type: 'json_object' };
		}

		const res = await globalThis.fetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				Authorization: `Bearer ${opts.apiKey}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': 'https://nycstorefront.com',
				'X-Title': 'NYC Storefront Vacancy'
			},
			body: JSON.stringify(body)
		});

		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);

		if (!res.ok) {
			const errText = await res.text().catch(() => '');
			throw new Error(`OpenRouter ${res.status}: ${errText.slice(0, 180)}`);
		}

		const data = (await res.json()) as {
			model?: string;
			choices?: Array<{
				message?: {
					content?: string;
					annotations?: Array<{
						type?: string;
						url_citation?: { url?: string; title?: string };
					}>;
				};
			}>;
		};

		const msg = data.choices?.[0]?.message;
		const text = (msg?.content || '').trim();
		const citations: OpenRouterCitation[] = [];
		const seenUrls = new Set<string>();

		for (const ann of msg?.annotations ?? []) {
			const url = ann.url_citation?.url?.trim();
			if (!url || seenUrls.has(url)) continue;
			seenUrls.add(url);
			let title = ann.url_citation?.title?.trim() || '';
			if (!title) {
				try {
					title = new URL(url).hostname.replace(/^www\./, '');
				} catch {
					title = url;
				}
			}
			citations.push({ title, url });
		}

		return {
			text,
			citations: citations.slice(0, 5),
			model: data.model || opts.model
		};
	} catch (e) {
		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);
		throw e;
	}
}

export async function streamOpenRouter(opts: {
	apiKey: string;
	model: string;
	fallbackModels?: string[];
	system: string;
	user: string;
	temperature?: number;
	maxTokens?: number;
	timeoutMs?: number;
	injectTemporalContext?: boolean;
	enableReasoning?: boolean;
	signal?: AbortSignal;
	onToken: (delta: string, accumulated: string) => void;
}): Promise<OpenRouterResult> {
	const controller = new AbortController();
	const onCallerAbort = () => controller.abort();
	if (opts.signal) {
		if (opts.signal.aborted) controller.abort();
		else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
	}
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000);

	try {
		const isOnline = opts.model.endsWith(':online');
		const fallbacks =
			opts.fallbackModels ??
			(isOnline
				? ['openai/gpt-6-luna:online', 'anthropic/claude-haiku-5.5:online']
				: ['openai/gpt-6-luna', 'anthropic/claude-haiku-5.5']);
		const models = [...new Set([opts.model, ...fallbacks])];

		const systemPrompt =
			opts.injectTemporalContext === false
				? opts.system
				: `${getTemporalContext().promptBlock}\n\n${opts.system}`;

		const body: Record<string, unknown> = {
			model: models[0],
			models,
			stream: true,
			messages: [
				{ role: 'system', content: systemPrompt },
				{ role: 'user', content: opts.user }
			],
			temperature: opts.temperature ?? 0.2,
			max_tokens: opts.maxTokens ?? 550
		};
		if (!opts.enableReasoning) {
			const rCfg = defaultReasoningConfig(models[0]);
			if (rCfg) body.reasoning = rCfg;
		}

		const res = await globalThis.fetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				Authorization: `Bearer ${opts.apiKey}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': 'https://nycstorefront.com',
				'X-Title': 'NYC Storefront Vacancy'
			},
			body: JSON.stringify(body)
		});

		if (!res.ok || !res.body) {
			clearTimeout(timer);
			opts.signal?.removeEventListener('abort', onCallerAbort);
			const errText = await res.text().catch(() => '');
			throw new Error(`OpenRouter ${res.status}: ${errText.slice(0, 180)}`);
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		let accumulated = '';
		let usedModel = opts.model;
		const citations: OpenRouterCitation[] = [];
		const seenUrls = new Set<string>();

		const collectAnnotations = (
			anns?: Array<{ type?: string; url_citation?: { url?: string; title?: string } }>
		) => {
			if (!anns) return;
			for (const ann of anns) {
				const url = ann.url_citation?.url?.trim();
				if (!url || seenUrls.has(url)) continue;
				seenUrls.add(url);
				let title = ann.url_citation?.title?.trim() || '';
				if (!title) {
					try {
						title = new URL(url).hostname.replace(/^www\./, '');
					} catch {
						title = url;
					}
				}
				citations.push({ title, url });
			}
		};

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });

			let nlIdx: number;
			while ((nlIdx = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, nlIdx).trim();
				buffer = buffer.slice(nlIdx + 1);
				if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
				const payload = line.slice(5).trim();
				if (payload === '[DONE]') continue;
				try {
					const chunk = JSON.parse(payload) as {
						model?: string;
						choices?: Array<{
							delta?: {
								content?: string;
								annotations?: Array<{
									type?: string;
									url_citation?: { url?: string; title?: string };
								}>;
							};
							message?: {
								annotations?: Array<{
									type?: string;
									url_citation?: { url?: string; title?: string };
								}>;
							};
						}>;
					};
					if (chunk.model) usedModel = chunk.model;
					const choice = chunk.choices?.[0];
					collectAnnotations(choice?.delta?.annotations);
					collectAnnotations(choice?.message?.annotations);
					const delta = choice?.delta?.content;
					if (delta) {
						accumulated += delta;
						opts.onToken(delta, accumulated);
					}
				} catch {
					// Ignore malformed SSE fragment
				}
			}
		}

		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);
		return {
			text: accumulated.trim(),
			citations: citations.slice(0, 5),
			model: usedModel
		};
	} catch (e) {
		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);
		throw e;
	}
}

export function getDecisionModel(platform?: App.Platform): string {
	const custom = (
		env.OPENROUTER_DECISION_MODEL ||
		(platform?.env as Record<string, string> | undefined)?.OPENROUTER_DECISION_MODEL ||
		''
	).trim();
	return custom || 'google/gemini-decision-2';
}

export type DecisionStatePart =
	| string
	| { type: 'image_url'; image_url: { url: string } };

export type DecisionQuestionSpec =
	| {
			type: 'noul';
			instructions: string;
			criteria: { true: string; false: string };
	  }
	| {
			type: 'choice';
			instructions: string;
			criteria: Record<string, string>;
	  }
	| {
			type: 'score';
			instructions: string;
			criteria: string[];
	  };

export interface DecisionNoulAnswer {
	type: 'noul';
	noul: number; // calibrated probability 0..1
	confidence: number;
}

export interface DecisionChoiceAnswer {
	type: 'choice';
	choice: string;
	probabilities: Record<string, number>;
	confidence: number;
}

export interface DecisionScoreAnswer {
	type: 'score';
	score: number;
	probabilities?: number[];
	confidence: number;
}

export type DecisionAnswer = DecisionNoulAnswer | DecisionChoiceAnswer | DecisionScoreAnswer;

export interface OpenRouterDecisionResult {
	model: string;
	answers: Record<string, DecisionAnswer>;
	cost?: number;
}

/**
 * Calls OpenRouter's Decisions API (google/gemini-decision-2): single prefill pass,
 * ~150-300ms latency, $0.10/1M input tokens, $0 output tokens, native multimodal support
 * (text + image_url), returning calibrated 0..1 probabilities and typed choices.
 */
export async function callOpenRouterDecision(opts: {
	apiKey: string;
	model?: string;
	state: string | DecisionStatePart[];
	questions: Record<string, DecisionQuestionSpec>;
	timeoutMs?: number;
	signal?: AbortSignal;
}): Promise<OpenRouterDecisionResult> {
	const controller = new AbortController();
	const onCallerAbort = () => controller.abort();
	if (opts.signal) {
		if (opts.signal.aborted) controller.abort();
		else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
	}
	const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);

	try {
		const res = await globalThis.fetch('https://openrouter.ai/api/v1/decisions', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				Authorization: `Bearer ${opts.apiKey}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': 'https://nycstorefront.com',
				'X-Title': 'NYC Storefront Vacancy'
			},
			body: JSON.stringify({
				model: opts.model || 'google/gemini-decision-2',
				state: opts.state,
				questions: opts.questions
			})
		});

		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);

		if (!res.ok) {
			const errText = await res.text().catch(() => '');
			throw new Error(`OpenRouter Decisions ${res.status}: ${errText.slice(0, 180)}`);
		}

		const data = (await res.json()) as {
			model?: string;
			answers?: Record<string, DecisionAnswer>;
			usage?: { cost?: number };
		};

		return {
			model: data.model || opts.model || 'google/gemini-decision-2',
			answers: data.answers || {},
			cost: data.usage?.cost
		};
	} catch (e) {
		clearTimeout(timer);
		opts.signal?.removeEventListener('abort', onCallerAbort);
		throw e;
	}
}

export function extractJsonObject<T>(raw: string): T | null {
	const cleaned = raw
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/\s*```$/i, '')
		.trim();
	const start = cleaned.indexOf('{');
	const end = cleaned.lastIndexOf('}');
	if (start === -1 || end <= start) return null;
	try {
		return JSON.parse(cleaned.slice(start, end + 1)) as T;
	} catch {
		return null;
	}
}
