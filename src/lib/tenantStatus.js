/**
 * Canonical NYC storefront tenant lifecycle classification & multi-tenant helpers.
 *
 * Why this exists:
 * NYC DOHMH Restaurant Inspections (43nn-pn8j) ONLY lists currently permitted, active
 * food establishments (closed venues are purged). Newly permitted establishments that
 * have not yet received their first sanitary cycle inspection carry a placeholder
 * `inspection_date` of `1900-01-01T00:00:00.000`.
 *
 * Stripping `1900-*` to `null` and falling back to `status = 'recent'` previously
 * downgraded 1,100+ newly opened NYC restaurants (e.g. Somssi, Son Del North, Noglu)
 * out of Active Businesses and into "Former Tenants", hiding them from the hero strip,
 * tenant era chips, Google Places candidate lookup, and AI Field Note.
 *
 * Every script, API route, and UI view should import these helpers so active,
 * awaiting-inspection, recent, and former tenants stay 100% consistent.
 */

/**
 * Fold a business name for accent- and punctuation-insensitive deduplication/matching.
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function foldTenantName(name) {
	return String(name || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

/**
 * Returns true if two business names refer to the same establishment.
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @returns {boolean}
 */
export function tenantNamesMatch(a, b) {
	const ka = foldTenantName(a);
	const kb = foldTenantName(b);
	if (!ka || !kb) return false;
	if (ka === kb) return true;
	return ka.length >= 4 && kb.length >= 4 && (ka.includes(kb) || kb.includes(ka));
}

/**
 * Returns true if a raw Socrata/DOHMH date is the 1900-01-01 uninspected placeholder.
 * @param {string | null | undefined} raw
 * @returns {boolean}
 */
export function isDohmhPlaceholderDate(raw) {
	return String(raw || '').trim().startsWith('1900');
}

/**
 * Parse a real YYYY-MM-DD date from DOHMH, returning null for blanks and 1900-* placeholders.
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function parseRealDohmhDate(raw) {
	const s = String(raw || '').trim().slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith('1900')) return null;
	return s;
}

/**
 * Classify a NYC DOHMH (43nn-pn8j) establishment row.
 *
 * Rules:
 * - Placeholder `1900-01-01` (or blank inspection date on a live DOHMH permit):
 *   `status: 'active'`, `awaitingInspection: true` (newly permitted / awaiting first grade).
 * - Real inspection date within the last ~2 calendar years (e.g. >= 2024 in 2026):
 *   `status: 'active'`, `awaitingInspection: false`.
 * - Older real inspection date on an active DOHMH permit:
 *   `status: 'recent'`, `awaitingInspection: false` (still NOT `'former'`).
 *
 * @param {{
 *   firstDateRaw?: string | null;
 *   lastDateRaw?: string | null;
 *   gradeDateRaw?: string | null;
 *   nowYear?: number;
 * }} input
 */
export function classifyDohmhTenant(input) {
	const nowYear = input.nowYear || new Date().getFullYear();
	const activeFloorYear = Math.max(2024, nowYear - 2);

	const firstDate = parseRealDohmhDate(input.firstDateRaw);
	const lastDate = parseRealDohmhDate(input.lastDateRaw);
	const gradeDate = parseRealDohmhDate(input.gradeDateRaw);

	const awaitingInspection =
		!lastDate &&
		(isDohmhPlaceholderDate(input.lastDateRaw) ||
			isDohmhPlaceholderDate(input.firstDateRaw) ||
			!String(input.lastDateRaw || '').trim());

	if (awaitingInspection) {
		return {
			status: /** @type {'active'} */ ('active'),
			firstDate: null,
			lastDate: null,
			gradeDate: null,
			awaitingInspection: true
		};
	}

	const lastYear = lastDate ? parseInt(lastDate.slice(0, 4), 10) : 0;
	const status = /** @type {'active' | 'recent'} */ (lastYear >= activeFloorYear ? 'active' : 'recent');

	return {
		status,
		firstDate,
		lastDate,
		gradeDate,
		awaitingInspection: false
	};
}

/**
 * Compact single-character status code for static/data/nyc-tenants-index.json DOHMH rows.
 * Both recently inspected AND newly registered (`1900-01-01`) DOHMH establishments get `'a'`.
 *
 * @param {string | null | undefined} lastDateRaw
 * @param {number} [nowYear]
 * @returns {'a' | 'r'}
 */
export function compactDohmhStatusCode(lastDateRaw, nowYear) {
	const { status } = classifyDohmhTenant({ lastDateRaw, nowYear });
	return status === 'active' ? 'a' : 'r';
}

