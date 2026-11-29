import { error } from '@sveltejs/kit';
import { browser } from '$app/environment';
import { getClusterShard } from '$lib/clientCache';
import type { PageLoad } from './$types';
import type { ClusterShard } from '$lib/types';

export const load: PageLoad = async ({ params, fetch }) => {
	const shard = browser
		? await getClusterShard(params.id, fetch)
		: await fetch(`/data/clusters/${params.id}.json`).then((r) =>
				r.ok ? (r.json() as Promise<ClusterShard>) : null
			);
	if (!shard) throw error(404, `Cluster "${params.id}" not found`);
	return { shard };
};
