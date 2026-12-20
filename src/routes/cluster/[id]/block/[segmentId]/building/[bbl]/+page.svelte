<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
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
		LandlordXrayResponse,
		LiveReconciliation,
		ResidentialProfile,
		StreetViewAuditResult
	} from '$lib/types';
	import {
		buildTenantEras,
		buildUnifiedTimeline,
		buildYearEventsMap,
		compressTimelineHighlights,
		isRealGroundFloorPlace,
		type TimelineEventKind
	} from '$lib/buildingTimeline';
	import { numFmt, pct, streetViewUrl } from '$lib/format';
	import {
		extractNotableBuildingSignals,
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
		recordClientReconciliation,
		residentialClientCache,
		visionAuditClientCache,
		warmBuilding,
		xrayClientCache
	} from '$lib/clientCache';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { isConfirmedOperatingOpening } from '$lib/currentVacancy';
	import TopBar from '$lib/components/TopBar.svelte';
	import BuildingHeroVisual from '$lib/components/BuildingHeroVisual.svelte';
	import ResidentialStackingPlan from '$lib/components/ResidentialStackingPlan.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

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

	let dossier = $state.raw<BuildingDossier | null>(null);
	const dossierBbl = $derived(dossier?.bbl ?? null);
	let loading = $state(false);
	let loadError = $state('');
	let dossierRetry = $state<{ bbl: string; nonce: number } | null>(null);

	type EvidenceTab = 'timeline' | 'tenants' | 'permits' | 'acris' | 'oath' | 'c311';
	let activeTab = $state<EvidenceTab>('timeline');
	let timelineView = $state<'highlights' | 'full'>('highlights');
	let timelineFilter = $state<'all' | TimelineEventKind>('all');
	let showRawDofTable = $state(false);
	let showAllRows = $state(false);
	let hoveredYear = $state<number | null>(null);
	let pinnedYear = $state<number | null>(null);
	let unitDrawer = $state<{ year: number; unitIdx: number | null; filter: 'all' | 'vacant' } | null>(null);
	let evidenceEl = $state<HTMLElement | null>(null);

	interface AiBriefState {
		bbl: string;
		verdictTag?: string;
		summary: string;
		storyBeats?: BuildingStoryBeat[];
		citations: Array<{ title: string; url: string }>;
		webGrounded: boolean;
		liveReconciliation?: LiveReconciliation | null;
		livePlaces?: BuildingLivePlace[];
		listing?: BuildingListingSignal | null;
	}

	let aiFieldNote = $state<AiBriefState | null>(null);
	let aiFieldLoading = $state(false);
	let aiFieldStreaming = $state(false);
	let aiFieldVerifying = $state(false);
	let earlyPlaces = $state<{ bbl: string; places: BuildingLivePlace[]; rec: LiveReconciliation | null } | null>(null);
	let aiConfigured = $state(true);

	// 🔍 Landlord X-Ray (unmasks shell LLCs via NYC HPD + NYS DOS + finds other empty storefronts in portfolio)
	let xray = $state<LandlordXrayResponse | null>(null);
	let xrayOpen = $state(false);

	// 🏛️ NYC ACRIS Real Property Deeds, Mortgages & Commercial Leases (non-blocking, 7d server cached)
	let acrisData = $state<{
		bbl: string;
		items: BuildingAcrisItem[];
		lastSale: { date: string; amount: number } | null;
		latestMortgage: { date: string; amount: number; label: string } | null;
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

	const hasInterestingXray = $derived(
		Boolean(
			xray &&
				(xray.totalBuildings >= 2 ||
					(xray.matchedVia !== 'NYC Owner Name' &&
						xray.entityName.toLowerCase() !== (dossier?.ownerName || '').toLowerCase()))
		)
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
				construction: y.units.some((u) => u.construction)
			})),
			tenants: d.tenants.slice(0, 6).map((t) => ({
				name: t.name,
				category: t.category,
				source: t.source,
				status: t.status,
				firstDate: t.firstDate,
				lastDate: t.lastDate
			})),
			permits: d.permits.slice(0, 4).map((p) => ({
				date: p.date,
				jobType: p.jobType,
				workType: p.workType,
				description: p.description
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
			lastSale: d.lastSale ?? null,
			latestMortgage: d.latestMortgage ?? null,
			acrisHighlights: (d.acris || [])
				.filter((a) => a.kind === 'lease' || a.kind === 'zoning' || a.kind === 'other')
				.slice(0, 3)
				.map((a) => ({ date: a.date, label: a.label, amount: a.amount })),
			isResidentialOnly:
				!d.dofUnavailable &&
				d.dofHistory.length === 0 &&
				d.tenants.length === 0 &&
				(d.retailAreaSqft ?? 0) === 0
		};
	}

	// Auto-run unified web-grounded Field Note / Building Note with 2-phase NDJSON streaming.
	// IMPORTANT: Depend ONLY on `dossier?.bbl` (untracking all state reads) so streaming updates
	// to `aiFieldNote` / `aiFieldStreaming` NEVER abort and re-trigger the effect in a loop.
	$effect(() => {
		const targetBbl = dossierBbl;
		if (!targetBbl) {
			aiFieldNote = null;
			aiFieldLoading = false;
			aiFieldStreaming = false;
			aiFieldVerifying = false;
			earlyPlaces = null;
			return;
		}

		const cachedFn = fieldNoteClientCache.get(targetBbl);
		if (cachedFn) {
			aiFieldNote = cachedFn;
			aiFieldLoading = false;
			aiFieldStreaming = false;
			aiFieldVerifying = false;
			earlyPlaces = cachedFn.livePlaces?.length
				? { bbl: targetBbl, places: cachedFn.livePlaces, rec: cachedFn.liveReconciliation ?? null }
				: null;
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
		earlyPlaces = null;
		aiFieldLoading = true;
		aiFieldStreaming = false;
		aiFieldVerifying = false;

		const handleEvent = (evt: Record<string, unknown>) => {
			if (controller.signal.aborted) return;
			const type = evt.type;
			if (type === 'places') {
				const places = Array.isArray(evt.livePlaces) ? (evt.livePlaces as BuildingLivePlace[]) : [];
				const rec = (evt.preliminaryReconciliation as LiveReconciliation | null | undefined) ?? null;
				earlyPlaces = { bbl: targetBbl, places, rec };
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
						livePlaces: untrack(() => (earlyPlaces?.bbl === targetBbl ? earlyPlaces.places : undefined))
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
					citations?: Array<{ title: string; url: string }>;
					webGrounded?: boolean;
					liveReconciliation?: LiveReconciliation | null;
					livePlaces?: BuildingLivePlace[];
					listing?: BuildingListingSignal | null;
				};
				aiFieldStreaming = false;
				aiFieldVerifying = false;
				if (res.configured === false) {
					aiConfigured = false;
					return;
				}
				if (res.livePlaces?.length) {
					earlyPlaces = {
						bbl: targetBbl,
						places: res.livePlaces,
						rec: res.liveReconciliation ?? null
					};
				}
				if (res.summary) {
					const note: AiBriefState = {
						bbl: targetBbl,
						verdictTag: res.verdictTag,
						summary: res.summary,
						storyBeats: res.storyBeats,
						citations: res.citations || [],
						webGrounded: Boolean(res.webGrounded),
						liveReconciliation: res.liveReconciliation ?? null,
						livePlaces: res.livePlaces,
						listing: res.listing ?? null
					};
					fieldNoteClientCache.set(targetBbl, note);
					if (res.liveReconciliation) {
						recordClientReconciliation(res.liveReconciliation);
						for (const a of initialAliases) {
							recordClientReconciliation({ ...res.liveReconciliation, bbl: a });
						}
					} else {
						clearClientReconciliation(targetBbl);
						for (const a of initialAliases) {
							clearClientReconciliation(a);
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

			if (e.key === 'ArrowLeft' && prevBuilding) {
				e.preventDefault();
				goto(`/cluster/${cluster.id}/block/${seg.id}/building/${prevBuilding.bbl}`);
			} else if (e.key === 'ArrowRight' && nextBuilding) {
				e.preventDefault();
				goto(`/cluster/${cluster.id}/block/${seg.id}/building/${nextBuilding.bbl}`);
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				goto(`/cluster/${cluster.id}/block/${seg.id}`);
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
		hoveredYear = null;
		pinnedYear = null;
		unitDrawer = null;

		const applyDossier = (json: BuildingDossier) => {
			dossier = json;
			activeTab = 'timeline';
			timelineView = 'highlights';
		};

		if (isManualRetry) {
			buildingCache.delete(targetBbl);
		}

		const cached =
			isManualRetry
				? null
				: ((data.initialDossier?.bbl === targetBbl ? data.initialDossier : null) ??
					buildingCache.get(targetBbl));
		if (cached) {
			if (!cached.dofUnavailable) buildingCache.set(targetBbl, cached);
			if (untrack(() => dossier !== cached)) applyDossier(cached);
			loading = false;
			return;
		}

		// Clear previous building's dossier immediately so a cold navigation shows the loading state
		if (untrack(() => dossier && dossier.bbl !== targetBbl)) dossier = null;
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

	const ssrDossier = $derived(
		dossier?.bbl === bbl ? dossier : data.initialDossier?.bbl === bbl ? data.initialDossier : null
	);
	const displayTitle = $derived(ssrDossier?.address || instantPreview.address || `BBL ${bbl}`);
	const ogUrl = $derived(`https://nycstorefront.com/cluster/${cluster.id}/block/${seg.id}/building/${bbl}`);
	const ogImageUrl = $derived.by(() => {
		const addr = ssrDossier?.address || (instantPreview.hasExactAddress ? instantPreview.address : '');
		const boro = ssrDossier?.borough || cluster.borough;
		const lat = ssrDossier?.lat ?? instantPreview.lat;
		const lng = ssrDossier?.lng ?? instantPreview.lng;
		if (addr && !addr.startsWith('BBL ')) {
			const params = new URLSearchParams({ address: `${addr}, ${boro}, NY` });
			if (lat != null && lng != null) {
				params.set('lat', String(lat));
				params.set('lng', String(lng));
			}
			return `https://nycstorefront.com/api/streetview?${params.toString()}`;
		}
		return 'https://nycstorefront.com/og-card.png';
	});
	const ogDescription = $derived.by(() => {
		const latest = ssrDossier?.dofHistory[0];
		const boro = ssrDossier?.borough || cluster.borough;
		const blockCtx = `${seg.streetName} (${seg.between}), ${boro}`;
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

		if (liveReconciliation?.status === 'closed' && latest.vacant === 0) {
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
		if (aiFieldNote && aiFieldNote.bbl === dossier?.bbl && aiFieldNote.livePlaces?.length) {
			return aiFieldNote.livePlaces;
		}
		if (earlyPlaces && earlyPlaces.bbl === dossier?.bbl && earlyPlaces.places.length) {
			return earlyPlaces.places;
		}
		return [];
	});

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
		activeLivePlaces.filter(isRealGroundFloorPlace)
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
			state: 'open' | 'mixed' | 'vacant' | 'dropped' | 'none' | 'live-open' | 'live-demo' | 'live-closed';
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
			let state: 'live-open' | 'live-demo' | 'live-closed' = 'live-open';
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
			} else if (liveReconciliation?.status === 'closed' || closingSignal) {
				state = 'live-closed';
				sub = closingSignal?.kind === 'evicted' ? 'Evicted' : 'Closed';
				ratio = closingSignal?.kind === 'evicted' ? 'Evicted' : 'Closed';
				liveDetail = closingSignal?.detail || 'Confirmed closed since DOF 2025.';
			} else if (liveReconciliation?.status === 'reopened') {
				state = 'live-open';
				sub = liveReconciliation.businessName || 'Reopened';
				ratio = 'Open';
				liveDetail = `${liveReconciliation.businessName || 'New tenant'} verified open since DOF ${liveReconciliation.dofYear}.`;
			} else if (liveOperationalRetail.length > 0) {
				state = 'live-open';
				sub = liveOperationalRetail[0].name;
				ratio = `${liveOperationalRetail.length} live`;
				liveDetail = `Live ground-floor businesses on Google Places: ${liveOperationalRetail.map((p) => p.name).join(', ')}.`;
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

	const chartYearList = $derived(timelineYears.map((t) => t.year));

	const tenantEras = $derived.by(() => {
		if (!dossier) return [];
		return buildTenantEras(dossier, activeLivePlaces, liveReconciliation, chartYearList);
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
			return aiFieldNote.storyBeats;
		}
		return null;
	});

	const activeStoryBeats = $derived(aiStoryBeats ?? compressedHighlights);

	const maxTimelineUnits = $derived(
		Math.max(1, ...timelineYears.map((t) => t.rec?.total ?? 0))
	);

	// Active year for the interactive strip underneath the occupancy bar chart.
	// If 2026 Live only repeats the live Places already shown as chips above (and isn't a post-DOF event),
	// default to the latest DOF year so the user sees the rich unit breakdown without duplicate text.
	const inspectedYearCell = $derived.by(() => {
		const liveCol = timelineYears.find((c) => c.isLive);
		const liveRepeatsChips = Boolean(
			liveCol?.liveDetail?.startsWith('Live ground-floor businesses') &&
				tenantEras.some((e) => e.status === 'live' || e.status === 'active')
		);
		const defaultYr =
			hasLive2026Column && !liveRepeatsChips
				? 2026
				: dossier?.dofHistory[0]?.year ?? latestDofYear;
		const targetYr = hoveredYear ?? pinnedYear ?? defaultYr;
		return timelineYears.find((c) => c.year === targetYr) ?? timelineYears[timelineYears.length - 1];
	});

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
		pinnedYear = year;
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

	function jumpToFullDofHistory() {
		activeTab = 'timeline';
		timelineView = 'full';
		timelineFilter = 'all';
		showRawDofTable = true;
		showAllRows = true;
		evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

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
				lat: d.lat,
				lng: d.lng,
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
	const vzBlockCorridor = $derived(vzCluster?.segmentCorridor?.[seg.id] ?? null);
	const vzBlockCorner = $derived(vzCluster?.segmentCorner?.[seg.id] ?? null);

	const notableSignals = $derived.by(() => {
		if (!dossier) return [] as NotableBuildingSignal[];
		return extractNotableBuildingSignals({
			facadeSafety: residentialProfile?.facadeSafety ?? null,
			taxLien: residentialProfile?.taxLien ?? null,
			marshalEvictions: residentialProfile?.marshalEvictions ?? null,
			hpdClassC: residentialProfile?.hpdViolations?.openClassC ?? null,
			energyGrade: residentialProfile?.energyGrade ?? null,
			bedbugInfested: residentialProfile?.bedbugReport?.infestedUnits ?? null,
			rentStabUnits: residentialProfile?.rentStabilization?.latestUnits ?? null,
			lastSale: activeLastSale,
			builtFar: dossier.builtFar,
			maxAllowedFar: dossier.maxAllowedFar,
			unusedFarRatio: dossier.unusedFarRatio,
			historicLabel: dossier.historicDistrict || dossier.landmarkName || null,
			safetyCorridorName: vzBlockCorridor,
			priorityCorner: vzBlockCorner
		});
	});

	function handleSignalClick(sig: NotableBuildingSignal) {
		if (sig.action === 'acris') {
			activeTab = 'acris';
			showAllRows = false;
			evidenceEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		} else if (sig.action === 'health') {
			healthSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}

	const hasLinkableOwner = $derived(
		Boolean(
			dossier?.ownerName &&
				!/^(unknown|unlisted|n\/a|none|-|city of new york)$/i.test(dossier.ownerName.trim())
		)
	);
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
			rate: seg.rate
		}}
		building={{ bbl, label: displayTitle }}
	/>

	<main class="container bldg-body">
		{#if loadError}
			<nav class="bldg-nav-bar" aria-label="Block navigation">
				<a href="/cluster/{cluster.id}/block/{seg.id}" class="back-link">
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
		{:else if loading && !dossier}
			<nav class="bldg-nav-bar" aria-label="Block navigation">
				<a href="/cluster/{cluster.id}/block/{seg.id}" class="back-link">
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
			<!-- Top Nav Strip: Back to Block + Door-to-Door Sidewalk Stepper -->
			<nav class="bldg-nav-bar" aria-label="Block and adjacent buildings">
				<a href="/cluster/{cluster.id}/block/{seg.id}" class="back-link" title="Back to block elevation (↑)">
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
									href="/cluster/{cluster.id}/block/{seg.id}/building/{prevBuilding.bbl}"
									class="door-link"
									title="Walk next door to {prevBuilding.label} (←)"
									onmouseenter={() => prefetchDoor(prevBuilding.bbl)}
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
									href="/cluster/{cluster.id}/block/{seg.id}/building/{nextBuilding.bbl}"
									class="door-link"
									title="Walk next door to {nextBuilding.label} (→)"
									onmouseenter={() => prefetchDoor(nextBuilding.bbl)}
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

			<!-- 1. Editorial 2-Column Hero: Building Story + Live Street View / Parcel / Aerial Visual -->
			<section class="hero-split">
				<div class="hero-header">
					<div class="title-row">
						<h1>{displayTitle}</h1>
						{#if liveReconciliation?.status === 'reopened'}
							<span
								class="status-pill tone-reopened"
								title="Verified open since NYC DOF {liveReconciliation.dofYear} filing{liveReconciliation.rating ? ` · ${liveReconciliation.rating}★ (${liveReconciliation.reviewCount ?? 0} Google reviews)` : ''}"
							>
								Reopened · {liveReconciliation.businessName}
							</span>
							{#if currentStatus}
								<span class="status-pill tone-baseline">DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
							{/if}
						{:else if liveReconciliation?.status === 'demolished'}
							<span
								class="status-pill tone-redev"
								title="Demolished for new construction since DOF {liveReconciliation.dofYear}"
							>
								Demolished · New construction
							</span>
							{#if currentStatus}
								<span class="status-pill tone-baseline">DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
							{/if}
						{:else if liveReconciliation?.status === 'redevelopment'}
							<span
								class="status-pill tone-redev"
								title="Slated for redevelopment since DOF {liveReconciliation.dofYear}"
							>
								Redevelopment site
							</span>
							{#if currentStatus}
								<span class="status-pill tone-baseline">DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
							{/if}
						{:else if liveReconciliation?.status === 'closed'}
							<span class="status-pill tone-vacant" title="Confirmed closed since DOF {liveReconciliation.dofYear}">
								Closed · Formerly {liveReconciliation.businessName}
							</span>
							{#if currentStatus}
								<span class="status-pill tone-baseline">DOF {liveReconciliation.dofYear}: {currentStatus.label}</span>
							{/if}
						{:else if currentStatus}
							<span class="status-pill tone-{currentStatus.tone}">{currentStatus.label}</span>
						{/if}
						{#if aiFieldNote?.bbl === dossier.bbl && aiFieldNote.listing && !liveReconciliation}
							{#if aiFieldNote.listing.status === 'for_lease'}
								{#if aiFieldNote.listing.url}
									<a
										href={aiFieldNote.listing.url}
										target="_blank"
										rel="noopener noreferrer"
										class="status-pill tone-listing"
										title="Active commercial brokerage listing{aiFieldNote.listing.broker ? ` via ${aiFieldNote.listing.broker}` : ''}"
									>
										For lease{aiFieldNote.listing.askingRent ? ` · ${aiFieldNote.listing.askingRent}` : ''} ↗
									</a>
								{:else}
									<span
										class="status-pill tone-listing"
										title="Active commercial listing{aiFieldNote.listing.broker ? ` via ${aiFieldNote.listing.broker}` : ''}"
									>
										For lease{aiFieldNote.listing.askingRent ? ` · ${aiFieldNote.listing.askingRent}` : ''}
									</span>
								{/if}
							{:else if aiFieldNote.listing.status === 'off_market' && dossier.consecutiveVacantYears >= 2}
								<span
									class="status-pill tone-offmarket"
									title="No active LoopNet, Crexi, or brokerage lease listing found on the open web"
								>
									No active listing
								</span>
							{/if}
						{/if}
						{#if dossier.diningOutCafe}
							<span
								class="status-pill tone-open"
								title="Active NYC DOT Dining Out NYC outdoor dining license ({dossier.diningOutCafe})"
							>
								Dining Out NYC · {dossier.diningOutCafe}
							</span>
						{/if}
						{#if dossier.activeSidewalkShed}
							{@const shed = dossier.activeSidewalkShed}
							<span
								class="status-pill tone-shed"
								title="Active NYC DOB Sidewalk Shed permit issued {formatMonthYear(shed.issuedDate)}, expires {formatMonthYear(shed.expiredDate)}"
							>
								Sidewalk shed · since {formatMonthYear(shed.issuedDate)}
							</span>
						{/if}
					</div>

					<div class="sub-meta">
						<span>{dossier.borough}{dossier.zipcode ? ` ${dossier.zipcode}` : ''}</span>
						<span class="sep">·</span>
						<span>
							Owner:
							{#if hasLinkableOwner}
								<a
									href="/landlord/{dossier.bbl}?owner={encodeURIComponent(dossier.ownerName || '')}"
									class="owner-link"
									title="Open full NYC landlord scorecard for {dossier.ownerName}"
								>
									<strong>{dossier.ownerName}</strong> ↗
								</a>
							{:else}
								<strong>{dossier.ownerName}</strong>
							{/if}
						</span>
						{#if hasInterestingXray && xray}
							<button
								type="button"
								class="xray-pill"
								class:open={xrayOpen}
								class:has-vac={xray.vacantStorefronts >= 2}
								onclick={() => (xrayOpen = !xrayOpen)}
								title="Unmask LLC & inspect other NYC storefronts controlled by {xray.entityName}"
							>
								<span>
									Portfolio: {xray.totalBuildings} NYC {xray.totalBuildings === 1 ? 'bldg' : 'bldgs'}
									{#if xray.totalStorefronts > 0}
										· {xray.vacantStorefronts}/{xray.totalStorefronts} empty
									{/if}
								</span>
								<span class="xr-caret">{xrayOpen ? '▴' : '▾'}</span>
							</button>
						{/if}
					</div>
					{#if notableSignals.length > 0}
						<div class="notable-strip" aria-label="Notable building signals">
							{#each notableSignals as sig (sig.key)}
								{#if sig.action === 'safety'}
									<a href="/trends#safety-corridors" class="ns-pill tone-{sig.tone}" title={sig.detail}>
										{sig.label}
									</a>
								{:else if sig.action}
									<button
										type="button"
										class="ns-pill tone-{sig.tone} clickable"
										title={sig.detail}
										onclick={() => handleSignalClick(sig)}
									>
										{sig.label}
									</button>
								{:else}
									<span class="ns-pill tone-{sig.tone}" title={sig.detail}>
										{sig.label}
									</span>
								{/if}
							{/each}
						</div>
					{/if}
					{#if blockShareNote}
						<p class="block-context-note tone-{blockShareNote.tone}">
							<span class="bc-dot" aria-hidden="true"></span>
							<span>{blockShareNote.text}</span>
						</p>
					{/if}

					{#if xrayOpen && xray}
						<div class="xray-drawer" role="region" aria-label="Landlord portfolio X-Ray">
							<div class="xr-head">
								<div class="xr-entity">
									<span class="xr-kicker">LANDLORD X-RAY · {xray.matchedVia.toUpperCase()}</span>
									<strong>{xray.entityName}</strong>
									{#if xray.businessAddress}
										<span class="xr-addr">Registered office: {xray.businessAddress}</span>
									{/if}
									<a
										href="/landlord/{dossier.bbl}?owner={encodeURIComponent(dossier.ownerName || '')}"
										class="xr-full-link"
									>
										Open full landlord scorecard →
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

							{#if xray.buildings.length > 0}
								<div class="xr-list">
									{#each xray.buildings as b}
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
													{#if b.vacantYears >= 2}
														<span class="xr-yr">{b.vacantYears}y</span>
													{/if}
													<span class="xr-go">→</span>
												</div>
											</a>
										{:else}
											<div class="xr-row current">
												<div class="xr-b-info">
													<strong>{b.address}{b.isCurrent ? ' (this building)' : ''}</strong>
													<span>{b.borough}</span>
												</div>
												<div class="xr-b-stat">
													<span class="xr-badge" class:vac={b.vacant > 0}>
														{b.vacant > 0 ? `${b.vacant}/${b.total} empty` : `${b.total} open`}
													</span>
												</div>
											</div>
										{/if}
									{/each}
								</div>
							{:else}
								<p class="xr-empty">
									Linked across {xray.totalBuildings} NYC HPD buildings; no other ground-floor commercial storefronts filed in DOF.
								</p>
							{/if}
						</div>
					{/if}
				</div>

				<div class="hero-details">
					<!-- Unified Current Status & Field Note Card (merges Post-DOF Filing + AI Field Note into one calm briefing) -->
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
								<summary class="fl-summary">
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
										{#each openingSignal.raw as r}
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
							<details class="filing-line is-closing">
								<summary class="fl-summary">
									<span class="fl-dot closing" aria-hidden="true"></span>
									<span class="fl-src closing">
										{closingSignal.sources.join('+')}{closingSignal.date ? ` ${closingSignal.date.slice(0, 7)}` : ''}
									</span>
									<span class="fl-text">
										<strong>{closingSignal.label}</strong>{#if closingSignal.detail} · {closingSignal.detail}{/if}
									</span>
									{#if closingSignal.raw && closingSignal.raw.length > 0}
										<span class="fl-toggle">Record</span>
									{/if}
								</summary>
								{#if closingSignal.raw && closingSignal.raw.length > 0}
									<ul class="fl-raw">
										{#each closingSignal.raw as r}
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
							<div class="fn-head">
								<span class="fn-kicker">
									✦ {isResidentialOnly ? 'Building Note' : 'Field Note'}{aiFieldNote.webGrounded ? ' · NYC Records + Live Web' : ''}
								</span>
								{#if aiFieldVerifying}
									<span class="fn-verdict verifying">Verifying live status…</span>
								{:else if aiFieldNote.verdictTag}
									<span class="fn-verdict">{aiFieldNote.verdictTag}</span>
								{/if}
							</div>
							<p class="fn-summary">
								{aiFieldNote.summary}{#if aiFieldStreaming}<span class="stream-caret" aria-hidden="true"></span>{/if}
							</p>
							{#if aiFieldNote.citations.length > 0}
								<details class="cite-disclosure">
									<summary class="cite-summary">
										{aiFieldNote.citations.length} {aiFieldNote.citations.length === 1 ? 'source' : 'sources'} ▾
									</summary>
									<div class="web-cites">
										{#each aiFieldNote.citations as c}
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
					</div>

					<!-- Plain-English Collapsible Filing Note (when fewer commercial units were reported vs. prior year) -->
					{#if droppedUnitSummary}
						<details class="dropped-alert">
							<summary class="da-summary">
								<span class="da-tag">{droppedUnitSummary.tag}</span>
								<span class="da-text">
									<strong>{droppedUnitSummary.headline}</strong>
									<span class="da-why"> — {droppedUnitSummary.why}</span>
								</span>
								{#if droppedUnitSummary.units.length > 0}
									<span class="da-toggle">
										{droppedUnitSummary.units.length} {droppedUnitSummary.units.length === 1 ? 'unit' : 'units'} ▾
									</span>
								{/if}
							</summary>
							{#if droppedUnitSummary.units.length > 0}
								<div class="da-body">
									<div class="da-chips">
										{#each droppedUnitSummary.units as u}
											<span class="da-chip">{u}</span>
										{/each}
									</div>
									<p class="da-explainer">
										NYC requires landlords to file ground-floor commercial storefronts once a year. Missing units don’t always mean a vacancy—they often reflect combined spaces, upper-floor suites removed from the retail roll, or unfiled units.
									</p>
								</div>
							{/if}
						</details>
					{/if}

					<!-- Compact 6-Metric Property Grid (Plain English + official code on hover/subtitle) -->
					<div class="mini-specs">
						<div class="ms-cell">
							<span class="ms-k">Built / Height</span>
							<b>{dossier.yearBuilt || '—'} · {dossier.floors ? `${dossier.floors} ${dossier.floors === 1 ? 'floor' : 'floors'}` : '—'}</b>
						</div>
						<div class="ms-cell">
							<span class="ms-k">{isResidentialOnly ? 'Building Area' : 'Retail Space'}</span>
							<b>
								{#if isResidentialOnly}
									{dossier.bldgAreaSqft ? `${numFmt(dossier.bldgAreaSqft)} sq ft` : 'Not listed'}
								{:else}
									{dossier.retailAreaSqft ? `${numFmt(dossier.retailAreaSqft)} sq ft` : 'Not listed'}
								{/if}
							</b>
						</div>
						<div class="ms-cell">
							<span class="ms-k">Lot Width</span>
							<b>{dossier.lotFrontFt ? `${dossier.lotFrontFt} × ${dossier.lotDepthFt || '?'} ft` : '—'}</b>
						</div>
						<div
							class="ms-cell"
							title="NYC Dept. of Finance tax assessment (typically ~45% of market value) plus latest recorded NYC ACRIS sale or mortgage"
						>
							<span class="ms-k">Tax Assessed</span>
							<b>{moneyFmt(dossier.assessedTotal)}</b>
							{#if activeLastSale}
								<span class="ms-sub">
									Last sale {moneyFmt(activeLastSale.amount)} ({activeLastSale.date.slice(0, 4)})
								</span>
							{:else if activeLatestMortgage}
								<span class="ms-sub">
									Mortgage {moneyFmt(activeLatestMortgage.amount)} ({activeLatestMortgage.date.slice(0, 4)})
								</span>
							{:else if residentialProfile?.isTaxExempt || isCivicBuilding}
								<span class="ms-sub">Tax-exempt public / institutional</span>
							{/if}
						</div>
						<div class="ms-cell">
							<span class="ms-k">Building Units</span>
							{#if isCivicBuilding && dossier.unitsRes === 0}
								<b>Institutional</b>
							{:else}
								<b>{dossier.unitsRes} apt · {Math.max(0, dossier.unitsTotal - dossier.unitsRes)} comm</b>
							{/if}
						</div>
						<div class="ms-cell" title="NYC Zoning: {dossier.zoning || '—'} · Building Class: {dossier.bldgClass || '—'}">
							<span class="ms-k">Zoning &amp; Type</span>
							<b class="ms-plain">{bldgClassPlain || zoningPlain}</b>
							{#if dossier.historicDistrict || dossier.landmarkName}
								<span class="ms-sub ms-flag">
									{dossier.historicDistrict || dossier.landmarkName}
								</span>
							{:else if dossier.builtFar != null && dossier.maxAllowedFar != null && dossier.unusedFarRatio != null && dossier.unusedFarRatio >= 0.35 && dossier.maxAllowedFar - dossier.builtFar >= 1.5}
								<span
									class="ms-sub ms-air"
									title="Floor Area Ratio: only {dossier.builtFar.toFixed(1)} of {dossier.maxAllowedFar.toFixed(1)} allowed FAR is built — significant unused air rights"
								>
									{Math.round(dossier.unusedFarRatio * 100)}% unused air rights ({dossier.builtFar.toFixed(1)}/{dossier.maxAllowedFar.toFixed(1)} FAR)
								</span>
							{:else if dossier.zoning || dossier.bldgClass}
								<span class="ms-sub">{zoningPlain} ({[dossier.zoning, dossier.bldgClass].filter(Boolean).join(' · ')})</span>
							{/if}
						</div>
					</div>

					<div class="ext-links">
						{#if dossier.lat && dossier.lng}
							<a href={streetViewUrl(dossier.lat, dossier.lng)} target="_blank" rel="noopener noreferrer">
								Street View ↗
							</a>
							<a
								href="https://1940s.nyc/map#17.5/{dossier.lat.toFixed(5)}/{dossier.lng.toFixed(5)}"
								target="_blank"
								rel="noopener noreferrer"
								title="View 1940s NYC Dept. of Records archival tax photo for this lot"
							>
								1940s Tax Photo ↗
							</a>
						{/if}
						<a
							href="https://zola.planning.nyc.gov/l/lot/{dossier.bbl[0]}/{dossier.block}/{dossier.lot}"
							target="_blank"
							rel="noopener noreferrer"
							title="NYC Dept. of City Planning Zoning & Land Use Map (ZoLa)"
						>
							NYC ZoLa ↗
						</a>
						<a
							href="https://whoownswhat.justfix.org/en/bbl/{dossier.bbl}"
							target="_blank"
							rel="noopener noreferrer"
							title="JustFix Who Owns What landlord & HPD history"
						>
							Who Owns What ↗
						</a>
						<a href={nycBisUrl} target="_blank" rel="noopener noreferrer">DOB Profile ↗</a>
						{#if dossier.councilDistrict}
							<a
								href="/district/{dossier.councilDistrict}"
								title="Open NYC Council District {dossier.councilDistrict} storefront scorecard"
							>
								Council Dist. {dossier.councilDistrict} →
							</a>
						{/if}
					</div>
				</div>

				<div class="hero-media">
					<BuildingHeroVisual
						{dossier}
						{liveReconciliation}
						livePlaces={activeLivePlaces}
						{visionAudit}
					/>
				</div>
			</section>

			<!-- 2. Visual 2019–2025 Storefront Occupancy (or calm Residential / Civic Context Strip when no retail on lot) -->
			{#if isResidentialOnly}
				<section class="res-strip surface" aria-label="{isCivicBuilding ? 'Civic facility' : 'Residential building'} context">
					<div class="rs-left">
						<span class="rs-tag">{isCivicBuilding ? civicTagLabel : 'Residential Lot'}</span>
						<span class="rs-copy">
							No ground-floor commercial storefronts on this {isCivicBuilding ? 'property' : 'building'}.
							{#if seg.total > 0}
								Elsewhere on this block of {seg.streetName}:
								<strong>{seg.total - seg.vacant} of {seg.total} storefronts open</strong>{#if seg.vacant > 0}{' '}({seg.vacant} empty){/if}.
							{:else}
								Quiet {isCivicBuilding ? 'civic' : 'residential'} stretch of {seg.streetName}.
							{/if}
						</span>
					</div>
					<a href="/cluster/{cluster.id}/block/{seg.id}" class="rs-link">
						Walk this block →
					</a>
				</section>
			{:else}
			<section class="timeline-card surface">
				<div class="tl-head">
					<div class="tl-title-wrap">
						<span class="kicker">Storefront Occupancy · 2019–{timelineEndYear}{hasLive2026Column ? ' (Live)' : ''}</span>
						{#if buildingTrajectory}
							<div class="tl-verdict tone-{buildingTrajectory.tone}">
								<strong>{buildingTrajectory.badge}</strong>
								<span>{buildingTrajectory.detail}</span>
							</div>
						{/if}
					</div>
					<span class="tl-legend">
						<span><i class="sw open"></i>Open unit</span>
						<span><i class="sw vacant"></i>Vacant unit</span>
						{#if hasLive2026Column}
							<span><i class="sw live"></i>2026 Live</span>
						{:else}
							<span><i class="sw none"></i>Unfiled</span>
						{/if}
					</span>
				</div>

				<div
					class="occ-chart"
					style="--occ-cols: {timelineYears.length}"
					role="group"
					aria-label="Interactive yearly storefront occupancy chart from 2019 to {timelineEndYear}"
					onmouseleave={() => (hoveredYear = null)}
				>
					{#each timelineYears as cell (cell.year)}
						{@const rec = cell.rec}
						{@const units = orderedUnits(rec)}
						{@const useBlocks = maxTimelineUnits <= 6}
						{@const isActiveYr = inspectedYearCell?.year === cell.year}
						{@const isDrawerYr = unitDrawer?.year === cell.year}
						{@const yrEvents = yearEventsMap[cell.year] || []}
						<div
							role="button"
							tabindex="0"
							class="occ-col state-{cell.state}"
							class:active={isActiveYr}
							class:drawer-open={isDrawerYr}
							class:live-col={cell.isLive}
							onmouseenter={() => (hoveredYear = cell.year)}
							onfocus={() => (hoveredYear = cell.year)}
							onclick={() => {
								if (rec && rec.units.length > 0) {
									openUnitDrawer(cell.year, null, 'all');
								} else {
									pinnedYear = pinnedYear === cell.year ? null : cell.year;
									unitDrawer = null;
								}
							}}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									if (rec && rec.units.length > 0) openUnitDrawer(cell.year, null, 'all');
								}
							}}
						>
							<span class="occ-ratio">
								{#if cell.isLive}
									<span class="live-chip-sm">{cell.ratio}</span>
								{:else if rec}
									{rec.vacant === 0 ? `${rec.occupied}/${rec.total} open` : `${rec.vacant}/${rec.total} empty`}
								{:else if cell.state === 'dropped'}
									Dropped
								{:else}
									—
								{/if}
							</span>

							<div class="occ-stage">
								{#if cell.isLive}
									<div class="live-bar {cell.state}" title={cell.liveDetail || cell.sub}>
										<span class="live-dot"></span>
									</div>
								{:else if rec && rec.total > 0}
									{#if useBlocks}
										<div class="unit-stack">
											{#each units as u, uIdx}
												<button
													type="button"
													class="u-blk"
													class:vac={u.vacant}
													class:occ={!u.vacant}
													class:selected={isDrawerYr && unitDrawer?.unitIdx === uIdx}
													style="height: {Math.max(8, Math.floor((62 - (maxTimelineUnits - 1) * 3) / maxTimelineUnits))}px"
													title="{u.vacant ? 'Vacant' : u.activity}{u.address ? ` · ${u.address}` : ''}{u.leaseExpiry ? ` (Lease ${u.vacant ? 'ended' : 'thru'} ${formatMonthYear(u.leaseExpiry)})` : ''} — click to inspect"
													aria-label="Inspect {cell.year} {u.vacant ? 'vacant' : 'open'} storefront{u.address ? ` at ${u.address}` : ''}"
													onclick={(e) => {
														e.stopPropagation();
														openUnitDrawer(cell.year, uIdx, 'all');
													}}
												></button>
											{/each}
										</div>
									{:else}
										{@const barH = Math.max(14, Math.round((rec.total / maxTimelineUnits) * 62))}
										{@const vacH = Math.round((rec.vacant / rec.total) * barH)}
										{@const occH = barH - vacH}
										<div class="prop-bar" style="height: {barH}px">
											{#if vacH > 0}
												<button
													type="button"
													class="pb-vac"
													style="height: {vacH}px"
													title="{rec.vacant} vacant storefront{rec.vacant === 1 ? '' : 's'} in {cell.year} — click to inspect"
													aria-label="Inspect {rec.vacant} vacant storefronts in {cell.year}"
													onclick={(e) => {
														e.stopPropagation();
														openUnitDrawer(cell.year, null, 'vacant');
													}}
												></button>
											{/if}
											{#if occH > 0}
												<button
													type="button"
													class="pb-occ"
													style="height: {occH}px"
													title="{rec.occupied} open storefront{rec.occupied === 1 ? '' : 's'} in {cell.year} — click to inspect"
													aria-label="Inspect {rec.occupied} open storefronts in {cell.year}"
													onclick={(e) => {
														e.stopPropagation();
														openUnitDrawer(cell.year, null, 'all');
													}}
												></button>
											{/if}
										</div>
									{/if}
								{:else}
									<div class="u-empty" class:dropped={cell.state === 'dropped'}></div>
								{/if}
							</div>

							<div class="occ-foot">
								<span class="occ-yr">
									{cell.year}{#if cell.isLive}<sup>*</sup>{/if}
								</span>
								<span class="occ-sub" title={cell.sub}>{cell.sub}</span>
								{#if yrEvents.length > 0}
									<span class="occ-ticks" title={yrEvents.map((e) => e.label).join(' · ')}>
										{#each yrEvents as ev}
											<i class="tick-dot tone-{ev.tone}"></i>
										{/each}
									</span>
								{/if}
							</div>
						</div>
					{/each}
				</div>

				<!-- Named Tenant Era Chips (Former → Active / Live) -->
				{#if tenantEras.length > 0}
					{@const formerEras = tenantEras.filter((e) => e.status === 'former' || e.status === 'recent')}
					{@const currentEras = tenantEras.filter((e) => e.status === 'live' || e.status === 'active')}
					<div class="era-section" aria-label="Known storefront tenants by era">
						<div class="era-head">
							<span class="era-kicker">KNOWN TENANTS BY ERA</span>
							{#if formerEras.length > 0 && currentEras.length > 0}
								<span class="era-legend">Former → Active</span>
							{/if}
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
								<div
									class="era-chip status-{era.status}"
									title="{era.name} ({era.category}) · {era.rangeLabel}"
								>
									<span class="era-dot"></span>
									<strong class="era-name">{era.name}</strong>
									<span class="era-span">{era.rangeLabel}</span>
								</div>
							{/each}
						</div>
					</div>
				{/if}

				<!-- Interactive Year Inspector Strip (updates on hover; click any bar/chip for full unit breakdown) -->
				{#if inspectedYearCell}
					{@const inspUnits = orderedUnits(inspectedYearCell.rec)}
					{@const inspEvents = yearEventsMap[inspectedYearCell.year] || []}
					<div class="year-inspector-wrap">
						<div class="year-inspector" aria-live="polite">
							<span class="yi-yr">{inspectedYearCell.year}{inspectedYearCell.isLive ? ' Live' : ''}</span>
							{#if inspectedYearCell.isLive}
								<span class="yi-summary">{inspectedYearCell.liveDetail || inspectedYearCell.sub}</span>
							{:else if inspectedYearCell.rec}
								{@const r = inspectedYearCell.rec}
								<span class="yi-summary">
									{r.vacant === 0
										? `All ${r.occupied} ${r.occupied === 1 ? 'storefront' : 'storefronts'} open`
										: `${r.vacant} of ${r.total} empty`}
								</span>
								<div class="yi-units">
									{#each inspUnits.slice(0, 4) as u, uIdx}
										{@const addrHint = shortUnitAddr(u.address)}
										<button
											type="button"
											class="yi-chip clickable"
											class:vac={u.vacant}
											class:selected={unitDrawer?.year === inspectedYearCell.year && unitDrawer?.unitIdx === uIdx}
											onclick={() => openUnitDrawer(inspectedYearCell.year, uIdx, 'all')}
											title="Click to inspect {u.address || 'this unit'}"
										>
											{u.vacant ? 'Vacant' : u.activity}
											{#if addrHint}
												<em>· {addrHint}</em>
											{/if}
											{#if u.leaseExpiry}
												<em>· {u.vacant ? 'ended' : 'thru'} {formatMonthYear(u.leaseExpiry)}</em>
											{/if}
											{#if u.construction}
												<em>· Construction</em>
											{/if}
										</button>
									{/each}
									{#if inspUnits.length > 4}
										<button
											type="button"
											class="yi-more-btn"
											onclick={() => openUnitDrawer(inspectedYearCell.year, null, 'all')}
										>
											+{inspUnits.length - 4} more ▾
										</button>
									{:else}
										<button
											type="button"
											class="yi-more-btn"
											onclick={() => openUnitDrawer(inspectedYearCell.year, null, 'all')}
										>
											{unitDrawer?.year === inspectedYearCell.year ? 'Hide details ▴' : 'Details ▾'}
										</button>
									{/if}
								</div>
							{:else}
								<span class="yi-summary muted">No city storefront filing on record for {inspectedYearCell.year}.</span>
							{/if}
							{#if inspEvents.length > 0}
								<div class="yi-events">
									{#each inspEvents as ev}
										<span class="yi-ev-pill tone-{ev.tone}">{ev.label}</span>
									{/each}
								</div>
							{/if}
						</div>

						{#if unitDrawer && drawerYearRec}
							<div class="unit-drawer" role="region" aria-label="{unitDrawer.year} storefront unit details">
								<div class="ud-head">
									<div class="ud-title-group">
										<span class="ud-kicker">{unitDrawer.year} NYC DOF FILING · {drawerYearRec.total} {drawerYearRec.total === 1 ? 'UNIT' : 'UNITS'}</span>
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
									<div class="ud-actions">
										<button type="button" class="ud-jump" onclick={jumpToFullDofHistory}>
											All 2019–2025 filings ↓
										</button>
										<button
											type="button"
											class="ud-close"
											onclick={() => (unitDrawer = null)}
											aria-label="Close unit details"
										>
											×
										</button>
									</div>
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
													<span class="ud-flag">Construction</span>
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
												{#if !u.leaseExpiry && !track && (!u.activity || u.activity === 'No business reported' || u.activity === 'Commercial')}
													<span class="ud-muted">{u.vacant ? 'Reported vacant in DOF filing' : 'Reported occupied in DOF filing'}</span>
												{/if}
											</div>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</section>
			{/if}

			<!-- 2b. Condo / Co-op Stacking Plan, Commercial Compliance, Energy, LL11 & Unit Intelligence -->
			{#if residentialProfile || (hasResidentialComponent && residentialLoading)}
				<div bind:this={healthSectionEl}>
					<ResidentialStackingPlan
						profile={residentialProfile}
						loading={residentialLoading}
						buildingAddress={dossier.address}
					/>
				</div>
			{/if}

			<!-- 3. Single Compact Tabbed Evidence Panel (replaces 4 giant scrolling lists) -->
			<section class="evidence-card surface" bind:this={evidenceEl}>
				<div class="ev-tabs" role="tablist" aria-label="Official NYC building records">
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
						Timeline <em>{unifiedTimeline.length}</em>
					</button>
					{#if !isResidentialOnly || dossier.tenants.length > 0}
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
							Businesses &amp; Licenses <em>{dossier.tenants.length}</em>
						</button>
					{/if}
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'oath'}
						class="ev-tab"
						class:active={activeTab === 'oath'}
						onclick={() => {
							activeTab = 'oath';
							showAllRows = false;
						}}
					>
						City Tickets &amp; Fines <em>{dossier.oathCases.length}</em>
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'permits'}
						class="ev-tab"
						class:active={activeTab === 'permits'}
						onclick={() => {
							activeTab = 'permits';
							showAllRows = false;
						}}
					>
						Renovation Permits <em>{dossier.permits.length}</em>
					</button>
					{#if activeAcrisItems.length > 0}
						<button
							type="button"
							role="tab"
							aria-selected={activeTab === 'acris'}
							class="ev-tab"
							class:active={activeTab === 'acris'}
							onclick={() => {
								activeTab = 'acris';
								showAllRows = false;
							}}
						>
							Deeds &amp; Mortgages <em>{activeAcrisItems.length}</em>
						</button>
					{/if}
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'c311'}
						class="ev-tab"
						class:active={activeTab === 'c311'}
						onclick={() => {
							activeTab = 'c311';
							showAllRows = false;
						}}
					>
						311 Reports <em>{dossier.complaints311.length}</em>
					</button>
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

						{#if dossier.dofHistory.length > 0}
							<details class="raw-dof-details" bind:open={showRawDofTable}>
								<summary class="raw-dof-summary">
									Raw NYC DOF storefront filings ({dossier.dofHistory.length} years · 2019–{latestDofYear})
								</summary>
								<div class="dof-list">
									{#each dossier.dofHistory as yr (yr.year)}
										<div class="dof-row">
											<div class="dr-yr">
												<strong>{yr.year}</strong>
												<span class:vac={yr.vacant > 0}>{yr.vacant}/{yr.total} empty</span>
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
									Note: NYC DOF's 2023–2025 business-type labels are omitted due to a citywide category-mapping error in NYC Open Data; verified tenant names appear in the Timeline and Businesses &amp; Licenses tabs.
								</p>
							</details>
						{/if}
						{/if}
					{:else if activeTab === 'tenants'}
						{#if dossier.tenants.length === 0}
							<p class="empty-msg">
								No restaurants (DOHMH), retail food stores (NYS Ag &amp; Markets), licensed dispensaries (OCM), or DCWP-licensed businesses registered under this BBL (general offices and non-licensed boutiques aren't listed in these registries).
							</p>
						{:else}
							<ul class="ev-list">
								{#each dossier.tenants as t}
									<li class="ev-row">
										<div class="er-main">
											<a
												href={googleMapsPlaceUrl(t.name)}
												target="_blank"
												rel="noopener noreferrer"
												class="biz-link"
												title="Open {t.name} on Google Maps"
											>
												<strong>{t.name}</strong>
												<span class="biz-ext">↗</span>
											</a>
											<span class="er-cat">{t.category}</span>
										</div>
										<div class="er-meta">
											<span class="er-badge" title="NYC {t.source}">{explainSourceTag(t.source)}</span>
											{#if t.firstDate || t.lastDate}
												<span>{t.firstDate && t.lastDate && t.firstDate !== t.lastDate ? `${t.firstDate} → ${t.lastDate}` : t.lastDate || t.firstDate}</span>
											{/if}
											{#if t.inspections > 0}
												<span>· {t.inspections} inspections</span>
											{/if}
											<span class="er-status {t.status}">{t.status}</span>
										</div>
									</li>
								{/each}
							</ul>
						{/if}
					{:else if activeTab === 'oath'}
						{#if dossier.oathCases.length === 0}
							<p class="empty-msg">No OATH violation notices found for this BBL.</p>
						{:else}
							{@const rows = showAllRows ? dossier.oathCases : dossier.oathCases.slice(0, 6)}
							<ul class="ev-list">
								{#each rows as oc}
									<li class="ev-row">
										<div class="er-main">
											<span class="er-date">{oc.date || '—'}</span>
											<span class="er-agency">{oc.agency}</span>
											<span class="er-desc">{oc.description}</span>
										</div>
										<div class="er-meta">
											{#if oc.respondent}<span>{oc.respondent}</span>{/if}
											{#if oc.status}<span>· {oc.status}</span>{/if}
											{#if oc.amount}<span class="er-amt">${numFmt(oc.amount)}</span>{/if}
										</div>
									</li>
								{/each}
							</ul>
							{#if dossier.oathCases.length > 6}
								<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
									{showAllRows ? 'Show fewer' : `Show all ${dossier.oathCases.length} notices`}
								</button>
							{/if}
						{/if}
					{:else if activeTab === 'permits'}
						{#if dossier.permits.length === 0}
							<p class="empty-msg">No recent alteration or build-out permits found for this BBL.</p>
						{:else}
							{@const rows = showAllRows ? dossier.permits : dossier.permits.slice(0, 6)}
							<ul class="ev-list">
								{#each rows as pm}
									<li class="ev-row">
										<div class="er-main">
											<span class="er-date">{pm.date || '—'}</span>
											<span class="er-agency" title="DOB code: {pm.jobType}">
												{explainPermitType(pm.jobType, pm.workType)}
											</span>
											{#if pm.description && pm.description.toUpperCase() !== pm.jobType.toUpperCase()}
												<span class="er-desc">{pm.description}</span>
											{/if}
										</div>
										<div class="er-meta">
											<span>{pm.status}</span>
										</div>
									</li>
								{/each}
							</ul>
							{#if dossier.permits.length > 6}
								<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
									{showAllRows ? 'Show fewer' : `Show all ${dossier.permits.length} permits`}
								</button>
							{/if}
						{/if}
					{:else if activeTab === 'acris'}
						{@const acrisRows = activeAcrisItems}
						{#if acrisRows.length === 0}
							<p class="empty-msg">No recent recorded deeds, mortgages, or leases found in NYC ACRIS.</p>
						{:else}
							{@const rows = showAllRows ? acrisRows : acrisRows.slice(0, 6)}
							<ul class="ev-list">
								{#each rows as doc}
									<li class="ev-row">
										<div class="er-main">
											<span class="er-date">{doc.date || '—'}</span>
											<span class="er-agency" title="NYC ACRIS code: {doc.docType}">
												{doc.label}
											</span>
											{#if doc.amount}
												<span class="er-desc acris-amt">{moneyFmt(doc.amount)}</span>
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
							{#if acrisRows.length > 6}
								<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
									{showAllRows ? 'Show fewer' : `Show all ${acrisRows.length} filings`}
								</button>
							{/if}
						{/if}
					{:else if activeTab === 'c311'}
						{#if dossier.complaints311.length === 0}
							<p class="empty-msg">No 311 service requests logged for this BBL since 2023.</p>
						{:else}
							{@const rows = showAllRows ? dossier.complaints311 : dossier.complaints311.slice(0, 6)}
							<ul class="ev-list">
								{#each rows as c}
									<li class="ev-row">
										<div class="er-main">
											<span class="er-date">{c.date || '—'}</span>
											<span class="er-agency">{c.type}</span>
											{#if c.descriptor}<span class="er-desc">{c.descriptor}</span>{/if}
										</div>
										<div class="er-meta">
											<span>{c.status}</span>
										</div>
									</li>
								{/each}
							</ul>
							{#if dossier.complaints311.length > 6}
								<button type="button" class="more-btn" onclick={() => (showAllRows = !showAllRows)}>
									{showAllRows ? 'Show fewer' : `Show all ${dossier.complaints311.length} reports`}
								</button>
							{/if}
						{/if}
					{/if}
				</div>
			</section>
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
		padding-top: 18px;
		padding-bottom: 44px;
		display: flex;
		flex-direction: column;
		gap: 16px;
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

	.block-context-note {
		margin: -2px 0 2px;
		display: flex;
		align-items: center;
		gap: 7px;
		font-size: 12px;
		color: var(--muted);
		line-height: 1.35;
	}

	.bc-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex: none;
		background: var(--muted);
	}

	.block-context-note.tone-better .bc-dot {
		background: var(--green);
	}

	.block-context-note.tone-worse .bc-dot {
		background: var(--red);
	}

	.block-context-note.tone-mixed .bc-dot {
		background: var(--amber);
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

	.res-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		padding: 12px 16px;
	}

	.rs-left {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		min-width: 0;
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

	.rs-copy {
		font-size: 12.5px;
		color: var(--muted);
		line-height: 1.45;
	}

	.rs-copy strong {
		color: var(--ink);
		font-weight: 600;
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

	/* 1. Editorial 2-Column Hero */
	.hero-split {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 480px;
		grid-template-rows: auto 1fr;
		grid-template-areas:
			'head media'
			'details media';
		gap: 10px 20px;
		align-items: start;
	}

	.hero-header {
		grid-area: head;
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
	}

	.hero-details {
		grid-area: details;
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
	}

	.hero-media {
		grid-area: media;
		min-width: 0;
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
		padding: 12px 14px;
		background: var(--panel);
		border: 1px solid var(--rule);
		border-left: 3px solid var(--ink);
		border-radius: var(--radius-sm);
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.story-box p {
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

	.block-context-note.tone-slate .bc-dot {
		background: #475f78;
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

	.dropped-alert {
		padding: 8px 12px;
		background: var(--amber-bg);
		border: 1px solid #f0cfa0;
		border-radius: var(--radius-sm);
		font-size: 12px;
		color: #6b3f04;
	}

	.da-summary {
		display: flex;
		align-items: baseline;
		gap: 8px;
		cursor: pointer;
		list-style: none;
	}

	.da-summary::-webkit-details-marker {
		display: none;
	}

	.da-tag {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.05em;
		color: var(--amber);
	}

	.da-text {
		flex: 1;
		min-width: 0;
		line-height: 1.4;
	}

	.da-text strong {
		font-weight: 600;
		color: #4f2d02;
	}

	.da-why {
		color: #7c5218;
	}

	.da-toggle {
		flex: none;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--amber);
		white-space: nowrap;
	}

	.da-body {
		margin-top: 8px;
		padding-top: 8px;
		border-top: 1px solid rgba(212, 160, 82, 0.38);
		display: flex;
		flex-direction: column;
		gap: 7px;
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
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 10px 16px;
		padding: 10px 0;
		border-top: 1px solid var(--rule);
		border-bottom: 1px solid var(--rule);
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

	.ext-links {
		display: flex;
		flex-wrap: wrap;
		gap: 14px;
		margin-top: 2px;
	}

	.ext-links a {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		color: var(--muted);
		text-decoration: none;
	}

	.ext-links a:hover {
		color: var(--accent);
	}

	/* 2. Visual Storefront Occupancy & Trajectory Chart */
	.timeline-card {
		padding: 14px 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.tl-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.tl-title-wrap {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.tl-verdict {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 8px;
		font-size: 12.5px;
		color: var(--ink-soft);
	}

	.tl-verdict strong {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 700;
	}

	.tl-verdict.tone-better strong {
		color: var(--green);
	}

	.tl-verdict.tone-worse strong {
		color: var(--red);
	}

	.tl-verdict.tone-chronic strong {
		color: #8f1422;
	}

	.tl-verdict.tone-steady strong {
		color: var(--ink);
	}

	.tl-legend {
		display: inline-flex;
		align-items: center;
		gap: 12px;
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

	.sw.none {
		background: #e2e2dc;
	}

	.occ-chart {
		display: grid;
		grid-template-columns: repeat(var(--occ-cols, 7), minmax(0, 1fr));
		gap: 8px;
		padding: 10px 10px 8px;
		background: var(--page);
		border: 1px solid var(--rule);
		border-radius: var(--radius-sm);
	}

	.occ-col {
		border: 1px solid transparent;
		background: transparent;
		padding: 6px 4px 5px;
		border-radius: 5px;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		min-width: 0;
		transition: background 0.1s ease, border-color 0.1s ease;
	}

	.occ-col:hover,
	.occ-col.active {
		background: var(--panel);
		border-color: var(--line);
	}

	.occ-col.drawer-open {
		background: var(--panel);
		border-color: var(--ink);
	}

	.year-inspector-wrap {
		display: flex;
		flex-direction: column;
		border-radius: var(--radius-sm);
		border: 1px solid var(--rule);
		background: var(--page);
		overflow: hidden;
	}

	.year-inspector {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 10px;
		padding: 8px 11px;
		font-size: 12px;
	}

	.yi-yr {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 700;
		color: var(--ink);
		padding-right: 8px;
		border-right: 1px solid var(--line);
	}

	.yi-summary {
		font-weight: 600;
		color: var(--ink);
	}

	.yi-summary.muted {
		font-weight: 400;
		color: var(--muted);
	}

	.yi-units {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		align-items: center;
	}

	.yi-chip {
		border: 1px solid transparent;
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 7px;
		border-radius: 4px;
		background: var(--green-bg);
		color: var(--green);
	}

	.yi-chip.clickable {
		cursor: pointer;
		transition: border-color 0.1s ease, filter 0.1s ease;
	}

	.yi-chip.clickable:hover {
		border-color: currentColor;
	}

	.yi-chip.selected {
		border-color: var(--ink);
		box-shadow: 0 0 0 1px var(--ink);
	}

	.yi-chip.vac {
		background: var(--red-bg);
		color: var(--red);
	}

	.yi-chip em {
		font-style: normal;
		opacity: 0.85;
	}

	.yi-more-btn {
		border: 1px solid var(--rule);
		background: var(--panel);
		border-radius: 4px;
		padding: 2px 7px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 500;
		color: var(--ink-soft);
		cursor: pointer;
		transition: border-color 0.1s ease, color 0.1s ease;
	}

	.yi-more-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	/* Inline Unit Breakdown Drawer (opens when clicking red/green unit bars or inspector chips) */
	.unit-drawer {
		border-top: 1px solid var(--rule);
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

	.occ-ratio {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--muted);
		white-space: nowrap;
	}

	.occ-col.state-open .occ-ratio {
		color: var(--green);
	}

	.occ-col.state-vacant .occ-ratio {
		color: var(--red);
	}

	.occ-col.state-mixed .occ-ratio {
		color: var(--ink);
	}

	.occ-stage {
		width: 100%;
		height: 66px;
		display: flex;
		align-items: flex-end;
		justify-content: center;
		padding-bottom: 4px;
		border-bottom: 1.5px solid var(--line);
	}

	.unit-stack {
		width: min(56px, 82%);
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.u-blk {
		width: 100%;
		border: 0;
		padding: 0;
		border-radius: 3px;
		display: block;
		cursor: pointer;
		transition: transform 0.1s ease, box-shadow 0.1s ease;
	}

	.u-blk:hover {
		transform: scaleX(1.06);
		box-shadow: 0 0 0 1.5px var(--ink);
		position: relative;
		z-index: 2;
	}

	.u-blk.selected {
		box-shadow: 0 0 0 2px var(--ink);
		position: relative;
		z-index: 3;
	}

	.u-blk.occ,
	.pb-occ {
		background: #1b8057;
	}

	.u-blk.vac,
	.pb-vac {
		background: repeating-linear-gradient(
			-45deg,
			#d9381e 0px,
			#d9381e 3px,
			#b42318 3px,
			#b42318 5.5px
		);
	}

	.prop-bar {
		width: min(56px, 82%);
		border-radius: 3px;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	.pb-vac,
	.pb-occ {
		width: 100%;
		border: 0;
		padding: 0;
		display: block;
		cursor: pointer;
		transition: filter 0.1s ease;
	}

	.pb-vac:hover,
	.pb-occ:hover {
		filter: brightness(1.12);
	}

	.u-empty {
		width: min(56px, 82%);
		height: 12px;
		border: 1px dashed #d4d4ce;
		border-radius: 3px;
		background: transparent;
	}

	.u-empty.dropped {
		border-color: #d97706;
		background: var(--amber-bg);
	}

	.occ-foot {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
		width: 100%;
		min-width: 0;
	}

	.occ-yr {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 700;
		color: var(--ink);
	}

	.occ-sub {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted);
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: center;
	}

	/* 3. Compact Tabbed Evidence Panel */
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

	@media (max-width: 960px) {
		.hero-split {
			grid-template-columns: 1fr;
			grid-template-rows: auto;
			grid-template-areas:
				'head'
				'media'
				'details';
			gap: 12px;
		}
		.loading-hero {
			grid-template-columns: 1fr;
		}
		.occ-chart {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 6px;
		}
		.ev-row {
			flex-direction: column;
			gap: 3px;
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

	.notable-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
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

	@media (max-width: 640px) {
		.mini-specs {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 10px 14px;
		}
		.occ-ratio {
			font-size: 9.5px;
			max-width: 100%;
			overflow: hidden;
			text-overflow: ellipsis;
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