/**
 * Detect whether an already-built DOHMH tenant record represents an active restaurant
 * awaiting its first sanitary inspection (works for both explicit `awaitingInspection: true`
 * and legacy/cached rows with `source === 'DOHMH' && !lastDate && !firstDate`).
 *
 * @param {{ source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }} t
 * @returns {boolean}
 */
export function isAwaitingInspectionDohmh(t) {
	if (!t || t.source !== 'DOHMH') return false;
	if (t.awaitingInspection) return true;
	return !t.lastDate && !t.firstDate;
}

/**
 * Normalize a tenant's effective lifecycle status (self-heals any stale cached DOHMH
 * uninspected row whose stored status was `'recent'`).
 *
 * @param {{ source?: string; status?: 'active' | 'recent' | 'former'; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }} t
 * @returns {'active' | 'recent' | 'former'}
 */
export function effectiveTenantStatus(t) {
	if (isAwaitingInspectionDohmh(t)) return 'active';
	return t?.status || 'former';
}

const GENERIC_PLACE_CANDIDATE_RE =
	/^(?:new\s+|ground-floor\s+|commercial\s+|retail\s+|restaurant\b|storefront\b|renovation\b)/i;

/**
 * Returns true if a business name is a concrete named business worth querying in Google Places.
 * @param {string | null | undefined} label
 * @returns {boolean}
 */
export function isNamedBusinessCandidate(label) {
	const clean = String(label || '').trim();
	if (clean.length < 3) return false;
	return !GENERIC_PLACE_CANDIDATE_RE.test(clean);
}

/**
 * Select prioritized business names to query via Google Places Text Search for a building.
 * Ensures newly opened / awaiting-inspection DOHMH restaurants (like Somssi) and searched
 * tenants are never dropped behind a single anchor tenant on multi-storefront lots.
 *
 * @param {{
 *   tenants?: Array<{ name: string; source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }>;
 *   openingLabel?: string | null;
 *   focusedTenant?: string | null;
 *   maxCandidates?: number;
 * }} opts
 * @returns {string[]}
 */
export function selectPlacesCandidateNames(opts) {
	const maxCandidates = opts.maxCandidates ?? 4;
	const out = [];
	const seen = [];

	const push = (raw) => {
		if (out.length >= maxCandidates) return;
		const clean = String(raw || '').trim();
		if (!isNamedBusinessCandidate(clean)) return;
		if (seen.some((s) => tenantNamesMatch(s, clean))) return;
		seen.push(clean);
		out.push(clean);
	};

	if (opts.focusedTenant) push(opts.focusedTenant);
	if (opts.openingLabel) push(opts.openingLabel);

	const tenants = opts.tenants || [];

	// 1. Newly registered / awaiting-inspection DOHMH restaurants first (most likely to be missed by generic Nearby Search or misclassified)
	for (const t of tenants) {
		if (isAwaitingInspectionDohmh(t)) push(t.name);
	}

	// 2. Active DOHMH / Dining Out / NYS Ag / OCM hospitality & retail tenants
	const activePriority = (t) => {
		if (t.source === 'DOHMH') return 0;
		if (t.source === 'DINING_OUT' || t.source === 'OCM') return 1;
		if (t.source === 'NYS_AG') return 2;
		if (t.source === 'DCWP') return 3;
		return 4;
	};
	const activeTenants = tenants
		.filter((t) => effectiveTenantStatus(t) === 'active' && !isAwaitingInspectionDohmh(t))
		.sort((a, b) => activePriority(a) - activePriority(b));

	for (const t of activeTenants) {
		push(t.name);
	}

	return out;
}

/**
 * Partition & enrich a building's tenants for UI display:
 * - `active`: active city-registered businesses (including awaiting-inspection DOHMH!)
 *   plus verified `OPERATIONAL` ground-floor Google Places not already in city records
 *   (guarded against false-positive upstairs businesses on multi-year DOF-vacant lots).
 * - `recent`: recent non-active city records (e.g. recent OATH citations or older DOHMH permits)
 *   — kept strictly separate from `former` so they never receive a false "former" badge.
 * - `former`: genuinely historical/closed tenants (SLA Archive, Open Restaurants, Sidewalk Café,
 *   inactive DCWP, older OATH, web archive).
 *
 * @template {Record<string, any>} T
 * @template {Record<string, any>} P
 * @param {{
 *   tenants: T[];
 *   livePlaces?: P[];
 *   isGroundFloorPlace?: (p: P) => boolean;
 *   latestDofVacant?: number;
 *   latestDofOccupied?: number;
 *   consecutiveVacantYears?: number;
 *   reconciledReopened?: boolean;
 * }} opts
 */
