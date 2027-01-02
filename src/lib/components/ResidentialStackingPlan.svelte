<script lang="ts">
	import { tick } from 'svelte';
	import type { ResidentialProfile, ResidentialUnit, StackingPlanFloor } from '$lib/types';
	import { isSelfManagedByOwner } from '$lib/buildingViewModel';
	import { managingAgentHref } from '$lib/managingAgent';
	import { architectHref } from '$lib/architect';
	import { cite } from '$lib/cite';

	let {
		profile,
		loading = false,
		buildingAddress: _buildingAddress = '',
		storefrontSummary = null,
		isSelfManaged = false,
		ownerName = null,
		ownerPortfolioHref = null
	}: {
		profile: ResidentialProfile | null;
		loading?: boolean;
		buildingAddress?: string;
		storefrontSummary?: { total: number; vacant: number } | null;
		isSelfManaged?: boolean;
		ownerName?: string | null;
		ownerPortfolioHref?: string | null;
	} = $props();

	type ViewMode = 'stack' | 'table' | 'sales';
	type ColorLens = 'price' | 'size' | 'ownership' | 'recent';
	type SortCol = 'unit' | 'sqft' | 'share' | 'sale' | 'psf' | 'tax';

	let viewMode = $state<ViewMode>('stack');
	let lens = $state<ColorLens>('price');
	let selectedUnitId = $state<string | null>(null);
	let unitInspectorEl = $state<HTMLDivElement | null>(null);
	let tableQuery = $state('');

	async function selectUnit(id: string) {
		const next = selectedUnitId === id ? null : id;
		selectedUnitId = next;
		if (!next) return;
		await tick();
		unitInspectorEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
	}

	function findUnitIdByNumber(unitNum: string | null | undefined): string | null {
		if (!profile || !unitNum) return null;
		const norm = unitNum.trim().toUpperCase();
		const hit = profile.units.find((u) => u.unitNumber.trim().toUpperCase() === norm);
		return hit?.id ?? null;
	}
	let stackQuery = $state('');
	let showAllFloors = $state(false);
	let sortCol = $state<SortCol>('unit');
	let sortDir = $state<'asc' | 'desc'>('asc');
	let showAllSales = $state(false);

	// Reset view selection when navigating to a different building
	let lastBbl = $state('');
	$effect(() => {
		const b = profile?.bbl || '';
		if (b && b !== lastBbl) {
			lastBbl = b;
			selectedUnitId = null;
			tableQuery = '';
			stackQuery = '';
			showAllFloors = false;
			showAllSales = false;
			viewMode = profile && profile.units.length > 0 ? 'stack' : 'sales';
			// Default to ownership or size if condo has no recorded sales yet
			if (profile && profile.units.length > 0) {
				if (profile.stats.salesCount > 0) lens = 'price';
				else if (profile.units.some((u) => u.sqft)) lens = 'size';
				else if (profile.ownershipKind === 'condo') lens = 'ownership';
				else lens = 'price';
			}
		}
	});

	const selectedUnit = $derived.by((): ResidentialUnit | null => {
		if (!profile || !selectedUnitId) return null;
		return profile.units.find((u) => u.id === selectedUnitId) || null;
	});

	const hasAnySqft = $derived(Boolean(profile?.units.some((u) => (u.sqft || 0) > 0)));
	const hasAnyOwners = $derived(Boolean(profile?.units.some((u) => Boolean(u.owner))));
	const hasAnySales = $derived(Boolean(profile && profile.stats.salesCount > 0));

	const priceBounds = $derived.by(() => {
		if (!profile) return { min: 0, max: 1 };
		const vals = profile.units
			.map((u) => u.lastSalePrice || u.marketValue || 0)
			.filter((n) => n > 0);
		if (vals.length === 0) return { min: 0, max: 1 };
		return { min: Math.min(...vals), max: Math.max(...vals) };
	});

	const sizeBounds = $derived.by(() => {
		if (!profile) return { min: 0, max: 1 };
		const vals = profile.units
			.filter((u) => u.category === 'residential' && (u.sqft || 0) > 0)
			.map((u) => u.sqft!);
		if (vals.length === 0) return { min: 0, max: 1 };
		return { min: Math.min(...vals), max: Math.max(...vals) };
	});

	const topOwnerNorm = $derived(
		profile?.sponsorConcentration?.topOwner
			? profile.sponsorConcentration.topOwner.toUpperCase().replace(/[^A-Z0-9]/g, '')
			: ''
	);

	const cutoff24mIso = $derived.by(() => {
		const d = new Date();
		d.setMonth(d.getMonth() - 24);
		return d.toISOString().slice(0, 10);
	});

	function isTopHolder(u: ResidentialUnit): boolean {
		if (!topOwnerNorm || !u.owner) return false;
		return u.owner.toUpperCase().replace(/[^A-Z0-9]/g, '') === topOwnerNorm;
	}

	function unitTone(u: ResidentialUnit): string {
		if (u.category === 'retail' || u.category === 'commercial') return 'tone-com';
		if (u.category === 'parking' || u.category === 'storage') return 'tone-aux';

		if (lens === 'ownership') {
			if (isTopHolder(u)) return 'tone-sponsor';
			if (u.isEntityOwner) return 'tone-entity';
			if (u.owner) return 'tone-indiv';
			return 'tone-muted';
		}

		if (lens === 'recent') {
			if (u.lastSaleDate && u.lastSaleDate >= cutoff24mIso) return 'tone-hot';
			if (u.lastSaleDate) return 'tone-warm';
			return 'tone-muted';
		}

		if (lens === 'size') {
			if (!u.sqft) return 'tone-muted';
			const span = Math.max(1, sizeBounds.max - sizeBounds.min);
			const ratio = (u.sqft - sizeBounds.min) / span;
			if (ratio >= 0.72) return 'tone-tier-4';
			if (ratio >= 0.45) return 'tone-tier-3';
			if (ratio >= 0.2) return 'tone-tier-2';
			return 'tone-tier-1';
		}

		// Default: 'price'
		const val = u.lastSalePrice || 0;
		if (!val) {
			return u.marketValue ? 'tone-val-only' : 'tone-muted';
		}
		const span = Math.max(1, priceBounds.max - priceBounds.min);
		const ratio = (val - priceBounds.min) / span;
		if (ratio >= 0.72) return 'tone-tier-4';
		if (ratio >= 0.45) return 'tone-tier-3';
		if (ratio >= 0.2) return 'tone-tier-2';
		return 'tone-tier-1';
	}

	function cellPrimaryStat(u: ResidentialUnit): string {
		if (lens === 'size') {
			return u.sqft ? `${u.sqft.toLocaleString()} sf` : u.commonInterestPct ? `${u.commonInterestPct}%` : '—';
		}
		if (lens === 'ownership') {
			if (isTopHolder(u)) return 'Bulk';
			if (u.isEntityOwner) return 'LLC';
			if (u.owner) return 'Indiv';
			return '—';
		}
		if (lens === 'recent') {
			if (u.lastSaleDate) return `'${u.lastSaleDate.slice(2, 4)}`;
			return '—';
		}
		// price lens
		if (u.lastSalePrice) return compactMoney(u.lastSalePrice);
		if (u.marketValue) return `~${compactMoney(u.marketValue)}`;
		return '—';
	}

	function cellSubStat(u: ResidentialUnit): string {
		if (lens === 'ownership') {
			return u.sqft ? `${u.sqft.toLocaleString()} sf` : u.commonInterestPct ? `${u.commonInterestPct}%` : '';
		}
		if (lens === 'recent') {
			return u.lastSalePrice ? compactMoney(u.lastSalePrice) : '';
		}
		if (lens === 'size') {
			return u.lastSalePsf ? `$${u.lastSalePsf.toLocaleString()}/sf` : u.commonInterestPct ? `${u.commonInterestPct}%` : '';
		}
		if (u.lastSalePsf) return `$${u.lastSalePsf.toLocaleString()}/sf`;
		if (u.sqft) return `${u.sqft.toLocaleString()} sf`;
		if (u.lastSaleDate) return u.lastSaleDate.slice(0, 4);
		if (u.lastReno) return `Reno ${u.lastReno.year}`;
		if (u.lender) return 'UCC loan';
		return '';
	}

	function isFlexFloor(fl: StackingPlanFloor): boolean {
		return fl.isCommercialRow || fl.floorKey === 'PH' || fl.floorKey === 'LPH' || fl.floorKey === 'RES' || fl.floorKey === 'OTHER';
	}

	function compactMoney(n: number | null | undefined): string {
		if (!n || !Number.isFinite(n)) return '—';
		if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
		if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
		return `$${n.toLocaleString()}`;
	}

	function fullMoney(n: number | null | undefined): string {
		if (!n || !Number.isFinite(n)) return '—';
		return `$${Math.round(n).toLocaleString()}`;
	}

	function formatShortDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		const [y, m] = iso.split('-');
		if (!y || !m) return iso;
		const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		const mi = parseInt(m, 10) - 1;
		return mi >= 0 && mi < 12 ? `${months[mi]} ${y}` : y;
	}

	function unitResaleChangePct(u: ResidentialUnit): number | null {
		if (u.sales.length < 2) return null;
		const newest = u.sales[0];
		const prior = u.sales[1];
		if (!newest.price || !prior.price || prior.price < 50000) return null;
		return Math.round(((newest.price - prior.price) / prior.price) * 100);
	}

	function acrisUnitUrl(unitBbl: string): string {
		const boro = unitBbl[0];
		const block = parseInt(unitBbl.slice(1, 6), 10);
		const lot = parseInt(unitBbl.slice(6, 10), 10);
		return `https://a836-acris.nyc.gov/DS/DocumentSearch/BBLResult?borough=${boro}&block=${block}&lot=${lot}`;
	}

	function toggleSort(col: SortCol) {
		if (sortCol === col) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortCol = col;
			sortDir = col === 'unit' ? 'asc' : 'desc';
		}
	}

	const isMegaStack = $derived(
		Boolean(profile && profile.units.length > 80 && profile.stackingFloors.length > 9)
	);

	const visibleStackFloors = $derived.by(() => {
		if (!profile) return [] as StackingPlanFloor[];
		const q = stackQuery.trim().toLowerCase();
		if (q) {
			return profile.stackingFloors
				.map((fl) => ({
					...fl,
					units: fl.units.filter(
						(u) =>
							u.unitNumber.toLowerCase().includes(q) ||
							(u.owner || '').toLowerCase().includes(q) ||
							fl.floorLabel.toLowerCase().includes(q)
					)
				}))
				.filter((fl) => fl.units.length > 0);
		}
		if (isMegaStack && !showAllFloors) {
			return profile.stackingFloors.slice(0, 7);
		}
		return profile.stackingFloors;
	});

	const hiddenFloorCount = $derived(
		isMegaStack && !showAllFloors && !stackQuery.trim() && profile
			? Math.max(0, profile.stackingFloors.length - visibleStackFloors.length)
			: 0
	);

	const filteredSortedUnits = $derived.by(() => {
		if (!profile) return [];
		const q = tableQuery.trim().toLowerCase();
		const list = q
			? profile.units.filter(
					(u) =>
						u.unitNumber.toLowerCase().includes(q) ||
						(u.owner || '').toLowerCase().includes(q) ||
						u.category.toLowerCase().includes(q) ||
						u.lot.includes(q)
				)
			: [...profile.units];

		const dir = sortDir === 'asc' ? 1 : -1;
		list.sort((a, b) => {
			if (sortCol === 'unit') {
				if (a.floorOrder !== b.floorOrder) return (b.floorOrder - a.floorOrder) * dir;
				return a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true }) * dir;
			}
			const av =
				sortCol === 'sqft'
					? a.sqft || 0
					: sortCol === 'share'
						? a.commonInterestPct || 0
						: sortCol === 'sale'
							? a.lastSalePrice || 0
							: sortCol === 'psf'
								? a.lastSalePsf || 0
								: a.estMonthlyTax || 0;
			const bv =
				sortCol === 'sqft'
					? b.sqft || 0
					: sortCol === 'share'
						? b.commonInterestPct || 0
						: sortCol === 'sale'
							? b.lastSalePrice || 0
							: sortCol === 'psf'
								? b.lastSalePsf || 0
								: b.estMonthlyTax || 0;
			return (av - bv) * dir;
		});
		return list;
	});
