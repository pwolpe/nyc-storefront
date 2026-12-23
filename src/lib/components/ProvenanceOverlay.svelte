<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { TRUST_TIER_META } from '$lib/dataSources';
	import { resolveCitationForElement, type ResolvedCitation } from '$lib/cite';

	const COLD_HOVER_MS = 540;
	const WARM_HOVER_MS = 180;
	const WARM_WINDOW_MS = 450;
	const CLOSE_GRACE_MS = 220;
	const DOUBLE_TAP_MS = 340;

	let open = $state(false);
	let pinned = $state(false);
	let citation = $state<ResolvedCitation | null>(null);
	let anchorEl = $state<Element | null>(null);
	let cardEl = $state<HTMLDivElement | null>(null);
	let pos = $state<{ top: number; left: number; placement: 'above' | 'below' }>({
		top: 0,
		left: 0,
		placement: 'above'
	});

	let hoverTimer: ReturnType<typeof setTimeout> | null = null;
	let closeTimer: ReturnType<typeof setTimeout> | null = null;
	let lastClosedAt = 0;
	let hoveringCard = false;
	let pendingTarget: Element | null = null;
	let scrollStartY = 0;

	// Touch double-tap tracking
	let lastTouchTarget: Element | null = null;
	let lastTouchAt = 0;

	function clearTimers() {
		if (hoverTimer) {
			clearTimeout(hoverTimer);
			hoverTimer = null;
		}
		if (closeTimer) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
	}

	function hideCard(immediate = false) {
		clearTimers();
		pendingTarget = null;
		if (immediate) {
			open = false;
			pinned = false;
			citation = null;
			anchorEl = null;
			lastClosedAt = Date.now();
			return;
		}
		closeTimer = setTimeout(() => {
			if (hoveringCard || pinned) return;
			open = false;
			citation = null;
			anchorEl = null;
			lastClosedAt = Date.now();
		}, CLOSE_GRACE_MS);
	}

	function computePosition(target: Element) {
		const rect = target.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const cardWidth = Math.min(308, vw - 24);
		const estHeight = cardEl?.offsetHeight || 156;
		const gap = 10;

		const spaceAbove = rect.top;
		const spaceBelow = vh - rect.bottom;
		const placement: 'above' | 'below' =
			spaceAbove >= estHeight + gap || spaceAbove >= spaceBelow ? 'above' : 'below';

		let top = placement === 'above' ? rect.top - estHeight - gap : rect.bottom + gap;
		top = Math.max(12, Math.min(vh - estHeight - 12, top));

		let left = rect.left + rect.width / 2 - cardWidth / 2;
		left = Math.max(12, Math.min(vw - cardWidth - 12, left));

		pos = { top: Math.round(top), left: Math.round(left), placement };
	}

	function showForElement(target: Element, pin = false) {
		const resolved = resolveCitationForElement(target);
		if (!resolved) return;
		clearTimers();
		citation = resolved;
		anchorEl = target;
		pinned = pin;
		open = true;
		scrollStartY = window.scrollY;
		computePosition(target);
		// Recompute once rendered so exact card height is used for crisp above/below placement
		requestAnimationFrame(() => {
			if (open && anchorEl === target) {
				computePosition(target);
			}
		});
	}

	function findCiteTarget(node: EventTarget | null): Element | null {
		if (!(node instanceof Element)) return null;
		return node.closest('[data-cite]');
	}

	afterNavigate(() => {
		hideCard(true);
	});

	onMount(() => {
		const onPointerOver = (e: PointerEvent) => {
			if (e.pointerType !== 'mouse') return;
			const target = findCiteTarget(e.target);
			if (!target) return;
			if (target === anchorEl && open) {
				if (closeTimer) {
					clearTimeout(closeTimer);
					closeTimer = null;
				}
				return;
			}
			if (pinned) return;

			pendingTarget = target;
			if (hoverTimer) clearTimeout(hoverTimer);
			const isWarm = open || Date.now() - lastClosedAt < WARM_WINDOW_MS;
			const delay = isWarm ? WARM_HOVER_MS : COLD_HOVER_MS;
			hoverTimer = setTimeout(() => {
				if (pendingTarget === target) {
					showForElement(target, false);
				}
			}, delay);
		};

		const onPointerOut = (e: PointerEvent) => {
			if (e.pointerType !== 'mouse') return;
			const target = findCiteTarget(e.target);
			if (!target) return;
			const nextTarget = findCiteTarget(e.relatedTarget);
			if (nextTarget === target) return;

			if (pendingTarget === target) {
				pendingTarget = null;
				if (hoverTimer) {
					clearTimeout(hoverTimer);
					hoverTimer = null;
				}
			}
			if (open && anchorEl === target && !pinned) {
				hideCard(false);
			}
		};

		const onDblClick = (e: MouseEvent) => {
			const target = findCiteTarget(e.target);
			if (!target) return;
			// Do not hijack double-click on text inputs or interactive controls
			if (target.closest('input, textarea, select')) return;
			// If clicking inside a link/button, let normal navigation win unless user double-clicked non-link datum
			const interactive = (e.target as Element | null)?.closest('a, button');
			if (interactive && !interactive.hasAttribute('data-cite')) return;
			showForElement(target, true);
		};

		const onPointerUp = (e: PointerEvent) => {
			if (e.pointerType !== 'touch') return;
			const target = findCiteTarget(e.target);
			if (!target) return;
			const now = Date.now();
			if (lastTouchTarget === target && now - lastTouchAt < DOUBLE_TAP_MS) {
				lastTouchTarget = null;
				lastTouchAt = 0;
				showForElement(target, true);
			} else {
				lastTouchTarget = target;
				lastTouchAt = now;
			}
		};

		const onPointerDown = (e: PointerEvent) => {
			if (!open) return;
			const node = e.target as Node | null;
			if (cardEl && node && cardEl.contains(node)) return;
			if (anchorEl && node && anchorEl.contains(node)) return;
			hideCard(true);
		};

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && open) {
				hideCard(true);
			}
		};

		const onScroll = () => {
			if (!open) return;
			if (Math.abs(window.scrollY - scrollStartY) > 40) {
				hideCard(true);
			} else if (anchorEl) {
				computePosition(anchorEl);
			}
		};

		const onResize = () => {
			if (open && anchorEl) computePosition(anchorEl);
		};

		document.addEventListener('pointerover', onPointerOver, { passive: true });
		document.addEventListener('pointerout', onPointerOut, { passive: true });
		document.addEventListener('dblclick', onDblClick);
		document.addEventListener('pointerup', onPointerUp, { passive: true });
		document.addEventListener('pointerdown', onPointerDown, { passive: true });
		document.addEventListener('keydown', onKeyDown);
		window.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('resize', onResize, { passive: true });

		return () => {
			clearTimers();
			document.removeEventListener('pointerover', onPointerOver);
			document.removeEventListener('pointerout', onPointerOut);
			document.removeEventListener('dblclick', onDblClick);
			document.removeEventListener('pointerup', onPointerUp);
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('scroll', onScroll);
			window.removeEventListener('resize', onResize);
		};
	});

	const tierMeta = $derived(
		citation ? TRUST_TIER_META[citation.primary.trustTier] : TRUST_TIER_META.official_record
	);