export function partitionBuildingTenants(opts) {
	const tenants = opts.tenants || [];
	const livePlaces = opts.livePlaces || [];
	const checkGroundFloor =
		opts.isGroundFloorPlace || ((p) => p?.businessStatus === 'OPERATIONAL' && Boolean(p?.isGroundFloorRetail));

	const active = [];
	const recent = [];
	const former = [];

	// Normalize each tenant once
	for (const raw of tenants) {
		const awaiting = isAwaitingInspectionDohmh(raw);
		const status = effectiveTenantStatus(raw);
		const normalized = awaiting ? { ...raw, status: 'active', awaitingInspection: true } : raw;

		if (status === 'active') {
			active.push(normalized);
		} else if (status === 'recent') {
			recent.push(normalized);
		} else {
			former.push(normalized);
		}
	}

	// Guardrail: on all-vacant multi-year DOF buildings, do NOT auto-promote unverified Google Places
	// pins into active ground-floor tenants (prevents upstairs salons/gyms from masquerading as open retail).
	const isMultiYearAllVacant =
		(opts.latestDofVacant ?? 0) > 0 &&
		(opts.latestDofOccupied ?? 0) === 0 &&
		(opts.consecutiveVacantYears ?? 0) >= 2 &&
		!opts.reconciledReopened;

	if (!isMultiYearAllVacant && livePlaces.length > 0) {
		for (const p of livePlaces) {
			if (!checkGroundFloor(p)) continue;
			const name = String(p.name || '').trim();
			if (!name) continue;
			const hasRealSignal =
				(p.reviewCount ?? 0) >= 3 ||
				/\b(restaurant|cafe|coffee|bakery|bar|pub|bistro|pizza|deli|market|grocery|store|shop|boutique|pharmacy|salon|barber|gym|fitness|hotel|gallery|wine|liquor|tea|diner|grill|kitchen|sushi|ramen|taco|bakery)\b/i.test(
					p.primaryType || ''
				);
			if (!hasRealSignal) continue;

			const existingActive = active.find((t) => tenantNamesMatch(t.name, name));
			if (existingActive) {
				// Enrich existing active city tenant with live rating/reviews and doorway address if missing
				if (p.rating != null && existingActive.rating == null) {
					existingActive.rating = p.rating;
					existingActive.reviewCount = p.reviewCount ?? null;
				}
				if (p.formattedAddress) {
					const shortAddr = String(p.formattedAddress).split(',')[0].trim();
					if (shortAddr && !existingActive.address) {
						existingActive.address = shortAddr;
					}
					if (shortAddr) {
						const prevAddrs = Array.isArray(existingActive.addresses) ? existingActive.addresses : [];
						if (!prevAddrs.includes(shortAddr)) {
							existingActive.addresses = [...prevAddrs, shortAddr];
						}
					}
				}
				continue;
			}

			// If a Google Place matches a 'recent' record, promote it to active!
			const recentIdx = recent.findIndex((t) => tenantNamesMatch(t.name, name));
			if (recentIdx !== -1) {
				const promoted = recent.splice(recentIdx, 1)[0];
				const shortAddr = p.formattedAddress ? String(p.formattedAddress).split(',')[0].trim() : '';
				const mergedAddrs = [...(Array.isArray(promoted.addresses) ? promoted.addresses : [])];
				if (shortAddr && !mergedAddrs.includes(shortAddr)) mergedAddrs.push(shortAddr);
				active.push({
					...promoted,
					status: 'active',
					rating: p.rating ?? null,
					reviewCount: p.reviewCount ?? null,
					address: promoted.address || shortAddr || null,
					...(mergedAddrs.length > 0 ? { addresses: mergedAddrs } : {})
				});
				continue;
			}

			// Skip if it duplicates an already-confirmed former tenant unless it has strong live operational proof
			const shortAddr = p.formattedAddress ? String(p.formattedAddress).split(',')[0].trim() : '';
			active.push({
				name,
				category: p.primaryType || 'Ground-Floor Business',
				source: 'GOOGLE_PLACES',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				healthGrade: null,
				healthGradeDate: null,
				rating: p.rating ?? null,
				reviewCount: p.reviewCount ?? null,
				...(shortAddr ? { address: shortAddr, addresses: [shortAddr] } : {})
			});
		}
	}

	// Sort active: DOHMH graded first, then awaiting-inspection DOHMH, then other active registries, then live Google Places
	const activeRank = (t) => {
		if (t.source === 'DOHMH' && t.healthGrade) return 0;
		if (t.source === 'DOHMH' && t.awaitingInspection) return 1;
		if (t.source === 'DOHMH') return 2;
		if (t.source === 'DINING_OUT' || t.source === 'OCM' || t.source === 'NYS_AG') return 3;
		if (t.source === 'GOOGLE_PLACES') return 4;
		return 5;
	};
	active.sort(
		(a, b) =>
			activeRank(a) - activeRank(b) ||
			(b.reviewCount ?? 0) - (a.reviewCount ?? 0) ||
			String(b.lastDate || '').localeCompare(String(a.lastDate || ''))
	);

	// Sort recent & former newest-first
	const byNewest = (a, b) => {
		const da = a.lastDate || a.firstDate || '';
		const db = b.lastDate || b.firstDate || '';
		return db.localeCompare(da);
	};
	recent.sort(byNewest);
	former.sort(byNewest);

	return { active, recent, former };
}

