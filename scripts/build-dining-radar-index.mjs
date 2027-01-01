#!/usr/bin/env node
/**
 * Builds static/data/nyc-dining-radar.json — NYC's "Before Eater Knows" Restaurant Opening Radar.
 *
 * Aggregates 100% public NYC/NYS municipal restaurant & hospitality signals across NYC's 349
 * commercial corridors and enriches each space with what used to be in that room:
 *   1. Just Opened (0–180 days):
 *      - NYC DOHMH newly permitted restaurants awaiting first inspection (`43nn-pn8j`, 1900-01-01)
 *      - NYS SLA newly issued on-premises restaurant/bar/tavern liquor licenses (`9s3h-dpkz`, last 180d)
 *      - Verified hospitality reopenings/openings from `static/data/nyc-openings-index.json`
 *   2. Liquor License Pending (2–6 months out):
 *      - NYS SLA Pending on-premises restaurant/bar/tavern applications (`f8i8-k2gm`)
 *   3. Cross-referenced Room History ("Previously here"):
 *      - NYS SLA Inactive liquor licenses (`6dg3-2z7i`, 2018–present) matched strictly by street address
 *      - Daily DOHMH / Dining Out snapshot archive (`static/data/nyc-tenants-history.json`)
 *      - Verified post-DOF commercial closings (`static/data/nyc-closings-index.json`)
 *      - Michelin & James Beard honors (`static/data/nyc-dining-honors.json`) for "Former Michelin room" flags
 *
 * Usage:
 *   node scripts/build-dining-radar-index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { foldTenantName, tenantNamesMatch } from '../src/lib/tenantStatus.js';
import { loadCondoUnitMap } from './lib/condo-map.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const OUT_PATH = path.join(DATA_DIR, 'nyc-dining-radar.json');

// Load .env locally if SOCRATA_APP_TOKEN is not already set
if (!process.env.SOCRATA_APP_TOKEN) {
	const envPath = path.join(ROOT, '.env');
	if (fs.existsSync(envPath)) {
		for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
			if (!m) continue;
			const val = m[2].replace(/^['"]|['"]$/g, '').trim();
			if (!process.env[m[1]]) process.env[m[1]] = val;
		}
	}
}

const SOCRATA_TOKEN = (process.env.SOCRATA_APP_TOKEN || '').trim();

const SLA_COUNTY_TO_BORO = {
	'NEW YORK': '1',
	BRONX: '2',
	KINGS: '3',
	QUEENS: '4',
	RICHMOND: '5'
};

const ON_PREM_INCLUDE_RE =
	/\b(on[\s-]?premises|restaurant|tavern|bar|eating\s+place|wine|cider|cabaret|cocktail|club|hotel)\b/i;
const ON_PREM_EXCLUDE_RE =
	/\b(grocery|drug\s+store|liquor\s+store|wine\s+store|package|wholesale|cater|boat|vessel|railroad|airline|ballpark|stadium|bed\s*&?\s*breakfast|micro-?brewer|farm\s+distiller|warehouse|importer)\b/i;

const NON_PUBLIC_FOOD_RE =
	/\b(public\s+school|p\.?s\.?\s+\d+|high\s+school|middle\s+school|elementary\s+school|charter\s+school|nursing\s+home|hospital|medical\s+center|employee\s+cafeteria|corporate\s+dining|sodexo|aramark|compass\s+group|flik|canteen|commissary|day\s+care|head\s+start|senior\s+center|shelter|winter\s+village|holiday\s+market|concession|stadium|barclays\s+center|citi\s+field|yankee\s+stadium)\b|\b(stand|kiosk|booth|cart)\s*$/i;

const HOSPITALITY_TEXT_RE =
	/\b(restaurant|bar|tavern|bistro|cafe|café|coffee|bakery|patisserie|pizzeria|pizza|ramen|sushi|omakase|izakaya|trattoria|osteria|brasserie|taqueria|diner|steakhouse|deli|bagel|gelato|ice\s+cream|wine\s+bar|cocktail|lounge|pub|brewery|taproom|kitchen|grill|noodle|dumpling|dim\s+sum|burger|taco|thai|korean|japanese|italian|french|mexican|indian|chinese|mediterranean|seafood|oyster|tea\s+house|matcha|liquor\s+license|on-premises)\b/i;

function socrataHeaders(url = '') {
	const h = { Accept: 'application/json' };
	if (SOCRATA_TOKEN && url.includes('data.cityofnewyork.us')) {
		h['X-App-Token'] = SOCRATA_TOKEN;
	}
	return h;
}

export async function fetchJsonWithRetry(
	url,
	label,
	{ attempts = 5, timeoutMs = 45000, baseDelayMs = 1500, fetchImpl = fetch } = {}
) {
	let lastErr = null;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			const res = await fetchImpl(url, {
				headers: socrataHeaders(url),
				signal: AbortSignal.timeout(timeoutMs)
			});
			if (res.ok) {
				const data = await res.json();
				if (!Array.isArray(data)) {
					throw new Error(`${label} returned non-array JSON payload`);
				}
				return data;
			}
			const err = new Error(`${label} HTTP ${res.status}`);
			// Fail fast on non-retryable 4xx (other than 429 rate-limit)
			if (res.status !== 429 && res.status < 500) {
				throw err;
			}
			lastErr = err;
			console.warn(`  [warn] ${label} attempt ${attempt}/${attempts} returned HTTP ${res.status}`);
		} catch (err) {
			lastErr = err;
			if (/HTTP 4(?!29)\d\d/.test(String(err?.message || ''))) throw err;
			console.warn(
				`  [warn] ${label} attempt ${attempt}/${attempts} failed: ${err?.message || err}`
			);
		}
		if (attempt < attempts && baseDelayMs > 0) {
			const delay = baseDelayMs * attempt + Math.floor(Math.random() * 400);
			await new Promise((r) => setTimeout(r, delay));
		}
	}
	throw new Error(
		`${label} failed after ${attempts} attempts: ${lastErr?.message || lastErr || 'unknown error'}`
	);
}

export function validateDiningRadarPayload(payload) {
	const totals = payload?.totals || {};
	const topCorridors = Array.isArray(payload?.topCorridors) ? payload.topCorridors : [];
	if ((totals.total || 0) < 500) {
		throw new Error(`Refusing to overwrite dining radar: total=${totals.total || 0} (< 500)`);
	}
	if ((totals.justOpened || 0) < 300) {
		throw new Error(
			`Refusing to overwrite dining radar: justOpened=${totals.justOpened || 0} (< 300)`
		);
	}
	if ((totals.liquorPending || 0) < 100) {
		throw new Error(
			`Refusing to overwrite dining radar: liquorPending=${totals.liquorPending || 0} (< 100)`
		);
	}
	if ((totals.withHistory || 0) < 200) {
		throw new Error(
			`Refusing to overwrite dining radar: withHistory=${totals.withHistory || 0} (< 200)`
		);
	}
	if (topCorridors.length < 10) {
		throw new Error(
			`Refusing to overwrite dining radar: topCorridors=${topCorridors.length} (< 10)`
		);
	}
}

function normAddr(raw) {
	return String(raw || '')
		.toUpperCase()
		.replace(/\bAVENUE OF THE AMERICAS\b/g, '6 AVE')
		.replace(/\bADAM CLAYTON POWELL(?: JR)?\b/g, '7 AVE')
		.replace(/\bFREDERICK DOUGLASS\b/g, '8 AVE')
		.replace(/\bMALCOLM X\b/g, 'LENOX')
		.replace(/\bFIRST\b/g, '1')
		.replace(/\bSECOND\b/g, '2')
		.replace(/\bTHIRD\b/g, '3')
		.replace(/\bFOURTH\b/g, '4')
		.replace(/\bFIFTH\b/g, '5')
		.replace(/\bSIXTH\b/g, '6')
		.replace(/\bSEVENTH\b/g, '7')
		.replace(/\bEIGHTH\b/g, '8')
		.replace(/\bNINTH\b/g, '9')
		.replace(/\bTENTH\b/g, '10')
		.replace(/\bELEVENTH\b/g, '11')
		.replace(/\bTWELFTH\b/g, '12')
		.replace(/\bBOULEVARD\b/g, 'BLVD')
		.replace(/\bSTREET\b/g, 'ST')
		.replace(/\bAVENUE\b/g, 'AVE')
		.replace(/\bPLACE\b/g, 'PL')
		.replace(/\bROAD\b/g, 'RD')
		.replace(/\bPARKWAY\b/g, 'PKWY')
		.replace(/\bWEST\b/g, 'W')
		.replace(/\bEAST\b/g, 'E')
		.replace(/\bNORTH\b/g, 'N')
		.replace(/\bSOUTH\b/g, 'S')
		.replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1')
		.replace(/[^A-Z0-9 -]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function parseAddrKeys(raw) {
	const n = normAddr(raw);
	if (!n) return [];
	// Strip unit/floor suffixes after the street name
	const stripped = n.replace(
		/\s+(?:GROUND|1ST|2ND|3RD|STORE|UNIT|STE|SUITE|APT|FL|FLOOR|NORTH|SOUTH|EAST|WEST\s+SIDE|AKA|DBA|SPACE|FRONT|REAR|CELLAR|BASEMENT|BSMT|PART|PORTION|LOBBY|ROOF|MEZZANINE).*$/,
		''
	);
	const m = stripped.match(/^(\d+)(?:\s*(?:[-&/]|TO)\s*(\d+))?\s+(.+)$/);
	if (!m) return [];
	const num1 = m[1];
	const num2 = m[2];
	const street = m[3]
		.replace(/\b(ST|AVE|BLVD|PL|RD|PKWY|DR|LN|CT|TER|SQ)\b/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!street) return [];
	if (num2 && num2 !== num1) {
		const a = parseInt(num1, 10);
		const b = parseInt(num2, 10);
		// Expand Manhattan/Brooklyn street ranges (e.g. 52-58 -> 52, 54, 56, 58); keep Queens hyphenated (e.g. 82-15) intact
		if (Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 20) {
			const step = (b - a) % 2 === 0 ? 2 : 1;
			const keys = [];
			for (let x = a; x <= b; x += step) keys.push(`${x}|${street}`);
			return keys;
		}
		return [`${num1}-${num2}|${street}`];
	}
	return [`${num1}|${street}`];
}

function cleanName(raw) {
	let s = String(raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	// Strip leading bracket tags like "[main Bar] Layaway"
	s = s.replace(/^\[[^\]]+\]\s*/, '').trim();
	// Prefer DBA portion if string contains "D/B/A"
	const dbaM = s.match(/\bD\/?B\/?A\.?\s+(.+)$/i);
	if (dbaM && dbaM[1].trim().length >= 2) s = dbaM[1].trim();
	// Strip trailing legal suffixes
	s = s
		.replace(
			/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|CORPORATION|LTD\.?|LIMITED|L\.?P\.?|CO\.?|N\.?Y\.?|HOLDINGS?|HOSPITALITY\s+GROUP|MANAGEMENT|VENTURES|ENTERPRISES?)\s*$/i,
			''
		)
		.replace(/[,.]?\s+\b(INC\.?|L\.?L\.?C\.?|CORP\.?|LTD\.?)\s*$/i, '')
		.replace(/\s+&\s+.*$/, (m) => (/\b(ftk|llc|corp|inc)\b/i.test(m) ? '' : m))
		.replace(/\s+\bL\.?L\.?C\.?\b/gi, '')
		.trim();
	if (!s || /^(\d+|TBD|PENDING|UNKNOWN|N\/?A|NONE|NEW\s+ENTITY|ENTITY\s+TO\s+BE\s+FORMED)$/i.test(s)) {
		return '';
	}
	return s
		.toLowerCase()
		.replace(/(^|[\s\-/&(])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(Nyc|Bbq|Usa|Dba|Ii|Iii|Sla|Dob)\b/g, (m) => m.toUpperCase());
}

