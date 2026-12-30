<script lang="ts">
	import { cite } from '$lib/cite';
	import type { ActiveStorefrontWorkSummary } from '$lib/storefrontPermits';

	interface Props {
		work: ActiveStorefrontWorkSummary;
		buildingAddress: string;
		activeStopWorkOrders?: number;
		onViewAllPermits?: () => void;
	}

	let { work, buildingAddress, activeStopWorkOrders = 0, onViewAllPermits }: Props = $props();
	let showDetails = $state(false);
	const allPending = $derived(work.permits.length > 0 && work.permits.every((p) => p.isPendingFiling));
	const hasIssuedAndPending = $derived(
		work.permits.some((p) => !p.isPendingFiling) && work.permits.some((p) => p.isPendingFiling)
	);
	const filingTotal = $derived(Math.max(work.rawFilingCount || 0, work.permits.length));
	const primaryContractor = $derived(work.permits.find((p) => p.contractor)?.contractor ?? null);
	const primaryArchitect = $derived(work.permits.find((p) => p.architect)?.architect ?? null);
	const primaryTenantClue = $derived(work.permits.find((p) => p.tenantClue)?.tenantClue ?? null);
	const primaryDoorway = $derived(work.permits.find((p) => p.permitAddress && isDifferentDoorway(p.permitAddress))?.permitAddress ?? null);

	function formatMonthYear(raw: string | null | undefined): string {
		if (!raw) return '—';
		const m = raw.match(/^(\d{4})-(\d{2})/);
		if (!m) return raw.slice(0, 10);
		const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		const idx = parseInt(m[2], 10) - 1;
		return idx >= 0 && idx < 12 ? `${months[idx]} ${m[1]}` : m[1];
	}

	function moneyFmt(n: number | null | undefined): string {
		if (n == null || !Number.isFinite(n) || n <= 0) return '—';
		if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 10_000) return `$${Math.round(n / 1000)}k`;
		return `$${Math.round(n).toLocaleString('en-US')}`;
	}

	const visiblePermits = $derived(work.permits);
	const primaryPermit = $derived(work.permits[0]);
	const isDifferentDoorway = (addr: string | null) => {
		if (!addr) return false;
		const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
		return norm(addr) !== norm(buildingAddress);
	};

	const extractStreetKey = (addr: string | null) => {
		if (!addr) return '';
		return addr
			.toLowerCase()
			.replace(/^\s*\d+(?:\s*1\/2|-\d+|[a-z])?\s+/i, '')
			.replace(/\bstreet\b/g, 'st')
			.replace(/\bavenue\b/g, 'ave')
			.replace(/\bboulevard\b/g, 'blvd')
			.replace(/\bplace\b/g, 'pl')
			.replace(/\broad\b/g, 'rd')
			.replace(/\bwest\b/g, 'w')
			.replace(/\beast\b/g, 'e')
			.replace(/\bnorth\b/g, 'n')
			.replace(/\bsouth\b/g, 's')
			.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
			.replace(/[^a-z0-9]+/g, ' ')
			.trim();
	};

	const isCrossStreetDoorway = (addr: string | null) => {
		if (!addr || !isDifferentDoorway(addr)) return false;
		const a = extractStreetKey(addr);
		const b = extractStreetKey(buildingAddress);
		return Boolean(a && b && a !== b);
	};
</script>

<section
	class="dob-slip surface"
	aria-label="Active NYC Department of Buildings storefront work permits"
	data-cite-scope="dob_permits"
