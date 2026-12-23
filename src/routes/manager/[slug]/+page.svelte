<script lang="ts">
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type { ManagingAgentBuilding, ManagingAgentPortfolioResponse } from '$lib/types';
	import { numFmt, pct } from '$lib/format';
	import { managerClientCache, warmBuilding, warmResidential } from '$lib/clientCache';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);

	const slug = $derived((page.params.slug || '').trim());
	const nameParam = $derived((page.url.searchParams.get('name') || '').trim());
	const houseParam = $derived((page.url.searchParams.get('house') || '').trim());
	const zipParam = $derived((page.url.searchParams.get('zip') || '').trim());
	const bblParam = $derived((page.url.searchParams.get('bbl') || '').trim());

	let portfolio = $state<ManagingAgentPortfolioResponse | null>(null);
	let loading = $state(true);
	let errorMsg = $state<string | null>(null);

	let query = $state('');
	let kindFilter = $state<'all' | 'coop' | 'condo' | 'rental'>('all');
	let boroughFilter = $state<string>('all');
	let onlyCurrent = $state(false);
	let sortBy = $state<'units' | 'violations' | 'recent' | 'address'>('units');
	let showVariants = $state(false);

	const cacheKey = $derived(`${slug}|${nameParam}|${houseParam}|${zipParam}|${bblParam}`);

	async function loadPortfolio(forceRefresh = false) {
		loading = true;
		errorMsg = null;
		if (!forceRefresh) {
			const hit = managerClientCache.get(cacheKey);
			if (hit) {
				portfolio = hit;
				loading = false;
				return;
			}
		}
		try {
			const params = new URLSearchParams();
			if (slug) params.set('slug', slug);
			if (nameParam) params.set('name', nameParam);
			if (houseParam) params.set('house', houseParam);
			if (zipParam) params.set('zip', zipParam);
			if (bblParam) params.set('bbl', bblParam);
			if (forceRefresh) params.set('refresh', '1');
			const res = await fetch(`/api/managing-agent?${params.toString()}`);
			if (!res.ok) {
				errorMsg = 'Could not load managing agent records from NYC HPD.';
				return;
			}
			const parsed = (await res.json()) as ManagingAgentPortfolioResponse;
			managerClientCache.set(cacheKey, parsed);
			portfolio = parsed;
		} catch {
			errorMsg = 'Network error while querying NYC HPD managing agent records.';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		const _key = cacheKey;
		if (_key) {
			query = '';
			kindFilter = 'all';
			boroughFilter = 'all';
			onlyCurrent = false;
			showVariants = false;
			void loadPortfolio(false);
		}
	});

	const boroughEntries = $derived.by(() => {
		if (!portfolio) return [];
		return Object.entries(portfolio.summary.boroughCounts).sort((a, b) => b[1] - a[1]);
	});

	const hasLapsedRegistrations = $derived(
		Boolean(
			portfolio && portfolio.summary.currentRegistrations < portfolio.summary.totalBuildings
		)
	);

	const visibleBuildings = $derived.by(() => {
		if (!portfolio) return [] as ManagingAgentBuilding[];
		const q = query.trim().toLowerCase();
		const list = portfolio.buildings.filter((b) => {
			if (onlyCurrent && !b.isRegistrationCurrent) return false;
			if (boroughFilter !== 'all' && b.borough !== boroughFilter) return false;
			if (kindFilter === 'coop' && b.buildingKind !== 'coop') return false;
			if (kindFilter === 'condo' && b.buildingKind !== 'condo') return false;
			if (kindFilter === 'rental' && b.buildingKind !== 'rental' && b.buildingKind !== 'mixed') {
				return false;
			}
			if (q) {
				const hay = `${b.address} ${b.borough} ${b.zipcode || ''} ${b.bbl} ${b.ownerName || ''} ${b.matchedVariant}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});

		const sorted = [...list];
		sorted.sort((a, b) => {
			if (sortBy === 'violations') {
				if (b.openHpdClassC !== a.openHpdClassC) return b.openHpdClassC - a.openHpdClassC;
				if (b.openHpdTotal !== a.openHpdTotal) return b.openHpdTotal - a.openHpdTotal;
				return b.residentialUnits - a.residentialUnits;
			}
			if (sortBy === 'recent') {
				const cmp = (b.lastRegistrationDate || '').localeCompare(a.lastRegistrationDate || '');
				if (cmp !== 0) return cmp;
				return b.residentialUnits - a.residentialUnits;
			}
			if (sortBy === 'address') {
				return a.address.localeCompare(b.address, undefined, { numeric: true });
			}
			// Default: seed first, active first, then largest residential count
			if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
			if (a.isRegistrationCurrent !== b.isRegistrationCurrent) {
				return a.isRegistrationCurrent ? -1 : 1;
			}
			if (b.residentialUnits !== a.residentialUnits) return b.residentialUnits - a.residentialUnits;
			return a.address.localeCompare(b.address, undefined, { numeric: true });
		});
		return sorted;
	});

	const kindLabel: Record<ManagingAgentBuilding['buildingKind'], string> = {
		coop: 'Co-op',
		condo: 'Condo',
		rental: 'Rental',
		mixed: 'Mixed-Use',
		other: 'Residential'
	};

	const avgHpdPerBldg = $derived(
		portfolio && portfolio.summary.totalBuildings > 0
			? (portfolio.summary.openHpdTotal / portfolio.summary.totalBuildings).toFixed(1)
			: '0.0'
	);

	const storefrontVacRate = $derived(
		portfolio && portfolio.summary.storefrontsTotal > 0
			? portfolio.summary.storefrontsVacant / portfolio.summary.storefrontsTotal
			: 0
	);

	const displayTitle = $derived(
		portfolio?.canonicalName || nameParam || slug.replace(/-/g, ' ') || 'Managing Agent'
	);

	function formatRegYear(iso: string | null): string {
		if (!iso) return '';
		return iso.slice(0, 4);
	}
</script>

<svelte:head>
	<title>{displayTitle} — NYC Managing Agent Portfolio | NYC Storefront Vacancy</title>
	<meta property="og:url" content="https://nycstorefront.com/manager/{slug}" />
	<meta property="og:title" content="{displayTitle} — NYC Managing Agent Portfolio" />
	<meta
		property="og:description"
		content="NYC co-ops, condos, and residential buildings managed by {displayTitle} across NYC HPD, MapPLUTO & DOF records."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Managing Agent" />

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">NYC HPD Managing Agent · Resolving Portfolio…</span>
				<h1>{displayTitle}</h1>
				<p class="sub">
					Matching HPD registration variants &amp; office records, verifying spelling aliases, and
					aggregating MapPLUTO, HPD violations, Housing Court, and storefront data…
				</p>
			</div>
		{:else if errorMsg || !portfolio || portfolio.summary.totalBuildings === 0}
			<div class="card surface">
				<span class="kicker">NYC HPD Managing Agent</span>
				<h1>{displayTitle}</h1>
				<p class="sub">
					{errorMsg || 'No HPD-registered multiple dwellings were found for this managing agent.'}
				</p>
				<div class="empty-actions">
					<a href="/manager" class="switch-link">Search all NYC managing agents →</a>
				</div>
			</div>
		{:else}
			{@const s = portfolio.summary}
			<header class="card surface">
				<div class="head-row">
					<div class="head-main">
						<span class="kicker">NYC Managing Agent Portfolio · HPD Registry</span>
						<h1>{portfolio.canonicalName}</h1>
						{#if portfolio.primaryOffice}
							<p class="sub">
								Registered office: {portfolio.primaryOffice}
								{#if portfolio.allOffices.length > 1}
									· +{portfolio.allOffices.length - 1} other
									{portfolio.allOffices.length - 1 === 1 ? 'address' : 'addresses'}
								{/if}
							</p>
						{/if}

						<div class="resolution-bar">
							<button
								type="button"
								class="res-toggle"
								onclick={() => (showVariants = !showVariants)}
								aria-expanded={showVariants}
							>
								<span>
									Merged {portfolio.resolution.variantsMerged.length} HPD name
									{portfolio.resolution.variantsMerged.length === 1 ? 'variant' : 'variants'}
									{#if portfolio.resolution.usedAiDecision}
										· verified by AI Decision Model
									{/if}
									{#if portfolio.resolution.variantsRejectedCount > 0}
										· excluded {portfolio.resolution.variantsRejectedCount} unrelated
									{/if}
								</span>
								<span class="caret">{showVariants ? '▴' : '▾'}</span>
							</button>
						</div>

						{#if showVariants}
							<div class="variants-box">
								<div class="variants-note">
									HPD registrations frequently abbreviate or misspell managing agent names across
									buildings. These registered names were grouped into this portfolio:
								</div>
								<div class="variant-list">
									{#each portfolio.resolution.variantsMerged as v (v.rawName + (v.zip || ''))}
										<div class="variant-row">
											<span class="v-name">{v.rawName}</span>
											{#if v.office}
												<span class="v-office">{v.office}</span>
											{/if}
											<span class="v-meta">
												{v.registrationCount}
												{v.registrationCount === 1 ? 'filing' : 'filings'} ·
												{#if v.method === 'exact'}
													Exact match
												{:else if v.method === 'ai_decision'}
													AI verified ({Math.round(v.confidence * 100)}%)
												{:else}
													Name + address match ({Math.round(v.confidence * 100)}%)
												{/if}
											</span>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>

					<div class="actions">
						<a href="/manager" class="switch-link">Find another manager</a>
						<ShareButton
							compact
							summary="{portfolio.canonicalName}: {s.totalBuildings} NYC buildings ({numFmt(s.totalResidentialUnits)} apartments) in HPD registry"
						/>
					</div>
				</div>

				<div class="kpis">
					<div class="kpi" data-cite="hpd_registrations" data-cite-field="Active & historical managing agent registrations">
						<strong>{numFmt(s.totalBuildings)}</strong>
						<span>
							HPD-registered buildings
							{#if s.currentRegistrations < s.totalBuildings}
								· {numFmt(s.currentRegistrations)} current
							{/if}
						</span>
					</div>
					<div class="kpi" data-cite="mappluto,hpd_registrations" data-cite-field="unitsres across managed portfolio">
						<strong>{numFmt(s.totalResidentialUnits)}</strong>
						<span>
							Apartments managed
							{#if s.coopCount + s.condoCount + s.rentalCount > 0}
								·
								{[
									s.coopCount > 0 ? `${s.coopCount} co-op` : '',
									s.condoCount > 0 ? `${s.condoCount} condo` : '',
									s.rentalCount > 0 ? `${s.rentalCount} rental` : ''
								]
									.filter(Boolean)
									.join(' · ')}
							{/if}
						</span>
					</div>
					<div class="kpi" data-cite="hpd_violations" data-cite-field="Open HPD Class C (immediately hazardous) & total violations">
						<strong class:hot={s.openHpdClassC > 0}>
							{numFmt(s.openHpdClassC)} hazardous
						</strong>
						<span>
							Open HPD Class C ({numFmt(s.openHpdTotal)} open total · {avgHpdPerBldg}/bldg)
						</span>
					</div>
					<div class="kpi" data-cite="hpd_litigation" data-cite-field="Open & historical Housing Court cases">
						<strong class:hot={s.hpdLitigationOpen > 0}>
							{numFmt(s.hpdLitigationOpen)} open
						</strong>
						<span>
							HPD Housing Court ({numFmt(s.hpdLitigationTotal)} cases on record)
						</span>
					</div>
					{#if s.storefrontsTotal > 0}
						<div class="kpi" data-cite="dof_storefronts" data-cite-field="Ground-floor storefront occupancy across portfolio">
							<strong class:hot={storefrontVacRate >= 0.16}>
								{numFmt(s.storefrontsVacant)} / {numFmt(s.storefrontsTotal)}
							</strong>
							<span>
								Empty storefronts ({pct(storefrontVacRate, 1)} across {s.commercialBuildings}
								{s.commercialBuildings === 1 ? 'bldg' : 'bldgs'})
							</span>
						</div>
					{/if}
				</div>

				{#if boroughEntries.length > 1}
					<div class="boro-strip" role="group" aria-label="Filter by borough">
						<button
							type="button"
							class="boro-pill"
							class:active={boroughFilter === 'all'}
							onclick={() => (boroughFilter = 'all')}
						>
							All boroughs ({s.totalBuildings})
						</button>
						{#each boroughEntries as [boro, cnt] (boro)}
							<button
								type="button"
								class="boro-pill"
								class:active={boroughFilter === boro}
								onclick={() => (boroughFilter = boroughFilter === boro ? 'all' : boro)}
							>
								{boro} ({cnt})
							</button>
						{/each}
					</div>
				{/if}
			</header>

			<section class="card surface">
				<div class="toolbar">
					<div class="tabs" role="tablist" aria-label="Filter by building type">
						<button
							type="button"
							class="tab"
							class:active={kindFilter === 'all'}
							onclick={() => (kindFilter = 'all')}
						>
							All ({s.totalBuildings})
						</button>
						{#if s.coopCount > 0}
							<button
								type="button"
								class="tab"
								class:active={kindFilter === 'coop'}
								onclick={() => (kindFilter = 'coop')}
							>
								Co-ops ({s.coopCount})
							</button>
						{/if}
						{#if s.condoCount > 0}
							<button
								type="button"
								class="tab"
								class:active={kindFilter === 'condo'}
								onclick={() => (kindFilter = 'condo')}
							>
								Condos ({s.condoCount})
							</button>
						{/if}
						{#if s.rentalCount > 0}
							<button
								type="button"
								class="tab"
								class:active={kindFilter === 'rental'}
								onclick={() => (kindFilter = 'rental')}
							>
								Rentals ({s.rentalCount})
							</button>
						{/if}
					</div>

					<div class="controls">
						<input
							type="search"
							class="search-input"
							placeholder="Filter by street address, owner, or ZIP…"
							bind:value={query}
							aria-label="Filter managed buildings"
						/>
						<select class="sort-select" bind:value={sortBy} aria-label="Sort buildings">
							<option value="units">Largest first</option>
							<option value="violations">Most HPD violations</option>
							<option value="recent">Newest HPD filing</option>
							<option value="address">Address A–Z</option>
						</select>
						{#if hasLapsedRegistrations}
							<label class="toggle">
								<input type="checkbox" bind:checked={onlyCurrent} />
								<span>Current only</span>
							</label>
						{/if}
					</div>
				</div>

				<div class="count-line">
					Showing {numFmt(visibleBuildings.length)} of {numFmt(s.totalBuildings)} buildings
				</div>

				{#if visibleBuildings.length === 0}
					<p class="sub">No managed buildings match the current filters.</p>
				{:else}
					<div class="rows">
						{#each visibleBuildings as b (b.bbl)}
							<div class="row" class:seed={b.isSeed}>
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
												{b.address}
											</a>
										{:else}
											<strong class="r-title">{b.address}</strong>
										{/if}
										<span class="kind-pill kind-{b.buildingKind}">{kindLabel[b.buildingKind]}</span>
										{#if b.isSeed}
											<span class="seed-pill">Starting building</span>
										{/if}
										{#if !b.isRegistrationCurrent}
											<span
												class="lapsed-pill"
												title="Last HPD registration {b.lastRegistrationDate || 'unknown'}{b.registrationEndDate ? ` · ended ${b.registrationEndDate}` : ''}"
											>
												Older HPD ({formatRegYear(b.lastRegistrationDate) || 'prior'})
											</span>
										{/if}
									</div>
									<div class="r-sub">
										<span>{b.borough}{b.zipcode ? ` ${b.zipcode}` : ''}</span>
										{#if b.residentialUnits > 0}
											<span>· {numFmt(b.residentialUnits)} apts</span>
										{/if}
										{#if b.stories}
											<span>· {b.stories}F</span>
										{/if}
										{#if b.yearBuilt}
											<span>· Built {b.yearBuilt}</span>
										{/if}
										{#if b.ownerName && !/unavailable/i.test(b.ownerName)}
											<span class="owner-hint">· {b.ownerName}</span>
										{/if}
									</div>
								</div>

								<div class="r-stat">
									{#if b.openHpdClassC > 0}
										<span
											class="pill hot"
											title="{b.openHpdClassC} open Class C hazardous violations ({b.openHpdTotal} open total)"
										>
											{b.openHpdClassC} Class C
										</span>
									{:else if b.openHpdTotal > 0}
										<span class="pill mild" title="{b.openHpdTotal} open HPD violations (0 Class C)">
											{b.openHpdTotal} HPD
										</span>
									{:else}
										<span class="pill good" title="Zero open HPD violations">0 HPD</span>
									{/if}

									{#if b.hpdLitigationOpen > 0}
										<span
											class="pill hot"
											title="{b.hpdLitigationOpen} open HPD Housing Court cases ({b.hpdLitigationTotal} total)"
										>
											{b.hpdLitigationOpen} court
										</span>
									{/if}

									{#if b.storefrontsTotal > 0}
										<span class="pill" class:hot={b.storefrontsVacant > 0}>
											{b.storefrontsVacant > 0
												? `${b.storefrontsVacant}/${b.storefrontsTotal} retail empty`
												: `${b.storefrontsTotal} retail open`}
										</span>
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

			<p class="records-note">
				Compiled from NYC HPD Multiple Dwelling Registration filings (tesw-yqqr / feu5-w2e2), MapPLUTO, HPD Open Violations, HPD Housing Litigation, and DOF Storefront Registry records. HPD filings reflect the managing agent listed on each building's most recent registration and may lag recent management transitions.
			</p>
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
	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.empty-actions {
		margin-top: 14px;
	}
	.switch-link {
		display: inline-flex;
		align-items: center;
		padding: 6px 11px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--line-strong);
		background: var(--bg-soft);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		text-decoration: none;
		transition: background 0.12s ease, border-color 0.12s ease;
	}
	.switch-link:hover {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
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
	.res-toggle:hover {
		border-color: var(--line-strong);
		color: var(--ink);
	}
	.variants-box {
		margin-top: 10px;
		padding: 12px 14px;
		border-radius: var(--radius-md);
		border: 1px solid var(--line);
		background: var(--bg-soft);
	}
	.variants-note {
		font-size: 12px;
		color: var(--ink-soft);
		margin-bottom: 8px;
	}
	.variant-list {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.variant-row {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 6px 12px;
		padding: 4px 0;
		border-top: 1px solid var(--line);
		font-size: 12px;
	}
	.variant-row:first-child {
		border-top: none;
	}
	.v-name {
		font-family: var(--font-mono);
		font-weight: 600;
		color: var(--ink);
	}
	.v-office {
		color: var(--ink-soft);
		font-size: 11.5px;
	}
	.v-meta {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
		margin-left: auto;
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
		font-size: 20px;
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}
	.kpi strong.hot {
		color: var(--vac-high);
	}
	.kpi span {
		font-size: 11.5px;
		color: var(--ink-muted);
		line-height: 1.35;
	}
	.boro-strip {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 14px;
	}
	.boro-pill {
		padding: 4px 10px;
		border-radius: 999px;
		border: 1px solid var(--line);
		background: transparent;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-soft);
		cursor: pointer;
	}
	.boro-pill.active {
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
		margin-bottom: 10px;
	}
	.tabs {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.tab {
		padding: 5px 11px;
		border-radius: 999px;
		border: 1px solid var(--line);
		background: var(--bg-soft);
		color: var(--ink-soft);
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
	}
	.tab.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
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
	.toggle {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--ink-soft);
		cursor: pointer;
	}
	.count-line {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
		margin-bottom: 10px;
	}
	.rows {
		display: flex;
		flex-direction: column;
	}
	.row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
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
	.r-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 240px;
		flex: 1;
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
	.kind-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1.5px 7px;
		border-radius: 999px;
		background: var(--bg-soft);
		border: 1px solid var(--line);
		color: var(--ink-soft);
	}
	.kind-pill.kind-coop {
		background: rgba(37, 99, 235, 0.08);
		border-color: rgba(37, 99, 235, 0.22);
		color: #1d4ed8;
	}
	.kind-pill.kind-condo {
		background: rgba(124, 58, 237, 0.08);
		border-color: rgba(124, 58, 237, 0.22);
		color: #6d28d9;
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
	.lapsed-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 1.5px 7px;
		border-radius: 999px;
		background: var(--bg-soft);
		color: var(--ink-muted);
	}
	.r-sub {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
	}
	.owner-hint {
		max-width: 280px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.r-stat {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}
	.pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 999px;
		background: var(--bg-soft);
		border: 1px solid var(--line);
		color: var(--ink-soft);
	}
	.pill.good {
		background: rgba(22, 163, 74, 0.09);
		border-color: rgba(22, 163, 74, 0.22);
		color: #15803d;
	}
	.pill.mild {
		background: rgba(217, 119, 6, 0.09);
		border-color: rgba(217, 119, 6, 0.22);
		color: #b45309;
	}
	.pill.hot {
		background: rgba(220, 38, 38, 0.09);
		border-color: rgba(220, 38, 38, 0.22);
		color: var(--vac-high);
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
	.records-note {
		font-size: 11.5px;
		color: var(--ink-muted);
		text-align: center;
		margin: 4px 0 0;
		line-height: 1.5;
	}
	@media (max-width: 640px) {
		.wrap {
			padding: 14px 14px 48px;
		}
		.card {
			padding: 16px;
		}
		h1 {
			font-size: 22px;
		}
		.search-input {
			min-width: 0;
			width: 100%;
		}
	}
</style>
