<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import { BASEMAP_STYLE } from '$lib/mapStyle';

	export interface PortfolioMapPoint {
		bbl: string;
		address: string;
		borough: string;
		lat: number;
		lng: number;
		href: string;
		status: 'vacant' | 'active' | 'residential';
		statusLabel: string;
		metaLine?: string | null;
		isCurrent?: boolean;
	}

	let {
		points,
		entityName
	}: {
		points: PortfolioMapPoint[];
		entityName: string;
	} = $props();

	let container = $state<HTMLDivElement | null>(null);
	let mapError = $state(false);
	let mapInstance: import('maplibre-gl').Map | null = null;
	let popupInstance: import('maplibre-gl').Popup | null = null;
	let mounted = false;

	function buildGeoJson(pts: PortfolioMapPoint[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
		return {
			type: 'FeatureCollection',
			features: pts.map((p) => ({
				type: 'Feature',
				geometry: {
					type: 'Point',
					coordinates: [p.lng, p.lat]
				},
				properties: {
					bbl: p.bbl,
					address: p.address,
					borough: p.borough,
					href: p.href,
					status: p.status,
					statusLabel: p.statusLabel,
					metaLine: p.metaLine || '',
					isCurrent: p.isCurrent ? 1 : 0
				}
			}))
		};
	}

	function escapeHtml(s: string): string {
		return (s || '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	function buildPopupHtml(props: Record<string, unknown>): string {
		const address = escapeHtml(String(props.address || ''));
		const borough = escapeHtml(String(props.borough || ''));
		const statusLabel = escapeHtml(String(props.statusLabel || ''));
		const metaLine = escapeHtml(String(props.metaLine || ''));
		const href = escapeHtml(String(props.href || '#'));
		const status = String(props.status || 'residential');
		const dotColor =
			status === 'vacant' ? '#d92d20' : status === 'active' ? '#16794b' : '#475467';
		return `
			<div class="lpm-pop">
				<div class="lpm-pop-title">${address}</div>
				<div class="lpm-pop-sub">${borough}${metaLine ? ` · ${metaLine}` : ''}</div>
				<div class="lpm-pop-status">
					<span class="lpm-pop-dot" style="background:${dotColor}"></span>
					<span>${statusLabel}</span>
				</div>
				<a class="lpm-pop-link" href="${href}">Inspect building →</a>
			</div>
		`;
	}

	async function initMap() {
		if (!container || points.length === 0) return;
		try {
			const maplibregl = (await import('maplibre-gl')).default;
			if (!mounted || !container) return;

			if (mapInstance) {
				mapInstance.remove();
				mapInstance = null;
			}

			const lats = points.map((p) => p.lat);
			const lngs = points.map((p) => p.lng);
			const centerLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
			const centerLat = (Math.min(...lats) + Math.max(...lats)) / 2;

			const map = new maplibregl.Map({
				container,
				style: BASEMAP_STYLE,
				center: [centerLng, centerLat],
				zoom: 12.5,
				attributionControl: false,
				cooperativeGestures: false
			});
			mapInstance = map;

			map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
			map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

			map.on('error', () => {
				// Ignore transient tile errors; only mark fatal if canvas failed
			});

			map.on('load', () => {
				if (!mounted || mapInstance !== map) return;
				const fc = buildGeoJson(points);
				map.addSource('portfolio-pts', {
					type: 'geojson',
					data: fc
				});

				map.addLayer({
					id: 'portfolio-pts-ring',
					type: 'circle',
					source: 'portfolio-pts',
					filter: ['==', ['get', 'isCurrent'], 1],
					paint: {
						'circle-radius': 11,
						'circle-color': 'rgba(17, 17, 17, 0.1)',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#111111'
					}
				});

				map.addLayer({
					id: 'portfolio-pts-circle',
					type: 'circle',
					source: 'portfolio-pts',
					paint: {
						'circle-radius': ['case', ['==', ['get', 'isCurrent'], 1], 7, 6],
						'circle-color': [
							'match',
							['get', 'status'],
							'vacant',
							'#d92d20',
							'active',
							'#16794b',
							'#475467'
						],
						'circle-stroke-width': 2,
						'circle-stroke-color': '#ffffff',
						'circle-opacity': 0.94
					}
				});

				const bounds = new maplibregl.LngLatBounds();
				for (const p of points) bounds.extend([p.lng, p.lat]);
				if (!bounds.isEmpty()) {
					map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 0 });
				}

				map.on('mouseenter', 'portfolio-pts-circle', () => {
					map.getCanvas().style.cursor = 'pointer';
				});
				map.on('mouseleave', 'portfolio-pts-circle', () => {
					map.getCanvas().style.cursor = '';
				});
				map.on('click', 'portfolio-pts-circle', (e) => {
					const feat = e.features?.[0];
					if (!feat || feat.geometry.type !== 'Point') return;
					const coords = feat.geometry.coordinates.slice() as [number, number];
					popupInstance?.remove();
					popupInstance = new maplibregl.Popup({ offset: 10, maxWidth: '240px' })
						.setLngLat(coords)
						.setHTML(buildPopupHtml((feat.properties || {}) as Record<string, unknown>))
						.addTo(map);
				});
			});
		} catch {
			mapError = true;
		}
	}

	onMount(() => {
		mounted = true;
		void initMap();
	});

	$effect(() => {
		const pts = points;
		if (!mapInstance || !mapInstance.isStyleLoaded()) return;
		const src = mapInstance.getSource('portfolio-pts') as import('maplibre-gl').GeoJSONSource | undefined;
		if (src) {
			src.setData(buildGeoJson(pts));
		}
	});

	onDestroy(() => {
		mounted = false;
		popupInstance?.remove();
		popupInstance = null;
		mapInstance?.remove();
		mapInstance = null;
	});

	const counts = $derived.by(() => {
		let vacant = 0;
		let active = 0;
		let residential = 0;
		for (const p of points) {
			if (p.status === 'vacant') vacant++;
			else if (p.status === 'active') active++;
			else residential++;
		}
		return { vacant, active, residential };
	});
