<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import type { PageData } from './$types';
	import type {
		ClusterProps,
		DealTapeKind,
		DealTapeResponse,
		DevelopmentRadarKind,
		DevelopmentRadarResponse,
		DiningHonorItem,
		DiningRadarApiResponse,
		DiningRadarItem
	} from '$lib/types';
	import type { LivePulseResponse, PulsePointProps } from '$lib/server/pulseIndex';
	import type { VerifiedChangeEvent } from '$lib/server/changeLog';
	import { deltaPts, deltaTone, numFmt, pct, signedNum } from '$lib/format';
	import { formatCompactMoney } from '$lib/landlordPortfolio';
	import { computeCurrentCityState } from '$lib/currentCityState';
	import { getLivePeriodLabels } from '$lib/currentVacancy';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import {
		getClusterShard,
		rememberBlockRoute,
		rememberBuildingRoute,
		warmBuilding,
		warmClusterShard,
		warmResidential
	} from '$lib/clientCache';
	import { blockHref, buildingHref, clusterHref } from '$lib/urls';
	import { cachedListingPhotoSrc } from '$lib/listingPhotoUrl';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();

	const pulse = $derived(liveSignals.livePulse);
	const cityState = $derived(computeCurrentCityState(data.clustersData, pulse));
	const cityRate = $derived(cityState.currentRate);
	const dofYear = $derived(cityState.dofYear);
	const liveLabels = $derived(getLivePeriodLabels(dofYear));

	const clusterById = $derived.by(() => {
		const m = new Map<string, ClusterProps>();
		for (const f of data.clustersData.clusters.features) {
			m.set(f.properties.id, f.properties);
		}
		return m;
	});

	let recentChanges = $state<VerifiedChangeEvent[]>([]);
	let loading = $derived(!liveSignals.loadedPulse);

	type ViewMode = 'all' | 'deals' | 'development' | 'dining' | 'leases';
	type DiningLane = 'just_opened' | 'liquor_pending' | 'honors' | 'buildout' | 'all_radar';
	type HonorTierFilter = 'all' | 'stars' | 'bib' | 'beard';
	type KindFilter = 'all' | 'reopened' | 'closed' | 'redev' | 'opening' | 'buildout';
	type DateFilter = 'all' | '30d' | '90d';
	type CorridorMode = 'active' | 'up' | 'down';

	type LeaseFilter = 'all' | 'priced' | 'vented' | 'under10k' | 'price_drop' | 'window_signs' | 'coming_soon';

	let viewMode = $state<ViewMode>('all');
	let diningLane = $state<DiningLane>('just_opened');
	let honorTierFilter = $state<HonorTierFilter>('all');
	let onlyWithHistory = $state(false);
	let leaseFilter = $state<LeaseFilter>('all');
	let diningData = $state<DiningRadarApiResponse | null>(null);
	let diningLoading = $state(false);
	let diningError = $state('');

	let dealsData = $state<DealTapeResponse | null>(null);
	let dealsLoading = $state(false);
	let dealsError = $state('');
	let dealKindFilter = $state<'all' | DealTapeKind>('all');

	let devData = $state<DevelopmentRadarResponse | null>(null);
	let devLoading = $state(false);
	let devError = $state('');
	let devKindFilter = $state<'all' | DevelopmentRadarKind>('all');

	let kindFilter = $state<KindFilter>('all');
	let dateFilter = $state<DateFilter>('all');
	let corridorMode = $state<CorridorMode>('active');
	let boroFilter = $state<string>('All');
	let search = $state('');
	let showCount = $state(40);

	// Seamless Facebook-style infinite scroll: automatically loads the next batch ~480px before reaching the bottom.
	// Wrapped in {#key showCount} at each sentinel so fast scrolling keeps streaming smoothly without ever stalling.
	function infiniteSentinel(node: HTMLElement, step = 40) {
		if (typeof IntersectionObserver === 'undefined') return {};
		const io = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					io.disconnect();
					showCount += step;
				}
			},
			{ rootMargin: '480px 0px' }
		);
		io.observe(node);
		return {
			destroy() {
				io.disconnect();
			}
		};
	}

	async function ensureDiningRadar() {
		if (diningData || diningLoading) return;
		diningLoading = true;
		diningError = '';
		try {
			const res = await fetch('/api/dining-radar');
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			diningData = (await res.json()) as DiningRadarApiResponse;
		} catch {
			diningError = 'Could not load Dining Radar data.';
		} finally {
			diningLoading = false;
		}
	}

	async function ensureDealsTape() {
		if (dealsData || dealsLoading) return;
		dealsLoading = true;
		dealsError = '';
		try {
			const res = await fetch('/api/deals-tape');
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			dealsData = (await res.json()) as DealTapeResponse;
		} catch {
			dealsError = 'Could not load NYC Deal Tape.';
		} finally {
			dealsLoading = false;
		}
	}

	async function ensureDevRadar() {
		if (devData || devLoading) return;
		devLoading = true;
		devError = '';
		try {
			const res = await fetch('/api/development-radar');
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			devData = (await res.json()) as DevelopmentRadarResponse;
		} catch {
			devError = 'Could not load Development Radar.';
		} finally {
			devLoading = false;
		}
	}

	const filteredDeals = $derived.by(() => {
		const list = dealsData?.deals ?? [];
		const q = search.trim().toLowerCase();
		return list.filter((d) => {
			if (dealKindFilter !== 'all' && d.kind !== dealKindFilter) return false;
			if (boroFilter !== 'All' && d.borough !== boroFilter) return false;
			if (q) {
				const hay = `${d.address} ${d.borough} ${d.assetClassLabel} ${d.party1 || ''} ${d.party2 || ''} ${d.normalizedLender || ''}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	});

	const filteredDevItems = $derived.by(() => {
		const list = devData?.items ?? [];
		const q = search.trim().toLowerCase();
		return list.filter((it) => {
			if (devKindFilter !== 'all' && it.kind !== devKindFilter) return false;
			if (boroFilter !== 'All' && it.borough !== boroFilter) return false;
			if (q) {
				const hay = `${it.title} ${it.subtitle} ${it.borough} ${it.kindLabel} ${it.applicantOrOwner || ''}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	});

	function syncLeaseUrlParams() {
		if (typeof window === 'undefined' || viewMode !== 'leases') return;
		const u = new URL(window.location.href);
		u.searchParams.set('view', 'leases');
		if (leaseFilter !== 'all') u.searchParams.set('filter', leaseFilter);
		else u.searchParams.delete('filter');
		if (boroFilter !== 'All') u.searchParams.set('borough', boroFilter);
		else u.searchParams.delete('borough');
		if (search.trim()) u.searchParams.set('q', search.trim());
		else u.searchParams.delete('q');
		void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
	}

	function setViewMode(next: ViewMode) {
		viewMode = next;
		showCount = 40;
		if (next === 'dining') {
			untrack(() => ensureDiningRadar());
		} else if (next === 'deals') {
			untrack(() => ensureDealsTape());
		} else if (next === 'development') {
			untrack(() => ensureDevRadar());
		} else if (next === 'leases') {
			untrack(() => {
				void liveSignals.ensureListings();
				void liveSignals.ensureClosings();
				void liveSignals.ensureLiveReconciliations();
			});
		}
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (next !== 'all') u.searchParams.set('view', next);
			else u.searchParams.delete('view');
			if (next !== 'leases') {
				u.searchParams.delete('filter');
				u.searchParams.delete('borough');
				u.searchParams.delete('q');
			}
			if (next !== 'dining') {
				u.searchParams.delete('lane');
				u.searchParams.delete('tier');
			}
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
	}

	function setDiningLane(next: DiningLane, tier?: HonorTierFilter) {
		diningLane = next;
		if (tier !== undefined) honorTierFilter = tier;
		showCount = 40;
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			u.searchParams.set('view', 'dining');
			if (next !== 'just_opened') u.searchParams.set('lane', next);
			else u.searchParams.delete('lane');
			if (next === 'honors' && honorTierFilter !== 'all') {
				u.searchParams.set('tier', honorTierFilter);
			} else {
				u.searchParams.delete('tier');
			}
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
	}

	function setHonorTier(next: HonorTierFilter) {
		honorTierFilter = next;
		showCount = 40;
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			u.searchParams.set('view', 'dining');
			u.searchParams.set('lane', 'honors');
			if (next !== 'all') u.searchParams.set('tier', next);
			else u.searchParams.delete('tier');
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
	}

	function formatMichelinBadge(h: DiningHonorItem): string {
		if (h.michelin === '3-star') return '★★★ Michelin';
		if (h.michelin === '2-star') return '★★ Michelin';
		if (h.michelin === '1-star') return '★ Michelin';
		if (h.michelin === 'bib-gourmand') return 'Bib Gourmand';
		if (h.jamesBeardYear) return `James Beard '${String(h.jamesBeardYear).slice(-2)}`;
		return 'James Beard';
	}

	function buildingHrefForTenant(
		bbl: string,
		address?: string | null,
		name?: string | null
	): string {
		return buildingHref(bbl, { address, tenant: name });
	}

	function clusterUrlForId(cid: string, fallbackName?: string | null): string {
		const c = clusterById.get(cid);
		return clusterHref(c ?? { id: cid, name: fallbackName || undefined });
	}

	async function openPulseBlock(cid: string, sid: string) {
		const shard = await getClusterShard(cid);
		const seg = shard?.segmentDetails?.[sid] ?? shard?.segments?.find((x) => x.id === sid);
		if (shard && seg) {
			rememberBlockRoute(shard.cluster.borough, seg.streetName, seg.between, cid, sid);
			await goto(
				blockHref({
					borough: shard.cluster.borough,
					streetName: seg.streetName,
					between: seg.between
				})
			);
			return;
		}
		await goto(clusterUrlForId(cid));
	}

	const BOROUGHS = ['All', 'Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'];
	const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

	function formatShortDate(iso?: string): string {
		if (!iso) return '';
		const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return iso.slice(0, 10);
		const mo = parseInt(m[2], 10) - 1;
		const day = parseInt(m[3], 10);
		return mo >= 0 && mo < 12 ? `${MONTHS[mo]} ${day}, ${m[1]}` : `${m[1]}-${m[2]}-${m[3]}`;
	}

	function parseIsoUtcMs(iso?: string): number {
		if (!iso) return 0;
		const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return 0;
		return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
	}

	// Reactively sync ?view=, ?lane=, and ?tier= changes (including client-side navigation & Back/Forward)
	$effect(() => {
		const qView = $page.url.searchParams.get('view');
		const qLane = $page.url.searchParams.get('lane');
		const qTier = $page.url.searchParams.get('tier');
		if (qView === 'deals') {
			viewMode = 'deals';
			untrack(() => ensureDealsTape());
		} else if (qView === 'development') {
			viewMode = 'development';
			untrack(() => ensureDevRadar());
		} else if (qView === 'dining') {
			viewMode = 'dining';
			if (
				qLane === 'just_opened' ||
				qLane === 'liquor_pending' ||
				qLane === 'honors' ||
				qLane === 'buildout' ||
				qLane === 'all_radar'
			) {
				diningLane = qLane;
			}
			if (qTier === 'stars' || qTier === 'bib' || qTier === 'beard' || qTier === 'all') {
				honorTierFilter = qTier;
			}
			untrack(() => ensureDiningRadar());
		} else if (qView === 'leases') {
			viewMode = 'leases';
			const qFilter = $page.url.searchParams.get('filter');
			if (
				qFilter === 'priced' ||
				qFilter === 'vented' ||
				qFilter === 'under10k' ||
				qFilter === 'price_drop' ||
				qFilter === 'window_signs' ||
				qFilter === 'coming_soon' ||
				qFilter === 'all'
			) {
				leaseFilter = qFilter;
			}
			const qBoro = $page.url.searchParams.get('borough');
			if (qBoro && BOROUGHS.includes(qBoro)) {
				boroFilter = qBoro;
			}
			const qSearch = $page.url.searchParams.get('q');
			if (qSearch !== null && qSearch !== untrack(() => search)) {
				search = qSearch;
			}
			untrack(() => {
				void liveSignals.ensureListings();
				void liveSignals.ensureClosings();
				void liveSignals.ensureLiveReconciliations();
			});
		} else {
			viewMode = 'all';
		}
	});

	onMount(async () => {
		const [, , changesRes] = await Promise.all([
			liveSignals.ensurePulse(),
			liveSignals.ensureListings(),
			fetch('/api/daily-changes?hours=720')
				.then((r) => (r.ok ? (r.json() as Promise<{ events?: VerifiedChangeEvent[] }>) : null))
				.catch(() => null)
		]);
		recentChanges = changesRes?.events ?? [];
	});

	const allPreScannedLeases = $derived.by(() => {
		const byBbl = liveSignals.listings?.byBbl ?? {};
		const recs = liveSignals.liveReconciliations;
		return Object.values(byBbl)
			.filter((ls) => {
				const rec = recs[ls.bbl];
				if (!rec) return true;
				if (rec.status === 'demolished' || rec.status === 'redevelopment') return false;
				// If a storefront was verified reopened AFTER this listing was last observed, drop it
				if (rec.status === 'reopened' && rec.verifiedAt && ls.discoveredAt && rec.verifiedAt > ls.discoveredAt) {
					return false;
				}
				return true;
			})
			.sort((a, b) => {
				const pa = a.monthlyRentUsd || a.annualPerSqftUsd || a.askingRent ? 2 : a.photoUrl ? 1 : 0;
				const pb = b.monthlyRentUsd || b.annualPerSqftUsd || b.askingRent ? 2 : b.photoUrl ? 1 : 0;
				if (pb !== pa) return pb - pa;
				return (b.discoveredAt || '').localeCompare(a.discoveredAt || '');
			});
	});

	// Base borough + search filter (so filter pill counts update dynamically!)
	const baseFilteredLeases = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return allPreScannedLeases.filter((ls) => {
			if (boroFilter !== 'All' && ls.borough !== boroFilter) return false;
			if (q) {
				const cName = ls.clusterId ? clusterById.get(ls.clusterId)?.name || '' : '';
				const hay = `${ls.address} ${ls.borough || ''} ${cName} ${ls.broker || ''} ${ls.askingRent || ''} ${ls.snippet}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	});

	const filteredWindowSigns = $derived.by(() => {
		const q = search.trim().toLowerCase();
		const activeByBbl = liveSignals.listings?.byBbl ?? {};
		return Object.values(liveSignals.windowSigns)
			.filter((ws) => {
				if (activeByBbl[ws.bbl]) return false; // only unlisted pocket spaces
				if (boroFilter !== 'All' && ws.borough !== boroFilter) return false;
				if (q) {
					const cName = ws.clusterId ? clusterById.get(ws.clusterId)?.name || '' : '';
					const hay = `${ws.address || ''} ${ws.borough || ''} ${cName} ${ws.signageText}`.toLowerCase();
					if (!hay.includes(q)) return false;
				}
				return true;
			})
			.sort((a, b) => (b.captureDate || b.observedAt || '').localeCompare(a.captureDate || a.observedAt || ''));
	});

	const filteredComingSoon = $derived.by(() => {
		const q = search.trim().toLowerCase();
		const activeByBbl = liveSignals.listings?.byBbl ?? {};
		const pts = pulse?.points?.features ?? [];
		const out: Array<{
			bbl: string;
			address: string;
			borough: string;
			clusterName: string;
			label: string;
			detail: string;
			date: string;
			isEviction: boolean;
		}> = [];
		const seen = new Set<string>();
		for (const f of pts) {
			const p = f.properties;
			if (!p || p.kind !== 'closed' || !p.bbl || seen.has(p.bbl) || activeByBbl[p.bbl]) continue;
			const cl = p.cid ? clusterById.get(p.cid) : null;
			const borough = cl?.borough || 'NYC';
			const clusterName = cl?.name || '';
			if (boroFilter !== 'All' && borough !== boroFilter) continue;
			if (q) {
				const hay = `${p.address} ${borough} ${clusterName} ${p.label} ${p.detail}`.toLowerCase();
				if (!hay.includes(q)) continue;
			}
			seen.add(p.bbl);
			out.push({
				bbl: p.bbl,
				address: p.address,
				borough,
				clusterName,
				label: p.label,
				detail: p.detail,
				date: p.date || '',
				isEviction: /evict/i.test(p.label)
			});
		}
		return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
	});

	const leaseFilterCounts = $derived.by(() => {
		let priced = 0;
		let vented = 0;
		let under10k = 0;
		let priceDrop = 0;
		for (const ls of baseFilteredLeases) {
			if (ls.askingRent || ls.monthlyRentUsd || ls.annualPerSqftUsd) priced++;
			if (ls.ventedForFood === true) vented++;
			if (ls.monthlyRentUsd && ls.monthlyRentUsd <= 10000) under10k++;
			if (ls.priceDropPct != null && ls.priceDropPct <= -3) priceDrop++;
		}
		return {
			all: baseFilteredLeases.length,
			priced,
			vented,
			under10k,
			priceDrop,
			windowSigns: filteredWindowSigns.length,
			comingSoon: filteredComingSoon.length
		};
	});

	const filteredLeases = $derived.by(() => {
		return baseFilteredLeases.filter((ls) => {
			if (leaseFilter === 'priced') {
				return Boolean(ls.askingRent || ls.monthlyRentUsd || ls.annualPerSqftUsd);
			}
			if (leaseFilter === 'vented') {
				return ls.ventedForFood === true;
			}
			if (leaseFilter === 'under10k') {
				return Boolean(ls.monthlyRentUsd && ls.monthlyRentUsd <= 10000);
			}
			if (leaseFilter === 'price_drop') {
				return Boolean(ls.priceDropPct != null && ls.priceDropPct <= -3);
			}
			return true;
		});
	});

	const topLeaseCorridors = $derived.by(() => {
		const stats = liveSignals.listings?.clusterStats ?? {};
		return Object.entries(stats)
			.map(([cid, st]) => ({
				cid,
				cluster: clusterById.get(cid),
				...st
			}))
			.filter((x) => {
				if (!x.cluster || x.count <= 0) return false;
				if (boroFilter !== 'All' && x.cluster.borough !== boroFilter) return false;
				return true;
			})
			.sort((a, b) => b.count - a.count || (b.medianPsf ?? 0) - (a.medianPsf ?? 0))
			.slice(0, 12);
	});

	const filteredDiningRadar = $derived.by<DiningRadarItem[]>(() => {
		if (!diningData || diningLane === 'honors') return [];
		const q = search.trim().toLowerCase();
		return diningData.radar.items.filter((it) => {
			if (diningLane !== 'all_radar' && it.stage !== diningLane) return false;
			if (onlyWithHistory && !it.previousTenant) return false;
			if (boroFilter !== 'All' && it.borough !== boroFilter) return false;
			if (q) {
				const hay = `${it.name} ${it.cuisine || ''} ${it.licenseType || ''} ${it.address} ${it.clusterName} ${it.previousTenant || ''} ${it.detail}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	});

	const honorTierCounts = $derived.by(() => {
		const items = diningData?.honors.items ?? [];
		const scoped = boroFilter === 'All' ? items : items.filter((h) => h.borough === boroFilter);
		let stars = 0;
		let bib = 0;
		let beard = 0;
		for (const h of scoped) {
			if (h.michelin === '3-star' || h.michelin === '2-star' || h.michelin === '1-star') stars++;
			if (h.michelin === 'bib-gourmand') bib++;
			if (h.jamesBeard) beard++;
		}
		return { all: scoped.length, stars, bib, beard };
	});

	const filteredHonors = $derived.by<DiningHonorItem[]>(() => {
		if (!diningData || diningLane !== 'honors') return [];
		const q = search.trim().toLowerCase();
		return diningData.honors.items.filter((h) => {
			if (boroFilter !== 'All' && h.borough !== boroFilter) return false;
			if (honorTierFilter === 'stars') {
				if (h.michelin !== '3-star' && h.michelin !== '2-star' && h.michelin !== '1-star') return false;
			} else if (honorTierFilter === 'bib') {
				if (h.michelin !== 'bib-gourmand') return false;
			} else if (honorTierFilter === 'beard') {
				if (!h.jamesBeard) return false;
			}
			if (q) {
				const hay = `${h.name} ${h.cuisine} ${h.address} ${h.clusterName} ${h.michelin || ''} ${h.jamesBeard || ''}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	});

	const buzzingDiningCorridors = $derived.by(() => {
		if (!diningData) return [];
		const list = diningData.radar.topCorridors;
		if (boroFilter === 'All') return list.slice(0, 12);
		return list.filter((c) => c.borough === boroFilter).slice(0, 12);
	});

	const allSites = $derived.by(() => {
		if (!pulse) return [];
		const prio: Record<PulsePointProps['kind'], number> = {
			reopened: 5,
			closed: 4,
			redev: 3,
			opening: 2,
			buildout: 1
		};
		return pulse.points.features
			.map((f) => {
				const p = f.properties;
				const c = clusterById.get(p.cid);
				return {
					...p,
					dateMs: parseIsoUtcMs(p.date),
					borough: c?.borough || 'NYC',
					clusterName: c?.name || p.cid
				};
			})
			.sort(
				(a, b) =>
					b.dateMs - a.dateMs || prio[b.kind] - prio[a.kind] || a.address.localeCompare(b.address)
			);
	});

	const anchorDateMs = $derived.by(() => {
		const idxMs = parseIsoUtcMs(pulse?.indexUpdatedAt);
		const maxSiteMs = allSites.length > 0 ? allSites[0].dateMs : 0;
		return Math.max(idxMs, maxSiteMs);
	});

	const updatedLabel = $derived(
		formatShortDate(pulse?.indexUpdatedAt || pulse?.generatedAt)
	);

	const filteredSites = $derived.by(() => {
		const q = search.trim().toLowerCase();
		const cutoffMs =
			dateFilter === '30d' && anchorDateMs > 0
				? anchorDateMs - 30 * 86400 * 1000
				: dateFilter === '90d' && anchorDateMs > 0
					? anchorDateMs - 90 * 86400 * 1000
					: 0;
		return allSites.filter((s) => {
			if (kindFilter !== 'all' && s.kind !== kindFilter) return false;
			if (cutoffMs > 0 && (!s.dateMs || s.dateMs < cutoffMs)) return false;
			if (boroFilter !== 'All' && s.borough !== boroFilter) return false;
			if (
				q &&
				!`${s.label} ${s.address} ${s.clusterName} ${s.detail}`.toLowerCase().includes(q)
			) {
				return false;
			}
			return true;
		});
	});

	const topCorridors = $derived.by(() => {
		if (!pulse) return [];
		const list = Object.entries(pulse.byCluster)
			.map(([cid, summary]) => ({
				cid,
				cluster: clusterById.get(cid),
				adj: cityState.byCluster[cid] ?? null,
				net: summary.reopened - summary.closed,
				...summary
			}))
			.filter((x) => Boolean(x.cluster));
		if (corridorMode === 'up') {
			return list
				.filter((x) => x.net > 0)
				.sort((a, b) => b.net - a.net || b.reopened - a.reopened || b.total - a.total)
				.slice(0, 12);
		}
		if (corridorMode === 'down') {
			return list
				.filter((x) => x.net < 0)
				.sort((a, b) => a.net - b.net || b.closed - a.closed || b.total - a.total)
				.slice(0, 12);
		}
		return list
			.sort((a, b) => b.total - a.total || b.reopened - a.reopened)
			.slice(0, 12);
	});
</script>

<svelte:head>
	<title>Live Pulse — What’s Changing Now | NYC Storefront Vacancy</title>
	<meta name="description" content="Every DOF-vacant NYC storefront showing 2026 reopenings, liquor/restaurant filings, buildout permits, and redevelopments." />
	<meta property="og:url" content="https://nycstorefront.com/pulse" />
	<meta property="og:title" content="NYC Live Pulse — What’s Opening & Reopening Now" />
	<meta property="og:description" content="Every DOF-vacant NYC storefront showing 2026 reopenings, liquor/restaurant filings, buildout permits, and redevelopments." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="NYC Live Pulse — What’s Opening & Reopening Now" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Pulse" />

	<main class="pulse-wrap">
		<header class="pulse-head surface">
			<div class="ph-top">
				<div>
					<span class="kicker">
						{#if viewMode === 'deals'}
							NYC Real Estate Deal Tape · ACRIS Recorded Sales, Refis, Foreclosures &amp; Air Rights
						{:else if viewMode === 'development'}
							NYC Development Radar · DCP ZAP/ULURP, DOB New Builds, Conversions &amp; Air Rights
						{:else if viewMode === 'dining'}
							NYC Dining Radar · Public Municipal Permits &amp; Honors
						{:else if viewMode === 'leases'}
							NYC Retail Leases · Commercial Broker Portals
						{:else}
							NYC Live Pulse · Since DOF {dofYear}{updatedLabel ? ` · Updated ${updatedLabel}` : ''}
						{/if}
					</span>
					<h1>
						{#if viewMode === 'deals'}
							Latest NYC property sales, refinancings &amp; distress
						{:else if viewMode === 'development'}
							Rezonings, new towers, conversions &amp; air rights
						{:else if viewMode === 'dining'}
							Restaurants opening soon, just opened &amp; honored
						{:else if viewMode === 'leases'}
							Active NYC retail storefronts for lease right now
						{:else}
							What’s opening, closing &amp; redeveloping right now
						{/if}
					</h1>
					<p class="ph-sub">
						{#if viewMode === 'deals'}
							Live citywide ACRIS tape across multifamily, office, retail, condos, and land — CEMA-deduplicated with clickable buildings, owners, and NYC lender portfolios.
						{:else if viewMode === 'development'}
							Active NYC Planning ULURP rezonings, DOB NOW new-building and demolition filings, commercial-to-residential conversions, and recorded ACRIS air-rights transfers.
						{:else if viewMode === 'dining'}
							Early restaurant openings tracked from NYC DOHMH permits and NYS liquor license filings —
							paired with what used to be in each room, plus official Michelin Guide NYC &amp; James Beard
							winners.
						{:else if viewMode === 'leases'}
							Active ground-floor retail spaces for lease across NYC — click any storefront to inspect
							asking rent, interior photos, broker contacts, and vacancy history.
						{:else}
							Post-{dofYear} storefront turnover across NYC’s commercial corridors — verified reopenings,
							City Marshal commercial evictions, restaurant &amp; bar closures, opening filings, and
							redevelopments.
						{/if}
					</p>
				</div>
				<div class="view-switch" role="tablist" aria-label="Pulse feed lens">
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'all'}
						class:active={viewMode === 'all'}
						onclick={() => setViewMode('all')}
					>
						Storefronts
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'deals'}
						class:active={viewMode === 'deals'}
						onclick={() => setViewMode('deals')}
					>
						Deals &amp; Debt
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'development'}
						class:active={viewMode === 'development'}
						onclick={() => setViewMode('development')}
					>
						Development
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'dining'}
						class:active={viewMode === 'dining'}
						onclick={() => setViewMode('dining')}
					>
						★ Dining
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'leases'}
						class:active={viewMode === 'leases'}
						onclick={() => setViewMode('leases')}
					>
						For Lease{#if allPreScannedLeases.length > 0}{' '}({numFmt(allPreScannedLeases.length)}){/if}
					</button>
				</div>
			</div>

			{#if viewMode === 'deals'}
				<div class="dining-kpi-strip">
					<div class="dk-card active" data-cite="acris">
						<span class="ib-kicker">Tracked Volume</span>
						<strong>{dealsData ? formatCompactMoney(dealsData.totalVolume) : '…'}</strong>
						<small>{dealsData ? `${numFmt(dealsData.totalDeals)} deduplicated deals` : 'Loading live ACRIS tape…'}</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Sales ($2M+)</span>
						<strong class="reopened">{dealsData ? numFmt(dealsData.counts.sale) : '…'}</strong>
						<small>Recorded NYC deeds</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Financings / Refis</span>
						<strong>{dealsData ? numFmt(dealsData.counts.financing) : '…'}</strong>
						<small>CEMA-deduplicated ($3M+)</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Foreclosures &amp; Air Rights</span>
						<strong>{dealsData ? `${dealsData.counts.foreclosure} LPNS · ${dealsData.counts.air_rights} air` : '…'}</strong>
						<small>Lis Pendens &amp; dev rights</small>
					</div>
				</div>
			{:else if viewMode === 'development'}
				<div class="dining-kpi-strip">
					<div class="dk-card active">
						<span class="ib-kicker">Active ULURP</span>
						<strong>{devData ? numFmt(devData.counts.ulurp) : '…'}</strong>
						<small>NYC Planning rezonings</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">New Buildings</span>
						<strong class="reopened">{devData ? numFmt(devData.counts.new_building) : '…'}</strong>
						<small>Latest DOB NOW NB filings</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Conversions</span>
						<strong>{devData ? numFmt(devData.counts.conversion) : '…'}</strong>
						<small>Alteration CO adding 5+ units</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Demos &amp; Air Rights</span>
						<strong>{devData ? `${devData.counts.demolition} demo · ${devData.counts.air_rights} air` : '…'}</strong>
						<small>Site prep &amp; ACRIS transfers</small>
					</div>
				</div>
			{:else if viewMode === 'leases'}
				<div class="dining-kpi-strip">
					<div class="dk-card active" data-cite="context_listings" data-cite-field="Active NYC retail broker listings">
						<span class="ib-kicker">Active Retail Leases</span>
						<strong>{numFmt(allPreScannedLeases.length)}</strong>
						<small>Matched to NYC storefronts</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">With Asking Rent</span>
						<strong class="reopened">{numFmt(liveSignals.listings?.withRentCount ?? 0)}</strong>
						<small>Monthly rent or $/SF/yr stated</small>
					</div>
					<div class="dk-card">
						<span class="ib-kicker">Corridors Covered</span>
						<strong>{numFmt(Object.keys(liveSignals.listings?.clusterStats ?? {}).length)}</strong>
						<small>Across NYC commercial clusters</small>
					</div>
				</div>
			{:else if viewMode === 'dining'}
				{#if diningData}
					<div class="dining-kpi-strip">
						<button
							type="button"
							class="dk-card"
							class:active={diningLane === 'just_opened'}
							data-cite="dining_radar"
							data-cite-field="New DOHMH permits & active NYS SLA licenses"
							onclick={() => setDiningLane('just_opened')}
						>
							<span class="ib-kicker">Just Opened</span>
							<strong class="reopened">{numFmt(diningData.radar.totals.justOpened)}</strong>
							<small>New health permits &amp; SLA active</small>
						</button>
						<button
							type="button"
							class="dk-card"
							class:active={diningLane === 'liquor_pending'}
							data-cite="sla"
							data-cite-field="Pending NYS SLA liquor applications"
							onclick={() => setDiningLane('liquor_pending')}
						>
							<span class="ib-kicker">Liquor License Pending</span>
							<strong class="pending">{numFmt(diningData.radar.totals.liquorPending)}</strong>
							<small>2–6 months before opening</small>
						</button>
						<button
							type="button"
							class="dk-card"
							class:active={diningLane === 'honors'}
							data-cite="dining_honors"
							data-cite-field="Michelin Guide NYC & James Beard Awards"
							onclick={() => setDiningLane('honors')}
						>
							<span class="ib-kicker">Michelin &amp; James Beard</span>
							<strong class="honor">{numFmt(diningData.honors.total)}</strong>
							<small>{diningData.honors.michelinCount} Michelin · {diningData.honors.jamesBeardCount} Beard</small>
						</button>
						<div class="dk-card is-static" data-cite="dohmh_inspections,sla_archive" data-cite-field="Matched predecessor restaurant in bay">
							<span class="ib-kicker">Room Lineage Matched</span>
							<strong>{numFmt(diningData.radar.totals.withHistory)}</strong>
							<small>Paired with prior restaurant in space</small>
						</div>
					</div>
				{/if}
			{:else if pulse}
				<!-- Unified Citywide Estimate Bridge: ties live 2026 events directly to the citywide vacancy % -->
				<div class="impact-bridge">
					<div class="ib-step" data-cite="dof_storefronts" data-cite-asof="DOF {dofYear}">
						<span class="ib-kicker">DOF {dofYear} Baseline</span>
						<strong>{pct(cityState.dofRate, 2)}</strong>
						<small>{numFmt(cityState.dofVacant)} empty</small>
					</div>
					<span class="ib-op" aria-hidden="true">→</span>
					<div class="ib-step" data-cite="live_vacancy_model" data-cite-field="Verified post-DOF openings & closures">
						<span class="ib-kicker">Verified {liveLabels.shortRange} Swing</span>
						<strong class={cityState.netOpenings >= 0 ? 'reopened' : 'closed'}>
							{signedNum(cityState.netOpenings)} net
						</strong>
						<small>{numFmt(cityState.reopened)} open · {numFmt(cityState.closed)} closed</small>
					</div>
					<span class="ib-op" aria-hidden="true">=</span>
					<div class="ib-step is-now" data-cite="live_vacancy_model" data-cite-formula="DOF {dofYear} baseline + verified {liveLabels.shortRange} net turnover">
						<span class="ib-kicker">Est. Current Vacancy</span>
						<strong>{pct(cityState.currentRate, 2)}</strong>
						<small class={deltaTone(cityState.rateDelta, 0.0002)}>
							{numFmt(cityState.currentVacant)} empty ({deltaPts(cityState.rateDelta, 2)})
						</small>
					</div>
					<div class="ib-step is-extra" data-cite="dob_permits,sla" data-cite-field="Active buildout, sign & liquor filings">
						<span class="ib-kicker">Pipeline</span>
						<strong class="filing">{numFmt(pulse.totals.filings)}</strong>
						<small>
							buildout/opening filings{#if pulse.totals.redev > 0} · {numFmt(pulse.totals.redev)} redev{/if}
						</small>
					</div>
				</div>

				<!-- Interactive Borough Turnover Strip (click any borough to filter the feed below!) -->
				<div class="boro-pulse-strip" role="group" aria-label="Filter feed by borough turnover">
					{#each cityState.byBorough as b (b.borough)}
						<button
							type="button"
							class="bp-cell"
							class:active={boroFilter === b.borough}
							onclick={() => {
								boroFilter = boroFilter === b.borough ? 'All' : b.borough;
								showCount = 40;
							}}
							title="Filter feed to {b.borough} ({pct(b.dofRate, 1)} DOF → {pct(b.currentRate, 1)} est. now)"
						>
							<div class="bpc-top">
								<strong>{b.borough === 'Staten Island' ? 'Staten Is.' : b.borough}</strong>
								<span class="bpc-rate">{pct(b.currentRate, 1)}</span>
							</div>
							<div class="bpc-nums">
								<span class="up">+{b.reopened}</span>
								<span class="down">−{b.closed}</span>
								<em class={b.netOpenings > 0 ? 'up' : b.netOpenings < 0 ? 'down' : ''}>
									({signedNum(b.netOpenings)})
								</em>
							</div>
						</button>
					{/each}
				</div>
			{/if}
		</header>

		{#if viewMode === 'all' && recentChanges.length > 0}
			<section class="changes-box surface">
				<div class="sec-head">
					<span class="kicker">Recently Verified Updates</span>
					<span class="sec-meta">{recentChanges.length} logged in the last 30 days</span>
				</div>
				<div class="ch-list">
					{#each recentChanges.slice(0, 6) as ev (ev.id)}
						<a href={ev.href} class="ch-row">
							<span class="badge kind-{ev.kind}">{ev.kind.replace('_', ' ')}</span>
							<strong>{ev.label}</strong>
							<span class="ch-addr">{ev.address} · {ev.borough}</span>
							<span class="ch-note">{ev.note}</span>
							<span class="ch-date">{ev.at.slice(0, 10)}</span>
						</a>
					{/each}
				</div>
			</section>
		{/if}

		{#if viewMode === 'deals'}
			<section class="feed-card surface">
				<div class="filters">
					<div class="pill-group" role="tablist" aria-label="Filter NYC real estate deals">
						<button
							type="button"
							role="tab"
							aria-selected={dealKindFilter === 'all'}
							class="fpill"
							class:active={dealKindFilter === 'all'}
							onclick={() => (dealKindFilter = 'all')}
						>
							All ({dealsData?.totalDeals ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={dealKindFilter === 'sale'}
							class="fpill"
							class:active={dealKindFilter === 'sale'}
							onclick={() => (dealKindFilter = 'sale')}
						>
							Sales ({dealsData?.counts.sale ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={dealKindFilter === 'financing'}
							class="fpill"
							class:active={dealKindFilter === 'financing'}
							onclick={() => (dealKindFilter = 'financing')}
						>
							Financings ({dealsData?.counts.financing ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={dealKindFilter === 'foreclosure'}
							class="fpill"
							class:active={dealKindFilter === 'foreclosure'}
							onclick={() => (dealKindFilter = 'foreclosure')}
						>
							Foreclosures ({dealsData?.counts.foreclosure ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={dealKindFilter === 'air_rights'}
							class="fpill"
							class:active={dealKindFilter === 'air_rights'}
							onclick={() => (dealKindFilter = 'air_rights')}
						>
							Air Rights ({dealsData?.counts.air_rights ?? 0})
						</button>
					</div>
					<div class="sub-filters">
						<div class="pill-group">
							{#each BOROUGHS as b (b)}
								<button
									type="button"
									class="fpill sm"
									class:active={boroFilter === b}
									onclick={() => (boroFilter = b)}
								>
									{b}
								</button>
							{/each}
						</div>
						<input
							type="search"
							class="filter-input"
							placeholder="Filter by address, asset class, owner, or lender…"
							bind:value={search}
						/>
					</div>
				</div>

				{#if dealsLoading}
					<div class="tape-empty">Loading live NYC ACRIS recordings across all 5 boroughs…</div>
				{:else if dealsError}
					<div class="tape-empty">{dealsError}</div>
				{:else if filteredDeals.length === 0}
					<div class="tape-empty">No recent ACRIS deals match these filters.</div>
				{:else}
					<div class="tape-list">
						{#each filteredDeals.slice(0, showCount) as d (d.documentId + ':' + d.bbl)}
							<div class="tape-row">
								<div class="tr-left">
									<span class="badge kind-{d.kind === 'sale' ? 'reopened' : d.kind === 'foreclosure' ? 'closed' : d.kind === 'air_rights' ? 'redev' : 'opening'}">{d.label}</span>
									<span class="tr-date">{d.date}</span>
								</div>
								<div class="tr-main">
									<div class="tr-top">
										<a
											href={d.buildingHref}
											class="tr-addr"
											onmouseenter={() => warmBuilding(d.bbl)}
										>
											{d.address}
										</a>
										<span class="tr-tag">{d.assetClassLabel}</span>
										<span class="tr-boro">{d.borough}</span>
									</div>
									<div class="tr-meta">
										{#if d.kind === 'financing' && d.normalizedLender && d.lenderSlug}
											<span>Lender: <a href="/lender/{d.lenderSlug}" class="tr-link">{d.normalizedLender} →</a></span>
										{:else if d.party2 && d.kind === 'sale'}
											<span>Buyer: <a href={d.landlordHref} class="tr-link">{d.party2}</a></span>
										{:else if d.party1}
											<span>Party: <a href={d.landlordHref} class="tr-link">{d.party1}</a></span>
										{/if}
										{#if d.bldgArea}
											<span>· {numFmt(d.bldgArea)} sq ft</span>
										{/if}
										{#if d.residentialUnits && d.residentialUnits > 0}
											<span>· {d.residentialUnits} units</span>
										{/if}
										{#if d.pricePerSqft}
											<span>· ${numFmt(d.pricePerSqft)}/sf</span>
										{/if}
									</div>
								</div>
								<div class="tr-amt">
									<strong>{d.amount ? formatCompactMoney(d.amount) : '—'}</strong>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</section>
		{:else if viewMode === 'development'}
			<section class="feed-card surface">
				<div class="filters">
					<div class="pill-group" role="tablist" aria-label="Filter NYC development filings">
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'all'}
							class="fpill"
							class:active={devKindFilter === 'all'}
							onclick={() => (devKindFilter = 'all')}
						>
							All ({devData?.items.length ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'ulurp'}
							class="fpill"
							class:active={devKindFilter === 'ulurp'}
							onclick={() => (devKindFilter = 'ulurp')}
						>
							ULURP Rezonings ({devData?.counts.ulurp ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'new_building'}
							class="fpill"
							class:active={devKindFilter === 'new_building'}
							onclick={() => (devKindFilter = 'new_building')}
						>
							New Buildings ({devData?.counts.new_building ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'conversion'}
							class="fpill"
							class:active={devKindFilter === 'conversion'}
							onclick={() => (devKindFilter = 'conversion')}
						>
							Conversions ({devData?.counts.conversion ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'demolition'}
							class="fpill"
							class:active={devKindFilter === 'demolition'}
							onclick={() => (devKindFilter = 'demolition')}
						>
							Demolitions ({devData?.counts.demolition ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={devKindFilter === 'air_rights'}
							class="fpill"
							class:active={devKindFilter === 'air_rights'}
							onclick={() => (devKindFilter = 'air_rights')}
						>
							Air Rights ({devData?.counts.air_rights ?? 0})
						</button>
					</div>
					<div class="sub-filters">
						<div class="pill-group">
							{#each BOROUGHS as b (b)}
								<button
									type="button"
									class="fpill sm"
									class:active={boroFilter === b}
									onclick={() => (boroFilter = b)}
								>
									{b}
								</button>
							{/each}
						</div>
						<input
							type="search"
							class="filter-input"
							placeholder="Filter by address, project, or applicant…"
							bind:value={search}
						/>
					</div>
				</div>

				{#if devLoading}
					<div class="tape-empty">Loading NYC Planning ULURP, DOB NOW new builds, conversions &amp; air rights…</div>
				{:else if devError}
					<div class="tape-empty">{devError}</div>
				{:else if filteredDevItems.length === 0}
					<div class="tape-empty">No development filings match these filters.</div>
				{:else}
					<div class="tape-list">
						{#each filteredDevItems.slice(0, showCount) as it (it.id)}
							<div class="tape-row">
								<div class="tr-left">
									<span class="badge kind-{it.kind === 'ulurp' ? 'redev' : it.kind === 'conversion' ? 'reopened' : it.kind === 'demolition' ? 'closed' : 'opening'}">{it.kindLabel}</span>
									<span class="tr-date">{it.date}</span>
								</div>
								<div class="tr-main">
									<div class="tr-top">
										{#if it.buildingHref}
											<a
												href={it.buildingHref}
												class="tr-addr"
												onmouseenter={() => it.bbl && warmBuilding(it.bbl)}
											>
												{it.title}
											</a>
										{:else if it.externalUrl}
											<a href={it.externalUrl} target="_blank" rel="noopener noreferrer" class="tr-addr">
												{it.title} ↗
											</a>
										{:else}
											<strong class="tr-addr">{it.title}</strong>
										{/if}
										<span class="tr-boro">{it.borough}</span>
									</div>
									<div class="tr-meta">
										<span>{it.subtitle}</span>
										{#if it.applicantOrOwner}
											<span>· {it.applicantOrOwner}</span>
										{/if}
										{#if it.externalUrl && it.buildingHref}
											<span>· <a href={it.externalUrl} target="_blank" rel="noopener noreferrer" class="tr-link">ZAP Filing ↗</a></span>
										{/if}
									</div>
								</div>
								<div class="tr-amt">
									{#if it.metricBadge}
										<span class="tr-tag">{it.metricBadge}</span>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</section>
		{:else if viewMode === 'leases'}
			<div class="pulse-grid">
				<section class="feed-card surface">
					<div class="filters">
						<div class="pill-group" role="tablist" aria-label="Filter retail leases">
							<button
								type="button"
								role="tab"
								aria-selected={leaseFilter === 'all'}
								class="fpill"
								class:active={leaseFilter === 'all'}
								onclick={() => {
									leaseFilter = 'all';
									showCount = 40;
									syncLeaseUrlParams();
								}}
							>
								All ({numFmt(leaseFilterCounts.all)})
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={leaseFilter === 'priced'}
								class="fpill"
								class:active={leaseFilter === 'priced'}
								onclick={() => {
									leaseFilter = 'priced';
									showCount = 40;
									syncLeaseUrlParams();
								}}
							>
								Asking rent ({numFmt(leaseFilterCounts.priced)})
							</button>
							{#if leaseFilterCounts.under10k > 0}
								<button
									type="button"
									role="tab"
									aria-selected={leaseFilter === 'under10k'}
									class="fpill"
									class:active={leaseFilter === 'under10k'}
									onclick={() => {
										leaseFilter = 'under10k';
										showCount = 40;
										syncLeaseUrlParams();
									}}
								>
									Under $10k/mo ({numFmt(leaseFilterCounts.under10k)})
								</button>
							{/if}
							{#if leaseFilterCounts.vented > 0}
								<button
									type="button"
									role="tab"
									aria-selected={leaseFilter === 'vented'}
									class="fpill"
									class:active={leaseFilter === 'vented'}
									onclick={() => {
										leaseFilter = 'vented';
										showCount = 40;
										syncLeaseUrlParams();
									}}
								>
									Vented kitchen ({numFmt(leaseFilterCounts.vented)})
								</button>
							{/if}
							{#if leaseFilterCounts.priceDrop > 0}
								<button
									type="button"
									role="tab"
									aria-selected={leaseFilter === 'price_drop'}
									class="fpill"
									class:active={leaseFilter === 'price_drop'}
									onclick={() => {
										leaseFilter = 'price_drop';
										showCount = 40;
										syncLeaseUrlParams();
									}}
								>
									Price cuts ({numFmt(leaseFilterCounts.priceDrop)})
								</button>
							{/if}
							{#if leaseFilterCounts.windowSigns > 0}
								<button
									type="button"
									role="tab"
									aria-selected={leaseFilter === 'window_signs'}
									class="fpill"
									class:active={leaseFilter === 'window_signs'}
									onclick={() => {
										leaseFilter = 'window_signs';
										showCount = 40;
										syncLeaseUrlParams();
									}}
								>
									Window signs ({numFmt(leaseFilterCounts.windowSigns)})
								</button>
							{/if}
							{#if leaseFilterCounts.comingSoon > 0}
								<button
									type="button"
									role="tab"
									aria-selected={leaseFilter === 'coming_soon'}
									class="fpill"
									class:active={leaseFilter === 'coming_soon'}
									onclick={() => {
										leaseFilter = 'coming_soon';
										showCount = 40;
										syncLeaseUrlParams();
									}}
								>
									Likely coming soon ({numFmt(leaseFilterCounts.comingSoon)})
								</button>
							{/if}
						</div>
						<div class="filter-right">
							<select
								aria-label="Filter by borough"
								bind:value={boroFilter}
								onchange={() => {
									showCount = 40;
									syncLeaseUrlParams();
								}}
							>
								{#each BOROUGHS as b}
									<option value={b}>{b === 'All' ? 'All boroughs' : b}</option>
								{/each}
							</select>
							<input
								type="search"
								placeholder="Search address, corridor, broker…"
								bind:value={search}
								oninput={() => {
									showCount = 40;
									syncLeaseUrlParams();
								}}
							/>
						</div>
					</div>

					{#if !liveSignals.loadedListings}
						<p class="empty">Loading NYC retail leases…</p>
					{:else if leaseFilter === 'window_signs'}
						{#if filteredWindowSigns.length === 0}
							<p class="empty">No unlisted Street View window signs match these filters.</p>
						{:else}
							<div class="site-list">
								{#each filteredWindowSigns.slice(0, showCount) as ws (ws.bbl)}
									{@const cl = ws.clusterId ? clusterById.get(ws.clusterId) : null}
									{@const phoneMatch = ws.signageText.match(/(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/)}
									<div class="site-row lease-row">
										<div class="sr-left-col">
											<span class="badge kind-for_lease">
												{ws.captureDate ? `Sign ${ws.captureDate.slice(0, 7)}` : 'Window Sign'}
											</span>
										</div>
										<div class="sr-main">
											<a
												href={buildingHref(ws.bbl, { address: ws.address })}
												class="sr-title"
												onmouseenter={() => {
													warmBuilding(ws.bbl);
													warmResidential(ws.bbl);
												}}
											>
												{ws.address || `BBL ${ws.bbl}`}
											</a>
											<span class="sr-meta">
												{ws.borough || 'NYC'}{#if cl} · {cl.name}{/if} · For Lease sign spotted in Street View
											</span>
											<span class="sr-detail">{ws.signageText}</span>
										</div>
										<div class="sr-actions">
											{#if phoneMatch}
												<a href="tel:+1{phoneMatch[1]}{phoneMatch[2]}{phoneMatch[3]}" class="sr-ext-link">
													({phoneMatch[1]}) {phoneMatch[2]}-{phoneMatch[3]}
												</a>
											{:else}
												<a href={buildingHref(ws.bbl, { address: ws.address })} class="sr-ext-link">
													Inspect →
												</a>
											{/if}
										</div>
									</div>
								{/each}
							</div>
							{#if filteredWindowSigns.length > showCount}
								{#key showCount}
									<div class="scroll-sentinel" use:infiniteSentinel={40}>
										<button type="button" class="load-more" onclick={() => (showCount += 40)}>
											Loading more window signs… ({numFmt(filteredWindowSigns.length - showCount)} remaining)
										</button>
									</div>
								{/key}
							{/if}
						{/if}
					{:else if leaseFilter === 'coming_soon'}
						{#if filteredComingSoon.length === 0}
							<p class="empty">No recent unlisted evictions or closures match these filters.</p>
						{:else}
							<div class="site-list">
								{#each filteredComingSoon.slice(0, showCount) as cs (cs.bbl)}
									<div class="site-row lease-row">
										<div class="sr-left-col">
											<span class="badge kind-closed">
												{cs.isEviction ? 'Evicted' : 'Closed'}
											</span>
										</div>
										<div class="sr-main">
											<a
												href={buildingHref(cs.bbl, { address: cs.address })}
												class="sr-title"
												onmouseenter={() => {
													warmBuilding(cs.bbl);
													warmResidential(cs.bbl);
												}}
											>
												{cs.address}
											</a>
											<span class="sr-meta">
												{cs.borough} · {cs.clusterName}{#if cs.date} · {formatShortDate(cs.date)}{/if} · Not yet listed publicly
											</span>
											<span class="sr-detail">{cs.label}{cs.detail ? ` — ${cs.detail}` : ''}</span>
										</div>
										<div class="sr-actions">
											<a href={buildingHref(cs.bbl, { address: cs.address })} class="sr-ext-link">
												Inspect →
											</a>
										</div>
									</div>
								{/each}
							</div>
							{#if filteredComingSoon.length > showCount}
								{#key showCount}
									<div class="scroll-sentinel" use:infiniteSentinel={40}>
										<button type="button" class="load-more" onclick={() => (showCount += 40)}>
											Loading more… ({numFmt(filteredComingSoon.length - showCount)} remaining)
										</button>
									</div>
								{/key}
							{/if}
						{/if}
					{:else if filteredLeases.length === 0}
						<p class="empty">No matching active retail lease listings for these filters.</p>
					{:else}
						<div class="site-list">
							{#each filteredLeases.slice(0, showCount) as ls (ls.bbl)}
								{@const cl = ls.clusterId ? clusterById.get(ls.clusterId) : null}
								<div class="site-row lease-row">
									<div class="sr-left-col">
										{#if ls.photoUrl}
											<a
												href={buildingHref(ls.bbl, { address: ls.address })}
												class="sr-thumb"
												tabindex="-1"
												aria-hidden="true"
											>
												<img
													src={cachedListingPhotoSrc(ls.photoUrl)}
													alt=""
													loading="lazy"
													onerror={(e) => {
														const el = e.currentTarget as HTMLImageElement;
														if (el.parentElement) el.parentElement.style.display = 'none';
													}}
												/>
											</a>
										{/if}
										<span class="badge kind-for_lease">
											{#if ls.monthlyRentUsd}
												${numFmt(Math.round(ls.monthlyRentUsd))}/mo
											{:else if ls.annualPerSqftUsd}
												${numFmt(Math.round(ls.annualPerSqftUsd))}/SF
											{:else if ls.askingRent}
												{ls.askingRent}
											{:else}
												For Lease
											{/if}
										</span>
									</div>
									<div class="sr-main">
										<a
											href={buildingHref(ls.bbl, { address: ls.address })}
											class="sr-title"
											onmouseenter={() => {
												warmBuilding(ls.bbl);
												warmResidential(ls.bbl);
											}}
										>
											{ls.address}
										</a>
										<span class="sr-meta">
											{ls.borough || 'NYC'}{#if cl} · {cl.name}{/if}{#if ls.sqft} · {numFmt(Math.round(ls.sqft))} SF{/if}{#if ls.annualPerSqftUsd && ls.monthlyRentUsd} · ${numFmt(Math.round(ls.annualPerSqftUsd))}/SF/yr{/if}{#if ls.priceDropPct != null && ls.priceDropPct <= -3} · <strong class="vented-tag">Cut {ls.priceDropPct}%</strong>{/if}{#if ls.ventedForFood === true} · <strong class="vented-tag">Vented</strong>{/if}
										</span>
										{#if ls.snippet}
											<span class="sr-detail">{ls.snippet}</span>
										{/if}
									</div>
									<div class="sr-actions">
										<a
											href={ls.url}
											target="_blank"
											rel="noopener noreferrer"
											class="sr-ext-link"
										>
											{ls.broker || 'Listing'} ↗
										</a>
									</div>
								</div>
							{/each}
						</div>
						{#if filteredLeases.length > showCount}
							{#key showCount}
								<div class="scroll-sentinel" use:infiniteSentinel={40}>
									<button type="button" class="load-more" onclick={() => (showCount += 40)}>
										Loading more listings… ({numFmt(filteredLeases.length - showCount)} remaining)
									</button>
								</div>
							{/key}
						{:else if filteredLeases.length > 40}
							<p class="feed-end">Showing all {numFmt(filteredLeases.length)} matching retail listings</p>
						{/if}
					{/if}
				</section>

				<aside class="side-card surface">
					<span class="kicker">Most Active Leasing Corridors</span>
					<p class="side-sub">
						Neighborhood corridors with the most active ground-floor retail listings and
						median asking $/SF/yr.
					</p>
					<div class="corr-list">
						{#each topLeaseCorridors as c (c.cid)}
							<a
								href={clusterUrlForId(c.cid, c.cluster?.name)}
								class="corr-row"
								onmouseenter={() => warmClusterShard(c.cid)}
							>
								<div class="cr-copy">
									<strong>{c.cluster?.name}</strong>
									<span>
										{c.cluster?.borough}{#if c.medianPsf} · median ${numFmt(c.medianPsf)}/SF/yr{/if}
									</span>
								</div>
								<div class="cr-stat">
									<b>{c.count}</b>
									<small>{c.count === 1 ? 'lease' : 'leases'}</small>
								</div>
							</a>
						{/each}
					</div>
				</aside>
			</div>
		{:else if viewMode === 'dining'}
			<div class="pulse-grid">
				<section class="feed-card surface">
					<div class="filters">
						<div class="pill-group" role="tablist" aria-label="Filter Dining Radar lane">
							{#each [
								['just_opened', 'Just Opened'],
								['liquor_pending', 'Liquor Pending'],
								['honors', 'Michelin & Beard'],
								['buildout', 'Kitchen Buildouts'],
								['all_radar', 'All Openings']
							] as [lane, lbl]}
								<button
									type="button"
									class="fpill"
									class:active={diningLane === lane}
									onclick={() => setDiningLane(lane as DiningLane)}
								>
									{lbl}
								</button>
							{/each}
						</div>
						<div class="filter-right">
							{#if diningLane !== 'honors'}
								<button
									type="button"
									class="fpill hist-toggle"
									class:active={onlyWithHistory}
									onclick={() => {
										onlyWithHistory = !onlyWithHistory;
										showCount = 40;
									}}
									title="Show only openings where we identified what restaurant previously occupied the space"
								>
									Has prior tenant
								</button>
							{/if}
							<select bind:value={boroFilter} aria-label="Filter by borough" onchange={() => (showCount = 40)}>
								{#each BOROUGHS as b}
									<option value={b}>{b === 'All' ? 'All boroughs' : b}</option>
								{/each}
							</select>
							<input
								type="search"
								bind:value={search}
								placeholder={diningLane === 'honors'
									? 'Search restaurant, cuisine, or street…'
									: 'Search new spot, cuisine, street, or prior tenant…'}
							/>
						</div>
					</div>
					{#if diningLane === 'honors' && diningData}
						<div class="honor-tier-bar" role="tablist" aria-label="Filter Michelin and James Beard tier">
							{#each [
								['all', `All Honors (${numFmt(honorTierCounts.all)})`],
								['stars', `★ Michelin Stars (${numFmt(honorTierCounts.stars)})`],
								['bib', `Bib Gourmand (${numFmt(honorTierCounts.bib)})`],
								['beard', `James Beard (${numFmt(honorTierCounts.beard)})`]
							] as [tier, lbl]}
								<button
									type="button"
									role="tab"
									aria-selected={honorTierFilter === tier}
									class="fpill honor-tier-pill"
									class:active={honorTierFilter === tier}
									onclick={() => setHonorTier(tier as HonorTierFilter)}
								>
									{lbl}
								</button>
							{/each}
						</div>
					{/if}

					{#if diningLoading}
						<p class="empty">Loading NYC Dining Radar &amp; Michelin / James Beard index…</p>
					{:else if diningError}
						<p class="empty">{diningError}</p>
					{:else if diningLane === 'honors'}
						{#if filteredHonors.length === 0}
							<p class="empty">No matching Michelin or James Beard restaurants for this filter.</p>
						{:else}
							<div class="site-list">
								{#each filteredHonors.slice(0, showCount) as h (h.bbl + h.name)}
									{@const href = buildingHrefForTenant(h.bbl, h.address, h.name)}
									<div class="site-row dining-row">
										<span
											class="badge {h.michelin === '3-star' ||
											h.michelin === '2-star' ||
											h.michelin === '1-star'
												? 'kind-michelin'
												: 'kind-honor'}"
										>
											{formatMichelinBadge(h)}
										</span>
										<div class="sr-main">
											<a
												{href}
												class="sr-title"
												onmouseenter={() => {
													warmBuilding(h.bbl);
													warmResidential(h.bbl);
												}}
											>
												{h.name}
											</a>
											<span class="sr-meta">
												{h.cuisine}{#if h.price} · {h.price}{/if} · {h.address} · {h.borough}
											</span>
											{#if h.jamesBeard && h.michelin}
												<span class="sr-detail">Also James Beard: {h.jamesBeard}</span>
											{:else if h.jamesBeard}
												<span class="sr-detail">{h.jamesBeard} · {h.clusterName}</span>
											{:else}
												<span class="sr-detail">{h.clusterName}</span>
											{/if}
										</div>
										<div class="sr-right">
											<div class="sr-links">
												{#if h.michelinUrl}
													<a
														href={h.michelinUrl}
														target="_blank"
														rel="noopener noreferrer"
														class="sr-btn subtle"
													>
														Michelin ↗
													</a>
												{:else if h.jamesBeardUrl}
													<a
														href={h.jamesBeardUrl}
														target="_blank"
														rel="noopener noreferrer"
														class="sr-btn subtle"
													>
														Beard ↗
													</a>
												{/if}
												<a
													{href}
													class="sr-btn"
													onmouseenter={() => {
														warmBuilding(h.bbl);
														warmResidential(h.bbl);
													}}
												>
													Building →
												</a>
											</div>
										</div>
									</div>
								{/each}
							</div>
							{#if filteredHonors.length > showCount}
								{#key showCount}
									<div class="scroll-sentinel" use:infiniteSentinel={50}>
										<button type="button" class="more-btn" onclick={() => (showCount += 50)}>
											Loading more… ({numFmt(filteredHonors.length - showCount)} remaining)
										</button>
									</div>
								{/key}
							{/if}
						{/if}
					{:else if filteredDiningRadar.length === 0}
						<p class="empty">No matching restaurant filings for this filter.</p>
					{:else}
						<div class="site-list">
							{#each filteredDiningRadar.slice(0, showCount) as it (it.bbl + it.name + it.stage)}
								{@const href = buildingHrefForTenant(it.bbl, it.address, it.name)}
								<div class="site-row dining-row">
									<span
										class="badge {it.stage === 'just_opened'
											? 'kind-reopened'
											: it.stage === 'liquor_pending'
												? 'kind-pending'
												: 'kind-buildout'}"
									>
										{it.stage === 'just_opened'
											? 'Just Opened'
											: it.stage === 'liquor_pending'
												? 'Liquor Pending'
												: 'Buildout'}
									</span>
									<div class="sr-main">
										<a
											{href}
											class="sr-title"
											onmouseenter={() => {
												warmBuilding(it.bbl);
												warmResidential(it.bbl);
											}}
										>
											{it.name}
										</a>
										<span class="sr-meta">
											{#if it.cuisine}{it.cuisine} · {/if}{it.address} · {it.borough} · {it.clusterName}
										</span>
										<span class="sr-detail">{it.detail}</span>
										{#if it.previousTenant || it.formerHonor}
											<div class="sr-lineage">
												{#if it.previousTenant}
													<span class="lineage-pill">
														Previously: <strong>{it.previousTenant}</strong>{#if it.previousPeriod} ({it.previousPeriod}){/if}
													</span>
												{/if}
												{#if it.formerHonor}
													<span class="lineage-honor">{it.formerHonor}</span>
												{/if}
											</div>
										{/if}
									</div>
									<div class="sr-right">
										{#if it.date}
											<span class="sr-date" title="Filing or issue date: {it.date}">
												{formatShortDate(it.date)}
											</span>
										{/if}
										<div class="sr-links">
											<a
												{href}
												class="sr-btn"
												onmouseenter={() => {
													rememberBuildingRoute(it.bbl, it.cid, it.sid);
													warmBuilding(it.bbl);
													warmResidential(it.bbl);
												}}
											>
												Building →
											</a>
											<button
												type="button"
												class="sr-btn subtle"
												onmouseenter={() => warmClusterShard(it.cid)}
												onclick={() => openPulseBlock(it.cid, it.sid)}
											>
												Block
											</button>
										</div>
									</div>
								</div>
							{/each}
						</div>
						{#if filteredDiningRadar.length > showCount}
							{#key showCount}
								<div class="scroll-sentinel" use:infiniteSentinel={50}>
									<button type="button" class="more-btn" onclick={() => (showCount += 50)}>
										Loading more… ({numFmt(filteredDiningRadar.length - showCount)} remaining)
									</button>
								</div>
							{/key}
						{/if}
					{/if}
				</section>

				<aside class="side-card surface">
					<span class="kicker">Where Dining Buzz Is Building</span>
					<p class="side-sub">
						NYC commercial corridors with the most new restaurant permits, newly issued liquor
						licenses, and pending on-premises filings.
					</p>
					<div class="corr-list">
						{#each buzzingDiningCorridors as c (c.cid)}
							<a
								href="{clusterUrlForId(c.cid, c.clusterName)}?lens=dining"
								class="corr-row"
								onmouseenter={() => warmClusterShard(c.cid)}
							>
								<div class="cr-copy">
									<strong>{c.clusterName}</strong>
									<span>
										{c.borough} · {c.justOpened} opened · {c.liquorPending} pending
									</span>
								</div>
								<div class="cr-stat">
									<b>{c.total}</b>
									<small>spots</small>
								</div>
							</a>
						{/each}
					</div>
				</aside>
			</div>
		{:else}
		<div class="pulse-grid">
			<section class="feed-card surface">
				<div class="filters">
					<div class="pill-group" role="tablist" aria-label="Filter by signal type">
						{#each [
							['all', 'All'],
							...((pulse?.totals.reopened ?? 0) > 0 ? [['reopened', 'Reopened']] : []),
							...((pulse?.totals.closed ?? 0) > 0 ? [['closed', 'Closed / Evicted']] : []),
							...((pulse?.totals.redev ?? 0) > 0 ? [['redev', 'Demo / Redev']] : []),
							['opening', 'Openings & Liquor'],
							['buildout', 'Buildout Permits']
						] as [k, lbl]}
							<button
								type="button"
								class="fpill"
								class:active={kindFilter === k}
								onclick={() => {
									kindFilter = k as KindFilter;
									showCount = 40;
								}}
							>
								{lbl}
							</button>
						{/each}
					</div>
					<div class="filter-right">
						<select
							bind:value={dateFilter}
							aria-label="Filter by timeframe"
							onchange={() => (showCount = 40)}
						>
							<option value="all">All {liveLabels.fullRange}</option>
							<option value="30d">Last 30 days</option>
							<option value="90d">Last 90 days</option>
						</select>
						<select bind:value={boroFilter} aria-label="Filter by borough">
							{#each BOROUGHS as b}
								<option value={b}>{b === 'All' ? 'All boroughs' : b}</option>
							{/each}
						</select>
						<input
							type="search"
							bind:value={search}
							placeholder="Search business, street, or area…"
						/>
					</div>
				</div>

				{#if loading}
					<p class="empty">Loading citywide post-{dofYear} activity…</p>
				{:else if filteredSites.length === 0}
					<p class="empty">No matching sites for this filter.</p>
				{:else}
					<div class="site-list">
						{#each filteredSites.slice(0, showCount) as s (s.bbl + s.label)}
							<div class="site-row">
								<span class="badge kind-{s.kind}">
									{s.kind === 'reopened'
										? 'Reopened'
										: s.kind === 'closed'
											? /eviction/i.test(s.label)
												? 'Evicted'
												: 'Closed'
											: s.kind === 'redev'
												? 'Demo / Redev'
												: s.kind === 'opening'
													? 'Opening'
													: 'Buildout'}
								</span>
								<div class="sr-main">
									<a
										href={buildingHref(s.bbl, { address: s.address })}
										class="sr-title"
										onmouseenter={() => {
											rememberBuildingRoute(s.bbl, s.cid, s.sid);
											warmBuilding(s.bbl);
											warmResidential(s.bbl);
										}}
									>
										{s.label}
									</a>
									<span class="sr-meta">
										{s.address} · {s.borough} · {s.clusterName}
										{#if s.source === 'user_photo'}
											<span class="src-pill community">Community photo</span>
										{:else if s.source === 'admin'}
											<span class="src-pill admin">Verified edit</span>
										{/if}
									</span>
									{#if s.detail}
										<span class="sr-detail">{s.detail}</span>
									{/if}
								</div>
								<div class="sr-right">
									{#if s.date}
										<span class="sr-date" title="Filing or verification date: {s.date}">
											{formatShortDate(s.date)}
										</span>
									{/if}
									<div class="sr-links">
										<a
											href={buildingHref(s.bbl, { address: s.address })}
											class="sr-btn"
											onmouseenter={() => {
												rememberBuildingRoute(s.bbl, s.cid, s.sid);
												warmBuilding(s.bbl);
												warmResidential(s.bbl);
											}}
										>
											Building →
										</a>
										<button
											type="button"
											class="sr-btn subtle"
											onmouseenter={() => warmClusterShard(s.cid)}
											onclick={() => openPulseBlock(s.cid, s.sid)}
										>
											Block
										</button>
									</div>
								</div>
							</div>
						{/each}
					</div>
					{#if filteredSites.length > showCount}
						{#key showCount}
							<div class="scroll-sentinel" use:infiniteSentinel={50}>
								<button type="button" class="more-btn" onclick={() => (showCount += 50)}>
									Loading more… ({numFmt(filteredSites.length - showCount)} remaining)
								</button>
							</div>
						{/key}
					{/if}
				{/if}
			</section>

			<aside class="side-card surface">
				<span class="kicker">{liveLabels.fullRange} Corridor Movers</span>
				<div class="corr-tabs" role="tablist" aria-label="Rank corridors by 2026 turnover">
					<button
						type="button"
						role="tab"
						aria-selected={corridorMode === 'active'}
						class:active={corridorMode === 'active'}
						onclick={() => (corridorMode = 'active')}
					>
						Most Active
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={corridorMode === 'up'}
						class:active={corridorMode === 'up'}
						onclick={() => (corridorMode = 'up')}
					>
						Filling Up
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={corridorMode === 'down'}
						class:active={corridorMode === 'down'}
						onclick={() => (corridorMode = 'down')}
					>
						Losing Stores
					</button>
				</div>
				<p class="side-sub">
					{#if corridorMode === 'up'}
						Corridors gaining the most confirmed reopenings over closings since DOF {dofYear}.
					{:else if corridorMode === 'down'}
						Corridors hit hardest by post-{dofYear} commercial evictions &amp; closures.
					{:else}
						Clusters with the highest total post-{dofYear} storefront turnover.
					{/if}
				</p>
				<div class="corr-list">
					{#each topCorridors as item (item.cid)}
						{#if item.cluster}
							<a
								href="{clusterHref(item.cluster)}?overlay=activity"
								class="corr-row"
								onmouseenter={() => warmClusterShard(item.cid)}
							>
								<div class="cr-copy">
									<strong>{item.cluster.name}</strong>
									<span>
										{item.cluster.borough} ·
										{#if item.adj && item.adj.adjusted}
											{pct(item.adj.dofRate, 1)} → <b>{pct(item.adj.currentRate, 1)}</b> est.
										{:else}
											{pct(item.cluster.vacancy_rate, 1)} empty
										{/if}
									</span>
								</div>
								<div class="cr-stat">
									{#if corridorMode === 'up'}
										<b class="up">+{item.net} net</b>
										<small>{item.reopened}↑ · {item.closed}↓</small>
									{:else if corridorMode === 'down'}
										<b class="down">{item.net} net</b>
										<small>{item.closed}↓ · {item.reopened}↑</small>
									{:else}
										<b>{item.total}</b>
										<small>
											{#if item.reopened > 0 && item.closed > 0}
												{item.reopened}↑ · {item.closed}↓
											{:else if item.reopened > 0}
												{item.reopened} open
											{:else if item.closed > 0}
												{item.closed} closed
											{:else}
												active
											{/if}
										</small>
									{/if}
								</div>
							</a>
						{/if}
					{/each}
				</div>
			</aside>
		</div>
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

	.pulse-wrap {
		width: 100%;
		max-width: 1220px;
		margin: 0 auto;
		padding: 24px 20px 56px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.pulse-head {
		padding: 20px 24px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.ph-top {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 16px;
		flex-wrap: wrap;
	}

	.pulse-head h1 {
		font-size: 24px;
		letter-spacing: -0.025em;
		margin: 4px 0 6px;
	}

	.ph-sub {
		margin: 0;
		font-size: 13.5px;
		color: var(--muted);
		max-width: 680px;
		line-height: 1.5;
	}

	.impact-bridge {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto minmax(0, 1.15fr) minmax(0, 1fr);
		align-items: center;
		gap: 10px;
		padding-top: 14px;
		border-top: 1px solid var(--rule);
	}

	.ib-step {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 11px;
		border-radius: 6px;
		background: var(--page);
		border: 1px solid var(--rule);
		min-width: 0;
	}

	.ib-step.is-now {
		background: var(--panel);
		border-color: var(--ink);
	}

	.ib-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
	}

	.ib-step strong {
		font-family: var(--font-mono);
		font-size: 19px;
		font-weight: 700;
		color: var(--ink);
		line-height: 1.15;
	}

	.ib-step strong.reopened {
		color: #0e7c4f;
	}

	.ib-step strong.closed {
		color: #c4281c;
	}

	.ib-step strong.filing {
		color: #0d9488;
	}

	.ib-step small {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.ib-step small.better {
		color: #0e7c4f;
	}

	.ib-step small.worse {
		color: #c4281c;
	}

	.ib-op {
		font-family: var(--font-mono);
		font-size: 14px;
		font-weight: 600;
		color: var(--muted-light);
		text-align: center;
	}

	.boro-pulse-strip {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 8px;
	}

	.bp-cell {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 7px 10px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-align: left;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.bp-cell:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.bp-cell.active {
		border-color: var(--ink);
		background: var(--ink);
		color: #ffffff;
	}

	.bpc-top {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 6px;
		font-size: 12px;
	}

	.bpc-rate {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.bp-cell.active .bpc-rate {
		color: rgba(255, 255, 255, 0.85);
	}

	.bpc-nums {
		display: flex;
		align-items: center;
		gap: 6px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
	}

	.bpc-nums .up {
		color: #0e7c4f;
	}

	.bpc-nums .down {
		color: #c4281c;
	}

	.bpc-nums em {
		font-style: normal;
		color: var(--muted);
	}

	.bp-cell.active .bpc-nums .up {
		color: #6ee7b7;
	}

	.bp-cell.active .bpc-nums .down {
		color: #fca5a5;
	}

	.bp-cell.active .bpc-nums em {
		color: rgba(255, 255, 255, 0.78);
	}

	@media (max-width: 900px) {
		.impact-bridge {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.ib-op {
			display: none;
		}
		.boro-pulse-strip {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.changes-box {
		padding: 14px 18px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.sec-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
	}

	.sec-meta {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.ch-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.ch-row {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		padding: 7px 10px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		text-decoration: none;
		color: var(--ink);
		font-size: 12.5px;
		background: var(--page);
	}

	.ch-row:hover {
		border-color: var(--ink);
	}

	.ch-addr,
	.ch-note {
		color: var(--muted);
		font-size: 12px;
	}

	.ch-date {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.pulse-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 310px;
		gap: 16px;
		align-items: start;
	}

	@media (max-width: 960px) {
		.pulse-grid {
			grid-template-columns: 1fr;
		}
	}

	.feed-card,
	.side-card {
		padding: 16px 18px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.filters {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		padding-bottom: 12px;
		border-bottom: 1px solid var(--rule);
	}

	.honor-tier-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 10px 0 12px;
		border-bottom: 1px solid var(--rule);
	}

	.honor-tier-pill {
		font-size: 11px;
		padding: 4px 10px;
	}

	.pill-group {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.fpill {
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
		padding: 4px 10px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		cursor: pointer;
	}

	.fpill.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.filter-right {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}

	.filter-right select,
	.filter-right input {
		font-family: var(--font-body);
		font-size: 12px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: #ffffff;
		color: var(--ink);
	}

	.filter-right input {
		min-width: 248px;
	}

	.site-list {
		display: flex;
		flex-direction: column;
	}

	.site-row {
		display: grid;
		grid-template-columns: 92px minmax(0, 1fr) auto;
		align-items: start;
		gap: 12px;
		padding: 10px 0;
		border-bottom: 1px solid var(--rule);
	}

	.site-row:last-child {
		border-bottom: 0;
	}

	.badge {
		flex: none;
		justify-self: start;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 2px 7px;
		border-radius: 4px;
		margin-top: 2px;
	}

	.badge.kind-reopened {
		background: #ecfdf5;
		color: #0e7c4f;
		border: 1px solid rgba(14, 124, 79, 0.25);
	}

	.badge.kind-redev,
	.badge.kind-demolished,
	.badge.kind-redevelopment {
		background: #f1f5f9;
		color: #334155;
		border: 1px solid rgba(71, 85, 105, 0.25);
	}

	.badge.kind-opening,
	.badge.kind-buildout {
		background: #f0fdfa;
		color: #0f766e;
		border: 1px solid rgba(13, 148, 136, 0.22);
	}

	.badge.kind-closed {
		background: #fef2f2;
		color: #b42318;
		border: 1px solid rgba(180, 35, 24, 0.28);
	}

	.badge.kind-for_lease {
		background: #fff7ed;
		color: #9a3412;
		border: 1px solid rgba(180, 83, 9, 0.24);
	}

	.sr-actions {
		display: flex;
		align-items: center;
		flex-shrink: 0;
	}

	.sr-ext-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 4px 8px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		color: #92400e;
		background: #fffbeb;
		text-decoration: none;
		white-space: nowrap;
	}

	.sr-ext-link:hover {
		border-color: #b45309;
		background: #fef3c7;
	}

	.sr-main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.sr-title {
		font-weight: 600;
		font-size: 13.5px;
		color: var(--ink);
		text-decoration: none;
	}

	.sr-title:hover {
		color: var(--accent);
	}

	.sr-meta {
		font-size: 11.5px;
		color: var(--muted);
	}

	.sr-detail {
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.sr-right {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 6px;
		flex: none;
	}

	.sr-date {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.sr-links {
		display: flex;
		gap: 6px;
		flex: none;
	}

	.sr-btn {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 3px 8px;
		border: 1px solid var(--rule);
		border-radius: 4px;
		color: var(--ink);
		text-decoration: none;
		background: var(--page);
	}

	.sr-btn:hover {
		border-color: var(--ink);
	}

	.sr-btn.subtle {
		color: var(--muted);
	}

	.scroll-sentinel {
		display: flex;
		justify-content: center;
		padding: 12px 0 4px;
	}

	.feed-end {
		text-align: center;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
		padding: 14px 0 4px;
		margin: 0;
	}

	.more-btn {
		align-self: center;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 6px 14px;
		border: 1px solid var(--rule);
		border-radius: 5px;
		background: var(--page);
		color: var(--ink);
		cursor: pointer;
	}

	.side-sub {
		margin: -4px 0 4px;
		font-size: 12px;
		color: var(--muted);
	}

	.corr-list {
		display: flex;
		flex-direction: column;
	}

	.corr-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		padding: 8px 0;
		border-bottom: 1px solid var(--rule);
		text-decoration: none;
		color: var(--ink);
	}

	.corr-row:last-child {
		border-bottom: 0;
	}

	.corr-row:hover strong {
		color: var(--accent);
	}

	.cr-copy {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.cr-copy strong {
		font-size: 12.5px;
		font-weight: 600;
	}

	.cr-copy span {
		font-size: 11px;
		color: var(--muted);
	}

	.cr-stat {
		text-align: right;
		flex: none;
	}

	.corr-tabs {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
	}

	.corr-tabs button {
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--muted);
		padding: 4px 6px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		cursor: pointer;
	}

	.corr-tabs button.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.cr-stat b {
		display: block;
		font-family: var(--font-mono);
		font-size: 13px;
		color: #0e7c4f;
	}

	.cr-stat b.down {
		color: #c4281c;
	}

	.cr-stat small {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.empty {
		margin: 12px 0;
		font-size: 13px;
		color: var(--muted);
	}

	.src-pill {
		display: inline-block;
		margin-left: 6px;
		padding: 1px 6px;
		border-radius: 999px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		vertical-align: 1px;
	}

	.src-pill.community {
		background: #e0f2fe;
		color: #0369a1;
		border: 1px solid rgba(2, 132, 199, 0.28);
	}

	.src-pill.admin {
		background: #eef2ff;
		color: #4338ca;
		border: 1px solid rgba(79, 70, 229, 0.26);
	}

	.view-switch {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 3px;
		border-radius: 7px;
		border: 1px solid var(--rule);
		background: var(--page);
		max-width: 100%;
	}

	.view-switch button {
		border: 0;
		background: transparent;
		color: var(--muted);
		padding: 6px 12px;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}

	.view-switch button:hover {
		color: var(--ink);
	}

	.view-switch button.active {
		background: var(--ink);
		color: #ffffff;
	}

	.dining-kpi-strip {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 10px;
		padding-top: 14px;
		border-top: 1px solid var(--rule);
	}

	.dk-card {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 9px 12px;
		border-radius: 6px;
		background: var(--page);
		border: 1px solid var(--rule);
		text-align: left;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.dk-card.is-static {
		cursor: default;
	}

	.dk-card:not(.is-static):hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.dk-card.active {
		border-color: var(--ink);
		background: var(--panel);
		box-shadow: inset 0 0 0 1px var(--ink);
	}

	.dk-card strong {
		font-family: var(--font-mono);
		font-size: 19px;
		font-weight: 700;
		color: var(--ink);
		line-height: 1.15;
	}

	.dk-card strong.reopened {
		color: #0e7c4f;
	}

	.dk-card strong.pending {
		color: #b45309;
	}

	.dk-card strong.honor {
		color: #a16207;
	}

	.dk-card small {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.site-row.dining-row {
		grid-template-columns: 114px minmax(0, 1fr) auto;
	}

	.badge.kind-pending {
		background: #fffbeb;
		color: #b45309;
		border: 1px solid rgba(180, 83, 9, 0.28);
	}

	.badge.kind-michelin {
		background: #fefce8;
		color: #854d0e;
		border: 1px solid rgba(161, 98, 7, 0.35);
	}

	.badge.kind-honor {
		background: #fff1f2;
		color: #9f1239;
		border: 1px solid rgba(159, 18, 57, 0.25);
	}

	.sr-lineage {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 4px;
	}

	.lineage-pill {
		display: inline-flex;
		align-items: baseline;
		gap: 4px;
		font-size: 11px;
		color: var(--ink-soft);
		background: var(--page);
		border: 1px solid var(--rule);
		border-radius: 4px;
		padding: 2px 7px;
	}

	.lineage-pill strong {
		color: var(--ink);
		font-weight: 600;
	}

	.lineage-honor {
		display: inline-flex;
		align-items: center;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #854d0e;
		background: #fefce8;
		border: 1px solid rgba(161, 98, 7, 0.3);
		border-radius: 4px;
		padding: 2px 7px;
	}

	.fpill.hist-toggle {
		font-size: 10px;
	}

	.sr-left-col {
		display: flex;
		flex-direction: column;
		gap: 5px;
		align-items: flex-start;
	}

	.sr-thumb {
		display: block;
		width: 88px;
		height: 58px;
		border-radius: 5px;
		overflow: hidden;
		border: 1px solid var(--rule);
		background: var(--quiet, #f3f2ee);
	}

	.sr-thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.vented-tag {
		color: #166534;
		font-weight: 650;
	}

	.site-row.lease-row {
		grid-template-columns: 98px minmax(0, 1fr) auto;
	}

	.sub-filters {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		margin-top: 8px;
	}

	.sub-filters .filter-input {
		min-width: 260px;
		padding: 6px 11px;
		border-radius: 8px;
		border: 1px solid rgba(23, 23, 23, 0.16);
		font-size: 13px;
		background: #fff;
	}

	.tape-empty {
		padding: 36px 20px;
		text-align: center;
		font-size: 14px;
		color: var(--ink-muted, #6b6860);
	}

	.tape-list {
		display: flex;
		flex-direction: column;
	}

	.tape-row {
		display: grid;
		grid-template-columns: 155px minmax(0, 1fr) auto;
		gap: 14px;
		align-items: center;
		padding: 12px 16px;
		border-top: 1px solid var(--rule, rgba(23, 23, 23, 0.08));
	}

	.tape-row:first-child {
		border-top: none;
	}

	.tr-left {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 4px;
	}

	.tr-date {
		font-size: 11.5px;
		color: var(--ink-muted, #6b6860);
		font-variant-numeric: tabular-nums;
	}

	.tr-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.tr-top {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.tr-addr {
		font-size: 14.5px;
		font-weight: 650;
		color: var(--ink, #171717);
		text-decoration: none;
	}

	.tr-addr:hover {
		color: #1d4ed8;
		text-decoration: underline;
	}

	.tr-tag {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--quiet, #f2f0ea);
		color: var(--ink, #2d2b27);
		white-space: nowrap;
	}

	.tr-boro {
		font-size: 12px;
		color: var(--ink-muted, #6b6860);
	}

	.tr-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		font-size: 12.5px;
		color: var(--ink-muted, #5c5952);
		line-height: 1.4;
	}

	.tr-link {
		color: #1d4ed8;
		text-decoration: none;
		font-weight: 550;
	}

	.tr-link:hover {
		text-decoration: underline;
	}

	.tr-amt strong {
		font-size: 15px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}

	@media (max-width: 900px) {
		.dining-kpi-strip {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.site-row.dining-row,
		.site-row.lease-row,
		.tape-row {
			grid-template-columns: 1fr;
			gap: 8px;
		}
		.sr-left-col,
		.tr-left {
			flex-direction: row;
			align-items: center;
			gap: 8px;
		}
		.sr-thumb {
			width: 68px;
			height: 46px;
		}
	}
</style>
