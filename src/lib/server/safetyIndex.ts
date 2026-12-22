import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SafetyClusterStats, SafetyHotspot, SafetyIndexFile } from '$lib/types';

const EMPTY_FILE: SafetyIndexFile = {
	generatedAt: '',
	sinceDate: '',
	latestCrashDate: '',
	totals: {
		cityPedInjured: 0,
		cityCycInjured: 0,
		cityKilled: 0,
		cityCrashes: 0,
		corridorCrashes: 0,
		corridorPedInjured: 0,
		corridorCycInjured: 0,
		corridorKilled: 0,
		hotspotCount: 0,
		oldestShedCount: 0
	},
	topClusters: [],
	byCluster: {},
	bySegment: {},
	hotspots: []
};

let cache: SafetyIndexFile | null = null;
let loadAttempted = false;

export function getSafetyIndex(): SafetyIndexFile {
	if (cache) return cache;
	if (loadAttempted) return EMPTY_FILE;
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-safety-index.json'),
		join(process.cwd(), 'build/client/data/nyc-safety-index.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as SafetyIndexFile;
			if (parsed && parsed.byCluster && Array.isArray(parsed.hotspots)) {
				cache = parsed;
				return cache;
			}
		} catch {
			// try next path
		}
	}

	cache = EMPTY_FILE;
	return cache;
}

export function lookupClusterSafety(cid: string): {
	cluster: SafetyClusterStats | null;
	hotspots: SafetyHotspot[];
} {
	const idx = getSafetyIndex();
	const cluster = idx.byCluster[cid] ?? null;
	const hotspots = idx.hotspots.filter((h) => h.cid === cid);
	return { cluster, hotspots };
}

export function lookupSegmentSafety(sid: string): {
	pedInjured: number;
	cycInjured: number;
	killed: number;
	crashes: number;
} | null {
	const row = getSafetyIndex().bySegment[sid];
	if (!row) return null;
	return {
		pedInjured: row[0] || 0,
		cycInjured: row[1] || 0,
		killed: row[2] || 0,
		crashes: row[3] || 0
	};
}
