<script lang="ts">
	import type { PageData } from './$types';
	import type { BlockLot, BlockLotsResponse, BlockTenantInfo, BlockTenantsResponse } from '$lib/types';
	import { pct, rateTone, signedNum } from '$lib/format';
	import {
		blockTenantsClientCache,
		getBlockLots,
		getMergedLiveReconciliations,
		warmAcris,
		warmBlock,
		warmBuilding,
		warmResidential
	} from '$lib/clientCache';
	import { downloadCsv } from '$lib/csvExport';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import BlockElevation from '$lib/components/BlockElevation.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();

	const cluster = $derived(data.shard.cluster);
	const seg = $derived(data.segment);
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
	const openingsByBbl = $derived(liveSignals.openings?.byBbl ?? {});
	const liveByBbl = $derived(getMergedLiveReconciliations(liveSignals.liveReconciliations));
	const blockReopenedCount = $derived.by(() => {
		const seen = new Set<string>();
		const checkLot = (lot: BlockLot) => {
			if (lot.vacantCount <= 0) return;
			const bbls = [lot.bbl, ...lot.storefronts.map((sf) => sf.bbl || '')]
				.map((b) => b.split('.')[0].trim())
				.filter(Boolean);
			if (bbls.some((b) => liveByBbl[b]?.status === 'reopened' || openingsByBbl[b]?.kind === 'reopened')) {
				seen.add(lot.id);
			}
		};
		for (const lot of [...activeSideA, ...activeSideB]) checkLot(lot);
		return seen.size;
	});
	const blockRedevCount = $derived.by(() => {
		const seen = new Set<string>();
		const checkLot = (lot: BlockLot) => {
			if (lot.vacantCount <= 0) return;
			const bbls = [lot.bbl, ...lot.storefronts.map((sf) => sf.bbl || '')]
				.map((b) => b.split('.')[0].trim())
				.filter(Boolean);
			if (
				bbls.some(
					(b) =>
						liveByBbl[b]?.status === 'demolished' ||
						liveByBbl[b]?.status === 'redevelopment' ||
						openingsByBbl[b]?.kind === 'demolished' ||
						openingsByBbl[b]?.kind === 'redevelopment'
				)
			) {
				seen.add(lot.id);
			}
		};
		for (const lot of [...activeSideA, ...activeSideB]) checkLot(lot);
		return seen.size;
	});
	const blockFilingCount = $derived.by(() => {
		const seen = new Set<string>();
		const checkLot = (lot: BlockLot) => {
			if (lot.vacantCount <= 0) return;
			const bbls = [lot.bbl, ...lot.storefronts.map((sf) => sf.bbl || '')]
				.map((b) => b.split('.')[0].trim())
				.filter(Boolean);
			if (
				bbls.some(
					(b) =>
						liveByBbl[b]?.status === 'reopened' ||
						liveByBbl[b]?.status === 'demolished' ||
						liveByBbl[b]?.status === 'redevelopment' ||
						openingsByBbl[b]?.kind === 'reopened' ||
						openingsByBbl[b]?.kind === 'demolished' ||
						openingsByBbl[b]?.kind === 'redevelopment'
				)
			) {
				return;
			}
			if (bbls.some((b) => Boolean(openingsByBbl[b]))) {
				seen.add(lot.id);
			}
		};
		for (const lot of [...activeSideA, ...activeSideB]) checkLot(lot);
		return seen.size;
	});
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

	$effect(() => {
		const cid = cluster.id;
		const sid = seg.id;
		const lots = [...activeSideA, ...activeSideB];
		if (!plutoLoaded || lots.length === 0) {
			blockNote = blockBriefClientCache.get(`${cid}:${sid}`) || '';
			blockNoteStreaming = false;
			return;
		}
		const cacheKey = `${cid}:${sid}`;
		const hit = blockBriefClientCache.get(cacheKey);
		if (hit) {
			blockNote = hit;
			blockNoteStreaming = false;
			return;
		}

		const controller = new AbortController();
		blockNote = '';
		blockNoteStreaming = true;

		const rentStabCount = lots.filter((l) => (l.rentStabUnits ?? 0) > 0).length;
		const reopenedList: string[] = [];
		const filingList: string[] = [];
		const chronicList: string[] = [];
		const notableLots: string[] = [];
		let chronicCount = 0;

		for (const l of lots) {
			const bbls = [l.bbl, ...l.storefronts.map((sf) => sf.bbl || '')]
				.map((b) => b.split('.')[0].trim())
				.filter(Boolean);
			const tInfo = bbls.map((b) => tenantsByBbl[b]).find(Boolean);
			if (l.vacantCount > 0 && (tInfo?.vacantYears ?? 0) >= 3) {
				chronicCount++;
				if (chronicList.length < 3) {
					const tenantName = tInfo?.tenants?.[0]?.name;
					chronicList.push(
						`${l.address}${tenantName ? ` (${tenantName})` : ''} empty ${tInfo!.vacantYears} yrs`
					);
				}
			}
			const rec = bbls.map((b) => liveByBbl[b]).find(Boolean);
			const sig = bbls.map((b) => openingsByBbl[b]).find(Boolean);
			if (rec?.status === 'reopened' && reopenedList.length < 4) {
				reopenedList.push(`${l.address}: ${rec.businessName}`);
			} else if (sig && l.vacantCount > 0 && filingList.length < 4) {
				filingList.push(`${l.address}: ${sig.label}`);
			}
			if (notableLots.length < 8 && (l.storefronts.length > 0 || l.kind === 'civic' || l.floors >= 7 || (l.rentStabUnits ?? 0) >= 6)) {
				notableLots.push(
					`${l.address} (${l.floors}F ${l.landUseLabel}${l.rentStabUnits ? `, ${l.rentStabUnits} rent-stab` : ''})`
				);
			}
		}

		fetch('/api/ai/block-brief', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'application/x-ndjson, application/json'
			},
			body: JSON.stringify({
				clusterId: cid,
				segmentId: sid,
				streetName: seg.streetName,
				between: displayBetween,
				borough: cluster.borough,
				clusterName: cluster.name,
				clusterRate: cluster.vacancy_rate,
				rate: seg.rate,
				vacant: seg.vacant,
				total: seg.total,
				vacantDelta: seg.vacantDelta ?? null,
				lengthFt: Math.round(seg.lengthM * 3.28084),
				lotCount: lots.length,
				rentStabCount,
				chronicCount,
				chronicList,
				reopenedList,
				filingList,
				notableLots
			}),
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

	// Non-blocking enrichment: immediately seed with 0ms pre-baked business names from SSR lotsData,
	// then hydrate 2019–2025 Time Machine & live Socrata updates (with 0ms client cache on revisit!)
	$effect(() => {
		const lots = [...activeSideA, ...activeSideB];
		const initial = lotsData?.initialTenants ?? {};
		const bblSet = new Set<string>();
		const vacSet = new Set<string>();
		for (const l of lots) {
			if (/^[1-5]\d{9}$/.test(l.bbl)) {
				if (l.storefronts.length > 0 || l.kind === 'commercial') bblSet.add(l.bbl);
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
			const featuredLots = lots
				.filter((l) => /^[1-5]\d{9}$/.test(l.bbl))
				.sort(
					(a, b) =>
						b.vacantCount - a.vacantCount ||
						b.storefronts.length - a.storefronts.length ||
						b.unitsRes - a.unitsRes
				)
				.slice(0, 4);
			for (const l of featuredLots) {
				const aliases = l.storefronts.map((sf) => sf.bbl).filter((b): b is string => Boolean(b));
				warmBuilding(l.bbl, aliases);
				warmAcris(l.bbl, aliases);
				if (l.unitsRes > 0 || /^[RCDBAS]/i.test(l.bldgClass || '')) {
					warmResidential(l.bbl, {
						bldgClass: l.bldgClass,
						unitsRes: l.unitsRes,
						stories: l.floors
					});
				}
			}
		}, 550);
		return () => clearTimeout(timer);
	});
	function exportBlockCsv() {
		const lots = [...activeSideA, ...activeSideB];
		const rows = lots.map((l) => {
			const bbls = [l.bbl, ...l.storefronts.map((sf) => sf.bbl || '')]
				.map((b) => b.split('.')[0].trim())
				.filter(Boolean);
			const rec = bbls.map((b) => liveByBbl[b]).find(Boolean);
			const sig = bbls.map((b) => openingsByBbl[b]).find(Boolean);
			const postDof = rec
				? `${rec.status}: ${rec.businessName}`
				: sig
					? `${sig.kind}: ${sig.label} (${sig.sources.join('+')})`
					: '';
			const tenantNames = bbls
				.flatMap((b) => tenantsByBbl[b]?.tenants ?? [])
				.map((t) => t.name)
				.slice(0, 3)
				.join('; ');
			return [
				l.sideLabel,
				l.address,
				l.bbl,
				l.kind,
				l.vacantCount,
				l.vacantCount + l.occupiedCount,
				tenantNames,
				postDof,
				l.bbl ? `https://nycstorefront.com/cluster/${cluster.id}/block/${seg.id}/building/${l.bbl}` : ''
			];
		});
		downloadCsv(
			`block-${seg.streetSlug}-${seg.id}.csv`,
			['Side', 'Address', 'BBL', 'Building Type', 'Vacant Units', 'Total Units', 'Known Tenants', `Post-${dofYear} Update`, 'URL'],
			rows
		);
	}
</script>

<svelte:head>
	<title>{seg.streetName} ({seg.between}) — NYC Storefront Vacancy</title>
	<meta property="og:title" content="{seg.streetName} ({seg.between}) · {pct(seg.rate, 1)} Vacant — NYC Storefront Vacancy" />
	<meta
		property="og:description"
		content="{seg.vacant} of {seg.total} storefronts vacant on {seg.streetName} between {seg.between} ({cluster.borough}). Walk every door and scrub 2019–2025 history."
	/>
	<meta name="twitter:title" content="{seg.streetName} ({seg.between}) · {pct(seg.rate, 1)} Vacant" />
	<meta
		name="twitter:description"
		content="{seg.vacant}/{seg.total} storefronts vacant in {cluster.borough}. Explore the 2019–2025 Time Machine on nycstorefront.com."
	/>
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
	/>

	<main class="container block-body">
		<!-- Compact Single-Row Block Header + Inline Prev/Next Block Walker -->
		<header class="block-hero">
			<div class="hero-left">
				<div class="hero-title-row">
					<h1>
						{seg.streetName}
						<span class="between-sub">{displayBetween}</span>
					</h1>
					<span class="rate-pill {rateTone(seg.rate)}">
						{pct(seg.rate, 1)} · {seg.vacant}/{seg.total} vacant
					</span>
					{#if seg.vacantDelta !== null && seg.vacantDelta !== undefined}
						<span
							class="delta-pill"
							class:worse={seg.vacantDelta > 0}
							class:better={seg.vacantDelta < 0}
							title="2024 baseline: {seg.prevVacant ?? 0}/{seg.prevTotal ?? 0} vacant"
						>
							{#if seg.vacantDelta > 0}
								↑ {signedNum(seg.vacantDelta)} empty vs 2024
							{:else if seg.vacantDelta < 0}
								↓ {Math.abs(seg.vacantDelta)} fewer empty vs 2024
							{:else}
								Unchanged vs 2024
							{/if}
						</span>
					{/if}
					{#if seg.isDividing}
						<span class="div-tag">Border street</span>
					{/if}
					{#if blockReopenedCount > 0}
						<span
							class="reopened-pill"
							title="{blockReopenedCount} storefront{blockReopenedCount === 1 ? '' : 's'} filed vacant in DOF {dofYear} {blockReopenedCount === 1 ? 'has' : 'have'} since been verified open"
						>
							{blockReopenedCount} reopened since {dofYear}
						</span>
					{/if}
					{#if blockRedevCount > 0}
						<span
							class="redev-pill"
							title="{blockRedevCount} DOF {dofYear} vacant site{blockRedevCount === 1 ? '' : 's'} on this block {blockRedevCount === 1 ? 'is' : 'are'} demolished or slated for redevelopment"
						>
							{blockRedevCount} demo / redev
						</span>
					{/if}
					{#if blockFilingCount > 0}
						<span
							class="filing-pill"
							title="{blockFilingCount} vacant storefront{blockFilingCount === 1 ? '' : 's'} on this block {blockFilingCount === 1 ? 'has' : 'have'} verified post-{dofYear} commercial filings (DOB, NY SLA, DOHMH, or DCWP)"
						>
							{blockFilingCount} post-{dofYear} {blockFilingCount === 1 ? 'filing' : 'filings'}
						</span>
					{/if}
				</div>
				<div class="hero-sub">
					<a href="/cluster/{cluster.id}" class="back-link">← {cluster.name}</a>
					<span class="dot-sep">·</span>
					<span>{cluster.borough}</span>
					{#if seg.dividingClusters.length > 0}
						<span class="dot-sep">·</span>
						<span>
							Borders
							{#each seg.dividingClusters as dc, i}
								{#if i > 0}, {/if}
								<a href="/cluster/{dc.id}" class="border-link">
									{dc.name} ({pct(dc.vacancy_rate, 1)}) ↗
								</a>
							{/each}
						</span>
					{/if}
				</div>
			</div>
			<div class="hero-actions">
				<span class="kb-hint" title="Use arrow keys to walk blocks, Space to play Time Machine">←→↑↓ walk · Space play</span>
				<button
					type="button"
					class="csv-btn"
					onclick={exportBlockCsv}
					title="Export every building on this block as CSV"
				>
					Export CSV ↓
				</button>
				<ShareButton
					summary="{seg.streetName} ({seg.between}), {cluster.borough}: {pct(seg.rate, 1)} storefront vacancy ({seg.vacant}/{seg.total} empty)"
				/>
			</div>
		</header>

		{#if blockNote || blockNoteStreaming}
			<aside class="block-note" aria-label="Block summary">
				<span class="bn-kicker">✦ Block Note</span>
				{#if blockNote}
					<p class="bn-text">
						{blockNote}{#if blockNoteStreaming}<span class="bn-caret" aria-hidden="true"></span>{/if}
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
			{tenantsByBbl}
			{openingsByBbl}
			{liveByBbl}
			{dofYear}
			{availableYears}
			{plutoLoaded}
			loading={loadingLots}
			clusterId={cluster.id}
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
		display: flex;
		align-items: baseline;
		gap: 10px;
		padding: 3px 0 3px 11px;
		border-left: 2px solid var(--ink);
	}

	.bn-kicker {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.bn-text {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.44;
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
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.hero-left {
		min-width: 0;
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

	.csv-btn {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 5px 10px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: var(--panel);
		color: var(--ink-soft);
		cursor: pointer;
	}

	.csv-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.hero-title-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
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

	.delta-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		padding: 3px 8px;
		border-radius: 5px;
		background: var(--quiet);
		color: var(--muted);
	}

	.delta-pill.worse {
		background: var(--red-bg);
		color: var(--red);
	}

	.reopened-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 5px;
		background: var(--green-bg);
		border: 1px solid rgba(22, 121, 75, 0.32);
		color: var(--green);
	}

	.redev-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 5px;
		background: #eef3f8;
		border: 1px solid #bfd0e0;
		color: #354f69;
	}

	.filing-pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		padding: 3px 8px;
		border-radius: 5px;
		background: var(--amber-bg);
		border: 1px solid #ecc994;
		color: #7c4a03;
	}

	.delta-pill.better {
		background: var(--green-bg);
		color: var(--green);
	}

	.rate-pill.hot {
		background: var(--red-bg);
		color: var(--red);
	}

	.rate-pill.thriving {
		background: var(--green-bg);
		color: var(--green);
	}

	.div-tag {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--accent);
		background: var(--accent-soft);
		padding: 2px 7px;
		border-radius: 4px;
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
</style>
