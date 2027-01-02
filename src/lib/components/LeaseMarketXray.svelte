<script lang="ts">
	import { cite } from '$lib/cite';
	import { numFmt } from '$lib/format';
	import { cachedListingPhotoSrc } from '$lib/listingPhotoUrl';
	import { buildingHref } from '$lib/urls';
	import type {
		LeaseXrayCandidate,
		LeaseXrayData,
		ListingPricePoint,
		NearbyListingComp,
		PastListingRecord
	} from '$lib/types';

	interface PortfolioLeaseClue {
		bbl: string;
		address: string;
		broker: string | null;
		askingRent: string | null;
		monthlyRentUsd: number | null;
		annualPerSqftUsd: number | null;
	}

	interface Props {
		data: LeaseXrayData | null;
		loading: boolean;
		enriching?: boolean;
		error: string | null;
		address: string;
		borough?: string | null;
		vacantUnitCount?: number;
		totalStorefrontUnits?: number;
		activeTenantNames?: string[];
		vacantAddressLabel?: string | null;
		isReopenedPostDof?: boolean;
		retailAreaSqft?: number | null;
		consecutiveVacantYears?: number;
		priorFoodTenant?: string | null;
		nearbyComps?: NearbyListingComp[];
		corridorMedianPsf?: number | null;
		corridorListingCount?: number;
		priceHistory?: ListingPricePoint[];
		priceDropPct?: number | null;
		pastListings?: PastListingRecord[];
		portfolioListings?: PortfolioLeaseClue[];
		preVacancyHints?: string[];
		streetViewForLeaseSign?: boolean;
		streetViewSignText?: string | null;
		streetViewSignDate?: string | null;
		recordedLeaseHint?: string | null;
		managingAgentName?: string | null;
		managingAgentHref?: string | null;
		managingAgentLabel?: string;
		ownerName?: string | null;
		offMarketHints?: string[];
		hidePhotoStrip?: boolean;
		onRun: () => void;
		onEnrich?: () => void;
	}

	let {
		data,
		loading,
		enriching = false,
		error,
		address,
		borough = null,
		vacantUnitCount = 0,
		totalStorefrontUnits = 0,
		activeTenantNames = [],
		vacantAddressLabel = null,
		isReopenedPostDof = false,
		retailAreaSqft = null,
		consecutiveVacantYears = 0,
		priorFoodTenant = null,
		nearbyComps = [],
		corridorMedianPsf = null,
		corridorListingCount = 0,
		priceHistory = [],
		priceDropPct = null,
		pastListings = [],
		portfolioListings = [],
		preVacancyHints = [],
		streetViewForLeaseSign = false,
		streetViewSignText = null,
		streetViewSignDate = null,
		recordedLeaseHint = null,
		managingAgentName = null,
		managingAgentHref = null,
		managingAgentLabel = 'Manager',
		ownerName = null,
		offMarketHints = [],
		hidePhotoStrip = false,
		onRun,
		onEnrich
	}: Props = $props();

	let collapsed = $state(false);
	let brokenPhotoUrls = $state<Record<string, boolean>>({});
	let lightboxIdx = $state<number | null>(null);

	$effect(() => {
		const _bbl = data?.bbl;
		if (loading || _bbl) {
			collapsed = false;
			brokenPhotoUrls = {};
			lightboxIdx = null;
		}
	});

	function fmtDollars(n: number | null | undefined): string {
		if (n == null || !Number.isFinite(n)) return '';
		return `$${numFmt(Math.round(n))}`;
	}

	function cleanTelHref(phone: string): string {
		const digits = phone.replace(/\D/g, '');
		return `tel:${digits.length === 10 ? `+1${digits}` : digits}`;
	}

	function formatListingDateShort(raw: string | null | undefined): string | null {
		if (!raw) return null;
		const clean = raw.trim();
		const ms = Date.parse(clean);
		if (!Number.isFinite(ms)) return clean;
		return new Date(ms).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
	}

	function formatLeaseTermShort(raw: string | null | undefined): string | null {
		if (!raw) return null;
		const clean = raw.trim();
		if (!clean) return null;
		// Bare expiration month+year like "Jan 2034" -> "Thru Jan 2034"
		if (/^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+20\d{2}$/i.test(clean)) {
			return `Thru ${clean}`;
		}
		if (clean.length > 26) {
			const m = clean.match(/^(\d+\+\d+\s*(?:yr|year)?s?|\d+[-–]\d+\s*(?:yr|year)s?|\d+\s*(?:yr|year)s?)/i);
			if (m) return m[1];
			return clean.slice(0, 24).replace(/\s+\S*$/, '') + '…';
		}
		return clean;
	}

	function shortenBasementNote(raw: string | null | undefined): string | null {
		if (!raw) return null;
		const clean = raw.trim();
		if (!clean) return null;
		if (clean.length <= 20) return clean;
		if (/\blarge\b/i.test(clean)) return 'Large';
		if (/\bfull\b/i.test(clean)) return 'Full';
		if (/\bselling\b/i.test(clean)) return 'Selling basement';
		if (/\bstorage|cooler|prep\b/i.test(clean)) return 'Storage & prep';
		return 'Included';
	}

	function shortenUseNote(raw: string | null | undefined): string | null {
		if (!raw) return null;
		const clean = raw.trim();
		if (!clean) return null;
		if (clean.length <= 22) return clean;
		if (/\bdry\s+use\b/i.test(clean)) return 'Dry use only';
		if (/\bno\s+cooking|unvented\b/i.test(clean)) return 'Unvented';
		if (/\bvented|gas\s+kitchen|black\s+iron\b/i.test(clean)) return 'Vented kitchen';
		return null;
	}

	const PORTAL_LABELS: Array<[RegExp, string]> = [
		[/(?:^|\.)loopnet\.com$/i, 'LoopNet'],
		[/(?:^|\.)showcase\.com$/i, 'Showcase'],
		[/(?:^|\.)crexi\.com$/i, 'Crexi'],
		[/(?:^|\.)cityfeet\.com$/i, 'CityFeet'],
		[/(?:^|\.)commercialsearch\.com$/i, 'CommercialSearch'],
		[/(?:^|\.)commercialcafe\.com$/i, 'CommercialCafe'],
		[/(?:^|\.)streeteasy\.com$/i, 'StreetEasy'],
		[/(?:^|\.)compass\.com$/i, 'Compass'],
		[/(?:^|\.)ripcony\.com$/i, 'RIPCO'],
		[/(?:^|\.)cbre\.com$/i, 'CBRE'],
		[/(?:^|\.)jll\.com$/i, 'JLL'],
		[/(?:^|\.)cushmanwakefield\.com$/i, 'Cushman & Wakefield']
	];

	function portalLabelFromUrl(url: string | null | undefined): string {
		if (!url) return 'Open listing';
		try {
			const parsed = new URL(url);
			if (/\.pdf(?:$|\?)/i.test(parsed.pathname)) return 'Flyer PDF';
			const host = parsed.hostname.replace(/^www\./, '');
			for (const [re, label] of PORTAL_LABELS) {
				if (re.test(host)) return label;
			}
			return host.split('.')[0] ? host : 'Open listing';
		} catch {
			return 'Open listing';
		}
	}

	const COSTAR_MIRROR_HOST_RE = /(?:^|\.)(?:loopnet|showcase|cityfeet)\.com$/i;

	const listingTypeLabel = $derived.by(() => {
		const t = data?.specs?.listingType;
		if (t === 'key_money') return 'Business & Lease Transfer';
		if (t === 'sublease') return 'Retail Sublease';
		if (t === 'assignment') return 'Lease Assignment';
		if (t === 'direct_lease') return 'Direct Retail Lease';
		return 'Active Retail Listing';
	});

	const visiblePhotos = $derived.by(() =>
		(data?.specs?.photos ?? []).filter((p) => p?.url && !brokenPhotoUrls[p.url])
	);

	const specChips = $derived.by(() => {
		const sp = data?.specs;
		if (!sp) {
			const stage1Sqft = data?.candidates?.[0]?.sqft ?? null;
			return stage1Sqft
				? [{ label: 'Ground', value: `${numFmt(Math.round(stage1Sqft))} SF` }]
				: ([] as Array<{ label: string; value: string; tone?: 'good' }>);
		}
		const out: Array<{ label: string; value: string; tone?: 'good' }> = [];
		if (sp.groundSqft) out.push({ label: 'Ground', value: `${numFmt(Math.round(sp.groundSqft))} SF` });
		if (sp.basementSqft) {
			out.push({ label: 'Basement', value: `+${numFmt(Math.round(sp.basementSqft))} SF` });
		} else {
			const shortB = shortenBasementNote(sp.basementNotes);
			if (shortB) out.push({ label: 'Basement', value: shortB });
		}
		if (sp.totalSqft && sp.groundSqft && sp.totalSqft > sp.groundSqft) {
			out.push({ label: 'Total', value: `${numFmt(Math.round(sp.totalSqft))} SF` });
		}
		if (sp.leaseType) out.push({ label: 'Lease', value: sp.leaseType });
		const shortTerm = formatLeaseTermShort(sp.leaseTerm);
		if (shortTerm) out.push({ label: 'Term', value: shortTerm });
		if (sp.frontageFt) out.push({ label: 'Frontage', value: `${sp.frontageFt} ft` });
		if (sp.ceilingHeightFt) out.push({ label: 'Ceiling', value: `${sp.ceilingHeightFt} ft` });
		if (sp.ventedForFood === true) {
			out.push({ label: 'Kitchen', value: 'Vented', tone: 'good' });
		} else {
			const shortUse = shortenUseNote(sp.useNotes);
			if (shortUse) out.push({ label: 'Use', value: shortUse });
		}
		if (sp.possession) out.push({ label: 'Available', value: sp.possession });
		return out;
	});

	const visibleTags = $derived.by(() => {
		const sp = data?.specs;
		if (!sp?.infrastructureTags?.length) return [] as string[];
		return sp.infrastructureTags
			.filter((tag) => {
				// Avoid repeating "Vented gas kitchen" when Kitchen: Vented is already in the spec strip
				if (sp.ventedForFood === true && /^vented(?:\s+gas)?\s+kitchen$/i.test(tag.trim())) {
					return false;
				}
				return true;
			})
			.slice(0, 5);
	});

	const alternateSources = $derived.by(() => {
		if (!data?.url || !data.candidates.length) return [] as LeaseXrayCandidate[];
		let primaryHost = '';
		try {
			primaryHost = new URL(data.url).hostname.replace(/^www\./, '').toLowerCase();
		} catch {
			primaryHost = '';
		}
		const primaryIsCostar = COSTAR_MIRROR_HOST_RE.test(primaryHost);
		return data.candidates
			.filter((c) => {
				if (c.url === data.url) return false;
				try {
					const h = new URL(c.url).hostname.replace(/^www\./, '').toLowerCase();
					if (primaryHost && h === primaryHost) return false;
					// LoopNet, Showcase, and CityFeet syndicate the same CoStar listing — skip duplicate mirrors
					if (primaryIsCostar && COSTAR_MIRROR_HOST_RE.test(h)) return false;
				} catch {
					// keep
				}
				return true;
			})
			.slice(0, 2);
	});

	const keyMoneyIsUponRequest = $derived(
		Boolean(data?.specs?.keyMoney && /upon\s+request/i.test(data.specs.keyMoney))
	);
	const formattedListingDate = $derived(formatListingDateShort(data?.specs?.listingDate));
	const primaryLinkLabel = $derived(portalLabelFromUrl(data?.url));

	const effectiveComps = $derived.by(() => {
		const list = data?.nearbyComps?.length ? data.nearbyComps : nearbyComps;
		return list.slice(0, 3);
	});

	const effectiveCorridorPsf = $derived(data?.corridorMedianPsf ?? corridorMedianPsf ?? null);
	const effectiveCorridorCount = $derived(data?.corridorListingCount ?? corridorListingCount ?? 0);
	const effectivePriceHistory = $derived(
		data?.priceHistory?.length ? data.priceHistory : priceHistory
	);
	const effectivePriceDropPct = $derived(data?.priceDropPct ?? priceDropPct ?? null);
	const effectivePastListings = $derived(
		(data?.pastListings?.length ? data.pastListings : pastListings).slice(0, 2)
	);

	const priceCutTooltip = $derived.by(() => {
		if (effectivePriceHistory.length < 2) return 'Asking rent reduced since first observed';
		const first = effectivePriceHistory[0];
		const prevLabel = first.monthlyRentUsd
			? `${fmtDollars(first.monthlyRentUsd)}/mo`
			: first.annualPerSqftUsd
				? `${fmtDollars(first.annualPerSqftUsd)}/SF`
				: first.askingRent || '';
		const d = formatListingDateShort(first.date);
		return prevLabel
			? `Was ${prevLabel}${d ? ` (${d})` : ''}`
			: 'Asking rent reduced since first observed';
	});

	function formatPastRange(p: PastListingRecord): string {
		const a = formatListingDateShort(p.firstSeenAt);
		const b = formatListingDateShort(p.removedAt || p.lastSeenAt);
		if (a && b && a !== b) return `${a}–${b}`;
		return b || a || '';
	}

	function formatPastPrice(p: PastListingRecord): string {
		if (p.monthlyRentUsd) return `${fmtDollars(p.monthlyRentUsd)}/mo`;
		if (p.annualPerSqftUsd) return `${fmtDollars(p.annualPerSqftUsd)}/SF`;
		if (p.askingRent) return p.askingRent;
		return 'Unpriced';
	}

	// Price spread vs corridor median $/SF/yr (e.g. "+37% vs. corridor median ($99/SF)")
	const priceSpreadVsCorridor = $derived.by(() => {
		const askPsf = data?.annualPerSqftUsd ?? null;
		const medPsf = effectiveCorridorPsf;
		if (!askPsf || !medPsf || medPsf < 20) return null;
		const pctDiff = Math.round(((askPsf - medPsf) / medPsf) * 100);
		const vacPrefix = consecutiveVacantYears >= 2 ? `Vacant ${consecutiveVacantYears} yrs · ` : '';
		if (Math.abs(pctDiff) < 5) {
			return { label: `${vacPrefix}Near corridor median ($${numFmt(medPsf)}/SF)`, tone: 'neutral' as const };
		}
		return {
			label: `${vacPrefix}${pctDiff > 0 ? '+' : ''}${pctDiff}% vs. corridor median ($${numFmt(medPsf)}/SF)`,
			tone: pctDiff >= 15 ? ('high' as const) : pctDiff <= -15 ? ('low' as const) : ('neutral' as const)
		};
	});

	// Suppress premature "Active Retail Listing" flash when Stage 2 is verifying a low-confidence unknown-broker match
	const isVerifyingUnconfirmed = $derived(
		Boolean(enriching && data?.status === 'for_lease' && !data.deepScraped && !data.broker)
	);

	const estimatedCorridorMonthly = $derived.by(() => {
		if (!effectiveCorridorPsf || !retailAreaSqft) return null;
		if (retailAreaSqft < 200 || retailAreaSqft > 25000) return null;
		return Math.round((effectiveCorridorPsf * retailAreaSqft) / 12 / 100) * 100;
	});

	const estimatedForgoneGrossRent = $derived.by(() => {
		if (!estimatedCorridorMonthly || consecutiveVacantYears < 2 || isReopenedPostDof) return null;
		const total = estimatedCorridorMonthly * 12 * Math.min(consecutiveVacantYears, 8);
		if (total < 15000) return null;
		return total >= 1_000_000
			? `$${(total / 1_000_000).toFixed(1)}M`
			: `$${numFmt(Math.round(total / 1000))}k`;
	});

	const showPreScanEnrichBtn = $derived(
		Boolean(data?.status === 'for_lease' && !data.deepScraped && !enriching && data.url && onEnrich)
	);

	const compsCountLabel = $derived.by(() => {
		if (effectiveCorridorCount >= effectiveComps.length && effectiveCorridorCount > 0) {
			return `${effectiveCorridorCount} in corridor`;
		}
		if (effectiveComps.length > 0) return `${effectiveComps.length} nearby`;
		return '';
	});

	const formattedSignDate = $derived(formatListingDateShort(streetViewSignDate));
	const windowSignPhone = $derived.by(() => {
		if (!streetViewSignText) return null;
		const m = streetViewSignText.match(/(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/);
		return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null;
	});

	const bayContextNote = $derived.by(() => {
		if (data?.status !== 'for_lease') return null;
		const listedSqft = data.specs?.groundSqft ?? data.specs?.totalSqft ?? null;
		if (totalStorefrontUnits >= 2) {
			if (listedSqft && retailAreaSqft && listedSqft < retailAreaSqft * 0.85) {
				return `Partial building · 1 of ${totalStorefrontUnits} retail bays (${numFmt(Math.round(listedSqft))} of ${numFmt(Math.round(retailAreaSqft))} SF)`;
			}
			if (activeTenantNames.length > 0) {
				return `Multi-bay lot (${totalStorefrontUnits} storefronts) · ${activeTenantNames[0]} operates on lot`;
			}
			return `Multi-bay lot · ${totalStorefrontUnits} retail storefronts on lot`;
		}
		if (totalStorefrontUnits <= 1 && activeTenantNames.length > 0 && !isReopenedPostDof) {
			if (data.specs?.listingType === 'sublease') {
				return `${activeTenantNames[0]} currently on file · offered as sublease`;
			}
			return `${activeTenantNames[0]} currently on file · marketed for upcoming turnover or sublease`;
		}
		return null;
	});

	const idleSubtitle = $derived.by(() => {
		if (streetViewForLeaseSign && !isReopenedPostDof) {
			const dt = formattedSignDate ? ` (${formattedSignDate})` : '';
			return streetViewSignText
				? `Street View${dt} showed a For Lease sign: ${streetViewSignText}`
				: `For Lease sign spotted in Street View${dt} — check broker portals & flyers`;
		}
		if (isReopenedPostDof) {
			return 'Recently reopened — check for other available spaces in this building';
		}
		if (vacantUnitCount <= 0) {
			return 'Reported occupied — check for upcoming or quiet retail listings';
		}
		if (vacantAddressLabel && vacantAddressLabel.toLowerCase() !== address.toLowerCase()) {
			return `Check commercial listings for ${vacantAddressLabel}`;
		}
		return 'Check commercial listings & broker flyers for this storefront';
	});

	const externalSearchHref = $derived.by(() => {
		const target = vacantAddressLabel || address;
		const loc = borough ? `${borough} NY` : 'NYC';
		const q = `"${target}" ${loc} retail OR storefront "for lease" OR brochure`;
		return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
	});

	function formatDistShort(comp: NearbyListingComp): string {
		if (comp.sameTaxBlock) return 'Same block';
		const meters = comp.distanceMeters;
		if (meters == null || !Number.isFinite(meters)) return 'Same corridor';
		const mi = meters / 1609.34;
		if (mi < 0.05) return '<0.1 mi';
		return `${mi.toFixed(1)} mi`;
	}

	function stepLightbox(delta: number) {
		if (lightboxIdx === null || visiblePhotos.length === 0) return;
		lightboxIdx = (lightboxIdx + delta + visiblePhotos.length) % visiblePhotos.length;
	}
</script>

{#snippet portfolioCluesBox()}
	{#if portfolioListings.length > 0}
		<div class="lx-past-box">
			<span class="lx-sub-k">SAME LANDLORD / MANAGER ACTIVELY LISTING</span>
			<div class="lx-comps-list">
				{#each portfolioListings.slice(0, 2) as pl (pl.bbl)}
					<a
						href={buildingHref(pl.bbl, { address: pl.address })}
						class="lx-comp-chip"
						title="{pl.address}{pl.broker ? ` via ${pl.broker}` : ''}"
					>
						<strong>{pl.address}</strong>
						{#if pl.broker}
							<span class="lx-comp-dist">{pl.broker}</span>
						{/if}
						{#if pl.monthlyRentUsd}
							<span class="lx-comp-rent">{fmtDollars(pl.monthlyRentUsd)}/mo</span>
						{:else if pl.annualPerSqftUsd}
							<span class="lx-comp-rent">{fmtDollars(pl.annualPerSqftUsd)}/SF</span>
						{:else if pl.askingRent}
							<span class="lx-comp-rent">{pl.askingRent}</span>
						{/if}
					</a>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet windowSignBox()}
	{#if streetViewForLeaseSign && !isReopenedPostDof}
		<div class="lx-sign-banner">
			<strong>Street View window sign{formattedSignDate ? ` (${formattedSignDate})` : ''}:</strong>
			<span>
				{streetViewSignText || 'For Lease sign visible on storefront glass (likely pocket-listed or direct by owner).'}
				{#if streetViewSignText}
					{' '}— not currently on public portals; this broker or owner may still represent the space.
				{/if}
			</span>
			{#if windowSignPhone}
				<a href={cleanTelHref(windowSignPhone)} class="lx-contact-pill">{windowSignPhone}</a>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet pastListingsBox()}
	{#if effectivePastListings.length > 0}
		<div class="lx-past-box">
			<span class="lx-sub-k">PREVIOUSLY MARKETED</span>
			<div class="lx-past-list">
				{#each effectivePastListings as pl (pl.url)}
					{@const rng = formatPastRange(pl)}
					<div class="lx-past-row">
						<span class="lx-past-price">{formatPastPrice(pl)}</span>
						{#if pl.sqft}
							<span class="lx-past-meta">{numFmt(Math.round(pl.sqft))} SF</span>
						{/if}
						{#if rng}
							<span class="lx-past-meta">{rng}</span>
						{/if}
						{#if pl.broker}
							<span class="lx-past-meta">via {pl.broker}</span>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet compsBox()}
	{#if effectiveComps.length > 0 || effectiveCorridorPsf}
		<div class="lx-comps-box">
			<div class="lx-comps-head">
				<span class="lx-sub-k">
					NEARBY CORRIDOR COMPS{compsCountLabel ? ` (${compsCountLabel})` : ''}
				</span>
				{#if effectiveCorridorPsf}
					<span class="lx-comp-median">
						Median {fmtDollars(effectiveCorridorPsf)}/SF/yr{#if estimatedCorridorMonthly && retailAreaSqft}{' · '}Est. ~{fmtDollars(estimatedCorridorMonthly)}/mo ({numFmt(Math.round(retailAreaSqft))} SF){#if estimatedForgoneGrossRent}{' · '}~{estimatedForgoneGrossRent} est. forgone ({consecutiveVacantYears} vacant yrs){/if}{/if}
					</span>
				{/if}
			</div>
			{#if effectiveComps.length > 0}
				<div class="lx-comps-list">
					{#each effectiveComps as comp (comp.bbl)}
						<a
							href={buildingHref(comp.bbl, { address: comp.address })}
							class="lx-comp-chip"
							title="{comp.address}{comp.broker ? ` via ${comp.broker}` : ''}"
						>
							<strong>{comp.address}</strong>
							{#if comp.monthlyRentUsd}
								<span class="lx-comp-rent">{fmtDollars(comp.monthlyRentUsd)}/mo</span>
							{:else if comp.annualPerSqftUsd}
								<span class="lx-comp-rent">{fmtDollars(comp.annualPerSqftUsd)}/SF</span>
							{:else if comp.askingRent}
								<span class="lx-comp-rent">{comp.askingRent}</span>
							{:else if comp.sqft}
								<span class="lx-comp-rent">{numFmt(Math.round(comp.sqft))} SF</span>
							{/if}
							<span class="lx-comp-dist">{formatDistShort(comp)}</span>
						</a>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

<section
	class="lx-card"
	class:is-idle={!data && !loading && !error}
	class:is-active={data?.status === 'for_lease' && !isVerifyingUnconfirmed}
	aria-label="Commercial leases"
>
	{#if !data && !loading && !error}
		<div class="lx-idle-row">
			<div class="lx-idle-copy">
				<div class="lx-idle-krow">
					<span
						class="lx-kicker"
						use:cite={{
							source: 'context_listings',
							detail: 'Commercial retail lease listings, broker flyers, and corridor rent comps'
						}}
					>
						LEASES
					</span>
					{#if streetViewForLeaseSign}
						<span class="lx-signal-pill">For Lease sign in Street View</span>
					{:else if vacantUnitCount <= 0 && !isReopenedPostDof}
						<span class="lx-muted-pill">Reported occupied</span>
					{/if}
				</div>
				<span class="lx-idle-sub">{idleSubtitle}</span>
			</div>
			<button
				type="button"
				class="lx-run-btn"
				class:is-subtle={vacantUnitCount <= 0 && !streetViewForLeaseSign}
				onclick={onRun}
			>
				{vacantUnitCount <= 0 && !streetViewForLeaseSign ? 'Check anyway →' : 'Check leases →'}
			</button>
		</div>

		{#if streetViewForLeaseSign && !isReopenedPostDof && streetViewSignText}
			{@render windowSignBox()}
		{/if}
		{#if preVacancyHints.length > 0 && !isReopenedPostDof}
			<div class="lx-hints">
				{#each preVacancyHints as h}
					<span class="lx-hint-chip">{h}</span>
				{/each}
			</div>
		{/if}
		{#if vacantUnitCount > 0 && !isReopenedPostDof}
			{@render compsBox()}
		{/if}
		{@render portfolioCluesBox()}
		{@render pastListingsBox()}
	{:else}
		<div class="lx-head">
			<div class="lx-head-left">
				<span
					class="lx-kicker"
					use:cite={{
						source: 'context_listings',
						detail: 'Live commercial brokerage listing search and flyer spec extraction'
					}}
				>
					LEASES
				</span>
				{#if loading || isVerifyingUnconfirmed}
					<strong class="lx-title">
						{isVerifyingUnconfirmed ? 'Checking latest lease details…' : 'Searching commercial lease listings…'}
					</strong>
				{:else if data?.status === 'for_lease'}
					<div class="lx-title-row">
						<strong class="lx-title">{listingTypeLabel}</strong>
						{#if formattedListingDate}
							<span class="lx-date">
								Listed {formattedListingDate}{#if data.specs?.daysOnMarket != null}{' · '}{data.specs.daysOnMarket}d{/if}
							</span>
						{:else if data.specs?.possession}
							<span class="lx-date">Available {data.specs.possession}</span>
						{/if}
					</div>
					{#if bayContextNote}
						<span class="lx-bay-note">{bayContextNote}</span>
					{/if}
				{:else if data?.status === 'off_market'}
					<strong class="lx-title">No active public retail listing</strong>
				{:else if error}
					<strong class="lx-title">Listing check unavailable</strong>
				{/if}
			</div>

			{#if !loading}
				<button
					type="button"
					class="lx-toggle"
					onclick={() => (collapsed = !collapsed)}
					aria-expanded={!collapsed}
				>
					{collapsed ? 'Show' : 'Hide'}
				</button>
			{/if}
		</div>

		{#if loading || isVerifyingUnconfirmed}
			<div class="lx-loading">
				<div class="lx-bar"><div class="lx-bar-fill"></div></div>
				<p class="lx-note">
					{isVerifyingUnconfirmed
						? `Checking latest lease details for ${vacantAddressLabel || address}…`
						: `Searching commercial listings for ${vacantAddressLabel || address}…`}
				</p>
			</div>
			{#if vacantUnitCount > 0 && !isReopenedPostDof}
				{@render compsBox()}
			{/if}
		{:else if !collapsed}
			{#if error}
				<div class="lx-err-row">
					<p class="lx-err">{error}</p>
					<button type="button" class="lx-retry-btn" onclick={onRun}>Retry</button>
				</div>
			{:else if data}
				{#if data.status === 'for_lease'}
					{@const sp = data.specs}
					<div class="lx-price-band">
						<div class="lx-price-main">
							{#if data.monthlyRentUsd}
								<strong class="lx-price-big">{fmtDollars(data.monthlyRentUsd)}<span>/mo</span></strong>
								{#if data.annualPerSqftUsd}
									<span
										class="lx-price-sub"
										title={sp?.psfIsBlended && sp?.totalSqft
											? `Blended annual rate across ${numFmt(Math.round(sp.totalSqft))} total SF (ground + basement)`
											: 'Annualized asking rate per square foot'}
									>
										{sp?.psfIsBlended ? '~' : ''}{fmtDollars(data.annualPerSqftUsd)}/SF/yr{sp?.psfIsBlended ? ' blended' : ''}
									</span>
								{/if}
								{#if effectivePriceDropPct != null && effectivePriceDropPct <= -3}
									<span class="lx-cut-pill" title={priceCutTooltip}>
										Price cut {effectivePriceDropPct}%
									</span>
								{/if}
								{#if priceSpreadVsCorridor}
									<span class="lx-spread-pill tone-{priceSpreadVsCorridor.tone}">
										{priceSpreadVsCorridor.label}
									</span>
								{/if}
								{#if sp?.keyMoney}
									<span class="lx-price-sub">
										{keyMoneyIsUponRequest ? 'Key money upon request' : `Key money: ${sp.keyMoney}`}
									</span>
								{/if}
							{:else if data.askingRent}
								<strong class="lx-price-big">{data.askingRent}</strong>
								{#if effectivePriceDropPct != null && effectivePriceDropPct <= -3}
									<span class="lx-cut-pill" title={priceCutTooltip}>
										Price cut {effectivePriceDropPct}%
									</span>
								{/if}
								{#if priceSpreadVsCorridor}
									<span class="lx-spread-pill tone-{priceSpreadVsCorridor.tone}">
										{priceSpreadVsCorridor.label}
									</span>
								{/if}
								{#if sp?.keyMoney}
									<span class="lx-price-sub">
										{keyMoneyIsUponRequest ? 'Key money upon request' : `Key money: ${sp.keyMoney}`}
									</span>
								{/if}
							{:else if enriching}
								<strong class="lx-price-muted">Reading asking rent &amp; terms…</strong>
							{:else if sp?.rentPeriod === 'upon_request'}
								<strong class="lx-price-muted">
									{keyMoneyIsUponRequest ? 'Rent & key money upon request' : 'Rent upon request'}
								</strong>
								{#if sp?.keyMoney && !keyMoneyIsUponRequest}
									<span class="lx-price-sub">Key money: {sp.keyMoney}</span>
								{/if}
							{:else}
								<strong class="lx-price-muted">Asking rent not stated</strong>
								{#if sp?.keyMoney}
									<span class="lx-price-sub">
										{keyMoneyIsUponRequest ? 'Key money upon request' : `Key money: ${sp.keyMoney}`}
									</span>
								{/if}
							{/if}
						</div>
						<div class="lx-actions">
							{#if showPreScanEnrichBtn}
								<button type="button" class="lx-secondary-btn lx-btn-action" onclick={onEnrich}>
									{visiblePhotos.length > 0 ? 'Full terms & details →' : 'Load details & photos →'}
								</button>
							{/if}
							{#if sp?.flyerPdfUrl && sp.flyerPdfUrl !== data.url}
								<a
									href={sp.flyerPdfUrl}
									target="_blank"
									rel="noopener noreferrer"
									class="lx-secondary-btn"
								>
									Flyer PDF ↗
								</a>
							{/if}
							{#if data.url}
								<a
									href={data.url}
									target="_blank"
									rel="noopener noreferrer"
									class="lx-ext-btn"
								>
									{primaryLinkLabel} ↗
								</a>
							{/if}
						</div>
					</div>

					{#if enriching}
						<div class="lx-enriching">
							<div class="lx-bar"><div class="lx-bar-fill"></div></div>
							<span class="lx-enriching-txt">Reading full listing, lease terms &amp; photos…</span>
						</div>
					{/if}

					{#if sp?.summary}
						<p class="lx-summary">{sp.summary}</p>
					{:else if data.candidates?.[0]?.snippet}
						<p class="lx-summary">{data.candidates[0].snippet}</p>
					{/if}

					{#if !hidePhotoStrip && visiblePhotos.length > 0}
						<div class="lx-photos-wrap" class:has-scroll={visiblePhotos.length > 4}>
							<div class="lx-photos" role="list" aria-label="Listing interior and storefront photos">
								{#each visiblePhotos as photo, idx (photo.url)}
									<button
										type="button"
										class="lx-photo-btn"
										onclick={() => (lightboxIdx = idx)}
										title={photo.alt || `Listing photo ${idx + 1}`}
									>
										<img
											src={cachedListingPhotoSrc(photo.url)}
											alt={photo.alt || `${address} space photo ${idx + 1}`}
											loading="lazy"
											onerror={() => {
												brokenPhotoUrls = { ...brokenPhotoUrls, [photo.url]: true };
											}}
										/>
									</button>
								{/each}
							</div>
						</div>
					{/if}

					{#if specChips.length > 0}
						<div class="lx-specs">
							{#each specChips as chip}
								<div class="lx-spec" class:good={chip.tone === 'good'}>
									<span class="lx-spec-k">{chip.label}</span>
									<strong class="lx-spec-v">{chip.value}</strong>
								</div>
							{/each}
						</div>
					{/if}

					{#if visibleTags.length > 0}
						<div class="lx-tags">
							{#each visibleTags as tag}
								<span class="lx-tag">{tag}</span>
							{/each}
						</div>
					{/if}

					{#if sp?.spaces && sp.spaces.length >= 2}
						<div class="lx-spaces-wrap">
							<span class="lx-sub-k">AVAILABLE RETAIL SPACES</span>
							<div class="lx-spaces-table">
								{#each sp.spaces as space}
									<div class="lx-space-row">
										<strong>{space.label}</strong>
										<span>{space.sqft ? `${numFmt(Math.round(space.sqft))} SF` : '—'}</span>
										<span class="lx-space-rent">
											{space.monthlyRentUsd
												? `${fmtDollars(space.monthlyRentUsd)}/mo`
												: space.askingRent || 'Upon request'}
										</span>
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if !sp?.summary && sp?.highlights && sp.highlights.length > 0}
						<ul class="lx-highlights">
							{#each sp.highlights as hl}
								<li>{hl}</li>
							{/each}
						</ul>
					{/if}

					{#if sp?.brokerContact || sp?.brokerage || sp?.brokerPhone || sp?.brokerEmail || alternateSources.length > 0}
						<div class="lx-foot">
							{#if sp?.brokerContact || sp?.brokerage || sp?.brokerPhone || sp?.brokerEmail}
								<div class="lx-broker-line">
									<span class="lx-foot-k">Broker</span>
									{#if sp.brokerContact}
										<strong>{sp.brokerContact}</strong>{#if sp.brokerage && sp.brokerage !== sp.brokerContact}<span class="lx-broker-org">· {sp.brokerage}</span>{/if}
									{:else if sp.brokerage}
										<strong>{sp.brokerage}</strong>
									{/if}
									{#if sp.brokerPhone}
										<a href={cleanTelHref(sp.brokerPhone)} class="lx-contact-pill">{sp.brokerPhone}</a>
									{/if}
									{#if sp.brokerEmail}
										<a href="mailto:{sp.brokerEmail}" class="lx-contact-pill">{sp.brokerEmail}</a>
									{/if}
								</div>
							{/if}

							{#if alternateSources.length > 0}
								<div class="lx-alt-links">
									<span class="lx-foot-k">Also on</span>
									{#each alternateSources as c}
										<a href={c.url} target="_blank" rel="noopener noreferrer" class="lx-alt-chip">
											{c.broker || (c.isPdf ? 'Flyer PDF' : 'Listing')}{c.askingRent ? ` · ${c.askingRent}` : ''} ↗
										</a>
									{/each}
								</div>
							{/if}
						</div>
					{/if}
				{:else}
					<p class="lx-note">
						{data.message || 'No active ground-floor retail lease listing found on public broker portals.'}
						{#if data.fallbackSearched}
							Checked alternate lot frontages and managing-agent records as well.
						{/if}
					</p>

					{@render windowSignBox()}

					{#if offMarketHints.length > 0 || preVacancyHints.length > 0 || recordedLeaseHint || priorFoodTenant}
						<div class="lx-hints">
							{#if priorFoodTenant}
								<span class="lx-hint-chip">Prior food-service footprint ({priorFoodTenant} — check gas/venting)</span>
							{/if}
							{#each preVacancyHints as h}
								<span class="lx-hint-chip">{h}</span>
							{/each}
							{#if recordedLeaseHint}
								<span class="lx-hint-chip">{recordedLeaseHint}</span>
							{/if}
							{#each offMarketHints as h}
								<span class="lx-hint-chip">{h}</span>
							{/each}
						</div>
					{/if}

					{@render portfolioCluesBox()}
					{@render pastListingsBox()}
					{@render compsBox()}

					<div class="lx-outreach">
						{#if managingAgentName && managingAgentHref}
							<a href={managingAgentHref} class="lx-out-link primary">
								{managingAgentLabel}: {managingAgentName} →
							</a>
						{:else if ownerName}
							<span class="lx-out-owner">Recorded owner: {ownerName}</span>
						{/if}
						<a
							href={externalSearchHref}
							target="_blank"
							rel="noopener noreferrer"
							class="lx-out-link"
						>
							Search web flyers ↗
						</a>
					</div>
				{/if}
			{/if}
		{/if}
	{/if}
</section>

{#if lightboxIdx !== null && visiblePhotos[lightboxIdx]}
	{@const cur = visiblePhotos[lightboxIdx]}
	<div
		class="lx-lightbox"
		role="dialog"
		aria-modal="true"
		aria-label="Listing photo viewer"
		tabindex="-1"
		onclick={(e) => {
			if (e.target === e.currentTarget) lightboxIdx = null;
		}}
		onkeydown={(e) => {
			if (e.key === 'Escape') lightboxIdx = null;
			if (e.key === 'ArrowRight') stepLightbox(1);
			if (e.key === 'ArrowLeft') stepLightbox(-1);
		}}
	>
		<div class="lx-lb-inner">
			<img src={cachedListingPhotoSrc(cur.url)} alt={cur.alt || `${address} listing photo`} />
			<div class="lx-lb-bar">
				<span>
					{lightboxIdx + 1} / {visiblePhotos.length}{#if cur.alt} · {cur.alt}{/if}
				</span>
				<div class="lx-lb-btns">
					{#if visiblePhotos.length > 1}
						<button type="button" onclick={() => stepLightbox(-1)}>← Prev</button>
						<button type="button" onclick={() => stepLightbox(1)}>Next →</button>
					{/if}
					<button type="button" onclick={() => (lightboxIdx = null)}>Close ×</button>
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	.lx-card {
		padding: 12px 14px 12px 16px;
		border-radius: var(--radius-sm, 8px);
		background: var(--surface, #fff);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lx-card.is-idle {
		padding: 10px 14px 10px 16px;
		background: var(--surface, #fff);
	}

	.lx-card.is-active {
		padding-left: 14px;
		background: #fdfcf9;
		border-color: rgba(180, 83, 9, 0.28);
		border-left: 3px solid #b45309;
	}

	.lx-idle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.lx-idle-copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.lx-idle-sub {
		font-size: 12.5px;
		color: var(--ink-soft);
		line-height: 1.4;
	}

	.lx-run-btn {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 6px 11px;
		border-radius: 6px;
		background: #fffbeb;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.38);
		cursor: pointer;
		white-space: nowrap;
		transition: background 0.12s ease, border-color 0.12s ease;
	}

	.lx-run-btn:hover {
		background: #fef3c7;
		border-color: #b45309;
		color: #78350f;
	}

	.lx-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
	}

	.lx-head-left {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.lx-kicker,
	.lx-sub-k {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: #92400e;
		text-transform: uppercase;
	}

	.lx-sub-k {
		color: var(--muted);
	}

	.lx-title-row {
		display: flex;
		align-items: baseline;
		gap: 8px;
		flex-wrap: wrap;
	}

	.lx-title {
		font-size: 13.5px;
		font-weight: 650;
		color: var(--ink);
	}

	.lx-bay-note {
		display: inline-block;
		margin-top: 2px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--ink-soft);
		line-height: 1.35;
	}

	.lx-date {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.lx-toggle {
		background: none;
		border: 1px solid var(--rule);
		border-radius: 5px;
		padding: 2px 8px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	.lx-toggle:hover {
		color: var(--ink);
		background: var(--quiet);
	}

	.lx-loading {
		display: flex;
		flex-direction: column;
		gap: 7px;
	}

	.lx-enriching {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 6px 8px;
		border-radius: 5px;
		background: var(--page, #f7f6f2);
		border: 1px dashed rgba(180, 83, 9, 0.28);
	}

	.lx-enriching-txt {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: #92400e;
	}

	.lx-cut-pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 7px;
		border-radius: 999px;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 700;
		background: #ecfdf5;
		color: #065f46;
		border: 1px solid rgba(5, 150, 105, 0.35);
		white-space: nowrap;
	}

	.lx-past-box {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding-top: 8px;
		border-top: 1px dashed var(--rule);
	}

	.lx-past-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lx-past-row {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.lx-past-price {
		font-family: var(--font-mono);
		font-weight: 650;
		color: var(--ink);
	}

	.lx-past-meta {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.lx-bar {
		height: 3px;
		border-radius: 99px;
		background: rgba(180, 83, 9, 0.14);
		overflow: hidden;
	}

	.lx-bar-fill {
		width: 42%;
		height: 100%;
		background: #b45309;
		border-radius: 99px;
		animation: lx-slide 1.15s ease-in-out infinite alternate;
	}

	@keyframes lx-slide {
		from {
			transform: translateX(-10%);
		}
		to {
			transform: translateX(150%);
		}
	}

	.lx-note {
		margin: 0;
		font-size: 12px;
		line-height: 1.5;
		color: var(--ink-soft);
	}

	.lx-summary {
		margin: 0;
		font-size: 13px;
		line-height: 1.55;
		color: var(--ink);
	}

	.lx-err-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.lx-err {
		margin: 0;
		font-size: 12px;
		color: #991b1b;
	}

	.lx-retry-btn {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 3px 9px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: #fff;
		color: var(--ink);
		cursor: pointer;
	}

	.lx-price-band {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 9px 11px;
		border-radius: 6px;
		background: #fffbeb;
		border: 1px solid rgba(180, 83, 9, 0.22);
	}

	.lx-price-main {
		display: flex;
		align-items: baseline;
		gap: 8px;
		flex-wrap: wrap;
	}

	.lx-price-big {
		font-family: var(--font-mono);
		font-size: 18px;
		font-weight: 700;
		color: #78350f;
		letter-spacing: -0.02em;
	}

	.lx-price-big span {
		font-size: 12px;
		font-weight: 500;
		color: #92400e;
	}

	.lx-price-sub {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		color: #92400e;
		padding: 1px 6px;
		border-radius: 4px;
		background: rgba(180, 83, 9, 0.1);
	}

	.lx-price-muted {
		font-size: 13px;
		font-weight: 600;
		color: #92400e;
	}

	.lx-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lx-ext-btn,
	.lx-secondary-btn {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 4px 9px;
		border-radius: 5px;
		text-decoration: none;
	}

	.lx-ext-btn {
		background: #92400e;
		color: #fff;
		border: 1px solid #92400e;
	}

	.lx-ext-btn:hover {
		background: #78350f;
	}

	.lx-secondary-btn {
		background: #fff;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.35);
	}

	.lx-photos-wrap {
		position: relative;
	}

	.lx-photos-wrap.has-scroll::after {
		content: '';
		position: absolute;
		top: 0;
		right: 0;
		bottom: 2px;
		width: 28px;
		pointer-events: none;
		background: linear-gradient(to right, rgba(253, 252, 249, 0), rgba(253, 252, 249, 0.92));
	}

	.lx-photos {
		display: flex;
		gap: 6px;
		overflow-x: auto;
		padding-bottom: 2px;
	}

	.lx-spread-pill {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 4px;
	}

	.lx-spread-pill.tone-high {
		background: #fee2e2;
		color: #991b1b;
	}

	.lx-spread-pill.tone-low {
		background: #dcfce7;
		color: #166534;
	}

	.lx-spread-pill.tone-neutral {
		background: var(--quiet, #f3f2ee);
		color: var(--ink-soft);
	}

	.lx-photo-btn {
		padding: 0;
		border: 1px solid var(--rule);
		border-radius: 6px;
		overflow: hidden;
		width: 112px;
		height: 76px;
		flex-shrink: 0;
		cursor: zoom-in;
		background: var(--quiet, #f3f2ee);
	}

	.lx-photo-btn:hover {
		border-color: #b45309;
	}

	.lx-photo-btn img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.lx-specs {
		display: flex;
		flex-wrap: wrap;
		gap: 8px 20px;
		padding: 6px 2px 2px;
	}

	.lx-spec {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 72px;
	}

	.lx-spec.good .lx-spec-v {
		color: #166534;
	}

	.lx-spec-k {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--muted);
	}

	.lx-spec-v {
		font-size: 12.5px;
		font-weight: 650;
		color: var(--ink);
		line-height: 1.3;
		white-space: nowrap;
	}

	.lx-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lx-tag {
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 7px;
		border-radius: 4px;
		background: var(--quiet, #f3f2ee);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.lx-spaces-wrap {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.lx-spaces-table {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lx-space-row {
		display: grid;
		grid-template-columns: minmax(0, 1.4fr) auto auto;
		gap: 10px;
		align-items: center;
		padding: 6px 8px;
		border-radius: 5px;
		background: #fff;
		border: 1px solid var(--rule);
		font-size: 12px;
	}

	.lx-space-rent {
		font-family: var(--font-mono);
		font-weight: 600;
		color: #92400e;
	}

	.lx-highlights {
		margin: 0;
		padding-left: 16px;
		display: flex;
		flex-direction: column;
		gap: 3px;
		font-size: 12px;
		color: var(--ink-soft);
	}

	.lx-foot {
		padding-top: 8px;
		border-top: 1px solid var(--rule);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		flex-wrap: wrap;
	}

	.lx-broker-org {
		color: var(--muted);
	}

	.lx-broker-line,
	.lx-alt-links {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.lx-foot-k {
		font-family: var(--font-mono);
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
	}

	.lx-contact-pill,
	.lx-alt-chip {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--ink);
		text-decoration: none;
		padding: 2px 7px;
		border-radius: 4px;
		border: 1px solid var(--rule);
		background: #fff;
	}

	.lx-contact-pill:hover,
	.lx-alt-chip:hover {
		border-color: #b45309;
		color: #92400e;
	}

	.lx-hints {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lx-hint-chip {
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 7px;
		border-radius: 4px;
		background: #f4f4f2;
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.lx-outreach {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lx-out-owner {
		font-size: 11.5px;
		color: var(--muted);
	}

	.lx-out-link {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 5px;
		border: 1px solid var(--rule);
		background: #fff;
		color: var(--ink);
		text-decoration: none;
	}

	.lx-out-link.primary {
		border-color: rgba(24, 24, 27, 0.25);
		background: var(--quiet, #f3f2ee);
	}

	.lx-out-link:hover {
		border-color: var(--ink);
	}

	.lx-idle-krow {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lx-signal-pill,
	.lx-muted-pill {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 999px;
		line-height: 1.4;
	}

	.lx-signal-pill {
		background: #fef3c7;
		color: #92400e;
		border: 1px solid rgba(180, 83, 9, 0.32);
	}

	.lx-muted-pill {
		background: var(--quiet, #f3f2ee);
		color: var(--muted);
		border: 1px solid var(--rule);
	}

	.lx-run-btn.is-subtle {
		background: var(--quiet, #f3f2ee);
		color: var(--ink-soft);
		border-color: var(--rule);
	}

	.lx-run-btn.is-subtle:hover {
		background: #fff;
		color: var(--ink);
		border-color: var(--ink);
	}

	.lx-btn-action {
		cursor: pointer;
	}

	.lx-btn-action:hover {
		background: #fef3c7;
		border-color: #b45309;
	}

	.lx-sign-banner {
		padding: 7px 10px;
		border-radius: 6px;
		background: #fffbeb;
		border: 1px solid rgba(180, 83, 9, 0.28);
		font-size: 12px;
		color: #78350f;
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		line-height: 1.45;
	}

	.lx-comps-box {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--page, #f7f6f2);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lx-comps-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}

	.lx-comp-median {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: #92400e;
		font-weight: 600;
	}

	.lx-comps-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lx-comp-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border-radius: 5px;
		background: #fff;
		border: 1px solid var(--rule);
		text-decoration: none;
		color: var(--ink);
		font-size: 11.5px;
		transition: border-color 0.12s ease;
	}

	.lx-comp-chip:hover {
		border-color: #b45309;
	}

	.lx-comp-chip strong {
		font-weight: 600;
	}

	.lx-comp-rent {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: #92400e;
	}

	.lx-comp-dist {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.lx-lightbox {
		position: fixed;
		inset: 0;
		z-index: 900;
		background: rgba(15, 15, 18, 0.84);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 20px;
	}

	.lx-lb-inner {
		max-width: 860px;
		width: 100%;
		background: #141417;
		border-radius: 10px;
		overflow: hidden;
		border: 1px solid rgba(255, 255, 255, 0.14);
	}

	.lx-lb-inner img {
		width: 100%;
		max-height: 74vh;
		object-fit: contain;
		display: block;
		background: #0b0b0d;
	}

	.lx-lb-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 14px;
		color: #e4e4e7;
		font-family: var(--font-mono);
		font-size: 11px;
		flex-wrap: wrap;
	}

	.lx-lb-btns {
		display: flex;
		gap: 6px;
	}

	.lx-lb-btns button {
		font-family: var(--font-mono);
		font-size: 11px;
		padding: 4px 9px;
		border-radius: 5px;
		border: 1px solid rgba(255, 255, 255, 0.22);
		background: rgba(255, 255, 255, 0.08);
		color: #fff;
		cursor: pointer;
	}

	.lx-lb-btns button:hover {
		background: rgba(255, 255, 255, 0.18);
	}
</style>