function formatLicenseDesc(raw) {
	const s = String(raw || '').trim();
	if (!s) return 'Liquor License';
	if (/on[\s-]?premises\s+liquor/i.test(s)) return 'Full Liquor License';
	if (/restaurant\s+wine/i.test(s)) return 'Restaurant Wine & Beer';
	if (/tavern\s+wine/i.test(s)) return 'Tavern Wine & Beer';
	if (/eating\s+place\s+beer/i.test(s)) return 'Eating Place Beer';
	if (/bar\/?tavern/i.test(s)) return 'Bar / Tavern Liquor';
	if (/cabaret/i.test(s)) return 'Cabaret Liquor';
	return s.replace(/\s+/g, ' ').slice(0, 40);
}

function isEntityPlaceholder(name) {
	return /^\d+\s+[a-z]+\s+(st|ave|blvd|rd|pl|broadway)/i.test(name) ||
		/\b(llc|corp|inc|holdings|restaurant\s+group|hospitality\s+group)\b/i.test(name);
}

function haversineM(lat1, lng1, lat2, lng2) {
	const dLat = (lat2 - lat1) * 111320;
	const dLng = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
	return Math.round(Math.hypot(dLat, dLng));
}

function loadClusterIndex() {
	const clustersMeta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-clusters.json'), 'utf8'));
	const clusterById = new Map();
	for (const f of clustersMeta.clusters?.features || []) {
		clusterById.set(f.properties.id, f.properties);
	}

	const byBbl = new Map();
	const byAddr = new Map(); // `${boro}|${num}|${street}` -> loc[]

	const shardFiles = fs
		.readdirSync(path.join(DATA_DIR, 'clusters'))
		.filter((f) => f.endsWith('.json'));

	for (const f of shardFiles) {
		const shard = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'clusters', f), 'utf8'));
		const cid = shard.cluster?.id;
		if (!cid || !shard.segmentDetails) continue;
		const cProps = clusterById.get(cid);
		const borough = cProps?.borough || 'Manhattan';
		const clusterName = cProps?.name || cid;

		for (const [sid, det] of Object.entries(shard.segmentDetails)) {
			for (const sf of det.storefronts || []) {
				const bbl = String(sf.bbl || '').split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl)) continue;
				const boroCode = bbl[0];
				const address = (sf.address || det.streetName || '').trim();
				const rec = {
					bbl,
					boroCode,
					cid,
					sid,
					address,
					borough,
					clusterName,
					lat: sf.lat,
					lng: sf.lng,
					vacant: Boolean(sf.vacant)
				};
				if (!byBbl.has(bbl)) byBbl.set(bbl, rec);
				for (const k of parseAddrKeys(address)) {
					const fullK = `${boroCode}|${k}`;
					if (!byAddr.has(fullK)) byAddr.set(fullK, []);
					const arr = byAddr.get(fullK);
					if (!arr.some((x) => x.bbl === bbl)) arr.push(rec);
				}
			}
		}
	}

	// Alias condo billing BBLs (7501+) so DOHMH permits filed on billing lots match condo storefronts
	const condoMap = loadCondoUnitMap(DATA_DIR);
	for (const [unitBbl, rec] of [...byBbl.entries()]) {
		const billing = condoMap.unitToBilling.get(unitBbl);
		if (billing && !byBbl.has(billing)) {
			byBbl.set(billing, rec);
		}
	}

	return { byBbl, byAddr, clusterById };
}

