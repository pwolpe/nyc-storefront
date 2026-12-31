<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type { LandlordXrayResponse } from '$lib/types';
	import { numFmt, pct } from '$lib/format';
	import { managingAgentHref } from '$lib/managingAgent';
	import { formatHpdOfficersSummary } from '$lib/buildingViewModel';
	import { cite } from '$lib/cite';
	import type { SourceId } from '$lib/dataSources';
	import {
		getMergedLiveReconciliations,
		xrayClientCache,
		warmBuilding,
		warmResidential
	} from '$lib/clientCache';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { isConfirmedOperatingOpening } from '$lib/currentVacancy';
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

	const openingsByBbl = $derived(liveSignals.openings?.byBbl ?? {});
	const closingsByBbl = $derived(liveSignals.closings?.byBbl ?? {});
	const liveByBbl = $derived(getMergedLiveReconciliations(liveSignals.liveReconciliations));

	function buildingLiveBadge(
		buildingBbl: string
	): { kind: 'evicted' | 'closed' | 'reopened' | 'filing'; text: string; title: string } | null {
		const clean = (buildingBbl || '').split('.')[0].trim();
		if (!clean) return null;
		const rec = liveByBbl[clean];
		const csig = closingsByBbl[clean];
		const osig = openingsByBbl[clean];
		if (rec?.status === 'reopened' || isConfirmedOperatingOpening(osig)) {
			const label = rec?.businessName || osig?.label || 'Active business';
			return { kind: 'reopened', text: "Reopened '26", title: `${label} verified open since DOF 2025` };
		}
		if (csig) {
			return {
				kind: csig.kind === 'evicted' ? 'evicted' : 'closed',
				text: csig.kind === 'evicted' ? "Evicted '26" : "Closed '26",
				title: `${csig.label} — ${csig.detail}`
			};
		}
		if (rec?.status === 'closed') {
			return {
				kind: 'closed',
				text: "Closed '26",
				title: `Verified closed since DOF ${rec.dofYear}`
			};
		}
		if (osig) {
			return {
				kind: 'filing',
				text: '2026 filing',
				title: `${osig.label} (${osig.sources.join('+')})`
			};
		}
		return null;
	}

	const portfolioLive2026 = $derived.by(() => {
		let reopened = 0;
		let closed = 0;
		let evicted = 0;
		for (const b of xray?.buildings ?? []) {
			const badge = buildingLiveBadge(b.bbl);
			if (!badge) continue;
			if (badge.kind === 'reopened') reopened++;
			else if (badge.kind === 'evicted') {
				closed++;
				evicted++;
			} else if (badge.kind === 'closed') closed++;
		}
		return { reopened, closed, evicted };
	});

	const visibleBuildings = $derived.by(() => {
		const list = xray?.buildings ?? [];
		return onlyVacant
			? list.filter((b) => {
					const badge = buildingLiveBadge(b.bbl);
					return b.vacant > 0 || badge?.kind === 'evicted' || badge?.kind === 'closed';
				})
			: list;
	});

	const otherBuildings = $derived(xray?.otherBuildings ?? []);

	const vacRate = $derived(
		xray && xray.totalStorefronts > 0 ? xray.vacantStorefronts / xray.totalStorefronts : 0
	);

	const xraySrc = $derived.by((): SourceId => {
		if (xray?.matchedVia === 'NYS DOS Registry') return 'nys_dos';
		if (xray?.matchedVia === 'NYC Owner Name') return 'mappluto';
		return 'hpd_registrations';
	});
</script>

