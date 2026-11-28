import type { ClusterShard } from './types';

export interface HoverSegmentProps {
	cid: string;
	rate: number;
}

/**
 * Compact per-cluster segment tuples stored in /data/nyc-hover-grid.json:
 * [vacancyRate, [[lng, lat], ...]] sorted ascending by rate so the hottest
 * corridors always render cleanly on top at intersections.
 */
export type CompactHoverSegment = [number, [number, number][]];
export type CompactHoverGrid = Record<string, CompactHoverSegment[]>;

export const EMPTY_HOVER_SEGMENTS: GeoJSON.FeatureCollection<GeoJSON.LineString, HoverSegmentProps> =
	{
		type: 'FeatureCollection',
		features: []
	};

/**
 * Extracts boundary-accurate, street-aligned segment tuples for a single cluster shard.
 * Dividing border streets are filtered to storefronts belonging to this cluster so
 * neighboring vacancies never bleed across cluster boundaries.
 */
export function buildCompactHoverEntries(shard: ClusterShard): CompactHoverSegment[] {
	const clusterId = shard.cluster.id;
	const entries: CompactHoverSegment[] = [];

	for (const seg of shard.segments) {
		if (!seg.line || seg.line.length < 2) continue;
		const det = shard.segmentDetails?.[seg.id];
		const storefronts = det?.storefronts ?? [];

		let ownVacant = seg.vacant;
		let ownTotal = seg.total;
		let ownRate = seg.rate;

		if (seg.isDividing && storefronts.length > 0) {
			let v = 0;
			let t = 0;
			for (const sf of storefronts) {
				if (!sf.clusterId || sf.clusterId === clusterId) {
					t++;
					if (sf.vacant) v++;
				}
			}
			ownVacant = v;
			ownTotal = t;
			ownRate = t > 0 ? v / t : 0;
		}

		if (ownTotal <= 0) continue;

		const rate = ownVacant > 0 ? Math.max(0.001, Math.round(ownRate * 1000) / 1000) : 0;
		const pts: [number, number][] = seg.line.map(([lng, lat]) => [
			Math.round(lng * 1e5) / 1e5,
			Math.round(lat * 1e5) / 1e5
		]);
		entries.push([rate, pts]);
	}

	entries.sort((a, b) => a[0] - b[0]);
	return entries;
}

/**
 * Converts the compact citywide hover grid into a single GeoJSON FeatureCollection
 * uploaded once to MapLibre's GPU so hovering any cluster is a 0ms filter swap.
 */
export function hoverGridToGeoJSON(
	grid: CompactHoverGrid
): GeoJSON.FeatureCollection<GeoJSON.LineString, HoverSegmentProps> {
	const features: GeoJSON.Feature<GeoJSON.LineString, HoverSegmentProps>[] = [];
	for (const [cid, entries] of Object.entries(grid)) {
		if (!Array.isArray(entries)) continue;
		for (const [rate, coords] of entries) {
			if (!coords || coords.length < 2) continue;
			features.push({
				type: 'Feature',
				geometry: {
					type: 'LineString',
					coordinates: coords
				},
				properties: {
					cid,
					rate
				}
			});
		}
	}
	return {
		type: 'FeatureCollection',
		features
	};
}
