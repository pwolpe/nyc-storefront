import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiningRadarCorridor, DiningRadarItem } from '$lib/types';

export interface DiningRadarFile {
	generatedAt: string;
	sinceDate: string;
	totals: {
		total: number;
		justOpened: number;
		liquorPending: number;
		buildout: number;
		withHistory: number;
		formerHonorRooms: number;
		corridors: number;
	};
	topCorridors: DiningRadarCorridor[];
	items: DiningRadarItem[];
}

const EMPTY_FILE: DiningRadarFile = {
	generatedAt: '',
	sinceDate: '',
	totals: {
		total: 0,
		justOpened: 0,
		liquorPending: 0,
		buildout: 0,
		withHistory: 0,
		formerHonorRooms: 0,
		corridors: 0
	},
	topCorridors: [],
	items: []
};

let cache: DiningRadarFile | null = null;
let loadAttempted = false;

export function getDiningRadarIndex(): DiningRadarFile {
	if (cache) return cache;
	if (loadAttempted) return EMPTY_FILE;
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-dining-radar.json'),
		join(process.cwd(), 'build/client/data/nyc-dining-radar.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as DiningRadarFile;
			if (parsed && Array.isArray(parsed.items)) {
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