</script>

{#if open && citation}
	<div
		bind:this={cardEl}
		class="prov-card surface-float"
		class:prov-above={pos.placement === 'above'}
		class:prov-below={pos.placement === 'below'}
		style="top: {pos.top}px; left: {pos.left}px;"
		role="dialog"
		tabindex="-1"
		aria-label="Data source provenance"
		onmouseenter={() => {
			hoveringCard = true;
			if (closeTimer) {
				clearTimeout(closeTimer);
				closeTimer = null;
			}
		}}
		onmouseleave={() => {
			hoveringCard = false;
			if (!pinned) hideCard(false);
		}}
	>
		<div class="prov-head">
			<span class="prov-tier">
				<span class="prov-dot" style="background: {tierMeta.dotColor};"></span>
				{tierMeta.label}
			</span>
			{#if citation.asOf || citation.primary.cadence}
				<span class="prov-cadence">{citation.asOf || citation.primary.cadence}</span>
			{/if}
		</div>

		<div class="prov-name">{citation.primary.name}</div>
		<div class="prov-agency">
			{citation.primary.agency}{#if citation.primary.datasetId}
				<span class="prov-id">· {citation.primary.datasetId}</span>
			{/if}
		</div>

		{#if citation.sources.length > 1}
			<div class="prov-multi">
				{#each citation.sources.slice(1) as extra}
					<span class="prov-pill">+ {extra.shortName}</span>
				{/each}
			</div>
		{/if}

		{#if citation.field}
			<div class="prov-row">
				<span class="prov-k">Field</span>
				<span class="prov-v prov-mono">{citation.field}</span>
			</div>
		{/if}

		{#if citation.detail}
			<div class="prov-detail">{citation.detail}</div>
		{/if}

		{#if citation.formula}
			<div class="prov-formula">{citation.formula}</div>
		{/if}

		{#if citation.caveat}
			<div class="prov-caveat">{citation.caveat}</div>
		{/if}

		<div class="prov-foot">
			{#if citation.href}
				<a
					class="prov-link"
					href={citation.href}
					target="_blank"
					rel="noopener noreferrer"
					onclick={() => hideCard(true)}
				>{citation.hrefLabel}</a>
			{:else}
				<span></span>
			{/if}
			<a
				class="prov-about"
				href={citation.primary.aboutGroup ? `/about#source-${citation.primary.id}` : '/about#sources'}
				onclick={() => hideCard(true)}
			>All datasets →</a>
		</div>
	</div>
{/if}

<style>
	.prov-card {
		position: fixed;
		z-index: 9500;
		width: min(308px, calc(100vw - 24px));
		padding: 11px 13px 10px;
		color: var(--ink);
		font-family: var(--font-body);
		font-size: 12px;
		line-height: 1.42;
		pointer-events: auto;
		animation: prov-in 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	@keyframes prov-in {
		from {
			opacity: 0;
			transform: translateY(3px) scale(0.985);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.prov-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 5px;
	}

	.prov-tier {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
	}

	.prov-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.prov-cadence {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted-light);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 128px;
	}

	.prov-name {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
		letter-spacing: -0.01em;
		line-height: 1.28;
	}

	.prov-agency {
		font-size: 11px;
		color: var(--muted);
		margin-top: 1px;
	}

	.prov-id {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted-light);
		margin-left: 3px;
	}

	.prov-multi {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 6px;
	}

	.prov-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.prov-row {
		display: flex;
		align-items: baseline;
		gap: 6px;
		margin-top: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--rule);
	}

	.prov-k {
		font-family: var(--font-mono);
		font-size: 9.5px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted-light);
		flex-shrink: 0;
	}

	.prov-v {
		font-size: 11px;
		color: var(--ink-soft);
	}

	.prov-mono {
		font-family: var(--font-mono);
		font-size: 10.5px;
	}

	.prov-detail {
		margin-top: 5px;
		font-size: 11.5px;
		color: var(--ink-soft);
	}

	.prov-formula {
		margin-top: 5px;
		padding: 5px 7px;
		border-radius: 5px;
		background: var(--page);
		border: 1px solid var(--rule);
		font-size: 11px;
		color: var(--ink-soft);
	}

	.prov-caveat {
		margin-top: 5px;
		font-size: 10.5px;
		color: var(--muted);
		line-height: 1.38;
	}

	.prov-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-top: 8px;
		padding-top: 7px;
		border-top: 1px solid var(--rule);
		font-family: var(--font-mono);
		font-size: 10.5px;
	}

	.prov-link {
		color: var(--ink);
		font-weight: 500;
		text-decoration: none;
	}

	.prov-link:hover {
		color: var(--accent);
	}

	.prov-about {
		color: var(--muted);
		text-decoration: none;
	}

	.prov-about:hover {
		color: var(--ink);
	}
</style>
