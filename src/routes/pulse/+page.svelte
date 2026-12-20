<script lang="ts">
	import { onMount } from 'svelte';
	import type { PageData } from './$types';
	import type { ClusterProps } from '$lib/types';
	import type { LivePulseResponse, PulsePointProps } from '$lib/server/pulseIndex';
	import type { VerifiedChangeEvent } from '$lib/server/changeLog';
	import { numFmt, pct } from '$lib/format';
	import { warmBuilding, warmClusterShard, warmResidential } from '$lib/clientCache';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();

	const cityRate = $derived(data.clustersData.meta.citywideRate);
	const dofYear = $derived(
		data.clustersData.meta.latestDofYear ??
			data.clustersData.meta.dofHistory?.[data.clustersData.meta.dofHistory.length - 1]?.year ??
			2025
	);

	const clusterById = $derived.by(() => {
		const m = new Map<string, ClusterProps>();
		for (const f of data.clustersData.clusters.features) {
			m.set(f.properties.id, f.properties);
		}
		return m;
	});

	let pulse = $state<LivePulseResponse | null>(null);
	let recentChanges = $state<VerifiedChangeEvent[]>([]);
	let loading = $state(true);

	type KindFilter = 'all' | 'reopened' | 'closed' | 'redev' | 'opening' | 'buildout';
	type DateFilter = 'all' | '30d' | '90d';
	type CorridorMode = 'active' | 'up' | 'down';
	let kindFilter = $state<KindFilter>('all');
	let dateFilter = $state<DateFilter>('all');
	let corridorMode = $state<CorridorMode>('active');
	let boroFilter = $state<string>('All');
	let search = $state('');
	let showCount = $state(40);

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

	onMount(async () => {
		try {
			const [pulseRes, changesRes] = await Promise.all([
				fetch('/api/live-pulse').then((r) => (r.ok ? (r.json() as Promise<LivePulseResponse>) : null)),
				fetch('/api/daily-changes?hours=720')
					.then((r) => (r.ok ? (r.json() as Promise<{ events?: VerifiedChangeEvent[] }>) : null))
					.catch(() => null)
			]);
			pulse = pulseRes;
			recentChanges = changesRes?.events ?? [];
		} finally {
			loading = false;
		}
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
						NYC Live Pulse · Since DOF {dofYear}{updatedLabel ? ` · Updated ${updatedLabel}` : ''}
					</span>
					<h1>What’s opening, closing &amp; redeveloping right now</h1>
					<p class="ph-sub">
						Post-{dofYear} storefront turnover across NYC’s commercial corridors — verified reopenings,
						City Marshal commercial evictions, restaurant &amp; bar closures, opening filings, and
						redevelopments.
					</p>
				</div>
			</div>

			{#if pulse}
				<div class="kpi-strip">
					<div class="kpi">
						<strong>{numFmt(pulse.totals.totalBuildings)}</strong>
						<span>Active post-{dofYear} sites</span>
					</div>
					<div class="kpi">
						<strong class="reopened">{numFmt(pulse.totals.reopened)}</strong>
						<span>Confirmed reopened</span>
					</div>
					{#if pulse.totals.closed > 0}
						<div class="kpi">
							<strong class="closed">{numFmt(pulse.totals.closed)}</strong>
							<span>Closed / evicted</span>
						</div>
					{/if}
					{#if pulse.totals.redev > 0}
						<div class="kpi">
							<strong class="redev">{numFmt(pulse.totals.redev)}</strong>
							<span>Demo / redevelopment</span>
						</div>
					{/if}
					<div class="kpi">
						<strong class="filing">{numFmt(pulse.totals.filings)}</strong>
						<span>Opening &amp; buildout filings</span>
					</div>
				</div>
			{/if}
		</header>

		{#if recentChanges.length > 0}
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
							<option value="all">All {dofYear + 1}</option>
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
										href="/cluster/{s.cid}/block/{s.sid}/building/{s.bbl}"
										class="sr-title"
										onmouseenter={() => {
											warmBuilding(s.bbl);
											warmResidential(s.bbl);
										}}
									>
										{s.label}
									</a>
									<span class="sr-meta">
										{s.address} · {s.borough} · {s.clusterName}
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
											href="/cluster/{s.cid}/block/{s.sid}/building/{s.bbl}"
											class="sr-btn"
											onmouseenter={() => {
												warmBuilding(s.bbl);
												warmResidential(s.bbl);
											}}
										>
											Building →
										</a>
										<a href="/cluster/{s.cid}/block/{s.sid}" class="sr-btn subtle">Block</a>
									</div>
								</div>
							</div>
						{/each}
					</div>
					{#if filteredSites.length > showCount}
						<button type="button" class="more-btn" onclick={() => (showCount += 50)}>
							Load more ({numFmt(filteredSites.length - showCount)} remaining)
						</button>
					{/if}
				{/if}
			</section>

			<aside class="side-card surface">
				<span class="kicker">2026 Corridor Movers</span>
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
								href="/cluster/{item.cid}"
								class="corr-row"
								onmouseenter={() => warmClusterShard(item.cid)}
							>
								<div class="cr-copy">
									<strong>{item.cluster.name}</strong>
									<span>
										{item.cluster.borough} · {pct(item.cluster.vacancy_rate, 1)} DOF empty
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

	.kpi-strip {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 12px;
		padding-top: 14px;
		border-top: 1px solid var(--rule);
	}

	@media (max-width: 780px) {
		.kpi-strip {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.kpi {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.kpi strong {
		font-family: var(--font-mono);
		font-size: 20px;
		font-weight: 700;
		color: var(--ink);
	}

	.kpi strong.reopened {
		color: #0e7c4f;
	}

	.kpi strong.closed {
		color: #c4281c;
	}

	.kpi strong.redev {
		color: #475569;
	}

	.kpi strong.filing {
		color: #0d9488;
	}

	.kpi span {
		font-size: 11px;
		color: var(--muted);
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
</style>
