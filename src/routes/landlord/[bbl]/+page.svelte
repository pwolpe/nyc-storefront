<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type { LandlordXrayResponse } from '$lib/types';
	import { numFmt, pct } from '$lib/format';
	import { xrayClientCache, warmBuilding, warmResidential } from '$lib/clientCache';
	import { downloadCsv } from '$lib/csvExport';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);
	const bbl = $derived((page.params.bbl || '').split('.')[0].trim());
	const ownerParam = $derived(page.url.searchParams.get('owner') || '');

	let xray = $state<LandlordXrayResponse | null>(null);
	let loading = $state(true);
	let onlyVacant = $state(false);

	onMount(async () => {
		const hit = xrayClientCache.get(bbl);
		if (hit) {
			xray = hit;
			loading = false;
			return;
		}
		try {
			const params = new URLSearchParams({ bbl, owner: ownerParam });
			const res = await fetch(`/api/landlord-xray?${params.toString()}`);
			if (res.ok) {
				const parsed = (await res.json()) as LandlordXrayResponse;
				xrayClientCache.set(bbl, parsed);
				xray = parsed;
			}
		} finally {
			loading = false;
		}
	});

	const visibleBuildings = $derived.by(() => {
		const list = xray?.buildings ?? [];
		return onlyVacant ? list.filter((b) => b.vacant > 0) : list;
	});

	const otherBuildings = $derived(xray?.otherBuildings ?? []);

	const vacRate = $derived(
		xray && xray.totalStorefronts > 0 ? xray.vacantStorefronts / xray.totalStorefronts : 0
	);

	function exportLandlordCsv() {
		if (!xray) return;
		if (visibleBuildings.length > 0) {
			downloadCsv(
				`landlord-portfolio-${bbl}.csv`,
				['Entity', 'Address', 'Borough', 'BBL', 'Vacant Storefronts', 'Total Storefronts', 'Consecutive Vacant Yrs', 'URL'],
				visibleBuildings.map((b) => [
					xray!.entityName,
					b.address,
					b.borough,
					b.bbl,
					b.vacant,
					b.total,
					b.vacantYears,
					b.href ? `https://nycstorefront.com${b.href}` : ''
				])
			);
		} else if (otherBuildings.length > 0) {
			downloadCsv(
				`landlord-portfolio-${bbl}.csv`,
				['Entity', 'Address', 'Borough', 'BBL', 'Type', 'URL'],
				otherBuildings.map((b) => [
					xray!.entityName,
					b.address,
					b.borough,
					b.bbl,
					'Residential / Non-DOF Retail',
					b.href ? `https://nycstorefront.com${b.href}` : ''
				])
			);
		}
	}
</script>

