#!/usr/bin/env node
/**
 * Builds static/data/nyc-cannabis-raids.json — a citywide index of NYC Sheriff
 * unlicensed cannabis enforcement actions from NYC Open Data OATH Hearings (jz4z-kudi).
 *
 * Captures all OATH ABE* / cannabis violation summonses (~3,200 rows) and resolves
 * the ~11% of Sheriff rows that omit block/lot by matching against our cluster storefront
 * address index and NYC Planning GeoSearch.
 */

import fs from 'node:fs';
import path from 'node:path';

const OATH_URL = 'https://data.cityofnewyork.us/resource/jz4z-kudi.json';
const GEOSEARCH_URL = 'https://geosearch.planninglabs.nyc/v2/search';
const OUT_PATH = path.resolve('static/data/nyc-cannabis-raids.json');
const CLUSTERS_DIR = path.resolve('static/data/clusters');

const BORO_CODE = {
	MANHATTAN: '1',
	BRONX: '2',
	BROOKLYN: '3',
	QUEENS: '4',
	'STATEN ISLAND': '5',
	'STATEN IS': '5'
};

const BORO_LABEL = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

function toIsoDate(raw) {
	if (!raw) return '';
	const s = String(raw).trim();
	const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	const m2 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
	if (m2) return `${m2[3]}-${m2[1]}-${m2[2]}`;
	return '';
}

function titleCase(s) {
	return String(s || '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\b([a-z0-9']+)\b/g, (w) => {
			if (/^(llc|llp|inc|corp|ny|nyc|ltd|co)$/i.test(w)) return w.toUpperCase();
			if (/^\d+(st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
			return w[0].toUpperCase() + w.slice(1);
		});
}

function isGenericRespondent(raw) {
	const s = String(raw || '').trim();
	if (!s || s.length < 3) return true;
	return /^(to\s+the\s+business|business\s+operating\s+at|owner\s+of|occupant|unknown|john\s+doe|jane\s+doe|premises\s+at|n\/a)/i.test(
		s
	);
}

function cleanRespondent(raw) {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || isGenericRespondent(s)) return null;
	// Clean common Sheriff prefix "THE BUSINESS OPERATING AS X" -> "X"
	const stripped = s.replace(/^THE\s+BUSINESS\s+OPERATING\s+AS\s+/i, '').trim();
	return titleCase(stripped || s);
}

