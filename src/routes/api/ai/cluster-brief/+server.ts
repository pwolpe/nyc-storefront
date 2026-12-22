import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	checkAiRateLimit,
	dedupeInFlight,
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
import { detectStaleFutureOpening, getTemporalContext } from '$lib/server/temporal';
import { buildLivePulsePayload } from '$lib/server/pulseIndex';

interface ClusterBriefResponse {
	configured: boolean;
	summary: string;
	citations?: OpenRouterCitation[];
	error?: string;
}

const clusterCache = new PersistentCache<ClusterBriefResponse>('ai-cluster-brief-v6', 1000 * 60 * 60 * 72, 400);
const EDGE_TTL_SEC = 60 * 60 * 72; // 72 hours

function getEdgeCache(): Cache | null {
	try {
		return (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default ?? null;
	} catch {
		return null;
	}
}

function cleanProse(raw: string): string {
	return raw
		.replace(/^["']|["']$/g, '')
		.replace(/\s*A\s+web\s+search\s+was\s+conducted\s+on\s+[\s\S]*$/i, '')
		.replace(/\s*\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^)]+\)/g, '')
		.replace(/\s*\[[^\]]+\]\(https?:\/\/[^\s)]*$/g, '')
		.replace(/\s*\[\d+\]/g, '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/\s+([.,;:])/g, '$1')
		.replace(/,\s*\./g, '.')
		.replace(/[,;:\s]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json({ configured: false, summary: '' } satisfies ClusterBriefResponse);
	}

	let payload: {
		id?: string;
		name?: string;
		borough?: string;
		rate?: number;
		cityRate?: number;
		vacant?: number;
		dofVacant?: number;
		total?: number;
		yoyChange?: number | null;
		history?: Array<{ year: number; rate: number; vacant?: number; total?: number }>;
		topStreets?: Array<{ name: string; rate: number; vacant: number; total: number }>;
		worstBlocks?: Array<{
			street: string;
			between: string;
			vacant: number;
			total: number;
			prevVacant?: number;
			delta?: number | null;
		}>;
		topVacantBuildings?: Array<{
			address: string;
			street: string;
			vacant: number;
			total: number;
			shareOfClusterPct: number;
		}>;
		neighbors?: Array<{ name: string; rate: number }>;
		bid?: { name: string; coveragePct: number } | null;
		subway?: {
			station: string;
			annualRiders: number;
			recoveryPct: number | null;
			yoyPct: number | null;
		} | null;
		pedestrians?: {
			latestPeriod: string;
			peakPm: number;
			yoyPct: number | null;
			topLocation: string;
		} | null;
		housingPipeline?: {
			ntaName: string;
			completed2020To2026: number;
			underConstruction: number;
			growthPct: number | null;
		} | null;
		floodRisk?: {
			highRiskPct: number;
			tier: 'high' | 'moderate';
		} | null;
		visionZero?: {
			storefrontPct: number;
			corridors: string[];
			priorityIntersections: number;
			priorSipCount: number;
			latestSipYear: number | null;
		} | null;
		live2026?: {
			reopened: number;
			closed: number;
			evicted: number;
			filings: number;
			reopenedNames?: string[];
			closedNames?: string[];
		} | null;
	};

	try {
		payload = await request.json();
	} catch {
		return json({ configured: true, summary: '', error: 'Invalid JSON' } satisfies ClusterBriefResponse);
	}

	const id = (payload.id || '').trim();
	if (!/^c-\d+$/.test(id)) {
		return json({ configured: true, summary: '', error: 'Invalid id' } satisfies ClusterBriefResponse, {
			status: 400
		});
	}

	// Enrich with server-side 2026 openings & closings so the brief ALWAYS matches the live adjusted header
	try {
		const pulse = buildLivePulsePayload();
		const p = pulse.byCluster[id];
		if (p && p.total > 0 && !payload.live2026) {
			const dofVac = payload.dofVacant ?? payload.vacant ?? 0;
			const tot = payload.total ?? 0;
			const adjVac = tot > 0 ? Math.max(0, Math.min(tot, dofVac - p.reopened + p.closed)) : dofVac;
			const pts = pulse.points.features.filter((f) => f.properties.cid === id);
			payload = {
				...payload,
				dofVacant: dofVac,
				vacant: adjVac,
				rate: tot > 0 ? Math.round((adjVac / tot) * 1000) / 10 : payload.rate,
				live2026: {
					reopened: p.reopened,
					closed: p.closed,
					evicted: pts.filter((f) => f.properties.kind === 'closed' && /eviction/i.test(f.properties.label)).length,
					filings: p.filings,
					reopenedNames: pts
						.filter((f) => f.properties.kind === 'reopened')
						.map((f) => `${f.properties.label} (${f.properties.address})`)
						.slice(0, 3),
					closedNames: pts
						.filter((f) => f.properties.kind === 'closed')
						.map((f) => `${f.properties.label} (${f.properties.address})`)
						.slice(0, 3)
				}
			};
		}
	} catch {
		// non-fatal
	}

	const cacheKey = `${id}:${payload.live2026?.reopened ?? 0}:${payload.live2026?.closed ?? 0}`;
	const hit = clusterCache.get(cacheKey);
	if (hit && !detectStaleFutureOpening(hit.summary)) {
		return json(hit);
	}

	const edgeCache = getEdgeCache();
	const edgeKey = new Request(`https://cache.nyc-storefront.internal/cluster-brief/v6/${encodeURIComponent(cacheKey)}`);
	if (edgeCache) {
		try {
			const edgeHit = await edgeCache.match(edgeKey);
			if (edgeHit) {
				const cached = (await edgeHit.json()) as ClusterBriefResponse;
				if (!detectStaleFutureOpening(cached.summary)) {
					clusterCache.set(cacheKey, cached);
					return json(cached);
				}
			}
		} catch {
			// continue
		}
	}

	if (isBotRequest(request)) {
		return json({ configured: true, summary: '' } satisfies ClusterBriefResponse);
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('cluster-brief', clientIp, 30, 1000 * 60 * 10)) {
		return json(
			{ configured: true, summary: '', error: 'Rate limit reached' } satisfies ClusterBriefResponse,
			{ status: 429 }
		);
	}

	// Use live web grounding (:online) when a cluster has a sharp move OR heavy concentration in 1-2 anchor buildings
	// so we can actually name the landmark/redevelopment/closings driving the numbers!
	const topBldgShare = payload.topVacantBuildings?.[0]?.shareOfClusterPct ?? 0;
	const bigSwing = Math.abs(payload.yoyChange ?? 0) >= 3.0 || (payload.rate ?? 0) >= 18;
	const useOnline = topBldgShare >= 22 || bigSwing;

	const temporal = getTemporalContext();

	const system = `You are a neutral NYC retail & urban data analyst writing a concise, strictly factual 2-sentence "Spatial Takeaway" (max 56 words total) for a neighborhood storefront cluster.
CRITICAL: Explain *why* the vacancy rate looks the way it does — don't just restate numbers! Keep the tone plain and matter-of-fact (never use flowery or hype adjectives like "vibrant", "bustling", "charming", "boasts", "standing proudly", or "towering"). Never speculate on landlord motives, financial distress, or wrongdoing; state only verifiable public-record facts.
- Check "topVacantBuildings" first: if 1 or 2 buildings account for a large share of all empty storefronts (e.g. a major warehouse/redevelopment like Terminal Warehouse at 261 11th Ave or Starrett-Lehigh at 601 W 26th St, or a single large corner lot), NAME that building/address and explain whether the spike comes from newly built unleased bays, a known redevelopment/closing, or broad street-level vacancies.
- Contrast busy vs. empty streets inside the cluster when relevant, note net 2026 openings vs. closings/evictions if "live2026" shows real movement (always match the current "rate" and "vacant" count in the payload, not an outdated baseline), and cite subway foot-traffic recovery, NYC DOT sidewalk pedestrian counts, new apartment construction pipeline (NYC Planning Housing DB), flood exposure, BID context, or NYC DOT 2029 Vision Zero Priority Corridor status when it helps explain why the corridor is outperforming, lagging, or changing.
- Never describe any past year, month, or season before ${temporal.todayLabel} in future tense. Never invent closings or facts; if using web search, only cite verified NYC retail/building facts. Plain text only — no bullets, no markdown links, no bolding.`;

	try {
		const data = await dedupeInFlight(`cluster-brief:${id}`, async (): Promise<ClusterBriefResponse> => {
			let result: ClusterBriefResponse;
			try {
				const ai = await callOpenRouter({
					apiKey,
					model: useOnline ? getDefaultModel(platform, true) : getFastModel(platform),
					system,
					user: JSON.stringify(payload),
					temperature: 0.2,
					maxTokens: 210,
					timeoutMs: useOnline ? 18000 : 12000,
					signal: request.signal
				});
				result = {
					configured: true,
					summary: cleanProse(ai.text),
					citations: ai.citations.slice(0, 3)
				};
			} catch {
				const ai = await callOpenRouter({
					apiKey,
					model: getFastModel(platform),
					system,
					user: JSON.stringify(payload),
					temperature: 0.2,
					maxTokens: 180,
					timeoutMs: 11000,
					signal: request.signal
				});
				result = {
					configured: true,
					summary: cleanProse(ai.text),
					citations: []
				};
			}

			if (result.summary) {
				clusterCache.set(cacheKey, result);
				if (edgeCache) {
					const edgeRes = new Response(JSON.stringify(result), {
						headers: {
							'Content-Type': 'application/json',
							'Cache-Control': `public, max-age=${EDGE_TTL_SEC}`
						}
					});
					const waitUntil = (
						platform as unknown as { ctx?: { waitUntil?: (p: Promise<unknown>) => void } }
					)?.ctx?.waitUntil;
					const putPromise = edgeCache.put(edgeKey, edgeRes).catch(() => {});
					if (waitUntil) waitUntil(putPromise);
					else await putPromise;
				}
			}

			return result;
		});

		return json(data);
	} catch {
		return json({
			configured: true,
			summary: '',
			error: 'Summary unavailable'
		} satisfies ClusterBriefResponse);
	}
};
