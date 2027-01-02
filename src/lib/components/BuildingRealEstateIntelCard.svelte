<script lang="ts">
	import type { BuildingRealEstateIntel } from '$lib/types';
	import { formatCompactMoney } from '$lib/landlordPortfolio';
	import { numFmt } from '$lib/format';
	import { warmBuilding } from '$lib/clientCache';

	let { intel }: { intel: BuildingRealEstateIntel | null } = $props();

	const hasAnySignal = $derived(
		Boolean(
			intel &&
				(intel.cmbs ||
					intel.assemblage ||
					intel.zapActions.length > 0 ||
					intel.airRightsTransfers.length > 0 ||
					intel.majorFilings.length > 0 ||
					intel.affordableHousing ||
					intel.pops ||
					intel.hpdAep)
		)
	);

	function fmtShortDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		const d = new Date(iso + 'T12:00:00');
		if (!Number.isFinite(d.getTime())) return iso;
		return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
	}
</script>

{#if hasAnySignal && intel}
	<section class="re-intel surface" aria-label="Real Estate Intelligence">
		{#if intel.aiSynthesis}
			<p class="re-ai-line">
				<span class="re-ai-dot" aria-hidden="true">✦</span>
				<span>{intel.aiSynthesis}</span>
			</p>
		{/if}

		{#if intel.cmbs}
			{@const c = intel.cmbs}
			<div class="cmbs-block" data-cite="sec_cmbs">
				<div class="cb-head">
					<div>
						<span class="cb-kicker">SEC EDGAR CMBS · {c.trustName}</span>
						<div class="cb-sub">
							Filed {fmtShortDate(c.filingDate)}{#if c.netRentableSqft}{' · '}{numFmt(c.netRentableSqft)} rentable sq ft{/if}{#if c.primaryServicer}{' · Servicer: '}{c.primaryServicer}{/if}
						</div>
					</div>
					<div class="cb-right">
						{#if c.inSpecialServicing}
							<span class="cb-pill tone-hot">Special Servicing</span>
						{:else if c.isWatchlistOrDistressed}
							<span class="cb-pill tone-warn">Watchlist / Low Coverage</span>
						{:else}
							<span class="cb-pill tone-ok">Current</span>
						{/if}
						<a href={c.secUrl} target="_blank" rel="noopener noreferrer" class="cb-sec-link">
							SEC Filing ↗
						</a>
					</div>
				</div>

				<div class="cb-kpis">
					<div class="cb-kpi">
						<span class="k-lbl">Occupancy</span>
						<strong class:warn={c.mostRecentOccupancyPct != null && c.mostRecentOccupancyPct < 80}>
							{#if c.occupancyAtSecuritizationPct != null && c.mostRecentOccupancyPct != null && Math.round(c.occupancyAtSecuritizationPct) !== Math.round(c.mostRecentOccupancyPct)}
								{Math.round(c.occupancyAtSecuritizationPct)}% → {Math.round(c.mostRecentOccupancyPct)}%
							{:else if c.mostRecentOccupancyPct != null}
								{Math.round(c.mostRecentOccupancyPct)}%
							{:else if c.occupancyAtSecuritizationPct != null}
								{Math.round(c.occupancyAtSecuritizationPct)}%
							{:else}
								—
							{/if}
						</strong>
						<small>Physical occupancy</small>
					</div>

					<div class="cb-kpi">
						<span class="k-lbl">DSCR (NOI)</span>
						<strong class:warn={c.mostRecentDscr != null && c.mostRecentDscr < 1.2}>
							{c.mostRecentDscr != null ? `${c.mostRecentDscr.toFixed(2)}x` : c.dscrAtSecuritization != null ? `${c.dscrAtSecuritization.toFixed(2)}x` : '—'}
						</strong>
						<small>
							{#if c.dscrAtSecuritization != null && c.mostRecentDscr != null}
								Was {c.dscrAtSecuritization.toFixed(2)}x at orig.
							{:else}
								Debt service coverage
							{/if}
						</small>
					</div>

					<div class="cb-kpi">
						<span class="k-lbl">Maturity &amp; Rate</span>
						<strong>{c.maturityDate ? fmtShortDate(c.maturityDate) : '—'}</strong>
						<small>
							{#if c.interestRatePct != null}{c.interestRatePct.toFixed(2)}%{/if}{#if c.isInterestOnly}{' · Interest-only'}{/if}
						</small>
					</div>

					<div class="cb-kpi">
						<span class="k-lbl">Appraisal &amp; NOI</span>
						<strong>
							{c.mostRecentValuation
								? formatCompactMoney(c.mostRecentValuation)
								: c.valuationAtSecuritization
									? formatCompactMoney(c.valuationAtSecuritization)
									: '—'}
						</strong>
						<small>
							{#if c.mostRecentNoi}
								NOI {formatCompactMoney(c.mostRecentNoi)}{c.financialsPeriodEnd ? ` (thru ${fmtShortDate(c.financialsPeriodEnd)})` : ''}
							{:else if c.noiAtSecuritization}
								Orig. NOI {formatCompactMoney(c.noiAtSecuritization)}
							{:else}
								CMBS securitization
							{/if}
						</small>
					</div>
				</div>

				{#if c.topTenants.length > 0}
					<div class="cb-tenants">
						<span class="cb-t-kicker">Top Commercial Tenants (SEC Lease Roll)</span>
						<div class="cb-t-list">
							{#each c.topTenants as t (t.name)}
								<div class="cb-t-chip">
									<strong>{t.name}</strong>
									<span>
										{#if t.sqft}{numFmt(t.sqft)} sq ft{/if}{#if t.sqft && t.leaseExpiration}{' · '}{/if}{#if t.leaseExpiration}exp. {t.leaseExpiration.slice(0, 4)}{/if}
									</span>
								</div>
							{/each}
						</div>
					</div>
				{/if}
			</div>
		{/if}

		{#if intel.assemblage}
			<div class="signal-row tone-assemblage">
				<span class="sr-badge">Assemblage</span>
				<div class="sr-body">
					<span class="sr-text">{intel.assemblage.summaryLine}</span>
					<div class="sr-links">
						{#each intel.assemblage.adjacentLots.slice(0, 4) as lot (lot.bbl)}
							<a
								href={lot.href}
								class="sr-lot-link"
								onmouseenter={() => warmBuilding(lot.bbl)}
							>
								{lot.address}{#if lot.unusedFarSqft >= 2000}{' '}({numFmt(lot.unusedFarSqft)} sf air rights){/if} →
							</a>
						{/each}
					</div>
				</div>
			</div>
		{/if}

		{#if intel.hpdAep}
			<div class="signal-row" class:tone-hot={intel.hpdAep.isActive}>
				<span class="sr-badge">{intel.hpdAep.isActive ? 'HPD AEP Active' : 'Prior HPD AEP'}</span>
				<div class="sr-body">
					<span class="sr-text">
						NYC HPD Alternative Enforcement Program ({intel.hpdAep.status}){#if intel.hpdAep.startDate}{' · entered '}{fmtShortDate(intel.hpdAep.startDate)}{/if}{#if intel.hpdAep.bcViolationsAtStart}{' · '}{intel.hpdAep.bcViolationsAtStart} B/C violations at selection{/if}
					</span>
				</div>
			</div>
		{/if}

		{#each intel.zapActions.slice(0, 2) as zap (zap.projectId)}
			<div class="signal-row">
				<span class="sr-badge">{zap.ulurpNon || 'DCP Zoning'}</span>
				<div class="sr-body">
					<span class="sr-text">
						<strong>{zap.projectName}</strong> · {zap.projectStatus}{#if zap.actions}{' · '}{zap.actions}{/if}
					</span>
					{#if zap.projectBrief}
						<span class="sr-sub">{zap.projectBrief}</span>
					{/if}
					<a href={zap.zapUrl} target="_blank" rel="noopener noreferrer" class="sr-ext">
						NYC Planning ZAP Filing ↗
					</a>
				</div>
			</div>
		{/each}

		{#if intel.airRightsTransfers.length > 0}
			<div class="signal-row">
				<span class="sr-badge">Air Rights</span>
				<div class="sr-body">
					{#each intel.airRightsTransfers.slice(0, 2) as ar (ar.documentId)}
						<span class="sr-text">
							<strong>{ar.label}</strong> ({fmtShortDate(ar.date)}){#if ar.amount}{' · '}{formatCompactMoney(ar.amount)}{/if}{#if ar.counterparty}{' · '}{ar.counterparty}{/if}
						</span>
					{/each}
				</div>
			</div>
		{/if}

		{#if intel.majorFilings.length > 0}
			<div class="signal-row">
				<span class="sr-badge">
					{intel.majorFilings[0].isConversionCandidate
						? 'Conversion Filing'
						: intel.majorFilings[0].isNewBuildingOrDemo
							? intel.majorFilings[0].jobType
							: 'Interior Fit-Out'}
				</span>
				<div class="sr-body">
					{#each intel.majorFilings.slice(0, 3) as f (f.jobFilingNumber)}
						<span class="sr-text">
							<strong>{f.isConversionCandidate ? 'Commercial → Resi Conversion' : f.jobType}</strong>
							{#if f.workOnFloor}{' · Fl '}{f.workOnFloor}{/if}
							{#if f.estimatedCost}{' · Est. '}{formatCompactMoney(f.estimatedCost)}{/if}
							{#if f.proposedDwellingUnits && f.proposedDwellingUnits > 0}{' · '}{f.proposedDwellingUnits} proposed units{/if}
							{' · '}{fmtShortDate(f.filingDate)} ({f.filingStatus})
						</span>
					{/each}
				</div>
			</div>
		{/if}

		{#if intel.affordableHousing}
			{@const aff = intel.affordableHousing}
			<div class="signal-row">
				<span class="sr-badge">Affordable Units</span>
				<div class="sr-body">
					<span class="sr-text">
						<strong>{numFmt(aff.affordableUnits)} affordable units</strong>{#if aff.totalUnits > aff.affordableUnits}{' of '}{numFmt(aff.totalUnits)} total{/if}{#if aff.constructionType}{' · '}{aff.constructionType}{/if}{#if aff.extendedAffordability}{' · Extended affordability'}{/if}
					</span>
				</div>
			</div>
		{/if}

		{#if intel.pops}
			<div class="signal-row">
				<span class="sr-badge">NYC POPS</span>
				<div class="sr-body">
					<span class="sr-text">
						Privately Owned Public Space · <strong>{intel.pops.publicSpaceType}</strong>{#if intel.pops.sizeRequired}{' · '}{intel.pops.sizeRequired}{/if}{#if intel.pops.hoursRequired}{' · Open '}{intel.pops.hoursRequired}{/if}
					</span>
					{#if intel.pops.amenitiesRequired}
						<span class="sr-sub">Required amenities: {intel.pops.amenitiesRequired}</span>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.re-intel {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 15px 18px;
		border-radius: 12px;
		background: #fff;
		border: 1px solid rgba(23, 23, 23, 0.1);
		margin-bottom: 14px;
	}
	.re-ai-line {
		margin: 0;
		padding: 9px 12px;
		border-radius: 8px;
		background: #faf7f2;
		border-left: 3px solid #d97706;
		font-size: 13.5px;
		line-height: 1.48;
		color: #292524;
		display: flex;
		align-items: flex-start;
		gap: 8px;
	}
	.re-ai-dot {
		color: #d97706;
		font-size: 12px;
		margin-top: 2px;
		flex-shrink: 0;
	}
	.cmbs-block {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.cb-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	.cb-kicker {
		display: block;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: #57534e;
	}
	.cb-sub {
		font-size: 12px;
		color: #78716c;
		margin-top: 2px;
	}
	.cb-right {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.cb-pill {
		font-size: 11.5px;
		font-weight: 650;
		padding: 3px 9px;
		border-radius: 999px;
	}
	.cb-pill.tone-ok {
		background: #ecfdf5;
		color: #166534;
	}
	.cb-pill.tone-warn {
		background: #fffbeb;
		color: #b45309;
	}
	.cb-pill.tone-hot {
		background: #fef2f2;
		color: #b91c1c;
	}
	.cb-sec-link {
		font-size: 12px;
		font-weight: 600;
		color: #1d4ed8;
		text-decoration: none;
	}
	.cb-sec-link:hover {
		text-decoration: underline;
	}
	.cb-kpis {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 10px;
	}
	.cb-kpi {
		padding: 10px 12px;
		border-radius: 9px;
		background: #faf9f6;
		border: 1px solid rgba(23, 23, 23, 0.07);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.k-lbl {
		font-size: 11px;
		color: #78716c;
		font-weight: 600;
	}
	.cb-kpi strong {
		font-size: 16px;
		font-weight: 700;
		color: #171717;
		font-variant-numeric: tabular-nums;
	}
	.cb-kpi strong.warn {
		color: #b45309;
	}
	.cb-kpi small {
		font-size: 11.5px;
		color: #78716c;
	}
	.cb-tenants {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.cb-t-kicker {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.04em;
		color: #57534e;
		text-transform: uppercase;
	}
	.cb-t-list {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.cb-t-chip {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 6px 10px;
		border-radius: 8px;
		background: #f5f4f0;
		font-size: 12.5px;
	}
	.cb-t-chip strong {
		color: #171717;
		font-weight: 650;
	}
	.cb-t-chip span {
		color: #57534e;
		font-size: 12px;
	}
	.signal-row {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding-top: 10px;
		border-top: 1px solid rgba(23, 23, 23, 0.08);
	}
	.signal-row:first-child {
		padding-top: 0;
		border-top: none;
	}
	.signal-row.tone-assemblage {
		padding: 10px 12px;
		border-radius: 9px;
		border: 1px solid rgba(180, 83, 9, 0.2);
		background: #fffdf7;
	}
	.signal-row.tone-hot {
		padding: 10px 12px;
		border-radius: 9px;
		border: 1px solid rgba(185, 28, 28, 0.22);
		background: #fef7f7;
	}
	.sr-badge {
		font-size: 11px;
		font-weight: 700;
		padding: 3px 8px;
		border-radius: 999px;
		background: #f1efe9;
		color: #292524;
		white-space: nowrap;
		flex-shrink: 0;
		margin-top: 1px;
	}
	.tone-hot .sr-badge {
		background: #fee2e2;
		color: #b91c1c;
	}
	.tone-assemblage .sr-badge {
		background: #fef3c7;
		color: #92400e;
	}
	.sr-body {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.sr-text {
		font-size: 13px;
		line-height: 1.45;
		color: #1c1917;
	}
	.sr-sub {
		font-size: 12px;
		line-height: 1.45;
		color: #57534e;
	}
	.sr-links {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin-top: 2px;
	}
	.sr-lot-link,
	.sr-ext {
		font-size: 12px;
		font-weight: 600;
		color: #1d4ed8;
		text-decoration: none;
		width: fit-content;
	}
	.sr-lot-link:hover,
	.sr-ext:hover {
		text-decoration: underline;
	}
	@media (max-width: 720px) {
		.cb-kpis {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.signal-row {
			flex-direction: column;
			gap: 6px;
		}
	}
</style>
