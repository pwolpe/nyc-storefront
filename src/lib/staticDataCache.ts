import type { ClustersFile, ComptrollerSummary, CorridorContextFile } from './types';

let cachedFullClusters: ClustersFile | null = null;
let cachedComptroller: ComptrollerSummary | null = null;
let cachedCorridorContext: CorridorContextFile | null = null;

export async function getFullClustersData(
	fetchFn: typeof fetch
): Promise<ClustersFile> {
	if (cachedFullClusters) return cachedFullClusters;
	const res = await fetchFn('/data/nyc-clusters.json');
	const data = (await res.json()) as ClustersFile;
	cachedFullClusters = data;
	return data;
}

export async function getComptrollerSummary(
	fetchFn: typeof fetch
): Promise<ComptrollerSummary | null> {
	if (cachedComptroller) return cachedComptroller;
	const res = await fetchFn('/data/comptroller-summary.json');
	if (!res.ok) return null;
	const data = (await res.json()) as ComptrollerSummary;
	cachedComptroller = data;
	return data;
}

export async function getFullCorridorContext(
	fetchFn: typeof fetch
): Promise<CorridorContextFile | null> {
	if (cachedCorridorContext) return cachedCorridorContext;
	const res = await fetchFn('/data/nyc-corridor-context.json');
	if (!res.ok) return null;
	const data = (await res.json()) as CorridorContextFile;
	cachedCorridorContext = data;
	return data;
}

/**
 * Returns a tiny single-cluster slice of CorridorContextFile (~1.5 KB instead of 466 KB)
 * so /building, /block, and /cluster SSR HTML never embeds all 349 clusters' corridor data.
 */
export async function getSingleClusterCorridorContext(
	clusterId: string,
	fetchFn: typeof fetch
): Promise<CorridorContextFile | null> {
	const full = await getFullCorridorContext(fetchFn);
	if (!full) return null;
	const entry = full.byCluster?.[clusterId];
	return {
		generatedAt: full.generatedAt,
		mtaLatestMonth: full.mtaLatestMonth,
		mtaWindowLabel: full.mtaWindowLabel,
		bidSummary: {
			...full.bidSummary,
			topBids: []
		},
		transitRecoveryTiers: [],
		byCluster: entry ? { [clusterId]: entry } : {}
	};
}
