<script lang="ts">
	import { tick, untrack } from 'svelte';
	import type { PageData } from './$types';
	import { pct, ptsDiff, numFmt, rateTone, deltaPts, deltaTone, signedNum } from '$lib/format';
	import { clusterBriefClientCache, getMergedLiveReconciliations, warmBlock } from '$lib/clientCache';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import {
		adjustSegmentForCurrentTruth,
		isConfirmedOperatingOpening,
		type AdjustedSegmentResult
	} from '$lib/currentVacancy';
	import TopBar from '$lib/components/TopBar.svelte';
	import ClusterGridSvg from '$lib/components/ClusterGridSvg.svelte';
	import ClusterCohesion from '$lib/components/ClusterCohesion.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();

	let highlightedStreetSlug = $state<string | null>(null);
	let highlightedSegId = $state<string | null>(null);
	let highlightedNeighborId = $state<string | null>(null);
	let hoveringSafety = $state(false);
	let sidebarTab = $state<'blocks' | 'analytics'>('blocks');
	let blockListTab = $state<'hot' | 'worsening' | 'improving' | 'filings'>('hot');
	let blockWatchlist: HTMLElement | undefined = $state();
	let activityTab: HTMLButtonElement | undefined = $state();

	$effect(() => {
		void cluster.id;
		sidebarTab = 'blocks';
	});

	async function showLiveActivity() {
		sidebarTab = 'blocks';
		blockListTab = 'filings';
		// Wait for the activity rows to render before revealing the sidebar section.
		await tick();
		activityTab?.focus({ preventScroll: true });
		blockWatchlist?.scrollIntoView({
			behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
			block: 'start'
		});
	}
	let aiTakeaway = $state('');
	let aiTakeawayCites = $state<Array<{ title: string; url: string }>>([]);
	let aiTakeawayId = $state('');
	let aiTakeawayLoading = $state(false);

	const cluster = $derived(data.shard.cluster);
	const corridorCtx = $derived(data.corridorContext?.byCluster?.[cluster.id] ?? null);
	const mtaWindowLabel = $derived(data.corridorContext?.mtaWindowLabel ?? '');
	const cityRate = $derived(data.clustersData.meta.citywideRate);

	function formatRiders(n: number): string {
		if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
		return String(n);
	}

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
	const dofYear = $derived(
		data.clustersData.meta.latestDofYear ??
			data.clustersData.meta.dofHistory?.[data.clustersData.meta.dofHistory.length - 1]?.year ??
			2025
	);

	// Find specific anchor buildings driving this cluster's vacancy (so AI explains *what* went dark or came online!)
	const topVacantBuildings = $derived.by(() => {
		const byBbl = new Map<
			string,
			{ address: string; street: string; vacant: number; total: number }
		>();
		for (const det of Object.values(data.shard.segmentDetails)) {
			for (const sf of det.storefronts || []) {
				const key = (sf.bbl || '').split('.')[0].trim() || sf.address.toLowerCase();
				if (!key) continue;
				const cur = byBbl.get(key) || {
					address: sf.address,
					street: det.streetName,
					vacant: 0,
					total: 0
				};
				cur.total++;
				if (sf.vacant) cur.vacant++;
				byBbl.set(key, cur);
			}
		}
		const clusterVac = Math.max(1, cluster.vacant_storefronts);
		return [...byBbl.values()]
			.filter((b) => b.vacant > 0)
			.sort((a, b) => b.vacant - a.vacant || b.total - a.total)
			.slice(0, 5)
			.map((b) => ({
				...b,
				shareOfClusterPct: Math.round((b.vacant / clusterVac) * 100)
			}));
	});

	// Predictively warm any hovered block segment in the SVG grid or block list
	$effect(() => {
		const sid = highlightedSegId;
		const cid = cluster.id;
		if (!sid) return;
		const t = setTimeout(() => warmBlock(cid, sid), 120);
		return () => clearTimeout(t);
	});

	$effect(() => {
		const cid = cluster.id;
		const hit = clusterBriefClientCache.get(cid);
		if (hit) {
			aiTakeaway = hit.summary;
			aiTakeawayCites = hit.citations;
			aiTakeawayId = cid;
			aiTakeawayLoading = false;
			return;
		}
		const controller = new AbortController();
		if (untrack(() => aiTakeawayId !== cid)) {
			aiTakeaway = '';
			aiTakeawayCites = [];
		}
		aiTakeawayLoading = true;

		const payload = untrack(() => ({
			id: cid,
			name: cluster.name,
			borough: cluster.borough,
			rate: Math.round(cluster.vacancy_rate * 1000) / 10,
			cityRate: Math.round(cityRate * 1000) / 10,
			vacant: cluster.vacant_storefronts,
			total: cluster.total_storefronts,
			yoyChange:
				cluster.yoy_change !== null && cluster.yoy_change !== undefined
					? Math.round(cluster.yoy_change * 1000) / 10
					: null,
			history: (cluster.history || []).map((h) => ({
				year: h.year,
				rate: Math.round(h.rate * 1000) / 10,
				vacant: h.vacant,
				total: h.total
			})),
			topStreets: data.shard.streetsList.slice(0, 6).map((s) => ({
				name: s.name,
				rate: Math.round(s.rate * 1000) / 10,
				vacant: s.vacant,
				total: s.total
			})),
			worstBlocks: hardestHitBlocks.slice(0, 4).map((b) => ({
				street: b.streetName,
				between: b.between,
				vacant: b.vacant,
				total: b.total,
				prevVacant: b.prevVacant,
				delta: b.vacantDelta
			})),
			topVacantBuildings,
			neighbors: data.shard.borderClusters.slice(0, 4).map((n) => ({
				name: n.name,
				rate: Math.round(n.vacancy_rate * 1000) / 10
			})),
			bid: corridorCtx?.bid
				? { name: corridorCtx.bid.name, coveragePct: corridorCtx.bid.coveragePct }
				: null,
			subway: corridorCtx?.subway
				? {
						station: corridorCtx.subway.station,
						annualRiders: corridorCtx.subway.annualRiders,
						recoveryPct: corridorCtx.subway.recoveryPct,
						yoyPct: corridorCtx.subway.yoyPct
					}
				: null,
			visionZero:
				corridorCtx?.visionZero && corridorCtx.visionZero.storefrontPct >= 25
					? {
							storefrontPct: corridorCtx.visionZero.storefrontPct,
							corridors: corridorCtx.visionZero.corridors,
							priorityIntersections: corridorCtx.visionZero.priorityIntersections,
							priorSipCount: corridorCtx.visionZero.priorSipCount,
							latestSipYear: corridorCtx.visionZero.latestSipYear
						}
					: null
		}));

		fetch('/api/ai/cluster-brief', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			signal: controller.signal
		})
			.then((r) => (r.ok ? r.json() : null))
			.then(
				(
					res: {
						configured?: boolean;
						summary?: string;
						citations?: Array<{ title: string; url: string }>;
					} | null
				) => {
					if (!controller.signal.aborted && res?.summary) {
						aiTakeaway = res.summary;
						aiTakeawayCites = res.citations || [];
						aiTakeawayId = cid;
						clusterBriefClientCache.set(cid, {
							summary: res.summary,
							citations: res.citations || []
						});
					}
				}
			)
			.catch(() => {})
			.finally(() => {
				if (!controller.signal.aborted) aiTakeawayLoading = false;
			});

		return () => controller.abort();
	});

	// Compact yearly net empty-storefront swing (+ = fewer empty / filled, - = more empty)
	let hoveredClusterYr = $state<number | null>(null);
	const clusterNetBars = $derived.by(() => {
		const hist = [...(cluster.history || [])].sort((a, b) => a.year - b.year);
		if (hist.length < 2) return [];
		const out: Array<{
			year: number;
			prevYear: number;
			net: number;
			rateDiff: number;
			vacant: number;
			total: number;
		}> = [];
		for (let i = 1; i < hist.length; i++) {
			const prev = hist[i - 1];
			const cur = hist[i];
			out.push({
				year: cur.year,
				prevYear: prev.year,
				net: prev.vacant - cur.vacant,
				rateDiff: cur.rate - prev.rate,
				vacant: cur.vacant,
				total: cur.total
			});
		}
		return out;
	});
	const clusterNetMaxAbs = $derived(Math.max(2, ...clusterNetBars.map((b) => Math.abs(b.net))));
	const activeClusterNetBar = $derived(
		hoveredClusterYr !== null
			? clusterNetBars.find((b) => b.year === hoveredClusterYr) ?? clusterNetBars[clusterNetBars.length - 1]
			: clusterNetBars[clusterNetBars.length - 1] ?? null
	);

	const openingsByBbl = $derived(liveSignals.openings?.byBbl ?? {});
	const closingsByBbl = $derived(liveSignals.closings?.byBbl ?? {});
	const liveByBbl = $derived(getMergedLiveReconciliations(liveSignals.liveReconciliations));

	const adjustedBySegId = $derived.by(() => {
		const map = new Map<string, AdjustedSegmentResult>();
		const signals = { openingsByBbl, closingsByBbl, liveByBbl };
		for (const seg of data.shard.segments) {
			map.set(seg.id, adjustSegmentForCurrentTruth(seg, data.shard.segmentDetails[seg.id], signals));
		}
		return map;
	});

	// Top 5 hardest-hit blocks using our single best current vacancy view
	const hardestHitBlocks = $derived.by(() => {
		const eff = (s: (typeof data.shard.segments)[number]) => adjustedBySegId.get(s.id) ?? s;
		const withVacancy = data.shard.segments.filter((s) => eff(s).vacant > 0);
		const meaningful = withVacancy.filter((s) => s.total >= 3);
		const pool = meaningful.length >= 3 ? meaningful : withVacancy;
		return [...pool]
			.sort((a, b) => eff(b).rate - eff(a).rate || eff(b).vacant - eff(a).vacant)
			.slice(0, 5);
	});

	const worseningBlocks = $derived.by(() =>
		[...data.shard.segments]
			.filter((s) => {
				const adj = adjustedBySegId.get(s.id);
				return (s.vacantDelta ?? 0) > 0 || (s.yoyChange ?? 0) > 0.02 || (adj?.closedCount ?? 0) > 0;
			})
			.sort((a, b) => {
				const da = (a.vacantDelta ?? 0) + (adjustedBySegId.get(a.id)?.netVacantDelta ?? 0);
				const db = (b.vacantDelta ?? 0) + (adjustedBySegId.get(b.id)?.netVacantDelta ?? 0);
				return db - da || (b.yoyChange ?? 0) - (a.yoyChange ?? 0);
			})
			.slice(0, 5)
	);

	const improvingBlocks = $derived.by(() =>
		[...data.shard.segments]
			.filter((s) => {
				const adj = adjustedBySegId.get(s.id);
				return (s.vacantDelta ?? 0) < 0 || (s.yoyChange ?? 0) < -0.02 || (adj?.reopenedCount ?? 0) > 0;
			})
			.sort((a, b) => {
				const da = (a.vacantDelta ?? 0) + (adjustedBySegId.get(a.id)?.netVacantDelta ?? 0);
				const db = (b.vacantDelta ?? 0) + (adjustedBySegId.get(b.id)?.netVacantDelta ?? 0);
				return da - db || (a.yoyChange ?? 0) - (b.yoyChange ?? 0);
			})
			.slice(0, 5)
	);

	const clusterLiveSummary = $derived.by(() => {
		const seenReopened = new Set<string>();
		const seenClosed = new Set<string>();
		const seenEvicted = new Set<string>();
		const seenRedev = new Set<string>();
		const seenFilings = new Set<string>();
		const reopenedNames: string[] = [];

		for (const det of Object.values(data.shard.segmentDetails)) {
			for (const sf of det.storefronts || []) {
				if (!sf.bbl) continue;
				const b = sf.bbl.split('.')[0].trim();
				if (!b) continue;
				const rec = liveByBbl[b];
				if (sf.vacant) {
					const sig = openingsByBbl[b];
					if (rec?.status === 'reopened' || isConfirmedOperatingOpening(sig)) {
						if (!seenReopened.has(b)) {
							seenReopened.add(b);
							const name = rec?.businessName || sig?.label || '';
							if (name && reopenedNames.length < 3 && !reopenedNames.includes(name)) {
								reopenedNames.push(name);
							}
						}
						continue;
					}
					if (
						rec?.status === 'demolished' ||
						rec?.status === 'redevelopment' ||
						sig?.kind === 'demolished' ||
						sig?.kind === 'redevelopment'
					) {
						seenRedev.add(b);
						continue;
					}
					if (sig) {
						seenFilings.add(b);
					}
				} else {
					const csig = closingsByBbl[b];
					if (rec?.status === 'closed' || csig) {
						seenClosed.add(b);
						if (csig?.kind === 'evicted') seenEvicted.add(b);
					}
				}
			}
		}

		return {
			reopened: seenReopened.size,
			closed: seenClosed.size,
			evicted: seenEvicted.size,
			redev: seenRedev.size,
			filings: seenFilings.size,
			total:
				seenReopened.size + seenClosed.size + seenRedev.size + seenFilings.size,
			reopenedNames
		};
	});

	const currentClusterVacant = $derived(
		Math.max(
			0,
			Math.min(
				cluster.total_storefronts,
				cluster.vacant_storefronts - clusterLiveSummary.reopened + clusterLiveSummary.closed
			)
		)
	);
	const currentClusterRate = $derived(
		cluster.total_storefronts > 0 ? currentClusterVacant / cluster.total_storefronts : cluster.vacancy_rate
	);
	const clusterHasLiveAdjustment = $derived(currentClusterVacant !== cluster.vacant_storefronts);

	const filingBlocks = $derived.by(() =>
		[...data.shard.segments]
			.filter((s) => (adjustedBySegId.get(s.id)?.activityCount ?? 0) > 0)
			.sort((a, b) => {
				const fa = adjustedBySegId.get(a.id);
				const fb = adjustedBySegId.get(b.id);
				const prioA =
					(fa?.evictedCount ?? 0) * 12 +
					(fa?.reopenedCount ?? 0) * 10 +
					(fa?.closedCount ?? 0) * 9 +
					(fa?.redevCount ?? 0) * 5 +
					(fa?.activityCount ?? 0);
				const prioB =
					(fb?.evictedCount ?? 0) * 12 +
					(fb?.reopenedCount ?? 0) * 10 +
					(fb?.closedCount ?? 0) * 9 +
					(fb?.redevCount ?? 0) * 5 +
					(fb?.activityCount ?? 0);
				return prioB - prioA || (fb?.vacant ?? b.vacant) - (fa?.vacant ?? a.vacant);
			})
			.slice(0, 10)
	);

	const visibleBlocks = $derived(
		blockListTab === 'filings'
			? filingBlocks
			: blockListTab === 'worsening'
				? worseningBlocks
				: blockListTab === 'improving'
					? improvingBlocks
					: hardestHitBlocks
	);

	function segColor(r: number): string {
		if (r >= 0.25) return '#8f1422';
		if (r >= 0.16) return '#d9381e';
		if (r >= 0.10) return '#e4724e';
		if (r > 0) return '#ebb09c';
		return '#c6c6bf';
	}
