import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildingCannabisEnforcement } from '$lib/types';

export interface CannabisRaidsIndexFile {
	generatedAt: string;
	source: string;
	totalRows: number;
	matchedRows: number;
	unmatchedRows: number;
	bblCount: number;
	byBbl: Record<string, BuildingCannabisEnforcement>;
}

let cache: CannabisRaidsIndexFile | null = null;
let loadAttempted = false;

function ensureLoaded(): CannabisRaidsIndexFile {
	if (cache) return cache;
	if (loadAttempted) {
		return {
			generatedAt: '',
			source: '',
			totalRows: 0,
			matchedRows: 0,
			unmatchedRows: 0,
			bblCount: 0,
			byBbl: {}
		};
	}
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-cannabis-raids.json'),
		join(process.cwd(), 'build/client/data/nyc-cannabis-raids.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as CannabisRaidsIndexFile;
			if (parsed && parsed.byBbl) {
				cache = parsed;
				return cache;
			}
		} catch {
			// try next path
		}
	}

	cache = {
		generatedAt: '',
		source: '',
		totalRows: 0,
		matchedRows: 0,
		unmatchedRows: 0,
		bblCount: 0,
		byBbl: {}
	};
	return cache;
}

export function lookupCannabisRaid(bbl: string): BuildingCannabisEnforcement | null {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return null;
	return ensureLoaded().byBbl[clean] ?? null;
}

export function getCannabisRaidsIndex(): CannabisRaidsIndexFile {
	return ensureLoaded();
}
