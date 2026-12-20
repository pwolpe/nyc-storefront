<script lang="ts">
	import { onDestroy } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type {
		BuildingDossier,
		BuildingLivePlace,
		LiveReconciliation,
		StreetViewAuditResult
	} from '$lib/types';
	import { isRealGroundFloorPlace } from '$lib/stackingPlan';
	import { streetViewUrl } from '$lib/format';
	import { BASEMAP_STYLE } from '$lib/mapStyle';

	interface Props {
		dossier: BuildingDossier;
		liveReconciliation?: LiveReconciliation | null;
		livePlaces?: BuildingLivePlace[];
		visionAudit?: StreetViewAuditResult | null;
	}

	let {
		dossier,
		liveReconciliation = null,
		livePlaces = [],
		visionAudit = null
	}: Props = $props();

	type ViewMode = 'street' | 'live' | 'parcel' | 'aerial';

	let mode = $state<ViewMode>('street');
	let imgFailed = $state(false);
	let placeImgFailed = $state(false);
	let mapContainer = $state<HTMLDivElement | null>(null);
	let mapInstance: import('maplibre-gl').Map | null = null;
	let loadedMapMode = $state<'parcel' | 'aerial' | null>(null);

	// Reset cleanly when switching buildings
	$effect(() => {
		const avail = dossier.streetViewAvailable;
		const _bbl = dossier.bbl;
		void _bbl;
		imgFailed = false;
		placeImgFailed = false;
		mode = avail ? 'street' : 'parcel';
	});

	const primaryLivePlace = $derived.by(() => {
		const retail = livePlaces.filter(isRealGroundFloorPlace);
		if (liveReconciliation?.businessName) {
			const target = liveReconciliation.businessName.toLowerCase();
			const exact = retail.find((p) => p.name.toLowerCase() === target);
			if (exact) return exact;
		}
		return retail.find((p) => Boolean(p.photoName)) ?? retail[0] ?? null;
	});

	const placePhotoSrc = $derived(
		primaryLivePlace?.photoName && !placeImgFailed
			? `/api/place-photo?name=${encodeURIComponent(primaryLivePlace.photoName)}`
			: null
	);

	const livePhotoCaption = $derived.by(() => {
		if (!primaryLivePlace) return 'LIVE STOREFRONT PHOTO';
		const bits = ['GOOGLE PLACES', primaryLivePlace.name.toUpperCase()];
		if (primaryLivePlace.rating) {
			bits.push(
				`${primaryLivePlace.rating.toFixed(1)}★${primaryLivePlace.reviewCount ? ` (${primaryLivePlace.reviewCount})` : ''}`
			);
		}
		if (primaryLivePlace.openNow === true) bits.push('OPEN NOW');
		else if (primaryLivePlace.openNow === false) bits.push('CLOSED NOW');
		return bits.join(' · ');
	});

	const shortCaptureDate = $derived.by(() => {
		const raw = dossier.streetViewDate;
		if (!raw) return null;
		const [yr, mo] = raw.split('-');
		const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		const mIdx = parseInt(mo || '', 10) - 1;
		return mIdx >= 0 && mIdx < 12 ? `${months[mIdx]} ${yr}` : yr;
	});

	const timelineDelta = $derived.by(() => {
		if (!liveReconciliation) return null;
		const photoPrefix = shortCaptureDate ? `Since ${shortCaptureDate} photo` : 'Since Street View';
		if (liveReconciliation.status === 'reopened') {
			const ratingBit = liveReconciliation.rating
				? ` · ${liveReconciliation.rating.toFixed(1)}★${liveReconciliation.reviewCount ? ` (${liveReconciliation.reviewCount})` : ''}`
				: '';
			const openBit =
				primaryLivePlace?.openNow === true
					? ' · Open now'
					: primaryLivePlace?.openNow === false
						? ' · Closed now'
						: '';
			return {
				tone: 'reopened' as const,
				kicker: `${photoPrefix} → Reopened`,
				detail: `${liveReconciliation.businessName}${ratingBit}${openBit}`
			};
		}
		if (liveReconciliation.status === 'demolished') {
			return {
				tone: 'redev' as const,
				kicker: `${photoPrefix} → Demolished`,
				detail: 'Cleared / new construction underway'
			};
		}
		if (liveReconciliation.status === 'redevelopment') {
			return {
				tone: 'redev' as const,
				kicker: `${photoPrefix} → Redevelopment`,
				detail: 'Slated for redevelopment / new building'
			};
		}
		if (liveReconciliation.status === 'closed') {
			return {
				tone: 'closed' as const,
				kicker: `${photoPrefix} → Closed`,
				detail: `${liveReconciliation.businessName || 'Storefront'} marked permanently closed`
			};
		}
		return null;
	});

	// Exception-first Street View visual audit strip (powered by Gemini Decision 2):
	// Only renders when no post-photo live reconciliation already occupies the strip AND
	// Decision 2 spots a concrete signal (discrepancy vs. DOF, For Lease sign, shuttered windows, or construction).
	const visionStrip = $derived.by(() => {
		if (timelineDelta || !visionAudit || visionAudit.bbl !== dossier.bbl) return null;
		const photoTag = shortCaptureDate ? `Street View (${shortCaptureDate})` : 'Street View Check';
		if (visionAudit.discrepancy?.flagged) {
			return {
				tone: 'warn' as const,
				kicker: `${photoTag} · Visual discrepancy`,
				detail: visionAudit.discrepancy.headline,
				confidence: visionAudit.confidence
			};
		}
		const notable = visionAudit.signals.filter((s) => s !== 'Active storefront signage');
		if (notable.length > 0) {
			return {
				tone: visionAudit.visualStatus === 'construction' ? ('redev' as const) : ('warn' as const),
				kicker: `${photoTag} · Visual audit`,
				detail: notable.join(' · '),
				confidence: visionAudit.confidence
			};
		}
		return null;
	});

	const showAuditStrip = $derived(Boolean(timelineDelta || visionStrip));

	const svImageSrc = $derived.by(() => {
		const params = new URLSearchParams();
		if (dossier.address && !dossier.address.startsWith('BBL ')) {
			params.set('address', `${dossier.address}, ${dossier.borough}, NY`);
		}
		if (dossier.lat !== null && dossier.lng !== null) {
			params.set('lat', String(dossier.lat));
			params.set('lng', String(dossier.lng));
		}
		return `/api/streetview?${params.toString()}`;
	});

	const svDateLabel = $derived.by(() => {
		if (!dossier.streetViewDate) return 'STREET VIEW';
		const [yr, mo] = dossier.streetViewDate.split('-');
		const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
		const mIdx = parseInt(mo || '', 10) - 1;
		return mIdx >= 0 && mIdx < 12 ? `STREET VIEW · ${months[mIdx]} ${yr}` : `STREET VIEW · ${yr}`;
	});

	const parcelColor = $derived.by(() => {
		const latest = dossier.dofHistory[0];
		if (latest && latest.vacant > 0 && latest.occupied === 0) return '#d9381e';
		if (latest && latest.vacant > 0) return '#ff4200';
		if (latest && latest.occupied > 0) return '#15803d';
		return '#3f3f3c';
	});

	async function renderMap(targetMode: 'parcel' | 'aerial') {
		if (!mapContainer || dossier.lat === null || dossier.lng === null) return;
		const maplibregl = (await import('maplibre-gl')).default;

		if (mapInstance) {
			mapInstance.remove();
			mapInstance = null;
		}

		const style: string | import('maplibre-gl').StyleSpecification =
			targetMode === 'parcel'
				? BASEMAP_STYLE
				: {
						version: 8,
						sources: {
							basemap: {
								type: 'raster',
								tiles: [
									'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
								],
								tileSize: 256,
								maxzoom: 19
							}
						},
						layers: [
							{
								id: 'basemap-layer',
								type: 'raster',
								source: 'basemap'
							}
						]
					};

		const map = new maplibregl.Map({
			container: mapContainer,
			style,
			center: [dossier.lng, dossier.lat],
			zoom: 17.2,
			attributionControl: false
		});

		map.on('load', () => {
			if (dossier.parcelGeometry) {
				// Auto-frame the entire surveyed parcel polygon cleanly with breathing room
				const rings =
					dossier.parcelGeometry.type === 'Polygon'
						? dossier.parcelGeometry.coordinates
						: dossier.parcelGeometry.coordinates.flat();
				let minLng = Infinity;
				let maxLng = -Infinity;
				let minLat = Infinity;
				let maxLat = -Infinity;
				for (const ring of rings) {
					for (const [x, y] of ring) {
						if (x < minLng) minLng = x;
						if (x > maxLng) maxLng = x;
						if (y < minLat) minLat = y;
						if (y > maxLat) maxLat = y;
					}
				}
				if (Number.isFinite(minLng) && Number.isFinite(maxLng)) {
					map.fitBounds(
						[
							[minLng, minLat],
							[maxLng, maxLat]
						],
						{ padding: 56, maxZoom: 17.6, duration: 0 }
					);
				}

				map.addSource('parcel', {
					type: 'geojson',
					data: {
						type: 'Feature',
						properties: {},
						geometry: dossier.parcelGeometry
					}
				});
				map.addLayer({
					id: 'parcel-fill',
					type: 'fill',
					source: 'parcel',
					paint: {
						'fill-color': targetMode === 'aerial' ? '#ff4200' : parcelColor,
						'fill-opacity': targetMode === 'aerial' ? 0.24 : 0.32
					}
				});
				map.addLayer({
					id: 'parcel-outline',
					type: 'line',
					source: 'parcel',
					paint: {
						'line-color': targetMode === 'aerial' ? '#ff4200' : parcelColor,
						'line-width': 2.5
					}
				});
			} else if (dossier.lat !== null && dossier.lng !== null) {
				new maplibregl.Marker({ color: parcelColor }).setLngLat([dossier.lng, dossier.lat]).addTo(map);
			}
		});

		mapInstance = map;
		loadedMapMode = targetMode;
	}

	$effect(() => {
		const m = mode;
		const bbl = dossier.bbl;
		void bbl;
		if ((m === 'parcel' || m === 'aerial') && mapContainer) {
			renderMap(m);
		} else if ((m === 'street' || m === 'live') && mapInstance) {
			mapInstance.remove();
			mapInstance = null;
			loadedMapMode = null;
		}
	});

	onDestroy(() => {
		if (mapInstance) {
			mapInstance.remove();
			mapInstance = null;
		}
	});
