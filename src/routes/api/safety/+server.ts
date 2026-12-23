import { json } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RequestHandler } from './$types';
import { getSafetyIndex } from '$lib/server/safetyIndex';
import type { SafetyApiResponse, SafetyHotspotPointProps } from '$lib/types';

let vzCorridorsCache: GeoJSON.FeatureCollection | null = null;

function getVzCorridorsGeo(): GeoJSON.FeatureCollection {
	if (vzCorridorsCache) return vzCorridorsCache;
	const candidates = [
		join(process.cwd(), 'static/data/nyc-vz-corridors.json'),
		join(process.cwd(), 'build/client/data/nyc-vz-corridors.json')
	];
	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as GeoJSON.FeatureCollection;
			if (parsed?.features) {
				vzCorridorsCache = parsed;
				return vzCorridorsCache;
			}
		} catch {
			// next path
		}
	}
	vzCorridorsCache = { type: 'FeatureCollection', features: [] };
	return vzCorridorsCache;
}

export const GET: RequestHandler = async ({ url }) => {
	const idx = getSafetyIndex();
	const cid = (url.searchParams.get('cluster') || '').trim();
	const sid = (url.searchParams.get('segment') || '').trim();

	// Fast single-block lookup for Block/Building auto-context (plus optional adjacent/crossing segments)
	if (sid) {
		const row = idx.bySegment[sid] ?? null;
		const clusterStats = cid ? idx.byCluster[cid] ?? null : null;
		const extraSids = (url.searchParams.get('sids') || '')
			.split(',')
			.map((s) => s.trim())
			.filter((s) => /^seg-\d+$/.test(s) && s !== sid)
			.slice(0, 8);
		const neighbors: Record<
			string,
			{ pedInjured: number; cycInjured: number; killed: number; crashes: number }
		> = {};
		for (const nSid of extraSids) {
			const nr = idx.bySegment[nSid];
			if (nr) {
				neighbors[nSid] = {
					pedInjured: nr[0],
					cycInjured: nr[1],
					killed: nr[2],
					crashes: nr[3]
				};
			}
		}
		const sidSet = new Set([sid, ...extraSids]);
		const cornerHotspots = idx.hotspots.filter((h) => sidSet.has(h.sid));
		return json(
			{
				sinceDate: idx.sinceDate,
				latestCrashDate: idx.latestCrashDate,
				segment: row
					? { pedInjured: row[0], cycInjured: row[1], killed: row[2], crashes: row[3] }
					: { pedInjured: 0, cycInjured: 0, killed: 0, crashes: 0 },
				cluster: clusterStats,
				hotspots: cornerHotspots,
				neighbors
			},
			{ headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' } }
		);
	}

	// Fast single-cluster lookup for Cluster Safety lens
	if (cid) {
		const clusterStats = idx.byCluster[cid] ?? null;
		const hotspots = idx.hotspots.filter((h) => h.cid === cid);
		// Include only segment tuples requested or return full bySegment subset if cluster segments passed
		return json(
			{
				sinceDate: idx.sinceDate,
				latestCrashDate: idx.latestCrashDate,
				totals: idx.totals,
				cluster: clusterStats,
				hotspots,
				bySegment: idx.bySegment
			},
			{ headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' } }
		);
	}

	// Citywide Safety Map payload: cluster stats + 450 hotspot pins + 195 Vision Zero corridor lines
	const hotspotPoints: GeoJSON.FeatureCollection<GeoJSON.Point, SafetyHotspotPointProps> = {
		type: 'FeatureCollection',
		features: idx.hotspots.map((h) => ({
			type: 'Feature',
			geometry: { type: 'Point', coordinates: [h.lng, h.lat] },
			properties: {
				cid: h.cid,
				sid: h.sid,
				borough: h.borough,
				clusterName: h.clusterName,
				label: h.label,
				pedInjured: h.pedInjured,
				cycInjured: h.cycInjured,
				killed: h.killed,
				crashes: h.crashes,
				latestDate: h.latestDate,
				severity: h.killed > 0 ? 'fatal' : h.pedInjured + h.cycInjured >= 8 ? 'severe' : 'high'
			}
		}))
	};

	const payload: SafetyApiResponse = {
		generatedAt: idx.generatedAt,
		sinceDate: idx.sinceDate,
		latestCrashDate: idx.latestCrashDate,
		totals: idx.totals,
		topClusters: idx.topClusters,
		byCluster: idx.byCluster,
		hotspotPoints,
		vzCorridors: getVzCorridorsGeo()
	};

	return json(payload, {
		headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' }
	});
};