/**
 * Determines whether the AI Field Note MUST run live `:online` web search rather than
 * short-circuiting to the fast local synthesis (or letting the Decision 2 gate skip search).
 *
 * Closes the multi-tenant blind spot where one heavily-reviewed anchor tenant (e.g. Dante)
 * previously caused the Field Note to skip web search even when a second bay had an
 * uninspected new restaurant (e.g. Somssi) or unaccounted storefronts.
 *
 * @param {{
 *   isResidentialOnly?: boolean;
 *   focusAddress?: string | null;
 *   focusedTenant?: string | null;
 *   latestDofRow?: { vacant: number; total: number } | null;
 *   hasPostDofSignal?: boolean;
 *   hasRecentPermit?: boolean;
 *   hasDroppedFiling?: boolean;
 *   livePlaces?: Array<{ name: string; businessStatus: string; isGroundFloorRetail?: boolean; reviewCount?: number | null }>;
 *   isGroundFloorPlace?: (p: any) => boolean;
 *   tenants?: Array<{ name: string; source?: string; status?: string; firstDate?: string | null; lastDate?: string | null; awaitingInspection?: boolean }>;
 * }} opts
 * @returns {{ useOnlineSearch: boolean; allowDecisionSkip: boolean; reason: string }}
 */
export function evaluateBriefWebSearchNeed(opts) {
	if (opts.isResidentialOnly) {
		return { useOnlineSearch: true, allowDecisionSkip: false, reason: 'residential' };
	}
	if (opts.focusAddress || opts.focusedTenant) {
		return { useOnlineSearch: true, allowDecisionSkip: false, reason: 'focused_space_or_tenant' };
	}

	const checkGf =
		opts.isGroundFloorPlace || ((p) => p?.businessStatus === 'OPERATIONAL' && Boolean(p?.isGroundFloorRetail));
	const opPlaces = (opts.livePlaces || []).filter((p) => checkGf(p));
	const strongOpPlaces = opPlaces.filter((p) => (p.reviewCount ?? 0) >= 5);

	const tenants = opts.tenants || [];
	const awaitingTenants = tenants.filter((t) => isAwaitingInspectionDohmh(t));
	const hasUnconfirmedNewRestaurant = awaitingTenants.some(
		(t) => !strongOpPlaces.some((p) => tenantNamesMatch(p.name, t.name))
	);
	if (hasUnconfirmedNewRestaurant) {
		return {
			useOnlineSearch: true,
			allowDecisionSkip: false,
			reason: 'awaiting_inspection_restaurant'
		};
	}

	const latest = opts.latestDofRow;
	const activeCityTenants = tenants.filter((t) => effectiveTenantStatus(t) === 'active');

	// Multi-storefront lot where live Places hasn't accounted for all active retail bays yet
	if (
		latest &&
		latest.total >= 2 &&
		strongOpPlaces.length < Math.min(latest.total, 3) &&
		(activeCityTenants.length > strongOpPlaces.length || strongOpPlaces.length < 2)
	) {
		return {
			useOnlineSearch: true,
			allowDecisionSkip: false,
			reason: 'multi_storefront_coverage_gap'
		};
	}

	const steadyConfirmedOpen = Boolean(
		latest &&
			latest.vacant === 0 &&
			!opts.hasPostDofSignal &&
			!opts.hasRecentPermit &&
			!opts.hasDroppedFiling &&
			strongOpPlaces.length > 0
	);

	if (steadyConfirmedOpen) {
		return { useOnlineSearch: false, allowDecisionSkip: false, reason: 'steady_confirmed_open' };
	}

	const allowDecisionSkip = Boolean(
		latest && latest.vacant === 0 && opPlaces.length > 0 && !opts.hasPostDofSignal
	);

	return {
		useOnlineSearch: true,
		allowDecisionSkip,
		reason: 'needs_verification'
	};
}
