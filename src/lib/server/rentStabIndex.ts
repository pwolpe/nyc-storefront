import fs from 'node:fs';
import path from 'node:path';
import type { RentStabilizationInfo } from '$lib/types';

interface RentStabFile {
	years: number[];
	byBbl: Record<string, Array<number | null>>;
}

let loaded: RentStabFile | null | undefined;

function loadIndex(): RentStabFile | null {
	if (loaded !== undefined) return loaded;
	const candidates = [
		path.join(process.cwd(), 'static/data/nyc-rentstab.json'),
		path.join(process.cwd(), 'build/client/data/nyc-rentstab.json')
	];
	for (const p of candidates) {
		try {
			if (fs.existsSync(p)) {
				loaded = JSON.parse(fs.readFileSync(p, 'utf8')) as RentStabFile;
				return loaded;
			}
		} catch {
			// try next candidate
		}
	}
	loaded = null;
	return null;
}

/**
 * O(1) neutral lookup of NYC DOF Statement-of-Account rent-stabilized unit counts (2018–2024).
 */
export function lookupRentStabilization(bbl: string): RentStabilizationInfo | null {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return null;
	const idx = loadIndex();
	if (!idx) return null;
	const vals = idx.byBbl[clean];
	if (!vals || vals.length === 0) return null;

	const history = idx.years.map((year, i) => ({
		year,
		units: vals[i] ?? null
	}));

	const nonNull = history.filter((h): h is { year: number; units: number } => h.units !== null);
	if (nonNull.length === 0) return null;

	const earliest = nonNull[0];
	const latest = nonNull[nonNull.length - 1];
	const peakUnits = Math.max(...nonNull.map((h) => h.units));

	return {
		latestYear: latest.year,
		latestUnits: latest.units,
		earliestYear: earliest.year,
		earliestUnits: earliest.units,
		peakUnits,
		netChange: latest.units - earliest.units,
		history
	};
}
