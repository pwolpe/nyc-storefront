import type {
	BuildingAcrisItem,
	BuildingDossier,
	LandlordXrayResponse,
	ResidentialProfile
} from './types';

export interface SuggestedBuildingQuestion {
	id: string;
	label: string;
	question: string;
}

/**
 * Generates up to 3 high-signal, building-specific 1-tap AI questions tailored to what is
 * actually unusual in this building's NYC records (scaffolding, big debt, landlord portfolio,
 * unused air rights, chronic vacancy, condo sales, or recent turnover).
 */
export function generateBuildingQuestions(opts: {
	dossier: BuildingDossier;
	xray?: LandlordXrayResponse | null;
	residential?: ResidentialProfile | null;
	acrisItems?: BuildingAcrisItem[];
	latestMortgage?: { date: string; amount: number; label: string } | null;
	lastSale?: { date: string; amount: number } | null;
	hasOpeningSignal?: boolean;
	hasClosingSignal?: boolean;
}): SuggestedBuildingQuestion[] {
	const { dossier, xray, residential, acrisItems = [], latestMortgage, lastSale } = opts;
	const out: SuggestedBuildingQuestion[] = [];
	const push = (q: SuggestedBuildingQuestion) => {
		if (out.length < 3 && !out.some((x) => x.id === q.id)) out.push(q);
	};

	const latest = dossier.dofHistory[0];
	const isVacant = Boolean(latest && latest.vacant > 0);

	// 1. Active sidewalk shed / scaffolding
	if (dossier.activeSidewalkShed) {
		push({
			id: 'shed',
			label: 'Why is there scaffolding here?',
			question: 'Why is there an active sidewalk shed or scaffolding here, how long has it been up, and what DOB work is underway?'
		});
	}

	// 2. Large landlord portfolio with other buildings/vacancies
	if (xray && xray.totalBuildings >= 3) {
		push({
			id: 'landlord',
			label: 'What else does this landlord own?',
			question: `Who controls ${xray.entityName}, what else do they own in NYC, and how does their vacancy rate look across their portfolio?`
		});
	}

	// 3. Unused air rights / redevelopment play
	if (
		dossier.unusedFarRatio != null &&
		dossier.unusedFarRatio >= 0.4 &&
		dossier.builtFar != null &&
		dossier.maxAllowedFar != null
	) {
		push({
			id: 'air-rights',
			label: 'Is this a redevelopment play?',
			question: 'Could this property be held for redevelopment given its unused air rights (FAR), ownership, and recent permits or sales?'
		});
	}

	// 4. Major ACRIS mortgage / sale / financing story
	if (
		(latestMortgage && latestMortgage.amount >= 5_000_000) ||
		(lastSale && lastSale.amount >= 5_000_000) ||
		acrisItems.length >= 3
	) {
		push({
			id: 'debt',
			label: 'What’s the debt & ownership story?',
			question: 'Summarize the recorded deeds, mortgages, commercial leases, and financing history on this building.'
		});
	}

	// 5. Co-op financial health, managing agent & underlying mortgage
	if (residential?.ownershipKind === 'coop' && residential.coopIntel) {
		push({
			id: 'coop-health',
			label: 'How are the co-op’s finances & debt?',
			question: 'Summarize this co-op’s underlying mortgage per apartment, managing agent, commercial retail offset, shareholder sales, and any sponsor or land-lease flags.'
		});
	}

	// 6. Building health / safety / compliance flags
	if (
		residential?.taxLien ||
		residential?.facadeSafety?.status?.toLowerCase().includes('unsafe') ||
		(residential?.hpdViolations?.openClassC ?? 0) >= 3 ||
		(residential?.hpdLitigation?.open ?? 0) > 0 ||
		(residential?.dobComplaints?.stopWorkOrders ?? 0) > 0 ||
		(residential?.elevators?.outOfService ?? 0) > 0 ||
		(residential?.boilers?.defects ?? 0) > 0 ||
		(residential?.cannabisEnforcement?.count ?? 0) > 0 ||
		(residential?.marshalEvictions?.total ?? 0) >= 1
	) {
		push({
			id: 'health',
			label: 'Any red flags or compliance issues?',
			question: 'What building health, HPD litigation, DOB complaints, elevator/boiler defects, safety, eviction, or tax lien red flags exist on this property?'
		});
	}

	// 6. Vacant storefront tenant history & retail outlook
	if (isVacant) {
		push({
			id: 'history',
			label: 'Who was here before & what’s next?',
			question: 'Who previously occupied the ground floor here, why has it been empty, and are there any signs of a new lease or buildout?'
		});
	} else if (dossier.tenants.length > 0) {
		push({
			id: 'tenants',
			label: 'Tell me about the ground-floor tenants',
			question: 'What businesses operate on the ground floor here, how long have they been here, and what is the building’s track record?'
		});
	}

	// 7. Residential / condo value & sales fallback
	if (residential && residential.stats.salesCount >= 2) {
		push({
			id: 'sales',
			label: 'How do unit prices & taxes look?',
			question: 'Summarize condo/co-op sales prices, price per square foot, taxes, and any sponsor concentration in this building.'
		});
	}

	// 8. Universal fallback so we always offer 3 crisp questions
	push({
		id: 'permits',
		label: 'What permits & filings stand out?',
		question: 'What recent DOB permits, OATH tickets, or 311 complaints stand out at this address?'
	});
	push({
		id: 'summary',
		label: 'Give me the 30-second investor brief',
		question: 'Give me a concise 30-second briefing combining the ground-floor retail, ownership, financing, and building health here.'
	});

	return out.slice(0, 3);
}

/**
 * Decides whether a user's question about a building benefits from live web search
 * (e.g., asking for asking rent, recent news, reviews, rumors, or incoming tenant announcements)
 * vs. pure fast synthesis over the building's already-loaded NYC records.
 */
export function questionNeedsLiveWeb(question: string): boolean {
	return /\b(news|article|rumor|asking\s+rent|rent|broker|listing|for\s+lease|opened|opening|closing|closed|coming\s+soon|review|hours|menu|website|who\s+is\s+moving|latest|recently|2026|2027|press|reported)\b/i.test(
		question
	);
}
