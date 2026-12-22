import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildingTenantItem } from '$lib/types';
import type { TenantHistoryTuple } from '$lib/tenantHistoryDiff';

let historyByBbl: Record<string, TenantHistoryTuple[]> | null = null;
let loadAttempted = false;

function ensureLoaded(): Record<string, TenantHistoryTuple[]> {
	if (historyByBbl) return historyByBbl;
	if (loadAttempted) return {};
	loadAttempted = true;

	const candidates = [
		join(process.cwd(), 'static/data/nyc-tenants-history.json'),
		join(process.cwd(), 'build/client/data/nyc-tenants-history.json')
	];

	for (const p of candidates) {
		try {
			const raw = readFileSync(p, 'utf8');
			const parsed = JSON.parse(raw) as { byBbl?: Record<string, TenantHistoryTuple[]> };
			if (parsed?.byBbl) {
				historyByBbl = parsed.byBbl;
				return historyByBbl;
			}
		} catch {
			// try next path
		}
	}

	historyByBbl = {};
	return historyByBbl;
}

/**
 * Returns archived former NYC DOHMH / Dining Out NYC restaurants captured by our daily
 * snapshot diff before NYC Open Data purged them on closure or re-concept.
 */
export function lookupTenantHistory(bbls: Iterable<string>): BuildingTenantItem[] {
	const db = ensureLoaded();
	const out: BuildingTenantItem[] = [];
	const seen = new Set<string>();

	for (const raw of bbls) {
		const bbl = (raw || '').split('.')[0].trim();
		const rows = db[bbl];
		if (!rows || rows.length === 0) continue;
		for (const [name, category, src, firstSeen, lastSeen] of rows) {
			const key = `${bbl}:${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				name,
				category: category || (src === 'D' ? 'Outdoor Dining Archive' : 'Former Restaurant'),
				source: 'DOHMH_ARCHIVE',
				status: 'former',
				firstDate: firstSeen || null,
				lastDate: lastSeen || firstSeen || null,
				inspections: 0
			});
		}
	}

	return out;
}
