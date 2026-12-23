<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type { ClusterProps } from '$lib/types';
	import type { DistrictScorecardResponse } from '../../api/district/[id]/+server';
	import { numFmt, pct, ptsDiff } from '$lib/format';
	import { warmBuilding, warmClusterShard, warmResidential } from '$lib/clientCache';
	import { clusterHref } from '$lib/urls';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);
	const districtNum = $derived(parseInt(page.params.id || '3', 10) || 3);

	const clusterById = $derived.by(() => {
		const m = new Map<string, ClusterProps>();
		for (const f of data.clustersData.clusters.features) {
			m.set(f.properties.id, f.properties);
		}
		return m;
	});

	let scorecard = $state<DistrictScorecardResponse | null>(null);
	let loading = $state(true);

	$effect(() => {
		const d = districtNum;
		let cancelled = false;
		loading = true;
		fetch(`/api/district/${d}`)
			.then((r) => (r.ok ? (r.json() as Promise<DistrictScorecardResponse>) : null))
			.then((res) => {
				if (!cancelled) scorecard = res;
			})
			.catch(() => {
				if (!cancelled) scorecard = null;
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});
		return () => {
			cancelled = true;
		};
	});
</script>

<svelte:head>
	<title>NYC Council District {districtNum} — Storefront Scorecard | NYC Storefront Vacancy</title>
	<meta name="description" content="Storefront vacancy, active post-2025 reopenings, and top vacant-storefront owners in NYC Council District {districtNum}." />
	<meta property="og:url" content="https://nycstorefront.com/district/{districtNum}" />
	<meta property="og:title" content="NYC Council District {districtNum} — Storefront Scorecard" />
	<meta property="og:description" content="Storefront vacancy, active post-2025 reopenings, and top vacant-storefront owners in NYC Council District {districtNum}." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="NYC Council District {districtNum} — Storefront Scorecard" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="District {districtNum}" />

	<main class="wrap">
		<header class="card surface">
			<div class="head-row">
				<div>
					<span class="kicker">
						NYC City Council District Scorecard{scorecard?.boroughs.length ? ` · ${scorecard.boroughs.join(' / ')}` : ''}
					</span>
					<h1>Council District {districtNum}</h1>
					<p class="sub">
						Commercial storefront vacancy, active post-2025 reopenings, and top vacant-storefront
						owners inside District {districtNum}.
					</p>
				</div>
				<div class="actions">
					<select
						aria-label="Switch NYC Council District"
						value={districtNum}
						onchange={(e) => goto(`/district/${(e.currentTarget as HTMLSelectElement).value}`)}
					>
						{#each Array.from({ length: 51 }, (_, i) => i + 1) as n}
							<option value={n}>District {n}</option>
						{/each}
					</select>
					<ShareButton
						compact
						summary="NYC Council District {districtNum} Storefront Scorecard: {scorecard ? `${pct(scorecard.vacancyRate, 1)} vacancy (${scorecard.vacantStorefronts}/${scorecard.totalStorefronts} empty)` : ''}"
					/>
				</div>
			</div>

			{#if loading}
				<p class="sub">Compiling PLUTO, DOF &amp; live openings for District {districtNum}…</p>
			{:else if scorecard}
				<div class="kpis">
					<div class="kpi" data-cite="dof_storefronts" data-cite-field="Council District storefront vacancy rate">
						<strong class:hot={scorecard.vacancyRate >= 0.16}>{pct(scorecard.vacancyRate, 1)}</strong>
						<span>DOF Vacancy ({ptsDiff(scorecard.vacancyRate, cityRate)} vs NYC)</span>
					</div>
					<div class="kpi" data-cite="dof_storefronts" data-cite-field="Vacant vs. total commercial storefronts">
						<strong>{numFmt(scorecard.vacantStorefronts)} / {numFmt(scorecard.totalStorefronts)}</strong>
						<span>Commercial buildings empty</span>
					</div>
					<div class="kpi" data-cite="live_vacancy_model" data-cite-field="Post-DOF reopenings & commercial filings">
						<strong class="ok">{numFmt(scorecard.reopenedCount + scorecard.filingCount)}</strong>
						<span>Reopened ({scorecard.reopenedCount}) &amp; filings ({scorecard.filingCount})</span>
					</div>
					{#if scorecard.redevCount > 0}
						<div class="kpi" data-cite="dob_permits" data-cite-field="Full demolition & new building permits">
							<strong>{numFmt(scorecard.redevCount)}</strong>
							<span>Demo / redevelopment sites</span>
						</div>
					{:else}
						<div class="kpi" data-cite="cscl" data-cite-field="Street-aligned commercial clusters">
							<strong>{numFmt(scorecard.clusterIds.length)}</strong>
							<span>Commercial clusters in district</span>
						</div>
					{/if}
				</div>
			{/if}
		</header>

		{#if scorecard && !loading}
			<div class="grid">
				<section class="card surface">
					<span class="kicker">Notable Storefronts &amp; Activity ({scorecard.notableSites.length})</span>
					<div class="rows">
						{#each scorecard.notableSites as s (s.bbl)}
							<a
								href={s.href}
								class="row"
								onmouseenter={() => {
									warmBuilding(s.bbl);
									warmResidential(s.bbl);
								}}
							>
								<span class="badge st-{s.status}">{s.status}</span>
								<div class="r-copy">
									<strong>{s.address}</strong>
									<span>{s.label}{#if s.owner} · {s.owner}{/if}</span>
								</div>
								<span class="go">→</span>
							</a>
						{/each}
					</div>
				</section>

				<aside class="side">
					{#if scorecard.topVacantLandlords.length > 0}
						<section class="card surface">
							<span class="kicker">Top Vacant Owners in District {districtNum}</span>
							<div class="rows">
								{#each scorecard.topVacantLandlords as l (l.owner)}
									<a
										href="/landlord/{l.sampleBbl}?owner={encodeURIComponent(l.owner)}"
										class="row"
									>
										<div class="r-copy">
											<strong>{l.owner}</strong>
											<span>{l.vacantBuildings} empty of {l.buildings} retail bldgs</span>
										</div>
										<span class="go">X-Ray →</span>
									</a>
								{/each}
							</div>
						</section>
					{/if}

					{#if scorecard.clusterIds.length > 0}
						<section class="card surface">
							<span class="kicker">Clusters in District {districtNum}</span>
							<div class="rows">
								{#each scorecard.clusterIds as item (item.id)}
									{@const c = clusterById.get(item.id)}
									{#if c}
										<a
											href={clusterHref(c)}
											class="row"
											onmouseenter={() => warmClusterShard(item.id)}
										>
											<div class="r-copy">
												<strong>{c.name}</strong>
												<span>{c.borough} · {pct(c.vacancy_rate, 1)} empty</span>
											</div>
											<span class="go">→</span>
										</a>
									{/if}
								{/each}
							</div>
						</section>
					{/if}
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

	.wrap {
		width: 100%;
		max-width: 1120px;
		margin: 0 auto;
		padding: 24px 20px 56px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.card {
		padding: 18px 22px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.head-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 12px;
		flex-wrap: wrap;
	}

	h1 {
		font-size: 24px;
		margin: 4px 0;
		letter-spacing: -0.025em;
	}

	.sub {
		margin: 0;
		font-size: 13px;
		color: var(--muted);
	}

	.actions {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}

	.actions select {
		font-family: var(--font-mono);
		font-size: 11px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: #ffffff;
	}

	.kpis {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 12px;
		padding-top: 14px;
		border-top: 1px solid var(--rule);
	}

	@media (max-width: 720px) {
		.kpis {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.kpi strong {
		display: block;
		font-family: var(--font-mono);
		font-size: 20px;
		font-weight: 700;
	}

	.kpi strong.hot {
		color: #c4281c;
	}

	.kpi strong.ok {
		color: #0e7c4f;
	}

	.kpi span {
		font-size: 11px;
		color: var(--muted);
	}

	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 340px;
		gap: 16px;
		align-items: start;
	}

	@media (max-width: 920px) {
		.grid {
			grid-template-columns: 1fr;
		}
	}

	.side {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.rows {
		display: flex;
		flex-direction: column;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 9px 0;
		border-bottom: 1px solid var(--rule);
		text-decoration: none;
		color: var(--ink);
	}

	.row:last-child {
		border-bottom: 0;
	}

	.row:hover strong {
		color: var(--accent);
	}

	.r-copy {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.r-copy strong {
		font-size: 13px;
		font-weight: 600;
	}

	.r-copy span {
		font-size: 11.5px;
		color: var(--muted);
	}

	.badge {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		padding: 2px 6px;
		border-radius: 4px;
	}

	.badge.st-reopened {
		background: #ecfdf5;
		color: #0e7c4f;
	}

	.badge.st-redev {
		background: #f1f5f9;
		color: #334155;
	}

	.badge.st-filing {
		background: #f0fdfa;
		color: #0f766e;
	}

	.badge.st-vacant {
		background: #fef2f2;
		color: #c4281c;
	}

	.go {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
		flex: none;
	}
</style>
