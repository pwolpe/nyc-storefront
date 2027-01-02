<script lang="ts">
	import type { PageData } from './$types';
	import type { LenderPortfolioResponse, RealEstateAssetClass } from '$lib/types';
	import { formatCompactMoney } from '$lib/landlordPortfolio';
	import { LENDER_CATALOG } from '$lib/realEstateGraph';
	import { computeCurrentCityState } from '$lib/currentCityState';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { numFmt } from '$lib/format';
	import { warmBuilding } from '$lib/clientCache';
	import TopBar from '$lib/components/TopBar.svelte';
	import LandlordPortfolioMap from '$lib/components/LandlordPortfolioMap.svelte';

	let { data }: { data: PageData } = $props();

	const cityRate = $derived(computeCurrentCityState(data.clustersData, liveSignals.livePulse).currentRate);
	const lender = $derived<LenderPortfolioResponse | null>(data.lender ?? null);

	let boroFilter = $state<string>('All');
	let assetFilter = $state<RealEstateAssetClass | 'all'>('all');
	let borrowerFilter = $state<string>('');
	let showAllDeals = $state(false);

	const boroughs = $derived.by(() => {
		if (!lender) return [] as string[];
		return Object.entries(lender.boroughCounts)
			.sort((a, b) => b[1] - a[1])
			.map(([b]) => b);
	});

	const filteredDeals = $derived.by(() => {
		if (!lender) return [];
		return lender.deals.filter((d) => {
			if (boroFilter !== 'All' && d.borough !== boroFilter) return false;
			if (assetFilter !== 'all' && d.assetClass !== assetFilter) return false;
			if (borrowerFilter && (d.borrower || '').toLowerCase() !== borrowerFilter.toLowerCase()) return false;
			return true;
		});
	});

	const visibleDeals = $derived(showAllDeals ? filteredDeals : filteredDeals.slice(0, 30));

	const otherFeaturedLenders = $derived(
		LENDER_CATALOG.filter((c) => c.slug !== lender?.slug).slice(0, 8)
	);

	function fmtDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		const d = new Date(iso + 'T12:00:00');
		if (!Number.isFinite(d.getTime())) return iso;
		return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
	}
</script>

