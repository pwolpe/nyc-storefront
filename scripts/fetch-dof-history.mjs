#!/usr/bin/env node
/**
 * Downloads deduplicated NYC DOF storefront records for the latest full RPIE year
 * and its 4 prior history years, including filing_due_date so Feb 15 supplemental
 * filings are NEVER double-counted alongside June Annual RPIE filings.
 *
 * Writes:
 *   /tmp/dof_latest_meta.json
 *   /tmp/dof_latest_full_p1.json & /tmp/dof_latest_full_p2.json
 *   /tmp/dof_hist_<year>.json (deduplicated compact tuples for prior 4 years)
 */
import fs from 'node:fs';
import { dedupeDofRows, parseDofVacant } from '../src/lib/dofDedupe.js';
import { detectDofYears } from './dof-years.mjs';

async function fetchLatestFull(latestYear, latestFilter) {
	const where = encodeURIComponent(`reporting_year='${latestFilter}' AND latitude IS NOT NULL`);
	const base =
		`https://data.cityofnewyork.us/resource/92iy-9c3n.json?` +
		`$select=latitude,longitude,vacant_on_12_31,filing_due_date,borough_block_lot,bbl,borough,nta,nbhd,property_number,property_street,property_street_address_or,primary_business_activity` +
		`&$where=${where}&$order=:id&$limit=50000`;
	const [r1, r2] = await Promise.all([fetch(`${base}&$offset=0`), fetch(`${base}&$offset=50000`)]);
	if (!r1.ok) throw new Error(`DOF ${latestYear} p1 HTTP ${r1.status}`);
	if (!r2.ok) throw new Error(`DOF ${latestYear} p2 HTTP ${r2.status}`);
	const [d1, d2] = await Promise.all([r1.json(), r2.json()]);
	fs.writeFileSync('/tmp/dof_latest_full_p1.json', JSON.stringify(d1));
	fs.writeFileSync('/tmp/dof_latest_full_p2.json', JSON.stringify(d2));
	const deduped = dedupeDofRows([...d1, ...d2], { fixedYear: latestYear });
	const vac = deduped.filter((r) => parseDofVacant(r.vacant_on_12_31) === true).length;
	console.log(
		`DOF ${latestYear} full: raw ${d1.length + d2.length} -> deduped ${deduped.length.toLocaleString()}, ${vac.toLocaleString()} vacant (${((vac / Math.max(1, deduped.length)) * 100).toFixed(2)}%)`
	);
}

async function fetchHistYear({ year, filter }) {
	const outPath = `/tmp/dof_hist_${year}.json`;
	const where = encodeURIComponent(
		`reporting_year='${filter}' AND latitude IS NOT NULL AND vacant_on_12_31 IS NOT NULL`
	);
	const base = `https://data.cityofnewyork.us/resource/92iy-9c3n.json?$select=latitude,longitude,vacant_on_12_31,filing_due_date,borough_block_lot,bbl,property_street&$where=${where}&$order=:id&$limit=50000`;

	const [r1, r2] = await Promise.all([fetch(`${base}&$offset=0`), fetch(`${base}&$offset=50000`)]);
	if (!r1.ok) throw new Error(`${year} p1 HTTP ${r1.status}`);
	if (!r2.ok) throw new Error(`${year} p2 HTTP ${r2.status}`);
	const [d1, d2] = await Promise.all([r1.json(), r2.json()]);

	const raw = [...d1, ...d2];
	const deduped = dedupeDofRows(raw, { fixedYear: year });

	// Pack into compact tuples: [lat, lng, vacant(0|1), street]
	const packed = [];
	for (const r of deduped) {
		const isVac = parseDofVacant(r.vacant_on_12_31);
		if (isVac === null) continue;
		const lat = Number(r.latitude);
		const lng = Number(r.longitude);
		if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
		packed.push([
			Math.round(lat * 100000) / 100000,
			Math.round(lng * 100000) / 100000,
			isVac ? 1 : 0,
			r.property_street ? String(r.property_street).trim() : ''
		]);
	}

	fs.writeFileSync(outPath, JSON.stringify(packed));
	const vac = packed.reduce((s, p) => s + p[2], 0);
	console.log(
		`DOF ${year} (${filter}): raw ${raw.length.toLocaleString()} -> deduped ${packed.length.toLocaleString()}, ${vac.toLocaleString()} vacant (${((vac / Math.max(1, packed.length)) * 100).toFixed(2)}%) -> ${outPath}`
	);
}

async function main() {
	const detected = await detectDofYears();
	fs.writeFileSync('/tmp/dof_latest_meta.json', JSON.stringify(detected, null, 2));
	console.log(
		`Detected latest full DOF year: ${detected.latestYear} (${detected.latestRawCount.toLocaleString()} geocoded rows) | history: ${detected.histYears.map((h) => h.year).join(', ')}`
	);
	await Promise.all([
		fetchLatestFull(detected.latestYear, detected.latestFilter),
		...detected.histYears.map(fetchHistYear)
	]);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
