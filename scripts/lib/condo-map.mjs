import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads static/data/nyc-condo-units.json and returns bidirectional condo lot lookup maps:
 * - unitToBilling: condo unit BBL (1001–7499) -> condo billing BBL (7501+)
 * - billingToUnits: condo billing BBL (7501+) -> condo unit BBL[]
 * - resolveTargetBbls(rawBbl, targetHasFn): maps any BBL to matching target BBL(s), bridging unit <-> billing lots.
 */
export function loadCondoUnitMap(dataDir = 'static/data') {
	const unitToBilling = new Map();
	const billingToUnits = new Map();

	try {
		const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'nyc-condo-units.json'), 'utf8'));
		for (const [unitBbl, billingBbl] of Object.entries(raw?.byUnit || {})) {
			if (!/^[1-5]\d{9}$/.test(unitBbl) || !/^[1-5]\d{9}$/.test(billingBbl)) continue;
			unitToBilling.set(unitBbl, billingBbl);
			let list = billingToUnits.get(billingBbl);
			if (!list) {
				list = [];
				billingToUnits.set(billingBbl, list);
			}
			list.push(unitBbl);
		}
	} catch {
		// non-fatal if index not yet built
	}

	function resolveTargetBbls(rawBbl, targetHasFn) {
		const clean = String(rawBbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(clean)) return [];
		const out = [];
		if (targetHasFn(clean)) out.push(clean);
		const units = billingToUnits.get(clean);
		if (units) {
			for (const u of units) {
				if (targetHasFn(u) && !out.includes(u)) out.push(u);
			}
		}
		const billing = unitToBilling.get(clean);
		if (billing && targetHasFn(billing) && !out.includes(billing)) {
			out.push(billing);
		}
		return out;
	}

	return { unitToBilling, billingToUnits, resolveTargetBbls };
}
