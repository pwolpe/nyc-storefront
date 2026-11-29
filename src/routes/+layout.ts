import { browser } from '$app/environment';
import type { LayoutLoad } from './$types';
import type { ClustersFile, ComptrollerSummary } from '$lib/types';
import { liveSignals } from '$lib/liveSignals.svelte';

let cachedRootData: {
	clustersData: ClustersFile;
	comptroller: ComptrollerSummary | null;
} | null = null;

export const load: LayoutLoad = async ({ fetch }) => {
	// Client-side: reuse root clusters + comptroller once fetched (0ms across route transitions)
	// and kick off openings + live-reconciliations off the critical rendering path.
	if (browser) {
		liveSignals.ensureAll(fetch);
		if (cachedRootData) {
			return cachedRootData;
		}
	}

	const [clustersRes, comptrollerRes] = await Promise.all([
		fetch('/data/nyc-clusters.json'),
		fetch('/data/comptroller-summary.json')
	]);
	const clustersData: ClustersFile = await clustersRes.json();
	const comptroller: ComptrollerSummary | null = comptrollerRes.ok
		? await comptrollerRes.json()
		: null;

	const out = { clustersData, comptroller };
	if (browser) cachedRootData = out;
	return out;
};