<svelte:head>
	<title>{xray ? `${xray.entityName} — Landlord Portfolio` : 'Landlord Scorecard'} | NYC Storefront Vacancy</title>
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Landlord" />

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">Landlord X-Ray · Unmasking Portfolio…</span>
				<p class="sub">Cross-referencing NYC HPD, NY State DOS LLC registry, MapPLUTO &amp; DOF filings…</p>
			</div>
		{:else if !xray}
			<div class="card surface">
				<h1>Landlord portfolio unavailable</h1>
				<p class="sub">No linked NYC building portfolio could be resolved for BBL {bbl}.</p>
			</div>
		{:else}
			<header class="card surface">
				<div class="head-row">
					<div>
						<span class="kicker">Landlord Portfolio Scorecard · Matched via {xray.matchedVia}</span>
						<h1>{xray.entityName}</h1>
						{#if xray.businessAddress}
							<p class="sub">Registered office: {xray.businessAddress}</p>
						{/if}
					</div>
					<div class="actions">
						<ShareButton
							compact
							summary="{xray.entityName}: {xray.vacantStorefronts}/{xray.totalStorefronts} empty NYC storefronts across {xray.totalBuildings} buildings"
						/>
						<button type="button" class="export-btn" onclick={exportLandlordCsv}>
							Export CSV ↓
						</button>
					</div>
				</div>

				<div class="kpis">
					<div class="kpi">
						<strong>{numFmt(xray.totalBuildings)}</strong>
						<span>Linked NYC buildings</span>
					</div>
					<div class="kpi">
						<strong>{numFmt(xray.commercialBuildings)}</strong>
						<span>With registered storefronts</span>
					</div>
					<div class="kpi">
						<strong class:hot={vacRate >= 0.16}>{pct(vacRate, 1)}</strong>
						<span>Portfolio vacancy (NYC avg {pct(cityRate, 1)})</span>
					</div>
					<div class="kpi">
						<strong class:hot={xray.vacantStorefronts > 0}>
							{numFmt(xray.vacantStorefronts)} / {numFmt(xray.totalStorefronts)}
						</strong>
						<span>Storefronts reported empty</span>
					</div>
				</div>
			</header>

			{#if visibleBuildings.length > 0 || otherBuildings.length === 0}
				<section class="card surface">
					<div class="list-head">
						<span class="kicker">Commercial Portfolio ({visibleBuildings.length})</span>
						{#if (xray.buildings?.length ?? 0) > 0}
							<label class="toggle">
								<input type="checkbox" bind:checked={onlyVacant} />
								<span>Only show buildings with empty storefronts</span>
							</label>
						{/if}
					</div>

					{#if visibleBuildings.length === 0}
						<p class="sub">No matching commercial storefront buildings in this portfolio.</p>
					{:else}
						<div class="rows">
							{#each visibleBuildings as b (b.bbl)}
								<div class="row">
									<div class="r-main">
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
										<span class="r-sub">{b.borough} · BBL {b.bbl}</span>
									</div>
									<div class="r-stat">
										<span class="pill" class:vac={b.vacant > 0}>
											{b.vacant > 0 ? `${b.vacant}/${b.total} empty` : `${b.total} open`}
										</span>
										{#if b.vacantYears >= 2}
											<span class="yrs">Empty {b.vacantYears} yrs</span>
										{/if}
									</div>
								</div>
							{/each}
						</div>
					{/if}
				</section>
			{/if}

			{#if otherBuildings.length > 0}
				<section class="card surface">
					<div class="list-head">
						<span class="kicker">
							{visibleBuildings.length > 0
								? `Other Linked NYC Buildings (${otherBuildings.length})`
								: `Linked NYC Buildings (${otherBuildings.length} of ${xray.totalBuildings})`}
						</span>
						<span class="sub">HPD-registered residential &amp; non-DOF retail properties</span>
					</div>
					<div class="rows">
						{#each otherBuildings as b (b.bbl)}
							<div class="row">
								<div class="r-main">
									{#if b.href}
										<a
											href={b.href}
											class="r-title"
											onmouseenter={() => {
												warmBuilding(b.bbl);
												warmResidential(b.bbl);
											}}
										>
											{b.address}{b.isCurrent ? ' (this building)' : ''}
										</a>
									{:else}
										<strong class="r-title">{b.address}{b.isCurrent ? ' (this building)' : ''}</strong>
									{/if}
									<span class="r-sub">{b.borough} · BBL {b.bbl}</span>
								</div>
								<div class="r-stat">
									{#if b.href}
										<a
											href={b.href}
											class="pill"
											onmouseenter={() => {
												warmBuilding(b.bbl);
												warmResidential(b.bbl);
											}}
										>
											Inspect →
										</a>
									{:else}
										<span class="pill muted">Residential</span>
									{/if}
								</div>
							</div>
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

	.wrap {
		width: 100%;
		max-width: 960px;
		margin: 0 auto;
		padding: 24px 20px 56px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.card {
		padding: 20px 24px;
		display: flex;
		flex-direction: column;
		gap: 14px;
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
	}

	.export-btn {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 6px 11px;
		border: 1px solid var(--ink);
		border-radius: 5px;
		background: var(--ink);
		color: #ffffff;
		cursor: pointer;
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

	.kpi span {
		font-size: 11px;
		color: var(--muted);
	}

	.list-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
		cursor: pointer;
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
		padding: 10px 0;
		border-bottom: 1px solid var(--rule);
	}

	.row:last-child {
		border-bottom: 0;
	}

	.r-main {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.r-title {
		font-size: 13.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}

	a.r-title:hover {
		color: var(--accent);
	}

	.r-sub {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	.r-stat {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.pill {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 4px;
		background: #ecfdf5;
		color: #0e7c4f;
		text-decoration: none;
	}

	.pill.muted {
		background: var(--page);
		color: var(--muted);
		border: 1px solid var(--rule);
	}

	.pill.vac {
		background: #fef2f2;
		color: #c4281c;
	}

	.yrs {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}
</style>
