<script lang="ts">
	import { goto } from '$app/navigation';
	import type { PageData } from './$types';
	import type { ManagingAgentSearchHit } from '$lib/types';
	import { numFmt } from '$lib/format';
	import { managingAgentHref } from '$lib/managingAgent';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();
	const cityRate = $derived(data.clustersData.meta.citywideRate);

	let query = $state('');
	let hits = $state<ManagingAgentSearchHit[]>([]);
	let loading = $state(false);
	let searchedQuery = $state('');
	let parsedQuery = $state('');
	let timer: ReturnType<typeof setTimeout> | null = null;
	let abortCtrl: AbortController | null = null;

	const FEATURED_MANAGERS = [
		{ name: 'FirstService Residential New York, Inc.', note: 'Manhattan & outer-borough co-ops & condos' },
		{ name: 'AKAM Associates, Inc.', note: 'Manhattan & Brooklyn co-ops & condos' },
		{ name: 'Douglas Elliman Property Management', note: 'Major NYC residential portfolio' },
		{ name: 'Rose Associates, Inc.', note: 'Manhattan & Brooklyn rentals & condos' },
		{ name: 'All Area Realty Services', note: 'Manhattan, Brooklyn & Queens co-ops' },
		{ name: 'WRG Property Management', note: 'Wright Realty Group · Brooklyn condos' }
	];

	async function runSearch(q: string) {
		const clean = q.trim();
		if (clean.length < 2) {
			hits = [];
			loading = false;
			searchedQuery = '';
			parsedQuery = '';
			return;
		}
		if (abortCtrl) abortCtrl.abort();
		abortCtrl = new AbortController();
		loading = true;
		try {
			const res = await fetch(`/api/manager-search?q=${encodeURIComponent(clean)}&all=1`, {
				signal: abortCtrl.signal
			});
			if (!res.ok) return;
			const parsed = (await res.json()) as {
				hits?: ManagingAgentSearchHit[];
				parsedQuery?: string;
			};
			if (!abortCtrl.signal.aborted) {
				hits = Array.isArray(parsed.hits) ? parsed.hits : [];
				searchedQuery = clean;
				parsedQuery = parsed.parsedQuery || clean;
			}
		} catch {
			// ignore aborted requests
		} finally {
			if (!abortCtrl?.signal.aborted) {
				loading = false;
			}
		}
	}

	$effect(() => {
		const q = query.trim();
		if (timer) clearTimeout(timer);
		if (q.length < 2) {
			hits = [];
			loading = false;
			searchedQuery = '';
			parsedQuery = '';
			return;
		}
		timer = setTimeout(() => {
			void runSearch(q);
		}, 180);
		return () => {
			if (timer) clearTimeout(timer);
		};
	});

	async function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		const q = query.trim();
		if (q.length < 2) return;
		if (hits.length > 0 && searchedQuery === q) {
			await goto(hits[0].href);
			return;
		}
		await runSearch(q);
		if (hits.length > 0) {
			await goto(hits[0].href);
		}
	}

	function matchLabel(hit: ManagingAgentSearchHit): string | null {
		if (hit.matchKind === 'acronym') return 'Acronym / DBA match';
		if (hit.matchKind === 'contact') return 'Principal / agent match';
		if (hit.matchKind === 'office') return 'Office address match';
		return null;
	}
</script>

