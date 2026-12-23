import type { BuildingLivePlace, TenantResolutionResult } from '$lib/types';
import {
	buildTenantResolutionPlan,
	parseDecisionResolutionAnswers,
	type TenantResolutionInputTenant
} from '$lib/tenantResolutionPlan';
import { callOpenRouterDecision, getDecisionModel } from './openrouter';

export { buildTenantResolutionPlan, parseDecisionResolutionAnswers };
export type { TenantResolutionInputTenant };

/**
 * Runs one fast, batched Decision 2 prefill pass (~150-300ms, $0 output tokens) to resolve
 * messy NYC entity aliases, ambiguous 0-review Google Places storefronts, and cross-borough
 * relocation links. Skips the network call completely (returns `null`) when nothing is ambiguous
 * or when `apiKey` is absent.
 */
export async function resolveBuildingEntitiesWithDecision(opts: {
	apiKey: string;
	platform?: App.Platform;
	address?: string | null;
	borough?: string | null;
	floors?: number | null;
	landUseLabel?: string | null;
	frontages?: string[];
	tenants: TenantResolutionInputTenant[];
	livePlaces: BuildingLivePlace[];
	timeoutMs?: number;
}): Promise<TenantResolutionResult | null> {
	const apiKey = (opts.apiKey || '').trim();
	if (!apiKey) return null;

	const plan = buildTenantResolutionPlan({
		address: opts.address,
		borough: opts.borough,
		floors: opts.floors,
		landUseLabel: opts.landUseLabel,
		frontages: opts.frontages,
		tenants: opts.tenants,
		livePlaces: opts.livePlaces
	});
	if (!plan) return null;

	try {
		const dec = await callOpenRouterDecision({
			apiKey,
			model: getDecisionModel(opts.platform),
			state: plan.state,
			questions: plan.questions,
			timeoutMs: opts.timeoutMs ?? 4500
		});
		return parseDecisionResolutionAnswers(plan, dec.answers, dec.model);
	} catch (e) {
		console.warn('Tenant entity Decision 2 resolver failed, falling back to deterministic rules:', e);
		return null;
	}
}
