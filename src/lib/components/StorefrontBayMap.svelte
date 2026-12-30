<script lang="ts">
	import type { FrontageBayMapModel } from '$lib/frontageBayMap';

	interface Props {
		model: FrontageBayMapModel;
		onSelectSpace: (spaceSlug: string | null, tenantName: string | null) => void;
		onJumpToLease?: () => void;
	}

	let { model, onSelectSpace, onJumpToLease }: Props = $props();

	const MEGA_LOT_THRESHOLD = 12;
	let showAllBays = $state(false);
	const isMegaLot = $derived(model.totalDoorways > MEGA_LOT_THRESHOLD);

	const isNotableBay = (bay: FrontageBayMapModel['streetGroups'][number]['bays'][number]) =>
		bay.isSelected ||
		bay.tone !== 'neutral' ||
		Boolean(bay.tenantName) ||
		Boolean(bay.secondaryNote) ||
		bay.isPrimary;

	const displayStreetGroups = $derived.by(() => {
		if (!isMegaLot || showAllBays) return model.streetGroups;
		const filtered = model.streetGroups
			.map((grp) => ({
				...grp,
				bays: grp.bays.filter(isNotableBay)
			}))
			.filter((grp) => grp.bays.length > 0);
		// If every bay happened to be neutral, keep the first row so the map never looks empty
		return filtered.length > 0 ? filtered : model.streetGroups.slice(0, 1);
	});

	const visibleBayCount = $derived(
		displayStreetGroups.reduce((sum, g) => sum + g.bays.length, 0)
	);
	const hiddenBayCount = $derived(Math.max(0, model.totalDoorways - visibleBayCount));
</script>

<section
	class="bay-map"
	aria-label="Street-level storefront bay map for this building lot"
