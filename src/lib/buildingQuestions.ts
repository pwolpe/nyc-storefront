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

const HOSPITALITY_RE =
	/\b(restaurant|bar|cafe|coffee|bakery|deli|pizza|bistro|brasserie|grill|kitchen|pub|tavern|lounge|sushi|omakase|steakhouse|trattoria|osteria|dining|food|wine|cocktail|taqueria|ramen|noodle|seafood|hamburger|american|french|italian|japanese|korean|mexican|chinese|thai|indian|greek|spanish|mediterranean)\b/i;

function shortLabelName(name: string, max = 22): string {
	const clean = name.trim();
	return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Generates up to 3 high-signal, context-specific 1-tap AI questions tailored to BOTH:
 * 1. The active lens (focused tenant like "Pastis", focused side-street doorway like "262 W 15th St",
 *    or Whole building), AND
 * 2. What is actually unusual in this building's NYC records (active LPC permits, Historic District
 *    constraints, scaffolding, big debt, landlord portfolio, unused air rights, eviction/re-leasing,
 *    chronic vacancy, or co-op finances).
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
	focusedTenantName?: string | null;
	focusedTenantCategory?: string | null;
	focusedTenantHasGrade?: boolean;
	focusedSpaceAddress?: string | null;
	isFocusedSpaceEvicted?: boolean;
	isFocusedSpaceReopened?: boolean;
	reopenedBusinessName?: string | null;
	activeTenantNames?: string[];
	formerTenantNames?: string[];
}): SuggestedBuildingQuestion[] {
	const {
		dossier,
		xray,
		residential,
		acrisItems = [],
		latestMortgage,
		lastSale,
		focusedTenantName,
		focusedTenantCategory,
		focusedTenantHasGrade = false,
		focusedSpaceAddress,
		isFocusedSpaceEvicted = false,
		isFocusedSpaceReopened = false,
		reopenedBusinessName,
		activeTenantNames = [],
		formerTenantNames = []
	} = opts;
	const out: SuggestedBuildingQuestion[] = [];
	const push = (q: SuggestedBuildingQuestion) => {
		if (out.length < 3 && !out.some((x) => x.id === q.id)) out.push(q);
	};

	const latest = dossier.dofHistory[0];
	const isVacant = Boolean(latest && latest.vacant > 0);
	const isLandmarked = Boolean(dossier.historicDistrict || dossier.landmarkName);
	const latestLpcPermit = residential?.lpcPermits?.[0] ?? null;
	const lpcYear = latestLpcPermit?.date?.slice(0, 4) || '';

	// ── LENS A: Focused on a specific storefront / business (e.g. Pastis, AP House New York, Somssi) ──
	if (focusedTenantName && focusedTenantName.trim()) {
		const biz = focusedTenantName.trim();
		const shortBiz = shortLabelName(biz, 22);
		const addr = focusedSpaceAddress || dossier.address;
		const isHospitality =
			focusedTenantHasGrade ||
			HOSPITALITY_RE.test(focusedTenantCategory || '') ||
			HOSPITALITY_RE.test(biz);

		if (isHospitality) {
			push({
				id: 'tenant-lineage',
				label: `What’s ${shortBiz}’s history at ${shortLabelName(addr, 18)}?`,
				question: `Tell me about ${biz} at ${addr}: when it opened, who occupied this specific space before it, and its current status.`
			});
			push({
				id: 'tenant-inspections',
				label: `Inspections & liquor license for ${shortBiz}?`,
				question: `Summarize ${biz}’s NYC DOHMH sanitary inspection history, letter grade, liquor license (SLA), and any outdoor dining or recent permits at ${addr}.`
			});
		} else {
			push({
				id: 'tenant-overview',
				label: `When did ${shortBiz} open here?`,
				question: `Tell me about ${biz} at ${addr}: when it opened, what occupied this space before it, and any notable recent permits or signage filings.`
			});
			if (latestLpcPermit) {
				push({
					id: 'lpc-permit',
					label: `What’s the ${lpcYear || 'recent'} Landmarks permit for?`,
					question: `What work is covered by the ${lpcYear ? `${lpcYear} ` : ''}NYC Landmarks Preservation Commission (LPC) permit at ${addr} (${dossier.address}), and how does it relate to ${biz}?`
				});
			} else if (dossier.permits.length > 0) {
				push({
					id: 'tenant-permits',
					label: `What buildout permits were filed here?`,
					question: `Summarize the recent DOB alteration, signage, or buildout permits filed for ${addr} (${dossier.address}).`
				});
			}
		}

		if (
			(latestMortgage && latestMortgage.amount >= 5_000_000) ||
			(lastSale && lastSale.amount >= 5_000_000) ||
			acrisItems.length >= 2
		) {
			push({
				id: 'tenant-landlord',
				label: `Who owns ${shortBiz}’s building & debt?`,
				question: `Who owns ${dossier.address} (where ${biz} operates), what mortgages or commercial leases are recorded in ACRIS, and what else do they own?`
			});
		} else if (xray && xray.totalBuildings >= 2) {
			push({
				id: 'landlord',
				label: `What else does this landlord own?`,
				question: `Who controls ${xray.entityName} (owner of ${dossier.address}), what else do they own in NYC, and what is their vacancy track record?`
			});
		} else {
			push({
				id: 'tenant-building',
				label: `Who owns ${shortLabelName(dossier.address, 20)}?`,
				question: `Who owns ${dossier.address}, when was the building built, and what stands out in its permits, tickets, or commercial lease history?`
			});
		}

		return out.slice(0, 3);
	}

	// ── LENS B: Focused on a side/corner doorway without a named tenant lens (e.g. 262 W 15th St) ──
	if (focusedSpaceAddress && focusedSpaceAddress.trim()) {
		const spaceAddr = focusedSpaceAddress.trim();
		const shortSpace = shortLabelName(spaceAddr, 20);
		if (isFocusedSpaceEvicted && isFocusedSpaceReopened) {
			push({
				id: 'space-eviction',
				label: `What happened with the ${shortSpace} eviction?`,
				question: `Explain the City Marshal commercial eviction at ${spaceAddr} (${dossier.address}), when it happened, and how it compares to neighboring storefronts on this lot.`
			});
			const newBiz = reopenedBusinessName?.trim();
			push({
				id: 'space-reopened',
				label: newBiz
					? `Tell me about ${shortLabelName(newBiz, 20)} now open here`
					: `What’s open at ${shortSpace} now?`,
				question: newBiz
					? `What do live records and the web show about ${newBiz} operating at ${spaceAddr} now after the prior eviction?`
					: `What business is currently open at ${spaceAddr}, and what records confirm it re-leased after the lockout?`
			});
		} else if (isFocusedSpaceEvicted) {
			push({
				id: 'space-eviction',
				label: `What happened with the ${shortSpace} eviction?`,
				question: `Explain the City Marshal commercial eviction recorded at ${spaceAddr} (${dossier.address}), what occupied this doorway before, and whether other storefronts on this corner lot remain active.`
			});
			push({
				id: 'space-for-lease',
				label: `Is ${shortSpace} listed for lease or in buildout?`,
				question: `Is ${spaceAddr} currently listed for lease (with asking rent), under DOB buildout, or showing signs of a new tenant?`
			});
		} else {
			push({
				id: 'space-history',
				label: `Who has occupied ${shortSpace} over time?`,
				question: `Who currently occupies ${spaceAddr} (inside ${dossier.address}), who was there previously, and are there any permits or listings?`
			});
			push({
				id: 'space-permits',
				label: `Any recent permits or filings for ${shortSpace}?`,
				question: `What DOB permits, LPC filings, OATH tickets, or commercial leases relate to ${spaceAddr} / ${dossier.address}?`
			});
		}

		if (xray && xray.totalBuildings >= 2) {
			push({
				id: 'landlord',
				label: 'What else does this landlord own?',
				question: `Who controls ${xray.entityName}, what else do they own in NYC, and how does their storefront vacancy look across their portfolio?`
			});
		} else {
			push({
				id: 'debt',
				label: 'Who owns this corner building & debt?',
				question: `Summarize the ownership, ACRIS deeds, mortgages, and commercial lease history for ${dossier.address}.`
			});
		}
		return out.slice(0, 3);
	}

	// ── LENS C: Whole building view ─────────────────────────────────────────────────────────────────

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

	// 3. Recent Landmarks (LPC) permit on a historic-district / landmarked building
	if (latestLpcPermit) {
		push({
			id: 'lpc-permit',
			label: `What’s the ${lpcYear || 'recent'} Landmarks permit for?`,
			question: `What work is covered by the ${lpcYear ? `${lpcYear} ` : ''}NYC Landmarks Preservation Commission (LPC) permit(s) at ${dossier.address}, and what DOB alterations are active?`
		});
	}

	// 3b. NYC Sheriff unlicensed cannabis raid on record
	const cannabisEnf = dossier.cannabisEnforcement ?? residential?.cannabisEnforcement ?? null;
	if (cannabisEnf && cannabisEnf.count > 0 && cannabisEnf.isCannabis !== false) {
		push({
			id: 'cannabis-raid',
			label: 'Tell me about the unlicensed cannabis raid',
			question: `Summarize the NYC Sheriff / OATH unlicensed cannabis enforcement at ${dossier.address}${cannabisEnf.respondent ? ` (${cannabisEnf.respondent})` : ''}, when it occurred, and what has happened to the storefront since.`
		});
	}

	// 4. Unused air rights / redevelopment play (historic-district aware!)
	if (
		!isLandmarked &&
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

	// 5. Major ACRIS mortgage / sale / financing story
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

	// 6. Co-op financial health, managing agent & underlying mortgage
	if (residential?.ownershipKind === 'coop' && residential.coopIntel) {
		push({
			id: 'coop-health',
			label: 'How are the co-op’s finances & debt?',
			question: 'Summarize this co-op’s underlying mortgage per apartment, managing agent, commercial retail offset, shareholder sales, and any sponsor or land-lease flags.'
		});
	}

	// 7. Building health / safety / compliance flags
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

	// 8. Vacant storefront history OR specific named active tenants
	if (isVacant) {
		push({
			id: 'history',
			label: 'Who was here before & what’s next?',
			question: 'Who previously occupied the ground floor here, why has it been empty, and are there any signs of a new lease or buildout?'
		});
	} else if (activeTenantNames.length >= 2) {
		const t1 = shortLabelName(activeTenantNames[0], 20);
		const t2 = shortLabelName(activeTenantNames[1], 20);
		push({
			id: 'tenants',
			label: `History of ${t1} & ${t2} here?`,
			question: `Tell me about the ground-floor tenants ${activeTenantNames.slice(0, 3).join(', ')} at ${dossier.address}: when they opened, who preceded them, and their inspection or license standing.`
		});
	} else if (activeTenantNames.length === 1) {
		const t1 = shortLabelName(activeTenantNames[0], 20);
		push({
			id: 'tenants',
			label: `What’s ${t1}’s history here?`,
			question: `Tell me about ${activeTenantNames[0]} at ${dossier.address}: how long it has operated here, who preceded it${formerTenantNames.length > 0 ? ` (e.g. ${formerTenantNames[0]})` : ''}, and any notable filings.`
		});
	} else if (dossier.tenants.length > 0) {
		push({
			id: 'tenants',
			label: 'Tell me about the ground-floor tenants',
			question: 'What businesses operate on the ground floor here, how long have they been here, and what is the building’s track record?'
		});
	}

	// 9. Landmarked unused air rights (framed accurately for historic districts!)
	if (
		isLandmarked &&
		dossier.unusedFarRatio != null &&
		dossier.unusedFarRatio >= 0.4 &&
		dossier.builtFar != null &&
		dossier.maxAllowedFar != null
	) {
		const pctUnused = Math.round(dossier.unusedFarRatio * 100);
		push({
			id: 'historic-air-rights',
			label: `Can they use the ${pctUnused}% unused air rights?`,
			question: `This building has ~${pctUnused}% unused air rights (${dossier.builtFar.toFixed(1)} of ${dossier.maxAllowedFar.toFixed(1)} FAR) inside ${dossier.historicDistrict || dossier.landmarkName} — how do Landmarks rules constrain additions or transfers here?`
		});
	}

	// 10. Residential / condo value & sales fallback
	if (residential && residential.stats.salesCount >= 2) {
		push({
			id: 'sales',
			label: 'How do unit prices & taxes look?',
			question: 'Summarize condo/co-op sales prices, price per square foot, taxes, and any sponsor concentration in this building.'
		});
	}

	// 11. Universal fallback so we always offer 3 crisp questions
	push({
		id: 'permits',
		label: 'What permits, tickets & 311 stand out?',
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
