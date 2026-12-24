#!/usr/bin/env node
/**
 * Builds static/data/nyc-closings-index.json — verified post-DOF commercial closings
 * across every DOF-OCCUPIED storefront in NYC's 349 clusters:
 *   1. NYC Dept. of Investigation City Marshal Executed Commercial Evictions (6z8x-wfk4)
 *      — vetted by Gemini Decision 2 to exclude upstairs office suites vs. ground-floor retail
 *   2. NYC DOHMH Restaurant Closures (43nn-pn8j, action LIKE '%Closed%') with NO subsequent
 *      DOHMH re-opening inspection
 *   3. NYS SLA Inactive / Surrendered Liquor Licenses (data.ny.gov 6dg3-2z7i) expiring since
 *      mid-2025 with NO replacement active (9s3h-dpkz) or pending (f8i8-k2gm) license at the address
 *
 * Cross-checked against static/data/nyc-openings-index.json so any space that already has a
 * newer post-closing reopening or active filing is skipped.
 *
 * Usage:
 *   node scripts/build-closings-index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadCondoUnitMap } from './lib/condo-map.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const OUT_PATH = path.join(DATA_DIR, 'nyc-closings-index.json');
const OPENINGS_PATH = path.join(DATA_DIR, 'nyc-openings-index.json');

// Load .env locally if keys not already in environment
if (!process.env.OPENROUTER_API_KEY || !process.env.SOCRATA_APP_TOKEN) {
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

const OPENROUTER_API_KEY = (process.env.OPENROUTER_API_KEY || '').trim();
const OPENROUTER_DECISION_MODEL = (process.env.OPENROUTER_DECISION_MODEL || 'google/gemini-decision-2').trim();
const SOCRATA_TOKEN = (process.env.SOCRATA_APP_TOKEN || '').trim();

const BORO_CODE = {
	MANHATTAN: '1',
	'NEW YORK': '1',
	BRONX: '2',
	BROOKLYN: '3',
	KINGS: '3',
	QUEENS: '4',
	'STATEN ISLAND': '5',
	RICHMOND: '5'
};

function normAddr(raw) {
	return String(raw || '')
		.toUpperCase()
		.replace(/\bAVENUE OF THE AMERICAS\b/g, '6 AVE')
		.replace(/\bADAM CLAYTON POWELL(?: JR)?\b/g, '7')
		.replace(/\bFREDERICK DOUGLASS\b/g, '8')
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
		.replace(
			/\b(?:SUITE|STE|APT|UNIT|FL|FLR|FLOOR|ROOM|RM|STORE|STORES|SPACE|GROUND|GRND|GRD|1ST|2ND|3RD|PORTION|BASEMENT|BSMT|CELLAR|REAR|FRONT|CORNER|NORTH|SOUTH|EAST|WEST)\b.*$/i,
			''
		)
		.replace(/[^A-Z0-9 ]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function cleanName(raw) {
	let s = String(raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	const dbaMatch = s.match(/\bD\/?B\/?A:?\s+(.+)$/i);
	if (dbaMatch && dbaMatch[1].trim().length >= 2) s = dbaMatch[1].trim();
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
		.replace(/\b(Nyc|Bbq|Cvs|Atm|Usa|Dba|Ii|Iii|Sla|Dob)\b/g, (m) => m.toUpperCase());
}

const ORDINAL_WORDS = {
	FIRST: '1st',
	SECOND: '2nd',
	THIRD: '3rd',
	FOURTH: '4th',
	FIFTH: '5th',
	SIXTH: '6th',
	SEVENTH: '7th',
	EIGHTH: '8th',
	NINTH: '9th',
	TENTH: '10th',
	ELEVENTH: '11th',
	TWELFTH: '12th'
};

function formatMarshalEvictionLabel(rawText) {
	let s = String(rawText || '').replace(/\s+/g, ' ').trim();
	if (!s) return 'Commercial eviction executed';

	s = s
		.replace(/\(\s*[-–—./]+\s*\)/g, '')
		.replace(/\bST\s+REET\b/gi, 'STREET')
		.replace(/\bAVE\s+NUE\b/gi, 'AVENUE')
		.replace(/,\s*$/, '')
		.replace(/\s+/g, ' ')
		.trim();

	const akaParts = s.split(/\s+\b(?:A\/K\/A|AKA)\b\s+/i).map((p) => p.trim()).filter(Boolean);
	if (akaParts.length > 1) {
		const lastParen = akaParts[akaParts.length - 1].match(/(\([^)]+\))\s*$/)?.[1] || '';
		const first = akaParts[0].replace(/\s*\([^)]+\)\s*$/, '').trim();
		const second = akaParts[1].replace(/\s*\([^)]+\)\s*$/, '').trim();
		const combined = first.length + second.length <= 36 ? `${first} / ${second}` : first;
		s = lastParen && !combined.includes(lastParen) ? `${combined} ${lastParen}` : combined;
	}

	s = s
		.replace(/\b(FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH)\b/gi, (m) => ORDINAL_WORDS[m.toUpperCase()] || m)
		.replace(/\bPORTION OF GROUND FLOOR AND BASEMENT\b/gi, '(Ground Fl portion)')
		.replace(/\bPORTION OF GROUND FLOOR\b/gi, '(Ground Fl portion)')
		.replace(/\bFLOOR PLAN ANNEXED\b/gi, '')
		.replace(/\bIN CERTAIN PORTION\b/gi, 'Commercial space')
		.replace(/\bGROUND FLOOR\b(?![^()]*\))/gi, '(Ground Floor)')
		.replace(/\bSTREET LEVEL\b(?![^()]*\))/gi, '(Street Level)')
		.replace(/\bWEST\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'W')
		.replace(/\bEAST\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'E')
		.replace(/\bNORTH\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'N')
		.replace(/\bSOUTH\b(?!\s+(?:STORE|SIDE|WING|PORTION|UNIT|SPACE|END)\b)/gi, 'S')
		.replace(/\bSTREET\b(?!\s+LEVEL\b)/gi, 'St')
		.replace(/\bAVENUE\b/gi, 'Ave')
		.replace(/\bBOULEVARD\b/gi, 'Blvd')
		.replace(/\bPLACE\b/gi, 'Pl')
		.replace(/\bBROADWAY\b/gi, 'Broadway')
		.replace(/\(\s*\(/g, '(')
		.replace(/\)\s*\)/g, ')')
		.replace(/\b(STORE|UNIT|SPACE)\s*#?\s*([A-Z0-9-]+)\s*\(\s*\2\s*\)/gi, '$1 $2')
		.replace(/,?\s*\b(?:INCLUDING|AND)\s*\)/gi, ')')
		.replace(/\s+/g, ' ')
		.trim();

	s = s
		.toLowerCase()
		.replace(/(^|[\s\-/&(#])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`)
		.replace(/\b(Nyc|Fl|Bs|Bsmt|St1|Gdfl)\b/gi, (m) => {
			const u = m.toUpperCase();
			if (u === 'FL') return 'Fl';
			if (u === 'BS' || u === 'BSMT') return 'Bsmt';
			if (u === 'GDFL') return 'Ground Fl';
			return u;
		})
		.replace(/\b([WENS])\.\s/g, '$1 ')
		.replace(/\s+/g, ' ')
		.trim();

	if (s.length > 44) {
		const trimmed = s.slice(0, 43).replace(/[\s,(/-]+$/, '');
		const openParens = (trimmed.match(/\(/g) || []).length;
		const closeParens = (trimmed.match(/\)/g) || []).length;
		s = openParens > closeParens ? `${trimmed})` : `${trimmed}…`;
	}

	return s ? `Commercial eviction · ${s}`.slice(0, 68) : 'Commercial eviction executed';
}

async function fetchJsonWithRetry(url, attempts = 6) {
	const headers = { Accept: 'application/json' };
	if (SOCRATA_TOKEN && url.includes('data.cityofnewyork.us')) {
		headers['X-App-Token'] = SOCRATA_TOKEN;
	}
	for (let i = 0; i < attempts; i++) {
		try {
			const res = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
			if (res.ok) return await res.json();
			if (res.status !== 429 && res.status < 500) {
				throw new Error(`HTTP ${res.status} on ${url.slice(0, 120)}`);
			}
		} catch (e) {
			if (i === attempts - 1) throw e;
		}
		await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
	}
	throw new Error(`Exhausted retries on ${url.slice(0, 120)}`);
}

async function runPool(items, concurrency, fn) {
	let idx = 0;
	async function worker() {
		while (idx < items.length) {
			const i = idx++;
			await fn(items[i], i);
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
}

// Obviously upstairs commercial eviction suites — fast 0ms rejection before Gemini Decision 2
const OBVIOUS_UPSTAIRS_RE =
	/\b(?:SUITE|STE|ROOM|RM|PENTHOUSE|PH|MEZZANINE)\s*#?\s*\d+|\b(?:[2-9]|[1-9]\d)(?:ND|RD|TH)\s*(?:FL|FLOOR)\b|\bFLOOR\s*(?:[2-9]|[1-9]\d)\b|\bUNIT\s*(?:[2-9]\d\d|\d{3,})\b/i;

const OBVIOUS_GROUND_RE =
	/\b(?:GROUND|GRD|STREET\s*LEVEL|1ST\s*FL|FIRST\s*FL|STORE\s*#?\s*[1A-Z]?\b|RETAIL|STOREFRONT|COMMERCIAL\s*SPACE|ENTIRE\s*PREMISES)\b/i;

function isObviousUpstairsApt(aptRaw) {
	const apt = String(aptRaw || '').trim();
	if (!apt) return false;
	if (OBVIOUS_GROUND_RE.test(apt)) return false;
	if (OBVIOUS_UPSTAIRS_RE.test(apt)) return true;
	// Bare 3-4 digit suite numbers (e.g. "1904", "802", "1405") or upper floor tags ("3F", "5B", "12TH", "2ND")
	if (/^#?(?:[2-9]\d{2}|[1-9]\d{3})[A-Z]?$/i.test(apt)) return true;
	if (/^(?:[2-9]|[1-9]\d)(?:ND|RD|TH|FL|F|[A-Z])(?:\s|$)/i.test(apt)) return true;
	return false;
}

// 1. Load all DOF-occupied storefronts across the 349 clusters
const clustersFile = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-clusters.json'), 'utf8'));
const dofYear = clustersFile.meta?.latestDofYear || 2025;
const sinceDate = `${dofYear}-07-01`;

const occupiedByBbl = new Map(); // bbl -> { address, borough, boroCode, occupiedCount, vacantCount, totalCount }
const bblByBoroAddr = new Map(); // `${boroCode}:${normAddr}` -> bbl

for (const feat of clustersFile.clusters.features) {
	const cid = feat.properties.id;
	const boro = feat.properties.borough;
	const boroCode = BORO_CODE[boro.toUpperCase()] || '';
	const shard = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'clusters', `${cid}.json`), 'utf8'));
	for (const det of Object.values(shard.segmentDetails || {})) {
		for (const sf of det.storefronts || []) {
			const bbl = String(sf.bbl || '').split('.')[0].trim();
			if (!/^[1-5]\d{9}$/.test(bbl)) continue;
			let rec = occupiedByBbl.get(bbl);
			if (!rec) {
				rec = {
					bbl,
					address: sf.address || '',
					borough: boro,
					boroCode: bbl[0],
					occupiedCount: 0,
					vacantCount: 0,
					totalCount: 0
				};
				occupiedByBbl.set(bbl, rec);
			}
			rec.totalCount++;
			if (sf.vacant) rec.vacantCount++;
			else rec.occupiedCount++;
			if (sf.address) {
				const key = `${boroCode || bbl[0]}:${normAddr(sf.address)}`;
				if (key.length > 6 && !bblByBoroAddr.has(key)) bblByBoroAddr.set(key, bbl);
			}
		}
	}
}

// Keep only BBLs that had at least 1 OCCUPIED storefront in DOF 2025
for (const [bbl, rec] of [...occupiedByBbl.entries()]) {
	if (rec.occupiedCount <= 0) occupiedByBbl.delete(bbl);
}
const condoMap = loadCondoUnitMap(DATA_DIR);
console.log(
	`Loaded ${occupiedByBbl.size} DOF-${dofYear} occupied commercial BBLs (${condoMap.billingToUnits.size} condo billing mappings) across 349 clusters.`
);

// Load existing openings index so we don't flag a building that ALREADY has a newer opening/reopening
let openingsByBbl = {};
try {
	openingsByBbl = JSON.parse(fs.readFileSync(OPENINGS_PATH, 'utf8')).byBbl || {};
} catch {
	// ignore
}

// Load pre-baked tenants index to enrich Marshal evictions with the likely business name at that BBL
let tenantsByBbl = {};
try {
	tenantsByBbl = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-tenants-index.json'), 'utf8')).byBbl || {};
} catch {
	// ignore
}

// 2. Fetch live closing signals in parallel
console.log(`Fetching post-${sinceDate} City Marshal Commercial Evictions (6z8x-wfk4), DOHMH Closures (43nn-pn8j), and SLA Inactive/Active/Pending Licenses...`);

const [
	marshalRows,
	dohmhClosedRows,
	dohmhOpenRows,
	dohmhBblActiveRows,
	slaInactiveRows,
	slaActiveRows,
	slaPendingRows
] = await Promise.all([
	fetchJsonWithRetry(
		`https://data.cityofnewyork.us/resource/6z8x-wfk4.json?$select=executed_date,borough,eviction_address,eviction_apt_num,bbl&$where=residential_commercial_ind='Commercial'%20AND%20executed_date>='${sinceDate}'&$order=executed_date%20DESC&$limit=5000`
	),
	fetchJsonWithRetry(
		`https://data.cityofnewyork.us/resource/43nn-pn8j.json?$select=camis,dba,boro,building,street,bbl,inspection_date,action&$where=inspection_date>='${sinceDate}'%20AND%20(action%20like%20'%25Closed%25'%20OR%20action%20like%20'%25re-closed%25')&$order=inspection_date%20DESC&$limit=10000`
	),
	fetchJsonWithRetry(
		`https://data.cityofnewyork.us/resource/43nn-pn8j.json?$select=camis,max(inspection_date)%20as%20last_open&$where=inspection_date>='${sinceDate}'%20AND%20action%20not%20like%20'%25Closed%25'%20AND%20action%20not%20like%20'%25re-closed%25'&$group=camis&$limit=50000`
	),
	fetchJsonWithRetry(
		`https://data.cityofnewyork.us/resource/43nn-pn8j.json?$select=bbl,max(inspection_date)%20as%20last_open&$where=inspection_date>='${sinceDate}'%20AND%20bbl%20IS%20NOT%20NULL%20AND%20action%20not%20like%20'%25Closed%25'%20AND%20action%20not%20like%20'%25re-closed%25'&$group=bbl&$limit=50000`
	),
	fetchJsonWithRetry(
		`https://data.ny.gov/resource/6dg3-2z7i.json?$select=premises_county,dba,legalname,description,actual_address_of_premises,expiration_date,last_issue_date&$where=premises_county%20in('New%20York','Kings','Queens','Bronx','Richmond')%20AND%20expiration_date>='${sinceDate}'&$order=expiration_date%20DESC&$limit=6000`
	),
	fetchJsonWithRetry(
		`https://data.ny.gov/resource/9s3h-dpkz.json?$select=premisescounty,actualaddressofpremises&$where=premisescounty%20in('New%20York','Kings','Queens','Bronx','Richmond')&$limit=50000`
	),
	fetchJsonWithRetry(
		`https://data.ny.gov/resource/f8i8-k2gm.json?$select=premises_county,actual_address_of_premises&$where=premises_county%20in('New%20York','Kings','Queens','Bronx','Richmond')&$limit=15000`
	)
]);

console.log(
	`Fetched -> Marshal commercial evictions: ${marshalRows.length}, DOHMH closed rows: ${dohmhClosedRows.length} (open/reopened CAMIS: ${dohmhOpenRows.length}, active BBLs: ${dohmhBblActiveRows.length}), SLA inactive: ${slaInactiveRows.length} (active: ${slaActiveRows.length}, pending: ${slaPendingRows.length})`
);

// Build lookup sets for DOHMH reopenings/post-closure open inspections & active/pending SLA premises
const dohmhReopenByCamis = new Map(
	dohmhOpenRows.map((r) => [String(r.camis), String(r.last_open || '').slice(0, 10)])
);
const dohmhActiveByBbl = new Map(
	dohmhBblActiveRows.map((r) => [
		String(r.bbl || '').replace(/\D/g, '').slice(0, 10),
		String(r.last_open || '').slice(0, 10)
	])
);

const activeSlaAddrSet = new Set();
for (const r of [...slaActiveRows, ...slaPendingRows]) {
	const bc = BORO_CODE[String(r.premises_county || r.premisescounty || '').toUpperCase()];
	const na = normAddr(r.actual_address_of_premises || r.actualaddressofpremises);
	if (bc && na) activeSlaAddrSet.add(`${bc}:${na}`);
}

const candidatesByBbl = new Map(); // bbl -> { bbl, address, borough, raw: [], marshalRows: [], bestKind, bestLabel, bestDetail, bestDate }

function addCandidate(bbl, src, dateIso, text, kind, label, detail, extra = {}) {
	const meta = occupiedByBbl.get(bbl);
	if (!meta) return;
	// If there is ALREADY a newer opening/reopening signal after this closing date, skip —
	// but never let a blank-date SLA opening on a vacant bay suppress a real closing on an occupied bay.
	const openSig = openingsByBbl[bbl];
	const isSplitLot = meta.totalCount >= 2 && meta.vacantCount > 0;
	if (openSig && ((openSig.date && openSig.date >= dateIso) || (!openSig.date && !isSplitLot))) return;

	let cur = candidatesByBbl.get(bbl);
	if (!cur) {
		cur = {
			bbl,
			address: meta.address,
			borough: meta.borough,
			raw: [],
			marshalDescs: [],
			kind,
			label,
			detail,
			date: dateIso
		};
		candidatesByBbl.set(bbl, cur);
	}
	if (!cur.raw.some((r) => r.src === src && r.date === dateIso && r.text === text)) {
		cur.raw.push({ src, date: dateIso, text });
	}
	if (extra.marshalDesc) cur.marshalDescs.push(extra.marshalDesc);
	// Priority: MARSHAL eviction > DOHMH closure > SLA inactive
	const prio = { evicted: 3, closed: 2 };
	if ((prio[kind] || 0) > (prio[cur.kind] || 0) || (kind === cur.kind && dateIso > cur.date)) {
		cur.kind = kind;
		cur.label = label;
		cur.detail = detail;
		if (dateIso > cur.date) cur.date = dateIso;
	}
}

// 3a. Match City Marshal Executed Commercial Evictions
let marshalMatched = 0;
let marshalUpstairsSkipped = 0;
for (const r of marshalRows) {
	const dateIso = String(r.executed_date || '').slice(0, 10);
	if (!dateIso || dateIso < sinceDate) continue;
	const rawApt = String(r.eviction_apt_num || '').trim();
	const cleanApt = /^[-–—.\/N]+$/i.test(rawApt) || /^n\/?a$/i.test(rawApt) ? '' : rawApt;
	const fullDesc = `${r.eviction_address || ''}${cleanApt ? ` (${cleanApt})` : ''}`.trim();
	if (OBVIOUS_UPSTAIRS_RE.test(fullDesc) || isObviousUpstairsApt(cleanApt)) {
		marshalUpstairsSkipped++;
		continue;
	}
	let bbl = String(r.bbl || '').replace(/\D/g, '').slice(0, 10);
	const bc = BORO_CODE[String(r.borough || '').toUpperCase()] || (bbl ? bbl[0] : '');
	if (!occupiedByBbl.has(bbl) && bc) {
		const mapped = bblByBoroAddr.get(`${bc}:${normAddr(r.eviction_address)}`);
		if (mapped) bbl = mapped;
	}
	const targetBblsForMarshal = occupiedByBbl.has(bbl)
		? [bbl]
		: condoMap.resolveTargetBbls(bbl, (b) => occupiedByBbl.has(b));
	if (targetBblsForMarshal.length === 0) continue;

	// City Marshal records (6z8x-wfk4) do NOT name the evicted tenant — only the address/unit.
	// Never guess a tenant name from another licensed business on the same tax lot (which falsely
	// blames open corner/neighboring storefronts when an unlicensed shop next door is locked out).
	const label = formatMarshalEvictionLabel(fullDesc);
	const detail = `NYC City Marshal executed commercial lockout on ${dateIso}${cleanApt ? ` (${cleanApt})` : ''}`;
	addCandidate(targetBblsForMarshal[0], 'MARSHAL', dateIso, fullDesc, 'evicted', label, detail, {
		marshalDesc: fullDesc
	});
	marshalMatched++;
}

// 3b. Match Unreopened DOHMH Restaurant Closures
const latestClosedByCamis = new Map();
for (const r of dohmhClosedRows) {
	const camis = String(r.camis || '').trim();
	const dateIso = String(r.inspection_date || '').slice(0, 10);
	if (!camis || !dateIso) continue;
	const prev = latestClosedByCamis.get(camis);
	if (!prev || dateIso > prev.dateIso) {
		latestClosedByCamis.set(camis, { ...r, dateIso });
	}
}
let dohmhMatched = 0;
for (const [camis, r] of latestClosedByCamis.entries()) {
	const reopenDt = dohmhReopenByCamis.get(camis);
	if (reopenDt && reopenDt >= r.dateIso) continue; // Re-opened after closure!
	// Also require closure to be at least 30 days old so temporary 3-day health shutdowns don't false-flag
	const ageDays = (Date.now() - Date.parse(r.dateIso)) / 86400000;
	if (!Number.isFinite(ageDays) || ageDays < 30) continue;

	let bbl = String(r.bbl || '').replace(/\D/g, '').slice(0, 10);
	const bc = BORO_CODE[String(r.boro || '').toUpperCase()] || (bbl ? bbl[0] : '');
	if (!occupiedByBbl.has(bbl) && bc) {
		const mapped = bblByBoroAddr.get(`${bc}:${normAddr(`${r.building || ''} ${r.street || ''}`)}`);
		if (mapped) bbl = mapped;
	}
	const targetBblsForDohmh = occupiedByBbl.has(bbl)
		? [bbl]
		: condoMap.resolveTargetBbls(bbl, (b) => occupiedByBbl.has(b));
	if (targetBblsForDohmh.length === 0) continue;
	const dba = cleanName(r.dba) || 'Restaurant';
	addCandidate(
		targetBblsForDohmh[0],
		'DOHMH',
		r.dateIso,
		`${dba}: Closed by DOHMH (${r.dateIso}, no reopening recorded)`,
		'closed',
		`${dba} · Closed`,
		`Ordered closed by NYC Health Dept. on ${r.dateIso} with no reopening recorded`
	);
	dohmhMatched++;
}

// 3c. Match Unreplaced NYS SLA Inactive / Surrendered Liquor Licenses
// Exclude grocery/drug/convenience beer permits (letting a beer permit lapse doesn't mean a CVS or bodega closed)
const SLA_EXCLUDE_DESC_RE = /\b(grocery|drug store|convenience|supermarket|wholesaler|brewer|winery|farm|cider|distiller)\b/i;
let slaMatched = 0;
let slaSkippedStillOpen = 0;
for (const r of slaInactiveRows) {
	const dateIso = String(r.expiration_date || '').slice(0, 10);
	if (!dateIso || dateIso < sinceDate) continue;
	const desc = String(r.description || 'Liquor license').trim();
	if (SLA_EXCLUDE_DESC_RE.test(desc)) continue;
	// Require license expiration to be at least 45 days in the past (avoids in-flight renewals)
	const ageDays = (Date.now() - Date.parse(dateIso)) / 86400000;
	if (!Number.isFinite(ageDays) || ageDays < 45) continue;
	const bc = BORO_CODE[String(r.premises_county || '').toUpperCase()];
	const na = normAddr(r.actual_address_of_premises);
	if (!bc || !na) continue;
	const addrKey = `${bc}:${na}`;
	if (activeSlaAddrSet.has(addrKey)) continue; // Active or pending replacement license exists!
	const bbl = bblByBoroAddr.get(addrKey);
	if (!bbl || !occupiedByBbl.has(bbl)) continue;
	// If DOHMH inspected this BBL (or its parent condo billing BBL) as OPEN after the SLA expiration date, it's still operating
	const billingBblForSla = condoMap.unitToBilling.get(bbl);
	const dohmhAfter =
		dohmhActiveByBbl.get(bbl) || (billingBblForSla ? dohmhActiveByBbl.get(billingBblForSla) : undefined);
	if (dohmhAfter && dohmhAfter > dateIso) {
		slaSkippedStillOpen++;
		continue;
	}
	const name = cleanName(r.dba) || cleanName(r.legalname) || 'Licensed venue';
	addCandidate(
		bbl,
		'SLA',
		dateIso,
		`${name} (${desc}): SLA license inactive since ${dateIso}`,
		'closed',
		`${name} · License inactive`,
		`NYS SLA ${desc.toLowerCase()} went inactive ${dateIso} with no active or pending replacement`
	);
	slaMatched++;
}

console.log(
	`Matched -> Marshal evictions: ${marshalMatched} (skipped ${marshalUpstairsSkipped} obvious upstairs), DOHMH unreopened: ${dohmhMatched}, SLA unreplaced inactive: ${slaMatched} (skipped ${slaSkippedStillOpen} still DOHMH-open) -> ${candidatesByBbl.size} unique occupied BBLs`
);

// 4. Gemini Decision 2 verification on ambiguous Marshal evictions (any that have a parenthesized unit/apt
//    tag that isn't explicitly ground-floor retail) to filter out upstairs office evictions cleanly!
let d2Checked = 0;
let d2Rejected = 0;
if (OPENROUTER_API_KEY) {
	const marshalCands = [...candidatesByBbl.values()].filter(
		(c) => c.kind === 'evicted' && c.marshalDescs.length > 0
	);
	const ambiguous = marshalCands.filter((c) =>
		c.marshalDescs.some((d) => /\([^)]+\)/.test(d) && !OBVIOUS_GROUND_RE.test(d))
	);
	if (ambiguous.length > 0) {
		console.log(`Vetting ${ambiguous.length} ambiguous commercial evictions with Gemini Decision 2...`);
		await runPool(ambiguous, 8, async (cand) => {
			d2Checked++;
			try {
				const res = await fetch('https://openrouter.ai/api/v1/decisions', {
					method: 'POST',
					signal: AbortSignal.timeout(7000),
					headers: {
						Authorization: `Bearer ${OPENROUTER_API_KEY}`,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({
						model: OPENROUTER_DECISION_MODEL,
						state: `NYC City Marshal Commercial Eviction Record\nAddress: ${cand.address}, ${cand.borough}, NY\nMarshal eviction description: ${cand.marshalDescs.join(' | ')}`,
						questions: {
							is_ground_floor_storefront: {
								type: 'noul',
								instructions:
									'Does this NYC City Marshal commercial eviction appear to be a ground-floor retail storefront/restaurant/street-level commercial space (as opposed to an upper-floor office suite, loft, or upstairs commercial room)?',
								criteria: {
									true: 'Ground-floor store, street-level retail/restaurant, 1st floor commercial space, or whole-building commercial eviction',
									false: 'Clearly an upper-floor office suite, upstairs room, loft, or non-ground-floor space'
								}
							}
						}
					})
				});
				if (!res.ok) return;
				const data = await res.json();
				const prob = data?.answers?.is_ground_floor_storefront?.noul;
				if (typeof prob === 'number' && prob < 0.5) {
					candidatesByBbl.delete(cand.bbl);
					d2Rejected++;
				}
			} catch {
				// fail open
			}
		});
		console.log(`Gemini Decision 2 vetted ${d2Checked} evictions -> filtered out ${d2Rejected} non-ground-floor offices.`);
	}
}

// 5. Write static/data/nyc-closings-index.json
const byBbl = {};
let evictedCount = 0;
let closedCount = 0;
for (const [bbl, c] of [...candidatesByBbl.entries()].sort((a, b) => b[1].date.localeCompare(a[1].date))) {
	const sources = [...new Set(c.raw.map((r) => r.src))];
	if (c.kind === 'evicted') evictedCount++;
	else closedCount++;
	byBbl[bbl] = {
		label: c.label.slice(0, 68),
		detail: c.detail.slice(0, 140),
		kind: c.kind,
		sources,
		date: c.date,
		raw: c.raw.slice(0, 4)
	};
}

const payload = {
	generatedAt: new Date().toISOString(),
	dofYear,
	sinceDate,
	count: Object.keys(byBbl).length,
	counts: {
		evicted: evictedCount,
		closed: closedCount
	},
	byBbl
};

fs.writeFileSync(OUT_PATH, JSON.stringify(payload));
const sizeKb = Math.round(fs.statSync(OUT_PATH).size / 1024);
console.log(
	`Wrote ${OUT_PATH} (${sizeKb} KB, ${payload.count} closings: ${evictedCount} commercial evictions + ${closedCount} DOHMH/SLA closures).`
);
