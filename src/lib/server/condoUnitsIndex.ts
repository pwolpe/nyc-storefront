import fs from 'node:fs';
import path from 'node:path';
import { socrataHeaders } from './socrata';

interface CondoUnitsFile {
	generatedAt: string;
	byUnit: Record<string, string>;
}

let loaded: CondoUnitsFile | null | undefined;
let reverseByBilling: Map<string, string[]> | null = null;
const liveBillingCache = new Map<string, { bbl: string | null; exp: number }>();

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

function getReverseIndex(): Map<string, string[]> {
	if (reverseByBilling) return reverseByBilling;
	const map = new Map<string, string[]>();
	const idx = loadIndex();
	if (idx?.byUnit) {
		for (const [unitBbl, billingBbl] of Object.entries(idx.byUnit)) {
			if (!/^[1-5]\d{9}$/.test(unitBbl) || !/^[1-5]\d{9}$/.test(billingBbl)) continue;
			let list = map.get(billingBbl);
			if (!list) {
				list = [];
				map.set(billingBbl, list);
			}
			list.push(unitBbl);
		}
	}
	reverseByBilling = map;
	return map;
}

/**
 * Condo billing BBL (7501+) that owns a storefront condo unit lot, from the NYC Digital Tax Map
 * (built by scripts/build-condo-units-index.mjs). Null when the unit is unknown.
 */
export function lookupCondoBillingBbl(unitBbl: string): string | null {
	const clean = (unitBbl || '').split('.')[0].trim();
	return loadIndex()?.byUnit[clean] ?? null;
}

/**
 * All known storefront condo unit BBLs (1001–7499) belonging to a condo billing BBL (7501+).
 */
export function lookupCondoUnitsForBillingBbl(billingBbl: string): string[] {
	const clean = (billingBbl || '').split('.')[0].trim();
	return getReverseIndex().get(clean) ?? [];
}

/**
 * Expands a BBL into its known condo lot family (self + billing lot + sibling storefront units) in 0ms.
 */
export function expandCondoRelatedBbls(bbl: string): string[] {
	const clean = (bbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return [];
	const out = new Set<string>([clean]);
	const billing = lookupCondoBillingBbl(clean);
	if (billing) {
		out.add(billing);
		for (const u of lookupCondoUnitsForBillingBbl(billing)) out.add(u);
	}
	for (const u of lookupCondoUnitsForBillingBbl(clean)) out.add(u);
	return [...out];
}

/**
 * Resolves the parent condo billing BBL (7501+) for any condo unit BBL (1001–7499),
 * checking the 0ms static index first and falling back to a cached live NYC Digital Tax Map
 * lookup (`eguu-7ie3` -> `p8u6-a6it`) for newly converted or unfiled condo units.
 */
export async function resolveCondoBillingBblLive(unitBbl: string): Promise<string | null> {
	const clean = (unitBbl || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return null;
	const lotNum = parseInt(clean.slice(6, 10), 10);
	if (!Number.isFinite(lotNum) || lotNum < 1001 || lotNum >= 7500) return null;

	const staticHit = lookupCondoBillingBbl(clean);
	if (staticHit) return staticHit;

	const cached = liveBillingCache.get(clean);
	if (cached && cached.exp > Date.now()) return cached.bbl;

	try {
		const unitUrl = `https://data.cityofnewyork.us/resource/eguu-7ie3.json?$select=condo_boro,condo_number&$where=${encodeURIComponent(`unit_bbl='${clean}'`)}&$limit=1`;
		const uRes = await globalThis.fetch(unitUrl, {
			signal: AbortSignal.timeout(2200),
			headers: socrataHeaders(unitUrl)
		});
		if (!uRes.ok) return null;
		const uRows = (await uRes.json()) as Array<{ condo_boro?: string; condo_number?: string }>;
		const boro = String(uRows[0]?.condo_boro || '').trim();
		const num = String(uRows[0]?.condo_number || '').trim();
		if (!boro || !num) {
			liveBillingCache.set(clean, { bbl: null, exp: Date.now() + 1000 * 60 * 15 });
			return null;
		}
		const condoUrl = `https://data.cityofnewyork.us/resource/p8u6-a6it.json?$select=condo_billing_bbl&$where=${encodeURIComponent(`condo_boro='${boro}' AND condo_number='${num}'`)}&$limit=1`;
		const cRes = await globalThis.fetch(condoUrl, {
			signal: AbortSignal.timeout(2200),
			headers: socrataHeaders(condoUrl)
		});
		if (!cRes.ok) return null;
		const cRows = (await cRes.json()) as Array<{ condo_billing_bbl?: string }>;
		const billing = String(cRows[0]?.condo_billing_bbl || '').split('.')[0].trim();
		const valid = /^[1-5]\d{9}$/.test(billing) ? billing : null;
		liveBillingCache.set(clean, {
			bbl: valid,
			exp: Date.now() + (valid ? 1000 * 60 * 60 * 24 : 1000 * 60 * 15)
		});
		return valid;
	} catch {
		return null;
	}
}
