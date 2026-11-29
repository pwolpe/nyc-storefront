#!/usr/bin/env node
/**
 * Builds static/data/nyc-rentstab.json — compact BBL -> [2018..2024] rent-stabilized unit counts
 * sourced from NYC DOF Statements of Account via JustFix/NYCDB (rentstab_counts_from_doffer_2024.csv).
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

async function buildRentStabIndex() {
	console.log('Fetching NYC DOF Rent Stabilization counts (2018-2024)...');
	const res = await fetch('https://s3.amazonaws.com/justfix-data/rentstab_counts_from_doffer_2024.csv');
	if (!res.ok) throw new Error(`Rent stab CSV fetch failed: ${res.status}`);
	const text = await res.text();
	const lines = text.split(/\r?\n/);
	const header = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));

	const bblIdx = header.indexOf('ucbbl');
	const yrCols = [2018, 2019, 2020, 2021, 2022, 2023, 2024].map((y) => header.indexOf(`uc${y}`));
	if (bblIdx === -1 || yrCols.some((i) => i === -1)) {
		throw new Error(`Unexpected rentstab CSV header: ${header.join(', ')}`);
	}

	const byBbl = {};
	let count = 0;
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (!line) continue;
		const cols = line.split(',');
		const bbl = (cols[bblIdx] || '').trim().replace(/^"|"$/g, '');
		if (!/^[1-5]\d{9}$/.test(bbl)) continue;
		const vals = yrCols.map((idx) => {
			const raw = (cols[idx] || '').trim().replace(/^"|"$/g, '');
			if (!raw) return null;
			const n = parseInt(raw, 10);
			return Number.isFinite(n) && n >= 0 ? n : null;
		});
		if (vals.every((v) => v === null || v === 0)) continue;
		byBbl[bbl] = vals;
		count++;
	}

	const payload = {
		years: [2018, 2019, 2020, 2021, 2022, 2023, 2024],
		source: 'NYC DOF Statements of Account (via NYCDB / JustFix)',
		count,
		byBbl
	};

	const dest = path.join(ROOT, 'static/data/nyc-rentstab.json');
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.writeFileSync(dest, JSON.stringify(payload));
	console.log(`Wrote ${count.toLocaleString()} rent-stabilized BBLs -> ${dest} (${(fs.statSync(dest).size / 1024).toFixed(1)} KB)`);
}

await buildRentStabIndex();