</script>

<div class="lpm-wrap" aria-label="Interactive map of {entityName} NYC portfolio">
	<div class="lpm-head">
		<span class="lpm-kicker">Portfolio Map ({points.length} mapped {points.length === 1 ? 'property' : 'properties'})</span>
		<div class="lpm-legend">
			{#if counts.vacant > 0}
				<span class="lpm-leg-item"><i class="lpm-dot vacant"></i> Empty / closed ({counts.vacant})</span>
			{/if}
			{#if counts.active > 0}
				<span class="lpm-leg-item"><i class="lpm-dot active"></i> Active retail ({counts.active})</span>
			{/if}
			{#if counts.residential > 0}
				<span class="lpm-leg-item"><i class="lpm-dot res"></i> Residential / non-DOF ({counts.residential})</span>
			{/if}
		</div>
	</div>

	{#if mapError}
		<div class="lpm-fallback">Interactive map unavailable in this browser context.</div>
	{:else}
		<div class="lpm-canvas" bind:this={container}></div>
	{/if}
</div>

<style>
	.lpm-wrap {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lpm-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.lpm-kicker {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--muted);
	}

	.lpm-legend {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		font-size: 11.5px;
		color: var(--muted);
	}

	.lpm-leg-item {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.lpm-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		display: inline-block;
	}

	.lpm-dot.vacant {
		background: #d92d20;
	}

	.lpm-dot.active {
		background: #16794b;
	}

	.lpm-dot.res {
		background: #475467;
	}

	.lpm-canvas {
		width: 100%;
		height: 300px;
		border-radius: 8px;
		border: 1px solid var(--rule);
		overflow: hidden;
		background: #f5f5f4;
	}

	.lpm-fallback {
		padding: 18px;
		border-radius: 8px;
		border: 1px solid var(--rule);
		font-size: 12.5px;
		color: var(--muted);
		text-align: center;
	}

	:global(.lpm-pop) {
		font-family: inherit;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 2px;
	}

	:global(.lpm-pop-title) {
		font-size: 13px;
		font-weight: 700;
		color: #111;
		line-height: 1.25;
	}

	:global(.lpm-pop-sub) {
		font-size: 11.5px;
		color: #555;
	}

	:global(.lpm-pop-status) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 11.5px;
		font-weight: 600;
		color: #222;
		margin-top: 2px;
	}

	:global(.lpm-pop-dot) {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		display: inline-block;
	}

	:global(.lpm-pop-link) {
		margin-top: 4px;
		font-size: 12px;
		font-weight: 600;
		color: #111;
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	@media (max-width: 640px) {
		.lpm-canvas {
			height: 240px;
		}
	}
</style>
