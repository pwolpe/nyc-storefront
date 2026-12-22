import { foldTenantName, tenantNamesMatch } from './tenantStatus.js';

/**
 * Append-only diff engine for preserving vanished NYC restaurants/businesses when NYC DOHMH
 * (`43nn-pn8j`) or Dining Out NYC (`fpeh-f7ci`) silently purges them on closure or re-concept.
 *
 * Compact history tuple per BBL:
 *   [name, category, sourceCode ('R' | 'D'), firstSeenIso, lastSeenIso]
 *
 * @typedef {[string, string, string, 'a' | 'r' | 'f', string]} TenantSnapshotTuple
 * @typedef {[string, string, 'R' | 'D', string, string]} TenantHistoryTuple
 */

/**
 * Computes newly vanished hospitality tenants (`R` = DOHMH, `D` = Dining Out NYC) between
 * `prevByBbl` and `nextByBbl`, merging them into `existingHistory` without ever archiving
 * a source that failed to fetch in the current run.
 *
 * @param {{
 *   prevByBbl: Record<string, TenantSnapshotTuple[]>;
 *   nextByBbl: Record<string, TenantSnapshotTuple[]>;
 *   existingHistory?: Record<string, TenantHistoryTuple[]>;
 *   succeededSources: Set<string> | string[];
 *   todayIso?: string;
 *   maxPerBbl?: number;
 * }} opts
 * @returns {{ byBbl: Record<string, TenantHistoryTuple[]>; newlyArchived: number; totalEntries: number }}
 */
export function diffAndArchiveVanishedTenants(opts) {
	const succeeded = new Set(opts.succeededSources || []);
	const todayIso = (opts.todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
	const maxPerBbl = opts.maxPerBbl ?? 16;

	/** @type {Record<string, TenantHistoryTuple[]>} */
	const history = {};
	for (const [bbl, rows] of Object.entries(opts.existingHistory || {})) {
		if (Array.isArray(rows) && rows.length > 0) {
			history[bbl] = rows.map((r) => [...r]);
		}
	}

	const trackedSources = new Set(['R', 'D']);
	let newlyArchived = 0;

	for (const [bbl, prevRows] of Object.entries(opts.prevByBbl || {})) {
		if (!Array.isArray(prevRows) || prevRows.length === 0) continue;
		const nextRows = Array.isArray(opts.nextByBbl?.[bbl]) ? opts.nextByBbl[bbl] : [];

		for (const row of prevRows) {
			const [name, category, src, _st, lastDate] = row || [];
			if (!name || !trackedSources.has(src)) continue;
			// Guardrail: never falsely archive if this source failed to fetch in the current run
			if (!succeeded.has(src)) continue;

			// Still present on this BBL (exact or fuzzy name match across any active/recent source)
			const stillPresent = nextRows.some((nr) => nr && nr[0] && tenantNamesMatch(nr[0], name));
			if (stillPresent) continue;

			const list = history[bbl] || (history[bbl] = []);
			const folded = foldTenantName(name);
			if (!folded) continue;

			const existingIdx = list.findIndex((h) => tenantNamesMatch(h[0], name));
			const firstSeen = (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) ? lastDate : todayIso).slice(0, 10);

			if (existingIdx !== -1) {
				const prev = list[existingIdx];
				const mergedFirst = prev[3] && prev[3] < firstSeen ? prev[3] : firstSeen;
				const mergedLast = prev[4] && prev[4] > todayIso ? prev[4] : todayIso;
				list[existingIdx] = [prev[0], prev[1] || category || 'Restaurant', prev[2], mergedFirst, mergedLast];
			} else {
				list.push([
					name,
					category || 'Restaurant',
					/** @type {'R' | 'D'} */ (src),
					firstSeen,
					todayIso
				]);
				newlyArchived++;
			}
		}
	}

	let totalEntries = 0;
	for (const [bbl, list] of Object.entries(history)) {
		list.sort((a, b) => (b[4] || '').localeCompare(a[4] || '') || a[0].localeCompare(b[0]));
		if (list.length > maxPerBbl) list.length = maxPerBbl;
		totalEntries += list.length;
	}

	return { byBbl: history, newlyArchived, totalEntries };
}
