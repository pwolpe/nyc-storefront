import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiningHonorBadge, DiningHonorItem } from '$lib/types';

export interface DiningHonorsFile {
	syncedAt: string;
	total: number;
	michelinCount: number;
	jamesBeardCount: number;
	inClusterCount: number;
	items: DiningHonorItem[];
	byBbl: Record<string, DiningHonorBadge[]>;
}

const EMPTY_FILE: DiningHonorsFile = {
	syncedAt: '',
	total: 0,
	michelinCount: 0,
	jamesBeardCount: 0,
	inClusterCount: 0,
	items: [],
	byBbl: {}
};

let cache: DiningHonorsFile | null = null;
let loadAttempted = false;

function ensureLoaded(): DiningHonorsFile {
	if (cache) return cache;
	if (loadAttempted) return EMPTY_FILE;
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-dining-honors.json'),
		join(process.cwd(), 'build/client/data/nyc-dining-honors.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as DiningHonorsFile;
			if (parsed && Array.isArray(parsed.items) && parsed.byBbl) {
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

export function getDiningHonorsIndex(): DiningHonorsFile {
	return ensureLoaded();
}

export function lookupDiningHonors(bbls: Iterable<string>): DiningHonorBadge[] {
	const db = ensureLoaded().byBbl;
	const out: DiningHonorBadge[] = [];
	const seen = new Set<string>();
	for (const raw of bbls) {
		const bbl = String(raw || '').split('.')[0].trim();
		const rows = db[bbl];
		if (!rows) continue;
		for (const row of rows) {
			const k = row.name.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (seen.has(k)) continue;
			seen.add(k);
			out.push(row);
		}
	}
	return out;
}