>
	<div class="bm-head">
		<div class="bm-head-left">
			<span class="bm-kicker">
				FRONTAGE MAP · {model.totalDoorways} {model.totalDoorways === 1 ? 'DOORWAY' : 'DOORWAYS'}{#if model.streetCount > 1}{' · '}{model.streetCount} STREETS{/if}
			</span>
			{#if model.lotSizeLabel || model.retailSqftLabel}
				<span class="bm-meta">
					{#if model.lotSizeLabel}{model.lotSizeLabel}{/if}{#if model.lotSizeLabel && model.retailSqftLabel}{' · '}{/if}{#if model.retailSqftLabel}{model.retailSqftLabel}{/if}
				</span>
			{/if}
		</div>

		<div class="bm-head-right">
			{#if isMegaLot && (hiddenBayCount > 0 || showAllBays)}
				<button
					type="button"
					class="bm-expand-btn"
					aria-expanded={showAllBays}
					onclick={() => (showAllBays = !showAllBays)}
					title={showAllBays
						? 'Collapse generic unnamed commercial bays'
						: `Show ${hiddenBayCount} additional unnamed commercial bays on this superblock lot`}
				>
					{showAllBays ? 'Hide unnamed bays ▴' : `+ ${hiddenBayCount} unnamed bays ▾`}
				</button>
			{/if}
			<button
				type="button"
				role="tab"
				aria-selected={model.isWholeBuildingActive}
				class="bm-whole-btn"
				class:active={model.isWholeBuildingActive}
				onclick={() => onSelectSpace(null, null)}
				title="Show all storefronts and records on this tax lot together"
			>
				{#if model.isWholeBuildingActive}
					<i class="bm-dot is-whole" aria-hidden="true"></i>
				{/if}
				Whole building
			</button>
		</div>
	</div>

	<div class="bm-streets" role="tablist">
		{#each displayStreetGroups as grp (grp.streetKey)}
			<div class="bm-street" class:is-side={!grp.isPrimaryStreet}>
				<div class="bm-street-head">
					<span class="bm-street-name">{grp.streetLabel}</span>
					{#if grp.roleLabel}
						<span class="bm-street-role">{grp.roleLabel}</span>
					{/if}
				</div>

				<div class="bm-bays">
					{#each grp.bays as bay (bay.key)}
						<button
							type="button"
							role="tab"
							aria-selected={bay.isSelected}
							class="bm-tile tone-{bay.tone}"
							class:selected={bay.isSelected}
							onclick={() => onSelectSpace(bay.slug, bay.tenantName)}
							title="Filter page to {bay.fullAddress} ({bay.statusLine})"
						>
							<span class="bm-tile-top">
								<i class="bm-dot tone-{bay.tone}" aria-hidden="true"></i>
								<strong class="bm-door">{bay.doorLabel}</strong>
							</span>
							<span class="bm-status">{bay.statusLine}</span>
							{#if bay.secondaryNote}
								<span class="bm-sub">{bay.secondaryNote}</span>
							{/if}
						</button>
					{/each}
				</div>
			</div>
		{/each}

		{#if model.lotWideListing || model.lotWideTenants.length > 0}
			<div class="bm-street is-lotwide">
				<div class="bm-street-head">
					<span class="bm-street-name">Lot-wide</span>
					<span class="bm-street-role">Bay not specified</span>
				</div>
				<div class="bm-bays">
					{#each model.lotWideTenants as lt (lt.name)}
						<button
							type="button"
							role="tab"
							aria-selected={lt.isSelected}
							class="bm-tile tone-open"
							class:selected={lt.isSelected}
							onclick={() => onSelectSpace(null, lt.name)}
							title="Focus records on {lt.name}"
						>
							<span class="bm-tile-top">
								<i class="bm-dot tone-open" aria-hidden="true"></i>
								<strong class="bm-door">{lt.name}</strong>
							</span>
							<span class="bm-status">{lt.sub}</span>
						</button>
					{/each}

					{#if model.lotWideListing}
						<button
							type="button"
							class="bm-tile tone-lease is-listing"
							onclick={() => onJumpToLease?.()}
							title="Jump to retail lease listing details below"
						>
							<span class="bm-tile-top">
								<i class="bm-dot tone-lease" aria-hidden="true"></i>
								<strong class="bm-door">{model.lotWideListing.label}</strong>
							</span>
							<span class="bm-status">{model.lotWideListing.sub}</span>
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</section>

<style>
	.bay-map {
		margin-top: 10px;
		padding: 10px 12px 11px;
		border: 1px solid var(--rule);
		border-radius: var(--radius-md);
		background: var(--surface);
		display: flex;
		flex-direction: column;
		gap: 9px;
	}

	.bm-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.bm-head-left {
		display: flex;
		align-items: baseline;
		gap: 8px;
		flex-wrap: wrap;
	}

	.bm-kicker {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--ink-soft);
	}

	.bm-meta {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.bm-head-right {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.bm-expand-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--page);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
	}

	.bm-expand-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.bm-whole-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid var(--rule);
		background: var(--page);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-soft);
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;
	}

	.bm-whole-btn:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	.bm-whole-btn.active {
		border-color: var(--ink);
		background: var(--ink);
		color: #ffffff;
	}

	.bm-streets {
		display: flex;
		flex-wrap: wrap;
		gap: 10px 16px;
		align-items: stretch;
	}

	.bm-street {
		display: flex;
		flex-direction: column;
		gap: 5px;
		flex: 0 1 auto;
		min-width: 0;
		padding-left: 8px;
		border-left: 2px solid var(--ink);
	}

	.bm-street.is-side {
		border-left-color: #94a3b8;
	}

	.bm-street.is-lotwide {
		border-left: 2px dashed #cbd5e1;
	}

	.bm-street-head {
		display: flex;
		align-items: baseline;
		gap: 6px;
		flex-wrap: wrap;
	}

	.bm-street-name {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--ink);
	}

	.bm-street-role {
		font-size: 10.5px;
		color: var(--muted);
	}

	.bm-bays {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.bm-tile {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 6px 9px;
		min-width: 112px;
		max-width: 220px;
		border-radius: 6px;
		border: 1px solid var(--rule);
		background: var(--page);
		text-align: left;
		cursor: pointer;
		transition: border-color 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
	}

	.bm-tile:hover {
		border-color: var(--ink);
		background: var(--surface);
	}

	.bm-tile.selected {
		border-color: var(--ink);
		background: var(--surface);
		box-shadow: 0 0 0 1px var(--ink);
	}

	.bm-tile.tone-buildout {
		border-color: rgba(180, 83, 9, 0.28);
		background: #fffbeb;
	}

	.bm-tile.tone-buildout:hover,
	.bm-tile.tone-buildout.selected {
		border-color: #b45309;
	}

	.bm-tile.tone-lease {
		border-color: rgba(194, 65, 12, 0.28);
		background: #fff7ed;
	}

	.bm-tile.tone-lease:hover {
		border-color: #c2410c;
	}

	.bm-tile.tone-evicted,
	.bm-tile.tone-vacant {
		border-color: rgba(220, 38, 38, 0.25);
		background: #fef2f2;
	}

	.bm-tile.is-listing {
		max-width: 260px;
	}

	.bm-tile-top {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		max-width: 100%;
	}

	.bm-door {
		font-size: 12px;
		font-weight: 650;
		color: var(--ink);
		line-height: 1.2;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bm-status {
		font-size: 11px;
		color: var(--ink-soft);
		line-height: 1.25;
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.bm-sub {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: #92400e;
		line-height: 1.2;
	}

	.bm-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex: none;
		background: #94a3b8;
	}

	.bm-dot.is-whole {
		background: #22c55e;
	}

	.bm-dot.tone-open {
		background: #16794b;
	}

	.bm-dot.tone-buildout {
		background: #d97706;
	}

	.bm-dot.tone-lease {
		background: #ea580c;
	}

	.bm-dot.tone-evicted,
	.bm-dot.tone-vacant {
		background: #dc2626;
	}

	@media (max-width: 640px) {
		.bay-map {
			padding: 9px 10px;
		}
		.bm-tile {
			min-width: 104px;
			flex: 1 1 124px;
			max-width: none;
		}
	}
</style>
