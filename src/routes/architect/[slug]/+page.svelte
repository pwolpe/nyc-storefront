<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type { ArchitectBuilding, ArchitectPortfolioResponse } from '$lib/types';
	import { numFmt } from '$lib/format';
	import { architectClientCache, warmBuilding, warmResidential } from '$lib/clientCache';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);

	const slug = $derived((page.params.slug || '').trim());
	const nameParam = $derived((page.url.searchParams.get('name') || '').trim());
	const bblParam = $derived((page.url.searchParams.get('bbl') || '').trim());

	let portfolio = $state<ArchitectPortfolioResponse | null>(null);
	let loading = $state(true);
	let errorMsg = $state<string | null>(null);

	let query = $state('');
	let boroughFilter = $state<string>('all');
	let styleFilter = $state<string>('all');
	let sortBy = $state<'chrono' | 'newest' | 'address'>('chrono');
	let showVariants = $state(false);

	const cacheKey = $derived(`${slug}|${nameParam}|${bblParam}`);
	const displayTitle = $derived(
		portfolio?.canonicalName || nameParam || slug.replace(/-/g, ' ') || 'NYC Architect'
	);

	onMount(async () => {
		const hit = architectClientCache.get(cacheKey);
		if (hit) {
			portfolio = hit;
			loading = false;
			return;
		}
		try {
			const params = new URLSearchParams();
			if (slug) params.set('slug', slug);
			if (nameParam) params.set('name', nameParam);
			if (bblParam) params.set('bbl', bblParam);
			const res = await fetch(`/api/architect?${params.toString()}`);
			if (!res.ok) {
				errorMsg = 'Could not load NYC Landmarks architectural records for this architect.';
				return;
			}
			const parsed = (await res.json()) as ArchitectPortfolioResponse;
			architectClientCache.set(cacheKey, parsed);
			portfolio = parsed;
		} catch {
			errorMsg = 'Network error while querying NYC LPC architectural records.';
		} finally {
			loading = false;
		}
	});

	const boroughEntries = $derived.by(() => {
		if (!portfolio) return [];
		return Object.entries(portfolio.summary.boroughCounts).sort((a, b) => b[1] - a[1]);
	});

	const visibleBuildings = $derived.by(() => {
		if (!portfolio) return [] as ArchitectBuilding[];
		const q = query.trim().toLowerCase();
		const list = portfolio.buildings.filter((b) => {
			if (boroughFilter !== 'all' && b.borough !== boroughFilter) return false;
			if (styleFilter !== 'all' && b.style !== styleFilter) return false;
			if (q) {
				const hay = `${b.address} ${b.buildingName || ''} ${b.historicDistrict || ''} ${b.style || ''} ${b.material || ''} ${b.originalOwner || ''} ${b.borough}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
		const sorted = [...list];
		sorted.sort((a, b) => {
			if (sortBy === 'newest') {
				const ay = a.yearLow || 0;
				const by = b.yearLow || 0;
				if (by !== ay) return by - ay;
				return a.address.localeCompare(b.address, undefined, { numeric: true });
			}
			if (sortBy === 'address') {
				return a.address.localeCompare(b.address, undefined, { numeric: true });
			}
			// Chronological (oldest first)
			const ay = a.yearLow || 9999;
			const by = b.yearLow || 9999;
			if (ay !== by) return ay - by;
			return a.address.localeCompare(b.address, undefined, { numeric: true });
		});
		return sorted;
	});

	const spanText = $derived.by(() => {
		const s = portfolio?.summary;
		if (!s?.earliestYear) return null;
		return s.latestYear && s.latestYear !== s.earliestYear
			? `${s.earliestYear}–${s.latestYear}`
			: String(s.earliestYear);
	});
</script>

<svelte:head>
	<title>{displayTitle} — NYC Landmarked Works | NYC Storefront Vacancy</title>
	<meta property="og:url" content="https://nycstorefront.com/architect/{slug}" />
	<meta property="og:title" content="{displayTitle} — NYC Landmarked Buildings" />
	<meta
		property="og:description"
		content="Landmarked NYC buildings designed by {displayTitle}, sourced from the NYC Landmarks Preservation Commission Architectural Database."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Architect" />

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">NYC Landmarks Preservation Commission · Architectural Index</span>
				<h1>{displayTitle}</h1>
				<p class="sub">
					Resolving credited works, partner firms, styles, and historic districts across NYC…
				</p>
			</div>
		{:else if errorMsg || !portfolio || portfolio.summary.totalBuildings === 0}
			<div class="card surface">
				<span class="kicker">NYC Landmarks Architectural Index</span>
				<h1>{displayTitle}</h1>
				<p class="sub">
					{errorMsg || 'No landmarked NYC buildings were found under this architect credit.'}
				</p>
			</div>
		{:else}
			{@const s = portfolio.summary}
			<header class="card surface">
				<div class="head-row">
					<div class="head-main">
						<span class="kicker">NYC Landmarks Architectural Portfolio · LPC Database</span>
						<h1>{portfolio.canonicalName}</h1>
						<p class="sub">
							{numFmt(s.totalBuildings)} landmarked NYC
							{s.totalBuildings === 1 ? 'building' : 'buildings'}
							{#if spanText}· built {spanText}{/if}
							{#if s.topDistricts.length > 0}
								· most frequent in {s.topDistricts[0].district}
							{/if}
						</p>

						{#if portfolio.resolution.variantsMerged.length > 1}
							<div class="resolution-bar">
								<button
									type="button"
									class="res-toggle"
									onclick={() => (showVariants = !showVariants)}
									aria-expanded={showVariants}
								>
									<span>
										Grouped {portfolio.resolution.variantsMerged.length} LPC credit
										{portfolio.resolution.variantsMerged.length === 1 ? 'variant' : 'variants'}
										{#if portfolio.resolution.usedAiDecision}
											· verified by AI Decision Model
										{/if}
									</span>
									<span class="caret">{showVariants ? '▴' : '▾'}</span>
								</button>
							</div>
						{/if}

						{#if showVariants}
							<div class="variants-box">
								{#each portfolio.resolution.variantsMerged as v (v.rawName)}
									<div class="variant-row">
										<span class="v-name">{v.rawName}</span>
										<span class="v-meta">
											{v.buildingCount} {v.buildingCount === 1 ? 'building' : 'buildings'} ·
											{#if v.method === 'exact'}
												Exact match
											{:else if v.method === 'ai_decision'}
												AI verified ({Math.round(v.confidence * 100)}%)
											{:else}
												Name match ({Math.round(v.confidence * 100)}%)
											{/if}
										</span>
									</div>
								{/each}
							</div>
						{/if}
					</div>

					<div class="actions">
						<ShareButton
							compact
							summary="{portfolio.canonicalName}: {s.totalBuildings} landmarked NYC buildings{spanText ? ` (${spanText})` : ''}"
						/>
					</div>
				</div>

				<div class="kpis" data-cite-scope="lpc_landmarks">
					<div class="kpi" data-cite data-cite-field="Landmarked buildings attributed to architect">
						<strong>{numFmt(s.totalBuildings)}</strong>
						<span>Landmarked NYC buildings</span>
					</div>
					{#if spanText}
						<div class="kpi" data-cite data-cite-field="date_combo (build year range)">
							<strong>{spanText}</strong>
							<span>Recorded build span</span>
						</div>
					{/if}
					{#if s.topStyles.length > 0}
						<div class="kpi" data-cite data-cite-field="style_prim (architectural style)">
							<strong>{s.topStyles[0].style}</strong>
							<span>
								Signature style ({s.topStyles[0].count}
								{s.topStyles[0].count === 1 ? 'bldg' : 'bldgs'})
							</span>
						</div>
					{/if}
					{#if s.topDistricts.length > 0}
						<div class="kpi" data-cite data-cite-field="hist_dist (historic districts)">
							<strong>{numFmt(s.topDistricts.length)}</strong>
							<span>Historic districts represented</span>
						</div>
					{/if}
				</div>

				{#if boroughEntries.length > 1 || s.topStyles.length > 1}
					<div class="chip-strips">
						{#if boroughEntries.length > 1}
							<div class="chip-row" role="group" aria-label="Filter by borough">
								<button
									type="button"
									class="chip"
									class:active={boroughFilter === 'all'}
									onclick={() => (boroughFilter = 'all')}
								>
									All boroughs ({s.totalBuildings})
								</button>
								{#each boroughEntries as [boro, cnt] (boro)}
									<button
										type="button"
										class="chip"
										class:active={boroughFilter === boro}
										onclick={() => (boroughFilter = boroughFilter === boro ? 'all' : boro)}
									>
										{boro} ({cnt})
									</button>
								{/each}
							</div>
						{/if}
						{#if s.topStyles.length > 1}
							<div class="chip-row" role="group" aria-label="Filter by architectural style">
								<button
									type="button"
									class="chip subtle"
									class:active={styleFilter === 'all'}
									onclick={() => (styleFilter = 'all')}
								>
									All styles
								</button>
								{#each s.topStyles as st (st.style)}
									<button
										type="button"
										class="chip subtle"
										class:active={styleFilter === st.style}
										onclick={() => (styleFilter = styleFilter === st.style ? 'all' : st.style)}
									>
										{st.style} ({st.count})
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</header>

			<section class="card surface">
				<div class="toolbar">
					<span class="count-line">
						Showing {numFmt(visibleBuildings.length)} of {numFmt(s.totalBuildings)} buildings
					</span>
					<div class="controls">
						<input
							type="search"
							class="search-input"
							placeholder="Filter by address, building name, or district…"
							bind:value={query}
							aria-label="Filter landmarked buildings"
						/>
						<select class="sort-select" bind:value={sortBy} aria-label="Sort buildings">
							<option value="chrono">Chronological (oldest first)</option>
							<option value="newest">Newest first</option>
							<option value="address">Address A–Z</option>
						</select>
					</div>
				</div>

				{#if visibleBuildings.length === 0}
					<p class="sub">No buildings match the current filter.</p>
				{:else}
					<div class="rows">
						{#each visibleBuildings as b (b.bbl)}
							<div class="row" class:seed={b.isSeed}>
								<div class="r-year">{b.yearDisplay || '—'}</div>
								<div class="r-main">
									<div class="r-title-line">
										{#if b.href}
											<a
												href={b.href}
												class="r-title"
												onmouseenter={() => {
													warmBuilding(b.bbl);
													warmResidential(b.bbl);
												}}
											>
												{b.buildingName ? `${b.buildingName} · ${b.address}` : b.address}
											</a>
										{:else}
											<strong class="r-title">
												{b.buildingName ? `${b.buildingName} · ${b.address}` : b.address}
											</strong>
										{/if}
										{#if b.isSeed}
											<span class="seed-pill">Starting building</span>
										{/if}
									</div>
									<div class="r-sub">
										<span>{b.borough}</span>
										{#if b.historicDistrict}<span>· {b.historicDistrict}</span>{/if}
										{#if b.buildType}<span>· {b.buildType}</span>{/if}
										{#if b.material}<span>· {b.material}</span>{/if}
										{#if b.originalOwner}<span>· Built for {b.originalOwner}</span>{/if}
									</div>
								</div>
								<div class="r-stat">
									{#if b.style}
										<span class="pill">{b.style}</span>
									{/if}
									{#if b.href}
										<a
											href={b.href}
											class="inspect-link"
											onmouseenter={() => {
												warmBuilding(b.bbl);
												warmResidential(b.bbl);
											}}
										>
											Inspect →
										</a>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</section>
		{/if}
	</main>
</div>

<style>
	.page-shell {
		min-height: 100vh;
		background: var(--bg);
	}
	.wrap {
		max-width: 1000px;
		margin: 0 auto;
		padding: 20px 24px 64px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.card {
		padding: 22px 24px;
		border-radius: var(--radius-lg);
	}
	.head-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 16px;
		flex-wrap: wrap;
	}
	.head-main {
		flex: 1;
		min-width: 260px;
	}
	.kicker {
		display: block;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
	}
	h1 {
		margin: 4px 0 4px;
		font-size: 28px;
		font-weight: 700;
		letter-spacing: -0.025em;
		color: var(--ink);
	}
	.sub {
		margin: 2px 0 0;
		font-size: 13.5px;
		color: var(--ink-soft);
	}
	.resolution-bar {
		margin-top: 10px;
	}
	.res-toggle {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 4px 10px;
		border-radius: 999px;
		border: 1px solid var(--line);
		background: var(--bg-soft);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 11px;
		cursor: pointer;
	}
	.variants-box {
		margin-top: 10px;
		padding: 10px 14px;
		border-radius: var(--radius-md);
		border: 1px solid var(--line);
		background: var(--bg-soft);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.variant-row {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		font-size: 12px;
		padding: 3px 0;
		border-top: 1px solid var(--line);
	}
	.variant-row:first-child {
		border-top: none;
	}
	.v-name {
		font-family: var(--font-mono);
		font-weight: 600;
		color: var(--ink);
	}
	.v-meta {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
	}
	.kpis {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
		gap: 10px;
		margin-top: 16px;
	}
	.kpi {
		padding: 12px 14px;
		border-radius: var(--radius-md);
		background: var(--bg-soft);
		border: 1px solid var(--line);
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.kpi strong {
		font-family: var(--font-mono);
		font-size: 18px;
		color: var(--ink);
	}
	.kpi span {
		font-size: 11.5px;
		color: var(--ink-muted);
	}
	.chip-strips {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 14px;
	}
	.chip-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.chip {
		padding: 4px 10px;
		border-radius: 999px;
		border: 1px solid var(--line);
		background: transparent;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-soft);
		cursor: pointer;
	}
	.chip.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
	}
	.toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		margin-bottom: 12px;
	}
	.count-line {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
	}
	.controls {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.search-input {
		min-width: 220px;
		padding: 6px 10px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--line-strong);
		background: var(--surface);
		color: var(--ink);
		font-size: 12.5px;
	}
	.sort-select {
		padding: 6px 8px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--line-strong);
		background: var(--surface);
		color: var(--ink);
		font-size: 12px;
	}
	.rows {
		display: flex;
		flex-direction: column;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 11px 4px;
		border-top: 1px solid var(--line);
		flex-wrap: wrap;
	}
	.row:first-child {
		border-top: none;
	}
	.row.seed {
		background: rgba(217, 119, 6, 0.05);
		padding-left: 10px;
		padding-right: 10px;
		border-radius: var(--radius-sm);
	}
	.r-year {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-muted);
		min-width: 74px;
		font-variant-numeric: tabular-nums;
	}
	.r-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		flex: 1;
		min-width: 240px;
	}
	.r-title-line {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}
	.r-title {
		font-size: 14.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}
	a.r-title:hover {
		text-decoration: underline;
	}
	.seed-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1.5px 7px;
		border-radius: 999px;
		background: rgba(217, 119, 6, 0.12);
		color: #b45309;
	}
	.r-sub {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
	}
	.r-stat {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.pill {
		font-family: var(--font-mono);
		font-size: 11px;
		padding: 3px 8px;
		border-radius: 999px;
		background: var(--bg-soft);
		border: 1px solid var(--line);
		color: var(--ink-soft);
	}
	.inspect-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--line-strong);
	}
	.inspect-link:hover {
		background: var(--ink);
		color: #fff;
	}
	@media (max-width: 640px) {
		.wrap {
			padding: 14px 14px 48px;
		}
		.card {
			padding: 16px;
		}
		.r-year {
			min-width: auto;
		}
	}
</style>
