<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type {
		BuildingDossier,
		BuildingLivePlace,
		HeroPhotoSelectionResponse,
		HistoricPhotoResponse,
		ListingPhotoItem,
		LiveReconciliation,
		StreetViewAlternate,
		StreetViewAlternatesResponse,
		StreetViewAuditResult,
		TenantResolutionResult
	} from '$lib/types';
	import {
		heroPhotoClientCache,
		historicPhotoClientCache,
		streetViewAlternatesClientCache
	} from '$lib/clientCache';
	import { isRealGroundFloorPlace } from '$lib/stackingPlan';
	import {
		areTenantsEquivalent,
		cleanPlaceDisplayName,
		isPlaceVerifiedGroundFloor
	} from '$lib/tenantStatus';
	import { formatStreetViewAddress } from '$lib/streetView';
	import { streetViewUrl } from '$lib/format';
	import { cachedListingPhotoSrc, orderListingPhotosForHero } from '$lib/listingPhotoUrl';
	import { BASEMAP_STYLE } from '$lib/mapStyle';
	import { cite } from '$lib/cite';

	interface Props {
		dossier: BuildingDossier;
		aliases?: string[];
		liveReconciliation?: LiveReconciliation | null;
		livePlaces?: BuildingLivePlace[];
		tenantResolution?: TenantResolutionResult | null;
		visionAudit?: StreetViewAuditResult | null;
		focusedTenant?: string | null;
		focusAddress?: string | null;
		focusHistoricNonce?: number;
		listingPhotos?: ListingPhotoItem[];
		listingUrl?: string | null;
		listingBroker?: string | null;
		onHistoricAvailability?: (info: { available: boolean; yearLabel: string }) => void;
	}

	let {
		dossier,
		aliases = [],
		liveReconciliation = null,
		livePlaces = [],
		tenantResolution = null,
		visionAudit = null,
		focusedTenant = null,
		focusAddress = null,
		focusHistoricNonce = 0,
		listingPhotos = [],
		listingUrl = null,
		listingBroker = null,
		onHistoricAvailability
	}: Props = $props();

	type ViewMode = 'street' | 'live' | 'listing' | 'compare' | 'parcel' | 'aerial';

	let listingPhotoIdx = $state(0);
	let brokenListingPhotoUrls = $state<Record<string, boolean>>({});
	const orderedListingMedia = $derived.by(() =>
		orderListingPhotosForHero(
			(listingPhotos ?? []).filter((p) => p?.url && !brokenListingPhotoUrls[p.url])
		)
	);
	const visibleListingPhotos = $derived(orderedListingMedia.ordered);
	const activeListingPhoto = $derived(
		visibleListingPhotos[listingPhotoIdx] ?? visibleListingPhotos[0] ?? null
	);

	const hasVacantStorefront = $derived(
		(dossier.dofHistory[0]?.vacant ?? 0) > 0 ||
			liveReconciliation?.status === 'vacant' ||
			liveReconciliation?.status === 'closed'
	);

	// Option A: Default hero to crisp exterior-first broker listing photos on vacant / listed buildings
	// (when not focused on a specific open co-tenant and not an occupied business with a live storefront photo).
	const shouldDefaultToListing = $derived.by(() => {
		if (!orderedListingMedia.hasSuitableHero || visibleListingPhotos.length === 0) return false;
		if (focusedTenant) return false;
		if (liveReconciliation?.status === 'reopened' || liveReconciliation?.status === 'demolished') {
			return false;
		}
		if (!hasVacantStorefront && Boolean(primaryLivePlace?.photoName)) return false;
		return true;
	});

	$effect(() => {
		const _bbl = dossier.bbl;
		void _bbl;
		listingPhotoIdx = 0;
		brokenListingPhotoUrls = {};
	});

	$effect(() => {
		if (mode === 'listing' && visibleListingPhotos.length === 0) {
			mode = hasStreetTab ? 'street' : 'parcel';
		} else if (listingPhotoIdx >= visibleListingPhotos.length && visibleListingPhotos.length > 0) {
			listingPhotoIdx = 0;
		}
	});

	$effect(() => {
		if (shouldDefaultToListing && !userPickedMode && mode !== 'listing') {
			mode = 'listing';
			heroHoldActive = false;
		}
	});

	function stepListingPhoto(delta: number) {
		if (visibleListingPhotos.length <= 1) return;
		listingPhotoIdx = (listingPhotoIdx + delta + visibleListingPhotos.length) % visibleListingPhotos.length;
	}

	let mode = $state<ViewMode>(
		untrack(() =>
			orderListingPhotosForHero(listingPhotos ?? []).hasSuitableHero &&
			!focusedTenant &&
			liveReconciliation?.status !== 'reopened' &&
			liveReconciliation?.status !== 'demolished' &&
			((dossier.dofHistory[0]?.vacant ?? 0) > 0 ||
				liveReconciliation?.status === 'vacant' ||
				liveReconciliation?.status === 'closed' ||
				livePlaces.every((p) => !p.photoName))
				? 'listing'
				: 'street'
		)
	);
	let userPickedMode = $state(false);
	let imgFailed = $state(false);
	let placeImgFailed = $state(false);
	let aiSvFailed = $state(false);
	let aiPlaceImgFailed = $state(false);
	let heroSelection = $state<HeroPhotoSelectionResponse | null>(null);
	let heroSelectionScopeKey = $state('');
	let heroHoldActive = $state(false);
	let crossfadeUnderlaySrc = $state<string | null>(null);
	let crossfadeTimer: ReturnType<typeof setTimeout> | null = null;
	let historicPhoto = $state<HistoricPhotoResponse | null>(null);
	let historicImgFailed = $state(false);
	let wipePct = $state(50);
	let wipeDragging = $state(false);
	let compareEl = $state<HTMLDivElement | null>(null);
	let mapContainer = $state<HTMLDivElement | null>(null);
	let mapInstance: import('maplibre-gl').Map | null = null;
	let loadedMapMode = $state<'parcel' | 'aerial' | null>(null);

	let altViews = $state<StreetViewAlternate[]>([]);
	let altIndex = $state(-1); // -1 = primary Street View, 0..N-1 = alternate view
	let altLoading = $state(false);
	let altLoaded = $state(false);
	let altFailedIds = $state<string[]>([]);
	let altAbort: AbortController | null = null;

	const altCacheKey = $derived(`${dossier.bbl}:${dossier.streetViewPanoId || 'none'}`);

	async function loadAlternates(autoActivate: boolean): Promise<StreetViewAlternate[]> {
		if (dossier.lat === null || dossier.lng === null) return [];
		const targetBbl = dossier.bbl;
		const key = altCacheKey;
		const cached = streetViewAlternatesClientCache.get(key);
		if (cached) {
			altViews = cached.alternates;
			altLoaded = true;
			if (autoActivate && cached.alternates.length > 0) {
				altIndex = 0;
				mode = 'street';
			}
			return cached.alternates;
		}
		if (altLoading) return altViews;

		altAbort?.abort();
		const controller = new AbortController();
		altAbort = controller;
		altLoading = true;
		try {
			const res = await fetch('/api/streetview/alternates', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				signal: controller.signal,
				body: JSON.stringify({
					bbl: dossier.bbl,
					lat: dossier.lat,
					lng: dossier.lng,
					primaryPanoId: effectiveAiSv?.panoId ?? dossier.streetViewPanoId ?? null,
					cameraLat: effectiveAiSv?.cameraLat ?? dossier.streetViewCameraLat ?? null,
					cameraLng: effectiveAiSv?.cameraLng ?? dossier.streetViewCameraLng ?? null,
					primaryHeading: effectiveAiSv?.heading ?? dossier.streetViewHeading ?? null,
					pitch: effectiveAiSv?.pitch ?? dossier.streetViewPitch ?? null,
					parcelGeometry: dossier.parcelGeometry ?? null
				})
			});
			if (!res.ok || controller.signal.aborted || dossier.bbl !== targetBbl) return [];
			const data = (await res.json()) as StreetViewAlternatesResponse;
			if (controller.signal.aborted || dossier.bbl !== targetBbl) return [];
			streetViewAlternatesClientCache.set(key, data);
			altViews = data.alternates || [];
			altLoaded = true;
			if (autoActivate && altViews.length > 0) {
				altIndex = 0;
				mode = 'street';
			}
			return altViews;
		} catch {
			return [];
		} finally {
			if (!controller.signal.aborted) altLoading = false;
		}
	}

	function selectMode(next: ViewMode) {
		userPickedMode = true;
		heroHoldActive = false;
		crossfadeUnderlaySrc = null;
		mode = next;
	}

	function preloadImageUrl(src: string | null | undefined, timeoutMs = 1200): Promise<void> {
		if (!src || typeof Image === 'undefined') return Promise.resolve();
		return new Promise((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				clearTimeout(t);
				resolve();
			};
			const t = setTimeout(done, timeoutMs);
			const img = new Image();
			img.onload = done;
			img.onerror = done;
			img.src = src;
			if (img.complete) done();
		});
	}

	function buildStreetViewSrcFromChoice(sv: HeroPhotoSelectionResponse['bestStreetView']): string | null {
		if (!sv) return null;
		if ((sv.provider === 'mapillary' || sv.provider === 'kartaview') && sv.imageUrl) {
			return sv.imageUrl;
		}
		const params = new URLSearchParams();
		if (sv.panoId) params.set('pano', sv.panoId);
		if (sv.heading != null && Number.isFinite(sv.heading)) params.set('heading', String(sv.heading));
		if (sv.pitch != null && Number.isFinite(sv.pitch)) params.set('pitch', String(sv.pitch));
		if (sv.cameraLat != null && sv.cameraLng != null) {
			params.set('lat', String(sv.cameraLat));
			params.set('lng', String(sv.cameraLng));
		}
		return `/api/streetview?${params.toString()}`;
	}

	// Reset cleanly when switching buildings; auto-probe alternates if primary Street View is unavailable
	$effect(() => {
		const avail = dossier.streetViewAvailable;
		const _bbl = dossier.bbl;
		const key = altCacheKey;
		const hasCoords = dossier.lat !== null && dossier.lng !== null;
		void _bbl;

		altAbort?.abort();
		altAbort = null;
		userPickedMode = false;
		imgFailed = false;
		placeImgFailed = false;
		aiSvFailed = false;
		aiPlaceImgFailed = false;
		heroSelection = null;
		heroSelectionScopeKey = '';
		heroHoldActive = false;
		crossfadeUnderlaySrc = null;
		heroSelectionScopeKey = '';
		historicImgFailed = false;
		wipePct = 50;
		altIndex = -1;
		altLoading = false;
		altFailedIds = [];

		const cached = streetViewAlternatesClientCache.get(key);
		if (cached) {
			altViews = cached.alternates;
			altLoaded = true;
			if (!avail && cached.alternates.length > 0) {
				altIndex = 0;
				mode = 'street';
			} else {
				mode = avail ? 'street' : 'parcel';
			}
		} else {
			altViews = [];
			altLoaded = false;
			mode = avail ? 'street' : 'parcel';
			if (!avail && hasCoords) {
				void loadAlternates(true);
			}
		}
	});

	// Probe NYC Municipal Archives 1980s Tax Photo availability (cached 30d server + 1h client)
	$effect(() => {
		const targetBbl = dossier.bbl;
		const aliasList = (aliases || []).slice(0, 4);
		const cacheKey = `${targetBbl}:${aliasList.join(',')}`;
		historicImgFailed = false;

		const cached = historicPhotoClientCache.get(cacheKey);
		if (cached) {
			historicPhoto = cached;
			onHistoricAvailability?.({
				available: Boolean(cached.available && cached.imageUrl),
				yearLabel: cached.yearLabel || '1980s'
			});
			return;
		}
		historicPhoto = null;
		onHistoricAvailability?.({ available: false, yearLabel: '1980s' });
		if (!/^[1-5]\d{9}$/.test(targetBbl)) return;

		const controller = new AbortController();
		const params = new URLSearchParams({ bbl: targetBbl });
		if (aliasList.length > 0) params.set('alias', aliasList.join(','));
		if (dossier.lat != null && dossier.lng != null) {
			params.set('lat', dossier.lat.toFixed(5));
			params.set('lng', dossier.lng.toFixed(5));
		}
		fetch(`/api/historic-photo?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((res: HistoricPhotoResponse | null) => {
				if (!controller.signal.aborted && res?.bbl === targetBbl) {
					historicPhotoClientCache.set(cacheKey, res);
					historicPhoto = res;
					onHistoricAvailability?.({
						available: Boolean(res.available && res.imageUrl),
						yearLabel: res.yearLabel || '1980s'
					});
				}
			})
			.catch(() => {});

		return () => controller.abort();
	});

	let lastHandledHistoricNonce = 0;
	$effect(() => {
		const n = focusHistoricNonce;
		if (n > 0 && n !== lastHandledHistoricNonce && historicPhoto?.available && historicPhoto.imageUrl) {
			lastHandledHistoricNonce = n;
			mode = 'compare';
			wipePct = 62;
		}
	});

	function updateWipeFromClientX(clientX: number) {
		if (!compareEl) return;
		const rect = compareEl.getBoundingClientRect();
		if (rect.width <= 0) return;
		const pctVal = ((clientX - rect.left) / rect.width) * 100;
		wipePct = Math.max(4, Math.min(96, Math.round(pctVal * 10) / 10));
	}

	function handleComparePointerDown(e: PointerEvent) {
		if (!compareEl) return;
		wipeDragging = true;
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		updateWipeFromClientX(e.clientX);
	}

	function handleComparePointerMove(e: PointerEvent) {
		if (!wipeDragging) return;
		updateWipeFromClientX(e.clientX);
	}

	function handleComparePointerUp() {
		wipeDragging = false;
	}

	const primaryLivePlace = $derived.by(() => {
		// Require verified ground-floor retail with real public foot-traffic (or matched reconciliation)
		// so 0-review upper-floor B2B showrooms / corporate headshots never hijack Live Photo.
		const retail = livePlaces.filter((p) =>
			isPlaceVerifiedGroundFloor(p, tenantResolution, isRealGroundFloorPlace)
		);
		if (focusedTenant) {
			const focusedMatch = retail.find((p) =>
				areTenantsEquivalent(p.name, focusedTenant, tenantResolution)
			);
			return focusedMatch ?? null;
		}
		if (liveReconciliation?.businessName) {
			const target = liveReconciliation.businessName.toLowerCase();
			const exact = retail.find((p) => p.name.toLowerCase() === target);
			if (exact) return exact;
		}
		return retail.find((p) => Boolean(p.photoName)) ?? retail[0] ?? null;
	});

	const activeHeroScopeKey = $derived(
		`${dossier.bbl}:${(focusAddress || '').trim().toLowerCase()}:${(focusedTenant || '').trim().toLowerCase()}:${dossier.streetViewPanoId || 'none'}`
	);

	// Reset manual tab lock & clear stale selection immediately when switching focused doorway or tenant
	let lastFocusScopeKey = '';
	$effect(() => {
		const scopeKey = activeHeroScopeKey;
		if (lastFocusScopeKey && scopeKey !== lastFocusScopeKey) {
			userPickedMode = false;
			aiSvFailed = false;
			aiPlaceImgFailed = false;
			heroSelection = null;
			heroSelectionScopeKey = '';
			heroHoldActive = false;
			crossfadeUnderlaySrc = null;
			altIndex = -1;
			mode = untrack(() =>
				shouldDefaultToListing ? 'listing' : dossier.streetViewAvailable ? 'street' : 'parcel'
			);
		}
		lastFocusScopeKey = scopeKey;
	});

	const activeHeroSelection = $derived(
		heroSelection && heroSelectionScopeKey === activeHeroScopeKey ? heroSelection : null
	);

	const effectiveLivePlaceMeta = $derived(primaryLivePlace ?? activeHeroSelection?.bestPlaceMeta ?? null);

	const effectiveAiPlacePhotoName = $derived(
		!aiPlaceImgFailed && activeHeroSelection?.bestPlacePhotoName
			? activeHeroSelection.bestPlacePhotoName
			: null
	);

	const effectivePlacePhotoName = $derived(
		effectiveAiPlacePhotoName || primaryLivePlace?.photoName || null
	);

	let lastPlacePhotoName = '';
	$effect(() => {
		const nextName = effectivePlacePhotoName || '';
		if (nextName !== lastPlacePhotoName) {
			lastPlacePhotoName = nextName;
			placeImgFailed = false;
		}
	});

	const placePhotoSrc = $derived(
		effectivePlacePhotoName && !placeImgFailed
			? `/api/place-photo?name=${encodeURIComponent(effectivePlacePhotoName)}`
			: null
	);

	// Single authoritative AI Hero Photo Selector: fires ONCE per (bbl, focusAddress, focusedTenant, primaryPanoId).
	// Best-practice UX: hold a calm architectural shimmer for up to 1.6s while hero-photo resolves (covers 100% of
	// cached hits + fast cold calls with ZERO photo swap), preloading primary Street View in memory as fallback;
	// if a slow cold call finishes after the hold, preload the winning image and crossfade smoothly with zero flash.
	const HERO_HOLD_MS = 1600;

	$effect(() => {
		const targetBbl = dossier.bbl;
		if (!/^[1-5]\d{9}$/.test(targetBbl)) {
			heroHoldActive = false;
			return;
		}
		if (dossier.lat === null && dossier.lng === null) {
			heroHoldActive = false;
			return;
		}
		// Skip the AI hero-photo lookup while defaulting to broker listing photos (runs immediately if user switches to Street View / Live Photo)
		if (mode === 'listing') {
			heroHoldActive = false;
			return;
		}

		const scopeKey = activeHeroScopeKey;
		const cleanFocusAddr = (focusAddress || '').trim();
		const cleanTenant = (focusedTenant || '').trim();

		const commitResult = (res: HeroPhotoSelectionResponse, previousVisibleSrc: string | null) => {
			const nextPlaceName = res.bestPlacePhotoName || primaryLivePlace?.photoName || null;
			const willSwitchToLive =
				!userPickedMode &&
				res.recommendedMode === 'live' &&
				Boolean(nextPlaceName) &&
				!placeImgFailed &&
				(mode === 'street' || mode === 'parcel');
			const nextSrc = willSwitchToLive && nextPlaceName
				? `/api/place-photo?name=${encodeURIComponent(nextPlaceName)}`
				: buildStreetViewSrcFromChoice(res.bestStreetView);

			if (previousVisibleSrc && nextSrc && previousVisibleSrc !== nextSrc) {
				crossfadeUnderlaySrc = previousVisibleSrc;
				if (crossfadeTimer) clearTimeout(crossfadeTimer);
				crossfadeTimer = setTimeout(() => {
					crossfadeUnderlaySrc = null;
					crossfadeTimer = null;
				}, 360);
			}

			heroSelection = res;
			heroSelectionScopeKey = scopeKey;
			aiSvFailed = false;
			aiPlaceImgFailed = false;
			heroHoldActive = false;

			if (willSwitchToLive) {
				mode = 'live';
			} else if (
				!userPickedMode &&
				res.recommendedMode === 'street' &&
				res.bestStreetView &&
				mode === 'parcel'
			) {
				mode = 'street';
			}
		};

		const cached = heroPhotoClientCache.get(scopeKey);
		if (cached) {
			untrack(() => commitResult(cached, null));
			return;
		}

		const controller = new AbortController();
		const alreadyPicked = untrack(() => userPickedMode);
		heroHoldActive = !alreadyPicked;

		// Silently preload primary Street View during the 1.6s hold so fallback reveal is instantaneous
		const initialSvSrc = untrack(() => (dossier.streetViewAvailable ? svImageSrc : null));
		if (initialSvSrc) {
			void preloadImageUrl(initialSvSrc, HERO_HOLD_MS);
		}

		const holdTimer = setTimeout(() => {
			if (!controller.signal.aborted) {
				heroHoldActive = false;
			}
		}, HERO_HOLD_MS);

		fetch('/api/ai/hero-photo', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			signal: controller.signal,
			body: JSON.stringify({
				bbl: targetBbl,
				address: dossier.address,
				borough: dossier.borough,
				zipcode: dossier.zipcode,
				lat: dossier.lat,
				lng: dossier.lng,
				parcelGeometry: dossier.parcelGeometry ?? null,
				primaryPanoId: dossier.streetViewPanoId ?? null,
				primaryHeading: dossier.streetViewHeading ?? null,
				primaryPitch: dossier.streetViewPitch ?? null,
				primaryCameraLat: dossier.streetViewCameraLat ?? null,
				primaryCameraLng: dossier.streetViewCameraLng ?? null,
				primaryDate: dossier.streetViewDate ?? null,
				focusAddress: cleanFocusAddr || null,
				focusedTenant: cleanTenant || null
			})
		})
			.then((r) => (r.ok ? (r.json() as Promise<HeroPhotoSelectionResponse>) : null))
			.then(async (res) => {
				if (controller.signal.aborted) return;
				if (!res || res.bbl !== targetBbl || !res.configured) {
					clearTimeout(holdTimer);
					heroHoldActive = false;
					return;
				}
				heroPhotoClientCache.set(scopeKey, res);

				// Preload winning photo in memory before revealing or crossfading so there is zero blank flash
				const resolvedPhoto = res.bestPlacePhotoName || primaryLivePlace?.photoName || null;
				const nextUrl =
					res.recommendedMode === 'live' && resolvedPhoto
						? `/api/place-photo?name=${encodeURIComponent(resolvedPhoto)}`
						: buildStreetViewSrcFromChoice(res.bestStreetView);
				if (nextUrl) {
					await preloadImageUrl(nextUrl, 1200);
				}
				if (controller.signal.aborted) return;

				clearTimeout(holdTimer);
				const prevVisible =
					!heroHoldActive && !userPickedMode
						? mode === 'live'
							? placePhotoSrc
							: mode === 'street'
								? svImageSrc
								: null
						: null;
				commitResult(res, prevVisible);
			})
			.catch(() => {
				clearTimeout(holdTimer);
				if (!controller.signal.aborted) heroHoldActive = false;
			});

		return () => {
			clearTimeout(holdTimer);
			controller.abort();
		};
	});

	const showHeroShimmer = $derived(
		heroHoldActive && !userPickedMode && (mode === 'street' || mode === 'live')
	);

	const livePhotoCaption = $derived.by(() => {
		if (!effectiveLivePlaceMeta) return 'LIVE STOREFRONT PHOTO';
		const bits = [
			'GOOGLE PLACES',
			(cleanPlaceDisplayName(effectiveLivePlaceMeta.name) || effectiveLivePlaceMeta.name).toUpperCase()
		];
		if (activeHeroSelection && effectivePlacePhotoName === activeHeroSelection.bestPlacePhotoName) {
			if (activeHeroSelection.bestPlacePhotoKind === 'exterior') bits.push('STOREFRONT');
			else if (activeHeroSelection.bestPlacePhotoKind === 'doorway') bits.push('ENTRANCE');
			else if (activeHeroSelection.bestPlacePhotoKind === 'interior') bits.push('INTERIOR');
			else if (activeHeroSelection.bestPlacePhotoIsExterior) bits.push('STOREFRONT');
		}
		if (effectiveLivePlaceMeta.rating) {
			bits.push(
				`${effectiveLivePlaceMeta.rating.toFixed(1)}★${effectiveLivePlaceMeta.reviewCount ? ` (${effectiveLivePlaceMeta.reviewCount})` : ''}`
			);
		}
		if (effectiveLivePlaceMeta.openNow === true) bits.push('OPEN NOW');
		else if (effectiveLivePlaceMeta.openNow === false) bits.push('CLOSED NOW');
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
		const isCommunity = liveReconciliation.source === 'user_photo';
		const isAdmin = liveReconciliation.source === 'admin';
		const verifiedDate = liveReconciliation.verifiedAt
			? liveReconciliation.verifiedAt.slice(0, 10)
			: '';
		const captureYm = (dossier.streetViewDate || '').slice(0, 7);
		const verifiedYm = verifiedDate.slice(0, 7);
		const happenedBeforePhoto = Boolean(captureYm && verifiedYm && verifiedYm < captureYm);
		const photoPrefix = isCommunity
			? `Community photo · AI-verified${verifiedDate ? ` ${verifiedDate}` : ''}`
			: isAdmin
				? `Verified update${verifiedDate ? ` · ${verifiedDate}` : ''}`
				: happenedBeforePhoto
					? `Post-DOF ${liveReconciliation.dofYear || 2025} record${verifiedYm ? ` (${verifiedYm})` : ''}`
					: shortCaptureDate
						? `Since ${shortCaptureDate} photo`
						: 'Since Street View';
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
			const noteBit = isCommunity && liveReconciliation.note ? ` · ${liveReconciliation.note}` : '';
			return {
				tone: isCommunity ? ('community' as const) : ('reopened' as const),
				kicker: isCommunity ? `${photoPrefix} · Open` : `${photoPrefix} → Reopened`,
				detail: `${liveReconciliation.businessName}${ratingBit}${openBit}${noteBit}`
			};
		}
		if (liveReconciliation.status === 'vacant') {
			return {
				tone: isCommunity ? ('community' as const) : ('closed' as const),
				kicker: isCommunity ? `${photoPrefix} · Vacant` : `${photoPrefix} → Vacant`,
				detail: liveReconciliation.note || `${liveReconciliation.businessName}`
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
			const biz = (liveReconciliation.businessName || '').trim();
			const isMarshalLockout = /^commercial eviction\b/i.test(biz);
			if (isMarshalLockout) {
				return {
					tone: 'closed' as const,
					kicker: `${photoPrefix} · Lockout`,
					detail: biz
				};
			}
			const cleanClosed = biz.replace(/\s*·\s*(Closed|License inactive)\s*$/i, '').trim();
			return {
				tone: 'closed' as const,
				kicker: `${photoPrefix} → Closed`,
				detail: `${cleanClosed || 'Storefront'} marked permanently closed`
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

	const effectiveAiSv = $derived(
		!aiSvFailed && activeHeroSelection?.bestStreetView
			? activeHeroSelection.bestStreetView
			: null
	);
	const aiUpgradedStreetView = $derived(
		Boolean(
			effectiveAiSv &&
				(effectiveAiSv.provider === 'mapillary' ||
					effectiveAiSv.provider === 'kartaview' ||
					(effectiveAiSv.panoId && effectiveAiSv.panoId !== dossier.streetViewPanoId))
		)
	);
	const usableAltViews = $derived(altViews.filter((a) => !altFailedIds.includes(a.id)));
	const primaryUsable = $derived((dossier.streetViewAvailable && !imgFailed) || Boolean(effectiveAiSv));
	const totalStreetViews = $derived((primaryUsable ? 1 : 0) + usableAltViews.length);
	const activeAlt = $derived(
		altIndex >= 0 && altIndex < usableAltViews.length ? usableAltViews[altIndex] : null
	);
	const hasStreetTab = $derived(primaryUsable || usableAltViews.length > 0);
	const hasCompareTab = $derived(
		Boolean(historicPhoto?.available && historicPhoto.imageUrl && !historicImgFailed && hasStreetTab)
	);
	const viewLooksBlocked = $derived(
		Boolean(
			!aiUpgradedStreetView &&
				visionAudit &&
				visionAudit.bbl === dossier.bbl &&
				visionAudit.visualStatus === 'unclear' &&
				!timelineDelta
		)
	);

	function formatMonthTag(raw: string | null | undefined): string | null {
		if (!raw) return null;
		const [yr, mo] = raw.split('-');
		const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
		const mIdx = parseInt(mo || '', 10) - 1;
		return mIdx >= 0 && mIdx < 12 ? `${months[mIdx]} ${yr}` : yr || null;
	}

	const svImageSrc = $derived.by(() => {
		if (activeAlt) {
			if ((activeAlt.provider === 'mapillary' || activeAlt.provider === 'kartaview') && activeAlt.imageUrl) {
				return activeAlt.imageUrl;
			}
			const params = new URLSearchParams();
			if (activeAlt.panoId) params.set('pano', activeAlt.panoId);
			if (activeAlt.heading != null && Number.isFinite(activeAlt.heading)) {
				params.set('heading', String(activeAlt.heading));
			}
			if (activeAlt.pitch != null && Number.isFinite(activeAlt.pitch)) {
				params.set('pitch', String(activeAlt.pitch));
			}
			params.set('lat', String(activeAlt.cameraLat));
			params.set('lng', String(activeAlt.cameraLng));
			return `/api/streetview?${params.toString()}`;
		}
		if (effectiveAiSv) {
			if ((effectiveAiSv.provider === 'mapillary' || effectiveAiSv.provider === 'kartaview') && effectiveAiSv.imageUrl) {
				return effectiveAiSv.imageUrl;
			}
			const params = new URLSearchParams();
			if (effectiveAiSv.panoId) params.set('pano', effectiveAiSv.panoId);
			if (effectiveAiSv.heading != null && Number.isFinite(effectiveAiSv.heading)) {
				params.set('heading', String(effectiveAiSv.heading));
			}
			if (effectiveAiSv.pitch != null && Number.isFinite(effectiveAiSv.pitch)) {
				params.set('pitch', String(effectiveAiSv.pitch));
			}
			if (effectiveAiSv.cameraLat != null && effectiveAiSv.cameraLng != null) {
				params.set('lat', String(effectiveAiSv.cameraLat));
				params.set('lng', String(effectiveAiSv.cameraLng));
			} else if (dossier.lat !== null && dossier.lng !== null) {
				params.set('lat', String(dossier.lat));
				params.set('lng', String(dossier.lng));
			}
			return `/api/streetview?${params.toString()}`;
		}
		const params = new URLSearchParams();
		if (dossier.streetViewPanoId) {
			params.set('pano', dossier.streetViewPanoId);
		}
		if (dossier.streetViewHeading != null && Number.isFinite(dossier.streetViewHeading)) {
			params.set('heading', String(dossier.streetViewHeading));
		}
		if (dossier.streetViewPitch != null && Number.isFinite(dossier.streetViewPitch)) {
			params.set('pitch', String(dossier.streetViewPitch));
		}
		if (dossier.address && !dossier.address.startsWith('BBL ')) {
			params.set('address', formatStreetViewAddress(dossier.address, dossier.borough, dossier.zipcode));
		}
		if (dossier.lat !== null && dossier.lng !== null) {
			params.set('lat', String(dossier.lat));
			params.set('lng', String(dossier.lng));
		}
		return `/api/streetview?${params.toString()}`;
	});

	const svDateLabel = $derived.by(() => {
		if (activeAlt) {
			const dateTag = formatMonthTag(activeAlt.date);
			if (activeAlt.provider === 'mapillary') {
				return dateTag ? `MAPILLARY · ${dateTag}` : 'MAPILLARY STREET PHOTO';
			}
			if (activeAlt.provider === 'kartaview') {
				return dateTag ? `KARTAVIEW · ${dateTag}` : 'KARTAVIEW STREET PHOTO';
			}
			const totalViews = (primaryUsable ? 1 : 0) + usableAltViews.length;
			const pos = (primaryUsable ? 2 : 1) + altIndex;
			const parts = [
				'STREET VIEW',
				`${activeAlt.label.toUpperCase()} (${pos}/${totalViews})`
			];
			if (dateTag) parts.push(dateTag);
			return parts.join(' · ');
		}
		if (aiUpgradedStreetView && effectiveAiSv) {
			const dateTag = formatMonthTag(effectiveAiSv.date);
			if (effectiveAiSv.provider === 'mapillary') {
				return dateTag ? `MAPILLARY · ${dateTag}` : 'MAPILLARY STREET PHOTO';
			}
			if (effectiveAiSv.provider === 'kartaview') {
				return dateTag ? `KARTAVIEW · ${dateTag}` : 'KARTAVIEW STREET PHOTO';
			}
			const parts = ['STREET VIEW'];
			if (effectiveAiSv.label && effectiveAiSv.label !== 'Primary view') {
				parts.push(effectiveAiSv.label.toUpperCase());
			}
			if (dateTag) parts.push(dateTag);
			return parts.join(' · ');
		}
		const dateTag = formatMonthTag(dossier.streetViewDate);
		return dateTag ? `STREET VIEW · ${dateTag}` : 'STREET VIEW';
	});

	const altButtonLabel = $derived.by(() => {
		if (altLoading) return 'Finding angles…';
		if (altLoaded && usableAltViews.length === 0) return 'No alt angle';
		if (activeAlt) {
			const isLast = altIndex >= usableAltViews.length - 1;
			if (isLast && primaryUsable) return 'Primary view ↺';
			return 'Next angle ↻';
		}
		return viewLooksBlocked ? 'Blocked? Alt angle ↻' : 'Alt angle ↻';
	});

	async function cycleAltAngle() {
		if (altLoading) return;
		if (!altLoaded) {
			const found = await loadAlternates(false);
			const usable = found.filter((a) => !altFailedIds.includes(a.id));
			if (usable.length > 0) {
				altIndex = 0;
				mode = 'street';
			}
			return;
		}
		if (usableAltViews.length === 0) return;
		if (altIndex < 0) {
			altIndex = 0;
		} else if (altIndex < usableAltViews.length - 1) {
			altIndex = altIndex + 1;
		} else {
			altIndex = primaryUsable ? -1 : 0;
		}
	}

	function handleStreetImgError() {
		if (activeAlt) {
			const failedId = activeAlt.id;
			altFailedIds = [...altFailedIds, failedId];
			const remaining = altViews.filter((a) => !altFailedIds.includes(a.id));
			if (remaining.length > 0) {
				altIndex = Math.min(altIndex, remaining.length - 1);
			} else if (primaryUsable) {
				altIndex = -1;
			} else {
				altIndex = -1;
				mode = 'parcel';
			}
			return;
		}
		if (effectiveAiSv) {
			aiSvFailed = true;
			if (dossier.streetViewAvailable && !imgFailed) return;
		}
		imgFailed = true;
		if (usableAltViews.length > 0) {
			altIndex = 0;
		} else if (!altLoaded && dossier.lat !== null && dossier.lng !== null) {
			mode = 'parcel';
			void loadAlternates(true);
		} else {
			mode = 'parcel';
		}
	}

	const parcelColor = $derived.by(() => {
		const latest = dossier.dofHistory[0];
		if (latest && latest.vacant > 0 && latest.occupied === 0) return '#d9381e';
		if (latest && latest.vacant > 0) return '#ff4200';
		if (latest && latest.occupied > 0) return '#15803d';
		return '#3f3f3c';
	});

	let mapRenderSeq = 0;

	async function renderMap(targetMode: 'parcel' | 'aerial') {
		if (!mapContainer || dossier.lat === null || dossier.lng === null) return;
		const seq = ++mapRenderSeq;
		const expectedBbl = dossier.bbl;
		const maplibregl = (await import('maplibre-gl')).default;

		// Bail cleanly if unmounted, navigated to another building, or switched modes during dynamic import
		if (seq !== mapRenderSeq || !mapContainer || mode !== targetMode || dossier.bbl !== expectedBbl) {
			return;
		}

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
		} else if ((m === 'street' || m === 'live' || m === 'listing' || m === 'compare') && mapInstance) {
			mapInstance.remove();
			mapInstance = null;
			loadedMapMode = null;
		}
	});

	onDestroy(() => {
		altAbort?.abort();
		if (crossfadeTimer) clearTimeout(crossfadeTimer);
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
				{#if visibleListingPhotos.length > 0 && shouldDefaultToListing}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'listing'}
						class="hv-tab listing-tab"
						class:active={mode === 'listing'}
						onclick={() => selectMode('listing')}
						use:cite={{
							source: 'context_listings',
							detail: `${visibleListingPhotos.length} storefront & interior ${visibleListingPhotos.length === 1 ? 'photo' : 'photos'}${listingBroker ? ` via ${listingBroker}` : ''}`,
							href: listingUrl ?? undefined,
							hrefLabel: listingBroker ? `Open on ${listingBroker} ↗` : 'Open listing ↗'
						}}
					>
						Listing ({visibleListingPhotos.length})
					</button>
				{/if}
				{#if hasStreetTab}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'street'}
						class="hv-tab"
						class:active={mode === 'street'}
						onclick={() => selectMode('street')}
						use:cite={{
							source:
								(activeAlt?.provider ?? effectiveAiSv?.provider) === 'mapillary'
									? 'mapillary'
									: (activeAlt?.provider ?? effectiveAiSv?.provider) === 'kartaview'
										? 'kartaview'
										: 'google_street_view',
							detail: shortCaptureDate ? `Captured ${shortCaptureDate}` : 'Street facade view'
						}}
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
						onclick={() => selectMode('live')}
						use:cite={{
							source: 'google_places',
							field: 'places.photos',
							detail: effectiveLivePlaceMeta?.name ? `Recent business photo for ${effectiveLivePlaceMeta.name}` : 'Recent Google Places photo',
							href: effectiveLivePlaceMeta?.mapsUrl,
							hrefLabel: 'Open on Google Maps ↗'
						}}
					>
						<span class="live-tab-dot" aria-hidden="true"></span>
						Live Photo
					</button>
				{/if}
				{#if visibleListingPhotos.length > 0 && !shouldDefaultToListing}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'listing'}
						class="hv-tab listing-tab"
						class:active={mode === 'listing'}
						onclick={() => selectMode('listing')}
						use:cite={{
							source: 'context_listings',
							detail: `${visibleListingPhotos.length} storefront & interior ${visibleListingPhotos.length === 1 ? 'photo' : 'photos'}${listingBroker ? ` via ${listingBroker}` : ''}`,
							href: listingUrl ?? undefined,
							hrefLabel: listingBroker ? `Open on ${listingBroker} ↗` : 'Open listing ↗'
						}}
					>
						Listing ({visibleListingPhotos.length})
					</button>
				{/if}
				{#if hasCompareTab}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'compare'}
						class="hv-tab compare-tab"
						class:active={mode === 'compare'}
						onclick={() => selectMode('compare')}
						use:cite={{
							source: 'archives_1980s',
							detail: '1980s NYC Municipal Archives tax photo compared against today’s street view',
							href: historicPhoto?.archiveUrl,
							hrefLabel: 'View on 80s.nyc ↗'
						}}
					>
						1980s ↔ Now
					</button>
				{/if}
				{#if dossier.lat !== null && dossier.lng !== null}
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'parcel'}
						class="hv-tab"
						class:active={mode === 'parcel'}
						onclick={() => selectMode('parcel')}
						use:cite={{ source: 'mappluto', detail: 'NYC tax lot parcel boundary & footprint' }}
					>
						Parcel
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === 'aerial'}
						class="hv-tab"
						class:active={mode === 'aerial'}
						onclick={() => selectMode('aerial')}
						use:cite={{ source: 'mappluto', detail: 'NYC orthophoto aerial imagery with lot pin' }}
					>
						Aerial
					</button>
				{/if}
			</div>

			{#if mode === 'compare' && historicPhoto?.archiveUrl}
				<a
					href={historicPhoto.archiveUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open 1980s NYC Municipal Archives photo on 80s.nyc"
				>
					80s.nyc ↗
				</a>
			{:else if mode === 'live' && effectiveLivePlaceMeta?.mapsUrl}
				<a
					href={effectiveLivePlaceMeta.mapsUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open {effectiveLivePlaceMeta.name} on Google Maps"
				>
					Maps ↗
				</a>
			{:else if mode === 'street' && activeAlt?.provider === 'mapillary' && activeAlt.externalUrl}
				<a
					href={activeAlt.externalUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open street photo on Mapillary"
				>
					Mapillary ↗
				</a>
			{:else if mode === 'street' && activeAlt?.provider === 'kartaview' && activeAlt.externalUrl}
				<a
					href={activeAlt.externalUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open street photo on KartaView"
				>
					KartaView ↗
				</a>
			{:else if mode === 'street' && !activeAlt && effectiveAiSv?.provider === 'mapillary' && effectiveAiSv.externalUrl}
				<a
					href={effectiveAiSv.externalUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open street photo on Mapillary"
				>
					Mapillary ↗
				</a>
			{:else if mode === 'street' && !activeAlt && effectiveAiSv?.provider === 'kartaview' && effectiveAiSv.externalUrl}
				<a
					href={effectiveAiSv.externalUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open street photo on KartaView"
				>
					KartaView ↗
				</a>
			{:else if dossier.lat !== null && dossier.lng !== null}
				<a
					href={streetViewUrl(dossier.lat, dossier.lng, {
						panoId: activeAlt
							? activeAlt.panoId
							: (effectiveAiSv?.panoId ?? dossier.streetViewPanoId),
						heading: activeAlt
							? activeAlt.heading
							: (effectiveAiSv?.heading ?? dossier.streetViewHeading),
						pitch: activeAlt
							? activeAlt.pitch
							: (effectiveAiSv?.pitch ?? dossier.streetViewPitch),
						cameraLat: activeAlt
							? activeAlt.cameraLat
							: (effectiveAiSv?.cameraLat ?? dossier.streetViewCameraLat),
						cameraLng: activeAlt
							? activeAlt.cameraLng
							: (effectiveAiSv?.cameraLng ?? dossier.streetViewCameraLng)
					})}
					target="_blank"
					rel="noopener noreferrer"
					class="hv-ext"
					title="Open interactive 360° Google Street View"
				>
					360° ↗
				</a>
			{/if}
		</div>

		{#if mode === 'compare' && hasCompareTab && historicPhoto?.imageUrl}
			<div
				class="compare-stage"
				role="group"
				aria-label="1980s versus today facade comparison"
				bind:this={compareEl}
				onpointerdown={handleComparePointerDown}
				onpointermove={handleComparePointerMove}
				onpointerup={handleComparePointerUp}
				onpointercancel={handleComparePointerUp}
			>
				<img
					src={svImageSrc}
					alt="Today's facade of {dossier.address}"
					class="sv-img compare-base"
					draggable="false"
				/>
				<div
					class="compare-overlay"
					style="clip-path: inset(0 {100 - wipePct}% 0 0);"
				>
					<img
						src={historicPhoto.imageUrl}
						alt="1980s NYC Municipal Archives tax photo of {dossier.address}"
						class="sv-img compare-historic"
						draggable="false"
						onerror={() => {
							historicImgFailed = true;
							mode = hasStreetTab ? 'street' : 'parcel';
						}}
					/>
				</div>
				<div class="compare-divider" style="left: {wipePct}%" aria-hidden="true">
					<span class="compare-knob">↔</span>
				</div>
				<input
					type="range"
					min="4"
					max="96"
					step="1"
					bind:value={wipePct}
					class="compare-range"
					aria-label="Slide to compare 1980s tax photo with today's Street View"
					onpointerdown={(e) => e.stopPropagation()}
				/>
				<span class="compare-tag is-left">1980s TAX PHOTO</span>
				<span class="compare-tag is-right">{shortCaptureDate ? `TODAY · ${shortCaptureDate.toUpperCase()}` : 'TODAY'}</span>
				<div class="hv-caption">NYC MUNICIPAL ARCHIVES · DRAG TO COMPARE</div>
			</div>
		{:else if showHeroShimmer}
			<div class="hv-shimmer" aria-busy="true" aria-label="Loading storefront photo">
				<div class="hv-caption hv-shimmer-caption">LOADING STOREFRONT VIEW…</div>
			</div>
		{:else if mode === 'listing' && activeListingPhoto}
			{#key activeListingPhoto.url}
				<img
					src={cachedListingPhotoSrc(activeListingPhoto.url)}
					alt={activeListingPhoto.alt || `Listing photo of ${dossier.address}`}
					class="sv-img"
					onerror={() => {
						brokenListingPhotoUrls = { ...brokenListingPhotoUrls, [activeListingPhoto.url]: true };
					}}
				/>
			{/key}
			<div class="hv-footer">
				<div class="hv-caption">
					Listing photo {listingPhotoIdx + 1} / {visibleListingPhotos.length}{#if listingBroker} · {listingBroker}{/if}
				</div>
				{#if visibleListingPhotos.length > 1}
					<div class="hv-listing-nav">
						<button type="button" class="hv-alt-btn" onclick={() => stepListingPhoto(-1)} aria-label="Previous listing photo">
							← Prev
						</button>
						<button type="button" class="hv-alt-btn" onclick={() => stepListingPhoto(1)} aria-label="Next listing photo">
							Next →
						</button>
					</div>
				{/if}
			</div>
		{:else if mode === 'live' && placePhotoSrc}
			{#if crossfadeUnderlaySrc}
				<img src={crossfadeUnderlaySrc} alt="" aria-hidden="true" class="sv-img sv-underlay" />
			{/if}
			{#key placePhotoSrc}
				<img
					src={placePhotoSrc}
					alt="Live storefront photo of {effectiveLivePlaceMeta?.name || dossier.address}"
					class="sv-img"
					class:sv-fade-in={Boolean(crossfadeUnderlaySrc || activeHeroSelection)}
					onerror={() => {
						if (
							effectiveAiPlacePhotoName &&
							primaryLivePlace?.photoName &&
							primaryLivePlace.photoName !== effectiveAiPlacePhotoName
						) {
							aiPlaceImgFailed = true;
							return;
						}
						placeImgFailed = true;
						mode = hasStreetTab ? 'street' : 'parcel';
					}}
				/>
			{/key}
			<div class="hv-caption">{livePhotoCaption}</div>
		{:else if mode === 'street' && hasStreetTab}
			{#if crossfadeUnderlaySrc}
				<img src={crossfadeUnderlaySrc} alt="" aria-hidden="true" class="sv-img sv-underlay" />
			{/if}
			{#key svImageSrc}
				<img
					src={svImageSrc}
					alt="Street View facade of {dossier.address}"
					class="sv-img"
					class:sv-fade-in={Boolean(crossfadeUnderlaySrc || activeHeroSelection)}
					onerror={handleStreetImgError}
				/>
			{/key}
			<div class="hv-footer">
				<div class="hv-caption">{svDateLabel}</div>
				{#if dossier.lat !== null && dossier.lng !== null && (!altLoaded || totalStreetViews > 1 || (usableAltViews.length === 0 && primaryUsable))}
					<button
						type="button"
						class="hv-alt-btn"
						class:is-blocked-hint={viewLooksBlocked && !activeAlt && !altLoading}
						disabled={altLoading || (altLoaded && usableAltViews.length === 0)}
						onclick={cycleAltAngle}
						title="Try an alternate street angle or street-level photo source if this view is obstructed"
					>
						{altButtonLabel}
					</button>
				{/if}
			</div>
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
				<button type="button" class="va-delta-btn" onclick={() => selectMode('live')}>
					Live photo →
				</button>
			{:else if mode === 'live' && hasStreetTab}
				<button type="button" class="va-delta-btn" onclick={() => selectMode('street')}>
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

	.hv-tab.listing-tab {
		color: #92400e;
		font-weight: 600;
	}

	.hv-tab.listing-tab.active {
		background: #b45309;
		color: #ffffff;
	}

	.hv-listing-nav {
		display: inline-flex;
		gap: 5px;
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

	.sv-underlay {
		position: absolute;
		inset: 0;
		z-index: 1;
		pointer-events: none;
	}

	.sv-fade-in {
		position: relative;
		z-index: 2;
		animation: heroFadeIn 0.28s ease-out both;
	}

	@keyframes heroFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.hv-shimmer {
		position: relative;
		width: 100%;
		height: 100%;
		background: linear-gradient(110deg, #e7e6e0 8%, #f2f1ec 18%, #e7e6e0 33%);
		background-size: 200% 100%;
		animation: heroShimmer 1.35s linear infinite;
	}

	.hv-shimmer-caption {
		opacity: 0.72;
	}

	@keyframes heroShimmer {
		to {
			background-position-x: -200%;
		}
	}

	.map-canvas {
		width: 100%;
		height: 100%;
	}

	.hv-footer {
		position: absolute;
		bottom: 10px;
		left: 10px;
		right: 10px;
		z-index: 8;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		pointer-events: none;
	}

	.hv-footer .hv-caption {
		position: static;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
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

	.hv-alt-btn {
		pointer-events: auto;
		flex: none;
		white-space: nowrap;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		letter-spacing: 0.04em;
		padding: 4px 8px;
		border-radius: 4px;
		background: rgba(17, 17, 17, 0.78);
		backdrop-filter: blur(6px);
		color: #ffffff;
		border: 1px solid rgba(255, 255, 255, 0.22);
		cursor: pointer;
		transition: background 0.12s ease, border-color 0.12s ease;
	}

	.hv-alt-btn:hover:not(:disabled) {
		background: var(--ink);
		border-color: rgba(255, 255, 255, 0.45);
	}

	.hv-alt-btn:disabled {
		opacity: 0.68;
		cursor: default;
	}

	.hv-alt-btn.is-blocked-hint {
		background: rgba(180, 83, 9, 0.92);
		border-color: rgba(254, 243, 199, 0.5);
	}

	.hv-alt-btn.is-blocked-hint:hover:not(:disabled) {
		background: #92400e;
	}

	.hv-empty {
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: var(--muted);
	}

	.va-delta.tone-community {
		background: #f0f9ff;
		border-top-color: rgba(2, 132, 199, 0.24);
		color: #075985;
	}

	.va-delta.tone-community .va-delta-kicker {
		color: #0369a1;
	}

	.compare-stage {
		position: relative;
		width: 100%;
		height: 100%;
		overflow: hidden;
		cursor: ew-resize;
		user-select: none;
		touch-action: none;
		background: #141416;
	}

	.compare-base,
	.compare-historic {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		pointer-events: none;
	}

	.compare-overlay {
		position: absolute;
		inset: 0;
		will-change: clip-path;
		pointer-events: none;
	}

	.compare-divider {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		background: rgba(255, 255, 255, 0.92);
		box-shadow: 0 0 8px rgba(0, 0, 0, 0.55);
		transform: translateX(-1px);
		z-index: 6;
		pointer-events: none;
	}

	.compare-knob {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		width: 30px;
		height: 30px;
		border-radius: 50%;
		background: rgba(17, 17, 17, 0.86);
		border: 2px solid #ffffff;
		color: #ffffff;
		font-size: 13px;
		font-weight: 700;
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
	}

	.compare-range {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: ew-resize;
		z-index: 7;
		margin: 0;
	}

	.compare-tag {
		position: absolute;
		top: 46px;
		z-index: 6;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.06em;
		padding: 3px 7px;
		border-radius: 4px;
		background: rgba(17, 17, 17, 0.72);
		backdrop-filter: blur(5px);
		color: #f4f4f2;
		pointer-events: none;
	}

	.compare-tag.is-left {
		left: 10px;
	}

	.compare-tag.is-right {
		right: 10px;
	}
</style>
