import { browser } from '$app/environment';
import type { LayoutLoad } from './$types';
import type { ClustersFile } from '$lib/types';
import { liveSignals } from '$lib/liveSignals.svelte';

let cachedRootClustersMeta: ClustersFile | null = null;

export const load: LayoutLoad = async ({ fetch }) => {
	// Client-side: reuse lightweight cluster metadata once fetched (0ms across route transitions)
	// and kick off live openings/closings/listings signals off the critical rendering path.
	if (browser) {
		liveSignals.ensureAll(fetch);
		if (cachedRootClustersMeta) {
			return { clustersData: cachedRootClustersMeta };
		}
	}

	const clustersRes = await fetch('/data/nyc-clusters-meta.json');
	const clustersData: ClustersFile = await clustersRes.json();

	if (browser) cachedRootClustersMeta = clustersData;
	return { clustersData };
};
