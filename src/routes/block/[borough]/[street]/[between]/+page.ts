import { error } from '@sveltejs/kit';
import { browser } from '$app/environment';
import {
	blockLotsClientCache,
	getBlockCivicIndex,
	getClusterShard,
	rememberBlockRoute,
	resolveBlockRouteClient
} from '$lib/clientCache';
import { getSingleClusterCorridorContext } from '$lib/staticDataCache';
import type { PageLoad } from './$types';
import type { BlockLotsResponse, ClusterShard } from '$lib/types';
import type { BlockCivicInfo } from '$lib/blockCivic';

export const load: PageLoad = async ({ params, fetch }) => {
	let target = browser
		? resolveBlockRouteClient(params.borough, params.street, params.between)
		: null;

	if (!target) {
		const res = await fetch(
			`/api/resolve-route?borough=${encodeURIComponent(params.borough)}&street=${encodeURIComponent(params.street)}&between=${encodeURIComponent(params.between)}`
		);
		if (!res.ok) {
			throw error(404, `Block "${params.street} (${params.between})" not found`);
		}
		const resolved = (await res.json()) as {
			found?: boolean;
			cid?: string;
			sid?: string;
			borough?: string;
			streetName?: string;
			between?: string;
		};
		if (!resolved?.found || !resolved.cid || !resolved.sid) {
			throw error(404, `Block "${params.street} (${params.between})" not found`);
		}
		target = { cid: resolved.cid, sid: resolved.sid };
		if (browser) {
			rememberBlockRoute(
				resolved.borough || params.borough,
				resolved.streetName || params.street,
				resolved.between || params.between,
				resolved.cid,
				resolved.sid
			);
		}
	}

	const { cid, sid } = target;
	const lotsKey = `${cid}:${sid}`;
	const cachedLots = browser ? blockLotsClientCache.get(lotsKey) : null;

	if (browser) {
		const [shard, civicIndex, corridorContext] = await Promise.all([
			getClusterShard(cid, fetch),
			getBlockCivicIndex(fetch),
			getSingleClusterCorridorContext(cid, fetch)
		]);
		if (!shard) throw error(404, `Cluster "${cid}" not found`);
		const segment = shard.segmentDetails[sid];
		if (!segment) throw error(404, `Block "${sid}" not found`);
		const blockCivic: BlockCivicInfo | null = civicIndex?.bySegment?.[sid] ?? null;
		return { shard, segment, lotsData: cachedLots, blockCivic, corridorContext };
	}

	const [shard, lotsRes, civicIndex, corridorContext] = await Promise.all([
		fetch(`/data/clusters/${cid}.json`).then((r) =>
			r.ok ? (r.json() as Promise<ClusterShard>) : null
		),
		fetch(
			`/api/block-lots?cluster=${encodeURIComponent(cid)}&segment=${encodeURIComponent(sid)}`
		).catch(() => null),
		getBlockCivicIndex(fetch),
		getSingleClusterCorridorContext(cid, fetch)
	]);

	if (!shard) throw error(404, `Cluster "${cid}" not found`);
	const segment = shard.segmentDetails[sid];
	if (!segment) throw error(404, `Block "${sid}" not found`);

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

	const blockCivic: BlockCivicInfo | null = civicIndex?.bySegment?.[sid] ?? null;
	return { shard, segment, lotsData, blockCivic, corridorContext };
};
