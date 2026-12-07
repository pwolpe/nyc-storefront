#!/usr/bin/env node
/**
 * Builds a condo unit BBL -> condo billing BBL (7501+) index from the NYC Digital Tax Map, restricted to
 * the condo unit lots (1001–7499) that appear as storefronts in our cluster shards.
 *
 * Why: DOF files many condo storefronts under the unit lot (e.g. 1007641101 "STORE"), so a condo billing-lot
 * page has to find its own storefront unit. Address/distance heuristics can't tell a corner building's second
 * street from the back-to-back building on the next street (214 W 15th St 1007647505 was linked to
 * 221 W 14th St's store 1007641101, which really belongs to billing lot 1007647502). This index answers exactly.
 *
 * Sources: Digital Tax Map: Condominium Units (eguu-7ie3) and Condominiums (p8u6-a6it).
 * Output: static/data/nyc-condo-units.json  { generatedAt, byUnit: { [unitBbl]: billingBbl } }
 */
import fs from 'node:fs';

const UNITS_URL = 'https://data.cityofnewyork.us/resource/eguu-7ie3.json';
const CONDOS_URL = 'https://data.cityofnewyork.us/resource/p8u6-a6it.json';
const OUT = 'static/data/nyc-condo-units.json';
const BATCH = 150;

async function fetchJson(base, params, attempt = 1) {
	const url = `${base}?${new URLSearchParams(params).toString()}`;
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.json();
		if (!Array.isArray(data)) throw new Error(`Unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
		return data;
	} catch (err) {
		if (attempt >= 5) throw err;
		await new Promise((r) => setTimeout(r, 2000 * attempt));
		return fetchJson(base, params, attempt + 1);
	}
}

// 1. Condo unit lots that appear as storefronts in the cluster shards
const unitBbls = new Set();
const shardFiles = fs.readdirSync('static/data/clusters').filter((f) => f.endsWith('.json'));
for (const f of shardFiles) {
	const shard = JSON.parse(fs.readFileSync(`static/data/clusters/${f}`, 'utf8'));
	for (const det of Object.values(shard.segmentDetails || {})) {
		for (const sf of det.storefronts || []) {
			const b = String(sf.bbl || '').split('.')[0].trim();
			if (!/^[1-5]\d{9}$/.test(b)) continue;
			const lot = parseInt(b.slice(6, 10), 10);
			if (lot >= 1001 && lot < 7500) unitBbls.add(b);
		}
	}
}
console.log(`Collected ${unitBbls.size} condo unit storefront BBLs across ${shardFiles.length} clusters.`);

// 2. unit BBL -> condo key (latest effective tax year wins)
const unitToCondo = new Map();
const unitList = [...unitBbls];
for (let i = 0; i < unitList.length; i += BATCH) {
	const batch = unitList.slice(i, i + BATCH);
	const rows = await fetchJson(UNITS_URL, {
		$select: 'unit_bbl,condo_key,effective_tax_year',
		$where: `unit_bbl in (${batch.map((b) => `'${b}'`).join(',')})`,
		$limit: '5000'
	});
	for (const r of rows) {
		const unit = String(r.unit_bbl || '').split('.')[0];
		const year = parseInt(r.effective_tax_year || '0', 10) || 0;
		const prev = unitToCondo.get(unit);
		if (r.condo_key && (!prev || year >= prev.year)) unitToCondo.set(unit, { key: String(r.condo_key), year });
	}
}
console.log(`Resolved ${unitToCondo.size} unit BBLs to condo keys.`);

// 3. condo key -> billing BBL
const condoToBilling = new Map();
const keys = [...new Set([...unitToCondo.values()].map((v) => v.key))];
for (let i = 0; i < keys.length; i += BATCH) {
	const batch = keys.slice(i, i + BATCH);
	const rows = await fetchJson(CONDOS_URL, {
		$select: 'condo_key,condo_billing_bbl',
		$where: `condo_key in (${batch.map((k) => `'${k}'`).join(',')})`,
		$limit: '5000'
	});
	for (const r of rows) {
		const billing = String(r.condo_billing_bbl || '').split('.')[0];
		if (r.condo_key && /^[1-5]\d{9}$/.test(billing)) condoToBilling.set(String(r.condo_key), billing);
	}
}

const byUnit = {};
for (const unit of [...unitToCondo.keys()].sort()) {
	const billing = condoToBilling.get(unitToCondo.get(unit).key);
	if (billing) byUnit[unit] = billing;
}

// Guard against wiping a good index when the Digital Tax Map API is degraded
const resolved = Object.keys(byUnit).length;
if (unitBbls.size > 0 && resolved < unitBbls.size * 0.5) {
	console.error(`Only ${resolved}/${unitBbls.size} unit BBLs resolved; keeping the existing ${OUT}.`);
	process.exit(1);
}

fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), byUnit }) + '\n');
console.log(`Wrote ${resolved} unit -> billing BBL mappings to ${OUT}.`);