function normAddrLookupKey(boroCode, house, street) {
	const h = String(house || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '');
	const st = String(street || '')
		.toLowerCase()
		.replace(/\bavenue of the americas\b/g, '6 ave')
		.replace(/\b(west|east|north|south)\b/g, (m) => m[0])
		.replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1')
		.replace(/\b(street|st|avenue|ave|boulevard|blvd|road|rd|place|pl|drive|dr|parkway|pkwy)\b/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.join(' ');
	if (!boroCode || !h || !st) return '';
	return `${boroCode}|${h}|${st}`;
}

function loadLocalAddressToBblMap() {
	const map = new Map();
	if (!fs.existsSync(CLUSTERS_DIR)) return map;
	for (const file of fs.readdirSync(CLUSTERS_DIR)) {
		if (!file.endsWith('.json')) continue;
		try {
			const shard = JSON.parse(fs.readFileSync(path.join(CLUSTERS_DIR, file), 'utf8'));
			for (const det of Object.values(shard.segmentDetails || {})) {
				for (const sf of det.storefronts || []) {
					const bbl = String(sf.bbl || '').split('.')[0].trim();
					if (!/^[1-5]\d{9}$/.test(bbl) || !sf.address) continue;
					const m = String(sf.address).trim().match(/^(\d+[a-zA-Z]?(?:-\d+)?)\s+(.+)$/);
					if (!m) continue;
					const key = normAddrLookupKey(bbl[0], m[1], m[2]);
					if (key && !map.has(key)) map.set(key, bbl);
				}
			}
		} catch {
			// skip bad shard
		}
	}
	return map;
}

async function fetchAllCannabisOathRows() {
	const rows = [];
	const limit = 2000;
	let offset = 0;
	// Indexed equality filter on issuing_agency='NYC SHERIFF' (~6,130 rows total, returns in ~2s)
	// then filter for unlicensed cannabis charges (ABE* / cannabis / marijuana) in memory.
	const where = "issuing_agency='NYC SHERIFF'";
	const CANNABIS_RE = /\b(cannabis|marijuana|sealing\s+order|padlock|ocm)\b/i;

	while (true) {
		const u = new URL(OATH_URL);
		u.searchParams.set(
			'$select',
			'ticket_number,violation_date,issuing_agency,respondent_last_name,violation_location_borough,violation_location_block_no,violation_location_lot_no,violation_location_house,violation_location_street_name,violation_location_zip_code,charge_1_code,charge_1_code_description,charge_2_code,charge_2_code_description,charge_3_code,charge_3_code_description,penalty_imposed,total_violation_amount,balance_due,hearing_status,hearing_result'
		);
		u.searchParams.set('$where', where);
		u.searchParams.set('$order', 'violation_date DESC, ticket_number DESC');
		u.searchParams.set('$limit', String(limit));
		u.searchParams.set('$offset', String(offset));

		const res = await fetch(u);
		if (!res.ok) throw new Error(`OATH fetch failed (${res.status}): ${await res.text()}`);
		const batch = await res.json();
		if (!Array.isArray(batch) || batch.length === 0) break;
		for (const r of batch) {
			const codes = `${r.charge_1_code || ''} ${r.charge_2_code || ''} ${r.charge_3_code || ''}`;
			const descs = `${r.charge_1_code_description || ''} ${r.charge_2_code_description || ''} ${r.charge_3_code_description || ''}`;
			if (/\bABE\d/i.test(codes) || CANNABIS_RE.test(descs)) {
				rows.push(r);
			}
		}
		if (batch.length < limit) break;
		offset += limit;
	}
	return rows;
}

async function geosearchBbl(address, boroName) {
	try {
		const u = new URL(GEOSEARCH_URL);
		u.searchParams.set('text', `${address}, ${boroName}, NY`);
		u.searchParams.set('size', '1');
		const res = await fetch(u, { signal: AbortSignal.timeout(5000) });
		if (!res.ok) return null;
		const data = await res.json();
		const bbl = String(data?.features?.[0]?.properties?.addendum?.pad?.bbl || '').trim();
		return /^[1-5]\d{9}$/.test(bbl) ? bbl : null;
	} catch {
		return null;
	}
}

async function main() {
	console.log('Fetching NYC Sheriff / OATH unlicensed cannabis rows from jz4z-kudi...');
	const rows = await fetchAllCannabisOathRows();
	console.log(`Fetched ${rows.length} OATH cannabis rows.`);

	const localAddrMap = loadLocalAddressToBblMap();
	console.log(`Loaded ${localAddrMap.size} local storefront address keys for blank-BBL fallback.`);

	// First pass: resolve BBLs from block/lot or local address map; collect remaining blank-BBL unique addresses for GeoSearch
	const unresolvedAddrs = new Map(); // addrKey -> { house, street, boroCode, boroName }
	const resolvedRows = [];

	for (const r of rows) {
		const boroRaw = String(r.violation_location_borough || '')
			.trim()
			.toUpperCase();
		const boroCode = BORO_CODE[boroRaw] || '';
		const blkDigits = String(r.violation_location_block_no || '').replace(/\D/g, '');
		const lotDigits = String(r.violation_location_lot_no || '').replace(/\D/g, '');
		let bbl = '';

		if (boroCode && blkDigits && lotDigits && Number(blkDigits) > 0 && Number(lotDigits) > 0) {
			bbl = `${boroCode}${blkDigits.padStart(5, '0')}${lotDigits.padStart(4, '0')}`;
		}

		const house = String(r.violation_location_house || '').trim();
		const street = String(r.violation_location_street_name || '').trim();
		const lookupKey = normAddrLookupKey(boroCode, house, street);

		if (!bbl && lookupKey && localAddrMap.has(lookupKey)) {
			bbl = localAddrMap.get(lookupKey);
		}
		if (!bbl && boroCode && house && street && lookupKey) {
			if (!unresolvedAddrs.has(lookupKey)) {
				unresolvedAddrs.set(lookupKey, {
					house,
					street,
					boroCode,
					boroName: BORO_LABEL[boroCode] || 'New York'
				});
			}
		}

		resolvedRows.push({ r, bbl, lookupKey, house, street });
	}

	console.log(
		`GeoSearching ${unresolvedAddrs.size} unique blank-BBL cannabis enforcement addresses...`
	);
	const geoCache = new Map();
	const entries = [...unresolvedAddrs.entries()];
	const CONCURRENCY = 8;
	let geoHits = 0;
	for (let i = 0; i < entries.length; i += CONCURRENCY) {
		const chunk = entries.slice(i, i + CONCURRENCY);
		await Promise.all(
			chunk.map(async ([key, info]) => {
				const bbl = await geosearchBbl(`${info.house} ${info.street}`, info.boroName);
				if (bbl) {
					geoCache.set(key, bbl);
					geoHits++;
				}
			})
		);
	}
	console.log(`Resolved ${geoHits}/${unresolvedAddrs.size} blank-BBL addresses via GeoSearch.`);

	// Aggregate by BBL
	const byBbl = {};
	let matchedRows = 0;
	let unmatchedRows = 0;

	for (const item of resolvedRows) {
		const bbl = item.bbl || (item.lookupKey ? geoCache.get(item.lookupKey) : '') || '';
		if (!/^[1-5]\d{9}$/.test(bbl)) {
			unmatchedRows++;
			continue;
		}
		matchedRows++;
		const { r, house, street } = item;
		const dt = toIsoDate(r.violation_date);
		const resp = cleanRespondent(r.respondent_last_name);
		const addr = house && street ? titleCase(`${house} ${street}`) : null;
		const pen = parseFloat(
			String(r.penalty_imposed || r.total_violation_amount || r.balance_due || '0').replace(/,/g, '')
		);
		const penaltyVal = Number.isFinite(pen) && pen > 0 ? pen : 0;
		const chargeRaw = `${r.charge_1_code_description || ''} ${r.charge_2_code_description || ''}`.trim();
		const chargeLabel = /OWNER\s+OR\s+PERSON\s+IN\s+CHARGE/i.test(chargeRaw)
			? 'Unlicensed cannabis violation (owner/operator)'
			: 'Unlicensed cannabis sale by place of business';

		let cur = byBbl[bbl];
		if (!cur) {
			cur = {
				count: 0,
				latestDate: null,
				earliestDate: null,
				agency: 'NYC Sheriff',
				respondent: null,
				address: addr,
				charge: chargeLabel,
				totalPenalty: 0,
				isCannabis: true
			};
			byBbl[bbl] = cur;
		}

		cur.count += 1;
		cur.totalPenalty = Math.round(cur.totalPenalty + penaltyVal);
		if (dt) {
			if (!cur.latestDate || dt > cur.latestDate) {
				cur.latestDate = dt;
				if (resp) cur.respondent = resp;
				if (addr) cur.address = addr;
			}
			if (!cur.earliestDate || dt < cur.earliestDate) {
				cur.earliestDate = dt;
			}
		}
		if (!cur.respondent && resp) cur.respondent = resp;
		if (!cur.address && addr) cur.address = addr;
	}

	const output = {
		generatedAt: new Date().toISOString(),
		source: 'NYC Open Data OATH Hearings (jz4z-kudi) — NYC Sheriff Cannabis Violations (ABE*)',
		totalRows: rows.length,
		matchedRows,
		unmatchedRows,
		bblCount: Object.keys(byBbl).length,
		byBbl
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(output));
	const sizeKb = Math.round(fs.statSync(OUT_PATH).size / 1024);
	console.log(
		`Wrote ${OUT_PATH} (${sizeKb} KB): ${output.bblCount} unique NYC buildings (${matchedRows}/${rows.length} rows matched).`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
