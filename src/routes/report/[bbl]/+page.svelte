<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import type {
		BuildingDossier,
		ManagingAgentPortfolioResponse,
		ResidentialProfile
	} from '$lib/types';
	import { numFmt, pct } from '$lib/format';
	import { formatShedAge } from '$lib/buildingSignals';
	import { architectHref } from '$lib/architect';
	import { managingAgentHref } from '$lib/managingAgent';
	import { buildingCache, managerClientCache, residentialClientCache } from '$lib/clientCache';
	import TopBar from '$lib/components/TopBar.svelte';
	import ShareButton from '$lib/components/ShareButton.svelte';
	import NycGradePlacard from '$lib/components/NycGradePlacard.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);

	const bbl = $derived((page.params.bbl || '').replace(/\D/g, '').slice(0, 10));
	const fromHref = $derived(page.url.searchParams.get('from') || '');

	let dossier = $state<BuildingDossier | null>(null);
	let residential = $state<ResidentialProfile | null>(null);
	let managerPortfolio = $state<ManagingAgentPortfolioResponse | null>(null);
	let loading = $state(true);
	let loadingManager = $state(false);

	onMount(async () => {
		if (!/^[1-5]\d{9}$/.test(bbl)) {
			loading = false;
			return;
		}
		try {
			const cachedB = buildingCache.get(bbl);
			const cachedR = residentialClientCache.get(bbl);
			const [bRes, rRes] = await Promise.all([
				cachedB
					? Promise.resolve(cachedB)
					: fetch(`/api/building?bbl=${encodeURIComponent(bbl)}`)
							.then((r) => (r.ok ? (r.json() as Promise<BuildingDossier>) : null))
							.catch(() => null),
				cachedR
					? Promise.resolve(cachedR)
					: fetch(`/api/residential?bbl=${encodeURIComponent(bbl)}`)
							.then((r) => (r.ok ? (r.json() as Promise<ResidentialProfile>) : null))
							.catch(() => null)
			]);
			if (bRes) {
				buildingCache.set(bbl, bRes);
				dossier = bRes;
			}
			if (rRes) {
				residentialClientCache.set(bbl, rRes);
				residential = rRes;
			}
		} finally {
			loading = false;
		}

		// Close the loop: pull the Managing Agent's NYC portfolio track record if registered
		const ma = residential?.managingAgent;
		if (ma?.name) {
			loadingManager = true;
			const params = new URLSearchParams({ name: ma.name, bbl });
			if (ma.office?.houseNumber) params.set('house', ma.office.houseNumber);
			if (ma.office?.zip) params.set('zip', ma.office.zip.slice(0, 5));
			const mk = `report|${ma.name}|${ma.office?.houseNumber || ''}|${ma.office?.zip || ''}`;
			const hit = managerClientCache.get(mk);
			if (hit) {
				managerPortfolio = hit;
				loadingManager = false;
			} else {
				try {
					const mRes = await fetch(`/api/managing-agent?${params.toString()}`);
					if (mRes.ok) {
						const parsed = (await mRes.json()) as ManagingAgentPortfolioResponse;
						managerClientCache.set(mk, parsed);
						managerPortfolio = parsed;
					}
				} finally {
					loadingManager = false;
				}
			}
		}
	});

	function compactMoney(n: number | null | undefined): string {
		if (!n || !Number.isFinite(n)) return '—';
		if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
		if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
		if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
		return `$${Math.round(n).toLocaleString()}`;
	}

	function fullMoney(n: number | null | undefined): string {
		if (!n || !Number.isFinite(n)) return '—';
		return `$${Math.round(n).toLocaleString()}`;
	}

	// Active co-op UCC-1 share loan lenders in this building
	const coopLenders = $derived.by(() => {
		if (!residential || residential.ownershipKind !== 'coop') return [];
		const counts = new Map<string, number>();
		for (const u of residential.units) {
			const l = (u.lender || '').trim();
			if (!l) continue;
			counts.set(l, (counts.get(l) || 0) + 1);
		}
		return [...counts.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 8)
			.map(([name, count]) => ({ name, count }));
	});

	type FlagTone = 'good' | 'warn' | 'danger' | 'neutral';
	interface ReportFlag {
		label: string;
		value: string;
		tone: FlagTone;
	}

	const flags = $derived.by((): ReportFlag[] => {
		const out: ReportFlag[] = [];
		const rp = residential;
		const d = dossier;

		if (rp?.ll97Exposure) {
			const ll = rp.ll97Exposure;
			if (ll.estFine2024 > 0) {
				out.push({
					label: 'LL97 Carbon (Est.)',
					value: `~${compactMoney(ll.estFine2024)}/yr (2024 cap) · ~${compactMoney(ll.estFine2030)}/yr (2030 cap)`,
					tone: 'danger'
				});
			} else if (ll.estFine2030 > 0) {
				out.push({
					label: 'LL97 Carbon (Est.)',
					value: `Within 2024 cap · ~${compactMoney(ll.estFine2030)}/yr est. 2030${ll.estFinePerUnit2030 ? ` (~${fullMoney(ll.estFinePerUnit2030)}/apt)` : ''}`,
					tone: 'warn'
				});
			} else {
				out.push({ label: 'LL97 Carbon (Est.)', value: 'Within 2024 & 2030 caps', tone: 'good' });
			}
		}

		if (rp?.facadeSafety) {
			const fs = rp.facadeSafety;
			out.push({
				label: 'Façade (LL11)',
				value: fs.label,
				tone: fs.status === 'SAFE' ? 'good' : fs.status === 'UNSAFE' ? 'danger' : 'warn'
			});
		}

		if (d?.activeSidewalkShed) {
			const sh = d.activeSidewalkShed;
			out.push({
				label: 'Sidewalk Shed',
				value: `Active · ${formatShedAge(sh.daysUp)} (since ${sh.issuedDate.slice(0, 7)})`,
				tone: sh.daysUp >= 365 ? 'danger' : 'warn'
			});
		}

		if (rp?.hpdViolations) {
			const hv = rp.hpdViolations;
			out.push({
				label: 'HPD Violations',
				value:
					hv.openClassC > 0
						? `${hv.openClassC} Class C hazardous (${hv.openTotal} open)`
						: hv.openTotal > 0
							? `${hv.openTotal} open (0 hazardous)`
							: '0 open violations',
				tone: hv.openClassC > 0 ? 'danger' : hv.openTotal > 0 ? 'warn' : 'good'
			});
		}

		if (rp?.hpdLitigation && rp.hpdLitigation.total > 0) {
			out.push({
				label: 'HPD Housing Court',
				value: `${rp.hpdLitigation.open} open (${rp.hpdLitigation.total} total)`,
				tone: rp.hpdLitigation.open > 0 ? 'danger' : 'neutral'
			});
		}

		if (rp?.dobComplaints && (rp.dobComplaints.stopWorkOrders > 0 || rp.dobComplaints.active > 0)) {
			out.push({
				label: 'DOB Complaints',
				value:
					rp.dobComplaints.stopWorkOrders > 0
						? `Active Stop Work Order (${rp.dobComplaints.active} active)`
						: `${rp.dobComplaints.active} active`,
				tone: rp.dobComplaints.stopWorkOrders > 0 ? 'danger' : 'warn'
			});
		}

		if (rp?.coopIntel?.hasGroundLease) {
			out.push({
				label: 'Ground Lease',
				value: 'Recorded land-lease co-op',
				tone: 'danger'
			});
		}

		if (rp?.taxLien) {
			out.push({
				label: 'Tax Lien Sale',
				value: `Listed (${rp.taxLien.month})`,
				tone: 'danger'
			});
		}

		if (rp?.bedbugReport) {
			out.push({
				label: 'Bedbug Filing',
				value:
					rp.bedbugReport.infestedUnits > 0
						? `${rp.bedbugReport.infestedUnits} infested unit(s) (${rp.bedbugReport.filingDate.slice(0, 4)})`
						: `0 infested units (${rp.bedbugReport.filingDate.slice(0, 4)})`,
				tone: rp.bedbugReport.infestedUnits > 0 ? 'warn' : 'good'
			});
		}

		if (rp?.energyGrade?.grade) {
			out.push({
				label: 'Energy Grade',
				value: `Grade ${rp.energyGrade.grade}${rp.energyGrade.score ? ` (${rp.energyGrade.score}/100)` : ''}`,
				tone:
					rp.energyGrade.grade === 'A' || rp.energyGrade.grade === 'B'
						? 'good'
						: rp.energyGrade.grade === 'D'
							? 'danger'
							: 'warn'
			});
		}

		return out;
	});

	const latestDof = $derived(dossier?.dofHistory?.[0] ?? null);
	const gradedRestaurants = $derived(
		(dossier?.tenants ?? []).filter((t) => t.source === 'DOHMH' && t.healthGrade).slice(0, 6)
	);
	const displayAddress = $derived(dossier?.address || `BBL ${bbl}`);
	const managerAvgHpd = $derived(
		managerPortfolio && managerPortfolio.summary.totalBuildings > 0
			? (
					managerPortfolio.summary.openHpdTotal / managerPortfolio.summary.totalBuildings
				).toFixed(1)
			: null
	);
