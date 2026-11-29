#!/usr/bin/env node
/**
 * Builds two compact, zero-API-cost static NYC Real Estate indexes:
 * 1. src/lib/data/subwayStations.json — all ~445 NYC MTA subway station complexes (lat, lng, name, routes)
 *    sourced from NY State Open Data (39hk-dx4f).
 * 2. static/data/nyc-rentstab.json — compact BBL -> [2018..2024] rent-stabilized unit counts
 *    sourced from NYC DOF Statements of Account via JustFix/NYCDB (rentstab_counts_from_doffer_2024.csv).
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

async function buildSubwayStations() {
	console.log('Fetching MTA Subway Stations (data.ny.gov 39hk-dx4f)...');
	const res = await fetch('https://data.ny.gov/resource/39hk-dx4f.json?$limit=1000');
	if (!res.ok) throw new Error(`MTA fetch failed: ${res.status}`);
	const rows = await res.json();

	const byComplex = new Map();
	for (const r of rows) {
		const cid = String(r.complex_id || r.station_id || '').trim();
		const name = String(r.stop_name || '').trim();
		const lat = parseFloat(r.gtfs_latitude);
		const lng = parseFloat(r.gtfs_longitude);
		if (!cid || !name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
		const routes = String(r.daytime_routes || '')
			.split(/[\s,/]+/)
			.map((s) => s.trim().toUpperCase())
			.filter(Boolean);
		if (routes.length === 0) continue;

		const cur = byComplex.get(cid);
		if (!cur) {
			byComplex.set(cid, {
				name,
				latSum: lat,
				lngSum: lng,
				count: 1,
				routes: new Set(routes)
			});
		} else {
			cur.latSum += lat;
			cur.lngSum += lng;
			cur.count += 1;
			for (const rt of routes) cur.routes.add(rt);
		}
	}

	// Compact tuple array: [name, lat, lng, routesString]
	const out = [...byComplex.values()]
		.map((c) => [
			c.name,
			Math.round((c.latSum / c.count) * 100000) / 100000,
			Math.round((c.lngSum / c.count) * 100000) / 100000,
			[...c.routes].sort().join(' ')
		])
		.sort((a, b) => String(a[0]).localeCompare(String(b[0])));

	const dest = path.join(ROOT, 'src/lib/data/subwayStations.json');
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.writeFileSync(dest, JSON.stringify(out));
	console.log(`Wrote ${out.length} MTA subway complexes -> ${dest} (${(fs.statSync(dest).size / 1024).toFixed(1)} KB)`);
}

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

await Promise.all([buildSubwayStations(), buildRentStabIndex()]);
