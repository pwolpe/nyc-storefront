<script lang="ts">
	import { onMount } from 'svelte';
	import type { PageData } from './$types';
	import type { ClusterProps, OldestShedsFile } from '$lib/types';
	import { pct, numFmt, deltaPts, deltaTone, signedNum } from '$lib/format';
	import { formatShedAge } from '$lib/buildingSignals';
	import { computeCurrentCityState } from '$lib/currentCityState';
	import { getLivePeriodLabels } from '$lib/currentVacancy';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { clusterHref } from '$lib/urls';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();

	const clusterById = $derived.by(() => {
		const m = new Map<string, ClusterProps>();
		for (const f of data.clustersData.clusters.features) {
			m.set(f.properties.id, f.properties);
		}
		return m;
	});

	function clusterUrlById(id: string): string {
		const c = clusterById.get(id);
		return clusterHref(c ?? { id });
	}

	const livePulse = $derived(liveSignals.livePulse);
	const cityState = $derived(computeCurrentCityState(data.clustersData, livePulse));

	let oldestSheds = $state<OldestShedsFile | null>(null);
	let shedBoro = $state<string>('All');
	let showAllSheds = $state(false);

	onMount(() => {
		void liveSignals.ensurePulse();
		void fetch('/data/nyc-oldest-sheds.json')
			.then((r) => (r.ok ? r.json() : null))
			.then((d: OldestShedsFile | null) => {
				if (d?.sheds) oldestSheds = d;
			})
			.catch(() => {});
	});

	const shedBoros = $derived.by(() => {
		const list = oldestSheds?.sheds ?? [];
		const counts = new Map<string, number>();
		for (const s of list) counts.set(s.borough, (counts.get(s.borough) || 0) + 1);
		return [...counts.entries()].sort((a, b) => b[1] - a[1]);
	});

	const visibleSheds = $derived.by(() => {
		const list = oldestSheds?.sheds ?? [];
		const filtered = shedBoro === 'All' ? list : list.filter((s) => s.borough === shedBoro);
		return showAllSheds ? filtered.slice(0, 40) : filtered.slice(0, 12);
	});

	const comp = $derived(data.comptroller);
	const corridorCtx = $derived(data.corridorContext);
	const bidSummary = $derived(corridorCtx?.bidSummary ?? null);
	const transitTiers = $derived(corridorCtx?.transitRecoveryTiers ?? []);
	const vzSummary = $derived(corridorCtx?.visionZeroSummary ?? null);
	const maxTransitRate = $derived(Math.max(0.15, ...transitTiers.map((t) => t.rate)));
	const maxVzBoroShare = $derived(
		Math.max(50, ...(vzSummary?.boroughs.map((b) => b.sharePct) ?? [50]))
	);

	function shortStreet(s: string): string {
		return s
			.replace(/\bFranklin D\.?\s*Roosevelt Drive\b/gi, 'FDR Dr')
			.replace(/\bBoulevard\b/g, 'Blvd')
			.replace(/\bAvenue\b/g, 'Ave')
			.replace(/\bStreet\b/g, 'St')
			.replace(/\bParkway\b/g, 'Pkwy')
			.replace(/\bExpressway\b/g, 'Expy')
			.replace(/\bDrive\b/g, 'Dr')
			.replace(/\bRoad\b/g, 'Rd');
	}
	const cityRate = $derived(cityState.currentRate);
	const dofHistory = $derived(data.clustersData.meta.dofHistory ?? []);
	const latestDofYear = $derived(cityState.dofYear);
	const liveLabels = $derived(getLivePeriodLabels(latestDofYear));
	const firstDofYear = $derived(dofHistory[0]?.year ?? latestDofYear - 4);

	// Quarter selector for interactive chart hover
	let hoveredQIdx = $state<number | null>(null);
	let hoveredFlowIdx = $state<number | null>(null);

	// Controls for the enhanced Storefront Change chart
	type FlowScope = 'Citywide' | 'Manhattan' | 'Brooklyn' | 'Queens' | 'Bronx' | 'Staten Island';
	type FlowMode = 'net' | 'flow';
	type FlowSegment = 'all' | 'smallBiz' | 'chains';

	const FLOW_SCOPES: FlowScope[] = ['Citywide', 'Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'];
	let flowScope = $state<FlowScope>('Citywide');
	let flowMode = $state<FlowMode>('net');
	let flowSegment = $state<FlowSegment>('all');

	// Toggleable series on the multi-quarter line chart
	const SERIES = [
		{ key: 'Citywide', label: 'Citywide', color: '#111111', width: 2.4 },
		{ key: 'Manhattan', label: 'Manhattan', color: '#c4281c', width: 1.7 },
		{ key: 'Brooklyn', label: 'Brooklyn', color: '#d97706', width: 1.6 },
		{ key: 'Queens', label: 'Queens', color: '#2563eb', width: 1.6 },
		{ key: 'Bronx', label: 'Bronx', color: '#0e6e48', width: 1.5 },
		{ key: 'Staten Island', label: 'S.I.', color: '#7c3aed', width: 1.5 }
	] as const;

	let visibleSeries = $state<Record<string, boolean>>({
		Citywide: true,
		Manhattan: true,
		Brooklyn: true,
		Queens: true,
		Bronx: true,
		'Staten Island': false
	});

	function toggleSeries(key: string) {
		const activeCount = Object.values(visibleSeries).filter(Boolean).length;
		if (visibleSeries[key] && activeCount <= 1) return;
		visibleSeries = { ...visibleSeries, [key]: !visibleSeries[key] };
	}

	const quarters = $derived(comp?.quarters ?? []);
	const flowQuarters = $derived(quarters.filter((q) => q.netChange !== null));
	const latest = $derived(comp?.headline ?? null);
	const priorQ = $derived(quarters.length >= 2 ? quarters[quarters.length - 2] : null);

	const openingsDiff = $derived(
		latest?.openings != null && priorQ?.openings != null ? latest.openings - priorQ.openings : null
	);
	const closingsDiff = $derived(
		latest?.closings != null && priorQ?.closings != null ? latest.closings - priorQ.closings : null
	);

	// SVG geometry for 13-quarter vacancy chart
	const LINE_W = 580;
	const LINE_H = 228;
	const L_PAD = { top: 16, right: 18, bottom: 28, left: 42 };

	const lineChart = $derived.by(() => {
		if (quarters.length < 2) return null;
		const activeKeys = SERIES.filter((s) => visibleSeries[s.key]).map((s) => s.key);
		const vals: number[] = [];
		for (const q of quarters) {
			for (const k of activeKeys) {
				const v = k === 'Citywide' ? q.vacancyRate : q.boroughs[k];
				if (typeof v === 'number') vals.push(v);
			}
		}
		const rawMin = Math.min(...vals);
		const rawMax = Math.max(...vals);
		const minY = Math.max(0, Math.floor((rawMin - 0.008) * 100) / 100);
		const maxY = Math.ceil((rawMax + 0.008) * 100) / 100;
		const spanY = Math.max(0.02, maxY - minY);
		const plotW = LINE_W - L_PAD.left - L_PAD.right;
		const plotH = LINE_H - L_PAD.top - L_PAD.bottom;

		const xOf = (i: number) => L_PAD.left + (i / (quarters.length - 1)) * plotW;
		const yOf = (v: number) => L_PAD.top + (1 - (v - minY) / spanY) * plotH;

		const yTicks: number[] = [];
		const step = spanY <= 0.06 ? 0.01 : 0.02;
		for (let t = Math.ceil(minY / step) * step; t <= maxY + 1e-6; t += step) {
			yTicks.push(Math.round(t * 1000) / 1000);
		}

		const paths = SERIES.filter((s) => visibleSeries[s.key]).map((s) => {
			const pts = quarters.map((q, i) => {
				const v = s.key === 'Citywide' ? q.vacancyRate : q.boroughs[s.key];
				return { x: xOf(i), y: yOf(v), v, q: q.quarter };
			});
			const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
			return { ...s, pts, d };
		});

		return { minY, maxY, xOf, yOf, yTicks, paths };
	});

	const activeQ = $derived(
		hoveredQIdx !== null && quarters[hoveredQIdx] ? quarters[hoveredQIdx] : latest
	);

	// SVG geometry for Net Storefront Change / Openings vs. Closings bar chart
	const BAR_W = 460;
	const BAR_H = 216;
	const B_PAD = { top: 18, right: 16, bottom: 26, left: 44 };

	// Annual borough-level DOF net change (fewer empty = positive, more empty = negative) from bundled 349 clusters
	const boroughAnnualFlows = $derived.by(() => {
		const byBoro = new Map<string, Map<number, { total: number; vacant: number; occupied: number }>>();
		for (const f of data.clustersData.clusters.features) {
			const c = f.properties;
			if (!byBoro.has(c.borough)) byBoro.set(c.borough, new Map());
			const ym = byBoro.get(c.borough)!;
			for (const h of c.history ?? []) {
				const cur = ym.get(h.year) ?? { total: 0, vacant: 0, occupied: 0 };
				cur.total += h.total;
				cur.vacant += h.vacant;
				cur.occupied += Math.max(0, h.total - h.vacant);
				ym.set(h.year, cur);
			}
		}
		const out: Record<
			string,
			Array<{
				year: number;
				prevYear: number;
				label: string;
				net: number; // prevVacant - currVacant (positive = fewer empty / net filled; negative = more empty)
				vacant: number;
				occupied: number;
				total: number;
				occDelta: number;
			}>
		> = {};
		for (const [boro, ym] of byBoro.entries()) {
			const yrs = [...ym.keys()].sort((a, b) => a - b);
			const rows: (typeof out)[string] = [];
			for (let i = 1; i < yrs.length; i++) {
				const prev = ym.get(yrs[i - 1])!;
				const cur = ym.get(yrs[i])!;
				rows.push({
					year: yrs[i],
					prevYear: yrs[i - 1],
					label: `'${String(yrs[i]).slice(-2)}`,
					net: prev.vacant - cur.vacant,
					vacant: cur.vacant,
					occupied: cur.occupied,
					total: cur.total,
					occDelta: cur.occupied - prev.occupied
				});
			}
			out[boro] = rows;
		}
		return out;
	});

	// Citywide quarterly flow rows adapted to selected segment (All | Small Biz | Chains)
	const cityFlowRows = $derived.by(() => {
		return flowQuarters.map((q) => {
			const allOpen = q.openings ?? 0;
			const allClose = q.closings ?? 0;
			const allNet = q.netChange ?? 0;
			const sbOpen = q.smallBizOpenings ?? 0;
			const sbClose = q.smallBizClosings ?? 0;
			const sbNet = q.smallBizNetChange ?? 0;

			if (flowSegment === 'smallBiz') {
				return { quarter: q.quarter, openings: sbOpen, closings: sbClose, net: sbNet, sbNet };
			}
			if (flowSegment === 'chains') {
				return {
					quarter: q.quarter,
					openings: Math.max(0, allOpen - sbOpen),
					closings: Math.max(0, allClose - sbClose),
					net: allNet - sbNet,
					sbNet
				};
			}
			return { quarter: q.quarter, openings: allOpen, closings: allClose, net: allNet, sbNet };
		});
	});

	const cityCumulativeNet = $derived(cityFlowRows.reduce((s, r) => s + r.net, 0));

	const activeBoroRows = $derived(flowScope === 'Citywide' ? [] : boroughAnnualFlows[flowScope] ?? []);
	const boroCumulativeNet = $derived(activeBoroRows.reduce((s, r) => s + r.net, 0));

	const flowChart = $derived.by(() => {
		const plotW = BAR_W - B_PAD.left - B_PAD.right;
		const plotH = BAR_H - B_PAD.top - B_PAD.bottom;

		if (flowScope !== 'Citywide') {
			if (activeBoroRows.length === 0) return null;
			const maxAbs = Math.max(25, ...activeBoroRows.map((r) => Math.abs(r.net)));
			const step = maxAbs <= 60 ? 20 : maxAbs <= 200 ? 50 : 100;
			const ceilAbs = Math.ceil(maxAbs / step) * step;
			const minV = -ceilAbs;
			const maxV = ceilAbs;
			const span = maxV - minV;
			const zeroY = B_PAD.top + (maxV / span) * plotH;
			const colW = plotW / activeBoroRows.length;
			const barW = Math.min(44, colW * 0.44);

			const bars = activeBoroRows.map((r, i) => {
				const cx = B_PAD.left + colW * (i + 0.5);
				const yVal = B_PAD.top + ((maxV - r.net) / span) * plotH;
				const y = Math.min(zeroY, yVal);
				const h = Math.max(2, Math.abs(yVal - zeroY));
				return {
					kind: 'boro' as const,
					key: String(r.year),
					label: `${r.prevYear}→'${String(r.year).slice(-2)}`,
					i,
					cx,
					x: cx - barW / 2,
					y,
					w: barW,
					h,
					val: r.net,
					row: r
				};
			});
			return { mode: 'boro' as const, zeroY, minV, maxV, bars, netPath: '' };
		}

		if (cityFlowRows.length === 0) return null;

		if (flowMode === 'flow') {
			const maxBar = Math.max(
				200,
				...cityFlowRows.map((r) => Math.max(r.openings, r.closings))
			);
			const step = maxBar <= 1000 ? 250 : 1000;
			const ceilVal = Math.ceil(maxBar / step) * step;
			const minV = -ceilVal;
			const maxV = ceilVal;
			const span = maxV - minV;
			const zeroY = B_PAD.top + (maxV / span) * plotH;
			const colW = plotW / cityFlowRows.length;
			const barW = Math.max(10, Math.min(20, colW * 0.52));

			const bars = cityFlowRows.map((r, i) => {
				const cx = B_PAD.left + colW * (i + 0.5);
				const yOpen = B_PAD.top + ((maxV - r.openings) / span) * plotH;
				const yClose = B_PAD.top + ((maxV + r.closings) / span) * plotH;
				const yNet = B_PAD.top + ((maxV - r.net) / span) * plotH;
				return {
					kind: 'flow' as const,
					key: r.quarter,
					label: r.quarter.replace(/^20/, "'"),
					i,
					cx,
					x: cx - barW / 2,
					w: barW,
					openY: yOpen,
					openH: Math.max(2, zeroY - yOpen),
					closeY: zeroY,
					closeH: Math.max(2, yClose - zeroY),
					netY: yNet,
					val: r.net,
					row: r
				};
			});
			const netPath = bars
				.map((b, i) => `${i === 0 ? 'M' : 'L'}${b.cx.toFixed(1)},${b.netY.toFixed(1)}`)
				.join(' ');
			return { mode: 'flow' as const, zeroY, minV, maxV, bars, netPath };
		}

		const maxNeg = Math.max(50, ...cityFlowRows.map((r) => (r.net < 0 ? Math.abs(r.net) : 0)));
		const maxPos = Math.max(0, ...cityFlowRows.map((r) => (r.net > 0 ? r.net : 0)));
		const step = Math.max(maxNeg, maxPos) <= 150 ? 50 : 100;
		const minV = -Math.ceil(maxNeg / step) * step;
		const maxV = Math.max(step, Math.ceil(maxPos / step) * step);
		const span = maxV - minV;
		const zeroY = B_PAD.top + (maxV / span) * plotH;
		const colW = plotW / cityFlowRows.length;
		const barW = Math.max(10, Math.min(22, colW * 0.56));

		const bars = cityFlowRows.map((r, i) => {
			const cx = B_PAD.left + colW * (i + 0.5);
			const yVal = B_PAD.top + ((maxV - r.net) / span) * plotH;
			const y = Math.min(zeroY, yVal);
			const h = Math.max(2, Math.abs(yVal - zeroY));
			return {
				kind: 'net' as const,
				key: r.quarter,
				label: r.quarter.replace(/^20/, "'"),
				i,
				cx,
				x: cx - barW / 2,
				y,
				w: barW,
				h,
				val: r.net,
				row: r
			};
		});

		return { mode: 'net' as const, zeroY, minV, maxV, bars, netPath: '' };
	});

	const activeCityFlow = $derived(
		hoveredFlowIdx !== null && cityFlowRows[hoveredFlowIdx]
			? cityFlowRows[hoveredFlowIdx]
			: cityFlowRows[cityFlowRows.length - 1] ?? null
	);

	const activeBoroFlow = $derived(
		hoveredFlowIdx !== null && activeBoroRows[hoveredFlowIdx]
			? activeBoroRows[hoveredFlowIdx]
			: activeBoroRows[activeBoroRows.length - 1] ?? null
	);

	// Biggest cluster movers using live-adjusted current rates: 1-Yr (2024->Now) vs 4-Yr (2021->Now)
	let moversSpan = $state<'1yr' | '4yr'>('1yr');

	const clusterMovers = $derived.by(() => {
		const scored: Array<{
			c: ClusterProps;
			delta: number;
			baseRate: number;
			currentRate: number;
			currentVacant: number;
			adjusted: boolean;
		}> = [];
		const minSf = flowScope === 'Staten Island' ? 20 : flowScope === 'Citywide' ? 45 : 30;
		for (const st of cityState.clusters) {
			const c = st.cluster;
			if (flowScope !== 'Citywide' && c.borough !== flowScope) continue;
			if (st.totalStorefronts < minSf) continue;
			if (moversSpan === '1yr') {
				const h24 = c.history?.find((h) => h.year === 2024);
				if (st.effectiveYoy !== null && h24 && h24.total >= 15) {
					scored.push({
						c,
						delta: st.effectiveYoy,
						baseRate: h24.rate,
						currentRate: st.currentRate,
						currentVacant: st.currentVacant,
						adjusted: st.adjusted
					});
				}
			} else {
				const h21 = c.history?.find((h) => h.year === 2021);
				if (h21 && h21.total >= 15) {
					scored.push({
						c,
						delta: Math.round((st.currentRate - h21.rate) * 10000) / 10000,
						baseRate: h21.rate,
						currentRate: st.currentRate,
						currentVacant: st.currentVacant,
						adjusted: st.adjusted
					});
				}
			}
		}
		const improving = [...scored]
			.filter((x) => x.delta < -0.005)
			.sort((a, b) => a.delta - b.delta)
			.slice(0, 8);
		const worsening = [...scored]
			.filter((x) => x.delta > 0.005)
			.sort((a, b) => b.delta - a.delta)
			.slice(0, 8);
		return { improving, worsening };
	});

	// Subcategories table (Comptroller census)
	let catSort = $state<'largest' | 'highest' | 'lowest'>('largest');

	const subcategories = $derived.by(() => {
		const list = (comp?.subcategories ?? []).filter((s) => s.total >= 200);
		if (catSort === 'highest') {
			return [...list].sort((a, b) => b.vacancyRate - a.vacancyRate).slice(0, 14);
		}
		if (catSort === 'lowest') {
			return [...list].sort((a, b) => a.vacancyRate - b.vacancyRate).slice(0, 14);
		}
		return [...list].sort((a, b) => b.total - a.total).slice(0, 14);
	});

	const maxCatRate = $derived(
		Math.max(0.25, ...subcategories.map((s) => s.vacancyRate))
	);
