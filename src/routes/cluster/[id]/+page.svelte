<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import type { PageData } from './$types';
	import { pct, ptsDiff, numFmt, rateTone, deltaPts, deltaTone, signedNum } from '$lib/format';
	import {
		clusterBriefClientCache,
		getMergedLiveReconciliations,
		rememberBlockRoute,
		rememberBuildingRoute,
		warmBlock
	} from '$lib/clientCache';
	import { blockHref, buildingHref, clusterHref } from '$lib/urls';
	import { computeCurrentCityState } from '$lib/currentCityState';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import {
		adjustSegmentForCurrentTruth,
		getLivePeriodLabels,
		isConfirmedOperatingOpening,
		type AdjustedSegmentResult
	} from '$lib/currentVacancy';
	import TopBar from '$lib/components/TopBar.svelte';
	import ClusterGridSvg, { type MapOverlayMode } from '$lib/components/ClusterGridSvg.svelte';
	import ClusterCohesion from '$lib/components/ClusterCohesion.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';
	import LinkedProse from '$lib/components/LinkedProse.svelte';
	import { expandStreetVariants, type ProseLinkTarget } from '$lib/proseLinks';
	import { parseMapLens, withLens, type MapLens } from '$lib/lens';
	import type {
		DiningHonorItem,
		DiningRadarItem,
		DiningSegmentSummary,
		SafetyClusterStats,
		SafetyHotspot
	} from '$lib/types';

	let { data }: { data: PageData } = $props();

	const cluster = $derived(data.shard.cluster);

	let highlightedStreetSlug = $state<string | null>(null);
	let highlightedSegId = $state<string | null>(null);
	let highlightedNeighborId = $state<string | null>(null);
	let highlightedDiningKey = $state<string | null>(null);
	let activeLens = $state<MapLens>(parseMapLens(page.url.searchParams.get('lens')));
	let mapOverlay = $state<MapOverlayMode>('none');
	let sidebarTab = $state<'blocks' | 'context' | 'trends'>('blocks');
	let blockListTab = $state<'hot' | 'worsening' | 'improving' | 'filings'>('hot');
	let blockWatchlist: HTMLElement | undefined = $state();
	let activityTab: HTMLButtonElement | undefined = $state();

	// Lazy-loaded cluster-scoped Dining & Street Safety data (only fetched when lens is activated)
	let clusterDiningData = $state<{
		clusterId: string;
		honors: DiningHonorItem[];
		radar: DiningRadarItem[];
		bySegment: Record<string, DiningSegmentSummary>;
	} | null>(null);
	let clusterDiningLoading = $state(false);

	let clusterSafetyData = $state<{
		clusterId: string;
		sinceDate: string;
		latestCrashDate: string;
		cluster: SafetyClusterStats | null;
		hotspots: SafetyHotspot[];
		bySegment: Record<string, [number, number, number, number]>;
	} | null>(null);
	let clusterSafetyLoading = $state(false);

	let clusterDiningInFlightCid = '';
	let clusterSafetyInFlightCid = '';

	async function loadClusterDining(cid: string) {
		if (clusterDiningData?.clusterId === cid || clusterDiningInFlightCid === cid) return;
		clusterDiningInFlightCid = cid;
		clusterDiningLoading = true;
		try {
			const res = await fetch(`/api/dining-radar?cluster=${encodeURIComponent(cid)}`);
			if (res.ok) {
				const json = await res.json();
				if (cluster.id === cid) {
					clusterDiningData = json;
				}
			}
		} catch {
			// non-fatal
		} finally {
			if (clusterDiningInFlightCid === cid) {
				clusterDiningInFlightCid = '';
				clusterDiningLoading = false;
			}
		}
	}

	async function loadClusterSafety(cid: string) {
		if (clusterSafetyData?.clusterId === cid || clusterSafetyInFlightCid === cid) return;
		clusterSafetyInFlightCid = cid;
		clusterSafetyLoading = true;
		try {
			const res = await fetch(`/api/safety?cluster=${encodeURIComponent(cid)}`);
			if (res.ok) {
				const raw = await res.json();
				if (cluster.id === cid) {
					clusterSafetyData = { clusterId: cid, ...raw };
				}
			}
		} catch {
			// non-fatal
		} finally {
			if (clusterSafetyInFlightCid === cid) {
				clusterSafetyInFlightCid = '';
				clusterSafetyLoading = false;
			}
		}
	}

	function setLens(next: MapLens) {
		activeLens = next;
		if (next !== 'storefronts') mapOverlay = 'none';
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (next === 'storefronts') u.searchParams.delete('lens');
			else u.searchParams.set('lens', next);
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
		if (next === 'dining') void loadClusterDining(cluster.id);
		if (next === 'safety') void loadClusterSafety(cluster.id);
	}

	let lastClusterIdForUi = '';
	$effect(() => {
		const cid = cluster.id;
		const urlLens = parseMapLens(page.url.searchParams.get('lens'));
		const ov = page.url.searchParams.get('overlay');

		if (cid !== lastClusterIdForUi) {
			lastClusterIdForUi = cid;
			highlightedStreetSlug = null;
			highlightedSegId = null;
			highlightedNeighborId = null;
			highlightedDiningKey = null;
			if (ov !== 'activity') blockListTab = 'hot';
		}

		if (urlLens !== 'storefronts') {
			activeLens = urlLens;
			mapOverlay = 'none';
			untrack(() => {
				if (urlLens === 'dining') void loadClusterDining(cid);
				if (urlLens === 'safety') void loadClusterSafety(cid);
			});
		} else if (ov === 'safety') {
			activeLens = 'safety';
			mapOverlay = 'none';
			untrack(() => void loadClusterSafety(cid));
		} else if (ov === 'activity') {
			activeLens = 'storefronts';
			mapOverlay = 'activity';
			sidebarTab = 'blocks';
			blockListTab = 'filings';
		} else {
			activeLens = 'storefronts';
			mapOverlay = 'none';
			sidebarTab = 'blocks';
		}
	});

	const activeDiningBySegId = $derived(
		clusterDiningData?.clusterId === cluster.id ? clusterDiningData.bySegment : {}
	);
	const activeSafetyCrashesBySegId = $derived(
		clusterSafetyData?.clusterId === cluster.id ? clusterSafetyData.bySegment : {}
	);
	const activeSafetyCluster = $derived(
		clusterSafetyData?.clusterId === cluster.id ? clusterSafetyData.cluster : null
	);
	const activeSafetyHotspots = $derived(
		clusterSafetyData?.clusterId === cluster.id ? clusterSafetyData.hotspots : []
	);
	const activeClusterHonors = $derived(
		clusterDiningData?.clusterId === cluster.id ? clusterDiningData.honors : []
	);
	const activeClusterRadar = $derived(
		clusterDiningData?.clusterId === cluster.id ? clusterDiningData.radar : []
	);

	function formatHonorPill(h: DiningHonorItem): string {
		if (h.michelin === '3-star') return '★★★ Michelin';
		if (h.michelin === '2-star') return '★★ Michelin';
		if (h.michelin === '1-star') return '★ Michelin';
		if (h.michelin === 'bib-gourmand') return 'Bib Gourmand';
		return h.jamesBeardYear ? `Beard '${String(h.jamesBeardYear).slice(-2)}` : 'James Beard';
	}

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

	async function showContextTab() {
		sidebarTab = 'context';
		await tick();
		blockWatchlist?.scrollIntoView({
			behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
			block: 'start'
		});
	}
	let aiTakeaway = $state('');
	let aiTakeawayCites = $state<Array<{ title: string; url: string }>>([]);
	let aiTakeawayId = $state('');
	let aiTakeawayLoading = $state(false);

	const corridorCtx = $derived(data.corridorContext?.byCluster?.[cluster.id] ?? null);
	const mtaWindowLabel = $derived(data.corridorContext?.mtaWindowLabel ?? '');
	const cityState = $derived(computeCurrentCityState(data.clustersData, liveSignals.livePulse));
	const cityRate = $derived(cityState.currentRate);
	const liveClusterRateById = $derived.by(() => {
		const map: Record<string, number> = {};
		for (const [cid, st] of Object.entries(cityState.byCluster)) {
			map[cid] = st.currentRate;
		}
		return map;
	});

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
	const liveLabels = $derived(getLivePeriodLabels(dofYear));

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

	const liveSignalsReady = $derived(
		liveSignals.loadedOpenings && liveSignals.loadedClosings && liveSignals.loadedLive
	);

	$effect(() => {
		const cid = cluster.id;
		if (!liveSignalsReady) {
			if (untrack(() => aiTakeawayId !== cid)) {
				aiTakeaway = '';
				aiTakeawayCites = [];
				aiTakeawayLoading = true;
			}
			return;
		}
		const liveReopened = clusterLiveSummary.reopened;
		const liveClosed = clusterLiveSummary.closed;
		const briefCacheKey = `${cid}:${liveReopened}:${liveClosed}`;
		const hit = clusterBriefClientCache.get(briefCacheKey);
		if (hit) {
			aiTakeaway = hit.summary;
			aiTakeawayCites = hit.citations;
			aiTakeawayId = briefCacheKey;
			aiTakeawayLoading = false;
			return;
		}
		const controller = new AbortController();
		if (untrack(() => aiTakeawayId !== briefCacheKey)) {
			aiTakeaway = '';
			aiTakeawayCites = [];
		}
		aiTakeawayLoading = true;

		const payload = untrack(() => ({
			id: cid,
			name: cluster.name,
			borough: cluster.borough,
			rate: Math.round(currentClusterRate * 1000) / 10,
			cityRate: Math.round(cityRate * 1000) / 10,
			vacant: currentClusterVacant,
			dofVacant: cluster.vacant_storefronts,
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
			pedestrians: corridorCtx?.pedestrians
				? {
						latestPeriod: corridorCtx.pedestrians.latestPeriod,
						peakPm: corridorCtx.pedestrians.peakPm,
						yoyPct: corridorCtx.pedestrians.yoyPct,
						topLocation: corridorCtx.pedestrians.topLocation
					}
				: null,
			housingPipeline: corridorCtx?.housingPipeline
				? {
						ntaName: corridorCtx.housingPipeline.ntaName,
						completed2020To2026: corridorCtx.housingPipeline.completed2020To2026,
						underConstruction: corridorCtx.housingPipeline.underConstruction,
						growthPct: corridorCtx.housingPipeline.growthPct
					}
				: null,
			floodRisk: corridorCtx?.floodRisk ?? null,
			visionZero:
				corridorCtx?.visionZero && corridorCtx.visionZero.storefrontPct >= 25
					? {
							storefrontPct: corridorCtx.visionZero.storefrontPct,
							corridors: corridorCtx.visionZero.corridors,
							priorityIntersections: corridorCtx.visionZero.priorityIntersections,
							priorSipCount: corridorCtx.visionZero.priorSipCount,
							latestSipYear: corridorCtx.visionZero.latestSipYear
						}
					: null,
			live2026:
				clusterLiveSummary.total > 0
					? {
							reopened: clusterLiveSummary.reopened,
							closed: clusterLiveSummary.closed,
							evicted: clusterLiveSummary.evicted,
							filings: clusterLiveSummary.filings,
							reopenedNames: clusterLiveSummary.reopenedNames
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
						aiTakeawayId = briefCacheKey;
						clusterBriefClientCache.set(briefCacheKey, {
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
	const listingsByBbl = $derived(liveSignals.listings?.byBbl ?? {});
	const liveByBbl = $derived(getMergedLiveReconciliations(liveSignals.liveReconciliations));

	const clusterListings = $derived.by(() => {
		const cid = cluster.id;
		const all = Object.values(listingsByBbl).filter((l) => l.clusterId === cid);
		return all.sort((a, b) => {
			const pa = a.monthlyRentUsd || a.annualPerSqftUsd || a.askingRent ? 1 : 0;
			const pb = b.monthlyRentUsd || b.annualPerSqftUsd || b.askingRent ? 1 : 0;
			if (pb !== pa) return pb - pa;
			return (b.annualPerSqftUsd ?? 0) - (a.annualPerSqftUsd ?? 0);
		});
	});
	const clusterListingStat = $derived(liveSignals.listings?.clusterStats?.[cluster.id] ?? null);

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

	const safetyCorridorNames = $derived(
		(corridorCtx?.visionZero?.corridors ?? []).map(shortStreet)
	);
	const safetySegCount = $derived(
		Object.keys(corridorCtx?.visionZero?.segmentCorridor ?? {}).length
	);
	const hasVisionZero = $derived(
		Boolean(
			corridorCtx?.visionZero &&
				(safetySegCount > 0 ||
					corridorCtx.visionZero.storefrontPct >= 15 ||
					corridorCtx.visionZero.onCorridorCount >= 10)
		)
	);
	const contextFactorCount = $derived(
		(corridorCtx?.subway ? 1 : 0) +
			(corridorCtx?.pedestrians ? 1 : 0) +
			(corridorCtx?.housingPipeline ? 1 : 0) +
			(corridorCtx?.floodRisk ? 1 : 0) +
			(corridorCtx?.bid ? 1 : 0) +
			(hasVisionZero ? 1 : 0) +
			(clusterLiveSummary.total > 0 ? 1 : 0)
	);
	const contextSummaryBits = $derived.by(() => {
		const bits: string[] = [];
		if (corridorCtx?.bid) bits.push(`${shortStreet(corridorCtx.bid.name)} BID`);
		if (corridorCtx?.pedestrians) {
			bits.push(`${numFmt(corridorCtx.pedestrians.peakPm)}/hr sidewalk peak`);
		}
		if (corridorCtx?.housingPipeline && corridorCtx.housingPipeline.underConstruction >= 250) {
			bits.push(`${numFmt(corridorCtx.housingPipeline.underConstruction)} apts under construction`);
		}
		if (corridorCtx?.subway?.recoveryPct != null) {
			bits.push(`Subway ${corridorCtx.subway.recoveryPct}% of '19`);
		} else if (corridorCtx?.subway) {
			bits.push(`${formatRiders(corridorCtx.subway.annualRiders)} subway riders/yr`);
		}
		if (hasVisionZero && corridorCtx?.visionZero) {
			const n = corridorCtx.visionZero.corridors.length;
			bits.push(`${n} DOT safety ${n === 1 ? 'corridor' : 'corridors'}`);
		}
		return bits;
	});

	function segColor(r: number): string {
		if (r >= 0.25) return '#8f1422';
		if (r >= 0.16) return '#d9381e';
		if (r >= 0.10) return '#e4724e';
		if (r > 0) return '#ebb09c';
		return '#c6c6bf';
	}

	const clusterProseTargets = $derived.by<ProseLinkTarget[]>(() => {
		const targets: ProseLinkTarget[] = [];

		// 1. Buildings inside this cluster (e.g., "581 2nd Ave", "184 Thompson St")
		const bblBest = new Map<string, { address: string; segId: string; vacant: number; total: number }>();
		for (const [segId, det] of Object.entries(data.shard.segmentDetails)) {
			for (const sf of det.storefronts || []) {
				const b = (sf.bbl || '').split('.')[0].trim();
				const addr = (sf.address || '').trim();
				if (!b || !/^[1-5]\d{9}$/.test(b) || !addr) continue;
				const prev = bblBest.get(b);
				if (!prev) {
					bblBest.set(b, { address: addr, segId, vacant: sf.vacant ? 1 : 0, total: 1 });
				} else {
					prev.vacant += sf.vacant ? 1 : 0;
					prev.total += 1;
				}
			}
		}
		for (const [b, info] of bblBest.entries()) {
			targets.push({
				key: `bldg:${b}`,
				aliases: expandStreetVariants(info.address, false),
				href: buildingHref(b, { address: info.address }),
				title: `Inspect ${info.address} (${info.vacant}/${info.total} empty)`,
				kind: 'building',
				priority: 60 + Math.min(20, info.vacant * 2)
			});
		}

		// 2. Streets / blocks in this cluster (e.g., "33rd Street", "W 14th Street", "6th Avenue")
		const bestSegByStreet = new Map<string, { segId: string; streetName: string; between: string; vacant: number; rate: number }>();
		const dirGroups = new Map<string, Set<string>>();
		for (const s of data.shard.segments) {
			const adj = adjustedBySegId.get(s.id);
			const v = adj?.vacant ?? s.vacant;
			const r = adj?.rate ?? s.rate;
			const baseNoDir = s.streetName.replace(/^(?:West|East|North|South|W|E|N|S)\.?\s+/i, '').toLowerCase();
			if (!dirGroups.has(baseNoDir)) dirGroups.set(baseNoDir, new Set());
			dirGroups.get(baseNoDir)!.add(s.streetName.toLowerCase());

			const cur = bestSegByStreet.get(s.streetSlug);
			if (!cur || v > cur.vacant || (v === cur.vacant && r > cur.rate)) {
				bestSegByStreet.set(s.streetSlug, {
					segId: s.id,
					streetName: s.streetName,
					between: s.between,
					vacant: v,
					rate: r
				});
			}
		}
		for (const [slug, info] of bestSegByStreet.entries()) {
			const baseNoDir = info.streetName.replace(/^(?:West|East|North|South|W|E|N|S)\.?\s+/i, '').toLowerCase();
			const unambiguousDir = (dirGroups.get(baseNoDir)?.size ?? 0) <= 1;
			targets.push({
				key: `street:${slug}`,
				aliases: expandStreetVariants(info.streetName, unambiguousDir),
				href: blockHref({
					borough: cluster.borough,
					streetName: info.streetName,
					between: info.between
				}),
				title: `Walk ${info.streetName} (${info.between}) · ${pct(info.rate, 0)} empty`,
				kind: 'block',
				priority: 35 + Math.min(10, info.vacant)
			});
		}

		// 3. Neighboring clusters (e.g., "East Village", "SoHo")
		for (const n of data.shard.borderClusters || []) {
			const aliases = [n.name];
			const shortName = n.name.split(':')[0]?.trim();
			if (shortName && shortName.length >= 4 && shortName !== n.name) aliases.push(shortName);
			targets.push({
				key: `cluster:${n.id}`,
				aliases,
				href: clusterHref(n),
				title: `Open ${n.name} (${pct(n.vacancy_rate, 1)} vacancy)`,
				kind: 'cluster',
				priority: 25
			});
		}

		return targets;
	});
</script>

<svelte:head>
	<title>{cluster.name} ({pct(cluster.vacancy_rate, 1)}) — NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="{cluster.vacant_storefronts} of {cluster.total_storefronts} storefronts empty across {cluster.segment_count} blocks in {cluster.borough}."
	/>
	<meta property="og:url" content="https://nycstorefront.com{clusterHref(cluster)}" />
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
		lens={activeLens}
		onLensChange={setLens}
	/>

	<main class="split">
		<section class="grid-pane">
			<ClusterGridSvg
				shard={data.shard}
				clustersData={data.clustersData}
				{adjustedBySegId}
				{liveClusterRateById}
				currentClusterRate={currentClusterRate}
				safetyCorridorBySegId={corridorCtx?.visionZero?.segmentCorridor ?? {}}
				safetyCornerBySegId={corridorCtx?.visionZero?.segmentCorner ?? {}}
				{safetyCorridorNames}
				lens={activeLens}
				onLensChange={setLens}
				diningBySegId={activeDiningBySegId}
				diningHonors={activeClusterHonors}
				diningRadar={activeClusterRadar}
				{highlightedDiningKey}
				safetyCrashesBySegId={activeSafetyCrashesBySegId}
				overlayMode={mapOverlay}
				onOverlayChange={(m) => (mapOverlay = m)}
				{highlightedStreetSlug}
				{highlightedSegId}
				{highlightedNeighborId}
				onHoverStreet={(slug) => (highlightedStreetSlug = slug)}
				onHoverSegment={(sid) => (highlightedSegId = sid)}
				onHoverNeighbor={(nid) => (highlightedNeighborId = nid)}
			/>
		</section>

		<aside class="info-pane">
			{#if activeLens === 'dining'}
				{@const pendingList = activeClusterRadar.filter((r) => r.stage === 'liquor_pending')}
				{@const openedList = activeClusterRadar.filter((r) => r.stage === 'just_opened')}
				<div class="cluster-head surface">
					<div class="ch-top">
						<span class="kicker">{cluster.borough} · DINING LENS</span>
						<button type="button" class="lens-back-btn" onclick={() => setLens('storefronts')}>
							Storefronts view
						</button>
					</div>
					<h1>{cluster.name}</h1>

					<div class="stat-row">
						<div class="stat-cell" data-cite="dining_honors" data-cite-field="Michelin Guide NYC & James Beard Awards">
							<b class="big" style="color:#a16207">{activeClusterHonors.length}</b>
							<span>Michelin / Beard</span>
						</div>
						<div class="stat-cell" data-cite="dining_radar" data-cite-field="New DOHMH permits & active SLA licenses">
							<b class="big" style="color:#059669">{openedList.length}</b>
							<span>just opened</span>
						</div>
						<div class="stat-cell" data-cite="sla" data-cite-field="Pending NYS SLA liquor applications">
							<b class="big" style="color:#b45309">{pendingList.length}</b>
							<span>liquor pending</span>
						</div>
					</div>
					<a href="/pulse?view=dining" class="lens-cta-link">Open citywide Dining Radar →</a>
				</div>

				<section class="workspace-card surface lens-list-card">
					{#if clusterDiningLoading}
						<p class="lens-empty">Loading neighborhood dining spots…</p>
					{:else if activeClusterHonors.length === 0 && activeClusterRadar.length === 0}
						<p class="lens-empty">
							No Michelin/James Beard honors or recent restaurant filings indexed in this cluster yet. Click any block on the grid to inspect all operating restaurants and room history.
						</p>
					{:else}
						{#if activeClusterHonors.length > 0}
							<div class="lens-sec">
								<span class="kicker">Michelin &amp; James Beard ({activeClusterHonors.length})</span>
								<div class="lens-rows">
									{#each activeClusterHonors as h (h.bbl + h.name)}
										<a
											href={buildingHref(h.bbl, { address: h.address, tenant: h.name })}
											class="lens-row"
											onmouseenter={() => {
												highlightedSegId = h.sid;
												highlightedDiningKey = `${h.bbl}:${h.name}`;
												rememberBuildingRoute(h.bbl, h.cid, h.sid);
											}}
											onmouseleave={() => {
												highlightedSegId = null;
												highlightedDiningKey = null;
											}}
										>
											<div class="lr-main">
												<strong>{h.name}</strong>
												<span>{h.cuisine}{#if h.price} · {h.price}{/if} · {h.address}</span>
											</div>
											<span class="lr-badge honor">{formatHonorPill(h)}</span>
										</a>
									{/each}
								</div>
							</div>
						{/if}

						{#if pendingList.length > 0}
							<div class="lens-sec">
								<span class="kicker">Liquor License Pending ({pendingList.length})</span>
								<div class="lens-rows">
									{#each pendingList.slice(0, 14) as r (r.bbl + r.name)}
										<a
											href={buildingHref(r.bbl, { address: r.address, tenant: r.name })}
											class="lens-row"
											onmouseenter={() => {
												highlightedSegId = r.sid;
												highlightedDiningKey = `${r.bbl}:${r.name}`;
												rememberBuildingRoute(r.bbl, r.cid, r.sid);
											}}
											onmouseleave={() => {
												highlightedSegId = null;
												highlightedDiningKey = null;
											}}
										>
											<div class="lr-main">
												<strong>{r.name}</strong>
												<span>{r.address}{#if r.previousTenant} · Prev: <em>{r.previousTenant}</em>{/if}</span>
											</div>
											<span class="lr-badge pending">Pending</span>
										</a>
									{/each}
								</div>
							</div>
						{/if}

						{#if openedList.length > 0}
							<div class="lens-sec">
								<span class="kicker">Just Opened ({openedList.length})</span>
								<div class="lens-rows">
									{#each openedList.slice(0, 20) as r (r.bbl + r.name)}
										<a
											href={buildingHref(r.bbl, { address: r.address, tenant: r.name })}
											class="lens-row"
											onmouseenter={() => {
												highlightedSegId = r.sid;
												highlightedDiningKey = `${r.bbl}:${r.name}`;
												rememberBuildingRoute(r.bbl, r.cid, r.sid);
											}}
											onmouseleave={() => {
												highlightedSegId = null;
												highlightedDiningKey = null;
											}}
										>
											<div class="lr-main">
												<strong>{r.name}</strong>
												<span>{r.address}{#if r.previousTenant} · Prev: <em>{r.previousTenant}</em>{/if}</span>
											</div>
											<span class="lr-badge opened">New</span>
										</a>
									{/each}
								</div>
							</div>
						{/if}
					{/if}
				</section>
			{:else if activeLens === 'safety'}
				<div class="cluster-head surface">
					<div class="ch-top">
						<span class="kicker">{cluster.borough} · STREET SAFETY (24 MO)</span>
						<button type="button" class="lens-back-btn" onclick={() => setLens('storefronts')}>
							Storefronts view
						</button>
					</div>
					<h1>{cluster.name}</h1>

					<div class="stat-row" data-cite-scope="nypd_collisions">
						<div class="stat-cell" data-cite data-cite-field="number_of_pedestrians_injured (24 mo)">
							<b class="big" style="color:#be123c">
								{activeSafetyCluster ? activeSafetyCluster.pedInjured : '…'}
							</b>
							<span>pedestrians injured</span>
						</div>
						<div class="stat-cell" data-cite data-cite-field="number_of_cyclist_injured (24 mo)">
							<b class="big" style="color:#e11d48">
								{activeSafetyCluster ? activeSafetyCluster.cycInjured : '…'}
							</b>
							<span>cyclists injured</span>
						</div>
						<div class="stat-cell" data-cite data-cite-field="number_of_persons_killed (24 mo)">
							<b class="big" style="color:{activeSafetyCluster && activeSafetyCluster.killed > 0 ? '#111111' : 'var(--muted)'}">
								{activeSafetyCluster ? activeSafetyCluster.killed : '…'}
							</b>
							<span>killed (24 mo)</span>
						</div>
					</div>

					{#if corridorCtx?.visionZero}
						<p class="safety-vz-line" data-cite="vision_zero">
							<strong>Vision Zero 2029:</strong> {corridorCtx.visionZero.storefrontPct}% of storefronts on priority corridors{safetyCorridorNames.length > 0 ? ` (${safetyCorridorNames.slice(0, 3).join(', ')})` : ''}.
						</p>
					{/if}
					<a href="/trends#safety-corridors" class="lens-cta-link">Citywide Vision Zero corridors →</a>
				</div>

				<section class="workspace-card surface lens-list-card">
					{#if clusterSafetyLoading}
						<p class="lens-empty">Loading NYPD pedestrian &amp; cyclist crash data…</p>
					{:else}
						{#if activeSafetyHotspots.length > 0}
							<div class="lens-sec">
								<span class="kicker">Dangerous Corners ({activeSafetyHotspots.length})</span>
								<div class="lens-rows">
									{#each activeSafetyHotspots.slice(0, 12) as h (h.sid + h.label)}
										{@const hSeg = data.shard.segmentDetails?.[h.sid] ?? data.shard.segments.find((x) => x.id === h.sid)}
										<a
											href={hSeg ? withLens(blockHref({ borough: cluster.borough, streetName: hSeg.streetName, between: hSeg.between }), 'safety') : withLens(clusterHref(cluster), 'safety')}
											class="lens-row"
											onmouseenter={() => {
												highlightedSegId = h.sid;
												if (hSeg) rememberBlockRoute(cluster.borough, hSeg.streetName, hSeg.between, cluster.id, h.sid);
											}}
											onmouseleave={() => (highlightedSegId = null)}
										>
											<div class="lr-main">
												<strong>{h.label}</strong>
												<span>{h.pedInjured} ped · {h.cycInjured} cyclist injured</span>
											</div>
											{#if h.killed > 0}
												<span class="lr-badge fatal">{h.killed} fatal</span>
											{:else}
												<span class="lr-badge danger">{h.pedInjured + h.cycInjured} inj</span>
											{/if}
										</a>
									{/each}
								</div>
							</div>
						{/if}

						{@const safetyBlocks = data.shard.segments
							.map((s) => ({ s, c: activeSafetyCrashesBySegId[s.id] }))
							.filter((x) => Boolean(x.c))
							.sort((a, b) => (b.c![2] * 10 + b.c![0] + b.c![1]) - (a.c![2] * 10 + a.c![0] + a.c![1]))
							.slice(0, 14)}
						{#if safetyBlocks.length > 0}
							<div class="lens-sec">
								<span class="kicker">Highest-Injury Blocks (24 mo)</span>
								<div class="lens-rows">
									{#each safetyBlocks as item (item.s.id)}
										<a
											href={withLens(blockHref({ borough: cluster.borough, streetName: item.s.streetName, between: item.s.between }), 'safety')}
											class="lens-row"
											onmouseenter={() => {
												highlightedSegId = item.s.id;
												rememberBlockRoute(cluster.borough, item.s.streetName, item.s.between, cluster.id, item.s.id);
											}}
											onmouseleave={() => (highlightedSegId = null)}
										>
											<div class="lr-main">
												<strong>{item.s.streetName}</strong>
												<span>{item.s.between} · {item.c![0]} ped, {item.c![1]} cyc</span>
											</div>
											<span class="lr-badge {item.c![2] > 0 ? 'fatal' : 'danger'}">
												{item.c![2] > 0 ? `${item.c![2]} fatal` : `${item.c![0] + item.c![1]} inj`}
											</span>
										</a>
									{/each}
								</div>
							</div>
						{:else}
							<p class="lens-empty">No pedestrian or cyclist injury crashes recorded on these blocks in the past 24 months.</p>
						{/if}
					{/if}
				</section>
			{:else}
			<!-- 1. Focused Cluster Story Brief (pure vacancy first; corridor datasets live cleanly in Context tab) -->
			<div class="cluster-head surface">
				<div class="ch-top">
					<span class="kicker">
						{cluster.borough} · {clusterHasLiveAdjustment ? `DOF ${dofYear} + ${liveLabels.shortRange} Live` : `DOF ${dofYear}`}
					</span>
					<div class="ch-actions">
						<ShareButton
							compact
							summary="{cluster.name} ({cluster.borough}): {pct(currentClusterRate, 1)} storefront vacancy ({currentClusterVacant}/{cluster.total_storefronts} empty)"
						/>
					</div>
				</div>
				<h1>{cluster.name}</h1>

				<div class="stat-row">
					<div
						class="stat-cell"
						data-cite={clusterHasLiveAdjustment ? 'live_vacancy_model' : 'dof_storefronts'}
						data-cite-asof={clusterHasLiveAdjustment ? `DOF ${dofYear} + ${liveLabels.shortRange} live` : `DOF ${dofYear}`}
						data-cite-detail={clusterHasLiveAdjustment
							? `DOF ${dofYear} baseline (${pct(cluster.vacancy_rate, 1)}, ${cluster.vacant_storefronts}/${cluster.total_storefronts}) adjusted with ${clusterLiveSummary.reopened} reopened & ${clusterLiveSummary.closed} closed`
							: `Deduplicated NYC DOF ${dofYear} storefront filings (citywide avg: ${pct(cityRate, 1)})`}
					>
						<b class="big {rateTone(currentClusterRate)}">{pct(currentClusterRate, 1)}</b>
						<span>Vacancy ({ptsDiff(currentClusterRate, cityRate)})</span>
					</div>
					<div class="stat-cell" data-cite={clusterHasLiveAdjustment ? 'live_vacancy_model' : 'dof_storefronts'}>
						<b class="big">{numFmt(currentClusterVacant)}</b>
						<span>of {numFmt(cluster.total_storefronts)} empty</span>
					</div>
					<div class="stat-cell" data-cite="cscl" data-cite-field="Walkable street-centerline block segments">
						<b class="big">{cluster.segment_count}</b>
						<span>blocks</span>
					</div>
				</div>

				{#if clusterLiveSummary.total > 0}
					{@const liveMathParts = [
						clusterLiveSummary.closed > 0 ? `+${clusterLiveSummary.closed} closed` : '',
						clusterLiveSummary.reopened > 0 ? `−${clusterLiveSummary.reopened} reopened` : '',
						clusterLiveSummary.redev > 0 ? `${clusterLiveSummary.redev} redev` : '',
						clusterLiveSummary.filings > 0 && clusterLiveSummary.reopened === 0 && clusterLiveSummary.closed === 0
							? `${clusterLiveSummary.filings} ${clusterLiveSummary.filings === 1 ? 'filing' : 'filings'}`
							: ''
					].filter(Boolean)}
					<button
						type="button"
						class="live-math-row"
						class:is-worse={clusterLiveSummary.closed > clusterLiveSummary.reopened}
						onclick={showLiveActivity}
						aria-controls="block-watchlist"
						title="See the blocks with post-{dofYear} reopenings, closings, evictions, or filings"
					>
						<i class="lm-dot" aria-hidden="true"></i>
						<span class="lm-text">
							{#if clusterHasLiveAdjustment}
								'{String(dofYear).slice(-2)} baseline {cluster.vacant_storefronts} ({pct(cluster.vacancy_rate, 1)}) · <strong>{liveMathParts.join(', ')}</strong> in {liveLabels.shortRange}
							{:else}
								<strong>{liveMathParts.join(', ')}</strong> tracked since {dofYear}
							{/if}
						</span>
						<span class="lm-go" aria-hidden="true">→</span>
					</button>
				{/if}

				{#if clusterListings.length > 0}
					<button
						type="button"
						class="live-math-row is-lease"
						onclick={() => (sidebarTab = 'context')}
						title="Pre-scanned active retail lease listings in this corridor"
					>
						<i class="lm-dot lease" aria-hidden="true"></i>
						<span class="lm-text">
							<strong>{clusterListings.length} active retail {clusterListings.length === 1 ? 'lease' : 'leases'}</strong>{#if clusterListingStat?.medianPsf}{' · '}median ${numFmt(clusterListingStat.medianPsf)}/SF/yr{/if}
						</span>
						<span class="lm-go" aria-hidden="true">→</span>
					</button>
				{/if}

				{#if contextSummaryBits.length > 0}
					<button
						type="button"
						class="ctx-peek"
						onclick={showContextTab}
						aria-controls="block-watchlist"
						title="Open the Context tab for plain-English subway, BID, and DOT street safety details"
					>
						<span class="cp-text">{contextSummaryBits.join(' · ')}</span>
						<span class="cp-go">Context →</span>
					</button>
				{/if}

				{#if aiTakeaway}
					<div class="ai-takeaway">
						<span class="ai-tag">✦ Why It Looks Like This</span>
						<p><LinkedProse text={aiTakeaway} targets={clusterProseTargets} maxInternal={6} maxExternal={0} /></p>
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

			<!-- 2. Unified Lower Workspace: Blocks | Context | Trends -->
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
						aria-selected={sidebarTab === 'context'}
						class="ws-tab"
						class:active={sidebarTab === 'context'}
						onclick={() => (sidebarTab = 'context')}
					>
						Context{#if contextFactorCount > 0} <span class="ws-cnt">{contextFactorCount}</span>{/if}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={sidebarTab === 'trends'}
						class="ws-tab"
						class:active={sidebarTab === 'trends'}
						onclick={() => (sidebarTab = 'trends')}
					>
						Trends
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
									Worse
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={blockListTab === 'improving'}
									class:active={blockListTab === 'improving'}
									onclick={() => (blockListTab = 'improving')}
								>
									Better
								</button>
								{#if filingBlocks.length > 0}
									<button
										type="button"
										role="tab"
										bind:this={activityTab}
										aria-selected={blockListTab === 'filings'}
										class:active={blockListTab === 'filings'}
										onclick={() => (blockListTab = 'filings')}
										title="Blocks with post-{dofYear} reopenings, closings, evictions, demolitions, or opening filings"
									>
										{liveLabels.shortRange} <span class="tab-cnt">{filingBlocks.length}</span>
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
											href={blockHref({ borough: cluster.borough, streetName: s.streetName, between: s.between })}
											class="hb-row"
											class:active={highlightedSegId === s.id}
											onmouseenter={() => {
												highlightedStreetSlug = s.streetSlug;
												highlightedSegId = s.id;
												rememberBlockRoute(cluster.borough, s.streetName, s.between, cluster.id, s.id);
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
																({signedNum(adj.netVacantDelta)} {liveLabels.shortRange})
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
									{#if blockListTab === 'filings'}
										No post-DOF live storefront changes recorded in this cluster yet.
									{:else if blockListTab === 'hot'}
										No blocks with tracked storefronts in this cluster.
									{:else}
										No blocks in this cluster {blockListTab === 'worsening' ? 'worsened' : 'improved'} meaningfully between {dofYear - 1} and {dofYear}.
									{/if}
								</p>
							{/if}
						</div>
					{/if}
				{:else if sidebarTab === 'context'}
					<div class="ws-body ws-context">
						{#if clusterLiveSummary.total > 0}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker is-live">{liveLabels.fullRange} Live Activity</span>
									<div class="cc-actions">
										<button
											type="button"
											class="cc-btn"
											class:active={mapOverlay === 'activity'}
											onclick={() => (mapOverlay = mapOverlay === 'activity' ? 'none' : 'activity')}
										>
											{mapOverlay === 'activity' ? 'On map ✓' : 'Show on map'}
										</button>
									</div>
								</div>
								<div class="cc-metric">
									{#if clusterLiveSummary.reopened > 0}
										<strong class="good">{clusterLiveSummary.reopened} reopened</strong>
									{/if}
									{#if clusterLiveSummary.reopened > 0 && clusterLiveSummary.closed > 0}
										<span class="cc-sep">·</span>
									{/if}
									{#if clusterLiveSummary.closed > 0}
										<strong class="bad">{clusterLiveSummary.closed} closed</strong>
									{/if}
									{#if clusterLiveSummary.filings > 0 && clusterLiveSummary.reopened === 0 && clusterLiveSummary.closed === 0}
										<strong>{clusterLiveSummary.filings} opening {clusterLiveSummary.filings === 1 ? 'filing' : 'filings'}</strong>
									{/if}
								</div>
								<p class="cc-desc">
									Tracked from {liveLabels.fullRange} health/licensing openings, Marshal evictions, and verified business closures since the {dofYear} DOF filing ({cluster.vacant_storefronts} → {currentClusterVacant} empty).
								</p>
								<button type="button" class="cc-link-btn" onclick={showLiveActivity}>
									Inspect {filingBlocks.length} active {filingBlocks.length === 1 ? 'block' : 'blocks'} →
								</button>
							</div>
						{/if}

						{#if clusterListings.length > 0}
							<div class="ctx-card lease-ctx">
								<div class="cc-head">
									<span class="cc-kicker is-lease">Active Retail Leases · Pre-Scanned</span>
									{#if clusterListingStat?.medianPsf}
										<span class="cc-badge lease">Median ${numFmt(clusterListingStat.medianPsf)}/SF/yr</span>
									{/if}
								</div>
								<div class="cc-metric">
									<strong>{clusterListings.length} active {clusterListings.length === 1 ? 'listing' : 'listings'}</strong>
									{#if clusterListingStat && clusterListingStat.withRentCount > 0}
										<span class="cc-sep">·</span>
										<span>{clusterListingStat.withRentCount} with asking rent</span>
									{/if}
								</div>
								<div class="lease-mini-list">
									{#each clusterListings.slice(0, 6) as ls (ls.bbl)}
										<a
											href={buildingHref(ls.bbl, { address: ls.address })}
											class="lease-mini-row"
										>
											<span class="lmr-addr">{ls.address}</span>
											<span class="lmr-meta">
												{#if ls.monthlyRentUsd}
													${numFmt(Math.round(ls.monthlyRentUsd))}/mo
												{:else if ls.annualPerSqftUsd}
													${numFmt(Math.round(ls.annualPerSqftUsd))}/SF
												{:else if ls.askingRent}
													{ls.askingRent}
												{:else if ls.sqft}
													{numFmt(Math.round(ls.sqft))} SF
												{:else}
													{ls.broker || 'Listing'}
												{/if}
											</span>
										</a>
									{/each}
								</div>
							</div>
						{/if}

						{#if corridorCtx?.subway}
							{@const sub = corridorCtx.subway}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker">Subway Foot Traffic · MTA</span>
									{#if sub.yoyPct !== null}
										<span class="cc-badge" class:good={sub.yoyPct > 0} class:bad={sub.yoyPct < 0}>
											{sub.yoyPct >= 0 ? '+' : ''}{sub.yoyPct}% YoY
										</span>
									{/if}
								</div>
								<div class="cc-metric">
									{#if sub.recoveryPct !== null}
										<strong class:good={sub.recoveryPct >= 85} class:bad={sub.recoveryPct < 70}>
											{sub.recoveryPct}% of 2019 ridership
										</strong>
									{:else}
										<strong>{formatRiders(sub.annualRiders)} riders/yr</strong>
									{/if}
								</div>
								<p class="cc-desc">
									Nearest hub: <b>{sub.station}</b> ({sub.distanceM}m away · {formatRiders(sub.annualRiders)}/yr{mtaWindowLabel ? `, ${mtaWindowLabel}` : ''}).
								</p>
							</div>
						{/if}

						{#if corridorCtx?.pedestrians}
							{@const ped = corridorCtx.pedestrians}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker">Sidewalk Foot Traffic · NYC DOT ({ped.latestPeriod})</span>
									{#if ped.yoyPct !== null}
										<span class="cc-badge" class:good={ped.yoyPct > 0} class:bad={ped.yoyPct < 0}>
											{ped.yoyPct >= 0 ? '+' : ''}{ped.yoyPct}% YoY
										</span>
									{/if}
								</div>
								<div class="cc-metric">
									<strong>{numFmt(ped.peakPm)} pedestrians/hr</strong>
								</div>
								<p class="cc-desc">
									PM weekday peak ({numFmt(ped.peakMd)}/hr midday · {numFmt(ped.peakAm)}/hr AM) near <b>{ped.topLocation}</b>.
								</p>
							</div>
						{/if}

						{#if corridorCtx?.housingPipeline}
							{@const hp = corridorCtx.housingPipeline}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker">Housing Pipeline · NYC Planning</span>
									{#if hp.growthPct !== null}
										<span class="cc-badge" class:good={hp.growthPct >= 8}>
											+{hp.growthPct}% vs '20
										</span>
									{/if}
								</div>
								<div class="cc-metric">
									<strong>{numFmt(hp.completed2020To2026)} built · {numFmt(hp.underConstruction)} active</strong>
								</div>
								<p class="cc-desc">
									New apartments in <b>{hp.ntaName}</b> since 2020 ({numFmt(hp.underConstruction)} permitted/under construction{hp.plannedUnits > 0 ? `, ${numFmt(hp.plannedUnits)} filed/approved` : ''}).
								</p>
							</div>
						{/if}

						{#if corridorCtx?.floodRisk}
							{@const fl = corridorCtx.floodRisk}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker">Flood Exposure · NYC FVI</span>
									<span class="cc-badge" class:bad={fl.tier === 'high'}>
										{fl.tier === 'high' ? 'High risk' : 'Moderate risk'}
									</span>
								</div>
								<div class="cc-metric">
									<strong>{fl.highRiskPct}% of storefronts in flood tracts</strong>
								</div>
								<p class="cc-desc">
									Share of tracked ground-floor storefronts sitting in NYC Flood Vulnerability Index Tier 4–5 coastal/stormwater census tracts.
								</p>
							</div>
						{/if}

						{#if corridorCtx?.bid}
							{@const bid = corridorCtx.bid}
							<div class="ctx-card">
								<div class="cc-head">
									<span class="cc-kicker">Business Improvement District</span>
									<span class="cc-badge">{bid.coveragePct}% coverage</span>
								</div>
								<div class="cc-metric">
									<strong>{bid.name}</strong>
								</div>
								<p class="cc-desc">
									Local merchant district{bid.yearFounded ? ` (est. ${bid.yearFounded})` : ''} funding street cleaning, marketing, and retail support across {bid.coveragePct}% of storefronts here.
								</p>
								{#if bid.url}
									<a
										href={bid.url}
										target="_blank"
										rel="noopener noreferrer"
										class="cc-ext-link"
									>
										Visit {shortStreet(bid.name)} website ↗
									</a>
								{/if}
							</div>
						{/if}

						{#if hasVisionZero && corridorCtx?.visionZero}
							{@const vz = corridorCtx.visionZero}
							<div class="ctx-card is-safety">
								<div class="cc-head">
									<span class="cc-kicker is-safety">NYC DOT 2029 Street Safety</span>
									{#if safetySegCount > 0}
										<button
											type="button"
											class="cc-btn is-safety"
											class:active={mapOverlay === 'safety'}
											onclick={() => (mapOverlay = mapOverlay === 'safety' ? 'none' : 'safety')}
										>
											{mapOverlay === 'safety' ? 'On map ✓' : 'Show on map'}
										</button>
									{/if}
								</div>
								<div class="cc-metric">
									<strong>{vz.storefrontPct}% of storefronts</strong>
									<span class="cc-muted">({safetySegCount} {safetySegCount === 1 ? 'block' : 'blocks'})</span>
								</div>
								<p class="cc-desc">
									Blocks on <b>{vz.corridors.slice(0, 3).map(shortStreet).join(', ')}</b> are NYC DOT Vision Zero Priority Corridors — high-injury streets slated for curb, bike-lane, or plaza redesigns by 2029{vz.priorSipCount > 0 ? ` (${vz.priorSipCount} prior safety projects)` : ''}.
								</p>
								<a href="/trends#safety-corridors" class="cc-ext-link">
									How DOT 2029 corridors compare to vacancy ↗
								</a>
							</div>
						{/if}

						{#if contextFactorCount === 0}
							<p class="hb-empty">
								No BID, MTA hub, or DOT safety corridor overlays are recorded for this cluster.
							</p>
						{/if}
					</div>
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
								currentClusterRate={currentClusterRate}
								{liveClusterRateById}
								{highlightedStreetSlug}
								{highlightedNeighborId}
								onHoverStreet={(slug) => (highlightedStreetSlug = slug)}
								onHoverNeighbor={(nid) => (highlightedNeighborId = nid)}
							/>
						</div>
					</div>
				{/if}
			</section>
			{/if}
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
		min-height: 0;
		overflow-y: auto;
		background: var(--page);
		padding: 14px 16px 24px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.info-pane > * {
		flex-shrink: 0;
	}

	.cluster-head {
		padding: 14px 16px;
	}

	.live-math-row {
		margin-top: 9px;
		width: 100%;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 5px;
		border: 1px solid rgba(14, 124, 79, 0.25);
		background: #f0faf5;
		color: #0e6e48;
		font-family: var(--font-mono);
		font-size: 10px;
		line-height: 1.3;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.live-math-row:hover {
		background: #e2f6ec;
		border-color: #0e7c4f;
	}

	.live-math-row.is-worse {
		background: #fef2f2;
		border-color: rgba(180, 35, 24, 0.25);
		color: #991b1b;
	}

	.live-math-row.is-worse:hover {
		background: #fee2e2;
		border-color: #b42318;
	}

	.lm-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #0e7c4f;
		flex: none;
	}

	.live-math-row.is-worse .lm-dot {
		background: #c4281c;
	}

	.live-math-row.is-lease {
		border-color: rgba(180, 83, 9, 0.28);
		background: #fffbeb;
		color: #92400e;
	}

	.live-math-row.is-lease:hover {
		border-color: #b45309;
		background: #fef3c7;
	}

	.lm-dot.lease {
		background: #b45309;
	}

	.cc-kicker.is-lease {
		color: #92400e;
	}

	.cc-badge.lease {
		background: #fffbeb;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.3);
	}

	.lease-mini-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 6px;
	}

	.lease-mini-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 5px 8px;
		border-radius: 5px;
		background: var(--surface, #fff);
		border: 1px solid var(--rule);
		text-decoration: none;
		color: var(--ink);
		font-size: 12px;
	}

	.lease-mini-row:hover {
		border-color: #b45309;
	}

	.lmr-addr {
		font-weight: 600;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lmr-meta {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: #92400e;
		flex-shrink: 0;
	}

	.lm-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lm-text strong {
		font-weight: 700;
	}

	.lm-go {
		flex: none;
		font-weight: 700;
	}

	.ctx-peek {
		margin-top: 7px;
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 5px 0 0;
		border: 0;
		border-top: 1px dashed var(--rule);
		background: transparent;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
		text-align: left;
		cursor: pointer;
		transition: color 0.12s ease;
	}

	.ctx-peek:hover {
		color: var(--ink);
	}

	.cp-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.cp-go {
		flex: none;
		color: var(--ink);
		font-weight: 600;
	}

	.workspace-card {
		scroll-margin-top: 12px;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	.ws-tabs {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		border-bottom: 1px solid var(--rule);
		background: var(--page);
	}

	.ws-context {
		gap: 9px;
	}

	.ctx-card {
		padding: 10px 11px;
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		background: var(--page);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.ctx-card.is-safety {
		background: #fffdf5;
		border-color: rgba(217, 119, 6, 0.28);
	}

	.cc-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.cc-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
	}

	.cc-kicker.is-live {
		color: #0e7c4f;
	}

	.cc-kicker.is-safety {
		color: #b45309;
	}

	.cc-badge {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--panel);
		border: 1px solid var(--line);
		color: var(--ink-soft);
	}

	.cc-badge.good {
		color: var(--green);
	}

	.cc-badge.bad {
		color: var(--red);
	}

	.cc-actions {
		display: inline-flex;
		gap: 4px;
	}

	.cc-btn {
		border: 1px solid var(--line);
		background: var(--panel);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 4px;
		cursor: pointer;
		white-space: nowrap;
		transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
	}

	.cc-btn:hover {
		border-color: var(--ink);
	}

	.cc-btn.active {
		background: #0e7c4f;
		border-color: #0e7c4f;
		color: #ffffff;
	}

	.cc-btn.is-safety {
		border-color: rgba(217, 119, 6, 0.45);
		color: #92400e;
	}

	.cc-btn.is-safety.active {
		background: #d97706;
		border-color: #d97706;
		color: #ffffff;
	}

	.cc-metric {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 5px;
		font-size: 13px;
		line-height: 1.25;
		color: var(--ink);
	}

	.cc-metric strong.good {
		color: var(--green);
	}

	.cc-metric strong.bad {
		color: var(--red);
	}

	.cc-sep,
	.cc-muted {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.cc-desc {
		margin: 0;
		font-size: 11.5px;
		line-height: 1.42;
		color: var(--ink-soft);
	}

	.cc-link-btn,
	.cc-ext-link {
		align-self: flex-start;
		margin-top: 2px;
		padding: 0;
		border: 0;
		background: transparent;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.cc-link-btn:hover,
	.cc-ext-link:hover {
		color: var(--red);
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
		margin-top: 9px;
		padding-top: 9px;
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
		line-height: 1.45;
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

	.lens-back-btn {
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 5px;
		cursor: pointer;
	}

	.lens-back-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.lens-cta-link {
		display: inline-block;
		margin-top: 8px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}

	.lens-cta-link:hover {
		color: var(--accent);
	}

	.safety-vz-line {
		margin: 8px 0 0;
		font-size: 12px;
		line-height: 1.45;
		color: var(--ink-soft);
	}

	.lens-list-card {
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.lens-sec {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lens-rows {
		display: flex;
		flex-direction: column;
	}

	.lens-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 7px 0;
		border-bottom: 1px solid var(--rule);
		text-decoration: none;
		color: var(--ink);
	}

	.lens-row:last-child {
		border-bottom: 0;
	}

	.lens-row:hover strong {
		color: var(--accent);
	}

	.lr-main {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.lr-main strong {
		font-size: 12.5px;
		font-weight: 600;
	}

	.lr-main span {
		font-size: 11px;
		color: var(--muted);
	}

	.lr-main em {
		font-style: normal;
		color: var(--ink-soft);
		font-weight: 500;
	}

	.lr-badge {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}

	.lr-badge.honor {
		background: #fefce8;
		color: #854d0e;
		border: 1px solid rgba(161, 98, 7, 0.32);
	}

	.lr-badge.pending {
		background: #fffbeb;
		color: #b45309;
		border: 1px solid rgba(180, 83, 9, 0.28);
	}

	.lr-badge.opened {
		background: #ecfdf5;
		color: #0e7c4f;
		border: 1px solid rgba(14, 124, 79, 0.25);
	}

	.lr-badge.danger {
		background: #fff1f2;
		color: #be123c;
		border: 1px solid rgba(190, 18, 60, 0.26);
	}

	.lr-badge.fatal {
		background: #111111;
		color: #ffffff;
	}

	.lens-empty {
		margin: 0;
		font-size: 12.5px;
		color: var(--muted);
		line-height: 1.5;
	}
</style>
