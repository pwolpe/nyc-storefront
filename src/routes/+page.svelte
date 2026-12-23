<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import type { PageData } from './$types';
	import { parseMapLens, type MapLens } from '$lib/lens';
	import TopBar from '$lib/components/TopBar.svelte';
	import CityMap from '$lib/components/CityMap.svelte';

	let { data }: { data: PageData } = $props();

	let activeLens = $state<MapLens>(parseMapLens(page.url.searchParams.get('lens')));

	$effect(() => {
		activeLens = parseMapLens(page.url.searchParams.get('lens'));
	});

	function handleLensChange(next: MapLens) {
		activeLens = next;
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (next === 'storefronts') u.searchParams.delete('lens');
			else u.searchParams.set('lens', next);
			void goto(u, { replaceState: true, keepFocus: true, noScroll: true });
		}
	}
</script>

<svelte:head>
	<title>NYC Storefront Vacancy — Block-by-Block Street Explorer</title>
	<meta
		name="description"
		content="Interactive street-level map of NYC commercial storefront vacancies across 349 street-aligned clusters and 14,000+ city blocks."
	/>
	<meta property="og:url" content="https://nycstorefront.com/" />
	<meta property="og:title" content="NYC Storefront Vacancy — Block-by-Block Street Explorer" />
	<meta
		property="og:description"
		content="Walk every commercial block in New York City: 2019–2025 Time Machine, Landlord X-Ray, building records, and live 2026 retail activity."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta name="twitter:title" content="NYC Storefront Vacancy — Block-by-Block Street Explorer" />
	<meta
		name="twitter:description"
		content="Walk every commercial block in New York City across 349 clusters and 14,000+ blocks."
	/>
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="shell">
	<TopBar
		cityRate={data.clustersData.meta.citywideRate}
		clustersData={data.clustersData}
		lens={activeLens}
		onLensChange={handleLensChange}
	/>
	<main class="stage">
		<CityMap
			clustersData={data.clustersData}
			comptroller={data.comptroller}
			lens={activeLens}
			onLensChange={handleLensChange}
		/>
	</main>
</div>

<style>
	.shell {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		width: 100vw;
		overflow: hidden;
	}

	.stage {
		flex: 1;
		min-height: 0;
	}
</style>