</script>

<div class="hero-visual surface" class:has-audit={showAuditStrip}>
	<!-- Visual Viewport (100% unobstructed storefront photo / map) -->
	<div class="hv-frame">
		<!-- Sleek Mode Switcher -->
		<div class="hv-controls">
			<div class="hv-tabs" role="tablist" aria-label="Building visual mode">
				{#if dossier.streetViewAvailable && !imgFailed}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'street'}
						class="hv-tab"
						class:active={mode === 'street'}
						onclick={() => (mode = 'street')}
					>
						Street View
					</button>
				{/if}
				{#if placePhotoSrc}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'live'}
						class="hv-tab live-tab"
						class:active={mode === 'live'}
						onclick={() => (mode = 'live')}
						title="Recent business photo from Google Places ({primaryLivePlace?.name})"
					>
						<span class="live-tab-dot" aria-hidden="true"></span>
						Live Photo
					</button>
				{/if}
				{#if dossier.lat !== null && dossier.lng !== null}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'parcel'}
						class="hv-tab"
						class:active={mode === 'parcel'}
						onclick={() => (mode = 'parcel')}
					>
						Parcel Map
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'aerial'}
						class="hv-tab"
						class:active={mode === 'aerial'}
						onclick={() => (mode = 'aerial')}
					>
						NYC Aerial
					</button>
				{/if}
			</div>

			{#if mode === 'live' && primaryLivePlace?.mapsUrl}
				<a
					href={primaryLivePlace.mapsUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open {primaryLivePlace.name} on Google Maps"
				>
					Maps ↗
				</a>
			{:else if dossier.lat !== null && dossier.lng !== null}
				<a
					href={streetViewUrl(dossier.lat, dossier.lng)}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open interactive 360° Google Street View"
				>
					360° ↗
				</a>
			{/if}
		</div>

		{#if mode === 'live' && placePhotoSrc}
			<img
				src={placePhotoSrc}
				alt="Live storefront photo of {primaryLivePlace?.name || dossier.address}"
				class="sv-img"
				onerror={() => {
					placeImgFailed = true;
					mode = dossier.streetViewAvailable && !imgFailed ? 'street' : 'parcel';
				}}
			/>
			<div class="hv-caption">{livePhotoCaption}</div>
		{:else if mode === 'street' && dossier.streetViewAvailable && !imgFailed}
			<img
				src={svImageSrc}
				alt="Street View facade of {dossier.address}"
				class="sv-img"
				onerror={() => {
					imgFailed = true;
					mode = 'parcel';
				}}
			/>
			<div class="hv-caption">{svDateLabel}</div>
		{:else if dossier.lat !== null && dossier.lng !== null}
			<div class="map-canvas" bind:this={mapContainer}></div>
			<div class="hv-caption">
				{loadedMapMode === 'aerial' ? 'SATELLITE AERIAL · PARCEL FOOTPRINT' : 'MAPPLUTO SURVEYED PARCEL'}
			</div>
		{:else}
			<div class="hv-empty">Location coordinates unavailable for this BBL</div>
		{/if}
	</div>

	<!-- Verified Post-Photo Status Strip (live reconciliation takes priority; else exception-only Decision 2 Street View audit) -->
	{#if timelineDelta}
		<div class="va-delta tone-{timelineDelta.tone}">
			<div class="va-delta-main">
				<span class="va-delta-kicker">{timelineDelta.kicker}</span>
				<span class="va-delta-detail">{timelineDelta.detail}</span>
			</div>
			{#if placePhotoSrc && mode !== 'live'}
				<button type="button" class="va-delta-btn" onclick={() => (mode = 'live')}>
					Live photo →
				</button>
			{:else if mode === 'live' && dossier.streetViewAvailable && !imgFailed}
				<button type="button" class="va-delta-btn" onclick={() => (mode = 'street')}>
					{shortCaptureDate || 'Old'} Street View →
				</button>
			{/if}
		</div>
	{:else if visionStrip}
		<div class="va-delta tone-{visionStrip.tone}" title="Automated multimodal check via Gemini Decision 2">
			<div class="va-delta-main">
				<span class="va-delta-kicker">{visionStrip.kicker}</span>
				<span class="va-delta-detail">{visionStrip.detail}</span>
			</div>
			{#if visionStrip.confidence && visionStrip.confidence >= 70}
				<span class="va-conf">{visionStrip.confidence}%</span>
			{/if}
		</div>
	{/if}
</div>

<style>
	.hero-visual {
		position: relative;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		background: var(--panel);
	}

	.hv-frame {
		position: relative;
		width: 100%;
		height: 316px;
		background: #eaeae5;
		flex: none;
	}

	.hero-visual.has-audit .hv-frame {
		height: 280px;
	}

	@media (max-width: 640px) {
		.hv-frame {
			height: 220px;
		}
		.hero-visual.has-audit .hv-frame {
			height: 210px;
		}
	}

	.hv-controls {
		position: absolute;
		top: 10px;
		left: 10px;
		right: 10px;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		pointer-events: none;
	}

	.hv-tabs {
		pointer-events: auto;
		display: inline-flex;
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
		padding: 2px;
		border-radius: 6px;
		background: rgba(255, 255, 255, 0.92);
		backdrop-filter: blur(8px);
		border: 1px solid rgba(17, 17, 17, 0.1);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
	}

	.hv-tab {
		flex: none;
		white-space: nowrap;
		border: 0;
		background: transparent;
		padding: 4px 10px;
		border-radius: 4px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: var(--ink-soft);
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}

	@media (max-width: 640px) {
		.hv-tab {
			padding: 4px 7px;
		}
	}

	.hv-tab:hover {
		color: var(--ink);
	}

	.hv-tab.active {
		background: var(--ink);
		color: #ffffff;
	}

	.hv-tab.live-tab {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.live-tab-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #0e7c4f;
		flex: none;
	}

	.hv-tab.live-tab.active .live-tab-dot {
		background: #4ade80;
	}

	.va-delta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 14px;
		border-top: 1px solid var(--border);
		font-size: 11.5px;
		line-height: 1.35;
	}

	.va-delta.tone-reopened {
		background: #f0faf5;
		border-left: 3px solid #0e7c4f;
	}

	.va-delta.tone-redev {
		background: #f4f6f9;
		border-left: 3px solid #475569;
	}

	.va-delta.tone-closed {
		background: #fff5f3;
		border-left: 3px solid #c4281c;
	}

	.va-delta-main {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px;
		min-width: 0;
	}

	.va-delta-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		white-space: nowrap;
	}

	.va-delta.tone-reopened .va-delta-kicker {
		color: #0e7c4f;
	}

	.va-delta.tone-redev .va-delta-kicker {
		color: #334155;
	}

	.va-delta.tone-closed .va-delta-kicker {
		color: #c4281c;
	}

	.va-delta-detail {
		color: var(--ink);
		font-weight: 500;
	}

	.va-delta-btn {
		flex: none;
		border: 1px solid rgba(14, 124, 79, 0.28);
		background: #ffffff;
		color: #0e7c4f;
		border-radius: 4px;
		padding: 2px 7px;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
		transition: background 120ms ease, border-color 120ms ease;
	}

	.va-delta-btn:hover {
		background: #e6f6ee;
		border-color: #0e7c4f;
	}

	.va-delta.tone-warn {
		background: #fffbeb;
		border-top-color: rgba(217, 119, 6, 0.24);
	}

	.va-delta.tone-warn .va-delta-kicker {
		color: #b45309;
	}

	.va-conf {
		flex: none;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--ink-muted);
		background: rgba(255, 255, 255, 0.78);
		border: 1px solid rgba(17, 17, 17, 0.1);
		padding: 2px 6px;
		border-radius: 4px;
	}

	.hv-ext {
		pointer-events: auto;
		flex: none;
		white-space: nowrap;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		text-decoration: none;
		padding: 5px 9px;
		border-radius: 6px;
		background: rgba(17, 17, 17, 0.76);
		backdrop-filter: blur(8px);
		color: #ffffff;
		border: 1px solid rgba(255, 255, 255, 0.16);
		transition: background 0.12s ease;
	}

	.hv-ext:hover {
		background: var(--ink);
	}

	.sv-img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.map-canvas {
		width: 100%;
		height: 100%;
	}

	.hv-caption {
		position: absolute;
		bottom: 10px;
		left: 10px;
		z-index: 8;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		letter-spacing: 0.07em;
		padding: 3px 8px;
		border-radius: 4px;
		background: rgba(17, 17, 17, 0.74);
		backdrop-filter: blur(6px);
		color: #f4f4f2;
		pointer-events: none;
	}

	.hv-empty {
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: var(--muted);
	}
</style>
