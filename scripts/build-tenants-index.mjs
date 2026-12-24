#!/usr/bin/env node
/**
 * Builds a compact, citywide BBL -> Business Name static index from:
 *   - NYC DOHMH restaurants (43nn-pn8j, code 'R')
 *   - NYC DCWP active retail/service licenses (w7w3-xahh, code 'L')
 *   - NYC DOT Dining Out NYC active sidewalk/roadway cafes (fpeh-f7ci, code 'D')
 *   - NYS Ag & Markets Retail Food Stores — bodegas/delis/grocers/pharmacies (9a8c-vfzj, code 'G')
 *   - NYS OCM Active Adult-Use Cannabis Dispensaries (jskf-tt3q, code 'C')
 *
 * Filtered strictly to BBLs that appear in our 349 commercial clusters so the file stays
 * compact while giving 0ms instant business names across all 5 boroughs.
 */
import fs from 'node:fs';
import { classifyDohmhTenant, compactDohmhStatusCode } from '../src/lib/tenantStatus.js';
import { diffAndArchiveVanishedTenants } from '../src/lib/tenantHistoryDiff.js';
import { loadCondoUnitMap } from './lib/condo-map.mjs';

function loadSocrataToken() {
	if (process.env.SOCRATA_APP_TOKEN) return process.env.SOCRATA_APP_TOKEN.trim();
	try {
		const raw = fs.readFileSync('.env', 'utf8');
		const m = raw.match(/^SOCRATA_APP_TOKEN=(.+)$/m);
		if (m) return m[1].trim().replace(/^['"]|['"]$/g, '');
	} catch {
		// no local .env
	}
	return '';
}

const SOCRATA_TOKEN = loadSocrataToken();

function cleanBusinessName(raw) {
	let s = (raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	s = s
		.replace(
			/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|CORPORATION|LTD\.?|LIMITED|L\.?P\.?|CO\.?|N\.?Y\.?)\s*$/i,
			''
		)
		.replace(/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|LTD\.?)\s*$/i, '')
		.trim();
	if (!s) return '';
	return s
		.toLowerCase()
		.replace(/(^|[\s\-/&(])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(Nyc|Bbq|Cvs|Atm|Usa|Dba|Ii|Iii)\b/g, (m) => m.toUpperCase());
}

const COUNTY_TO_BORO = {
	'NEW YORK': '1',
	MANHATTAN: '1',
	BRONX: '2',
	KINGS: '3',
	BROOKLYN: '3',
	QUEENS: '4',
	RICHMOND: '5',
	'STATEN ISLAND': '5'
};

function normStreet(raw) {
	let s = String(raw || '')
		.toUpperCase()
		.replace(/[^A-Z0-9\s-]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	s = s
		.replace(/\bAVENUE OF THE AMERICAS\b/g, '6 AVE')
		.replace(/\bSIXTH AVE(NUE)?\b/g, '6 AVE')
		.replace(/\bFIFTH AVE(NUE)?\b/g, '5 AVE')
		.replace(/\bSEVENTH AVE(NUE)?\b/g, '7 AVE')
		.replace(/\bEIGHTH AVE(NUE)?\b/g, '8 AVE')
		.replace(/\bNINTH AVE(NUE)?\b/g, '9 AVE')
		.replace(/\bTENTH AVE(NUE)?\b/g, '10 AVE')
		.replace(/\bFIRST AVE(NUE)?\b/g, '1 AVE')
		.replace(/\bSECOND AVE(NUE)?\b/g, '2 AVE')
		.replace(/\bTHIRD AVE(NUE)?\b/g, '3 AVE')
		.replace(/\bFOURTH AVE(NUE)?\b/g, '4 AVE')
		.replace(/\b(\d+)(ST|ND|RD|TH)\b/g, '$1')
		.replace(/\bSTREET\b/g, 'ST')
		.replace(/\bAVENUE\b/g, 'AVE')
		.replace(/\bBOULEVARD\b/g, 'BLVD')
		.replace(/\bPLACE\b/g, 'PL')
		.replace(/\bROAD\b/g, 'RD')
		.replace(/\bDRIVE\b/g, 'DR')
		.replace(/\bPARKWAY\b/g, 'PKWY')
		.replace(/\bBROADWAY\b/g, 'BDWY')
		.replace(/\bWEST\b/g, 'W')
		.replace(/\bEAST\b/g, 'E')
		.replace(/\bNORTH\b/g, 'N')
		.replace(/\bSOUTH\b/g, 'S')
		.replace(/\s+/g, ' ')
		.trim();
	return s;
}

function parseAddrKey(boroCode, fullAddr) {
	const raw = String(fullAddr || '').trim().toUpperCase();
	const m = raw.match(/^(\d+[A-Z]?(?:-\d+[A-Z]?)?)\s+(.+)$/);
	if (!m) return '';
	const num = m[1].replace(/^0+/, '') || m[1];
	const st = normStreet(m[2].replace(/\b(APT|UNIT|STE|SUITE|FL|FLOOR|STORE|#)\b.*$/i, '').trim());
	if (!num || !st) return '';
	return `${boroCode}|${num}|${st}`;
}

// 1. Collect all commercial BBLs, normalized address keys, and spatial lookup grid across all 349 cluster shards
const targetBbls = new Set();
const addrToBbl = new Map();
const coordBuckets = new Map(); // `${Math.floor(lat*2000)}:${Math.floor(lng*2000)}` -> [{bbl, lat, lng, num}]

function addCoordEntry(bbl, lat, lng, addr) {
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
	const k = `${Math.floor(lat * 2000)}:${Math.floor(lng * 2000)}`;
	let arr = coordBuckets.get(k);
	if (!arr) {
		arr = [];
		coordBuckets.set(k, arr);
	}
	const numMatch = String(addr || '').trim().match(/^(\d+(?:-\d+)?)/);
	arr.push({ bbl, lat, lng, num: numMatch ? numMatch[1] : '' });
}

function matchBblByAddrOrCoord(boroCode, houseNum, streetName, lat, lng) {
	const full = `${houseNum || ''} ${streetName || ''}`.trim();
	const key = parseAddrKey(boroCode, full);
	if (key && addrToBbl.has(key)) return addrToBbl.get(key);

	// Spatial fallback: only accept very tight coordinate match (<22m) and compatible house number when available
	if (Number.isFinite(lat) && Number.isFinite(lng)) {
		const by = Math.floor(lat * 2000);
		const bx = Math.floor(lng * 2000);
		const numClean = String(houseNum || '').trim().match(/^(\d+(?:-\d+)?)/)?.[1] || '';
		let best = null;
		let bestDist = Infinity;
		for (let dy = -1; dy <= 1; dy++) {
			for (let dx = -1; dx <= 1; dx++) {
				const arr = coordBuckets.get(`${by + dy}:${bx + dx}`);
				if (!arr) continue;
				for (const item of arr) {
					if (item.bbl[0] !== boroCode) continue;
					const dLat = (item.lat - lat) * 111320;
					const dLng = (item.lng - lng) * 111320 * Math.cos((lat * Math.PI) / 180);
					const dist = Math.hypot(dLat, dLng);
					if (dist > 22) continue;
					if (numClean && item.num && item.num !== numClean) continue;
					if (dist < bestDist) {
						bestDist = dist;
						best = item.bbl;
					}
				}
			}
		}
		if (best) return best;
	}
	return '';
}

const shardFiles = fs.readdirSync('static/data/clusters').filter((f) => f.endsWith('.json'));
for (const f of shardFiles) {
	const shard = JSON.parse(fs.readFileSync(`static/data/clusters/${f}`, 'utf8'));
	for (const det of Object.values(shard.segmentDetails || {})) {
		for (const sf of det.storefronts || []) {
			const b = String(sf.bbl || '').split('.')[0].trim();
			if (!/^[1-5]\d{9}$/.test(b)) continue;
			targetBbls.add(b);
			const key = parseAddrKey(b[0], sf.address);
			if (key && !addrToBbl.has(key)) addrToBbl.set(key, b);
			if (Number.isFinite(sf.lat) && Number.isFinite(sf.lng)) {
				addCoordEntry(b, sf.lat, sf.lng, sf.address);
			}
		}
	}
}
const condoMap = loadCondoUnitMap('static/data');
console.log(
	`Collected ${targetBbls.size} commercial BBLs (${addrToBbl.size} address keys, ${condoMap.billingToUnits.size} condo billing lots) across ${shardFiles.length} clusters.`
);

// Compact tuple per tenant:
// [name, category, source ('R'=DOHMH, 'L'=DCWP, 'D'=DINING_OUT, 'G'=NYS_AG, 'C'=OCM), status ('a'=active,'r'=recent,'f'=former), lastDate]
const byBbl = new Map();
function addTenantDirect(bbl, name, cat, src, status, date) {
	if (!targetBbls.has(bbl) || !name) return;
	const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
	if (!key || key.length < 2) return;
	if (!byBbl.has(bbl)) byBbl.set(bbl, new Map());
	const m = byBbl.get(bbl);
	const prev = m.get(key);
	const rank = { a: 3, r: 2, f: 1 };
	const srcPriority = { C: 5, D: 4, R: 3, G: 2, L: 1 };
	if (
		!prev ||
		rank[status] > rank[prev[3]] ||
		(rank[status] === rank[prev[3]] &&
			((srcPriority[src] || 0) > (srcPriority[prev[2]] || 0) ||
				((srcPriority[src] || 0) === (srcPriority[prev[2]] || 0) && (date || '') > (prev[4] || ''))))
	) {
		m.set(key, [name, cat, src, status, date || '']);
	}
}
function addTenant(rawBbl, name, cat, src, status, date) {
	const matchedBbls = condoMap.resolveTargetBbls(rawBbl, (b) => targetBbls.has(b));
	for (const bbl of matchedBbls) {
		addTenantDirect(bbl, name, cat, src, status, date);
	}
}

async function fetchWithRetry(url, attempts = 8) {
	const headers = { Accept: 'application/json' };
	if (SOCRATA_TOKEN && url.includes('data.cityofnewyork.us')) {
		headers['X-App-Token'] = SOCRATA_TOKEN;
	}
	for (let i = 0; i < attempts; i++) {
		try {
			const res = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
			if (res.ok) return await res.json();
			if (res.status !== 429 && res.status < 500) {
				throw new Error(`HTTP ${res.status} on ${url.slice(0, 100)}`);
			}
		} catch (e) {
			if (i === attempts - 1) throw e;
		}
		await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
	}
	throw new Error(`Exhausted retries on ${url.slice(0, 100)}`);
}

async function fetchAll(baseUrl, select, extraParams = {}) {
	const rows = [];
	const limit = 50000;
	const orderParam = extraParams.$group || extraParams.$order ? {} : { $order: ':id' };
	for (let offset = 0; offset < 250000; offset += limit) {
		const params = new URLSearchParams({
			$select: select,
			$limit: String(limit),
			$offset: String(offset),
			...orderParam,
			...extraParams
		});
		const batch = await fetchWithRetry(`${baseUrl}?${params.toString()}`);
		if (!Array.isArray(batch)) break;
		rows.push(...batch);
		console.log(`  fetched ${batch.length} rows (total ${rows.length}) from ${baseUrl.slice(-14)}`);
		if (batch.length < limit) break;
	}
	return rows;
}

// Load previous DOHMH/DCWP entries as fallback if NYC Open Data has a transient outage
let prevByBbl = {};
try {
	const prev = JSON.parse(fs.readFileSync('static/data/nyc-tenants-index.json', 'utf8'));
	if (prev?.byBbl) prevByBbl = prev.byBbl;
} catch {
	// fresh build
}

function restorePrevSource(srcCode) {
	let restored = 0;
	for (const [bbl, rows] of Object.entries(prevByBbl)) {
		for (const row of rows || []) {
			if (row[2] === srcCode) {
				addTenant(bbl, row[0], row[1], row[2], row[3], row[4]);
				restored++;
			}
		}
	}
	return restored;
}

const succeededSources = new Set();

// 1. NYC DOHMH restaurants (43nn-pn8j)
try {
	console.log('Fetching NYC DOHMH restaurants (43nn-pn8j)...');
	const dohmh = await fetchAll(
		'https://data.cityofnewyork.us/resource/43nn-pn8j.json',
		'bbl,dba,cuisine_description,max(inspection_date) as last_date',
		{ $where: 'bbl IS NOT NULL AND dba IS NOT NULL', $group: 'bbl,dba,cuisine_description' }
	);
	let awaitingCount = 0;
	for (const r of dohmh) {
		const bbl = String(r.bbl || '').split('.')[0].trim();
		const name = cleanBusinessName(r.dba);
		const classified = classifyDohmhTenant({ lastDateRaw: r.last_date });
		if (classified.awaitingInspection) awaitingCount++;
		const stCode = compactDohmhStatusCode(r.last_date);
		const cat = r.cuisine_description && r.cuisine_description !== 'Other' ? r.cuisine_description : 'Food & Drink';
		addTenant(bbl, name, cat, 'R', stCode, classified.lastDate || '');
	}
	if (dohmh.length >= 1000) succeededSources.add('R');
	console.log(`  processed ${dohmh.length} DOHMH rows (${awaitingCount} newly permitted / awaiting first inspection).`);
} catch (err) {
	const n = restorePrevSource('R');
	console.warn(`  DOHMH fetch failed (${err.message}); preserved ${n} prior DOHMH rows.`);
}

// 2. NYC DCWP active licenses (w7w3-xahh)
try {
	console.log('Fetching NYC DCWP active licenses (w7w3-xahh)...');
	const dcwp = await fetchAll(
		'https://data.cityofnewyork.us/resource/w7w3-xahh.json',
		'bbl,business_name,business_category,license_status,lic_expir_dd',
		{ $where: "bbl IS NOT NULL AND business_name IS NOT NULL AND license_status = 'Active'" }
	);
	const todayIso = new Date().toISOString().slice(0, 10);
	for (const r of dcwp) {
		const bbl = String(r.bbl || '').split('.')[0].trim();
		const name = cleanBusinessName(r.business_name);
		const cat = String(r.business_category || 'Licensed Business').split(' - ')[0];
		const rawDt = String(r.lic_expir_dd || '').slice(0, 10);
		const dt = rawDt && rawDt > todayIso ? todayIso : rawDt;
		addTenant(bbl, name, cat, 'L', 'a', dt);
	}
} catch (err) {
	const n = restorePrevSource('L');
	console.warn(`  DCWP fetch failed (${err.message}); preserved ${n} prior DCWP rows.`);
}

// 3. NYC DOT Dining Out NYC active outdoor cafes (fpeh-f7ci)
let diningMatched = 0;
try {
	console.log('Fetching NYC Dining Out active sidewalk/roadway cafes (fpeh-f7ci)...');
	const dining = await fetchAll(
		'https://data.cityofnewyork.us/resource/fpeh-f7ci.json',
		'bbl,assumed_name_s,business_legal_name,license_type,license_status,license_issue_date',
		{ $where: "bbl IS NOT NULL AND license_status = 'Issued'" }
	);
	for (const r of dining) {
		const bbl = String(r.bbl || '').split('.')[0].trim();
		const name = cleanBusinessName(r.assumed_name_s || r.business_legal_name);
		if (!name || condoMap.resolveTargetBbls(bbl, (b) => targetBbls.has(b)).length === 0) continue;
		const cafeType = String(r.license_type || '').trim();
		const cat = cafeType ? `Outdoor Dining (${cafeType})` : 'Outdoor Dining';
		const dt = String(r.license_issue_date || '').slice(0, 10);
		addTenant(bbl, name, cat, 'D', 'a', dt);
		diningMatched++;
	}
	if (dining.length >= 50) succeededSources.add('D');
	console.log(`  matched ${diningMatched} active Dining Out NYC cafe rows to cluster BBLs.`);
} catch (err) {
	console.warn('  Dining Out NYC fetch skipped:', err.message);
}

// 4. NYS Ag & Markets Retail Food Stores — bodegas, delis, supermarkets, grocers (9a8c-vfzj)
let retailFoodMatched = 0;
try {
	console.log('Fetching NYS Retail Food Stores in NYC (9a8c-vfzj)...');
	const stores = await fetchAll(
		'https://data.ny.gov/resource/9a8c-vfzj.json',
		'county,dba_name,entity_name,street_number,street_name,square_footage,georeference',
		{
			$where:
				"county in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND') AND operation_type = 'Store' AND dba_name IS NOT NULL"
		}
	);
	for (const r of stores) {
		const boro = COUNTY_TO_BORO[String(r.county || '').toUpperCase().trim()];
		if (!boro) continue;
		const coords = r.georeference?.coordinates;
		const lng = Array.isArray(coords) ? Number(coords[0]) : NaN;
		const lat = Array.isArray(coords) ? Number(coords[1]) : NaN;
		const bbl = matchBblByAddrOrCoord(boro, r.street_number, r.street_name, lat, lng);
		if (!bbl) continue;
		const name = cleanBusinessName(r.dba_name || r.entity_name);
		if (!name) continue;
		const sqft = parseInt(String(r.square_footage || '0'), 10) || 0;
		const cat =
			/\b(PHARMACY|DRUGS|CVS|WALGREENS|DUANE READE|RITE AID)\b/i.test(name)
				? 'Pharmacy / Market'
				: /\b(DELI|BODEGA|GRILL)\b/i.test(name)
					? 'Deli / Bodega'
					: /\b(BAKERY|BAGEL|DONUT|SWEETS|CANDY)\b/i.test(name)
						? 'Bakery / Specialty Food'
						: sqft >= 8000
							? 'Supermarket'
							: 'Grocery / Market';
		addTenant(bbl, name, cat, 'G', 'a', '');
		retailFoodMatched++;
	}
	console.log(`  matched ${retailFoodMatched} NYS Retail Food Stores to cluster BBLs.`);
} catch (err) {
	console.warn('  NYS Retail Food Stores fetch skipped:', err.message);
}

// 5. NYS OCM Adult-Use Cannabis Dispensaries (jskf-tt3q)
let ocmMatched = 0;
try {
	console.log('Fetching NYS OCM Active Adult-Use Cannabis Dispensaries (jskf-tt3q)...');
	const ocm = await fetchAll(
		'https://data.ny.gov/resource/jskf-tt3q.json',
		'county,dba,entity_name,address_line_1,issued_date,operational_status,license_type_code',
		{
			$where:
				"license_type_code = 'OCMRETL' AND license_status_code = 'LICACT' AND county in ('New York','Kings','Queens','Bronx','Richmond')"
		}
	);
	for (const r of ocm) {
		const boro = COUNTY_TO_BORO[String(r.county || '').toUpperCase().trim()];
		if (!boro) continue;
		const addr = String(r.address_line_1 || '').trim();
		const m = addr.match(/^(\d+[A-Z]?(?:-\d+[A-Z]?)?)\s+(.+)$/);
		const bbl = m ? matchBblByAddrOrCoord(boro, m[1], m[2], NaN, NaN) : '';
		if (!bbl) continue;
		const name = cleanBusinessName(r.dba || r.entity_name);
		if (!name) continue;
		const dt = String(r.issued_date || '').slice(0, 10);
		addTenant(bbl, name, 'Licensed Cannabis Dispensary', 'C', 'a', dt);
		ocmMatched++;
	}
	console.log(`  matched ${ocmMatched} NYS OCM retail dispensaries to cluster BBLs.`);
} catch (err) {
	console.warn('  NYS OCM fetch skipped:', err.message);
}

const fullByBbl = {};
const out = {};
const rank = { a: 3, r: 2, f: 1 };
const srcOrder = { C: 5, D: 4, R: 3, G: 2, L: 1 };
for (const [bbl, m] of byBbl.entries()) {
	const sorted = [...m.values()].sort(
		(a, b) =>
			rank[b[3]] - rank[a[3]] ||
			(srcOrder[b[2]] || 0) - (srcOrder[a[2]] || 0) ||
			(b[4] || '').localeCompare(a[4] || '')
	);
	fullByBbl[bbl] = sorted;
	out[bbl] = sorted.slice(0, 6);
}

const outPath = 'static/data/nyc-tenants-index.json';
fs.writeFileSync(outPath, JSON.stringify({ syncedAt: new Date().toISOString(), byBbl: out }));
const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
console.log(`Wrote ${outPath}: ${Object.keys(out).length} BBLs (${sizeKb} KB uncompressed).`);

// Append-only snapshot diff archive: diff against the UNTRUNCATED fullByBbl map so active tenants
// ranked #7+ on dense multi-tenant buildings are never falsely archived as vanished.
const historyPath = 'static/data/nyc-tenants-history.json';
let existingHistory = {};
try {
	const prevHist = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
	if (prevHist?.byBbl) existingHistory = prevHist.byBbl;
} catch {
	// fresh archive
}
const diffed = diffAndArchiveVanishedTenants({
	prevByBbl,
	nextByBbl: fullByBbl,
	existingHistory,
	succeededSources
});
fs.writeFileSync(
	historyPath,
	JSON.stringify({
		updatedAt: new Date().toISOString(),
		count: diffed.totalEntries,
		byBbl: diffed.byBbl
	})
);
console.log(
	`Wrote ${historyPath}: ${diffed.totalEntries} archived historical restaurants across ${Object.keys(diffed.byBbl).length} BBLs (+${diffed.newlyArchived} newly archived).`
);
