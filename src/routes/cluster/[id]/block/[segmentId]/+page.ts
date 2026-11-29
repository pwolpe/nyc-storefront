import { error } from '@sveltejs/kit';
import { browser } from '$app/environment';
import { blockLotsClientCache, getClusterShard } from '$lib/clientCache';
import type { PageLoad } from './$types';
import type { BlockLotsResponse, ClusterShard } from '$lib/types';

export const load: PageLoad = async ({ params, fetch }) => {
	const lotsKey = `${params.id}:${params.segmentId}`;
	const cachedLots = browser ? blockLotsClientCache.get(lotsKey) : null;

	// Client-side navigation: enter the Block view at 0ms using the cached cluster shard
	// instead of blocking the entire transition up to 5.5s on cold MapPLUTO ArcGIS queries.
	// The page joins any in-flight hover prefetch and swaps in surveyed parcel widths seamlessly.
	if (browser) {
		const shard = await getClusterShard(params.id, fetch);
		if (!shard) throw error(404, `Cluster "${params.id}" not found`);
		const segment = shard.segmentDetails[params.segmentId];
		if (!segment) {
			throw error(404, `Block "${params.segmentId}" not found in cluster "${params.id}"`);
		}
		return { shard, segment, lotsData: cachedLots };
	}

	const [shard, lotsRes] = await Promise.all([
		fetch(`/data/clusters/${params.id}.json`).then((r) =>
			r.ok ? (r.json() as Promise<ClusterShard>) : null
		),
		fetch(
			`/api/block-lots?cluster=${encodeURIComponent(params.id)}&segment=${encodeURIComponent(params.segmentId)}`
		).catch(() => null)
	]);

	if (!shard) throw error(404, `Cluster "${params.id}" not found`);

	const segment = shard.segmentDetails[params.segmentId];
	if (!segment) {
		throw error(404, `Block "${params.segmentId}" not found in cluster "${params.id}"`);
	}

	let lotsData: BlockLotsResponse | null = null;
	if (lotsRes && lotsRes.ok) {
		try {
			const parsed: BlockLotsResponse = await lotsRes.json();
			if (parsed && parsed.segmentId === segment.id) {
				lotsData = parsed;
			}
		} catch {
			// Fall back gracefully if response isn't valid JSON
		}
	}

	return { shard, segment, lotsData };
};