</script>

<svelte:head>
	<title>{displayAddress} — Building Due-Diligence Report | NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="1-page public-record building report for {displayAddress}: taxes, co-op/condo financing, LL97 carbon, managing agent track record, HPD violations, and DOB compliance."
	/>
</svelte:head>

<div class="report-shell">
	<div class="no-print">
		<TopBar {cityRate} clustersData={data.clustersData} section="Building Report" />
	</div>

	<main class="wrap">
		{#if loading}
			<div class="card surface">
				<span class="kicker">NYC Building Due-Diligence Sheet · Compiling Records…</span>
				<h1>BBL {bbl}</h1>
				<p class="sub">
					Pulling MapPLUTO, ACRIS, DOF tax &amp; sales, LL84/LL97, LL11 façade, HPD violations &amp;
					litigation, DOB permits, and managing agent records…
				</p>
			</div>
		{:else if !dossier && !residential}
			<div class="card surface">
				<span class="kicker">Building Report</span>
				<h1>Building not found</h1>
				<p class="sub">No NYC public records were found for BBL {bbl}.</p>
			</div>
		{:else}
			<header class="card surface">
				<div class="head-row">
					<div>
						<span class="kicker">
							NYC Building Due-Diligence Sheet · Public Records Snapshot · BBL {bbl}
						</span>
						<h1>
							{displayAddress}
							{#if residential?.energyGrade?.grade}
								<NycGradePlacard
									kind="energy"
									grade={residential.energyGrade.grade}
									score={residential.energyGrade.score}
									date={residential.energyGrade.reportYear}
								/>
							{/if}
						</h1>
						<p class="sub">
							{dossier?.borough || 'NYC'}{dossier?.zipcode ? ` ${dossier.zipcode}` : ''}
							{#if residential?.ownershipLabel}· {residential.ownershipLabel}{/if}
							{#if residential?.lpcArchitecture?.historicDistrict}
								· {residential.lpcArchitecture.historicDistrict}
							{:else if dossier?.historicDistrict}
								· {dossier.historicDistrict}
							{/if}
						</p>
					</div>

					<div class="actions no-print">
						{#if fromHref}
							<a href={fromHref} class="btn-ghost">← Building page</a>
						{/if}
						<button type="button" class="btn-solid" onclick={() => window.print()}>
							Print / Save PDF
						</button>
						<ShareButton
							compact
							summary="NYC Building Due-Diligence Report: {displayAddress} ({residential?.ownershipLabel || 'NYC Property'})"
						/>
					</div>
				</div>

				{#if flags.length > 0}
					<div class="flags-grid">
						{#each flags as f (f.label)}
							<div class="flag tone-{f.tone}">
								<span class="f-label">{f.label}</span>
								<strong class="f-val">{f.value}</strong>
							</div>
						{/each}
					</div>
				{/if}
			</header>

			<div class="two-col">
				<!-- Property & Architecture -->
				<section class="card surface">
					<span class="kicker">1. Property &amp; Architecture</span>
					<dl class="kv-list">
						<div>
							<dt>Year Built / Stories</dt>
							<dd>
								{residential?.lpcArchitecture?.dateBuilt || dossier?.yearBuilt || '—'} ·
								{dossier?.floors || residential?.stories || '—'} floors
							</dd>
						</div>
						<div>
							<dt>Units</dt>
							<dd>
								{numFmt(residential?.residentialUnitCount ?? dossier?.unitsRes ?? 0)} residential
								{#if (residential?.commercialUnitCount ?? 0) > 0}
									· {numFmt(residential?.commercialUnitCount ?? 0)} commercial
								{/if}
							</dd>
						</div>
						{#if residential?.grossSqft}
							<div>
								<dt>Gross Floor Area</dt>
								<dd>{numFmt(residential.grossSqft)} sq ft</dd>
							</div>
						{/if}
						{#if residential?.lpcArchitecture}
							{@const la = residential.lpcArchitecture}
							<div>
								<dt>LPC Architecture</dt>
								<dd>
									{[la.style, la.material, la.buildType].filter(Boolean).join(' · ') || '—'}
									{#if la.architect}
										·
										<a href={architectHref(la.architect, bbl)} class="inline-link">
											{la.architect} ↗
										</a>
									{/if}
								</dd>
							</div>
						{/if}
						{#if dossier?.zoning}
							<div>
								<dt>Zoning &amp; Air Rights</dt>
								<dd>
									{dossier.zoning}
									{#if dossier.unusedFarRatio != null && dossier.unusedFarRatio >= 0.1}
										· {Math.round(dossier.unusedFarRatio * 100)}% unused FAR
									{/if}
								</dd>
							</div>
						{/if}
						{#if residential?.certificateOfOccupancy?.issuedDate}
							<div>
								<dt>Certificate of Occupancy</dt>
								<dd>
									{residential.certificateOfOccupancy.status || 'Issued'} ({residential.certificateOfOccupancy.issuedDate.slice(
										0,
										4
									)})
								</dd>
							</div>
						{/if}
						{#if residential?.elevators || residential?.boilers}
							<div>
								<dt>Building Systems</dt>
								<dd>
									{[
										residential?.elevators
											? `${residential.elevators.total} elevator(s) (${residential.elevators.outOfService} out of service)`
											: '',
										residential?.boilers
											? `${residential.boilers.total} boiler(s) (${residential.boilers.defects} defect(s))`
											: ''
									]
										.filter(Boolean)
										.join(' · ')}
								</dd>
							</div>
						{/if}
						{#if residential?.rentStabilization}
							<div>
								<dt>Rent Stabilization</dt>
								<dd>
									{numFmt(residential.rentStabilization.latestUnits)} registered units ({residential.rentStabilization.latestYear})
								</dd>
							</div>
						{/if}
					</dl>
				</section>

				<!-- Financials, Debt & Retail -->
				<section class="card surface">
					<span class="kicker">2. Valuation, Financing &amp; Storefronts</span>
					<dl class="kv-list">
						<div>
							<dt>DOF Full Market Value</dt>
							<dd>
								{compactMoney(residential?.dofMarketValue)}
								{#if residential?.taxClass}· Tax Class {residential.taxClass}{/if}
							</dd>
						</div>
						{#if residential?.estBuildingAnnualTax || residential?.estMedianMonthlyUnitTax}
							<div>
								<dt>Estimated Property Tax</dt>
								<dd>
									{#if residential.estMedianMonthlyUnitTax}
										{fullMoney(residential.estMedianMonthlyUnitTax)}/mo median unit
									{/if}
									{#if residential.estBuildingAnnualTax}
										{residential.estMedianMonthlyUnitTax ? ' · ' : ''}{compactMoney(
											residential.estBuildingAnnualTax
										)}/yr building
									{/if}
								</dd>
							</div>
						{/if}
						{#if residential?.stats.medianSalePrice}
							<div>
								<dt>Recorded Unit Sales ({residential.stats.salesCount})</dt>
								<dd>
									Median {compactMoney(residential.stats.medianSalePrice)}
									{#if residential.stats.medianPricePerSqft}
										· ${numFmt(residential.stats.medianPricePerSqft)}/sf
									{/if}
								</dd>
							</div>
						{/if}
						{#if residential?.coopIntel?.underlyingMortgage}
							{@const um = residential.coopIntel.underlyingMortgage}
							<div>
								<dt>Co-op Underlying Mortgage (ACRIS Principal)</dt>
								<dd>
									{compactMoney(um.amount)} recorded {um.date.slice(0, 4)}{#if residential.coopIntel.estDebtPerUnit}
										· ~{compactMoney(residential.coopIntel.estDebtPerUnit)}/apt
									{/if}
									{#if um.lender}· {um.lender}{/if}
								</dd>
							</div>
						{/if}
						{#if residential?.sponsorConcentration}
							<div>
								<dt>Top Owner / Sponsor Share</dt>
								<dd>
									{residential.sponsorConcentration.topOwner} ({residential.sponsorConcentration
										.unitCount} units · {residential.sponsorConcentration.pctOfUnits}%)
								</dd>
							</div>
						{/if}
						{#if latestDof && latestDof.total > 0}
							<div>
								<dt>Ground-Floor Storefronts</dt>
								<dd>
									{latestDof.occupied} open · {latestDof.vacant} vacant (DOF {latestDof.year})
								</dd>
							</div>
						{/if}
						{#if gradedRestaurants.length > 0}
							<div>
								<dt>DOHMH Food Grades</dt>
								<dd class="food-grades-dd">
									{#each gradedRestaurants as r (r.name)}
										<span class="food-grade-item">
											<NycGradePlacard
												kind="food"
												grade={r.healthGrade!}
												date={r.healthGradeDate}
												label={r.name}
											/>
											<span>{r.name}</span>
										</span>
									{/each}
								</dd>
							</div>
						{/if}
						{#if residential?.taxAbatements && residential.taxAbatements.length > 0}
							<div>
								<dt>Tax Programs</dt>
								<dd>{residential.taxAbatements.map((a) => a.program).join(', ')}</dd>
							</div>
						{/if}
					</dl>

					{#if coopLenders.length > 0}
						<div class="sub-box">
							<span class="sub-kicker">Banks Actively Writing Co-op Share Loans Here (ACRIS UCC-1)</span>
							<div class="lender-chips">
								{#each coopLenders as l (l.name)}
									<span class="lender-chip">
										{l.name} <em>({l.count})</em>
									</span>
								{/each}
							</div>
						</div>
					{/if}
				</section>
			</div>

			<!-- Management & Landlord Track Record -->
			<section class="card surface">
				<span class="kicker">3. Ownership, Managing Agent &amp; Track Record</span>
				<div class="mgmt-grid">
					<div class="mgmt-col">
						<dl class="kv-list">
							<div>
								<dt>Recorded Owner (MapPLUTO)</dt>
								<dd>
									{#if dossier?.ownerName}
										<a
											href="/landlord/{bbl}?owner={encodeURIComponent(dossier.ownerName)}"
											class="inline-link"
										>
											{dossier.ownerName} ↗
										</a>
									{:else}
										Not listed
									{/if}
								</dd>
							</div>
							<div>
								<dt>HPD Managing Agent (Latest Filing)</dt>
								<dd>
									{#if residential?.managingAgent?.name}
										{@const ma = residential.managingAgent}
										<a
											href={managingAgentHref(ma.name, { office: ma.office, bbl })}
											class="inline-link"
										>
											{ma.name} ↗
										</a>
										{#if ma.office?.display}
											<span class="muted"> · {ma.office.display}</span>
										{/if}
									{:else}
										Not listed in HPD registry
									{/if}
								</dd>
							</div>
							{#if residential?.managingAgent?.boardOfficer}
								<div>
									<dt>HPD Head / Board Officer</dt>
									<dd>{residential.managingAgent.boardOfficer}</dd>
								</div>
							{/if}
							{#if residential?.marshalEvictions && residential.marshalEvictions.total > 0}
								<div>
									<dt>City Marshal Evictions</dt>
									<dd>
										{residential.marshalEvictions.total} executed ({residential.marshalEvictions
											.commercial} commercial · {residential.marshalEvictions.residential} residential)
									</dd>
								</div>
							{/if}
						</dl>
					</div>

					{#if residential?.managingAgent?.name}
						<div class="agent-box">
							<span class="sub-kicker">Managing Agent NYC Portfolio Context</span>
							{#if loadingManager}
								<p class="sub">Resolving {residential.managingAgent.name}'s NYC portfolio…</p>
							{:else if managerPortfolio}
								{@const ms = managerPortfolio.summary}
								<div class="agent-stats">
									<div>
										<strong>{numFmt(ms.totalBuildings)}</strong>
										<span>NYC buildings ({ms.coopCount} co-op · {ms.condoCount} condo · {ms.rentalCount} rental)</span>
									</div>
									<div>
										<strong>{numFmt(ms.totalResidentialUnits)}</strong>
										<span>Total apartments managed</span>
									</div>
									<div>
										<strong class:hot={ms.openHpdClassC > 0}>{managerAvgHpd}/bldg</strong>
										<span>Avg open HPD violations ({numFmt(ms.openHpdClassC)} Class C total)</span>
									</div>
									<div>
										<strong class:hot={ms.hpdLitigationOpen > 0}>{numFmt(ms.hpdLitigationOpen)}</strong>
										<span>Open HPD Housing Court cases across portfolio</span>
									</div>
								</div>
								<a
									href={managingAgentHref(residential.managingAgent.name, {
										office: residential.managingAgent.office,
										bbl
									})}
									class="agent-cta no-print"
								>
									Inspect all {numFmt(ms.totalBuildings)} buildings managed by {managerPortfolio.canonicalName} →
								</a>
							{:else}
								<p class="sub">No additional NYC HPD-registered buildings resolved.</p>
							{/if}
						</div>
					{/if}
				</div>
			</section>

			<footer class="report-foot">
				Compiled from official NYC Open Data records (MapPLUTO, DOF, ACRIS, HPD, DOB NOW, LPC, LL84/LL97) via nycstorefront.com. LL97 figures are estimates from LL84 GHG filings and standard occupancy caps; ACRIS mortgages reflect recorded principal rather than current amortized balances; HPD registrations may lag recent management transitions. Verify all filings independently prior to any transaction.
			</footer>
		{/if}
	</main>
</div>

<style>
	.report-shell {
		min-height: 100vh;
		background: var(--bg);
	}
	.wrap {
		max-width: 980px;
		margin: 0 auto;
		padding: 20px 24px 64px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.card {
		padding: 20px 22px;
		border-radius: var(--radius-lg);
	}
	.head-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 16px;
		flex-wrap: wrap;
	}
	.kicker {
		display: block;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
		margin-bottom: 6px;
	}
	h1 {
		margin: 0 0 4px;
		font-size: 26px;
		font-weight: 700;
		letter-spacing: -0.025em;
		color: var(--ink);
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	.sub {
		margin: 0;
		font-size: 13.5px;
		color: var(--ink-soft);
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.btn-solid {
		padding: 7px 13px;
		border-radius: 999px;
		border: 1px solid var(--ink);
		background: var(--ink);
		color: #fff;
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		cursor: pointer;
	}
	.btn-ghost {
		padding: 7px 12px;
		border-radius: 999px;
		border: 1px solid var(--line-strong);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 11.5px;
		text-decoration: none;
	}
	.flags-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
		gap: 8px;
		margin-top: 16px;
	}
	.flag {
		padding: 9px 12px;
		border-radius: var(--radius-md);
		border: 1px solid var(--line);
		background: var(--bg-soft);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.flag.tone-good {
		background: rgba(22, 163, 74, 0.07);
		border-color: rgba(22, 163, 74, 0.25);
	}
	.flag.tone-warn {
		background: rgba(217, 119, 6, 0.08);
		border-color: rgba(217, 119, 6, 0.28);
	}
	.flag.tone-danger {
		background: rgba(220, 38, 38, 0.08);
		border-color: rgba(220, 38, 38, 0.28);
	}
	.f-label {
		font-family: var(--font-mono);
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--ink-muted);
	}
	.f-val {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}
	.two-col {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
		gap: 16px;
	}
	.kv-list {
		margin: 8px 0 0;
		display: flex;
		flex-direction: column;
	}
	.kv-list > div {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 7px 0;
		border-top: 1px solid var(--line);
		font-size: 13px;
	}
	.kv-list > div:first-child {
		border-top: none;
	}
	.kv-list dt {
		color: var(--ink-muted);
		font-size: 12px;
		flex-shrink: 0;
	}
	.kv-list dd {
		margin: 0;
		text-align: right;
		font-weight: 500;
		color: var(--ink);
	}
	.food-grades-dd {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px 10px;
	}
	.food-grade-item {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.inline-link {
		color: var(--ink);
		font-weight: 600;
		text-decoration: none;
		border-bottom: 1px solid var(--line-strong);
	}
	.inline-link:hover {
		border-bottom-color: var(--ink);
	}
	.muted {
		color: var(--ink-muted);
		font-weight: 400;
		font-size: 12px;
	}
	.sub-box {
		margin-top: 14px;
		padding-top: 12px;
		border-top: 1px solid var(--line);
	}
	.sub-kicker {
		display: block;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--ink-muted);
		margin-bottom: 8px;
	}
	.lender-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lender-chip {
		font-size: 11.5px;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid var(--line);
		background: var(--bg-soft);
		color: var(--ink);
	}
	.lender-chip em {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink-muted);
	}
	.mgmt-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
		gap: 18px;
		margin-top: 6px;
	}
	.agent-box {
		padding: 14px 16px;
		border-radius: var(--radius-md);
		border: 1px solid var(--line);
		background: var(--bg-soft);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.agent-stats {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
	.agent-stats strong {
		display: block;
		font-family: var(--font-mono);
		font-size: 17px;
		color: var(--ink);
	}
	.agent-stats strong.hot {
		color: var(--vac-high);
	}
	.agent-stats span {
		font-size: 11px;
		color: var(--ink-muted);
		line-height: 1.3;
	}
	.agent-cta {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
	}
	.agent-cta:hover {
		text-decoration: underline;
	}
	.report-foot {
		font-size: 11.5px;
		color: var(--ink-muted);
		text-align: center;
		padding-top: 6px;
	}
	@media print {
		.no-print {
			display: none !important;
		}
		.wrap {
			max-width: none;
			padding: 0;
			gap: 10px;
		}
		.card {
			box-shadow: none !important;
			border: 1px solid #d4d4d0 !important;
			padding: 14px 16px;
			break-inside: avoid;
		}
	}
</style>