<svelte:head>
	<title>NYC Managing Agent Lookup | NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="Search any NYC property management company registered with HPD by firm name, acronym, principal, or website to inspect every building in their portfolio."
	/>
	<meta property="og:url" content="https://nycstorefront.com/manager" />
	<meta property="og:title" content="NYC Managing Agent Lookup — NYC Storefront Vacancy" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="Managing Agents" />

	<main class="wrap">
		<section class="card surface">
			<span class="kicker">NYC HPD Managing Agent Lookup</span>
			<h1>Find any NYC management company</h1>
			<p class="sub">
				Search by company name, acronym, principal name, or paste a website URL (e.g.
				<code>wrightrealtygroup.nyc</code>). We match HPD Multiple Dwelling Registrations across
				spelling variants, DBA acronyms, and office addresses.
			</p>

			<form class="lookup-form" onsubmit={handleSubmit}>
				<input
					type="search"
					class="lookup-input"
					placeholder="Company name, principal, or website URL (e.g. Wright Realty Group, FirstService, AKAM)…"
					bind:value={query}
					aria-label="Search NYC managing agents"
					autocomplete="off"
				/>
				<button type="submit" class="lookup-btn" disabled={loading || query.trim().length < 2}>
					{loading ? 'Searching…' : 'Open →'}
				</button>
			</form>

			{#if loading && hits.length === 0}
				<p class="status-line">Querying NYC HPD registered managing agents…</p>
			{:else if searchedQuery && hits.length === 0}
				<div class="empty-box">
					<p class="empty-title">No HPD managing agent found for “{searchedQuery}”.</p>
					<p class="empty-note">
						Small firms sometimes register under an acronym, an LLC, or the managing broker’s personal
						name. Try searching their initials, principal’s full name, or look up one of their
						building addresses in the top search bar to see the exact HPD registration.
					</p>
				</div>
			{:else if hits.length > 0}
				<div class="results-head">
					<span>
						{numFmt(hits.length)} HPD {hits.length === 1 ? 'match' : 'matches'}
						{#if parsedQuery && parsedQuery.toLowerCase() !== searchedQuery.toLowerCase()}
							for “{parsedQuery}”
						{/if}
					</span>
				</div>
				<div class="results-list">
					{#each hits as hit (hit.rawName + (hit.zip || ''))}
						{@const badge = matchLabel(hit)}
						<a href={hit.href} class="result-row">
							<div class="r-main">
								<div class="r-title-line">
									<strong>{hit.name}</strong>
									{#if badge}
										<span class="match-pill">{badge}</span>
									{/if}
								</div>
								<div class="r-sub">
									<span>{numFmt(hit.registrationCount)} HPD {hit.registrationCount === 1 ? 'filing' : 'filings'}</span>
									{#if hit.contactName}
										<span>· {hit.contactName}</span>
									{/if}
									{#if hit.office}
										<span>· {hit.office}</span>
									{/if}
								</div>
							</div>
							<span class="r-go">View portfolio →</span>
						</a>
					{/each}
				</div>
			{/if}
		</section>

		<section class="card surface">
			<span class="kicker">Quick Examples</span>
			<div class="featured-grid">
				{#each FEATURED_MANAGERS as m (m.name)}
					<a href={managingAgentHref(m.name)} class="featured-card">
						<strong>{m.name}</strong>
						<span>{m.note}</span>
					</a>
				{/each}
			</div>
		</section>
	</main>
</div>

<style>
	.page-shell {
		min-height: 100vh;
		background: var(--bg);
	}
	.wrap {
		max-width: 860px;
		margin: 0 auto;
		padding: 24px 20px 64px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.card {
		padding: 24px 26px;
		border-radius: var(--radius-lg);
	}
	.kicker {
		display: block;
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--ink-muted);
	}
	h1 {
		margin: 5px 0 6px;
		font-size: 26px;
		font-weight: 700;
		letter-spacing: -0.025em;
		color: var(--ink);
	}
	.sub {
		margin: 0;
		font-size: 13.5px;
		line-height: 1.55;
		color: var(--ink-soft);
	}
	.sub code {
		font-family: var(--font-mono);
		font-size: 12px;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--bg-soft);
		border: 1px solid var(--line);
		color: var(--ink);
	}
	.lookup-form {
		margin-top: 16px;
		display: flex;
		gap: 8px;
	}
	.lookup-input {
		flex: 1;
		min-width: 0;
		padding: 10px 13px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--line-strong);
		background: var(--surface);
		color: var(--ink);
		font-size: 14px;
		outline: none;
	}
	.lookup-input:focus {
		border-color: var(--ink);
	}
	.lookup-btn {
		padding: 10px 16px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--ink);
		background: var(--ink);
		color: #fff;
		font-family: var(--font-mono);
		font-size: 12.5px;
		font-weight: 600;
		cursor: pointer;
		flex: none;
	}
	.lookup-btn:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.status-line {
		margin: 14px 0 0;
		font-family: var(--font-mono);
		font-size: 12px;
		color: var(--ink-muted);
	}
	.empty-box {
		margin-top: 14px;
		padding: 14px 16px;
		border-radius: var(--radius-md);
		background: var(--bg-soft);
		border: 1px solid var(--line);
	}
	.empty-title {
		margin: 0 0 4px;
		font-size: 13.5px;
		font-weight: 600;
		color: var(--ink);
	}
	.empty-note {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.5;
		color: var(--ink-soft);
	}
	.results-head {
		margin-top: 14px;
		padding-bottom: 6px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink-muted);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}
	.results-list {
		display: flex;
		flex-direction: column;
	}
	.result-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 12px 10px;
		border-top: 1px solid var(--line);
		text-decoration: none;
		color: var(--ink);
		border-radius: var(--radius-sm);
		transition: background 0.12s ease;
	}
	.result-row:hover {
		background: var(--bg-soft);
	}
	.r-main {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.r-title-line {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.r-title-line strong {
		font-size: 14.5px;
		font-weight: 600;
		color: var(--ink);
	}
	.match-pill {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 2px 7px;
		border-radius: 999px;
		background: #eff6ff;
		border: 1px solid rgba(37, 99, 235, 0.25);
		color: #1d4ed8;
	}
	.r-sub {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		font-family: var(--font-mono);
		font-size: 11.5px;
		color: var(--ink-muted);
	}
	.r-go {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 600;
		color: var(--ink);
		flex: none;
	}
	.featured-grid {
		margin-top: 12px;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
		gap: 10px;
	}
	.featured-card {
		padding: 12px 14px;
		border-radius: var(--radius-md);
		border: 1px solid var(--line);
		background: var(--bg-soft);
		text-decoration: none;
		display: flex;
		flex-direction: column;
		gap: 3px;
		transition: border-color 0.12s ease, background 0.12s ease;
	}
	.featured-card:hover {
		border-color: var(--ink);
		background: var(--surface);
	}
	.featured-card strong {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}
	.featured-card span {
		font-size: 11.5px;
		color: var(--ink-muted);
	}
	@media (max-width: 640px) {
		.card {
			padding: 18px 16px;
		}
		.lookup-form {
			flex-direction: column;
		}
		.result-row {
			flex-direction: column;
			align-items: flex-start;
		}
	}
</style>
