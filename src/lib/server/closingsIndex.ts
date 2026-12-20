import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClosingSignal, ClosingsIndexFile } from '$lib/types';

let cache: ClosingsIndexFile | null = null;
let loadAttempted = false;

function ensureLoaded(): ClosingsIndexFile {
	if (cache) return cache;
	if (loadAttempted) {
		return { generatedAt: '', dofYear: 2025, sinceDate: '2025-07-01', count: 0, byBbl: {} };
	}
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-closings-index.json'),
		join(process.cwd(), 'build/client/data/nyc-closings-index.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as ClosingsIndexFile;
			if (parsed && parsed.byBbl) {
				cache = parsed;
				return cache;
			}
		} catch {
			// try next path
		}
	}
	cache = { generatedAt: '', dofYear: 2025, sinceDate: '2025-07-01', count: 0, byBbl: {} };
	return cache;
}

export function lookupClosingSignal(bbl: string): ClosingSignal | null {
	const clean = (bbl || '').split('.')[0].trim();
	if (!clean) return null;
	return ensureLoaded().byBbl[clean] ?? null;
}

export function getClosingsIndex(): ClosingsIndexFile {
	return ensureLoaded();
}