</script>

<svelte:head>
	<title>{cluster.name} ({pct(cluster.vacancy_rate, 1)}) — NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="{cluster.vacant_storefronts} of {cluster.total_storefronts} storefronts empty across {cluster.segment_count} blocks in {cluster.borough}."
	/>
	<meta property="og:url" content="https://nycstorefront.com/cluster/{cluster.id}" />
	<meta property="og:title" content="{cluster.name} · {pct(cluster.vacancy_rate, 1)} Vacant" />
	<meta
		property="og:description"
		content="{cluster.vacant_storefronts} of {cluster.total_storefronts} storefronts empty across {cluster.segment_count} blocks in {cluster.borough}. Explore block by block on nycstorefront.com."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta name="twitter:title" content="{cluster.name} · {pct(cluster.vacancy_rate, 1)} Vacant" />
	<meta
		name="twitter:description"
		content="{cluster.vacant_storefronts}/{cluster.total_storefronts} storefronts empty across {cluster.segment_count} blocks in {cluster.borough}."
	/>
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="shell">
	<TopBar
		{cityRate}
		clustersData={data.clustersData}
		cluster={{ id: cluster.id, name: cluster.name, rate: currentClusterRate }}
	/>

	<main class="split">
		<section class="grid-pane">
			<ClusterGridSvg
				shard={data.shard}
				clustersData={data.clustersData}
				{adjustedBySegId}
				safetyCorridorBySegId={corridorCtx?.visionZero?.segmentCorridor ?? {}}
				safetyCornerBySegId={corridorCtx?.visionZero?.segmentCorner ?? {}}
				highlightSafety={hoveringSafety}
				{highlightedStreetSlug}
				{highlightedSegId}
				{highlightedNeighborId}
				onHoverStreet={(slug) => (highlightedStreetSlug = slug)}
				onHoverSegment={(sid) => (highlightedSegId = sid)}
				onHoverNeighbor={(nid) => (highlightedNeighborId = nid)}
			/>
		</section>

		<aside class="info-pane">
			<!-- 1. Compact Cluster Story Brief -->
			<div class="cluster-head surface">
				<div class="ch-top">
					<span class="kicker">{cluster.borough} · Cluster · DOF {dofYear}</span>
					<div class="ch-actions">
						<ShareButton
							compact
							summary="{cluster.name} ({cluster.borough}): {pct(cluster.vacancy_rate, 1)} storefront vacancy ({cluster.vacant_storefronts}/{cluster.total_storefronts} empty)"
						/>
					</div>
				</div>
				<h1>{cluster.name}</h1>

				<div class="stat-row">
					<div
						class="stat-cell"
						title={clusterHasLiveAdjustment
							? `Current view incorporating ${clusterLiveSummary.reopened} reopened & ${clusterLiveSummary.closed} closed since DOF ${dofYear} (DOF ${dofYear} baseline: ${pct(cluster.vacancy_rate, 1)}, ${cluster.vacant_storefronts}/${cluster.total_storefronts} empty; citywide DOF avg: ${pct(cityRate, 1)})`
							: `Deduplicated NYC DOF ${dofYear} storefront filings (citywide DOF avg: ${pct(cityRate, 1)})`}
					>
						<b class="big {rateTone(currentClusterRate)}">{pct(currentClusterRate, 1)}</b>
						<span>Vacancy ({ptsDiff(currentClusterRate, cityRate)})</span>
					</div>
					<div class="stat-cell">
						<b class="big">{numFmt(currentClusterVacant)}</b>
						<span>of {numFmt(cluster.total_storefronts)} empty</span>
					</div>
					<div class="stat-cell">
						<b class="big">{cluster.segment_count}</b>
						<span>blocks</span>
					</div>
				</div>

				{#if corridorCtx?.bid || corridorCtx?.subway || (corridorCtx?.visionZero && (corridorCtx.visionZero.storefrontPct >= 15 || corridorCtx.visionZero.onCorridorCount >= 10)) || clusterLiveSummary.total > 0}
					<div class="ctx-chips" aria-label="Corridor context and recent activity">
						{#if corridorCtx?.bid}
							{#if corridorCtx.bid.url}
								<a
									href={corridorCtx.bid.url}
									target="_blank"
									rel="noopener noreferrer"
									class="ctx-chip"
									title="NYC Business Improvement District: {corridorCtx.bid.name} (founded {corridorCtx.bid.yearFounded ?? '—'}, covers {corridorCtx.bid.coveragePct}% of cluster storefronts)"
								>
									<em>BID</em>
									<span>{shortStreet(corridorCtx.bid.name)} ↗</span>
								</a>
							{:else}
								<span
									class="ctx-chip"
									title="NYC Business Improvement District: {corridorCtx.bid.name}"
								>
									<em>BID</em>
									<span>{shortStreet(corridorCtx.bid.name)}</span>
								</span>
							{/if}
						{/if}

						{#if corridorCtx?.subway}
							{@const sub = corridorCtx.subway}
							<span
								class="ctx-chip"
								title="Nearest MTA subway: {sub.station} ({sub.distanceM}m away) · {formatRiders(sub.annualRiders)}/yr ({mtaWindowLabel}){sub.recoveryPct !== null ? ` · ${sub.recoveryPct}% of 2019` : ''}{sub.yoyPct !== null ? ` · ${sub.yoyPct >= 0 ? '+' : ''}${sub.yoyPct}% YoY` : ''}"
							>
								<em>MTA</em>
								<span>
									{#if sub.recoveryPct !== null}
										<b class:good={sub.recoveryPct >= 85} class:low={sub.recoveryPct < 70}>{sub.recoveryPct}%</b> of '19
									{:else}
										{formatRiders(sub.annualRiders)}/yr
									{/if}
								</span>
							</span>
						{/if}

						{#if corridorCtx?.visionZero && (corridorCtx.visionZero.storefrontPct >= 15 || corridorCtx.visionZero.onCorridorCount >= 10)}
							{@const vz = corridorCtx.visionZero}
							<a
								href="/trends#safety-corridors"
								class="ctx-chip vz"
								onmouseenter={() => (hoveringSafety = true)}
								onmouseleave={() => (hoveringSafety = false)}
								title="NYC DOT 2029 Vision Zero Priority Corridors: {vz.storefrontPct}% of storefronts ({vz.corridors.slice(0, 3).map(shortStreet).join(', ')}){vz.priorityIntersections > 0 ? ` · ${vz.priorityIntersections} priority intersections` : ''}. Hover to spotlight on blueprint."
							>
								<em>DOT</em>
								<span>2029 Safety · {vz.storefrontPct}%</span>
							</a>
						{/if}

						{#if clusterLiveSummary.total > 0}
							{@const liveParts = [
								clusterLiveSummary.reopened > 0 ? `${clusterLiveSummary.reopened} reopened` : '',
								clusterLiveSummary.closed > 0 ? `${clusterLiveSummary.closed} closed` : '',
								clusterLiveSummary.redev > 0 ? `${clusterLiveSummary.redev} redev` : '',
								clusterLiveSummary.filings > 0 && clusterLiveSummary.reopened === 0 && clusterLiveSummary.closed === 0
									? `${clusterLiveSummary.filings} ${clusterLiveSummary.filings === 1 ? 'filing' : 'filings'}`
									: ''
							].filter(Boolean)}
							<button
								type="button"
								class="ctx-chip live"
								class:has-closing={clusterLiveSummary.closed > 0 && clusterLiveSummary.reopened === 0}
								onclick={showLiveActivity}
								aria-controls="block-watchlist"
								title="Jump to blocks with post-{dofYear} reopenings, closings/evictions, demolitions, or opening filings"
							>
								<i
									class="live-chip-dot"
									class:is-closing={clusterLiveSummary.closed > 0 && clusterLiveSummary.reopened === 0}
									aria-hidden="true"
								></i>
								<span>{liveParts.join(' · ')} →</span>
							</button>
						{/if}
					</div>
				{/if}

				{#if aiTakeaway}
					<div class="ai-takeaway">
						<span class="ai-tag">✦ Why It Looks Like This</span>
						<p>{aiTakeaway}</p>
						{#if aiTakeawayCites.length > 0}
							<div class="ai-cites">
								{#each aiTakeawayCites as c}
									<a
										href={c.url}
										target="_blank"
										rel="noopener noreferrer"
										class="ai-cite"
										title={c.url}
									>
										{c.title} ↗
									</a>
								{/each}
							</div>
						{/if}
					</div>
				{:else if aiTakeawayLoading}
					<div class="ai-takeaway">
						<span class="ai-tag muted">✦ Investigating what’s driving this cluster…</span>
						<div class="ai-shimmer" aria-hidden="true">
							<span class="sh-l w1"></span>
							<span class="sh-l w2"></span>
						</div>
					</div>
				{/if}
			</div>

			<!-- 2. Unified Lower Workspace: Clickable Blocks (default, above the fold) | Trends & Grouping -->
			<section id="block-watchlist" class="workspace-card surface" bind:this={blockWatchlist}>
				<div class="ws-tabs" role="tablist" aria-label="Cluster sidebar view">
					<button
						type="button"
						role="tab"
						aria-selected={sidebarTab === 'blocks'}
						class="ws-tab"
						class:active={sidebarTab === 'blocks'}
						onclick={() => (sidebarTab = 'blocks')}
					>
						Blocks <span class="ws-cnt">{cluster.segment_count}</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={sidebarTab === 'analytics'}
						class="ws-tab"
						class:active={sidebarTab === 'analytics'}
						onclick={() => (sidebarTab = 'analytics')}
					>
						Trends &amp; Grouping
					</button>
				</div>

				{#if sidebarTab === 'blocks'}
					{#if hardestHitBlocks.length > 0}
						<div class="ws-body">
							<div class="hb-tabs" role="tablist" aria-label="Filter notable blocks">
								<button
									type="button"
									role="tab"
									aria-selected={blockListTab === 'hot'}
									class:active={blockListTab === 'hot'}
									onclick={() => (blockListTab = 'hot')}
								>
									Empty
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={blockListTab === 'worsening'}
									class:active={blockListTab === 'worsening'}
									onclick={() => (blockListTab = 'worsening')}
								>
									Worsening
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={blockListTab === 'improving'}
									class:active={blockListTab === 'improving'}
									onclick={() => (blockListTab = 'improving')}
								>
									Improving
								</button>
								{#if filingBlocks.length > 0}
									<button
										type="button"
										role="tab"
										bind:this={activityTab}
										aria-selected={blockListTab === 'filings'}
										class:active={blockListTab === 'filings'}
										onclick={() => (blockListTab = 'filings')}
										title="Blocks with DOF-vacant buildings that have reopened, been demolished, or filed post-{dofYear} permits/licenses"
									>
										Activity <span class="tab-cnt">{filingBlocks.length}</span>
									</button>
								{/if}
							</div>

							{#if visibleBlocks.length > 0}
								<div class="hb-list">
									{#each visibleBlocks as s (s.id)}
										{@const adj = adjustedBySegId.get(s.id)}
										{@const effRate = adj?.rate ?? s.rate}
										{@const effVacant = adj?.vacant ?? s.vacant}
										{@const isClosingTop = adj?.topKind === 'evicted' || adj?.topKind === 'closed'}
										<a
											href="/cluster/{cluster.id}/block/{s.id}"
											class="hb-row"
											class:active={highlightedSegId === s.id}
											onmouseenter={() => {
												highlightedStreetSlug = s.streetSlug;
												highlightedSegId = s.id;
												warmBlock(cluster.id, s.id);
											}}
											onmouseleave={() => {
												highlightedStreetSlug = null;
												highlightedSegId = null;
											}}
										>
											<span
												class="hb-dot"
												style="background:{blockListTab === 'filings'
													? isClosingTop
														? '#c4281c'
														: adj?.topKind === 'redev'
															? '#475569'
															: '#0e7c4f'
													: blockListTab === 'improving'
														? '#0e6e48'
														: blockListTab === 'worsening'
															? '#c4281c'
															: segColor(effRate)}"
											></span>
											<div class="hb-copy">
												<strong>{s.streetName}</strong>
												<span>
													{#if blockListTab === 'filings' && adj?.topLabel}
														{s.between} · {adj.topLabel}
													{:else}
														{s.between}
													{/if}
												</span>
											</div>
											<div class="hb-stat">
												{#if blockListTab === 'filings' && adj}
													<b
														class="filing-stat"
														class:is-closing={isClosingTop}
														class:is-redev={adj.topKind === 'redev'}
													>
														{#if adj.evictedCount > 0}
															{adj.evictedCount} evicted
														{:else if adj.closedCount > 0 && adj.reopenedCount === 0}
															{adj.closedCount} closed
														{:else if adj.reopenedCount > 0}
															{adj.reopenedCount} reopened
														{:else if adj.redevCount > 0}
															{adj.redevCount} demo/redev
														{:else}
															{adj.filingCount} {adj.filingCount === 1 ? 'filing' : 'filings'}
														{/if}
													</b>
													<small>{adj.topSources}</small>
												{:else if blockListTab === 'hot'}
													<b>{pct(effRate, 0)}</b>
													<small>
														{effVacant}/{s.total}
														{#if adj && adj.netVacantDelta !== 0}
															<em class={adj.netVacantDelta > 0 ? 'worse' : 'better'}>
																({signedNum(adj.netVacantDelta)} '26)
															</em>
														{:else if s.vacantDelta && s.vacantDelta !== 0}
															<em class={s.vacantDelta > 0 ? 'worse' : 'better'}>
																({signedNum(s.vacantDelta)})
															</em>
														{/if}
													</small>
												{:else}
													{@const netCombo = (s.vacantDelta ?? 0) + (adj?.netVacantDelta ?? 0)}
													<b class={blockListTab === 'worsening' ? 'worse' : 'better'}>
														{netCombo !== 0
															? `${signedNum(netCombo)} empty`
															: deltaPts(s.yoyChange, 0)}
													</b>
													<small>now {effVacant}/{s.total} ({pct(effRate, 0)})</small>
												{/if}
											</div>
										</a>
									{/each}
								</div>
							{:else}
								<p class="hb-empty">
									No blocks in this cluster {blockListTab === 'worsening' ? 'worsened' : 'improved'} meaningfully between {dofYear - 1} and {dofYear}.
								</p>
							{/if}
						</div>
					{/if}
				{:else}
					<div class="ws-body ws-analytics">
						{#if clusterNetBars.length >= 2 && activeClusterNetBar}
							<div
								class="net-strip in-analytics"
								role="region"
								aria-label="Annual empty storefront change 2022 to 2025"
								onmouseleave={() => (hoveredClusterYr = null)}
							>
								<div class="net-copy">
									<span class="trend-kicker">Yearly Empty Swing · DOF</span>
									<strong
										class="net-val"
										class:better={activeClusterNetBar.net > 0}
										class:worse={activeClusterNetBar.net < 0}
									>
										{#if activeClusterNetBar.net > 0}
											{activeClusterNetBar.net} fewer empty
										{:else if activeClusterNetBar.net < 0}
											+{Math.abs(activeClusterNetBar.net)} more empty
										{:else}
											Unchanged
										{/if}
									</strong>
									<span class="net-sub">
										'{String(activeClusterNetBar.prevYear).slice(-2)}→'{String(activeClusterNetBar.year).slice(-2)} · {activeClusterNetBar.vacant}/{activeClusterNetBar.total} empty
									</span>
								</div>
								<div class="net-bars">
									{#each clusterNetBars as b (b.year)}
										{@const pctH = Math.max(12, Math.round((Math.abs(b.net) / clusterNetMaxAbs) * 100))}
										{@const isHot = activeClusterNetBar.year === b.year}
										<button
											type="button"
											class="nb-col"
											class:hot={isHot}
											onmouseenter={() => (hoveredClusterYr = b.year)}
											onfocus={() => (hoveredClusterYr = b.year)}
											title="{b.prevYear}→{b.year}: {b.net > 0 ? `${b.net} fewer empty` : b.net < 0 ? `+${Math.abs(b.net)} more empty` : 'No change'} ({b.vacant}/{b.total} empty)"
										>
											<span class="nb-half pos">
												{#if b.net > 0}
													<i class="nb-bar pos" style="height:{pctH}%"></i>
												{/if}
											</span>
											<span class="nb-axis"></span>
											<span class="nb-half neg">
												{#if b.net < 0}
													<i class="nb-bar neg" style="height:{pctH}%"></i>
												{/if}
											</span>
											<span class="nb-yr">'{String(b.year).slice(-2)}</span>
										</button>
									{/each}
								</div>
							</div>
						{/if}

						<div class="cohesion-embed">
							<ClusterCohesion
								shard={data.shard}
								{cityRate}
								{highlightedStreetSlug}
								{highlightedNeighborId}
								onHoverStreet={(slug) => (highlightedStreetSlug = slug)}
								onHoverNeighbor={(nid) => (highlightedNeighborId = nid)}
							/>
						</div>
					</div>
				{/if}
			</section>
		</aside>
	</main>
</div>

<style>
	.shell {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		width: 100vw;
		overflow: hidden;
	}

	.split {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 1fr 348px;
	}

	.grid-pane {
		position: relative;
		min-height: 0;
		border-right: 1px solid var(--rule);
	}

	.info-pane {
		overflow-y: auto;
		background: var(--page);
		padding: 14px 16px 24px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.cluster-head {
		padding: 14px 16px;
	}

	.ctx-chips {
		margin-top: 10px;
		padding-top: 9px;
		border-top: 1px dashed var(--rule);
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.ctx-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 7px;
		border-radius: 5px;
		border: 1px solid var(--line);
		background: var(--page);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		line-height: 1.3;
		text-decoration: none;
		max-width: 100%;
		cursor: default;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	a.ctx-chip,
	button.ctx-chip {
		cursor: pointer;
	}

	a.ctx-chip:hover,
	button.ctx-chip:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.ctx-chip em {
		font-style: normal;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.05em;
		color: var(--ink-muted);
	}

	.ctx-chip span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.ctx-chip b {
		font-weight: 700;
	}

	.ctx-chip b.good {
		color: var(--green);
	}

	.ctx-chip b.low {
		color: var(--red);
	}

	.ctx-chip.vz {
		background: #fffbeb;
		border-color: rgba(217, 119, 6, 0.36);
		color: #92400e;
	}

	.ctx-chip.vz em {
		color: #b45309;
	}

	.ctx-chip.vz:hover {
		background: #fef3c7;
		border-color: #d97706;
	}

	.ctx-chip.live {
		background: #f0faf5;
		border-color: rgba(14, 124, 79, 0.3);
		color: #0e6e48;
		font-weight: 600;
	}

	.ctx-chip.live:hover {
		background: #e2f6ec;
		border-color: #0e7c4f;
	}

	.ctx-chip.live.has-closing {
		background: #fef2f2;
		border-color: rgba(180, 35, 24, 0.3);
		color: #b42318;
	}

	.ctx-chip.live.has-closing:hover {
		background: #fee2e2;
		border-color: #b42318;
	}

	.live-chip-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #12a162;
		flex: none;
	}

	.live-chip-dot.is-closing {
		background: #c4281c;
	}

	.workspace-card {
		scroll-margin-top: 12px;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	.ws-tabs {
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-bottom: 1px solid var(--rule);
		background: var(--page);
	}

	.ws-tab {
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		padding: 9px 10px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.03em;
		color: var(--muted);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		transition: color 0.12s ease, background 0.12s ease, border-color 0.12s ease;
	}

	.ws-tab:hover {
		color: var(--ink);
	}

	.ws-tab.active {
		color: var(--ink);
		background: var(--panel);
		border-bottom-color: var(--ink);
	}

	.ws-cnt {
		font-size: 9.5px;
		font-weight: 600;
		color: var(--muted);
		background: var(--quiet);
		padding: 0 5px;
		border-radius: 999px;
	}

	.ws-body {
		padding: 11px 14px 13px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.ws-analytics {
		gap: 10px;
	}

	.net-strip.in-analytics {
		margin-top: 0;
		padding-top: 0;
		border-top: 0;
		padding-bottom: 10px;
		border-bottom: 1px dashed var(--rule);
	}

	.cohesion-embed :global(.cohesion) {
		border: 0;
		box-shadow: none;
		padding: 0;
		background: transparent;
	}

	.ch-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.cluster-head h1 {
		font-size: 16.5px;
		margin: 3px 0 8px;
		line-height: 1.25;
	}

	.stat-row {
		display: grid;
		grid-template-columns: 1.2fr 1fr 0.75fr;
		gap: 8px;
	}

	.stat-cell .big {
		display: block;
		font-family: var(--font-mono);
		font-size: 17px;
		font-weight: 600;
		line-height: 1.1;
		letter-spacing: -0.02em;
	}

	.stat-cell .big.hot {
		color: var(--red);
	}

	.stat-cell .big.thriving {
		color: var(--green);
	}

	.stat-cell span {
		font-size: 10.5px;
		color: var(--muted);
		display: block;
		margin-top: 2px;
	}

	/* Top 5 Hardest-Hit Blocks */
	.hot-blocks {
		scroll-margin-top: 12px;
		padding: 12px 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.hb-head {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 7px;
	}

	.hb-sub {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
	}

	.hb-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.hb-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		transition: border-color 0.1s ease, background 0.1s ease;
	}

	.hb-row:hover,
	.hb-row.active {
		border-color: var(--ink);
		background: var(--panel);
	}

	.hb-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		flex: none;
	}

	.hb-copy {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}

	.hb-copy strong {
		font-size: 12px;
		font-weight: 600;
		line-height: 1.2;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.hb-copy span {
		font-size: 11px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.hb-stat {
		flex: none;
		text-align: right;
		font-family: var(--font-mono);
	}

	.hb-stat b {
		display: block;
		font-size: 12px;
		font-weight: 600;
		color: var(--red);
		line-height: 1.1;
	}

	.hb-stat small {
		font-size: 10px;
		color: var(--muted);
	}

	.hb-stat small em {
		font-style: normal;
		font-weight: 600;
	}

	.hb-stat .worse {
		color: var(--red);
	}

	.hb-stat .better {
		color: var(--green);
	}

	.ai-takeaway {
		margin-top: 10px;
		padding-top: 10px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.ai-tag {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: #b42318;
	}

	.ai-takeaway p {
		margin: 0;
		font-size: 12px;
		line-height: 1.48;
		color: var(--ink-soft);
	}

	.ai-tag.muted {
		color: var(--muted-light);
	}

	.ai-shimmer {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 3px 0 2px;
	}

	.sh-l {
		display: block;
		height: 10px;
		border-radius: 3px;
		background: linear-gradient(90deg, #efefe9 25%, #e4e4dc 50%, #efefe9 75%);
		background-size: 200% 100%;
		animation: cShimmer 1.35s infinite ease-in-out;
	}

	.sh-l.w1 { width: 94%; }
	.sh-l.w2 { width: 72%; }

	@keyframes cShimmer {
		0% { background-position: 200% 0; }
		100% { background-position: -200% 0; }
	}

	.ai-cites {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 2px;
	}

	.ai-cite {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted);
		text-decoration: none;
		padding: 1px 6px;
		border-radius: 99px;
		background: var(--page);
		border: 1px solid var(--rule);
		max-width: 185px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.ai-cite:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.trend-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.net-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-top: 10px;
		padding-top: 10px;
		border-top: 1px solid var(--rule);
	}

	.net-copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		flex: 1;
	}

	.net-val {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: 13px;
		font-weight: 600;
		line-height: 1.25;
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.net-val.better {
		color: var(--green);
	}

	.net-val.worse {
		color: var(--red);
	}

	.hb-stat b.filing-stat {
		color: #0e7a4d;
	}

	.hb-stat b.filing-stat.is-closing {
		color: #c4281c;
	}

	.hb-stat b.filing-stat.is-redev {
		color: #475569;
	}

	.live-activity-bar {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		margin-top: 10px;
		padding: 7px 10px;
		border: 1px solid rgba(14, 124, 79, 0.22);
		border-left: 3px solid #0e7c4f;
		border-radius: 6px;
		background: #f4fbf7;
		cursor: pointer;
		text-align: left;
		transition: background 120ms ease, border-color 120ms ease;
	}

	.live-activity-bar:hover {
		background: #e9f7ef;
		border-color: rgba(14, 124, 79, 0.42);
	}

	.lab-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: #0e7c4f;
		white-space: nowrap;
	}

	.lab-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		flex: 1;
		min-width: 0;
	}

	.lab-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 4px;
		white-space: nowrap;
	}

	.lab-pill.reopened {
		background: #dcfce7;
		color: #0e6e48;
	}

	.lab-pill.redev {
		background: #e2e8f0;
		color: #334155;
	}

	.lab-pill.filing {
		background: #ffffff;
		color: #0e7a4d;
		border: 1px solid rgba(14, 124, 79, 0.24);
	}

	.lab-go {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #0e7c4f;
		white-space: nowrap;
	}

	.ch-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}

	.net-sub {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: 10px;
		line-height: 1.3;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.net-bars {
		display: inline-flex;
		align-items: stretch;
		gap: 4px;
		flex: none;
	}

	.nb-col {
		width: 24px;
		border: 0;
		background: transparent;
		padding: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		cursor: pointer;
	}

	.nb-half {
		width: 14px;
		height: 15px;
		display: flex;
		justify-content: center;
	}

	.nb-half.pos {
		align-items: flex-end;
	}

	.nb-half.neg {
		align-items: flex-start;
	}

	.nb-axis {
		width: 100%;
		height: 1px;
		background: var(--line);
	}

	.nb-bar {
		width: 11px;
		border-radius: 1.5px;
		display: block;
		opacity: 0.58;
		transition: opacity 0.1s ease;
	}

	.nb-col.hot .nb-bar,
	.nb-col:hover .nb-bar {
		opacity: 1;
	}

	.nb-bar.pos {
		background: var(--green);
	}

	.nb-bar.neg {
		background: var(--red);
	}

	.nb-yr {
		font-family: var(--font-mono);
		font-size: 9px;
		color: var(--muted-light);
		margin-top: 2px;
	}

	.nb-col.hot .nb-yr {
		color: var(--ink);
		font-weight: 600;
	}

	.hb-tabs {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		width: 100%;
		gap: 2px;
		padding: 2px;
		background: var(--quiet);
		border-radius: 5px;
	}

	.hb-tabs button {
		border: 0;
		background: transparent;
		padding: 4px 4px;
		border-radius: 3.5px;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
		white-space: nowrap;
		text-align: center;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.hb-tabs button .tab-cnt {
		color: var(--muted-light);
		font-weight: 500;
	}

	.hb-tabs button.active {
		background: var(--panel);
		color: var(--ink);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
	}

	.hb-tabs button.active .tab-cnt {
		color: #0e7a4d;
	}

	.hb-empty {
		font-size: 11.5px;
		color: var(--muted);
		margin: 2px 0 0;
		line-height: 1.4;
	}

	@media (max-width: 960px) {
		.split {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: 52dvh 1fr;
		}
		.grid-pane {
			border-right: 0;
			border-bottom: 1px solid var(--rule);
		}
	}
</style>
