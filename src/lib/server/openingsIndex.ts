import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpeningSignal, OpeningsIndexFile } from '$lib/types';

let cache: OpeningsIndexFile | null = null;
let loadAttempted = false;

function ensureLoaded(): OpeningsIndexFile {
	if (cache) return cache;
	if (loadAttempted) {
		return { generatedAt: '', dofYear: 2025, sinceDate: '2026-01-01', count: 0, byBbl: {} };
	}
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-openings-index.json'),
		join(process.cwd(), 'build/client/data/nyc-openings-index.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as OpeningsIndexFile;
			if (parsed && parsed.byBbl) {
				cache = parsed;
				return cache;
			}
		} catch {
			// try next path
		}
	}
	cache = { generatedAt: '', dofYear: 2025, sinceDate: '2026-01-01', count: 0, byBbl: {} };
	return cache;
}

export function lookupOpeningSignal(bbl: string): OpeningSignal | null {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return null;
	return ensureLoaded().byBbl[clean] ?? null;
}

export function getOpeningsIndex(): OpeningsIndexFile {
	return ensureLoaded();
}

export function getOpeningsDofYear(): number {
	return ensureLoaded().dofYear || 2025;
}