<svelte:head>
	<title>{xray ? `${xray.entityName} — Owner Portfolio` : ownerParam ? `${ownerParam} — Owner Portfolio` : 'Owner Portfolio'} | NYC Storefront Vacancy</title>
	<meta property="og:url" content="https://nycstorefront.com/landlord/{bbl}" />
	<meta property="og:title" content="{xray ? xray.entityName : ownerParam || 'Landlord Portfolio'} — NYC Storefront Vacancy" />
	<meta property="og:description" content="Linked NYC buildings and storefront vacancy portfolio across NYC HPD, NYS DOS, MapPLUTO & DOF records." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="{xray ? xray.entityName : ownerParam || 'Landlord Portfolio'} — NYC Storefront Vacancy" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Landlord" />

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">Owner Portfolio · Querying Public Records…</span>
				<p class="sub">Cross-referencing NYC HPD, NY State DOS entity filings, MapPLUTO &amp; DOF records…</p>
			</div>
		{:else if !xray}
			<div class="card surface">
				<h1>Owner portfolio unavailable</h1>
				<p class="sub">No linked NYC building portfolio could be resolved for BBL {bbl}.</p>
			</div>
		{:else}
			<header class="card surface">
				<div class="head-row">
					<div>
						<span class="kicker">Owner Portfolio Summary · Matched via {xray.matchedVia}</span>
						<h1
							use:cite={{
								source: xraySrc,
								field: xray.matchedVia,
								detail: `Resolved from ${xray.matchedVia} for BBL ${bbl} (${xray.plutoOwner})`
							}}
						>
							{xray.entityName}
						</h1>
						{#if xray.officers && xray.officers.length > 0}
							{@const officersLine = formatHpdOfficersSummary(xray.officers)}
							{#if officersLine}
								<p
									class="sub"
									use:cite={{
										source: 'hpd_registrations',
										field: 'Registered LLC officers (HPD)',
										detail: 'Corporate officers/principals listed on the building’s annual NYC HPD registration (distinct from managing agent; HPD does not publish equity percentages).'
									}}
								>
									HPD Officers: {officersLine}
								</p>
							{/if}
						{/if}
						{#if xray.businessAddress}
							<p
								class="sub"
								use:cite={{
									source:
										xray.businessAddressSource === 'nys_dos'
											? 'nys_dos'
											: xray.businessAddressSource === 'hpd'
												? 'hpd_registrations'
												: xraySrc,
									field: 'Registered business address',
									detail:
										xray.businessAddressSource === 'nys_dos'
											? 'Service-of-process address filed with NYS Dept. of State'
											: `Business office address filed via ${xray.matchedVia}`
								}}
							>
								Registered office: {xray.businessAddress}
							</p>
						{/if}
						{#if xray.managingAgent && xray.managingAgent.toLowerCase() !== xray.entityName.toLowerCase()}
							<p class="sub">
								HPD Managing Agent:
								<a
									href={managingAgentHref(xray.managingAgent, { bbl })}
									class="inline-link"
									title="View all NYC buildings managed by {xray.managingAgent}"
								>
									{xray.managingAgent} ↗
								</a>
							</p>
						{/if}
					</div>
					<div class="actions">
						<ShareButton
							compact
							summary="{xray.entityName}: {xray.vacantStorefronts}/{xray.totalStorefronts} empty NYC storefronts across {xray.totalBuildings} buildings"
						/>
					</div>
				</div>

				<div class="kpis">
					<div class="kpi" data-cite="hpd_registrations,nys_dos,mappluto" data-cite-field="Linked properties by owner entity & business address">
						<strong>{numFmt(xray.totalBuildings)}</strong>
						<span>Linked NYC buildings</span>
					</div>
					<div class="kpi" data-cite="dof_storefronts" data-cite-field="Buildings with DOF storefront filings">
						<strong>{numFmt(xray.commercialBuildings)}</strong>
						<span>With registered storefronts</span>
					</div>
					<div class="kpi" data-cite="dof_storefronts" data-cite-field="Portfolio storefront vacancy rate">
						<strong class:hot={vacRate >= 0.16}>{pct(vacRate, 1)}</strong>
						<span>Portfolio vacancy (NYC avg {pct(cityRate, 1)})</span>
					</div>
					<div class="kpi" data-cite={portfolioLive2026.closed > 0 || portfolioLive2026.reopened > 0 ? 'live_vacancy_model' : 'dof_storefronts'}>
						<strong class:hot={xray.vacantStorefronts > 0}>
							{numFmt(xray.vacantStorefronts)} / {numFmt(xray.totalStorefronts)}
						</strong>
						<span>
							Storefronts reported empty{#if portfolioLive2026.closed > 0 || portfolioLive2026.reopened > 0}
								{' · '}
								{#if portfolioLive2026.evicted > 0}
									<em class="kpi-evict" data-cite="marshal_evictions">{portfolioLive2026.evicted} evicted '26</em>
								{:else if portfolioLive2026.closed > 0}
									<em class="kpi-evict" data-cite="live_vacancy_model">{portfolioLive2026.closed} closed '26</em>
								{/if}
								{#if portfolioLive2026.closed > 0 && portfolioLive2026.reopened > 0}{' · '}{/if}
								{#if portfolioLive2026.reopened > 0}
									<em class="kpi-open" data-cite="live_vacancy_model">{portfolioLive2026.reopened} reopened '26</em>
								{/if}
							{/if}
						</span>
					</div>
					{#if xray.hpdLitigation}
						<div class="kpi" data-cite="hpd_litigation" data-cite-field="Open & historical HPD Housing Court cases">
							<strong class:hot={xray.hpdLitigation.open > 0}>
								{numFmt(xray.hpdLitigation.open)} open
							</strong>
							<span>
								HPD Housing Court ({numFmt(xray.hpdLitigation.total)} total{xray.hpdLitigation.judgements > 0 ? ` · ${xray.hpdLitigation.judgements} judgments` : ''})
							</span>
						</div>
					{/if}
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
								{@const liveBadge = buildingLiveBadge(b.bbl)}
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
										{#if liveBadge}
											<span class="pill live-{liveBadge.kind}" title={liveBadge.title}>
												{liveBadge.text}
											</span>
										{/if}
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

			<p class="records-note">
				Linked properties are compiled from NYC HPD registrations, NYS Dept. of State filings, MapPLUTO, and DOF records. Public filings may lag recent property transfers or entity changes.
			</p>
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

	.pill.live-evicted,
	.pill.live-closed {
		background: #fef2f2;
		color: #b42318;
		border: 1px solid rgba(180, 35, 24, 0.28);
	}

	.pill.live-reopened {
		background: #ecfdf5;
		color: #0e7c4f;
		border: 1px solid rgba(14, 124, 79, 0.28);
	}

	.pill.live-filing {
		background: #fffbeb;
		color: #92400e;
		border: 1px solid rgba(217, 119, 6, 0.28);
	}

	.kpi-evict {
		font-style: normal;
		color: #b42318;
		font-weight: 600;
	}

	.inline-link {
		color: var(--ink);
		font-weight: 600;
		text-decoration: none;
		border-bottom: 1px solid var(--rule);
	}

	.inline-link:hover {
		border-bottom-color: var(--ink);
	}

	.records-note {
		font-size: 11.5px;
		color: var(--muted);
		text-align: center;
		margin: 4px 0 0;
	}

	.kpi-open {
		font-style: normal;
		color: #0e7c4f;
		font-weight: 600;
	}

	.yrs {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}
</style>