</script>

{#if loading && !profile}
	<section class="res-card surface" aria-busy="true">
		<div class="res-head">
			<div>
				<p class="res-kicker">RESIDENTIAL &amp; UNIT INTELLIGENCE</p>
				<h2 class="res-title">Loading condo/co-op unit roll &amp; sales…</h2>
			</div>
		</div>
		<div class="res-skel-grid">
			<div class="skel-pill"></div>
			<div class="skel-pill"></div>
			<div class="skel-pill"></div>
			<div class="skel-pill"></div>
		</div>
	</section>
{:else if profile && (profile.units.length > 0 || profile.sales.length > 0 || profile.dofMarketValue !== null || profile.hpdViolations !== null || Boolean(profile.managingAgent?.name) || Boolean(profile.energyGrade?.grade) || Boolean(profile.facadeSafety) || Boolean(profile.marshalEvictions?.total) || Boolean(profile.taxAbatements?.length) || Boolean(profile.taxLien) || profile.blockComps.length > 0)}
	<section class="res-card surface" aria-label="Property compliance, valuation, units, and sales intelligence">
		<!-- Header -->
		<div class="res-head">
			<div class="res-title-group">
				<p class="res-kicker">
					{profile.ownershipKind === 'condo'
						? 'CONDOMINIUM UNIT ROLL & STACKING PLAN'
						: profile.ownershipKind === 'coop'
							? 'CO-OP APARTMENTS & SALES STACKING PLAN'
							: profile.ownershipKind === 'civic'
								? 'PUBLIC / INSTITUTIONAL BUILDING · COMPLIANCE & ENERGY'
								: profile.ownershipKind === 'other'
									? 'PROPERTY COMPLIANCE, VALUATION & TAX'
									: 'RESIDENTIAL VALUATION, TAX & BUILDING HEALTH'}
				</p>
				<div class="res-title-row">
					<h2 class="res-title">{profile.ownershipLabel}</h2>
					{#if profile.ownershipKind !== 'other' && profile.ownershipKind !== 'civic' && profile.residentialUnitCount > 0}
						<span class="res-badge">
							{profile.residentialUnitCount} {profile.residentialUnitCount === 1 ? 'residence' : 'residences'}
							{#if profile.commercialUnitCount > 0}
								· {profile.commercialUnitCount} commercial
							{/if}
						</span>
					{/if}
					{#if profile.isTaxExempt && !profile.taxAbatements?.some((a) => /exempt/i.test(a.program))}
						<span class="res-badge subtle" title="Exempt from NYC property taxation (public, educational, or non-profit institution)">
							Tax-Exempt
						</span>
					{:else if !profile.isTaxExempt && profile.taxClass}
						<span class="res-badge subtle">Tax Class {profile.taxClass}</span>
					{/if}
					{#if profile.taxAbatements && profile.taxAbatements.length > 0}
						{#each profile.taxAbatements as ab}
							<span
								class="res-badge subtle"
								title="NYC DOF Tax Exemption Code {ab.code}{ab.year ? ` (${ab.year})` : ''}{ab.exemptAmount ? ` · ${fullMoney(ab.exemptAmount)} exempt value` : ''}"
							>
								{ab.program}
							</span>
						{/each}
					{/if}
					{#if profile.taxLien}
						<span
							class="res-badge warn"
							title="Listed on NYC Dept. of Finance Tax Lien Sale ({profile.taxLien.cycle} · {formatShortDate(profile.taxLien.month)}){profile.taxLien.waterDebtOnly ? ' — water/sewer debt only' : ''}"
						>
							Tax Lien Sale · {formatShortDate(profile.taxLien.month)}
						</span>
					{/if}
					{#if profile.coopIntel?.hasGroundLease}
						<span class="res-badge warn" title="Recorded ground lease detected in ACRIS for this co-op lot">
							Land-Lease Co-op
						</span>
					{/if}
					{#if profile.ll97Exposure}
						{@const ll = profile.ll97Exposure}
						<span
							class="res-badge"
							class:warn={ll.estFine2024 > 0}
							class:mild={ll.estFine2024 === 0 && ll.estFine2030 > 0}
							class:good={ll.compliant2024 && ll.compliant2030}
							title="NYC Local Law 97 carbon penalty estimate ({ll.ghgTons} tCO2e/yr vs {ll.limit2024Tons}t 2024 cap / {ll.limit2030Tons}t 2030 cap for {ll.occupancyGroup}){ll.estFinePerUnit2030 ? ` · ~${fullMoney(ll.estFinePerUnit2030)}/apt/yr in 2030` : ''}"
						>
							{#if ll.estFine2024 > 0}
								LL97 Fine: ~{compactMoney(ll.estFine2024)}/yr (2030: {compactMoney(ll.estFine2030)})
							{:else if ll.estFine2030 > 0}
								LL97: Compliant now · 2030 ~{compactMoney(ll.estFine2030)}/yr
							{:else}
								LL97 Carbon: Compliant thru 2030+
							{/if}
						</span>
					{/if}
					{#if profile.lpcArchitecture?.style || profile.lpcArchitecture?.architect}
						{@const la = profile.lpcArchitecture}
						{#if la.architect}
							<a
								href={architectHref(la.architect, profile.bbl)}
								class="res-badge subtle badge-link"
								title="View all landmarked NYC buildings by {la.architect}{la.originalOwner ? ` · Original owner/developer: ${la.originalOwner}` : ''}"
							>
								LPC: {[la.style, la.material, la.architect].filter(Boolean).join(' · ')} ↗
							</a>
						{:else}
							<span
								class="res-badge subtle"
								title="NYC Landmarks Preservation Commission Architectural Database{la.originalOwner ? ` · Original owner/developer: ${la.originalOwner}` : ''}"
							>
								LPC: {[la.style, la.material].filter(Boolean).join(' · ')}
							</span>
						{/if}
					{/if}
				</div>
			</div>
		</div>

		<!-- KPI Summary Strip -->
		<div class="kpi-strip">
			{#if profile.ownershipKind === 'coop' && profile.coopIntel?.underlyingMortgage}
				{@const um = profile.coopIntel.underlyingMortgage}
				<div
					class="kpi-cell"
					use:cite={{
						source: 'acris',
						field: 'Underlying co-op mortgage',
						detail: `${um.label} recorded ${formatShortDate(um.date)}${um.lender ? ` · Lender: ${um.lender}` : ''}`
					}}
				>
					<span class="kpi-label">Underlying Mortgage</span>
					<strong class="kpi-val">{compactMoney(um.amount)}</strong>
					<span class="kpi-sub">
						{#if profile.coopIntel.estDebtPerUnit}
							~{compactMoney(profile.coopIntel.estDebtPerUnit)}/apt · {um.date.slice(0, 4)}
						{:else}
							Recorded {um.date.slice(0, 4)}
						{/if}
					</span>
				</div>
			{/if}
			{#if profile.managingAgent?.name || profile.coopIntel?.managingAgent}
				{@const agentName = (profile.managingAgent?.name || profile.coopIntel?.managingAgent)!}
				{@const agentOfficer = profile.managingAgent?.boardOfficer || profile.coopIntel?.boardOfficer || null}
				{@const selfManaged =
					isSelfManaged ||
					isSelfManagedByOwner({
						managingAgentName: agentName,
						boardOfficer: agentOfficer,
						ownerName
					})}
				{@const agentUrl = managingAgentHref(agentName, { office: profile.managingAgent?.office, bbl: profile.bbl })}
				{#if selfManaged}
					<div
						class="kpi-cell"
						use:cite={{
							source: 'hpd_registrations',
							field: 'Self-managed (HPD registered agent)',
							detail: `${agentName} is listed on NYC HPD as both building principal and managing agent${profile.managingAgent?.office?.display ? ` · ${profile.managingAgent.office.display}` : ''}`
						}}
					>
						<span class="kpi-label">Management</span>
						{#if ownerPortfolioHref}
							<a href={ownerPortfolioHref} class="kpi-val kpi-text kpi-link">
								Self-managed <span class="kpi-arrow" aria-hidden="true">↗</span>
							</a>
						{:else}
							<strong class="kpi-val kpi-text">Self-managed</strong>
						{/if}
						<span class="kpi-sub">{agentName}{ownerPortfolioHref ? ' · Owner portfolio' : ''}</span>
					</div>
				{:else}
					<div
						class="kpi-cell"
						use:cite={{
							source: 'hpd_registrations',
							field: 'Registered managing agent',
							detail: `${agentName}${profile.managingAgent?.office?.display ? ` · ${profile.managingAgent.office.display}` : ''}${agentOfficer ? ` · Officer: ${agentOfficer}` : ''}`
						}}
					>
						<span class="kpi-label">Managing Agent</span>
						<a href={agentUrl} class="kpi-val kpi-text kpi-link">
							{agentName} <span class="kpi-arrow" aria-hidden="true">↗</span>
						</a>
						{#if agentOfficer && agentOfficer.toLowerCase() !== agentName.toLowerCase()}
							<span class="kpi-sub">Officer: {agentOfficer}</span>
						{:else if profile.managingAgent?.contactName && profile.managingAgent.contactName.toLowerCase() !== agentName.toLowerCase()}
							<span class="kpi-sub">Contact: {profile.managingAgent.contactName}</span>
						{:else}
							<span class="kpi-sub">View all NYC buildings</span>
						{/if}
					</div>
				{/if}
			{/if}
			{#if profile.ownershipKind === 'coop' && storefrontSummary && storefrontSummary.total > 0}
				<div
					class="kpi-cell"
					use:cite={{
						source: 'dof_storefronts',
						detail: 'Ground-floor commercial storefronts owned by the co-op help offset shareholder maintenance when leased'
					}}
				>
					<span class="kpi-label">Retail Offset</span>
					<strong class="kpi-val">
						{storefrontSummary.total - storefrontSummary.vacant}/{storefrontSummary.total} Open
					</strong>
					<span class="kpi-sub">
						{storefrontSummary.vacant === 0 ? 'All retail leased' : `${storefrontSummary.vacant} vacant ${storefrontSummary.vacant === 1 ? 'storefront' : 'storefronts'}`}
					</span>
				</div>
			{/if}
			{#if profile.stats.medianSalePrice}
				<div
					class="kpi-cell"
					use:cite={{
						sources: ['acris', 'dof_assessment'],
						field: 'Median recorded unit sale',
						detail: `Across ${profile.stats.salesCount} recorded residential closings`
					}}
				>
					<span class="kpi-label">Median Sale ({profile.stats.salesCount})</span>
					<strong class="kpi-val">{compactMoney(profile.stats.medianSalePrice)}</strong>
					{#if profile.stats.minSalePrice && profile.stats.maxSalePrice && profile.stats.minSalePrice !== profile.stats.maxSalePrice}
						<span class="kpi-sub">{compactMoney(profile.stats.minSalePrice)} – {compactMoney(profile.stats.maxSalePrice)}</span>
					{/if}
				</div>
			{/if}
			{#if profile.stats.medianPricePerSqft}
				<div
					class="kpi-cell"
					use:cite={{
						sources: ['acris', 'dof_assessment'],
						field: 'Median $/SqFt',
						formula: 'Recorded sale price ÷ DOF unit gross square footage'
					}}
				>
					<span class="kpi-label">Median $/SqFt</span>
					<strong class="kpi-val">${profile.stats.medianPricePerSqft.toLocaleString()}</strong>
					<span class="kpi-sub">Recorded closings</span>
				</div>
			{/if}
			{#if profile.stats.medianUnitSqft}
				<div class="kpi-cell" use:cite={{ source: 'dof_assessment', field: 'gross_sqft (median across units)' }}>
					<span class="kpi-label">Median Unit Size</span>
					<strong class="kpi-val">{profile.stats.medianUnitSqft.toLocaleString()} sf</strong>
					{#if profile.stories}
						<span class="kpi-sub">{profile.stories} stories</span>
					{/if}
				</div>
			{/if}
			{#if profile.isTaxExempt}
				<div class="kpi-cell" use:cite={{ source: 'dof_assessment', field: 'Tax exemption status' }}>
					<span class="kpi-label">Property Tax Status</span>
					<strong class="kpi-val">Tax-Exempt</strong>
					<span class="kpi-sub">Public / Institutional</span>
				</div>
			{:else if profile.estMedianMonthlyUnitTax}
				<div
					class="kpi-cell"
					use:cite={{
						source: 'dof_assessment',
						field: 'FY27 taxable assessment × NYC tax class rate',
						asOf: 'FY2027 DOF roll'
					}}
				>
					<span class="kpi-label">
						{profile.ownershipKind === 'coop' ? 'Est. Tax Share / Unit' : 'Est. Median Unit Tax'}
					</span>
					<strong class="kpi-val">{fullMoney(profile.estMedianMonthlyUnitTax)}/mo</strong>
					<span class="kpi-sub">FY27 DOF roll est.</span>
				</div>
			{:else if profile.estBuildingAnnualTax}
				<div
					class="kpi-cell"
					use:cite={{
						source: 'dof_assessment',
						field: 'FY27 taxable assessment × NYC Class rate',
						asOf: 'FY2027 DOF roll'
					}}
				>
					<span class="kpi-label">Est. Property Tax</span>
					<strong class="kpi-val">{fullMoney(profile.estBuildingAnnualTax)}/yr</strong>
					<span class="kpi-sub">~{fullMoney(Math.round(profile.estBuildingAnnualTax / 12))}/mo · Class {profile.taxClass || '2'}</span>
				</div>
			{/if}
			{#if profile.dofMarketValue}
				<div class="kpi-cell" use:cite={{ source: 'dof_assessment', field: 'curmkttot (Full Market Value)', asOf: 'FY2027 DOF roll' }}>
					<span class="kpi-label">2027 DOF Market Val</span>
					<strong class="kpi-val">{compactMoney(profile.dofMarketValue)}</strong>
					{#if profile.lastAlterationYear}
						<span class="kpi-sub">Altered {profile.lastAlterationYear}</span>
					{/if}
				</div>
			{/if}
			{#if profile.rentStabilization}
				{@const rs = profile.rentStabilization}
				{@const rsVals = rs.history.filter((h) => h.units !== null).map((h) => h.units as number)}
				{@const rsChanged = rsVals.length >= 2 && new Set(rsVals).size > 1}
				{@const rsPct = profile.residentialUnitCount > 0 ? Math.round((rs.latestUnits / profile.residentialUnitCount) * 100) : null}
				{@const rsDetail = rs.history.map((h) => `${h.year}: ${h.units ?? '—'}`).join(' · ')}
				<div
					class="kpi-cell"
					use:cite={{
						source: 'rent_stab',
						field: `Stabilized units (${rs.earliestYear}–${rs.latestYear})`,
						detail: rsDetail,
						asOf: `${rs.latestYear} tax bill`
					}}
				>
					<span class="kpi-label">Rent-Stabilized ({rs.latestYear})</span>
					<div class="kpi-val-row">
						<strong class="kpi-val">
							{rs.latestUnits}{profile.residentialUnitCount > 0 ? ` of ${profile.residentialUnitCount}` : ''}
						</strong>
						{#if rsChanged}
							<span class="rs-spark" aria-hidden="true">
								{#each rs.history as h (h.year)}
									{@const ratio = h.units !== null && rs.peakUnits > 0 ? Math.max(0.14, h.units / rs.peakUnits) : 0}
									<i
										class="rs-spark-bar"
										class:empty={h.units === null || h.units === 0}
										style="height: {h.units !== null && h.units > 0 ? Math.round(ratio * 16) : 2}px"
									></i>
								{/each}
							</span>
						{/if}
					</div>
					<span class="kpi-sub">
						{#if rs.earliestYear !== rs.latestYear && rs.netChange !== 0}
							{rs.netChange > 0 ? `Up +${rs.netChange}` : `Down ${rs.netChange}`} since {rs.earliestYear}{#if rsPct !== null} · {rsPct}%{/if}
						{:else if rsPct !== null}
							{rsPct}% · unchanged since {rs.earliestYear}
						{:else}
							Unchanged since {rs.earliestYear}
						{/if}
					</span>
				</div>
			{/if}
			{#if profile.stats.recentSales24m > 0}
				<div class="kpi-cell" use:cite={{ source: 'acris', field: 'Recorded residential closings (past 24 mo)' }}>
					<span class="kpi-label">Closings (24 Mo)</span>
					<strong class="kpi-val">{profile.stats.recentSales24m}</strong>
					<span class="kpi-sub">Active turnover</span>
				</div>
			{/if}
		</div>

		<!-- Sponsor / Bulk Investor Concentration Callout (Condos) -->
		{#if profile.sponsorConcentration}
			{@const sc = profile.sponsorConcentration}
			<div class="callout-strip sponsor">
				<div class="co-text" use:cite={{ source: 'dof_assessment', field: 'Unit-level owner names & common interest' }}>
					<span class="co-tag">BULK HOLDER</span>
					<span>
						<strong>{sc.topOwner}</strong> owns <strong>{sc.unitCount} of {profile.residentialUnitCount}</strong> residential units ({sc.pctOfUnits}%{#if sc.commonInterestPct} · {sc.commonInterestPct}% common interest{/if}).
					</span>
				</div>
				{#if profile.units.length > 0}
					<button
						type="button"
						class="co-action"
						onclick={() => {
							viewMode = 'stack';
							lens = 'ownership';
						}}
					>
						Highlight in stack →
					</button>
				{/if}
			</div>
		{/if}

		<!-- DOF Comparable Operating Economics (Co-ops / Condos) -->
		{#if profile.dofComparable}
			{@const dc = profile.dofComparable}
			<div
				class="callout-strip econ"
				use:cite={{
					source: 'dof_coop_noi',
					field: 'Comparable gross income, expenses & NOI',
					asOf: dc.reportYear ? `${dc.reportYear} DOF valuation` : undefined
				}}
			>
				<span class="co-tag">DOF VALUATION BENCHMARK{dc.reportYear ? ` · ${dc.reportYear}` : ''}</span>
				<span class="econ-metrics">
					{#if dc.grossIncomePerSqft}Est. Income <strong>${dc.grossIncomePerSqft}/sf</strong>{/if}
					{#if dc.expensePerSqft} · Expenses <strong>${dc.expensePerSqft}/sf</strong>{/if}
					{#if dc.netOperatingIncome} · NOI <strong>{compactMoney(dc.netOperatingIncome)}/yr</strong>{/if}
					{#if dc.marketValuePerSqft} · DOF Benchmark <strong>${dc.marketValuePerSqft}/sf</strong>{/if}
				</span>
			</div>
		{/if}

		<!-- Single-owner rental disclosure (explains why no unit-level stacking plan is shown) -->
		{#if profile.units.length === 0 && (profile.ownershipKind === 'rental' || profile.ownershipKind === 'mixed') && profile.residentialUnitCount > 0}
			{@const rs = profile.rentStabilization}
			<div
				class="callout-strip econ rental-note"
				use:cite={{
					sources: rs ? ['dof_assessment', 'rent_stab'] : ['dof_assessment'],
					field: 'Single-lot rental ownership & unit privacy',
					detail: 'NYC DOF assesses rental apartment buildings on one tax lot, and NY State DHCR confidentiality rules prohibit publishing unit-level rent-stabilization rosters or rents.'
				}}
			>
				<div class="co-text">
					<span class="co-tag">SINGLE-OWNER RENTAL</span>
					<span>
						All <strong>{profile.residentialUnitCount}</strong> apartments sit on one tax lot —
						{#if rs}
							NYC publishes the building-wide rent-stabilized count (<strong>{rs.latestUnits} of {profile.residentialUnitCount}</strong> in {rs.latestYear}{#if rs.earliestYear !== rs.latestYear && rs.netChange !== 0}, {rs.netChange > 0 ? 'up' : 'down'} from {rs.earliestUnits} in {rs.earliestYear}{/if}), but does not publish individual apartment rolls, rents, or which specific units are stabilized.
						{:else}
							unlike condos and co-ops, NYC does not publish individual apartment rolls, square footages, or rents for single-owner rental buildings.
						{/if}
					</span>
				</div>
			</div>
		{/if}

		<!-- Unit Views (Stacking Plan / All Units Table / Sales Tape) -->
		{#if profile.units.length > 0}
			<div class="res-controls">
				<div class="view-tabs" role="tablist" aria-label="Unit data views">
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'stack'}
						class="vt-btn"
						class:active={viewMode === 'stack'}
						onclick={() => (viewMode = 'stack')}
					>
						Stacking Plan
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={viewMode === 'table'}
						class="vt-btn"
						class:active={viewMode === 'table'}
						onclick={() => (viewMode = 'table')}
					>
						All Units <em>{profile.units.length}</em>
					</button>
					{#if profile.sales.length > 0}
						<button
							type="button"
							role="tab"
							aria-selected={viewMode === 'sales'}
							class="vt-btn"
							class:active={viewMode === 'sales'}
							onclick={() => (viewMode = 'sales')}
						>
							Sales Tape <em>{profile.sales.length}</em>
						</button>
					{/if}
				</div>

				{#if viewMode === 'stack'}
					<div class="lens-bar" role="group" aria-label="Stacking plan color lens">
						{#if profile.units.length > 30}
							<input
								type="search"
								class="stack-find-input"
								placeholder="Find unit or owner…"
								bind:value={stackQuery}
								aria-label="Filter units in stacking plan"
							/>
						{/if}
						<span class="lens-lbl">Shade by</span>
						{#if hasAnySales || profile.ownershipKind === 'condo'}
							<button type="button" class="lens-pill" class:active={lens === 'price'} onclick={() => (lens = 'price')}>
								Price
							</button>
						{/if}
						{#if hasAnySqft}
							<button type="button" class="lens-pill" class:active={lens === 'size'} onclick={() => (lens = 'size')}>
								SqFt
							</button>
						{/if}
						{#if hasAnyOwners}
							<button type="button" class="lens-pill" class:active={lens === 'ownership'} onclick={() => (lens = 'ownership')}>
								Ownership
							</button>
						{/if}
						{#if hasAnySales}
							<button type="button" class="lens-pill" class:active={lens === 'recent'} onclick={() => (lens = 'recent')}>
								Recent Sales
							</button>
						{/if}
					</div>
				{/if}
			</div>

			{#if viewMode === 'stack'}
				<div class="stack-wrap" class:tall={profile.stackingFloors.length > 12}>
					{#if profile.hasStructuredGrid && profile.stackingLines.length > 0}
						<!-- Line Column Headers -->
						<div class="stack-header-row">
							<span class="fl-gutter-hd">FL</span>
							<div
								class="line-cols-hd"
								style="grid-template-columns: repeat({profile.stackingLines.length}, minmax(76px, 1fr))"
							>
								{#each profile.stackingLines as ln}
									<span class="ln-hd">Line {ln}</span>
								{/each}
							</div>
						</div>

						<!-- Floor Rows (Top-Down) -->
						<div class="stack-floors">
							{#each visibleStackFloors as fl (fl.floorKey)}
								{@const floorSelectedUnit = selectedUnit && fl.units.some((u) => u.id === selectedUnit.id) ? selectedUnit : null}
								<div class="fl-row" class:com-row={fl.isCommercialRow}>
									<span class="fl-label">{fl.floorLabel}</span>
									{#if isFlexFloor(fl)}
										<div class="fl-flex-strip">
											{#each fl.units as u (u.id)}
												<button
													type="button"
													class="unit-cell {unitTone(u)}"
													class:selected={selectedUnitId === u.id}
													onclick={() => selectUnit(u.id)}
													title="Unit {u.unitNumber}{u.sqft ? ` · ${u.sqft.toLocaleString()} sf` : ''}{u.lastSalePrice ? ` · Last sold ${fullMoney(u.lastSalePrice)}` : ''}"
												>
													<span class="uc-top">
														<strong>{u.unitNumber}</strong>
														<span class="uc-val">{cellPrimaryStat(u)}</span>
													</span>
													{#if cellSubStat(u)}
														<span class="uc-sub">{cellSubStat(u)}</span>
													{/if}
												</button>
											{/each}
										</div>
									{:else}
										<div
											class="fl-grid-row"
											style="grid-template-columns: repeat({profile.stackingLines.length}, minmax(76px, 1fr))"
										>
											{#each profile.stackingLines as ln}
												{@const cellUnits = fl.units.filter((u) => u.lineKey === ln)}
												{#if cellUnits.length > 0}
													{@const u = cellUnits[0]}
													<button
														type="button"
														class="unit-cell {unitTone(u)}"
														class:selected={selectedUnitId === u.id}
														onclick={() => selectUnit(u.id)}
														title="Unit {u.unitNumber}{u.sqft ? ` · ${u.sqft.toLocaleString()} sf` : ''}{u.lastSalePrice ? ` · Last sold ${fullMoney(u.lastSalePrice)}` : ''}"
													>
														<span class="uc-top">
															<strong>{u.unitNumber}</strong>
															<span class="uc-val">{cellPrimaryStat(u)}</span>
														</span>
														{#if cellSubStat(u)}
															<span class="uc-sub">{cellSubStat(u)}</span>
														{/if}
													</button>
												{:else}
													<div class="unit-ghost" aria-hidden="true">·</div>
												{/if}
											{/each}
										</div>
									{/if}
								</div>
								{#if floorSelectedUnit}
									{@render unitInspector(floorSelectedUnit)}
								{/if}
							{/each}
						</div>
					{:else}
						<!-- Boutique / Proportional Stack (when DOF doesn't assign numbered floor-lines, e.g. 158 8th Ave) -->
						<div class="stack-floors">
							{#each visibleStackFloors as fl (fl.floorKey)}
								{@const floorSelectedUnit = selectedUnit && fl.units.some((u) => u.id === selectedUnit.id) ? selectedUnit : null}
								<div class="fl-row" class:com-row={fl.isCommercialRow}>
									<span class="fl-label">{fl.floorLabel}</span>
									<div class="fl-flex-strip">
										{#each fl.units as u (u.id)}
											<button
												type="button"
												class="unit-cell {unitTone(u)}"
												class:boutique={!isMegaStack}
												class:selected={selectedUnitId === u.id}
												style={!isMegaStack ? `flex-grow: ${Math.max(1, Math.round(u.commonInterestPct || (u.sqft ? u.sqft / 300 : 1)))}` : ''}
												onclick={() => selectUnit(u.id)}
											>
												<span class="uc-top">
													<strong>{u.unitNumber}</strong>
													<span class="uc-val">{cellPrimaryStat(u)}</span>
												</span>
												<span class="uc-sub">
													{#if isMegaStack}
														{cellSubStat(u)}
													{:else}
														{#if u.sqft}{u.sqft.toLocaleString()} sf{/if}
														{#if u.commonInterestPct} · {u.commonInterestPct}%{/if}
														{#if u.estMonthlyTax} · {fullMoney(u.estMonthlyTax)}/mo tax{/if}
													{/if}
												</span>
											</button>
										{/each}
									</div>
								</div>
								{#if floorSelectedUnit}
									{@render unitInspector(floorSelectedUnit)}
								{/if}
							{/each}
						</div>
					{/if}
				</div>
				{#if hiddenFloorCount > 0}
					<div class="stack-expand-bar">
						<button type="button" class="stack-expand-btn" onclick={() => (showAllFloors = true)}>
							Show all {profile.stackingFloors.length} floors ({profile.units.length.toLocaleString()} units) ▾
						</button>
						<button type="button" class="stack-expand-alt" onclick={() => (viewMode = 'table')}>
							Or browse searchable table →
						</button>
					</div>
				{:else if isMegaStack && showAllFloors && !stackQuery.trim()}
					<div class="stack-expand-bar">
						<button type="button" class="stack-expand-btn" onclick={() => (showAllFloors = false)}>
							Collapse to top 7 floors ▴
						</button>
					</div>
				{/if}

				<!-- Legend & Reconstructed Note -->
				<div class="stack-foot">
					<div class="stack-legend">
						{#if lens === 'ownership'}
							<span class="lg-item"><i class="lg-dot sponsor"></i>Bulk holder</span>
							<span class="lg-item"><i class="lg-dot entity"></i>LLC / Entity</span>
							<span class="lg-item"><i class="lg-dot indiv"></i>Individual</span>
						{:else if lens === 'recent'}
							<span class="lg-item"><i class="lg-dot hot"></i>Sold past 24m</span>
							<span class="lg-item"><i class="lg-dot warm"></i>Older sale</span>
							<span class="lg-item"><i class="lg-dot muted"></i>No sale on file</span>
						{:else}
							<span class="lg-item"><i class="lg-dot t1"></i>Lower</span>
							<span class="lg-item"><i class="lg-dot t3"></i>Mid</span>
							<span class="lg-item"><i class="lg-dot t4"></i>Top tier</span>
							{#if profile.commercialUnitCount > 0}
								<span class="lg-item"><i class="lg-dot com"></i>Retail / Comm.</span>
							{/if}
						{/if}
					</div>
					<span class="stack-hint">
						{#if profile.isReconstructedFromSales}
							Co-op units mapped from DOF sales, ACRIS 2003+ transfers, UCC-1 share loans &amp; DOB permits ({profile.units.length} of {profile.residentialUnitCount} units) · Click any unit
						{:else}
							Click any unit for deed history, owner &amp; estimated monthly tax
						{/if}
					</span>
				</div>
			{:else if viewMode === 'table'}
				{#if selectedUnit}
					{@render unitInspector(selectedUnit)}
				{/if}
				<div class="table-toolbar">
					<input
						type="search"
						class="tbl-search"
						placeholder="Filter by unit, owner, or type…"
						bind:value={tableQuery}
					/>
					<span class="tbl-count">{filteredSortedUnits.length} units</span>
				</div>
				<div class="tbl-scroll">
					<table class="unit-tbl">
						<thead>
							<tr>
								<th><button type="button" onclick={() => toggleSort('unit')}>Unit</button></th>
								<th>Type</th>
								<th class="num"><button type="button" onclick={() => toggleSort('sqft')}>SqFt</button></th>
								{#if profile.ownershipKind === 'condo'}
									<th class="num"><button type="button" onclick={() => toggleSort('share')}>Share</button></th>
								{/if}
								<th class="num"><button type="button" onclick={() => toggleSort('sale')}>Last Sale</button></th>
								<th class="num"><button type="button" onclick={() => toggleSort('psf')}>$/SqFt</button></th>
								{#if profile.ownershipKind === 'condo'}
									<th class="num"><button type="button" onclick={() => toggleSort('tax')}>Est. Tax/Mo</button></th>
								{/if}
								{#if profile.ownershipKind === 'condo' || hasAnyOwners}
									<th>{profile.ownershipKind === 'coop' ? 'Shareholder (ACRIS)' : 'Owner'}</th>
								{/if}
							</tr>
						</thead>
						<tbody>
							{#each filteredSortedUnits as u (u.id)}
								<tr
									class:selected={selectedUnitId === u.id}
									onclick={() => selectUnit(u.id)}
								>
									<td class="mono strong">{u.unitNumber}</td>
									<td class="cap">{u.category}</td>
									<td class="num mono">{u.sqft ? u.sqft.toLocaleString() : '—'}</td>
									{#if profile.ownershipKind === 'condo'}
										<td class="num mono">{u.commonInterestPct ? `${u.commonInterestPct}%` : '—'}</td>
									{/if}
									<td class="num mono">
										{#if u.lastSalePrice}
											<strong>{compactMoney(u.lastSalePrice)}</strong>
											<small class="dt-sub">{u.lastSaleDate?.slice(0, 4)}</small>
										{:else}
											—
										{/if}
									</td>
									<td class="num mono">{u.lastSalePsf ? `$${u.lastSalePsf.toLocaleString()}` : '—'}</td>
									{#if profile.ownershipKind === 'condo'}
										<td class="num mono">{u.estMonthlyTax ? fullMoney(u.estMonthlyTax) : '—'}</td>
									{/if}
									{#if profile.ownershipKind === 'condo' || hasAnyOwners}
										<td class="owner-cell" title={u.owner || ''}>
											{#if u.owner}
												<span class:entity-tag={u.isEntityOwner}>{u.owner}</span>
											{:else}
												—
											{/if}
										</td>
									{/if}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else if viewMode === 'sales'}
				{#if selectedUnit}
					{@render unitInspector(selectedUnit)}
				{/if}
				{@const visibleSales = showAllSales ? profile.sales : profile.sales.slice(0, 12)}
				<ul class="sales-tape">
					{#each visibleSales as s}
						{@const matchedId = findUnitIdByNumber(s.unit)}
						{#if matchedId}
							<li class="st-item">
								<button
									type="button"
									class="st-row clickable"
									class:selected={selectedUnitId === matchedId}
									onclick={() => selectUnit(matchedId)}
								>
									<span class="st-date">{formatShortDate(s.date)}</span>
									<span class="st-unit">{s.unit ? `Unit ${s.unit}` : 'Building'}</span>
									<strong class="st-price">{fullMoney(s.price)}</strong>
									<span class="st-meta">
										{#if s.pricePerSqft}${s.pricePerSqft.toLocaleString()}/sf{/if}
										{#if s.sqft}{s.pricePerSqft ? ' · ' : ''}{s.sqft.toLocaleString()} sf{/if}
									</span>
								</button>
							</li>
						{:else}
							<li class="st-row">
								<span class="st-date">{formatShortDate(s.date)}</span>
								<span class="st-unit">{s.unit ? `Unit ${s.unit}` : 'Building'}</span>
								<strong class="st-price">{fullMoney(s.price)}</strong>
								<span class="st-meta">
									{#if s.pricePerSqft}${s.pricePerSqft.toLocaleString()}/sf{/if}
									{#if s.sqft}{s.pricePerSqft ? ' · ' : ''}{s.sqft.toLocaleString()} sf{/if}
								</span>
							</li>
						{/if}
					{/each}
				</ul>
				{#if profile.sales.length > 12}
					<button type="button" class="more-sales-btn" onclick={() => (showAllSales = !showAllSales)}>
						{showAllSales ? 'Show fewer sales' : `Show all ${profile.sales.length} recorded sales`}
					</button>
				{/if}
			{/if}

			{#snippet unitInspector(u: ResidentialUnit)}
				{@const pctChg = unitResaleChangePct(u)}
				<div
					class="unit-inspector"
					bind:this={unitInspectorEl}
					role="region"
					aria-label="Unit {u.unitNumber} details"
				>
					<div class="ui-head">
						<div class="ui-title-wrap">
							<span class="ui-kicker">UNIT INSPECTOR</span>
							<h3 class="ui-title">
								Unit {u.unitNumber}
								<span class="ui-cat">{u.category}</span>
								{#if u.unitBbl}
									<span class="ui-bbl">BBL {u.unitBbl}</span>
								{/if}
							</h3>
						</div>
						<div class="ui-actions">
							{#if u.unitBbl}
								<a
									href={acrisUnitUrl(u.unitBbl)}
									target="_blank"
									rel="noopener noreferrer"
									class="ui-acris-link"
								>
									Unit ACRIS Deeds ↗
								</a>
							{:else if profile?.bbl}
								<a
									href={acrisUnitUrl(profile.bbl)}
									target="_blank"
									rel="noopener noreferrer"
									class="ui-acris-link"
									title="Co-op apartments share the building BBL on NYC ACRIS (UCC-1 share loans & transfers)"
								>
									Building ACRIS Filings ↗
								</a>
							{/if}
							<button
								type="button"
								class="ui-close"
								onclick={() => (selectedUnitId = null)}
								aria-label="Close unit inspector"
							>
								×
							</button>
						</div>
					</div>

					<div class="ui-facts">
						{#if u.sqft}
							<div class="uif"><span>Interior / Gross Area</span><strong>{u.sqft.toLocaleString()} sq ft</strong></div>
						{/if}
						{#if u.commonInterestPct}
							<div class="uif"><span>Common Interest</span><strong>{u.commonInterestPct}%</strong></div>
						{/if}
						{#if u.estMonthlyTax}
							<div class="uif">
								<span>Est. Property Tax</span>
								<strong>{fullMoney(u.estMonthlyTax)}/mo <small>({fullMoney(u.estAnnualTax)}/yr)</small></strong>
							</div>
						{/if}
						{#if u.marketValue}
							<div class="uif"><span>2027 DOF Market Value</span><strong>{fullMoney(u.marketValue)}</strong></div>
						{/if}
						{#if u.owner}
							<div class="uif wide">
								<span>{profile?.ownershipKind === 'coop' ? 'Recorded Shareholder (ACRIS)' : 'Recorded Owner (DOF Roll)'}</span>
								<strong>
									{u.owner}
									{#if isTopHolder(u)}
										<em class="owner-pill bulk">{profile?.ownershipKind === 'coop' ? 'Sponsor / Bulk' : 'Bulk holder'}</em>
									{:else if u.isEntityOwner}
										<em class="owner-pill entity">Entity / LLC</em>
									{/if}
								</strong>
							</div>
						{/if}
						{#if u.lender}
							<div class="uif wide">
								<span>Co-op Share Loan Lender (UCC-1)</span>
								<strong>
									{u.lender}{#if u.lenderDate} <small>· Filed {formatShortDate(u.lenderDate)}</small>{/if}
								</strong>
							</div>
						{/if}
						{#if u.lastReno}
							<div class="uif wide">
								<span>DOB Apartment Renovation</span>
								<strong>
									{u.lastReno.year} · {u.lastReno.scope}{#if u.lastReno.cost} · Est. {compactMoney(u.lastReno.cost)}{/if}
								</strong>
							</div>
						{/if}
					</div>

					{#if u.sales.length > 0}
						<div class="ui-sales">
							<div class="uis-head">
								<span>Recorded Sales History ({u.sales.length})</span>
								{#if pctChg !== null}
									<span class="resale-delta" class:pos={pctChg > 0} class:neg={pctChg < 0}>
										{pctChg > 0 ? `+${pctChg}%` : `${pctChg}%`} vs prior sale
									</span>
								{/if}
							</div>
							<ul class="uis-list">
								{#each u.sales as s}
									<li>
										<span class="mono">{formatShortDate(s.date)}</span>
										<strong>{fullMoney(s.price)}</strong>
										<span class="uis-sub">
											{#if s.pricePerSqft}${s.pricePerSqft.toLocaleString()}/sf{/if}
											{#if s.sqft}{s.pricePerSqft ? ' · ' : ''}{s.sqft.toLocaleString()} sf{/if}
										</span>
									</li>
								{/each}
							</ul>
						</div>
					{:else}
						<p class="ui-nosales">No arms-length DOF closing recorded since 2016 for this unit.</p>
					{/if}
				</div>
			{/snippet}
		{:else if profile.sales.length > 0}
			<!-- Whole-building sales tape for Townhouses / Multi-family rentals -->
			<div class="bldg-sales-block">
				<p class="bsb-kicker">RECORDED PROPERTY SALES ({profile.sales.length})</p>
				<ul class="sales-tape">
					{#each profile.sales.slice(0, 6) as s}
						<li class="st-row">
							<span class="st-date">{formatShortDate(s.date)}</span>
							<span class="st-unit">{s.unit ? `Unit ${s.unit}` : 'Whole Property'}</span>
							<strong class="st-price">{fullMoney(s.price)}</strong>
							<span class="st-meta">
								{#if s.pricePerSqft}${s.pricePerSqft.toLocaleString()}/sf{/if}
								{#if s.sqft}{s.pricePerSqft ? ' · ' : ''}{s.sqft.toLocaleString()} sf{/if}
							</span>
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		<!-- Same-Block Comparable Buildings (residential buildings only) -->
		{#if profile.blockComps && profile.blockComps.length > 0 && profile.ownershipKind !== 'other' && profile.ownershipKind !== 'civic'}
			<div class="comps-section">
				<p class="bsb-kicker">SAME-BLOCK RECORDED SALES COMPS</p>
				<div class="comps-grid">
					{#each profile.blockComps as comp}
						{#if comp.href}
							<a href={comp.href} class="comp-card clickable">
								<div class="cc-top">
									<strong class="cc-addr">{comp.address}</strong>
									<span class="cc-kind">{comp.kind}</span>
								</div>
								<div class="cc-metrics">
									<strong class="cc-price">{compactMoney(comp.medianPrice)}</strong>
									{#if comp.medianPsf}
										<span class="cc-psf">${comp.medianPsf.toLocaleString()}/sf</span>
									{/if}
									<span class="cc-cnt">{comp.salesCount} {comp.salesCount === 1 ? 'sale' : 'sales'} · {comp.latestDate.slice(0, 4)}</span>
								</div>
							</a>
						{:else}
							<div class="comp-card">
								<div class="cc-top">
									<strong class="cc-addr">{comp.address}</strong>
									<span class="cc-kind">{comp.kind}</span>
								</div>
								<div class="cc-metrics">
									<strong class="cc-price">{compactMoney(comp.medianPrice)}</strong>
									{#if comp.medianPsf}
										<span class="cc-psf">${comp.medianPsf.toLocaleString()}/sf</span>
									{/if}
									<span class="cc-cnt">{comp.salesCount} {comp.salesCount === 1 ? 'sale' : 'sales'} · {comp.latestDate.slice(0, 4)}</span>
								</div>
							</div>
						{/if}
					{/each}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.res-card {
		padding: 18px 20px;
		border-radius: var(--radius-lg);
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.res-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.res-kicker {
		margin: 0 0 4px;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		letter-spacing: 0.08em;
		color: var(--muted);
		text-transform: uppercase;
	}

	.res-title-row {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.res-title {
		margin: 0;
		font-family: var(--font-display);
		font-size: 1.08rem;
		font-weight: 650;
		letter-spacing: -0.015em;
		color: var(--ink);
	}

	.res-badge {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		padding: 3px 8px;
		border-radius: 999px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.res-badge.subtle {
		color: var(--muted);
	}

	.res-badge.good {
		background: var(--green-bg);
		border-color: rgba(22, 121, 75, 0.25);
		color: var(--green);
	}

	.res-badge.mild {
		background: var(--amber-bg);
		border-color: rgba(154, 103, 0, 0.28);
		color: var(--amber);
	}

	.res-badge.warn {
		background: var(--red-bg);
		border-color: rgba(217, 56, 30, 0.28);
		color: var(--red);
	}

	.kpi-strip {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 8px;
	}

	/* Keep 5-card strips on one balanced row rather than 4+1 */
	.kpi-strip:has(> .kpi-cell:nth-child(5):last-child) {
		grid-template-columns: repeat(5, minmax(0, 1fr));
	}

	/* Standard 6-card condo/co-op summaries: clean 3×2 grid instead of a 5+1 orphan */
	.kpi-strip:has(> .kpi-cell:nth-child(6):last-child) {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}

	/* 7- and 8-card strips: balanced 4+3 / 4×2 grids */
	.kpi-strip:has(> .kpi-cell:nth-child(7):last-child),
	.kpi-strip:has(> .kpi-cell:nth-child(8):last-child) {
		grid-template-columns: repeat(4, minmax(0, 1fr));
	}

	@media (max-width: 680px) {
		.kpi-strip,
		.kpi-strip:has(> .kpi-cell:nth-child(5):last-child),
		.kpi-strip:has(> .kpi-cell:nth-child(6):last-child),
		.kpi-strip:has(> .kpi-cell:nth-child(7):last-child),
		.kpi-strip:has(> .kpi-cell:nth-child(8):last-child) {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.kpi-cell {
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.kpi-label {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
	}

	.kpi-val {
		font-family: var(--font-mono);
		font-size: 0.98rem;
		font-weight: 650;
		color: var(--ink);
	}

	.kpi-val.kpi-text {
		font-family: var(--font-sans);
		font-size: 0.86rem;
		line-height: 1.25;
	}

	.kpi-link {
		text-decoration: none;
		color: var(--ink);
		display: inline-flex;
		align-items: baseline;
		gap: 3px;
	}

	.kpi-link:hover {
		text-decoration: underline;
		color: var(--accent, #2563eb);
	}

	.badge-link {
		text-decoration: none;
	}

	.badge-link:hover {
		text-decoration: underline;
		border-color: var(--ink);
		color: var(--ink);
	}

	.stack-find-input {
		height: 26px;
		width: 148px;
		padding: 0 8px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink);
		font-size: 0.76rem;
	}

	.stack-expand-bar {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 12px;
		flex-wrap: wrap;
		margin-top: 10px;
		padding-top: 8px;
		border-top: 1px dashed var(--rule);
	}

	.stack-expand-btn {
		padding: 6px 14px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 0.75rem;
		font-weight: 600;
		cursor: pointer;
	}

	.stack-expand-btn:hover {
		border-color: var(--ink);
	}

	.stack-expand-alt {
		background: none;
		border: none;
		font-family: var(--font-mono);
		font-size: 0.73rem;
		color: var(--muted);
		cursor: pointer;
	}

	.stack-expand-alt:hover {
		color: var(--ink);
		text-decoration: underline;
	}

	.kpi-arrow {
		font-size: 0.78em;
		opacity: 0.7;
	}

	.kpi-sub {
		font-size: 0.72rem;
		color: var(--muted);
	}

	.callout-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 9px 12px;
		border-radius: 8px;
		font-size: 0.8rem;
		line-height: 1.4;
	}

	.callout-strip.sponsor {
		background: var(--amber-bg);
		border: 1px solid rgba(154, 103, 0, 0.28);
		color: var(--ink);
	}

	.callout-strip.econ {
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
		justify-content: flex-start;
	}

	.co-text {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.co-tag {
		font-family: var(--font-mono);
		font-size: 0.64rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		padding: 2px 6px;
		border-radius: 4px;
		background: rgba(17, 17, 17, 0.07);
		color: var(--ink);
	}

	.callout-strip.sponsor .co-tag {
		background: rgba(154, 103, 0, 0.16);
		color: var(--amber);
	}

	.callout-strip.rental-note .co-text {
		align-items: flex-start;
		flex-wrap: nowrap;
	}

	.callout-strip.rental-note .co-tag {
		flex-shrink: 0;
		margin-top: 2px;
	}

	@media (max-width: 640px) {
		.callout-strip.rental-note .co-text {
			flex-wrap: wrap;
		}
	}

	.co-action {
		border: none;
		background: transparent;
		font-family: var(--font-mono);
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--amber);
		cursor: pointer;
		padding: 2px 4px;
	}

	.co-action:hover {
		text-decoration: underline;
	}

	.econ-metrics strong {
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 0.78rem;
	}

	.res-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--rule);
		padding-bottom: 10px;
	}

	.view-tabs {
		display: inline-flex;
		gap: 4px;
		background: var(--quiet);
		padding: 3px;
		border-radius: 8px;
		border: 1px solid var(--rule);
	}

	.vt-btn {
		border: none;
		background: transparent;
		padding: 5px 11px;
		border-radius: 6px;
		font-size: 0.78rem;
		font-weight: 550;
		color: var(--ink-soft);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.vt-btn em {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		opacity: 0.7;
	}

	.vt-btn.active {
		background: var(--panel);
		color: var(--ink);
		box-shadow: var(--shadow-sm);
	}

	.lens-bar {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-wrap: wrap;
	}

	.lens-lbl {
		font-family: var(--font-mono);
		font-size: 0.66rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
		margin-right: 2px;
	}

	.lens-pill {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink-soft);
		cursor: pointer;
		transition: all 0.14s;
	}

	.lens-pill.active {
		background: var(--ink);
		border-color: var(--ink);
		color: var(--panel);
	}

	/* Architectural Stacking Plan */
	.stack-wrap {
		overflow-x: auto;
		padding-bottom: 4px;
	}

	.stack-wrap.tall {
		max-height: 460px;
		overflow-y: auto;
		padding-right: 4px;
	}

	.stack-header-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding-bottom: 6px;
		position: sticky;
		top: 0;
		background: var(--panel);
		z-index: 2;
	}

	.fl-gutter-hd {
		width: 48px;
		flex-shrink: 0;
		font-family: var(--font-mono);
		font-size: 0.64rem;
		letter-spacing: 0.06em;
		color: var(--muted);
		text-align: right;
		padding-right: 4px;
	}

	.line-cols-hd {
		flex: 1;
		display: grid;
		gap: 6px;
	}

	.ln-hd {
		font-family: var(--font-mono);
		font-size: 0.66rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
		text-align: center;
	}

	.stack-floors {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.fl-row {
		display: flex;
		align-items: stretch;
		gap: 8px;
	}

	.fl-row.com-row {
		margin-top: 4px;
		padding-top: 6px;
		border-top: 1px dashed var(--line);
	}

	.fl-label {
		width: 48px;
		flex-shrink: 0;
		font-family: var(--font-mono);
		font-size: 0.7rem;
		font-weight: 600;
		color: var(--muted);
		display: flex;
		align-items: center;
		justify-content: flex-end;
		padding-right: 4px;
	}

	.fl-grid-row {
		flex: 1;
		display: grid;
		gap: 6px;
	}

	.fl-flex-strip {
		flex: 1;
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}

	.fl-flex-strip .unit-cell {
		flex: 1 1 110px;
	}

	.unit-cell {
		border: 1px solid var(--rule);
		border-radius: 7px;
		padding: 7px 9px;
		text-align: left;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--quiet);
		color: var(--ink);
		transition: transform 0.12s, border-color 0.12s, box-shadow 0.12s;
	}

	.unit-cell:hover {
		transform: translateY(-1px);
		border-color: var(--ink);
		box-shadow: var(--shadow-sm);
	}

	.unit-cell.selected {
		border-color: var(--ink);
		box-shadow: 0 0 0 2px rgba(17, 17, 17, 0.16);
	}

	.uc-top {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 6px;
	}

	.uc-top strong {
		font-family: var(--font-mono);
		font-size: 0.78rem;
		font-weight: 700;
	}

	.uc-val {
		font-family: var(--font-mono);
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.uc-sub {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Unit Semantic Shading */
	.unit-cell.tone-tier-1 {
		background: rgba(22, 121, 75, 0.06);
		border-color: rgba(22, 121, 75, 0.22);
	}
	.unit-cell.tone-tier-2 {
		background: rgba(22, 121, 75, 0.13);
		border-color: rgba(22, 121, 75, 0.34);
	}
	.unit-cell.tone-tier-3 {
		background: rgba(14, 165, 233, 0.14);
		border-color: rgba(14, 165, 233, 0.36);
	}
	.unit-cell.tone-tier-4 {
		background: rgba(79, 70, 229, 0.14);
		border-color: rgba(79, 70, 229, 0.38);
	}
	.unit-cell.tone-val-only {
		background: var(--quiet);
		border-color: var(--rule);
	}
	.unit-cell.tone-muted {
		background: transparent;
		border-style: dashed;
		border-color: var(--line);
		opacity: 0.8;
	}
	.unit-cell.tone-com {
		background: rgba(100, 116, 139, 0.11);
		border-color: rgba(100, 116, 139, 0.32);
	}
	.unit-cell.tone-aux {
		background: rgba(148, 163, 184, 0.08);
		border-color: rgba(148, 163, 184, 0.25);
	}
	.unit-cell.tone-sponsor {
		background: rgba(245, 158, 11, 0.18);
		border-color: rgba(217, 119, 6, 0.48);
	}
	.unit-cell.tone-entity {
		background: rgba(59, 130, 246, 0.13);
		border-color: rgba(59, 130, 246, 0.36);
	}
	.unit-cell.tone-indiv {
		background: rgba(22, 121, 75, 0.09);
		border-color: rgba(22, 121, 75, 0.28);
	}
	.unit-cell.tone-hot {
		background: rgba(22, 121, 75, 0.18);
		border-color: rgba(22, 121, 75, 0.45);
	}
	.unit-cell.tone-warm {
		background: rgba(148, 163, 184, 0.12);
		border-color: var(--rule);
	}

	.unit-ghost {
		border: 1px dashed var(--rule);
		border-radius: 7px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--muted-light);
		opacity: 0.55;
		font-size: 0.8rem;
		min-height: 44px;
	}

	.stack-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		font-size: 0.72rem;
		color: var(--muted);
		padding-top: 2px;
	}

	.stack-legend {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}

	.lg-item {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-family: var(--font-mono);
		font-size: 0.67rem;
	}

	.lg-dot {
		width: 9px;
		height: 9px;
		border-radius: 3px;
		display: inline-block;
		border: 1px solid rgba(17, 17, 17, 0.18);
	}
	.lg-dot.t1 { background: rgba(22, 121, 75, 0.16); }
	.lg-dot.t3 { background: rgba(14, 165, 233, 0.24); }
	.lg-dot.t4 { background: rgba(79, 70, 229, 0.26); }
	.lg-dot.com { background: rgba(100, 116, 139, 0.22); }
	.lg-dot.sponsor { background: rgba(245, 158, 11, 0.35); }
	.lg-dot.entity { background: rgba(59, 130, 246, 0.26); }
	.lg-dot.indiv { background: rgba(22, 121, 75, 0.2); }
	.lg-dot.hot { background: rgba(22, 121, 75, 0.3); }
	.lg-dot.warm { background: rgba(148, 163, 184, 0.24); }
	.lg-dot.muted { background: transparent; border-style: dashed; }

	/* Unit Inspector Drawer */
	.unit-inspector {
		border: 1px solid var(--line);
		border-radius: 10px;
		padding: 14px 16px;
		background: var(--quiet);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.ui-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
	}

	.ui-kicker {
		display: block;
		font-family: var(--font-mono);
		font-size: 0.62rem;
		letter-spacing: 0.08em;
		color: var(--muted);
	}

	.ui-title {
		margin: 2px 0 0;
		font-family: var(--font-display);
		font-size: 1rem;
		font-weight: 650;
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.ui-cat {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		text-transform: capitalize;
		padding: 2px 7px;
		border-radius: 999px;
		background: var(--panel);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
		font-weight: 500;
	}

	.ui-bbl {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		color: var(--muted);
		font-weight: 400;
	}

	.ui-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.ui-acris-link {
		font-family: var(--font-mono);
		font-size: 0.72rem;
		color: var(--ink);
		text-decoration: none;
		padding: 4px 9px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--panel);
	}

	.ui-acris-link:hover {
		border-color: var(--ink);
	}

	.ui-close {
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink-soft);
		width: 26px;
		height: 26px;
		border-radius: 6px;
		font-size: 1rem;
		line-height: 1;
		cursor: pointer;
	}

	.ui-facts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 8px;
	}

	.uif {
		background: var(--panel);
		border: 1px solid var(--rule);
		border-radius: 7px;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.uif.wide {
		grid-column: span 2;
	}

	.uif span {
		font-family: var(--font-mono);
		font-size: 0.63rem;
		text-transform: uppercase;
		color: var(--muted);
	}

	.uif strong {
		font-size: 0.84rem;
		color: var(--ink);
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.uif small {
		font-weight: 400;
		color: var(--muted);
		font-size: 0.74rem;
	}

	.owner-pill {
		font-style: normal;
		font-family: var(--font-mono);
		font-size: 0.64rem;
		padding: 1px 6px;
		border-radius: 4px;
	}
	.owner-pill.bulk {
		background: var(--amber-bg);
		color: var(--amber);
	}
	.owner-pill.entity {
		background: rgba(59, 130, 246, 0.14);
		color: #1d4ed8;
	}

	.ui-sales {
		border-top: 1px solid var(--rule);
		padding-top: 10px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.uis-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		text-transform: uppercase;
		color: var(--muted);
	}

	.resale-delta {
		font-weight: 700;
		padding: 1px 6px;
		border-radius: 4px;
	}
	.resale-delta.pos {
		background: var(--green-bg);
		color: var(--green);
	}
	.resale-delta.neg {
		background: var(--red-bg);
		color: var(--red);
	}

	.uis-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.uis-list li {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 0.82rem;
		padding: 5px 8px;
		background: var(--panel);
		border: 1px solid var(--rule);
		border-radius: 6px;
	}

	.uis-sub {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 0.72rem;
		color: var(--muted);
	}

	.ui-nosales {
		margin: 0;
		font-size: 0.78rem;
		color: var(--muted);
	}

	/* Table View */
	.table-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.tbl-search {
		padding: 6px 10px;
		border-radius: 7px;
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink);
		font-size: 0.8rem;
		width: 240px;
		max-width: 100%;
	}

	.tbl-count {
		font-family: var(--font-mono);
		font-size: 0.72rem;
		color: var(--muted);
	}

	.tbl-scroll {
		overflow-x: auto;
		max-height: 380px;
		overflow-y: auto;
		border: 1px solid var(--rule);
		border-radius: 8px;
	}

	.unit-tbl {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.79rem;
	}

	.unit-tbl th {
		position: sticky;
		top: 0;
		background: var(--quiet);
		text-align: left;
		padding: 7px 10px;
		border-bottom: 1px solid var(--rule);
		font-family: var(--font-mono);
		font-size: 0.67rem;
		text-transform: uppercase;
		color: var(--muted);
	}

	.unit-tbl th button {
		border: none;
		background: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
		padding: 0;
	}

	.unit-tbl th.num,
	.unit-tbl td.num {
		text-align: right;
	}

	.unit-tbl td {
		padding: 7px 10px;
		border-bottom: 1px solid var(--rule);
		cursor: pointer;
	}

	.unit-tbl tbody tr:hover {
		background: var(--quiet);
	}

	.unit-tbl tbody tr.selected {
		background: rgba(17, 17, 17, 0.05);
	}

	.mono {
		font-family: var(--font-mono);
	}

	.strong {
		font-weight: 650;
	}

	.cap {
		text-transform: capitalize;
		color: var(--ink-soft);
	}

	.dt-sub {
		margin-left: 4px;
		color: var(--muted);
		font-size: 0.68rem;
	}

	.owner-cell {
		max-width: 200px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--ink-soft);
	}

	.entity-tag {
		color: #1d4ed8;
	}

	/* Sales Tape */
	.bldg-sales-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.bsb-kicker {
		margin: 0;
		font-family: var(--font-mono);
		font-size: 0.66rem;
		letter-spacing: 0.06em;
		color: var(--muted);
	}

	.sales-tape {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.st-item {
		list-style: none;
	}

	.st-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 7px 10px;
		border-radius: 7px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		font-size: 0.8rem;
		flex-wrap: wrap;
		width: 100%;
		text-align: left;
	}

	.st-row.clickable {
		cursor: pointer;
		font-family: inherit;
		color: inherit;
		transition: border-color 0.12s ease, background 0.12s ease;
	}

	.st-row.clickable:hover {
		border-color: var(--ink-soft);
		background: var(--panel);
	}

	.st-row.clickable.selected {
		border-color: var(--ink);
		background: var(--panel);
	}

	.stack-floors .unit-inspector {
		margin: 4px 0 8px 46px;
		scroll-margin-top: 24px;
		scroll-margin-bottom: 24px;
	}

	.st-date {
		font-family: var(--font-mono);
		font-size: 0.72rem;
		color: var(--muted);
		min-width: 68px;
	}

	.st-unit {
		font-family: var(--font-mono);
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--ink);
		min-width: 78px;
	}

	.st-price {
		font-family: var(--font-mono);
		font-size: 0.84rem;
		color: var(--ink);
	}

	.st-meta {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 0.72rem;
		color: var(--muted);
	}

	.more-sales-btn {
		align-self: flex-start;
		border: 1px solid var(--rule);
		background: var(--panel);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 0.72rem;
		padding: 5px 10px;
		border-radius: 6px;
		cursor: pointer;
	}

	/* Inline Rent Stabilization Micro-Sparkline (only shown when count changed 2018–2024) */
	.kpi-val-row {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 8px;
	}

	.rs-spark {
		display: inline-flex;
		align-items: flex-end;
		gap: 2px;
		height: 16px;
		padding-bottom: 1px;
		flex-shrink: 0;
	}

	.rs-spark-bar {
		display: block;
		width: 4px;
		border-radius: 1px 1px 0 0;
		background: var(--ink-soft);
		opacity: 0.72;
	}

	.rs-spark-bar.empty {
		opacity: 0.22;
	}

	/* Same-Block Comps Strip */
	.comps-section {
		border-top: 1px solid var(--rule);
		padding-top: 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.comps-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
		gap: 8px;
	}

	/* Keep 4-comp blocks as a balanced 2×2 grid instead of a 3+1 orphan */
	.comps-grid:has(> .comp-card:nth-child(4):last-child) {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}

	@media (max-width: 640px) {
		.comps-grid,
		.comps-grid:has(> .comp-card:nth-child(4):last-child) {
			grid-template-columns: 1fr;
		}
	}

	.comp-card {
		padding: 9px 11px;
		border-radius: 8px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		text-decoration: none;
		color: inherit;
		display: flex;
		flex-direction: column;
		gap: 4px;
		transition: border-color 0.14s, background 0.14s;
	}

	.comp-card.clickable:hover {
		border-color: var(--ink);
		background: var(--panel);
	}

	.cc-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.cc-addr {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cc-kind {
		font-family: var(--font-mono);
		font-size: 0.63rem;
		text-transform: capitalize;
		color: var(--muted);
		flex-shrink: 0;
	}

	.cc-metrics {
		display: flex;
		align-items: baseline;
		gap: 7px;
		flex-wrap: wrap;
		font-family: var(--font-mono);
	}

	.cc-price {
		font-size: 0.84rem;
		color: var(--ink);
	}

	.cc-psf {
		font-size: 0.72rem;
		color: var(--ink-soft);
	}

	.cc-cnt {
		margin-left: auto;
		font-size: 0.68rem;
		color: var(--muted);
	}

	/* Skeleton */
	.res-skel-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 8px;
	}
	.skel-pill {
		height: 56px;
		border-radius: 8px;
		background: linear-gradient(90deg, var(--quiet) 25%, #fafaf8 50%, var(--quiet) 75%);
		background-size: 200% 100%;
		animation: res-shimmer 1.4s infinite linear;
	}
	@keyframes res-shimmer {
		0% { background-position: 200% 0; }
		100% { background-position: -200% 0; }
	}

	@media (max-width: 640px) {
		.uif.wide {
			grid-column: span 1;
		}
		.res-skel-grid {
			grid-template-columns: repeat(2, 1fr);
		}
	}
</style>
