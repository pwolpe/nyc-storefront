<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { rememberBlockRoute, rememberBuildingRoute, warmBlock, warmBuilding } from '$lib/clientCache';
	import { withLens, type MapLens } from '$lib/lens';
	import { blockHref, buildingHref } from '$lib/urls';
	import type {
		BlockLot,
		BlockNavLinks,
		BlockNavTarget,
		BlockTenantInfo,
		ClosingSignal,
		ClustersFile,
		LiveReconciliation,
		OpeningSignal,
		PrebakedListingSignal,
		SafetyHotspot,
		SegmentDetail,
		SegmentSummary,
		TenantRecord
	} from '$lib/types';
	import {
		adjustLotForCurrentTruth,
		computePostDofTimelineYears,
		getLivePeriodLabels,
		type AdjustedLotResult
	} from '$lib/currentVacancy';

	interface BlockSafetyPayload {
		segmentId: string;
		sinceDate: string;
		latestCrashDate: string;
		segment: { pedInjured: number; cycInjured: number; killed: number; crashes: number };
		hotspots: SafetyHotspot[];
		neighbors?: Record<
			string,
			{ pedInjured: number; cycInjured: number; killed: number; crashes: number }
		>;
	}

	interface Props {
		segment: SegmentDetail;
		shardSegments?: SegmentSummary[];
		sideA: BlockLot[];
		sideB: BlockLot[];
		tenantsByBbl?: Record<string, BlockTenantInfo>;
		openingsByBbl?: Record<string, OpeningSignal>;
		closingsByBbl?: Record<string, ClosingSignal>;
		listingsByBbl?: Record<string, PrebakedListingSignal>;
		liveByBbl?: Record<string, LiveReconciliation>;
		dofYear?: number;
		availableYears?: number[];
		plutoLoaded: boolean;
		loading: boolean;
		clusterId: string;
		borough?: string;
		clustersData?: ClustersFile | null;
		lens?: MapLens;
		diningBbls?: Set<string>;
		safetyData?: BlockSafetyPayload | null;
		vzCorridorName?: string | null;
		vzPriorityCorner?: string | null;
		vzSegmentCorridor?: Record<string, string>;
		vzSegmentCorner?: Record<string, string>;
	}

	let {
		segment,
		shardSegments = [],
		sideA,
		sideB,
		tenantsByBbl = {},
		openingsByBbl = {},
		closingsByBbl = {},
		listingsByBbl = {},
		liveByBbl = {},
		dofYear = 2025,
		availableYears = [],
		plutoLoaded,
		loading,
		clusterId,
		borough = 'Manhattan',
		clustersData = null,
		lens = 'storefronts',
		diningBbls = new Set(),
		safetyData = null,
		vzCorridorName = null,
		vzPriorityCorner = null,
		vzSegmentCorridor = {},
		vzSegmentCorner = {}
	}: Props = $props();

	const liveLabels = $derived(getLivePeriodLabels(dofYear));
	const latestAvailYear = $derived(
		availableYears.length > 0 ? Math.max(...availableYears) : dofYear
	);

	// ⏳ Block Time Machine: official annual DOF stops (2019–2025) + dated post-DOF live stops (2026 Est., 2027 Est.…)
	const postDofYears = $derived(
		computePostDofTimelineYears({
			dofYear: latestAvailYear,
			lots: [...sideA, ...sideB],
			signals: { openingsByBbl, closingsByBbl, liveByBbl }
		})
	);
	const dofTimelineYears = $derived.by(() => {
		if (availableYears.length >= 2) return availableYears;
		if (postDofYears.length > 0) return [latestAvailYear];
		return [] as number[];
	});
	const timelineYears = $derived([...dofTimelineYears, ...postDofYears]);
	const latestStop = $derived(
		postDofYears.length > 0 ? postDofYears[postDofYears.length - 1] : latestAvailYear
	);

	let selectedYear = $state<number>(2025);
	let isPlaying = $state<boolean>(false);
	let tmTouched = $state<boolean>(false);
	let playTimer: ReturnType<typeof setInterval> | null = null;

	const isViewingPostDof = $derived(selectedYear > latestAvailYear);
	const isViewingNow = $derived(selectedYear === latestStop);

	// Single best truth per lot as of `selectedYear` (only signals dated <= selectedYear apply on post-DOF stops)
	const adjustedSideA = $derived(
		sideA.map((l) =>
			adjustLotForCurrentTruth(
				l,
				{ openingsByBbl, closingsByBbl, liveByBbl },
				{ asOfYear: isViewingPostDof ? selectedYear : latestStop, dofYear: latestAvailYear }
			)
		)
	);
	const adjustedSideB = $derived(
		sideB.map((l) =>
			adjustLotForCurrentTruth(
				l,
				{ openingsByBbl, closingsByBbl, liveByBbl },
				{ asOfYear: isViewingPostDof ? selectedYear : latestStop, dofYear: latestAvailYear }
			)
		)
	);
	const adjustedByLotId = $derived.by(() => {
		const m = new Map<string, AdjustedLotResult>();
		for (const r of adjustedSideA) m.set(r.lot.id, r);
		for (const r of adjustedSideB) m.set(r.lot.id, r);
		return m;
	});

	function isPostDofYear(yr: number): boolean {
		return yr > latestAvailYear;
	}

	function formatStopLabel(yr: number): string {
		return isPostDofYear(yr) ? `${yr} Est.` : String(yr);
	}

	function stopPlayback() {
		isPlaying = false;
		if (playTimer) {
			clearInterval(playTimer);
			playTimer = null;
		}
	}

	function togglePlayback() {
		if (timelineYears.length < 2) return;
		if (isPlaying) {
			stopPlayback();
			return;
		}
		isPlaying = true;
		tmTouched = true;
		// Start from the earliest year if currently at latest
		if (selectedYear >= timelineYears[timelineYears.length - 1]) {
			selectedYear = timelineYears[0];
		}
		playTimer = setInterval(() => {
			const idx = timelineYears.indexOf(selectedYear);
			if (idx === -1 || idx >= timelineYears.length - 1) {
				selectedYear = timelineYears[timelineYears.length - 1];
				stopPlayback();
			} else {
				selectedYear = timelineYears[idx + 1];
			}
		}, 760);
	}

	// Reset Time Machine to latest stop ONLY when walking to another block
	$effect(() => {
		const _segId = segment.id;
		void _segId;
		untrack(() => {
			stopPlayback();
			selectedYear = latestStop;
			tmTouched = false;
		});
	});

	// Snap to latestStop when availableYears or live signals finish loading (only if user hasn't scrubbed/played)
	$effect(() => {
		const latest = latestStop;
		untrack(() => {
			if (!tmTouched && !isPlaying && selectedYear !== latest) {
				selectedYear = latest;
			}
		});
	});

	function navTargetBorough(target: BlockNavTarget): string {
		if (clustersData) {
			const hit = clustersData.clusters.features.find((f) => f.properties.id === target.clusterId);
			if (hit?.properties?.borough) return hit.properties.borough;
		}
		return borough;
	}

	function navTargetHref(target: BlockNavTarget): string {
		return withLens(
			blockHref({
				borough: navTargetBorough(target),
				streetName: target.streetName,
				between: target.between
			}),
			lens
		);
	}

	function primeNavTarget(target: BlockNavTarget) {
		rememberBlockRoute(
			navTargetBorough(target),
			target.streetName,
			target.between,
			target.clusterId,
			target.segId
		);
		warmBlock(target.clusterId, target.segId);
	}

	onMount(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			const tag = (document.activeElement?.tagName || '').toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

			if (e.key === 'ArrowLeft' && spatialNav.left) {
				e.preventDefault();
				primeNavTarget(spatialNav.left);
				goto(navTargetHref(spatialNav.left));
			} else if (e.key === 'ArrowRight' && spatialNav.right) {
				e.preventDefault();
				primeNavTarget(spatialNav.right);
				goto(navTargetHref(spatialNav.right));
			} else if (e.key === 'ArrowUp' && spatialNav.up) {
				e.preventDefault();
				primeNavTarget(spatialNav.up);
				goto(navTargetHref(spatialNav.up));
			} else if (e.key === 'ArrowDown' && spatialNav.down) {
				e.preventDefault();
				primeNavTarget(spatialNav.down);
				goto(navTargetHref(spatialNav.down));
			} else if (e.key === ' ' && timelineYears.length >= 2) {
				if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return;
				e.preventDefault();
				togglePlayback();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	onDestroy(() => {
		stopPlayback();
		if (prefetchTimer) {
			clearTimeout(prefetchTimer);
			prefetchTimer = null;
		}
	});

	function lotStreakAtYear(lot: BlockLot, year: number): number {
		const bbls = new Set<string>();
		if (lot.bbl) bbls.add(lot.bbl);
		for (const sf of lot.storefronts) {
			const sb = (sf.bbl || '').split('.')[0].trim();
			if (sb) bbls.add(sb);
		}
		let best = 0;
		for (const b of bbls) {
			const byYear = tenantsByBbl[b]?.byYear;
			if (!byYear) continue;
			let streak = 0;
			for (let y = year; y >= 2019; y--) {
				const rec = byYear[String(y)];
				if (rec && rec.v > 0) streak++;
				else break;
			}
			if (streak > best) best = streak;
		}
		return best;
	}

	function projectLotToYear(lot: BlockLot, year: number): BlockLot {
		if (year > latestAvailYear) {
			return adjustLotForCurrentTruth(
				lot,
				{ openingsByBbl, closingsByBbl, liveByBbl },
				{ asOfYear: year, dofYear: latestAvailYear }
			).lot;
		}
		if (year >= latestAvailYear) return lot;
		const bbls = new Set<string>();
		if (lot.bbl) bbls.add(lot.bbl);
		for (const sf of lot.storefronts) {
			const sb = (sf.bbl || '').split('.')[0].trim();
			if (sb) bbls.add(sb);
		}
		let v = 0;
		let o = 0;
		let hadData = false;
		for (const b of bbls) {
			const rec = tenantsByBbl[b]?.byYear?.[String(year)];
			if (rec) {
				v += rec.v;
				o += rec.o;
				hadData = true;
			}
		}
		if (hadData && v + o > 0) {
			const kind: BlockLot['kind'] = v > 0 && o === 0 ? 'vacant' : v > 0 ? 'mixed' : 'occupied';
			return {
				...lot,
				kind,
				vacantCount: v,
				occupiedCount: o
			};
		}
		// If it had commercial storefronts in 2025 but no filing in `year`, show it neutrally
		if (lot.storefronts.length > 0) {
			return {
				...lot,
				kind: 'commercial',
				vacantCount: 0,
				occupiedCount: 0
			};
		}
		return lot;
	}

	const displaySideA = $derived(
		isViewingPostDof
			? adjustedSideA.map((r) => r.lot)
			: selectedYear >= latestAvailYear
				? sideA
				: sideA.map((l) => projectLotToYear(l, selectedYear))
	);
	const displaySideB = $derived(
		isViewingPostDof
			? adjustedSideB.map((r) => r.lot)
			: selectedYear >= latestAvailYear
				? sideB
				: sideB.map((l) => projectLotToYear(l, selectedYear))
	);

	const activeYearTotals = $derived.by(() => {
		const lots = [...displaySideA, ...displaySideB];
		let vac = 0;
		let tot = 0;
		for (const l of lots) {
			vac += l.vacantCount;
			tot += l.vacantCount + l.occupiedCount;
		}
		return { vac, tot, pct: tot > 0 ? Math.round((vac / tot) * 100) : 0 };
	});

	// Ultra-light year-over-year net swing for the Time Machine scrubber (e.g. "+2 filled vs 2024" / "+1 empty vs 2024")
	const activeYearDelta = $derived.by(() => {
		const idx = timelineYears.indexOf(selectedYear);
		if (idx <= 0) return null;
		const prevYear = timelineYears[idx - 1];
		const prevLots = [
			...sideA.map((l) => projectLotToYear(l, prevYear)),
			...sideB.map((l) => projectLotToYear(l, prevYear))
		];
		let prevVac = 0;
		let prevTot = 0;
		for (const l of prevLots) {
			prevVac += l.vacantCount;
			prevTot += l.vacantCount + l.occupiedCount;
		}
		if (prevTot === 0 || activeYearTotals.tot === 0) return null;
		const vacDiff = activeYearTotals.vac - prevVac;
		return { prevYear, vacDiff };
	});

	// Highlight exact buildings whose status flipped vs the prior year while using the Time Machine
	const flippedByLotId = $derived.by(() => {
		const map = new Map<string, 'emptied' | 'filled'>();
		if (!tmTouched) return map;
		const idx = timelineYears.indexOf(selectedYear);
		if (idx <= 0) return map;
		const prevYear = timelineYears[idx - 1];
		const pairs: Array<[BlockLot, BlockLot]> = [
			...displaySideA.map((cur, i): [BlockLot, BlockLot] => [cur, projectLotToYear(sideA[i], prevYear)]),
			...displaySideB.map((cur, i): [BlockLot, BlockLot] => [cur, projectLotToYear(sideB[i], prevYear)])
		];
		for (const [cur, prev] of pairs) {
			const curTot = cur.vacantCount + cur.occupiedCount;
			const prevTot = prev.vacantCount + prev.occupiedCount;
			if (curTot === 0 || prevTot === 0) continue;
			if (cur.vacantCount > prev.vacantCount) map.set(cur.id, 'emptied');
			else if (cur.vacantCount < prev.vacantCount) map.set(cur.id, 'filled');
		}
		return map;
	});

	function getLotContext(lot: BlockLot): {
		tenants: TenantRecord[];
		vacantYears: number;
		vacantSinceYear: number | null;
		priorActivity: string | null;
	} {
		const bbls = new Set<string>();
		if (lot.bbl) bbls.add(lot.bbl);
		for (const sf of lot.storefronts) {
			const sb = (sf.bbl || '').split('.')[0].trim();
			if (sb) bbls.add(sb);
		}
		const seen = new Set<string>();
		const tenants: TenantRecord[] = [];
		let vacantYears = 0;
		let vacantSinceYear: number | null = null;
		let priorActivity: string | null = null;

		for (const b of bbls) {
			const info = tenantsByBbl[b];
			if (!info) continue;
			if (info.vacantYears > vacantYears) {
				vacantYears = info.vacantYears;
				vacantSinceYear = info.vacantSinceYear;
			}
			if (!priorActivity && info.priorActivity) priorActivity = info.priorActivity;
			for (const t of info.tenants) {
				const key = t.name.toLowerCase().replace(/[^a-z0-9]/g, '');
				if (!seen.has(key)) {
					seen.add(key);
					tenants.push(t);
				}
			}
		}
		// Keep Michelin/Beard honors first, then active, then recent, then former
		const rank = { active: 3, recent: 2, former: 1 };
		tenants.sort(
			(a, b) =>
				(b.honor ? 1 : 0) - (a.honor ? 1 : 0) ||
				rank[b.status] - rank[a.status] ||
				(b.lastDate || '').localeCompare(a.lastDate || '')
		);
		return { tenants: tenants.slice(0, 4), vacantYears, vacantSinceYear, priorActivity };
	}

	const FOOD_CATEGORY_RE =
		/\b(restaurant|food|drink|cafe|coffee|bakery|bar|pub|pizza|sushi|ramen|steak|bistro|diner|ice\s*cream|dessert|juice|tea|bagel|sandwich|brunch|burger|seafood|noodle|taco|korean|japanese|italian|french|chinese|mexican|thai|indian|mediterranean|american|spanish|tapas|wine\s*bar|cocktail|brewery|deli|trattoria|osteria|pizzeria|taqueria|patisserie|gelato)\b/i;

	function isFoodTenant(t: TenantRecord): boolean {
		if (t.honor || t.source === 'HONOR' || t.source === 'DOHMH' || t.source === 'DINING_OUT') {
			return true;
		}
		if (t.source === 'PLACES' && FOOD_CATEGORY_RE.test(t.category || '')) {
			return true;
		}
		return false;
	}

	type StorefrontCategory = 'vacant' | 'mixed' | 'dining' | 'retail' | 'none';

	function classifyLotStorefront(
		lot: BlockLot,
		ctx: ReturnType<typeof getLotContext>
	): StorefrontCategory {
		if (lot.kind === 'vacant') return 'vacant';
		if (lot.kind === 'mixed') return 'mixed';
		const activeOrRecent = ctx.tenants.filter(
			(t) => t.status === 'active' || t.status === 'recent'
		);
		const hasDiningTenant = activeOrRecent.some(isFoodTenant);
		if (lot.kind === 'occupied') {
			return hasDiningTenant ? 'dining' : 'retail';
		}
		// Unfiled mixed-use / residential buildings that DO have a confirmed active ground-floor business
		// (e.g. Jeju Noodle Bar at 679 Greenwich St) should show their storefront band instead of looking blank!
		if (hasDiningTenant) return 'dining';
		if (activeOrRecent.length > 0 || lot.kind === 'commercial') return 'retail';
		return 'none';
	}

	function lotHonor(lot: BlockLot, ctx: ReturnType<typeof getLotContext>): TenantRecord['honor'] {
		return ctx.tenants.find((t) => Boolean(t.honor))?.honor ?? null;
	}

	function activeTenantCount(ctx: ReturnType<typeof getLotContext>): number {
		return ctx.tenants.filter((t) => t.status === 'active' || t.status === 'recent').length;
	}

	function safetyLevel(
		stats: { pedInjured: number; cycInjured: number; killed: number; crashes: number } | null | undefined,
		hasPriority = false
	): 'fatal' | 'high' | 'warn' | 'safe' {
		if (stats) {
			if (stats.killed > 0) return 'fatal';
			const inj = stats.pedInjured + stats.cycInjured;
			if (inj >= 4) return 'high';
			if (inj >= 1 || stats.crashes >= 1) return 'warn';
		}
		if (hasPriority) return 'warn';
		return 'safe';
	}

	function normCrossStreet(raw: string | null | undefined): string {
		return (raw || '')
			.toLowerCase()
			.replace(/\bavenue of the americas\b/g, '6 ave')
			.replace(/\bstreet\b/g, 'st')
			.replace(/\bavenue\b/g, 'ave')
			.replace(/\bwest\b/g, 'w')
			.replace(/\beast\b/g, 'e')
			.replace(/\bsouth\b/g, 's')
			.replace(/\bnorth\b/g, 'n')
			.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
			.replace(/[^a-z0-9]/g, '');
	}

	function cornerSafetyForEnd(
		endLabel: string,
		turnTarget: BlockNavTarget | null
	): {
		level: 'fatal' | 'high' | 'warn' | 'safe';
		badge: string | null;
		title: string;
	} {
		const normEnd = normCrossStreet(endLabel);
		const matchingHotspots = (safetyData?.hotspots ?? []).filter((h) => {
			if (!normEnd || normEnd.length < 3) return false;
			return normCrossStreet(h.label).includes(normEnd);
		});
		const hotspot = matchingHotspots[0] ?? null;
		const turnStats = turnTarget?.segId ? safetyData?.neighbors?.[turnTarget.segId] ?? null : null;
		const isPriorityCorner = Boolean(
			(vzPriorityCorner && normEnd && normCrossStreet(vzPriorityCorner).includes(normEnd)) ||
				(turnTarget?.segId && vzSegmentCorner[turnTarget.segId])
		);

		const killed = Math.max(hotspot?.killed ?? 0, turnStats?.killed ?? 0);
		const inj = Math.max(
			hotspot ? hotspot.pedInjured + hotspot.cycInjured : 0,
			turnStats ? turnStats.pedInjured + turnStats.cycInjured : 0
		);

		let level: 'fatal' | 'high' | 'warn' | 'safe' = 'safe';
		if (killed > 0) level = 'fatal';
		else if (inj >= 4) level = 'high';
		else if (inj >= 1 || isPriorityCorner) level = 'warn';

		let badge: string | null = null;
		if (killed > 0) badge = `${killed} fatal`;
		else if (inj > 0) badge = `${inj} inj`;
		else if (isPriorityCorner) badge = 'DOT';

		const parts: string[] = [`Corner: ${endLabel}`];
		if (hotspot) {
			parts.push(
				`Hotspot (${hotspot.label}): ${hotspot.pedInjured} ped, ${hotspot.cycInjured} cyc${hotspot.killed > 0 ? `, ${hotspot.killed} fatal` : ''} (24 mo)`
			);
		} else if (turnStats && (inj > 0 || killed > 0)) {
			parts.push(
				`Crossing block: ${turnStats.pedInjured} ped, ${turnStats.cycInjured} cyc${turnStats.killed > 0 ? `, ${turnStats.killed} fatal` : ''} (24 mo)`
			);
		}
		if (isPriorityCorner) parts.push('NYC DOT Vision Zero Priority Corner');
		if (turnTarget) parts.push(`Click to turn onto ${turnTarget.streetName}`);

		return { level, badge, title: parts.join(' · ') };
	}

	const blockRoadSafety = $derived.by(() => {
		const segStats = safetyData?.segment ?? null;
		const level = safetyLevel(segStats, Boolean(vzCorridorName));
		const inj = segStats ? segStats.pedInjured + segStats.cycInjured : 0;
		const killed = segStats?.killed ?? 0;
		let summary: string | null = null;
		if (segStats) {
			if (killed > 0) {
				summary = `${killed} fatal · ${inj} inj (24m)`;
			} else if (inj > 0) {
				summary = `${segStats.pedInjured} ped · ${segStats.cycInjured} cyc (24m)`;
			} else {
				summary = '0 injuries (24m)';
			}
		}
		return { level, summary, isCorridor: Boolean(vzCorridorName) };
	});

	function navArrowSafety(target: BlockNavTarget | null): {
		level: 'fatal' | 'high' | 'warn' | 'safe';
		note: string;
	} {
		if (lens !== 'safety' || !target) return { level: 'safe', note: '' };
		const st = safetyData?.neighbors?.[target.segId] ?? null;
		const hasVz = Boolean(vzSegmentCorridor[target.segId] || vzSegmentCorner[target.segId]);
		const level = safetyLevel(st, hasVz);
		const bits: string[] = [];
		if (st && (st.killed > 0 || st.pedInjured + st.cycInjured > 0)) {
			const inj = st.pedInjured + st.cycInjured;
			bits.push(st.killed > 0 ? `${st.killed} fatal, ${inj} inj` : `${inj} inj`);
		}
		if (hasVz) bits.push('DOT 2029');
		return { level, note: bits.length ? ` · ${bits.join(' · ')}` : '' };
	}

	function vacancyStreakLabel(ctx: ReturnType<typeof getLotContext>): string | null {
		if (ctx.vacantYears >= 2 && ctx.vacantSinceYear) {
			return ctx.priorActivity
				? `Vacant ${ctx.vacantYears} yrs · last ${ctx.priorActivity}`
				: `Vacant ${ctx.vacantYears} yrs (since ${ctx.vacantSinceYear})`;
		}
		if (ctx.vacantYears === 1) {
			return ctx.priorActivity ? `Newly vacant · last ${ctx.priorActivity}` : 'Newly vacant in 2025';
		}
		return null;
	}

	function tenantChipLabel(t: TenantRecord, lot: BlockLot): string {
		if (t.status === 'former') return `Former: ${t.name}`;
		if (lot.kind === 'vacant') return `Last: ${t.name}`;
		return t.name;
	}

	function getLotAdj(lot: BlockLot): AdjustedLotResult | null {
		if (!isViewingPostDof) return null;
		return adjustedByLotId.get(lot.id) ?? null;
	}

	function getLotOpening(lot: BlockLot): OpeningSignal | null {
		return getLotAdj(lot)?.openingSignal ?? null;
	}

	function getLotClosing(lot: BlockLot): ClosingSignal | null {
		return getLotAdj(lot)?.closingSignal ?? null;
	}

	function getLotListing(lot: BlockLot): PrebakedListingSignal | null {
		if (!isViewingNow) return null;
		const bbls = [lot.bbl, ...(lot.storefronts?.map((s) => s.bbl) ?? [])];
		for (const raw of bbls) {
			const clean = (raw || '').split('.')[0].trim();
			if (clean && listingsByBbl[clean]) return listingsByBbl[clean];
		}
		return null;
	}

	function formatListingShort(ls: PrebakedListingSignal): string {
		if (ls.monthlyRentUsd) {
			return `$${Math.round(ls.monthlyRentUsd).toLocaleString('en-US')}/mo`;
		}
		if (ls.annualPerSqftUsd) return `$${Math.round(ls.annualPerSqftUsd)}/SF`;
		if (ls.askingRent) return ls.askingRent;
		return ls.broker || 'For Lease';
	}

	function openingShortTag(sig: OpeningSignal): string {
		if (sig.kind === 'reopened') return 'OPEN';
		if (sig.kind === 'demolished') return 'DEMO';
		if (sig.kind === 'redevelopment') return 'REDEV';
		if (sig.sources.includes('SLA')) return 'SLA';
		if (sig.kind === 'opening') return 'NEW';
		if (sig.kind === 'sign') return 'SIGN';
		return 'DOB';
	}

	function isRedevOpening(sig: OpeningSignal | null): boolean {
		return sig?.kind === 'demolished' || sig?.kind === 'redevelopment';
	}

	// Canonical West -> East orientation on horizontal blocks (fixes rare reversed outer-borough polylines)
	const flipHoriz = $derived(
		Boolean(
			segment.isHoriz &&
				segment.line.length >= 2 &&
				segment.line[0][0] > segment.line[segment.line.length - 1][0]
		)
	);

	// Citywide 4-way + cross-street spatial navigation (precomputed across ALL 371 clusters at build time
	// so you can walk seamlessly across cluster borders, stopping only at water, parks, or dead ends!)
	const spatialNav = $derived.by<BlockNavLinks>(() => {
		const raw: BlockNavLinks = segment.nav
			? segment.nav
			: (() => {
					const wrap = (s: SegmentSummary | null | undefined): BlockNavTarget | null =>
						s
							? { clusterId, segId: s.id, streetName: s.streetName, between: s.between }
							: null;
					return {
						up: null,
						down: null,
						left: wrap(segment.prevSegId ? shardSegments.find((s) => s.id === segment.prevSegId) : null),
						right: wrap(segment.nextSegId ? shardSegments.find((s) => s.id === segment.nextSegId) : null),
						turnLeft: null,
						turnRight: null
					};
				})();
		if (!flipHoriz) return raw;
		return {
			up: raw.up,
			down: raw.down,
			left: raw.right,
			right: raw.left,
			turnLeft: raw.turnRight,
			turnRight: raw.turnLeft
		};
	});

	let selectedLotId = $state<string | null>(null);
	let hoveredLotId = $state<string | null>(null);

	$effect(() => {
		const _sid = segment.id;
		selectedLotId = null;
		hoveredLotId = null;
	});

	const allLots = $derived([...displaySideA, ...displaySideB]);

	// Hover always previews instantaneously; clicking pins a building for easy clicking of Street View / actions
	const activeLot = $derived.by(() => {
		const targetId = hoveredLotId ?? selectedLotId;
		if (targetId) {
			const hit = allLots.find((l) => l.id === targetId);
			if (hit) return hit;
		}
		return (
			allLots.find((l) => l.vacantCount > 0) ??
			allLots.find((l) => l.storefronts.length > 0) ??
			allLots[0] ??
			null
		);
	});

	function bldgHeight(floors: number): number {
		const f = Math.max(1, Math.min(50, floors || 3));
		return Math.round(38 + Math.sqrt(f) * 9.2);
	}

	function shortLabel(lot: BlockLot): string {
		if (lot.houseNum) return lot.houseNum;
		return lot.address.split(' ')[0] || '—';
	}

	function kindBadge(lot: BlockLot, sfCat?: StorefrontCategory): string {
		if (lot.kind === 'vacant') return `${lot.vacantCount} Vacant`;
		if (lot.kind === 'occupied') return sfCat === 'dining' ? `${lot.occupiedCount} Dining` : `${lot.occupiedCount} Open`;
		if (lot.kind === 'mixed') return `${lot.occupiedCount} Open · ${lot.vacantCount} Vacant`;
		if (sfCat === 'dining') return 'Dining';
		if (sfCat === 'retail' && lot.kind === 'residential') return 'Storefront';
		if (lot.kind === 'residential') return 'Residential';
		if (lot.kind === 'civic') return 'Civic';
		if (lot.kind === 'park') return 'Park';
		if (lot.kind === 'commercial') return 'Office / Comm';
		return 'Lot';
	}

	function shortStreet(lot: BlockLot): string {
		const rest = lot.address.replace(/^\d+[A-Z]?(?:-\d+[A-Z]?)?\s+/i, '').trim();
		return rest
			.replace(/\bAvenue Of The Americas\b/i, '6th Ave')
			.replace(/\bAvenue\b/i, 'Ave')
			.replace(/\bStreet\b/i, 'St')
			.replace(/\bWest\b/i, 'W')
			.replace(/\bEast\b/i, 'E');
	}

	let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

	function warmLotFull(lot: BlockLot) {
		const cleanBbl = (lot.bbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(cleanBbl)) return;
		const aliases = lot.storefronts.map((sf) => sf.bbl).filter((b): b is string => Boolean(b));
		warmBuilding(cleanBbl, aliases);
	}

	function handleLotHover(lot: BlockLot) {
		hoveredLotId = lot.id;
		if (prefetchTimer) clearTimeout(prefetchTimer);
		prefetchTimer = setTimeout(() => warmLotFull(lot), 150);
	}

	function handleLotLeave() {
		hoveredLotId = null;
		if (prefetchTimer) {
			clearTimeout(prefetchTimer);
			prefetchTimer = null;
		}
	}

	function isLotDining(lot: BlockLot): boolean {
		const cleanBbl = (lot.bbl || '').split('.')[0].trim();
		if (cleanBbl && diningBbls.has(cleanBbl)) return true;
		for (const sf of lot.storefronts) {
			const sb = (sf.bbl || '').split('.')[0].trim();
			if (sb && diningBbls.has(sb)) return true;
		}
		const lotCtx = getLotContext(lot);
		return lotCtx.tenants.some(
			(t) => (t.status === 'active' || t.status === 'recent') && isFoodTenant(t)
		);
	}

	function openBuilding(lot: BlockLot) {
		selectedLotId = lot.id;
		const cleanBbl = (lot.bbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(cleanBbl)) return;
		rememberBuildingRoute(cleanBbl, clusterId, segment.id);
		if (lens === 'safety') {
			goto(buildingHref(cleanBbl, { address: lot.address, from: 'safety' }));
			return;
		}
		if (lens === 'dining') {
			const foodTenant = getLotContext(lot).tenants.find(
				(t) => (t.status === 'active' || t.status === 'recent') && isFoodTenant(t)
			);
			if (foodTenant?.name) {
				goto(buildingHref(cleanBbl, { address: lot.address, tenant: foodTenant.name }));
				return;
			}
		}
		goto(buildingHref(cleanBbl, { address: lot.address }));
	}

	const rawEndA = $derived(flipHoriz ? segment.endB : segment.endA);
	const rawEndB = $derived(flipHoriz ? segment.endA : segment.endB);
	const endALabel = $derived(rawEndA || (segment.isHoriz ? 'West End' : 'South End'));
	const endBLabel = $derived(rawEndB || (segment.isHoriz ? 'East End' : 'North End'));
	const leftCompass = $derived(segment.isHoriz ? 'W' : 'S');
	const rightCompass = $derived(segment.isHoriz ? 'E' : 'N');
	const sideALabel = $derived(segment.sideLabels[0] || (segment.isHoriz ? 'North' : 'West'));
	const sideBLabel = $derived(segment.sideLabels[1] || (segment.isHoriz ? 'South' : 'East'));
	const leftCornerSafety = $derived(
		lens === 'safety' ? cornerSafetyForEnd(endALabel, spatialNav.turnLeft) : null
	);
	const rightCornerSafety = $derived(
		lens === 'safety' ? cornerSafetyForEnd(endBLabel, spatialNav.turnRight) : null
	);

	// Interactive legend spotlight filter: click any legend pill to isolate matching buildings on the block
	type SpotlightKey =
		| 'vacant'
		| 'chronic'
		| 'closed'
		| 'reopened'
		| 'redev'
		| 'filing'
		| 'dining'
		| 'honor'
		| 'retail'
		| 'mixed'
		| 'residential'
		| 'rentstab'
		| 'civic';
	let spotlight = $state<SpotlightKey | null>(null);

	$effect(() => {
		const _sid = segment.id;
		const _lens = lens;
		void _sid;
		void _lens;
		spotlight = null;
	});

	function lotMatchesSpotlight(lot: BlockLot, key: SpotlightKey): boolean {
		const lotOpening = getLotOpening(lot);
		const lotClosing = getLotClosing(lot);
		const isReopened = lotOpening?.kind === 'reopened';
		const isClosed = Boolean(lotClosing);
		const isRedev = isRedevOpening(lotOpening);
		const lotCtx = getLotContext(lot);
		const sfCat = classifyLotStorefront(lot, lotCtx);
		const yrStreak = !isViewingNow && selectedYear < latestAvailYear ? lotStreakAtYear(lot, selectedYear) : lotCtx.vacantYears;
		const isChronic = lot.vacantCount > 0 && yrStreak >= 3 && !isReopened && !isRedev && !isClosed;
		if (key === 'closed') return isClosed;
		if (key === 'reopened') return isReopened;
		if (key === 'redev') return isRedev;
		if (key === 'filing') return Boolean(lotOpening && !isReopened && !isRedev);
		if (key === 'chronic') return isChronic;
		if (key === 'vacant') return lot.kind === 'vacant' || lot.vacantCount > 0;
		if (key === 'honor') return Boolean(lotHonor(lot, lotCtx));
		if (key === 'dining') return sfCat === 'dining' || (lens === 'dining' && isLotDining(lot));
		if (key === 'retail') return sfCat === 'retail';
		if (key === 'mixed') return lot.kind === 'mixed';
		if (key === 'residential') return sfCat === 'none' && lot.kind === 'residential';
		if (key === 'rentstab') return (lot.rentStabUnits ?? 0) > 0;
		if (key === 'civic') return sfCat === 'none' && (lot.kind === 'civic' || lot.kind === 'park');
		return true;
	}

	const legendGroups = $derived.by(() => {
		const all = [...displaySideA, ...displaySideB];
		const mapGroup = (
			defs: Array<{ key: SpotlightKey; sw: string; label: string; title: string }>
		) =>
			defs
				.map((d) => ({ ...d, count: all.filter((l) => lotMatchesSpotlight(l, d.key)).length }))
				.filter((d) => d.count > 0);

		if (lens === 'dining') {
			return {
				status: mapGroup([
					{ key: 'honor', sw: 'honor', label: '★ Michelin / Beard', title: 'Michelin Guide & James Beard honored restaurants' },
					{ key: 'dining', sw: 'dining', label: 'Restaurant / Bar', title: 'Active dining & hospitality storefronts' }
				]),
				signals: [] as Array<{ key: SpotlightKey; sw: string; label: string; title: string; count: number }>
			};
		}

		const statusDefs: Array<{ key: SpotlightKey; sw: string; label: string; title: string }> = [
			{ key: 'vacant', sw: 'vacant', label: 'Empty', title: 'Vacant storefronts' },
			{ key: 'dining', sw: 'dining', label: 'Dining', title: 'Restaurants, cafes & bars' },
			{ key: 'retail', sw: 'occupied', label: 'Retail / Other', title: 'Non-restaurant occupied storefronts' },
			{ key: 'mixed', sw: 'mixed', label: 'Mixed', title: 'Mixed open & vacant storefronts' },
			{ key: 'residential', sw: 'residential', label: 'No Storefront', title: 'Residential-only buildings' },
			{ key: 'civic', sw: 'civic', label: 'Civic', title: 'Civic / institutional / park lots' }
		];
		const signalDefs: Array<{ key: SpotlightKey; sw: string; label: string; title: string }> = [
			{ key: 'chronic', sw: 'chronic', label: '3+ yr', title: 'Empty 3+ consecutive years' },
			{ key: 'closed', sw: 'closed-live', label: `Closed ${liveLabels.shortRange}`, title: `Closed or evicted since DOF ${dofYear}` },
			{ key: 'reopened', sw: 'reopened', label: `Reopened ${liveLabels.shortRange}`, title: `Verified reopened since DOF ${dofYear}` },
			{ key: 'redev', sw: 'redev', label: 'Redev', title: 'Demolition or redevelopment' },
			{ key: 'filing', sw: 'filing', label: `${liveLabels.shortRange} Filing`, title: `Post-${dofYear} commercial filing` },
			{ key: 'rentstab', sw: 'rentstab', label: 'Rent-Stab', title: 'Buildings with registered rent-stabilized units' }
		];
		return {
			status: mapGroup(statusDefs),
			signals: mapGroup(signalDefs)
		};
	});
</script>

<section class="elevation-card surface">
	<!-- Compact Top Meta + Grouped Interactive Spotlight Legend Row -->
	<div class="elev-meta-bar">
		{#if lens === 'safety'}
			<div class="elev-legend" aria-label="Street safety severity legend">
				<span class="leg"><i class="sw safety-ok"></i><span>0 injuries</span></span>
				<span class="leg"><i class="sw safety-warn"></i><span>Injuries / DOT Corner</span></span>
				<span class="leg"><i class="sw safety-high"></i><span>4+ inj / Fatal</span></span>
				<span class="leg"><i class="sw safety-corridor"></i><span>DOT 2029 Corridor</span></span>
			</div>
		{:else}
			<div class="elev-legend" role="group" aria-label="Spotlight buildings by status">
				{#each legendGroups.status as item (item.key)}
					<button
						type="button"
						class="leg leg-btn"
						class:active={spotlight === item.key}
						class:dimmed={spotlight !== null && spotlight !== item.key}
						onclick={() => (spotlight = spotlight === item.key ? null : item.key)}
						title="Click to spotlight: {item.title}"
					>
						<i class="sw {item.sw}"></i>
						<span>{item.label}</span>
						<em class="leg-cnt">{item.count}</em>
					</button>
				{/each}
				{#if legendGroups.status.length > 0 && legendGroups.signals.length > 0}
					<span class="leg-div" aria-hidden="true"></span>
				{/if}
				{#each legendGroups.signals as item (item.key)}
					<button
						type="button"
						class="leg leg-btn"
						class:active={spotlight === item.key}
						class:dimmed={spotlight !== null && spotlight !== item.key}
						onclick={() => (spotlight = spotlight === item.key ? null : item.key)}
						title="Click to spotlight: {item.title}"
					>
						<i class="sw {item.sw}"></i>
						<span>{item.label}</span>
						<em class="leg-cnt">{item.count}</em>
					</button>
				{/each}
				{#if spotlight}
					<button type="button" class="leg-clear" onclick={() => (spotlight = null)}>
						All ×
					</button>
				{/if}
			</div>
		{/if}
		<div class="pluto-status">
			{#if loading}
				Loading NYC PLUTO lots…
			{:else if plutoLoaded}
				{sideA.length + sideB.length} bldgs ({sideA.length} {sideALabel[0]} · {sideB.length} {sideBLabel[0]})
			{:else}
				DOF storefronts only
			{/if}
		</div>
	</div>

	<!-- Pinned Live Building Readout Bar (fixed directly above the elevation — zero scrolling, zero jump!) -->
	<div class="readout-bar" aria-live="polite">
		{#if activeLot}
			{@const ctx = getLotContext(activeLot)}
			{@const activeSfCat = classifyLotStorefront(activeLot, ctx)}
			{@const activeOpening = getLotOpening(activeLot)}
			{@const activeClosing = getLotClosing(activeLot)}
			{@const activeListing = getLotListing(activeLot)}
			{@const dofShort = String(dofYear).slice(-2)}
			{@const streak = activeLot.vacantCount > 0 && !activeClosing ? vacancyStreakLabel(ctx) : null}
			<div class="rb-left">
				<span class="rb-side">{activeLot.sideLabel}</span>
				<strong class="rb-addr">{activeLot.address}</strong>
				{#if activeOpening?.kind === 'reopened'}
					<span class="rb-badge kind-reopened">Reopened</span>
				{:else if activeClosing}
					<span class="rb-badge kind-closed">
						{activeClosing.kind === 'evicted' ? 'Evicted' : 'Closed'}
					</span>
				{:else if activeOpening?.kind === 'demolished'}
					<span class="rb-badge kind-redev">Demolished</span>
				{:else if activeOpening?.kind === 'redevelopment'}
					<span class="rb-badge kind-redev">Redevelopment</span>
				{:else}
					<span class="rb-badge kind-{activeSfCat === 'dining' ? 'dining' : activeLot.kind}">{kindBadge(activeLot, activeSfCat)}</span>
				{/if}
				{#if activeListing}
					<span class="rb-badge kind-lease" title="Active public retail lease listing ({activeListing.broker || 'Broker'})">
						For lease · {formatListingShort(activeListing)}
					</span>
				{/if}
				{#if activeLot.isCorner}
					<span class="rb-tag">Corner</span>
				{/if}
			</div>

			<div class="rb-mid">
				{#if activeOpening?.kind === 'reopened'}
					<span
						class="sf-chip reopened"
						title="Filed vacant in DOF {dofYear}; verified open since ({activeOpening.detail})"
					>
						Vacant '{dofShort} → Open now: {activeOpening.label}{#if activeOpening.rating && activeOpening.reviewCount} · {activeOpening.rating}★ ({activeOpening.reviewCount}){/if}
					</span>
				{:else if activeClosing}
					<span
						class="sf-chip closed-live"
						title="Filed occupied in DOF {dofYear}; {activeClosing.detail}"
					>
						Open '{dofShort} → {activeClosing.kind === 'evicted' ? 'Evicted' : 'Closed'}{#if activeClosing.sources.length} ({activeClosing.sources.join('+')}){/if}: {activeClosing.label}
					</span>
				{:else if isRedevOpening(activeOpening) && activeOpening}
					<span
						class="sf-chip redev"
						title="Filed vacant in DOF {dofYear}; {activeOpening.detail}"
					>
						Vacant '{dofShort} → {activeOpening.kind === 'demolished' ? 'Demolished · New build' : activeOpening.label}
					</span>
				{:else if activeOpening}
					<span
						class="sf-chip filing"
						title="Filed vacant in DOF {dofYear}; newer {activeOpening.sources.join(' + ')}{activeOpening.date ? ` (${activeOpening.date})` : ''} — {activeOpening.detail}"
					>
						Vacant '{dofShort} → {activeOpening.sources.join('+')}: {activeOpening.label}
					</span>
				{:else if streak}
					<span class="sf-chip vacant">{streak}</span>
				{/if}
				{#if ctx.tenants.length > 0}
					<span class="rb-sfs">
						{#each ctx.tenants.slice(0, 3) as t}
							<span
								class="tenant-chip"
								class:is-honor={Boolean(t.honor)}
								class:former={t.status === 'former' || activeLot.kind === 'vacant'}
								title="{t.name} ({t.category} · {t.source === 'HONOR' ? 'Michelin / James Beard' : t.source === 'PLACES' ? 'Google Places' : t.source === 'SLA_PENDING' ? 'NYS SLA Pending' : `NYC ${t.source}`}{t.lastDate ? ` · ${t.lastDate}` : ''})"
							>
								{#if t.honor}★ {/if}{tenantChipLabel(t, activeLot)}
							</span>
						{/each}
						{#if ctx.tenants.length > 3}
							<span class="sf-more">+{ctx.tenants.length - 3}</span>
						{/if}
					</span>
				{:else if activeLot.storefronts.length > 0 && activeOpening?.kind !== 'reopened' && !isRedevOpening(activeOpening)}
					<span class="rb-sfs">
						{#each activeLot.storefronts.slice(0, 3) as sf}
							<span class="sf-chip" class:vacant={sf.vacant}>
								{sf.vacant ? 'Vacant' : sf.activity || 'Open'}
							</span>
						{/each}
						{#if activeLot.storefronts.length > 3}
							<span class="sf-more">+{activeLot.storefronts.length - 3}</span>
						{/if}
					</span>
				{/if}
				<span class="rb-facts">
					{activeLot.frontFt} ft · {activeLot.floors}F
					{#if activeLot.unitsRes > 0}· {activeLot.unitsRes} res{/if}
					{#if activeLot.rentStabUnits && activeLot.rentStabUnits > 0}· {activeLot.rentStabUnits} rent-stab{/if}
					{#if activeLot.yearBuilt}· {activeLot.yearBuilt}{/if}
					· {activeLot.landUseLabel}
				</span>
			</div>
			<span class="rb-cta" aria-hidden="true">Inspect →</span>
		{:else}
			<span class="rb-idle">Hover any building below to inspect its tenants, width, and storefronts</span>
		{/if}
	</div>

	<!-- Spatial 4-Way Whisper-Quiet Navigation Surrounding the Elevation -->
	<div class="spatial-wrap" class:is-safety-lens={lens === 'safety'} class:is-dining-lens={lens === 'dining'}>
		{#if spatialNav.up}
			{@const upSafety = navArrowSafety(spatialNav.up)}
			<div class="edge-row top-edge">
				<a
					href={navTargetHref(spatialNav.up)}
					onmouseenter={() => primeNavTarget(spatialNav.up!)}
					class="edge-link safety-{upSafety.level}"
					title="Step up to {spatialNav.up.streetName} ({spatialNav.up.between}){upSafety.note}"
				>
					<span class="el-arr">↑</span>
					<span>{spatialNav.up.streetName}</span>
					{#if upSafety.level !== 'safe'}<i class="nav-sdot level-{upSafety.level}" aria-hidden="true"></i>{/if}
				</a>
			</div>
		{/if}

		<div class="stage-row">
			{#if spatialNav.left || spatialNav.right}
				{@const leftSafety = navArrowSafety(spatialNav.left)}
				<div class="side-rail">
					{#if spatialNav.left}
						<a
							href={navTargetHref(spatialNav.left)}
							onmouseenter={() => primeNavTarget(spatialNav.left!)}
							class="side-arrow left safety-{leftSafety.level}"
							aria-label="Previous block: {spatialNav.left.streetName} ({spatialNav.left.between})"
							title="← {spatialNav.left.streetName} ({spatialNav.left.between}){leftSafety.note}"
						>
							<span>←</span>
							<em class="side-tip">{spatialNav.left.between}{leftSafety.note}</em>
						</a>
					{/if}
				</div>
			{/if}

			<!-- Full-Width Zero-Scrollbar Two-Sided Street Elevation -->
			<div class="stage-box">
				<div class="street-stage">
					<!-- TOP SIDEWALK (Side A: North or West) -->
					<div class="side-banner top">
						<span>{sideALabel} Side · {segment.streetName}{#if !isViewingNow && lens === 'storefronts'} · {selectedYear}{/if}</span>
						<span>
							{displaySideA.length} bldgs{#if lens === 'storefronts'} · {displaySideA.reduce((s, l) => s + l.vacantCount, 0)}/{displaySideA.reduce((s, l) => s + l.vacantCount + l.occupiedCount, 0)} vacant{/if}
						</span>
					</div>

					<div class="lots-track top-track">
						{#each displaySideA as lot (lot.id)}
							{@const widthPct = Math.max(0.8, (lot.x1 - lot.x0) * 100)}
							{@const leftPct = lot.x0 * 100}
							{@const isSel = activeLot?.id === lot.id}
							{@const isNarrow = widthPct < 3.6}
							{@const isOtherCluster = Boolean(lot.clusterId && lot.clusterId !== clusterId)}
							{@const lotCtx = getLotContext(lot)}
							{@const sfCat = classifyLotStorefront(lot, lotCtx)}
							{@const honorKind = lotHonor(lot, lotCtx)}
							{@const extraActiveCount = Math.max(0, activeTenantCount(lotCtx) - 1)}
							{@const topTenant = lotCtx.tenants[0] ?? null}
							{@const lotOpening = getLotOpening(lot)}
							{@const lotClosing = getLotClosing(lot)}
							{@const lotListing = getLotListing(lot)}
							{@const isReopened = lotOpening?.kind === 'reopened'}
							{@const isClosedLive = Boolean(lotClosing)}
							{@const isRedev = isRedevOpening(lotOpening)}
							{@const yrStreak = !isViewingNow && selectedYear < latestAvailYear ? lotStreakAtYear(lot, selectedYear) : lotCtx.vacantYears}
							{@const isChronic = lot.vacantCount > 0 && yrStreak >= 3 && !isReopened && !isRedev && !isClosedLive}
							{@const flipState = flippedByLotId.get(lot.id) ?? null}
							<button
								type="button"
								class="lot-bldg top-bldg kind-{lot.kind} sfcat-{sfCat}"
								class:selected={isSel}
								class:corner={lot.isCorner}
								class:narrow={isNarrow}
								class:is-honor={Boolean(honorKind)}
								class:chronic={lens === 'storefronts' && isChronic && !lotOpening}
								class:has-filing={lens === 'storefronts' && Boolean(lotOpening && !isReopened && !isRedev)}
								class:is-reopened={lens === 'storefronts' && isReopened}
								class:is-closed-live={lens === 'storefronts' && isClosedLive}
								class:is-redev={lens === 'storefronts' && isRedev}
								class:flip-emptied={lens === 'storefronts' && flipState === 'emptied'}
								class:flip-filled={lens === 'storefronts' && flipState === 'filled'}
								class:spot-dim={lens !== 'safety' && ((spotlight !== null && !lotMatchesSpotlight(lot, spotlight)) || (spotlight === null && lens === 'dining' && !isLotDining(lot)))}
								class:spot-hit={lens !== 'safety' && ((spotlight !== null && lotMatchesSpotlight(lot, spotlight)) || (spotlight === null && lens === 'dining' && isLotDining(lot)))}
								style="left:{leftPct}%; width:{widthPct}%; height:{bldgHeight(lot.floors)}px"
								title="{lot.address}{isReopened && lotOpening ? ` · Reopened since ${dofYear}: ${lotOpening.label} (${lotOpening.detail})` : isClosedLive && lotClosing ? ` · ${lotClosing.kind === 'evicted' ? 'Evicted' : 'Closed'} since ${dofYear}: ${lotClosing.label} (${lotClosing.detail})` : isRedev && lotOpening ? ` · ${lotOpening.label}: ${lotOpening.detail}` : lotOpening ? ` · Post-${dofYear} ${lotOpening.sources.join('+')}: ${lotOpening.label} (${lotOpening.detail})` : topTenant ? ` · ${honorKind ? '★ ' : ''}${tenantChipLabel(topTenant, lot)}${extraActiveCount > 0 ? ` (+${extraActiveCount})` : ''}` : ''}{isChronic ? ` · Vacant ${yrStreak} yrs` : ''} · {lot.frontFt}ft · {lot.floors}F · {kindBadge(lot)}"
								onmouseenter={() => handleLotHover(lot)}
								onpointerdown={() => warmLotFull(lot)}
								onmouseleave={handleLotLeave}
								onfocus={() => handleLotHover(lot)}
								onblur={handleLotLeave}
								onclick={() => openBuilding(lot)}
							>
								<div class="bldg-body">
									{#if isOtherCluster}
										<span class="other-dot" title="Across cluster border"></span>
									{/if}
									{#if lens === 'storefronts' && flipState && widthPct >= 3.6}
										<span class="flip-pill {flipState}" title="{flipState === 'emptied' ? 'Went vacant' : 'Filled'} in {formatStopLabel(selectedYear)}">
											{flipState === 'emptied' ? '+EMPTY' : 'FILLED'}
										</span>
									{:else if lens === 'storefronts' && lotClosing && widthPct >= 3.6}
										<span class="filing-badge closed" title="{lotClosing.detail}">
											{lotClosing.kind === 'evicted' ? 'EVICT' : 'CLOSED'}
										</span>
									{:else if lens === 'storefronts' && lotOpening && widthPct >= 3.6}
										<span class="filing-badge" class:reopened={isReopened} class:redev={isRedev} title="{isReopened ? 'Verified open' : isRedev ? lotOpening.detail : lotOpening.sources.join(' + ')}: {lotOpening.label}">
											{openingShortTag(lotOpening)}
										</span>
									{:else if lens === 'storefronts' && lotListing && widthPct >= 3.6}
										<span class="filing-badge lease" title="Active retail lease: {formatListingShort(lotListing)} ({lotListing.broker || 'Public broker listing'})">
											LEASE
										</span>
									{:else if lens === 'storefronts' && isChronic && widthPct >= 2.2}
										<span class="age-pill" title="Empty {yrStreak} consecutive years">{yrStreak}y</span>
									{:else if lens !== 'safety' && honorKind && widthPct >= 2.6}
										<span class="honor-star" title="Michelin / James Beard">★</span>
									{/if}
									<span class="bldg-num">{shortLabel(lot)}</span>
									{#if lens === 'storefronts' && lotClosing && widthPct >= 4.4}
										<span class="bldg-tenant closed-live">{lotClosing.label}</span>
									{:else if lens === 'storefronts' && lotOpening && widthPct >= 4.4}
										<span class="bldg-tenant" class:filing={!isReopened && !isRedev} class:reopened={isReopened} class:redev={isRedev}>{lotOpening.label}</span>
									{:else if topTenant && widthPct >= 4.4}
										<span class="bldg-tenant" class:is-honor={Boolean(honorKind)} class:former={topTenant.status === 'former' || lot.kind === 'vacant'}>
											{topTenant.name}{#if extraActiveCount > 0 && widthPct >= 7.5} +{extraActiveCount}{/if}
										</span>
									{:else if !isNarrow}
										<span class="bldg-meta">{lot.isCorner ? shortStreet(lot) : `${lot.floors}F`}</span>
									{/if}
								</div>

								<div class="ground-floor">
									{#if lens === 'safety'}
										<span class="gf-res full"></span>
									{:else if sfCat === 'mixed'}
										{@const sfTot = Math.max(1, lot.occupiedCount + lot.vacantCount)}
										{@const occPct = (lot.occupiedCount / sfTot) * 100}
										<span class={lotCtx.tenants.some(isFoodTenant) ? 'gf-dining' : 'gf-occ'} style="width:{occPct}%"></span>
										<span class="gf-vac" style="width:{100 - occPct}%"></span>
									{:else if sfCat === 'vacant'}
										<span class="gf-vac full"></span>
									{:else if sfCat === 'dining'}
										<span class="gf-dining full" class:is-honor={Boolean(honorKind)}></span>
									{:else if sfCat === 'retail'}
										<span class="gf-occ full"></span>
									{:else}
										<span class="gf-res full"></span>
									{/if}
								</div>
							</button>
						{/each}
						{#if displaySideA.length === 0 && !loading}
							<div class="empty-side-note">No buildings mapped on {sideALabel} side</div>
						{/if}
					</div>

					<!-- MIDDLE ROADWAY -->
					<div
						class="roadway"
						class:safety-road={lens === 'safety'}
						class:safety-warn={lens === 'safety' && blockRoadSafety.level === 'warn'}
						class:safety-high={lens === 'safety' && blockRoadSafety.level === 'high'}
						class:safety-fatal={lens === 'safety' && blockRoadSafety.level === 'fatal'}
						class:safety-corridor={lens === 'safety' && blockRoadSafety.isCorridor}
					>
						{#if spatialNav.turnLeft}
							<a
								href={navTargetHref(spatialNav.turnLeft)}
								class="cross-end left clickable"
								class:corner-warn={leftCornerSafety?.level === 'warn'}
								class:corner-high={leftCornerSafety?.level === 'high'}
								class:corner-fatal={leftCornerSafety?.level === 'fatal'}
								onmouseenter={() => primeNavTarget(spatialNav.turnLeft!)}
								title={leftCornerSafety ? leftCornerSafety.title : `Turn onto ${spatialNav.turnLeft.streetName} (${spatialNav.turnLeft.between})`}
							>
								<em class="compass-tag">{leftCompass}</em>
								<span>{endALabel}</span>
								{#if leftCornerSafety?.badge}
									<b class="corner-pill level-{leftCornerSafety.level}">{leftCornerSafety.badge}</b>
								{/if}
							</a>
						{:else}
							<div
								class="cross-end left"
								class:corner-warn={leftCornerSafety?.level === 'warn'}
								class:corner-high={leftCornerSafety?.level === 'high'}
								class:corner-fatal={leftCornerSafety?.level === 'fatal'}
								title={leftCornerSafety?.title}
							>
								<em class="compass-tag">{leftCompass}</em>
								<span>{endALabel}</span>
								{#if leftCornerSafety?.badge}
									<b class="corner-pill level-{leftCornerSafety.level}">{leftCornerSafety.badge}</b>
								{/if}
							</div>
						{/if}

						<div class="road-center">
							<span class="road-name">{segment.streetName.toUpperCase()}</span>
							{#if lens === 'safety' && blockRoadSafety.summary}
								<span class="road-safety-stat level-{blockRoadSafety.level}">{blockRoadSafety.summary}</span>
							{:else}
								<span class="road-len">{Math.round(segment.lengthM * 3.28084)} ft</span>
							{/if}
						</div>

						{#if spatialNav.turnRight}
							<a
								href={navTargetHref(spatialNav.turnRight)}
								class="cross-end right clickable"
								class:corner-warn={rightCornerSafety?.level === 'warn'}
								class:corner-high={rightCornerSafety?.level === 'high'}
								class:corner-fatal={rightCornerSafety?.level === 'fatal'}
								onmouseenter={() => primeNavTarget(spatialNav.turnRight!)}
								title={rightCornerSafety ? rightCornerSafety.title : `Turn onto ${spatialNav.turnRight.streetName} (${spatialNav.turnRight.between})`}
							>
								{#if rightCornerSafety?.badge}
									<b class="corner-pill level-{rightCornerSafety.level}">{rightCornerSafety.badge}</b>
								{/if}
								<span>{endBLabel}</span>
								<em class="compass-tag">{rightCompass}</em>
							</a>
						{:else}
							<div
								class="cross-end right"
								class:corner-warn={rightCornerSafety?.level === 'warn'}
								class:corner-high={rightCornerSafety?.level === 'high'}
								class:corner-fatal={rightCornerSafety?.level === 'fatal'}
								title={rightCornerSafety?.title}
							>
								{#if rightCornerSafety?.badge}
									<b class="corner-pill level-{rightCornerSafety.level}">{rightCornerSafety.badge}</b>
								{/if}
								<span>{endBLabel}</span>
								<em class="compass-tag">{rightCompass}</em>
							</div>
						{/if}
					</div>

					<!-- BOTTOM SIDEWALK (Side B: South or East) -->
					<div class="lots-track bottom-track">
						{#each displaySideB as lot (lot.id)}
							{@const widthPct = Math.max(0.8, (lot.x1 - lot.x0) * 100)}
							{@const leftPct = lot.x0 * 100}
							{@const isSel = activeLot?.id === lot.id}
							{@const isNarrow = widthPct < 3.6}
							{@const isOtherCluster = Boolean(lot.clusterId && lot.clusterId !== clusterId)}
							{@const lotCtx = getLotContext(lot)}
							{@const sfCat = classifyLotStorefront(lot, lotCtx)}
							{@const honorKind = lotHonor(lot, lotCtx)}
							{@const extraActiveCount = Math.max(0, activeTenantCount(lotCtx) - 1)}
							{@const topTenant = lotCtx.tenants[0] ?? null}
							{@const lotOpening = getLotOpening(lot)}
							{@const lotClosing = getLotClosing(lot)}
							{@const lotListing = getLotListing(lot)}
							{@const isReopened = lotOpening?.kind === 'reopened'}
							{@const isClosedLive = Boolean(lotClosing)}
							{@const isRedev = isRedevOpening(lotOpening)}
							{@const yrStreak = !isViewingNow && selectedYear < latestAvailYear ? lotStreakAtYear(lot, selectedYear) : lotCtx.vacantYears}
							{@const isChronic = lot.vacantCount > 0 && yrStreak >= 3 && !isReopened && !isRedev && !isClosedLive}
							{@const flipState = flippedByLotId.get(lot.id) ?? null}
							<button
								type="button"
								class="lot-bldg bottom-bldg kind-{lot.kind} sfcat-{sfCat}"
								class:selected={isSel}
								class:corner={lot.isCorner}
								class:narrow={isNarrow}
								class:is-honor={Boolean(honorKind)}
								class:chronic={lens === 'storefronts' && isChronic && !lotOpening}
								class:has-filing={lens === 'storefronts' && Boolean(lotOpening && !isReopened && !isRedev)}
								class:is-reopened={lens === 'storefronts' && isReopened}
								class:is-closed-live={lens === 'storefronts' && isClosedLive}
								class:is-redev={lens === 'storefronts' && isRedev}
								class:flip-emptied={lens === 'storefronts' && flipState === 'emptied'}
								class:flip-filled={lens === 'storefronts' && flipState === 'filled'}
								class:spot-dim={lens !== 'safety' && ((spotlight !== null && !lotMatchesSpotlight(lot, spotlight)) || (spotlight === null && lens === 'dining' && !isLotDining(lot)))}
								class:spot-hit={lens !== 'safety' && ((spotlight !== null && lotMatchesSpotlight(lot, spotlight)) || (spotlight === null && lens === 'dining' && isLotDining(lot)))}
								style="left:{leftPct}%; width:{widthPct}%; height:{bldgHeight(lot.floors)}px"
								title="{lot.address}{isReopened && lotOpening ? ` · Reopened since ${dofYear}: ${lotOpening.label} (${lotOpening.detail})` : isClosedLive && lotClosing ? ` · ${lotClosing.kind === 'evicted' ? 'Evicted' : 'Closed'} since ${dofYear}: ${lotClosing.label} (${lotClosing.detail})` : isRedev && lotOpening ? ` · ${lotOpening.label}: ${lotOpening.detail}` : lotOpening ? ` · Post-${dofYear} ${lotOpening.sources.join('+')}: ${lotOpening.label} (${lotOpening.detail})` : topTenant ? ` · ${honorKind ? '★ ' : ''}${tenantChipLabel(topTenant, lot)}${extraActiveCount > 0 ? ` (+${extraActiveCount})` : ''}` : ''}{isChronic ? ` · Vacant ${yrStreak} yrs` : ''} · {lot.frontFt}ft · {lot.floors}F · {kindBadge(lot)}"
								onmouseenter={() => handleLotHover(lot)}
								onpointerdown={() => warmLotFull(lot)}
								onmouseleave={handleLotLeave}
								onfocus={() => handleLotHover(lot)}
								onblur={handleLotLeave}
								onclick={() => openBuilding(lot)}
							>
								<div class="ground-floor">
									{#if lens === 'safety'}
										<span class="gf-res full"></span>
									{:else if sfCat === 'mixed'}
										{@const sfTot = Math.max(1, lot.occupiedCount + lot.vacantCount)}
										{@const occPct = (lot.occupiedCount / sfTot) * 100}
										<span class={lotCtx.tenants.some(isFoodTenant) ? 'gf-dining' : 'gf-occ'} style="width:{occPct}%"></span>
										<span class="gf-vac" style="width:{100 - occPct}%"></span>
									{:else if sfCat === 'vacant'}
										<span class="gf-vac full"></span>
									{:else if sfCat === 'dining'}
										<span class="gf-dining full" class:is-honor={Boolean(honorKind)}></span>
									{:else if sfCat === 'retail'}
										<span class="gf-occ full"></span>
									{:else}
										<span class="gf-res full"></span>
									{/if}
								</div>

								<div class="bldg-body">
									{#if isOtherCluster}
										<span class="other-dot" title="Across cluster border"></span>
									{/if}
									{#if lens === 'storefronts' && flipState && widthPct >= 3.6}
										<span class="flip-pill {flipState}" title="{flipState === 'emptied' ? 'Went vacant' : 'Filled'} in {formatStopLabel(selectedYear)}">
											{flipState === 'emptied' ? '+EMPTY' : 'FILLED'}
										</span>
									{:else if lens === 'storefronts' && lotClosing && widthPct >= 3.6}
										<span class="filing-badge closed" title="{lotClosing.detail}">
											{lotClosing.kind === 'evicted' ? 'EVICT' : 'CLOSED'}
										</span>
									{:else if lens === 'storefronts' && lotOpening && widthPct >= 3.6}
										<span class="filing-badge" class:reopened={isReopened} class:redev={isRedev} title="{isReopened ? 'Verified open' : isRedev ? lotOpening.detail : lotOpening.sources.join(' + ')}: {lotOpening.label}">
											{openingShortTag(lotOpening)}
										</span>
									{:else if lens === 'storefronts' && lotListing && widthPct >= 3.6}
										<span class="filing-badge lease" title="Active retail lease: {formatListingShort(lotListing)} ({lotListing.broker || 'Public broker listing'})">
											LEASE
										</span>
									{:else if lens === 'storefronts' && isChronic && widthPct >= 2.2}
										<span class="age-pill" title="Empty {yrStreak} consecutive years">{yrStreak}y</span>
									{:else if lens !== 'safety' && honorKind && widthPct >= 2.6}
										<span class="honor-star" title="Michelin / James Beard">★</span>
									{/if}
									<span class="bldg-num">{shortLabel(lot)}</span>
									{#if lens === 'storefronts' && lotClosing && widthPct >= 4.4}
										<span class="bldg-tenant closed-live">{lotClosing.label}</span>
									{:else if lens === 'storefronts' && lotOpening && widthPct >= 4.4}
										<span class="bldg-tenant" class:filing={!isReopened && !isRedev} class:reopened={isReopened} class:redev={isRedev}>{lotOpening.label}</span>
									{:else if topTenant && widthPct >= 4.4}
										<span class="bldg-tenant" class:is-honor={Boolean(honorKind)} class:former={topTenant.status === 'former' || lot.kind === 'vacant'}>
											{topTenant.name}{#if extraActiveCount > 0 && widthPct >= 7.5} +{extraActiveCount}{/if}
										</span>
									{:else if !isNarrow}
										<span class="bldg-meta">{lot.isCorner ? shortStreet(lot) : `${lot.floors}F`}</span>
									{/if}
								</div>
							</button>
						{/each}
						{#if displaySideB.length === 0 && !loading}
							<div class="empty-side-note">No buildings mapped on {sideBLabel} side</div>
						{/if}
					</div>

					<!-- BOTTOM SIDEWALK (Side B: South or East) -->
					<div class="side-banner bottom">
						<span>{sideBLabel} Side · {segment.streetName}{#if !isViewingNow && lens === 'storefronts'} · {selectedYear}{/if}</span>
						<span>
							{displaySideB.length} bldgs{#if lens === 'storefronts'} · {displaySideB.reduce((s, l) => s + l.vacantCount, 0)}/{displaySideB.reduce((s, l) => s + l.vacantCount + l.occupiedCount, 0)} vacant{/if}
						</span>
					</div>
				</div>
			</div>

			{#if spatialNav.left || spatialNav.right}
				{@const rightSafety = navArrowSafety(spatialNav.right)}
				<div class="side-rail">
					{#if spatialNav.right}
						<a
							href={navTargetHref(spatialNav.right)}
							onmouseenter={() => primeNavTarget(spatialNav.right!)}
							class="side-arrow right safety-{rightSafety.level}"
							aria-label="Next block: {spatialNav.right.streetName} ({spatialNav.right.between})"
							title="{spatialNav.right.streetName} ({spatialNav.right.between}){rightSafety.note} →"
						>
							<span>→</span>
							<em class="side-tip">{spatialNav.right.between}{rightSafety.note}</em>
						</a>
					{/if}
				</div>
			{/if}
		</div>

		{#if spatialNav.down}
			{@const downSafety = navArrowSafety(spatialNav.down)}
			<div class="edge-row bottom-edge">
				<a
					href={navTargetHref(spatialNav.down)}
					onmouseenter={() => primeNavTarget(spatialNav.down!)}
					class="edge-link safety-{downSafety.level}"
					title="Step down to {spatialNav.down.streetName} ({spatialNav.down.between}){downSafety.note}"
				>
					<span class="el-arr">↓</span>
					<span>{spatialNav.down.streetName}</span>
					{#if downSafety.level !== 'safe'}<i class="nav-sdot level-{downSafety.level}" aria-hidden="true"></i>{/if}
				</a>
			</div>
		{/if}
	</div>

	<!-- ⏳ Block Time Machine: Playable 2019–Now Street History Scrubber (Storefronts lens) -->
	{#if lens === 'storefronts' && timelineYears.length >= 2}
		<div class="time-machine" role="region" aria-label="Block vacancy time machine">
			<div class="tm-left">
				<button
					type="button"
					class="tm-play"
					class:playing={isPlaying}
					onclick={togglePlayback}
					title={isPlaying ? 'Pause block timeline' : 'Play storefront history timeline'}
				>
					{isPlaying ? '❚❚ Pause' : '▶ Time Machine'}
				</button>
				<div class="tm-years" role="tablist" aria-label="Select year">
					{#each dofTimelineYears as yr (yr)}
						<button
							type="button"
							role="tab"
							aria-selected={selectedYear === yr}
							class="tm-yr"
							class:active={selectedYear === yr}
							onclick={() => {
								stopPlayback();
								tmTouched = true;
								selectedYear = yr;
							}}
							title="Official NYC DOF {yr} annual landlord filings"
						>
							{yr}
						</button>
					{/each}
					{#if dofTimelineYears.length > 0 && postDofYears.length > 0}
						<span class="tm-sep" aria-hidden="true"></span>
					{/if}
					{#each postDofYears as yr (yr)}
						<button
							type="button"
							role="tab"
							aria-selected={selectedYear === yr}
							class="tm-yr is-est"
							class:active={selectedYear === yr}
							onclick={() => {
								stopPlayback();
								tmTouched = true;
								selectedYear = yr;
							}}
							title="DOF {latestAvailYear} baseline updated with verified {yr} openings, closings, and filings"
						>
							<i class="tm-est-dot" aria-hidden="true"></i>{yr} Est.
						</button>
					{/each}
				</div>
			</div>
			<div class="tm-stat" class:historical={!isViewingNow}>
				<strong>{formatStopLabel(selectedYear)}</strong>
				<span>
					{activeYearTotals.vac}/{activeYearTotals.tot} empty ({activeYearTotals.pct}%)
				</span>
				{#if activeYearDelta}
					<span
						class="tm-delta"
						class:better={activeYearDelta.vacDiff < 0}
						class:worse={activeYearDelta.vacDiff > 0}
					>
						{#if activeYearDelta.vacDiff < 0}
							↓ {Math.abs(activeYearDelta.vacDiff)} fewer empty vs {formatStopLabel(activeYearDelta.prevYear)}
						{:else if activeYearDelta.vacDiff > 0}
							↑ +{activeYearDelta.vacDiff} empty vs {formatStopLabel(activeYearDelta.prevYear)}
						{:else}
							Flat vs {formatStopLabel(activeYearDelta.prevYear)}
						{/if}
					</span>
				{/if}
				{#if selectedYear < latestStop}
					<button
						type="button"
						class="tm-reset"
						onclick={() => {
							stopPlayback();
							selectedYear = latestStop;
						}}
					>
						Back to {formatStopLabel(latestStop)}
					</button>
				{/if}
			</div>
		</div>
	{/if}
</section>

<style>
	.elevation-card {
		width: 100%;
		min-width: 0;
		padding: 10px 16px 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.time-machine {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 7px 10px;
		border-radius: var(--radius-sm);
		background: var(--page);
		border: 1px solid var(--rule);
	}

	.tm-left {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.tm-play {
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 4px 9px;
		border-radius: 5px;
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
	}

	.tm-play:hover,
	.tm-play.playing {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.tm-years {
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}

	.tm-sep {
		width: 1px;
		height: 14px;
		background: var(--line);
		margin: 0 4px;
		flex: none;
	}

	.tm-yr {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		border: 0;
		background: transparent;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--muted);
		padding: 3px 7px;
		border-radius: 4px;
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}

	.tm-yr:hover {
		background: var(--quiet);
		color: var(--ink);
	}

	.tm-yr.is-est {
		color: #0e6e48;
	}

	.tm-est-dot {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: #0e7c4f;
		display: inline-block;
	}

	.tm-yr.active {
		background: var(--ink);
		color: #ffffff;
		font-weight: 600;
	}

	.tm-yr.is-est.active .tm-est-dot {
		background: #4ade80;
	}

	.tm-stat {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	.tm-stat strong {
		color: var(--ink);
	}

	.tm-stat.historical strong {
		color: #e62217;
	}

	.tm-delta {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1.5px 6px;
		border-radius: 4px;
		background: var(--quiet);
		color: var(--muted);
	}

	.tm-delta.better {
		background: var(--green-bg);
		color: var(--green);
	}

	.tm-delta.worse {
		background: var(--red-bg);
		color: var(--red);
	}

	.lot-bldg.flip-emptied {
		box-shadow: 0 0 0 2px #d9381e;
		z-index: 4;
	}

	.lot-bldg.flip-filled {
		box-shadow: 0 0 0 2px #0e6e48;
		z-index: 4;
	}

	.flip-pill {
		position: absolute;
		top: 3px;
		right: 3px;
		font-family: var(--font-mono);
		font-size: 7.5px;
		font-weight: 700;
		letter-spacing: 0.04em;
		padding: 1px 3.5px;
		border-radius: 3px;
		line-height: 1.1;
		color: #ffffff;
	}

	.flip-pill.emptied {
		background: #d9381e;
	}

	.flip-pill.filled {
		background: #0e6e48;
	}

	.tm-reset {
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 4px;
		cursor: pointer;
	}

	.tm-reset:hover {
		border-color: var(--ink);
	}

	.elev-meta-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.elev-legend {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 6px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.leg-div {
		width: 1px;
		height: 12px;
		background: var(--line);
		margin: 0 3px;
		flex: none;
	}

	.leg {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.leg-btn {
		border: 1px solid transparent;
		background: transparent;
		color: var(--muted);
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 6px;
		border-radius: 4px;
		cursor: pointer;
		transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
	}

	.leg-btn:hover {
		background: var(--quiet);
		color: var(--ink);
	}

	.leg-btn.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.leg-btn.active .leg-cnt {
		color: rgba(255, 255, 255, 0.72);
	}

	.leg-btn.dimmed {
		opacity: 0.45;
	}

	.leg-cnt {
		font-style: normal;
		font-size: 9.5px;
		color: var(--muted-light);
	}

	.leg-clear {
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 2px 7px;
		border-radius: 4px;
		cursor: pointer;
	}

	.leg-clear:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.lot-bldg.spot-dim {
		opacity: 0.2;
		filter: saturate(0.25);
	}

	.lot-bldg.spot-hit {
		box-shadow: 0 0 0 1.5px rgba(17, 17, 17, 0.32);
		z-index: 3;
	}

	.sw {
		width: 10px;
		height: 7px;
		border-radius: 2px;
		display: inline-block;
	}

	.sw.vacant {
		background: var(--red);
	}

	.sw.chronic {
		background: #6b0f1a;
	}

	.sw.closed-live {
		background: repeating-linear-gradient(
			-45deg,
			#b42318 0px,
			#b42318 2px,
			#f5a49c 2px,
			#f5a49c 4px
		);
	}

	.sw.reopened {
		background: repeating-linear-gradient(
			-45deg,
			#16794b 0px,
			#16794b 2px,
			#78cfa3 2px,
			#78cfa3 4px
		);
	}

	.sw.redev {
		background: repeating-linear-gradient(
			-45deg,
			#475f78 0px,
			#475f78 2px,
			#b8c9db 2px,
			#b8c9db 4px
		);
	}

	.sw.filing {
		background: repeating-linear-gradient(
			-45deg,
			#b4690e 0px,
			#b4690e 2px,
			#f2c572 2px,
			#f2c572 4px
		);
	}

	.sw.occupied {
		background: var(--green);
	}

	.sw.dining {
		background: #c87a19;
	}

	.sw.honor {
		background: linear-gradient(135deg, #b45309 0%, #d97706 100%);
	}

	.sw.safety-ok {
		background: #2b2b28;
	}

	.sw.safety-warn {
		background: #d97706;
	}

	.sw.safety-high {
		background: #c81e1e;
	}

	.sw.safety-corridor {
		background: repeating-linear-gradient(
			90deg,
			#f59e0b 0px,
			#f59e0b 4px,
			#1c1c1a 4px,
			#1c1c1a 7px
		);
	}

	.sw.rentstab {
		background: #52525b;
	}

	.sw.mixed {
		background: linear-gradient(90deg, var(--green) 50%, var(--red) 50%);
	}

	.sw.residential {
		background: #e5e5e0;
		border: 1px solid #c8c8c0;
	}

	.sw.civic {
		background: #dce5ec;
		border: 1px solid #b5c6d4;
	}

	.pluto-status {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	/* Locked-height Live Readout Bar directly above the elevation — zero vertical reflow when scrubbing */
	.readout-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 46px;
		padding: 0 12px;
		background: var(--page);
		border: 1px solid var(--rule);
		border-radius: var(--radius-md);
		overflow: hidden;
		flex-wrap: nowrap;
	}

	.rb-left {
		display: flex;
		align-items: center;
		gap: 7px;
		flex: none;
	}

	.rb-side {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		background: var(--ink);
		color: #ffffff;
		padding: 2px 6px;
		border-radius: 3px;
	}

	.rb-addr {
		font-size: 13.5px;
		font-weight: 600;
		color: var(--ink);
		white-space: nowrap;
	}

	.rb-badge {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		padding: 1.5px 7px;
		border-radius: 4px;
		background: var(--quiet);
		color: var(--ink-soft);
		white-space: nowrap;
	}

	.rb-badge.kind-vacant {
		background: var(--red-bg);
		color: var(--red);
	}

	.rb-badge.kind-occupied {
		background: var(--green-bg);
		color: var(--green);
	}

	.rb-badge.kind-dining {
		background: #fff8eb;
		color: #92400e;
		border: 1px solid rgba(200, 122, 25, 0.32);
	}

	.rb-badge.kind-mixed {
		background: var(--amber-bg);
		color: var(--amber);
	}

	.rb-tag {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted);
		border: 1px solid var(--rule);
		padding: 1px 5px;
		border-radius: 3px;
	}

	.rb-mid {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		overflow: hidden;
	}

	.rb-facts {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rb-sfs {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: none;
	}

	.sf-chip {
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 1.5px 6px;
		border-radius: 4px;
		background: var(--green-bg);
		color: var(--green);
		white-space: nowrap;
	}

	.sf-chip.vacant {
		background: var(--red-bg);
		color: var(--red);
	}

	.sf-chip.filing {
		background: #fdf6e7;
		border: 1px solid #e7c27d;
		color: #7c4a03;
		font-weight: 600;
		max-width: 240px;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tenant-chip {
		font-family: var(--font-body);
		font-size: 11.5px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 4px;
		background: #ffffff;
		border: 1px solid var(--line);
		color: var(--ink);
		white-space: nowrap;
		max-width: 220px;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tenant-chip.former {
		border-style: dashed;
		color: var(--ink-soft);
		background: var(--page);
	}

	.sf-more {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.rb-idle {
		font-size: 12px;
		color: var(--muted);
	}

	.rb-cta {
		flex: none;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--muted);
		white-space: nowrap;
	}

	/* Whisper-quiet 4-way spatial wrapper around the street elevation */
	.spatial-wrap {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.edge-row {
		display: flex;
		justify-content: center;
	}

	.edge-link {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2px 10px;
		border-radius: 4px;
		text-decoration: none;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--muted);
		transition: color 0.12s ease, background 0.12s ease;
	}

	.edge-link:hover {
		color: var(--ink);
		background: var(--quiet);
	}

	.edge-link:hover .el-arr {
		color: var(--accent);
	}

	.el-arr {
		font-weight: 600;
		color: var(--muted-light);
		transition: color 0.12s ease;
	}

	.stage-row {
		display: flex;
		align-items: stretch;
		gap: 6px;
		min-width: 0;
	}

	.side-rail {
		flex: none;
		width: 28px;
		display: flex;
		align-items: center;
		justify-content: center;
		position: relative;
	}

	.side-arrow {
		position: relative;
		width: 28px;
		height: 44px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--panel);
		display: flex;
		align-items: center;
		justify-content: center;
		text-decoration: none;
		font-family: var(--font-mono);
		font-size: 13px;
		font-weight: 600;
		color: var(--muted);
		transition: color 0.12s ease, background 0.12s ease, border-color 0.12s ease;
	}

	.side-arrow:hover {
		color: var(--accent);
		border-color: var(--line);
		background: var(--quiet);
	}

	.side-tip {
		position: absolute;
		top: 50%;
		transform: translateY(-50%);
		font-style: normal;
		font-size: 10.5px;
		font-weight: 500;
		white-space: nowrap;
		background: var(--ink);
		color: #ffffff;
		padding: 3px 8px;
		border-radius: 4px;
		pointer-events: none;
		opacity: 0;
		transition: opacity 0.12s ease;
		z-index: 30;
	}

	.side-arrow.left .side-tip {
		left: 34px;
	}

	.side-arrow.right .side-tip {
		right: 34px;
	}

	.side-arrow:hover .side-tip,
	.side-arrow:focus-visible .side-tip {
		opacity: 1;
	}

	/* Full-width zero-scrollbar elevation container */
	.stage-box {
		flex: 1;
		min-width: 0;
		background: #fafaf9;
		border: 1px solid var(--rule);
		border-radius: var(--radius-md);
		overflow: hidden;
	}

	.street-stage {
		width: 100%;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
	}

	.side-banner {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}

	.side-banner.top {
		margin-bottom: 6px;
	}

	.side-banner.bottom {
		margin-top: 6px;
	}

	.lots-track {
		position: relative;
		width: 100%;
		height: 106px;
	}

	.empty-side-note {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: var(--muted);
	}

	.lot-bldg {
		position: absolute;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		padding: 0;
		border: 1px solid #d4d4ce;
		background: #ffffff;
		cursor: pointer;
		overflow: hidden;
		transition: border-color 0.08s ease, box-shadow 0.08s ease;
		color: var(--ink);
		font-family: var(--font-body);
	}

	.top-bldg {
		bottom: 0;
		border-radius: 3px 3px 1px 1px;
	}

	.bottom-bldg {
		top: 0;
		border-radius: 1px 1px 3px 3px;
	}

	.lot-bldg:hover,
	.lot-bldg.selected {
		z-index: 15;
		border-color: var(--ink);
		box-shadow: 0 0 0 2px var(--accent);
	}

	.lot-bldg.kind-residential {
		background: #f3f3ef;
		border-color: #dadad4;
	}

	.lot-bldg.kind-civic {
		background: #e9eff4;
		border-color: #c2d1de;
	}

	.lot-bldg.kind-park {
		background: #e9f3ec;
		border-color: #bfd9c7;
	}

	.lot-bldg.kind-commercial {
		background: #efefec;
		border-color: #cfcfc8;
	}

	.lot-bldg.kind-vacant {
		background: #fff9f8;
		border-color: #ebb5aa;
	}

	.lot-bldg.kind-occupied {
		background: #f7fcf9;
		border-color: #b4dfc7;
	}

	.lot-bldg.sfcat-dining {
		background: #fffcf6;
		border-color: #e6c697;
	}

	.lot-bldg.sfcat-dining.is-honor {
		background: #fffaf0;
		border-color: #c97a16;
	}

	.lot-bldg.sfcat-retail {
		background: #f7fcf9;
		border-color: #b4dfc7;
	}

	.lot-bldg.kind-mixed {
		background: #ffffff;
		border-color: #c6c6be;
	}

	/* Safety lens: mute building storefront colors so red strictly means crash danger */
	.is-safety-lens .lot-bldg {
		background: #f3f3ef;
		border-color: #dadad4;
	}

	.is-safety-lens .lot-bldg:hover,
	.is-safety-lens .lot-bldg.selected {
		background: #ffffff;
		border-color: var(--ink);
	}

	.is-dining-lens .lot-bldg.is-honor {
		box-shadow: inset 0 0 0 1px rgba(180, 83, 9, 0.35);
	}

	.lot-bldg.corner {
		border-style: dashed;
	}

	.bldg-body {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 2px 1px;
		min-height: 0;
		position: relative;
	}

	.other-dot {
		position: absolute;
		top: 2px;
		right: 2px;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--accent);
	}

	.bldg-num {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		line-height: 1.1;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}

	.lot-bldg.narrow .bldg-num {
		font-size: 8.5px;
		letter-spacing: -0.05em;
	}

	.bldg-meta {
		font-family: var(--font-mono);
		font-size: 8.5px;
		color: var(--muted-light);
		line-height: 1.1;
		margin-top: 2px;
	}

	.bldg-tenant {
		font-family: var(--font-body);
		font-size: 9px;
		font-weight: 500;
		color: var(--ink-soft);
		line-height: 1.15;
		margin-top: 2px;
		max-width: 92%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bldg-tenant.former {
		font-style: italic;
		color: var(--muted);
	}

	.bldg-tenant.filing {
		color: #7c4a03;
		font-weight: 600;
	}

	.bldg-tenant.reopened {
		color: var(--green);
		font-weight: 600;
	}

	.bldg-tenant.redev {
		color: #354f69;
		font-weight: 600;
	}

	.bldg-tenant.is-honor {
		color: #92400e;
		font-weight: 600;
	}

	.honor-star {
		position: absolute;
		top: 2px;
		right: 3px;
		font-size: 8.5px;
		line-height: 1;
		color: #b45309;
		pointer-events: none;
	}

	.tenant-chip.is-honor {
		background: #fff8eb;
		border-color: #e6c387;
		color: #92400e;
		font-weight: 600;
	}

	.ground-floor {
		flex: none;
		height: 10px;
		width: 100%;
		display: flex;
	}

	.gf-occ {
		display: block;
		height: 100%;
		background: var(--green);
	}

	.gf-dining {
		display: block;
		height: 100%;
		background: #c87a19;
	}

	.gf-dining.is-honor {
		background: linear-gradient(90deg, #b45309 0%, #d97706 100%);
	}

	.gf-vac {
		display: block;
		height: 100%;
		background: repeating-linear-gradient(
			-45deg,
			var(--red) 0px,
			var(--red) 2.5px,
			#b92b15 2.5px,
			#b92b15 4.5px
		);
	}

	.lot-bldg.chronic .gf-vac {
		background: repeating-linear-gradient(
			-45deg,
			#7a111d 0px,
			#7a111d 2.5px,
			#520b14 2.5px,
			#520b14 4.5px
		);
	}

	.lot-bldg.chronic {
		border-color: #7a111d;
		background: repeating-linear-gradient(
			-45deg,
			#fdf2f2 0px,
			#fdf2f2 6px,
			#fae5e6 6px,
			#fae5e6 12px
		);
	}

	.lot-bldg.is-reopened {
		background: #f2fbf6;
		border-color: #2f9b69;
	}

	.lot-bldg.is-reopened .gf-vac {
		background: repeating-linear-gradient(
			-45deg,
			#16794b 0px,
			#16794b 2.5px,
			#6ec79a 2.5px,
			#6ec79a 5px
		);
	}

	.filing-badge.reopened {
		background: var(--green);
		color: #ffffff;
	}

	.filing-badge.closed {
		background: #c4281c;
		color: #ffffff;
	}

	.filing-badge.lease {
		background: #b45309;
		color: #ffffff;
	}

	.lot-bldg.is-closed-live {
		background: #fff5f5;
		border-color: #c4281c;
	}

	.rb-badge.kind-reopened {
		background: var(--green-bg);
		color: var(--green);
		border: 1px solid rgba(22, 121, 75, 0.3);
	}

	.rb-badge.kind-closed {
		background: #fef2f2;
		color: #b42318;
		border: 1px solid rgba(180, 35, 24, 0.32);
	}

	.sf-chip.reopened {
		background: var(--green-bg);
		color: var(--green);
		border-color: rgba(22, 121, 75, 0.32);
		font-weight: 600;
	}

	.sf-chip.closed-live {
		background: #fef2f2;
		color: #b42318;
		border-color: rgba(180, 35, 24, 0.34);
		font-weight: 600;
	}

	.bldg-tenant.closed-live {
		color: #b42318;
		font-weight: 600;
	}

	.sw.closed-live {
		background: #c4281c;
		box-shadow: inset 0 0 0 1px #7a111d;
	}

	.sf-chip.baseline {
		background: var(--quiet);
		color: var(--muted);
		border-color: var(--rule);
		text-decoration: line-through;
		text-decoration-color: rgba(107, 107, 102, 0.45);
	}

	.lot-bldg.is-redev {
		background: #f4f7fa;
		border-color: #7c95ae;
	}

	.lot-bldg.is-redev .gf-vac {
		background: repeating-linear-gradient(
			-45deg,
			#475f78 0px,
			#475f78 2.5px,
			#b3c5d8 2.5px,
			#b3c5d8 5px
		);
	}

	.filing-badge.redev {
		background: #354f69;
		color: #ffffff;
	}

	.rb-badge.kind-redev {
		background: #eef3f8;
		color: #354f69;
		border: 1px solid #bfd0e0;
	}

	.rb-badge.kind-lease {
		background: #fffbeb;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.38);
	}

	.sf-chip.redev {
		background: #eef3f8;
		color: #354f69;
		border-color: #bfd0e0;
		font-weight: 600;
	}

	.lot-bldg.has-filing {
		background: #fffcf5;
		border-color: #d9a756;
	}

	.lot-bldg.has-filing .gf-vac {
		background: repeating-linear-gradient(
			-45deg,
			#b4690e 0px,
			#b4690e 2.5px,
			#f0c06d 2.5px,
			#f0c06d 5px
		);
	}

	.filing-badge {
		position: absolute;
		top: 3px;
		right: 3px;
		font-family: var(--font-mono);
		font-size: 7px;
		font-weight: 700;
		letter-spacing: 0.03em;
		line-height: 1;
		padding: 1.5px 3.5px;
		border-radius: 2.5px;
		background: #9a5708;
		color: #ffffff;
		pointer-events: none;
	}

	.age-pill {
		position: absolute;
		top: 3px;
		right: 3px;
		font-family: var(--font-mono);
		font-size: 7.5px;
		font-weight: 600;
		line-height: 1;
		padding: 1.5px 3px;
		border-radius: 2.5px;
		background: #6b0f1a;
		color: #ffffff;
		pointer-events: none;
	}

	.gf-res {
		display: block;
		height: 100%;
		background: #e5e5e0;
	}

	.gf-occ.full,
	.gf-dining.full,
	.gf-vac.full,
	.gf-res.full {
		width: 100%;
	}

	/* Clean Architectural Roadway */
	.roadway {
		position: relative;
		height: 34px;
		margin: 4px 0;
		background: #1c1c1a;
		border-radius: 5px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 12px;
		color: #f4f4f2;
		overflow: hidden;
	}

	.roadway.safety-warn {
		background: #382817;
		box-shadow: inset 0 0 0 1px rgba(245, 158, 11, 0.45);
	}

	.roadway.safety-high {
		background: #471717;
		box-shadow: inset 0 0 0 1px rgba(239, 68, 68, 0.55);
	}

	.roadway.safety-fatal {
		background: #591114;
		box-shadow: inset 0 0 0 1.5px rgba(248, 113, 113, 0.72);
	}

	.roadway.safety-corridor::before {
		border-top: 2px dashed rgba(251, 191, 36, 0.65);
	}

	.roadway.safety-warn .cross-end,
	.roadway.safety-warn .road-center {
		background: #382817;
	}

	.roadway.safety-high .cross-end,
	.roadway.safety-high .road-center {
		background: #471717;
	}

	.roadway.safety-fatal .cross-end,
	.roadway.safety-fatal .road-center {
		background: #591114;
	}

	.corner-pill {
		font-family: var(--font-mono);
		font-size: 9px;
		font-weight: 700;
		padding: 1.5px 5px;
		border-radius: 3px;
		line-height: 1.1;
		white-space: nowrap;
	}

	.corner-pill.level-warn {
		background: #d97706;
		color: #ffffff;
	}

	.corner-pill.level-high,
	.corner-pill.level-fatal {
		background: #dc2626;
		color: #ffffff;
	}

	.road-safety-stat {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #a8a8a0;
	}

	.road-safety-stat.level-warn {
		color: #fcd34d;
	}

	.road-safety-stat.level-high,
	.road-safety-stat.level-fatal {
		color: #fca5a5;
	}

	.nav-sdot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		display: inline-block;
	}

	.nav-sdot.level-warn {
		background: #d97706;
	}

	.nav-sdot.level-high,
	.nav-sdot.level-fatal {
		background: #dc2626;
	}

	.side-arrow.safety-warn {
		border-color: rgba(217, 119, 6, 0.55);
		color: #b45309;
	}

	.side-arrow.safety-high,
	.side-arrow.safety-fatal {
		border-color: rgba(220, 38, 38, 0.6);
		color: #b91c1c;
	}

	.roadway::before {
		content: '';
		position: absolute;
		left: 110px;
		right: 110px;
		top: 50%;
		border-top: 1px dashed rgba(255, 255, 255, 0.22);
		pointer-events: none;
	}

	.cross-end {
		position: relative;
		z-index: 2;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: #1c1c1a;
		padding: 0 6px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: #d4d4ce;
		text-decoration: none;
	}

	.cross-end.clickable {
		color: #ffffff;
		border-radius: 3px;
		transition: color 0.12s ease;
	}

	.cross-end.clickable:hover {
		color: var(--accent);
		text-decoration: underline;
		text-underline-offset: 3px;
	}

	.compass-tag {
		font-style: normal;
		font-size: 9px;
		font-weight: 700;
		padding: 1px 4.5px;
		border-radius: 3px;
		background: rgba(255, 255, 255, 0.16);
		color: rgba(255, 255, 255, 0.85);
		letter-spacing: 0.04em;
	}

	.road-center {
		position: relative;
		z-index: 2;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		background: #1c1c1a;
		padding: 0 10px;
	}

	.road-name {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.1em;
		color: #ffffff;
	}

	.road-len {
		font-family: var(--font-mono);
		font-size: 10px;
		color: #8e8e88;
	}

	@media (max-width: 900px) {
		.readout-bar {
			height: auto;
			min-height: 46px;
			padding: 7px 12px;
			flex-wrap: wrap;
		}
		.rb-left {
			flex: 1 1 auto;
			min-width: 0;
			flex-wrap: wrap;
			row-gap: 4px;
		}
		.rb-mid {
			order: 3;
			flex-basis: 100%;
			flex-wrap: wrap;
			row-gap: 6px;
		}
		.rb-sfs {
			flex: 0 1 auto;
			min-width: 0;
			flex-wrap: wrap;
		}
	}

	/* Phone widths: the roadway (W cross street · name · length · E cross street) must fit the stage. */
	@media (max-width: 600px) {
		.roadway {
			padding: 0 6px;
			gap: 4px;
		}
		.roadway > * {
			min-width: 0;
		}
		.cross-end {
			padding: 0 3px;
			gap: 3px;
			max-width: 34%;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.road-center {
			padding: 0 4px;
			min-width: 0;
			overflow: hidden;
		}
		.road-name {
			letter-spacing: 0.04em;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.road-len {
			display: none;
		}
	}
</style>
