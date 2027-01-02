<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import { _extractDoorNeighbors, type DoorNeighbor } from './+page';
	import type {
		BlockLotsResponse,
		BuildingAcrisItem,
		BuildingDossier,
		BuildingDofYear,
		BuildingListingSignal,
		BuildingLivePlace,
		BuildingStoryBeat,
		BuildingTenantItem,
		CulturalPressLookupResult,
		DiningPressLookupResult,
		LandlordAcrisResponse,
		LandlordXrayResponse,
		LeaseXrayData,
		LiveReconciliation,
		ResidentialProfile,
		StreetViewAuditResult,
		TurnoverPressKind,
		TurnoverPressLookupResult,
		VacancyDiagnosisResult
	} from '$lib/types';
	import { classifyCulturalVenueKind } from '$lib/culturalVenues';
	import type { ParsedFormerTenant } from '$lib/historicalTenants';
	import { VACANCY_ARCHETYPE_META } from '$lib/vacancyDiagnosis';
	import {
		buildTenantEras,
		buildUnifiedTimeline,
		buildYearEventsMap,
		compressTimelineHighlights,
		isRealGroundFloorPlace,
		sortStoryBeatsNewestFirst,
		type TimelineEventKind
	} from '$lib/buildingTimeline';
	import {
		computeBuildingRoomLineage,
		formatBuildingDeedSubtitle,
		formatBuildingUnitsTenureSub,
		formatHpdOfficersSummary,
		formatLineageStepTenure,
		isPlaceAddressOnLot,
		isSelfManagedByOwner,
		mergeWebFormerTenants,
		resolveHeroOwnerPrincipal,
		selectBriefPayloadTenants,
		selectBuildingCommercialLease,
		selectHeroFormerStorefronts,
		shouldShowHeroManagingAgent
	} from '$lib/buildingViewModel';
	import { sanitizeFactualProse, stripInlineWebCitations } from '$lib/proseSanitizer';
	import { numFmt, pct, streetViewUrl } from '$lib/format';
	import { cite } from '$lib/cite';
	import {
		sourceForTenantRecord,
		sourcesForLiveSignal,
		type SourceId
	} from '$lib/dataSources';
	import { managingAgentHref } from '$lib/managingAgent';
	import { architectHref } from '$lib/architect';
	import { formatStreetViewAddress } from '$lib/streetView';
	import {
		extractNotableBuildingSignals,
		formatShedAge,
		type NotableBuildingSignal
	} from '$lib/buildingSignals';
	import {
		explainBldgClass,
		explainPermitType,
		explainSourceTag,
		explainZoning,
		formatMonthYear
	} from '$lib/nycGlossary';
	import {
		acrisClientCache,
		blockLotsClientCache,
		buildingCache,
		clearClientReconciliation,
		fieldNoteClientCache,
		getMergedLiveReconciliations,
		landlordAcrisClientCache,
		leaseXrayClientCache,
		lotTruthClientCache,
		recordClientReconciliation,
		rememberBlockRoute,
		rememberBuildingRoute,
		residentialClientCache,
		vacancyDiagnosisClientCache,
		visionAuditClientCache,
		warmBuilding,
		xrayClientCache
	} from '$lib/clientCache';
	import {
		computeNearbyPortfolioBuildings,
		formatPortfolioEntityHeadline,
		formatPortfolioFinancingPosture,
		formatShortMiles,
		normalizeLenderName
	} from '$lib/landlordPortfolio';
	import { classifyBuildingArchetype } from '$lib/buildingIntel';
	import { lenderToSlug } from '$lib/realEstateGraph';
	import type { BuildingRealEstateIntel } from '$lib/types';
	import { blockHref, buildingHref, clusterHref } from '$lib/urls';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import {
		detectPartialMarshalEviction,
		isConfirmedOperatingOpening
	} from '$lib/currentVacancy';
	import {
		buildBriefCacheKey,
		buildBuildingSpaceLedger,
		extractBuildingFrontages,
		findSpaceForTenant,
		matchAddressToFrontage,
		normalizeFrontageAddress,
		resolveFocusedFrontage,
		resolveFocusedTenantScope
	} from '$lib/buildingSpaces';
	import {
		areTenantsEquivalent,
		cleanPlaceDisplayName,
		effectiveTenantStatus,
		isAwaitingInspectionDohmh,
		isPlaceVerifiedGroundFloor,
		partitionBuildingTenants,
		tenantNamesMatch
	} from '$lib/tenantStatus';
	import TopBar from '$lib/components/TopBar.svelte';
	import BuildingHeroVisual from '$lib/components/BuildingHeroVisual.svelte';
	import BuildingRealEstateIntelCard from '$lib/components/BuildingRealEstateIntelCard.svelte';
	import ResidentialStackingPlan from '$lib/components/ResidentialStackingPlan.svelte';
	import NycGradePlacard from '$lib/components/NycGradePlacard.svelte';
	import LeaseMarketXray from '$lib/components/LeaseMarketXray.svelte';
	import ActiveStorefrontPermitCard from '$lib/components/ActiveStorefrontPermitCard.svelte';
	import StorefrontBayMap from '$lib/components/StorefrontBayMap.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';
	import LinkedProse from '$lib/components/LinkedProse.svelte';
	import BuildingAskBar from '$lib/components/BuildingAskBar.svelte';
	import { generateBuildingQuestions } from '$lib/buildingQuestions';
	import { pickWholeBuildingRetailAnchor } from '$lib/heroPhotoPicker';
	import {
		formatDobStatusPlain,
		formatPermitFloorPlain,
		selectActiveStorefrontWork,
		translateDobScopePlain
	} from '$lib/storefrontPermits';
	import { buildFrontageBayMap } from '$lib/frontageBayMap';
	import {
		expandStreetVariants,
		googleMapsBuildingUrl,
		resolveBusinessLink,
		type ProseLinkTarget
	} from '$lib/proseLinks';

	let { data }: { data: PageData } = $props();

	const cluster = $derived(data.shard.cluster);
	const seg = $derived(data.segment);
	const bbl = $derived(data.bbl);
	let asyncNeighbors = $state<{
		key: string;
		prev: DoorNeighbor | null;
		next: DoorNeighbor | null;
	} | null>(null);
	const navKey = $derived(`${cluster.id}:${seg.id}:${bbl}`);
	const prevBuilding = $derived(
		data.prevBuilding ?? (asyncNeighbors?.key === navKey ? asyncNeighbors.prev : null)
	);
	const nextBuilding = $derived(
		data.nextBuilding ?? (asyncNeighbors?.key === navKey ? asyncNeighbors.next : null)
	);
	function currentDoorKind(neighbor: DoorNeighbor): string {
		const b = (neighbor.bbl || '').split('.')[0].trim();
		if (!b) return neighbor.kind;
		const rec = liveSignals.liveReconciliations[b];
		const op = liveSignals.openings?.byBbl[b];
		const cl = liveSignals.closings?.byBbl[b];
		if (neighbor.kind === 'vacant' && (rec?.status === 'reopened' || isConfirmedOperatingOpening(op))) {
			return 'occupied';
		}
		if (neighbor.kind === 'occupied' && (rec?.status === 'closed' || cl)) {
			return 'vacant';
		}
		return neighbor.kind;
	}

	const cityRate = $derived(data.clustersData.meta.citywideRate);

	let fetchedDossier = $state.raw<BuildingDossier | null>(null);
	let loading = $state(false);
	let loadError = $state('');
	let dossierRetry = $state<{ bbl: string; nonce: number } | null>(null);
	// Derive the active dossier synchronously against the current route `bbl` so navigating
	// between buildings never leaves a stale previous building's dossier mounted while `bbl`
	// and URL search params (?tenant= / ?space=) have already switched to the next building.
	const dossier = $derived<BuildingDossier | null>(
		dossierRetry?.bbl === bbl && dossierRetry.nonce > 0
			? fetchedDossier?.bbl === bbl
				? fetchedDossier
				: null
			: fetchedDossier?.bbl === bbl
				? fetchedDossier
				: data.initialDossier?.bbl === bbl
					? data.initialDossier
					: null
	);
	const dossierBbl = $derived(dossier?.bbl ?? null);

	type EvidenceTab = 'timeline' | 'money' | 'health' | 'tenants';
	let activeTab = $state<EvidenceTab>('timeline');
	let healthSubFilter = $state<'all' | 'permits' | 'oath' | 'c311'>('all');
	let timelineView = $state<'highlights' | 'full'>('highlights');
	let timelineFilter = $state<'all' | TimelineEventKind>('all');
	let showRawDofTable = $state(false);
	let showAllRows = $state(false);
	let leaseCardForceOpen = $state(false);
	let unitDrawer = $state<{ year: number; unitIdx: number | null; filter: 'all' | 'vacant' } | null>(null);
	let evidenceEl = $state<HTMLElement | null>(null);

	interface AiBriefState {
		bbl: string;
		verdictTag?: string;
		summary: string;
		storyBeats?: BuildingStoryBeat[];
		formerTenants?: ParsedFormerTenant[];
		citations: Array<{ title: string; url: string }>;
		webGrounded: boolean;
		liveReconciliation?: LiveReconciliation | null;
		livePlaces?: BuildingLivePlace[];
		tenantResolution?: import('$lib/types').TenantResolutionResult | null;
		listing?: BuildingListingSignal | null;
	}

	let aiFieldNote = $state<AiBriefState | null>(null);
	let aiFieldLoading = $state(false);
	let aiFieldStreaming = $state(false);
	let aiFieldVerifying = $state(false);
	let earlyPlaces = $state<{
		bbl: string;
		places: BuildingLivePlace[];
		rec: LiveReconciliation | null;
		resolution?: import('$lib/types').TenantResolutionResult | null;
	} | null>(null);
	let aiConfigured = $state(true);

	// 🔬 AI "Why Is This Storefront Empty?" Diagnosis (structured archetype + plain-English verdict for vacant storefronts)
	let vacancyDiagnosis = $state<VacancyDiagnosisResult | null>(null);
	let vacancyDiagnosisLoading = $state(false);

	// 🏷️ Commercial Lease & Asking-Rent Card (SSR-hydrated pre-scan/cache peek + 2-stage progressive live lookup)
	const ssrLeasePeek = $derived(
		data.initialLeasePeek && (data.initialLeasePeek as { _bbl?: string })._bbl === bbl
			? (data.initialLeasePeek as Record<string, unknown>)
			: null
	);
	let contextListing = $state<LeaseXrayData | null>(
		untrack(() => {
			const pk = data.initialLeasePeek as Record<string, unknown> | null;
			if (pk && pk._bbl === data.bbl && pk.found && pk.listing && typeof pk.listing === 'object') {
				return parseLeasePayload(
					pk.listing as Record<string, unknown>,
					data.bbl,
					data.initialDossier?.address ?? '',
					data.initialDossier?.borough ?? null
				);
			}
			return null;
		})
	);
	let contextListingLoading = $state(false);
	let contextListingPeeking = $state(false);
	let contextListingEnriching = $state(false);
	let contextListingError = $state<string | null>(null);
	let autoEnrichAttempted = $state<Record<string, boolean>>({});
	let autoCheckAiAttempted = $state<Record<string, boolean>>({});
	let nearbyListingComps = $state<import('$lib/types').NearbyListingComp[]>(
		untrack(() =>
			Array.isArray(data.initialLeasePeek?.nearbyComps)
				? (data.initialLeasePeek.nearbyComps as import('$lib/types').NearbyListingComp[])
				: []
		)
	);
	let corridorMedianPsf = $state<number | null>(
		untrack(() =>
			typeof data.initialLeasePeek?.corridorMedianPsf === 'number'
				? data.initialLeasePeek.corridorMedianPsf
				: null
		)
	);
	let corridorListingCount = $state(
		untrack(() =>
			typeof data.initialLeasePeek?.corridorListingCount === 'number'
				? data.initialLeasePeek.corridorListingCount
				: 0
		)
	);
	let listingPriceHistory = $state<import('$lib/types').ListingPricePoint[]>(
		untrack(() =>
			Array.isArray(data.initialLeasePeek?.priceHistory)
				? (data.initialLeasePeek.priceHistory as import('$lib/types').ListingPricePoint[])
				: []
		)
	);
	let listingPriceDropPct = $state<number | null>(
		untrack(() =>
			typeof data.initialLeasePeek?.priceDropPct === 'number' ? data.initialLeasePeek.priceDropPct : null
		)
	);
	let listingPastHistory = $state<import('$lib/types').PastListingRecord[]>(
		untrack(() =>
			Array.isArray(data.initialLeasePeek?.pastListings)
				? (data.initialLeasePeek.pastListings as import('$lib/types').PastListingRecord[])
				: []
		)
	);
	let persistedWindowSign = $state<{
		signageText: string;
		captureDate: string | null;
		observedAt: string;
	} | null>(
		untrack(() =>
			data.initialLeasePeek?.persistedWindowSign &&
			typeof (data.initialLeasePeek.persistedWindowSign as { signageText?: unknown }).signageText === 'string'
				? (data.initialLeasePeek.persistedWindowSign as {
						signageText: string;
						captureDate: string | null;
						observedAt: string;
					})
				: null
		)
	);

	$effect(() => {
		const targetBbl = dossierBbl;
		const d = dossier;
		const cid = cluster.id;
		const peekFromSsr = ssrLeasePeek;
		if (untrack(() => contextListing?.bbl !== targetBbl)) {
			const cached = targetBbl ? leaseXrayClientCache.get(targetBbl) : null;
			if (cached) {
				contextListing = cached;
				nearbyListingComps = cached.nearbyComps ?? [];
				corridorMedianPsf = cached.corridorMedianPsf ?? null;
				corridorListingCount = cached.corridorListingCount ?? 0;
				listingPriceHistory = cached.priceHistory ?? [];
				listingPriceDropPct = cached.priceDropPct ?? null;
				listingPastHistory = cached.pastListings ?? [];
				persistedWindowSign = cached.persistedWindowSign ?? null;
			} else if (peekFromSsr && d) {
				contextListing =
					peekFromSsr.found && peekFromSsr.listing && typeof peekFromSsr.listing === 'object'
						? parseLeasePayload(peekFromSsr.listing as Record<string, unknown>, targetBbl!, d.address, d.borough)
						: null;
				nearbyListingComps = Array.isArray(peekFromSsr.nearbyComps)
					? (peekFromSsr.nearbyComps as import('$lib/types').NearbyListingComp[])
					: [];
				corridorMedianPsf =
					typeof peekFromSsr.corridorMedianPsf === 'number' ? peekFromSsr.corridorMedianPsf : null;
				corridorListingCount =
					typeof peekFromSsr.corridorListingCount === 'number' ? peekFromSsr.corridorListingCount : 0;
				listingPriceHistory = Array.isArray(peekFromSsr.priceHistory)
					? (peekFromSsr.priceHistory as import('$lib/types').ListingPricePoint[])
					: [];
				listingPriceDropPct =
					typeof peekFromSsr.priceDropPct === 'number' ? peekFromSsr.priceDropPct : null;
				listingPastHistory = Array.isArray(peekFromSsr.pastListings)
					? (peekFromSsr.pastListings as import('$lib/types').PastListingRecord[])
					: [];
				persistedWindowSign =
					peekFromSsr.persistedWindowSign &&
					typeof (peekFromSsr.persistedWindowSign as { signageText?: unknown }).signageText === 'string'
						? (peekFromSsr.persistedWindowSign as {
								signageText: string;
								captureDate: string | null;
								observedAt: string;
							})
						: null;
			} else {
				contextListing = null;
				nearbyListingComps = [];
				corridorMedianPsf = null;
				corridorListingCount = 0;
				listingPriceHistory = [];
				listingPriceDropPct = null;
				listingPastHistory = [];
				persistedWindowSign = null;
			}
			contextListingError = null;
			contextListingLoading = false;
			contextListingPeeking = false;
			contextListingEnriching = false;
		}
		if (!targetBbl || !d || isResidentialOnly || isCivicBuilding) return;
		// Skip redundant client peek when SSR already hydrated the listing & comps for this exact BBL
		if (peekFromSsr && (peekFromSsr.found || (Array.isArray(peekFromSsr.nearbyComps) && peekFromSsr.nearbyComps.length > 0))) {
			return;
		}

		// Zero-credit passive peek: auto-surfaces pre-scanned NYC retail listings, server-cached hits,
		// longitudinal price/past history, persisted Street View window signs, and nearby corridor comps.
		const controller = new AbortController();
		const knownListedInMemory = Boolean(liveSignals.listings?.byBbl?.[targetBbl]);
		if (knownListedInMemory && !untrack(() => contextListing?.bbl === targetBbl)) {
			contextListingPeeking = true;
		}
		const params = new URLSearchParams({
			bbl: targetBbl,
			address: d.address,
			borough: d.borough || '',
			clusterId: cid || ''
		});
		if (d.lat != null && d.lng != null) {
			params.set('lat', String(d.lat));
			params.set('lng', String(d.lng));
		}
		fetch(`/api/storefront-listing?${params.toString()}`, {
			signal: controller.signal,
			priority: knownListedInMemory ? ('auto' as RequestPriority) : ('low' as RequestPriority)
		})
			.then((r) => (r.ok ? r.json() : null))
			.then((peek) => {
				if (controller.signal.aborted || dossier?.bbl !== targetBbl || !peek) return;
				if (Array.isArray(peek.nearbyComps)) nearbyListingComps = peek.nearbyComps;
				if (typeof peek.corridorMedianPsf === 'number') corridorMedianPsf = peek.corridorMedianPsf;
				if (typeof peek.corridorListingCount === 'number') corridorListingCount = peek.corridorListingCount;
				if (Array.isArray(peek.priceHistory)) listingPriceHistory = peek.priceHistory;
				if (typeof peek.priceDropPct === 'number') listingPriceDropPct = peek.priceDropPct;
				if (Array.isArray(peek.pastListings)) listingPastHistory = peek.pastListings;
				if (peek.persistedWindowSign && typeof peek.persistedWindowSign.signageText === 'string') {
					persistedWindowSign = peek.persistedWindowSign;
				}
				if (peek.found && peek.listing && !contextListingLoading && !contextListingEnriching) {
					const existing = contextListing?.bbl === targetBbl ? contextListing : null;
					// Never overwrite an already deep-scraped result with an unscraped pre-scan preview
					if (!existing || (!existing.deepScraped && (peek.listing.deepScraped || existing.status !== 'for_lease'))) {
						const parsed = parseLeasePayload(peek.listing, targetBbl, d.address, d.borough);
						contextListing = parsed;
						if (parsed.deepScraped || parsed.status === 'off_market') {
							leaseXrayClientCache.set(targetBbl, parsed);
						}
					}
				}
			})
			.catch(() => {})
			.finally(() => {
				if (dossier?.bbl === targetBbl) {
					contextListingPeeking = false;
				}
			});
		return () => {
			controller.abort();
			contextListingPeeking = false;
		};
	});

	const activeListing = $derived.by((): BuildingListingSignal | null => {
		if (!dossier) return null;
		if (contextListing?.bbl === dossier.bbl) {
			return {
				status: contextListing.status,
				askingRent: contextListing.askingRent,
				broker: contextListing.broker,
				url: contextListing.url,
				source: 'context_dev',
				specs: contextListing.specs
			};
		}
		if (aiFieldNote?.bbl === dossier.bbl && aiFieldNote.listing) {
			return aiFieldNote.listing;
		}
		return null;
	});

	const offMarketHints = $derived.by(() => {
		if (!dossier) return [] as string[];
		const hints: string[] = [];
		if ((residentialProfile?.cannabisEnforcement?.count ?? 0) > 0) {
			hints.push('NYC Sheriff cannabis enforcement on file');
		}
		if (dossier.landmarkName || dossier.historicDistrict) {
			hints.push(
				dossier.landmarkName
					? `NYC Landmark (${dossier.landmarkName})`
					: `Historic District (${dossier.historicDistrict})`
			);
		}
		if (dossier.activeSidewalkShed) {
			hints.push('Active sidewalk shed');
		}
		if ((residentialProfile?.marshalEvictions?.commercial ?? 0) > 0 || closingSignal?.kind === 'evicted') {
			hints.push('Commercial Marshal eviction on file');
		}
		return hints;
	});

	function parseLeasePayload(
		payload: Record<string, unknown>,
		targetBbl: string,
		fallbackAddress: string,
		fallbackBorough: string | null
	): LeaseXrayData {
		return {
			bbl: targetBbl,
			status: payload.status === 'for_lease' || payload.status === 'off_market' ? payload.status : 'unknown',
			address: typeof payload.address === 'string' ? payload.address : fallbackAddress,
			borough: typeof payload.borough === 'string' ? payload.borough : fallbackBorough,
			askingRent: typeof payload.askingRent === 'string' ? payload.askingRent : null,
			monthlyRentUsd: typeof payload.monthlyRentUsd === 'number' ? payload.monthlyRentUsd : null,
			annualPerSqftUsd: typeof payload.annualPerSqftUsd === 'number' ? payload.annualPerSqftUsd : null,
			broker: typeof payload.broker === 'string' ? payload.broker : null,
			url: typeof payload.url === 'string' ? payload.url : null,
			specs: (payload.specs as LeaseXrayData['specs']) ?? null,
			candidates: Array.isArray(payload.candidates) ? (payload.candidates as LeaseXrayData['candidates']) : [],
			deepScraped: Boolean(payload.deepScraped),
			fallbackSearched: Boolean(payload.fallbackSearched),
			source:
				payload.source === 'prescan' || payload.source === 'live' || payload.source === 'cache'
					? payload.source
					: undefined,
			nearbyComps: Array.isArray(payload.nearbyComps)
				? (payload.nearbyComps as import('$lib/types').NearbyListingComp[])
				: undefined,
			corridorMedianPsf: typeof payload.corridorMedianPsf === 'number' ? payload.corridorMedianPsf : null,
			corridorListingCount: typeof payload.corridorListingCount === 'number' ? payload.corridorListingCount : undefined,
			priceHistory: Array.isArray(payload.priceHistory)
				? (payload.priceHistory as import('$lib/types').ListingPricePoint[])
				: undefined,
			priceDropPct: typeof payload.priceDropPct === 'number' ? payload.priceDropPct : null,
			pastListings: Array.isArray(payload.pastListings)
				? (payload.pastListings as import('$lib/types').PastListingRecord[])
				: undefined,
			persistedWindowSign:
				payload.persistedWindowSign && typeof payload.persistedWindowSign === 'object'
					? (payload.persistedWindowSign as LeaseXrayData['persistedWindowSign'])
					: null,
			message: typeof payload.message === 'string' ? payload.message : undefined
		};
	}

	function collectBuildingLeaseAddresses(d: BuildingDossier): {
		vacantAddresses: string[];
		alternateAddresses: string[];
	} {
		const units = d.dofHistory[0]?.units || [];
		const vacantSet = new Set<string>();
		const altSet = new Set<string>();
		const primaryLower = d.address.trim().toLowerCase();
		for (const u of units) {
			const addr = (u.address || '').trim();
			if (addr.length < 4) continue;
			if (u.vacant) vacantSet.add(addr);
			if (addr.toLowerCase() !== primaryLower) altSet.add(addr);
		}
		return {
			vacantAddresses: [...vacantSet].slice(0, 4),
			alternateAddresses: [...altSet].slice(0, 6)
		};
	}

	async function runStage2Enrich(stage1Data: LeaseXrayData) {
		if (!dossier || !stage1Data.url || contextListingEnriching) return;
		const targetBbl = dossier.bbl;
		const targetAddress = dossier.address;
		const targetBorough = dossier.borough;
		const { vacantAddresses, alternateAddresses } = collectBuildingLeaseAddresses(dossier);
		const managingAgent = residentialProfile?.managingAgent?.name ?? null;
		const ownerName = dossier.ownerName ?? null;

		contextListingEnriching = true;
		try {
			const res2 = await fetch('/api/storefront-listing', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					bbl: targetBbl,
					address: targetAddress,
					borough: targetBorough,
					clusterId: cluster.id,
					lat: dossier.lat,
					lng: dossier.lng,
					vacantAddresses,
					alternateAddresses,
					managingAgent,
					ownerName,
					listingUrl: stage1Data.url,
					candidateUrls: stage1Data.candidates.map((c) => c.url),
					deepScrape: true
				})
			});
			const payload2 = await res2.json().catch(() => null);
			if (!res2.ok || !payload2) return;
			const stage2Data = parseLeasePayload(payload2, targetBbl, targetAddress, targetBorough);
			if (stage2Data.status === 'for_lease' && stage2Data.candidates.length === 0) {
				const deadPrimary =
					stage1Data.url && stage2Data.url && stage1Data.url !== stage2Data.url ? stage1Data.url : null;
				stage2Data.candidates = stage1Data.candidates.filter((c) => !deadPrimary || c.url !== deadPrimary);
			}
			leaseXrayClientCache.set(targetBbl, stage2Data);
			if (stage2Data.status === 'off_market') {
				liveSignals.markListingRemoved(targetBbl);
			}
			if (dossier?.bbl === targetBbl) {
				contextListing = stage2Data;
			}
		} catch {
			// Keep Stage 1 / pre-scan result on screen
		} finally {
			if (dossier?.bbl === targetBbl) {
				contextListingEnriching = false;
			}
		}
	}

	async function checkStorefrontListing() {
		if (!dossier || contextListingLoading || contextListingEnriching) return;
		const targetBbl = dossier.bbl;
		const targetAddress = dossier.address;
		const targetBorough = dossier.borough;

		const cached = leaseXrayClientCache.get(targetBbl);
		if (cached && (cached.deepScraped || cached.status === 'off_market')) {
			contextListing = cached;
			contextListingError = null;
			return;
		}

		const { vacantAddresses, alternateAddresses } = collectBuildingLeaseAddresses(dossier);
		const managingAgent = residentialProfile?.managingAgent?.name ?? null;
		const ownerName = dossier.ownerName ?? null;

		contextListingLoading = true;
		contextListingEnriching = false;
		contextListingError = null;

		let stage1Data: LeaseXrayData | null = null;
		try {
			// Stage 1: fast broker search (~1.5s, or <5ms if server already cached or pre-scanned)
			const res = await fetch('/api/storefront-listing', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					bbl: targetBbl,
					address: targetAddress,
					borough: targetBorough,
					clusterId: cluster.id,
					lat: dossier.lat,
					lng: dossier.lng,
					vacantAddresses,
					alternateAddresses,
					managingAgent,
					ownerName,
					windowSignText:
						(visionAudit?.bbl === targetBbl ? visionAudit.signageText : null) ??
						persistedWindowSign?.signageText ??
						null,
					deepScrape: false
				})
			});
			const payload = await res.json().catch(() => null);
			if (dossier?.bbl !== targetBbl) return;
			if (!res.ok || !payload) {
				contextListingError =
					(payload && typeof payload.error === 'string' && payload.error) ||
					'Unable to check commercial lease listings right now.';
				return;
			}
			stage1Data = parseLeasePayload(payload, targetBbl, targetAddress, targetBorough);
			contextListing = stage1Data;
			if (stage1Data.status === 'off_market') {
				liveSignals.markListingRemoved(targetBbl);
			}

			// If server returned a cached Stage 2 result, or building is off-market, we're completely done!
			if (stage1Data.deepScraped || stage1Data.status !== 'for_lease' || !stage1Data.url) {
				leaseXrayClientCache.set(targetBbl, stage1Data);
				return;
			}
		} catch {
			if (dossier?.bbl === targetBbl) {
				contextListingError = 'Network error checking commercial lease listings.';
			}
			return;
		} finally {
			if (dossier?.bbl === targetBbl) {
				contextListingLoading = false;
			}
		}

		// Stage 2: hydrate full specs, lease terms, broker phone/email & interior photos inline
		if (stage1Data && stage1Data.url) {
			await runStage2Enrich(stage1Data);
		}
	}

	// Seamless auto-hydration for known "For Lease" spaces:
	// 1) Pre-scanned listings without deep-scraped specs/photos auto-hydrate Stage 2 after a brief dwell (cached permanently server-side once fetched).
	// 2) AI Field Note "for_lease" hits auto-populate the structured Lease card without requiring a manual button click.
	$effect(() => {
		const d = dossier;
		if (!d || isResidentialOnly || isCivicBuilding || isTenantScopedView) return;
		const targetBbl = d.bbl;

		if (
			contextListing?.bbl === targetBbl &&
			contextListing.status === 'for_lease' &&
			!contextListing.deepScraped &&
			Boolean(contextListing.url) &&
			!contextListingLoading &&
			!contextListingEnriching &&
			!autoEnrichAttempted[targetBbl]
		) {
			const snapshot = contextListing;
			const timer = setTimeout(() => {
				if (dossier?.bbl !== targetBbl || contextListingEnriching || autoEnrichAttempted[targetBbl]) {
					return;
				}
				autoEnrichAttempted = { ...autoEnrichAttempted, [targetBbl]: true };
				void runStage2Enrich(snapshot);
			}, 300);
			return () => clearTimeout(timer);
		}

		if (
			!contextListing &&
			!contextListingPeeking &&
			aiFieldNote?.bbl === targetBbl &&
			aiFieldNote.listing?.status === 'for_lease' &&
			!contextListingLoading &&
			!contextListingEnriching &&
			!autoCheckAiAttempted[targetBbl]
		) {
			const timer = setTimeout(() => {
				if (
					dossier?.bbl !== targetBbl ||
					contextListing ||
					contextListingLoading ||
					autoCheckAiAttempted[targetBbl]
				) {
					return;
				}
				autoCheckAiAttempted = { ...autoCheckAiAttempted, [targetBbl]: true };
				void checkStorefrontListing();
			}, 300);
			return () => clearTimeout(timer);
		}
	});

	const pendingAutoLeaseCheck = $derived(
		Boolean(
			dossier &&
				!contextListing &&
				aiFieldNote?.bbl === dossier.bbl &&
				aiFieldNote.listing?.status === 'for_lease' &&
				!autoCheckAiAttempted[dossier.bbl]
		)
	);

	const pendingAutoLeaseEnrich = $derived(
		Boolean(
			dossier &&
				contextListing?.bbl === dossier.bbl &&
				contextListing.status === 'for_lease' &&
				!contextListing.deepScraped &&
				Boolean(contextListing.url) &&
				!autoEnrichAttempted[dossier.bbl]
		)
	);

	// 🔍 Landlord X-Ray (unmasks shell LLCs via NYC HPD + NYS DOS + finds other empty storefronts in portfolio)
	let xray = $state<LandlordXrayResponse | null>(null);
	let xrayOpen = $state(false);
	let xrayAcris = $state<LandlordAcrisResponse | null>(null);
	let xrayAcrisKey = $state<string | null>(null);

	// 🏛️ NYC ACRIS Real Property Deeds, Mortgages & Commercial Leases (non-blocking, 7d server cached)
	let acrisData = $state<{
		bbl: string;
		items: BuildingAcrisItem[];
		lastSale: { date: string; amount: number; buyer?: string | null; seller?: string | null } | null;
		lastDeed?: {
			date: string;
			amount: number | null;
			isLegacy?: boolean;
			buyer?: string | null;
			seller?: string | null;
		} | null;
		latestMortgage: { date: string; amount: number; label: string; lender?: string | null } | null;
	} | null>(null);

	$effect(() => {
		const targetBbl = dossierBbl;
		if (!targetBbl) {
			acrisData = null;
			return;
		}
		if (untrack(() => acrisData?.bbl === targetBbl)) return;

		const cachedA = acrisClientCache.get(targetBbl);
		if (cachedA) {
			acrisData = cachedA;
			return;
		}

		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;
		const aliases = untrack(() => data.initialAliases || []);

		let cancelled = false;
		acrisData = null;
		const params = new URLSearchParams({ bbl: targetBbl });
		if (aliases.length > 0) {
			params.set('alias', aliases.join(','));
		}
		if (d.address && !d.address.startsWith('BBL ')) params.set('address', d.address);
		if (d.lat != null && d.lng != null) {
			params.set('lat', String(d.lat));
			params.set('lng', String(d.lng));
		}
		acrisClientCache
			.getOrFetch(targetBbl, async () => {
				const r = await fetch(`/api/acris?${params.toString()}`);
				return r.ok ? await r.json() : null;
			})
			.then((res) => {
				if (!cancelled && res?.bbl === targetBbl) {
					acrisData = res;
				}
			})
			.catch(() => {});

		return () => {
			cancelled = true;
		};
	});

	const activeAcrisItems = $derived(
		acrisData && dossier && acrisData.bbl === dossier.bbl ? acrisData.items : (dossier?.acris ?? [])
	);
	const activeLastSale = $derived(
		acrisData && dossier && acrisData.bbl === dossier.bbl
			? acrisData.lastSale
			: (dossier?.lastSale ?? null)
	);
	const activeLastDeed = $derived(
		acrisData && dossier && acrisData.bbl === dossier.bbl
			? (acrisData.lastDeed ?? null)
			: (dossier?.lastDeed ?? null)
	);
	const activeLatestMortgage = $derived(
		acrisData && dossier && acrisData.bbl === dossier.bbl
			? acrisData.latestMortgage
			: (dossier?.latestMortgage ?? null)
	);

	const isCivicBuilding = $derived(
		Boolean(
			dossier &&
				(/^[WMIQPZYTV]/i.test((dossier.bldgClass || '').trim()) ||
					/public|school|education|religious|church|hospital|park|civic/i.test(dossier.landUseLabel || ''))
		)
	);

	const civicTagLabel = $derived.by(() => {
		const cls = (dossier?.bldgClass || '').trim().toUpperCase();
		if (cls.startsWith('W')) return 'Public School / Educational';
		if (cls.startsWith('M')) return 'Religious Institution';
		if (cls.startsWith('I')) return 'Hospital / Health Facility';
		if (cls.startsWith('Q')) return 'Public Park / Open Space';
		if (cls.startsWith('P')) return 'Cultural / Assembly';
		if (cls.startsWith('Y')) return 'Municipal / Government';
		return 'Civic / Public Facility';
	});

	const isResidentialOnly = $derived(
		Boolean(
			dossier &&
				!dossier.dofUnavailable &&
				dossier.dofHistory.length === 0 &&
				dossier.tenants.length === 0 &&
				(dossier.retailAreaSqft ?? 0) === 0
		)
	);

	// 🏢 Residential Condo / Co-op / Townhouse Unit Roll, Stacking Plan & Unit Sales (non-blocking, 7d server cached)
	let residentialProfile = $state<ResidentialProfile | null>(null);
	let residentialLoading = $state(false);

	const hasResidentialComponent = $derived(
		Boolean(
			dossier &&
				(dossier.unitsRes > 0 ||
					dossier.isCondo ||
					/^[RCDBAS]/i.test((dossier.bldgClass || '').trim()))
		)
	);

	$effect(() => {
		const targetBbl = dossierBbl;
		if (!targetBbl) {
			residentialProfile = null;
			residentialLoading = false;
			return;
		}
		if (untrack(() => residentialProfile?.bbl === targetBbl)) return;

		const cachedR = residentialClientCache.get(targetBbl);
		if (cachedR) {
			residentialProfile = cachedR;
			residentialLoading = false;
			return;
		}

		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;

		let cancelled = false;
		residentialProfile = null;
		residentialLoading = untrack(() => hasResidentialComponent);
		const params = new URLSearchParams({ bbl: targetBbl });
		if (d.bldgClass) params.set('bldgClass', d.bldgClass);
		if (d.unitsRes > 0) params.set('unitsRes', String(d.unitsRes));
		if (d.floors && d.floors > 0) params.set('stories', String(Math.round(d.floors)));

		residentialClientCache
			.getOrFetch(targetBbl, async () => {
				const r = await fetch(`/api/residential?${params.toString()}`);
				return r.ok ? ((await r.json()) as ResidentialProfile) : null;
			})
			.then((res) => {
				if (!cancelled && res?.bbl === targetBbl) {
					residentialProfile = res;
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!cancelled) {
					residentialLoading = false;
				}
			});

		return () => {
			cancelled = true;
		};
	});

	// Always default to the crisp compressed Timeline Highlights view on every building
	let lastTabBbl = '';
	$effect(() => {
		const d = dossier;
		if (!d) return;
		if (d.bbl !== lastTabBbl) {
			lastTabBbl = d.bbl;
			showAllRows = false;
			timelineView = 'highlights';
			timelineFilter = 'all';
			showRawDofTable = false;
			leaseCardForceOpen = false;
			activeTab = 'timeline';
		}
	});

	$effect(() => {
		const targetBbl = dossierBbl;
		if (!targetBbl) {
			xray = null;
			xrayOpen = false;
			return;
		}
		if (untrack(() => xray?.bbl === targetBbl)) return;

		const cachedX = xrayClientCache.get(targetBbl);
		if (cachedX) {
			xray = cachedX;
			xrayOpen = false;
			return;
		}

		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;

		const controller = new AbortController();
		xray = null;
		xrayOpen = false;
		xrayAcris = null;
		xrayAcrisKey = null;
		const params = new URLSearchParams({ bbl: targetBbl, owner: d.ownerName || '' });
		fetch(`/api/landlord-xray?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((res: LandlordXrayResponse | null) => {
				if (!controller.signal.aborted && res?.bbl === targetBbl) {
					xrayClientCache.set(targetBbl, res);
					xray = res;
				}
			})
			.catch(() => {});

		return () => controller.abort();
	});

	$effect(() => {
		const isOpen = xrayOpen;
		const xr = xray;
		if (!isOpen || !xr || xr.totalBuildings < 2) return;
		const bblSet = new Set<string>([xr.bbl]);
		for (const b of xr.buildings ?? []) bblSet.add(b.bbl);
		for (const b of xr.otherBuildings ?? []) bblSet.add(b.bbl);
		const key = [...bblSet].filter((x) => /^[1-5]\d{9}$/.test(x)).sort().slice(0, 35).join(',');
		if (!key) return;
		if (untrack(() => xrayAcrisKey === key && xrayAcris !== null)) return;

		const cached = landlordAcrisClientCache.get(key);
		if (cached) {
			xrayAcris = cached;
			xrayAcrisKey = key;
			return;
		}

		const controller = new AbortController();
		fetch(`/api/landlord-acris?bbls=${encodeURIComponent(key)}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((res: LandlordAcrisResponse | null) => {
				if (!controller.signal.aborted && res) {
					landlordAcrisClientCache.set(key, res);
					xrayAcris = res;
					xrayAcrisKey = key;
				}
			})
			.catch(() => {});

		return () => controller.abort();
	});

	const hasInterestingXray = $derived(Boolean(xray && xray.totalBuildings >= 2));
	const xrayFinancingPosture = $derived(formatPortfolioFinancingPosture(xrayAcris));

	// 🏛️ All-NYC Real Estate Intelligence (SEC EDGAR CMBS, ZAP/ULURP, POPS, Air Rights, Assemblage, Affordable, AEP, Major Fit-Outs)
	const buildingIntelClientCache = new Map<string, BuildingRealEstateIntel>();
	let buildingIntel = $state<BuildingRealEstateIntel | null>(null);

	$effect(() => {
		const targetBbl = dossierBbl;
		if (!targetBbl) {
			buildingIntel = null;
			return;
		}
		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;

		const portfolioBbls = xray?.bbl === targetBbl
			? [
					...(xray.buildings ?? []).map((b) => b.bbl),
					...(xray.otherBuildings ?? []).map((b) => b.bbl)
				]
					.filter((x) => /^[1-5]\d{9}$/.test(x) && x !== targetBbl)
					.slice(0, 12)
			: [];
		const cacheKey = `${targetBbl}:${portfolioBbls.slice(0, 6).sort().join(',')}`;
		const cached = buildingIntelClientCache.get(cacheKey) ?? buildingIntelClientCache.get(`${targetBbl}:`);
		if (cached && (portfolioBbls.length === 0 || buildingIntelClientCache.has(cacheKey))) {
			buildingIntel = cached;
			return;
		}

		const controller = new AbortController();
		const params = new URLSearchParams({
			bbl: targetBbl,
			address: d.address || '',
			bldgClass: d.bldgClass || '',
			bldgArea: String(d.bldgAreaSqft || 0)
		});
		if (portfolioBbls.length > 0) {
			params.set('portfolioBbls', portfolioBbls.join(','));
		}

		fetch(`/api/building-intel?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((res: BuildingRealEstateIntel | null) => {
				if (!controller.signal.aborted && res?.bbl === targetBbl) {
					buildingIntelClientCache.set(cacheKey, res);
					buildingIntel = res;
				}
			})
			.catch(() => {});

		return () => controller.abort();
	});

	const buildingArchetype = $derived(
		dossier
			? classifyBuildingArchetype({
					bldgClass: dossier.bldgClass,
					residentialUnits: dossier.unitsRes,
					commercialUnits: Math.max(0, (dossier.unitsTotal ?? 0) - (dossier.unitsRes ?? 0)),
					officeArea: null,
					retailArea: dossier.retailAreaSqft ?? null,
					bldgArea: dossier.bldgAreaSqft ?? null,
					storefrontCount: dossier.dofHistory?.[0]?.total ?? 0
				})
			: null
	);

	function summarizeRecords(rows: Array<{ label: string; open: boolean; amount?: number }>, cap: number) {
		const byLabel = new Map<string, number>();
		for (const r of rows) {
			const k = (r.label || 'Other').trim();
			byLabel.set(k, (byLabel.get(k) ?? 0) + 1);
		}
		return {
			total: rows.length,
			atLeast: rows.length >= cap,
			open: rows.filter((r) => r.open).length,
			finesTotal: rows.reduce((s, r) => s + (r.amount ?? 0), 0),
			topTypes: [...byLabel.entries()]
				.sort((a, b) => b[1] - a[1])
				.slice(0, 4)
				.map(([label, count]) => ({ label, count }))
		};
	}

	function buildBriefPayload(d: BuildingDossier) {
		const oathMap = new Map<string, { respondent: string; count: number; latestDate: string; sample: string }>();
		for (const oc of d.oathCases.slice(0, 30)) {
			const k = (oc.respondent || '').trim().toLowerCase();
			if (!k) continue;
			const cur = oathMap.get(k);
			if (!cur) {
				oathMap.set(k, {
					respondent: oc.respondent,
					count: 1,
					latestDate: oc.date,
					sample: oc.description
				});
			} else {
				cur.count++;
				if (oc.date > cur.latestDate) cur.latestDate = oc.date;
			}
		}

		const fallbackSf = seg.storefronts.find(
			(sf) => sf.bbl && (sf.bbl.split('.')[0].trim() === d.bbl || (data.initialAliases || []).includes(sf.bbl.split('.')[0].trim()))
		);
		return {
			bbl: d.bbl,
			aliases: data.initialAliases || [],
			address: d.address,
			borough: d.borough,
			zipcode: d.zipcode,
			lat: d.lat ?? fallbackSf?.lat ?? null,
			lng: d.lng ?? fallbackSf?.lng ?? null,
			ownerName: d.ownerName,
			isCondo: d.isCondo,
			yearBuilt: d.yearBuilt,
			floors: d.floors,
			retailAreaSqft: d.retailAreaSqft,
			landUseLabel: d.landUseLabel,
			consecutiveVacantYears: d.consecutiveVacantYears,
			blockContext: blockShareNote?.text || '',
			streetName: seg.streetName,
			between: seg.between,
			dofYears: d.dofHistory.slice(0, 7).map((y) => ({
				year: y.year,
				vacant: y.vacant,
				total: y.total,
				activities: [...new Set(y.units.map((u) => u.activity).filter((a) => a && a !== 'Commercial'))].slice(0, 3),
				leaseExpiries: [...new Set(y.units.map((u) => u.leaseExpiry).filter(Boolean) as string[])].slice(0, 2),
				construction: y.units.some((u) => u.construction),
				units: y.units.map((u) => ({
					address: u.address,
					vacant: u.vacant,
					activity: u.activity
				}))
			})),
			frontageAddresses: buildingFrontages.map((f) => f.display),
			tenants: selectBriefPayloadTenants({
				tenants: d.tenants,
				focusedFrontageCompactKey: focusedFrontage?.compactKey ?? null,
				focusedTenantName: focusedTenant || null,
				limit: 14
			})
				.map((t) => ({
					name: t.name,
					category: t.category,
					source: t.source,
					status: effectiveTenantStatus(t),
					firstDate: t.firstDate,
					lastDate: t.lastDate,
					...(t.address ? { address: t.address } : {}),
					...(t.addresses && t.addresses.length > 0 ? { addresses: t.addresses } : {}),
					...(isAwaitingInspectionDohmh(t) ? { awaitingInspection: true } : {}),
					...(t.healthGrade ? { healthGrade: t.healthGrade, healthGradeDate: t.healthGradeDate } : {}),
					...(t.relocatedTo
						? {
								relocatedTo: {
									address: t.relocatedTo.address,
									distanceM: t.relocatedTo.distanceM,
									kind: t.relocatedTo.kind
								}
							}
						: {})
				})),
			permits: d.permits.slice(0, 6).map((p) => ({
				date: p.date,
				expiredDate: p.expiredDate ?? null,
				jobType: p.jobType,
				workType: p.workType,
				workOnFloor: p.workOnFloor ?? null,
				status: p.status,
				description: p.description,
				estimatedCost: p.estimatedCost ?? null,
				contractor: p.contractor ?? null,
				architect: p.architect ?? null,
				ownerName: p.ownerName ?? null,
				permitAddress: p.permitAddress ?? null,
				isPendingFiling: p.isPendingFiling ?? false
			})),
			oathTop: [...oathMap.values()].sort((a, b) => b.count - a.count).slice(0, 3),
			c311Recent: d.complaints311.slice(0, 3).map((c) => ({
				date: c.date,
				type: c.type,
				descriptor: c.descriptor,
				status: c.status
			})),
			// Totals so the note can't call a lot with dozens of 311 calls or paid tickets a "clean record".
			// The dossier keeps at most 16 of each, so a full list means "16 or more".
			c311Summary: summarizeRecords(
				d.complaints311.map((c) => ({
					label: c.descriptor && c.descriptor !== 'N/A' ? `${c.type}: ${c.descriptor}` : c.type,
					open: !/closed/i.test(c.status || '')
				})),
				16
			),
			oathSummary: summarizeRecords(
				d.oathCases.map((o) => ({
					label: o.description,
					open: !/paid|dismiss|written off|cured/i.test(o.status || ''),
					amount: o.amount ?? 0
				})),
				16
			),
			droppedFiling: d.droppedSignal
				? {
						priorYear: d.droppedSignal.priorYear,
						priorCount: d.droppedSignal.priorCount,
						latestYear: d.droppedSignal.latestYear,
						latestCount: d.droppedSignal.latestCount,
						sampleUnits: d.droppedSignal.priorAddresses.slice(0, 6)
					}
				: null,
			historicDistrict: d.historicDistrict ?? null,
			landmarkName: d.landmarkName ?? null,
			unusedAirRights:
				d.builtFar != null &&
				d.maxAllowedFar != null &&
				d.unusedFarRatio != null &&
				d.unusedFarRatio >= 0.35 &&
				d.maxAllowedFar - d.builtFar >= 1.5
					? `Only ${d.builtFar.toFixed(1)} of ${d.maxAllowedFar.toFixed(1)} allowed FAR built (~${Math.round(d.unusedFarRatio * 100)}% unused air rights — high redevelopment potential)`
					: null,
			lastSale: untrack(() => activeLastSale) ?? d.lastSale ?? null,
			latestMortgage: untrack(() => activeLatestMortgage) ?? d.latestMortgage ?? null,
			acrisHighlights: (untrack(() => activeAcrisItems) || d.acris || [])
				.filter((a) => a.kind === 'lease' || a.kind === 'zoning' || a.kind === 'other')
				.slice(0, 3)
				.map((a) => ({
					date: a.date,
					label: a.label,
					amount: a.amount,
					partySummary: a.partySummary ?? null
				})),
			isResidentialOnly:
				!d.dofUnavailable &&
				d.dofHistory.length === 0 &&
				d.tenants.length === 0 &&
				(d.retailAreaSqft ?? 0) === 0,
			totalStorefrontUnits: Math.max(d.dofHistory[0]?.total ?? 0, buildingFrontages.length),
			activeLeaseListing: (() => {
				const cl = untrack(() => (contextListing?.bbl === d.bbl ? contextListing : null));
				if (!cl || cl.status !== 'for_lease') return null;
				return {
					status: cl.status,
					askingRent: cl.askingRent ?? null,
					monthlyRentUsd: cl.monthlyRentUsd ?? null,
					annualPerSqftUsd: cl.annualPerSqftUsd ?? null,
					groundSqft: cl.specs?.groundSqft ?? null,
					totalSqft: cl.specs?.totalSqft ?? null,
					broker: cl.broker ?? null,
					listingType: cl.specs?.listingType ?? null,
					address: cl.address ?? null
				};
			})(),
			focusAddress: focusedFrontage?.fullDisplay ?? null,
			focusSlug: focusedFrontage?.slug ?? null,
			focusedTenant: focusedTenant || null
		};
	}

	// Auto-run unified web-grounded Field Note / Building Note with 2-phase NDJSON streaming.
	// IMPORTANT:
	// 1. Depend ONLY on primitive keys (`dossierBbl`, `focusedSpaceSlug`, and `activeTenantBriefKey`)
	//    (untracking all other state reads) so streaming updates NEVER abort and re-trigger the effect.
	// 2. Decouple BBL-level lot ground truth (`earlyPlaces` / `lotTruthClientCache`, keyed strictly by BBL)
	//    from per-lens prose (`aiFieldNote` / `fieldNoteClientCache`). Switching tabs on the SAME building
	//    (e.g. Gourmet Deli -> 262 W 15th St -> Whole building) NEVER wipes `livePlaces`, `tenantResolution`,
	//    or `liveReconciliation`!
	$effect(() => {
		const targetBbl = dossierBbl;
		const focusSlug = focusedSpaceSlug;
		const tenantBriefKey = activeTenantBriefKey;
		if (!targetBbl || targetBbl !== bbl) {
			aiFieldNote = null;
			aiFieldLoading = false;
			aiFieldStreaming = false;
			aiFieldVerifying = false;
			earlyPlaces = null;
			return;
		}

		const updateLotTruth = (incoming: {
			places?: BuildingLivePlace[];
			rec?: LiveReconciliation | null;
			resolution?: import('$lib/types').TenantResolutionResult | null;
		}) => {
			const prev =
				untrack(() => (earlyPlaces?.bbl === targetBbl ? earlyPlaces : null)) ??
				lotTruthClientCache.get(targetBbl) ??
				null;
			const nextPlaces = incoming.places && incoming.places.length > 0 ? incoming.places : prev?.places ?? [];
			const nextResolution =
				incoming.resolution !== undefined && incoming.resolution !== null
					? incoming.resolution
					: prev?.resolution ?? null;
			const nextRec = incoming.rec ?? prev?.rec ?? null;
			if (nextPlaces.length > 0 || nextResolution || nextRec) {
				// Avoid redundant reactive writes if lot truth is already identical
				const currentState = untrack(() => earlyPlaces);
				if (
					currentState &&
					currentState.bbl === targetBbl &&
					currentState.places === nextPlaces &&
					currentState.rec === nextRec &&
					currentState.resolution === nextResolution
				) {
					return;
				}
				const merged = {
					bbl: targetBbl,
					places: nextPlaces,
					rec: nextRec,
					resolution: nextResolution
				};
				earlyPlaces = merged;
				lotTruthClientCache.set(targetBbl, merged);
			}
		};

		// Preserve lot-level ground truth when switching tabs on the SAME building;
		// only swap/reset `earlyPlaces` when navigating to a DIFFERENT BBL.
		const currentLot = untrack(() => earlyPlaces);
		if (!currentLot || currentLot.bbl !== targetBbl) {
			const cachedLot = lotTruthClientCache.get(targetBbl);
			if (cachedLot !== currentLot) {
				earlyPlaces = cachedLot ?? null;
			}
		}

		const cacheKey = buildBriefCacheKey(targetBbl, focusSlug, tenantBriefKey);
		const cachedFn = fieldNoteClientCache.get(cacheKey);
		if (cachedFn) {
			if (untrack(() => aiFieldNote !== cachedFn)) {
				aiFieldNote = cachedFn;
			}
			aiFieldLoading = false;
			aiFieldStreaming = false;
			aiFieldVerifying = false;
			updateLotTruth({
				places: cachedFn.livePlaces,
				rec: cachedFn.liveReconciliation ?? null,
				resolution: cachedFn.tenantResolution ?? null
			});
			return;
		}

		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;
		// The DOF lookup failed: a note written from this dossier would describe the storefronts
		// wrongly (and be cached server-side), so skip it until a complete dossier loads.
		if (d.dofUnavailable) {
			aiFieldNote = null;
			aiFieldLoading = false;
			aiFieldStreaming = false;
			aiFieldVerifying = false;
			return;
		}
		const briefPayload = untrack(() => buildBriefPayload(d));
		const initialAliases = untrack(() => data.initialAliases || []);

		const controller = new AbortController();
		aiFieldNote = null;
		aiFieldLoading = true;
		aiFieldStreaming = false;
		aiFieldVerifying = false;

		const handleEvent = (evt: Record<string, unknown>) => {
			if (controller.signal.aborted) return;
			const type = evt.type;
			if (type === 'places') {
				const places = Array.isArray(evt.livePlaces) ? (evt.livePlaces as BuildingLivePlace[]) : [];
				const rec = (evt.preliminaryReconciliation as LiveReconciliation | null | undefined) ?? null;
				const resolution =
					(evt.tenantResolution as import('$lib/types').TenantResolutionResult | null | undefined) ?? null;
				updateLotTruth({ places, rec, resolution });
			} else if (type === 'draft') {
				const summary = typeof evt.summary === 'string' ? evt.summary : '';
				const verdictTag = typeof evt.verdictTag === 'string' ? evt.verdictTag : undefined;
				if (summary || verdictTag) {
					aiFieldStreaming = true;
					aiFieldNote = {
						bbl: targetBbl,
						verdictTag: verdictTag || untrack(() => aiFieldNote?.verdictTag),
						summary,
						citations: [],
						webGrounded: true,
						liveReconciliation: untrack(() => (earlyPlaces?.bbl === targetBbl ? earlyPlaces.rec : null)),
						livePlaces: untrack(() => (earlyPlaces?.bbl === targetBbl ? earlyPlaces.places : undefined)),
						tenantResolution: untrack(() => (earlyPlaces?.bbl === targetBbl ? earlyPlaces.resolution ?? null : null))
					};
				}
			} else if (type === 'verifying') {
				aiFieldVerifying = true;
			} else if (type === 'done' && evt.data && typeof evt.data === 'object') {
				const res = evt.data as {
					configured?: boolean;
					verdictTag?: string;
					summary?: string;
					storyBeats?: BuildingStoryBeat[];
					formerTenants?: ParsedFormerTenant[];
					citations?: Array<{ title: string; url: string }>;
					webGrounded?: boolean;
					liveReconciliation?: LiveReconciliation | null;
					livePlaces?: BuildingLivePlace[];
					tenantResolution?: import('$lib/types').TenantResolutionResult | null;
					listing?: BuildingListingSignal | null;
				};
				aiFieldStreaming = false;
				aiFieldVerifying = false;
				if (res.configured === false) {
					aiConfigured = false;
					return;
				}
				updateLotTruth({
					places: res.livePlaces,
					rec: res.liveReconciliation ?? null,
					resolution: res.tenantResolution ?? null
				});
				if (res.summary) {
					const note: AiBriefState = {
						bbl: targetBbl,
						verdictTag: res.verdictTag,
						summary: res.summary,
						storyBeats: res.storyBeats,
						formerTenants: res.formerTenants,
						citations: res.citations || [],
						webGrounded: Boolean(res.webGrounded),
						liveReconciliation: res.liveReconciliation ?? null,
						livePlaces: res.livePlaces,
						tenantResolution: res.tenantResolution ?? null,
						listing: res.listing ?? null
					};
					fieldNoteClientCache.set(cacheKey, note);
					if (!focusSlug && !tenantBriefKey) {
						const curSrc = liveSignals.liveReconciliations[targetBbl]?.source;
						const isProtected = curSrc === 'user_photo' || curSrc === 'admin';
						if (!isProtected) {
							if (res.liveReconciliation) {
								recordClientReconciliation(res.liveReconciliation);
								for (const a of initialAliases) {
									const aSrc = liveSignals.liveReconciliations[a]?.source;
									if (aSrc !== 'user_photo' && aSrc !== 'admin') {
										recordClientReconciliation({ ...res.liveReconciliation, bbl: a });
									}
								}
							} else {
								clearClientReconciliation(targetBbl);
								for (const a of initialAliases) {
									const aSrc = liveSignals.liveReconciliations[a]?.source;
									if (aSrc !== 'user_photo' && aSrc !== 'admin') {
										clearClientReconciliation(a);
									}
								}
							}
						}
					}
					aiFieldNote = note;
				}
			}
		};

		(async () => {
			try {
				const resp = await fetch('/api/ai/building-brief', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Accept: 'application/x-ndjson, application/json'
					},
					body: JSON.stringify(briefPayload),
					signal: controller.signal
				});
				if (!resp.ok) return;

				const ct = resp.headers.get('content-type') || '';
				if (ct.includes('ndjson') && resp.body) {
					const reader = resp.body.getReader();
					const decoder = new TextDecoder();
					let buf = '';
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						buf += decoder.decode(value, { stream: true });
						let nl: number;
						while ((nl = buf.indexOf('\n')) !== -1) {
							const line = buf.slice(0, nl).trim();
							buf = buf.slice(nl + 1);
							if (!line) continue;
							try {
								handleEvent(JSON.parse(line) as Record<string, unknown>);
							} catch {
								// ignore malformed chunk
							}
						}
					}
					if (buf.trim()) {
						try {
							handleEvent(JSON.parse(buf.trim()) as Record<string, unknown>);
						} catch {
							// ignore
						}
					}
				} else {
					const res = (await resp.json()) as Record<string, unknown>;
					handleEvent({ type: 'done', data: res });
				}
			} catch {
				// ignore abort or transient network error
			} finally {
				if (!controller.signal.aborted) {
					aiFieldLoading = false;
					aiFieldStreaming = false;
					aiFieldVerifying = false;
				}
			}
		})();

		return () => controller.abort();
	});

	function googleMapsPlaceUrl(businessName: string): string {
		const loc = dossier
			? `${businessName}, ${dossier.address}, ${dossier.borough}, NY`
			: `${businessName}, New York, NY`;
		return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`;
	}

	function prefetchDoor(targetBbl: string | undefined) {
		if (!targetBbl) return;
		warmBuilding(targetBbl);
	}

	// Quietly pre-warm the two adjacent sidewalk doors after the current building settles
	// so ← Prev / Next → clicks open fast without competing for Socrata bandwidth.
	$effect(() => {
		const p = prevBuilding?.bbl;
		const n = nextBuilding?.bbl;
		const timer = setTimeout(() => {
			if (p) prefetchDoor(p);
			if (n) prefetchDoor(n);
		}, 900);
		return () => clearTimeout(timer);
	});

	// Keyboard sidewalk walking: ← / → walks door-to-door, ↑ steps back out to the Block elevation
	onMount(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			const tag = (document.activeElement?.tagName || '').toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
			if (document.querySelector('[role="dialog"]')) return;

			if (e.key === 'ArrowLeft' && prevBuilding) {
				e.preventDefault();
				rememberBuildingRoute(prevBuilding.bbl, cluster.id, seg.id);
				goto(buildingHref(prevBuilding.bbl, { address: prevBuilding.address }));
			} else if (e.key === 'ArrowRight' && nextBuilding) {
				e.preventDefault();
				rememberBuildingRoute(nextBuilding.bbl, cluster.id, seg.id);
				goto(buildingHref(nextBuilding.bbl, { address: nextBuilding.address }));
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				rememberBlockRoute(cluster.borough, seg.streetName, seg.between, cluster.id, seg.id);
				goto(currentBlockUrl);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	$effect(() => {
		const targetBbl = bbl;
		const isManualRetry = dossierRetry?.bbl === targetBbl && dossierRetry.nonce > 0;
		let cancelled = false;
		loadError = '';
		showAllRows = false;
		healthSubFilter = 'all';
		unitDrawer = null;
		focusHistoricNonce = 0;

		const applyDossier = (json: BuildingDossier) => {
			fetchedDossier = json;
			activeTab = 'timeline';
			timelineView = 'highlights';
		};

		if (isManualRetry) {
			buildingCache.delete(targetBbl);
			if (untrack(() => fetchedDossier?.bbl === targetBbl)) fetchedDossier = null;
		}

		const cached =
			isManualRetry
				? null
				: ((data.initialDossier?.bbl === targetBbl ? data.initialDossier : null) ??
					buildingCache.get(targetBbl));
		if (cached) {
			if (!cached.dofUnavailable) buildingCache.set(targetBbl, cached);
			if (untrack(() => fetchedDossier !== cached)) applyDossier(cached);
			loading = false;
			return;
		}

		// Drop previous building's fetched object so cold navigation stays on the loading state
		if (untrack(() => fetchedDossier && fetchedDossier.bbl !== targetBbl)) fetchedDossier = null;
		loading = true;
		const aliases = data.initialAliases || [];
		const apiUrl =
			`/api/building?bbl=${encodeURIComponent(targetBbl)}` +
			(aliases.length > 0 ? `&alias=${encodeURIComponent(aliases.join(','))}` : '');

		const fetchDossier = async (): Promise<BuildingDossier | null> => {
			const r = await fetch(apiUrl);
			if (!r.ok) return null;
			return (await r.json()) as BuildingDossier;
		};

		buildingCache
			.getOrFetch(targetBbl, fetchDossier)
			.then(async (json) => {
				// If we joined a failed background prefetch or hit a transient blip, try one clean retry.
				if (!json && !cancelled) {
					json = await buildingCache.getOrFetch(targetBbl, fetchDossier);
				}
				if (cancelled) return;
				if (json && json.bbl === targetBbl) {
					applyDossier(json);
				} else {
					loadError = 'Unable to load building dossier';
				}
			})
			.catch((e) => {
				if (!cancelled) loadError = e?.message || 'Load failed';
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});

		return () => {
			cancelled = true;
		};
	});

	// Populate Prev/Next sidewalk neighbors asynchronously when jumping straight from Search
	$effect(() => {
		const cid = cluster.id;
		const sid = seg.id;
		const targetBbl = bbl;
		const key = `${cid}:${sid}:${targetBbl}`;
		if (data.prevBuilding || data.nextBuilding) return;

		const lotsKey = `${cid}:${sid}`;
		const cachedLots = blockLotsClientCache.get(lotsKey);
		if (cachedLots) {
			const n = _extractDoorNeighbors(cachedLots, targetBbl);
			asyncNeighbors = { key, prev: n.prevBuilding, next: n.nextBuilding };
			return;
		}

		let cancelled = false;
		blockLotsClientCache
			.getOrFetch(lotsKey, async () => {
				const r = await fetch(
					`/api/block-lots?cluster=${encodeURIComponent(cid)}&segment=${encodeURIComponent(sid)}`
				);
				if (!r.ok) return null;
				return (await r.json()) as BlockLotsResponse;
			})
			.then((lots) => {
				if (cancelled || !lots) return;
				const n = _extractDoorNeighbors(lots, targetBbl);
				asyncNeighbors = { key, prev: n.prevBuilding, next: n.nextBuilding };
			})
			.catch(() => {});

		return () => {
			cancelled = true;
		};
	});

	function sourceForNotableSignal(key: string): SourceId {
		if (key.includes('shed')) return 'dob_sheds';
		if (key.includes('lien') || key.includes('abat')) return 'tax_abatements';
		if (key.includes('ll97') || key.includes('energy') || key.includes('facade') || key.includes('ll11')) return 'll84_energy';
		if (key.includes('litig')) return 'hpd_litigation';
		if (key.includes('hpd')) return 'hpd_violations';
		if (key.includes('bedbug')) return 'hpd_bedbugs';
		if (key.includes('dob') || key.includes('swo') || key.includes('stop')) return 'dob_complaints';
		if (key.includes('cannabis') || key.includes('sheriff')) return 'cannabis_enforcement';
		if (key.includes('evict') || key.includes('marshal')) return 'marshal_evictions';
		if (key.includes('safety') || key.includes('crash') || key.includes('vision')) return 'nypd_collisions';
		if (key.includes('rent') || key.includes('stab')) return 'rent_stab';
		return 'dob_systems';
	}

	function moneyFmt(v: number | null): string {
		if (!v) return '—';
		if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
		return `$${Math.round(v).toLocaleString('en-US')}`;
	}

	// 0ms instant preview from local block cache or cluster shard so cold visits never show a blank skeleton
	const instantPreview = $derived.by(() => {
		const initLot = data.initialLot;
		if (initLot) {
			return {
				address: initLot.address,
				lat: initLot.lat,
				lng: initLot.lng,
				meta: `${initLot.floors}F · ${initLot.landUseLabel}`,
				hasExactAddress: true
			};
		}
		const cachedLots = blockLotsClientCache.get(`${cluster.id}:${seg.id}`);
		const allLots = cachedLots ? [...cachedLots.sideA, ...cachedLots.sideB] : [];
		const lotHit = allLots.find(
			(l) => l.bbl === bbl || l.storefronts.some((sf) => (sf.bbl || '').split('.')[0].trim() === bbl)
		);
		if (lotHit) {
			return {
				address: lotHit.address,
				lat: lotHit.lat,
				lng: lotHit.lng,
				meta: `${lotHit.floors}F · ${lotHit.landUseLabel}`,
				hasExactAddress: true
			};
		}
		const sfHit = seg.storefronts.find((sf) => (sf.bbl || '').split('.')[0].trim() === bbl);
		if (sfHit) {
			return {
				address: sfHit.address,
				lat: sfHit.lat,
				lng: sfHit.lng,
				meta: sfHit.vacant ? 'Reported vacant in DOF' : sfHit.activity || 'Storefront',
				hasExactAddress: true
			};
		}
		return {
			address: seg.streetName,
			lat: seg.center[1],
			lng: seg.center[0],
			meta: seg.between,
			hasExactAddress: false
		};
	});

	const ssrDossier = $derived(dossier);
	const rawSpaceParam = $derived(page.url.searchParams.get('space') || '');
	const focusedTenant = $derived((page.url.searchParams.get('tenant') || '').trim().slice(0, 80));

	function clearFocusedTenant() {
		const url = new URL(page.url);
		url.searchParams.delete('tenant');
		goto(`${url.pathname}${url.search}`, { replaceState: true, noScroll: true, keepFocus: true });
	}

	function selectFocusedTenant(name: string | null) {
		const url = new URL(page.url);
		if (name) {
			url.searchParams.set('tenant', name);
		} else {
			url.searchParams.delete('tenant');
		}
		goto(`${url.pathname}${url.search}`, { replaceState: true, noScroll: true, keepFocus: true });
	}
	const activePermitDoorways = $derived.by(() => {
		if (!ssrDossier?.permits?.length) return [] as string[];
		const work = selectActiveStorefrontWork(ssrDossier.permits, null);
		return (work?.permits ?? [])
			.map((p) => p.permitAddress)
			.filter((a): a is string => Boolean(a));
	});

	const buildingFrontages = $derived.by(() => {
		if (!ssrDossier) return [];
		// Include operational ground-floor Google Places addresses directly (acyclic wrt spaceLedger/mergedTenants)
		// so clicking a Places-discovered doorway tab (?space=58-gansevoort-st) resolves cleanly.
		const placeStubs: BuildingTenantItem[] = activeLivePlaces
			.filter(
				(p) =>
					p.businessStatus === 'OPERATIONAL' &&
					Boolean(p.formattedAddress) &&
					isRealGroundFloorPlace(p)
			)
			.map((p) => {
				const shortAddr = String(p.formattedAddress || '').split(',')[0].trim();
				return {
					name: p.name,
					category: p.primaryType || 'Storefront',
					source: 'GOOGLE_PLACES' as const,
					status: 'active' as const,
					firstDate: null,
					lastDate: null,
					inspections: 0,
					address: shortAddr || null,
					...(shortAddr ? { addresses: [shortAddr] } : {})
				};
			});
		return extractBuildingFrontages({
			primaryAddress: ssrDossier.address,
			dofHistory: ssrDossier.dofHistory,
			closingSignal,
			openingSignal,
			tenants: [...ssrDossier.tenants, ...placeStubs],
			permitAddresses: activePermitDoorways
		});
	});

	// Pre-Places city-only ledger (depends ONLY on ssrDossier + signals, never on livePlaces)
	// so ?tenant=Pastis or ?tenant=Dame resolves its doorway synchronously on frame 0 without
	// any mid-load URL rewrite or aborted Field Note stream.
	const prePlacesCityLedger = $derived.by(() => {
		if (!ssrDossier) return null;
		const cityTenants = ssrDossier.tenants.map((t) => ({
			...t,
			status: effectiveTenantStatus(t)
		}));
		return buildBuildingSpaceLedger({
			primaryAddress: ssrDossier.address,
			dofHistory: ssrDossier.dofHistory,
			activeTenants: cityTenants.filter((t) => t.status === 'active'),
			recentTenants: cityTenants.filter((t) => t.status === 'recent'),
			formerTenants: cityTenants.filter((t) => t.status === 'former'),
			closingSignal,
			openingSignal
		});
	});

	const focusedFrontage = $derived.by(() => {
		const resolved = resolveFocusedFrontage(buildingFrontages, rawSpaceParam);
		if (resolved) return resolved;
		// When landing from a business search (?tenant=Pastis, ?tenant=Dame) without ?space=,
		// resolve its exact non-primary doorway synchronously so both search entry paths match.
		if (!rawSpaceParam && focusedTenant && prePlacesCityLedger?.isMultiSpace) {
			const autoSpace = findSpaceForTenant(prePlacesCityLedger, focusedTenant);
			if (autoSpace) return autoSpace.frontage;
		}
		if (!rawSpaceParam || !ssrDossier) return null;
		const cleanSlug = rawSpaceParam.trim().toLowerCase();
		// If ?space= matches the building's primary frontage slug (including Queens hyphenated house numbers
		// like 82-15-roosevelt-ave), it is the primary doorway — never parse hyphens into fake spaces!
		const normPrimary = normalizeFrontageAddress(ssrDossier.address);
		if (
			(normPrimary && normPrimary.slug === cleanSlug) ||
			buildingFrontages.some((f) => f.isPrimary && f.slug === cleanSlug)
		) {
			return null;
		}
		// Only allow SSR/pre-hydration fallback before client liveSignals (carrying Marshal eviction doorways) load
		if (liveSignals.loadedClosings) return null;
		const queensPreserved = rawSpaceParam.replace(/^(\d+-\d+)-/, '$1 ').replace(/-/g, ' ');
		const normParam =
			normalizeFrontageAddress(queensPreserved) ||
			normalizeFrontageAddress(rawSpaceParam.replace(/-/g, ' '));
		if (normParam && (!normPrimary || normParam.compactKey !== normPrimary.compactKey)) {
			return {
				...normParam,
				isPrimary: false,
				dofYearsSeen: [],
				latestDofVacant: null,
				hasMarshalEviction: false,
				marshalDate: null,
				marshalDetail: null
			};
		}
		return null;
	});

	// Primitive string derivation breaks the reactive cycle between `focusedFrontage` (object depending
	// on `buildingFrontages` -> `activeLivePlaces` -> `earlyPlaces`) and the Field Note `$effect`
	// which updates `earlyPlaces` (prevents Svelte 5 `effect_update_depth_exceeded` 23s client freezes!).
	const focusedSpaceSlug = $derived(focusedFrontage?.slug ?? '');

	const isFocusedCornerDifferentStreet = $derived.by(() => {
		if (!focusedFrontage || !ssrDossier) return false;
		const primary =
			buildingFrontages.find((f) => f.isPrimary) ?? normalizeFrontageAddress(ssrDossier.address);
		return Boolean(primary && focusedFrontage.compactStreetKey !== primary.compactStreetKey);
	});

	function selectSpaceFrontage(slug: string | null) {
		const url = new URL(page.url);
		if (slug) {
			url.searchParams.set('space', slug);
			// Clear ?tenant= if switching to a different space that doesn't match that tenant
			const curTenant = url.searchParams.get('tenant');
			if (curTenant && spaceLedger) {
				const targetSpace = spaceLedger.spaces.find((s) => s.frontage.slug === slug);
				const hasMatch =
					targetSpace &&
					[...targetSpace.activeTenants, ...targetSpace.recentTenants, ...targetSpace.formerTenants].some((t) =>
						tenantNamesMatch(t.name, curTenant)
					);
				if (!hasMatch) url.searchParams.delete('tenant');
			}
		} else {
			url.searchParams.delete('space');
			url.searchParams.delete('tenant');
		}
		goto(`${url.pathname}${url.search}`, { replaceState: true, noScroll: true, keepFocus: true });
	}

	function selectStorefrontTarget(spaceSlug: string | null, tenantName: string | null) {
		const url = new URL(page.url);
		if (spaceSlug) url.searchParams.set('space', spaceSlug);
		else url.searchParams.delete('space');
		if (tenantName) url.searchParams.set('tenant', tenantName);
		else url.searchParams.delete('tenant');
		goto(`${url.pathname}${url.search}`, { replaceState: true, noScroll: true, keepFocus: true });
	}

	// Pre-Places tenant scope (depends ONLY on ssrDossier + URL params, NEVER on aiFieldNote/livePlaces)
	// so SSR title/meta and the Field Note $effect get a stable scope without reactive loops.
	const prePlacesTenantScope = $derived.by(() => {
		if (!ssrDossier || !focusedTenant || !prePlacesCityLedger) return null;
		const cityFocusedSpace = focusedFrontage
			? prePlacesCityLedger.spaces.find(
					(s) =>
						s.frontage.compactKey === focusedFrontage.compactKey ||
						s.frontage.slug === focusedFrontage.slug
				) ?? null
			: null;
		return resolveFocusedTenantScope({
			focusedTenant,
			ledger: prePlacesCityLedger,
			focusedSpace: cityFocusedSpace,
			latestDofTotal: ssrDossier.dofHistory[0]?.total ?? 0
		});
	});
	const activeTenantBriefKey = $derived(prePlacesTenantScope?.active ? prePlacesTenantScope.key : '');

	const baseAddressTitle = $derived(
		focusedFrontage?.fullDisplay || ssrDossier?.address || instantPreview.address || `BBL ${bbl}`
	);
	const displayTitle = $derived(
		prePlacesTenantScope?.active ? prePlacesTenantScope.displayName : baseAddressTitle
	);
	const currentBlockUrl = $derived(
		blockHref({
			borough: cluster.borough,
			streetName: seg.streetName,
			between: seg.between
		})
	);
	const currentClusterUrl = $derived(clusterHref(cluster));
	const ogUrl = $derived(
		`https://nycstorefront.com${buildingHref(bbl, {
			address: ssrDossier?.address || (instantPreview.hasExactAddress ? instantPreview.address : ''),
			space: focusedFrontage?.slug || null
		})}`
	);
	const ogImageUrl = $derived.by(() => {
		const addr = ssrDossier?.address || (instantPreview.hasExactAddress ? instantPreview.address : '');
		const boro = ssrDossier?.borough || cluster.borough;
		const zip = ssrDossier?.zipcode || '';
		const lat = ssrDossier?.lat ?? instantPreview.lat;
		const lng = ssrDossier?.lng ?? instantPreview.lng;
		const params = new URLSearchParams();
		if (ssrDossier?.streetViewPanoId) {
			params.set('pano', ssrDossier.streetViewPanoId);
		}
		if (ssrDossier?.streetViewHeading != null && Number.isFinite(ssrDossier.streetViewHeading)) {
			params.set('heading', String(ssrDossier.streetViewHeading));
		}
		if (ssrDossier?.streetViewPitch != null && Number.isFinite(ssrDossier.streetViewPitch)) {
			params.set('pitch', String(ssrDossier.streetViewPitch));
		}
		if (addr && !addr.startsWith('BBL ')) {
			params.set('address', formatStreetViewAddress(addr, boro, zip));
		}
		if (lat != null && lng != null) {
			params.set('lat', String(lat));
			params.set('lng', String(lng));
		}
		if (params.has('pano') || params.has('address')) {
			return `https://nycstorefront.com/api/streetview?${params.toString()}`;
		}
		return 'https://nycstorefront.com/og-card.png';
	});
	const ogDescription = $derived.by(() => {
		const latest = ssrDossier?.dofHistory[0];
		const boro = ssrDossier?.borough || cluster.borough;
		const blockCtx = `${seg.streetName} (${seg.between}), ${boro}`;
		if (focusedFrontage && ssrDossier?.address) {
			const relLabel = isFocusedCornerDifferentStreet ? 'corner of' : 'part of';
			return `${focusedFrontage.fullDisplay} (${relLabel} ${ssrDossier.address}) · ${blockCtx} · Storefront history, former tenants, permits & live status.`;
		}
		if (latest && latest.total > 0) {
			const statusBit =
				latest.vacant > 0
					? `${latest.vacant} of ${latest.total} storefronts empty`
					: `All ${latest.total} ${latest.total === 1 ? 'storefront' : 'storefronts'} open`;
			return `${statusBit} · ${blockCtx} · 2019–${latest.year} storefront history, permits, deeds & live status.`;
		}
		if (ssrDossier?.landUseLabel) {
			return `${ssrDossier.landUseLabel} · ${blockCtx} · NYC property records, sales, permits & building history.`;
		}
		return `${blockCtx} · NYC storefront occupancy history (2019–2025), ownership, permits & deeds.`;
	});
	const cityRecordUrl = $derived(
		`https://a856-cityrecord.nyc.gov/Search?Keyword=${encodeURIComponent(dossier?.address || bbl)}`
	);
	const nycBisUrl = $derived(
		`https://a810-bisweb.nyc.gov/bisweb/PropertyBrowseByBBLServlet?allborough=${bbl[0]}&allblock=${parseInt(bbl.slice(1, 6), 10)}&alllot=${parseInt(bbl.slice(6, 10), 10)}`
	);
	const acrisSearchUrl = 'https://a836-acris.nyc.gov/DS/DocumentSearch/BBL';

	// Current storefront status summary
	const currentStatus = $derived.by(() => {
		if (!dossier) return null;
		const latest = dossier.dofHistory[0];
		if (!latest) return { tone: 'neutral', label: dossier.landUseLabel };
		const sinceYr =
			dossier.consecutiveVacantYears >= 2
				? dossier.dofHistory[dossier.consecutiveVacantYears - 1]?.year ?? null
				: null;
		if (latest.vacant > 0 && latest.occupied === 0) {
			if (dossier.consecutiveVacantYears >= 3) {
				return {
					tone: 'chronic',
					label: sinceYr
						? `Empty ${dossier.consecutiveVacantYears} yrs · since ${sinceYr}`
						: `Empty ${dossier.consecutiveVacantYears} yrs`
				};
			}
			return {
				tone: 'vacant',
				label:
					dossier.consecutiveVacantYears >= 2
						? `Vacant ${dossier.consecutiveVacantYears} yrs`
						: `Vacant (${latest.vacant}/${latest.total})`
			};
		}
		if (latest.vacant > 0) {
			return {
				tone: dossier.consecutiveVacantYears >= 3 ? 'chronic' : 'mixed',
				label:
					dossier.consecutiveVacantYears >= 3
						? `${latest.vacant}/${latest.total} Vacant · ${dossier.consecutiveVacantYears}y`
						: `${latest.vacant}/${latest.total} Vacant`
			};
		}
		return { tone: 'open', label: `${latest.occupied} Open` };
	});

	// Detect recurring OATH respondent (e.g., "POP-UP VINTAGE CLOTHING" cited 5 times outside The Ginger Man!)
	const notableEnforcement = $derived.by(() => {
		if (!dossier || dossier.oathCases.length === 0) return null;
		const counts = new Map<string, { raw: string; count: number; latestDate: string }>();
		for (const oc of dossier.oathCases) {
			const clean = (oc.respondent || '').trim();
			if (!clean || clean.length < 4) continue;
			const key = clean.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (!key) continue;
			const prev = counts.get(key);
			if (!prev) counts.set(key, { raw: clean, count: 1, latestDate: oc.date });
			else {
				prev.count++;
				if (oc.date > prev.latestDate) prev.latestDate = oc.date;
			}
		}
		const top = [...counts.values()].sort((a, b) => b.count - a.count)[0];
		if (!top || top.count < 2) return null;
		const pretty = top.raw
			.toLowerCase()
			.replace(/(^|[\s\-/&])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
		return { name: pretty, count: top.count, latestDate: top.latestDate };
	});

	// Plain-English auto-synthesized "What's Happening Here" summary
	const storyLines = $derived.by(() => {
		if (!dossier) return [];
		const lines: string[] = [];

		// 1. Physical & vacancy headline
		const descParts = [
			dossier.floors ? `${dossier.floors}-story` : null,
			dossier.landUseLabel.toLowerCase(),
			dossier.yearBuilt ? `built in ${dossier.yearBuilt}` : null
		].filter(Boolean);
		const retailPart = dossier.retailAreaSqft ? ` with ${numFmt(dossier.retailAreaSqft)} sq ft of retail` : '';

		const latest = dossier.dofHistory[0];
		if (dossier.consecutiveVacantYears >= 2 && latest) {
			const sinceYr = dossier.dofHistory[dossier.consecutiveVacantYears - 1]?.year;
			lines.push(
				`Reported vacant in ${dossier.consecutiveVacantYears} consecutive NYC DOF filings${sinceYr ? ` (since ${sinceYr})` : ''} — ${descParts.join(' ')}${retailPart}.`
			);
		} else if (latest && latest.vacant > 0) {
			lines.push(
				`${latest.vacant} of ${latest.total} ground-floor ${latest.total === 1 ? 'unit' : 'units'} reported empty in ${latest.year} — ${descParts.join(' ')}${retailPart}.`
			);
		} else if (latest && latest.occupied > 0) {
			lines.push(
				`All ${latest.occupied} registered commercial ${latest.occupied === 1 ? 'unit' : 'units'} reported occupied in ${latest.year} — ${descParts.join(' ')}${retailPart}.`
			);
		} else {
			lines.push(`${descParts.join(' ').replace(/^[a-z]/, (c) => c.toUpperCase())}${retailPart}.`);
		}

		// 2. Lease expiry & construction / renovation clues ("Why is this empty or active?")
		const allUnitsChrono = dossier.dofHistory; // sorted newest first
		const latestVacantLease = allUnitsChrono
			.flatMap((y) => y.units.filter((u) => u.vacant && u.leaseExpiry).map((u) => u.leaseExpiry!))
			.sort((a, b) => b.localeCompare(a))[0];
		const latestActiveLease = allUnitsChrono
			.flatMap((y) => y.units.filter((u) => !u.vacant && u.leaseExpiry).map((u) => u.leaseExpiry!))
			.sort((a, b) => b.localeCompare(a))[0];
		const hasLatestConstruction = Boolean(latest?.units.some((u) => u.construction));

		const recentPermit = dossier.permits[0];
		const recentPermitYr = recentPermit?.date
			? parseInt(
					recentPermit.date.slice(-4).match(/^\d{4}$/)
						? recentPermit.date.slice(-4)
						: recentPermit.date.slice(0, 4),
					10
				) || 0
			: 0;

		if (latest && latest.vacant > 0) {
			const clueParts: string[] = [];
			if (latestVacantLease) {
				clueParts.push(`Last lease ended ${formatMonthYear(latestVacantLease)}`);
			}
			if (hasLatestConstruction || recentPermitYr >= 2024) {
				const pLabel = recentPermit
					? explainPermitType(recentPermit.jobType, recentPermit.workType).toLowerCase()
					: 'renovation';
				clueParts.push(
					recentPermitYr >= 2024
						? `${recentPermitYr} ${pLabel} permit on file — possible active build-out`
						: 'construction reported on storefront filing'
				);
			} else if (dossier.consecutiveVacantYears >= 2) {
				clueParts.push('no recent renovation permits on file');
			}
			if (clueParts.length > 0) {
				const joined = clueParts.join('; ');
				lines.push(`${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`);
			}
		} else if (latest && latest.occupied > 0 && latestActiveLease && latestActiveLease >= '2026-01-01') {
			lines.push(`Reported commercial lease runs through ${formatMonthYear(latestActiveLease)}.`);
		}

		// 3. Named tenant / prior activity + enforcement clues
		const priorOccupied = dossier.dofHistory.find((y) => y.occupied > 0);
		const priorAct = priorOccupied?.units.find((u) => !u.vacant && u.activity !== 'Commercial')?.activity;
		if (dossier.tenants.length > 0) {
			const names = dossier.tenants.slice(0, 2).map((t) => `${t.name} (${t.category})`);
			const verb =
				latest && latest.vacant > 0 && latest.occupied === 0
					? 'Most recently listed in city records under'
					: 'Registered city businesses include';
			lines.push(`${verb} ${names.join(' and ')}.`);
		} else if (latest && latest.vacant > 0 && priorAct) {
			lines.push(`Prior to going dark, city filings listed ${priorAct} here (${priorOccupied?.year}).`);
		}

		if (notableEnforcement) {
			lines.push(
				`City tickets cite "${notableEnforcement.name}" ${notableEnforcement.count} times through ${formatMonthYear(notableEnforcement.latestDate)}.`
			);
		} else if (recentPermit?.date && !(latest && latest.vacant > 0 && recentPermitYr >= 2024)) {
			lines.push(
				`Latest building permit was issued in ${recentPermitYr || recentPermit.date} (${explainPermitType(recentPermit.jobType, recentPermit.workType)}).`
			);
		}

		return lines;
	});

	// 1-line "Share of the Block" plain-English context callout (adapts to live post-DOF status!)
	const blockShareNote = $derived.by(() => {
		if (!dossier || seg.total === 0) return null;
		const latest = dossier.dofHistory[0];
		if (!latest || latest.total === 0) return null;
		const blkPct = pct(seg.rate, 0);
		const dofYr = liveReconciliation?.dofYear || latest.year || latestDofYear;

		if (liveReconciliation?.status === 'reopened' && latest.vacant > 0 && seg.vacant > 0) {
			const cappedVac = Math.min(latest.vacant, seg.vacant);
			if (cappedVac === seg.vacant && seg.vacant === 1) {
				return {
					tone: 'better' as const,
					text: `Was the only empty storefront on this block of ${seg.streetName} in DOF ${dofYr} (1 of ${seg.total}) — now filled.`
				};
			}
			if (cappedVac === seg.vacant) {
				return {
					tone: 'better' as const,
					text: `Accounted for all ${seg.vacant} empty storefronts on this block of ${seg.streetName} in DOF ${dofYr} — now reopened.`
				};
			}
			return {
				tone: 'better' as const,
				text: `Was ${cappedVac} of the ${seg.vacant} empty storefronts on this block of ${seg.streetName} in DOF ${dofYr} — now filled.`
			};
		}

		if (
			(liveReconciliation?.status === 'demolished' ||
				liveReconciliation?.status === 'redevelopment') &&
			latest.vacant > 0 &&
			seg.vacant > 0
		) {
			const cappedVac = Math.min(latest.vacant, seg.vacant);
			const suffix =
				liveReconciliation.status === 'demolished'
					? 'since demolished for new construction'
					: 'slated for redevelopment';
			if (cappedVac === seg.vacant && seg.vacant === 1) {
				return {
					tone: 'slate' as const,
					text: `Was the only storefront flagged vacant on this block of ${seg.streetName} in DOF ${dofYr} (1 of ${seg.total}) — ${suffix}.`
				};
			}
			if (cappedVac === seg.vacant) {
				return {
					tone: 'slate' as const,
					text: `Accounted for all ${seg.vacant} storefronts flagged vacant on this block of ${seg.streetName} in DOF ${dofYr} — ${suffix}.`
				};
			}
			return {
				tone: 'slate' as const,
				text: `Accounted for ${cappedVac} of the ${seg.vacant} storefronts flagged vacant on this block in DOF ${dofYr} — ${suffix}.`
			};
		}

		if (isEvictionReopened) {
			const spaceText = partialEvictionInfo.evictedSpace
				? ` at ${partialEvictionInfo.evictedSpace}`
				: focusedFrontage
					? ` at ${focusedFrontage.display}`
					: '';
			const evDate = closingSignal?.date || focusedFrontage?.marshalDate;
			return {
				tone: 'better' as const,
				text: `Storefront${spaceText} has re-leased since the ${evDate ? formatMonthYear(evDate) : 'prior'} City Marshal lockout.`
			};
		}

		if (closingSignal?.kind === 'evicted' && partialEvictionInfo.isPartial && latest.vacant === 0) {
			const spaceText = partialEvictionInfo.evictedSpace
				? ` at ${partialEvictionInfo.evictedSpace}`
				: ' on one storefront space';
			return {
				tone: 'mixed' as const,
				text: `City Marshal commercial lockout recorded${spaceText}; other storefront(s) on this lot remain active.`
			};
		}

		if (liveReconciliation?.status === 'closed' && latest.vacant === 0) {
			if (closingSignal?.kind === 'evicted') {
				return {
					tone: 'worse' as const,
					text: `City Marshal commercial lockout recorded on this block of ${seg.streetName} since DOF ${dofYr}.`
				};
			}
			return {
				tone: 'worse' as const,
				text: `Was reported open on this block of ${seg.streetName} in DOF ${dofYr} — now confirmed closed.`
			};
		}

		if (latest.vacant > 0 && seg.vacant > 0) {
			const cappedVac = Math.min(latest.vacant, seg.vacant);
			if (cappedVac === seg.vacant && seg.vacant === 1) {
				return {
					tone: 'worse' as const,
					text: `This is the only empty storefront on this block of ${seg.streetName} (1 of ${seg.total}).`
				};
			}
			if (cappedVac === seg.vacant) {
				return {
					tone: 'worse' as const,
					text: `Accounts for all ${seg.vacant} empty storefronts on this block of ${seg.streetName}.`
				};
			}
			return {
				tone: 'mixed' as const,
				text: `Accounts for ${cappedVac} of the ${seg.vacant} empty storefronts on this block (${blkPct} of ${seg.streetName} is vacant).`
			};
		}

		if (latest.vacant === 0 && seg.vacant > 0) {
			return {
				tone: 'better' as const,
				text: `Fully leased here, while ${seg.vacant} of ${seg.total} storefronts (${blkPct}) on this block of ${seg.streetName} are empty.`
			};
		}

		return {
			tone: 'better' as const,
			text: `Fully leased on a fully leased block (0 of ${seg.total} empty on ${seg.streetName}).`
		};
	});

	const zoningPlain = $derived(explainZoning(dossier?.zoning));
	const bldgClassPlain = $derived(explainBldgClass(dossier?.bldgClass));

	const latestDofYear = $derived.by(() => {
		const metaYr =
			data.clustersData.meta.latestDofYear ??
			data.clustersData.meta.dofHistory?.[data.clustersData.meta.dofHistory.length - 1]?.year ??
			2025;
		const histMax = (dossier?.dofHistory ?? []).reduce((m, h) => Math.max(m, h.year), metaYr);
		return histMax;
	});

	const droppedUnitSummary = $derived.by(() => {
		const ds = dossier?.droppedSignal;
		if (!ds) return null;

		const rawAddrs = ds.priorAddresses || [];
		const shortUnits = rawAddrs
			.map((addr) => {
				const commaIdx = addr.indexOf(',');
				if (commaIdx !== -1) {
					const after = addr.slice(commaIdx + 1).trim();
					if (after.length >= 2) return after;
				}
				return addr.trim();
			})
			.filter(Boolean);

		const uniqueShort = [...new Set(shortUnits)].sort((a, b) =>
			a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
		);

		const upperSuiteCount = rawAddrs.filter((a) =>
			/\b(?:suite|ste|floor|fl|room|rm|lobby|apt|unit|mezz|cellar|bsmt)\b/i.test(a)
		).length;
		const mostlySuites = rawAddrs.length >= 2 && upperSuiteCount / rawAddrs.length >= 0.5;

		if (ds.latestCount === 0) {
			return {
				tag: `NO ${ds.latestYear} FILING`,
				headline: `0 spaces reported in ${ds.latestYear} (was ${ds.priorCount} in ${ds.priorYear})`,
				why: 'Either no longer retail or left off the landlord’s annual tax filing.',
				units: uniqueShort
			};
		}

		return {
			tag: 'FEWER UNITS FILED',
			headline: `${ds.latestCount} ${ds.latestCount === 1 ? 'space' : 'spaces'} reported in ${ds.latestYear} vs. ${ds.priorCount} in ${ds.priorYear}`,
			why: mostlySuites
				? 'Mostly upper-floor or interior suites stopped being listed on the storefront roll.'
				: 'Usually means spaces were combined, converted off-retail, or left off the latest filing.',
			units: uniqueShort
		};
	});

	const openingSignal = $derived.by(() => {
		const cleanBbl = (dossier?.bbl || '').split('.')[0].trim();
		if (!cleanBbl) return null;
		const map = liveSignals.openings?.byBbl;
		if (!map) return null;
		if (map[cleanBbl]) return map[cleanBbl];
		for (const a of data.initialAliases || []) {
			if (map[a]) return map[a];
		}
		return null;
	});

	const closingSignal = $derived.by(() => {
		const cleanBbl = (dossier?.bbl || '').split('.')[0].trim();
		if (!cleanBbl) return null;
		const map = liveSignals.closings?.byBbl;
		if (!map) return null;
		if (map[cleanBbl]) return map[cleanBbl];
		for (const a of data.initialAliases || []) {
			if (map[a]) return map[a];
		}
		return null;
	});

	const activeLivePlaces = $derived.by<BuildingLivePlace[]>(() => {
		if (earlyPlaces && earlyPlaces.bbl === dossier?.bbl && earlyPlaces.places.length) {
			return earlyPlaces.places;
		}
		if (aiFieldNote && aiFieldNote.bbl === dossier?.bbl && aiFieldNote.livePlaces?.length) {
			return aiFieldNote.livePlaces;
		}
		return [];
	});

	const activeTenantResolution = $derived.by<import('$lib/types').TenantResolutionResult | null>(() => {
		if (earlyPlaces && earlyPlaces.bbl === dossier?.bbl && earlyPlaces.resolution) {
			return earlyPlaces.resolution;
		}
		if (aiFieldNote && aiFieldNote.bbl === dossier?.bbl && aiFieldNote.tenantResolution) {
			return aiFieldNote.tenantResolution;
		}
		return null;
	});

	const aiVerdictSaysOpen = $derived(
		Boolean(
			aiFieldNote &&
				aiFieldNote.bbl === dossier?.bbl &&
				/^(?:now\s+open|open\s*&\s*busy|reopened|newly\s+open)$/i.test(
					(aiFieldNote.verdictTag || '').trim()
				)
		)
	);

	const liveReconciliation = $derived.by<LiveReconciliation | null>(() => {
		const cleanBbl = (dossier?.bbl || '').split('.')[0].trim();
		if (!cleanBbl) return null;

		const pickCandidate = (): LiveReconciliation | null => {
			if (aiFieldNote && aiFieldNote.bbl === dossier?.bbl && aiFieldNote.liveReconciliation) {
				return aiFieldNote.liveReconciliation;
			}
			if (earlyPlaces && earlyPlaces.bbl === dossier?.bbl && earlyPlaces.rec) {
				return earlyPlaces.rec;
			}
			const merged = getMergedLiveReconciliations(liveSignals.liveReconciliations);
			if (merged[cleanBbl]) return merged[cleanBbl];
			for (const a of data.initialAliases || []) {
				if (merged[a]) return merged[a];
			}
			// If a post-DOF closing/eviction occurred, but live Field Note explicitly confirms "Now open",
			// reconcile to reopened instead of falling back to stale "closed".
			if (aiVerdictSaysOpen && (closingSignal || focusedFrontage?.hasMarshalEviction)) {
				return {
					bbl: cleanBbl,
					status: 'reopened',
					businessName: 'Re-leased storefront',
					source: 'live_web',
					verifiedAt: '',
					dofYear: latestDofYear
				};
			}
			if (
				openingSignal?.kind === 'reopened' ||
				openingSignal?.kind === 'demolished' ||
				openingSignal?.kind === 'redevelopment'
			) {
				return {
					bbl: cleanBbl,
					status: openingSignal.kind,
					businessName: openingSignal.label,
					rating: openingSignal.rating ?? null,
					reviewCount: openingSignal.reviewCount ?? null,
					source: openingSignal.kind === 'reopened' ? 'google_places' : 'dob_permit',
					verifiedAt: openingSignal.placesCheckedAt || openingSignal.date || '',
					dofYear: latestDofYear
				};
			}
			if (closingSignal) {
				return {
					bbl: cleanBbl,
					status: 'closed',
					businessName: closingSignal.label,
					source: 'live_web',
					verifiedAt: closingSignal.date || '',
					dofYear: latestDofYear
				};
			}
			return null;
		};

		const rec = pickCandidate();
		if (!rec) return null;

		// Guardrail: on mixed buildings (where >=1 storefront was already open in DOF),
		// an already-existing tenant (e.g. Tía Pol / Tia Pol) is not a "reopening" of the vacant unit.
		const latest = dossier?.dofHistory[0];
		if (
			rec.status === 'reopened' &&
			rec.source === 'google_places' &&
			latest &&
			latest.occupied > 0 &&
			latest.vacant > 0 &&
			rec.businessName
		) {
			const fold = (s: string) =>
				s
					.normalize('NFD')
					.replace(/[\u0300-\u036f]/g, '')
					.toLowerCase()
					.replace(/[^a-z0-9]/g, '');
			const recKey = fold(rec.businessName);
			const alreadyKnown = (dossier?.tenants || []).some((t) => {
				const tk = fold(t.name);
				return tk.length >= 3 && (tk === recKey || tk.includes(recKey) || recKey.includes(tk));
			});
			if (alreadyKnown) return null;
		}
		return rec;
	});

	const liveOperationalRetail = $derived.by(() =>
		activeLivePlaces.filter((p) =>
			isPlaceVerifiedGroundFloor(p, activeTenantResolution, isRealGroundFloorPlace)
		)
	);

	// Detect an operational storefront operating directly at the Marshal-evicted doorway (e.g. Compadre Flower Shop
	// at 262 W 15th St) so the eviction badge reconciles immediately when Places arrive, without letting an
	// unrelated corner tenant (e.g. Gourmet Deli at 100 8th Ave) falsely clear a still-empty evicted side door.
	const evictedFrontage = $derived(
		buildingFrontages.find((f) => f.hasMarshalEviction) ??
			(focusedFrontage?.hasMarshalEviction ? focusedFrontage : null)
	);

	const liveTenantAtEvictedDoor = $derived.by(() => {
		if (!evictedFrontage || buildingFrontages.length === 0) return null;
		const hit = liveOperationalRetail.find((p) => {
			if (!p.formattedAddress) return false;
			const m = matchAddressToFrontage(p.formattedAddress, buildingFrontages);
			return m?.compactKey === evictedFrontage.compactKey;
		});
		return hit ? cleanPlaceDisplayName(hit.name) || hit.name : null;
	});

	const isEvictionReopened = $derived(
		Boolean(
			(focusedFrontage?.hasMarshalEviction || closingSignal?.kind === 'evicted') &&
				(Boolean(liveTenantAtEvictedDoor) ||
					liveReconciliation?.status === 'reopened' ||
					(Boolean(focusedFrontage?.hasMarshalEviction) && aiVerdictSaysOpen))
		)
	);

	const reopenedSpaceBizName = $derived.by(() => {
		if (!isEvictionReopened) return '';
		if (liveTenantAtEvictedDoor) return liveTenantAtEvictedDoor;
		const name = (liveReconciliation?.businessName || '').trim();
		if (
			liveReconciliation?.status === 'reopened' &&
			name &&
			!/^(?:re-?leased|open)\s+storefront$/i.test(name)
		) {
			return cleanPlaceDisplayName(name) || name;
		}
		return '';
	});

	const partialEvictionInfo = $derived.by(() =>
		detectPartialMarshalEviction({
			closingSignal,
			buildingAddress: dossier?.address,
			latestDofTotal: dossier?.dofHistory?.[0]?.total ?? 0,
			maxHistoricalDofTotal: (dossier?.dofHistory ?? []).reduce((m, h) => Math.max(m, h.total), 0),
			hasDroppedUnit: Boolean(dossier?.droppedSignal),
			liveOperationalCount: liveOperationalRetail.length,
			activeTenantCount: (dossier?.tenants ?? []).filter((t) => t.status === 'active').length
		})
	);

	const hasLive2026Column = $derived(
		Boolean(
			latestDofYear < 2026 &&
				(liveReconciliation || openingSignal || closingSignal || liveOperationalRetail.length > 0)
		)
	);

	const timelineEndYear = $derived(hasLive2026Column ? 2026 : latestDofYear);

	// Visual 2019–2026 horizontal occupancy timeline + live post-DOF column
	const timelineYears = $derived.by(() => {
		const years: number[] = [];
		for (let y = 2019; y <= latestDofYear; y++) years.push(y);
		const map = new Map<number, BuildingDofYear>();
		for (const y of dossier?.dofHistory ?? []) map.set(y.year, y);

		const cols: Array<{
			year: number;
			rec: BuildingDofYear | null;
			state: 'open' | 'mixed' | 'vacant' | 'dropped' | 'none' | 'live-open' | 'live-mixed' | 'live-demo' | 'live-closed';
			sub: string;
			ratio: string;
			isLive?: boolean;
			liveDetail?: string;
		}> = years.map((yr) => {
			const rec = map.get(yr) ?? null;
			let state: 'open' | 'mixed' | 'vacant' | 'dropped' | 'none' = 'none';
			let sub = dossier?.dofUnavailable ? 'Unavailable' : 'No filing';
			let ratio = '—';
			if (rec) {
				ratio = `${rec.vacant}/${rec.total}`;
				if (rec.vacant > 0 && rec.occupied === 0) {
					state = 'vacant';
					sub = 'All empty';
				} else if (rec.vacant > 0) {
					state = 'mixed';
					const act = rec.units.find((u) => !u.vacant && u.activity && u.activity !== 'Commercial')?.activity;
					sub = act || `${rec.occupied} open`;
				} else {
					state = 'open';
					const act = rec.units.find((u) => u.activity && u.activity !== 'Commercial')?.activity;
					sub = act || `${rec.occupied} open`;
				}
			} else if (dossier?.droppedSignal && yr === dossier.droppedSignal.latestYear && dossier.droppedSignal.latestCount === 0) {
				state = 'dropped';
				sub = 'Dropped';
				ratio = '0';
			}
			return { year: yr, rec, state, sub, ratio };
		});

		if (hasLive2026Column) {
			let state: 'live-open' | 'live-mixed' | 'live-demo' | 'live-closed' = 'live-open';
			let sub = 'Live open';
			let ratio = 'Live';
			let liveDetail = '';

			if (liveReconciliation?.status === 'demolished' || openingSignal?.kind === 'demolished') {
				state = 'live-demo';
				sub = 'Demolished';
				ratio = 'Demo';
				liveDetail = 'Site cleared / demolition filing since DOF 2025.';
			} else if (liveReconciliation?.status === 'redevelopment' || openingSignal?.kind === 'redevelopment') {
				state = 'live-demo';
				sub = 'Redev.';
				ratio = 'Work';
				liveDetail = openingSignal?.label || 'Active redevelopment filing since DOF 2025.';
			} else if (isEvictionReopened || liveReconciliation?.status === 'reopened') {
				state = 'live-open';
				const biz =
					reopenedSpaceBizName ||
					(liveReconciliation?.businessName && !/^(?:re-?leased|open)\s+storefront$/i.test(liveReconciliation.businessName)
						? cleanPlaceDisplayName(liveReconciliation.businessName)
						: '') ||
					'Re-leased';
				sub = biz;
				ratio = 'Open';
				liveDetail = isEvictionReopened
					? `${biz} confirmed operating after the prior City Marshal lockout.`
					: `${biz} verified open since DOF ${liveReconciliation?.dofYear || latestDofYear}.`;
			} else if (closingSignal?.kind === 'evicted' && partialEvictionInfo.isPartial) {
				state = 'live-mixed';
				sub = 'Unit evicted';
				ratio = 'Mixed';
				liveDetail = `Commercial lockout at ${partialEvictionInfo.evictedSpace || 'one space'} (${closingSignal.date || 'post-DOF'}); other storefront(s) on this lot remain active.`;
			} else if (liveReconciliation?.status === 'closed' || closingSignal) {
				state = 'live-closed';
				sub = closingSignal?.kind === 'evicted' ? 'Evicted' : 'Closed';
				ratio = closingSignal?.kind === 'evicted' ? 'Evicted' : 'Closed';
				liveDetail = closingSignal?.detail || 'Confirmed closed since DOF 2025.';
			} else if (liveOperationalRetail.length > 0) {
				state = 'live-open';
				sub = cleanPlaceDisplayName(liveOperationalRetail[0].name) || liveOperationalRetail[0].name;
				ratio = `${liveOperationalRetail.length} live`;
				liveDetail = `Live ground-floor businesses on Google Places: ${liveOperationalRetail.map((p) => cleanPlaceDisplayName(p.name) || p.name).join(', ')}.`;
			} else if (openingSignal) {
				state = 'live-open';
				sub = openingSignal.label || 'Activity';
				ratio = 'Filing';
				liveDetail = `Post-DOF filing: ${openingSignal.label}`;
			}

			cols.push({
				year: 2026,
				rec: null,
				state,
				sub,
				ratio,
				isLive: true,
				liveDetail
			});
		}

		return cols;
	});

	let heroHistoricAvailable = $state(false);
	let heroHistoricYearLabel = $state('1980s');
	let focusHistoricNonce = $state(0);

	const chartYearList = $derived(timelineYears.map((t) => t.year));

	const webFormerTenants = $derived(
		aiFieldNote?.bbl === dossier?.bbl && aiFieldNote?.formerTenants?.length
			? aiFieldNote.formerTenants
			: []
	);

	const mergedTenants = $derived.by<BuildingTenantItem[]>(() => {
		if (!dossier) return [];
		return mergeWebFormerTenants({
			dossierTenants: dossier.tenants,
			webFormerTenants,
			focusedFrontageDisplay: focusedFrontage ? focusedFrontage.display : null,
			focusedTenantDisplay: prePlacesTenantScope?.active ? prePlacesTenantScope.displayName : null,
			livePlaces: activeLivePlaces,
			lotFrontages: buildingFrontages.map((f) => f.display),
			tenantResolution: activeTenantResolution
		});
	});

	const onLotLivePlaces = $derived.by(() => {
		const lotAddrs = buildingFrontages.map((f) => f.display);
		return lotAddrs.length > 0
			? activeLivePlaces.filter((p) => isPlaceAddressOnLot(p.formattedAddress, lotAddrs))
			: activeLivePlaces;
	});

	const partitionedTenants = $derived.by(() => {
		const latest = dossier?.dofHistory?.[0];
		return partitionBuildingTenants({
			tenants: mergedTenants,
			livePlaces: onLotLivePlaces,
			isGroundFloorPlace: isRealGroundFloorPlace,
			resolution: activeTenantResolution,
			latestDofVacant: latest?.vacant ?? 0,
			latestDofOccupied: latest?.occupied ?? 0,
			consecutiveVacantYears: dossier?.consecutiveVacantYears ?? 0,
			reconciledReopened: liveReconciliation?.status === 'reopened'
		});
	});

	const activeTenantsList = $derived(partitionedTenants.active);
	const recentTenantsList = $derived(partitionedTenants.recent);
	const formerTenantsList = $derived(partitionedTenants.former);

	// Canonical Building -> Spaces[] -> Tenants[] ledger so multi-storefront lots never mix doorways
	const spaceLedger = $derived.by(() => {
		if (!ssrDossier) return null;
		return buildBuildingSpaceLedger({
			primaryAddress: ssrDossier.address,
			dofHistory: ssrDossier.dofHistory,
			activeTenants: activeTenantsList,
			recentTenants: recentTenantsList,
			formerTenants: formerTenantsList,
			livePlaces: activeLivePlaces,
			closingSignal,
			openingSignal,
			permitAddresses: activePermitDoorways
		});
	});

	const focusedSpace = $derived.by(() => {
		if (!focusedFrontage || !spaceLedger) return null;
		return (
			spaceLedger.spaces.find(
				(s) =>
					s.frontage.compactKey === focusedFrontage.compactKey ||
					s.frontage.slug === focusedFrontage.slug
			) ?? null
		);
	});

	const siblingSpaces = $derived.by(() => {
		if (!spaceLedger) return [];
		return spaceLedger.spaces.filter((s) => {
			if (focusedFrontage && s.frontage.compactKey === focusedFrontage.compactKey) return false;
			return (
				s.activeTenants.length > 0 ||
				s.frontage.hasMarshalEviction ||
				(s.hasStorefrontSignal && !s.frontage.isPrimary)
			);
		});
	});

	function spaceLabelForFrontage(slug: string): string | null {
		if (!spaceLedger) return null;
		const sp = spaceLedger.spaces.find((s) => s.frontage.slug === slug);
		if (!sp) return null;
		if (sp.activeTenants.length > 0) return sp.activeTenants[0].name;
		if (sp.frontage.hasMarshalEviction) return 'Evicted';
		if (sp.latestDofVacant === true) return 'Vacant';
		return null;
	}

	function tenantSpaceSlug(t: BuildingTenantItem): string | null {
		if (!spaceLedger?.isMultiSpace) return null;
		for (const sp of spaceLedger.spaces) {
			if (
				sp.activeTenants.some((x) => x.name === t.name) ||
				sp.recentTenants.some((x) => x.name === t.name) ||
				sp.formerTenants.some((x) => x.name === t.name)
			) {
				return sp.frontage.isPrimary ? null : sp.frontage.slug;
			}
		}
		return null;
	}

	// Scope-aware hero tenant strip:
	// - In focused ?tenant= lens on a shared-address multi-bay lot (e.g. Somssi + Dante at 79 MacDougal St),
	//   highlight only the focused restaurant and surface co-tenants as 1-click sibling chips.
	// - In focused ?space= mode on a multi-address lot, show ONLY tenants at that doorway
	//   (sibling bays appear cleanly in the "Next door in this building" group).
	// - In whole-building mode, surface all active ground-floor tenants on the lot.
	const isSpaceScopedView = $derived(Boolean(focusedFrontage && spaceLedger?.isMultiSpace));

	const focusedTenantScope = $derived.by(() => {
		if (!ssrDossier || !spaceLedger) return null;
		return resolveFocusedTenantScope({
			focusedTenant,
			ledger: spaceLedger,
			focusedSpace: isSpaceScopedView ? focusedSpace : null,
			latestDofTotal: ssrDossier.dofHistory[0]?.total ?? 0
		});
	});

	const isTenantScopedView = $derived(Boolean(focusedTenantScope?.active));
	const heroTitle = $derived(
		focusedTenantScope?.active ? focusedTenantScope.displayName : displayTitle
	);

	// Active ground-floor tenants sharing the current address when 2+ businesses occupy the same street number
	// (e.g. Dante & Somssi both at 79 MacDougal St), enabling a clean 1-click storefront switcher bar.
	const sharedAddressTenants = $derived.by(() => {
		if (!spaceLedger) return [] as BuildingTenantItem[];
		const pool =
			isSpaceScopedView && focusedSpace
				? focusedSpace.activeTenants
				: !spaceLedger.isMultiSpace
					? activeTenantsList
					: [];
		const unique: BuildingTenantItem[] = [];
		for (const t of pool) {
			if (!unique.some((u) => tenantNamesMatch(u.name, t.name))) unique.push(t);
		}
		return unique.length >= 2 ? unique.slice(0, 6) : [];
	});

	// Unified single-bar Storefront Switcher: collapses both multi-doorway lots (e.g. 375 Park Ave + 99 E 52nd St)
	// AND shared-address co-tenants (e.g. The Grill / The Pool + The Lobster Club, or Dante + Somssi) into ONE
	// crisp switcher so a user never sees two stacked location choosers on the same building.
	interface UnifiedStorefrontTab {
		key: string;
		label: string;
		sub: string;
		spaceSlug: string | null;
		tenantName: string | null;
		isActive: boolean;
		hasEviction?: boolean;
	}

	const unifiedStorefrontSwitcher = $derived.by<{
		headingCount: number;
		headingContext: string;
		tabs: UnifiedStorefrontTab[];
		isWholeBuildingActive: boolean;
	} | null>(() => {
		if (!ssrDossier || !spaceLedger) return null;
		const isMultiDoor = buildingFrontages.length >= 2 || Boolean(focusedFrontage);
		const tabs: UnifiedStorefrontTab[] = [];
		const seenTenants: string[] = [];

		const gradeOrCat = (t: BuildingTenantItem): string => {
			if (t.healthGrade) return t.healthGrade === 'Pending' ? 'Grade Pending' : `Grade ${t.healthGrade}`;
			if (t.awaitingInspection) return 'New permit';
			return t.category || 'Active storefront';
		};

		if (isMultiDoor) {
			const showAddr = true;
			const emptyDoorTabs: UnifiedStorefrontTab[] = [];

			// 1. Include active lot-wide tenants (e.g. Pastis spanning 52–54 Gansevoort St) first so they
			//    never disappear from the switcher when their records span two door numbers on the lot!
			for (const t of spaceLedger.lotWideActive) {
				if (seenTenants.some((s) => areTenantsEquivalent(s, t.name, activeTenantResolution))) continue;
				seenTenants.push(t.name);
				const isActive = Boolean(
					isTenantScopedView &&
						focusedTenantScope &&
						areTenantsEquivalent(t.name, focusedTenantScope.displayName, activeTenantResolution)
				);
				const gradeBit = t.healthGrade
					? t.healthGrade === 'Pending'
						? 'Grade Pending'
						: `Grade ${t.healthGrade}`
					: t.awaitingInspection
						? 'New permit'
						: '';
				const doorLabel = t.address || ssrDossier.address;
				tabs.push({
					key: `lotwide:${t.name}`,
					label: t.name,
					sub: gradeBit ? `${doorLabel} · ${gradeBit}` : doorLabel,
					spaceSlug: null,
					tenantName: t.name,
					isActive
				});
			}

			for (const sp of spaceLedger.spaces) {
				const slug = sp.frontage.isPrimary ? null : sp.frontage.slug;
				const activeHere = sp.activeTenants.filter((t) => {
					if (seenTenants.some((s) => areTenantsEquivalent(s, t.name, activeTenantResolution))) return false;
					seenTenants.push(t.name);
					return true;
				});
				if (activeHere.length > 0) {
					for (const t of activeHere.slice(0, 4)) {
						const tenantMatches = Boolean(
							isTenantScopedView &&
								focusedTenantScope &&
								tenantNamesMatch(t.name, focusedTenantScope.displayName)
						);
						const spaceOnlyMatches = Boolean(
							!isTenantScopedView &&
								focusedFrontage &&
								focusedFrontage.slug === sp.frontage.slug &&
								activeHere.length === 1
						);
						const gradeBit = t.healthGrade
							? t.healthGrade === 'Pending'
								? 'Grade Pending'
								: `Grade ${t.healthGrade}`
							: t.awaitingInspection
								? 'New permit'
								: '';
						tabs.push({
							key: `${sp.frontage.slug}:${t.name}`,
							label: t.name,
							sub: showAddr ? (gradeBit ? `${sp.frontage.display} · ${gradeBit}` : sp.frontage.display) : gradeOrCat(t),
							spaceSlug: slug,
							tenantName: t.name,
							isActive: tenantMatches || spaceOnlyMatches
						});
					}
				} else if (sp.frontage.hasMarshalEviction || sp.latestDofVacant) {
					const isDoorActive = Boolean(!isTenantScopedView && focusedFrontage?.slug === sp.frontage.slug);
					const doorReopened = Boolean(sp.frontage.hasMarshalEviction && isEvictionReopened);
					tabs.push({
						key: `door:${sp.frontage.slug}`,
						label: sp.frontage.display,
						sub: doorReopened
							? reopenedSpaceBizName || 'Re-leased · Now open'
							: sp.frontage.hasMarshalEviction
								? 'Commercial eviction'
								: 'Vacant storefront',
						spaceSlug: slug,
						tenantName: null,
						isActive: isDoorActive,
						hasEviction: sp.frontage.hasMarshalEviction && !doorReopened
					});
				} else if (sp.hasStorefrontSignal || !sp.frontage.isPrimary) {
					const isDoorActive = Boolean(!isTenantScopedView && focusedFrontage?.slug === sp.frontage.slug);
					emptyDoorTabs.push({
						key: `door:${sp.frontage.slug}`,
						label: sp.frontage.display,
						sub: sp.frontage.isPrimary ? 'Main doorway' : 'Side doorway',
						spaceSlug: slug,
						tenantName: null,
						isActive: isDoorActive
					});
				}
			}

			// Only append generic unnamed "Side doorway" tabs when we don't already have 2+ named/evicted storefronts
			if (tabs.length < 2) {
				tabs.push(...emptyDoorTabs);
			}
			// If URL focused an extra frontage not in ledger, keep it visible
			if (
				focusedFrontage &&
				!isTenantScopedView &&
				!tabs.some((tb) => tb.spaceSlug === focusedFrontage.slug || (focusedFrontage.isPrimary && tb.spaceSlug === null))
			) {
				tabs.push({
					key: `door:${focusedFrontage.slug}`,
					label: focusedFrontage.display,
					sub: 'Focused doorway',
					spaceSlug: focusedFrontage.slug,
					tenantName: null,
					isActive: true
				});
			}
		} else if (sharedAddressTenants.length >= 2) {
			for (const st of sharedAddressTenants) {
				const isActive = Boolean(
					isTenantScopedView &&
						focusedTenantScope &&
						tenantNamesMatch(st.name, focusedTenantScope.displayName)
				);
				tabs.push({
					key: `tenant:${st.name}`,
					label: st.name,
					sub: gradeOrCat(st),
					spaceSlug: null,
					tenantName: st.name,
					isActive
				});
			}
		}

		const isWholeBuildingActive = !isTenantScopedView && !focusedFrontage;
		if (tabs.length === 0 || (tabs.length < 2 && isWholeBuildingActive)) return null;
		let visibleTabs = tabs.slice(0, 6);
		if (tabs.length > 6 && !visibleTabs.some((tb) => tb.isActive)) {
			const activeTab = tabs.find((tb) => tb.isActive);
			if (activeTab) {
				visibleTabs = [...visibleTabs.slice(0, 5), activeTab];
			}
		}
		return {
			headingCount: tabs.length,
			headingContext: isMultiDoor
				? 'in this building'
				: `share ${focusedFrontage?.display || ssrDossier.address}`,
			tabs: visibleTabs,
			isWholeBuildingActive
		};
	});

	const heroActiveTenants = $derived.by(() => {
		if (isTenantScopedView && focusedTenantScope) {
			return focusedTenantScope.matchedTenant && focusedTenantScope.bucket === 'active'
				? [focusedTenantScope.matchedTenant]
				: [];
		}
		const sourceList =
			isSpaceScopedView && focusedSpace ? focusedSpace.activeTenants : activeTenantsList;
		const list = [...sourceList];
		if (focusedTenant) {
			list.sort((a, b) => {
				const am = tenantNamesMatch(a.name, focusedTenant) ? 1 : 0;
				const bm = tenantNamesMatch(b.name, focusedTenant) ? 1 : 0;
				return bm - am;
			});
		}
		return list.slice(0, 6);
	});

	// Public culinary honors (Michelin Guide NYC + James Beard Awards — 0% paywall, no booking clutter):
	// Match against the focused tenant (if scoped) or active/recent tenants on this building, and flag
	// a "Former Michelin room" when an honor on this BBL belongs to a former tenant.
	const activeDiningHonors = $derived.by(() => {
		const honors = dossier?.diningHonors ?? [];
		if (honors.length === 0) return [];
		if (isTenantScopedView && focusedTenantScope) {
			return honors.filter((h) => tenantNamesMatch(h.name, focusedTenantScope.displayName));
		}
		if (isSpaceScopedView && focusedSpace) {
			const pool = [...focusedSpace.activeTenants, ...focusedSpace.recentTenants];
			return honors.filter((h) => pool.some((t) => tenantNamesMatch(t.name, h.name)));
		}
		const activePool = [...activeTenantsList, ...recentTenantsList];
		const matchedActive = honors.filter((h) => activePool.some((t) => tenantNamesMatch(t.name, h.name)));
		if (matchedActive.length > 0) return matchedActive;
		return honors.filter((h) => !formerTenantsList.some((t) => tenantNamesMatch(t.name, h.name)));
	});

	const formerDiningHonor = $derived.by(() => {
		const honors = dossier?.diningHonors ?? [];
		if (honors.length === 0) return null;
		const activeNames = [...activeTenantsList, ...recentTenantsList].map((t) => t.name);
		for (const h of honors) {
			const isActiveNow = activeNames.some((n) => tenantNamesMatch(n, h.name));
			if (isActiveNow) continue;
			const isFormerHere = formerTenantsList.some((t) => tenantNamesMatch(t.name, h.name));
			if (isFormerHere) return h;
		}
		return null;
	});

	function formatDiningHonorBadges(honors: import('$lib/types').DiningHonorBadge[]): Array<{
		key: string;
		label: string;
		stars?: string;
		href: string | null;
		tone: 'michelin' | 'bib' | 'beard';
		title: string;
	}> {
		const out: Array<{
			key: string;
			label: string;
			stars?: string;
			href: string | null;
			tone: 'michelin' | 'bib' | 'beard';
			title: string;
		}> = [];
		for (const h of honors.slice(0, 2)) {
			if (h.michelin) {
				const isStar = h.michelin !== 'bib-gourmand';
				const stars =
					h.michelin === '3-star'
						? '★★★'
						: h.michelin === '2-star'
							? '★★'
							: h.michelin === '1-star'
								? '★'
								: undefined;
				out.push({
					key: `${h.name}:michelin`,
					stars,
					label: isStar ? 'Michelin' : 'Bib Gourmand',
					href: h.michelinUrl,
					tone: isStar ? 'michelin' : 'bib',
					title: `${h.name} · Official Michelin Guide NYC (${stars ? `${stars} Michelin` : 'Bib Gourmand'})`
				});
			}
			if (h.jamesBeard) {
				const jbShort = h.jamesBeardYear
					? `James Beard '${String(h.jamesBeardYear).slice(-2)}`
					: 'James Beard';
				out.push({
					key: `${h.name}:beard`,
					label: jbShort,
					href: h.jamesBeardUrl,
					tone: 'beard',
					title: `${h.name} · James Beard Foundation Award (${h.jamesBeard})`
				});
			}
		}
		return out.slice(0, 3);
	}

	const heroHonorBadges = $derived(formatDiningHonorBadges(activeDiningHonors));

	const heroCoTenants = $derived(
		isTenantScopedView && focusedTenantScope ? focusedTenantScope.coTenants.slice(0, 4) : []
	);

	// When focused on a doorway (?space=54-gansevoort-st) OR viewing a single-storefront building
	// (e.g. 679 Greenwich St / Jeju Noodle Bar) that houses exactly one active storefront,
	// surface the exact same live facts (grade, rating, open-now, website, photo) as ?tenant= mode.
	const soleSpaceTenant = $derived.by(() => {
		if (isTenantScopedView) return null;
		if (isSpaceScopedView && focusedSpace) {
			return focusedSpace.activeTenants.length === 1 ? focusedSpace.activeTenants[0] : null;
		}
		if (!isSpaceScopedView && !spaceLedger?.isMultiSpace && activeTenantsList.length === 1) {
			if (
				liveReconciliation?.status === 'closed' ||
				liveReconciliation?.status === 'vacant' ||
				liveReconciliation?.status === 'demolished'
			) {
				return null;
			}
			return activeTenantsList[0];
		}
		return null;
	});

	const heroFeaturedTenantName = $derived(
		isTenantScopedView && focusedTenantScope
			? focusedTenantScope.displayName
			: soleSpaceTenant?.name ?? null
	);

	// Live restaurant quick-facts for the focused restaurant or single-tenant doorway lens
	const focusedRestaurantPlace = $derived.by(() => {
		if (!heroFeaturedTenantName) return null;
		return (
			activeLivePlaces.find((p) =>
				areTenantsEquivalent(p.name, heroFeaturedTenantName, activeTenantResolution)
			) ?? null
		);
	});

	const focusedRestaurantLink = $derived.by(() => {
		if (!heroFeaturedTenantName) return null;
		return resolveBusinessLink(
			heroFeaturedTenantName,
			activeLivePlaces,
			aiFieldNote?.bbl === dossier?.bbl ? aiFieldNote?.citations ?? [] : []
		);
	});

	const DINING_PRESS_SOURCES = new Set<BuildingTenantItem['source']>([
		'DOHMH',
		'DOHMH_ARCHIVE',
		'SLA_ACTIVE',
		'SLA_ARCHIVE',
		'DINING_OUT',
		'OPEN_RESTAURANTS',
		'SIDEWALK_CAFE'
	]);
	const DINING_PRESS_CAT_RE =
		/\b(restaurant|food|drink|bar|pub|tavern|cocktail|wine|lounge|cafe|café|coffee|tea|bakery|bake|pastry|bagel|donut|bistro|brasserie|trattoria|osteria|ristorante|pizzeria|pizza|steakhouse|seafood|oyster|sushi|ramen|noodle|dim\s*sum|izakaya|omakase|taco|taqueria|burger|bbq|barbecue|diner|ice\s*cream|gelato|italian|french|japanese|korean|chinese|thai|indian|mexican|latin|american|mediterranean|greek|spanish|vietnamese|caribbean|middle\s*eastern|ethiopian|peruvian|argentin|turkish|afghan|asian|soul\s*food)\b/i;

	const culturalPressClientCache = new Map<string, CulturalPressLookupResult>();
	let culturalPressState = $state<{ key: string; data: CulturalPressLookupResult } | null>(null);

	const focusedCulturalPressTarget = $derived.by(() => {
		if (!dossier || !heroFeaturedTenantName) return null;
		const matchedTenant = isTenantScopedView
			? focusedTenantScope?.matchedTenant ?? null
			: soleSpaceTenant;
		const isFormer = Boolean(
			(isTenantScopedView && focusedTenantScope?.bucket === 'former') ||
				matchedTenant?.status === 'former'
		);
		const name = heroFeaturedTenantName.trim();
		if (name.length < 2) return null;
		const kind = classifyCulturalVenueKind({
			name,
			category: matchedTenant?.category,
			primaryType: focusedRestaurantPlace?.primaryType
		});
		if (!kind) return null;
		const address = (focusedFrontage?.display || dossier.address || '').trim();
		return {
			key: `${dossier.bbl}:${kind}:${name.toLowerCase()}${isFormer ? ':former' : ''}`,
			bbl: dossier.bbl,
			name,
			kind,
			borough: dossier.borough || '',
			address,
			isFormer
		};
	});

	const activeCulturalPress = $derived.by(() => {
		const target = focusedCulturalPressTarget;
		if (!target) return null;
		if (culturalPressState?.key === target.key) return culturalPressState.data;
		return culturalPressClientCache.get(target.key) ?? null;
	});

	const culturalPressInFlight = new Set<string>();

	$effect(() => {
		const target = focusedCulturalPressTarget;
		if (!target) return;
		const memHit = culturalPressClientCache.get(target.key);
		if (memHit) {
			if (culturalPressState?.key !== target.key) {
				culturalPressState = { key: target.key, data: memHit };
			}
			return;
		}
		if (culturalPressInFlight.has(target.key)) return;
		culturalPressInFlight.add(target.key);
		const controller = new AbortController();
		const params = new URLSearchParams({
			name: target.name,
			kind: target.kind,
			bbl: target.bbl
		});
		if (target.borough) params.set('borough', target.borough);
		if (target.address) params.set('address', target.address);
		if (target.isFormer) params.set('former', '1');

		fetch(`/api/cultural-press?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? (r.json() as Promise<CulturalPressLookupResult>) : null))
			.then((payload) => {
				if (!payload || controller.signal.aborted) return;
				if (payload.configured) {
					culturalPressClientCache.set(target.key, payload);
				}
				culturalPressState = { key: target.key, data: payload };
			})
			.catch(() => {
				// Silent progressive enhancement: never surface errors for optional outbound links
			})
			.finally(() => {
				culturalPressInFlight.delete(target.key);
			});

		return () => {
			controller.abort();
			culturalPressInFlight.delete(target.key);
		};
	});

	const diningPressClientCache = new Map<string, DiningPressLookupResult>();
	let diningPressState = $state<{ key: string; data: DiningPressLookupResult } | null>(null);

	const focusedDiningPressTarget = $derived.by(() => {
		if (!dossier || !heroFeaturedTenantName) return null;
		// Cultural storefronts (jazz clubs, indie cinemas, galleries, bookstores) route to /api/cultural-press instead
		if (focusedCulturalPressTarget) return null;
		const matchedTenant = isTenantScopedView
			? focusedTenantScope?.matchedTenant ?? null
			: soleSpaceTenant;
		const isFormer = Boolean(
			(isTenantScopedView && focusedTenantScope?.bucket === 'former') ||
				matchedTenant?.status === 'former'
		);

		const isDiningBySource = matchedTenant ? DINING_PRESS_SOURCES.has(matchedTenant.source) : false;
		const isDiningByGrade = Boolean(matchedTenant?.healthGrade || matchedTenant?.awaitingInspection);
		const isDiningByHonor = activeDiningHonors.length > 0;
		const catText = `${matchedTenant?.category ?? ''} ${focusedRestaurantPlace?.primaryType ?? ''}`;
		const isDiningByCat = DINING_PRESS_CAT_RE.test(catText);

		if (!isDiningBySource && !isDiningByGrade && !isDiningByHonor && !isDiningByCat) {
			return null;
		}
		const name = heroFeaturedTenantName.trim();
		if (name.length < 2) return null;
		return {
			key: `${dossier.bbl}:${name.toLowerCase()}${isFormer ? ':former' : ''}`,
			bbl: dossier.bbl,
			name,
			borough: dossier.borough || '',
			category: matchedTenant?.category || (isDiningBySource || isDiningByGrade || isDiningByHonor ? '' : focusedRestaurantPlace?.primaryType || ''),
			isFormer
		};
	});

	const activeDiningPress = $derived.by(() => {
		const target = focusedDiningPressTarget;
		if (!target) return null;
		if (diningPressState?.key === target.key) return diningPressState.data;
		return diningPressClientCache.get(target.key) ?? null;
	});

	const diningPressInFlight = new Set<string>();

	$effect(() => {
		const target = focusedDiningPressTarget;
		if (!target) return;
		const memHit = diningPressClientCache.get(target.key);
		if (memHit) {
			if (diningPressState?.key !== target.key) {
				diningPressState = { key: target.key, data: memHit };
			}
			return;
		}
		if (diningPressInFlight.has(target.key)) return;
		diningPressInFlight.add(target.key);
		const controller = new AbortController();
		const params = new URLSearchParams({
			name: target.name,
			bbl: target.bbl
		});
		if (target.borough) params.set('borough', target.borough);
		if (target.category) params.set('category', target.category);
		if (target.isFormer) {
			params.set('former', '1');
		} else {
			const settledNoSite = untrack(() => Boolean(focusedRestaurantPlace && !focusedRestaurantLink?.isOfficialSite));
			if (settledNoSite) params.set('needInstagram', '1');
		}

		fetch(`/api/dining-press?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? (r.json() as Promise<DiningPressLookupResult>) : null))
			.then((payload) => {
				if (!payload || controller.signal.aborted) return;
				if (payload.configured) {
					diningPressClientCache.set(target.key, payload);
				}
				diningPressState = { key: target.key, data: payload };
			})
			.catch(() => {
				// Silent progressive enhancement: never surface errors for optional outbound links
			})
			.finally(() => {
				diningPressInFlight.delete(target.key);
			});

		return () => {
			controller.abort();
			diningPressInFlight.delete(target.key);
		};
	});

	// Unified Row 2 utility deep link: dining booking (Resy/OpenTable/Tock/SevenRooms) OR cultural live schedule (Screen Slate/Artforum/BrooklynVegan Shows/Playbill/Artsy)
	const activeUtilityAction = $derived.by(() => {
		if (!focusedDiningPressTarget?.isFormer && activeDiningPress?.booking) {
			const b = activeDiningPress.booking;
			return {
				url: b.url,
				label: b.label,
				tooltip: (name: string) => `Book ${name} on ${b.label}`
			};
		}
		if (!focusedCulturalPressTarget?.isFormer && activeCulturalPress?.schedule) {
			const s = activeCulturalPress.schedule;
			return {
				url: s.url,
				label: s.label,
				tooltip: () => s.title
			};
		}
		return null;
	});

	// Unified Row 3 press strip: NYT-first for dining, dynamically usefulness-ranked for cultural storefronts
	const activePressStrip = $derived.by(() => {
		if (activeDiningPress && activeDiningPress.press.length > 0) {
			const isFormer = Boolean(focusedDiningPressTarget?.isFormer);
			return {
				isFormer,
				kicker: isFormer ? 'Archive press' : 'Press & guides',
				ariaLabel: isFormer ? 'Archive press coverage' : 'Dining press and guides',
				items: activeDiningPress.press.map((item) => ({
					key: `dining:${item.source}`,
					label: item.label,
					url: item.url,
					title: item.title,
					publishedAt: item.publishedAt,
					emphasize: item.source === 'nytimes'
				}))
			};
		}
		if (activeCulturalPress && activeCulturalPress.press.length > 0) {
			const isFormer = Boolean(focusedCulturalPressTarget?.isFormer);
			return {
				isFormer,
				kicker: isFormer ? 'Archive press' : 'Press & guides',
				ariaLabel: isFormer ? 'Archive press coverage' : 'Cultural press and guides',
				items: activeCulturalPress.press.map((item, idx) => ({
					key: `cultural:${item.source}:${item.url}`,
					label: item.label,
					url: item.url,
					title: item.title,
					publishedAt: item.publishedAt,
					emphasize: idx === 0
				}))
			};
		}
		return null;
	});

	// Latest recorded NYC DOF commercial lease expiration across the building's filings (e.g. "Lease thru Aug 2031" or "Lot lease thru Aug 2031")
	const latestCommercialLease = $derived.by(() =>
		dossier
			? selectBuildingCommercialLease({
					dofHistory: dossier.dofHistory,
					isResidentialOnly,
					isTenantScopedView,
					formatMonthYear
				})
			: null
	);

	// Whole-building deed / sale / mortgage subtitle for Building Facts (explicitly labeled "Whole-bldg" when scoped to a storefront)
	const buildingDeedSubtitle = $derived.by(() =>
		formatBuildingDeedSubtitle({
			lastSale: activeLastSale,
			lastDeed: activeLastDeed,
			latestMortgage: activeLatestMortgage,
			isStorefrontScoped: isTenantScopedView || isSpaceScopedView,
			isTaxExempt: Boolean(residentialProfile?.isTaxExempt),
			isCivicBuilding,
			formatMoney: moneyFmt
		})
	);

	// Residential ownership / rent-stabilization subtitle directly beneath Building Units
	const buildingUnitsTenureSub = $derived.by(() =>
		dossier && residentialProfile
			? formatBuildingUnitsTenureSub({
					ownershipKind: residentialProfile.ownershipKind,
					unitsRes: dossier.unitsRes,
					residentialUnitCount: residentialProfile.residentialUnitCount,
					mappedUnitsCount: residentialProfile.units.length,
					salesCount: residentialProfile.stats.salesCount,
					latestSaleYear: residentialProfile.sales?.[0]?.date?.slice(0, 4) ?? null,
					rentStabUnits: residentialProfile.rentStabilization?.latestUnits ?? null,
					rentStabYear: residentialProfile.rentStabilization?.latestYear ?? null,
					rentStabEarliestUnits: residentialProfile.rentStabilization?.earliestUnits ?? null,
					rentStabEarliestYear: residentialProfile.rentStabilization?.earliestYear ?? null
				})
			: null
	);

	// Primary named HPD Head Officer / Individual Owner behind a shell LLC (e.g. Jane Goldman for 61 West 8th St.,LLC)
	const heroOwnerPrincipal = $derived.by(() =>
		dossier
			? resolveHeroOwnerPrincipal({
					ownerName: dossier.ownerName,
					matchedVia: xray?.matchedVia ?? null,
					entityName: xray?.entityName ?? null,
					officers: xray?.officers ?? null,
					boardOfficer: residentialProfile?.managingAgent?.boardOfficer ?? residentialProfile?.coopIntel?.boardOfficer ?? null
				})
			: null
	);

	const isBuildingSelfManaged = $derived.by(() =>
		isSelfManagedByOwner({
			managingAgentName: residentialProfile?.managingAgent?.name ?? residentialProfile?.coopIntel?.managingAgent ?? null,
			entityName: xray?.entityName ?? null,
			ownerName: dossier?.ownerName ?? null,
			officers: xray?.officers ?? null,
			boardOfficer: residentialProfile?.managingAgent?.boardOfficer ?? residentialProfile?.coopIntel?.boardOfficer ?? null
		})
	);

	// Keep hero byline calm: show third-party managing agents inline, but hide self-managed owners and move
	// same-office in-house agents into Ownership & Money once we've already unmasked the LLC's Head Officer.
	const showHeroManagingAgent = $derived.by(() =>
		shouldShowHeroManagingAgent({
			managingAgentName: residentialProfile?.managingAgent?.name ?? null,
			managingAgentOffice: residentialProfile?.managingAgent?.office?.display ?? null,
			ownerOffice: xray?.businessAddress ?? null,
			hasHeroOwnerPrincipal: Boolean(heroOwnerPrincipal),
			entityName: xray?.entityName ?? null,
			ownerName: dossier?.ownerName ?? null,
			officers: xray?.officers ?? null,
			boardOfficer: residentialProfile?.managingAgent?.boardOfficer ?? residentialProfile?.coopIntel?.boardOfficer ?? null
		})
	);

	const hpdOfficersSummary = $derived(formatHpdOfficersSummary(xray?.officers));

	const xraySourceId = $derived.by((): SourceId => {
		if (xray?.matchedVia === 'NYS DOS Registry') return 'nys_dos';
		if (xray?.matchedVia === 'NYC Owner Name') return 'mappluto';
		return 'hpd_registrations';
	});

	const heroLotWideActive = $derived(
		isSpaceScopedView && spaceLedger ? spaceLedger.lotWideActive.slice(0, 4) : []
	);

	const heroSiblingSpaces = $derived(isSpaceScopedView ? siblingSpaces.slice(0, 4) : []);

	const focusedTenantMatch = $derived.by(() => {
		if (!focusedTenant) return null;
		const inActive = activeTenantsList.find((t) => tenantNamesMatch(t.name, focusedTenant));
		if (inActive) return { tenant: inActive, bucket: 'active' as const };
		const inRecent = recentTenantsList.find((t) => tenantNamesMatch(t.name, focusedTenant));
		if (inRecent) return { tenant: inRecent, bucket: 'recent' as const };
		const inFormer = formerTenantsList.find((t) => tenantNamesMatch(t.name, focusedTenant));
		if (inFormer) return { tenant: inFormer, bucket: 'former' as const };
		return null;
	});

	const heroFormerHospitality = $derived.by(() =>
		selectHeroFormerStorefronts({
			isSpaceScopedView,
			focusedSpace,
			formerTenantsList,
			limit: 3
		})
	);

	const roomLineage = $derived.by(() => {
		if (!dossier) return null;
		const matchingNote = aiFieldNote?.bbl === dossier.bbl ? aiFieldNote : null;
		return computeBuildingRoomLineage({
			isSpaceScopedView,
			isTenantScopedView,
			spaceLedger,
			focusedSpace,
			focusedTenantScope,
			activeTenantsList,
			formerTenantsList,
			sharedAddressTenants,
			storyBeats: matchingNote?.storyBeats ?? null,
			fieldNoteSummary: matchingNote ? cleanedFieldSummary : null,
			maxFormer: 4
		});
	});

	const hideDuplicateHeroChips = $derived(
		Boolean(unifiedStorefrontSwitcher || isTenantScopedView || soleSpaceTenant)
	);

	// Nearby notable dining strip for restaurant/hospitality buildings (lazy cluster-scoped fetch, 0 hero clutter)
	const isDiningBuilding = $derived(
		Boolean(
			isTenantScopedView ||
				activeDiningHonors.length > 0 ||
				activeTenantsList.some((t) => t.source === 'DOHMH' || t.source === 'DINING_OUT')
		)
	);
	let nearbyDiningRaw = $state<{
		clusterId: string;
		honors: import('$lib/types').DiningHonorItem[];
		radar: import('$lib/types').DiningRadarItem[];
	} | null>(null);

	$effect(() => {
		const cid = cluster.id;
		const active = isDiningBuilding;
		if (!active || nearbyDiningRaw?.clusterId === cid) return;
		const controller = new AbortController();
		fetch(`/api/dining-radar?cluster=${encodeURIComponent(cid)}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then(
				(
					raw: {
						clusterId: string;
						honors: import('$lib/types').DiningHonorItem[];
						radar: import('$lib/types').DiningRadarItem[];
					} | null
				) => {
					if (!controller.signal.aborted && raw?.clusterId === cid) {
						nearbyDiningRaw = raw;
					}
				}
			)
			.catch(() => {});
		return () => controller.abort();
	});

	const nearbyDiningSpots = $derived.by(() => {
		if (!dossier || dossier.lat === null || dossier.lng === null) return [];
		if (!nearbyDiningRaw || nearbyDiningRaw.clusterId !== cluster.id) return [];
		const bLat = dossier.lat;
		const bLng = dossier.lng;
		const curBbl = dossier.bbl;
		const walkMin = (lat: number, lng: number) => {
			const m = Math.hypot((lat - bLat) * 111320, (lng - bLng) * 111320 * 0.758);
			return { distM: m, mins: Math.max(1, Math.round(m / 80)) };
		};
		const list: Array<{
			bbl: string;
			name: string;
			tag: string;
			tone: 'honor' | 'pending' | 'opened';
			mins: number;
			distM: number;
			href: string;
		}> = [];
		const seen = new Set<string>();

		for (const h of nearbyDiningRaw.honors) {
			if (h.bbl === curBbl) continue;
			const k = h.name.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (seen.has(k)) continue;
			seen.add(k);
			const w = walkMin(h.lat, h.lng);
			const tag =
				h.michelin === '3-star'
					? '★★★ Michelin'
					: h.michelin === '2-star'
						? '★★ Michelin'
						: h.michelin === '1-star'
							? '★ Michelin'
							: h.michelin === 'bib-gourmand'
								? 'Bib Gourmand'
								: 'James Beard';
			list.push({
				bbl: h.bbl,
				name: h.name,
				tag,
				tone: 'honor',
				mins: w.mins,
				distM: w.distM,
				href: buildingHref(h.bbl, { address: h.address, tenant: h.name })
			});
		}

		for (const r of nearbyDiningRaw.radar) {
			if (r.bbl === curBbl || r.stage === 'buildout') continue;
			if (r.stage === 'just_opened' && !r.previousTenant && !r.date) continue;
			const k = r.name.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (seen.has(k)) continue;
			seen.add(k);
			const w = walkMin(r.lat, r.lng);
			list.push({
				bbl: r.bbl,
				name: r.name,
				tag: r.stage === 'liquor_pending' ? 'Liquor Pending' : 'Just Opened',
				tone: r.stage === 'liquor_pending' ? 'pending' : 'opened',
				mins: w.mins,
				distM: w.distM,
				href: buildingHref(r.bbl, { address: r.address, tenant: r.name })
			});
		}

		// Prioritize closest honors first, then closest openings/pending within ~10 min walk
		list.sort(
			(a, b) =>
				(a.tone === 'honor' ? 0 : 1) - (b.tone === 'honor' ? 0 : 1) || a.distM - b.distM
		);
		return list.filter((x) => x.mins <= 12).slice(0, 6);
	});

	const tenantEras = $derived.by(() => {
		if (!dossier) return [];
		// Pass `mergedTenants` (carrying web-confirmed & off-lot demotions) + `onLotLivePlaces`
		// so closed or relocated storefronts (e.g. Pier 23, Som Bo) never contradict the Field Note
		// by rendering as green active chips in "STOREFRONT TENANTS".
		return buildTenantEras(
			{ ...dossier, tenants: mergedTenants },
			onLotLivePlaces,
			liveReconciliation,
			chartYearList,
			webFormerTenants,
			activeTenantResolution
		);
	});

	const isCurrentlyVacantForDiagnosis = $derived.by(() => {
		if (!dossier || isResidentialOnly || isCivicBuilding) return false;
		if (
			liveReconciliation?.status === 'reopened' ||
			liveReconciliation?.status === 'demolished' ||
			liveReconciliation?.status === 'redevelopment'
		) {
			return false;
		}
		const latest = dossier.dofHistory[0];
		// On a corner/multi-bay lot where DOF reported 0 vacant units and a City Marshal lockout
		// hit a separate frontage/unit while another storefront remains active, skip "Why it's empty"
		// diagnosis so we never override an "Open & busy" Field Note with a vacancy archetype.
		if (closingSignal?.kind === 'evicted' && partialEvictionInfo.isPartial && (!latest || latest.vacant === 0)) {
			return false;
		}
		if (liveReconciliation?.status === 'closed' || liveReconciliation?.status === 'vacant') {
			return true;
		}
		return Boolean(latest && latest.vacant > 0);
	});

	const cleanedFieldSummary = $derived(
		aiFieldNote?.summary
			? sanitizeFactualProse(stripInlineWebCitations(aiFieldNote.summary))
			: ''
	);

	$effect(() => {
		const targetBbl = dossierBbl;
		const shouldRun = isCurrentlyVacantForDiagnosis;
		if (!targetBbl || !shouldRun) {
			vacancyDiagnosis = null;
			vacancyDiagnosisLoading = false;
			return;
		}
		// Wait until Field Note finishes streaming so Diagnosis stays 100% consistent with live web findings
		if (aiFieldLoading || aiFieldStreaming) return;

		const d = untrack(() => dossier);
		if (!d || d.bbl !== targetBbl) return;

		const latest = d.dofHistory[0];
		const opSig = openingSignal;
		const clSig = closingSignal;
		const xr = xray;
		const resProf = residentialProfile;
		const fnVerdict = aiFieldNote?.bbl === targetBbl ? aiFieldNote?.verdictTag ?? null : null;
		const fnSummary = aiFieldNote?.bbl === targetBbl ? cleanedFieldSummary || null : null;
		const listing = activeListing;
		const cacheKey = `${targetBbl}:${latest?.vacant ?? 0}:${opSig?.kind ?? '-'}:${clSig?.kind ?? '-'}:${xr?.vacantStorefronts ?? '-'}:${listing?.status ?? '-'}:${listing?.askingRent ?? '-'}:${fnVerdict ?? '-'}`;

		const cached = vacancyDiagnosisClientCache.get(cacheKey);
		if (cached) {
			vacancyDiagnosis = cached;
			vacancyDiagnosisLoading = false;
			return;
		}

		const controller = new AbortController();
		vacancyDiagnosisLoading = true;

		const payload = {
			bbl: targetBbl,
			address: d.address,
			borough: d.borough,
			clusterName: cluster.name,
			streetName: seg.streetName,
			between: seg.between,
			vacantUnits: latest?.vacant ?? 1,
			totalUnits: latest?.total ?? 1,
			consecutiveVacantYears: d.consecutiveVacantYears ?? 0,
			retailAreaSqft: d.retailAreaSqft,
			yearBuilt: d.yearBuilt,
			floors: d.floors,
			zoning: d.zoning,
			bldgClass: d.bldgClass,
			historicDistrict: d.historicDistrict ?? null,
			landmarkName: d.landmarkName ?? null,
			builtFar: d.builtFar ?? null,
			maxAllowedFar: d.maxAllowedFar ?? null,
			unusedFarRatio: d.unusedFarRatio ?? null,
			activeSidewalkShed: d.activeSidewalkShed
				? {
						issuedDate: d.activeSidewalkShed.issuedDate,
						daysActive: d.activeSidewalkShed.daysUp
					}
				: null,
			recentPermits: (d.permits || []).slice(0, 5).map((p) => ({
				date: p.date,
				jobType: p.jobType,
				workType: p.workType,
				description: p.description
			})),
			lastSale: activeLastSale,
			oathCount: d.oathCases?.length ?? 0,
			complaints311Count: d.complaints311?.length ?? 0,
			taxLien: Boolean(resProf?.taxLien),
			facadeUnsafe: Boolean(resProf?.facadeSafety?.status?.toLowerCase().includes('unsafe')),
			evictionCount: resProf?.marshalEvictions?.commercial ?? 0,
			openingSignal: opSig
				? { kind: opSig.kind, label: opSig.label, detail: opSig.detail, date: opSig.date }
				: null,
			closingSignal: clSig
				? { kind: clSig.kind, label: clSig.label, detail: clSig.detail, date: clSig.date }
				: null,
			listing: listing
				? {
						status: listing.status,
						askingRent: listing.askingRent,
						broker: listing.broker,
						annualPerSqftUsd:
							contextListing?.bbl === targetBbl ? contextListing.annualPerSqftUsd : null,
						daysOnMarket: listing.specs?.daysOnMarket ?? null
					}
				: null,
			corridorMedianPsf,
			streetViewSignText: visionAudit?.bbl === targetBbl ? (visionAudit.signageText ?? null) : null,
			landlordPortfolio:
				xr && xr.totalBuildings >= 2
					? {
							entityName: xr.entityName,
							totalBuildings: xr.totalBuildings,
							totalStorefronts: xr.totalStorefronts,
							vacantStorefronts: xr.vacantStorefronts,
							financingPosture: formatPortfolioFinancingPosture(untrack(() => xrayAcris))
						}
					: null,
			formerTenants: (d.tenants || [])
				.filter((t) => effectiveTenantStatus(t) === 'former')
				.slice(0, 4)
				.map((t) => t.name),
			blockRate: seg.rate,
			clusterRate: cluster.vacancy_rate,
			fieldNoteVerdict: fnVerdict,
			fieldNoteSummary: fnSummary,
			recentLpcPermit: resProf?.lpcPermits?.[0]
				? {
						docket: resProf.lpcPermits[0].docket,
						date: resProf.lpcPermits[0].date,
						workTypes: resProf.lpcPermits[0].workTypes
					}
				: null,
			stopWorkOrders: resProf?.dobComplaints?.stopWorkOrders ?? 0,
			cannabisEnforcementCount: (dossier?.cannabisEnforcement ?? resProf?.cannabisEnforcement)?.count ?? 0,
			coIssuedYear: resProf?.certificateOfOccupancy?.issuedDate?.slice(0, 4) ?? null
		};

		fetch('/api/ai/vacancy-diagnosis', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			signal: controller.signal
		})
			.then((r) => (r.ok ? r.json() : null))
			.then((res: VacancyDiagnosisResult | null) => {
				if (!controller.signal.aborted && res?.bbl === targetBbl) {
					vacancyDiagnosisClientCache.set(cacheKey, res);
					vacancyDiagnosis = res;
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!controller.signal.aborted) vacancyDiagnosisLoading = false;
			});

		return () => controller.abort();
	});

	const buildingMapsUrl = $derived(
		dossier
			? googleMapsBuildingUrl({
					address: focusedFrontage?.fullDisplay || dossier.address,
					borough: dossier.borough,
					zipcode: dossier.zipcode,
					lat: dossier.lat,
					lng: dossier.lng
				})
			: null
	);

	const buildingProseTargets = $derived.by<ProseLinkTarget[]>(() => {
		const targets: ProseLinkTarget[] = [];
		const citations = aiFieldNote?.bbl === dossier?.bbl ? aiFieldNote?.citations ?? [] : [];

		// 1a. Active DOHMH-graded restaurants & notable former restaurants -> jump to in-page Tenants & Food Grades section
		const seenBiz = new Set<string>();
		for (const t of mergedTenants) {
			const name = (t.name || '').trim();
			const norm = name.toLowerCase();
			if (!name || seenBiz.has(norm)) continue;
			const isGraded = Boolean(t.healthGrade);
			const isFormerHospitality =
				t.status !== 'active' &&
				(t.source === 'SLA_ARCHIVE' ||
					t.source === 'SIDEWALK_CAFE' ||
					t.source === 'OPEN_RESTAURANTS' ||
					t.source === 'WEB_ARCHIVE');
			if (!isGraded && !isFormerHospitality) continue;
			if (!isFormerHospitality && name.length < 3) continue;
			if (isFormerHospitality && name.length < 2) continue;
			seenBiz.add(norm);
			targets.push({
				key: `tenant-jump:${norm}`,
				aliases: [name],
				href: '#tenants',
				external: false,
				title: isGraded
					? `${name} — NYC DOHMH Grade ${t.healthGrade}${t.healthGradeDate ? ` (${t.healthGradeDate.slice(0, 7)})` : ''} · click to view inspection details & tenants`
					: `${name} (former tenant) · click to view tenant history`,
				kind: 'business',
				priority: 75
			});
		}

		// 1b. Other active verified businesses -> official website (or Google Maps fallback)
		const bizCandidates: string[] = [];
		for (const p of activeLivePlaces) {
			if (p.businessStatus === 'OPERATIONAL' && p.isGroundFloorRetail && p.name) {
				bizCandidates.push(p.name);
			}
		}
		if (liveReconciliation?.status === 'reopened' && liveReconciliation.businessName) {
			bizCandidates.push(liveReconciliation.businessName);
		}
		for (const era of tenantEras) {
			if (era.status === 'live' || era.status === 'active') {
				bizCandidates.push(era.name);
			}
		}
		for (const rawName of bizCandidates) {
			const name = rawName.trim();
			const norm = name.toLowerCase();
			if (!name || name.length < 3 || seenBiz.has(norm)) continue;
			seenBiz.add(norm);
			const link = resolveBusinessLink(name, activeLivePlaces, citations);
			if (!link) continue;
			targets.push({
				key: `biz:${norm}`,
				aliases: [name],
				href: link.href,
				external: true,
				title: link.isOfficialSite ? `Visit ${name} (${link.label})` : `View ${name} on Google Maps`,
				kind: link.isOfficialSite ? 'business' : 'maps',
				priority: 65
			});
		}

		// 2. Other buildings in the landlord's portfolio (from Landlord X-Ray)
		for (const b of xray?.buildings ?? []) {
			if (b.isCurrent || !b.href || !b.address) continue;
			targets.push({
				key: `bldg:${b.bbl}`,
				aliases: expandStreetVariants(b.address, false),
				href: b.href,
				title: `Inspect ${b.address} (same landlord portfolio)`,
				kind: 'building',
				priority: 60
			});
		}

		// 3. Current block & parent cluster & council district
		if (seg.streetName) {
			targets.push({
				key: `block:${seg.id}`,
				aliases: expandStreetVariants(seg.streetName, false),
				href: currentBlockUrl,
				title: `Walk ${seg.streetName} (${seg.between})`,
				kind: 'block',
				priority: 30
			});
		}
		if (cluster.name) {
			const cAliases = [cluster.name];
			const shortCluster = cluster.name.split(':')[0]?.trim();
			if (shortCluster && shortCluster.length >= 4 && shortCluster !== cluster.name) {
				cAliases.push(shortCluster);
			}
			targets.push({
				key: `cluster:${cluster.id}`,
				aliases: cAliases,
				href: currentClusterUrl,
				title: `Open ${cluster.name}`,
				kind: 'cluster',
				priority: 25
			});
		}
		if (dossier?.councilDistrict) {
			targets.push({
				key: `district:${dossier.councilDistrict}`,
				aliases: [
					`Council District ${dossier.councilDistrict}`,
					`District ${dossier.councilDistrict}`
				],
				href: `/district/${dossier.councilDistrict}`,
				title: `Open NYC Council District ${dossier.councilDistrict} scorecard`,
				kind: 'district',
				priority: 28
			});
		}

		return targets;
	});

	const yearEventsMap = $derived.by(() => {
		if (!dossier) return {};
		return buildYearEventsMap(dossier, activeAcrisItems, liveReconciliation, chartYearList);
	});

	const unifiedTimeline = $derived.by(() => {
		if (!dossier) return [];
		return buildUnifiedTimeline({
			dossier,
			acrisItems: activeAcrisItems,
			livePlaces: activeLivePlaces,
			liveReconciliation,
			openingSignal,
			residential: residentialProfile
		});
	});

	const filteredTimeline = $derived.by(() => {
		if (timelineFilter === 'all') return unifiedTimeline;
		return unifiedTimeline.filter((e) => e.kind === timelineFilter);
	});

	const compressedHighlights = $derived.by(() => {
		if (!dossier) return [];
		return compressTimelineHighlights({
			events: unifiedTimeline,
			dossier,
			residential: residentialProfile
		});
	});

	const aiStoryBeats = $derived.by(() => {
		if (
			aiFieldNote &&
			aiFieldNote.bbl === dossier?.bbl &&
			aiFieldNote.storyBeats &&
			aiFieldNote.storyBeats.length >= 2
		) {
			return sortStoryBeatsNewestFirst(aiFieldNote.storyBeats);
		}
		return null;
	});

	const activeStoryBeats = $derived(aiStoryBeats ?? compressedHighlights);

	// Order units in a year's DOF record with vacant units first so red bars map 1-to-1 to rows
	function orderedUnits(rec: BuildingDofYear | null | undefined) {
		if (!rec) return [];
		return [...rec.units].sort((a, b) => Number(b.vacant) - Number(a.vacant));
	}

	function shortUnitAddr(addr: string | undefined): string {
		if (!addr) return '';
		const clean = addr.trim();
		const bldg = (dossier?.address || '').trim();
		if (!clean || clean.toLowerCase() === bldg.toLowerCase()) return '';
		return clean;
	}

	function unitTrackRecord(addr: string, upToYear: number): string | null {
		if (!dossier || !addr) return null;
		const norm = addr.toLowerCase().replace(/[^a-z0-9]/g, '');
		if (!norm) return null;
		const matching: Array<{ year: number; vacant: boolean }> = [];
		for (const yr of dossier.dofHistory) {
			if (yr.year > upToYear) continue;
			const hits = yr.units.filter((u) => u.address.toLowerCase().replace(/[^a-z0-9]/g, '') === norm);
			if (hits.length > 0) {
				matching.push({ year: yr.year, vacant: hits.some((h) => h.vacant) });
			}
		}
		if (matching.length < 2) return null;
		matching.sort((a, b) => b.year - a.year);
		if (matching[0].vacant) {
			let streak = 0;
			let sinceYr = matching[0].year;
			for (const m of matching) {
				if (m.vacant) {
					streak++;
					sinceYr = m.year;
				} else break;
			}
			const wasOpenBefore = matching.some((m) => m.year < sinceYr && !m.vacant);
			if (streak >= 2) {
				return wasOpenBefore
					? `Vacant ${streak} yrs (since ${sinceYr})`
					: `Vacant ${streak} yrs (${sinceYr}–${matching[0].year})`;
			}
			if (wasOpenBefore) return `Went vacant in ${sinceYr}`;
		} else {
			const priorVac = matching.find((m) => m.year < matching[0].year && m.vacant);
			if (priorVac) return `Recovered since ${priorVac.year}`;
		}
		return null;
	}

	function openUnitDrawer(year: number, unitIdx: number | null = null, filter: 'all' | 'vacant' = 'all') {
		if (
			unitDrawer &&
			unitDrawer.year === year &&
			unitDrawer.unitIdx === unitIdx &&
			unitDrawer.filter === filter
		) {
			unitDrawer = null;
		} else {
			unitDrawer = { year, unitIdx, filter };
		}
	}

	function jumpToTenants() {
		activeTab = 'tenants';
		showAllRows = false;
		evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	function handleProseAnchor(href: string) {
		if (href === '#tenants') jumpToTenants();
	}

	function jumpToFullDofHistory() {
		activeTab = 'tenants';
		showRawDofTable = true;
		showAllRows = true;
		evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	const askFocusLabel = $derived.by(() => {
		if (isTenantScopedView && focusedTenantScope?.displayName) return focusedTenantScope.displayName;
		if (soleSpaceTenant?.name) return soleSpaceTenant.name;
		if (isSpaceScopedView && focusedFrontage) return focusedFrontage.display;
		return null;
	});

	const askPlaceholder = $derived.by(() => {
		if (isTenantScopedView && focusedTenantScope?.displayName) {
			return `Ask about ${focusedTenantScope.displayName}’s history, inspections, liquor license, or building…`;
		}
		if (soleSpaceTenant?.name) {
			return `Ask about ${soleSpaceTenant.name}’s history, permits, inspections, or owner…`;
		}
		if (isSpaceScopedView && focusedFrontage) {
			return `Ask about ${focusedFrontage.display}’s turnover, permits, tenants, or owner…`;
		}
		if (isResidentialOnly) {
			return 'Ask about sales, taxes, violations, permits, or building history…';
		}
		return 'Ask about debt, permits, tenants, history, or asking rent…';
	});

	const suggestedQuestions = $derived.by(() => {
		if (!dossier) return [];
		const focusedBiz =
			(isTenantScopedView ? focusedTenantScope?.displayName : null) ||
			soleSpaceTenant?.name ||
			null;
		const focusedBizRecord = focusedBiz
			? activeTenantsList.find((t) => tenantNamesMatch(t.name, focusedBiz)) ?? null
			: null;
		return generateBuildingQuestions({
			dossier,
			xray,
			residential: residentialProfile,
			acrisItems: activeAcrisItems,
			latestMortgage: activeLatestMortgage,
			lastSale: activeLastSale,
			hasOpeningSignal: Boolean(openingSignal),
			hasClosingSignal: Boolean(closingSignal),
			focusedTenantName: focusedBiz,
			focusedTenantCategory: focusedBizRecord?.category ?? focusedRestaurantPlace?.primaryType ?? null,
			focusedTenantHasGrade: Boolean(focusedBizRecord?.healthGrade || focusedBizRecord?.awaitingInspection),
			focusedSpaceAddress: focusedFrontage?.display ?? null,
			isFocusedSpaceEvicted: Boolean(focusedFrontage?.hasMarshalEviction),
			isFocusedSpaceReopened: Boolean(focusedFrontage?.hasMarshalEviction && isEvictionReopened),
			reopenedBusinessName: reopenedSpaceBizName || liveReconciliation?.businessName || null,
			activeTenantNames: activeTenantsList.map((t) => t.name),
			formerTenantNames: formerTenantsList.map((t) => t.name)
		});
	});

	function buildAskContext(): string {
		if (!dossier) return '';
		const lines: string[] = [
			...(askFocusLabel
				? [`Current view focus: ${askFocusLabel}${focusedFrontage ? ` at ${focusedFrontage.fullDisplay}` : ''} (inside building ${dossier.address}). Prioritize this specific storefront/doorway in your answer.`]
				: []),
			`Address: ${focusedFrontage ? `${focusedFrontage.fullDisplay} (corner storefront inside ${dossier.address})` : dossier.address} (${dossier.borough}, ZIP ${dossier.zipcode || 'n/a'}), BBL ${dossier.bbl}, Block ${seg.streetName} (${seg.between}), Cluster ${cluster.name} (${pct(cluster.vacancy_rate, 1)} vacancy; block ${pct(seg.rate, 1)}).`,
			`Structure: built ${dossier.yearBuilt || 'n/a'}, ${dossier.floors || 'n/a'} floors, class ${dossier.bldgClass || 'n/a'} (${dossier.landUseLabel}), zoning ${dossier.zoning || 'n/a'}, lot ${dossier.lotFrontFt || '?'}x${dossier.lotDepthFt || '?'} ft, retail area ${dossier.retailAreaSqft ? `${numFmt(dossier.retailAreaSqft)} sq ft` : 'unlisted'}, units ${dossier.unitsRes} res / ${Math.max(0, dossier.unitsTotal - dossier.unitsRes)} comm, assessed ${moneyFmt(dossier.assessedTotal)}.`,
			`Owner: ${dossier.ownerName}.`
		];
		if (dossier.builtFar != null && dossier.maxAllowedFar != null) {
			lines.push(
				`FAR / Air Rights: built ${dossier.builtFar.toFixed(1)} of ${dossier.maxAllowedFar.toFixed(1)} max (${dossier.unusedFarRatio != null ? Math.round(dossier.unusedFarRatio * 100) : 0}% unused).`
			);
		}
		if (dossier.historicDistrict || dossier.landmarkName) {
			lines.push(`Historic/Landmark: ${dossier.historicDistrict || dossier.landmarkName}.`);
		}
		if (dossier.dofHistory.length > 0) {
			lines.push(
				`DOF Storefront History: ${dossier.dofHistory
					.slice(0, 7)
					.map((y) => `${y.year}: ${y.vacant}/${y.total} empty`)
					.join(', ')} (consecutive vacant yrs: ${dossier.consecutiveVacantYears}).`
			);
		}
		if (cleanedFieldSummary) {
			lines.push(`Live Field Note (${aiFieldNote?.verdictTag || 'summary'}): ${cleanedFieldSummary}`);
		}
		if (openingSignal) {
			lines.push(`Post-DOF opening/permit signal: ${openingSignal.label} (${openingSignal.sources.join('+')} ${openingSignal.date || ''}) — ${openingSignal.detail || ''}`);
		}
		if (closingSignal) {
			const partialNote = partialEvictionInfo.isPartial
				? ` [NOTE: City Marshal records do not name the evicted tenant; lockout was at ${partialEvictionInfo.evictedSpace || 'a specific space'} and may NOT have evicted other active ground-floor tenants on this corner/multi-bay lot]`
				: '';
			lines.push(`Post-DOF closing/eviction signal: ${closingSignal.label} (${closingSignal.sources.join('+')} ${closingSignal.date || ''}) — ${closingSignal.detail || ''}${partialNote}`);
		}
		if (liveReconciliation) {
			lines.push(`Live verified status: ${liveReconciliation.status} — ${liveReconciliation.businessName} (source: ${liveReconciliation.source}${liveReconciliation.note ? `, note: ${liveReconciliation.note}` : ''}).`);
		}
		if (activeLivePlaces.length > 0) {
			lines.push(
				`Live Google Places: ${activeLivePlaces
					.map((p) => `${p.name} (${p.businessStatus}${p.rating ? `, ${p.rating}★/${p.reviewCount ?? 0}` : ''})`)
					.join('; ')}.`
			);
		}
		if (spaceLedger?.isMultiSpace) {
			const baySummary = spaceLedger.spaces
				.filter((s) => s.hasStorefrontSignal || s.activeTenants.length > 0 || s.formerTenants.length > 0)
				.map((s) => {
					const act = s.activeTenants.map((t) => t.name).join(', ') || (s.frontage.hasMarshalEviction ? 'commercial eviction' : 'none listed');
					const frm = s.formerTenants.slice(0, 3).map((t) => t.name).join(', ');
					return `${s.frontage.display}: active [${act}]${frm ? `; former [${frm}]` : ''}`;
				});
			if (baySummary.length > 0) {
				lines.push(`Storefront Bays on Lot (${baySummary.length}): ${baySummary.join(' | ')}.`);
			}
		}
		if (dossier.tenants.length > 0) {
			lines.push(
				`Registered NYC Tenants: ${dossier.tenants
					.slice(0, 10)
					.map((t) => `${t.name}${t.address ? ` @ ${t.address}` : ''} [${t.status}, ${t.category}, ${t.source}${t.healthGrade ? `, DOHMH Grade ${t.healthGrade}${t.healthGradeDate ? ` (${t.healthGradeDate.slice(0, 7)})` : ''}` : ''}${t.lastDate ? ` ${t.lastDate.slice(0, 7)}` : ''}]`)
					.join('; ')}.`
			);
		}
		if (xray) {
			lines.push(
				`Landlord X-Ray (${xray.matchedVia}): ${xray.entityName}${xray.businessAddress ? ` (${xray.businessAddress})` : ''} controls ${xray.totalBuildings} NYC buildings (${xray.vacantStorefronts}/${xray.totalStorefronts} storefronts empty). Other buildings: ${xray.buildings
					.filter((b) => !b.isCurrent)
					.slice(0, 6)
					.map((b) => `${b.address} (${b.vacant}/${b.total} empty)`)
					.join(', ') || 'none'}.`
			);
		}
		if (activeAcrisItems.length > 0) {
			lines.push(
				`ACRIS Deeds/Mortgages/Leases: ${activeAcrisItems
					.slice(0, 6)
					.map(
						(a) =>
							`${a.date} ${a.label}${a.amount ? ` ${moneyFmt(a.amount)}` : a.kind === 'sale' ? ' (no price listed)' : ''}${a.partySummary ? ` (${a.partySummary})` : ''}`
					)
					.join('; ')}.`
			);
		}
		if (!activeLastSale && activeLastDeed) {
			lines.push(
				`Last whole-building deed: ${activeLastDeed.date} (${activeLastDeed.isLegacy ? 'legacy pre-2003 ACRIS deed, ' : ''}no sale price listed${activeLastDeed.buyer ? `; grantee: ${activeLastDeed.buyer}` : ''}).`
			);
		}
		if (contextListing?.bbl === dossier.bbl && contextListing.status === 'for_lease') {
			const sp = contextListing.specs;
			const listedSqft = sp?.groundSqft ?? sp?.totalSqft ?? null;
			const totalBays = Math.max(dossier.dofHistory[0]?.total ?? 0, buildingFrontages.length);
			lines.push(
				`Active Retail Lease Listing: ${sp?.listingType === 'sublease' ? 'Sublease' : 'Direct lease'}${listedSqft ? ` ${numFmt(Math.round(listedSqft))} SF` : ''}${dossier.retailAreaSqft ? ` (out of ${numFmt(Math.round(dossier.retailAreaSqft))} SF total retail across ${totalBays || 1} bay${totalBays === 1 ? '' : 's'})` : ''}${contextListing.askingRent ? `, asking ${contextListing.askingRent}` : ''}${contextListing.broker ? ` via ${contextListing.broker}` : ''}.`
			);
		}
		if (dossier.activeSidewalkShed) {
			lines.push(
				`Active DOB Sidewalk Shed: issued ${dossier.activeSidewalkShed.issuedDate}, up ${dossier.activeSidewalkShed.daysUp} days (${dossier.activeSidewalkShed.monthsUp} months), expires ${dossier.activeSidewalkShed.expiredDate}.`
			);
		}
		if (dossier.permits.length > 0) {
			lines.push(
				`Recent DOB Permits & Filings: ${dossier.permits
					.slice(0, 6)
					.map((p) => {
						const extras = [
							p.isPendingFiling ? 'pre-permit filing' : null,
							p.workOnFloor ? `floor: ${p.workOnFloor}` : null,
							p.expiredDate ? `thru ${p.expiredDate.slice(0, 7)}` : null,
							p.estimatedCost ? `est. ${moneyFmt(p.estimatedCost)}` : null,
							p.contractor ? `contractor: ${p.contractor}` : null,
							p.architect ? `architect: ${p.architect}` : null,
							p.ownerName ? `owner contact: ${p.ownerName}` : null
						]
							.filter(Boolean)
							.join(', ');
						return `${p.date.slice(0, 7)} ${explainPermitType(p.jobType, p.workType)} (${p.status}${extras ? `; ${extras}` : ''}): ${(p.description || '').slice(0, 140)}`;
					})
					.join(' | ')}.`
			);
		}
		if (dossier.oathCases.length > 0) {
			lines.push(
				`OATH Tickets (${dossier.oathCases.length}): ${dossier.oathCases
					.slice(0, 4)
					.map((o) => `${o.date} ${o.agency}: ${o.description.slice(0, 70)}${o.amount ? ` ($${o.amount})` : ''}`)
					.join(' | ')}.`
			);
		}
		if (dossier.complaints311.length > 0) {
			lines.push(
				`311 Reports (${dossier.complaints311.length}): ${dossier.complaints311
					.slice(0, 4)
					.map((c) => `${c.date} ${c.type} (${c.descriptor || c.status})`)
					.join(' | ')}.`
			);
		}
		const activeCannabis = dossier.cannabisEnforcement ?? residentialProfile?.cannabisEnforcement ?? null;
		if (activeCannabis) {
			lines.push(
				`NYC Sheriff / OATH ${activeCannabis.isCannabis !== false ? 'Unlicensed Cannabis' : ''} Enforcement: ${activeCannabis.count} summons(es)${activeCannabis.respondent ? ` naming ${activeCannabis.respondent}` : ''}${activeCannabis.address ? ` at ${activeCannabis.address}` : ''}${activeCannabis.latestDate ? ` (latest ${activeCannabis.latestDate})` : ''}${activeCannabis.totalPenalty > 0 ? `, $${numFmt(activeCannabis.totalPenalty)} assessed` : ''}.`
			);
		}
		if (residentialProfile) {
			const rp = residentialProfile;
			const bits: string[] = [];
			if (rp.stats.salesCount > 0 && rp.stats.medianSalePrice) {
				bits.push(`${rp.stats.salesCount} unit sales, median ${moneyFmt(rp.stats.medianSalePrice)}${rp.stats.medianPricePerSqft ? ` ($${numFmt(rp.stats.medianPricePerSqft)}/sf)` : ''}`);
			}
			if (rp.managingAgent?.name && !rp.coopIntel?.managingAgent) {
				bits.push(
					`HPD managing agent: ${rp.managingAgent.name}${rp.managingAgent.office?.display ? ` (${rp.managingAgent.office.display})` : ''}`
				);
			}
			if (rp.coopIntel) {
				const ci = rp.coopIntel;
				if (ci.managingAgent) bits.push(`Co-op managing agent: ${ci.managingAgent}`);
				if (ci.boardOfficer) bits.push(`Co-op officer: ${ci.boardOfficer}`);
				if (ci.underlyingMortgage) {
					bits.push(`Co-op underlying mortgage: ${moneyFmt(ci.underlyingMortgage.amount)} (${ci.underlyingMortgage.date.slice(0, 4)})${ci.estDebtPerUnit ? ` (~${moneyFmt(ci.estDebtPerUnit)}/apt)` : ''}`);
				}
				if (ci.hasGroundLease) bits.push('Land-lease co-op (recorded ground lease)');
				if (ci.uccLoanUnitCount > 0) bits.push(`${ci.uccLoanUnitCount} apartments with ACRIS UCC-1 co-op share loans`);
				if (ci.dobRenoUnitCount > 0) bits.push(`${ci.dobRenoUnitCount} apartments with DOB renovation filings`);
			}
			if (rp.rentStabilization) bits.push(`${rp.rentStabilization.latestUnits} rent-stabilized units (${rp.rentStabilization.latestYear})`);
			if (rp.energyGrade) bits.push(`LL33 energy grade ${rp.energyGrade.grade} (score ${rp.energyGrade.score})`);
			if (rp.facadeSafety) bits.push(`LL11 facade: ${rp.facadeSafety.status}`);
			if (rp.hpdViolations) bits.push(`HPD open violations: ${rp.hpdViolations.openTotal} (${rp.hpdViolations.openClassC} Class C)`);
			if (rp.hpdLitigation) bits.push(`HPD Housing Litigation: ${rp.hpdLitigation.open} open (${rp.hpdLitigation.total} total, ${rp.hpdLitigation.judgements} judgments)`);
			if (rp.dobComplaints) bits.push(`DOB Complaints: ${rp.dobComplaints.active} active${rp.dobComplaints.stopWorkOrders > 0 ? ` (${rp.dobComplaints.stopWorkOrders} Stop Work Order)` : ''}`);
			if (rp.elevators) bits.push(`Elevators: ${rp.elevators.total} (${rp.elevators.outOfService} out of service)`);
			if (rp.boilers) bits.push(`Boilers: ${rp.boilers.total} (${rp.boilers.defects} defects)`);
			if (rp.certificateOfOccupancy?.issuedDate) bits.push(`Certificate of Occupancy: ${rp.certificateOfOccupancy.status || 'Issued'} (${rp.certificateOfOccupancy.issuedDate.slice(0, 4)})`);
			if (rp.lpcPermits && rp.lpcPermits.length > 0) {
				bits.push(`LPC Landmarks Permits (${rp.lpcPermits.length}): latest ${rp.lpcPermits[0].docket} ${rp.lpcPermits[0].date} (${rp.lpcPermits[0].workTypes})`);
			}
			if (rp.cannabisEnforcement && !dossier.cannabisEnforcement) bits.push(`NYC Sheriff/Cannabis enforcement: ${rp.cannabisEnforcement.count} record(s), latest ${rp.cannabisEnforcement.latestDate || 'recent'}`);
			if (rp.ll97Exposure) {
				const ll = rp.ll97Exposure;
				bits.push(
					`LL97 carbon exposure (${ll.ghgTons} tCO2e/yr vs ${ll.limit2024Tons}t 2024 cap / ${ll.limit2030Tons}t 2030 cap): est. ${ll.estFine2024 > 0 ? `$${numFmt(ll.estFine2024)}/yr now` : '$0 now'}, ${ll.estFine2030 > 0 ? `$${numFmt(ll.estFine2030)}/yr in 2030` : 'compliant in 2030'}${ll.estFinePerUnit2030 ? ` (~$${numFmt(ll.estFinePerUnit2030)}/unit)` : ''}`
				);
			}
			if (rp.lpcArchitecture) {
				const la = rp.lpcArchitecture;
				const parts = [la.style, la.material, la.buildType, la.architect ? `architect ${la.architect}` : null, la.originalOwner ? `original owner ${la.originalOwner}` : null].filter(Boolean);
				if (parts.length > 0) bits.push(`LPC Architectural record: ${parts.join(', ')}`);
			}
			if (rp.taxLien) bits.push(`On NYC Tax Lien Sale list (${rp.taxLien.month})`);
			if (rp.marshalEvictions && rp.marshalEvictions.total > 0) {
				bits.push(`Marshal evictions: ${rp.marshalEvictions.total} (${rp.marshalEvictions.commercial} commercial)`);
			}
			if (bits.length > 0) lines.push(`Residential & Building Health: ${bits.join('; ')}.`);
		}
		const clusterPed = data.corridorContext?.byCluster?.[cluster.id]?.pedestrians;
		if (clusterPed) {
			lines.push(
				`Corridor Pedestrian Foot Traffic (NYC DOT ${clusterPed.latestPeriod}): ${numFmt(clusterPed.peakPm)}/hr PM peak (${clusterPed.yoyPct !== null ? `${clusterPed.yoyPct >= 0 ? '+' : ''}${clusterPed.yoyPct}% YoY` : 'monitored'}) near ${clusterPed.topLocation}.`
			);
		}
		const clusterHousing = data.corridorContext?.byCluster?.[cluster.id]?.housingPipeline;
		if (clusterHousing) {
			lines.push(
				`Neighborhood Housing Pipeline (NYC Planning ${clusterHousing.ntaName}): ${numFmt(clusterHousing.completed2020To2026)} new apartments completed 2020–2026, ${numFmt(clusterHousing.underConstruction)} permitted/under construction.`
			);
		}
		const clusterFlood = data.corridorContext?.byCluster?.[cluster.id]?.floodRisk;
		if (clusterFlood) {
			lines.push(
				`NYC Flood Vulnerability Index: ${clusterFlood.tier} risk area (${clusterFlood.highRiskPct}% of corridor storefronts in high-vulnerability tracts).`
			);
		}
		return lines.join('\n');
	}

	const healthSignalsCount = $derived(
		(dossier?.permits.length ?? 0) +
			(residentialProfile?.lpcPermits?.length ?? 0) +
			(dossier?.oathCases.length ?? 0) +
			(dossier?.complaints311.length ?? 0)
	);
	const moneySignalsCount = $derived(
		activeAcrisItems.length +
			(xray && xray.totalBuildings >= 2 ? 1 : 0) +
			(residentialProfile?.stats.salesCount ? 1 : 0)
	);

	const drawerYearRec = $derived.by(() => {
		if (!unitDrawer || !dossier) return null;
		return dossier.dofHistory.find((y) => y.year === unitDrawer!.year) ?? null;
	});

	const drawerUnits = $derived.by(() => {
		const all = orderedUnits(drawerYearRec);
		if (!unitDrawer) return [];
		if (unitDrawer.filter === 'vacant') {
			return all
				.map((u, idx) => ({ u, idx }))
				.filter(({ u }) => u.vacant);
		}
		return all.map((u, idx) => ({ u, idx }));
	});

	const buildingTrajectory = $derived.by(() => {
		if (!dossier || dossier.dofHistory.length < 2) {
			return null;
		}
		const chrono = [...dossier.dofHistory].sort((a, b) => a.year - b.year);
		const first = chrono[0];
		const prev = chrono[chrono.length - 2];
		const latest = chrono[chrono.length - 1];
		const latestRate = latest.vacant / Math.max(1, latest.total);
		const prevRate = prev.vacant / Math.max(1, prev.total);
		const firstRate = first.vacant / Math.max(1, first.total);

		if (liveReconciliation?.status === 'reopened' && latest.vacant > 0) {
			return {
				tone: 'better' as const,
				badge: '● Reopened',
				detail: `${liveReconciliation.businessName} confirmed open now (was ${latest.vacant}/${latest.total} empty in DOF ${latest.year})`
			};
		}
		if (
			(liveReconciliation?.status === 'demolished' || liveReconciliation?.status === 'redevelopment') &&
			latest.vacant > 0
		) {
			return {
				tone: 'steady' as const,
				badge: liveReconciliation.status === 'demolished' ? 'Demolished' : 'Redevelopment',
				detail: `Was ${latest.vacant}/${latest.total} flagged empty in DOF ${latest.year} — now cleared/redeveloping`
			};
		}

		const recentPrior = chrono.filter((y) => y.year < latest.year && y.year >= latest.year - 3);
		let recentPeak: BuildingDofYear | null = null;
		for (const y of recentPrior) {
			if (!recentPeak || y.vacant > recentPeak.vacant) recentPeak = y;
		}

		// 1. Improved year-over-year
		if (latest.vacant < prev.vacant || latestRate < prevRate - 0.05) {
			return {
				tone: 'better' as const,
				badge: '↓ Improving',
				detail:
					latest.vacant === 0
						? `Recovered from ${prev.vacant}/${prev.total} empty (${prev.year}) to all ${latest.total} open (${latest.year})`
						: `Fell from ${prev.vacant}/${prev.total} empty (${prev.year}) to ${latest.vacant}/${latest.total} (${latest.year})`
			};
		}

		// 2. Worsened year-over-year
		if (latest.vacant > prev.vacant || latestRate > prevRate + 0.05) {
			return {
				tone: 'worse' as const,
				badge: '↑ Worsening',
				detail: `Rose from ${prev.vacant}/${prev.total} empty (${prev.year}) to ${latest.vacant}/${latest.total} (${latest.year})`
			};
		}

		// 3. Recently recovered and holding full (e.g. 2/3 empty in 2023 -> 0/3 in 2024 & 2025)
		if (latest.vacant === 0 && recentPeak && recentPeak.vacant > 0) {
			let fullSince = latest.year;
			for (let i = chrono.length - 1; i >= 0; i--) {
				if (chrono[i].vacant === 0) fullSince = chrono[i].year;
				else break;
			}
			return {
				tone: 'better' as const,
				badge: '↓ Improved',
				detail: `Recovered from ${recentPeak.vacant}/${recentPeak.total} empty (${recentPeak.year}) — all ${latest.total} open since ${fullSince}`
			};
		}

		// 4. Persistently worse than starting baseline
		if (latest.vacant > 0 && latestRate > firstRate + 0.05) {
			return {
				tone: 'worse' as const,
				badge: '↑ Worsened',
				detail: `Up from ${first.vacant}/${first.total} empty (${first.year}) to ${latest.vacant}/${latest.total} (${latest.year})`
			};
		}

		// 5. No change (stuck vacant vs consistently open)
		if (latest.vacant > 0) {
			return {
				tone: 'chronic' as const,
				badge: '→ No change',
				detail: `Unchanged at ${latest.vacant}/${latest.total} empty (${dossier.consecutiveVacantYears >= 2 ? `${dossier.consecutiveVacantYears} yrs running` : `since ${prev.year}`})`
			};
		}

		return {
			tone: 'steady' as const,
			badge: '→ No change',
			detail: `Consistently open (${first.year}–${latest.year})`
		};
	});
	let healthSectionEl: HTMLElement | undefined = $state();
	let visionAudit = $state<StreetViewAuditResult | null>(null);

	// Non-blocking Gemini Decision 2 visual Street View audit (commercial storefronts only, 14d server cache + client cache)
	$effect(() => {
		const d = dossier;
		const resOnly = isResidentialOnly;
		const isClosed2026 = Boolean(closingSignal || liveReconciliation?.status === 'closed');
		if (!d || resOnly || !d.streetViewAvailable) {
			visionAudit = null;
			return;
		}
		const cacheKey = `${d.bbl}${isClosed2026 ? ':c26' : ''}`;
		const cached = visionAuditClientCache.get(cacheKey);
		if (cached) {
			visionAudit = cached;
			return;
		}
		visionAudit = null;
		const controller = new AbortController();
		const latestDof = d.dofHistory?.[0];
		fetch('/api/ai/vision-audit', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				bbl: d.bbl,
				address: d.address,
				borough: d.borough,
				clusterId: cluster.id,
				zipcode: d.zipcode,
				lat: d.lat,
				lng: d.lng,
				panoId: d.streetViewPanoId ?? null,
				heading: d.streetViewHeading ?? null,
				pitch: d.streetViewPitch ?? null,
				dofVacant: latestDof?.vacant ?? 0,
				dofTotal: latestDof?.total ?? 0,
				closed2026: isClosed2026,
				captureDate: d.streetViewDate
			}),
			signal: controller.signal
		})
			.then((r) => (r.ok ? (r.json() as Promise<StreetViewAuditResult>) : null))
			.then((res) => {
				if (!controller.signal.aborted && res && res.bbl === d.bbl) {
					visionAudit = res;
					visionAuditClientCache.set(cacheKey, res);
				}
			})
			.catch(() => {});
		return () => controller.abort();
	});

	const vzCluster = $derived(data.corridorContext?.byCluster?.[cluster.id]?.visionZero ?? null);

	// Auto-context when arriving from the Street Safety lens (NO manual mode toggle on the building page):
	// quietly surface the block's 24-month NYPD pedestrian/cyclist injury count as one calm factual pill.
	const arrivedFromSafety = $derived(
		page.url.searchParams.get('from') === 'safety' || page.url.searchParams.get('lens') === 'safety'
	);
	let blockSafetyContext = $state<{
		segmentId: string;
		pedInjured: number;
		cycInjured: number;
		killed: number;
	} | null>(null);

	$effect(() => {
		const sid = seg.id;
		const active = arrivedFromSafety;
		if (!active || blockSafetyContext?.segmentId === sid) return;
		const controller = new AbortController();
		fetch(`/api/safety?segment=${encodeURIComponent(sid)}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((raw: { segment?: { pedInjured: number; cycInjured: number; killed: number } } | null) => {
				if (!controller.signal.aborted && raw?.segment) {
					blockSafetyContext = { segmentId: sid, ...raw.segment };
				}
			})
			.catch(() => {});
		return () => controller.abort();
	});
	const vzBlockCorridor = $derived(vzCluster?.segmentCorridor?.[seg.id] ?? null);
	const vzBlockCorner = $derived(vzCluster?.segmentCorner?.[seg.id] ?? null);

	const isResidentialDominant = $derived.by(() => {
		if (isResidentialOnly) return true;
		if (!dossier) return false;
		const rp = residentialProfile;
		const resCount = rp?.residentialUnitCount ?? dossier.unitsRes ?? 0;
		const isCondoOrCoop =
			rp?.ownershipKind === 'condo' ||
			rp?.ownershipKind === 'coop' ||
			Boolean(dossier.isCondo);
		const latestDof = dossier.dofHistory[0];
		const noOrTinyAlwaysOpenCommercial =
			(!latestDof || latestDof.total <= 2) &&
			dossier.dofHistory.every((y) => y.vacant === 0) &&
			!closingSignal &&
			!openingSignal;
		const hasRealStackingPlan = Boolean(rp?.hasStructuredGrid && resCount >= 4);
		return isCondoOrCoop && noOrTinyAlwaysOpenCommercial && (resCount >= 20 || hasRealStackingPlan);
	});

	const notableSignals = $derived.by(() => {
		if (!dossier) return [] as NotableBuildingSignal[];
		const raw = extractNotableBuildingSignals({
			facadeSafety: residentialProfile?.facadeSafety ?? null,
			taxLien: residentialProfile?.taxLien ?? null,
			marshalEvictions: residentialProfile?.marshalEvictions ?? null,
			hpdClassC: residentialProfile?.hpdViolations?.openClassC ?? null,
			// Hero already displays the official NYC LL33 Energy Grade plaque directly above
			energyGrade: null,
			bedbugInfested: residentialProfile?.bedbugReport?.infestedUnits ?? null,
			rentStabUnits: residentialProfile?.rentStabilization?.latestUnits ?? null,
			lastSale: activeLastSale,
			builtFar: dossier.builtFar,
			maxAllowedFar: dossier.maxAllowedFar,
			unusedFarRatio: dossier.unusedFarRatio,
			historicLabel: dossier.historicDistrict || dossier.landmarkName || null,
			safetyCorridorName: vzBlockCorridor,
			priorityCorner: vzBlockCorner,
			landLeaseCoop: Boolean(residentialProfile?.coopIntel?.hasGroundLease),
			hpdLitigation: residentialProfile?.hpdLitigation ?? null,
			dobComplaints: residentialProfile?.dobComplaints ?? null,
			elevators: residentialProfile?.elevators ?? null,
			boilers: residentialProfile?.boilers ?? null,
			lpcPermits: residentialProfile?.lpcPermits ?? null,
			cannabisEnforcement: dossier.cannabisEnforcement ?? residentialProfile?.cannabisEnforcement ?? null,
			ll97Exposure: residentialProfile?.ll97Exposure ?? null,
			floodRiskTier: data.corridorContext?.byCluster?.[cluster.id]?.floodRisk?.tier ?? null
		});
		// Suppress pills already displayed prominently inside the Field Note's closingSignal filing bar
		const closingText = closingSignal
			? `${closingSignal.label} ${closingSignal.sources.join(' ')}`
			: '';
		const tenureAlreadyShowsRentStab = Boolean(
			buildingUnitsTenureSub?.label && /rent-stabilized/i.test(buildingUnitsTenureSub.label)
		);
		return raw.filter((sig) => {
			if (sig.key === 'evictions-comm' && /evict|marshal/i.test(closingText)) return false;
			if (sig.key === 'sheriff-cannabis' && /cannabis|sheriff/i.test(closingText)) return false;
			if (sig.key === 'rent-stab' && tenureAlreadyShowsRentStab) return false;
			return true;
		});
	});

	const heroAlreadyShowsTenants = $derived(
		Boolean(
			roomLineage ||
				(!hideDuplicateHeroChips &&
					(heroActiveTenants.length > 0 || heroFormerHospitality.length > 0))
		)
	);

	const dedupedDiagEvidence = $derived.by(() => {
		if (!vacancyDiagnosis || vacancyDiagnosis.bbl !== dossier?.bbl) return [] as string[];
		const shownKeys = new Set(notableSignals.map((s) => s.key));
		const closingText = closingSignal
			? `${closingSignal.label} ${closingSignal.sources.join(' ')}`
			: '';
		return (vacancyDiagnosis.evidence ?? []).filter((item) => {
			if ((shownKeys.has('evictions-comm') || /evict|marshal/i.test(closingText)) && /marshal|evict/i.test(item)) {
				return false;
			}
			if ((shownKeys.has('sheriff-cannabis') || /cannabis|sheriff/i.test(closingText)) && /cannabis|sheriff/i.test(item)) {
				return false;
			}
			if (shownKeys.has('historic') && /landmark|historic\s+district/i.test(item)) {
				return false;
			}
			return true;
		});
	});

	function handleSignalClick(sig: NotableBuildingSignal) {
		if (sig.action === 'acris') {
			activeTab = 'money';
			showAllRows = false;
			evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		} else if (sig.action === 'health') {
			if (isResidentialOnly && healthSectionEl) {
				healthSectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
			} else {
				activeTab = 'health';
				healthSubFilter = 'all';
				showAllRows = false;
				evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}
		}
	}

	const hasLinkableOwner = $derived(
		Boolean(
			dossier?.ownerName &&
				!/^(unknown|unlisted|n\/a|none|-|city of new york)$/i.test(dossier.ownerName.trim())
		)
	);

	const ownerPortfolioHref = $derived(
		hasLinkableOwner && dossier
			? `/landlord/${dossier.bbl}?owner=${encodeURIComponent(dossier.ownerName || '')}`
			: null
	);

	const leaseOutreach = $derived.by(() => {
		const ma = residentialProfile?.managingAgent;
		if (!ma?.name || !dossier) {
			return { name: null as string | null, href: null as string | null, label: 'Manager' };
		}
		if (isBuildingSelfManaged && ownerPortfolioHref) {
			return { name: ma.name, href: ownerPortfolioHref, label: 'Owner' };
		}
		return {
			name: ma.name,
			href: managingAgentHref(ma.name, { office: ma.office, bbl: dossier.bbl }),
			label: 'Manager'
		};
	});

	const ownerHeadline = $derived(xray ? formatPortfolioEntityHeadline(xray) : null);

	const nearbyPortfolio = $derived.by(() => {
		if (!xray || !dossier || xray.totalBuildings < 2) return null;
		return computeNearbyPortfolioBuildings({
			seedBbl: dossier.bbl,
			seedLat: dossier.lat,
			seedLng: dossier.lng,
			seedBorough: dossier.borough,
			buildings: xray.buildings,
			otherBuildings: xray.otherBuildings,
			buildHref: (id, address) => buildingHref(id, { address })
		});
	});

	// Show the 1-row Owner & Footprint Strip automatically below the Field Note on building-wide views,
	// while keeping tenant/space restaurant spotlights focused on the storefront.
	const showOwnerStrip = $derived(
		Boolean(hasInterestingXray && xray && !isTenantScopedView && !isSpaceScopedView)
	);

	const leaseCardContext = $derived.by(() => {
		const d = dossier;
		if (!d) {
			return {
				eligible: false,
				shouldShow: false,
				vacantUnits: [] as Array<{ address: string; vacant: boolean }>,
				vacantLabel: null as string | null,
				svForLease: false,
				windowSignText: null as string | null,
				windowSignDate: null as string | null,
				portfolioListings: [] as Array<{
					bbl: string;
					address: string;
					broker: string | null;
					askingRent: string | null;
					monthlyRentUsd: number | null;
					annualPerSqftUsd: number | null;
				}>,
				preVacancyHints: [] as string[],
				recordedLeaseHint: null as string | null,
				priorFoodTenant: null as string | null
			};
		}
		const eligible = !isResidentialOnly && !isCivicBuilding && !isTenantScopedView;
		const vacantUnits = d.dofHistory[0]?.units?.filter((u) => u.vacant) ?? [];
		const vacantLabel = vacantUnits[0]?.address || null;
		const svForLease = Boolean(
			(visionAudit?.bbl === d.bbl &&
				(visionAudit.signals.some((s) => /for\s+lease/i.test(s)) || Boolean(visionAudit.signageText))) ||
				persistedWindowSign?.signageText
		);
		const windowSignText =
			(visionAudit?.bbl === d.bbl ? visionAudit.signageText : null) ??
			persistedWindowSign?.signageText ??
			null;
		const windowSignDate =
			(visionAudit?.bbl === d.bbl ? visionAudit.captureDate : null) ??
			persistedWindowSign?.captureDate ??
			d.streetViewDate ??
			null;

		const portfolioListings: Array<{
			bbl: string;
			address: string;
			broker: string | null;
			askingRent: string | null;
			monthlyRentUsd: number | null;
			annualPerSqftUsd: number | null;
		}> = [];
		const byBbl = liveSignals.listings?.byBbl;
		if (byBbl && xray && xray.bbl === d.bbl && xray.buildings?.length) {
			for (const pb of xray.buildings) {
				if (!pb.bbl || pb.bbl === d.bbl) continue;
				const hit = byBbl[pb.bbl];
				if (!hit) continue;
				portfolioListings.push({
					bbl: hit.bbl,
					address: hit.address,
					broker: hit.broker,
					askingRent: hit.askingRent,
					monthlyRentUsd: hit.monthlyRentUsd,
					annualPerSqftUsd: hit.annualPerSqftUsd
				});
				if (portfolioListings.length >= 2) break;
			}
		}

		const preVacancyHints: string[] = [];
		if (closingSignal?.kind === 'evicted' && !isEvictionReopened) {
			preVacancyHints.push(
				`City Marshal commercial eviction (${closingSignal.date?.slice(0, 10) || 'recent'}) — space may not have hit broker portals yet`
			);
		}
		const recentPrepPermit = d.permits.find((p) => {
			const yr = parseInt((p.date || '').slice(0, 4), 10);
			if (!Number.isFinite(yr) || yr < 2025) return false;
			return /\b(?:storefront|vanilla\s*box|white\s*box|interior\s+demo|retail\s+space|combine\s+retail|commercial\s+space)\b/i.test(
				`${p.description || ''} ${p.workType || ''}`
			);
		});
		if (recentPrepPermit) {
			preVacancyHints.push(
				`DOB storefront / prep permit (${recentPrepPermit.date.slice(0, 7)}) — landlord prep often precedes listing`
			);
		}

		const acrisLease =
			acrisData?.bbl === d.bbl ? acrisData.items.find((it) => it.kind === 'lease') : null;
		const recordedLeaseHint = latestCommercialLease
			? `DOF: ${latestCommercialLease.label}`
			: acrisLease
				? `ACRIS ${acrisLease.label} (${acrisLease.date.slice(0, 4)}${acrisLease.party2 ? ` · ${acrisLease.party2}` : ''})`
				: null;

		const priorFoodTenant =
			vacantUnits.length > 0
				? (d.tenants.find(
						(t) =>
							t.status !== 'active' &&
							(t.source === 'DOHMH' ||
								t.source === 'DOHMH_ARCHIVE' ||
								t.source === 'SLA_ARCHIVE' ||
								t.source === 'OPEN_RESTAURANTS' ||
								/\b(?:restaurant|cafe|bakery|bar|pizza|coffee|deli|food)\b/i.test(t.category || ''))
					)?.name ?? null)
				: null;

		const isActivelyVacantOrClosing =
			(vacantUnits.length > 0 && liveReconciliation?.status !== 'reopened') ||
			(Boolean(closingSignal) && !isEvictionReopened);
		const shouldShow =
			eligible &&
			Boolean(
				leaseCardForceOpen ||
					contextListingLoading ||
					contextListingPeeking ||
					contextListingError ||
					contextListing?.bbl === d.bbl ||
					activeListing?.status === 'for_lease' ||
					isActivelyVacantOrClosing ||
					svForLease ||
					portfolioListings.length > 0 ||
					listingPastHistory.length > 0 ||
					preVacancyHints.length > 0
			);

		return {
			eligible,
			shouldShow,
			vacantUnits,
			vacantLabel,
			svForLease,
			windowSignText,
			windowSignDate,
			portfolioListings,
			preVacancyHints: preVacancyHints.slice(0, 2),
			recordedLeaseHint,
			priorFoodTenant
		};
	});

	const hasStorefrontSpotlight = $derived(
		Boolean(
			(focusedTenant && !isTenantScopedView) ||
				(isTenantScopedView && focusedTenantScope) ||
				soleSpaceTenant ||
				roomLineage ||
				(!hideDuplicateHeroChips &&
					(heroActiveTenants.length > 0 ||
						heroCoTenants.length > 0 ||
						heroFormerHospitality.length > 0 ||
						heroSiblingSpaces.length > 0 ||
						heroLotWideActive.length > 0)) ||
				(!heroAlreadyShowsTenants && tenantEras.length > 0)
		)
	);

	function openLeaseCheckFromSidebar() {
		leaseCardForceOpen = true;
		void checkStorefrontListing();
	}

	let leaseSectionEl: HTMLElement | null = $state(null);

	function scrollToLeaseCard() {
		leaseCardForceOpen = true;
		leaseSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	const wholeBuildingActiveWork = $derived.by(() => {
		if (!dossier || isResidentialOnly || isCivicBuilding) return null;
		return selectActiveStorefrontWork(dossier.permits, residentialProfile?.lpcPermits ?? null);
	});

	const activeStorefrontWork = $derived.by(() => {
		if (!dossier || isResidentialOnly || isCivicBuilding) return null;
		// When a specific doorway bay on a multi-bay lot is selected (including clicking a named tenant
		// tile like "79 Grand · Uniform Object · $60k buildout" or primary-frontage "50 Lincoln · Ginos Son Pizza · DOB review"),
		// always show permits scoped to that doorway!
		if (focusedFrontage && spaceLedger?.isMultiSpace) {
			const scopeAddr = focusedFrontage.fullDisplay ?? focusedFrontage.display ?? null;
			return selectActiveStorefrontWork(
				dossier.permits,
				residentialProfile?.lpcPermits ?? null,
				new Date(),
				scopeAddr
			);
		}
		if (isTenantScopedView) {
			if (spaceLedger?.isMultiSpace) {
				const candidateAddrs = [
					spaceLedger.primaryFrontage?.fullDisplay,
					spaceLedger.primaryFrontage?.display,
					focusedTenantScope?.matchedTenant?.address,
					...(focusedTenantScope?.matchedTenant?.addresses ?? [])
				].filter((a): a is string => Boolean(a));
				for (const addr of candidateAddrs) {
					const found = selectActiveStorefrontWork(
						dossier.permits,
						residentialProfile?.lpcPermits ?? null,
						new Date(),
						addr
					);
					if (found) return found;
				}
			}
			return null;
		}
		return wholeBuildingActiveWork;
	});

	const turnoverPressClientCache = new Map<string, TurnoverPressLookupResult>();
	let turnoverPressState = $state<{ key: string; data: TurnoverPressLookupResult } | null>(null);

	// Fires ONLY on active turnover storefronts (buildouts, pending liquor licenses, Marshal evictions,
	// recent closings, or vacant/listed storefronts — never on quiet stable retail).
	const focusedTurnoverPressTarget = $derived.by(() => {
		if (!dossier || isResidentialOnly || isCivicBuilding) return null;
		// When viewing a specific active restaurant/cultural tenant in ?tenant= mode, let PRESS & GUIDES own the hero
		if (isTenantScopedView && (focusedDiningPressTarget || focusedCulturalPressTarget)) return null;

		const hasActiveBuildout = Boolean(
			activeStorefrontWork &&
				(activeStorefrontWork.permits.length > 0 || activeStorefrontWork.lpcPermits.length > 0)
		);
		const hasOpening = Boolean(openingSignal || hasActiveBuildout);
		const hasClosing = Boolean(
			closingSignal ||
				focusedFrontage?.hasMarshalEviction ||
				liveReconciliation?.status === 'closed' ||
				liveReconciliation?.status === 'demolished'
		);
		const latestDofVac = dossier.dofHistory[0]?.vacant ?? 0;
		const hasListing = Boolean(
			(contextListing?.bbl === dossier.bbl && contextListing.status === 'for_lease') ||
				activeListing?.status === 'for_lease'
		);
		const hasVacancy = Boolean(
			latestDofVac > 0 || hasListing || liveReconciliation?.status === 'vacant'
		);

		if (!hasOpening && !hasClosing && !hasVacancy) return null;

		const kind: TurnoverPressKind = hasOpening ? 'opening' : hasClosing ? 'closing' : 'vacant';
		const address = (focusedFrontage?.display || dossier.address || '').trim();
		if (address.length < 4) return null;

		// Extract a clean incoming/outgoing tenant name if an authoritative turnover signal names one
		let tenantName = '';
		if (kind === 'opening') {
			const sigLabel = (openingSignal?.label || '').trim();
			const incomingTenant = activeTenantsList.find((t) => t.awaitingInspection)?.name || '';
			if (incomingTenant) {
				tenantName = incomingTenant;
			} else if (
				sigLabel &&
				!/^(?:dob|permit|alteration|buildout|redevelopment|commercial|liquor|sla|new\s+permit)/i.test(sigLabel)
			) {
				tenantName = sigLabel;
			}
		} else if (kind === 'closing' || kind === 'vacant') {
			const formerHero =
				isTenantScopedView && focusedTenantScope?.bucket === 'former'
					? focusedTenantScope.displayName
					: formerTenantsList[0]?.name || '';
			if (formerHero) tenantName = formerHero;
		}

		return {
			key: `${dossier.bbl}:${kind}:${address.toLowerCase()}${tenantName ? `:${tenantName.toLowerCase()}` : ''}`,
			bbl: dossier.bbl,
			address,
			borough: dossier.borough || '',
			kind,
			tenantName
		};
	});

	const activeTurnoverPress = $derived.by(() => {
		const target = focusedTurnoverPressTarget;
		if (!target) return null;
		const payload =
			turnoverPressState?.key === target.key
				? turnoverPressState.data
				: turnoverPressClientCache.get(target.key) ?? null;
		if (!payload || payload.press.length === 0) return null;
		// Deduplicate against any URL already rendered in PRESS & GUIDES
		const existingUrls = new Set((activePressStrip?.items || []).map((i) => i.url));
		const filtered = payload.press.filter((item) => !existingUrls.has(item.url));
		return filtered.length > 0 ? filtered : null;
	});

	const turnoverPressInFlight = new Set<string>();

	$effect(() => {
		const target = focusedTurnoverPressTarget;
		if (!target) return;
		const memHit = turnoverPressClientCache.get(target.key);
		if (memHit) {
			if (turnoverPressState?.key !== target.key) {
				turnoverPressState = { key: target.key, data: memHit };
			}
			return;
		}
		if (turnoverPressInFlight.has(target.key)) return;
		turnoverPressInFlight.add(target.key);
		const controller = new AbortController();
		const params = new URLSearchParams({
			address: target.address,
			kind: target.kind,
			bbl: target.bbl
		});
		if (target.borough) params.set('borough', target.borough);
		if (target.tenantName) params.set('tenant', target.tenantName);

		fetch(`/api/turnover-press?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? (r.json() as Promise<TurnoverPressLookupResult>) : null))
			.then((payload) => {
				if (!payload || controller.signal.aborted) return;
				if (payload.configured) {
					turnoverPressClientCache.set(target.key, payload);
				}
				turnoverPressState = { key: target.key, data: payload };
			})
			.catch(() => {
				// Silent progressive enhancement
			})
			.finally(() => {
				turnoverPressInFlight.delete(target.key);
			});

		return () => {
			controller.abort();
			turnoverPressInFlight.delete(target.key);
		};
	});

	const frontageBayMapModel = $derived.by(() => {
		if (!ssrDossier || !spaceLedger || isResidentialOnly || isCivicBuilding) return null;
		const cl = contextListing?.bbl === ssrDossier.bbl ? contextListing : null;
		const listingInput =
			cl && cl.status === 'for_lease'
				? {
						status: cl.status,
						address: cl.address ?? null,
						groundSqft: cl.specs?.groundSqft ?? null,
						totalSqft: cl.specs?.totalSqft ?? null,
						askingRent: cl.askingRent ?? null,
						monthlyRentUsd: cl.monthlyRentUsd ?? null,
						broker: cl.broker ?? null,
						listingType: cl.specs?.listingType ?? null
					}
				: activeListing?.status === 'for_lease'
					? {
							status: activeListing.status,
							address: null,
							groundSqft: activeListing.specs?.groundSqft ?? null,
							totalSqft: activeListing.specs?.totalSqft ?? null,
							askingRent: activeListing.askingRent ?? null,
							monthlyRentUsd: null,
							broker: activeListing.broker ?? null,
							listingType: activeListing.specs?.listingType ?? null
						}
					: null;
		return buildFrontageBayMap({
			primaryAddress: ssrDossier.address,
			frontages: buildingFrontages,
			spaceLedger,
			activePermits: wholeBuildingActiveWork?.permits ?? [],
			activeListing: listingInput,
			retailAreaSqft: ssrDossier.retailAreaSqft ?? null,
			lotFrontFt: ssrDossier.lotFrontFt ?? null,
			lotDepthFt: ssrDossier.lotDepthFt ?? null,
			focusedFrontageSlug: focusedFrontage?.slug ?? null,
			focusedTenantName: focusedTenant || null,
			isEvictionReopened,
			reopenedSpaceBizName
		});
	});

	const wholeBuildingRetailAnchor = $derived(
		!focusedFrontage && !focusedTenant ? pickWholeBuildingRetailAnchor(frontageBayMapModel) : null
	);
	const heroRetailAnchorAddress = $derived(wholeBuildingRetailAnchor?.address ?? null);
	const heroRetailAnchorTenant = $derived(wholeBuildingRetailAnchor?.tenantName ?? null);

	function jumpToPermitsTab() {
		activeTab = 'health';
		healthSubFilter = 'permits';
		showAllRows = true;
		evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	function jumpToUnitSales() {
		if (!isResidentialDominant) {
			activeTab = 'money';
			requestAnimationFrame(() => {
				(healthSectionEl ?? evidenceEl)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			});
		} else {
			healthSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}
</script>

<svelte:head>
	<title>{displayTitle} — NYC Storefront Vacancy</title>
	<meta name="description" content={ogDescription} />
	<meta property="og:url" content={ogUrl} />
	<meta property="og:title" content={displayTitle} />
	<meta property="og:description" content={ogDescription} />
	<meta property="og:image" content={ogImageUrl} />
	<meta property="og:image:width" content={ogImageUrl.includes('/api/streetview') ? '1680' : '1200'} />
	<meta property="og:image:height" content={ogImageUrl.includes('/api/streetview') ? '1040' : '630'} />
	<meta name="twitter:title" content="{displayTitle} — NYC Storefront Vacancy" />
	<meta name="twitter:description" content={ogDescription} />
	<meta name="twitter:image" content={ogImageUrl} />
</svelte:head>

<div class="page-shell">
	<TopBar
		{cityRate}
		clustersData={data.clustersData}
		cluster={{ id: cluster.id, name: cluster.name, rate: cluster.vacancy_rate }}
		block={{
			id: seg.id,
			label: `${seg.streetName} (${seg.between})`,
			rate: seg.rate,
			href: currentBlockUrl
		}}
		building={{ bbl, label: displayTitle }}
	/>

	<main class="container bldg-body">
		{#if loadError}
			<nav class="bldg-nav-bar" aria-label="Block navigation">
				<a href={currentBlockUrl} class="back-link">
					← {seg.streetName} ({seg.between})
				</a>
			</nav>
			<div class="alert-card surface">
				<span><strong>Could not load live building records:</strong> {loadError}</span>
				<button
					type="button"
					class="alert-retry-btn"
					onclick={() => (dossierRetry = { bbl, nonce: (dossierRetry?.nonce ?? 0) + 1 })}
				>
					Retry
				</button>
			</div>
		{:else if !dossier}
			<nav class="bldg-nav-bar" aria-label="Block navigation">
				<a href={currentBlockUrl} class="back-link">
					← {seg.streetName} ({seg.between})
				</a>
				<span class="loading-pill">
					<span class="loading-dot"></span>
					Syncing NYC filings &amp; unit roll…
				</span>
			</nav>
			<section class="instant-hero surface">
				<div class="ih-head">
					<h1>{instantPreview.address}</h1>
					<span class="ih-meta">{cluster.borough} · {instantPreview.meta}</span>
				</div>
			</section>
			<div class="skel strip surface"></div>
		{:else if dossier}
			{#snippet xrayDrawerBlock()}
				{#if xray && dossier}
					{@const drawerSiblings = nearbyPortfolio?.siblings ?? []}
					<div class="xray-drawer" role="region" aria-label="Landlord portfolio X-Ray">
						<div class="xr-head">
							<div class="xr-entity">
								<span class="xr-kicker">LANDLORD X-RAY · {xray.matchedVia.toUpperCase()}</span>
								<strong
									use:cite={{
										source: xraySourceId,
										field: xray.matchedVia,
										detail: `Resolved via ${xray.matchedVia} for BBL ${dossier.bbl} (${xray.plutoOwner})`
									}}
								>
									{ownerHeadline?.title ?? xray.entityName}
								</strong>
								{#if hpdOfficersSummary}
									<span
										class="xr-addr"
										use:cite={{
											source: 'hpd_registrations',
											field: 'Registered LLC officers (HPD)',
											detail: 'Named corporate officers/principals on the building’s annual NYC HPD registration (distinct from the managing agent; HPD does not publish equity ownership percentages).'
										}}
									>
										HPD Officers: {hpdOfficersSummary}
									</span>
								{/if}
								{#if xray.businessAddress}
									<span
										class="xr-addr"
										use:cite={{
											source:
												xray.businessAddressSource === 'nys_dos'
													? 'nys_dos'
													: xray.businessAddressSource === 'hpd'
														? 'hpd_registrations'
														: xraySourceId,
											field: 'Registered business address',
											detail:
												xray.businessAddressSource === 'nys_dos'
													? 'Service-of-process address filed with NYS Dept. of State'
													: `Business office address filed via ${xray.matchedVia}`
										}}
									>
										Registered office: {xray.businessAddress}
									</span>
								{/if}
								{#if xray.portfolioScale && xray.portfolioScale.totalSqft > 0}
									<span class="xr-addr" data-cite="mappluto">
										Portfolio scale: {numFmt(xray.portfolioScale.totalSqft)} sq ft{#if xray.portfolioScale.totalResidentialUnits > 0}{' · '}{numFmt(xray.portfolioScale.totalResidentialUnits)} res. units{/if}{#if xray.portfolioScale.categoryShares.length > 0}{' · '}{xray.portfolioScale.categoryShares.slice(0, 2).map((s) => `${s.label} ${s.pct}%`).join(', ')}{/if}
									</span>
								{/if}
								{#if xrayFinancingPosture}
									<span class="xr-addr" data-cite="acris">
										{xrayFinancingPosture}
									</span>
								{/if}
								<a
									href="/landlord/{dossier.bbl}?owner={encodeURIComponent(dossier.ownerName || '')}"
									class="xr-full-link"
								>
									Open full owner portfolio →
								</a>
							</div>
							{#if xray.totalStorefronts > 0}
								<div class="xr-stat">
									<b class:hot={xray.vacantStorefronts / xray.totalStorefronts >= 0.16}>
										{pct(xray.vacantStorefronts / xray.totalStorefronts, 0)}
									</b>
									<span>{xray.vacantStorefronts}/{xray.totalStorefronts} storefronts empty</span>
								</div>
							{/if}
						</div>

						{#if drawerSiblings.length > 0}
							<div class="xr-list">
								{#each drawerSiblings.slice(0, 10) as b (b.bbl)}
									{@const distLabel = formatShortMiles(b.distanceMiles)}
									<a
										href={b.href}
										class="xr-row"
										onmouseenter={() => warmBuilding(b.bbl)}
									>
										<div class="xr-b-info">
											<strong>{b.address}</strong>
											<span>
												{#if distLabel}{distLabel}{' · '}{/if}{b.borough}{#if b.residentialUnits && b.residentialUnits > 0}{' · '}{b.residentialUnits} units{/if}
											</span>
										</div>
										<div class="xr-b-stat">
											{#if b.total > 0}
												<span class="xr-badge" class:vac={b.vacant > 0}>
													{b.vacant > 0 ? `${b.vacant}/${b.total} empty` : `${b.total} open`}
												</span>
												{#if b.vacantYears >= 2}
													<span class="xr-yr">{b.vacantYears}y</span>
												{/if}
											{:else}
												<span class="xr-badge res">Linked</span>
											{/if}
											<span class="xr-go">→</span>
										</div>
									</a>
								{/each}
							</div>
						{:else}
							<p class="xr-empty">
								Linked across {xray.totalBuildings} NYC HPD buildings.
							</p>
						{/if}
					</div>
				{/if}
			{/snippet}

			<!-- Top Nav Strip: Back to Block + Door-to-Door Sidewalk Stepper -->
			<nav class="bldg-nav-bar" aria-label="Block and adjacent buildings">
				<a href={currentBlockUrl} class="back-link" title="Back to block elevation (↑)">
					← {seg.streetName} ({seg.between})
				</a>
				<div class="nav-right-group">
					{#if prevBuilding || nextBuilding}
						<span class="kbd-walk-hint" title="Use arrow keys to walk door-to-door or step back to the block">
							←→ door · ↑ block
						</span>
						<div class="door-stepper">
							{#if prevBuilding}
								<a
									href={buildingHref(prevBuilding.bbl, { address: prevBuilding.address })}
									class="door-link"
									title="Walk next door to {prevBuilding.label} (←)"
									onmouseenter={() => {
										rememberBuildingRoute(prevBuilding.bbl, cluster.id, seg.id);
										prefetchDoor(prevBuilding.bbl);
									}}
								>
									<span class="dl-arr">←</span>
									<i class="dl-dot kind-{currentDoorKind(prevBuilding)}"></i>
									<span>{prevBuilding.label}</span>
								</a>
							{/if}
							{#if prevBuilding && nextBuilding}
								<span class="dl-sep" aria-hidden="true">|</span>
							{/if}
							{#if nextBuilding}
								<a
									href={buildingHref(nextBuilding.bbl, { address: nextBuilding.address })}
									class="door-link"
									title="Walk next door to {nextBuilding.label} (→)"
									onmouseenter={() => {
										rememberBuildingRoute(nextBuilding.bbl, cluster.id, seg.id);
										prefetchDoor(nextBuilding.bbl);
									}}
								>
									<span>{nextBuilding.label}</span>
									<i class="dl-dot kind-{currentDoorKind(nextBuilding)}"></i>
									<span class="dl-arr">→</span>
								</a>
							{/if}
						</div>
					{/if}
					<ShareButton
						compact
						summary="{displayTitle} ({dossier.borough}): {currentStatus?.label || dossier.landUseLabel}"
					/>
				</div>
			</nav>

			<!-- 1. Full-Width Editorial Building Header -->
			<section class="bldg-header">
				{#if isTenantScopedView || Boolean(focusedFrontage)}
					<div class="space-back-row">
						<button
							type="button"
							class="space-back-btn"
							onclick={() => selectStorefrontTarget(null, null)}
							title="View the entire building lot and all storefronts at {dossier.address}"
						>
							← Whole building · {dossier.address}
						</button>
					</div>
				{/if}

				<div class="title-row">
					<h1>{heroTitle}</h1>
					{#if isTenantScopedView && focusedTenantScope}
						{#if focusedTenantScope.matchedTenant?.healthGrade}
							<NycGradePlacard
								kind="food"
								grade={focusedTenantScope.matchedTenant.healthGrade}
								date={focusedTenantScope.matchedTenant.healthGradeDate}
								label={focusedTenantScope.displayName}
							/>
						{:else if focusedTenantScope.bucket === 'former'}
							<span class="status-pill tone-vacant">Former storefront</span>
						{:else if focusedTenantScope.matchedTenant?.awaitingInspection}
							<span class="status-pill tone-open" title="Active NYC DOHMH food permit awaiting first sanitary inspection">
								New permit
							</span>
						{/if}
						{#each heroHonorBadges as hp (hp.key)}
							{#if hp.href}
								<a
									href={hp.href}
									target="_blank"
									rel="noopener noreferrer"
									class="honor-badge tone-{hp.tone}"
									title={hp.title}
								>
									{#if hp.stars}<span class="hb-stars" aria-hidden="true">{hp.stars}</span>{/if}
									<span>{hp.label}</span>
									<span class="hb-arr" aria-hidden="true">↗</span>
								</a>
							{:else}
								<span class="honor-badge tone-{hp.tone}" title={hp.title}>
									{#if hp.stars}<span class="hb-stars" aria-hidden="true">{hp.stars}</span>{/if}
									<span>{hp.label}</span>
								</span>
							{/if}
						{/each}
					{:else if focusedFrontage?.hasMarshalEviction && isEvictionReopened}
						<span
							class="status-pill tone-reopened"
							use:cite={{
								sources: ['google_places', 'marshal_evictions'],
								detail: 'Live records confirm this doorway has re-leased since the prior City Marshal lockout'
							}}
						>
							{reopenedSpaceBizName ? `Re-leased · ${reopenedSpaceBizName}` : 'Re-leased · Now open'}
						</span>
						<span
							class="status-pill tone-baseline"
							use:cite={{
								source: 'marshal_evictions',
								detail: focusedFrontage?.marshalDetail || `Prior City Marshal commercial lockout at ${focusedFrontage?.fullDisplay ?? ''}`,
								asOf: focusedFrontage?.marshalDate ? formatMonthYear(focusedFrontage.marshalDate) : undefined
							}}
						>
							Prior eviction{focusedFrontage?.marshalDate ? ` · ${formatMonthYear(focusedFrontage.marshalDate)}` : ''}
						</span>
						{#if dossier.address && isFocusedCornerDifferentStreet}
							<span class="status-pill tone-context" use:cite={{ source: 'mappluto', detail: `Secondary doorway on tax lot ${dossier?.address ?? ''}` }}>Corner lot · {dossier.address}</span>
						{/if}
					{:else if focusedFrontage?.hasMarshalEviction}
						<span
							class="status-pill tone-vacant"
							use:cite={{
								source: 'marshal_evictions',
								detail: focusedFrontage?.marshalDetail || `City Marshal commercial lockout recorded at ${focusedFrontage?.fullDisplay ?? ''}`,
								asOf: focusedFrontage?.marshalDate ? formatMonthYear(focusedFrontage.marshalDate) : undefined
							}}
						>
							Commercial eviction{focusedFrontage?.marshalDate ? ` · ${formatMonthYear(focusedFrontage.marshalDate)}` : ''}
						</span>
						{#if dossier.address && isFocusedCornerDifferentStreet}
							<span class="status-pill tone-context" use:cite={{ source: 'mappluto', detail: `Secondary doorway on tax lot ${dossier?.address ?? ''}` }}>Corner lot · {dossier.address}</span>
						{/if}
					{:else if focusedFrontage}
						{#if dossier.address && isFocusedCornerDifferentStreet}
							<span class="status-pill tone-context" use:cite={{ source: 'mappluto', detail: `Secondary doorway on tax lot ${dossier?.address ?? ''}` }}>Corner lot · {dossier.address}</span>
						{/if}
					{:else if liveReconciliation?.status === 'reopened'}
						<span
							class="status-pill tone-reopened"
							use:cite={{
								sources: liveReconciliation?.source === 'google_places'
									? ['google_places', 'dof_storefronts']
									: ['live_vacancy_model', 'dof_storefronts'],
								detail: `Verified open since NYC DOF ${liveReconciliation?.dofYear ?? latestDofYear} filing${liveReconciliation?.rating ? ` · ${liveReconciliation.rating}★ (${liveReconciliation.reviewCount ?? 0} Google reviews)` : ''}`
							}}
						>
							Reopened · {liveReconciliation.businessName}
						</span>
						{#if currentStatus}
							<span class="status-pill tone-baseline" use:cite={{ source: 'dof_storefronts', asOf: `${liveReconciliation?.dofYear ?? latestDofYear} filing` }}>DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
						{/if}
					{:else if liveReconciliation?.status === 'demolished'}
						<span
							class="status-pill tone-redev"
							use:cite={{
								sources: ['dob_permits', 'dof_storefronts'],
								detail: `Demolished for new construction since DOF ${liveReconciliation?.dofYear ?? latestDofYear}`
							}}
						>
							Demolished · New construction
						</span>
						{#if currentStatus}
							<span class="status-pill tone-baseline" use:cite={{ source: 'dof_storefronts', asOf: `${liveReconciliation?.dofYear ?? latestDofYear} filing` }}>DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
						{/if}
					{:else if liveReconciliation?.status === 'redevelopment'}
						<span
							class="status-pill tone-redev"
							use:cite={{
								sources: ['dob_permits', 'dof_storefronts'],
								detail: `Slated for redevelopment since DOF ${liveReconciliation?.dofYear ?? latestDofYear}`
							}}
						>
							Redevelopment site
						</span>
						{#if currentStatus}
							<span class="status-pill tone-baseline" use:cite={{ source: 'dof_storefronts', asOf: `${liveReconciliation?.dofYear ?? latestDofYear} filing` }}>DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
						{/if}
					{:else if liveReconciliation?.status === 'closed' || liveReconciliation?.status === 'vacant'}
						{#if closingSignal?.kind === 'evicted' && partialEvictionInfo.isPartial}
							<span
								class="status-pill tone-mixed"
								use:cite={{
									sources: ['marshal_evictions', 'dof_storefronts'],
									detail: `Commercial lockout at ${partialEvictionInfo.evictedSpace || 'one storefront space'} (${closingSignal?.date || `post-DOF ${liveReconciliation?.dofYear ?? latestDofYear}`}); other ground-floor business(es) on this lot remain active`
								}}
							>
								Mixed · Unit evicted
							</span>
						{:else if closingSignal?.kind === 'evicted'}
							<span
								class="status-pill tone-vacant"
								use:cite={{
									source: 'marshal_evictions',
									detail: closingSignal?.detail || `Commercial eviction recorded since DOF ${liveReconciliation?.dofYear ?? latestDofYear}`,
									asOf: closingSignal?.date || undefined
								}}
							>
								Commercial eviction
							</span>
						{:else if liveReconciliation.status === 'vacant'}
							<span class="status-pill tone-vacant" use:cite={{ source: 'live_vacancy_model', detail: `Confirmed vacant since DOF ${liveReconciliation?.dofYear ?? latestDofYear}` }}>
								Vacant
							</span>
						{:else}
							{@const cleanClosedName = (liveReconciliation.businessName || '')
								.replace(/\s*·\s*(Commercial eviction|Closed|License inactive)\s*$/i, '')
								.trim()}
							<span class="status-pill tone-vacant" use:cite={{ source: 'live_vacancy_model', detail: `Confirmed closed since DOF ${liveReconciliation?.dofYear ?? latestDofYear}` }}>
								{cleanClosedName && !/^commercial eviction/i.test(cleanClosedName)
									? `Closed · Formerly ${cleanClosedName}`
									: 'Closed'}
							</span>
						{/if}
						{#if currentStatus}
							<span class="status-pill tone-baseline" use:cite={{ source: 'dof_storefronts', asOf: `${liveReconciliation?.dofYear ?? latestDofYear} filing` }}>DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
						{/if}
					{:else if (vacancyDiagnosis?.bbl === dossier.bbl && vacancyDiagnosis.archetype === 'opening_soon') || (aiFieldNote?.bbl === dossier.bbl && aiFieldNote.verdictTag && /buildout|opening|coming\s+soon/i.test(aiFieldNote.verdictTag))}
						<span
							class="status-pill tone-reopened"
							use:cite={{
								sources: ['dob_permits', 'sla', 'dof_storefronts'],
								detail: `Active commercial buildout or incoming lease detected since NYC DOF ${latestDofYear}`
							}}
						>
							Opening soon · Active buildout
						</span>
						{#if currentStatus}
							<span class="status-pill tone-baseline" use:cite={{ source: 'dof_storefronts', asOf: `${latestDofYear} filing` }}>DOF {latestDofYear}: {currentStatus.label}</span>
						{/if}
					{:else if currentStatus}
						<span class="status-pill tone-{currentStatus.tone}" use:cite={{ source: 'dof_storefronts', asOf: `${latestDofYear} filing` }}>{currentStatus.label}</span>
					{:else if buildingArchetype && buildingArchetype.isNonRetailDominant}
						<span class="status-pill tone-context" use:cite={{ source: 'mappluto', field: `bldgclass: ${dossier.bldgClass || ''}` }}>
							{buildingArchetype.label}{#if dossier.bldgAreaSqft && dossier.bldgAreaSqft >= 50000}{' · '}{numFmt(dossier.bldgAreaSqft)} sq ft{/if}
						</span>
					{/if}
					{#if activeListing && (!liveReconciliation || liveReconciliation.status === 'closed' || liveReconciliation.status === 'vacant')}
						{#if activeListing.status === 'for_lease'}
							{#if activeListing.url}
								<a
									href={activeListing.url}
									target="_blank"
									rel="noopener noreferrer"
									class="status-pill tone-listing"
									use:cite={{
										source: activeListing.source === 'context_dev' ? 'context_listings' : 'ai_field_note',
										detail: `Active commercial brokerage listing${activeListing.broker ? ` via ${activeListing.broker}` : ''}${activeListing.askingRent ? ` · ${activeListing.askingRent}` : ''}`
									}}
								>
									For lease{activeListing.askingRent ? ` · ${activeListing.askingRent}` : ''}{activeListing.broker ? ` · ${activeListing.broker}` : ''} ↗
								</a>
							{:else}
								<span
									class="status-pill tone-listing"
									use:cite={{
										source: activeListing.source === 'context_dev' ? 'context_listings' : 'ai_field_note',
										detail: `Active commercial listing${activeListing.broker ? ` via ${activeListing.broker}` : ''}`
									}}
								>
									For lease{activeListing.askingRent ? ` · ${activeListing.askingRent}` : ''}
								</span>
							{/if}
						{:else if activeListing.status === 'off_market' && (activeListing.source === 'context_dev' || dossier.consecutiveVacantYears >= 2)}
							<span
								class="status-pill tone-offmarket"
								use:cite={{
									source: activeListing.source === 'context_dev' ? 'context_listings' : 'ai_field_note',
									detail: 'No active ground-floor commercial lease listing found on the open web'
								}}
							>
								No active listing
							</span>
						{/if}
					{/if}
					{#if !isTenantScopedView}
						{#each heroHonorBadges as hp (hp.key)}
							{#if hp.href}
								<a
									href={hp.href}
									target="_blank"
									rel="noopener noreferrer"
									class="honor-badge tone-{hp.tone}"
									use:cite={{ source: 'dining_honors', detail: hp.title, href: hp.href, hrefLabel: 'Open guide ↗' }}
								>
									{#if hp.stars}<span class="hb-stars" aria-hidden="true">{hp.stars}</span>{/if}
									<span>{hp.label}</span>
									<span class="hb-arr" aria-hidden="true">↗</span>
								</a>
							{:else}
								<span class="honor-badge tone-{hp.tone}" use:cite={{ source: 'dining_honors', detail: hp.title }}>
									{#if hp.stars}<span class="hb-stars" aria-hidden="true">{hp.stars}</span>{/if}
									<span>{hp.label}</span>
								</span>
							{/if}
						{/each}
						{#if dossier.diningOutCafe}
							<span
								class="status-pill tone-open"
								use:cite={{ source: 'open_restaurants', detail: `Active NYC DOT Dining Out NYC outdoor dining license (${dossier.diningOutCafe})` }}
							>
								Dining Out NYC · {dossier.diningOutCafe}
							</span>
						{/if}
					{/if}
					{#if arrivedFromSafety && blockSafetyContext && blockSafetyContext.segmentId === seg.id && blockSafetyContext.pedInjured + blockSafetyContext.cycInjured + blockSafetyContext.killed > 0}
						<a
							href="{currentBlockUrl}?lens=safety"
							class="status-pill tone-safety-ctx"
							use:cite={{
								source: 'nypd_collisions',
								detail: `24-month NYPD pedestrian & cyclist collisions on ${seg.streetName} (${seg.between})`
							}}
						>
							Block safety (24 mo): {blockSafetyContext.pedInjured} ped, {blockSafetyContext.cycInjured} cyc{blockSafetyContext.killed > 0 ? `, ${blockSafetyContext.killed} fatal` : ''}
						</a>
					{/if}
				</div>

				{#if isTenantScopedView && focusedTenantScope}
					{@const activeUnitCount = Math.max(
						focusedTenantScope?.unitCount ?? 0,
						dossier.dofHistory[0]?.total ?? 0,
						activeTenantsList.length
					)}
					{@const featuredName = heroFeaturedTenantName || ''}
					<div class="restaurant-facts-line" aria-label="Live storefront details">
						<span class="rf-item rf-addr">
							{focusedFrontage?.display || dossier.address}
							{#if activeUnitCount >= 2}
								<span class="rf-unit-note" use:cite={{ source: 'dof_storefronts', detail: `${activeUnitCount} ground-floor commercial units tracked on this tax lot` }}>· 1 of {activeUnitCount} storefronts</span>
							{/if}
						</span>
						{#if focusedRestaurantPlace?.rating}
							<span class="rf-sep" aria-hidden="true">·</span>
							<span
								class="rf-item rf-rating"
								use:cite={{
									source: 'google_places',
									field: 'places.rating & userRatingCount',
									detail: featuredName
										? `${featuredName} · ${focusedRestaurantPlace.rating.toFixed(1)} stars across ${numFmt(focusedRestaurantPlace.reviewCount)} Google Maps reviews`
										: undefined,
									href: focusedRestaurantPlace.mapsUrl,
									hrefLabel: 'Open on Google Maps ↗'
								}}
							>
								<strong>{focusedRestaurantPlace.rating.toFixed(1)}★</strong>
								{#if focusedRestaurantPlace.reviewCount}
									<span>({numFmt(focusedRestaurantPlace.reviewCount)})</span>
								{/if}
							</span>
						{/if}
						{#if focusedRestaurantPlace?.openNow === true}
							<span class="rf-sep" aria-hidden="true">·</span>
							<span
								class="rf-item rf-open"
								use:cite={{
									source: 'google_places',
									field: 'currentOpeningHours.openNow',
									href: focusedRestaurantPlace.mapsUrl,
									hrefLabel: 'Open on Google Maps ↗'
								}}
							>Open now</span>
						{:else if focusedRestaurantPlace?.openNow === false}
							<span class="rf-sep" aria-hidden="true">·</span>
							<span
								class="rf-item rf-closed"
								use:cite={{
									source: 'google_places',
									field: 'currentOpeningHours.openNow',
									href: focusedRestaurantPlace.mapsUrl,
									hrefLabel: 'Open on Google Maps ↗'
								}}
							>Closed now</span>
						{/if}
						{#if focusedRestaurantLink?.isOfficialSite}
							<span class="rf-sep" aria-hidden="true">·</span>
							<a
								href={focusedRestaurantLink.href}
								target="_blank"
								rel="noopener noreferrer"
								class="rf-link"
								title={focusedRestaurantLink.label === 'instagram.com' ? `Open ${featuredName} on Instagram` : `Visit ${featuredName} official website`}
							>
								{focusedRestaurantLink.label === 'instagram.com' ? 'Instagram' : focusedRestaurantLink.label} ↗
							</a>
						{:else if !focusedDiningPressTarget?.isFormer && activeDiningPress?.instagram}
							<span class="rf-sep" aria-hidden="true">·</span>
							<a
								href={activeDiningPress.instagram}
								target="_blank"
								rel="noopener noreferrer"
								class="rf-link"
								title="Open {featuredName} on Instagram"
							>
								Instagram ↗
							</a>
						{/if}
						{#if activeUtilityAction}
							<span class="rf-sep" aria-hidden="true">·</span>
							<a
								href={activeUtilityAction.url}
								target="_blank"
								rel="noopener noreferrer"
								class="rf-link rf-book"
								title={activeUtilityAction.tooltip(featuredName)}
							>
								{activeUtilityAction.label} ↗
							</a>
						{/if}
						{#if focusedRestaurantPlace?.mapsUrl}
							<span class="rf-sep" aria-hidden="true">·</span>
							<a
								href={focusedRestaurantPlace.mapsUrl}
								target="_blank"
								rel="noopener noreferrer"
								class="rf-link muted"
								title="Open {featuredName} on Google Maps"
							>
								Maps ↗
							</a>
						{/if}
						{#if dossier.diningOutCafe}
							<span class="rf-sep" aria-hidden="true">·</span>
							<span
								class="rf-item rf-outdoor"
								use:cite={{ source: 'open_restaurants', detail: `Active NYC DOT Dining Out NYC outdoor dining license (${dossier.diningOutCafe})` }}
							>
								Outdoor dining ({dossier.diningOutCafe})
							</span>
						{/if}
					</div>
					{#if activePressStrip}
						<div class="press-guides-line" aria-label={activePressStrip.ariaLabel}>
							<span class="pg-kicker">{activePressStrip.kicker}</span>
							{#each activePressStrip.items as item, idx (item.key)}
								{#if idx > 0}<span class="rf-sep" aria-hidden="true">·</span>{/if}
								<a
									href={item.url}
									target="_blank"
									rel="noopener noreferrer"
									class="pg-link"
									class:is-nyt={item.emphasize}
									title="{item.title}{item.publishedAt ? ` (${formatMonthYear(item.publishedAt)})` : ''}"
								>
									<span>{item.label}</span>
									<span class="pg-arr" aria-hidden="true">↗</span>
								</a>
							{/each}
						</div>
					{/if}
				{/if}

				<div class="sub-meta">
					<span>{dossier.borough}{dossier.zipcode ? ` ${dossier.zipcode}` : ''}</span>
					<span class="sep">·</span>
					<span>
						Owner:
						{#if heroOwnerPrincipal}
							{#if ownerPortfolioHref}
								<a
									href={ownerPortfolioHref}
									class="owner-link owner-principal"
									use:cite={{
										source: 'hpd_registrations',
										field: heroOwnerPrincipal.role,
										detail: heroOwnerPrincipal.citationDetail
									}}
								>
									<strong>{heroOwnerPrincipal.name}</strong> ↗
								</a>
							{:else}
								<strong
									class="owner-principal"
									use:cite={{
										source: 'hpd_registrations',
										field: heroOwnerPrincipal.role,
										detail: heroOwnerPrincipal.citationDetail
									}}
								>
									{heroOwnerPrincipal.name}
								</strong>
							{/if}
							<span
								class="owner-llc-sub"
								use:cite={{ source: 'mappluto', field: 'ownername', detail: `Recorded lot owner for BBL ${dossier.bbl}` }}
							>
								({dossier.ownerName})
							</span>
						{:else if ownerPortfolioHref}
							<a
								href={ownerPortfolioHref}
								class="owner-link"
								use:cite={{ source: 'mappluto', field: 'ownername', detail: `Recorded lot owner for BBL ${dossier.bbl}` }}
							>
								<strong>{dossier.ownerName}</strong> ↗
							</a>
						{:else}
							<strong use:cite={{ source: 'mappluto', field: 'ownername' }}>{dossier.ownerName}</strong>
						{/if}
					</span>
					{#if showHeroManagingAgent && residentialProfile?.managingAgent?.name}
						{@const ma = residentialProfile.managingAgent}
						<span class="sep">·</span>
						<span>
							Managed by
							<a
								href={managingAgentHref(ma.name, { office: ma.office, bbl: dossier.bbl })}
								class="owner-link"
								use:cite={{
									source: 'hpd_registrations',
									field: 'Registered managing agent',
									detail: `${ma.name}${ma.office?.display ? ` · ${ma.office.display}` : ''}`
								}}
							>
								<strong>{ma.name}</strong> ↗
							</a>
						</span>
					{/if}
					{#if hasInterestingXray && xray && !showOwnerStrip}
						<button
							type="button"
							class="xray-pill"
							class:open={xrayOpen}
							class:has-vac={xray.vacantStorefronts >= 2}
							onclick={() => (xrayOpen = !xrayOpen)}
							use:cite={{
								sources: ['hpd_registrations', 'nys_dos', 'dof_storefronts'],
								detail: `Portfolio linked to ${ownerHeadline?.title ?? xray.entityName} via ${xray.matchedVia}`
							}}
						>
							<span>
								{xray.totalBuildings} NYC {xray.totalBuildings === 1 ? 'bldg' : 'bldgs'}{#if nearbyPortfolio && nearbyPortfolio.nearbyCount >= 2}{' · '}{nearbyPortfolio.nearbyCount} nearby{:else if xray.totalStorefronts > 0}{' · '}{xray.vacantStorefronts}/{xray.totalStorefronts} empty{/if}
							</span>
							<span class="xr-caret">{xrayOpen ? '▴' : '▾'}</span>
						</button>
					{/if}
					{#if blockShareNote && !(isTenantScopedView && blockShareNote.tone === 'better')}
						<span class="sep">·</span>
						<span class="block-context-inline tone-{blockShareNote.tone}">
							<span class="bc-dot" aria-hidden="true"></span>
							<span>{blockShareNote.text}</span>
						</span>
					{/if}
				</div>

				{#if activeTurnoverPress}
					<div class="press-guides-line turnover-press-line" aria-label="Local storefront turnover coverage">
						<span class="pg-kicker">Local press</span>
						{#each activeTurnoverPress as item, idx (`turnover:${item.source}:${item.url}`)}
							{#if idx > 0}<span class="rf-sep" aria-hidden="true">·</span>{/if}
							<a
								href={item.url}
								target="_blank"
								rel="noopener noreferrer"
								class="pg-link"
								class:is-nyt={idx === 0}
								title="{item.title}{item.publishedAt ? ` (${formatMonthYear(item.publishedAt)})` : ''}"
							>
								<span>{item.label}</span>
								<span class="pg-arr" aria-hidden="true">↗</span>
							</a>
						{/each}
					</div>
				{/if}

				{#if xrayOpen && xray && !showOwnerStrip}
					{@render xrayDrawerBlock()}
				{/if}

				{#if frontageBayMapModel}
					<StorefrontBayMap
						model={frontageBayMapModel}
						onSelectSpace={(spaceSlug, tenantName) => selectStorefrontTarget(spaceSlug, tenantName)}
						onJumpToLease={scrollToLeaseCard}
					/>
				{:else if unifiedStorefrontSwitcher}
					<div class="storefront-switcher" role="region" aria-label="Switch storefront in this building">
						<div class="ss-head">
							<span class="ss-title">
								<strong>{unifiedStorefrontSwitcher.headingCount} storefronts</strong> {unifiedStorefrontSwitcher.headingContext}
							</span>
							<span class="ss-hint">Select one to switch view</span>
						</div>
						<div class="ss-tabs" role="tablist">
							{#each unifiedStorefrontSwitcher?.tabs ?? [] as tab (tab.key)}
								<button
									type="button"
									role="tab"
									aria-selected={tab.isActive}
									class="ss-tab"
									class:active={tab.isActive}
									onclick={() => selectStorefrontTarget(tab.spaceSlug, tab.tenantName)}
									title="Switch view to {tab.label} ({tab.sub})"
								>
									<span class="ss-tab-main">
										{#if tab.hasEviction}
											<i class="fb-dot" aria-hidden="true"></i>
										{:else if tab.isActive}
											<i class="ss-active-dot" aria-hidden="true"></i>
										{/if}
										<strong>{tab.label}</strong>
									</span>
									<span class="ss-tab-sub">{tab.sub}</span>
								</button>
							{/each}
							<button
								type="button"
								role="tab"
								aria-selected={unifiedStorefrontSwitcher.isWholeBuildingActive}
								class="ss-tab is-overview"
								class:active={unifiedStorefrontSwitcher.isWholeBuildingActive}
								onclick={() => selectStorefrontTarget(null, null)}
								title="View the entire building lot and all storefronts together"
							>
								<span class="ss-tab-main">
									{#if unifiedStorefrontSwitcher.isWholeBuildingActive}
										<i class="ss-active-dot" aria-hidden="true"></i>
									{/if}
									<strong>Whole building</strong>
								</span>
								<span class="ss-tab-sub">All {unifiedStorefrontSwitcher.headingCount} spaces</span>
							</button>
						</div>
					</div>
				{/if}
			</section>

			<!-- 2. Full-Width Visual Mosaic Showcase (Primary Photo + 1980s / Live / Listing / Aerial Tiles) -->
			<section class="bldg-showcase" aria-label="Building photos, historic comparison, and parcel map">
				<BuildingHeroVisual
					{dossier}
					aliases={data.initialAliases || []}
					liveReconciliation={closingSignal?.kind === 'evicted' && partialEvictionInfo.isPartial ? null : liveReconciliation}
					livePlaces={isSpaceScopedView ? (focusedSpace?.livePlaces ?? []) : activeLivePlaces}
					tenantResolution={activeTenantResolution}
					{visionAudit}
					focusedTenant={heroFeaturedTenantName || focusedTenant || null}
					focusAddress={focusedFrontage?.fullDisplay ?? null}
					retailAnchorAddress={heroRetailAnchorAddress}
					retailAnchorTenant={heroRetailAnchorTenant}
					{focusHistoricNonce}
					listingPhotos={activeListing?.status === 'for_lease' ? (activeListing.specs?.photos ?? []) : []}
					listingUrl={activeListing?.status === 'for_lease' ? (activeListing.url ?? null) : null}
					listingBroker={activeListing?.status === 'for_lease' ? (activeListing.broker ?? null) : null}
					onHistoricAvailability={(info) => {
						heroHistoricAvailable = info.available;
						heroHistoricYearLabel = info.yearLabel || '1980s';
					}}
				/>
			</section>

			<!-- 3. Asymmetric 2-Column Workspace: Narrative & Deep Modules (Left) + Sticky Dossier Rail (Right) -->
			<div class="bldg-workspace">
				<div class="bldg-main">
					<!-- 3a. Unified Current Status & Field Note Card -->
					<div
						class="story-box"
						class:ai-upgraded={Boolean(aiFieldNote)}
						class:status-reopened={liveReconciliation?.status === 'reopened'}
						class:status-open={currentStatus?.tone === 'open' && !liveReconciliation}
						class:status-vacant={((currentStatus?.tone === 'vacant' || currentStatus?.tone === 'chronic') &&
							liveReconciliation?.status !== 'reopened' &&
							liveReconciliation?.status !== 'demolished' &&
							liveReconciliation?.status !== 'redevelopment') ||
							liveReconciliation?.status === 'closed'}
						class:status-redev={liveReconciliation?.status === 'demolished' || liveReconciliation?.status === 'redevelopment'}
						class:ai-loading={aiFieldLoading && aiConfigured && !aiFieldNote}
					>
						{#if openingSignal}
							<details class="filing-line">
								<summary
									class="fl-summary"
									use:cite={{
										sources: sourcesForLiveSignal(openingSignal?.sources ?? []),
										detail: openingSignal?.detail || openingSignal?.label,
										asOf: openingSignal?.date || undefined
									}}
								>
									<span class="fl-dot" aria-hidden="true"></span>
									<span class="fl-src">
										{openingSignal.sources.join('+')}{openingSignal.date ? ` ${openingSignal.date.slice(0, 7)}` : ''}
									</span>
									<span class="fl-text">
										<strong>{openingSignal.label}</strong>{#if openingSignal.detail} · {openingSignal.detail}{/if}
									</span>
									{#if openingSignal.raw && openingSignal.raw.length > 0}
										<span class="fl-toggle">Record</span>
									{/if}
								</summary>
								{#if openingSignal.raw && openingSignal.raw.length > 0}
									<ul class="fl-raw">
										{#each openingSignal?.raw ?? [] as r}
											<li>
												<code>{r.src}{r.date ? ` · ${r.date}` : ''}</code>
												<span>{r.text}</span>
											</li>
										{/each}
									</ul>
								{/if}
							</details>
						{/if}

						{#if closingSignal}
							<details class="filing-line is-closing" class:is-historical={isEvictionReopened}>
								<summary
									class="fl-summary"
									use:cite={{
										sources: sourcesForLiveSignal(closingSignal?.sources ?? []),
										detail: closingSignal?.detail || closingSignal?.label,
										asOf: closingSignal?.date || undefined
									}}
								>
									<span
										class="fl-dot"
										class:closing={!isEvictionReopened}
										class:historical={isEvictionReopened}
										aria-hidden="true"
									></span>
									<span
										class="fl-src"
										class:closing={!isEvictionReopened}
										class:historical={isEvictionReopened}
									>
										{closingSignal.sources.join('+')}{closingSignal.date ? ` ${closingSignal.date.slice(0, 7)}` : ''}
									</span>
									<span class="fl-text">
										<strong>
											{isEvictionReopened
												? closingSignal.label.replace(/^Commercial eviction/i, 'Prior eviction')
												: closingSignal.label}
										</strong>{#if closingSignal.detail} · {closingSignal.detail}{/if}
									</span>
									{#if closingSignal.raw && closingSignal.raw.length > 0}
										<span class="fl-toggle">Record</span>
									{/if}
								</summary>
								{#if closingSignal.raw && closingSignal.raw.length > 0}
									<ul class="fl-raw">
										{#each closingSignal?.raw ?? [] as r}
											<li>
												<code>{r.src}{r.date ? ` · ${r.date}` : ''}</code>
												<span>{r.text}</span>
											</li>
										{/each}
									</ul>
								{/if}
							</details>
						{/if}

						{#if aiFieldNote}
							{@const diagForBbl = vacancyDiagnosis && vacancyDiagnosis.bbl === dossier?.bbl ? vacancyDiagnosis : null}
							{@const archTone = diagForBbl ? VACANCY_ARCHETYPE_META[diagForBbl.archetype]?.tone ?? 'slate' : 'slate'}
							<div class="fn-head">
								<span
									class="fn-kicker"
									use:cite={{
										source: 'ai_field_note',
										detail: aiFieldNote?.webGrounded
											? `Synthesized from NYC public records, Google Places & ${aiFieldNote?.citations?.length ?? 0} web sources`
											: 'Synthesized from this building’s NYC public records'
									}}
								>
									✦ {isResidentialOnly ? 'Building Note' : 'Field Note'}{aiFieldNote?.webGrounded ? ' · NYC Records + Live Web' : ''}
								</span>
								{#if aiFieldVerifying}
									<span class="fn-verdict verifying">Verifying live status…</span>
								{:else if diagForBbl}
									<span class="diag-pill tone-{archTone}" use:cite={{ source: 'ai_diagnosis', detail: diagForBbl?.headline }}>{diagForBbl.archetypeLabel}</span>
								{:else if aiFieldNote?.verdictTag}
									<span class="fn-verdict" use:cite={{ source: 'ai_field_note' }}>{aiFieldNote.verdictTag}</span>
								{/if}
							</div>
							<p class="fn-summary">
								<LinkedProse
									text={cleanedFieldSummary}
									targets={buildingProseTargets}
									maxInternal={6}
									maxExternal={2}
									onAnchorClick={handleProseAnchor}
								/>{#if aiFieldStreaming}<span class="stream-caret" aria-hidden="true"></span>{/if}
							</p>
						{:else if aiFieldLoading && aiConfigured}
							<div class="fn-head">
								<span class="fn-kicker thinking">
									<span class="wb-spark pulse" aria-hidden="true">✦</span>
									Investigating NYC records &amp; live web…
								</span>
							</div>
							<div class="fn-shimmer" aria-hidden="true">
								<span class="sh-line w1"></span>
								<span class="sh-line w2"></span>
								<span class="sh-line w3"></span>
							</div>
						{:else}
							{#each storyLines as line}
								<p>{line}</p>
							{/each}
						{/if}

						{#if vacancyDiagnosis && vacancyDiagnosis.bbl === dossier.bbl}
							{@const isIncomingTenant = vacancyDiagnosis.archetype === 'opening_soon'}
							{@const showSpaceFit =
								Boolean(vacancyDiagnosis.retailGapNote) &&
								vacancyDiagnosis.archetype !== 'opening_soon' &&
								vacancyDiagnosis.archetype !== 'land_bank_redev'}
							{#if !isIncomingTenant || dedupedDiagEvidence.length > 0}
								<div class="diag-inline" aria-label={isIncomingTenant ? 'Active buildout signals' : 'Vacancy diagnosis'}>
									{#if !isIncomingTenant}
										<p class="diag-inline-line">
											<span class="diag-inline-k">Why it’s empty:</span>
											<strong>{vacancyDiagnosis.headline}</strong>
										</p>
									{/if}
									{#if dedupedDiagEvidence.length > 0}
										<div class="diag-ev">
											{#each dedupedDiagEvidence as item}
												<span class="diag-chip">{item}</span>
											{/each}
										</div>
									{/if}
									{#if showSpaceFit}
										<p class="diag-gap">
											<span class="diag-gap-k">Space fit:</span> {vacancyDiagnosis.retailGapNote}
										</p>
									{/if}
								</div>
							{/if}
						{/if}

						{#if (aiFieldNote && aiFieldNote.citations.length > 0) || droppedUnitSummary}
							<div class="story-foot">
								<div class="sf-disclosures">
									{#if aiFieldNote && aiFieldNote.citations.length > 0}
										<details class="cite-disclosure">
											<summary class="cite-summary">
												{aiFieldNote.citations.length} {aiFieldNote.citations.length === 1 ? 'source' : 'sources'} ▾
											</summary>
											<div class="web-cites">
												{#each aiFieldNote?.citations ?? [] as c}
													<a
														href={c.url}
														target="_blank"
														rel="noopener noreferrer"
														class="cite-pill"
														title={c.url}
													>
														{c.title} ↗
													</a>
												{/each}
											</div>
										</details>
									{/if}

									{#if droppedUnitSummary}
										<details class="dropped-inline">
											<summary class="di-summary" title="{droppedUnitSummary.headline} — {droppedUnitSummary.why}">
												<span class="di-dot" aria-hidden="true"></span>
												<span>{droppedUnitSummary.headline}</span>
												<span class="di-caret">▾</span>
											</summary>
											<div class="di-body">
												<p class="di-why">{droppedUnitSummary.why}</p>
												{#if droppedUnitSummary.units.length > 0}
													<div class="da-chips">
														{#each droppedUnitSummary?.units ?? [] as u}
															<span class="da-chip">{u}</span>
														{/each}
													</div>
												{/if}
												<p class="da-explainer">
													NYC requires landlords to file ground-floor commercial storefronts once a year. Missing units don’t always mean a vacancy—they often reflect combined spaces, upper-floor suites removed from the retail roll, or unfiled units.
												</p>
											</div>
										</details>
									{/if}
								</div>
							</div>
						{/if}

						<!-- Compact 1-line follow-up Ask bar docked inside the Field Note -->
						{#if aiConfigured}
							<BuildingAskBar
								docked
								bbl={dossier.bbl}
								address={focusedFrontage?.fullDisplay || dossier.address}
								focusKey="{focusedFrontage?.slug || ''}:{activeTenantBriefKey || ''}"
								focusLabel={askFocusLabel}
								placeholder={askPlaceholder}
								suggestions={suggestedQuestions}
								buildContext={buildAskContext}
								proseTargets={buildingProseTargets}
							/>
						{/if}
					</div>

					<!-- 3a-ii. Context-Adaptive 1-Row Owner & Footprint Strip (building-wide multi-property portfolios) -->
					{#if showOwnerStrip && xray}
						<div class="owner-strip-wrap">
							<div class="owner-strip" role="region" aria-label="Owner portfolio summary">
								<div class="os-main">
									<span class="os-kicker">Owner</span>
									{#if ownerPortfolioHref}
										<a href={ownerPortfolioHref} class="os-name">
											{ownerHeadline?.title ?? xray.entityName}
										</a>
									{:else}
										<strong class="os-name">{ownerHeadline?.title ?? xray.entityName}</strong>
									{/if}
									<span class="os-facts">
										{xray.totalBuildings} NYC {xray.totalBuildings === 1 ? 'bldg' : 'bldgs'}{#if nearbyPortfolio && nearbyPortfolio.nearbyCount >= 2}{' · '}<b>{nearbyPortfolio.nearbyCount} within {nearbyPortfolio.radiusMiles} mi</b>{/if}{#if xray.portfolioScale && xray.portfolioScale.totalSqft > 0}{' · '}{numFmt(xray.portfolioScale.totalSqft)} sq ft{/if}{#if xray.portfolioScale && xray.portfolioScale.totalResidentialUnits > 0}{' · '}{numFmt(xray.portfolioScale.totalResidentialUnits)} res. units{/if}{#if xray.totalStorefronts > 0 && xray.vacantStorefronts > 0}{' · '}<em class="os-vac">{xray.vacantStorefronts}/{xray.totalStorefronts} empty</em>{/if}
									</span>
								</div>
								<div class="os-actions">
									<button
										type="button"
										class="xray-pill"
										class:open={xrayOpen}
										class:has-vac={xray.vacantStorefronts >= 2}
										onclick={() => (xrayOpen = !xrayOpen)}
									>
										<span>
											{xrayOpen ? 'Hide' : nearbyPortfolio && nearbyPortfolio.nearbyCount >= 1 ? 'Nearby & debt' : 'Quick peek'}
										</span>
										<span class="xr-caret">{xrayOpen ? '▴' : '▾'}</span>
									</button>
									{#if ownerPortfolioHref}
										<a href={ownerPortfolioHref} class="os-full">
											Full portfolio →
										</a>
									{/if}
								</div>
							</div>
							{#if xrayOpen}
								{@render xrayDrawerBlock()}
							{/if}
						</div>
					{/if}

					<!-- 3a-iii. Adaptive All-NYC Real Estate Intelligence (CMBS, Assemblage, ZAP/ULURP, Air Rights, Fit-Outs, POPS, Affordable, AEP) -->
					{#if !isTenantScopedView && !isSpaceScopedView && buildingIntel}
						<BuildingRealEstateIntelCard intel={buildingIntel} />
					{/if}

					<!-- 3b. Promote Commercial Leases first when actively For Lease / Vacant -->
					{#if leaseCardContext.shouldShow && activeListing?.status === 'for_lease'}
						<div bind:this={leaseSectionEl}>
						<LeaseMarketXray
							data={contextListing?.bbl === dossier.bbl ? contextListing : null}
							loading={contextListingLoading || contextListingPeeking || pendingAutoLeaseCheck}
							enriching={contextListingEnriching || pendingAutoLeaseEnrich}
							error={contextListingError}
							address={dossier.address}
							borough={dossier.borough}
							vacantUnitCount={leaseCardContext.vacantUnits.length + (closingSignal ? 1 : 0)}
							totalStorefrontUnits={Math.max(dossier.dofHistory[0]?.total ?? 0, buildingFrontages.length)}
							activeTenantNames={activeTenantsList.slice(0, 3).map((t) => t.name)}
							vacantAddressLabel={leaseCardContext.vacantLabel}
							isReopenedPostDof={Boolean(liveReconciliation?.status === 'reopened')}
							retailAreaSqft={dossier.retailAreaSqft ?? null}
							consecutiveVacantYears={dossier.consecutiveVacantYears ?? 0}
							priorFoodTenant={leaseCardContext.priorFoodTenant}
							nearbyComps={nearbyListingComps}
							{corridorMedianPsf}
							{corridorListingCount}
							priceHistory={listingPriceHistory}
							priceDropPct={listingPriceDropPct}
							pastListings={listingPastHistory}
							portfolioListings={leaseCardContext.portfolioListings}
							preVacancyHints={leaseCardContext.preVacancyHints}
							streetViewForLeaseSign={leaseCardContext.svForLease}
							streetViewSignText={leaseCardContext.windowSignText}
							streetViewSignDate={leaseCardContext.windowSignDate}
							recordedLeaseHint={leaseCardContext.recordedLeaseHint}
							managingAgentName={leaseOutreach.name}
							managingAgentHref={leaseOutreach.href}
							managingAgentLabel={leaseOutreach.label}
							ownerName={dossier.ownerName ?? null}
							{offMarketHints}
							hidePhotoStrip={true}
							onRun={() => checkStorefrontListing()}
							onEnrich={contextListing?.bbl === dossier.bbl && contextListing.url && autoEnrichAttempted[dossier.bbl]
								? () => contextListing && runStage2Enrich(contextListing)
								: undefined}
						/>
						</div>
					{/if}

					<!-- 3b-ii. Active Storefront Work Permit Slip (only shown for unexpired ground-floor storefront permits & pre-permit filings) -->
					{#if activeStorefrontWork}
						<ActiveStorefrontPermitCard
							work={activeStorefrontWork}
							buildingAddress={dossier.address}
							activeStopWorkOrders={residentialProfile?.dobComplaints?.stopWorkOrders ?? 0}
							onViewAllPermits={jumpToPermitsTab}
						/>
					{/if}

					<!-- 3c. Unified Storefronts, Dining & Room Lineage Spotlight Card -->
					{#if hasStorefrontSpotlight}
						<section class="storefront-spotlight surface" aria-label="Active storefronts, food grades, and room lineage">
							{#if focusedTenant && !isTenantScopedView}
								{@const unitTotal = Math.max(dossier.dofHistory[0]?.total ?? 0, activeTenantsList.length)}
								<div class="tenant-focus-banner" role="status" aria-label="Matched searched business">
									<span class="tfb-dot" class:former={focusedTenantMatch?.bucket === 'former'} aria-hidden="true"></span>
									<span class="tfb-copy">
										<strong>{focusedTenantMatch?.tenant.name || focusedTenant}</strong>
										{#if focusedTenantMatch?.bucket === 'active'}
											{#if focusedTenantMatch.tenant.awaitingInspection}
												· Active storefront (newly permitted, awaiting first DOHMH grade)
											{:else if focusedTenantMatch.tenant.healthGrade}
												· Active storefront (DOHMH Grade {focusedTenantMatch.tenant.healthGrade})
											{:else}
												· Active storefront
											{/if}
										{:else if focusedTenantMatch?.bucket === 'former'}
											· Former tenant on this lot
										{:else}
											· Matched at this building
										{/if}
										{#if unitTotal >= 2}
											· Shares this {unitTotal}-storefront lot at {dossier.address}
										{/if}
									</span>
									<div class="tfb-actions">
										<button type="button" class="tfb-link" onclick={jumpToTenants}>
											All tenants ↓
										</button>
										<button
											type="button"
											class="tfb-close"
											onclick={clearFocusedTenant}
											aria-label="Clear highlighted search business"
											title="Show whole building without highlight"
										>
											×
										</button>
									</div>
								</div>
							{/if}

							{#if soleSpaceTenant && !isTenantScopedView}
								{@const featuredName = heroFeaturedTenantName || soleSpaceTenant.name}
								<div class="spot-featured-row">
									<div class="sfr-left">
										<span class="htb-kicker">FEATURED STOREFRONT</span>
										<div class="sfr-title-row">
											<strong class="sfr-name">{soleSpaceTenant.name}</strong>
											{#if soleSpaceTenant.healthGrade}
												<NycGradePlacard
													kind="food"
													grade={soleSpaceTenant.healthGrade}
													date={soleSpaceTenant.healthGradeDate}
													label={soleSpaceTenant.name}
												/>
											{:else if soleSpaceTenant.awaitingInspection}
												<span class="htb-badge new">New permit</span>
											{/if}
											{#if soleSpaceTenant.category}
												<span class="sfr-cat">{soleSpaceTenant.category}</span>
											{/if}
										</div>
										<div class="restaurant-facts-line" aria-label="Live storefront details">
											{#if focusedFrontage && focusedFrontage.display !== heroTitle}
												<span class="rf-item rf-addr">{focusedFrontage.display}</span>
											{/if}
											{#if focusedRestaurantPlace?.rating}
												{#if focusedFrontage && focusedFrontage.display !== heroTitle}
													<span class="rf-sep" aria-hidden="true">·</span>
												{/if}
												<span
													class="rf-item rf-rating"
													use:cite={{
														source: 'google_places',
														field: 'places.rating & userRatingCount',
														detail: `${featuredName} · ${focusedRestaurantPlace.rating.toFixed(1)} stars across ${numFmt(focusedRestaurantPlace.reviewCount)} Google Maps reviews`,
														href: focusedRestaurantPlace.mapsUrl,
														hrefLabel: 'Open on Google Maps ↗'
													}}
												>
													<strong>{focusedRestaurantPlace.rating.toFixed(1)}★</strong>
													{#if focusedRestaurantPlace.reviewCount}
														<span>({numFmt(focusedRestaurantPlace.reviewCount)} reviews)</span>
													{/if}
												</span>
											{/if}
											{#if focusedRestaurantPlace?.openNow === true}
												<span class="rf-sep" aria-hidden="true">·</span>
												<span
													class="rf-item rf-open"
													use:cite={{
														source: 'google_places',
														field: 'currentOpeningHours.openNow',
														href: focusedRestaurantPlace.mapsUrl,
														hrefLabel: 'Open on Google Maps ↗'
													}}
												>Open now</span>
											{:else if focusedRestaurantPlace?.openNow === false}
												<span class="rf-sep" aria-hidden="true">·</span>
												<span
													class="rf-item rf-closed"
													use:cite={{
														source: 'google_places',
														field: 'currentOpeningHours.openNow',
														href: focusedRestaurantPlace.mapsUrl,
														hrefLabel: 'Open on Google Maps ↗'
													}}
												>Closed now</span>
											{/if}
											{#if dossier.diningOutCafe}
												<span class="rf-sep" aria-hidden="true">·</span>
												<span
													class="rf-item rf-outdoor"
													use:cite={{ source: 'open_restaurants', detail: `Active NYC DOT Dining Out NYC outdoor dining license (${dossier.diningOutCafe})` }}
												>
													Outdoor dining ({dossier.diningOutCafe})
												</span>
											{/if}
										</div>
										{#if activePressStrip}
											<div class="press-guides-line in-card" aria-label={activePressStrip.ariaLabel}>
												<span class="pg-kicker">{activePressStrip.kicker}</span>
												{#each activePressStrip.items as item, idx (item.key)}
													{#if idx > 0}<span class="rf-sep" aria-hidden="true">·</span>{/if}
													<a
														href={item.url}
														target="_blank"
														rel="noopener noreferrer"
														class="pg-link"
														class:is-nyt={item.emphasize}
														title="{item.title}{item.publishedAt ? ` (${formatMonthYear(item.publishedAt)})` : ''}"
													>
														<span>{item.label}</span>
														<span class="pg-arr" aria-hidden="true">↗</span>
													</a>
												{/each}
											</div>
										{/if}
									</div>
									<div class="sfr-actions">
										{#if focusedRestaurantLink?.isOfficialSite}
											<a
												href={focusedRestaurantLink.href}
												target="_blank"
												rel="noopener noreferrer"
												class="sfr-btn primary"
												title={focusedRestaurantLink.label === 'instagram.com' ? `Open ${featuredName} on Instagram` : `Visit ${featuredName} official website`}
											>
												{focusedRestaurantLink.label === 'instagram.com' ? 'Instagram' : focusedRestaurantLink.label} ↗
											</a>
										{:else if !focusedDiningPressTarget?.isFormer && activeDiningPress?.instagram}
											<a
												href={activeDiningPress.instagram}
												target="_blank"
												rel="noopener noreferrer"
												class="sfr-btn primary"
												title="Open {featuredName} on Instagram"
											>
												Instagram ↗
											</a>
										{/if}
										{#if activeUtilityAction}
											<a
												href={activeUtilityAction.url}
												target="_blank"
												rel="noopener noreferrer"
												class="sfr-btn"
												title={activeUtilityAction.tooltip(featuredName)}
											>
												{activeUtilityAction.label} ↗
											</a>
										{/if}
										{#if focusedRestaurantPlace?.mapsUrl}
											<a
												href={focusedRestaurantPlace.mapsUrl}
												target="_blank"
												rel="noopener noreferrer"
												class="sfr-btn"
												title="Open {featuredName} on Google Maps"
											>
												Maps ↗
											</a>
										{/if}
									</div>
								</div>
							{/if}

							{#if !hideDuplicateHeroChips && (heroActiveTenants.length > 0 || heroCoTenants.length > 0 || heroLotWideActive.length > 0 || heroSiblingSpaces.length > 0)}
								<div class="spot-chips-block">
									{#if heroActiveTenants.length > 0 && !(soleSpaceTenant && !isTenantScopedView && heroActiveTenants.length === 1 && tenantNamesMatch(heroActiveTenants[0].name, soleSpaceTenant.name))}
										<div class="htb-group">
											<span class="htb-kicker">
												{#if isTenantScopedView}
													Focusing on
												{:else if isSpaceScopedView && focusedFrontage}
													At {focusedFrontage.display}
												{:else if spaceLedger?.isMultiSpace}
													On this lot
												{:else}
													On-site now
												{/if}
											</span>
											{#each heroActiveTenants as rt (rt.name)}
												{@const isMatched = Boolean(focusedTenant && tenantNamesMatch(rt.name, focusedTenant))}
												{@const rtSlug = !isSpaceScopedView ? tenantSpaceSlug(rt) : null}
												{@const canFocusShared = !isTenantScopedView && sharedAddressTenants.length >= 2}
												<button
													type="button"
													class="htb-chip"
													class:matched={isMatched}
													class:no-placard={!rt.healthGrade}
													onclick={() => (rtSlug ? selectSpaceFrontage(rtSlug) : canFocusShared ? selectFocusedTenant(rt.name) : jumpToTenants())}
													title="{rt.name}{rt.address ? ` · ${rt.address}` : ''} ({rt.category}){rt.healthGrade ? ` — NYC DOHMH Grade ${rt.healthGrade}${rt.healthGradeDate ? ` (${rt.healthGradeDate.slice(0, 7)})` : ''}` : rt.awaitingInspection ? ' — Active NYC DOHMH permit, awaiting first sanitary grade' : ''}{rt.rating ? ` · ${rt.rating.toFixed(1)}★ (${rt.reviewCount ?? 0})` : ''} · {rtSlug ? `click to focus ${rt.address}` : canFocusShared ? `click to focus ${rt.name}` : 'click to inspect tenants'}"
												>
													{#if rt.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={rt.healthGrade}
															date={rt.healthGradeDate}
															label={rt.name}
														/>
													{/if}
													<span class="htb-name">{rt.name}</span>
													{#if !isSpaceScopedView && spaceLedger?.isMultiSpace && rt.address}
														<span class="htb-addr">{rt.address}</span>
													{/if}
													{#if !rt.healthGrade && rt.awaitingInspection}
														<span class="htb-badge new">New</span>
													{:else if !rt.healthGrade && rt.rating}
														<span class="htb-rating">{rt.rating.toFixed(1)}★</span>
													{/if}
												</button>
											{/each}
										</div>
									{/if}
									{#if heroCoTenants.length > 0}
										<div class="htb-group">
											<span class="htb-kicker">Also at {focusedFrontage?.display || dossier.address}</span>
											{#each heroCoTenants as co (co.name)}
												<button
													type="button"
													class="htb-chip sibling"
													class:no-placard={!co.healthGrade}
													onclick={() => selectFocusedTenant(co.name)}
													title="Switch focus to {co.name} (shares this building's ground floor)"
												>
													{#if co.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={co.healthGrade}
															date={co.healthGradeDate}
															label={co.name}
														/>
													{/if}
													<span class="htb-name">{co.name}</span>
													{#if !co.healthGrade && co.awaitingInspection}
														<span class="htb-badge new">New</span>
													{:else if !co.healthGrade && co.rating}
														<span class="htb-rating">{co.rating.toFixed(1)}★</span>
													{/if}
													<span class="htb-yr">→</span>
												</button>
											{/each}
										</div>
									{/if}
									{#if heroLotWideActive.length > 0}
										<div class="htb-group">
											<span class="htb-kicker">Building-wide</span>
											{#each heroLotWideActive as rt (rt.name)}
												<button
													type="button"
													class="htb-chip no-placard"
													onclick={jumpToTenants}
													title="{rt.name} ({rt.category}) — registered to this tax lot without a specific street doorway"
												>
													<span class="htb-name">{rt.name}</span>
												</button>
											{/each}
										</div>
									{/if}
									{#if heroSiblingSpaces.length > 0}
										<div class="htb-group">
											<span class="htb-kicker">Next door on lot</span>
											{#each heroSiblingSpaces as sib (sib.frontage.slug)}
												{@const sibTenant = sib.activeTenants[0]}
												<button
													type="button"
													class="htb-chip sibling"
													class:no-placard={!sibTenant?.healthGrade}
													onclick={() => selectSpaceFrontage(sib.frontage.isPrimary ? null : sib.frontage.slug)}
													title="Switch focus to {sib.frontage.fullDisplay} on this same tax lot"
												>
													{#if sibTenant?.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={sibTenant.healthGrade}
															date={sibTenant.healthGradeDate}
															label={sibTenant.name}
														/>
													{/if}
													<span class="htb-addr">{sib.frontage.display}</span>
													{#if sibTenant}
														<span class="htb-name">{sibTenant.name}</span>
													{:else if sib.frontage.hasMarshalEviction}
														<span class="htb-name">Evicted</span>
													{:else if sib.latestDofVacant}
														<span class="htb-name">Vacant</span>
													{/if}
													<span class="htb-yr">→</span>
												</button>
											{/each}
										</div>
									{/if}
								</div>
							{/if}

							{#if roomLineage}
								<div class="htb-rail-wrap" role="region" aria-label="What used to be in this space">
									<div class="htb-rail-head">
										<div class="htb-rail-head-left">
											<span class="htb-kicker">What used to be here</span>
											{#if formerDiningHonor}
												<span
													class="htb-honor-tag"
													title="This building previously housed {formerDiningHonor.name} ({formerDiningHonor.michelin ? 'Michelin Guide NYC' : formerDiningHonor.jamesBeard || 'James Beard'})"
												>
													★ Former {formerDiningHonor.michelin ? 'Michelin' : 'James Beard'} room ({formerDiningHonor.name})
												</span>
											{/if}
										</div>
										<div class="htb-rail-head-right">
											{#if roomLineage.earliestYear && roomLineage.steps.length >= 2}
												<span class="htb-rail-stat">
													{roomLineage.steps.length} {roomLineage.steps.length === 1 ? 'concept' : 'concepts'} since {roomLineage.earliestYear}
												</span>
											{/if}
											<button type="button" class="htb-all inline" onclick={jumpToTenants}>
												All tenants &amp; grades ↓
											</button>
										</div>
									</div>
									<ol class="htb-rail">
										{#if heroHistoricAvailable}
											<li class="htb-stop is-historic">
												<span class="htb-track" aria-hidden="true">
													<i class="htb-dot historic"></i>
												</span>
												<button
													type="button"
													class="htb-stop-btn"
													onclick={() => (focusHistoricNonce += 1)}
													title="Compare 1980s NYC Municipal Archives tax photo with today's storefront"
												>
													<span class="htb-stop-name">{heroHistoricYearLabel}</span>
													<span class="htb-stop-sub">Tax photo ◫</span>
												</button>
											</li>
										{/if}
										{#each roomLineage?.chronologicalSteps ?? [] as step, idx (`${step.name}:${idx}`)}
											{@const tenure = formatLineageStepTenure(step)}
											<li class="htb-stop" class:is-current={step.current}>
												<span class="htb-track" aria-hidden="true">
													<i class="htb-dot" class:current={step.current}></i>
												</span>
												<button
													type="button"
													class="htb-stop-btn"
													onclick={jumpToTenants}
													title="{step.name}{step.years ? ` (${step.years})` : ''}{tenure ? ` · ${tenure}` : ''}{step.bayNote ? ` · ${step.bayNote}` : ''}{step.replacedBy ? ` · before ${step.replacedBy}` : ''} · click to inspect tenant history"
												>
													<span class="htb-stop-name">{step.name}</span>
													<span class="htb-stop-sub">
														{step.years ? (step.current && step.years.endsWith('–') ? `${step.years}now` : step.years) : step.current ? (step.datePrecision === 'observed' ? 'Active' : 'Now') : 'Former'}{#if tenure}<em class="htb-tenure">{tenure}</em>{/if}{#if step.bayNote}{' · '}{step.bayNote}{/if}
													</span>
												</button>
												{#if step.relocatedTo}
													<a
														href={step.relocatedTo.href}
														class="htb-reloc"
														title="{step.name} is currently active at {step.relocatedTo.address}"
													>
														{step.relocatedTo.kind === 'nearby_move'
															? `↗ Moved to ${step.relocatedTo.address}`
															: `↗ Still open · ${step.relocatedTo.address}`}
													</a>
												{/if}
											</li>
										{/each}
									</ol>
								</div>
							{:else if !hideDuplicateHeroChips && heroFormerHospitality.length > 0}
								<div class="htb-group spot-former-row">
									<span class="htb-kicker">
										{isTenantScopedView
											? 'Previously at building'
											: isSpaceScopedView
												? 'Previously here'
												: 'Formerly'}
									</span>
									{#each heroFormerHospitality as ft (ft.name)}
										{@const fy = ft.firstDate && ft.lastDate && ft.firstDate.slice(0, 4) !== ft.lastDate.slice(0, 4)
											? `${ft.firstDate.slice(0, 4)}–${ft.lastDate.slice(0, 4)}`
											: (ft.lastDate || ft.firstDate || '').slice(0, 4)}
										{@const isMatched = Boolean(focusedTenant && tenantNamesMatch(ft.name, focusedTenant))}
										<button
											type="button"
											class="htb-chip former"
											class:matched={isMatched}
											onclick={jumpToTenants}
											title="{ft.name}{ft.address ? ` · ${ft.address}` : ''} ({ft.category}) · click to view full tenant history"
										>
											<span class="htb-name">{ft.name}</span>
											{#if fy}<span class="htb-yr">{fy}</span>{/if}
										</button>
									{/each}
									<button type="button" class="htb-all" onclick={jumpToTenants}>
										All tenants &amp; grades ↓
									</button>
								</div>
							{:else if !heroAlreadyShowsTenants && !isSpaceScopedView && tenantEras.length > 0}
								{@const formerEras = tenantEras.filter((e) => e.status === 'former')}
								{@const currentEras = tenantEras.filter((e) => e.status === 'live' || e.status === 'active')}
								<div class="era-section in-spotlight" aria-label="Known storefront tenants by era">
									<div class="era-head">
										<span class="era-kicker">STOREFRONT TENANTS</span>
										<div class="htb-rail-head-right">
											{#if formerEras.length > 0 && currentEras.length > 0}
												<span class="era-legend">Former → Active</span>
											{/if}
											<button type="button" class="htb-all inline" onclick={jumpToTenants}>
												All tenants &amp; grades ↓
											</button>
										</div>
									</div>
									<div class="era-flow">
										{#each formerEras as era (era.id)}
											<div
												class="era-chip status-{era.status}"
												title="{era.name} ({era.category}) · {era.rangeLabel}"
											>
												<span class="era-dot"></span>
												<strong class="era-name">{era.name}</strong>
												<span class="era-span">{era.rangeLabel}</span>
											</div>
										{/each}
										{#if formerEras.length > 0 && currentEras.length > 0}
											<span class="era-arrow" aria-hidden="true">→</span>
										{/if}
										{#each currentEras as era (era.id)}
											{@const bizLink = resolveBusinessLink(era.name, activeLivePlaces, aiFieldNote?.bbl === dossier?.bbl ? aiFieldNote?.citations ?? [] : [])}
											{#if bizLink}
												<div class="era-chip status-{era.status} has-link">
													<a
														href={bizLink.href}
														target="_blank"
														rel="noopener noreferrer"
														class="era-main-link"
														title="{bizLink.isOfficialSite ? `Visit ${era.name} (${bizLink.label})` : `Open ${era.name} on Google Maps`} · {era.category}"
													>
														<span class="era-dot"></span>
														{#if era.healthGrade}
															<NycGradePlacard
																kind="food"
																grade={era.healthGrade}
																date={era.healthGradeDate}
																label={era.name}
															/>
														{/if}
														<strong class="era-name">{era.name}</strong>
														<span class="era-span">{era.rangeLabel}</span>
														<span class="era-ext-arrow" aria-hidden="true">↗</span>
													</a>
													{#if bizLink.isOfficialSite && bizLink.mapsUrl}
														<a
															href={bizLink.mapsUrl}
															target="_blank"
															rel="noopener noreferrer"
															class="era-maps-pill"
															title="Open {era.name} on Google Maps"
														>
															Maps
														</a>
													{/if}
												</div>
											{:else}
												<div
													class="era-chip status-{era.status}"
													title="{era.name} ({era.category}) · {era.rangeLabel}"
												>
													<span class="era-dot"></span>
													<strong class="era-name">{era.name}</strong>
													<span class="era-span">{era.rangeLabel}</span>
												</div>
											{/if}
										{/each}
									</div>
								</div>
							{:else if !hideDuplicateHeroChips}
								<div class="spot-footer-row">
									<button type="button" class="htb-all" onclick={jumpToTenants}>
										All tenants &amp; grades ↓
									</button>
								</div>
							{/if}
						</section>
					{/if}

					<!-- 3d. Commercial Leases & Corridor Comps (shown when vacant, window sign, comps/past listings, or user-requested) -->
					{#if leaseCardContext.shouldShow && activeListing?.status !== 'for_lease'}
						<LeaseMarketXray
							data={contextListing?.bbl === dossier.bbl ? contextListing : null}
							loading={contextListingLoading || contextListingPeeking}
							enriching={contextListingEnriching}
							error={contextListingError}
							address={dossier.address}
							borough={dossier.borough}
							vacantUnitCount={leaseCardContext.vacantUnits.length + (closingSignal ? 1 : 0)}
							totalStorefrontUnits={Math.max(dossier.dofHistory[0]?.total ?? 0, buildingFrontages.length)}
							activeTenantNames={activeTenantsList.slice(0, 3).map((t) => t.name)}
							vacantAddressLabel={leaseCardContext.vacantLabel}
							isReopenedPostDof={Boolean(liveReconciliation?.status === 'reopened')}
							retailAreaSqft={dossier.retailAreaSqft ?? null}
							consecutiveVacantYears={dossier.consecutiveVacantYears ?? 0}
							priorFoodTenant={leaseCardContext.priorFoodTenant}
							nearbyComps={nearbyListingComps}
							{corridorMedianPsf}
							{corridorListingCount}
							priceHistory={listingPriceHistory}
							priceDropPct={listingPriceDropPct}
							pastListings={listingPastHistory}
							portfolioListings={leaseCardContext.portfolioListings}
							preVacancyHints={leaseCardContext.preVacancyHints}
							streetViewForLeaseSign={leaseCardContext.svForLease}
							streetViewSignText={leaseCardContext.windowSignText}
							streetViewSignDate={leaseCardContext.windowSignDate}
							recordedLeaseHint={leaseCardContext.recordedLeaseHint}
							managingAgentName={leaseOutreach.name}
							managingAgentHref={leaseOutreach.href}
							managingAgentLabel={leaseOutreach.label}
							ownerName={dossier.ownerName ?? null}
							{offMarketHints}
							hidePhotoStrip={true}
							onRun={() => checkStorefrontListing()}
							onEnrich={contextListing?.bbl === dossier.bbl && contextListing.url
								? () => contextListing && runStage2Enrich(contextListing)
								: undefined}
						/>
					{/if}

					<!-- For Residential-Only and Residential-Dominant Condo/Co-op Towers, showcase the Stacking Plan directly above the tabs -->
					{#if isResidentialDominant && (residentialProfile || (hasResidentialComponent && residentialLoading))}
						<div bind:this={healthSectionEl}>
							<ResidentialStackingPlan
								profile={residentialProfile}
								loading={residentialLoading}
								buildingAddress={dossier.address}
								storefrontSummary={dossier.dofHistory[0] ? { total: dossier.dofHistory[0].total, vacant: dossier.dofHistory[0].vacant } : null}
								isSelfManaged={isBuildingSelfManaged}
								ownerName={dossier.ownerName}
								{ownerPortfolioHref}
							/>
						</div>
					{/if}

					<!-- 3e. Unified 4-Tab Building Intelligence Workbench -->
					<section class="evidence-card surface" bind:this={evidenceEl}>
				<div class="ev-tabs" role="tablist" aria-label="Building intelligence records">
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'timeline'}
						class="ev-tab"
						class:active={activeTab === 'timeline'}
						onclick={() => {
							activeTab = 'timeline';
							showAllRows = false;
						}}
					>
						Story &amp; Timeline <em>{unifiedTimeline.length}</em>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'money'}
						class="ev-tab"
						class:active={activeTab === 'money'}
						onclick={() => {
							activeTab = 'money';
							showAllRows = false;
						}}
					>
						Ownership &amp; Money {#if moneySignalsCount > 0}<em>{moneySignalsCount}</em>{/if}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'health'}
						class="ev-tab"
						class:active={activeTab === 'health'}
						onclick={() => {
							activeTab = 'health';
							showAllRows = false;
						}}
					>
						Permits &amp; Health {#if healthSignalsCount > 0}<em>{healthSignalsCount}</em>{/if}
					</button>
					{#if !isResidentialOnly || activeTenantsList.length > 0 || recentTenantsList.length > 0 || formerTenantsList.length > 0}
						<button
							type="button"
							role="tab"
							aria-selected={activeTab === 'tenants'}
							class="ev-tab"
							class:active={activeTab === 'tenants'}
							onclick={() => {
								activeTab = 'tenants';
								showAllRows = false;
							}}
						>
							Tenants &amp; Tax Roll <em>{activeTenantsList.length + recentTenantsList.length + formerTenantsList.length + dossier.dofHistory.length}</em>
						</button>
					{/if}
				</div>

				<div class="ev-body">
					{#if activeTab === 'timeline'}
						<div class="tl-mode-bar">
							<div class="tl-mode-seg" role="group" aria-label="Timeline detail level">
								<button
									type="button"
									class="tl-mbtn"
									class:active={timelineView === 'highlights'}
									onclick={() => (timelineView = 'highlights')}
								>
									Highlights <em>{activeStoryBeats.length}</em>
								</button>
								<button
									type="button"
									class="tl-mbtn"
									class:active={timelineView === 'full'}
									onclick={() => (timelineView = 'full')}
								>
									Full log <em>{unifiedTimeline.length}</em>
								</button>
							</div>
							{#if timelineView === 'highlights' && aiStoryBeats}
								<span class="tl-ai-tag" title="Synthesized alongside the Field Note from NYC records & live web">
									✦ Editorial summary
								</span>
							{/if}
						</div>

						{#if timelineView === 'highlights'}
							{#if activeStoryBeats.length === 0}
								<p class="empty-msg">No dated building milestones recorded yet.</p>
							{:else}
								<ol class="story-beats">
									{#each activeStoryBeats as beat}
										<li class="sb-row tone-{beat.tone || 'neutral'}">
											<span class="sb-dot" aria-hidden="true"></span>
											<span class="sb-year">{beat.year}</span>
											<span class="sb-text">{beat.headline}</span>
										</li>
									{/each}
								</ol>
							{/if}
						{:else}
						<div class="tl-filters" role="group" aria-label="Filter timeline events">
							<button
								type="button"
								class="tl-fchip"
								class:active={timelineFilter === 'all'}
								onclick={() => (timelineFilter = 'all')}
							>
								All <em>{unifiedTimeline.length}</em>
							</button>
							{#if unifiedTimeline.some((e) => e.kind === 'live')}
								<button
									type="button"
									class="tl-fchip"
									class:active={timelineFilter === 'live'}
									onclick={() => (timelineFilter = 'live')}
								>
									Live &amp; Openings
								</button>
							{/if}
							{#if unifiedTimeline.some((e) => e.kind === 'sale')}
								<button
									type="button"
									class="tl-fchip"
									class:active={timelineFilter === 'sale'}
									onclick={() => (timelineFilter = 'sale')}
								>
									Sales &amp; Deeds
								</button>
							{/if}
							{#if unifiedTimeline.some((e) => e.kind === 'tenant')}
								<button
									type="button"
									class="tl-fchip"
									class:active={timelineFilter === 'tenant'}
									onclick={() => (timelineFilter = 'tenant')}
								>
									Tenants
								</button>
							{/if}
							{#if unifiedTimeline.some((e) => e.kind === 'permit')}
								<button
									type="button"
									class="tl-fchip"
									class:active={timelineFilter === 'permit'}
									onclick={() => (timelineFilter = 'permit')}
								>
									Permits
								</button>
							{/if}
							{#if unifiedTimeline.some((e) => e.kind === 'dof')}
								<button
									type="button"
									class="tl-fchip"
									class:active={timelineFilter === 'dof'}
									onclick={() => (timelineFilter = 'dof')}
								>
									DOF Shifts
								</button>
							{/if}
						</div>

						{#if filteredTimeline.length === 0}
							<p class="empty-msg">No dated building events recorded in this category yet.</p>
						{:else}
							{@const tlRows = showAllRows ? filteredTimeline : filteredTimeline.slice(0, 10)}
							<ol class="uni-timeline">
								{#each tlRows as ev (ev.id)}
									<li class="ut-item tone-{ev.tone}">
										<span class="ut-dot" aria-hidden="true"></span>
										<div class="ut-content">
											<div class="ut-top">
												<span class="ut-date">{ev.dateLabel}</span>
												<span class="ut-badge kind-{ev.kind}">{ev.badge}</span>
												<strong class="ut-title">{ev.title}</strong>
												{#if ev.href}
													<a
														href={ev.href}
														target="_blank"
														rel="noopener noreferrer"
														class="acris-link ut-link"
													>
														{ev.hrefLabel || 'Record ↗'}
													</a>
												{/if}
											</div>
											{#if ev.detail}
												<p class="ut-detail">{ev.detail}</p>
											{/if}
										</div>
									</li>
								{/each}
							</ol>
							{#if filteredTimeline.length > 10}
								<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
									{showAllRows ? 'Show fewer events' : `Show all ${filteredTimeline.length} timeline events`}
								</button>
							{/if}
						{/if}
						{/if}

					{:else if activeTab === 'money'}
						<div class="tab-stack">
							<!-- 1. Landlord X-Ray Portfolio -->
							<div class="tab-group">
								<div class="tg-head">
									<span class="tg-kicker">OWNERSHIP &amp; PORTFOLIO</span>
									{#if hasLinkableOwner}
										<a
											href="/landlord/{dossier.bbl}?owner={encodeURIComponent(dossier.ownerName || '')}"
											class="tg-link"
										>
											Full owner portfolio →
										</a>
									{/if}
								</div>
								{#if xray}
									<div class="money-owner-card">
										<div>
											<strong
												use:cite={{
													source: xraySourceId,
													field: xray.matchedVia,
													detail: `Resolved via ${xray.matchedVia} for BBL ${dossier.bbl} (${xray.plutoOwner})`
												}}
											>
												{xray.entityName}
											</strong>
											<span
												class="moc-sub"
												use:cite={{
													sources: [xraySourceId, 'dof_storefronts'],
													field: 'Linked portfolio & storefront vacancy',
													detail: `Buildings linked via ${xray.matchedVia} cross-referenced against NYC DOF storefront filings`
												}}
											>
												Matched via {xray.matchedVia} · {xray.totalBuildings} NYC {xray.totalBuildings === 1 ? 'building' : 'buildings'}
												{#if xray.totalStorefronts > 0}
													· {xray.vacantStorefronts}/{xray.totalStorefronts} storefronts empty ({pct(xray.vacantStorefronts / xray.totalStorefronts, 0)})
												{/if}
											</span>
											{#if hpdOfficersSummary}
												<span
													class="moc-sub"
													use:cite={{
														source: 'hpd_registrations',
														field: 'Registered LLC officers (HPD)',
														detail: 'Named corporate officers/principals on the building’s annual NYC HPD registration (distinct from the managing agent; HPD does not publish equity ownership percentages).'
													}}
												>
													HPD Officers: {hpdOfficersSummary}
												</span>
											{/if}
											{#if xray.businessAddress}
												<span
													class="moc-sub"
													use:cite={{
														source:
															xray.businessAddressSource === 'nys_dos'
																? 'nys_dos'
																: xray.businessAddressSource === 'hpd'
																	? 'hpd_registrations'
																	: xraySourceId,
														field: 'Registered business address',
														detail:
															xray.businessAddressSource === 'nys_dos'
																? 'Service-of-process address filed with NYS Dept. of State'
																: `Business office address filed via ${xray.matchedVia}`
													}}
												>
													Office: {xray.businessAddress}
												</span>
											{/if}
											{#if xray.portfolioScale && xray.portfolioScale.totalSqft > 0}
												<span class="moc-sub" data-cite="mappluto">
													Portfolio scale: {numFmt(xray.portfolioScale.totalSqft)} sq ft{#if xray.portfolioScale.totalResidentialUnits > 0}{' · '}{numFmt(xray.portfolioScale.totalResidentialUnits)} res. units{/if}
												</span>
											{/if}
											{#if isBuildingSelfManaged}
												<span class="moc-sub" data-cite="hpd_registrations">
													Management: Self-managed (registered HPD agent)
												</span>
											{/if}
										</div>
									</div>
									{#if xray.buildings.filter((b) => !b.isCurrent).length > 0}
										<div class="xr-list">
											{#each (xray?.buildings ?? []).filter((b) => !b.isCurrent).slice(0, 6) as b}
												{#if b.href}
													<a href={b.href} class="xr-row">
														<div class="xr-b-info">
															<strong>{b.address}</strong>
															<span>{b.borough}</span>
														</div>
														<div class="xr-b-stat">
															<span class="xr-badge" class:vac={b.vacant > 0}>
																{b.vacant > 0 ? `${b.vacant}/${b.total} empty` : `${b.total} open`}
															</span>
															<span class="xr-go">→</span>
														</div>
													</a>
												{/if}
											{/each}
										</div>
									{/if}
								{:else}
									<p class="empty-msg">
										Recorded owner: <strong>{dossier.ownerName}</strong>.
										{#if hasLinkableOwner}
											Open the owner portfolio link above to view linked public records.
										{/if}
									</p>
								{/if}
							</div>

							<!-- 2. ACRIS Deeds, Mortgages & Commercial Leases -->
							<div class="tab-group" data-cite-scope="acris">
								<div class="tg-head">
									<span class="tg-kicker" data-cite>
										{#if isTenantScopedView || isSpaceScopedView}
											WHOLE-BUILDING NYC ACRIS DEEDS, MORTGAGES &amp; LEASES ({activeAcrisItems.length})
										{:else}
											NYC ACRIS DEEDS, MORTGAGES &amp; LEASES ({activeAcrisItems.length})
										{/if}
									</span>
									<a href={acrisSearchUrl} target="_blank" rel="noopener noreferrer" class="tg-link">
										Search ACRIS ↗
									</a>
								</div>
								{#if activeAcrisItems.length === 0}
									<p class="empty-msg">No recent recorded deeds, mortgages, or commercial leases returned for this BBL.</p>
								{:else}
									{@const rows = showAllRows ? activeAcrisItems : activeAcrisItems.slice(0, 6)}
									<ul class="ev-list">
										{#each rows as doc}
											<li class="ev-row">
												<div class="er-main">
													<span class="er-date" data-cite>{doc.date || '—'}</span>
													<span class="er-agency" use:cite={{ source: 'acris', field: `doc_type: ${doc.docType}`, asOf: doc.date || undefined }}>
														{doc.label}
													</span>
													{#if doc.amount}
														<span class="er-desc acris-amt" use:cite={{ source: 'acris', field: 'document_amt', asOf: doc.date || undefined }}>{moneyFmt(doc.amount)}</span>
													{:else if doc.kind === 'sale'}
														<span class="er-desc acris-unpriced" title="ACRIS recorded $0 / unpriced consideration (common on pre-2003 microfilm deeds, co-op conversions, or entity transfers)">
															No price listed
														</span>
													{/if}
													{#if doc.kind === 'mortgage' && doc.party2 && normalizeLenderName(doc.party2)}
														{@const normLender = normalizeLenderName(doc.party2)!}
														<span
															class="er-desc acris-party"
															use:cite={{ source: 'acris', field: 'ACRIS Real Property Parties (636b-3b5g)', asOf: doc.date || undefined }}
														>
															Lender: <a href="/lender/{lenderToSlug(normLender)}" class="acris-link">{normLender} →</a>
														</span>
													{:else if doc.partySummary}
														<span
															class="er-desc acris-party"
															use:cite={{ source: 'acris', field: 'ACRIS Real Property Parties (636b-3b5g)', asOf: doc.date || undefined }}
														>
															{doc.partySummary}
														</span>
													{/if}
												</div>
												<div class="er-meta">
													<a
														href="https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentImageView?doc_id={encodeURIComponent(doc.documentId)}"
														target="_blank"
														rel="noopener noreferrer"
														class="acris-link"
														title="Open official NYC ACRIS recorded document"
													>
														ACRIS ↗
													</a>
												</div>
											</li>
										{/each}
									</ul>
									{#if activeAcrisItems.length > 6}
										<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
											{showAllRows ? 'Show fewer' : `Show all ${activeAcrisItems.length} ACRIS filings`}
										</button>
									{/if}
								{/if}
							</div>

							<!-- 3. Condo / Co-op Stacking Plan, Unit Sales & Taxes (for mixed/commercial buildings) -->
							{#if !isResidentialDominant && (residentialProfile || (hasResidentialComponent && residentialLoading))}
								<div class="tab-group" bind:this={healthSectionEl}>
									<ResidentialStackingPlan
										profile={residentialProfile}
										loading={residentialLoading}
										buildingAddress={dossier.address}
										storefrontSummary={dossier.dofHistory[0] ? { total: dossier.dofHistory[0].total, vacant: dossier.dofHistory[0].vacant } : null}
										isSelfManaged={isBuildingSelfManaged}
										ownerName={dossier.ownerName}
										{ownerPortfolioHref}
									/>
								</div>
							{/if}
						</div>

					{:else if activeTab === 'health'}
						<div class="tab-stack">
							<!-- Quick Building Health Summary Strip -->
							{#if dossier.activeSidewalkShed || dossier.cannabisEnforcement || residentialProfile?.energyGrade || residentialProfile?.facadeSafety || residentialProfile?.hpdViolations || residentialProfile?.taxLien || residentialProfile?.certificateOfOccupancy || residentialProfile?.elevators || residentialProfile?.boilers || residentialProfile?.hpdLitigation || residentialProfile?.dobComplaints || residentialProfile?.cannabisEnforcement || (residentialProfile?.marshalEvictions && residentialProfile.marshalEvictions.total > 0)}
								{@const healthCannabis = dossier.cannabisEnforcement ?? residentialProfile?.cannabisEnforcement ?? null}
								<div class="health-glance">
									{#if dossier.activeSidewalkShed}
										{@const shed = dossier.activeSidewalkShed}
										<div class="hg-chip warn" use:cite={{ source: 'dob_sheds', field: 'Sidewalk shed permit history', asOf: `Issued ${shed.issuedDate.slice(0, 7)}` }}>
											<strong>Sidewalk Shed</strong>
											<span>Up {formatShedAge(shed.daysUp)} (since {shed.issuedDate.slice(0, 7)}{shed.renewals && shed.renewals > 1 ? ` · ${shed.renewals} cycles` : ''})</span>
										</div>
									{/if}
									{#if residentialProfile?.certificateOfOccupancy?.issuedDate}
										<div class="hg-chip" use:cite={{ source: 'dob_systems', field: 'Certificate of Occupancy' }}>
											<strong>Cert. of Occupancy</strong>
											<span>{residentialProfile.certificateOfOccupancy.status || 'Issued'} ({residentialProfile.certificateOfOccupancy.issuedDate.slice(0, 4)})</span>
										</div>
									{/if}
									{#if residentialProfile?.elevators}
										<div class="hg-chip" class:warn={residentialProfile.elevators.outOfService > 0} use:cite={{ source: 'dob_systems', field: 'DOB Elevator Compliance' }}>
											<strong>Elevators</strong>
											<span>
												{residentialProfile.elevators.total} total{residentialProfile.elevators.outOfService > 0 ? ` · ${residentialProfile.elevators.outOfService} out of service` : ' · all active'}
											</span>
										</div>
									{/if}
									{#if residentialProfile?.boilers}
										<div class="hg-chip" class:warn={residentialProfile.boilers.defects > 0} use:cite={{ source: 'dob_systems', field: 'DOB Boiler Inspections' }}>
											<strong>Boilers</strong>
											<span>
												{residentialProfile.boilers.defects > 0
													? `${residentialProfile.boilers.defects} defect${residentialProfile.boilers.defects === 1 ? '' : 's'} on file`
													: `${residentialProfile.boilers.total} inspected · OK`}
											</span>
										</div>
									{/if}
									{#if residentialProfile?.hpdLitigation}
										<div class="hg-chip" class:danger={residentialProfile.hpdLitigation.open > 0} use:cite={{ source: 'hpd_litigation', field: 'Open & historical housing court cases' }}>
											<strong>HPD Litigation</strong>
											<span>{residentialProfile.hpdLitigation.open} open · {residentialProfile.hpdLitigation.total} total</span>
										</div>
									{/if}
									{#if residentialProfile?.dobComplaints && (residentialProfile.dobComplaints.active > 0 || residentialProfile.dobComplaints.stopWorkOrders > 0)}
										<div class="hg-chip" class:danger={residentialProfile.dobComplaints.stopWorkOrders > 0} class:warn={residentialProfile.dobComplaints.stopWorkOrders === 0} use:cite={{ source: 'dob_complaints', field: 'DOB complaints & Stop Work Orders' }}>
											<strong>DOB Complaints</strong>
											<span>
												{residentialProfile.dobComplaints.stopWorkOrders > 0
													? `Stop Work Order · ${residentialProfile.dobComplaints.active} active`
													: `${residentialProfile.dobComplaints.active} active (${residentialProfile.dobComplaints.total} recent)`}
											</span>
										</div>
									{/if}
									{#if healthCannabis}
										<div
											class="hg-chip warn"
											use:cite={{
												source: 'cannabis_enforcement',
												field: healthCannabis.isCannabis !== false ? 'OATH ABE* unlicensed cannabis summonses' : 'NYC Sheriff OATH enforcement',
												detail: healthCannabis.respondent
													? `${healthCannabis.respondent}${healthCannabis.address ? ` · ${healthCannabis.address}` : ''}${healthCannabis.totalPenalty > 0 ? ` · $${numFmt(healthCannabis.totalPenalty)} assessed` : ''}`
													: undefined,
												asOf: healthCannabis.latestDate || undefined
											}}
										>
											<strong>{healthCannabis.isCannabis !== false ? 'Unlicensed Cannabis Raid' : 'Sheriff Enforcement'}</strong>
											<span>
												{healthCannabis.respondent ? `${healthCannabis.respondent} · ` : ''}{healthCannabis.count} {healthCannabis.count === 1 ? 'summons' : 'summonses'}{healthCannabis.latestDate ? ` (${healthCannabis.latestDate.slice(0, 7)})` : ''}
											</span>
										</div>
									{/if}
									{#if residentialProfile?.facadeSafety}
										<div class="hg-chip" class:danger={residentialProfile.facadeSafety.status.toLowerCase().includes('unsafe')} use:cite={{ source: 'll84_energy', field: 'Local Law 11 (FISP) façade status' }}>
											<strong>LL11 Façade</strong>
											<span>{residentialProfile.facadeSafety.status}</span>
										</div>
									{/if}
									{#if residentialProfile?.energyGrade}
										<div class="hg-chip" use:cite={{ source: 'll84_energy', field: 'Local Law 33 Energy Star score & grade' }}>
											<strong>LL33 Energy</strong>
											<span>Grade {residentialProfile.energyGrade.grade} ({residentialProfile.energyGrade.score})</span>
										</div>
									{/if}
									{#if residentialProfile?.ll97Exposure}
										{@const ll = residentialProfile.ll97Exposure}
										<div class="hg-chip" class:danger={ll.estFine2024 >= 10000} class:warn={ll.estFine2024 > 0 || ll.estFine2030 > 0} use:cite={{ source: 'll84_energy', field: 'LL84 GHG emissions vs. LL97 limits', formula: `Estimated at $268/ton above NYC LL97 caps (${ll.ghgTons} metric tons CO2e reported)` }}>
											<strong>LL97 Carbon</strong>
											<span>
												{#if ll.estFine2024 > 0}
													~{moneyFmt(ll.estFine2024)}/yr now · {moneyFmt(ll.estFine2030)}/yr in 2030
												{:else if ll.estFine2030 > 0}
													Compliant now · ~{moneyFmt(ll.estFine2030)}/yr in 2030
												{:else}
													Compliant thru 2030+ ({ll.ghgTons}t)
												{/if}
											</span>
										</div>
									{/if}
									{#if residentialProfile?.hpdViolations && residentialProfile.hpdViolations.openTotal > 0}
										<div class="hg-chip" class:warn={residentialProfile.hpdViolations.openClassC > 0} use:cite={{ source: 'hpd_violations', field: 'Open HPD Class A/B/C violations' }}>
											<strong>HPD Violations</strong>
											<span>{residentialProfile.hpdViolations.openTotal} open ({residentialProfile.hpdViolations.openClassC} Class C)</span>
										</div>
									{/if}
									{#if residentialProfile?.taxLien}
										<div class="hg-chip danger" use:cite={{ source: 'tax_abatements', field: 'NYC DOF Tax Lien Sale List', asOf: residentialProfile.taxLien.month }}>
											<strong>Tax Lien</strong>
											<span>On {residentialProfile.taxLien.month} NYC Lien List</span>
										</div>
									{/if}
									{#if residentialProfile?.marshalEvictions && residentialProfile.marshalEvictions.total > 0}
										<div class="hg-chip warn" use:cite={{ source: 'marshal_evictions', field: 'Executed City Marshal evictions' }}>
											<strong>Marshal Evictions</strong>
											<span>{residentialProfile.marshalEvictions.total} total ({residentialProfile.marshalEvictions.commercial} comm)</span>
										</div>
									{/if}
								</div>
							{/if}

							<div class="tl-filters" role="group" aria-label="Filter building permits and health records">
								<button type="button" class="tl-fchip" class:active={healthSubFilter === 'all'} onclick={() => { healthSubFilter = 'all'; showAllRows = false; }}>
									All <em>{healthSignalsCount}</em>
								</button>
								<button type="button" class="tl-fchip" class:active={healthSubFilter === 'permits'} onclick={() => { healthSubFilter = 'permits'; showAllRows = false; }}>
									Permits <em>{dossier.permits.length + (residentialProfile?.lpcPermits?.length ?? 0)}</em>
								</button>
								<button type="button" class="tl-fchip" class:active={healthSubFilter === 'oath'} onclick={() => { healthSubFilter = 'oath'; showAllRows = false; }}>
									OATH Fines <em>{dossier.oathCases.length}</em>
								</button>
								<button type="button" class="tl-fchip" class:active={healthSubFilter === 'c311'} onclick={() => { healthSubFilter = 'c311'; showAllRows = false; }}>
									311 Reports <em>{dossier.complaints311.length}</em>
								</button>
							</div>

							{#if healthSubFilter === 'all' || healthSubFilter === 'permits'}
								{#if residentialProfile?.lpcPermits && residentialProfile.lpcPermits.length > 0}
									<div class="tab-group" data-cite-scope="lpc_permits">
										<span class="tg-kicker" data-cite>NYC LANDMARKS (LPC) PERMITS ({residentialProfile.lpcPermits.length})</span>
										<ul class="ev-list">
											{#each (showAllRows || healthSubFilter === 'permits' ? residentialProfile.lpcPermits : residentialProfile.lpcPermits.slice(0, 4)) as lp}
												<li class="ev-row">
													<div class="er-main">
														<span class="er-date" data-cite>{lp.date || '—'}</span>
														<span class="er-agency" data-cite>LPC · {lp.docket}</span>
														<span class="er-desc">{lp.workTypes}</span>
													</div>
													<div class="er-meta">
														<span>{lp.permitType}{lp.applicant ? ` · ${lp.applicant}` : ''}</span>
													</div>
												</li>
											{/each}
										</ul>
									</div>
								{/if}
								<div class="tab-group" data-cite-scope="dob_permits">
									<div class="tg-head">
										<span class="tg-kicker" data-cite>DOB RENOVATION &amp; WORK PERMITS ({dossier.permits.length})</span>
										<a href={nycBisUrl} target="_blank" rel="noopener noreferrer" class="tg-link">NYC DOB ↗</a>
									</div>
									{#if dossier.permits.length === 0}
										<p class="empty-msg">No recent alteration or build-out permits found for this BBL.</p>
									{:else}
										{@const rows = showAllRows || healthSubFilter === 'permits' ? dossier.permits : dossier.permits.slice(0, 5)}
										<ul class="ev-list">
											{#each rows as pm}
												{@const cleanFloor = formatPermitFloorPlain(pm.workOnFloor)}
												{@const plainDesc = pm.description && pm.description.toUpperCase() !== pm.jobType.toUpperCase()
													? translateDobScopePlain(pm.description, pm.workType, pm.isPendingFiling)
													: ''}
												<li class="ev-row">
													<div class="er-main">
														<span class="er-date" data-cite>{pm.date || '—'}</span>
														<span class="er-agency" use:cite={{ source: 'dob_permits', field: `job_type: ${pm.jobType}`, asOf: pm.date || undefined }}>
															{explainPermitType(pm.jobType, pm.workType)}
														</span>
														{#if plainDesc}
															<span class="er-desc" title={pm.description}>{plainDesc}</span>
														{/if}
													</div>
													<div class="er-meta">
														{#if cleanFloor}<span>{cleanFloor}</span>{/if}
														{#if pm.estimatedCost && pm.estimatedCost >= 1000}<span>{moneyFmt(pm.estimatedCost)}</span>{/if}
														{#if pm.expiredDate}<span>thru {formatMonthYear(pm.expiredDate)}</span>{/if}
														{#if pm.contractor}<span>{pm.contractor}</span>{/if}
														{#if pm.architect}<span>{pm.architect}</span>{/if}
														<span class:er-badge={pm.isPendingFiling} data-cite>{formatDobStatusPlain(pm.status, pm.isPendingFiling)}</span>
													</div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}

							{#if healthSubFilter === 'all' || healthSubFilter === 'oath'}
								<div class="tab-group" data-cite-scope="oath_cases">
									<span class="tg-kicker" data-cite>CITY TICKETS &amp; OATH FINES ({dossier.oathCases.length})</span>
									{#if dossier.oathCases.length === 0}
										<p class="empty-msg">No OATH violation notices found for this BBL.</p>
									{:else}
										{@const rows = showAllRows || healthSubFilter === 'oath' ? dossier.oathCases : dossier.oathCases.slice(0, 5)}
										<ul class="ev-list">
											{#each rows as oc}
												<li class="ev-row">
													<div class="er-main">
														<span class="er-date" data-cite>{oc.date || '—'}</span>
														<span class="er-agency" data-cite>{oc.agency}</span>
														<span class="er-desc">{oc.description}</span>
													</div>
													<div class="er-meta">
														{#if oc.respondent}<span>{oc.respondent}</span>{/if}
														{#if oc.status}<span>· {oc.status}</span>{/if}
														{#if oc.amount}<span class="er-amt" data-cite>${numFmt(oc.amount)}</span>{/if}
													</div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}

							{#if healthSubFilter === 'all' || healthSubFilter === 'c311'}
								<div class="tab-group" data-cite-scope="c311">
									<span class="tg-kicker" data-cite>311 SERVICE REQUESTS ({dossier.complaints311.length})</span>
									{#if dossier.complaints311.length === 0}
										<p class="empty-msg">No 311 service requests logged since 2023.</p>
									{:else}
										{@const rows = showAllRows || healthSubFilter === 'c311' ? dossier.complaints311 : dossier.complaints311.slice(0, 5)}
										<ul class="ev-list">
											{#each rows as c}
												<li class="ev-row">
													<div class="er-main">
														<span class="er-date" data-cite>{c.date || '—'}</span>
														<span class="er-agency" data-cite>{c.type}</span>
														{#if c.descriptor}<span class="er-desc">{c.descriptor}</span>{/if}
													</div>
													<div class="er-meta"><span data-cite>{c.status}</span></div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}
						</div>

					{:else if activeTab === 'tenants'}
						{@const tabActiveList = isSpaceScopedView && focusedSpace ? focusedSpace.activeTenants : activeTenantsList}
						{@const tabRecentList = isSpaceScopedView && focusedSpace ? focusedSpace.recentTenants : recentTenantsList}
						{@const tabFormerList = isSpaceScopedView && focusedSpace ? focusedSpace.formerTenants : formerTenantsList}
						<div class="tab-stack">
							<div class="tab-group">
								<span class="tg-kicker">
									{#if isSpaceScopedView && focusedFrontage}
										ACTIVE AT {focusedFrontage.display.toUpperCase()} ({tabActiveList.length})
									{:else}
										ACTIVE BUSINESSES ({tabActiveList.length})
									{/if}
								</span>
								{#if tabActiveList.length === 0}
									<p class="empty-msg">
										{#if isSpaceScopedView && focusedFrontage}
											No currently active city-registered business matched directly to {focusedFrontage.display}. Check neighboring spaces on this lot or building-wide records below.
										{:else}
											No currently active restaurants (DOHMH), retail food stores (NYS Ag &amp; Markets), licensed dispensaries (OCM), or DCWP-licensed businesses registered under this BBL.
										{/if}
									</p>
								{:else}
									<ul class="ev-list">
										{#each tabActiveList as t}
											{@const bizLink = resolveBusinessLink(t.name, activeLivePlaces, aiFieldNote?.bbl === dossier?.bbl ? aiFieldNote?.citations ?? [] : [])}
											{@const isMatched = Boolean(focusedTenant && tenantNamesMatch(t.name, focusedTenant))}
											<li class="ev-row" class:matched={isMatched}>
												<div class="er-main">
													{#if bizLink}
														<a
															href={bizLink.href}
															target="_blank"
															rel="noopener noreferrer"
															class="biz-link"
															title={bizLink.isOfficialSite ? `Visit ${t.name} (${bizLink.label})` : `Open ${t.name} on Google Maps`}
														>
															<strong>{t.name}</strong>
															<span class="biz-ext">↗</span>
														</a>
														{#if bizLink.isOfficialSite && bizLink.mapsUrl}
															<a
																href={bizLink.mapsUrl}
																target="_blank"
																rel="noopener noreferrer"
																class="acris-link"
																title="Open {t.name} on Google Maps"
															>
																Maps ↗
															</a>
														{/if}
													{:else}
														<a
															href={googleMapsPlaceUrl(t.name)}
															target="_blank"
															rel="noopener noreferrer"
															class="biz-link"
															title="Search {t.name} on Google Maps"
														>
															<strong>{t.name}</strong>
															<span class="biz-ext">↗</span>
														</a>
													{/if}
													{#if t.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={t.healthGrade}
															date={t.healthGradeDate}
															label={t.name}
														/>
													{/if}
													{#if !isSpaceScopedView && spaceLedger?.isMultiSpace && t.address}
														<span class="er-door">{t.address}</span>
													{/if}
													{#if t.bayNote}
														<span class="er-door">{t.bayNote}</span>
													{/if}
													{#if t.replacedBy}
														<span class="er-door">before {t.replacedBy}</span>
													{/if}
													{#if t.relocatedTo}
														<a
															href={t.relocatedTo.href}
															class="er-reloc"
															title="{t.name} is currently active at {t.relocatedTo.address}"
														>
															{t.relocatedTo.kind === 'nearby_move'
																? `Moved to ${t.relocatedTo.address} ↗`
																: `Still open · ${t.relocatedTo.address} ↗`}
														</a>
													{/if}
													<span class="er-cat">{t.category}</span>
												</div>
												<div class="er-meta">
													<span class="er-badge" use:cite={{ source: sourceForTenantRecord(t.source), detail: `Matched from ${explainSourceTag(t.source)} (${t.source})` }}>{explainSourceTag(t.source)}</span>
													{#if t.rating}
														<span use:cite={{ source: 'google_places', field: 'places.rating & userRatingCount', detail: `${t.name} on Google Maps`, href: bizLink?.mapsUrl || googleMapsPlaceUrl(t.name), hrefLabel: 'Open on Google Maps ↗' }}>{t.rating.toFixed(1)}★{t.reviewCount ? ` (${numFmt(t.reviewCount)})` : ''}</span>
													{/if}
													{#if t.firstDate || t.lastDate}
														<span use:cite={{ source: sourceForTenantRecord(t.source), field: 'Recorded date span' }}>{t.firstDate && t.lastDate && t.firstDate.slice(0, 4) !== t.lastDate.slice(0, 4) ? `${t.firstDate.slice(0, 4)}–${t.lastDate.slice(0, 4)}` : (t.lastDate || t.firstDate || '').slice(0, 4)}</span>
													{/if}
													{#if t.inspections > 0}
														<span use:cite={{ source: 'dohmh_inspections', field: 'Recorded inspection count' }}>· {t.inspections} inspections</span>
													{/if}
													{#if t.awaitingInspection}
														<span class="er-status awaiting" use:cite={{ source: 'dohmh_inspections', detail: 'Active NYC DOHMH food establishment permit awaiting its first graded sanitary inspection' }}>awaiting grade</span>
													{:else}
														<span class="er-status {t.status}">{t.status}</span>
													{/if}
												</div>
											</li>
										{/each}
									</ul>
								{/if}
							</div>

							{#if tabRecentList.length > 0}
								<div class="tab-group">
									<span class="tg-kicker">
										{isSpaceScopedView && focusedFrontage ? `RECENT AT ${focusedFrontage.display.toUpperCase()} (${tabRecentList.length})` : `RECENT CITY RECORDS (${tabRecentList.length})`}
									</span>
									<ul class="ev-list">
										{#each tabRecentList as t}
											{@const y1 = (t.firstDate || '').slice(0, 4)}
											{@const y2 = (t.lastDate || '').slice(0, 4)}
											{@const isMatched = Boolean(focusedTenant && tenantNamesMatch(t.name, focusedTenant))}
											<li class="ev-row" class:matched={isMatched}>
												<div class="er-main">
													<strong>{t.name}</strong>
													{#if t.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={t.healthGrade}
															date={t.healthGradeDate}
															label={t.name}
														/>
													{/if}
													{#if !isSpaceScopedView && spaceLedger?.isMultiSpace && t.address}
														<span class="er-door">{t.address}</span>
													{/if}
													{#if t.bayNote}
														<span class="er-door">{t.bayNote}</span>
													{/if}
													{#if t.replacedBy}
														<span class="er-door">before {t.replacedBy}</span>
													{/if}
													{#if t.relocatedTo}
														<a
															href={t.relocatedTo.href}
															class="er-reloc"
															title="{t.name} is currently active at {t.relocatedTo.address}"
														>
															{t.relocatedTo.kind === 'nearby_move'
																? `Moved to ${t.relocatedTo.address} ↗`
																: `Still open · ${t.relocatedTo.address} ↗`}
														</a>
													{/if}
													<span class="er-cat">{t.category}</span>
												</div>
												<div class="er-meta">
													<span class="er-badge" use:cite={{ source: sourceForTenantRecord(t.source), detail: `Recent record from ${explainSourceTag(t.source)}` }}>{explainSourceTag(t.source)}</span>
													{#if y1 || y2}
														<span use:cite={{ source: sourceForTenantRecord(t.source) }}>{y1 && y2 && y1 !== y2 ? `${y1}–${y2}` : y2 || y1}</span>
													{/if}
													<span class="er-status recent">recent</span>
												</div>
											</li>
										{/each}
									</ul>
								</div>
							{/if}

							{#if tabFormerList.length > 0}
								<div class="tab-group">
									<span class="tg-kicker">
										{isSpaceScopedView && focusedFrontage
											? `FORMER TENANTS AT ${focusedFrontage.display.toUpperCase()} (${tabFormerList.length})`
											: `WHO USED TO BE HERE · FORMER TENANTS (${tabFormerList.length})`}
									</span>
									<ul class="ev-list">
										{#each tabFormerList as t}
											{@const y1 = (t.firstDate || '').slice(0, 4)}
											{@const y2 = (t.lastDate || '').slice(0, 4)}
											{@const isMatched = Boolean(focusedTenant && tenantNamesMatch(t.name, focusedTenant))}
											<li class="ev-row" class:matched={isMatched}>
												<div class="er-main">
													<strong>{t.name}</strong>
													{#if t.healthGrade}
														<NycGradePlacard
															kind="food"
															grade={t.healthGrade}
															date={t.healthGradeDate}
															label={t.name}
														/>
													{/if}
													{#if !isSpaceScopedView && spaceLedger?.isMultiSpace && t.address}
														<span class="er-door">{t.address}</span>
													{/if}
													{#if t.bayNote}
														<span class="er-door">{t.bayNote}</span>
													{/if}
													{#if t.replacedBy}
														<span class="er-door">before {t.replacedBy}</span>
													{/if}
													{#if t.relocatedTo}
														<a
															href={t.relocatedTo.href}
															class="er-reloc"
															title="{t.name} is currently active at {t.relocatedTo.address}"
														>
															{t.relocatedTo.kind === 'nearby_move'
																? `Moved to ${t.relocatedTo.address} ↗`
																: `Still open · ${t.relocatedTo.address} ↗`}
														</a>
													{/if}
													<span class="er-cat">{t.category}</span>
												</div>
												<div class="er-meta">
													<span class="er-badge" use:cite={{ source: sourceForTenantRecord(t.source), detail: `Historical record from ${explainSourceTag(t.source)}` }}>{explainSourceTag(t.source)}</span>
													{#if y1 || y2}
														<span use:cite={{ source: sourceForTenantRecord(t.source) }}>{y1 && y2 && y1 !== y2 ? `${y1}–${y2}` : y2 || y1}</span>
													{/if}
													<span class="er-status former">former</span>
												</div>
											</li>
										{/each}
									</ul>
								</div>
							{/if}

							{#if isSpaceScopedView && siblingSpaces.length > 0}
								{@const sibWithTenants = siblingSpaces.filter((s) => s.activeTenants.length > 0 || s.recentTenants.length > 0 || s.formerTenants.length > 0)}
								{#if sibWithTenants.length > 0}
									<div class="tab-group">
										<span class="tg-kicker">OTHER SPACES IN THIS BUILDING</span>
										<ul class="ev-list">
											{#each sibWithTenants as sib (sib.frontage.slug)}
												{#each [...sib.activeTenants, ...sib.recentTenants, ...sib.formerTenants.slice(0, 4)] as t}
													{@const y1 = (t.firstDate || '').slice(0, 4)}
													{@const y2 = (t.lastDate || '').slice(0, 4)}
													<li class="ev-row">
														<div class="er-main">
															<button
																type="button"
																class="er-door-btn"
																onclick={() => selectSpaceFrontage(sib.frontage.isPrimary ? null : sib.frontage.slug)}
																title="Switch focus to {sib.frontage.fullDisplay}"
															>
																{sib.frontage.display} →
															</button>
															<strong>{t.name}</strong>
															{#if t.healthGrade}
																<NycGradePlacard
																	kind="food"
																	grade={t.healthGrade}
																	date={t.healthGradeDate}
																	label={t.name}
																/>
															{/if}
															<span class="er-cat">{t.category}</span>
														</div>
														<div class="er-meta">
															<span class="er-badge">{explainSourceTag(t.source)}</span>
															{#if y1 || y2}
																<span>{y1 && y2 && y1 !== y2 ? `${y1}–${y2}` : y2 || y1}</span>
															{/if}
															<span class="er-status {t.status}">{t.status}</span>
														</div>
													</li>
												{/each}
											{/each}
										</ul>
									</div>
								{/if}
							{/if}

							{#if isSpaceScopedView && spaceLedger}
								{@const lotWideAll = [...spaceLedger.lotWideActive, ...spaceLedger.lotWideRecent, ...spaceLedger.lotWideFormer]}
								{#if lotWideAll.length > 0}
									<div class="tab-group">
										<span class="tg-kicker">BUILDING-WIDE / DOORWAY UNSPECIFIED ({lotWideAll.length})</span>
										<ul class="ev-list">
											{#each lotWideAll as t}
												{@const y1 = (t.firstDate || '').slice(0, 4)}
												{@const y2 = (t.lastDate || '').slice(0, 4)}
												<li class="ev-row">
													<div class="er-main">
														<strong>{t.name}</strong>
														<span class="er-cat">{t.category}</span>
													</div>
													<div class="er-meta">
														<span class="er-badge">{explainSourceTag(t.source)}</span>
														{#if y1 || y2}
															<span>{y1 && y2 && y1 !== y2 ? `${y1}–${y2}` : y2 || y1}</span>
														{/if}
														<span class="er-status {t.status}">{t.status}</span>
													</div>
												</li>
											{/each}
										</ul>
									</div>
								{/if}
							{/if}

							{#if dossier.dofHistory.length > 0}
								<details class="raw-dof-details" bind:open={showRawDofTable} data-cite-scope="dof_storefronts">
									<summary class="raw-dof-summary" data-cite>
										Raw NYC DOF storefront tax roll ({dossier.dofHistory.length} years · 2019–{latestDofYear})
									</summary>
									<div class="dof-list">
										{#each dossier?.dofHistory ?? [] as yr (yr.year)}
											<div class="dof-row">
												<div class="dr-yr">
													<strong data-cite>{yr.year}</strong>
													<span class:vac={yr.vacant > 0} data-cite>{yr.vacant}/{yr.total} empty</span>
												</div>
												<div class="dr-units">
													{#each yr.units as u}
														<div class="dr-unit" class:vac={u.vacant}>
															<span class="du-addr">{u.address}</span>
															<span class="du-act">
																{u.activity}
																{#if u.leaseExpiry}
																	· Lease {u.vacant ? 'ended' : 'thru'} {formatMonthYear(u.leaseExpiry)}
																{/if}
																{u.construction ? ' · Construction' : ''}
															</span>
															<span class="du-pill" class:vac={u.vacant}>{u.vacant ? 'Vacant' : 'Open'}</span>
														</div>
													{/each}
												</div>
											</div>
										{/each}
									</div>
									<p class="dof-note">
										Note: NYC DOF’s 2023–2025 business-type labels are omitted due to a citywide category-mapping error in NYC Open Data; verified tenant names appear above and in the Story &amp; Timeline tab.
									</p>
								</details>
							{/if}
						</div>
					{/if}
				</div>
			</section>
				</div>

				<!-- Right Sticky Dossier Sidebar: Building Facts, Compact 2019–26 Occupancy, Ask AI, Official Records -->
				<aside class="bldg-sidebar" aria-label="Building facts, occupancy history, and tools">
					<!-- Sidebar Card 1: Building Facts & Key Signals -->
					<section class="sidebar-card sidebar-facts surface" aria-label="Building facts">
						<div class="sb-card-head">
							<span class="kicker">Building Facts</span>
							<span class="sb-bbl" title="NYC Borough-Block-Lot identifier">BBL {dossier.bbl}</span>
						</div>

						<div class="mini-specs sidebar-specs">
							<div class="ms-cell" use:cite={{ source: residentialProfile?.lpcArchitecture?.dateBuilt ? 'lpc_landmarks' : 'mappluto', field: 'yearbuilt & numfloors' }}>
								<span class="ms-k">Built / Height</span>
								<b>{residentialProfile?.lpcArchitecture?.dateBuilt || dossier.yearBuilt || '—'} · {dossier.floors ? `${dossier.floors} ${dossier.floors === 1 ? 'floor' : 'floors'}` : '—'}</b>
								{#if residentialProfile?.lpcArchitecture}
									{@const la = residentialProfile.lpcArchitecture}
									{@const styleMat = [la.style, la.material].filter(Boolean).join(' · ')}
									{#if styleMat || la.architect}
										<span class="ms-sub" use:cite={{ source: 'lpc_landmarks', field: 'style, material & architect' }}>
											{#if styleMat}{styleMat}{/if}{#if styleMat && la.architect}{' · '}{/if}{#if la.architect}<a
													href={architectHref(la.architect, dossier.bbl)}
													class="owner-link"
													title="View all landmarked NYC buildings designed by {la.architect}"
												>{la.architect} ↗</a>{/if}
										</span>
									{/if}
								{/if}
							</div>
							<div class="ms-cell" use:cite={{ source: 'mappluto', field: isResidentialOnly ? 'bldgarea' : 'retailarea' }}>
								<span class="ms-k">{isResidentialOnly ? 'Building Area' : 'Retail Space'}</span>
								<b>
									{#if isResidentialOnly}
										{dossier.bldgAreaSqft ? `${numFmt(dossier.bldgAreaSqft)} sq ft` : 'Not listed'}
									{:else}
										{dossier.retailAreaSqft ? `${numFmt(dossier.retailAreaSqft)} sq ft` : 'Not listed'}
									{/if}
								</b>
								{#if !isResidentialOnly && latestCommercialLease}
									<span
										class="ms-sub"
										use:cite={{
											source: 'dof_storefronts',
											field: 'expir_dt_of_most_recent_lease',
											detail: latestCommercialLease.detail,
											asOf: String(latestCommercialLease.reportingYear)
										}}
									>
										{latestCommercialLease.label}
									</span>
								{/if}
							</div>
							<div class="ms-cell" use:cite={{ source: 'mappluto', field: 'lotfront & lotdepth' }}>
								<span class="ms-k">Lot Width</span>
								<b>{dossier.lotFrontFt ? `${dossier.lotFrontFt} × ${dossier.lotDepthFt || '?'} ft` : '—'}</b>
							</div>
							<div
								class="ms-cell"
								use:cite={{
									sources: activeLastSale || activeLastDeed || activeLatestMortgage ? ['dof_assessment', 'acris'] : ['dof_assessment'],
									field: 'assesstot + ACRIS latest recording',
									detail: 'NYC DOF tax assessment (~45% of market value) plus latest recorded whole-building ACRIS sale, deed, or mortgage'
								}}
							>
								<span class="ms-k">Tax Assessed</span>
								<b>{moneyFmt(dossier.assessedTotal)}</b>
								{#if buildingDeedSubtitle}
									<span
										class="ms-sub"
										use:cite={{
											source: activeLastSale || activeLastDeed || activeLatestMortgage ? 'acris' : 'dof_assessment',
											field: buildingDeedSubtitle.citationField,
											detail: buildingDeedSubtitle.citationDetail,
											asOf: buildingDeedSubtitle.asOf
										}}
									>
										{buildingDeedSubtitle.text}
									</span>
								{/if}
							</div>
							<div class="ms-cell" use:cite={{ source: 'mappluto', field: 'unitsres & unitstotal' }}>
								<span class="ms-k">Building Units</span>
								{#if isCivicBuilding && dossier.unitsRes === 0}
									<b>Institutional</b>
								{:else}
									<b>{dossier.unitsRes} apt · {Math.max(0, dossier.unitsTotal - dossier.unitsRes)} comm</b>
								{/if}
								{#if buildingUnitsTenureSub}
									{#if buildingUnitsTenureSub.clickable}
										<button
											type="button"
											class="ms-sub ms-link"
											onclick={jumpToUnitSales}
											title={buildingUnitsTenureSub.title}
										>
											{buildingUnitsTenureSub.label}
										</button>
									{:else}
										<span class="ms-sub" title={buildingUnitsTenureSub.title}>
											{buildingUnitsTenureSub.label}
										</span>
									{/if}
								{/if}
							</div>
							<div class="ms-cell" use:cite={{ source: 'mappluto', field: 'zonedist1 & bldgclass', detail: `Zoning: ${dossier.zoning || '—'} · Building Class: ${dossier.bldgClass || '—'}` }}>
								<span class="ms-k">Zoning &amp; Type</span>
								<b class="ms-plain">{bldgClassPlain || zoningPlain}</b>
								{#if dossier.historicDistrict || dossier.landmarkName}
									<span class="ms-sub ms-flag" use:cite={{ source: 'lpc_landmarks', field: 'Historic district / landmark designation' }}>
										{dossier.historicDistrict || dossier.landmarkName}
									</span>
								{:else if dossier.builtFar != null && dossier.maxAllowedFar != null && dossier.unusedFarRatio != null && dossier.unusedFarRatio >= 0.35 && dossier.maxAllowedFar - dossier.builtFar >= 1.5}
									<span
										class="ms-sub ms-air"
										use:cite={{
											source: 'mappluto',
											field: 'builtfar & residfar / commfar',
											formula: `Built ${dossier.builtFar.toFixed(1)} FAR vs. ${dossier.maxAllowedFar.toFixed(1)} max allowed FAR (${Math.round(dossier.unusedFarRatio * 100)}% unused air rights)`
										}}
									>
										{Math.round(dossier.unusedFarRatio * 100)}% unused air rights ({dossier.builtFar.toFixed(1)}/{dossier.maxAllowedFar.toFixed(1)} FAR)
									</span>
								{:else if dossier.zoning || dossier.bldgClass}
									<span class="ms-sub">{zoningPlain} ({[dossier.zoning, dossier.bldgClass].filter(Boolean).join(' · ')})</span>
								{/if}
							</div>
						</div>

						{#if (!isTenantScopedView && residentialProfile?.energyGrade?.grade) || dossier.activeSidewalkShed || notableSignals.length > 0}
							<div class="sb-signals" aria-label="Building signals and grades">
								{#if !isTenantScopedView && residentialProfile?.energyGrade?.grade}
									{@const eg = residentialProfile.energyGrade}
									<NycGradePlacard
										kind="energy"
										grade={eg.grade!}
										score={eg.score}
										date={eg.reportYear}
									/>
								{/if}
								{#if dossier.activeSidewalkShed}
									{@const shed = dossier.activeSidewalkShed}
									<a
										href="/trends#oldest-sheds"
										class="status-pill tone-shed"
										use:cite={{
											source: 'dob_sheds',
											field: 'Sidewalk shed permit history',
											detail: `First issued ${formatMonthYear(shed.issuedDate)}, expires ${formatMonthYear(shed.expiredDate)}${shed.renewals && shed.renewals > 1 ? ` · ${shed.renewals} permit cycles` : ''}`
										}}
									>
										Sidewalk shed · {formatShedAge(shed.daysUp)}{shed.renewals && shed.renewals > 2 ? ` (${shed.renewals}×)` : ''}
									</a>
								{/if}
								{#each notableSignals as sig (sig.key)}
									{#if sig.action === 'safety'}
										<a href="/trends#safety-corridors" class="ns-pill tone-{sig.tone}" use:cite={{ source: sourceForNotableSignal(sig.key), detail: sig.detail }}>
											{sig.label}
										</a>
									{:else if sig.action}
										<button
											type="button"
											class="ns-pill tone-{sig.tone} clickable"
											use:cite={{ source: sourceForNotableSignal(sig.key), detail: sig.detail }}
											onclick={() => handleSignalClick(sig)}
										>
											{sig.label}
										</button>
									{:else}
										<span class="ns-pill tone-{sig.tone}" use:cite={{ source: sourceForNotableSignal(sig.key), detail: sig.detail }}>
											{sig.label}
										</span>
									{/if}
								{/each}
							</div>
						{/if}
					</section>

					<!-- Sidebar Card 2: Compact Storefront Occupancy (replaces full-width DOF band) -->
					{#if isResidentialOnly}
						<section class="sidebar-card sidebar-res surface" aria-label="{isCivicBuilding ? 'Civic facility' : 'Residential building'} context">
							<div class="sb-card-head">
								<span class="rs-tag">{isCivicBuilding ? civicTagLabel : 'Residential Lot'}</span>
								<a href={currentBlockUrl} class="rs-link">Walk block →</a>
							</div>
							<p class="sb-res-copy">
								No ground-floor commercial storefronts on this {isCivicBuilding ? 'property' : 'building'}.
								{#if seg.total > 0}
									Elsewhere on {seg.streetName}: <strong>{seg.total - seg.vacant} of {seg.total} open</strong>{#if seg.vacant > 0}{' '}({seg.vacant} empty){/if}.
								{:else}
									Quiet {isCivicBuilding ? 'civic' : 'residential'} stretch of {seg.streetName}.
								{/if}
							</p>
						</section>
					{:else}
						<section class="sidebar-card sidebar-occ surface" aria-label="Compact storefront occupancy history">
							<div class="sb-card-head">
								<span class="kicker">Occupancy · 2019–{timelineEndYear}{hasLive2026Column ? '*' : ''}</span>
								{#if buildingTrajectory}
									<span class="sb-occ-badge tone-{buildingTrajectory.tone}">{buildingTrajectory.badge}</span>
								{/if}
							</div>
							{#if buildingTrajectory?.detail}
								<p class="sb-occ-detail">{buildingTrajectory.detail}</p>
							{/if}

							<div
								class="sb-occ-strip"
								style="--occ-cols: {timelineYears.length}"
								role="group"
								aria-label="Yearly storefront occupancy from 2019 to {timelineEndYear}"
							>
								{#each timelineYears as cell (cell.year)}
									{@const rec = cell.rec}
									{@const isDrawerYr = unitDrawer?.year === cell.year}
									{@const yrEvents = yearEventsMap[cell.year] || []}
									{@const vacPct = rec && rec.total > 0 ? Math.round((rec.vacant / rec.total) * 100) : 0}
									{@const occPct = rec && rec.total > 0 ? 100 - vacPct : 0}
									<button
										type="button"
										class="sb-yr-col state-{cell.state}"
										class:drawer-open={isDrawerYr}
										class:live-pill={cell.isLive}
										disabled={!rec || rec.units.length === 0}
										onclick={() => {
											if (rec && rec.units.length > 0) openUnitDrawer(cell.year, null, 'all');
										}}
										use:cite={{
											source: cell.isLive ? 'live_vacancy_model' : 'dof_storefronts',
											asOf: cell.isLive ? 'Live reconciled status' : `${cell.year} DOF filing`,
											detail: cell.isLive
												? cell.liveDetail || cell.sub
												: rec
													? `${cell.year}: ${rec.vacant} of ${rec.total} storefront units filed vacant`
													: `${cell.year}: No DOF filing recorded`
										}}
									>
										<div class="sb-yr-bar" aria-hidden="true">
											{#if cell.isLive}
												<span class="sb-seg live {cell.state}" style="height: 100%"></span>
											{:else if rec && rec.total > 0}
												{#if vacPct > 0}
													<span class="sb-seg vac" style="height: {vacPct}%"></span>
												{/if}
												{#if occPct > 0}
													<span class="sb-seg occ" style="height: {occPct}%"></span>
												{/if}
											{:else}
												<span class="sb-seg empty" style="height: 100%"></span>
											{/if}
										</div>
										<span class="sb-yr-lbl">’{String(cell.year).slice(-2)}{#if cell.isLive}*{/if}</span>
										<span class="sb-yr-val">
											{#if cell.isLive}
												Live
											{:else if rec}
												{rec.occupied}/{rec.total}
											{:else if cell.state === 'dropped'}
												—
											{:else}
												—
											{/if}
										</span>
										{#if yrEvents.length > 0}
											<span class="sb-yr-dots" title={yrEvents.map((e) => e.label).join(' · ')}>
												{#each yrEvents.slice(0, 2) as ev}
													<i class="tick-dot tone-{ev.tone}"></i>
												{/each}
											</span>
										{/if}
									</button>
								{/each}
							</div>

							<div class="sb-occ-foot">
								<span class="tl-legend compact">
									<span><i class="sw open"></i>Open</span>
									<span><i class="sw vacant"></i>Vacant</span>
									{#if hasLive2026Column}
										<span><i class="sw live"></i>Live</span>
									{/if}
								</span>
								<span class="sb-occ-hint">Click year</span>
							</div>

							{#if unitDrawer && drawerYearRec}
								<div class="unit-drawer in-sidebar" role="region" aria-label="{unitDrawer.year} storefront unit details">
									<div class="ud-head">
										<div class="ud-title-group">
											<span class="ud-kicker">{unitDrawer.year} DOF · {drawerYearRec.total} {drawerYearRec.total === 1 ? 'UNIT' : 'UNITS'}</span>
											{#if drawerYearRec.vacant > 0 && drawerYearRec.occupied > 0}
												<div class="ud-filters" role="group" aria-label="Filter units">
													<button
														type="button"
														class="ud-fbtn"
														class:active={unitDrawer.filter === 'vacant'}
														onclick={() => (unitDrawer = { ...unitDrawer!, filter: 'vacant', unitIdx: null })}
													>
														Vacant ({drawerYearRec.vacant})
													</button>
													<button
														type="button"
														class="ud-fbtn"
														class:active={unitDrawer.filter === 'all'}
														onclick={() => (unitDrawer = { ...unitDrawer!, filter: 'all', unitIdx: null })}
													>
														All ({drawerYearRec.total})
													</button>
												</div>
											{/if}
										</div>
										<button
											type="button"
											class="ud-close"
											onclick={() => (unitDrawer = null)}
											aria-label="Close unit details"
										>
											×
										</button>
									</div>

									<div class="ud-list">
										{#each drawerUnits as { u, idx }}
											{@const track = unitTrackRecord(u.address, unitDrawer.year)}
											<div
												class="ud-row"
												class:vac={u.vacant}
												class:highlighted={unitDrawer.unitIdx === idx}
											>
												<div class="ud-main">
													<span class="ud-dot" class:vac={u.vacant}></span>
													<strong class="ud-addr">{u.address || dossier.address}</strong>
													<span class="ud-pill" class:vac={u.vacant}>{u.vacant ? 'Vacant' : 'Open'}</span>
													{#if u.construction}
														<span class="ud-flag">Constr.</span>
													{/if}
												</div>
												<div class="ud-meta">
													{#if !u.vacant && u.activity && u.activity !== 'Commercial'}
														<span>{u.activity}</span>
													{:else if u.vacant && u.activity && u.activity !== 'No business reported' && u.activity !== 'Commercial'}
														<span>Prior: {u.activity}</span>
													{/if}
													{#if u.leaseExpiry}
														<span>Lease {u.vacant ? 'ended' : 'thru'} {formatMonthYear(u.leaseExpiry)}</span>
													{/if}
													{#if track}
														<span class="ud-track" class:vac={u.vacant}>{track}</span>
													{/if}
												</div>
											</div>
										{/each}
									</div>
									<button type="button" class="ud-jump sidebar-jump" onclick={jumpToFullDofHistory}>
										All 2019–{latestDofYear} tax roll filings ↓
									</button>
								</div>
							{/if}

							{#if leaseCardContext.eligible && !leaseCardContext.shouldShow}
								<button
									type="button"
									class="sb-lease-check"
									onclick={openLeaseCheckFromSidebar}
								>
									<span>Commercial lease listings</span>
									<span>Check anyway →</span>
								</button>
							{/if}
						</section>
					{/if}

					<!-- Sidebar Card 3: Official NYC Public Records -->
					<section class="sidebar-card sidebar-records surface" aria-label="Official NYC public records">
						<span class="kicker">NYC Public Records</span>
						<div class="sb-rec-links">
							{#if dossier.lat && dossier.lng}
								<a
									href="https://1940s.nyc/map#17.5/{dossier.lat.toFixed(5)}/{dossier.lng.toFixed(5)}"
									target="_blank"
									rel="noopener noreferrer"
									title="View 1940s NYC Dept. of Records archival tax photo for this lot"
								>
									1940s Photo ↗
								</a>
							{/if}
							<a
								href="https://whoownswhat.justfix.org/en/bbl/{dossier.bbl}"
								target="_blank"
								rel="noopener noreferrer"
								title="JustFix Who Owns What landlord & HPD history"
							>
								Who Owns What ↗
							</a>
							<a
								href="https://zola.planning.nyc.gov/l/lot/{dossier.bbl[0]}/{dossier.block}/{dossier.lot}"
								target="_blank"
								rel="noopener noreferrer"
							>
								NYC ZoLa ↗
							</a>
							<a href={acrisSearchUrl} target="_blank" rel="noopener noreferrer">
								ACRIS Deeds ↗
							</a>
							<a href={nycBisUrl} target="_blank" rel="noopener noreferrer">
								DOB Info ↗
							</a>
							{#if buildingMapsUrl}
								<a href={buildingMapsUrl} target="_blank" rel="noopener noreferrer">
									Google Maps ↗
								</a>
							{/if}
							{#if dossier.lat && dossier.lng}
								<a
									href={streetViewUrl(dossier.lat, dossier.lng, {
										panoId: dossier.streetViewPanoId,
										heading: dossier.streetViewHeading,
										pitch: dossier.streetViewPitch,
										cameraLat: dossier.streetViewCameraLat,
										cameraLng: dossier.streetViewCameraLng
									})}
									target="_blank"
									rel="noopener noreferrer"
								>
									Street View ↗
								</a>
							{/if}
							{#if dossier.councilDistrict}
								<a href="/district/{dossier.councilDistrict}">
									Council Dist. {dossier.councilDistrict} →
								</a>
							{/if}
						</div>
					</section>
				</aside>
			</div>

			{#if isDiningBuilding && nearbyDiningSpots.length > 0}
				<section class="nearby-dining-strip surface" aria-label="Nearby notable dining">
					<div class="nd-head">
						<span class="kicker">Nearby notable dining in {cluster.name.split(':')[0]}</span>
						<a href="{currentClusterUrl}?lens=dining" class="nd-all">
							Neighborhood Dining lens →
						</a>
					</div>
					<div class="nd-list">
						{#each nearbyDiningSpots as spot (spot.href)}
							<a
								href={spot.href}
								class="nd-chip tone-{spot.tone}"
								onmouseenter={() => warmBuilding(spot.bbl)}
							>
								<strong>{spot.name}</strong>
								<span class="nd-tag">{spot.tag}</span>
								<span class="nd-walk">{spot.mins} min</span>
							</a>
						{/each}
					</div>
				</section>
			{/if}
		{/if}
	</main>
</div>

<style>
	.page-shell {
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--page);
	}

	.bldg-body {
		padding-top: 10px;
		padding-bottom: 40px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	/* Top Nav Strip: Back to Block + Door-to-Door Sidewalk Stepper */
	.bldg-nav-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.door-stepper {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.nav-right-group {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.tenant-focus-banner {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 9px;
		border: 1px solid #b7e4c7;
		background: #f0fdf4;
		font-size: 12.5px;
		color: #14532d;
		line-height: 1.35;
	}

	.tfb-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--green);
		flex: none;
	}

	.tfb-dot.former {
		background: var(--muted);
	}

	.tfb-copy {
		flex: 1;
		min-width: 0;
	}

	.tfb-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex: none;
	}

	.tfb-link {
		background: none;
		border: none;
		padding: 0;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: #166534;
		cursor: pointer;
	}

	.tfb-link:hover {
		text-decoration: underline;
	}

	.tfb-close {
		background: none;
		border: none;
		padding: 0 3px;
		font-size: 15px;
		line-height: 1;
		color: #166534;
		cursor: pointer;
		opacity: 0.7;
	}

	.tfb-close:hover {
		opacity: 1;
	}

	/* Storefronts, Dining & Lineage Spotlight Card */
	.storefront-spotlight {
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.spot-featured-row {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.sfr-left {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-width: 0;
		flex: 1 1 260px;
	}

	.sfr-title-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 7px;
	}

	.sfr-name {
		font-size: 16px;
		font-weight: 700;
		letter-spacing: -0.015em;
		color: var(--ink);
		line-height: 1.2;
	}

	.sfr-cat {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.sfr-actions {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		flex: none;
	}

	.sfr-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		text-decoration: none;
		white-space: nowrap;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.sfr-btn:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.sfr-btn.primary {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.sfr-btn.primary:hover {
		background: #2b2b29;
	}

	.spot-chips-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.spot-former-row {
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
		width: 100%;
	}

	.spot-footer-row {
		display: flex;
		justify-content: flex-end;
	}

	.storefront-spotlight .htb-rail-wrap:first-child,
	.storefront-spotlight .spot-former-row:first-child {
		padding-top: 0;
		border-top: none;
	}

	.era-section.in-spotlight {
		margin-top: 0;
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
	}

	.storefront-spotlight .era-section.in-spotlight:first-child {
		padding-top: 0;
		border-top: none;
	}

	.htb-group {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
	}

	.htb-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--ink-muted);
	}

	.htb-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2.5px 8px 2.5px 4px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 600;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.htb-chip.no-placard {
		padding-left: 8px;
	}

	.htb-chip.matched {
		border-color: var(--green);
		background: #ecfdf5;
		color: #065f46;
		box-shadow: 0 0 0 1px rgba(22, 163, 74, 0.25);
	}

	.htb-badge.new {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1px 5px;
		border-radius: 4px;
		background: #ecfdf5;
		color: #047857;
		border: 1px solid #a7f3d0;
	}

	.htb-rating {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--muted);
	}

	.htb-chip.former {
		padding-left: 8px;
		font-weight: 500;
		color: var(--ink-muted);
		border-style: dashed;
	}

	.htb-chip.sibling {
		background: transparent;
		border-style: dashed;
		color: var(--ink-soft);
	}

	.htb-addr {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--ink-muted);
	}

	.htb-rail-wrap {
		flex-basis: 100%;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
	}

	.htb-rail-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px 10px;
	}

	.htb-rail-head-right {
		display: inline-flex;
		align-items: baseline;
		gap: 10px;
	}

	.htb-all.inline {
		margin-left: 0;
	}

	.space-back-row {
		display: flex;
		align-items: center;
		margin-bottom: -2px;
	}

	.space-back-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border: 1px solid var(--rule);
		border-radius: 999px;
		background: var(--surface);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-soft);
		cursor: pointer;
		transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
	}

	.space-back-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
		background: var(--paper-2, #f5f3ee);
	}

	.rf-biz {
		color: var(--ink);
		gap: 6px;
		align-items: center;
	}

	.restaurant-facts-line {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 7px;
		font-size: 12.5px;
		color: var(--ink-soft);
		margin-top: -2px;
	}

	.rf-item {
		display: inline-flex;
		align-items: baseline;
		gap: 4px;
	}

	.rf-open {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: #047857;
		white-space: nowrap;
	}

	.rf-closed {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-muted);
		white-space: nowrap;
	}

	.rf-link {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		border-bottom: 1px solid var(--rule);
	}

	.rf-link:hover {
		border-bottom-color: var(--ink);
	}

	.rf-link.muted {
		color: var(--ink-muted);
		font-weight: 500;
	}

	.htb-rail-stat {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--ink-muted);
	}

	.htb-rail {
		list-style: none;
		margin: 0;
		padding: 0 2px 2px;
		display: flex;
		align-items: flex-start;
		gap: 0;
		overflow-x: auto;
		scrollbar-width: thin;
	}

	.htb-stop {
		position: relative;
		flex: 1 0 112px;
		min-width: 108px;
		max-width: 185px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		padding-right: 12px;
	}

	.htb-stop.is-historic {
		flex: 0 0 82px;
		min-width: 78px;
	}

	.htb-track {
		position: relative;
		width: 100%;
		height: 14px;
		display: flex;
		align-items: center;
		margin-bottom: 4px;
	}

	.htb-track::before {
		content: '';
		position: absolute;
		left: 0;
		right: -12px;
		top: 50%;
		height: 1.5px;
		background: var(--rule);
		transform: translateY(-50%);
	}

	.htb-stop:first-child .htb-track::before {
		left: 5px;
	}

	.htb-stop:last-child .htb-track::before {
		right: calc(100% - 5px);
	}

	.htb-dot {
		position: relative;
		z-index: 1;
		width: 8px;
		height: 8px;
		border-radius: 999px;
		border: 1.75px solid var(--muted-light);
		background: var(--panel);
		display: block;
	}

	.htb-dot.historic {
		border-radius: 2px;
		border-color: var(--ink-soft);
		background: var(--quiet);
	}

	.htb-dot.current {
		width: 9px;
		height: 9px;
		border-color: var(--green);
		background: var(--green);
		box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.16);
	}

	.htb-stop-btn {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 1px;
		background: none;
		border: none;
		padding: 0;
		text-align: left;
		cursor: pointer;
	}

	.htb-stop-name {
		font-size: 12px;
		font-weight: 600;
		line-height: 1.25;
		color: var(--ink-soft);
		transition: color 0.12s ease;
	}

	.htb-stop.is-current .htb-stop-name {
		font-weight: 700;
		color: var(--ink);
	}

	.htb-stop-btn:hover .htb-stop-name {
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.htb-stop-sub {
		font-family: var(--font-mono);
		font-size: 10px;
		line-height: 1.25;
		color: var(--ink-muted);
	}

	.htb-reloc {
		margin-top: 3px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		line-height: 1.25;
		color: #047857;
		text-decoration: none;
	}

	.htb-reloc:hover {
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.er-reloc {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 1.5px 6px;
		border-radius: 4px;
		border: 1px solid #a7f3d0;
		background: #ecfdf5;
		color: #047857;
		text-decoration: none;
		white-space: nowrap;
	}

	.er-reloc:hover {
		background: #d1fae5;
	}

	.er-door,
	.er-door-btn {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 1.5px 6px;
		border-radius: 4px;
		border: 1px solid var(--rule);
		background: var(--quiet);
		color: var(--ink-soft);
		white-space: nowrap;
	}

	.er-door-btn {
		cursor: pointer;
		transition: border-color 0.12s ease, color 0.12s ease;
	}

	.er-door-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.ev-row.matched {
		background: #f0fdf4;
		border-radius: 6px;
		padding-left: 8px;
		padding-right: 8px;
		box-shadow: inset 3px 0 0 var(--green);
	}

	.er-status.awaiting {
		background: #ecfdf5;
		color: #047857;
		border-color: #a7f3d0;
	}

	.er-status.recent {
		background: #f1f5f9;
		color: #475569;
		border-color: #cbd5e1;
	}

	.htb-chip:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.htb-yr {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-muted);
	}

	.htb-all {
		margin-left: auto;
		background: none;
		border: none;
		padding: 2px 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-muted);
		cursor: pointer;
	}

	.htb-all:hover {
		color: var(--ink);
		text-decoration: underline;
	}

	.kbd-walk-hint {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
		letter-spacing: 0.02em;
	}

	@media (max-width: 860px) {
		.kbd-walk-hint {
			display: none;
		}
	}

	.door-link {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--ink-soft);
		text-decoration: none;
		padding: 3px 8px;
		border: 1px solid var(--rule);
		border-radius: 5px;
		background: var(--panel);
		transition: border-color 0.1s ease, color 0.1s ease;
	}

	.door-link:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.dl-arr {
		color: var(--muted);
	}

	.dl-sep {
		color: var(--line);
		font-size: 11px;
	}

	.dl-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #c8c8c2;
		flex: none;
	}

	.dl-dot.kind-vacant {
		background: var(--red);
	}

	.dl-dot.kind-occupied {
		background: var(--green);
	}

	.dl-dot.kind-mixed {
		background: var(--amber);
	}

	.block-context-inline {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
	}

	.bc-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex: none;
		background: var(--muted);
	}

	.block-context-inline.tone-better .bc-dot {
		background: var(--green);
	}

	.block-context-inline.tone-worse .bc-dot {
		background: var(--red);
	}

	.block-context-inline.tone-mixed .bc-dot {
		background: var(--amber);
	}

	.block-context-inline.tone-slate .bc-dot {
		background: #475f78;
	}

	.ms-plain {
		font-family: var(--font-body) !important;
		font-size: 12px !important;
	}

	.ms-sub {
		display: block;
		font-size: 10px;
		color: var(--muted);
		margin-top: 1px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.ms-sub.ms-flag {
		color: #6b4e16;
		font-weight: 500;
	}

	.ms-sub.ms-air {
		color: #334155;
		font-weight: 500;
	}

	.acris-amt {
		font-family: var(--font-mono);
		font-weight: 600;
		color: var(--ink);
	}

	.acris-party {
		color: var(--ink-soft);
		font-size: 12px;
	}

	.acris-unpriced {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.ms-sub.ms-link {
		padding: 0;
		border: 0;
		background: transparent;
		text-align: left;
		cursor: pointer;
		color: var(--ink-soft);
		text-decoration: underline;
		text-decoration-color: rgba(15, 23, 42, 0.25);
		text-underline-offset: 2px;
	}

	.ms-sub.ms-link:hover {
		color: var(--accent);
		text-decoration-color: var(--accent);
	}

	.acris-link {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--ink-soft);
		text-decoration: none;
		padding: 1px 6px;
		border: 1px solid var(--rule);
		border-radius: 4px;
		background: var(--page);
		transition: border-color 0.12s ease, color 0.12s ease;
	}

	.acris-link:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.rs-tag {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		padding: 2px 7px;
		border-radius: 4px;
		background: var(--page);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
		white-space: nowrap;
	}

	.rs-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		white-space: nowrap;
	}

	.rs-link:hover {
		color: var(--accent);
	}

	.status-pill.tone-listing {
		background: #fffbeb;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.28);
		text-decoration: none;
	}

	a.status-pill.tone-listing:hover {
		background: #fef3c7;
		border-color: #b45309;
	}

	.status-pill.tone-offmarket {
		background: #f4f4f2;
		color: #57534e;
		border: 1px solid var(--rule);
	}

	.xr-full-link {
		display: inline-block;
		margin-top: 4px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}

	.xr-full-link:hover {
		color: var(--accent);
	}

	/* 1. Full-Width Editorial Header */
	.bldg-header {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	/* 2. Full-Width Visual Mosaic Showcase */
	.bldg-showcase {
		width: 100%;
		min-width: 0;
	}

	/* 3. Asymmetric 2-Column Workspace + Sticky Right Dossier Sidebar */
	.bldg-workspace {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 356px;
		gap: 20px;
		align-items: start;
	}

	.bldg-main {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}

	.bldg-sidebar {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
		position: sticky;
		top: 68px;
		align-self: start;
	}

	.sidebar-card {
		padding: 13px 15px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.sb-card-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}

	.sb-bbl {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
		letter-spacing: 0.03em;
	}

	.sb-signals {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding-top: 10px;
		border-top: 1px solid var(--rule);
	}

	.sb-res-copy {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.48;
		color: var(--muted);
	}

	.sb-res-copy strong {
		color: var(--ink);
		font-weight: 600;
	}

	/* Compact Sidebar Occupancy Spark-Bar Widget */
	.sb-occ-badge {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 700;
		padding: 1.5px 7px;
		border-radius: 4px;
		background: var(--quiet);
		color: var(--ink);
	}

	.sb-occ-badge.tone-better {
		background: var(--green-bg);
		color: var(--green);
	}

	.sb-occ-badge.tone-worse {
		background: var(--red-bg);
		color: var(--red);
	}

	.sb-occ-badge.tone-chronic {
		background: #fce8eb;
		color: #8f1422;
	}

	.sb-occ-detail {
		margin: -4px 0 0;
		font-size: 11.5px;
		line-height: 1.4;
		color: var(--muted);
	}

	.sb-occ-strip {
		display: grid;
		grid-template-columns: repeat(var(--occ-cols, 7), minmax(0, 1fr));
		gap: 3px;
	}

	.sb-yr-col {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		padding: 5px 1px 4px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		cursor: pointer;
		min-width: 0;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.sb-yr-col:hover:not(:disabled) {
		border-color: var(--ink);
		background: var(--panel);
	}

	.sb-yr-col:disabled {
		cursor: default;
		opacity: 0.72;
	}

	.sb-yr-col.drawer-open {
		border-color: var(--ink);
		background: var(--panel);
		box-shadow: 0 0 0 1px var(--ink);
	}

	.sb-yr-col.live-pill {
		border-color: rgba(14, 124, 79, 0.28);
		background: #f5fbf8;
	}

	.sb-yr-bar {
		width: 14px;
		height: 24px;
		border-radius: 3px;
		background: #e7e5e0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
	}

	.sb-seg {
		display: block;
		width: 100%;
	}

	.sb-seg.occ {
		background: #1b8057;
	}

	.sb-seg.vac {
		background: #d9381e;
	}

	.sb-seg.live {
		background: #0d9488;
	}

	.sb-seg.live.live-closed {
		background: #c4281c;
	}

	.sb-seg.live.live-mixed {
		background: #c27803;
	}

	.sb-seg.live.live-redev {
		background: #64748b;
	}

	.sb-seg.empty {
		background: transparent;
	}

	.sb-yr-lbl {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		color: var(--ink);
		line-height: 1;
	}

	.sb-yr-val {
		font-family: var(--font-mono);
		font-size: 8.5px;
		font-weight: 600;
		letter-spacing: -0.02em;
		white-space: nowrap;
		color: var(--muted);
		line-height: 1;
	}

	.sb-yr-col.state-open .sb-yr-val {
		color: var(--green);
	}

	.sb-yr-col.state-vacant .sb-yr-val {
		color: var(--red);
	}

	.sb-yr-dots {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		height: 5px;
	}

	.sb-occ-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.sb-occ-hint {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted-light);
	}

	.sb-lease-check {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		padding: 8px 10px;
		margin-top: 2px;
		border-radius: 6px;
		border: 1px dashed var(--line);
		background: var(--page);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;
	}

	.sb-lease-check:hover {
		border-color: var(--ink);
		border-style: solid;
		background: var(--panel);
		color: var(--ink);
	}

	.unit-drawer.in-sidebar {
		padding: 9px 10px;
		gap: 7px;
	}

	.unit-drawer.in-sidebar .ud-row {
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
		padding: 6px 8px;
	}

	.ud-jump.sidebar-jump {
		align-self: flex-start;
		padding: 2px 0 0;
	}

	/* Sidebar Official NYC Records */
	.sb-rec-links {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.sb-rec-links a {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: var(--ink-soft);
		text-decoration: none;
		padding: 4px 8px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--page);
		transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
	}

	.sb-rec-links a:hover {
		border-color: var(--ink);
		color: var(--ink);
		background: var(--panel);
	}

	.back-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		text-decoration: none;
		color: var(--muted);
		align-self: flex-start;
	}

	.back-link:hover {
		color: var(--accent);
	}

	.title-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}

	.title-row h1 {
		font-size: clamp(22px, 2.5vw, 29px);
		line-height: 1.15;
		letter-spacing: -0.025em;
	}

	.storefront-switcher {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 6px 9px;
		border-radius: 9px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		margin-top: 0;
	}

	.ss-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}

	.ss-title {
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.ss-title strong {
		color: var(--ink);
		font-weight: 600;
	}

	.ss-hint {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
	}

	.ss-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.ss-tab {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 1px;
		padding: 4px 10px;
		border-radius: 7px;
		border: 1px solid rgba(17, 17, 17, 0.1);
		background: rgba(255, 255, 255, 0.65);
		color: var(--ink-soft);
		cursor: pointer;
		text-align: left;
		transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
	}

	.ss-tab:hover {
		background: #ffffff;
		border-color: rgba(17, 17, 17, 0.35);
		color: var(--ink);
	}

	.ss-tab.active {
		background: #ffffff;
		border-color: var(--ink);
		color: var(--ink);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
	}

	.ss-tab.is-overview {
		background: transparent;
		border-style: dashed;
	}

	.ss-tab.is-overview.active {
		background: #ffffff;
		border-style: solid;
	}

	.ss-tab-main {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
		line-height: 1.2;
	}

	.ss-tab-main strong {
		font-weight: 600;
	}

	.ss-tab-sub {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.ss-active-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #0e7c4f;
		flex-shrink: 0;
	}

	.fb-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #c4281c;
		flex-shrink: 0;
	}

	.status-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 3px 9px;
		border-radius: 5px;
		background: var(--quiet);
		color: var(--ink-soft);
	}

	.status-pill.tone-vacant {
		background: var(--red-bg);
		color: var(--red);
	}

	.status-pill.tone-chronic {
		background: #6b0f1a;
		color: #ffffff;
	}

	.status-pill.tone-mixed {
		background: var(--amber-bg);
		color: var(--amber);
	}

	.status-pill.tone-open {
		background: var(--green-bg);
		color: var(--green);
	}

	.status-pill.tone-reopened {
		background: var(--green-bg);
		color: var(--green);
		border: 1px solid rgba(22, 121, 75, 0.3);
	}

	.status-pill.tone-redev {
		background: #eef3f8;
		color: #354f69;
		border: 1px solid #bfd0e0;
	}

	.status-pill.tone-baseline {
		background: var(--quiet);
		color: var(--muted);
		font-weight: 500;
		text-decoration: line-through;
		text-decoration-color: rgba(107, 107, 102, 0.45);
	}

	.status-pill.tone-context {
		background: var(--quiet);
		color: var(--ink-soft);
		font-weight: 500;
	}

	.honor-badge {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 4px 10px;
		border-radius: 6px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.02em;
		text-decoration: none;
		line-height: 1.15;
		transition: transform 110ms ease, filter 110ms ease, box-shadow 110ms ease;
	}

	.honor-badge:hover {
		transform: translateY(-0.5px);
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12);
	}

	.honor-badge.tone-michelin {
		background: #bd2333;
		color: #ffffff;
		border: 1px solid #9f1b29;
	}

	.honor-badge.tone-michelin .hb-stars {
		color: #fde047;
	}

	.honor-badge.tone-bib {
		background: #fff1f2;
		color: #bd2333;
		border: 1px solid rgba(189, 35, 51, 0.45);
	}

	.honor-badge.tone-beard {
		background: #291811;
		color: #fde68a;
		border: 1px solid #45271a;
	}

	.honor-badge .hb-arr {
		font-size: 10px;
		opacity: 0.8;
	}

	.rf-addr {
		font-weight: 600;
		color: var(--ink);
	}

	.rf-unit-note {
		font-weight: 400;
		color: var(--muted);
	}

	.rf-sep {
		color: var(--line);
	}

	.rf-outdoor {
		color: #0e7c4f;
		font-weight: 500;
	}

	.rf-book {
		font-weight: 600;
		color: var(--ink);
	}

	.press-guides-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		line-height: 1.45;
		color: var(--muted);
		margin-top: 2px;
		animation: pressFadeIn 0.18s ease-out;
	}

	.press-guides-line.in-card {
		margin-top: 5px;
	}

	@keyframes pressFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.pg-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--muted);
		margin-right: 2px;
	}

	.pg-link {
		display: inline-flex;
		align-items: baseline;
		gap: 2px;
		white-space: nowrap;
		color: var(--ink-2, var(--ink));
		font-weight: 500;
		text-decoration: none;
		border-bottom: 1px solid transparent;
		transition: border-color 0.12s ease, color 0.12s ease;
	}

	.pg-link.is-nyt {
		color: var(--ink);
		font-weight: 600;
	}

	.pg-link:hover {
		color: var(--ink);
		border-bottom-color: var(--ink);
	}

	.pg-arr {
		font-size: 10px;
		opacity: 0.65;
	}

	.press-guides-line .rf-sep {
		color: var(--muted);
		opacity: 0.45;
	}

	.sub-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
	}

	.sub-meta strong {
		color: var(--ink);
		font-weight: 500;
	}

	.sub-meta .sep {
		color: var(--line);
	}

	.xray-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2px 7px;
		border-radius: 99px;
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.xray-pill:hover,
	.xray-pill.open {
		border-color: var(--ink);
		background: var(--quiet);
	}

	.xray-pill.has-vac {
		background: var(--red-bg);
		border-color: #f4c6be;
		color: var(--red);
	}

	.xray-pill.has-vac:hover {
		border-color: var(--red);
	}

	.xr-caret {
		font-size: 9px;
		opacity: 0.75;
	}

	.xray-drawer {
		padding: 11px 13px;
		background: var(--panel);
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		display: flex;
		flex-direction: column;
		gap: 9px;
	}

	.owner-llc-sub {
		color: var(--muted);
		font-weight: 400;
		margin-left: 2px;
	}

	.owner-strip-wrap {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.owner-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px 14px;
		flex-wrap: wrap;
		padding: 9px 13px;
		background: var(--panel);
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
	}

	.os-main {
		display: flex;
		align-items: baseline;
		gap: 7px;
		flex-wrap: wrap;
		min-width: 0;
		flex: 1 1 280px;
	}

	.os-kicker {
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--muted);
	}

	.os-name {
		font-size: 13px;
		font-weight: 700;
		color: var(--ink);
		text-decoration: none;
	}

	a.os-name:hover {
		color: var(--accent);
		text-decoration: underline;
	}

	.os-facts {
		font-size: 12px;
		color: var(--muted);
		line-height: 1.35;
	}

	.os-facts b {
		color: var(--ink);
		font-weight: 600;
	}

	.os-vac {
		font-style: normal;
		color: var(--red);
		font-weight: 600;
	}

	.os-actions {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		flex-shrink: 0;
	}

	.os-full {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		white-space: nowrap;
		border-bottom: 1px solid var(--rule);
	}

	.os-full:hover {
		border-bottom-color: var(--ink);
	}

	.xr-badge.res {
		background: var(--quiet);
		color: var(--muted);
	}

	.xr-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}

	.xr-entity {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.xr-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.xr-entity strong {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}

	.xr-addr {
		font-size: 11px;
		color: var(--muted);
	}

	.xr-stat {
		text-align: right;
		font-family: var(--font-mono);
		flex: none;
	}

	.xr-stat b {
		display: block;
		font-size: 15px;
		font-weight: 700;
		line-height: 1.1;
		color: var(--ink);
	}

	.xr-stat b.hot {
		color: var(--red);
	}

	.xr-stat span {
		font-size: 10px;
		color: var(--muted);
	}

	.xr-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 185px;
		overflow-y: auto;
	}

	.xr-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 8px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		font-size: 12px;
		transition: border-color 0.1s ease, background 0.1s ease;
	}

	a.xr-row:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.xr-row.current {
		opacity: 0.78;
	}

	.xr-b-info {
		display: flex;
		align-items: baseline;
		gap: 6px;
		min-width: 0;
	}

	.xr-b-info strong {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.xr-b-info span {
		font-size: 11px;
		color: var(--muted);
		flex: none;
	}

	.xr-b-stat {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex: none;
		font-family: var(--font-mono);
	}

	.xr-badge {
		font-size: 10.5px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--green-bg);
		color: var(--green);
	}

	.xr-badge.vac {
		background: var(--red-bg);
		color: var(--red);
	}

	.xr-yr {
		font-size: 10px;
		font-weight: 600;
		color: var(--plum);
	}

	.xr-go {
		font-size: 11px;
		color: var(--muted-light);
	}

	.xr-empty {
		margin: 0;
		font-size: 11.5px;
		color: var(--muted);
	}

	.mono {
		font-family: var(--font-mono);
		font-size: 11px;
	}

	.story-box {
		padding: 11px 14px;
		background: var(--panel);
		border: 1px solid var(--rule);
		border-left: 3px solid var(--ink);
		border-radius: var(--radius-sm);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.story-box p {
		margin: 0;
		font-size: 13px;
		line-height: 1.48;
		color: var(--ink-soft);
	}

	.story-box p:first-child {
		color: var(--ink);
		font-weight: 500;
	}

	.story-box.ai-upgraded {
		border-left-color: var(--ink);
	}

	.story-box.status-vacant {
		border-left-color: #e62217;
	}

	.story-box.status-open,
	.story-box.status-reopened {
		border-left-color: var(--green);
	}

	.story-box.status-open .fn-kicker,
	.story-box.status-reopened .fn-kicker {
		color: var(--green);
	}

	.story-box.status-vacant .fn-kicker {
		color: #c81e14;
	}

	.status-pill.tone-shed {
		background: #f5f5f4;
		color: #44403c;
		border: 1px solid #d6d3d1;
	}

	.story-box.status-redev {
		border-left-color: #475f78;
	}

	.story-box.status-redev .fn-kicker {
		color: #354f69;
	}

	.story-box.ai-loading {
		border-left-color: var(--line);
		min-height: 92px;
	}

	.fn-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 1px;
	}

	.fn-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--ink-soft);
	}

	.fn-kicker.thinking {
		color: var(--muted);
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.fn-shimmer {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 4px 0 2px;
	}

	.sh-line {
		display: block;
		height: 11px;
		border-radius: 4px;
		background: linear-gradient(90deg, #efefe9 25%, #e4e4dc 50%, #efefe9 75%);
		background-size: 200% 100%;
		animation: aiShimmer 1.35s infinite ease-in-out;
	}

	.sh-line.w1 { width: 96%; }
	.sh-line.w2 { width: 88%; }
	.sh-line.w3 { width: 62%; }

	@keyframes aiShimmer {
		0% { background-position: 200% 0; }
		100% { background-position: -200% 0; }
	}

	.fn-verdict {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--quiet);
		color: var(--ink);
	}

	.fn-verdict.verifying {
		color: #0e7c4f;
		background: #f0faf5;
		border: 1px solid rgba(14, 124, 79, 0.25);
	}

	.stream-caret {
		display: inline-block;
		width: 6px;
		height: 12px;
		margin-left: 3px;
		vertical-align: -1px;
		background: var(--ink-muted);
		border-radius: 1px;
		animation: caretBlink 0.9s steps(2, start) infinite;
	}

	@keyframes caretBlink {
		to {
			opacity: 0;
		}
	}

	.story-box p.fn-summary {
		color: var(--ink);
		font-weight: 400;
		font-size: 13.2px;
		line-height: 1.52;
	}

	.wb-spark {
		color: #e62217;
	}

	.wb-spark.pulse {
		animation: pulseSpark 0.9s infinite ease-in-out;
	}

	@keyframes pulseSpark {
		0%, 100% { opacity: 0.3; }
		50% { opacity: 1; }
	}

	.cite-disclosure {
		margin-top: 4px;
	}

	.cite-summary {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
		cursor: pointer;
		list-style: none;
		user-select: none;
		transition: color 0.12s ease;
	}

	.cite-summary::-webkit-details-marker {
		display: none;
	}

	.cite-summary:hover {
		color: var(--ink);
	}

	.web-cites {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 6px;
	}

	.cite-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
		text-decoration: none;
		padding: 2px 7px;
		border-radius: 99px;
		background: var(--page);
		border: 1px solid var(--rule);
		max-width: 220px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition: border-color 0.12s ease, color 0.12s ease;
	}

	.cite-pill:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.filing-line {
		border-bottom: 1px solid var(--rule);
		padding-bottom: 8px;
		margin-bottom: 2px;
		font-size: 12px;
		color: var(--ink-soft);
	}

	.fl-summary {
		display: flex;
		align-items: baseline;
		gap: 7px;
		list-style: none;
		cursor: pointer;
		line-height: 1.4;
	}

	.fl-summary::-webkit-details-marker {
		display: none;
	}

	.fl-dot {
		flex: none;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #b4690e;
		transform: translateY(-1px);
	}

	.fl-dot.closing {
		background: #c4281c;
	}

	.fl-dot.historical {
		background: var(--muted-light);
	}

	.fl-src {
		flex: none;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #8a4f06;
		letter-spacing: 0.02em;
	}

	.fl-src.closing {
		color: #b42318;
	}

	.fl-src.historical {
		color: var(--muted);
	}

	.fl-text {
		flex: 1;
		min-width: 0;
		color: var(--muted);
	}

	.fl-text strong {
		color: var(--ink);
		font-weight: 600;
	}

	.fl-toggle {
		flex: none;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 2px;
	}

	.fl-summary:hover .fl-toggle {
		color: var(--ink);
	}

	.fl-raw {
		margin: 7px 0 2px 13px;
		padding: 6px 0 0 10px;
		border-left: 1px solid var(--line);
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.fl-raw li {
		display: flex;
		align-items: baseline;
		gap: 6px;
		line-height: 1.4;
		font-size: 11px;
		color: var(--muted);
	}

	.fl-raw code {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--ink-soft);
		background: var(--quiet);
		padding: 1px 5px;
		border-radius: 3px;
	}

	.dropped-inline {
		font-size: 11.5px;
		color: var(--muted);
	}

	.di-summary {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		cursor: pointer;
		list-style: none;
		font-family: var(--font-mono);
		font-size: 11px;
		color: #92400e;
		transition: color 0.12s ease;
	}

	.di-summary:hover {
		color: #78350f;
	}

	.di-summary::-webkit-details-marker {
		display: none;
	}

	.di-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #d97706;
		flex: none;
	}

	.di-caret {
		opacity: 0.7;
	}

	.di-body {
		margin-top: 8px;
		padding: 9px 11px;
		border-radius: 6px;
		background: var(--amber-bg);
		border: 1px solid #f0cfa0;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.di-why {
		margin: 0;
		font-size: 12px;
		line-height: 1.45;
		color: #5c3704;
	}

	.da-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.da-chip {
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 1.5px 6px;
		border-radius: 4px;
		background: rgba(255, 255, 255, 0.72);
		border: 1px solid #e6c186;
		color: #5c3704;
	}

	.da-explainer {
		margin: 0;
		font-size: 11px;
		line-height: 1.42;
		color: #7c5218;
	}

	.mini-specs {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 11px 14px;
		padding: 0;
	}

	.ms-cell {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.ms-k {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted-light);
	}

	.ms-cell b {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 600;
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tl-legend {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.tl-legend span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}

	.sw {
		width: 8px;
		height: 8px;
		border-radius: 2px;
		display: inline-block;
	}

	.sw.open {
		background: var(--green);
	}

	.sw.vacant {
		background: var(--red);
	}

	/* Inline Unit Breakdown Drawer (opens on demand when clicking any year pill) */
	.unit-drawer {
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
		background: var(--panel);
		padding: 10px 12px 11px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.ud-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.ud-title-group {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.ud-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.ud-filters {
		display: inline-flex;
		padding: 2px;
		border-radius: 5px;
		background: var(--page);
		border: 1px solid var(--rule);
		gap: 2px;
	}

	.ud-fbtn {
		border: 0;
		background: transparent;
		padding: 2px 7px;
		border-radius: 3px;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
	}

	.ud-fbtn:hover {
		color: var(--ink);
	}

	.ud-fbtn.active {
		background: var(--ink);
		color: #ffffff;
	}

	.ud-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.ud-jump {
		border: 0;
		background: transparent;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
		padding: 2px 4px;
	}

	.ud-jump:hover {
		color: var(--accent);
	}

	.ud-close {
		border: 0;
		background: transparent;
		font-size: 15px;
		line-height: 1;
		color: var(--muted);
		cursor: pointer;
		padding: 0 4px;
	}

	.ud-close:hover {
		color: var(--ink);
	}

	.ud-list {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.ud-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 6px 9px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--page);
		font-size: 12px;
	}

	.ud-row.vac {
		background: #fdf6f5;
		border-color: #f0d4cf;
	}

	.ud-row.highlighted {
		border-color: var(--ink);
		box-shadow: inset 3px 0 0 var(--ink);
	}

	.ud-row.vac.highlighted {
		border-color: var(--red);
		box-shadow: inset 3px 0 0 var(--red);
	}

	.ud-main {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}

	.ud-dot {
		width: 6px;
		height: 6px;
		border-radius: 99px;
		background: var(--green);
		flex: none;
	}

	.ud-dot.vac {
		background: var(--red);
	}

	.ud-addr {
		font-weight: 600;
		color: var(--ink);
	}

	.ud-pill {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1px 5px;
		border-radius: 3px;
		background: var(--green-bg);
		color: var(--green);
	}

	.ud-pill.vac {
		background: var(--red-bg);
		color: var(--red);
	}

	.ud-flag {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		padding: 1px 5px;
		border-radius: 3px;
		background: var(--amber-bg);
		color: var(--amber);
	}

	.ud-meta {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px 10px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-soft);
	}

	.ud-track {
		font-weight: 600;
		color: var(--green);
	}

	.ud-track.vac {
		color: var(--red);
	}

	.ud-muted {
		color: var(--muted);
	}

	/* 3. Compact 4-Tab Building Intelligence Panel */
	.tab-stack {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.tab-group {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.tg-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.tg-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.tg-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-soft);
		text-decoration: none;
	}

	.tg-link:hover {
		color: var(--accent);
		text-decoration: underline;
	}

	.money-owner-card {
		padding: 10px 12px;
		border-radius: 7px;
		background: var(--page);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.money-owner-card strong {
		display: block;
		font-size: 13.5px;
		color: var(--ink);
	}

	.moc-sub {
		display: block;
		font-size: 12px;
		color: var(--muted);
		line-height: 1.45;
	}

	.health-glance {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.hg-chip {
		padding: 7px 11px;
		border-radius: 7px;
		border: 1px solid var(--rule);
		background: var(--page);
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.hg-chip strong {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
	}

	.hg-chip span {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}

	.hg-chip.warn {
		background: #fffbeb;
		border-color: rgba(217, 119, 6, 0.34);
	}

	.hg-chip.warn span {
		color: #92400e;
	}

	.hg-chip.danger {
		background: var(--red-bg);
		border-color: rgba(196, 40, 28, 0.32);
	}

	.hg-chip.danger span {
		color: var(--red);
	}

	.evidence-card {
		overflow: hidden;
	}

	.ev-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		padding: 6px 10px 0;
		border-bottom: 1px solid var(--rule);
		background: var(--page);
	}

	.ev-tab {
		border: 0;
		background: transparent;
		padding: 8px 12px 9px;
		font-family: var(--font-body);
		font-size: 12.5px;
		font-weight: 500;
		color: var(--muted);
		cursor: pointer;
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		transition: color 0.12s ease;
	}

	.ev-tab:hover {
		color: var(--ink);
	}

	.ev-tab.active {
		color: var(--ink);
		font-weight: 600;
		border-bottom-color: var(--ink);
	}

	.ev-tab em {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted-light);
	}

	.ev-tab.active em {
		color: var(--accent);
	}

	.ev-body {
		padding: 12px 16px 14px;
	}

	.empty-msg {
		font-size: 12.5px;
		color: var(--muted);
		padding: 6px 0;
	}

	.dof-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.dof-row {
		display: grid;
		grid-template-columns: 90px 1fr;
		gap: 10px;
		align-items: start;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--rule);
	}

	.dof-row:last-child {
		padding-bottom: 0;
		border-bottom: 0;
	}

	.dr-yr {
		display: flex;
		flex-direction: column;
		font-family: var(--font-mono);
	}

	.dr-yr strong {
		font-size: 13px;
	}

	.dr-yr span {
		font-size: 10px;
		color: var(--muted);
	}

	.dr-yr span.vac {
		color: var(--red);
		font-weight: 600;
	}

	.dr-units {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.dr-unit {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 5px 9px;
		border-radius: 4px;
		background: var(--page);
		font-size: 12px;
	}

	.dr-unit.vac {
		background: #fff7f5;
	}

	.du-addr {
		font-weight: 500;
		color: var(--ink);
	}

	.du-act {
		flex: 1;
		color: var(--muted);
		font-size: 11.5px;
	}

	.du-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1.5px 7px;
		border-radius: 4px;
		background: var(--green-bg);
		color: var(--green);
	}

	.du-pill.vac {
		background: var(--red-bg);
		color: var(--red);
	}

	.dof-note {
		margin-top: 10px;
		font-size: 11px;
		color: var(--muted);
		line-height: 1.45;
	}

	.ev-list {
		list-style: none;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
	}

	.ev-row {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		padding: 7px 0;
		border-bottom: 1px solid var(--rule);
		font-size: 12px;
	}

	.ev-row:last-child {
		border-bottom: 0;
	}

	.er-main {
		display: flex;
		align-items: baseline;
		gap: 8px;
		min-width: 0;
		flex-wrap: wrap;
	}

	.er-date {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
		flex: none;
	}

	.er-agency {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--ink);
		flex: none;
	}

	.er-cat {
		font-size: 11.5px;
		color: var(--muted);
	}

	.biz-link {
		display: inline-flex;
		align-items: baseline;
		gap: 4px;
		color: var(--ink);
		text-decoration: none;
	}

	.biz-link:hover {
		color: var(--accent);
	}

	.biz-link:hover strong {
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.biz-ext {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
		transition: color 0.1s ease;
	}

	.biz-link:hover .biz-ext {
		color: var(--accent);
	}

	.er-desc {
		color: var(--ink-soft);
	}

	.er-meta {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: none;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.er-badge {
		padding: 1px 5px;
		border-radius: 3px;
		background: var(--quiet);
		color: var(--ink-soft);
		font-weight: 600;
	}

	.er-amt {
		color: var(--red);
		font-weight: 600;
	}

	.er-status {
		text-transform: uppercase;
		font-size: 9.5px;
		font-weight: 600;
		padding: 1.5px 6px;
		border-radius: 3px;
		background: var(--quiet);
	}

	.er-status.active {
		background: var(--green-bg);
		color: var(--green);
	}

	.er-status.former {
		background: var(--red-bg);
		color: var(--red);
	}

	.more-btn {
		margin-top: 8px;
		border: 1px solid var(--rule);
		background: var(--page);
		padding: 5px 11px;
		border-radius: 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-soft);
		cursor: pointer;
	}

	.more-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	/* Upgraded 2019–2026 Occupancy Chart: Live 2026 Column, Event Ticks & Named Tenant Eras */
	.sw.live {
		background: var(--green);
		box-shadow: 0 0 0 2px var(--green-bg);
	}

	.live-col {
		background: linear-gradient(180deg, rgba(22, 121, 75, 0.06), transparent);
	}

	.live-chip-sm {
		display: inline-block;
		padding: 1px 5px;
		border-radius: 4px;
		font-weight: 700;
		font-size: 10px;
		background: var(--green-bg);
		color: var(--green);
	}

	.state-live-demo .live-chip-sm {
		background: var(--amber-bg);
		color: var(--amber);
	}

	.state-live-closed .live-chip-sm {
		background: var(--red-bg);
		color: var(--red);
	}

	.live-bar {
		width: 100%;
		max-width: 34px;
		height: 46px;
		border-radius: 5px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1.5px dashed var(--green);
		background: var(--green-bg);
	}

	.live-bar.live-demo {
		border-color: var(--amber);
		background: var(--amber-bg);
	}

	.live-bar.live-closed {
		border-color: var(--red);
		background: var(--red-bg);
	}

	.live-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--green);
		animation: load-pulse 1.6s ease-in-out infinite;
	}

	.live-bar.live-demo .live-dot {
		background: var(--amber);
	}

	.live-bar.live-closed .live-dot {
		background: var(--red);
	}

	.occ-ticks {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		margin-top: 3px;
	}

	.tick-dot {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--muted-light);
	}
	.tick-dot.tone-positive { background: var(--green); }
	.tick-dot.tone-warning { background: var(--amber); }
	.tick-dot.tone-negative { background: var(--red); }
	.tick-dot.tone-accent { background: var(--accent); }

	.era-section {
		margin-top: 12px;
		padding-top: 12px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.era-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.era-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		letter-spacing: 0.08em;
		color: var(--muted);
	}

	.era-legend {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted-light);
		letter-spacing: 0.03em;
	}

	.era-flow {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}

	.era-arrow {
		font-family: var(--font-mono);
		font-size: 12px;
		color: var(--muted-light);
		padding: 0 2px;
		user-select: none;
	}

	.era-chip {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 1.25;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
		max-width: 100%;
	}

	.era-chip.status-live,
	.era-chip.status-active {
		background: var(--green-bg);
		border-color: rgba(22, 121, 75, 0.28);
		color: var(--green);
	}

	.era-chip.has-link {
		padding: 0;
		gap: 0;
		overflow: hidden;
	}

	.era-main-link {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 5px 9px 5px 10px;
		color: inherit;
		text-decoration: none;
		transition: background 0.14s ease;
	}

	.era-main-link:hover {
		background: rgba(22, 121, 75, 0.08);
	}

	.era-ext-arrow {
		font-size: 10px;
		opacity: 0.6;
		margin-left: -2px;
	}

	.era-maps-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 5px 8px;
		color: inherit;
		text-decoration: none;
		border-left: 1px solid rgba(22, 121, 75, 0.22);
		opacity: 0.8;
		transition: background 0.14s ease, opacity 0.14s ease;
	}

	.era-maps-pill:hover {
		opacity: 1;
		background: rgba(22, 121, 75, 0.12);
	}

	.era-chip.status-former,
	.era-chip.status-recent {
		background: var(--quiet);
		border-color: var(--rule);
		color: var(--ink-soft);
	}

	.era-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex-shrink: 0;
		background: var(--muted-light);
	}

	.era-chip.status-live .era-dot,
	.era-chip.status-active .era-dot {
		background: var(--green);
	}

	.era-name {
		font-weight: 600;
		letter-spacing: -0.005em;
	}

	.era-span {
		font-family: var(--font-mono);
		font-size: 10.5px;
		opacity: 0.72;
		padding-left: 6px;
		border-left: 1px solid currentColor;
		border-left-color: color-mix(in srgb, currentColor 22%, transparent);
		flex-shrink: 0;
	}

	.yi-events {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-wrap: wrap;
		margin-left: auto;
	}

	.yi-ev-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 999px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}
	.yi-ev-pill.tone-positive { background: var(--green-bg); color: var(--green); border-color: rgba(22, 121, 75, 0.25); }
	.yi-ev-pill.tone-warning { background: var(--amber-bg); color: var(--amber); border-color: rgba(154, 103, 0, 0.25); }
	.yi-ev-pill.tone-negative { background: var(--red-bg); color: var(--red); border-color: rgba(217, 56, 30, 0.25); }
	.yi-ev-pill.tone-accent { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-border); }

	/* Unified Building Timeline Tab */
	.tl-mode-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		margin-bottom: 12px;
	}

	.tl-mode-seg {
		display: inline-flex;
		gap: 3px;
		padding: 3px;
		border-radius: 7px;
		background: var(--quiet);
		border: 1px solid var(--rule);
	}

	.tl-mbtn {
		border: none;
		background: transparent;
		padding: 4px 10px;
		border-radius: 5px;
		font-size: 11.5px;
		font-weight: 550;
		color: var(--ink-soft);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.tl-mbtn em {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 10px;
		opacity: 0.7;
	}

	.tl-mbtn.active {
		background: var(--panel);
		color: var(--ink);
		box-shadow: var(--shadow-sm);
	}

	.tl-ai-tag {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
		letter-spacing: 0.02em;
	}

	.story-beats {
		list-style: none;
		margin: 0;
		padding: 2px 0 2px 14px;
		border-left: 1.5px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.sb-row {
		position: relative;
		padding-left: 10px;
		display: flex;
		align-items: baseline;
		gap: 10px;
		font-size: 13px;
		line-height: 1.45;
	}

	.sb-dot {
		position: absolute;
		left: -20px;
		top: 6px;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--muted-light);
		border: 2px solid var(--panel);
		box-shadow: 0 0 0 1px var(--rule);
	}

	.sb-row.tone-positive .sb-dot { background: var(--green); }
	.sb-row.tone-negative .sb-dot { background: var(--red); }
	.sb-row.tone-warning .sb-dot { background: var(--amber); }
	.sb-row.tone-accent .sb-dot { background: var(--accent); }

	.sb-year {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--muted);
		min-width: 72px;
		flex-shrink: 0;
	}

	.sb-text {
		color: var(--ink);
		font-weight: 500;
	}

	.tl-filters {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		margin-bottom: 12px;
	}

	.tl-fchip {
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 3.5px 9px;
		border-radius: 999px;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.tl-fchip em {
		font-style: normal;
		opacity: 0.7;
	}

	.tl-fchip.active {
		background: var(--ink);
		border-color: var(--ink);
		color: var(--panel);
	}

	.uni-timeline {
		list-style: none;
		margin: 0;
		padding: 2px 0 2px 14px;
		border-left: 1.5px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 11px;
	}

	.ut-item {
		position: relative;
		padding-left: 10px;
	}

	.ut-dot {
		position: absolute;
		left: -20px;
		top: 5px;
		width: 9px;
		height: 9px;
		border-radius: 50%;
		background: var(--muted-light);
		border: 2px solid var(--panel);
		box-shadow: 0 0 0 1px var(--rule);
	}

	.ut-item.tone-positive .ut-dot { background: var(--green); }
	.ut-item.tone-negative .ut-dot { background: var(--red); }
	.ut-item.tone-warning .ut-dot { background: var(--amber); }
	.ut-item.tone-accent .ut-dot { background: var(--accent); }

	.ut-top {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
		font-size: 12.5px;
		line-height: 1.4;
	}

	.ut-date {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
		min-width: 64px;
	}

	.ut-badge {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1.5px 6px;
		border-radius: 3px;
		background: var(--quiet);
		color: var(--ink-soft);
	}

	.ut-badge.kind-live { background: var(--green-bg); color: var(--green); }
	.ut-badge.kind-sale { background: var(--accent-soft); color: var(--accent); }
	.ut-badge.kind-permit { background: var(--amber-bg); color: var(--amber); }

	.ut-title {
		font-weight: 600;
		color: var(--ink);
	}

	.ut-link {
		margin-left: auto;
	}

	.ut-detail {
		margin: 2px 0 0;
		font-size: 11.5px;
		color: var(--muted);
		line-height: 1.45;
	}

	.raw-dof-details {
		margin-top: 14px;
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
	}

	.raw-dof-summary {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
		cursor: pointer;
		user-select: none;
		padding: 2px 0;
	}

	.raw-dof-summary:hover {
		color: var(--ink);
	}

	.raw-dof-details[open] .raw-dof-summary {
		margin-bottom: 10px;
		color: var(--ink);
	}

	/* Skeleton Loading */
	.loading-pill {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-family: var(--font-mono);
		font-size: 11.5px;
		color: var(--ink-soft);
		padding: 4px 10px;
		border-radius: 999px;
		background: var(--panel);
		border: 1px solid var(--rule);
	}

	.loading-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--accent);
		animation: load-pulse 0.9s ease-in-out infinite;
	}

	@keyframes load-pulse {
		0%,
		100% {
			opacity: 0.3;
			transform: scale(0.8);
		}
		50% {
			opacity: 1;
			transform: scale(1.1);
		}
	}

	.loading-hero {
		display: grid;
		grid-template-columns: 1fr 480px;
		gap: 20px;
	}

	.skel {
		background: linear-gradient(90deg, #f2f2ee 25%, #fafaf8 50%, #f2f2ee 75%);
		background-size: 200% 100%;
		animation: pulse 1.2s ease infinite;
	}

	.skel.hero-l,
	.skel.hero-r {
		height: 316px;
	}

	.skel.strip {
		height: 110px;
	}

	/* 0ms Instant Hero */
	.instant-hero {
		padding: 18px 20px;
		border-radius: var(--radius-lg);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.ih-head {
		display: flex;
		align-items: baseline;
		gap: 10px;
		flex-wrap: wrap;
	}

	.ih-head h1 {
		margin: 0;
		font-size: 24px;
		letter-spacing: -0.025em;
	}

	.ih-meta {
		font-size: 12.5px;
		color: var(--muted);
	}

	@keyframes pulse {
		0% {
			background-position: 200% 0;
		}
		100% {
			background-position: -200% 0;
		}
	}

	.alert-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 16px;
		color: var(--red);
	}

	.alert-retry-btn {
		padding: 6px 12px;
		border-radius: 6px;
		border: 1px solid currentColor;
		background: transparent;
		color: inherit;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}

	.alert-retry-btn:hover {
		background: rgba(220, 38, 38, 0.08);
	}

	@media (max-width: 1020px) {
		.bldg-workspace {
			grid-template-columns: 1fr;
			gap: 14px;
		}
		.bldg-sidebar {
			position: static;
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 12px;
		}
		.sidebar-records {
			grid-column: 1 / -1;
		}
		.ev-row {
			flex-direction: column;
			gap: 3px;
		}
	}

	@media (max-width: 720px) {
		.bldg-sidebar {
			grid-template-columns: 1fr;
		}
	}

	.owner-link {
		color: inherit;
		text-decoration: none;
		border-bottom: 1px dotted var(--line);
		transition: color 0.12s ease, border-color 0.12s ease;
	}

	.owner-link:hover {
		color: var(--accent);
		border-bottom-color: var(--accent);
	}

	.owner-principal {
		margin-left: 4px;
		color: var(--muted);
		font-weight: 500;
		cursor: help;
		border-bottom: 1px dotted transparent;
		transition: border-color 0.12s ease;
	}

	.owner-principal:hover {
		border-bottom-color: var(--line);
	}

	.ns-pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		line-height: 1.45;
		text-decoration: none;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
	}

	.ns-pill.clickable,
	a.ns-pill {
		cursor: pointer;
		transition: filter 0.12s ease, border-color 0.12s ease;
	}

	.ns-pill.clickable:hover,
	a.ns-pill:hover {
		filter: brightness(0.96);
	}

	.ns-pill.tone-danger {
		background: var(--red-bg);
		border-color: rgba(196, 40, 28, 0.32);
		color: var(--red);
	}

	.ns-pill.tone-warn {
		background: #fffbeb;
		border-color: rgba(217, 119, 6, 0.34);
		color: #92400e;
	}

	.ns-pill.tone-accent {
		background: #eef6ff;
		border-color: rgba(37, 99, 235, 0.28);
		color: #1d4ed8;
	}

	.ns-pill.tone-info {
		background: var(--quiet);
		border-color: var(--line);
		color: var(--ink-soft);
	}

	.diag-inline {
		margin-top: 10px;
		padding-top: 10px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.diag-inline-line {
		margin: 0;
		font-size: 12.75px;
		line-height: 1.45;
		color: var(--ink);
	}

	.diag-inline-k {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--muted);
		margin-right: 6px;
	}

	.diag-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		padding: 2px 7px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--quiet);
		color: var(--ink-soft);
	}

	.diag-pill.tone-green {
		background: var(--green-bg);
		border-color: rgba(22, 121, 75, 0.3);
		color: var(--green);
	}
	.diag-pill.tone-indigo {
		background: #eef2ff;
		border-color: rgba(79, 70, 229, 0.28);
		color: #4338ca;
	}
	.diag-pill.tone-amber {
		background: #fffbeb;
		border-color: rgba(217, 119, 6, 0.32);
		color: #92400e;
	}
	.diag-pill.tone-red {
		background: var(--red-bg);
		border-color: rgba(196, 40, 28, 0.28);
		color: var(--red);
	}

	.diag-ev {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.diag-chip {
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 7px;
		border-radius: 5px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.diag-gap {
		margin: 0;
		font-size: 12px;
		line-height: 1.45;
		color: var(--muted);
	}

	.diag-gap-k {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		color: var(--ink-soft);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.story-foot {
		margin-top: 2px;
		padding-top: 0;
		border-top: 0;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 8px 14px;
		flex-wrap: wrap;
	}

	.sf-disclosures {
		display: flex;
		align-items: flex-start;
		gap: 8px 14px;
		flex-wrap: wrap;
		min-width: 0;
		flex: 1;
	}

	.story-foot .cite-disclosure {
		margin-top: 0;
	}

	.status-pill.tone-safety-ctx {
		background: #fff1f2;
		color: #be123c;
		border-color: rgba(190, 18, 60, 0.3);
		text-decoration: none;
	}

	.status-pill.tone-safety-ctx:hover {
		background: #ffe4e6;
		border-color: #be123c;
	}

	.htb-tenure {
		font-style: normal;
		margin-left: 5px;
		padding: 0 5px;
		border-radius: 3px;
		background: var(--quiet);
		color: var(--ink-soft);
		font-size: 9.5px;
		font-weight: 600;
	}

	.nearby-dining-strip {
		padding: 14px 18px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.nd-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.nd-all {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}

	.nd-all:hover {
		color: var(--accent);
	}

	.nd-list {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}

	.nd-chip {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		font-size: 12px;
		transition: border-color 110ms ease, background 110ms ease;
	}

	.nd-chip:hover {
		border-color: var(--ink);
		background: #ffffff;
	}

	.nd-chip strong {
		font-weight: 600;
	}

	.nd-tag {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		padding: 1px 5px;
		border-radius: 4px;
	}

	.nd-chip.tone-honor .nd-tag {
		background: #fefce8;
		color: #854d0e;
	}

	.nd-chip.tone-pending .nd-tag {
		background: #fffbeb;
		color: #b45309;
	}

	.nd-chip.tone-opened .nd-tag {
		background: #ecfdf5;
		color: #0e7c4f;
	}

	.nd-walk {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.htb-rail-head-left {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.htb-honor-tag {
		display: inline-flex;
		align-items: center;
		padding: 1px 7px;
		border-radius: 4px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		color: #854d0e;
		background: #fefce8;
		border: 1px solid rgba(161, 98, 7, 0.32);
	}

	@media (max-width: 640px) {
		.spot-featured-row {
			flex-direction: column;
			gap: 10px;
		}
		.sfr-left {
			flex: 0 0 auto;
			width: 100%;
		}
		.sfr-actions {
			width: 100%;
		}
		.htb-rail-head-right {
			width: 100%;
			justify-content: space-between;
		}
		.htb-rail {
			flex-direction: column;
			overflow-x: visible;
			padding: 2px 0 0;
		}
		.htb-stop,
		.htb-stop.is-historic {
			flex: none;
			width: 100%;
			min-width: 0;
			max-width: none;
			flex-direction: row;
			flex-wrap: wrap;
			align-items: flex-start;
			gap: 2px 10px;
			padding: 0 0 10px 0;
		}
		.htb-stop:last-child {
			padding-bottom: 0;
		}
		.htb-track {
			width: 14px;
			height: auto;
			align-self: stretch;
			margin-bottom: 0;
			padding-top: 3px;
			flex: none;
			justify-content: center;
			align-items: flex-start;
		}
		.htb-track::before {
			left: 50%;
			right: auto;
			top: 0;
			bottom: -10px;
			width: 1.5px;
			height: auto;
			transform: translateX(-50%);
		}
		.htb-stop:first-child .htb-track::before {
			left: 50%;
			top: 7px;
		}
		.htb-stop:last-child .htb-track::before {
			right: auto;
			bottom: auto;
			height: 7px;
		}
		.htb-stop:only-child .htb-track::before {
			display: none;
		}
		.htb-stop-btn {
			flex: 1 1 0;
			min-width: 0;
			flex-direction: row;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 2px 8px;
		}
		.htb-reloc {
			flex-basis: 100%;
			margin-top: 1px;
			padding-left: 24px;
		}
		.mini-specs {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 10px 14px;
		}
		.ev-tabs {
			flex-wrap: nowrap;
			overflow-x: auto;
			-webkit-overflow-scrolling: touch;
			scrollbar-width: none;
		}
		.ev-tabs::-webkit-scrollbar {
			display: none;
		}
		.ev-tab {
			flex: none;
			white-space: nowrap;
			padding: 8px 10px 9px;
			font-size: 12px;
		}
	}
</style>
