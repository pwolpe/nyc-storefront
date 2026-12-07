import fs from 'node:fs';
import path from 'node:path';

interface CondoUnitsFile {
	generatedAt: string;
	byUnit: Record<string, string>;
}

let loaded: CondoUnitsFile | null | undefined;

function loadIndex(): CondoUnitsFile | null {
	if (loaded !== undefined) return loaded;
	const candidates = [
		path.join(process.cwd(), 'static/data/nyc-condo-units.json'),
		path.join(process.cwd(), 'build/client/data/nyc-condo-units.json')
	];
	for (const p of candidates) {
		try {
			if (fs.existsSync(p)) {
				loaded = JSON.parse(fs.readFileSync(p, 'utf8')) as CondoUnitsFile;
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
 * Condo billing BBL (7501+) that owns a storefront condo unit lot, from the NYC Digital Tax Map
 * (built by scripts/build-condo-units-index.mjs). Null when the unit is unknown.
 */
export function lookupCondoBillingBbl(unitBbl: string): string | null {
	const clean = (unitBbl || '').split('.')[0].trim();
	return loadIndex()?.byUnit[clean] ?? null;
}