>
	<!-- Crisp Swiss typographic nod to a real NYC DOB Work Permit header (no official seal/logo) -->
	<div class="ds-bar">
		<div class="ds-bar-left">
			<span
				class="ds-emblem"
				use:cite={{
					source: 'dob_permits',
					field: allPending
						? 'DOB NOW: Job Application Filings (w9ak-ipjd)'
						: 'DOB NOW: Build Permits (rbx6-tga4) & Job Filings (w9ak-ipjd)',
					detail: allPending
						? `${work.permits.length} active pre-permit ground-floor DOB ${work.permits.length === 1 ? 'filing' : 'filings'} under review`
						: `${work.permits.length} active ground-floor DOB ${work.permits.length === 1 ? 'permit / filing' : 'permits & filings'} on file`
				}}
			>
				DOB
			</span>
			<span class="ds-heading">
				{#if allPending}
					{work.permits.length === 1 ? 'Filed Storefront Job (Pre-Permit)' : `${work.permits.length} Filed Storefront Jobs`}
				{:else if hasIssuedAndPending}
					{work.permits.length} Active Storefront Filings &amp; Permits
				{:else}
					{work.permits.length === 1 ? 'Active Storefront Permit' : `${work.permits.length} Active Storefront Permits`}
				{/if}
			</span>
		</div>
		<div class="ds-bar-right">
			{#if activeStopWorkOrders > 0}
				<button
					type="button"
					class="ds-swo"
					onclick={onViewAllPermits}
					use:cite={{
						source: 'dob_complaints',
						field: 'Active DOB Stop Work Order',
						detail: `${activeStopWorkOrders} active Stop Work Order ${activeStopWorkOrders === 1 ? 'complaint' : 'complaints'} recorded by NYC DOB`
					}}
				>
					Stop Work Order active
				</button>
			{/if}
			{#if work.permits.length === 1 && primaryPermit?.permitNumber}
				<span class="ds-num">{primaryPermit.permitNumber}</span>
			{/if}
			{#if work.latestExpiry}
				<span class="ds-exp">Thru {formatMonthYear(work.latestExpiry)}</span>
			{/if}
			{#if work.totalEstimatedCost && work.totalEstimatedCost >= 1000}
				<span class="ds-cost" title="Estimated construction cost reported in DOB NOW filing">
					{moneyFmt(work.totalEstimatedCost)} est.
				</span>
			{/if}
		</div>
	</div>

	<div class="ds-body">
		<!-- Crisp plain-English project takeaway up front -->
		<div class="ds-digest">
			<div class="ds-digest-head">
				<p class="ds-headline">{work.summaryHeadline}</p>
				{#if primaryDoorway}
					{@const crossStreet = isCrossStreetDoorway(primaryDoorway)}
					<span
						class="ds-loc"
						title={crossStreet
							? `${primaryDoorway} is a side-street entrance on the same NYC tax lot as ${buildingAddress}`
							: undefined}
					>
						{primaryDoorway}{#if crossStreet}{' (side doorway)'}{/if}
					</span>
				{/if}
				{#if primaryTenantClue}
					<span class="ds-tenant" title="Named directly in the official NYC DOB permit scope">
						Named: {primaryTenantClue}
					</span>
				{/if}
			</div>
			{#if work.summarySubline}
				<p class="ds-subline">{work.summarySubline}</p>
			{/if}
			<div class="ds-digest-meta">
				{#if primaryContractor || primaryArchitect}
					<div class="ds-parties">
						{#if primaryContractor}
							<span>Contractor: <strong>{primaryContractor}</strong></span>
						{/if}
						{#if primaryContractor && primaryArchitect}
							<span class="ds-sep" aria-hidden="true">·</span>
						{/if}
						{#if primaryArchitect}
							<span>Architect/Eng: <strong>{primaryArchitect}</strong></span>
						{/if}
					</div>
				{/if}
				<button
					type="button"
					class="ds-details-toggle"
					aria-expanded={showDetails}
					onclick={() => (showDetails = !showDetails)}
				>
					{showDetails
						? 'Hide official DOB details ▴'
						: `Inspect ${filingTotal === 1 ? 'official DOB filing' : `${filingTotal} official DOB filings`} ▾`}
				</button>
			</div>
		</div>

		{#if showDetails}
			<div class="ds-raw-list">
				{#each visiblePermits as pm (pm.id)}
					<div class="ds-item">
						<div class="ds-meta-row">
							<span class="ds-trade">
								<strong>{pm.workType}</strong>{#if pm.extraTrades.length > 0}{' + '}{pm.extraTrades.join(', ')}{/if}
							</span>
							{#if pm.workOnFloor || (pm.permitAddress && isDifferentDoorway(pm.permitAddress))}
								{@const crossStreet = isCrossStreetDoorway(pm.permitAddress)}
								<span
									class="ds-loc"
									title={crossStreet && pm.permitAddress
										? `${pm.permitAddress} is a side-street entrance on the same NYC tax lot as ${buildingAddress}`
										: undefined}
								>
									{#if pm.permitAddress && isDifferentDoorway(pm.permitAddress)}{pm.permitAddress}{#if crossStreet}{' (side doorway)'}{/if}{#if pm.workOnFloor}{' · '}{/if}{/if}{#if pm.workOnFloor}{pm.workOnFloor}{/if}
								</span>
							{/if}
							{#if pm.isPendingFiling}
								<span class="ds-pending-pill" title="Filed in NYC DOB NOW; permit not yet issued">
									{pm.filingStatusLabel || 'Under DOB review'}
								</span>
							{/if}
							{#if pm.tenantClue}
								<span class="ds-tenant" title="Named directly in the official NYC DOB permit scope">
									Named: {pm.tenantClue}
								</span>
							{/if}
							<span class="ds-dates">
								{#if pm.permitNumber}
									<code>{pm.permitNumber}</code> ·
								{/if}
								{pm.isPendingFiling ? 'Updated' : 'Issued'} {formatMonthYear(pm.date)}{#if pm.estimatedCost && pm.estimatedCost >= 1000}{' · '}{moneyFmt(pm.estimatedCost)}{/if}
							</span>
						</div>

						{#if pm.scope}
							<p class="ds-scope">{pm.scope}</p>
						{/if}

						{#if pm.contractor || pm.architect || pm.ownerName}
							<div class="ds-parties">
								{#if pm.contractor}
									<span>Contractor: <strong>{pm.contractor}</strong></span>
								{/if}
								{#if pm.contractor && pm.architect}
									<span class="ds-sep" aria-hidden="true">·</span>
								{/if}
								{#if pm.architect}
									<span>Architect/Eng: <strong>{pm.architect}</strong></span>
								{/if}
								{#if (pm.contractor || pm.architect) && pm.ownerName}
									<span class="ds-sep" aria-hidden="true">·</span>
								{/if}
								{#if pm.ownerName}
									<span>Owner contact: <strong>{pm.ownerName}</strong></span>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</div>

	{#if work.lpcPermits.length > 0 || onViewAllPermits}
		<div class="ds-foot">
			<div class="ds-lpc-wrap">
				{#each work.lpcPermits as lp (lp.docket)}
					<span
						class="ds-lpc-pill"
						use:cite={{
							source: 'lpc_permits',
							field: `${lp.docket} · ${lp.permitType}`,
							detail: `${lp.workTypes}${lp.applicant ? ` · Applicant: ${lp.applicant}` : ''}`,
							asOf: lp.issueDate || lp.date || undefined
						}}
					>
						<strong>LPC</strong>
						<span>{lp.docket}</span>
						<em>{lp.permitType}</em>
						{#if lp.workTypes}
							<span class="ds-lpc-work">· {lp.workTypes.replace(/^Filing any work,\s*/i, '')}</span>
						{/if}
					</span>
				{/each}
			</div>
			{#if onViewAllPermits}
				<button type="button" class="ds-all-link" onclick={onViewAllPermits}>
					All permits ↓
				</button>
			{/if}
		</div>
	{/if}
</section>

<style>
	.dob-slip {
		overflow: hidden;
		border-color: var(--line);
	}

	.ds-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		flex-wrap: wrap;
		padding: 7px 13px;
		background: var(--ink);
		color: #ffffff;
	}

	.ds-bar-left {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.ds-emblem {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 1px 5px;
		border-radius: 3px;
		background: #ffffff;
		color: var(--ink);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 800;
		letter-spacing: 0.06em;
		line-height: 1.3;
		flex: none;
	}

	.ds-heading {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 700;
		letter-spacing: 0.07em;
		text-transform: uppercase;
		color: #f8f8f7;
	}

	.ds-bar-right {
		display: inline-flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		font-family: var(--font-mono);
		font-size: 10px;
	}

	.ds-num {
		color: rgba(255, 255, 255, 0.72);
	}

	.ds-exp {
		padding: 1.5px 6px;
		border-radius: 4px;
		background: rgba(255, 255, 255, 0.14);
		color: #ffffff;
		font-weight: 600;
	}

	.ds-cost {
		padding: 1.5px 6px;
		border-radius: 4px;
		background: #fde68a;
		color: #451a03;
		font-weight: 700;
	}

	.ds-swo {
		border: 1px solid rgba(254, 202, 202, 0.45);
		padding: 1.5px 7px;
		border-radius: 4px;
		background: #dc2626;
		color: #ffffff;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		cursor: pointer;
	}

	.ds-swo:hover {
		background: #b91c1c;
	}

	.ds-pending-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		padding: 1.5px 7px;
		border-radius: 4px;
		background: #fffbeb;
		border: 1px solid rgba(217, 119, 6, 0.36);
		color: #92400e;
	}

	.ds-body {
		padding: 11px 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--panel);
	}

	.ds-item {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.ds-item + .ds-item {
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
	}

	.ds-meta-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 5px 8px;
		font-size: 11.5px;
	}

	.ds-trade {
		color: var(--ink);
		font-size: 12px;
	}

	.ds-trade strong {
		font-weight: 650;
	}

	.ds-loc {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 1.5px 6px;
		border-radius: 4px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.ds-tenant {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		padding: 1.5px 7px;
		border-radius: 4px;
		background: #ecfdf5;
		border: 1px solid #a7f3d0;
		color: #065f46;
	}

	.ds-dates {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.ds-dates code {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--ink-soft);
	}

	.ds-scope {
		margin: 0;
		font-size: 12.8px;
		line-height: 1.48;
		color: var(--ink-soft);
	}

	.ds-parties {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 7px;
		font-size: 11.5px;
		color: var(--muted);
	}

	.ds-parties strong {
		color: var(--ink-soft);
		font-weight: 600;
	}

	.ds-sep {
		color: var(--line);
	}

	.ds-digest {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.ds-digest-head {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 6px 8px;
	}

	.ds-headline {
		margin: 0;
		font-size: 13.5px;
		font-weight: 600;
		line-height: 1.4;
		color: var(--ink);
	}

	.ds-subline {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--ink-soft);
	}

	.ds-digest-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px 12px;
		margin-top: 2px;
	}

	.ds-details-toggle {
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 3px 9px;
		border-radius: 5px;
		cursor: pointer;
		white-space: nowrap;
	}

	.ds-details-toggle:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.ds-raw-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-top: 4px;
		padding-top: 10px;
		border-top: 1px dashed var(--rule);
	}

	.ds-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		flex-wrap: wrap;
		padding: 8px 14px;
		border-top: 1px solid var(--rule);
		background: var(--page);
	}

	.ds-lpc-wrap {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		min-width: 0;
		flex: 1;
	}

	.ds-lpc-pill {
		display: inline-flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 5px;
		font-size: 11px;
		color: var(--ink-soft);
		line-height: 1.35;
	}

	.ds-lpc-pill strong {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		padding: 1px 5px;
		border-radius: 3px;
		background: #fefce8;
		border: 1px solid rgba(161, 98, 7, 0.32);
		color: #854d0e;
	}

	.ds-lpc-pill span {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--ink);
	}

	.ds-lpc-pill em {
		font-style: normal;
		color: var(--muted);
		font-size: 11px;
	}

	.ds-lpc-work {
		font-family: var(--font-body) !important;
		font-weight: 400 !important;
		color: var(--muted) !important;
		font-size: 11px !important;
	}

	.ds-all-link {
		margin-left: auto;
		border: 0;
		background: transparent;
		padding: 2px 0;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		color: var(--muted);
		cursor: pointer;
		white-space: nowrap;
	}

	.ds-all-link:hover {
		color: var(--ink);
		text-decoration: underline;
	}

	@media (max-width: 640px) {
		.ds-dates {
			margin-left: 0;
		}
	}
</style>
