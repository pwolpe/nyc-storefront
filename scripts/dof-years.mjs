/**
 * Dynamically detects available full-census reporting years in NYC DOF
 * Storefront Registry (92iy-9c3n) so annual updates never require hardcoding years.
 *
 * Guardrail: A reporting_year only counts as a "full" annual RPIE census once it has
 * at least FULL_CENSUS_MIN_ROWS (40,000) geocoded rows with vacant_on_12_31 populated.
 * This prevents premature rollover in February when only the ~2,000-row Local Law 157
 * vacant supplemental has been published (before the June Annual RPIE census arrives).
 */
import { parseDofYear } from '../src/lib/dofDedupe.js';

export const FULL_CENSUS_MIN_ROWS = 40_000;

export function reportingYearFilter(year) {
	if (year <= 2022) return `${year} and ${year + 1}`;
	return String(year);
}

/**
 * Queries Socrata for row counts by reporting_year and returns the latest full year
 * plus a 5-year history window [latestYear - 4 .. latestYear - 1].
 *
 * @returns {Promise<{
 *   latestYear: number,
 *   latestFilter: string,
 *   latestRawCount: number,
 *   histYears: Array<{ year: number, filter: string, rawCount: number }>,
 *   allYears: Array<{ year: number, filter: string, rawCount: number, isFull: boolean }>
 * }>}
 */
export async function detectDofYears() {
	const url =
		'https://data.cityofnewyork.us/resource/92iy-9c3n.json?' +
		new URLSearchParams({
			$select: 'reporting_year,count(*) as cnt',
			$where: 'vacant_on_12_31 IS NOT NULL AND latitude IS NOT NULL',
			$group: 'reporting_year',
			$limit: '50'
		}).toString();

	const res = await fetch(url);
	if (!res.ok) throw new Error(`DOF reporting_year probe HTTP ${res.status}`);
	const rows = await res.json();

	const byYear = new Map();
	for (const r of rows) {
		const yr = parseDofYear(r.reporting_year);
		const cnt = Number(r.cnt) || 0;
		if (!yr || cnt <= 0) continue;
		const existing = byYear.get(yr);
		if (!existing || cnt > existing.rawCount) {
			byYear.set(yr, {
				year: yr,
				filter: String(r.reporting_year).trim(),
				rawCount: cnt,
				isFull: cnt >= FULL_CENSUS_MIN_ROWS
			});
		}
	}

	const allYears = [...byYear.values()].sort((a, b) => a.year - b.year);
	const fullYears = allYears.filter((y) => y.isFull);
	if (fullYears.length === 0) {
		throw new Error(`No full DOF reporting year (>= ${FULL_CENSUS_MIN_ROWS} rows) found in 92iy-9c3n`);
	}

	const latest = fullYears[fullYears.length - 1];
	const histYears = [];
	for (let y = latest.year - 4; y < latest.year; y++) {
		const found = byYear.get(y);
		histYears.push({
			year: y,
			filter: found ? found.filter : reportingYearFilter(y),
			rawCount: found ? found.rawCount : 0
		});
	}

	return {
		latestYear: latest.year,
		latestFilter: latest.filter,
		latestRawCount: latest.rawCount,
		histYears,
		allYears
	};
}
