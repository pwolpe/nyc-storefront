<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import type { PageData } from './$types';
	import type {
		BlockLot,
		BlockLotsResponse,
		BlockTenantInfo,
		BlockTenantsResponse,
		DiningHonorItem,
		DiningRadarItem,
		SafetyHotspot
	} from '$lib/types';
	import { parseMapLens, withLens, type MapLens } from '$lib/lens';
	import { pct, rateTone, signedNum } from '$lib/format';
	import {
		blockTenantsClientCache,
		getBlockLots,
		getMergedLiveReconciliations,
		rememberBuildingRoute,
		warmBlock,
		warmBuilding
	} from '$lib/clientCache';
	import { blockHref, buildingHref, clusterHref } from '$lib/urls';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { adjustLotForCurrentTruth, getLivePeriodLabels } from '$lib/currentVacancy';
	import TopBar from '$lib/components/TopBar.svelte';
	import BlockElevation from '$lib/components/BlockElevation.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';
	import LinkedProse from '$lib/components/LinkedProse.svelte';
	import { expandStreetVariants, type ProseLinkTarget } from '$lib/proseLinks';
	import { buildCivicPills, summarizeBlockCivicForPrompt } from '$lib/blockCivic';

	let { data }: { data: PageData } = $props();

	const cluster = $derived(data.shard.cluster);
	const seg = $derived(data.segment);
	const blockCivic = $derived(data.blockCivic ?? null);
	const civicPills = $derived(buildCivicPills(blockCivic));

	let activeLens = $state<MapLens>(parseMapLens(page.url.searchParams.get('lens')));
	let blockDiningData = $state<{
		clusterId: string;
		honors: DiningHonorItem[];
		radar: DiningRadarItem[];
	} | null>(null);
	let blockSafetyData = $state<{
		segmentId: string;
		sinceDate: string;
		latestCrashDate: string;
		segment: { pedInjured: number; cycInjured: number; killed: number; crashes: number };
		hotspots: SafetyHotspot[];
		neighbors?: Record<
			string,
			{ pedInjured: number; cycInjured: number; killed: number; crashes: number }
		>;
	} | null>(null);

	let blockSafetyError = $state(false);
	let blockDiningAbort: AbortController | null = null;
	let blockSafetyAbort: AbortController | null = null;

	async function loadBlockDining(cid: string) {
		if (blockDiningData?.clusterId === cid) return;
		blockDiningAbort?.abort();
		const ctrl = new AbortController();
		blockDiningAbort = ctrl;
		try {
			const res = await fetch(`/api/dining-radar?cluster=${encodeURIComponent(cid)}`, {
				signal: ctrl.signal
			});
			if (res.ok && !ctrl.signal.aborted && cluster.id === cid) {
				blockDiningData = await res.json();
			}
		} catch {
			// non-fatal
		}
	}

	async function loadBlockSafety(sid: string, cid: string) {
		if (blockSafetyData?.segmentId === sid) return;
		blockSafetyAbort?.abort();
		const ctrl = new AbortController();
		blockSafetyAbort = ctrl;
		blockSafetyError = false;
		try {
			const nav = seg.nav;
			const neighborSids = nav
				? [nav.left, nav.right, nav.up, nav.down, nav.turnLeft, nav.turnRight]
						.map((n) => n?.segId)
						.filter((id): id is string => Boolean(id && id !== sid))
				: [];
			const params = new URLSearchParams({ segment: sid, cluster: cid });
			if (neighborSids.length > 0) params.set('sids', [...new Set(neighborSids)].join(','));
			const res = await fetch(`/api/safety?${params.toString()}`, { signal: ctrl.signal });
			if (res.ok) {
				const raw = await res.json();
				if (!ctrl.signal.aborted && seg.id === sid) {
					blockSafetyData = { segmentId: sid, ...raw };
				}
			} else if (!ctrl.signal.aborted && seg.id === sid) {
				blockSafetyError = true;
			}
		} catch (e) {
			if ((e as { name?: string })?.name !== 'AbortError' && seg.id === sid) {
				blockSafetyError = true;
			}
		}
	}

	function setLens(next: MapLens) {
		activeLens = next;
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (next === 'storefronts') u.searchParams.delete('lens');
			else u.searchParams.set('lens', next);
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
		if (next === 'dining') void loadBlockDining(cluster.id);
		if (next === 'safety') void loadBlockSafety(seg.id, cluster.id);
	}

	$effect(() => {
		const cid = cluster.id;
		const sid = seg.id;
		const urlLens = parseMapLens(page.url.searchParams.get('lens'));
		activeLens = urlLens;
		untrack(() => {
			if (urlLens === 'dining') void loadBlockDining(cid);
			if (urlLens === 'safety') void loadBlockSafety(sid, cid);
		});
	});
	const vzCluster = $derived(data.corridorContext?.byCluster?.[cluster.id]?.visionZero ?? null);
	const vzCorridorName = $derived(vzCluster?.segmentCorridor?.[seg.id] ?? null);
	const vzCorridorMeta = $derived(
		vzCorridorName ? vzCluster?.corridorMeta?.[vzCorridorName] ?? null : null
	);
	const vzPriorityCorner = $derived(vzCluster?.segmentCorner?.[seg.id] ?? null);
	const vzTooltip = $derived.by(() => {
		const parts: string[] = [];
		if (vzCorridorName) {
			const lim =
				vzCorridorMeta?.from && vzCorridorMeta?.to
					? ` (${vzCorridorMeta.from} → ${vzCorridorMeta.to}, ${vzCorridorMeta.miles} mi)`
					: '';
			const sip =
				vzCorridorMeta && vzCorridorMeta.priorSips > 0
					? `${vzCorridorMeta.priorSips} prior DOT project${vzCorridorMeta.priorSips === 1 ? '' : 's'}${vzCorridorMeta.latestSipYear ? `, latest ${vzCorridorMeta.latestSipYear}` : ''}`
					: 'no prior DOT SIP redesign on file';
			parts.push(
				`NYC DOT 2029 Vision Zero Priority Corridor: ${vzCorridorName}${lim} — ${sip}; untreated stretches slated for safety upgrades by 2029.`
			);
		}
		if (vzPriorityCorner) {
			parts.push(`Borders a Vision Zero Priority Intersection (${vzPriorityCorner}).`);
		}
		return parts.join(' ');
	});
	const displayBetween = $derived.by(() => {
		const pts = seg.line;
		if (seg.isHoriz && pts && pts.length >= 2 && seg.endA && seg.endB) {
			const isEastToWest = pts[0][0] > pts[pts.length - 1][0];
			const leftEnd = isEastToWest ? seg.endB : seg.endA;
			const rightEnd = isEastToWest ? seg.endA : seg.endB;
			if (leftEnd && rightEnd && leftEnd !== rightEnd) {
				return `${leftEnd} – ${rightEnd}`;
			}
		}
		return seg.between;
	});
	const cityRate = $derived(data.clustersData.meta.citywideRate);
	const dofYear = $derived(
		data.clustersData.meta.latestDofYear ??
			data.clustersData.meta.dofHistory?.[data.clustersData.meta.dofHistory.length - 1]?.year ??
			2025
	);
	const liveLabels = $derived(getLivePeriodLabels(dofYear));
	const openingsByBbl = $derived(liveSignals.openings?.byBbl ?? {});
	const closingsByBbl = $derived(liveSignals.closings?.byBbl ?? {});
	const listingsByBbl = $derived(liveSignals.listings?.byBbl ?? {});
	const liveByBbl = $derived(getMergedLiveReconciliations(liveSignals.liveReconciliations));

	const blockCurrentStats = $derived.by(() => {
		const signals = { openingsByBbl, closingsByBbl, liveByBbl };
		let vacant = 0;
		let total = 0;
		let dofVacant = 0;
		let reopened = 0;
		let closed = 0;
		let evicted = 0;
		let redev = 0;
		let filings = 0;
		for (const lot of [...activeSideA, ...activeSideB]) {
			const adj = adjustLotForCurrentTruth(lot, signals);
			vacant += adj.lot.vacantCount;
			total += adj.lot.vacantCount + adj.lot.occupiedCount;
			dofVacant += adj.dofVacantCount;
			if (adj.liveStatus === 'reopened') reopened++;
			else if (adj.liveStatus === 'evicted') {
				closed++;
				evicted++;
			} else if (adj.liveStatus === 'closed') closed++;
			else if (adj.liveStatus === 'demolished' || adj.liveStatus === 'redevelopment') redev++;
			else if (adj.liveStatus === 'filing') filings++;
		}
		if (total === 0 && seg.total > 0) {
			return {
				vacant: seg.vacant,
				total: seg.total,
				rate: seg.rate,
				dofVacant: seg.vacant,
				adjusted: false,
				reopened,
				closed,
				evicted,
				redev,
				filings
			};
		}
		return {
			vacant,
			total,
			rate: total > 0 ? vacant / total : 0,
			dofVacant,
			adjusted: vacant !== dofVacant,
			reopened,
			closed,
			evicted,
			redev,
			filings
		};
	});
	const blockReopenedCount = $derived(blockCurrentStats.reopened);
	const blockClosedCount = $derived(blockCurrentStats.closed);
	const blockEvictedCount = $derived(blockCurrentStats.evicted);
	const blockRedevCount = $derived(blockCurrentStats.redev);
	const blockFilingCount = $derived(blockCurrentStats.filings);
	let asyncLots = $state<BlockLotsResponse | null>(null);
	let loadingLots = $state(false);
	const lotsData = $derived(
		data.lotsData && data.lotsData.segmentId === seg.id
			? data.lotsData
			: asyncLots && asyncLots.segmentId === seg.id
				? asyncLots
				: null
	);

	$effect(() => {
		const cid = cluster.id;
		const sid = seg.id;
		if (data.lotsData && data.lotsData.segmentId === sid) {
			asyncLots = data.lotsData;
			loadingLots = false;
			return;
		}
		if (asyncLots && asyncLots.segmentId === sid) {
			loadingLots = false;
			return;
		}
		let cancelled = false;
		loadingLots = true;
		getBlockLots(cid, sid)
			.then((res) => {
				if (!cancelled && res && res.segmentId === sid) {
					asyncLots = res;
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!cancelled) loadingLots = false;
			});
		return () => {
			cancelled = true;
		};
	});

	let tenantsByBbl = $state<Record<string, BlockTenantInfo>>({});
	let availableYears = $state<number[]>([]);

	// Whisper-quiet streaming AI Block Note (client-cached for 0ms revisits)
	const blockBriefClientCache = new Map<string, string>();
	let blockNote = $state('');
	let blockNoteStreaming = $state(false);

	function cleanBriefLabel(address: string, rawLabel: string): string {
		const lbl = (rawLabel || '').trim();
		if (!lbl) return address;
		// Skip opaque address-based LLC names (e.g. "Rs 122 W 26th Street") so the note stays readable
		const houseNum = (address.match(/^\d+/) || [''])[0];
		if (
			houseNum &&
			new RegExp(`\\b${houseNum}\\b`).test(lbl) &&
			/\b(?:st|street|ave|avenue|blvd|rd|road|broadway|pl|place)\b/i.test(lbl)
		) {
			return `${address} (new retail tenant)`;
		}
		return `${address}: ${lbl}`;
	}

	$effect(() => {
		const cid = cluster.id;
		const sid = seg.id;
		const loaded = plutoLoaded;
		const cacheKey = `v3:${cid}:${sid}`;
		const lots = untrack(() => [...activeSideA, ...activeSideB]);
		if (!loaded || lots.length === 0) {
			blockNote = blockBriefClientCache.get(cacheKey) || '';
			blockNoteStreaming = false;
			return;
		}
		const hit = blockBriefClientCache.get(cacheKey);
		if (hit) {
			blockNote = hit;
			blockNoteStreaming = false;
			return;
		}

		const controller = new AbortController();
		blockNote = '';
		blockNoteStreaming = true;

		const requestBody = untrack(() => {
			const tenantsSnap = { ...(lotsData?.initialTenants ?? {}), ...tenantsByBbl };
			const liveSnap = liveByBbl;
			const openingsSnap = openingsByBbl;
			const closingsSnap = closingsByBbl;
			const curStats = blockCurrentStats;
			const rentStabCount = lots.filter((l) => (l.rentStabUnits ?? 0) > 0).length;
			const reopenedList: string[] = [];
			const closedList: string[] = [];
			const filingList: string[] = [];
			const chronicList: string[] = [];
			const notableLots: string[] = [];
			let chronicCount = 0;

			for (const l of lots) {
				const adj = adjustLotForCurrentTruth(l, {
					openingsByBbl: openingsSnap,
					closingsByBbl: closingsSnap,
					liveByBbl: liveSnap
				});
				const bbls = [l.bbl, ...l.storefronts.map((sf) => sf.bbl || '')]
					.map((b) => b.split('.')[0].trim())
					.filter(Boolean);
				const tInfo = bbls.map((b) => tenantsSnap[b]).find(Boolean);
				if (adj.lot.vacantCount > 0 && adj.liveStatus !== 'closed' && adj.liveStatus !== 'evicted' && (tInfo?.vacantYears ?? 0) >= 3) {
					chronicCount++;
					if (chronicList.length < 3) {
						const tenantName = tInfo?.tenants?.[0]?.name;
						chronicList.push(
							`${l.address}${tenantName ? ` (${tenantName})` : ''} empty ${tInfo!.vacantYears} yrs`
						);
					}
				}
				if (adj.liveStatus === 'reopened' && adj.openingSignal && reopenedList.length < 4) {
					reopenedList.push(cleanBriefLabel(l.address, adj.openingSignal.label));
				} else if ((adj.liveStatus === 'evicted' || adj.liveStatus === 'closed') && adj.closingSignal && closedList.length < 4) {
					closedList.push(cleanBriefLabel(l.address, adj.closingSignal.label));
				} else if (adj.liveStatus === 'filing' && adj.openingSignal && filingList.length < 4) {
					filingList.push(cleanBriefLabel(l.address, adj.openingSignal.label));
				}
				if (
					notableLots.length < 8 &&
					(l.storefronts.length > 0 || l.kind === 'civic' || l.floors >= 7 || (l.rentStabUnits ?? 0) >= 6)
				) {
					notableLots.push(
						`${l.address} (${l.floors}F ${l.landUseLabel}${l.rentStabUnits ? `, ${l.rentStabUnits} rent-stab` : ''})`
					);
				}
			}

			return {
				clusterId: cid,
				segmentId: sid,
				streetName: seg.streetName,
				between: displayBetween,
				borough: cluster.borough,
				clusterName: cluster.name,
				clusterRate: cluster.vacancy_rate,
				rate: curStats.rate,
				vacant: curStats.vacant,
				total: curStats.total,
				dofVacant: curStats.dofVacant,
				vacantDelta: seg.vacantDelta ?? null,
				lengthFt: Math.round(seg.lengthM * 3.28084),
				lotCount: lots.length,
				rentStabCount,
				chronicCount,
				chronicList,
				reopenedList,
				closedList,
				filingList,
				notableLots,
				safetyCorridor: vzCorridorName
					? {
							name: vzCorridorName,
							from: vzCorridorMeta?.from || '',
							to: vzCorridorMeta?.to || '',
							priorSips: vzCorridorMeta?.priorSips ?? 0,
							latestSipYear: vzCorridorMeta?.latestSipYear ?? null
						}
					: null,
				priorityCorner: vzPriorityCorner,
				civicContext: summarizeBlockCivicForPrompt(blockCivic)
			};
		});

		fetch('/api/ai/block-brief', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'application/x-ndjson, application/json'
			},
			body: JSON.stringify(requestBody),
			signal: controller.signal
		})
			.then(async (resp) => {
				if (!resp.ok || controller.signal.aborted) return;
				const ct = resp.headers.get('content-type') || '';
				if (ct.includes('ndjson') && resp.body) {
					const reader = resp.body.getReader();
					const decoder = new TextDecoder();
					let buf = '';
					let acc = '';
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
								const ev = JSON.parse(line) as { type?: string; delta?: string; summary?: string };
								if (ev.type === 'token' && ev.delta) {
									acc += ev.delta;
									blockNote = acc;
								} else if (ev.type === 'done' && ev.summary) {
									acc = ev.summary;
									blockNote = acc;
								}
							} catch {
								// ignore
							}
						}
					}
					if (acc.trim()) blockBriefClientCache.set(cacheKey, acc.trim());
				} else {
					const parsed = (await resp.json()) as { summary?: string };
					if (parsed?.summary) {
						blockNote = parsed.summary;
						blockBriefClientCache.set(cacheKey, parsed.summary);
					}
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!controller.signal.aborted) blockNoteStreaming = false;
			});

		return () => controller.abort();
	});

	const fallbackSideA = $derived<BlockLot[]>(
		seg.storefronts
			.filter((sf) => sf.side === seg.sideLabels[0])
			.map((sf, i, arr) => ({
				id: `fb-a-${i}`,
				bbl: sf.bbl || '',
				address: sf.address,
				houseNum: sf.num,
				side: 'A',
				sideLabel: seg.sideLabels[0],
				t: (i + 0.5) / Math.max(1, arr.length),
				x0: i / Math.max(1, arr.length),
				x1: (i + 0.94) / Math.max(1, arr.length),
				frontFt: 25,
				floors: 4,
				unitsRes: 0,
				yearBuilt: null,
				bldgClass: '',
				landUseLabel: 'Commercial Storefront',
				kind: sf.vacant ? 'vacant' : 'occupied',
				isCorner: false,
				vacantCount: sf.vacant ? 1 : 0,
				occupiedCount: sf.vacant ? 0 : 1,
				clusterId: sf.clusterId || null,
				lat: sf.lat,
				lng: sf.lng,
				storefronts: [sf]
			}))
	);

	const fallbackSideB = $derived<BlockLot[]>(
		seg.storefronts
			.filter((sf) => sf.side !== seg.sideLabels[0])
			.map((sf, i, arr) => ({
				id: `fb-b-${i}`,
				bbl: sf.bbl || '',
				address: sf.address,
				houseNum: sf.num,
				side: 'B',
				sideLabel: seg.sideLabels[1],
				t: (i + 0.5) / Math.max(1, arr.length),
				x0: i / Math.max(1, arr.length),
				x1: (i + 0.94) / Math.max(1, arr.length),
				frontFt: 25,
				floors: 4,
				unitsRes: 0,
				yearBuilt: null,
				bldgClass: '',
				landUseLabel: 'Commercial Storefront',
				kind: sf.vacant ? 'vacant' : 'occupied',
				isCorner: false,
				vacantCount: sf.vacant ? 1 : 0,
				occupiedCount: sf.vacant ? 0 : 1,
				clusterId: sf.clusterId || null,
				lat: sf.lat,
				lng: sf.lng,
				storefronts: [sf]
			}))
	);

	const activeSideA = $derived(
		lotsData && lotsData.segmentId === seg.id ? lotsData.sideA : fallbackSideA
	);
	const activeSideB = $derived(
		lotsData && lotsData.segmentId === seg.id ? lotsData.sideB : fallbackSideB
	);
	const plutoLoaded = $derived(Boolean(lotsData && lotsData.segmentId === seg.id && lotsData.plutoLoaded));

	// Dining lens rollup for this exact block (combines Michelin/Beard, Dining Radar, and DOHMH restaurants on block lots)
	const blockDiningRoster = $derived.by(() => {
		const allLots = [...activeSideA, ...activeSideB];
		const lotByBbl = new Map<string, BlockLot>();
		for (const l of allLots) {
			const b = (l.bbl || '').split('.')[0].trim();
			if (b) lotByBbl.set(b, l);
			for (const sf of l.storefronts) {
				const sb = (sf.bbl || '').split('.')[0].trim();
				if (sb && !lotByBbl.has(sb)) lotByBbl.set(sb, l);
			}
		}

		const items: Array<{
			name: string;
			bbl: string;
			address: string;
			tag: string;
			tone: 'honor' | 'pending' | 'opened' | 'food';
			previousTenant?: string | null;
		}> = [];
		const seen = new Set<string>();
		const push = (it: (typeof items)[number]) => {
			const k = `${it.bbl}:${it.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
			if (seen.has(k)) return;
			seen.add(k);
			items.push(it);
		};

		if (blockDiningData?.clusterId === cluster.id) {
			for (const h of blockDiningData.honors) {
				if (h.sid !== seg.id && !lotByBbl.has(h.bbl)) continue;
				const lbl =
					h.michelin === '3-star'
						? '★★★ Michelin'
						: h.michelin === '2-star'
							? '★★ Michelin'
							: h.michelin === '1-star'
								? '★ Michelin'
								: h.michelin === 'bib-gourmand'
									? 'Bib Gourmand'
									: 'James Beard';
				push({ name: h.name, bbl: h.bbl, address: h.address, tag: lbl, tone: 'honor' });
			}
			for (const r of blockDiningData.radar) {
				if (r.sid !== seg.id && !lotByBbl.has(r.bbl)) continue;
				push({
					name: r.name,
					bbl: r.bbl,
					address: r.address,
					tag: r.stage === 'liquor_pending' ? 'Liquor Pending' : r.stage === 'just_opened' ? 'Just Opened' : 'Buildout',
					tone: r.stage === 'liquor_pending' ? 'pending' : 'opened',
					previousTenant: r.previousTenant
				});
			}
		}

		for (const [b, lot] of lotByBbl.entries()) {
			const info = tenantsByBbl[b];
			if (!info?.tenants) continue;
			for (const t of info.tenants) {
				if (t.status !== 'active' && t.status !== 'recent') continue;
				if (t.source !== 'DOHMH' && t.source !== 'DINING_OUT' && t.source !== 'HONOR') continue;
				push({
					name: t.name,
					bbl: lot.bbl || b,
					address: lot.address,
					tag:
						t.honor === 'michelin'
							? '★ Michelin'
							: t.honor === 'bib'
								? 'Bib Gourmand'
								: t.honor === 'beard'
									? 'James Beard'
									: t.category || 'Restaurant',
					tone: t.honor ? 'honor' : 'food'
				});
			}
		}

		return items;
	});

	const blockDiningBbls = $derived.by(() => new Set(blockDiningRoster.map((x) => x.bbl)));
	const activeBlockSafety = $derived(
		blockSafetyData?.segmentId === seg.id ? blockSafetyData : null
	);

	// Non-blocking enrichment: immediately seed with 0ms pre-baked business names from SSR lotsData,
	// then hydrate 2019–2025 Time Machine & live Socrata updates (with 0ms client cache on revisit!)
	$effect(() => {
		const lots = [...activeSideA, ...activeSideB];
		const initial = lotsData?.initialTenants ?? {};
		const bblSet = new Set<string>();
		const vacSet = new Set<string>();
		for (const l of lots) {
			if (/^[1-5]\d{9}$/.test(l.bbl)) {
				// Query all building lots (except parks/civic with no storefronts) so unfiled
				// mixed-use lots (like 679 Greenwich St / Jeju Noodle Bar) still pick up DOHMH/DCWP/honors!
				if (l.storefronts.length > 0 || (l.kind !== 'park' && l.kind !== 'civic')) {
					bblSet.add(l.bbl);
				}
				if (l.vacantCount > 0) vacSet.add(l.bbl);
			}
			for (const sf of l.storefronts) {
				const sb = (sf.bbl || '').split('.')[0].trim();
				if (/^[1-5]\d{9}$/.test(sb)) {
					bblSet.add(sb);
					if (sf.vacant) vacSet.add(sb);
				}
			}
		}

		if (bblSet.size === 0) {
			tenantsByBbl = initial;
			availableYears = [];
			return;
		}

		const sortedBbls = [...bblSet].sort();
		const sortedVac = [...vacSet].sort();
		const cacheKey = `${sortedBbls.join(',')}|${sortedVac.join(',')}`;
		const clientHit = blockTenantsClientCache.get(cacheKey);
		if (clientHit) {
			tenantsByBbl = clientHit.byBbl;
			availableYears = clientHit.years ?? [];
			return;
		}

		// Instant 0ms paint of pre-baked NYC business names while live Socrata history hydrates
		tenantsByBbl = initial;

		const controller = new AbortController();
		const params = new URLSearchParams({
			bbls: sortedBbls.join(','),
			vacant: sortedVac.join(',')
		});
		fetch(`/api/block-tenants?${params.toString()}`, { signal: controller.signal })
			.then((r) => (r.ok ? r.json() : null))
			.then((res: BlockTenantsResponse | null) => {
				if (res?.byBbl && !controller.signal.aborted) {
					blockTenantsClientCache.set(cacheKey, res);
					tenantsByBbl = res.byBbl;
					availableYears = res.years ?? [];
				}
			})
			.catch(() => {});

		return () => controller.abort();
	});

	const blockProseTargets = $derived.by<ProseLinkTarget[]>(() => {
		const targets: ProseLinkTarget[] = [];
		const lots = [...activeSideA, ...activeSideB];
		const seenBbl = new Set<string>();

		for (const l of lots) {
			const b = (l.bbl || '').split('.')[0].trim();
			if (!b || !/^[1-5]\d{9}$/.test(b) || seenBbl.has(b)) continue;
			seenBbl.add(b);
			const href = buildingHref(b, { address: l.address });
			const addrAliases = expandStreetVariants(l.address, false);
			if (addrAliases.length > 0) {
				targets.push({
					key: `bldg:${b}`,
					aliases: addrAliases,
					href,
					title: `Inspect ${l.address} dossier`,
					kind: 'building',
					priority: 65
				});
			}

			// Link named businesses on this block straight to their building dossier
			const bbls = [b, ...l.storefronts.map((sf) => (sf.bbl || '').split('.')[0].trim()).filter(Boolean)];
			const rec = bbls.map((id) => liveByBbl[id]).find(Boolean);
			const op = bbls.map((id) => openingsByBbl[id]).find(Boolean);
			const cl = bbls.map((id) => closingsByBbl[id]).find(Boolean);
			const tInfo = bbls.map((id) => tenantsByBbl[id]).find(Boolean);
			const bizNames = [
				rec?.businessName,
				op?.label,
				cl?.label,
				tInfo?.tenants?.[0]?.name
			].filter((n): n is string => Boolean(n && n.trim().length >= 3 && !/^\d+\s/.test(n.trim()) && !/^(?:new retail|commercial|interior|storefront|reopened|closed)/i.test(n.trim())));
			for (const name of [...new Set(bizNames)]) {
				targets.push({
					key: `biz:${name.toLowerCase()}`,
					aliases: [name.trim()],
					href,
					title: `${name.trim()} at ${l.address}`,
					kind: 'building',
					priority: 50
				});
			}
		}

		for (const dc of seg.dividingClusters || []) {
			const aliases = [dc.name];
			const shortName = dc.name.split(':')[0]?.trim();
			if (shortName && shortName.length >= 4 && shortName !== dc.name) aliases.push(shortName);
			targets.push({
				key: `cluster:${dc.id}`,
				aliases,
				href: clusterHref(dc),
				title: `Open ${dc.name} (${pct(dc.vacancy_rate, 1)} vacancy)`,
				kind: 'cluster',
				priority: 25
			});
		}

		return targets;
	});

	// Predictive Spatial Pre-Warming: quietly warm the 4 adjacent blocks + top vacant/commercial buildings
	// 550ms after landing so walking via arrow keys or clicking a storefront opens instantaneously!
	$effect(() => {
		const nav = seg.nav;
		const lots = [...activeSideA, ...activeSideB];
		const timer = setTimeout(() => {
			if (nav) {
				for (const target of [nav.left, nav.right, nav.up, nav.down]) {
					if (target) warmBlock(target.clusterId, target.segId);
				}
			}
			// Pre-warm only the single top building's dossier (avoid blasting Socrata with 4× building +
			// ACRIS + residential bursts that trigger 503s and 8s+ timeouts on NYC Open Data).
			const topLot = lots
				.filter((l) => /^[1-5]\d{9}$/.test(l.bbl))
				.sort(
					(a, b) =>
						b.vacantCount - a.vacantCount ||
						b.storefronts.length - a.storefronts.length ||
						b.unitsRes - a.unitsRes
				)[0];
			if (topLot) {
				const aliases = topLot.storefronts.map((sf) => sf.bbl).filter((b): b is string => Boolean(b));
				warmBuilding(topLot.bbl, aliases);
			}
		}, 550);
		return () => clearTimeout(timer);
	});
</script>

<svelte:head>
	<title>{seg.streetName} ({seg.between}) — NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="{seg.vacant} of {seg.total} storefronts vacant on {seg.streetName} between {seg.between} ({cluster.borough})."
	/>
	<meta
		property="og:url"
		content="https://nycstorefront.com{blockHref({ borough: cluster.borough, streetName: seg.streetName, between: seg.between })}"
	/>
	<meta property="og:title" content="{seg.streetName} ({seg.between}) · {pct(seg.rate, 1)} Vacant" />
	<meta
		property="og:description"
		content="{seg.vacant} of {seg.total} storefronts vacant on {seg.streetName} between {seg.between} ({cluster.borough}). Walk every door and scrub 2019–2025 history."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta name="twitter:title" content="{seg.streetName} ({seg.between}) · {pct(seg.rate, 1)} Vacant" />
	<meta
		name="twitter:description"
		content="{seg.vacant}/{seg.total} storefronts vacant in {cluster.borough}. Explore the 2019–2025 Time Machine on nycstorefront.com."
	/>
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar
		{cityRate}
		clustersData={data.clustersData}
		cluster={{ id: cluster.id, name: cluster.name, rate: cluster.vacancy_rate }}
		block={{
			id: seg.id,
			label: `${seg.streetName} (${seg.between})`,
			rate: blockCurrentStats.rate,
			href: blockHref({ borough: cluster.borough, streetName: seg.streetName, between: seg.between })
		}}
		lens={activeLens}
		onLensChange={setLens}
	/>

	<main class="container block-body">
		<!-- Clean 2-Row Block Header: Utility/Breadcrumb Bar + Focused Title & Vacancy Status -->
		<header class="block-hero">
			<div class="hero-top-row">
				<div class="hero-crumb">
					<a href={withLens(clusterHref(cluster), activeLens)} class="back-link">← {cluster.name}</a>
					<span class="dot-sep">·</span>
					<span>{cluster.borough}</span>
					{#if seg.dividingClusters.length > 0}
						<span class="dot-sep">·</span>
						<span class="border-note">
							Borders
							{#each seg.dividingClusters as dc, i}
								{#if i > 0}, {/if}
								<a href={withLens(clusterHref(dc), activeLens)} class="border-link" title="{dc.name} ({pct(dc.vacancy_rate, 1)} vacancy)">
									{dc.name.split(':')[0].trim()} ↗
								</a>
							{/each}
						</span>
					{:else if seg.isDividing}
						<span class="dot-sep">·</span>
						<span class="sub-chip div">Border street</span>
					{/if}
				</div>
				<div class="hero-actions">
					<span class="kb-hint" title="Use arrow keys to walk blocks, Space to play Time Machine">←→↑↓ walk · Space play</span>
					<ShareButton
						compact
						summary="{seg.streetName} ({seg.between}), {cluster.borough}: {pct(blockCurrentStats.rate, 1)} storefront vacancy ({blockCurrentStats.vacant}/{blockCurrentStats.total} empty)"
					/>
				</div>
			</div>

			<div class="hero-main-row">
				<h1>
					{seg.streetName}
					<span class="between-sub">{displayBetween}</span>
				</h1>
				<span
					class="rate-pill {rateTone(blockCurrentStats.rate)}"
					data-cite={blockCurrentStats.adjusted ? 'live_vacancy_model' : 'dof_storefronts'}
					data-cite-asof={blockCurrentStats.adjusted ? `DOF ${dofYear} + ${liveLabels.shortRange} live` : `DOF ${dofYear}`}
					data-cite-detail={blockCurrentStats.adjusted
						? `Incorporates ${blockReopenedCount} reopened & ${blockClosedCount} closed since DOF ${dofYear} (baseline: ${blockCurrentStats.dofVacant}/${blockCurrentStats.total} vacant)`
						: `Deduplicated NYC DOF ${dofYear} storefront filings on this block`}
				>
					{pct(blockCurrentStats.rate, 1)} · {blockCurrentStats.vacant}/{blockCurrentStats.total} vacant
				</span>

				<div class="hero-signals">
					{#if blockCurrentStats.adjusted}
						<span class="sig-baseline" data-cite="dof_storefronts" data-cite-asof="DOF {dofYear}">
							'{String(dofYear).slice(-2)} DOF: {blockCurrentStats.dofVacant}/{blockCurrentStats.total}
						</span>
					{:else if seg.vacantDelta !== null && seg.vacantDelta !== undefined && seg.vacantDelta !== 0}
						<span
							class="sub-chip delta"
							class:worse={seg.vacantDelta > 0}
							class:better={seg.vacantDelta < 0}
							data-cite="dof_storefronts"
							data-cite-detail="2024 baseline: {seg.prevVacant ?? 0}/{seg.prevTotal ?? 0} vacant"
						>
							{seg.vacantDelta > 0
								? `↑ ${signedNum(seg.vacantDelta)} vs '24`
								: `↓ ${Math.abs(seg.vacantDelta)} vs '24`}
						</span>
					{/if}
					{#if blockReopenedCount > 0}
						<span
							class="sub-chip reopened"
							data-cite="live_vacancy_model"
							data-cite-detail="{blockReopenedCount} storefront{blockReopenedCount === 1 ? '' : 's'} filed vacant in DOF {dofYear} verified open since"
						>
							{blockReopenedCount} reopened {liveLabels.shortRange}
						</span>
					{/if}
					{#if blockClosedCount > 0}
						<span
							class="sub-chip closed"
							data-cite={blockEvictedCount === blockClosedCount ? 'marshal_evictions' : 'live_vacancy_model'}
							data-cite-detail="{blockClosedCount} storefront{blockClosedCount === 1 ? '' : 's'} filed occupied in DOF {dofYear} with post-{dofYear} eviction or closure"
						>
							{blockClosedCount} {blockEvictedCount === blockClosedCount ? 'evicted' : 'closed'} {liveLabels.shortRange}
						</span>
					{/if}
					{#if blockRedevCount > 0}
						<span class="sub-chip redev" data-cite="dob_permits">{blockRedevCount} demo/redev</span>
					{/if}
					{#if blockFilingCount > 0}
						<span
							class="sub-chip filing"
							data-cite="dob_permits,sla"
							data-cite-detail="{blockFilingCount} vacant storefront{blockFilingCount === 1 ? '' : 's'} with verified post-{dofYear} commercial filings"
						>
							{blockFilingCount} {blockFilingCount === 1 ? 'filing' : 'filings'}
						</span>
					{/if}
					{#if vzCorridorName || vzPriorityCorner}
						<a href="/trends#safety-corridors" class="sub-chip safety" data-cite="vision_zero" data-cite-detail={vzTooltip}>
							<span class="sp-bar" aria-hidden="true"></span>
							{#if vzCorridorName && vzPriorityCorner}
								DOT 2029 Safety + Corner
							{:else if vzCorridorName}
								DOT 2029 Safety
							{:else}
								DOT Priority Corner
							{/if}
						</a>
					{/if}
					{#each civicPills as cp (cp.key)}
						<span
							class="sub-chip civic tone-{cp.tone}"
							title={cp.detail}
							data-cite={cp.source}
							data-cite-asof={cp.asOf}
							data-cite-detail={cp.detail}
						>
							<i class="civic-dot" aria-hidden="true"></i>
							{cp.label}
						</span>
					{/each}
				</div>
			</div>
		</header>

		{#if activeLens === 'dining'}
			<aside class="lens-banner surface is-dining" aria-label="Dining on this block">
				<div class="lb-head">
					<span class="lb-kicker">★ Dining on {seg.streetName} ({displayBetween})</span>
					<span class="lb-meta">{blockDiningRoster.length} {blockDiningRoster.length === 1 ? 'spot' : 'spots'} highlighted below</span>
				</div>
				{#if blockDiningRoster.length > 0}
					<div class="lb-chips">
						{#each blockDiningRoster.slice(0, 14) as spot (spot.bbl + spot.name)}
							<a
								href={buildingHref(spot.bbl, { address: spot.address, tenant: spot.name })}
								class="lb-chip tone-{spot.tone}"
								onmouseenter={() => {
									rememberBuildingRoute(spot.bbl, cluster.id, seg.id);
									warmBuilding(spot.bbl);
								}}
								title="{spot.name} at {spot.address}{spot.previousTenant ? ` · Previously: ${spot.previousTenant}` : ''}"
							>
								<strong>{spot.name}</strong>
								<span>{spot.tag}</span>
							</a>
						{/each}
					</div>
				{:else}
					<p class="lb-empty">No active restaurants or pending liquor licenses indexed on this block. Use ←→↑↓ to walk adjacent blocks.</p>
				{/if}
			</aside>
		{:else if activeLens === 'safety'}
			<aside class="lens-banner surface is-safety" aria-label="Block street safety">
				<div class="lb-head">
					<span class="lb-kicker">Street Safety · NYPD Collisions (24 mo) &amp; Vision Zero</span>
					{#if vzCorridorName}
						<span class="lb-meta">Vision Zero 2029 Corridor ({vzCorridorName})</span>
					{/if}
				</div>
				{#if activeBlockSafety}
					{@const s = activeBlockSafety.segment}
					<div class="lb-safety-stats">
						<span><b>{s.pedInjured}</b> pedestrians injured</span>
						<span>·</span>
						<span><b>{s.cycInjured}</b> cyclists injured</span>
						<span>·</span>
						<span class:is-fatal={s.killed > 0}><b>{s.killed}</b> killed</span>
						{#if activeBlockSafety.hotspots.length > 0}
							<span>·</span>
							<span>Hotspot: <b>{activeBlockSafety.hotspots[0].label}</b></span>
						{/if}
						{#if vzPriorityCorner}
							<span>·</span>
							<span>DOT Priority Corner ({vzPriorityCorner})</span>
						{/if}
					</div>
				{:else if blockSafetyError}
					<p class="lb-empty">NYPD collision history temporarily unavailable for this block.</p>
				{:else}
					<p class="lb-empty">Loading NYPD pedestrian &amp; cyclist collision history for this block…</p>
				{/if}
			</aside>
		{:else if blockNote || blockNoteStreaming}
			<aside class="block-note surface" aria-label="Block summary">
				<span class="bn-kicker">✦ Block Note</span>
				{#if blockNote}
					<p class="bn-text">
						<LinkedProse text={blockNote} targets={blockProseTargets} maxInternal={6} maxExternal={0} />{#if blockNoteStreaming}<span class="bn-caret" aria-hidden="true"></span>{/if}
					</p>
				{:else}
					<p class="bn-text bn-loading">Reading block filings &amp; storefronts…</p>
				{/if}
			</aside>
		{/if}

		<!-- Pure Zero-Scroll Two-Sided Street Elevation -->
		<BlockElevation
			segment={seg}
			shardSegments={data.shard.segments}
			sideA={activeSideA}
			sideB={activeSideB}
			lens={activeLens}
			diningBbls={blockDiningBbls}
			safetyData={activeBlockSafety}
			{vzCorridorName}
			{vzPriorityCorner}
			vzSegmentCorridor={vzCluster?.segmentCorridor ?? {}}
			vzSegmentCorner={vzCluster?.segmentCorner ?? {}}
			{tenantsByBbl}
			{openingsByBbl}
			{closingsByBbl}
			{listingsByBbl}
			{liveByBbl}
			{dofYear}
			{availableYears}
			{plutoLoaded}
			loading={loadingLots}
			clusterId={cluster.id}
			borough={cluster.borough}
			clustersData={data.clustersData}
		/>
	</main>
</div>

<style>
	.page-shell {
		min-height: 100dvh;
		width: 100%;
		max-width: 100%;
		overflow-x: hidden;
		display: flex;
		flex-direction: column;
		background: var(--page);
	}

	.block-body {
		flex: 1;
		width: 100%;
		max-width: 1240px;
		min-width: 0;
		padding-top: 10px;
		padding-bottom: 16px;
		display: flex;
		flex-direction: column;
		gap: 9px;
	}

	.block-note {
		padding: 9px 14px;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.bn-kicker {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: #b42318;
	}

	.bn-text {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.46;
		color: var(--ink-soft);
	}

	.bn-loading {
		color: var(--muted-light);
		font-family: var(--font-mono);
		font-size: 11px;
	}

	.bn-caret {
		display: inline-block;
		width: 6px;
		height: 11px;
		margin-left: 2px;
		vertical-align: -1px;
		background: var(--ink);
	}

	.block-hero {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.hero-top-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-width: 0;
	}

	.hero-crumb {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		min-width: 0;
		font-size: 12px;
		color: var(--muted);
	}

	.border-note {
		color: var(--muted);
	}

	.hero-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex: none;
	}

	.kb-hint {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
	}

	.hero-main-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
	}

	.hero-signals {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
	}

	.sig-baseline {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.block-hero h1 {
		font-size: clamp(20px, 2.4vw, 25px);
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 8px;
	}

	.between-sub {
		font-size: clamp(14px, 1.8vw, 17px);
		font-weight: 400;
		color: var(--muted);
	}

	.rate-pill {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		padding: 3px 9px;
		border-radius: 5px;
		background: var(--quiet);
		color: var(--ink);
	}

	.sub-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--muted);
		text-decoration: none;
	}

	.sub-chip.delta.worse {
		color: var(--red);
	}

	.sub-chip.delta.better,
	.sub-chip.reopened {
		color: var(--green);
	}

	.sub-chip.closed {
		color: #b42318;
	}

	.sub-chip.redev {
		color: #475569;
	}

	.sub-chip.filing {
		color: #8a4f06;
	}

	.sub-chip.safety {
		color: #92400e;
	}

	.sub-chip.safety:hover {
		text-decoration: underline;
	}

	.sub-chip.civic {
		color: #3f4b5b;
		cursor: help;
	}

	.sub-chip.civic.tone-open-street {
		color: #155e49;
	}

	.sub-chip.civic.tone-market {
		color: #4d6219;
	}

	.civic-dot {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: currentColor;
		opacity: 0.72;
		flex: none;
	}

	.sub-chip.div {
		color: var(--accent);
	}

	.sp-bar {
		width: 8px;
		height: 3px;
		border-radius: 2px;
		background: #d97706;
	}

	.rate-pill.hot {
		background: var(--red-bg);
		color: var(--red);
	}

	.rate-pill.thriving {
		background: var(--green-bg);
		color: var(--green);
	}

	.hero-sub {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: 4px;
		font-size: 12px;
		color: var(--muted);
	}

	.back-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		text-decoration: none;
		color: var(--ink);
	}

	.back-link:hover {
		color: var(--accent);
	}

	.dot-sep {
		color: var(--line);
	}

	.border-link {
		font-weight: 500;
		color: var(--ink);
	}

	@media (max-width: 760px) {
		.kb-hint {
			display: none;
		}
		.hero-top-row {
			align-items: flex-start;
		}
		.block-note {
			padding: 8px 11px;
		}
		.bn-text {
			font-size: 12px;
			line-height: 1.45;
		}
	}

	.lens-banner {
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.lens-banner.is-dining {
		border-left: 3px solid #ca8a04;
	}

	.lens-banner.is-safety {
		border-left: 3px solid #be123c;
	}

	.lb-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.lb-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--ink);
	}

	.lb-meta {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.lb-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lb-chip {
		display: inline-flex;
		align-items: baseline;
		gap: 5px;
		padding: 3px 8px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-decoration: none;
		color: var(--ink);
		font-size: 11.5px;
	}

	.lb-chip:hover {
		border-color: var(--ink);
	}

	.lb-chip span {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted);
	}

	.lb-chip.tone-honor {
		background: #fefce8;
		border-color: rgba(161, 98, 7, 0.35);
	}

	.lb-chip.tone-honor span {
		color: #854d0e;
		font-weight: 700;
	}

	.lb-chip.tone-pending {
		background: #fffbeb;
		border-color: rgba(180, 83, 9, 0.3);
	}

	.lb-chip.tone-pending span {
		color: #b45309;
	}

	.lb-chip.tone-opened {
		background: #ecfdf5;
		border-color: rgba(14, 124, 79, 0.25);
	}

	.lb-chip.tone-opened span {
		color: #0e7c4f;
	}

	.lb-safety-stats {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--ink-soft);
	}

	.lb-safety-stats b {
		color: var(--ink);
		font-family: var(--font-mono);
	}

	.lb-safety-stats .is-fatal b {
		color: #be123c;
	}

	.lb-empty {
		margin: 0;
		font-size: 12px;
		color: var(--muted);
	}
</style>