<svelte:head>
	<title>{lender ? `${lender.name} — NYC Real Estate Lender Portfolio` : 'NYC Real Estate Lender'} | NYC Real Estate</title>
	<meta
		name="description"
		content={lender?.summaryLine || 'Explore NYC commercial and multifamily real estate financings by bank and lender from ACRIS public records.'}
	/>
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Lender" />

	<main class="lender-wrap">
		{#if !lender}
			<section class="empty-card surface">
				<h1>Lender not found</h1>
				<p>We could not load recent NYC ACRIS financing records for this lender.</p>
				<a href="/pulse?view=deals" class="btn-link">Browse Live NYC Deal Tape →</a>
			</section>
		{:else}
			<header class="hero surface">
				<div class="hero-top">
					<div class="hero-copy">
						<span class="kicker">NYC REAL ESTATE LENDER · ACRIS RECORDED MORTGAGES &amp; CEMAS</span>
						<h1>{lender.name}</h1>
						<p class="summary">{lender.summaryLine}</p>
					</div>
					<a href="/pulse?view=deals" class="tape-link">Live NYC Deal Tape →</a>
				</div>

				<div class="kpi-row">
					<div class="kpi">
						<b>{formatCompactMoney(lender.totalVolume)}</b>
						<span>Tracked loan volume</span>
					</div>
					<div class="kpi">
						<b>{numFmt(lender.totalDeals)}</b>
						<span>Recent financings</span>
					</div>
					<div class="kpi">
						<b>{numFmt(lender.uniqueBuildings)}</b>
						<span>NYC properties</span>
					</div>
					<div class="kpi">
						<b>{lender.medianLoan ? formatCompactMoney(lender.medianLoan) : '—'}</b>
						<span>Median loan size</span>
					</div>
				</div>

				{#if lender.assetClassCounts.length > 0}
					<div class="mix-strip" aria-label="Filter by asset class">
						<button
							type="button"
							class="chip"
							class:active={assetFilter === 'all'}
							onclick={() => (assetFilter = 'all')}
						>
							All asset classes ({lender.totalDeals})
						</button>
						{#each lender.assetClassCounts as ac (ac.assetClass)}
							<button
								type="button"
								class="chip"
								class:active={assetFilter === ac.assetClass}
								onclick={() => (assetFilter = assetFilter === ac.assetClass ? 'all' : ac.assetClass)}
							>
								<span>{ac.label}</span>
								<em>{ac.count} · {formatCompactMoney(ac.volume)}</em>
							</button>
						{/each}
					</div>
				{/if}
			</header>

			{#if lender.mapPoints.length > 0}
				<section class="panel surface">
					<div class="panel-head">
						<h2>Financed Properties Map</h2>
						<span class="sub">{lender.mapPoints.length} geocoded NYC lots</span>
					</div>
					<LandlordPortfolioMap
						entityName={lender.name}
						points={lender.mapPoints.map((p) => ({
							bbl: p.bbl,
							address: p.address,
							borough: p.borough,
							lat: p.lat,
							lng: p.lng,
							href: p.href,
							status: p.residentialUnits && p.residentialUnits > 0 ? 'residential' : 'active',
							statusLabel: p.bldgArea ? `${numFmt(p.bldgArea)} sq ft` : 'Financed property',
							metaLine: p.residentialUnits && p.residentialUnits > 0 ? `${p.residentialUnits} res. units` : null
						}))}
					/>
				</section>
			{/if}

			{#if lender.topBorrowers.length > 0}
				<section class="panel surface">
					<div class="panel-head">
						<h2>Top Active Borrowers</h2>
						{#if borrowerFilter}
							<button type="button" class="clear-btn" onclick={() => (borrowerFilter = '')}>
								Clear filter ({borrowerFilter}) ×
							</button>
						{:else}
							<span class="sub">Click a borrower to filter deals or open their full NYC portfolio</span>
						{/if}
					</div>
					<div class="borrower-grid">
						{#each lender.topBorrowers as b (b.name)}
							<div class="borrower-card" class:active={borrowerFilter === b.name}>
								<button
									type="button"
									class="b-filter-btn"
									onclick={() => (borrowerFilter = borrowerFilter === b.name ? '' : b.name)}
								>
									<strong>{b.name}</strong>
									<span>{b.dealCount} {b.dealCount === 1 ? 'loan' : 'loans'} · {formatCompactMoney(b.totalAmount)}</span>
								</button>
								<a href={b.href} class="b-port-link" title="Open full owner portfolio">
									Portfolio →
								</a>
							</div>
						{/each}
					</div>
				</section>
			{/if}

			<section class="panel surface">
				<div class="panel-head">
					<h2>Recorded NYC Financings ({filteredDeals.length})</h2>
					{#if boroughs.length > 1}
						<div class="boro-pills">
							<button
								type="button"
								class="pill"
								class:active={boroFilter === 'All'}
								onclick={() => (boroFilter = 'All')}
							>
								All
							</button>
							{#each boroughs as b (b)}
								<button
									type="button"
									class="pill"
									class:active={boroFilter === b}
									onclick={() => (boroFilter = b)}
								>
									{b}
								</button>
							{/each}
						</div>
					{/if}
				</div>

				{#if visibleDeals.length === 0}
					<p class="empty-msg">No financings match the active filters.</p>
				{:else}
					<div class="deal-list">
						{#each visibleDeals as d (d.documentId + ':' + d.bbl)}
							<div class="deal-row">
								<div class="d-date">{fmtDate(d.date)}</div>
								<div class="d-main">
									<div class="d-title-line">
										<a
											href={d.buildingHref}
											class="d-addr"
											onmouseenter={() => warmBuilding(d.bbl)}
										>
											{d.address}
										</a>
										<span class="d-tag">{d.assetClassLabel}</span>
										<span class="d-boro">{d.borough}</span>
									</div>
									<div class="d-meta">
										<span>{d.label}{#if d.collapsedDocCount > 1}{' '}({d.collapsedDocCount} filings){/if}</span>
										{#if d.borrower}
											<span>·</span>
											{#if d.borrowerHref}
												<a href={d.borrowerHref} class="d-borrower">{d.borrower}</a>
											{:else}
												<span>{d.borrower}</span>
											{/if}
										{/if}
										{#if d.bldgArea}
											<span>· {numFmt(d.bldgArea)} sq ft</span>
										{/if}
										{#if d.residentialUnits && d.residentialUnits > 0}
											<span>· {d.residentialUnits} units</span>
										{/if}
									</div>
								</div>
								<div class="d-amt">
									<strong>{d.amount ? formatCompactMoney(d.amount) : 'Unpriced'}</strong>
								</div>
							</div>
						{/each}
					</div>
					{#if filteredDeals.length > 30 && !showAllDeals}
						<button type="button" class="more-btn" onclick={() => (showAllDeals = true)}>
							Show all {filteredDeals.length} financings
						</button>
					{/if}
				{/if}
			</section>

			<section class="panel surface">
				<div class="panel-head">
					<h2>Explore Other Major NYC Lenders</h2>
				</div>
				<div class="other-lenders">
					{#each otherFeaturedLenders as c (c.slug)}
						<a href="/lender/{c.slug}" class="lender-chip">
							<span>{c.name}</span>
							<em>{c.category}</em>
						</a>
					{/each}
				</div>
			</section>
		{/if}
	</main>
</div>

<style>
	.page-shell {
		min-height: 100vh;
		background: var(--bg, #f7f6f2);
		color: var(--ink, #171717);
	}
	.lender-wrap {
		max-width: 1060px;
		margin: 0 auto;
		padding: 24px 18px 64px;
		display: flex;
		flex-direction: column;
		gap: 18px;
	}
	.surface {
		background: #fff;
		border: 1px solid rgba(23, 23, 23, 0.1);
		border-radius: 14px;
	}
	.hero {
		padding: 22px 24px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.hero-top {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
	}
	.kicker {
		display: block;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: #6b6860;
		margin-bottom: 6px;
	}
	h1 {
		margin: 0 0 8px;
		font-size: clamp(24px, 3vw, 32px);
		line-height: 1.15;
		letter-spacing: -0.02em;
	}
	.summary {
		margin: 0;
		font-size: 14.5px;
		line-height: 1.5;
		color: #3f3d38;
		max-width: 720px;
	}
	.tape-link,
	.btn-link {
		font-size: 13px;
		font-weight: 600;
		color: #1d4ed8;
		text-decoration: none;
		white-space: nowrap;
	}
	.tape-link:hover,
	.btn-link:hover {
		text-decoration: underline;
	}
	.kpi-row {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 12px;
	}
	.kpi {
		padding: 12px 14px;
		border-radius: 10px;
		background: #faf9f6;
		border: 1px solid rgba(23, 23, 23, 0.07);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.kpi b {
		font-size: 20px;
		font-weight: 700;
		letter-spacing: -0.015em;
	}
	.kpi span {
		font-size: 12px;
		color: #6b6860;
	}
	.mix-strip {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 11px;
		border-radius: 999px;
		border: 1px solid rgba(23, 23, 23, 0.14);
		background: #fff;
		font-size: 12.5px;
		cursor: pointer;
		color: #171717;
	}
	.chip em {
		font-style: normal;
		color: #6b6860;
		font-size: 11.5px;
	}
	.chip.active {
		background: #171717;
		color: #fff;
		border-color: #171717;
	}
	.chip.active em {
		color: rgba(255, 255, 255, 0.78);
	}
	.panel {
		padding: 20px 22px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.panel-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	h2 {
		margin: 0;
		font-size: 16px;
		font-weight: 700;
		letter-spacing: -0.01em;
	}
	.sub {
		font-size: 12.5px;
		color: #6b6860;
	}
	.clear-btn {
		border: 1px solid rgba(23, 23, 23, 0.18);
		background: #faf9f6;
		border-radius: 999px;
		padding: 4px 10px;
		font-size: 12px;
		cursor: pointer;
	}
	.borrower-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
		gap: 10px;
	}
	.borrower-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 10px 12px;
		border: 1px solid rgba(23, 23, 23, 0.1);
		border-radius: 10px;
		background: #faf9f6;
	}
	.borrower-card.active {
		border-color: #171717;
		background: #f1efe9;
	}
	.b-filter-btn {
		border: none;
		background: none;
		padding: 0;
		text-align: left;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.b-filter-btn strong {
		font-size: 13px;
		color: #171717;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.b-filter-btn span {
		font-size: 12px;
		color: #6b6860;
	}
	.b-port-link {
		font-size: 12px;
		font-weight: 600;
		color: #1d4ed8;
		text-decoration: none;
		white-space: nowrap;
	}
	.b-port-link:hover {
		text-decoration: underline;
	}
	.boro-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pill {
		border: 1px solid rgba(23, 23, 23, 0.14);
		background: #fff;
		border-radius: 999px;
		padding: 4px 10px;
		font-size: 12px;
		cursor: pointer;
	}
	.pill.active {
		background: #171717;
		color: #fff;
		border-color: #171717;
	}
	.deal-list {
		display: flex;
		flex-direction: column;
	}
	.deal-row {
		display: grid;
		grid-template-columns: 76px minmax(0, 1fr) auto;
		gap: 14px;
		align-items: center;
		padding: 11px 0;
		border-top: 1px solid rgba(23, 23, 23, 0.08);
	}
	.deal-row:first-child {
		border-top: none;
		padding-top: 2px;
	}
	.d-date {
		font-size: 12px;
		color: #6b6860;
		font-variant-numeric: tabular-nums;
	}
	.d-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.d-title-line {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.d-addr {
		font-size: 14px;
		font-weight: 650;
		color: #171717;
		text-decoration: none;
	}
	.d-addr:hover {
		color: #1d4ed8;
		text-decoration: underline;
	}
	.d-tag {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 999px;
		background: #f1efe9;
		color: #3f3d38;
	}
	.d-boro {
		font-size: 12px;
		color: #6b6860;
	}
	.d-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		font-size: 12.5px;
		color: #5b5850;
	}
	.d-borrower {
		color: #1d4ed8;
		text-decoration: none;
	}
	.d-borrower:hover {
		text-decoration: underline;
	}
	.d-amt strong {
		font-size: 14px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.more-btn {
		align-self: flex-start;
		padding: 8px 14px;
		border-radius: 9px;
		border: 1px solid rgba(23, 23, 23, 0.16);
		background: #faf9f6;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.other-lenders {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.lender-chip {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 7px 12px;
		border-radius: 10px;
		border: 1px solid rgba(23, 23, 23, 0.1);
		background: #faf9f6;
		text-decoration: none;
		color: #171717;
		font-size: 13px;
		font-weight: 600;
	}
	.lender-chip em {
		font-style: normal;
		font-size: 11.5px;
		font-weight: 400;
		color: #6b6860;
	}
	.lender-chip:hover {
		border-color: #171717;
	}
	.empty-card {
		padding: 36px 24px;
		text-align: center;
	}
	.empty-msg {
		margin: 0;
		font-size: 13.5px;
		color: #6b6860;
	}
	@media (max-width: 720px) {
		.kpi-row {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.deal-row {
			grid-template-columns: minmax(0, 1fr) auto;
		}
		.d-date {
			grid-column: 1 / -1;
			margin-bottom: -8px;
		}
	}
</style>
