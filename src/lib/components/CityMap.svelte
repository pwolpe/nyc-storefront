<script lang="ts" module>
	import type { PulsePointProps } from '$lib/server/pulseIndex';
	import type {
		DiningClusterSummary,
		DiningMapPointProps,
		SafetyApiResponse,
		SafetyHotspotPointProps
	} from '$lib/types';

	// Module-level session caches so navigating back from a Cluster restores Dining / Safety at 0ms
	let cachedSafetyData: SafetyApiResponse | null = null;
	let cachedDiningMap: {
		mapPoints: GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps> | null;
		byCluster: Record<string, DiningClusterSummary>;
		totals: {
			michelin: number;
			beard: number;
			totalHonors: number;
			justOpened: number;
			liquorPending: number;
			withHistory: number;
		} | null;
	} | null = null;

	const EMPTY_PULSE_POINTS: GeoJSON.FeatureCollection<GeoJSON.Point, PulsePointProps> = {
		type: 'FeatureCollection',
		features: []
	};

	const EMPTY_DINING_POINTS: GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps> = {
		type: 'FeatureCollection',
		features: []
	};

	const EMPTY_SAFETY_POINTS: GeoJSON.FeatureCollection<GeoJSON.Point, SafetyHotspotPointProps> = {
		type: 'FeatureCollection',
		features: []
	};

	const EMPTY_GEO: GeoJSON.FeatureCollection = {
		type: 'FeatureCollection',
		features: []
	};
</script>