function matchByAddr(byAddr, boroCode, rawAddr, lat, lng) {
	const keys = parseAddrKeys(rawAddr);
	for (const k of keys) {
		const cands = byAddr.get(`${boroCode}|${k}`);
		if (!cands || cands.length === 0) continue;
		if (lat && lng && Number.isFinite(lat) && Number.isFinite(lng)) {
			const near = cands
				.map((c) => ({ c, d: haversineM(lat, lng, c.lat, c.lng) }))
				.filter((x) => x.d <= 180)
				.sort((a, b) => a.d - b.d);
			if (near.length > 0) return near[0].c;
		} else {
			return cands[0];
		}
	}
	return null;
}

async function main() {
	console.log('Loading NYC commercial cluster index & history archives...');
	const { byBbl, byAddr } = loadClusterIndex();
	console.log(`  indexed ${byBbl.size.toLocaleString()} commercial BBLs across 349 clusters.`);

	const historyFile = fs.existsSync(path.join(DATA_DIR, 'nyc-tenants-history.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-tenants-history.json'), 'utf8'))
		: { byBbl: {} };
	const historyByBbl = historyFile.byBbl || {};

	const closingsFile = fs.existsSync(path.join(DATA_DIR, 'nyc-closings-index.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-closings-index.json'), 'utf8'))
		: { byBbl: {} };
	const closingsByBbl = closingsFile.byBbl || {};

	const openingsFile = fs.existsSync(path.join(DATA_DIR, 'nyc-openings-index.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-openings-index.json'), 'utf8'))
		: { byBbl: {} };
	const openingsByBbl = openingsFile.byBbl || {};

	const honorsFile = fs.existsSync(path.join(DATA_DIR, 'nyc-dining-honors.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-dining-honors.json'), 'utf8'))
		: { byBbl: {} };
	const honorsByBbl = honorsFile.byBbl || {};

	const tenantsFile = fs.existsSync(path.join(DATA_DIR, 'nyc-tenants-index.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-tenants-index.json'), 'utf8'))
		: { byBbl: {} };
	const activeTenantsByBbl = tenantsFile.byBbl || {};

	const now = new Date();
	const currentYear = now.getUTCFullYear();
	const since180d = new Date(now.getTime() - 180 * 86400 * 1000).toISOString().slice(0, 10);
	console.log(`Querying live NYC/NYS dining datasets (SLA active >= ${since180d}, DOHMH new permits, SLA pending, SLA inactive history)...`);

	const dohmhNewUrl =
		'https://data.cityofnewyork.us/resource/43nn-pn8j.json?' +
		new URLSearchParams({
			$select: 'bbl,dba,cuisine_description,building,street,boro,max(record_date) as rec_dt',
			$where: "inspection_date='1900-01-01T00:00:00.000' AND bbl IS NOT NULL AND dba IS NOT NULL",
			$group: 'bbl,dba,cuisine_description,building,street,boro',
			$limit: '5000'
		}).toString();

	const slaActiveUrl =
		'https://data.ny.gov/resource/9s3h-dpkz.json?' +
		new URLSearchParams({
			$select: 'dba,legalname,description,actualaddressofpremises,premisescounty,originalissuedate,georeference',
			$where: `upper(premisescounty) in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND') AND originalissuedate >= '${since180d}T00:00:00.000'`,
			$order: 'originalissuedate DESC',
			$limit: '5000'
		}).toString();

	const slaPendingUrl =
		'https://data.ny.gov/resource/f8i8-k2gm.json?' +
		new URLSearchParams({
			$select: 'dba,legalname,description,type,status,actual_address_of_premises,premises_county,georeference',
			$where: "upper(premises_county) in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND')",
			$limit: '10000'
		}).toString();

	// Single query for recent NYC SLA Inactive licenses (2019+) to power "Previously here" room history!
	const slaInactiveUrl =
		'https://data.ny.gov/resource/6dg3-2z7i.json?' +
		new URLSearchParams({
			$select: 'dba,legalname,description,actual_address_of_premises,premises_county,original_issue_date,expiration_date',
			$where: "upper(premises_county) in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND') AND expiration_date >= '2019-01-01T00:00:00.000'",
			$order: 'expiration_date DESC',
			$limit: '20000'
		}).toString();

	const [dohmhNewRows, slaActiveRows, slaPendingRows, slaInactiveRows] = await Promise.all([
		fetchJsonWithRetry(dohmhNewUrl, 'DOHMH New Permits'),
		fetchJsonWithRetry(slaActiveUrl, 'NYS SLA Active 180d'),
		fetchJsonWithRetry(slaPendingUrl, 'NYS SLA Pending'),
		fetchJsonWithRetry(slaInactiveUrl, 'NYS SLA Inactive History')
	]);

	console.log(
		`  fetched ${dohmhNewRows.length} DOHMH new permits, ${slaActiveRows.length} SLA Active 180d, ${slaPendingRows.length} SLA Pending, ${slaInactiveRows.length} SLA Inactive history rows.`
	);
	if (slaInactiveRows.length === 0) {
		throw new Error('NYS SLA Inactive History returned 0 rows; refusing to degrade prior-tenant lineage');
	}

	// Index SLA Inactive by normalized address key (`${boro}|${num}|${street}`) so every opening/pending
	// card can show the exact prior restaurant/bar that occupied that doorway!
	const priorByAddrKey = new Map(); // `${boro}|${num}|${street}` -> Array<{ name, endYear, startYear }>
	for (const r of slaInactiveRows) {
		const desc = String(r.description || '');
		if (ON_PREM_EXCLUDE_RE.test(desc)) continue;
		if (desc && !ON_PREM_INCLUDE_RE.test(desc)) continue;
		const boroCode = SLA_COUNTY_TO_BORO[String(r.premises_county || '').trim().toUpperCase()];
		if (!boroCode) continue;
		const name = cleanName(r.dba) || cleanName(r.legalname);
		if (!name || name.length < 2 || isEntityPlaceholder(name)) continue;
		const rawEndYear = parseInt(String(r.expiration_date || '').slice(0, 4), 10);
		const endYear =
			Number.isFinite(rawEndYear) && rawEndYear >= 1980
				? String(Math.min(rawEndYear, currentYear))
				: '';
		const rawStartYear = parseInt(String(r.original_issue_date || '').slice(0, 4), 10);
		const startYear =
			Number.isFinite(rawStartYear) && rawStartYear >= 1980 && rawStartYear <= currentYear
				? String(rawStartYear)
				: '';
		for (const k of parseAddrKeys(r.actual_address_of_premises)) {
			const fullK = `${boroCode}|${k}`;
			if (!priorByAddrKey.has(fullK)) priorByAddrKey.set(fullK, []);
			const arr = priorByAddrKey.get(fullK);
			if (!arr.some((x) => tenantNamesMatch(x.name, name))) {
				arr.push({ name, startYear: startYear || null, endYear: endYear || null });
			}
		}
	}

	// Resolve what used to be in this exact room (excluding the incoming restaurant itself!)
	function findRoomHistory(bbl, boroCode, address, incomingName) {
		const priors = [];
		const pushPrior = (name, period) => {
			if (!name || name.length < 2) return;
			if (incomingName && tenantNamesMatch(name, incomingName)) return;
			if (priors.some((p) => tenantNamesMatch(p.name, name))) return;
			priors.push({ name, period: period || null });
		};

		// 1. Exact doorway match from NYS SLA Inactive (highest address fidelity!)
		for (const k of parseAddrKeys(address)) {
			const hits = priorByAddrKey.get(`${boroCode}|${k}`);
			if (!hits) continue;
			for (const h of hits.slice(0, 3)) {
				const period =
					h.startYear && h.endYear && h.startYear !== h.endYear
						? `${h.startYear}–${h.endYear}`
						: h.endYear || null;
				pushPrior(h.name, period);
			}
		}

		// 2. Daily DOHMH / Dining Out snapshot archive for this BBL
		for (const row of historyByBbl[bbl] || []) {
			const [name, , , firstSeen, lastSeen] = row;
			const clean = cleanName(name);
			if (!clean) continue;
			const fy = String(firstSeen || '').slice(0, 4);
			const ly = String(lastSeen || '').slice(0, 4);
			const period = fy && ly && fy !== ly ? `${fy}–${ly}` : ly || fy || null;
			pushPrior(clean, period);
		}

		// 3. Verified post-DOF closing on this BBL
		const closing = closingsByBbl[bbl];
		if (closing?.label) {
			const lbl = closing.label.replace(/\s*·\s*(?:closed|license inactive)$/i, '').trim();
			if (!/^commercial eviction|closed storefront/i.test(lbl)) {
				pushPrior(lbl, closing.date ? closing.date.slice(0, 4) : null);
			}
		}

		// 4. Former Michelin / James Beard room check — ONLY if the honored restaurant is genuinely
		// no longer active on this BBL (never flag an active neighbor in a multi-tenant tower!).
		let formerHonor = null;
		const bblHonors = honorsByBbl[bbl] || [];
		const activeNamesOnBbl = (activeTenantsByBbl[bbl] || []).map((row) => String(row[0] || ''));
		for (const h of bblHonors) {
			if (incomingName && tenantNamesMatch(h.name, incomingName)) continue;
			const stillActiveOnBbl = activeNamesOnBbl.some((t) => tenantNamesMatch(t, h.name));
			if (stillActiveOnBbl) continue;
			// Confirm via priors or non-active status on a non-mega-tower BBL
			const matchedPrior = priors.some((p) => tenantNamesMatch(p.name, h.name));
			if (!matchedPrior && activeNamesOnBbl.length >= 4) continue;
			const badge =
				h.michelin === '3-star'
					? 'Former 3★ Michelin room'
					: h.michelin === '2-star'
						? 'Former 2★ Michelin room'
						: h.michelin === '1-star'
							? 'Former 1★ Michelin room'
							: h.michelin === 'bib-gourmand'
								? 'Former Bib Gourmand room'
								: h.jamesBeard
									? 'Former James Beard room'
									: null;
			if (badge) {
				formerHonor = `${badge} (${h.name})`;
				pushPrior(h.name, null);
				break;
			}
		}

		return {
			previousTenant: priors[0]?.name || null,
			previousPeriod: priors[0]?.period || null,
			previousTenants: priors.slice(0, 3).map((p) => p.name),
			formerHonor
		};
	}

	const itemsByKey = new Map();
	const STAGE_PRIORITY = { just_opened: 3, liquor_pending: 2, buildout: 1 };

	function upsertItem(entry) {
		const fold = foldTenantName(entry.name);
		const key = `${entry.bbl}:${fold}`;
		const prev = itemsByKey.get(key);
		if (!prev) {
			itemsByKey.set(key, entry);
			return;
		}
		// Merge richer metadata if both DOHMH and SLA fire for the same new restaurant!
		if (STAGE_PRIORITY[entry.stage] > STAGE_PRIORITY[prev.stage]) {
			prev.stage = entry.stage;
		}
		if (!prev.cuisine && entry.cuisine) prev.cuisine = entry.cuisine;
		if (!prev.date && entry.date) prev.date = entry.date;
		else if (entry.date && prev.date && entry.date > prev.date) prev.date = entry.date;
		for (const s of entry.sources) {
			if (!prev.sources.includes(s)) prev.sources.push(s);
		}
		if (!prev.licenseType && entry.licenseType) prev.licenseType = entry.licenseType;
		if (!prev.previousTenant && entry.previousTenant) {
			prev.previousTenant = entry.previousTenant;
			prev.previousPeriod = entry.previousPeriod;
			prev.previousTenants = entry.previousTenants;
		}
		if (!prev.formerHonor && entry.formerHonor) prev.formerHonor = entry.formerHonor;
	}

	// 1A. Just Opened: NYS SLA Active issued within last 180 days (cleanest real opening dates!)
	let slaActiveMatched = 0;
	for (const r of slaActiveRows) {
		const desc = String(r.description || '');
		if (ON_PREM_EXCLUDE_RE.test(desc)) continue;
		if (!ON_PREM_INCLUDE_RE.test(desc)) continue;
		const boroCode = SLA_COUNTY_TO_BORO[String(r.premisescounty || '').trim().toUpperCase()];
		if (!boroCode) continue;

		const coords = r.georeference?.coordinates;
		const lng = Array.isArray(coords) ? Number(coords[0]) : null;
		const lat = Array.isArray(coords) ? Number(coords[1]) : null;
		const loc = matchByAddr(byAddr, boroCode, r.actualaddressofpremises, lat, lng);
		if (!loc) continue;

		const dba = cleanName(r.dba);
		const legal = cleanName(r.legalname);
		const name = dba || legal;
		if (!name || name.length < 2 || NON_PUBLIC_FOOD_RE.test(name)) continue;

		const date = String(r.originalissuedate || '').slice(0, 10) || null;
		const licenseType = formatLicenseDesc(desc);
		const hist = findRoomHistory(loc.bbl, loc.boroCode, r.actualaddressofpremises || loc.address, name);

		upsertItem({
			name,
			stage: 'just_opened',
			bbl: loc.bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			borough: loc.borough,
			clusterName: loc.clusterName,
			lat: loc.lat,
			lng: loc.lng,
			cuisine: null,
			licenseType,
			date,
			sources: ['SLA Active'],
			detail: `${licenseType} issued${date ? ` ${date}` : ''}`,
			...hist
		});
		slaActiveMatched++;
	}

	// 1B. Just Opened: NYC DOHMH newly permitted restaurants awaiting first inspection.
	// Skip BBLs with >= 6 simultaneous uninspected permits (ghost kitchen commissaries, holiday
	// markets like Bryant Park, mall food courts, and DOHMH's own HQ at 42 Broadway).
	const dohmhCountByBbl = new Map();
	for (const r of dohmhNewRows) {
		const bbl = String(r.bbl || '').split('.')[0].trim();
		if (bbl) dohmhCountByBbl.set(bbl, (dohmhCountByBbl.get(bbl) || 0) + 1);
	}
	let dohmhMatched = 0;
	for (const r of dohmhNewRows) {
		const bbl = String(r.bbl || '').split('.')[0].trim();
		if ((dohmhCountByBbl.get(bbl) || 0) >= 6) continue;
		const loc = byBbl.get(bbl);
		if (!loc) continue;
		const name = cleanName(r.dba);
		if (!name || name.length < 2 || NON_PUBLIC_FOOD_RE.test(name)) continue;
		const rawCuisine = String(r.cuisine_description || '').trim();
		const cuisine =
			rawCuisine && !/^(other|not listed\/not applicable)$/i.test(rawCuisine) ? rawCuisine : null;
		const rawAddr = `${String(r.building || '').trim()} ${String(r.street || '').trim()}`.trim();
		const hist = findRoomHistory(loc.bbl, loc.boroCode, rawAddr || loc.address, name);

		upsertItem({
			name,
			stage: 'just_opened',
			bbl: loc.bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			borough: loc.borough,
			clusterName: loc.clusterName,
			lat: loc.lat,
			lng: loc.lng,
			cuisine,
			licenseType: null,
			date: null,
			sources: ['DOHMH Permit'],
			detail: cuisine ? `New NYC health permit · ${cuisine}` : 'New NYC health permit (awaiting 1st inspection)',
			...hist
		});
		dohmhMatched++;
	}

	// 2. Liquor License Pending (2–6 months out): NYS SLA Pending
	let slaPendingMatched = 0;
	for (const r of slaPendingRows) {
		const desc = String(r.description || r.type || '');
		if (ON_PREM_EXCLUDE_RE.test(desc)) continue;
		if (desc && !ON_PREM_INCLUDE_RE.test(desc)) continue;
		const boroCode = SLA_COUNTY_TO_BORO[String(r.premises_county || '').trim().toUpperCase()];
		if (!boroCode) continue;

		const coords = r.georeference?.coordinates;
		const lng = Array.isArray(coords) ? Number(coords[0]) : null;
		const lat = Array.isArray(coords) ? Number(coords[1]) : null;
		const loc = matchByAddr(byAddr, boroCode, r.actual_address_of_premises, lat, lng);
		if (!loc) continue;

		const dba = cleanName(r.dba);
		const legal = cleanName(r.legalname);
		const name = dba || legal;
		if (!name || name.length < 2 || NON_PUBLIC_FOOD_RE.test(name)) continue;

		const licenseType = formatLicenseDesc(desc);
		const statusLabel = String(r.status || 'Pending')
			.replace(/([a-z])([A-Z])/g, '$1 $2')
			.trim();
		const hist = findRoomHistory(loc.bbl, loc.boroCode, r.actual_address_of_premises || loc.address, name);

		upsertItem({
			name,
			stage: 'liquor_pending',
			bbl: loc.bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			borough: loc.borough,
			clusterName: loc.clusterName,
			lat: loc.lat,
			lng: loc.lng,
			cuisine: null,
			licenseType,
			date: null,
			sources: ['SLA Pending'],
			detail: `${licenseType} · ${statusLabel}`,
			...hist
		});
		slaPendingMatched++;
	}

	// 3. Verified hospitality openings & kitchen buildouts from nyc-openings-index.json
	let openingsMatched = 0;
	for (const [bbl, sig] of Object.entries(openingsByBbl)) {
		const loc = byBbl.get(bbl);
		if (!loc) continue;
		const combined = `${sig.label || ''} ${sig.detail || ''} ${(sig.sources || []).join(' ')}`;
		const isHosp =
			(sig.sources || []).some((s) => s === 'SLA' || s === 'DOHMH') ||
			HOSPITALITY_TEXT_RE.test(combined);
		if (!isHosp) continue;
		if (sig.kind === 'demolished' || sig.kind === 'redevelopment') continue;

		const rawName = (sig.placesName || sig.label || '').split('·')[0].trim();
		const name = cleanName(rawName);
		if (!name || name.length < 2 || NON_PUBLIC_FOOD_RE.test(name)) continue;

		const stage =
			sig.placesStatus === 'OPERATIONAL' || sig.kind === 'opening' || sig.kind === 'reopened'
				? 'just_opened'
				: sig.kind === 'license'
					? 'liquor_pending'
					: 'buildout';
		const hist = findRoomHistory(loc.bbl, loc.boroCode, loc.address, name);

		upsertItem({
			name,
			stage,
			bbl: loc.bbl,
			cid: loc.cid,
			sid: loc.sid,
			address: loc.address,
			borough: loc.borough,
			clusterName: loc.clusterName,
			lat: loc.lat,
			lng: loc.lng,
			cuisine: null,
			licenseType: null,
			date: sig.date || null,
			sources: sig.sources || ['DOB Buildout'],
			detail: sig.detail || sig.label,
			...hist
		});
		openingsMatched++;
	}

	// Remove items where an identical restaurant already got merged as just_opened on the same BBL,
	// and prefer sorting by: Former Michelin room -> has previous tenant + recent date -> stage -> name
	const items = [...itemsByKey.values()];
	items.sort((a, b) => {
		const aDt = a.date || '';
		const bDt = b.date || '';
		if (a.stage === 'just_opened' && b.stage === 'just_opened') {
			if (bDt !== aDt) return bDt.localeCompare(aDt);
		}
		if (a.stage !== b.stage) return STAGE_PRIORITY[b.stage] - STAGE_PRIORITY[a.stage];
		const aHist = (a.formerHonor ? 2 : 0) + (a.previousTenant ? 1 : 0);
		const bHist = (b.formerHonor ? 2 : 0) + (b.previousTenant ? 1 : 0);
		if (bHist !== aHist) return bHist - aHist;
		return a.name.localeCompare(b.name);
	});

	// Compute "Where Dining Buzz Is Building" top commercial corridors
	const byClusterMap = new Map();
	for (const it of items) {
		if (!byClusterMap.has(it.cid)) {
			byClusterMap.set(it.cid, {
				cid: it.cid,
				clusterName: it.clusterName,
				borough: it.borough,
				total: 0,
				justOpened: 0,
				liquorPending: 0,
				buildout: 0,
				withHistory: 0
			});
		}
		const c = byClusterMap.get(it.cid);
		c.total++;
		if (it.stage === 'just_opened') c.justOpened++;
		else if (it.stage === 'liquor_pending') c.liquorPending++;
		else c.buildout++;
		if (it.previousTenant) c.withHistory++;
	}

	const topCorridors = [...byClusterMap.values()]
		.sort((a, b) => b.total - a.total || b.liquorPending - a.liquorPending || b.justOpened - a.justOpened)
		.slice(0, 24);

	const totals = {
		total: items.length,
		justOpened: items.filter((x) => x.stage === 'just_opened').length,
		liquorPending: items.filter((x) => x.stage === 'liquor_pending').length,
		buildout: items.filter((x) => x.stage === 'buildout').length,
		withHistory: items.filter((x) => Boolean(x.previousTenant)).length,
		formerHonorRooms: items.filter((x) => Boolean(x.formerHonor)).length,
		corridors: byClusterMap.size
	};

	const payload = {
		generatedAt: new Date().toISOString(),
		sinceDate: since180d,
		totals,
		topCorridors,
		items
	};
	validateDiningRadarPayload(payload);

	const tmpPath = `${OUT_PATH}.tmp`;
	fs.writeFileSync(tmpPath, JSON.stringify(payload));
	fs.renameSync(tmpPath, OUT_PATH);

	const sizeKb = Math.round(fs.statSync(OUT_PATH).size / 1024);
	console.log(
		`Wrote ${OUT_PATH}: ${totals.total} dining radar sites (${totals.justOpened} just opened, ${totals.liquorPending} liquor pending, ${totals.buildout} buildout; ${totals.withHistory} with prior-tenant history, ${totals.formerHonorRooms} former Michelin/Beard rooms, ${sizeKb} KB).`
	);
	console.log(
		`  raw matches: ${slaActiveMatched} SLA Active, ${dohmhMatched} DOHMH New, ${slaPendingMatched} SLA Pending, ${openingsMatched} openings-index.`
	);
	console.log(
		'  top buzzing corridors:',
		topCorridors
			.slice(0, 8)
			.map((c) => `${c.clusterName} (${c.total}: ${c.justOpened} open, ${c.liquorPending} pending)`)
			.join(' | ')
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