</script>

<svelte:head>
	<title>Trends — NYC Storefront Vacancy</title>
	<meta name="description" content="Quarterly NYC Comptroller storefront vacancy trends by borough and retail category." />
	<meta property="og:url" content="https://nycstorefront.com/trends" />
	<meta property="og:title" content="NYC Storefront Vacancy Trends" />
	<meta property="og:description" content="Quarterly NYC Comptroller storefront vacancy trends across all five boroughs and retail categories." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="NYC Storefront Vacancy Trends" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="trends-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Trends" />

	<main class="container trends-main">
		<header class="trends-header">
			<div>
				<span class="kicker">NYC Comptroller Quarterly Census · {comp?.latestQuarter ?? '2026 Q3'}</span>
				<h1>Citywide Storefront Trends</h1>
			</div>
			<a href="/" class="back-map-btn">← Explore Map</a>
		</header>

		<nav class="trends-jump" aria-label="Jump to Trends chapters">
			<a href="#citywide-charts">1. Macro Trajectory</a>
			<a href="#biggest-movers">2. Movers &amp; Sectors</a>
			<a href="#corridor-forces">3. Corridor Drivers (BIDs · MTA · DOT 2029)</a>
			<a href="#oldest-sheds">4. Oldest Sidewalk Sheds</a>
			<a href="/pulse" class="tj-pulse">Live {liveLabels.shortRange} Pulse →</a>
		</nav>

		{#if latest}
			<!-- 1. Unified 5-Metric Scorecard: Our Live Tracked Estimate beside the Official Comptroller Census -->
			<section class="scorecard surface" aria-label="Citywide headline metrics">
				<div
					class="sc-cell"
					data-cite={cityState.adjusted ? 'live_vacancy_model' : 'dof_storefronts'}
					data-cite-field="Tracked storefront vacancy rate"
					data-cite-asof={cityState.adjusted ? `DOF ${cityState.dofYear} + ${liveLabels.shortRange} live` : `DOF ${cityState.dofYear}`}
				>
					<span class="sc-label">Tracked Estimate (Now)</span>
					<strong class="sc-val">{pct(cityState.currentRate, 2)}</strong>
					<span class="sc-sub {deltaTone(cityState.rateDelta, 0.0002)}">
						{numFmt(cityState.currentVacant)} / {numFmt(cityState.totalStorefronts)} DOF{#if cityState.adjusted}{' '}· {deltaPts(cityState.rateDelta, 2)} in {liveLabels.shortRange}{/if}
					</span>
				</div>

				<div class="sc-cell" data-cite="comptroller_census" data-cite-asof={latest.quarter} data-cite-field="Citywide vacancy rate">
					<span class="sc-label">Comptroller {latest.quarter}</span>
					<strong class="sc-val">{pct(latest.vacancyRate, 2)}</strong>
					<span class="sc-sub {deltaTone(latest.rateChange, 0.0002)}">
						{deltaPts(latest.rateChange, 2)} vs {priorQ?.quarter ?? 'Q2'} · {numFmt(latest.totalStorefronts)} census
					</span>
				</div>

				<div class="sc-cell" data-cite="comptroller_census" data-cite-asof={latest.quarter} data-cite-field="Quarterly storefront openings">
					<span class="sc-label">Quarterly Openings</span>
					<strong class="sc-val">{numFmt(latest.openings)}</strong>
					<span class="sc-sub">
						{numFmt(latest.smallBizOpenings)} small biz
						{#if openingsDiff !== null}
							· <em class={openingsDiff < 0 ? 'worse' : 'better'}>{signedNum(openingsDiff)} vs Q2</em>
						{/if}
					</span>
				</div>

				<div class="sc-cell" data-cite="comptroller_census" data-cite-asof={latest.quarter} data-cite-field="Quarterly storefront closings">
					<span class="sc-label">Quarterly Closings</span>
					<strong class="sc-val">{numFmt(latest.closings)}</strong>
					<span class="sc-sub">
						{numFmt(latest.smallBizClosings)} small biz
						{#if closingsDiff !== null}
							· <em class={closingsDiff > 0 ? 'worse' : 'better'}>{signedNum(closingsDiff)} vs Q2</em>
						{/if}
					</span>
				</div>

				<div class="sc-cell" data-cite="comptroller_census" data-cite-asof={latest.quarter} data-cite-field="Quarterly net storefront change">
					<span class="sc-label">Quarterly Net Change</span>
					<strong class="sc-val {latest.netChange !== null && latest.netChange < 0 ? 'worse' : 'better'}">
						{signedNum(latest.netChange)}
					</strong>
					<span class="sc-sub">
						<em class={latest.smallBizNetChange !== null && latest.smallBizNetChange < 0 ? 'worse' : 'better'}>
							{signedNum(latest.smallBizNetChange)}
						</em>
						small business net
					</span>
				</div>
			</section>

			<!-- 2. Trajectory Charts: 13-Quarter Vacancy Rate + Net Openings/Closings Flow -->
			<section id="citywide-charts" class="charts-grid">
				<!-- Left: Multi-Quarter Vacancy Rate by Borough -->
				<article class="chart-card surface">
					<div class="chart-head">
						<div>
							<span class="kicker">2023 Q3 – {comp?.latestQuarter}</span>
							<h2>Vacancy Rate by Borough</h2>
						</div>
						{#if activeQ}
							<div class="chart-readout">
								<span class="cr-q">{activeQ.quarter}</span>
								<b>{pct(activeQ.vacancyRate, 2)}</b>
							</div>
						{/if}
					</div>

					<div class="series-toggles" role="group" aria-label="Toggle borough lines">
						{#each SERIES as s (s.key)}
							{@const val = activeQ
								? s.key === 'Citywide'
									? activeQ.vacancyRate
									: activeQ.boroughs[s.key]
								: null}
							<button
								type="button"
								class="series-pill"
								class:on={visibleSeries[s.key]}
								title={s.key}
								onclick={() => toggleSeries(s.key)}
							>
								<i style="background:{s.color}"></i>
								<span>{s.label}</span>
								{#if visibleSeries[s.key] && val !== null}
									<b>{pct(val, 1)}</b>
								{/if}
							</button>
						{/each}
					</div>

					{#if lineChart}
						<svg
							viewBox="0 0 {LINE_W} {LINE_H}"
							class="chart-svg"
							role="img"
							aria-label="Quarterly storefront vacancy rate from 2023 Q3 to 2026 Q3"
							onmouseleave={() => (hoveredQIdx = null)}
						>
							{#each lineChart.yTicks as t}
								{@const y = lineChart.yOf(t)}
								<line
									x1={L_PAD.left}
									y1={y}
									x2={LINE_W - L_PAD.right}
									y2={y}
									stroke="#ecece7"
									stroke-width="1"
								/>
								<text
									x={L_PAD.left - 7}
									y={y + 3.5}
									text-anchor="end"
									font-size="9.5"
									fill="#8c8c86"
									font-family="JetBrains Mono, ui-monospace, monospace"
								>
									{Math.round(t * 100)}%
								</text>
							{/each}

							{#each quarters as q, i}
								{#if i === 0 || i === quarters.length - 1 || i % 3 === 0}
									<text
										x={lineChart.xOf(i)}
										y={LINE_H - 8}
										text-anchor={i === 0 ? 'start' : i === quarters.length - 1 ? 'end' : 'middle'}
										font-size="9.5"
										fill="#8c8c86"
										font-family="JetBrains Mono, ui-monospace, monospace"
									>
										{q.quarter.replace(/^20/, "'")}
									</text>
								{/if}
							{/each}

							{#if hoveredQIdx !== null}
								<line
									x1={lineChart.xOf(hoveredQIdx)}
									y1={L_PAD.top}
									x2={lineChart.xOf(hoveredQIdx)}
									y2={LINE_H - L_PAD.bottom}
									stroke="#111111"
									stroke-width="1"
									stroke-dasharray="2 3"
									opacity="0.4"
								/>
							{/if}

							{#each lineChart.paths as s (s.key)}
								<path
									d={s.d}
									fill="none"
									stroke={s.color}
									stroke-width={s.width}
									stroke-linecap="round"
									stroke-linejoin="round"
									opacity={s.key === 'Citywide' ? 1 : 0.85}
								/>
								{@const pt = s.pts[hoveredQIdx ?? s.pts.length - 1]}
								{#if pt}
									<circle
										cx={pt.x}
										cy={pt.y}
										r={s.key === 'Citywide' ? 3.4 : 2.7}
										fill={s.color}
										stroke="#ffffff"
										stroke-width="1.2"
									/>
								{/if}
							{/each}

							<!-- Hover columns -->
							{#each quarters as _q, i}
								{@const cx = lineChart.xOf(i)}
								{@const stepW = (LINE_W - L_PAD.left - L_PAD.right) / Math.max(1, quarters.length - 1)}
								<rect
									x={cx - stepW / 2}
									y={L_PAD.top}
									width={stepW}
									height={LINE_H - L_PAD.top - L_PAD.bottom}
									fill="transparent"
									role="presentation"
									onmouseenter={() => (hoveredQIdx = i)}
								/>
							{/each}
						</svg>
					{/if}
				</article>

				<!-- Right: Storefront Change (Citywide Quarterly Openings/Closings + Borough Annual DOF) -->
				<article class="chart-card surface">
					<div class="chart-head">
						<div>
							<span class="kicker">
								{#if flowScope === 'Citywide'}
									{flowMode === 'flow' ? 'Quarterly Openings vs. Closings' : 'Openings Minus Closings'} · Comptroller
								{:else}
									Annual Empty Storefront Swing · {flowScope} DOF
								{/if}
							</span>
							<h2>
								{flowScope === 'Citywide' ? 'Quarterly Net Storefront Change' : `${flowScope} Annual Net Change`}
							</h2>
						</div>
						{#if flowScope === 'Citywide' && activeCityFlow}
							<div class="chart-readout">
								<span class="cr-q">{activeCityFlow.quarter}</span>
								<b class={activeCityFlow.net < 0 ? 'worse' : 'better'}>
									{signedNum(activeCityFlow.net)}
								</b>
							</div>
						{:else if flowScope !== 'Citywide' && activeBoroFlow}
							<div class="chart-readout">
								<span class="cr-q">{activeBoroFlow.prevYear}→{activeBoroFlow.year}</span>
								<b class={activeBoroFlow.net < 0 ? 'worse' : 'better'}>
									{signedNum(activeBoroFlow.net)}
								</b>
							</div>
						{/if}
					</div>

					<!-- Scope pills (Citywide + 5 Boroughs) -->
					<div class="flow-controls">
						<div class="flow-scope-pills" role="group" aria-label="Geography scope">
							{#each FLOW_SCOPES as sc}
								<button
									type="button"
									class="fscope-pill"
									class:on={flowScope === sc}
									onclick={() => {
										flowScope = sc;
										hoveredFlowIdx = null;
									}}
								>
									{sc === 'Staten Island' ? 'S.I.' : sc}
								</button>
							{/each}
						</div>

						{#if flowScope === 'Citywide'}
							<div class="flow-sub-controls">
								<div class="mini-seg" role="group" aria-label="Chart display mode">
									<button
										type="button"
										class:active={flowMode === 'net'}
										onclick={() => (flowMode = 'net')}
									>
										Net
									</button>
									<button
										type="button"
										class:active={flowMode === 'flow'}
										onclick={() => (flowMode = 'flow')}
									>
										Open vs. Closed
									</button>
								</div>
								<div class="mini-seg" role="group" aria-label="Business size">
									<button
										type="button"
										class:active={flowSegment === 'all'}
										onclick={() => (flowSegment = 'all')}
									>
										All
									</button>
									<button
										type="button"
										class:active={flowSegment === 'smallBiz'}
										onclick={() => (flowSegment = 'smallBiz')}
									>
										Small Biz
									</button>
									<button
										type="button"
										class:active={flowSegment === 'chains'}
										onclick={() => (flowSegment = 'chains')}
									>
										Chains
									</button>
								</div>
							</div>
						{/if}
					</div>

					{#if flowScope === 'Citywide' && activeCityFlow}
						<div class="flow-summary-line">
							<span><b class="better">+{numFmt(activeCityFlow.openings)}</b> opened</span>
							<span class="dot">·</span>
							<span><b class="worse">-{numFmt(activeCityFlow.closings)}</b> closed</span>
							<span class="dot">·</span>
							<span>
								{cityFlowRows.length}Q cumulative:
								<b class={cityCumulativeNet < 0 ? 'worse' : 'better'}>
									{signedNum(cityCumulativeNet)}
								</b>
							</span>
						</div>
					{:else if flowScope !== 'Citywide' && activeBoroFlow}
						<div class="flow-summary-line">
							<span>
								<b class={activeBoroFlow.net < 0 ? 'worse' : 'better'}>
									{activeBoroFlow.net < 0
										? `+${numFmt(Math.abs(activeBoroFlow.net))} more empty`
										: `${numFmt(activeBoroFlow.net)} fewer empty`}
								</b>
							</span>
							<span class="dot">·</span>
							<span><b>{numFmt(activeBoroFlow.vacant)}</b> vacant of {numFmt(activeBoroFlow.total)}</span>
							<span class="dot">·</span>
							<span>
								2021→25 net:
								<b class={boroCumulativeNet < 0 ? 'worse' : 'better'}>
									{signedNum(boroCumulativeNet)}
								</b>
							</span>
						</div>
					{/if}

					{#if flowChart}
						<svg
							viewBox="0 0 {BAR_W} {BAR_H}"
							class="chart-svg"
							role="img"
							aria-label="Storefront net change chart"
							onmouseleave={() => (hoveredFlowIdx = null)}
						>
							<!-- Top positive reference label when relevant -->
							{#if flowChart.maxV > 0}
								<line
									x1={B_PAD.left}
									y1={B_PAD.top}
									x2={BAR_W - B_PAD.right}
									y2={B_PAD.top}
									stroke="#ecece7"
									stroke-width="1"
								/>
								<text
									x={B_PAD.left - 7}
									y={B_PAD.top + 3.5}
									text-anchor="end"
									font-size="9.5"
									fill="#8c8c86"
									font-family="JetBrains Mono, ui-monospace, monospace"
								>
									+{numFmt(flowChart.maxV)}
								</text>
							{/if}

							<!-- Zero baseline -->
							<line
								x1={B_PAD.left}
								y1={flowChart.zeroY}
								x2={BAR_W - B_PAD.right}
								y2={flowChart.zeroY}
								stroke="#111111"
								stroke-width="1"
								opacity="0.35"
							/>
							<text
								x={B_PAD.left - 7}
								y={flowChart.zeroY + 3.5}
								text-anchor="end"
								font-size="9.5"
								fill="#5c5c58"
								font-family="JetBrains Mono, ui-monospace, monospace"
							>
								0
							</text>
							<line
								x1={B_PAD.left}
								y1={BAR_H - B_PAD.bottom}
								x2={BAR_W - B_PAD.right}
								y2={BAR_H - B_PAD.bottom}
								stroke="#ecece7"
								stroke-width="1"
							/>
							<text
								x={B_PAD.left - 7}
								y={BAR_H - B_PAD.bottom + 3}
								text-anchor="end"
								font-size="9.5"
								fill="#8c8c86"
								font-family="JetBrains Mono, ui-monospace, monospace"
							>
								{flowChart.minV < 0 ? `-${numFmt(Math.abs(flowChart.minV))}` : flowChart.minV}
							</text>

							{#if flowChart.mode === 'flow'}
								{#each flowChart.bars as b (b.key)}
									{@const isHot = hoveredFlowIdx === b.i || (hoveredFlowIdx === null && b.i === flowChart.bars.length - 1)}
									<!-- Green upward openings bar -->
									<rect
										x={b.x}
										y={b.openY}
										width={b.w}
										height={b.openH}
										rx="2"
										fill={isHot ? '#0e6e48' : '#7ec2a3'}
									/>
									<!-- Red downward closings bar -->
									<rect
										x={b.x}
										y={b.closeY}
										width={b.w}
										height={b.closeH}
										rx="2"
										fill={isHot ? '#b42318' : '#e6948a'}
									/>
									{#if b.i === 0 || b.i === flowChart.bars.length - 1 || b.i % 3 === 0}
										<text
											x={b.cx}
											y={BAR_H - 7}
											text-anchor="middle"
											font-size="9.5"
											fill="#8c8c86"
											font-family="JetBrains Mono, ui-monospace, monospace"
										>
											{b.label}
										</text>
									{/if}
									<rect
										x={b.cx - 18}
										y={B_PAD.top}
										width="36"
										height={BAR_H - B_PAD.top - B_PAD.bottom}
										fill="transparent"
										role="presentation"
										onmouseenter={() => (hoveredFlowIdx = b.i)}
									/>
								{/each}
								<!-- Net change dark overlay line & active dot -->
								<path
									d={flowChart.netPath}
									fill="none"
									stroke="#111111"
									stroke-width="1.6"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
								{#each flowChart.bars as b (b.key)}
									{@const isHot = hoveredFlowIdx === b.i || (hoveredFlowIdx === null && b.i === flowChart.bars.length - 1)}
									<circle
										cx={b.cx}
										cy={b.netY}
										r={isHot ? 3.2 : 2}
										fill="#111111"
										stroke="#ffffff"
										stroke-width="1"
									/>
								{/each}
							{:else}
								{#each flowChart.bars as b (b.key)}
									{@const isHot = hoveredFlowIdx === b.i || (hoveredFlowIdx === null && b.i === flowChart.bars.length - 1)}
									<rect
										x={b.x}
										y={b.y}
										width={b.w}
										height={b.h}
										rx="2.5"
										fill={b.val < 0 ? (isHot ? '#b42318' : '#e07a6e') : (isHot ? '#0e6e48' : '#58a883')}
									/>
									{#if isHot || flowChart.mode === 'boro'}
										<text
											x={b.cx}
											y={b.val < 0 ? b.y + b.h + 11 : b.y - 5}
											text-anchor="middle"
											font-size="9.5"
											font-weight={isHot ? '700' : '500'}
											fill={b.val < 0 ? '#b42318' : '#0e6e48'}
											font-family="JetBrains Mono, ui-monospace, monospace"
										>
											{signedNum(b.val)}
										</text>
									{/if}
									{#if flowChart.mode === 'boro' || b.i === 0 || b.i === flowChart.bars.length - 1 || b.i % 3 === 0}
										<text
											x={b.cx}
											y={BAR_H - 7}
											text-anchor="middle"
											font-size="9.5"
											fill="#8c8c86"
											font-family="JetBrains Mono, ui-monospace, monospace"
										>
											{b.label}
										</text>
									{/if}
									<rect
										x={b.cx - (flowChart.mode === 'boro' ? 42 : 18)}
										y={B_PAD.top}
										width={flowChart.mode === 'boro' ? 84 : 36}
										height={BAR_H - B_PAD.top - B_PAD.bottom}
										fill="transparent"
										role="presentation"
										onmouseenter={() => (hoveredFlowIdx = b.i)}
									/>
								{/each}
							{/if}
						</svg>
					{/if}
				</article>
			</section>
		{/if}

		<!-- 3. Biggest Cluster Movers: Improving vs Worsening (cross-filtered by selected borough!) -->
		<section id="biggest-movers" class="movers-section surface">
			<div class="section-head">
				<div>
					<span class="kicker">
						DOF + Live {liveLabels.shortRange} Estimate · {moversSpan === '1yr' ? `${latestDofYear - 1} → Now` : `${firstDofYear} → Now`} · {flowScope === 'Citywide' ? '45+ Storefront Clusters' : `${flowScope} Clusters`}
					</span>
					<h2>
						{flowScope === 'Citywide' ? 'Biggest Cluster Movers' : `Biggest ${flowScope} Movers`}
					</h2>
				</div>
				<div class="movers-controls">
					{#if flowScope !== 'Citywide'}
						<button
							type="button"
							class="boro-clear-pill"
							onclick={() => {
								flowScope = 'Citywide';
								hoveredFlowIdx = null;
							}}
							title="Show movers across all 5 boroughs"
						>
							{flowScope} ×
						</button>
					{/if}
					<div class="seg-tabs" role="group" aria-label="Trend timeframe">
					<button
						type="button"
						class:active={moversSpan === '1yr'}
						onclick={() => (moversSpan = '1yr')}
					>
						Recent (2024→Now)
					</button>
					<button
						type="button"
						class:active={moversSpan === '4yr'}
						onclick={() => (moversSpan = '4yr')}
					>
						4-Yr (2021→Now)
					</button>
				</div>
				</div>
			</div>

			<div class="movers-cols">
				<div class="mover-col">
					<div class="col-title better">
						<span class="dot-ind better"></span>
						Improving Most
					</div>
					<div class="mover-list">
						{#each clusterMovers.improving as item (item.c.id)}
							<a href={clusterHref(item.c)} class="mover-row">
								<div class="mr-copy">
									<strong>{item.c.name}</strong>
									<span>{item.c.borough} · {numFmt(item.currentVacant)}/{numFmt(item.c.total_storefronts)} vacant</span>
								</div>
								<div class="mr-nums">
									<b class="better">{deltaPts(item.delta, 1)}</b>
									<small>{pct(item.baseRate, 0)} → {pct(item.currentRate, 1)}</small>
								</div>
							</a>
						{/each}
					</div>
				</div>

				<div class="mover-col">
					<div class="col-title worse">
						<span class="dot-ind worse"></span>
						Worsening Most
					</div>
					<div class="mover-list">
						{#each clusterMovers.worsening as item (item.c.id)}
							<a href={clusterHref(item.c)} class="mover-row">
								<div class="mr-copy">
									<strong>{item.c.name}</strong>
									<span>{item.c.borough} · {numFmt(item.currentVacant)}/{numFmt(item.c.total_storefronts)} vacant</span>
								</div>
								<div class="mr-nums">
									<b class="worse">{deltaPts(item.delta, 1)}</b>
									<small>{pct(item.baseRate, 0)} → {pct(item.currentRate, 1)}</small>
								</div>
							</a>
						{/each}
					</div>
				</div>
			</div>
		</section>

		<!-- 4. Vacancy by Business Category -->
		{#if subcategories.length > 0}
			<section id="business-types" class="cats-section surface">
				<div class="section-head">
					<div>
						<span class="kicker">Comptroller Category Census · 200+ Storefronts</span>
						<h2>Vacancy by Business Type</h2>
					</div>
					<div class="seg-tabs" role="group" aria-label="Sort categories">
						<button type="button" class:active={catSort === 'largest'} onclick={() => (catSort = 'largest')}>
							Largest Sectors
						</button>
						<button type="button" class:active={catSort === 'highest'} onclick={() => (catSort = 'highest')}>
							Highest Vacancy
						</button>
						<button type="button" class:active={catSort === 'lowest'} onclick={() => (catSort = 'lowest')}>
							Lowest Vacancy
						</button>
					</div>
				</div>

				<div class="cat-table">
					{#each subcategories as s (s.name)}
						<div class="cat-row">
							<div class="cat-name">{s.name}</div>
							<div class="cat-bar-track" aria-hidden="true">
								<div
									class="cat-bar-fill"
									class:hot={s.vacancyRate >= 0.14}
									style="width: {Math.min(100, (s.vacancyRate / maxCatRate) * 100)}%"
								></div>
							</div>
							<div class="cat-rate">{pct(s.vacancyRate, 1)}</div>
							<div class="cat-count">{numFmt(s.vacant)} / {numFmt(s.total)}</div>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		<!-- 5. Corridor Context: Business Improvement Districts & Subway Foot Traffic -->
		{#if bidSummary || transitTiers.length > 0}
			<section id="corridor-forces" class="corridor-grid">
				{#if bidSummary}
					<article class="chart-card surface">
						<div class="chart-head">
							<div>
								<span class="kicker">NYC SBS Boundaries · {bidSummary.bidCount} Active BIDs</span>
								<h2>Do Business Improvement Districts Have Lower Vacancy?</h2>
							</div>
						</div>

						<p class="transit-note">
							Not by default—storefronts inside NYC’s {bidSummary.bidCount} BIDs average <strong>{pct(bidSummary.insideRate, 1)}</strong> vacant vs. <strong>{pct(bidSummary.outsideRate, 1)}</strong> outside, largely because BIDs concentrate in high-rent Manhattan and downtown hubs.
						</p>

						<div class="bid-compare">
							<div class="bc-box">
								<span class="bc-label">Inside a BID</span>
								<b class="bc-val hot">{pct(bidSummary.insideRate, 1)}</b>
								<span class="bc-sub">
									{numFmt(bidSummary.insideVacant)} / {numFmt(bidSummary.insideTotal)} storefronts
								</span>
							</div>
							<div class="bc-box">
								<span class="bc-label">Outside a BID</span>
								<b class="bc-val">{pct(bidSummary.outsideRate, 1)}</b>
								<span class="bc-sub">
									{numFmt(bidSummary.outsideVacant)} / {numFmt(bidSummary.outsideTotal)} storefronts
								</span>
							</div>
						</div>

						<div class="bid-list">
							{#each bidSummary.topBids.slice(0, 8) as b (b.name)}
								<a href={clusterUrlById(b.clusterId)} class="bid-row">
									<div class="br-name">
										<strong>{b.name}</strong>
										<span>{b.borough} · {numFmt(b.vacant)}/{numFmt(b.total)} empty</span>
									</div>
									<b class="br-rate" class:hot={b.rate >= 0.14}>{pct(b.rate, 1)}</b>
								</a>
							{/each}
						</div>
					</article>
				{/if}

				{#if transitTiers.length > 0}
					<article id="subway-recovery" class="chart-card surface">
						<div class="chart-head">
							<div>
								<span class="kicker">
									MTA Station Ridership · {corridorCtx?.mtaWindowLabel ?? 'Trailing 12m'} vs. 2019
								</span>
								<h2>Does Subway Foot Traffic Drive Fuller Storefronts?</h2>
							</div>
						</div>

						<p class="transit-note">
							Each commercial cluster is paired with its nearest MTA subway complex (within 0.5 mi) comparing trailing 12-month riders to pre-COVID 2019 volume.
						</p>

						<div class="transit-bars">
							{#each transitTiers as t (t.key)}
								<div class="tb-row">
									<div class="tb-top">
										<span class="tb-label">{t.label}</span>
										<b class="tb-rate" class:hot={t.rate >= 0.11}>{pct(t.rate, 1)}</b>
									</div>
									<div class="cat-bar-track" aria-hidden="true">
										<div
											class="cat-bar-fill"
											class:hot={t.rate >= 0.11}
											style="width: {Math.min(100, (t.rate / maxTransitRate) * 100)}%"
										></div>
									</div>
									<span class="tb-meta">
										{t.clusters} clusters · {numFmt(t.vacant)} / {numFmt(t.total)} storefronts vacant
									</span>
								</div>
							{/each}
						</div>
					</article>
				{/if}
			</section>
		{/if}

		<!-- 6. NYC DOT 2029 Vision Zero Priority Corridors vs. Storefront Vacancy -->
		{#if vzSummary}
			{@const vzSharePct = Math.round(
				(vzSummary.onCorridorTotal /
					Math.max(1, vzSummary.onCorridorTotal + vzSummary.offCorridorTotal)) *
					1000
			) / 10}
			<section id="safety-corridors" class="chart-card surface vz-card">
				<div class="chart-head vz-head">
					<div>
						<span class="kicker vz-kicker">
							NYC DOT Vision Zero · {vzSummary.corridorCount} Priority Corridors ({vzSummary.totalMiles} mi) · Upgrades by {vzSummary.targetYear}
						</span>
						<h2>Do NYC’s Most Dangerous Streets Have More Empty Storefronts?</h2>
					</div>
					<a
						href={vzSummary.sourceUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="vz-map-cta"
					>
						<span class="vz-cta-swatch" aria-hidden="true"></span>
						Official Dec 2026 plan ↗
					</a>
				</div>

				<p class="transit-note">
					In December 2026, NYC pledged safety upgrades (hardened daylighting, shorter crossings, protected bike &amp; bus lanes) on every untreated Vision Zero Priority Corridor by {vzSummary.targetYear}. Overlapping those {vzSummary.corridorCount} corridors with mapped DOF storefronts shows <strong>{vzSharePct}% of NYC’s storefronts</strong>—nearly 1 in 3—sit directly on a street slated for redesign. Citywide, these busy main-street arterials run slightly fuller than off-corridor streets, though several high-crash strips carry heavy vacancies.
				</p>

				<div class="bid-compare vz-compare">
					<div class="bc-box vz-box-on">
						<span class="bc-label">On a {vzSummary.targetYear} Priority Corridor</span>
						<b class="bc-val">{pct(vzSummary.onCorridorRate, 1)}</b>
						<span class="bc-sub">
							{numFmt(vzSummary.onCorridorVacant)} / {numFmt(vzSummary.onCorridorTotal)} storefronts · {vzSharePct}% of NYC
						</span>
					</div>
					<div class="bc-box">
						<span class="bc-label">Off Priority Corridors</span>
						<b class="bc-val">{pct(vzSummary.offCorridorRate, 1)}</b>
						<span class="bc-sub">
							{numFmt(vzSummary.offCorridorVacant)} / {numFmt(vzSummary.offCorridorTotal)} storefronts
						</span>
					</div>
					<div class="bc-box">
						<span class="bc-label">Exposed Commercial Clusters</span>
						<b class="bc-val">{vzSummary.clustersExposed}</b>
						<span class="bc-sub">
							of {data.clustersData.meta.clusterCount} clusters · {numFmt(vzSummary.intersectionCount)} priority intersections
						</span>
					</div>
				</div>

				<div class="vz-split">
					<div class="vz-col">
						<span class="vz-subhead">Share of Storefronts on Priority Corridors by Borough</span>
						<div class="transit-bars vz-boro-bars">
							{#each vzSummary.boroughs as b (b.borough)}
								<div class="tb-row">
									<div class="tb-top">
										<span class="tb-label">
											{b.borough}
											<small class="vz-boro-cnt">({b.corridors} streets · {b.miles} mi)</small>
										</span>
										<b class="tb-rate">{b.sharePct.toFixed(1)}%</b>
									</div>
									<div class="cat-bar-track" aria-hidden="true">
										<div
											class="cat-bar-fill vz-bar-fill"
											style="width: {Math.min(100, (b.sharePct / maxVzBoroShare) * 100)}%"
										></div>
									</div>
									<span class="tb-meta">
										{numFmt(b.onTotal)} storefronts on corridor · {pct(b.onRate, 1)} vacant vs. {pct(b.offRate, 1)} off-corridor
									</span>
								</div>
							{/each}
						</div>
					</div>

					<div class="vz-col">
						<span class="vz-subhead">Highest-Vacancy Priority Corridors (≥50 Storefronts)</span>
						<div class="bid-list">
							{#each vzSummary.topHighVacancyCorridors.slice(0, 6) as c (c.id)}
								<a href="{clusterUrlById(c.primaryClusterId)}?overlay=safety" class="bid-row">
									<div class="br-name">
										<strong>{c.name}</strong>
										<span>
											{c.borough} · {shortStreet(c.from)} → {shortStreet(c.to)} · {numFmt(c.vacant)}/{numFmt(c.total)} empty{#if c.latestSipYear}{' '}· last SIP {c.latestSipYear}{/if}
										</span>
									</div>
									<b class="br-rate" class:hot={c.rate >= 0.14}>{pct(c.rate, 1)}</b>
								</a>
							{/each}
						</div>
					</div>
				</div>
			</section>
		{/if}

		{#if oldestSheds && oldestSheds.sheds.length > 0}
			<section id="oldest-sheds" class="sheds-section surface">
				<div class="section-head">
					<div>
						<span class="kicker">
							NYC DOB NOW Active Permits · Continuously Renewed Scaffolding
						</span>
						<h2>NYC's Longest-Standing Active Sidewalk Sheds</h2>
						<p class="sheds-sub">
							Active sidewalk sheds traced back to their initial DOB NOW permit issuance date across consecutive renewals. Click any address to inspect the building, Street View, and LL11 façade status.
						</p>
					</div>
					<div class="shed-boro-pills" role="group" aria-label="Filter sheds by borough">
						<button
							type="button"
							class="shed-pill"
							class:active={shedBoro === 'All'}
							onclick={() => (shedBoro = 'All')}
						>
							All ({oldestSheds.sheds.length})
						</button>
						{#each shedBoros as [b, cnt] (b)}
							<button
								type="button"
								class="shed-pill"
								class:active={shedBoro === b}
								onclick={() => (shedBoro = shedBoro === b ? 'All' : b)}
							>
								{b} ({cnt})
							</button>
						{/each}
					</div>
				</div>

				<div class="shed-grid">
					{#each visibleSheds as s, idx (s.bbl + s.jobFilingNumber)}
						<div class="shed-row">
							<span class="shed-rank">#{idx + 1}</span>
							<div class="shed-main">
								{#if s.href}
									<a href={s.href} class="shed-addr">{s.address}</a>
								{:else}
									<strong class="shed-addr">{s.address}</strong>
								{/if}
								<span class="shed-meta">
									{s.borough} · Up since {s.firstIssuedDate.slice(0, 7)} · {s.renewals} permit
									{s.renewals === 1 ? 'cycle' : 'cycles'}
									{#if s.ownerName && !/unavailable/i.test(s.ownerName)}
										· {s.ownerName}
									{/if}
								</span>
							</div>
							<div class="shed-right">
								<span class="shed-age">{formatShedAge(s.ageDays)}</span>
								{#if s.href}
									<a href={s.href} class="shed-inspect">Inspect →</a>
								{/if}
							</div>
						</div>
					{/each}
				</div>

				{#if (shedBoro === 'All' ? oldestSheds.sheds.length : oldestSheds.sheds.filter((s) => s.borough === shedBoro).length) > 12}
					<div class="shed-more">
						<button type="button" class="shed-more-btn" onclick={() => (showAllSheds = !showAllSheds)}>
							{showAllSheds ? 'Show top 12' : 'Show more oldest sheds'}
						</button>
					</div>
				{/if}
			</section>
		{/if}

		{#if livePulse}
			<a href="/pulse" class="pulse-handoff surface">
				<div class="ph-left">
					<span class="kicker">Live Street-Level Feed · Since DOF {latestDofYear}</span>
					<strong>
						{numFmt(cityState.reopened)} reopened · {numFmt(cityState.closed)} closed/evicted · {numFmt(cityState.filings)} active filings
					</strong>
					<span class="ph-meta">
						Moving tracked vacancy from {pct(cityState.dofRate, 2)} → {pct(cityState.currentRate, 2)} ({deltaPts(cityState.rateDelta, 2)}) across {numFmt(livePulse.totals.totalBuildings)} verified sites.
					</span>
				</div>
				<span class="ph-cta">Open Live Pulse →</span>
			</a>
		{/if}

		<footer class="trends-footnote">
			<strong>About the datasets:</strong> Citywide quarterly trends, openings/closings, and category rates come from the NYC Comptroller's Storefront Vacancy Dashboard ({comp?.latestQuarter ?? '2026 Q3'}, covering {numFmt(latest?.totalStorefronts)} tracked storefronts). Street-cluster and block-level 5-year trends come from NYC Department of Finance Local Law 157 landlord filings ({firstDofYear}–{latestDofYear}, {numFmt(data.clustersData.meta.totalStorefronts)} geocoded storefronts). Corridor overlays combine NYC SBS Business Improvement District polygons (<code>7jdm-inj8</code>), MTA Station Monthly Ridership (<code>ak4z-sape</code>), and NYC DOT Vision Zero Priority Corridors (<code>36nr-7fbp</code>), Priority Intersections (<code>tmt9-43em</code>), and Street Improvement Projects (<code>if4c-w48d</code>).
		</footer>
	</main>
</div>

<style>
	.trends-shell {
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--page);
	}

	.trends-main {
		padding-top: 22px;
		padding-bottom: 48px;
		display: flex;
		flex-direction: column;
		gap: 18px;
	}

	.trends-jump {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: -6px;
	}

	.trends-jump a {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--ink-muted);
		text-decoration: none;
		padding: 4px 9px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--panel);
		transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
	}

	.trends-jump a:hover {
		color: var(--ink);
		border-color: var(--ink);
		background: var(--page);
	}

	.trends-jump a.tj-pulse {
		margin-left: auto;
		color: #0e6e48;
		border-color: rgba(14, 124, 79, 0.3);
		background: #f0faf5;
		font-weight: 600;
	}

	.trends-jump a.tj-pulse:hover {
		border-color: #0e7c4f;
		background: #e2f6ec;
	}

	.pulse-handoff {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 16px 20px;
		text-decoration: none;
		color: var(--ink);
		border-left: 3px solid #0e7c4f;
		transition: border-color 0.12s ease, transform 0.12s ease;
	}

	.pulse-handoff:hover {
		border-color: var(--ink);
		border-left-color: #0e7c4f;
	}

	.sheds-section {
		padding: 20px 22px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.sheds-sub {
		margin: 4px 0 0;
		font-size: 13px;
		color: var(--ink-muted);
		max-width: 68ch;
	}

	.shed-boro-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.shed-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		padding: 4px 9px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-muted);
		cursor: pointer;
	}

	.shed-pill.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
	}

	.shed-grid {
		display: flex;
		flex-direction: column;
	}

	.shed-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 4px;
		border-top: 1px solid var(--rule);
		flex-wrap: wrap;
	}

	.shed-row:first-child {
		border-top: none;
	}

	.shed-rank {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 700;
		color: var(--ink-muted);
		min-width: 28px;
	}

	.shed-main {
		flex: 1;
		min-width: 220px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.shed-addr {
		font-size: 14px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}

	a.shed-addr:hover {
		text-decoration: underline;
	}

	.shed-meta {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
	}

	.shed-right {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.shed-age {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 700;
		padding: 3px 9px;
		border-radius: 999px;
		background: #fffbeb;
		border: 1px solid rgba(217, 119, 6, 0.3);
		color: #92400e;
	}

	.shed-inspect {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--rule);
	}

	.shed-inspect:hover {
		background: var(--ink);
		color: #fff;
		border-color: var(--ink);
	}

	.shed-more {
		display: flex;
		justify-content: center;
		padding-top: 4px;
	}

	.shed-more-btn {
		font-family: var(--font-mono);
		font-size: 11.5px;
		padding: 6px 14px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink);
		cursor: pointer;
	}

	.shed-more-btn:hover {
		border-color: var(--ink);
	}

	.ph-left {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.ph-left strong {
		font-size: 15px;
		font-weight: 600;
		color: var(--ink);
	}

	.ph-meta {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	.ph-cta {
		flex: none;
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		color: #0e6e48;
		white-space: nowrap;
	}

	.corridor-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 16px;
	}

	.bid-compare {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
		margin: 12px 0;
	}

	.bc-box {
		padding: 10px 12px;
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		background: var(--page);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.bc-label {
		font-family: var(--font-mono);
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--ink-muted);
	}

	.bc-val {
		font-size: 22px;
		letter-spacing: -0.02em;
		color: var(--ink);
	}

	.bc-val.hot {
		color: var(--red);
	}

	.bc-val.better {
		color: var(--green);
	}

	.turnover-rows {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-top: 6px;
	}

	.tr-row {
		display: grid;
		grid-template-columns: 112px minmax(0, 1fr) 74px;
		align-items: center;
		gap: 12px;
	}

	.tr-boro {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}

	.tr-bars {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.tr-bar-line {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.tr-fill {
		height: 7px;
		border-radius: 3px;
		display: block;
	}

	.tr-fill.open {
		background: #0e7c4f;
	}

	.tr-fill.closed {
		background: #c4281c;
	}

	.tr-num {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 10px;
		white-space: nowrap;
	}

	.tr-num.open {
		color: #0e6e48;
	}

	.tr-num.closed {
		color: #b42318;
	}

	.tr-net {
		text-align: right;
		font-family: var(--font-mono);
		font-size: 11.5px;
		color: var(--muted);
	}

	.tr-net.better {
		color: var(--green);
	}

	.tr-net.worse {
		color: var(--red);
	}

	.bc-sub {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-muted);
	}

	.bid-list {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--rule);
	}

	.bid-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 7px 4px;
		border-bottom: 1px solid var(--rule);
		text-decoration: none;
		color: inherit;
	}

	.bid-row:hover {
		background: var(--page);
	}

	.br-name {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.br-name strong {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.br-name span {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-muted);
	}

	.br-rate {
		flex-shrink: 0;
		font-family: var(--font-mono);
		font-size: 12.5px;
		color: var(--ink);
	}

	.br-rate.hot {
		color: var(--red);
	}

	.transit-note {
		font-size: 12px;
		color: var(--ink-muted);
		margin: 8px 0 14px;
		line-height: 1.45;
	}

	.transit-bars {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.tb-row {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.tb-top {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}

	.tb-label {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}

	.tb-rate {
		font-family: var(--font-mono);
		font-size: 12.5px;
		color: var(--ink);
	}

	.vz-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.vz-kicker {
		color: #b45309;
	}

	.vz-map-cta {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 6px 11px;
		border-radius: var(--radius-sm);
		border: 1px solid rgba(217, 119, 6, 0.35);
		background: #fffbeb;
		color: #92400e;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		text-decoration: none;
		white-space: nowrap;
		transition: background 0.12s ease, border-color 0.12s ease;
	}

	.vz-map-cta:hover {
		background: #fef3c7;
		border-color: #d97706;
	}

	.vz-cta-swatch {
		width: 11px;
		height: 3px;
		border-radius: 2px;
		background: #d97706;
	}

	.vz-compare {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}

	.vz-box-on {
		border-color: rgba(217, 119, 6, 0.35);
		background: #fffdf7;
	}

	.vz-split {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 22px;
		margin-top: 14px;
	}

	.vz-col {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.vz-subhead {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--ink-muted);
	}

	.vz-boro-cnt {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 400;
		color: var(--ink-muted);
		margin-left: 4px;
	}

	.cat-bar-fill.vz-bar-fill {
		background: #d97706;
	}

	@media (max-width: 820px) {
		.vz-compare,
		.vz-split {
			grid-template-columns: 1fr;
		}
	}

	.tb-rate.hot {
		color: var(--red);
	}

	.tb-meta {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-muted);
	}

	@media (max-width: 900px) {
		.corridor-grid {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.trends-header {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
	}

	.trends-header h1 {
		font-size: clamp(22px, 2.6vw, 28px);
		margin-top: 3px;
		letter-spacing: -0.025em;
	}

	.back-map-btn {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 500;
		color: var(--ink);
		text-decoration: none;
		padding: 6px 11px;
		border: 1px solid var(--line);
		border-radius: var(--radius-sm);
		background: var(--panel);
	}

	.back-map-btn:hover {
		border-color: var(--ink);
	}

	/* 5-Metric Swiss Scorecard */
	.scorecard {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		overflow: hidden;
	}

	.sc-cell {
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		border-right: 1px solid var(--rule);
	}

	.sc-cell:last-child {
		border-right: 0;
	}

	.sc-label {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.sc-val {
		font-family: var(--font-mono);
		font-size: 24px;
		font-weight: 600;
		letter-spacing: -0.03em;
		color: var(--ink);
		line-height: 1.1;
	}

	.sc-sub {
		font-size: 11.5px;
		color: var(--muted);
		line-height: 1.35;
	}

	.sc-sub em {
		font-style: normal;
		font-family: var(--font-mono);
		font-weight: 600;
	}

	.worse {
		color: var(--red) !important;
	}

	.better {
		color: var(--green) !important;
	}

	/* Charts */
	.charts-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
		gap: 16px;
	}

	.chart-card {
		min-width: 0;
		padding: 16px 18px 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.chart-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	.chart-head h2,
	.section-head h2 {
		font-size: 16px;
		margin-top: 2px;
		letter-spacing: -0.015em;
	}

	.chart-readout {
		display: flex;
		align-items: baseline;
		gap: 7px;
		font-family: var(--font-mono);
		white-space: nowrap;
	}

	.cr-q {
		font-size: 10.5px;
		color: var(--muted);
	}

	.chart-readout b {
		font-size: 16px;
		font-weight: 600;
		color: var(--ink);
	}

	.series-toggles {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.series-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 8px;
		border-radius: 4px;
		border: 1px solid var(--rule);
		background: var(--page);
		font-size: 11px;
		color: var(--muted);
		cursor: pointer;
		transition: border-color 0.1s ease, background 0.1s ease;
	}

	.series-pill i {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		opacity: 0.35;
	}

	.series-pill.on {
		background: var(--panel);
		border-color: var(--line);
		color: var(--ink);
	}

	.series-pill.on i {
		opacity: 1;
	}

	.series-pill b {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
	}

	.flow-controls {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.flow-scope-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.fscope-pill {
		padding: 2.5px 7px;
		border-radius: 4px;
		border: 1px solid var(--rule);
		background: var(--page);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
		transition: border-color 0.1s ease, background 0.1s ease, color 0.1s ease;
	}

	.fscope-pill:hover {
		color: var(--ink);
		border-color: var(--line);
	}

	.fscope-pill.on {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.flow-sub-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		flex-wrap: wrap;
	}

	.mini-seg {
		display: inline-flex;
		padding: 2px;
		gap: 2px;
		background: var(--quiet);
		border-radius: 5px;
	}

	.mini-seg button {
		border: 0;
		background: transparent;
		padding: 2.5px 7px;
		border-radius: 3.5px;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
	}

	.mini-seg button.active {
		background: var(--panel);
		color: var(--ink);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
	}

	.flow-summary-line {
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
		display: flex;
		flex-wrap: nowrap;
		gap: 6px;
		align-items: center;
		min-height: 20px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.flow-summary-line b {
		font-family: var(--font-mono);
		color: var(--ink);
		font-weight: 600;
	}

	.flow-summary-line .dot {
		color: var(--line);
	}

	.chart-svg {
		width: 100%;
		height: auto;
		display: block;
		user-select: none;
	}

	/* Movers & Categories */
	.movers-section,
	.cats-section {
		padding: 18px 20px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.section-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.movers-controls {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.boro-clear-pill {
		border: 1px solid var(--ink);
		background: var(--ink);
		color: #ffffff;
		padding: 4px 9px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
	}

	.boro-clear-pill:hover {
		opacity: 0.85;
	}

	.seg-tabs {
		display: inline-flex;
		padding: 3px;
		gap: 2px;
		background: var(--quiet);
		border-radius: var(--radius-sm);
	}

	.seg-tabs button {
		border: 0;
		background: transparent;
		padding: 4px 10px;
		border-radius: 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
	}

	.seg-tabs button.active {
		background: var(--panel);
		color: var(--ink);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
	}

	.movers-cols {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 18px;
	}

	.col-title {
		display: flex;
		align-items: center;
		gap: 7px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		margin-bottom: 8px;
	}

	.dot-ind {
		width: 7px;
		height: 7px;
		border-radius: 50%;
	}

	.dot-ind.better {
		background: var(--green);
	}

	.dot-ind.worse {
		background: var(--red);
	}

	.mover-list {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.mover-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 11px;
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		transition: border-color 0.1s ease, background 0.1s ease;
	}

	.mover-row:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.mr-copy {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.mr-copy strong {
		font-size: 12.5px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.mr-copy span {
		font-size: 11px;
		color: var(--muted);
	}

	.mr-nums {
		text-align: right;
		flex: none;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
	}

	.mr-nums b {
		font-family: var(--font-mono);
		font-size: 12.5px;
		font-weight: 600;
	}

	.mr-nums small {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	/* Categories */
	.cat-table {
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.cat-row {
		display: grid;
		grid-template-columns: minmax(160px, 260px) 1fr 56px 96px;
		align-items: center;
		gap: 12px;
		font-size: 12.5px;
	}

	.cat-name {
		color: var(--ink);
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cat-bar-track {
		height: 7px;
		border-radius: 3px;
		background: var(--quiet);
		overflow: hidden;
	}

	.cat-bar-fill {
		height: 100%;
		border-radius: 3px;
		background: #4b4b47;
	}

	.cat-bar-fill.hot {
		background: #c4281c;
	}

	.cat-rate {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 600;
		text-align: right;
		color: var(--ink);
	}

	.cat-count {
		font-family: var(--font-mono);
		font-size: 11px;
		text-align: right;
		color: var(--muted);
	}

	.trends-footnote {
		font-size: 12px;
		color: var(--muted);
		line-height: 1.55;
		padding-top: 6px;
		border-top: 1px solid var(--rule);
	}

	.trends-footnote strong {
		color: var(--ink-soft);
		font-weight: 600;
	}

	@media (max-width: 960px) {
		.scorecard {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}

		.sc-cell {
			border-bottom: 1px solid var(--rule);
		}

		.charts-grid,
		.movers-cols {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	@media (max-width: 600px) {
		.cat-row {
			grid-template-columns: 1fr 64px 52px;
		}

		.cat-count {
			display: none;
		}
	}
</style>