<script lang="ts">
	import { onMount, onDestroy, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import maplibregl from 'maplibre-gl';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type {
		ClusterProps,
		ClustersFile,
		ComptrollerSummary
	} from '$lib/types';
	import { parseMapLens, withLens, type MapLens } from '$lib/lens';
	import { pct, numFmt, rateTone, deltaPts, deltaTone, signedNum } from '$lib/format';
	import {
		computeCurrentCityState,
		selectStarterClusters,
		type CurrentCityState
	} from '$lib/currentCityState';
	import { getLivePeriodLabels } from '$lib/currentVacancy';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import Sparkline from '$lib/components/Sparkline.svelte';
	import {
		getClusterShard,
		rememberBlockRoute,
		rememberBuildingRoute,
		warmBuilding,
		warmClusterShard
	} from '$lib/clientCache';
	import { blockHref, buildingHref, clusterHref } from '$lib/urls';
	import {
		BASEMAP_STYLE,
		VACANCY_COLOR_EXPR,
		VACANCY_OPACITY_EXPR,
		TREND_COLOR_EXPR,
		TREND_OPACITY_EXPR,
		hoverBorderColorExpr,
		spotlightOpacityExpr,
		prepareStreetGridBasemap
	} from '$lib/mapStyle';

	interface Props {
		clustersData: ClustersFile;
		comptroller?: ComptrollerSummary | null;
		lens?: MapLens;
		onLensChange?: ((next: MapLens) => void) | null;
	}

	let {
		clustersData,
		comptroller = null,
		lens: propLens = 'storefronts',
		onLensChange = null
	}: Props = $props();
	const livePulse = $derived(liveSignals.livePulse);
	const cityState = $derived(computeCurrentCityState(clustersData, livePulse));
	const dofYear = $derived(cityState.dofYear);
	const liveLabels = $derived(getLivePeriodLabels(dofYear));

	let mapContainer: HTMLDivElement;
	let map: maplibregl.Map | null = null;
	let mapLoaded = $state(false);
	let hovered = $state<ClusterProps | null>(null);
	let hoveredPin = $state<PulsePointProps | null>(null);
	let hoveredDiningPin = $state<DiningMapPointProps | null>(null);
	let hoveredSafetyPin = $state<SafetyHotspotPointProps | null>(null);
	type TrendFilter = 'all' | 'improving' | 'worsening' | 'stuck';

	let activeLens = $state<MapLens>(untrack(() => propLens));
	let safetyScope = $state<'severe' | 'all'>('severe');
	let diningByCluster = $state<Record<string, DiningClusterSummary>>(cachedDiningMap?.byCluster ?? {});
	let diningTotals = $state<{
		michelin: number;
		beard: number;
		totalHonors: number;
		justOpened: number;
		liquorPending: number;
		withHistory: number;
	} | null>(cachedDiningMap?.totals ?? null);
	let safetyData = $state<SafetyApiResponse | null>(cachedSafetyData);
	let safetyLoading = $state<boolean>(false);

	const hoveredPulse = $derived(hovered && livePulse ? livePulse.byCluster[hovered.id] ?? null : null);
	const hoveredDiningCluster = $derived(hovered ? diningByCluster[hovered.id] ?? null : null);
	const hoveredSafetyCluster = $derived(
		hovered && safetyData ? safetyData.byCluster[hovered.id] ?? null : null
	);
	const hoveredState = $derived(hovered ? cityState.byCluster[hovered.id] ?? null : null);
	const hoveredCurrent = $derived(
		hoveredState
			? {
					vacant: hoveredState.currentVacant,
					rate: hoveredState.currentRate,
					effectiveYoy: hoveredState.effectiveYoy,
					adjusted: hoveredState.adjusted
				}
			: null
	);

	function buildEnrichedClustersGeo(
		state: CurrentCityState,
		diningMap: Record<string, DiningClusterSummary> = diningByCluster,
		safetyMap: Record<string, { pedInjured: number; cycInjured: number; killed: number }> = safetyData?.byCluster ?? {}
	) {
		return {
			...clustersData.clusters,
			features: clustersData.clusters.features.map((f) => {
				const cid = f.properties.id;
				const st = state.byCluster[cid];
				const din = diningMap[cid];
				const saf = safetyMap[cid];
				const diningScore = din ? din.michelinStars * 5 + din.honors * 3 + din.liquorPending * 2 + din.justOpened : 0;
				const safetyScore = saf ? saf.pedInjured + saf.cycInjured + saf.killed * 8 : 0;
				return {
					...f,
					properties: {
						...f.properties,
						...(st
							? {
									vacant_storefronts: st.currentVacant,
									vacancy_rate: st.currentRate,
									yoy_change: st.effectiveYoy,
									pulse_count: st.totalActivity
								}
							: {}),
						dining_score: diningScore,
						safety_score: safetyScore
					}
				};
			})
		};
	}

	let colorMode = $state<'trend' | 'vacancy'>('trend');
	let showLivePins = $state<boolean>(false);
	let diningLoading = $state<boolean>(false);
	let diningPoints = $state<GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps> | null>(
		cachedDiningMap?.mapPoints ?? null
	);
	let diningTotalCount = $state<number>(cachedDiningMap?.mapPoints?.features.length ?? 0);
	let trendFilter = $state<TrendFilter>('all');
	let activeBorough = $state<string>('NYC');
	let walkingLocate = $state(false);
	let walkLocateMsg = $state('');

	function distToSegmentLine(lng: number, lat: number, line: [number, number][]): number {
		let best = Infinity;
		for (let i = 0; i < line.length - 1; i++) {
			const [x1, y1] = line[i];
			const [x2, y2] = line[i + 1];
			const dx = x2 - x1;
			const dy = y2 - y1;
			const lenSq = dx * dx + dy * dy;
			let t = 0;
			if (lenSq > 0) t = Math.max(0, Math.min(1, ((lng - x1) * dx + (lat - y1) * dy) / lenSq));
			const d = Math.hypot(lng - (x1 + t * dx), lat - (y1 + t * dy));
			if (d < best) best = d;
		}
		return best;
	}

	async function walkMyBlock() {
		if (walkingLocate) return;
		if (typeof navigator === 'undefined' || !navigator.geolocation) {
			walkLocateMsg = 'Location unavailable';
			return;
		}
		walkingLocate = true;
		walkLocateMsg = '';
		navigator.geolocation.getCurrentPosition(
			async (pos) => {
				try {
					const lng = pos.coords.longitude;
					const lat = pos.coords.latitude;
					let bestCluster: ClusterProps | null = null;
					let bestDist = Infinity;
					for (const f of clustersData.clusters.features) {
						const [cx, cy] = f.properties.center;
						const d = Math.hypot(cx - lng, cy - lat);
						if (d < bestDist) {
							bestDist = d;
							bestCluster = f.properties;
						}
					}
					if (!bestCluster || bestDist > 0.03) {
						walkLocateMsg = 'Outside tracked NYC corridors';
						return;
					}
					const shard = await getClusterShard(bestCluster.id);
					if (shard?.segments?.length) {
						let bestSeg = shard.segments[0];
						let segDist = Infinity;
						for (const s of shard.segments) {
							const d = distToSegmentLine(lng, lat, s.line);
							if (d < segDist) {
								segDist = d;
								bestSeg = s;
							}
						}
						if (bestSeg && segDist < 0.004) {
							const boro = shard.cluster.borough || bestCluster.borough;
							rememberBlockRoute(boro, bestSeg.streetName, bestSeg.between, bestCluster.id, bestSeg.id);
							await goto(
								withLens(
									blockHref({
										borough: boro,
										streetName: bestSeg.streetName,
										between: bestSeg.between
									}),
									activeLens
								)
							);
							return;
						}
					}
					await goto(withLens(clusterHref(bestCluster), activeLens));
				} catch {
					walkLocateMsg = 'Could not locate block';
				} finally {
					walkingLocate = false;
				}
			},
			() => {
				walkLocateMsg = 'Location permission denied';
				walkingLocate = false;
			},
			{ enableHighAccuracy: true, timeout: 8000 }
		);
	}
	let edgeMarkers: maplibregl.Marker[] = [];
	let previewTimer: ReturnType<typeof setTimeout> | null = null;
	let previewingChipId = $state<string | null>(null);
	let shardWarmTimer: ReturnType<typeof setTimeout> | null = null;

	function shortClusterLabel(name: string): string {
		return name
			.split(':')[0]
			.replace(/\s*\([^)]*\)\s*/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
	}

	function previewStarterCluster(c: ClusterProps) {
		if (!map) return;
		if (previewTimer) clearTimeout(previewTimer);
		previewingChipId = c.id;
		setSpotlight(c.id);
		renderEdgeLabels(c);
		previewTimer = setTimeout(() => {
			if (!map || previewingChipId !== c.id) return;
			map.easeTo({
				center: c.center,
				zoom: Math.max(map.getZoom(), 12.6),
				duration: 460,
				essential: true
			});
		}, 180);
	}

	function clearStarterPreview() {
		if (previewTimer) {
			clearTimeout(previewTimer);
			previewTimer = null;
		}
		if (previewingChipId) {
			previewingChipId = null;
			if (!hovered) {
				setSpotlight(null);
				clearEdgeMarkers();
			}
		}
	}

	const trendBreakdown = $derived(cityState.trendBreakdown);

	function registerChronicHatch(m: maplibregl.Map) {
		if (m.hasImage('chronic-hatch')) return;
		const size = 16;
		const canvas = document.createElement('canvas');
		canvas.width = size;
		canvas.height = size;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = 'rgba(140, 20, 32, 0.06)';
		ctx.fillRect(0, 0, size, size);
		ctx.strokeStyle = 'rgba(140, 20, 32, 0.42)';
		ctx.lineWidth = 2;
		// Draw seamless 45-degree repeating stripes across tile boundaries
		for (const offset of [-size, 0, size]) {
			ctx.beginPath();
			ctx.moveTo(offset, size);
			ctx.lineTo(offset + size, 0);
			ctx.stroke();
		}
		const imgData = ctx.getImageData(0, 0, size, size);
		m.addImage('chronic-hatch', { width: size, height: size, data: imgData.data }, { pixelRatio: 2 });
	}

	const BOROUGH_VIEWS: Array<{ key: string; label: string; center: [number, number]; zoom: number }> = [
		{ key: 'NYC', label: 'All', center: [-73.988, 40.74], zoom: 12.1 },
		{ key: 'Manhattan', label: 'MN', center: [-73.982, 40.752], zoom: 12.8 },
		{ key: 'Brooklyn', label: 'BK', center: [-73.962, 40.678], zoom: 12.4 },
		{ key: 'Queens', label: 'QN', center: [-73.865, 40.746], zoom: 12.2 },
		{ key: 'Bronx', label: 'BX', center: [-73.89, 40.848], zoom: 12.5 },
		{ key: 'Staten Island', label: 'SI', center: [-74.122, 40.618], zoom: 12.2 }
	];

	function flyToBorough(key: string) {
		const target = BOROUGH_VIEWS.find((b) => b.key === key);
		if (!target || !map) return;
		activeBorough = key;
		map.flyTo({ center: target.center, zoom: target.zoom, duration: 700, essential: true });
	}

	const starterClusters = $derived(selectStarterClusters(cityState, pct, deltaPts));

	const trackedSpark = $derived.by(() => {
		const hist = (clustersData.meta.dofHistory ?? []).map((h) => ({
			label: `'${String(h.year).slice(-2)}`,
			value: h.rate
		}));
		if (cityState.adjusted) {
			hist.push({ label: 'Now', value: cityState.currentRate });
		}
		return hist;
	});

	const hoveredSpark = $derived.by(() => {
		const hist = (hovered?.history || []).map((h) => ({
			label: String(h.year).slice(-2),
			value: h.rate
		}));
		if (hoveredCurrent?.adjusted) {
			hist.push({ label: 'Now', value: hoveredCurrent.rate });
		}
		return hist;
	});

	function findCluster(id: string): ClusterProps | null {
		return clustersData.clusters.features.find((f) => f.properties.id === id)?.properties ?? null;
	}

	function clearEdgeMarkers() {
		for (const m of edgeMarkers) m.remove();
		edgeMarkers = [];
	}

	/**
	 * Places whisper-quiet Swiss mono micro-labels cleanly OUTSIDE each edge of the hovered cluster.
	 * Uses directional anchors (N->bottom, S->top, W->right, E->left) so labels grow outward away
	 * from the polygon — keeping even compact 50px Manhattan clusters 100% unobstructed and readable.
	 */
	function renderEdgeLabels(cluster: ClusterProps | null) {
		clearEdgeMarkers();
		if (!map || !cluster || !cluster.edge_labels?.length) return;

		const [minLng, minLat, maxLng, maxLat] = cluster.bbox;
		const pSW = map.project([minLng, minLat]);
		const pNE = map.project([maxLng, maxLat]);
		const pxW = Math.abs(pNE.x - pSW.x);
		const pxH = Math.abs(pSW.y - pNE.y);

		// Only hide when zoomed so far out that the polygon is tiny (< 28px)
		if (Math.max(pxW, pxH) < 28) return;

		const centerPt = map.project(cluster.center);
		const placedBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
		const usedSides = new Set<string>();
		const seenNames = new Set<string>();

		const anchorForSide: Record<'N' | 'S' | 'W' | 'E', maplibregl.PositionAnchor> = {
			N: 'bottom',
			S: 'top',
			W: 'right',
			E: 'left'
		};

		for (const edge of cluster.edge_labels) {
			if (!edge.street || usedSides.has(edge.side) || seenNames.has(edge.street)) continue;

			const edgePt = map.project(edge.coord);
			let dx = edgePt.x - centerPt.x;
			let dy = edgePt.y - centerPt.y;
			const dist = Math.hypot(dx, dy);

			// Nudge anchor 10px outside the polygon boundary along outward direction
			if (dist > 4) {
				dx = (dx / dist) * 10;
				dy = (dy / dist) * 10;
			} else {
				dx = edge.side === 'E' ? 12 : edge.side === 'W' ? -12 : 0;
				dy = edge.side === 'S' ? 12 : edge.side === 'N' ? -12 : 0;
			}

			const outX = edgePt.x + dx;
			const outY = edgePt.y + dy;

			// Estimate label box in screen pixels based on directional anchor
			const estW = Math.max(46, edge.street.length * 6.4 + 14);
			const estH = 20;
			const anchor = anchorForSide[edge.side];
			const box =
				anchor === 'bottom'
					? { x0: outX - estW / 2, y0: outY - estH, x1: outX + estW / 2, y1: outY }
					: anchor === 'top'
						? { x0: outX - estW / 2, y0: outY, x1: outX + estW / 2, y1: outY + estH }
						: anchor === 'right'
							? { x0: outX - estW, y0: outY - estH / 2, x1: outX, y1: outY + estH / 2 }
							: { x0: outX, y0: outY - estH / 2, x1: outX + estW, y1: outY + estH / 2 };

			const pad = 4;
			const collides = placedBoxes.some(
				(b) =>
					!(box.x1 + pad < b.x0 || box.x0 - pad > b.x1 || box.y1 + pad < b.y0 || box.y0 - pad > b.y1)
			);
			if (collides) continue;

			placedBoxes.push(box);
			usedSides.add(edge.side);
			seenNames.add(edge.street);

			const outLngLat = map.unproject([outX, outY]);

			const el = document.createElement('div');
			el.className = 'edge-callout';
			el.textContent = edge.street;

			const marker = new maplibregl.Marker({ element: el, anchor })
				.setLngLat(outLngLat)
				.addTo(map);
			edgeMarkers.push(marker);
		}
	}

	function applyTrendLens(filter: TrendFilter) {
		if (!map || !map.getLayer('clusters-fill')) return;
		if (activeLens !== 'storefronts') {
			applyActiveLensPaint(activeLens);
			return;
		}
		if (colorMode !== 'trend' || filter === 'all') {
			map.setPaintProperty(
				'clusters-fill',
				'fill-opacity',
				colorMode === 'trend' ? TREND_OPACITY_EXPR : VACANCY_OPACITY_EXPR
			);
			if (map.getLayer('clusters-chronic-hatch') && colorMode === 'trend') {
				map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', 0.85);
			}
			map.setPaintProperty('clusters-outline', 'line-color', 'rgba(17, 17, 17, 0.24)');
			map.setPaintProperty('clusters-outline', 'line-width', 0.85);
			return;
		}

		if (filter === 'improving') {
			map.setPaintProperty('clusters-fill', 'fill-opacity', [
				'step',
				['coalesce', ['get', 'yoy_change'], 0],
				0.54,
				-0.04,
				0.34,
				-0.015,
				0.0
			]);
			if (map.getLayer('clusters-chronic-hatch')) {
				map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', 0.08);
			}
			map.setPaintProperty('clusters-outline', 'line-color', [
				'case',
				['<=', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
				'rgba(14, 110, 72, 0.65)',
				'rgba(17, 17, 17, 0.10)'
			]);
			map.setPaintProperty('clusters-outline', 'line-width', [
				'case',
				['<=', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
				1.3,
				0.65
			]);
		} else if (filter === 'worsening') {
			map.setPaintProperty('clusters-fill', 'fill-opacity', [
				'step',
				['coalesce', ['get', 'yoy_change'], 0],
				0.0,
				0.015,
				0.34,
				0.04,
				0.56
			]);
			if (map.getLayer('clusters-chronic-hatch')) {
				map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', 0.08);
			}
			map.setPaintProperty('clusters-outline', 'line-color', [
				'case',
				['>=', ['coalesce', ['get', 'yoy_change'], 0], 0.015],
				'rgba(180, 35, 24, 0.62)',
				'rgba(17, 17, 17, 0.10)'
			]);
			map.setPaintProperty('clusters-outline', 'line-width', [
				'case',
				['>=', ['coalesce', ['get', 'yoy_change'], 0], 0.015],
				1.3,
				0.65
			]);
		} else if (filter === 'stuck') {
			map.setPaintProperty('clusters-fill', 'fill-opacity', 0.0);
			if (map.getLayer('clusters-chronic-hatch')) {
				map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', 1.0);
			}
			map.setPaintProperty('clusters-outline', 'line-color', [
				'case',
				[
					'all',
					['>=', ['coalesce', ['get', 'vacancy_rate'], 0], 0.16],
					['>', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
					['<', ['coalesce', ['get', 'yoy_change'], 0], 0.015]
				],
				'rgba(140, 20, 32, 0.85)',
				'rgba(17, 17, 17, 0.09)'
			]);
			map.setPaintProperty('clusters-outline', 'line-width', [
				'case',
				[
					'all',
					['>=', ['coalesce', ['get', 'vacancy_rate'], 0], 0.16],
					['>', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
					['<', ['coalesce', ['get', 'yoy_change'], 0], 0.015]
				],
				1.6,
				0.65
			]);
		}
	}

	function toggleTrendFilter(next: Exclude<TrendFilter, 'all'>) {
		trendFilter = trendFilter === next ? 'all' : next;
		if (!hovered && !previewingChipId) {
			applyTrendLens(trendFilter);
		}
	}

	function applyMapColorMode(mode: 'trend' | 'vacancy', activeId: string | null = hovered?.id ?? null) {
		if (!map || !map.getLayer('clusters-fill')) return;
		if (mode !== 'trend') trendFilter = 'all';
		map.setPaintProperty(
			'clusters-fill',
			'fill-color',
			mode === 'trend' ? TREND_COLOR_EXPR : VACANCY_COLOR_EXPR
		);
		if (map.getLayer('clusters-chronic-hatch')) {
			map.setLayoutProperty(
				'clusters-chronic-hatch',
				'visibility',
				mode === 'trend' ? 'visible' : 'none'
			);
		}
		if (map.getLayer('clusters-hover-outline')) {
			map.setPaintProperty('clusters-hover-outline', 'line-color', hoverBorderColorExpr(mode));
		}
		if (activeId) {
			map.setPaintProperty('clusters-fill', 'fill-opacity', spotlightOpacityExpr(activeId, mode));
			if (map.getLayer('clusters-chronic-hatch') && mode === 'trend') {
				map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', [
					'case',
					['==', ['get', 'id'], activeId],
					1.0,
					0.35
				]);
			}
		} else {
			applyTrendLens(trendFilter);
		}
	}

	function setColorMode(mode: 'trend' | 'vacancy') {
		colorMode = mode;
		applyMapColorMode(mode, hovered?.id ?? previewingChipId ?? null);
	}

	function toggleLivePins() {
		showLivePins = !showLivePins;
		if (!showLivePins) hoveredPin = null;
		if (map && map.getLayer('pulse-points')) {
			map.setLayoutProperty(
				'pulse-points',
				'visibility',
				activeLens === 'storefronts' && showLivePins ? 'visible' : 'none'
			);
		}
	}

	async function ensureDiningData() {
		if (diningPoints || diningLoading) return;
		diningLoading = true;
		try {
			const res = await fetch('/api/dining-radar?mode=map');
			if (res.ok) {
				const payload = (await res.json()) as {
					honors?: { michelinCount: number; jamesBeardCount: number; total: number };
					radar?: { totals: { justOpened: number; liquorPending: number; withHistory: number } };
					byCluster?: Record<string, DiningClusterSummary>;
					mapPoints?: GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps>;
				};
				if (payload.mapPoints) {
					diningPoints = payload.mapPoints;
					diningTotalCount = payload.mapPoints.features.length;
				}
				if (payload.byCluster) diningByCluster = payload.byCluster;
				if (payload.honors && payload.radar) {
					diningTotals = {
						michelin: payload.honors.michelinCount,
						beard: payload.honors.jamesBeardCount,
						totalHonors: payload.honors.total,
						justOpened: payload.radar.totals.justOpened,
						liquorPending: payload.radar.totals.liquorPending,
						withHistory: payload.radar.totals.withHistory
					};
					diningFailed = false;
				}
				cachedDiningMap = {
					mapPoints: diningPoints,
					byCluster: diningByCluster,
					totals: diningTotals
				};
			} else {
				diningFailed = true;
			}
		} catch {
			diningFailed = true;
		} finally {
			diningLoading = false;
		}
	}

	let diningFailed = $state(false);
	let safetyFailed = $state(false);

	async function ensureSafetyData() {
		if (safetyData || safetyLoading) return;
		safetyLoading = true;
		safetyFailed = false;
		try {
			const res = await fetch('/api/safety');
			if (res.ok) {
				const loaded = (await res.json()) as SafetyApiResponse;
				safetyData = loaded;
				cachedSafetyData = loaded;
				safetyFailed = false;
			} else {
				safetyFailed = true;
			}
		} catch {
			safetyFailed = true;
		} finally {
			safetyLoading = false;
		}
	}

	function applyActiveLensPaint(lens: MapLens) {
		if (!map || !map.getLayer('clusters-fill')) return;
		const setVis = (id: string, visible: boolean) => {
			if (map?.getLayer(id)) {
				map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
			}
		};

		if (lens === 'storefronts') {
			setVis('dining-points', false);
			setVis('vz-corridors', false);
			setVis('safety-hotspots', false);
			setVis('pulse-points', showLivePins);
			setVis('clusters-chronic-hatch', colorMode === 'trend');
			map.setPaintProperty(
				'clusters-fill',
				'fill-color',
				colorMode === 'trend' ? TREND_COLOR_EXPR : VACANCY_COLOR_EXPR
			);
			map.setPaintProperty(
				'clusters-fill',
				'fill-opacity',
				colorMode === 'trend' ? TREND_OPACITY_EXPR : VACANCY_OPACITY_EXPR
			);
			map.setPaintProperty('clusters-outline', 'line-color', 'rgba(17, 17, 17, 0.24)');
			map.setPaintProperty('clusters-outline', 'line-width', 0.85);
			if (map.getLayer('clusters-hover-outline')) {
				map.setPaintProperty('clusters-hover-outline', 'line-color', hoverBorderColorExpr(colorMode));
			}
			if (colorMode === 'trend' && trendFilter !== 'all') {
				applyTrendLens(trendFilter);
			}
			return;
		}

		setVis('pulse-points', false);
		setVis('clusters-chronic-hatch', false);

		if (lens === 'dining') {
			setVis('vz-corridors', false);
			setVis('safety-hotspots', false);
			setVis('dining-points', true);
			map.setPaintProperty('clusters-fill', 'fill-color', [
				'step',
				['coalesce', ['get', 'dining_score'], 0],
				'#94a3b8',
				12,
				'#f59e0b',
				35,
				'#d97706',
				70,
				'#b45309'
			]);
			map.setPaintProperty('clusters-fill', 'fill-opacity', [
				'step',
				['coalesce', ['get', 'dining_score'], 0],
				0.04,
				12,
				0.10,
				35,
				0.16,
				70,
				0.22
			]);
			map.setPaintProperty('clusters-outline', 'line-color', 'rgba(17, 17, 17, 0.14)');
			map.setPaintProperty('clusters-outline', 'line-width', 0.7);
			if (map.getLayer('clusters-hover-outline')) {
				map.setPaintProperty('clusters-hover-outline', 'line-color', '#a16207');
			}
			return;
		}

		// lens === 'safety': Keep background polygons whisper-quiet neutral stone so Vision Zero
		// corridors and Fatal/Severe NYPD crash corners read with crisp signal-over-noise!
		setVis('dining-points', false);
		setVis('vz-corridors', true);
		setVis('safety-hotspots', true);
		map.setPaintProperty('clusters-fill', 'fill-color', '#64748b');
		map.setPaintProperty('clusters-fill', 'fill-opacity', 0.04);
		map.setPaintProperty('clusters-outline', 'line-color', 'rgba(15, 23, 42, 0.14)');
		map.setPaintProperty('clusters-outline', 'line-width', 0.7);
		if (map.getLayer('clusters-hover-outline')) {
			map.setPaintProperty('clusters-hover-outline', 'line-color', '#be123c');
		}
		applySafetyScopeFilter(safetyScope);
	}

	function applySafetyScopeFilter(scope: 'severe' | 'all') {
		if (!map || !map.getLayer('safety-hotspots')) return;
		if (scope === 'severe') {
			map.setFilter('safety-hotspots', ['in', ['get', 'severity'], ['literal', ['fatal', 'severe']]]);
		} else {
			map.setFilter('safety-hotspots', null);
		}
	}

	function setSafetyScope(next: 'severe' | 'all') {
		safetyScope = next;
		applySafetyScopeFilter(next);
	}

	async function setLens(next: MapLens, syncUrl = true) {
		activeLens = next;
		hoveredPin = null;
		hoveredDiningPin = null;
		hoveredSafetyPin = null;
		if (onLensChange && syncUrl) {
			onLensChange(next);
		} else if (syncUrl && typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (next === 'storefronts') u.searchParams.delete('lens');
			else u.searchParams.set('lens', next);
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
		if (next === 'dining') await ensureDiningData();
		if (next === 'safety') await ensureSafetyData();
		if (activeLens !== next) return;
		applyActiveLensPaint(next);
	}

	// Sync external TopBar lens prop cleanly into the MapLibre layers
	$effect(() => {
		const target = propLens;
		if (target !== untrack(() => activeLens)) {
			void setLens(target, false);
		}
	});

	function setSpotlight(activeId: string | null) {
		if (!map || !map.getLayer('clusters-fill')) return;
		if (activeId) {
			if (activeLens === 'storefronts') {
				map.setPaintProperty(
					'clusters-fill',
					'fill-opacity',
					spotlightOpacityExpr(activeId, colorMode)
				);
				if (map.getLayer('clusters-chronic-hatch') && colorMode === 'trend') {
					map.setPaintProperty('clusters-chronic-hatch', 'fill-opacity', [
						'case',
						['==', ['get', 'id'], activeId],
						1.0,
						0.35
					]);
				}
			}
			map.setPaintProperty('clusters-outline', 'line-color', 'rgba(17, 17, 17, 0.14)');
			map.setPaintProperty('clusters-outline', 'line-width', 0.75);
			map.setFilter('clusters-hover-casing', ['==', ['get', 'id'], activeId]);
			if (map.getLayer('clusters-hover-outline')) {
				map.setFilter('clusters-hover-outline', ['==', ['get', 'id'], activeId]);
			}
		} else {
			map.setFilter('clusters-hover-casing', ['==', ['get', 'id'], '__none__']);
			if (map.getLayer('clusters-hover-outline')) {
				map.setFilter('clusters-hover-outline', ['==', ['get', 'id'], '__none__']);
			}
			if (activeLens === 'storefronts') {
				applyTrendLens(trendFilter);
			} else {
				applyActiveLensPaint(activeLens);
			}
		}
	}

	// Reactively push live cityState + pulse pins + opt-in dining & safety layers into MapLibre
	$effect(() => {
		if (!mapLoaded || !map) return;
		const st = cityState;
		const pulse = livePulse;
		const dining = diningPoints;
		const dinMap = diningByCluster;
		const saf = safetyData;
		const lensNow = activeLens;
		const clusterSrc = map.getSource('clusters') as maplibregl.GeoJSONSource | undefined;
		if (clusterSrc) clusterSrc.setData(buildEnrichedClustersGeo(st, dinMap, saf?.byCluster ?? {}));
		const ptsSrc = map.getSource('pulse-points') as maplibregl.GeoJSONSource | undefined;
		if (ptsSrc) ptsSrc.setData(pulse?.points ?? EMPTY_PULSE_POINTS);
		const diningSrc = map.getSource('dining-points') as maplibregl.GeoJSONSource | undefined;
		if (diningSrc) diningSrc.setData(dining ?? EMPTY_DINING_POINTS);
		const vzSrc = map.getSource('vz-corridors') as maplibregl.GeoJSONSource | undefined;
		if (vzSrc) vzSrc.setData(saf?.vzCorridors ?? EMPTY_GEO);
		const safPtsSrc = map.getSource('safety-hotspots') as maplibregl.GeoJSONSource | undefined;
		if (safPtsSrc) safPtsSrc.setData(saf?.hotspotPoints ?? EMPTY_SAFETY_POINTS);
		if (lensNow !== 'storefronts') {
			applyActiveLensPaint(lensNow);
		}
	});

	onMount(() => {
		void liveSignals.ensurePulse();
		const urlLens =
			typeof window !== 'undefined'
				? parseMapLens(new URLSearchParams(window.location.search).get('lens'))
				: 'storefronts';
		const initialLens = propLens !== 'storefronts' ? propLens : urlLens;
		if (initialLens !== 'storefronts') {
			activeLens = initialLens;
			if (initialLens === 'dining') void ensureDiningData();
			if (initialLens === 'safety') void ensureSafetyData();
		}

		map = new maplibregl.Map({
			container: mapContainer,
			style: BASEMAP_STYLE,
			center: [-73.988, 40.74],
			zoom: 12.7,
			minZoom: 9.8,
			maxZoom: 16.5,
			attributionControl: { compact: true }
		});

		map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
		// Start the compact attribution collapsed to its (i) button so the expanded credits never sit
		// under the bottom-left legend bar. MapLibre only expands it once tile attributions arrive.
		map.once('idle', () => {
			const attrib = mapContainer.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show');
			attrib?.classList.remove('maplibregl-compact-show');
			attrib?.removeAttribute('open');
		});

		map.on('load', () => {
			if (!map) return;
			const { underRoadsId, underLabelsId } = prepareStreetGridBasemap(map);
			registerChronicHatch(map);

			map.addSource('clusters', {
				type: 'geojson',
				data: buildEnrichedClustersGeo(cityState),
				promoteId: 'id'
			});

			map.addSource('pulse-points', {
				type: 'geojson',
				data: livePulse?.points ?? EMPTY_PULSE_POINTS
			});

			map.addSource('dining-points', {
				type: 'geojson',
				data: diningPoints ?? EMPTY_DINING_POINTS
			});

			map.addSource('vz-corridors', {
				type: 'geojson',
				data: safetyData?.vzCorridors ?? EMPTY_GEO
			});

			map.addSource('safety-hotspots', {
				type: 'geojson',
				data: safetyData?.hotspotPoints ?? EMPTY_SAFETY_POINTS
			});
			mapLoaded = true;

			map.addLayer(
				{
					id: 'clusters-fill',
					type: 'fill',
					source: 'clusters',
					paint: {
						'fill-color': colorMode === 'trend' ? TREND_COLOR_EXPR : VACANCY_COLOR_EXPR,
						'fill-opacity': colorMode === 'trend' ? TREND_OPACITY_EXPR : VACANCY_OPACITY_EXPR
					}
				},
				underRoadsId
			);

			// Diagonal plum hatching for chronically vacant clusters (>=16% empty) that are flat YoY
			// so high-vacancy corridors like Midtown 5th Ave or FiDi never look "healthy/clear" in 1-Yr Trend mode
			map.addLayer(
				{
					id: 'clusters-chronic-hatch',
					type: 'fill',
					source: 'clusters',
					filter: [
						'all',
						['>=', ['coalesce', ['get', 'vacancy_rate'], 0], 0.16],
						['>', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
						['<', ['coalesce', ['get', 'yoy_change'], 0], 0.015]
					],
					layout: {
						visibility: colorMode === 'trend' ? 'visible' : 'none'
					},
					paint: {
						'fill-pattern': 'chronic-hatch',
						'fill-opacity': 0.85
					}
				},
				underRoadsId
			);

			map.addLayer(
				{
					id: 'clusters-outline',
					type: 'line',
					source: 'clusters',
					paint: {
						'line-color': 'rgba(17, 17, 17, 0.24)',
						'line-width': 0.85
					}
				},
				underLabelsId
			);

			// Crisp white halo cleanly separating the heavier hovered frame from interior streets
			map.addLayer(
				{
					id: 'clusters-hover-casing',
					type: 'line',
					source: 'clusters',
					filter: ['==', ['get', 'id'], '__none__'],
					layout: {
						'line-join': 'round'
					},
					paint: {
						'line-color': 'rgba(255, 255, 255, 0.94)',
						'line-width': 5.0
					}
				},
				underLabelsId
			);

			// Dedicated heavier hovered frame colored to match the cluster's trend/vacancy state
			map.addLayer(
				{
					id: 'clusters-hover-outline',
					type: 'line',
					source: 'clusters',
					filter: ['==', ['get', 'id'], '__none__'],
					layout: {
						'line-join': 'round'
					},
					paint: {
						'line-color': hoverBorderColorExpr(colorMode),
						'line-width': 2.5
					}
				},
				underLabelsId
			);

			// Live post-DOF storefront activity pins (optional overlay over Trend or Vacancy!)
			map.addLayer({
				id: 'pulse-points',
				type: 'circle',
				source: 'pulse-points',
				layout: {
					visibility: showLivePins ? 'visible' : 'none'
				},
				paint: {
					'circle-radius': [
						'interpolate',
						['linear'],
						['zoom'],
						10,
						['match', ['get', 'kind'], 'reopened', 4.4, 'closed', 4.4, 'redev', 4.0, 2.6],
						13,
						['match', ['get', 'kind'], 'reopened', 6.2, 'closed', 6.2, 'redev', 5.4, 3.8],
						16,
						['match', ['get', 'kind'], 'reopened', 8.0, 'closed', 8.0, 'redev', 7.0, 5.5]
					],
					'circle-color': [
						'match',
						['get', 'kind'],
						'reopened',
						'#0e7c4f',
						'closed',
						'#c4281c',
						'redev',
						'#d97706',
						'opening',
						'#0d9488',
						'#14b8a6'
					],
					'circle-stroke-color': '#ffffff',
					'circle-stroke-width': ['match', ['get', 'kind'], 'reopened', 1.9, 'closed', 1.9, 'redev', 1.6, 1.1],
					'circle-opacity': 0.94
				}
			});

			map.on('mousemove', 'pulse-points', (e) => {
				if (!map || !e.features?.length) return;
				map.getCanvas().style.cursor = 'pointer';
				const p = e.features[0].properties as unknown as PulsePointProps | undefined;
				if (p?.bbl) {
					hoveredPin = p;
					if (p.cid) warmClusterShard(p.cid);
					warmBuilding(p.bbl);
				}
			});

			map.on('mouseleave', 'pulse-points', () => {
				if (!map) return;
				hoveredPin = null;
				if (!hovered) map.getCanvas().style.cursor = '';
			});

			map.on('click', 'pulse-points', (e) => {
				const p = e.features?.[0]?.properties as unknown as PulsePointProps | undefined;
				if (p?.cid && p?.sid && p?.bbl) {
					rememberBuildingRoute(p.bbl, p.cid, p.sid);
					goto(buildingHref(p.bbl, { address: p.address }));
				}
			});

			// Opt-in NYC Dining lens pins
			map.addLayer({
				id: 'dining-points',
				type: 'circle',
				source: 'dining-points',
				layout: {
					visibility: activeLens === 'dining' ? 'visible' : 'none'
				},
				paint: {
					'circle-radius': [
						'interpolate',
						['linear'],
						['zoom'],
						10,
						['match', ['get', 'kind'], 'michelin_star', 5.2, 'bib_or_beard', 4.4, 'liquor_pending', 3.4, 2.8],
						13,
						['match', ['get', 'kind'], 'michelin_star', 7.2, 'bib_or_beard', 6.0, 'liquor_pending', 4.8, 4.0],
						16,
						['match', ['get', 'kind'], 'michelin_star', 9.2, 'bib_or_beard', 7.8, 'liquor_pending', 6.4, 5.4]
					],
					'circle-color': [
						'match',
						['get', 'kind'],
						'michelin_star',
						'#ca8a04',
						'bib_or_beard',
						'#be123c',
						'liquor_pending',
						'#d97706',
						'#059669'
					],
					'circle-stroke-color': '#ffffff',
					'circle-stroke-width': [
						'match',
						['get', 'kind'],
						'michelin_star',
						2.0,
						'bib_or_beard',
						1.6,
						1.2
					],
					'circle-opacity': 0.95
				}
			});

			map.on('mousemove', 'dining-points', (e) => {
				if (!map || !e.features?.length) return;
				map.getCanvas().style.cursor = 'pointer';
				const raw = e.features[0].properties as Record<string, unknown> | undefined;
				if (raw?.bbl) {
					const prev = raw.previousTenant && raw.previousTenant !== 'null' ? String(raw.previousTenant) : null;
					const dt = raw.date && raw.date !== 'null' ? String(raw.date) : null;
					hoveredDiningPin = {
						kind: String(raw.kind || 'just_opened') as DiningMapPointProps['kind'],
						name: String(raw.name || ''),
						bbl: String(raw.bbl || ''),
						cid: String(raw.cid || ''),
						sid: String(raw.sid || ''),
						address: String(raw.address || ''),
						borough: String(raw.borough || ''),
						clusterName: String(raw.clusterName || ''),
						badge: String(raw.badge || ''),
						cuisine: String(raw.cuisine || ''),
						previousTenant: prev,
						date: dt
					};
					if (hoveredDiningPin.cid) warmClusterShard(hoveredDiningPin.cid);
					warmBuilding(hoveredDiningPin.bbl);
				}
			});

			map.on('mouseleave', 'dining-points', () => {
				if (!map) return;
				hoveredDiningPin = null;
				if (!hovered && !hoveredPin) map.getCanvas().style.cursor = '';
			});

			map.on('click', 'dining-points', (e) => {
				const raw = e.features?.[0]?.properties as Record<string, unknown> | undefined;
				const cid = String(raw?.cid || '');
				const sid = String(raw?.sid || '');
				const bbl = String(raw?.bbl || '');
				const name = String(raw?.name || '');
				const address = String(raw?.address || '');
				if (cid && sid && bbl) {
					rememberBuildingRoute(bbl, cid, sid);
					goto(buildingHref(bbl, { address, tenant: name }));
				}
			});

			// Opt-in Street Safety lens: Vision Zero 2029 Priority Corridors + NYPD Crash Hotspots
			map.addLayer(
				{
					id: 'vz-corridors',
					type: 'line',
					source: 'vz-corridors',
					layout: {
						visibility: activeLens === 'safety' ? 'visible' : 'none',
						'line-cap': 'round',
						'line-join': 'round'
					},
					paint: {
						'line-color': '#d97706',
						'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 13, 2.5, 16, 4.2],
						'line-opacity': 0.58
					}
				},
				underLabelsId
			);

			map.addLayer({
				id: 'safety-hotspots',
				type: 'circle',
				source: 'safety-hotspots',
				filter: ['in', ['get', 'severity'], ['literal', ['fatal', 'severe']]],
				layout: {
					visibility: activeLens === 'safety' ? 'visible' : 'none'
				},
				paint: {
					'circle-radius': [
						'interpolate',
						['linear'],
						['zoom'],
						10,
						['match', ['get', 'severity'], 'fatal', 4.8, 'severe', 3.6, 2.5],
						13,
						['match', ['get', 'severity'], 'fatal', 7.0, 'severe', 5.4, 3.8],
						16,
						['match', ['get', 'severity'], 'fatal', 9.0, 'severe', 7.2, 5.2]
					],
					'circle-color': [
						'match',
						['get', 'severity'],
						'fatal',
						'#111111',
						'severe',
						'#dc2626',
						'#f43f5e'
					],
					'circle-stroke-color': [
						'match',
						['get', 'severity'],
						'fatal',
						'#ef4444',
						'#ffffff'
					],
					'circle-stroke-width': ['match', ['get', 'severity'], 'fatal', 2.0, 1.4],
					'circle-opacity': 0.9
				}
			});

			map.on('mousemove', 'safety-hotspots', (e) => {
				if (!map || !e.features?.length) return;
				map.getCanvas().style.cursor = 'pointer';
				const raw = e.features[0].properties as Record<string, unknown> | undefined;
				if (raw?.sid) {
					hoveredSafetyPin = {
						cid: String(raw.cid || ''),
						sid: String(raw.sid || ''),
						borough: String(raw.borough || ''),
						clusterName: String(raw.clusterName || ''),
						label: String(raw.label || 'Crash hotspot'),
						pedInjured: Number(raw.pedInjured || 0),
						cycInjured: Number(raw.cycInjured || 0),
						killed: Number(raw.killed || 0),
						crashes: Number(raw.crashes || 0),
						latestDate: String(raw.latestDate || ''),
						severity: String(raw.severity || 'high') as SafetyHotspotPointProps['severity']
					};
					if (hoveredSafetyPin.cid) warmClusterShard(hoveredSafetyPin.cid);
				}
			});

			map.on('mouseleave', 'safety-hotspots', () => {
				if (!map) return;
				hoveredSafetyPin = null;
				if (!hovered && !hoveredPin && !hoveredDiningPin) map.getCanvas().style.cursor = '';
			});

			map.on('click', 'safety-hotspots', async (e) => {
				const raw = e.features?.[0]?.properties as Record<string, unknown> | undefined;
				const cid = String(raw?.cid || '');
				const sid = String(raw?.sid || '');
				if (cid && sid) {
					const shard = await getClusterShard(cid);
					const seg =
						shard?.segmentDetails?.[sid] ?? shard?.segments?.find((s) => s.id === sid);
					if (shard && seg) {
						rememberBlockRoute(shard.cluster.borough, seg.streetName, seg.between, cid, sid);
						goto(
							withLens(
								blockHref({
									borough: shard.cluster.borough,
									streetName: seg.streetName,
									between: seg.between
								}),
								'safety'
							)
						);
						return;
					}
					const c = findCluster(cid);
					goto(withLens(clusterHref(c ?? { id: cid }), 'safety'));
				}
			});

			if (activeLens !== 'storefronts') {
				applyActiveLensPaint(activeLens);
			}

			let hoveredId: string | null = null;
			map.on('mousemove', 'clusters-fill', (e) => {
				if (!map || !e.features?.length) return;
				map.getCanvas().style.cursor = 'pointer';
				const id = String(e.features[0].properties?.id || '');
				if (id && id !== hoveredId) {
					hoveredId = id;
					const c = findCluster(id);
					hovered = c;
					setSpotlight(id);
					renderEdgeLabels(c);
					if (shardWarmTimer) clearTimeout(shardWarmTimer);
					shardWarmTimer = setTimeout(() => {
						warmClusterShard(id);
					}, 110);
				}
			});

			map.on('mouseleave', 'clusters-fill', () => {
				if (!map) return;
				map.getCanvas().style.cursor = '';
				if (shardWarmTimer) {
					clearTimeout(shardWarmTimer);
					shardWarmTimer = null;
				}
				if (hoveredId) {
					hoveredId = null;
					hovered = null;
					setSpotlight(null);
					clearEdgeMarkers();
				}
			});

			map.on('zoomend', () => {
				if (hovered) renderEdgeLabels(hovered);
			});

			map.on('click', 'clusters-fill', (e) => {
				if (activeLens === 'dining' && map) {
					const diningHits = map.queryRenderedFeatures(e.point, { layers: ['dining-points'] });
					if (diningHits.length > 0) return;
				}
				if (activeLens === 'safety' && map) {
					const safetyHits = map.queryRenderedFeatures(e.point, { layers: ['safety-hotspots'] });
					if (safetyHits.length > 0) return;
				}
				if (activeLens === 'storefronts' && showLivePins && map) {
					const pinHits = map.queryRenderedFeatures(e.point, { layers: ['pulse-points'] });
					if (pinHits.length > 0) return;
				}
				const id = String(e.features?.[0]?.properties?.id || '');
				if (id) {
					const c = findCluster(id);
					goto(withLens(clusterHref(c ?? { id }), activeLens));
				}
			});
		});
	});

	onDestroy(() => {
		if (previewTimer) clearTimeout(previewTimer);
		if (shardWarmTimer) clearTimeout(shardWarmTimer);
		clearEdgeMarkers();
		map?.remove();
	});
</script>

<div class="map-wrap">
	<div bind:this={mapContainer} class="map-canvas"></div>

	{#if hoveredSafetyPin}
		<div class="readout surface-float pin-readout safety-readout kind-{hoveredSafetyPin.severity}">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough pin-kicker safety-kicker">
						{hoveredSafetyPin.killed > 0
							? `FATAL CRASH CORNER · ${hoveredSafetyPin.killed} KILLED`
							: 'NYPD PEDESTRIAN / CYCLIST HOTSPOT'}
					</span>
					<strong>{hoveredSafetyPin.label}</strong>
				</div>
			</div>
			<div class="ro-meta">
				<span><b>{hoveredSafetyPin.pedInjured}</b> ped injured</span>
				<span class="ro-sep">·</span>
				<span><b>{hoveredSafetyPin.cycInjured}</b> cyclist injured</span>
				<span class="ro-sep">·</span>
				<span>{hoveredSafetyPin.borough}</span>
			</div>
			<div class="ro-pin-cta safety-cta">Click corner to inspect block safety →</div>
		</div>
	{:else if hoveredDiningPin}
		<div class="readout surface-float pin-readout dining-readout kind-{hoveredDiningPin.kind}">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough pin-kicker dining-kind-{hoveredDiningPin.kind}">
						{hoveredDiningPin.badge.toUpperCase()}
						{#if hoveredDiningPin.date}
							· {hoveredDiningPin.date}
						{/if}
					</span>
					<strong>{hoveredDiningPin.name}</strong>
				</div>
			</div>
			<div class="ro-meta">
				<span>{hoveredDiningPin.cuisine}</span>
				<span class="ro-sep">·</span>
				<span>{hoveredDiningPin.address || hoveredDiningPin.borough}</span>
			</div>
			{#if hoveredDiningPin.previousTenant}
				<div class="ro-prev-tenant">
					Previously here: <b>{hoveredDiningPin.previousTenant}</b>
				</div>
			{/if}
			<div class="ro-pin-cta dining-cta">Click pin for building &amp; room history →</div>
		</div>
	{:else if hoveredPin}
		<div class="readout surface-float pin-readout">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough pin-kicker kind-{hoveredPin.kind}">
						{#if hoveredPin.kind === 'reopened'}
							LIVE · REOPENED SINCE DOF {dofYear}
						{:else if hoveredPin.kind === 'closed'}
							LIVE · CLOSED / EVICTED SINCE DOF {dofYear}
						{:else if hoveredPin.kind === 'redev'}
							LIVE · DEMO / REDEVELOPMENT
						{:else if hoveredPin.kind === 'opening'}
							POST-{dofYear} OPENING SIGNAL
						{:else}
							POST-{dofYear} BUILDOUT PERMIT
						{/if}
					</span>
					<strong>{hoveredPin.label}</strong>
				</div>
			</div>
			<div class="ro-meta">
				<span>{hoveredPin.address || `BBL ${hoveredPin.bbl}`}</span>
				{#if hoveredPin.detail}
					<span class="ro-sep">·</span>
					<span>{hoveredPin.detail}</span>
				{/if}
			</div>
			<div class="ro-pin-cta">Click pin to open building dossier →</div>
		</div>
	{:else if hovered && activeLens === 'dining'}
		<div class="readout surface-float">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough">{hovered.borough} · DINING LENS</span>
					<strong>{hovered.name}</strong>
				</div>
				{#if hoveredDiningCluster}
					<div class="ro-rate-col">
						<div class="ro-rate lens-dining-num">{hoveredDiningCluster.total}</div>
						<span class="ro-delta">dining signals</span>
					</div>
				{/if}
			</div>
			<div class="ro-meta">
				{#if hoveredDiningCluster && hoveredDiningCluster.total > 0}
					{#if hoveredDiningCluster.honors > 0}
						<span><b>{hoveredDiningCluster.honors}</b> Michelin/Beard</span>
						<span class="ro-sep">·</span>
					{/if}
					<span><b>{hoveredDiningCluster.justOpened}</b> just opened</span>
					<span class="ro-sep">·</span>
					<span><b>{hoveredDiningCluster.liquorPending}</b> liquor pending</span>
				{:else}
					<span>Click to explore dining &amp; room history in this area</span>
				{/if}
			</div>
			{#if hoveredDiningCluster?.topNames?.length}
				<div class="ro-prev-tenant">
					Notable: <b>{hoveredDiningCluster.topNames.join(', ')}</b>
				</div>
			{/if}
			<div class="ro-pin-cta dining-cta">Click neighborhood to view Dining lens →</div>
		</div>
	{:else if hovered && activeLens === 'safety'}
		<div class="readout surface-float">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough">{hovered.borough} · STREET SAFETY (24 MO)</span>
					<strong>{hovered.name}</strong>
				</div>
				{#if hoveredSafetyCluster}
					<div class="ro-rate-col">
						<div class="ro-rate lens-safety-num">
							{hoveredSafetyCluster.pedInjured + hoveredSafetyCluster.cycInjured}
						</div>
						<span class="ro-delta">
							{hoveredSafetyCluster.killed > 0 ? `${hoveredSafetyCluster.killed} killed` : 'ped/cyc injured'}
						</span>
					</div>
				{/if}
			</div>
			{#if hoveredSafetyCluster}
				<div class="ro-meta">
					<span><b>{hoveredSafetyCluster.pedInjured}</b> ped</span>
					<span class="ro-sep">·</span>
					<span><b>{hoveredSafetyCluster.cycInjured}</b> cyclist injured</span>
					{#if hoveredSafetyCluster.vzCorridorPct > 0}
						<span class="ro-sep">·</span>
						<span>{hoveredSafetyCluster.vzCorridorPct}% Vision Zero</span>
					{/if}
				</div>
				{#if hoveredSafetyCluster.topCorner}
					<div class="ro-prev-tenant">
						Worst corner: <b>{hoveredSafetyCluster.topCorner}</b> ({hoveredSafetyCluster.topCornerCrashes} crashes)
					</div>
				{/if}
			{/if}
			<div class="ro-pin-cta safety-cta">Click neighborhood for street-by-street safety →</div>
		</div>
	{:else if hovered && hoveredCurrent}
		<div class="readout surface-float">
			<div class="ro-top">
				<div class="ro-title">
					<span class="ro-borough">
						{hovered.borough} · {hoveredCurrent.adjusted ? 'CURRENT VIEW' : `DOF ${dofYear}`}
					</span>
					<strong>{hovered.name}</strong>
				</div>
				<div class="ro-rate-col">
					<div class="ro-rate {rateTone(hoveredCurrent.rate)}">
						{pct(hoveredCurrent.rate, 1)}
					</div>
					{#if hoveredCurrent.effectiveYoy !== null && hoveredCurrent.effectiveYoy !== undefined}
						{@const isStuck = hoveredCurrent.rate >= 0.16 && Math.abs(hoveredCurrent.effectiveYoy) < 0.015}
						<span class="ro-delta {isStuck ? 'stuck' : deltaTone(hoveredCurrent.effectiveYoy, 0.01)}">
							{isStuck ? 'Stuck high' : `${deltaPts(hoveredCurrent.effectiveYoy, 1)} YoY`}
						</span>
					{/if}
				</div>
			</div>

			<div class="ro-meta-row">
				<div class="ro-meta">
					<span>{numFmt(hoveredCurrent.vacant)} vacant of {numFmt(hovered.total_storefronts)} storefronts</span>
					<span class="ro-sep">·</span>
					<span>Click to open</span>
				</div>
				{#if hoveredSpark.length >= 2}
					<Sparkline
						points={hoveredSpark}
						width={74}
						height={20}
						tone={deltaTone(hovered.yoy_change, 0.01)}
					/>
				{/if}
			</div>

			{#if hoveredPulse && hoveredPulse.total > 0}
				<div class="ro-pulse-strip">
					<span class="rp-dot" aria-hidden="true"></span>
					<span class="rp-text">
						Since DOF {dofYear}:
						{#if hoveredPulse.reopened > 0}
							<b>{hoveredPulse.reopened} reopened</b>{#if hoveredPulse.closed > 0 || hoveredPulse.redev > 0 || hoveredPulse.filings > 0} · {/if}
						{/if}
						{#if hoveredPulse.closed > 0}
							<b class="rp-closed">{hoveredPulse.closed} closed</b>{#if hoveredPulse.redev > 0 || hoveredPulse.filings > 0} · {/if}
						{/if}
						{#if hoveredPulse.redev > 0}
							<b>{hoveredPulse.redev} demo/redev</b>{#if hoveredPulse.filings > 0} · {/if}
						{/if}
						{#if hoveredPulse.filings > 0}
							<b>{hoveredPulse.filings}</b> {hoveredPulse.filings === 1 ? 'opening filing' : 'opening filings'}
						{/if}
					</span>
				</div>
			{/if}

			{#if hovered.borders?.summary}
				<div class="ro-borders">
					{#if hovered.borders.n}
						<span class="rb"><em>N</em> {hovered.borders.n}</span>
					{/if}
					{#if hovered.borders.s}
						<span class="rb"><em>S</em> {hovered.borders.s}</span>
					{/if}
					{#if hovered.borders.w}
						<span class="rb"><em>W</em> {hovered.borders.w}</span>
					{/if}
					{#if hovered.borders.e}
						<span class="rb"><em>E</em> {hovered.borders.e}</span>
					{/if}
				</div>
			{/if}

			{#if hovered.block_dist}
				{@const [b0, b1, b2, b3] = hovered.block_dist}
				{@const bSum = Math.max(1, b0 + b1 + b2 + b3)}
				<div class="ro-dist">
					<div class="dist-bar" aria-hidden="true">
						{#if b0 > 0}<span class="d0" style="width:{(b0 / bSum) * 100}%"></span>{/if}
						{#if b1 > 0}<span class="d1" style="width:{(b1 / bSum) * 100}%"></span>{/if}
						{#if b2 > 0}<span class="d2" style="width:{(b2 / bSum) * 100}%"></span>{/if}
						{#if b3 > 0}<span class="d3" style="width:{(b3 / bSum) * 100}%"></span>{/if}
					</div>
					<div class="dist-caption">
						<span>{Math.round((b0 / bSum) * 100)}% blocks clear</span>
						{#if b3 > 0}
							<span class="dist-hot">{b3} blocks ≥30% empty</span>
						{:else}
							<span>{bSum} blocks total</span>
						{/if}
					</div>
				</div>
			{/if}
		</div>
	{:else if activeLens === 'dining'}
		<div class="readout idle surface-float">
			<div class="pulse-top">
				<div>
					<span class="ro-borough">NYC DINING LENS · PERMITS, LIQUOR FILINGS &amp; HONORS</span>
					<div class="pulse-headline">
						<strong class="pulse-rate lens-dining-num">
							{diningTotals ? numFmt(diningTotals.totalHonors) : '…'}
						</strong>
						<span class="pulse-sub-stat">
							{diningTotals
								? `${diningTotals.michelin} Michelin · ${diningTotals.beard} James Beard`
								: diningFailed
									? 'Dining data temporarily unavailable'
									: 'Loading NYC dining data…'}
						</span>
					</div>
				</div>
			</div>
			{#if diningTotals}
				<div class="pulse-flow">
					<span class="pf-counts">
						<b class="pf-open">{numFmt(diningTotals.justOpened)}</b> just opened
						<span class="ro-sep">·</span>
						<b style="color:#b45309">{numFmt(diningTotals.liquorPending)}</b> liquor pending
					</span>
					<a href="/pulse?view=dining" class="pulse-link">Dining Radar →</a>
				</div>
			{/if}
			<div class="pulse-foot">
				<span class="pulse-hint">Click any gold/emerald pin or neighborhood to inspect room history</span>
			</div>
		</div>
	{:else if activeLens === 'safety'}
		<div class="readout idle surface-float">
			<div class="pulse-top">
				<div>
					<span class="ro-borough">
						NYC STREET SAFETY · NYPD COLLISIONS (24 MO) &amp; VISION ZERO
					</span>
					<div class="pulse-headline">
						<strong class="pulse-rate lens-safety-num">
							{safetyData
								? numFmt(safetyData.totals.corridorPedInjured + safetyData.totals.corridorCycInjured)
								: '…'}
						</strong>
						<span class="pulse-sub-stat">
							{safetyData
								? `ped & cyclist injuries · ${safetyData.totals.corridorKilled} killed`
								: safetyFailed
									? 'Safety data temporarily unavailable'
									: 'Loading NYPD crash & Vision Zero data…'}
						</span>
					</div>
				</div>
			</div>
			{#if safetyData}
				<div class="pulse-flow">
					<span class="pf-counts">
						<b>{numFmt(safetyData.totals.corridorPedInjured)}</b> ped
						<span class="ro-sep">·</span>
						<b>{numFmt(safetyData.totals.corridorCycInjured)}</b> cyclists
						<span class="ro-sep">·</span>
						<b>{safetyData.totals.hotspotCount}</b> hotspot corners
					</span>
					<a href="/trends#safety-corridors" class="pulse-link">Corridors →</a>
				</div>
			{/if}
			<div class="pulse-foot">
				<span class="pulse-hint">Orange lines = Vision Zero 2029 · Black-ringed dots = fatal corners</span>
			</div>
		</div>
	{:else}
		<div class="readout idle surface-float">
			<div class="pulse-top">
				<div>
					<span class="ro-borough">
						NYC TRACKED · {cityState.adjusted ? `DOF ${dofYear} + ${liveLabels.shortRange} LIVE` : `DOF ${dofYear}`}
					</span>
					<div
						class="pulse-headline"
						data-cite={cityState.adjusted ? 'live_vacancy_model' : 'dof_storefronts'}
						data-cite-field={cityState.adjusted ? 'DOF baseline + live turnover reconciliation' : 'Deduplicated NYC DOF storefront filings'}
						data-cite-asof={cityState.adjusted ? `DOF ${dofYear} + ${liveLabels.shortRange} live` : `DOF ${dofYear}`}
					>
						<strong class="pulse-rate">{pct(cityState.currentRate, 1)}</strong>
						{#if cityState.adjusted}
							<span class="pulse-delta {deltaTone(cityState.rateDelta, 0.0004)}">
								{deltaPts(cityState.rateDelta, 2)} since '{String(dofYear).slice(-2)}
							</span>
						{:else}
							<span class="pulse-sub-stat">
								{numFmt(cityState.currentVacant)} of {numFmt(cityState.totalStorefronts)} empty
							</span>
						{/if}
					</div>
				</div>
				{#if trackedSpark.length >= 2}
					<Sparkline
						points={trackedSpark}
						width={104}
						height={28}
						tone={deltaTone(cityState.adjusted ? cityState.rateDelta : -0.01, 0.0004)}
						showEndpoints
					/>
				{/if}
			</div>

			{#if cityState.totalActiveSites > 0}
				<div class="pulse-flow">
					<span
						class="pf-counts"
						data-cite="live_vacancy_model"
						data-cite-field="Post-DOF openings, evictions & check-ins"
					>
						<b class="pf-open">{numFmt(cityState.reopened)}</b> reopened
						<span class="ro-sep">·</span>
						<b class="pf-closed">{numFmt(cityState.closed)}</b> closed
						<span class="ro-sep">·</span>
						<span class="flow-net {cityState.netOpenings < 0 ? 'worse' : 'better'}">
							<b>{signedNum(cityState.netOpenings)}</b> net {liveLabels.shortRange}
						</span>
					</span>
					<a href="/pulse" class="pulse-link">Pulse →</a>
				</div>
			{:else}
				<div class="pulse-flow">
					<span class="pf-counts" data-cite="dof_storefronts" data-cite-asof="DOF {dofYear}">
						{numFmt(cityState.currentVacant)} vacant of {numFmt(cityState.totalStorefronts)} tracked storefronts
					</span>
					<a href="/pulse" class="pulse-link">Pulse →</a>
				</div>
			{/if}

			{#if comptroller}
				{@const hl = comptroller.headline}
				<a
					href="/trends"
					class="benchmark-row"
					data-cite="comptroller_census"
					data-cite-asof={hl.quarter}
					data-cite-detail="Covers ~{numFmt(hl.totalStorefronts)} NYC storefronts including smaller RPIE-exempt buildings"
				>
					<span class="bm-label">
						Comptroller {hl.quarter} census: <b>{pct(hl.vacancyRate, 1)}</b>
						<em class={deltaTone(hl.rateChange, 0.0002)}>({deltaPts(hl.rateChange, 2)})</em>
					</span>
					<span class="bm-go">Trends →</span>
				</a>
			{/if}

			{#if starterClusters.length > 0}
				<div class="starter-row" aria-label="Notable clusters to explore">
					{#each starterClusters as item (item.cluster.id)}
						<a
							href={clusterHref(item.cluster)}
							class="starter-chip tone-{item.tone}"
							class:previewing={previewingChipId === item.cluster.id}
							title="{item.cluster.name} ({pct(item.state.currentRate, 1)} empty · {deltaPts(item.state.effectiveYoy, 1)} YoY)"
							onmouseenter={() => previewStarterCluster(item.cluster)}
							onmouseleave={clearStarterPreview}
							onfocus={() => previewStarterCluster(item.cluster)}
							onblur={clearStarterPreview}
						>
							<span class="sc-tag">{item.label}</span>
							<strong>{shortClusterLabel(item.cluster.name)}</strong>
							<span class="sc-stat">{item.stat}</span>
						</a>
					{/each}
				</div>
			{/if}

			<div class="pulse-foot">
				{#if colorMode === 'trend'}
					<div class="pulse-hint trend-counts" role="group" aria-label="Spotlight clusters by trend">
						<button
							type="button"
							class="tc-btn tc-better"
							class:active={trendFilter === 'improving'}
							onclick={() => toggleTrendFilter('improving')}
							title="Spotlight the {trendBreakdown.improving} improving clusters"
						>
							{trendBreakdown.improving} improving
						</button>
						<span class="ro-sep">·</span>
						<button
							type="button"
							class="tc-btn tc-worse"
							class:active={trendFilter === 'worsening'}
							onclick={() => toggleTrendFilter('worsening')}
							title="Spotlight the {trendBreakdown.worsening} worsening clusters"
						>
							{trendBreakdown.worsening} worsening
						</button>
						<span class="ro-sep">·</span>
						<button
							type="button"
							class="tc-btn tc-stuck"
							class:active={trendFilter === 'stuck'}
							onclick={() => toggleTrendFilter('stuck')}
							title="Spotlight the {trendBreakdown.stuck} chronically stuck clusters (≥16% empty)"
						>
							{trendBreakdown.stuck} stuck
						</button>
					</div>
				{:else}
					<span class="pulse-hint">
						{numFmt(clustersData.meta.clusterCount)} clusters · {numFmt(clustersData.meta.segmentCount)} blocks
					</span>
				{/if}
				<span class="pulse-sub-meta">{numFmt(cityState.currentVacant)} empty</span>
			</div>
		</div>
	{/if}

	<!-- Top-right navigation: Walk My Block GPS + quick borough fly-to pills -->
	<div class="boro-bar">
		<button
			type="button"
			class="walk-block-btn surface-float"
			disabled={walkingLocate}
			onclick={walkMyBlock}
			title={walkLocateMsg || 'Use GPS to jump straight onto the NYC block you are standing on'}
		>
			<span class="wb-ico" class:spinning={walkingLocate} aria-hidden="true">◎</span>
			<span>{walkingLocate ? 'Locating…' : 'Walk My Block'}</span>
		</button>
		<div class="mode-toggle boro-toggle surface-float" role="group" aria-label="Jump to borough">
			{#each BOROUGH_VIEWS as b}
				<button
					type="button"
					class:active={activeBorough === b.key}
					onclick={() => flyToBorough(b.key)}
					title="Fly to {b.key}"
				>
					{b.label}
				</button>
			{/each}
		</div>
		{#if walkLocateMsg}
			<span class="walk-msg surface-float">{walkLocateMsg}</span>
		{/if}
	</div>

	<!-- Bottom-left contextual sub-controls & legend (main 3-lens switcher lives consistently in TopBar) -->
	<div class="map-controls-bar">
		{#if activeLens === 'storefronts'}
			<div class="mode-toggle surface-float" role="group" aria-label="Map coloring">
				<button
					type="button"
					class:active={colorMode === 'trend'}
					onclick={() => setColorMode('trend')}
				>
					1-Yr Trend
				</button>
				<button
					type="button"
					class:active={colorMode === 'vacancy'}
					onclick={() => setColorMode('vacancy')}
				>
					Vacancy
				</button>
			</div>

			<button
				type="button"
				class="pins-toggle surface-float"
				class:active={showLivePins}
				aria-pressed={showLivePins}
				onclick={toggleLivePins}
				title="Overlay post-DOF {dofYear} confirmed reopenings, active buildouts, and demolitions on the map"
			>
				<span class="pm-dot" aria-hidden="true"></span>
				<span>{liveLabels.fullRange} Activity</span>
				{#if livePulse}
					<em class="pt-cnt">{numFmt(livePulse.totals.totalBuildings)}</em>
				{/if}
			</button>
		{:else if activeLens === 'safety'}
			<div class="mode-toggle surface-float" role="group" aria-label="Safety hotspot threshold">
				<button
					type="button"
					class:active={safetyScope === 'severe'}
					onclick={() => setSafetyScope('severe')}
					title="Show fatal corners and severe 8+ injury intersections"
				>
					Fatal &amp; Severe
				</button>
				<button
					type="button"
					class:active={safetyScope === 'all'}
					onclick={() => setSafetyScope('all')}
					title="Show all 450 intersections with 4+ pedestrian/cyclist injuries"
				>
					All Hotspots
				</button>
			</div>
		{/if}

		<div class="legend surface-float" aria-label="Map color scale">
			{#if activeLens === 'dining'}
				<span class="lg-label">DINING</span>
				<span class="lg-step"><i class="lg-dot" style="background:#ca8a04"></i>Michelin ★</span>
				<span class="lg-step"><i class="lg-dot" style="background:#be123c"></i>Bib / Beard</span>
				<span class="lg-step"><i class="lg-dot" style="background:#d97706"></i>Liquor Pending</span>
				<span class="lg-step"><i class="lg-dot" style="background:#059669"></i>Just Opened</span>
				<a href="/pulse?view=dining" class="lg-radar-link">Radar →</a>
			{:else if activeLens === 'safety'}
				<span class="lg-label">SAFETY (24 MO)</span>
				<span class="lg-step"><i class="lg-line" style="background:#d97706"></i>Vision Zero</span>
				<span class="lg-step"><i class="lg-dot" style="background:#111111;border:1.5px solid #ef4444"></i>Fatal corner</span>
				<span class="lg-step"><i class="lg-dot" style="background:#dc2626"></i>{safetyScope === 'severe' ? '8+ injuries' : '4+ injuries'}</span>
				<a href="/trends#safety-corridors" class="lg-radar-link">Corridors →</a>
			{:else if colorMode === 'vacancy'}
				<span class="lg-label">VACANCY</span>
				<span class="lg-step"><i class="clear"></i>&lt;10%</span>
				<span class="lg-step"><i style="background:rgba(235,107,73,0.45)"></i>10–15%</span>
				<span class="lg-step"><i style="background:rgba(224,72,38,0.62)"></i>15–20%</span>
				<span class="lg-step"><i style="background:rgba(196,40,28,0.75)"></i>20–28%</span>
				<span class="lg-step"><i style="background:rgba(140,20,32,0.88)"></i>28%+</span>
			{:else}
				<span class="lg-label">{dofYear - 1} → {dofYear}</span>
				<span class="lg-step"><i style="background:rgba(14,110,72,0.78)"></i>≤-4 pts</span>
				<span class="lg-step"><i style="background:rgba(31,138,91,0.45)"></i>Improving</span>
				<span class="lg-step"><i class="clear"></i>Steady</span>
				<span class="lg-step" title="Flat year-over-year but chronically ≥16% empty"><i class="stuck-hatch"></i>Stuck ≥16%</span>
				<span class="lg-step"><i style="background:rgba(224,72,38,0.48)"></i>Worsening</span>
				<span class="lg-step"><i style="background:rgba(155,28,36,0.78)"></i>+4+ pts</span>
			{/if}
			{#if activeLens === 'storefronts' && showLivePins}
				<span class="lg-sep" aria-hidden="true">·</span>
				<span class="lg-step"><i class="lg-dot" style="background:#0e7c4f"></i>Reopened</span>
				<span class="lg-step"><i class="lg-dot" style="background:#c4281c"></i>Closed</span>
				<span class="lg-step"><i class="lg-dot" style="background:#0d9488"></i>Buildout</span>
				<span class="lg-step"><i class="lg-dot" style="background:#d97706"></i>Demo</span>
			{/if}
		</div>
	</div>
</div>

<style>
	.map-wrap {
		position: relative;
		width: 100%;
		height: 100%;
	}

	.map-canvas {
		position: absolute;
		inset: 0;
	}

	/* Whisper-quiet outward-offset perimeter labels — never obscure the cluster interior */
	:global(.edge-callout) {
		pointer-events: none;
		padding: 2px 7px;
		background: rgba(255, 255, 255, 0.94);
		backdrop-filter: blur(6px);
		-webkit-backdrop-filter: blur(6px);
		color: #111111;
		border: 1px solid rgba(17, 17, 17, 0.18);
		border-radius: 4px;
		box-shadow: 0 2px 6px rgba(17, 17, 17, 0.10);
		font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.01em;
		white-space: nowrap;
		line-height: 1.35;
	}

	.readout {
		position: absolute;
		top: 16px;
		left: 16px;
		z-index: 4;
		padding: 12px 14px;
		pointer-events: none;
		width: min(390px, calc(100vw - 32px));
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.ro-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	.ro-title {
		min-width: 0;
	}

	.ro-borough {
		display: block;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--muted);
		margin-bottom: 2px;
	}

	.ro-title strong {
		display: block;
		font-size: 14px;
		font-weight: 600;
		letter-spacing: -0.02em;
		color: var(--ink);
		line-height: 1.25;
	}

	.ro-rate {
		flex: none;
		font-family: var(--font-mono);
		font-size: 16px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 5px;
		background: var(--quiet);
		color: var(--ink);
	}

	.ro-rate.hot {
		background: var(--red-bg);
		color: var(--red);
	}

	.ro-rate.thriving {
		background: var(--green-bg);
		color: var(--green);
	}

	.ro-meta {
		font-size: 12px;
		color: var(--muted);
		line-height: 1.4;
	}

	.ro-sep {
		margin: 0 5px;
		color: var(--line);
	}

	.ro-borders {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 4px 12px;
		padding-top: 8px;
		margin-top: 2px;
		border-top: 1px solid var(--rule);
	}

	.rb {
		display: flex;
		align-items: baseline;
		gap: 6px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rb em {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--muted);
		width: 12px;
		flex: none;
	}

	.ro-dist {
		padding-top: 7px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.dist-bar {
		display: flex;
		height: 4px;
		border-radius: 2px;
		overflow: hidden;
		gap: 1px;
		background: var(--quiet);
	}

	.dist-bar span {
		display: block;
		height: 100%;
	}

	.dist-bar .d0 {
		background: #d0d0ca;
	}

	.dist-bar .d1 {
		background: #ebb09c;
	}

	.dist-bar .d2 {
		background: #e4724e;
	}

	.dist-bar .d3 {
		background: #8f1422;
	}

	.dist-caption {
		display: flex;
		justify-content: space-between;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.dist-hot {
		color: var(--red);
		font-weight: 500;
	}

	.readout.idle {
		pointer-events: auto;
	}

	.ro-rate-col {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 3px;
		flex: none;
	}

	.ro-delta {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
	}

	.ro-delta.worse,
	.pulse-delta.worse,
	.flow-net.worse {
		color: var(--red);
	}

	.ro-delta.better,
	.pulse-delta.better,
	.flow-net.better {
		color: var(--green);
	}

	.ro-delta.flat,
	.pulse-delta.flat {
		color: var(--muted);
	}

	.ro-meta-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.pulse-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	.pulse-headline {
		display: flex;
		align-items: baseline;
		gap: 8px;
		margin-top: 2px;
	}

	.pulse-rate {
		font-family: var(--font-mono);
		font-size: 22px;
		font-weight: 600;
		letter-spacing: -0.03em;
		color: var(--ink);
		line-height: 1.05;
	}

	.pulse-delta {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
	}

	.pulse-flow {
		font-size: 11.5px;
		color: var(--ink-soft);
		padding-top: 6px;
		border-top: 1px solid var(--rule);
		line-height: 1.4;
	}

	.pulse-flow b {
		font-family: var(--font-mono);
		font-weight: 600;
		color: var(--ink);
	}

	.flow-net b {
		color: inherit;
	}

	.pulse-sub-stat {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.pulse-flow {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	.pf-counts {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		flex-wrap: wrap;
	}

	.pf-open {
		color: var(--green);
	}

	.pf-closed {
		color: var(--red);
	}

	.benchmark-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 5px 8px;
		border-radius: 5px;
		background: var(--page);
		border: 1px solid var(--rule);
		text-decoration: none;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
		transition: border-color 0.12s ease, color 0.12s ease;
	}

	.benchmark-row:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.bm-label b {
		color: var(--ink);
		font-weight: 700;
	}

	.bm-label em {
		font-style: normal;
		font-weight: 600;
	}

	.bm-label em.better {
		color: var(--green);
	}

	.bm-label em.worse {
		color: var(--red);
	}

	.bm-go {
		flex: none;
		color: var(--ink);
		font-weight: 600;
	}

	.pulse-sub-meta {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
	}

	.pulse-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-top: 6px;
		border-top: 1px solid var(--rule);
		font-size: 11px;
	}

	.starter-row {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 5px;
		padding-top: 6px;
		border-top: 1px solid var(--rule);
	}

	.starter-chip {
		display: flex;
		flex-direction: column;
		gap: 1px;
		padding: 5px 7px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		min-width: 0;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.starter-chip:hover,
	.starter-chip.previewing {
		border-color: var(--ink);
		background: var(--panel);
	}

	.starter-chip .sc-tag {
		font-family: var(--font-mono);
		font-size: 8.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		white-space: nowrap;
	}

	.starter-chip .sc-stat {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--muted);
		line-height: 1.2;
	}

	.starter-chip.tone-hot .sc-tag,
	.starter-chip.tone-hot .sc-stat,
	.starter-chip.tone-worse .sc-tag,
	.starter-chip.tone-worse .sc-stat {
		color: var(--red);
	}

	.starter-chip.tone-better .sc-tag,
	.starter-chip.tone-better .sc-stat {
		color: var(--green);
	}

	.starter-chip strong {
		font-size: 11px;
		font-weight: 600;
		line-height: 1.25;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.trend-counts {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		white-space: nowrap;
	}

	.tc-btn {
		border: 1px solid transparent;
		background: transparent;
		padding: 1px 4px;
		margin: 0 -2px;
		border-radius: 4px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.1s ease, border-color 0.1s ease;
	}

	.tc-btn:hover {
		background: var(--quiet);
	}

	.tc-better {
		color: var(--green);
	}

	.tc-better.active {
		background: var(--green-bg);
		border-color: rgba(14, 110, 72, 0.35);
	}

	.tc-worse {
		color: var(--red);
	}

	.tc-worse.active {
		background: var(--red-bg);
		border-color: rgba(180, 35, 24, 0.35);
	}

	.tc-stuck {
		color: #8c1420;
	}

	.tc-stuck.active {
		background: #f8ecea;
		border-color: rgba(140, 20, 32, 0.4);
	}

	.boro-bar {
		position: absolute;
		top: 16px;
		right: 16px;
		z-index: 3;
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		justify-content: flex-end;
	}

	.boro-toggle button {
		padding: 4px 8px;
	}

	@media (max-width: 840px) {
		.readout {
			width: min(340px, calc(100vw - 32px));
		}
	}

	@media (max-width: 720px) {
		.boro-toggle {
			display: none;
		}
		.boro-bar {
			top: auto;
			bottom: 72px;
			right: 12px;
			z-index: 5;
		}
	}

	.pulse-hint {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.pulse-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		white-space: nowrap;
	}

	.pulse-link:hover {
		color: var(--accent);
	}

	.map-controls-bar {
		position: absolute;
		bottom: 16px;
		left: 16px;
		max-width: calc(100% - 72px);
		z-index: 3;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.mode-toggle {
		display: inline-flex;
		padding: 3px;
		gap: 2px;
	}

	.mode-toggle button {
		border: 0;
		background: transparent;
		padding: 4px 10px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--muted);
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}

	.mode-toggle button:hover {
		color: var(--ink);
	}

	.mode-toggle button.active {
		background: var(--ink);
		color: #ffffff;
	}

	.legend {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		padding: 7px 12px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.lg-label {
		white-space: nowrap;
		letter-spacing: 0.08em;
		font-weight: 600;
		color: var(--ink);
		padding-right: 4px;
		border-right: 1px solid var(--rule);
	}

	.lg-step {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}

	.lg-step i {
		width: 9px;
		height: 9px;
		border-radius: 2px;
		display: inline-block;
	}

	.lg-step i.clear {
		background: #ffffff;
		border: 1px solid #c8c8c2;
	}

	.lg-step i.stuck-hatch {
		background: repeating-linear-gradient(
			-45deg,
			rgba(140, 20, 32, 0.55) 0px,
			rgba(140, 20, 32, 0.55) 1.5px,
			rgba(140, 20, 32, 0.08) 1.5px,
			rgba(140, 20, 32, 0.08) 4px
		);
		border: 1px solid rgba(140, 20, 32, 0.35);
	}

	.ro-delta.stuck {
		color: #8c1420;
	}

	.pins-toggle {
		border: 1px solid var(--rule);
		background: rgba(255, 255, 255, 0.96);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 6px 10px;
		border-radius: 7px;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		transition: all 0.14s ease;
	}

	.pins-toggle:hover {
		border-color: var(--ink);
	}

	.pins-toggle.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.pt-cnt {
		font-style: normal;
		font-size: 10px;
		opacity: 0.68;
	}

	.pm-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #0e7c4f;
		flex: none;
	}

	.pins-toggle.active .pm-dot {
		background: #4ade80;
	}

	.lg-sep {
		color: var(--muted-light);
		margin: 0 2px;
	}

	.lg-step i.lg-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		border: 1px solid rgba(255, 255, 255, 0.9);
		box-shadow: 0 0 0 1px rgba(17, 17, 17, 0.14);
	}

	.lg-total {
		padding-left: 6px;
		border-left: 1px solid var(--rule);
		color: var(--ink);
		font-weight: 600;
	}

	.ro-pulse-strip {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border-radius: 5px;
		background: #f0faf5;
		border: 1px solid rgba(14, 124, 79, 0.22);
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: #0e6e48;
	}

	.rp-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #0e7c4f;
		flex: none;
	}

	.rp-text b {
		font-weight: 700;
	}

	.rp-text b.rp-closed {
		color: #b42318;
	}

	.pin-readout {
		border-left: 3px solid #0e7c4f;
	}

	.pin-kicker.kind-reopened {
		color: #0e7c4f;
	}

	.pin-kicker.kind-closed {
		color: #b42318;
	}

	.pin-kicker.kind-redev {
		color: #475569;
	}

	.pin-kicker.kind-opening,
	.pin-kicker.kind-buildout {
		color: #0d9488;
	}

	.ro-pin-cta {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #0e7c4f;
	}

	.walk-block-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 7px;
		border: 1px solid rgba(17, 17, 17, 0.14);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		cursor: pointer;
		transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
	}

	.walk-block-btn:hover:not(:disabled) {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.walk-block-btn:disabled {
		opacity: 0.7;
		cursor: wait;
	}

	.wb-ico {
		font-size: 12px;
		line-height: 1;
	}

	.wb-ico.spinning {
		display: inline-block;
		animation: wb-spin 1.2s linear infinite;
	}

	@keyframes wb-spin {
		to {
			transform: rotate(360deg);
		}
	}

	.walk-msg {
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 4px 8px;
		border-radius: 6px;
		color: #b42318;
		border: 1px solid rgba(180, 35, 24, 0.22);
	}

	.dining-toggle .dining-star {
		color: #ca8a04;
		font-size: 11px;
		line-height: 1;
	}

	.dining-toggle.active .dining-star {
		color: #fde047;
	}

	.dining-readout.kind-michelin_star {
		border-left-color: #ca8a04;
	}

	.dining-readout.kind-bib_or_beard {
		border-left-color: #be123c;
	}

	.dining-readout.kind-liquor_pending {
		border-left-color: #d97706;
	}

	.dining-readout.kind-just_opened {
		border-left-color: #059669;
	}

	.pin-kicker.dining-kind-michelin_star {
		color: #a16207;
	}

	.pin-kicker.dining-kind-bib_or_beard {
		color: #be123c;
	}

	.pin-kicker.dining-kind-liquor_pending {
		color: #b45309;
	}

	.pin-kicker.dining-kind-just_opened {
		color: #059669;
	}

	.ro-prev-tenant {
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.ro-prev-tenant b {
		color: var(--ink);
		font-weight: 600;
	}

	.ro-pin-cta.dining-cta {
		color: #854d0e;
	}

	.lg-radar-link {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		color: var(--ink);
		text-decoration: none;
		padding-left: 4px;
	}

	.lg-radar-link:hover {
		color: var(--accent);
	}

	.lens-dining-num {
		color: #a16207;
	}

	.lens-safety-num {
		color: #be123c;
	}

	.safety-readout {
		border-left-color: #be123c;
	}

	.safety-readout.kind-fatal {
		border-left-color: #111111;
	}

	.safety-kicker {
		color: #be123c;
	}

	.ro-pin-cta.safety-cta {
		color: #be123c;
	}

	.lg-line {
		display: inline-block;
		width: 12px;
		height: 3px;
		border-radius: 2px;
		vertical-align: middle;
	}
</style>
