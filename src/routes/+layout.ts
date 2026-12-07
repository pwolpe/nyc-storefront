import { browser } from '$app/environment';
import type { LayoutLoad } from './$types';
import type { ClustersFile, ComptrollerSummary, CorridorContextFile } from '$lib/types';
import { liveSignals } from '$lib/liveSignals.svelte';

let cachedRootData: {
	clustersData: ClustersFile;
	comptroller: ComptrollerSummary | null;
	corridorContext: CorridorContextFile | null;
} | null = null;

export const load: LayoutLoad = async ({ fetch }) => {
	// Client-side: reuse root clusters + comptroller + corridor context once fetched (0ms across route transitions)
	// and kick off openings + live-reconciliations off the critical rendering path.
	if (browser) {
		liveSignals.ensureAll(fetch);
		if (cachedRootData) {
			return cachedRootData;
		}
	}

	const [clustersRes, comptrollerRes, corridorRes] = await Promise.all([
		fetch('/data/nyc-clusters.json'),
		fetch('/data/comptroller-summary.json'),
		fetch('/data/nyc-corridor-context.json')
	]);
	const clustersData: ClustersFile = await clustersRes.json();
	const comptroller: ComptrollerSummary | null = comptrollerRes.ok
		? await comptrollerRes.json()
		: null;
	const corridorContext: CorridorContextFile | null = corridorRes.ok
		? await corridorRes.json()
		: null;

	const out = { clustersData, comptroller, corridorContext };
	if (browser) cachedRootData = out;
	return out;
};
