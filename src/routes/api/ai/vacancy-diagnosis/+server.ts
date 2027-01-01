import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { VacancyDiagnosisResult } from '$lib/types';
import {
	classifyVacancyDeterministic,
	isVacancyArchetype,
	VACANCY_ARCHETYPE_META,
	type VacancyDiagnosisInput
} from '$lib/vacancyDiagnosis';
import { PersistentCache } from '$lib/server/cache';
import {
	checkAiRateLimit,
	dedupeInFlight,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import {
	callOpenRouter,
	getDefaultModel,
	getFastModel,
	getOpenRouterKey
} from '$lib/server/openrouter';

const diagnosisCache = new PersistentCache<VacancyDiagnosisResult>(
	'ai-vacancy-diagnosis-v5',
	1000 * 60 * 60 * 24 * 14, // 14 days
	2000
);

const SYSTEM_PROMPT = `You are a neutral NYC commercial real-estate data reporter summarizing public-record factors associated with a vacant ground-floor storefront, using ONLY the supplied NYC property, permit, ownership, block records, and (when provided) the live web Field Note. Write in plain, strictly factual language with zero hype, zero editorializing, and zero speculation about owner motives.

CRITICAL FACTUALITY & NEUTRALITY RULES:
- NEVER speculate about landlord intent, motives, financial distress, rent-setting strategy, or wrongdoing (never use accusatory terms like "land banking", "warehousing", "neglect", "abandonment", or "holding vacant"). State only verifiable facts from official NYC records.
- If a live web Field Note is provided and reports an active buildout, signed lease, or incoming/reopened retail tenant at this property, classify as "opening_soon" and NEVER contradict the Field Note.
- City Marshal commercial eviction records do NOT name the evicted tenant — only the locked-out address or unit. Never claim a Marshal lockout evicted an active neighboring business on a corner or multi-storefront lot; cite only the locked-out space/address from the record.

Classify the public-record pattern into EXACTLY ONE category:
- "opening_soon": Active post-DOF commercial buildout, sign, liquor license, recent lease, or interior fit-out permit on record.
- "land_bank_redev": Significant unused zoning FAR (>=40% unused FAR), demolition/new-building permit, or recent assemblage sale on record.
- "physical_legal_bottleneck": Active sidewalk shed, DOB LL11 unsafe facade, NYC tax lien listing, City Marshal commercial eviction, or DOB/LPC compliance filings on record.
- "chronic_mismatch": Reported vacant 3+ consecutive DOF years with no active commercial fit-out or new-building permits on record.
- "newly_vacant": Recently reported vacant without multi-year vacancy history or active redevelopment/compliance filings.

Return STRICT JSON matching:
{
  "archetype": "opening_soon" | "land_bank_redev" | "physical_legal_bottleneck" | "chronic_mismatch" | "newly_vacant",
  "headline": "Crisp 6-12 word plain-English verdict citing the key driver (shown inline under the Field Note)",
  "explanation": "1 concise sentence citing concrete numbers/facts from the dossier.",
  "evidence": ["2 to 3 short factual chips under 48 chars each"],
  "retailGapNote": "1 short sentence on what storefront format fits this space/footprint best (or null if unclear)",
  "confidence": "high" | "medium" | "low"
}`;

function parseJsonLoose(raw: string): Record<string, unknown> | null {
	const trimmed = raw.trim();
	const stripped = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	try {
		return JSON.parse(stripped) as Record<string, unknown>;
	} catch {
		const m = stripped.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			return JSON.parse(m[0]) as Record<string, unknown>;
		} catch {
			return null;
		}
	}
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	let body: VacancyDiagnosisInput;
	try {
		body = (await request.json()) as VacancyDiagnosisInput;
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = String(body?.bbl || '').replace(/\D/g, '').slice(0, 10);
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json({ error: 'Invalid bbl' }, { status: 400 });
	}

	const normalized: VacancyDiagnosisInput = {
		...body,
		bbl,
		recentPermits: Array.isArray(body.recentPermits) ? body.recentPermits.slice(0, 6) : [],
		formerTenants: Array.isArray(body.formerTenants) ? body.formerTenants.slice(0, 5) : []
	};

	const baseline = classifyVacancyDeterministic(normalized);

	// Cache key includes key mutable signals so new openings/closings or landlord X-Ray refresh it cleanly
	const cacheKey = [
		bbl,
		normalized.vacantUnits,
		normalized.consecutiveVacantYears,
		normalized.openingSignal?.kind || '-',
		normalized.closingSignal?.kind || '-',
		normalized.activeSidewalkShed ? 'shed' : '-',
		normalized.landlordPortfolio?.vacantStorefronts ?? '-',
		normalized.listing?.status || '-',
		(normalized.fieldNoteVerdict || '-').slice(0, 24)
	].join(':');

	const hit = diagnosisCache.get(cacheKey);
	if (hit) return json(hit);

	const apiKey = getOpenRouterKey(platform);
	if (!apiKey || isBotRequest(request)) {
		return json(baseline);
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('vacancy-diagnosis', ip, 40, 1000 * 60 * 10)) {
		return json(baseline);
	}

	try {
		const result = await dedupeInFlight(`vacancy-diagnosis:${cacheKey}`, async () => {
			const factLines: string[] = [
				`Building: ${normalized.address} (${normalized.borough}), on ${normalized.streetName}${normalized.between ? ` (${normalized.between})` : ''} in ${normalized.clusterName}.`,
				`Vacancy: ${normalized.vacantUnits}/${normalized.totalUnits} storefronts empty; ${normalized.consecutiveVacantYears} consecutive DOF vacant years.`,
				`Block vacancy rate: ${Math.round((normalized.blockRate || 0) * 100)}% vs cluster ${Math.round((normalized.clusterRate || 0) * 100)}%.`
			];

			if (normalized.retailAreaSqft) {
				factLines.push(`Ground-floor retail area: ${normalized.retailAreaSqft.toLocaleString()} sq ft.`);
			}
			if (normalized.floors || normalized.yearBuilt) {
				factLines.push(
					`Structure: ${normalized.floors ? `${normalized.floors} floors` : ''}${normalized.yearBuilt ? `, built ${normalized.yearBuilt}` : ''}, class ${normalized.bldgClass || 'n/a'}, zoning ${normalized.zoning || 'n/a'}.`
				);
			}
			if (normalized.builtFar != null && normalized.maxAllowedFar != null && normalized.unusedFarRatio != null) {
				factLines.push(
					`Air rights: built FAR ${normalized.builtFar.toFixed(1)} of ${normalized.maxAllowedFar.toFixed(1)} max (${Math.round(normalized.unusedFarRatio * 100)}% unused).`
				);
			}
			if (normalized.historicDistrict || normalized.landmarkName) {
				factLines.push(`Historic/Landmark: ${normalized.historicDistrict || normalized.landmarkName}.`);
			}
			if (normalized.activeSidewalkShed) {
				factLines.push(
					`Active sidewalk shed: yes${normalized.activeSidewalkShed.issuedDate ? ` (issued ${normalized.activeSidewalkShed.issuedDate})` : ''}${normalized.activeSidewalkShed.daysActive ? `, active ${normalized.activeSidewalkShed.daysActive} days` : ''}.`
				);
			}
			if (normalized.facadeUnsafe) factLines.push('DOB Facade Safety (FISP): UNSAFE flag.');
			if (normalized.taxLien) factLines.push('NYC Tax Lien Sale list: YES.');
			if ((normalized.stopWorkOrders ?? 0) > 0) factLines.push(`Active DOB Stop Work Orders: ${normalized.stopWorkOrders}.`);
			if ((normalized.cannabisEnforcementCount ?? 0) > 0) factLines.push(`NYC Sheriff / cannabis enforcement records: ${normalized.cannabisEnforcementCount}.`);
			if (normalized.recentLpcPermit) {
				factLines.push(`Recent NYC Landmarks (LPC) permit: ${normalized.recentLpcPermit.docket} (${normalized.recentLpcPermit.date}) — ${normalized.recentLpcPermit.workTypes}.`);
			}
			if (normalized.coIssuedYear) factLines.push(`Latest DOB Certificate of Occupancy issued: ${normalized.coIssuedYear}.`);
			if (normalized.evictionCount > 0) factLines.push(`Commercial marshal evictions: ${normalized.evictionCount}.`);
			if (normalized.oathCount > 0) factLines.push(`OATH commercial/DOB violations: ${normalized.oathCount}.`);
			if (normalized.lastSale) {
				factLines.push(
					`Last ACRIS sale: $${normalized.lastSale.amount.toLocaleString()} on ${normalized.lastSale.date}.`
				);
			}
			if (normalized.openingSignal) {
				factLines.push(
					`Post-DOF opening/permit signal: [${normalized.openingSignal.kind}] ${normalized.openingSignal.label}${normalized.openingSignal.detail ? ` — ${normalized.openingSignal.detail}` : ''}.`
				);
			}
			if (normalized.closingSignal) {
				factLines.push(
					`Post-DOF closing/eviction signal: [${normalized.closingSignal.kind}] ${normalized.closingSignal.label}${normalized.closingSignal.detail ? ` — ${normalized.closingSignal.detail}` : ''}.`
				);
			}
			if (normalized.listing && normalized.listing.status !== 'unknown') {
				factLines.push(
					`Commercial listing: ${normalized.listing.status}${normalized.listing.askingRent ? ` (${normalized.listing.askingRent})` : ''}${normalized.listing.broker ? ` via ${normalized.listing.broker}` : ''}.`
				);
			}
			if (normalized.recentPermits.length > 0) {
				factLines.push(
					`Recent DOB permits: ${normalized.recentPermits
						.slice(0, 4)
						.map((p) => `${p.date.slice(0, 7)} ${p.jobType || p.workType}: ${(p.description || '').slice(0, 80)}`)
						.join(' | ')}`
				);
			}
			if (normalized.landlordPortfolio) {
				factLines.push(
					`Landlord portfolio (${normalized.landlordPortfolio.entityName}): ${normalized.landlordPortfolio.totalBuildings} NYC buildings, ${normalized.landlordPortfolio.vacantStorefronts}/${normalized.landlordPortfolio.totalStorefronts} storefronts empty${normalized.landlordPortfolio.financingPosture ? `; ${normalized.landlordPortfolio.financingPosture}` : ''}.`
				);
			}
			if (normalized.formerTenants.length > 0) {
				factLines.push(`Former tenants on file: ${normalized.formerTenants.join(', ')}.`);
			}
			if (normalized.subwayRecoveryPct != null) {
				factLines.push(`Nearby subway ridership recovery: ${normalized.subwayRecoveryPct}% of 2019.`);
			}
			if (normalized.fieldNoteVerdict || normalized.fieldNoteSummary) {
				factLines.push(
					`Live web Field Note already shown above (${normalized.fieldNoteVerdict || 'no tag'}): ${(normalized.fieldNoteSummary || '').slice(0, 260)}`
				);
			}
			factLines.push(`Deterministic pre-classification anchor: ${baseline.archetype} (${baseline.headline}).`);

			const res = await callOpenRouter({
				apiKey,
				model: getFastModel(platform),
				fallbackModels: [getDefaultModel(platform)],
				system: SYSTEM_PROMPT,
				user: factLines.join('\n'),
				temperature: 0.15,
				maxTokens: 320,
				jsonMode: true,
				timeoutMs: 9000
			});

			const parsed = parseJsonLoose(res.text);
			if (!parsed) return baseline;

			const archetype = isVacancyArchetype(parsed.archetype)
				? parsed.archetype
				: baseline.archetype;
			const headline =
				typeof parsed.headline === 'string' && parsed.headline.trim().length >= 8
					? parsed.headline.trim().slice(0, 120)
					: baseline.headline;
			const explanation =
				typeof parsed.explanation === 'string' && parsed.explanation.trim().length >= 20
					? parsed.explanation.trim().slice(0, 420)
					: baseline.explanation;
			const evidence = Array.isArray(parsed.evidence)
				? parsed.evidence
						.map((e) => (typeof e === 'string' ? e.trim().slice(0, 75) : ''))
						.filter(Boolean)
						.slice(0, 3)
				: baseline.evidence;
			const retailGapNote =
				typeof parsed.retailGapNote === 'string' &&
				parsed.retailGapNote.trim().length >= 12 &&
				!/^null$/i.test(parsed.retailGapNote.trim())
					? parsed.retailGapNote.trim().slice(0, 220)
					: baseline.retailGapNote;
			const confidence: 'high' | 'medium' | 'low' =
				parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
					? parsed.confidence
					: baseline.confidence;

			const finalRes: VacancyDiagnosisResult = {
				configured: true,
				bbl,
				archetype,
				archetypeLabel: VACANCY_ARCHETYPE_META[archetype].label,
				headline,
				explanation,
				evidence: evidence.length > 0 ? evidence : baseline.evidence,
				retailGapNote,
				confidence
			};
			diagnosisCache.set(cacheKey, finalRes);
			return finalRes;
		});

		return json(result);
	} catch {
		return json(baseline);
	}
};
