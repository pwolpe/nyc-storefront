import { error } from '@sveltejs/kit';
import { browser } from '$app/environment';
import { getClusterShard } from '$lib/clientCache';
import { getFullClustersData, getSingleClusterCorridorContext } from '$lib/staticDataCache';
import { clusterSlug, slugifyUrlPart } from '$lib/urls';
import type { PageLoad } from './$types';
import type { ClusterShard } from '$lib/types';

export const load: PageLoad = async ({ params, fetch, parent }) => {
	const { clustersData: metaClusters } = await parent();
	const cleanParam = params.id.trim();
	const normParam = slugifyUrlPart(cleanParam);
	const matched = metaClusters.clusters.features.find(
		(f) => f.properties.id === cleanParam || clusterSlug(f.properties) === normParam
	);
	const clusterId = matched?.properties.id ?? (/^c-\d+$/.test(cleanParam) ? cleanParam : '');
	if (!clusterId) throw error(404, `Cluster "${params.id}" not found`);

	const [shard, clustersData, corridorContext] = await Promise.all([
		browser
			? getClusterShard(clusterId, fetch)
			: fetch(`/data/clusters/${clusterId}.json`).then((r) =>
					r.ok ? (r.json() as Promise<ClusterShard>) : null
				),
		getFullClustersData(fetch),
		getSingleClusterCorridorContext(clusterId, fetch)
	]);
	if (!shard) throw error(404, `Cluster "${params.id}" not found`);
	return { shard, clustersData, corridorContext };
};
