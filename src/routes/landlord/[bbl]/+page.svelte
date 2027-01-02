<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type {
		LandlordAcrisDealKind,
		LandlordAcrisResponse
	} from '$lib/types';
	import { numFmt, pct } from '$lib/format';
	import { managingAgentHref } from '$lib/managingAgent';
	import { buildingHref } from '$lib/urls';
	import { formatHpdOfficersSummary, isSelfManagedByOwner } from '$lib/buildingViewModel';
	import {
		buildLandlordPortfolioSummary,
		formatCompactMoney,
		formatPortfolioEntityHeadline
	} from '$lib/landlordPortfolio';
	import { lenderToSlug } from '$lib/realEstateGraph';
	import { cite } from '$lib/cite';
	import type { SourceId } from '$lib/dataSources';
	import {
		getMergedLiveReconciliations,
		landlordAcrisClientCache,
		warmBuilding,
		warmResidential
	} from '$lib/clientCache';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import { isConfirmedOperatingOpening } from '$lib/currentVacancy';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';
	import LandlordPortfolioMap, {
		type PortfolioMapPoint
	} from '$lib/components/LandlordPortfolioMap.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);
	const bbl = $derived(data.bbl || (page.params.bbl || '').split('.')[0].trim());
	const ownerParam = $derived(data.ownerParam || page.url.searchParams.get('owner') || '');
	const xray = $derived(data.xray);
	const loading = false;

	let clientAcris = $state<LandlordAcrisResponse | null>(null);
	let clientAcrisKey = $state<string>('');
	let acrisLoading = $state(false);
	let dealKindFilter = $state<'all' | LandlordAcrisDealKind>('all');
	let selectedLender = $state<string | null>(null);
	let showAllDeals = $state(false);

	let searchQuery = $state('');
	let boroughFilter = $state<string>('all');
	let sortBy = $state<'vacant' | 'sqft' | 'units' | 'address'>('vacant');
	let onlyVacant = $state(false);

	const acris = $derived(
		data.acris ?? (clientAcrisKey === data.acrisBblKey ? clientAcris : null)
	);

	// Reset local filter UI when navigating between different landlord portfolios
	let lastRouteBbl = '';
	$effect(() => {
		const targetBbl = bbl;
		if (targetBbl && targetBbl !== lastRouteBbl) {
			lastRouteBbl = targetBbl;
			dealKindFilter = 'all';
			selectedLender = null;
			showAllDeals = false;
			searchQuery = '';
			boroughFilter = 'all';
			onlyVacant = false;
		}
	});

	// Only fetch ACRIS client-side if SSR timed out (>4.5s) and returned data.acris = null
	$effect(() => {
		const key = data.acrisBblKey;
		if (!key || data.acris) {
			acrisLoading = false;
			return;
		}
		if (untrack(() => clientAcrisKey === key && clientAcris !== null)) return;

		const cached = landlordAcrisClientCache.get(key);
		if (cached) {
			clientAcris = cached;
			clientAcrisKey = key;
			acrisLoading = false;
			return;
		}

		const controller = new AbortController();
		acrisLoading = true;
		fetch(`/api/landlord-acris?bbls=${encodeURIComponent(key)}`, { signal: controller.signal })
			.then((res) => (res.ok ? res.json() : null))
			.then((parsed: LandlordAcrisResponse | null) => {
				if (!controller.signal.aborted && parsed) {
					landlordAcrisClientCache.set(key, parsed);
					clientAcris = parsed;
					clientAcrisKey = key;
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!controller.signal.aborted) {
					acrisLoading = false;
				}
			});

		return () => controller.abort();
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

	const boroughList = $derived.by(() => {
		const counts = xray?.portfolioScale?.boroughCounts;
		if (!counts) return [] as Array<[string, number]>;
		return Object.entries(counts).sort((a, b) => b[1] - a[1]);
	});

	const buildingLinkMap = $derived.by(() => {
		const map = new Map<string, { address: string; href: string }>();
		for (const b of xray?.buildings ?? []) {
			map.set(b.bbl, {
				address: b.address,
				href: b.href || buildingHref(b.bbl, { address: b.address })
			});
		}
		for (const b of xray?.otherBuildings ?? []) {
			if (!map.has(b.bbl)) {
				map.set(b.bbl, {
					address: b.address,
					href: b.href || buildingHref(b.bbl, { address: b.address })
				});
			}
		}
		return map;
	});

	function matchesPortfolioFilters(b: {
		address: string;
		borough: string;
		bbl: string;
		bldgClass?: string | null;
	}): boolean {
		if (boroughFilter !== 'all' && b.borough !== boroughFilter) return false;
		const q = searchQuery.trim().toLowerCase();
		if (q) {
			const hay = `${b.address} ${b.borough} ${b.bbl} ${b.bldgClass || ''}`.toLowerCase();
			if (!hay.includes(q)) return false;
		}
		return true;
	}

	const visibleBuildings = $derived.by(() => {
		const list = (xray?.buildings ?? []).filter((b) => {
			if (!matchesPortfolioFilters(b)) return false;
			if (onlyVacant) {
				const badge = buildingLiveBadge(b.bbl);
				return b.vacant > 0 || badge?.kind === 'evicted' || badge?.kind === 'closed';
			}
			return true;
		});
		const sorted = [...list];
		sorted.sort((a, b) => {
			if (sortBy === 'sqft') return (b.bldgArea ?? 0) - (a.bldgArea ?? 0);
			if (sortBy === 'units') return (b.residentialUnits ?? 0) - (a.residentialUnits ?? 0);
			if (sortBy === 'address') return a.address.localeCompare(b.address, undefined, { numeric: true });
			if (b.vacant !== a.vacant) return b.vacant - a.vacant;
			if (b.vacantYears !== a.vacantYears) return b.vacantYears - a.vacantYears;
			return b.total - a.total;
		});
		return sorted;
	});

	const otherBuildings = $derived.by(() => {
		if (onlyVacant) return [];
		const list = (xray?.otherBuildings ?? []).filter((b) => matchesPortfolioFilters(b));
		const sorted = [...list];
		sorted.sort((a, b) => {
			if (sortBy === 'sqft') return (b.bldgArea ?? 0) - (a.bldgArea ?? 0);
			if (sortBy === 'units') return (b.residentialUnits ?? 0) - (a.residentialUnits ?? 0);
			if (sortBy === 'address') return a.address.localeCompare(b.address, undefined, { numeric: true });
			if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
			return a.address.localeCompare(b.address, undefined, { numeric: true });
		});
		return sorted;
	});

	const mapPoints = $derived.by((): PortfolioMapPoint[] => {
		if (!xray) return [];
		const pts: PortfolioMapPoint[] = [];
		const seen = new Set<string>();
		for (const b of xray.buildings ?? []) {
			if (b.lat == null || b.lng == null || seen.has(b.bbl)) continue;
			seen.add(b.bbl);
			const badge = buildingLiveBadge(b.bbl);
			const isVac =
				b.vacant > 0 || badge?.kind === 'evicted' || badge?.kind === 'closed';
			const metaBits: string[] = [];
			if (b.residentialUnits) metaBits.push(`${b.residentialUnits} res. units`);
			if (b.bldgArea) metaBits.push(`${numFmt(b.bldgArea)} sq ft`);
			pts.push({
				bbl: b.bbl,
				address: b.address,
				borough: b.borough,
				lat: b.lat,
				lng: b.lng,
				href: b.href || buildingHref(b.bbl, { address: b.address }),
				status: isVac ? 'vacant' : 'active',
				statusLabel: badge
					? `${badge.text} · ${b.vacant > 0 ? `${b.vacant}/${b.total} empty` : `${b.total} retail`}`
					: b.vacant > 0
						? `${b.vacant}/${b.total} storefronts empty`
						: `${b.total} active ${b.total === 1 ? 'storefront' : 'storefronts'}`,
				metaLine: metaBits.join(' · ') || null,
				isCurrent: b.isCurrent
			});
		}
		for (const b of xray.otherBuildings ?? []) {
			if (b.lat == null || b.lng == null || seen.has(b.bbl)) continue;
			seen.add(b.bbl);
			const metaBits: string[] = [];
			if (b.residentialUnits) metaBits.push(`${b.residentialUnits} res. units`);
			if (b.bldgArea) metaBits.push(`${numFmt(b.bldgArea)} sq ft`);
			pts.push({
				bbl: b.bbl,
				address: b.address,
				borough: b.borough,
				lat: b.lat,
				lng: b.lng,
				href: b.href || buildingHref(b.bbl, { address: b.address }),
				status: 'residential',
				statusLabel: 'Residential / non-DOF retail',
				metaLine: metaBits.join(' · ') || null,
				isCurrent: b.isCurrent
			});
		}
		return pts;
	});

	const dealCountsByKind = $derived.by(() => {
		const counts = { all: 0, financing: 0, sale: 0, lease: 0, foreclosure: 0 };
		for (const d of acris?.deals ?? []) {
			counts.all++;
			counts[d.kind]++;
		}
		return counts;
	});

	const filteredDeals = $derived.by(() => {
		let list = acris?.deals ?? [];
		if (dealKindFilter !== 'all') {
			list = list.filter((d) => d.kind === dealKindFilter);
		}
		if (selectedLender) {
			list = list.filter((d) => d.normalizedLender === selectedLender);
		}
		return list;
	});

	const displayedDeals = $derived(showAllDeals ? filteredDeals : filteredDeals.slice(0, 10));

	const portfolioSummary = $derived(
		xray ? buildLandlordPortfolioSummary(xray, acris) : ''
	);

	const vacRate = $derived(
		xray && xray.totalStorefronts > 0 ? xray.vacantStorefronts / xray.totalStorefronts : 0
	);

	const xraySrc = $derived.by((): SourceId => {
		if (xray?.matchedVia === 'NYS DOS Registry') return 'nys_dos';
		if (xray?.matchedVia === 'NYC Owner Name') return 'mappluto';
		return 'hpd_registrations';
	});

	const officersDisplayLine = $derived.by(() => {
		if (!xray) return null;
		const list = xray.portfolioOfficers && xray.portfolioOfficers.length > 0
			? xray.portfolioOfficers
			: xray.officers;
		if (!list || list.length === 0) return null;
		if (xray.portfolioOfficers && xray.portfolioOfficers.length > 0 && xray.totalBuildings >= 2) {
			return list
				.slice(0, 5)
				.map((o) => {
					const roleBit = o.title ? `${o.role} · ${o.title}` : o.role;
					const cntBit = o.buildingCount && o.buildingCount > 1 ? ` · ${o.buildingCount} bldgs` : '';
					return `${o.name} (${roleBit}${cntBit})`;
				})
				.join(' · ');
		}
		return formatHpdOfficersSummary(list);
	});

	const bldgCategoryLabel: Record<string, string> = {
		walkup: 'Walk-up',
		elevator: 'Elevator',
		commercial: 'Commercial',
		mixed: 'Mixed-use',
		other: 'Other'
	};

	function formatBuildingMetaLine(b: {
		borough: string;
		bbl: string;
		residentialUnits?: number | null;
		bldgArea?: number | null;
		buildingCategory?: string | null;
		yearBuilt?: number | null;
	}): string {
		const parts = [b.borough];
		if (b.buildingCategory && bldgCategoryLabel[b.buildingCategory]) {
			parts.push(bldgCategoryLabel[b.buildingCategory]);
		}
		if (b.residentialUnits && b.residentialUnits > 0) {
			parts.push(`${numFmt(b.residentialUnits)} res. units`);
		}
		if (b.bldgArea && b.bldgArea > 0) {
			parts.push(`${numFmt(b.bldgArea)} sq ft`);
		}
		if (b.yearBuilt) {
			parts.push(`Built ${b.yearBuilt}`);
		}
		parts.push(`BBL ${b.bbl}`);
		return parts.join(' · ');
	}
	const portfolioHeadline = $derived(
		xray ? formatPortfolioEntityHeadline(xray) : null
	);

	const isSelfManaged = $derived(
		xray
			? isSelfManagedByOwner({
					managingAgentName: xray.managingAgent,
					entityName: xray.entityName,
					ownerName: xray.plutoOwner,
					officers: xray.officers
				})
			: false
	);
</script>

<svelte:head>
	<title>{portfolioHeadline ? `${portfolioHeadline.title} — Owner Portfolio` : ownerParam ? `${ownerParam} — Owner Portfolio` : 'Owner Portfolio'} | NYC Storefront Vacancy</title>
	<meta property="og:url" content="https://nycstorefront.com/landlord/{bbl}" />
	<meta property="og:title" content="{portfolioHeadline ? portfolioHeadline.title : ownerParam || 'Landlord Portfolio'} — NYC Storefront Vacancy" />
	<meta property="og:description" content="Linked NYC buildings, storefront vacancy, MapPLUTO portfolio scale, and ACRIS financing &amp; sales activity across public records." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="{portfolioHeadline ? portfolioHeadline.title : ownerParam || 'Landlord Portfolio'} — NYC Storefront Vacancy" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Landlord" />

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">Owner Portfolio · Querying Public Records…</span>
				<p class="sub">Cross-referencing NYC HPD, NY State DOS entity filings, MapPLUTO, DOF &amp; ACRIS records…</p>
			</div>
		{:else if !xray}
			<div class="card surface">
				<h1>Owner portfolio unavailable</h1>
				<p class="sub">No linked NYC building portfolio could be resolved for BBL {bbl}.</p>
			</div>
		{:else}
			<header class="card surface">
				<div class="head-row">
					<div class="head-main">
						<span class="kicker">
							Owner Portfolio · Matched via {xray.matchedVia}{#if portfolioHeadline?.seedEntity} · via {portfolioHeadline.seedEntity}{/if}
						</span>
						<h1
							use:cite={{
								source: xraySrc,
								field: xray.matchedVia,
								detail: `Resolved from ${xray.matchedVia} for BBL ${bbl} (${xray.plutoOwner})`
							}}
						>
							{portfolioHeadline?.title ?? xray.entityName}
						</h1>
						{#if officersDisplayLine}
							<p
								class="sub"
								use:cite={{
									source: 'hpd_registrations',
									field: 'Registered LLC officers & shareholders (HPD)',
									detail: 'Corporate officers and shareholders listed across annual NYC HPD registrations (distinct from managing agent; HPD does not publish equity percentages).'
								}}
							>
								HPD Officers: {officersDisplayLine}
							</p>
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
						{#if xray.managingAgent}
							{#if isSelfManaged}
								<p
									class="sub"
									use:cite={{
										source: 'hpd_registrations',
										field: 'Self-managed HPD agent',
										detail: `${xray.managingAgent} is also listed as the building’s HPD managing agent.`
									}}
								>
									Management: Self-managed (registered HPD agent)
								</p>
							{:else}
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
						{/if}
					</div>
					<div class="actions">
						<ShareButton
							compact
							summary="{portfolioHeadline?.title ?? xray.entityName}: {xray.vacantStorefronts}/{xray.totalStorefronts} empty NYC storefronts across {xray.totalBuildings} buildings"
						/>
					</div>
				</div>

				{#if portfolioSummary}
					<p class="portfolio-summary" data-cite="hpd_registrations,mappluto,dof_storefronts,acris">
						{portfolioSummary}
					</p>
				{/if}

				<div class="kpis">
					<div class="kpi" data-cite="hpd_registrations,nys_dos,mappluto" data-cite-field="Linked properties by owner entity & business address">
						<strong>{numFmt(xray.totalBuildings)}</strong>
						<span>
							Linked NYC {xray.totalBuildings === 1 ? 'building' : 'buildings'}{#if boroughList.length === 1}
								{' · '}{boroughList[0][0]}
							{:else if boroughList.length > 1}
								{' · '}{boroughList.length} boroughs
							{/if}
						</span>
					</div>

					{#if xray.portfolioScale && xray.portfolioScale.totalSqft > 0}
						<div class="kpi" data-cite="mappluto" data-cite-field="Combined MapPLUTO building floor area & residential units">
							<strong>{numFmt(xray.portfolioScale.totalSqft)} sq ft</strong>
							<span>
								{#if xray.portfolioScale.totalResidentialUnits > 0}
									{numFmt(xray.portfolioScale.totalResidentialUnits)} residential units
								{:else}
									Combined MapPLUTO floor area
								{/if}
							</span>
						</div>
					{:else}
						<div class="kpi" data-cite="dof_storefronts" data-cite-field="Buildings with DOF storefront filings">
							<strong>{numFmt(xray.commercialBuildings)}</strong>
							<span>With registered storefronts</span>
						</div>
					{/if}

					<div class="kpi" data-cite="dof_storefronts" data-cite-field="Portfolio storefront vacancy rate">
						<strong class:hot={vacRate >= 0.16}>
							{xray.totalStorefronts > 0 ? pct(vacRate, 1) : '—'}
						</strong>
						<span>
							{xray.totalStorefronts > 0
								? `Storefront vacancy (NYC avg ${pct(cityRate, 1)})`
								: 'No DOF retail storefronts filed'}
						</span>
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
				</div>

				{#if (xray.portfolioScale && xray.portfolioScale.categoryShares.length > 0) || xray.hpdLitigation || xray.hpdViolations}
					<div class="mix-strip">
						{#if xray.portfolioScale}
							{#each xray.portfolioScale.categoryShares as share (share.category)}
								<span class="mix-chip" data-cite="mappluto" data-cite-field="MapPLUTO building class mix">
									{share.label} <b>{share.pct}%</b> ({share.count})
								</span>
							{/each}
						{/if}
						{#if xray.hpdViolations}
							<span
								class="mix-chip"
								class:warn={xray.hpdViolations.classC > 0}
								data-cite="hpd_violations"
								data-cite-field="Open NYC HPD Housing Maintenance Code violations across portfolio"
							>
								Open HPD Violations: <b>{numFmt(xray.hpdViolations.classC)} Class C</b> · {numFmt(xray.hpdViolations.total)} total
							</span>
						{/if}
						{#if xray.hpdLitigation}
							<span
								class="mix-chip"
								class:warn={xray.hpdLitigation.open > 0}
								data-cite="hpd_litigation"
								data-cite-field="Open & historical HPD Housing Court cases"
							>
								HPD Housing Court: <b>{numFmt(xray.hpdLitigation.open)} open</b> / {numFmt(xray.hpdLitigation.total)} total{#if xray.hpdLitigation.judgements > 0} · {xray.hpdLitigation.judgements} judgments{/if}
							</span>
						{/if}
					</div>
				{/if}
			</header>

			<!-- Interactive Portfolio Map -->
			{#if mapPoints.length >= 2}
				<section class="card surface">
					<LandlordPortfolioMap points={mapPoints} entityName={xray.entityName} />
				</section>
			{/if}

			<!-- Portfolio Sales & Financing Activity (ACRIS) -->
			<section class="card surface acris-card" data-cite-scope="acris">
				<div class="list-head">
					<div>
						<span class="kicker">Portfolio Sales &amp; Financing Activity (NYC ACRIS)</span>
						<p class="sub">
							Recorded deeds, mortgages, refinancings (CEMA-deduplicated), leases &amp; foreclosure notices across {numFmt(xray.totalBuildings)} linked lots.
						</p>
					</div>
					<a
						href="https://a836-acris.nyc.gov/DS/DocumentSearch/BBL"
						target="_blank"
						rel="noopener noreferrer"
						class="ext-link"
					>
						Search ACRIS ↗
					</a>
				</div>

				{#if acrisLoading}
					<p class="sub">Querying NYC ACRIS deeds, mortgages &amp; lender records across linked BBLs…</p>
				{:else if !acris || acris.deals.length === 0}
					<p class="sub">
						No priced deeds, mortgages, commercial leases, or foreclosure filings returned in ACRIS since 2016 for these lots.
					</p>
				{:else}
					<div class="activity-strip">
						<div class="act-cell" data-cite="acris" data-cite-field="Priced deeds recorded in past 24 months">
							<span class="act-k">Purchases / Sales (24 mo)</span>
							<strong>
								{#if acris.recent24m.acquisitionsCount > 0}
									{acris.recent24m.acquisitionsCount} · {formatCompactMoney(acris.recent24m.acquisitionsVolume)}
								{:else}
									0
								{/if}
							</strong>
						</div>
						<div class="act-cell" data-cite="acris" data-cite-field="Deduplicated mortgages & CEMAs in past 24 months">
							<span class="act-k">Financings / Refis (24 mo)</span>
							<strong>
								{#if acris.recent24m.financingsCount > 0}
									{acris.recent24m.financingsCount} · {formatCompactMoney(acris.recent24m.financingsVolume)}
								{:else}
									0
								{/if}
							</strong>
						</div>
						<div class="act-cell" data-cite="acris" data-cite-field="Lis Pendens foreclosure filings">
							<span class="act-k">Foreclosure Filings (24 mo)</span>
							<strong class:hot={acris.recent24m.foreclosuresCount > 0}>
								{acris.recent24m.foreclosuresCount}
							</strong>
						</div>
						<div class="act-cell" data-cite="acris" data-cite-field="Most recent ACRIS portfolio filing">
							<span class="act-k">Latest Recorded Filing</span>
							<strong>{acris.latestFilingDate || '—'}</strong>
						</div>
					</div>

					{#if acris.lenders.length > 0}
						<div class="lenders-block">
							<span class="sub-kicker">Primary Lenders ({acris.lenders.length})</span>
							<div class="lender-chips">
								{#each acris.lenders.slice(0, 8) as lender (lender.name)}
									<button
										type="button"
										class="lender-chip"
										class:active={selectedLender === lender.name}
										onclick={() => {
											selectedLender = selectedLender === lender.name ? null : lender.name;
											showAllDeals = false;
										}}
										title="Filter deals by {lender.name}{lender.rawNames.length > 0 ? ` (${lender.rawNames.join('; ')})` : ''}"
									>
										<span class="lc-name">{lender.name}</span>
										<span class="lc-count">{lender.dealCount}</span>
										{#if lender.totalAmount > 0}
											<span class="lc-amt">{formatCompactMoney(lender.totalAmount)}</span>
										{/if}
									</button>
								{/each}
								{#if selectedLender}
									<a
										href="/lender/{lenderToSlug(selectedLender)}"
										class="clear-chip"
										style="text-decoration:none;color:#1d4ed8;"
									>
										All NYC {selectedLender} loans →
									</a>
									<button
										type="button"
										class="clear-chip"
										onclick={() => (selectedLender = null)}
									>
										Clear filter ×
									</button>
								{/if}
							</div>
						</div>
					{/if}

					<div class="deal-toolbar">
						<div class="deal-tabs" role="tablist" aria-label="Filter ACRIS filings">
							<button
								type="button"
								class="dt-btn"
								class:active={dealKindFilter === 'all'}
								onclick={() => {
									dealKindFilter = 'all';
									showAllDeals = false;
								}}
							>
								All ({dealCountsByKind.all})
							</button>
							{#if dealCountsByKind.financing > 0}
								<button
									type="button"
									class="dt-btn"
									class:active={dealKindFilter === 'financing'}
									onclick={() => {
										dealKindFilter = 'financing';
										showAllDeals = false;
									}}
								>
									Financings ({dealCountsByKind.financing})
								</button>
							{/if}
							{#if dealCountsByKind.sale > 0}
								<button
									type="button"
									class="dt-btn"
									class:active={dealKindFilter === 'sale'}
									onclick={() => {
										dealKindFilter = 'sale';
										showAllDeals = false;
									}}
								>
									Sales ({dealCountsByKind.sale})
								</button>
							{/if}
							{#if dealCountsByKind.lease > 0}
								<button
									type="button"
									class="dt-btn"
									class:active={dealKindFilter === 'lease'}
									onclick={() => {
										dealKindFilter = 'lease';
										showAllDeals = false;
									}}
								>
									Leases ({dealCountsByKind.lease})
								</button>
							{/if}
							{#if dealCountsByKind.foreclosure > 0}
								<button
									type="button"
									class="dt-btn hot-tab"
									class:active={dealKindFilter === 'foreclosure'}
									onclick={() => {
										dealKindFilter = 'foreclosure';
										showAllDeals = false;
									}}
								>
									Foreclosures ({dealCountsByKind.foreclosure})
								</button>
							{/if}
						</div>
					</div>

					<div class="deal-rows">
						{#each displayedDeals as deal (deal.documentId)}
							<div class="deal-row">
								<div class="dr-main">
									<div class="dr-top">
										<span class="dr-date">{deal.date}</span>
										<span class="deal-badge kind-{deal.kind}">{deal.label}</span>
										{#if deal.amount}
											<strong class="dr-amt">{formatCompactMoney(deal.amount)}</strong>
										{/if}
										{#if deal.collapsedDocCount > 1}
											<span
												class="dr-merged"
												title="Collapsed {deal.collapsedDocCount} same-closing ACRIS filings (e.g., gap mortgage + CEMA + assignment of leases) into one deal to prevent double-counting"
											>
												{deal.collapsedDocCount} merged filings
											</span>
										{/if}
									</div>
									<div class="dr-props">
										{#each deal.bbls as dealBbl, idx (dealBbl)}
											{@const linked = buildingLinkMap.get(dealBbl)}
											{@const addrLabel = linked?.address || deal.addresses[idx] || `BBL ${dealBbl}`}
											{#if idx > 0}<span class="dr-sep">·</span>{/if}
											<a
												href={linked?.href || buildingHref(dealBbl, { address: addrLabel })}
												class="dr-prop-link"
												onmouseenter={() => warmBuilding(dealBbl)}
											>
												{addrLabel}
											</a>
										{/each}
									</div>
									{#if deal.normalizedLender}
										<div class="dr-party">
											Lender: <a href="/lender/{lenderToSlug(deal.normalizedLender)}" class="dr-prop-link">{deal.normalizedLender} →</a>
										</div>
									{:else if deal.counterpartySummary}
										<div class="dr-party">{deal.counterpartySummary}</div>
									{/if}
								</div>
								<div class="dr-meta">
									<a
										href="https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentImageView?doc_id={encodeURIComponent(deal.documentId)}"
										target="_blank"
										rel="noopener noreferrer"
										class="acris-doc-link"
										title="Open official NYC ACRIS recorded document ({deal.docType})"
									>
										ACRIS ↗
									</a>
								</div>
							</div>
						{/each}
					</div>

					{#if filteredDeals.length > 10}
						<button
							type="button"
							class="more-btn"
							onclick={() => (showAllDeals = !showAllDeals)}
						>
							{showAllDeals ? 'Show fewer filings' : `Show all ${filteredDeals.length} filings`}
						</button>
					{/if}
				{/if}
			</section>

			<!-- Portfolio Filter Controls -->
			{#if xray.totalBuildings >= 3}
				<div class="filter-bar surface">
					<input
						type="search"
						class="f-input"
						placeholder="Filter properties by address, BBL, or class…"
						bind:value={searchQuery}
						aria-label="Filter portfolio properties"
					/>
					{#if boroughList.length > 1}
						<select class="f-select" bind:value={boroughFilter} aria-label="Filter by borough">
							<option value="all">All boroughs ({xray.totalBuildings})</option>
							{#each boroughList as [boro, cnt] (boro)}
								<option value={boro}>{boro} ({cnt})</option>
							{/each}
						</select>
					{/if}
					<select class="f-select" bind:value={sortBy} aria-label="Sort portfolio properties">
						<option value="vacant">Sort: Vacant storefronts</option>
						<option value="sqft">Sort: Largest sq ft</option>
						<option value="units">Sort: Residential units</option>
						<option value="address">Sort: Address A–Z</option>
					</select>
					{#if (xray.buildings?.length ?? 0) > 0}
						<label class="toggle">
							<input type="checkbox" bind:checked={onlyVacant} />
							<span>Empty storefronts only</span>
						</label>
					{/if}
				</div>
			{/if}

			{#if visibleBuildings.length > 0 || otherBuildings.length === 0}
				<section class="card surface">
					<div class="list-head">
						<span class="kicker">Commercial Portfolio ({visibleBuildings.length})</span>
						{#if xray.totalBuildings < 3 && (xray.buildings?.length ?? 0) > 0}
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
								{@const rowHref = b.href || buildingHref(b.bbl, { address: b.address })}
								<div class="row">
									<div class="r-main">
										<a
											href={rowHref}
											class="r-title"
											onmouseenter={() => {
												warmBuilding(b.bbl);
												warmResidential(b.bbl);
											}}
										>
											{b.address}{#if b.isCurrent} <span class="seed-tag">seed</span>{/if}
										</a>
										<span class="r-sub">{formatBuildingMetaLine(b)}</span>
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
							{@const rowHref = b.href || buildingHref(b.bbl, { address: b.address })}
							<div class="row">
								<div class="r-main">
									<a
										href={rowHref}
										class="r-title"
										onmouseenter={() => {
											warmBuilding(b.bbl);
											warmResidential(b.bbl);
										}}
									>
										{b.address}{#if b.isCurrent} <span class="seed-tag">seed</span>{/if}
									</a>
									<span class="r-sub">{formatBuildingMetaLine(b)}</span>
								</div>
								<div class="r-stat">
									<a
										href={rowHref}
										class="pill muted"
										onmouseenter={() => {
											warmBuilding(b.bbl);
											warmResidential(b.bbl);
										}}
									>
										Inspect →
									</a>
								</div>
							</div>
						{/each}
					</div>
				</section>
			{/if}

			<footer class="research-footer">
				<div class="rf-links">
					<span class="rf-kicker">External Public Records:</span>
					<a
						href="https://whoownswhat.justfix.org/en/bbl/{bbl}"
						target="_blank"
						rel="noopener noreferrer"
					>
						JustFix Who Owns What ↗
					</a>
					<span>·</span>
					<a
						href="https://a836-acris.nyc.gov/DS/DocumentSearch/BBL"
						target="_blank"
						rel="noopener noreferrer"
					>
						NYC ACRIS Deeds &amp; Mortgages ↗
					</a>
					<span>·</span>
					<a
						href="https://apps.dos.ny.gov/publicInquiry/"
						target="_blank"
						rel="noopener noreferrer"
					>
						NYS DOS Corporations ↗
					</a>
				</div>
				<p class="records-note">
					Linked properties and financing records are compiled from NYC HPD registrations, NYS Dept. of State filings, MapPLUTO, DOF, and NYC ACRIS. Same-closing mortgage/CEMA/AL&amp;R bundles are deduplicated by loan amount. Public filings may lag recent transfers.
				</p>
			</footer>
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

	.head-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		flex: 1;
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
		line-height: 1.45;
	}

	.portfolio-summary {
		margin: 0;
		padding: 11px 14px;
		border-left: 3px solid var(--ink);
		background: var(--page);
		border-radius: 0 6px 6px 0;
		font-size: 13.5px;
		line-height: 1.5;
		color: var(--ink);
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
		font-size: 19px;
		font-weight: 700;
	}

	.kpi strong.hot {
		color: #c4281c;
	}

	.kpi span {
		font-size: 11px;
		color: var(--muted);
	}

	.mix-strip {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding-top: 10px;
		border-top: 1px solid var(--rule);
	}

	.mix-chip {
		font-size: 11.5px;
		padding: 3px 9px;
		border-radius: 999px;
		background: var(--page);
		border: 1px solid var(--rule);
		color: var(--muted);
	}

	.mix-chip b {
		color: var(--ink);
		font-weight: 600;
	}

	.mix-chip.warn {
		background: #fef2f2;
		border-color: rgba(180, 35, 24, 0.25);
		color: #991b1b;
	}

	.mix-chip.warn b {
		color: #991b1b;
	}

	.activity-strip {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 10px;
		padding: 12px 14px;
		border-radius: 8px;
		background: var(--page);
		border: 1px solid var(--rule);
	}

	@media (max-width: 720px) {
		.activity-strip {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.act-cell {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.act-k {
		font-size: 10.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
	}

	.act-cell strong {
		font-family: var(--font-mono);
		font-size: 15px;
		font-weight: 700;
		color: var(--ink);
	}

	.act-cell strong.hot {
		color: #c4281c;
	}

	.lenders-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.sub-kicker {
		font-size: 10.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.07em;
		color: var(--muted);
	}

	.lender-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}

	.lender-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 5px 10px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: #fff;
		color: var(--ink);
		font-size: 12px;
		cursor: pointer;
		transition: border-color 0.14s, background 0.14s;
	}

	.lender-chip:hover {
		border-color: var(--ink);
	}

	.lender-chip.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
	}

	.lc-name {
		font-weight: 600;
	}

	.lc-count {
		font-family: var(--font-mono);
		font-size: 11px;
		padding: 0 5px;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.07);
	}

	.lender-chip.active .lc-count {
		background: rgba(255, 255, 255, 0.22);
	}

	.lc-amt {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	.lender-chip.active .lc-amt {
		color: rgba(255, 255, 255, 0.85);
	}

	.clear-chip {
		padding: 5px 10px;
		border-radius: 999px;
		border: 1px dashed var(--rule);
		background: transparent;
		color: var(--muted);
		font-size: 11.5px;
		cursor: pointer;
	}

	.clear-chip:hover {
		color: var(--ink);
		border-color: var(--ink);
	}

	.deal-toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.deal-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.dt-btn {
		padding: 4px 10px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: transparent;
		color: var(--muted);
		font-size: 11.5px;
		font-weight: 600;
		cursor: pointer;
	}

	.dt-btn.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #fff;
	}

	.dt-btn.hot-tab:not(.active) {
		color: #b42318;
		border-color: rgba(180, 35, 24, 0.35);
	}

	.deal-rows {
		display: flex;
		flex-direction: column;
	}

	.deal-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 12px;
		padding: 11px 0;
		border-bottom: 1px solid var(--rule);
	}

	.deal-row:last-child {
		border-bottom: 0;
	}

	.dr-main {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}

	.dr-top {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.dr-date {
		font-family: var(--font-mono);
		font-size: 11.5px;
		color: var(--muted);
	}

	.deal-badge {
		font-size: 10.5px;
		font-weight: 700;
		padding: 2px 7px;
		border-radius: 4px;
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}

	.deal-badge.kind-financing {
		background: #eff6ff;
		color: #1d4ed8;
	}

	.deal-badge.kind-sale {
		background: #ecfdf5;
		color: #0e7c4f;
	}

	.deal-badge.kind-lease {
		background: #fefce8;
		color: #854d0e;
	}

	.deal-badge.kind-foreclosure {
		background: #fef2f2;
		color: #b42318;
	}

	.dr-amt {
		font-family: var(--font-mono);
		font-size: 13px;
		color: var(--ink);
	}

	.dr-merged {
		font-size: 10.5px;
		color: var(--muted);
		border-bottom: 1px dotted var(--rule);
		cursor: help;
	}

	.dr-props {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		font-size: 13px;
		font-weight: 600;
	}

	.dr-prop-link {
		color: var(--ink);
		text-decoration: none;
	}

	.dr-prop-link:hover {
		color: var(--accent);
		text-decoration: underline;
	}

	.dr-sep {
		color: var(--muted);
	}

	.dr-party {
		font-size: 12px;
		color: var(--muted);
	}

	.dr-meta {
		flex-shrink: 0;
	}

	.acris-doc-link,
	.ext-link {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: var(--muted);
		text-decoration: none;
		padding: 3px 8px;
		border: 1px solid var(--rule);
		border-radius: 5px;
		white-space: nowrap;
	}

	.acris-doc-link:hover,
	.ext-link:hover {
		color: var(--ink);
		border-color: var(--ink);
	}

	.more-btn {
		align-self: flex-start;
		padding: 6px 12px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: transparent;
		color: var(--ink);
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}

	.more-btn:hover {
		border-color: var(--ink);
	}

	.filter-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		padding: 12px 16px;
	}

	.f-input {
		flex: 1 1 220px;
		min-width: 160px;
		padding: 7px 10px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: #fff;
		font-size: 12.5px;
		color: var(--ink);
	}

	.f-select {
		padding: 7px 10px;
		border: 1px solid var(--rule);
		border-radius: 6px;
		background: #fff;
		font-size: 12px;
		color: var(--ink);
	}

	.list-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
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
		min-width: 0;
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

	.seed-tag {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		text-transform: uppercase;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--page);
		border: 1px solid var(--rule);
		color: var(--muted);
		margin-left: 4px;
		vertical-align: middle;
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
		flex-shrink: 0;
		flex-wrap: wrap;
		justify-content: flex-end;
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
		white-space: nowrap;
	}

	.pill.muted {
		background: var(--page);
		color: var(--muted);
		border: 1px solid var(--rule);
	}

	a.pill.muted:hover {
		color: var(--ink);
		border-color: var(--ink);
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

	.research-footer {
		display: flex;
		flex-direction: column;
		gap: 8px;
		align-items: center;
		padding-top: 6px;
	}

	.rf-links {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 8px;
		font-size: 12px;
		color: var(--muted);
	}

	.rf-kicker {
		font-weight: 600;
		color: var(--ink);
	}

	.rf-links a {
		color: var(--ink);
		text-decoration: none;
		border-bottom: 1px solid var(--rule);
	}

	.rf-links a:hover {
		border-bottom-color: var(--ink);
	}

	.records-note {
		font-size: 11.5px;
		color: var(--muted);
		text-align: center;
		margin: 0;
		max-width: 720px;
		line-height: 1.45;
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

	@media (max-width: 640px) {
		.wrap {
			padding: 16px 12px 44px;
		}
		.card {
			padding: 16px;
		}
		.row {
			flex-direction: column;
			align-items: flex-start;
		}
		.r-stat {
			justify-content: flex-start;
		}
	}
</style>
