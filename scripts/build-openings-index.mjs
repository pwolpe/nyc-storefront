#!/usr/bin/env node
/**
 * Builds static/data/nyc-openings-index.json — verified post-DOF commercial filings
 * (NY SLA pending liquor licenses, NYC DOB NOW ground-floor buildouts & signs,
 * newly inspected DOHMH restaurants, and newly issued DCWP retail licenses)
 * across every DOF-vacant storefront in NYC's 349 clusters.
 *
 * Uses OpenRouter (google/gemini-2.5-flash) to:
 *   1. Strictly filter out non-ground-floor / non-commercial DOB noise
 *   2. Condense verbatim municipal legalese into crisp, minimalist factual summaries
 *
 * Incremental by design: hashes each BBL's raw filings (`sig`) and reuses previously
 * verified/rejected results from the existing static/data/nyc-openings-index.json so
 * daily runs only classify brand-new filings (near-$0 daily cost).
 *
 * Usage:
 *   node scripts/build-openings-index.mjs [--reclassify-all]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadCondoUnitMap } from './lib/condo-map.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const OUT_PATH = path.join(DATA_DIR, 'nyc-openings-index.json');
const RECLASSIFY_ALL = process.argv.includes('--reclassify-all');
const VERIFY_PLACES_ALL = process.argv.includes('--verify-places');
const PLACES_LIMIT_ARG = process.argv.find((a) => a.startsWith('--places-limit='));
const PLACES_LIMIT = PLACES_LIMIT_ARG ? Math.max(0, parseInt(PLACES_LIMIT_ARG.split('=')[1], 10) || 0) : 150;

// Load .env locally if API keys not already in environment
if (!process.env.OPENROUTER_API_KEY || !process.env.GOOGLE_MAPS_API_KEY) {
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
const OPENROUTER_MODEL = (process.env.OPENROUTER_FAST_MODEL || process.env.OPENROUTER_MODEL || 'openai/gpt-6-luna').trim();
const OPENROUTER_DECISION_MODEL = (process.env.OPENROUTER_DECISION_MODEL || 'google/gemini-decision-2').trim();
const GOOGLE_MAPS_API_KEY = (process.env.GOOGLE_MAPS_API_KEY || '').trim();

const BORO_UPPER = {
	'1': 'MANHATTAN',
	'2': 'BRONX',
	'3': 'BROOKLYN',
	'4': 'QUEENS',
	'5': 'STATEN ISLAND'
};

const SLA_COUNTY_TO_BORO = {
	'NEW YORK': '1',
	BRONX: '2',
	KINGS: '3',
	QUEENS: '4',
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
		.replace(/\bBROADWAY\b/g, 'BROADWAY')
		.replace(/\bWEST\b/g, 'W')
		.replace(/\bEAST\b/g, 'E')
		.replace(/\bNORTH\b/g, 'N')
		.replace(/\bSOUTH\b/g, 'S')
		.replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1')
		.replace(/[^A-Z0-9 -]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function expandHouseNumbersForIndex(addrNorm) {
	const rangeM = addrNorm.match(/^(\d+)-(\d+)\s+(.+)$/);
	if (rangeM) {
		const a = parseInt(rangeM[1], 10);
		const b = parseInt(rangeM[2], 10);
		if (Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 20) {
			const step = (b - a) % 2 === 0 ? 2 : 1;
			const nums = [];
			for (let n = a; n <= b; n += step) nums.push(String(n));
			return { nums, street: rangeM[3] };
		}
		return { nums: [`${rangeM[1]}-${rangeM[2]}`], street: rangeM[3] };
	}
	const singleM = addrNorm.match(/^(\d+)\s+(.+)$/);
	if (!singleM) return null;
	return { nums: [singleM[1]], street: singleM[2] };
}

function cleanName(raw) {
	let s = String(raw || '').trim().replace(/\s+/g, ' ');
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
		.replace(/\b(Nyc|Bbq|Cvs|Atm|Usa|Dba|Ii|Iii|Sla|Dob)\b/g, (m) => m.toUpperCase());
}

function haversineM(lat1, lng1, lat2, lng2) {
	const R = 6371000;
	const dLat = ((lat2 - lat1) * Math.PI) / 180;
	const dLng = ((lng2 - lng1) * Math.PI) / 180;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
	return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchJson(url, label) {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
			if (!res.ok) {
				if (res.status >= 500 && attempt < 2) {
					await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
					continue;
				}
				console.warn(`[${label}] HTTP ${res.status}`);
				return [];
			}
			const data = await res.json();
			return Array.isArray(data) ? data : [];
		} catch (err) {
			if (attempt < 2) {
				await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
				continue;
			}
			console.warn(`[${label}] failed:`, err.message);
			return [];
		}
	}
	return [];
}

async function runPool(items, concurrency, fn) {
	const results = new Array(items.length);
	let idx = 0;
	async function worker() {
		while (idx < items.length) {
			const cur = idx++;
			results[cur] = await fn(items[cur], cur);
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
	return results;
}

// Deterministic DOB pre-filter: drops obvious non-storefront noise before LLM pass
const DOB_NOISE_RE =
	/\b(SIDEWALK\s+SHED|SUPPORTED\s+SCAFFOLD|SUSPENDED\s+SCAFFOLD|PIPE\s+SCAFFOLD|PLYWOOD\s+FENCE|CONSTRUCTION\s+FENCE|SOLAR\s+PANEL|PHOTOVOLTAIC|ROOF\s+REPLACEMENT|ROOFING|PARAPET|FACADE|FISP|LOCAL\s+LAW\s*11|LL11|ELEVATOR|ESCALATOR|BOILER|OIL\s+BURNER|CHIMNEY|ANTENNA|CELL\s+SITE|TELECOM|WATER\s+TANK|COOLING\s+TOWER|FASHION\s+SHOW|TEMPORARY\s+EVENT|TEMPORARY\s+STAGE|TEMPORARY\s+TENT|FIRE\s+ESCAPE|APARTMENT\s+\d|APT\.?\s*#?\d|RESIDENTIAL\s+UNIT|PENTHOUSE|CELLAR\s+STORAGE\s+ONLY|GARAGE\s+DOOR\s+REPAIR|SPRINKLER\s+LOOP\s+ONLY)\b/i;

const DOB_SIGNAL_RE =
	/\b(STOREFRONT|STORE\s*FIT|FIT[\s-]*OUT|RETAIL|COMMERCIAL\s+SPACE|COMMERCIAL\s+STORE|COMMERCIAL\s+KITCHEN|RESTAURANT|EATING\s*(?:&|AND)\s*DRINKING|CAFE|COFFEE|BAKERY|BAR\b|LOUNGE|SUPERMARKET|GROCERY|FOOD\s+MARKET|DELI\b|PIZZA|SALON|SPA\b|BARBER|CLINIC|VETERINARY|PHARMACY|GYM\b|FITNESS|PILATES|BANK\b|GALLERY|SHOWROOM|BOUTIQUE|LAUNDROMAT|CLEANERS|DISPENSARY|DAYCARE|SIGN\s+WORDING|ACCESSORY\s+SIGN|WALL\s+SIGN|BLADE\s+SIGN|PROJECTING\s+SIGN|ILLUMINATED\s+SIGN|AWNING|COOKING\s+EQUIPMENT|KITCHEN\s+HOOD|RANGE\s*HOOD|ANSUL|GREASE\s+TRAP|FIRST\s+FLOOR|1ST\s+FL|GROUND\s+FL|STREET\s+LEVEL|NEW\s+TENANT)\b/i;

const DOB_UPPER_ONLY_RE =
	/\b(?:2ND|3RD|4TH|5TH|6TH|7TH|8TH|9TH|1\dTH|2\dTH|3\dTH|4\dTH|5\dTH|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ROOF|PENTHOUSE)\s+(?:FLOOR|FLR|FL\b|STORY|LEVEL)\b/i;

const DOB_GROUND_MENTION_RE =
	/\b(?:1ST|FIRST|GROUND|STREET|CELLAR|BASEMENT|STOREFRONT|RETAIL\s+SPACE|SIGN\b)\b/i;

function isGroundFloorToken(workOnFloor) {
	const s = String(workOnFloor || '').trim().toUpperCase();
	if (!s) return true; // unspecified -> inspect description
	// Split tokens like "001, CEL", "006", "ROF", "002, 003"
	const tokens = s.split(/[,;/\s]+/).filter(Boolean);
	if (tokens.length === 0) return true;
	return tokens.some((t) => /^(0*1|1ST|GF|GR|GROUND|CEL|CELLAR|BSM|BSMT|OSP|MEZ|M01|S01|SIGN)$/.test(t));
}

function isDemoOrNewBldgJob(r) {
	const jt = String(r.job_type || '').trim();
	const wt = String(r.work_type || '').trim();
	const desc = String(r.job_description || '').trim();
	if (/^(?:DM|FULL\s+DEMOLITION|DEMOLITION)$/i.test(jt) || /FULL\s+DEMOLITION/i.test(wt)) {
		return 'demolished';
	}
	if (/^(?:NB|NEW\s+BUILDING)$/i.test(jt)) {
		return 'redevelopment';
	}
	if (/\b(?:FULL\s+DEMOLITION|DEMOLISH\s+EXISTING\s+\d*-?STORY|RAZING)\b/i.test(desc)) {
		return 'demolished';
	}
	if (/\b(?:NEW\s+\d+-STORY|ERECT\s+NEW\s+\d+-STORY|GROUND-UP\s+DEVELOPMENT)\b/i.test(desc)) {
		return 'redevelopment';
	}
	return null;
}

function isCandidateDobJob(r) {
	if (isDemoOrNewBldgJob(r)) return true;
	const isSign = String(r.sign || '').toUpperCase() === 'YES' || /SIGN/i.test(r.work_type || '');
	const desc = String(r.job_description || '').trim();
	if (!desc) return false;
	if (!isSign && DOB_NOISE_RE.test(desc)) return false;
	if (isSign) {
		// Drop blank/generic scaffold or construction signs
		if (/CONSTRUCTION\s+SIGN|PROJECT\s+INFO/i.test(desc)) return false;
		return true;
	}
	// Reject explicitly upper-floor-only work
	if (!isGroundFloorToken(r.work_on_floor) && !DOB_GROUND_MENTION_RE.test(desc)) return false;
	if (DOB_UPPER_ONLY_RE.test(desc) && !DOB_GROUND_MENTION_RE.test(desc)) return false;
	if (/OFFICE\s+SPACE|RESIDENTIAL\s+RENOVATION|APARTMENT\s+RENOVATION/i.test(desc) && !/\b(RETAIL|STOREFRONT|RESTAURANT|GROUND|1ST)\b/i.test(desc)) {
		return false;
	}
	return DOB_SIGNAL_RE.test(desc);
}

const DCWP_EXCLUDE_CAT_RE =
	/\b(TOW\s+TRUCK|HOME\s+IMPROVEMENT|PROCESS\s+SERVER|PEDICAB|SIGHTSEEING|DEBT\s+COLLECTION|TICKET\s+SELLER|TICKET\s+RESELLER|HORSE\s+DRAWN|LOCKSMITH\s+APPRENTICE|GENERAL\s+VENDOR|SPECIAL\s+SALE|AUCTIONEER|BOOTING|SCRAP\s+METAL)\b/i;

function hashRaw(rawList) {
	const stable = rawList
		.map((r) => `${r.src}|${r.date}|${r.text}`)
		.sort()
		.join('\n');
	return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 10);
}

function deterministicFallback(cand) {
	const raw = cand.raw;
	const sources = [...new Set(raw.map((r) => r.src))];
	const latestDate = raw
		.map((r) => r.date)
		.filter(Boolean)
		.sort()
		.pop() || '';

	const demo = raw.find((r) => r.src === 'DOB' && /^Demolition\b/i.test(r.text));
	if (demo) {
		return {
			keep: true,
			label: 'Demolished',
			detail: 'DOB full demolition permit filed for redevelopment',
			kind: 'demolished',
			sources,
			date: latestDate
		};
	}

	const newBldg = raw.find((r) => r.src === 'DOB' && /^New Building\b/i.test(r.text));
	if (newBldg) {
		return {
			keep: true,
			label: 'Redevelopment',
			detail: 'DOB new building permit filed on lot',
			kind: 'redevelopment',
			sources,
			date: latestDate
		};
	}

	const dohmh = raw.find((r) => r.src === 'DOHMH');
	if (dohmh) {
		const [name, cuisine] = dohmh.text.split(' · ');
		return {
			keep: true,
			label: name || 'New restaurant',
			detail: cuisine ? `${cuisine} · first health inspection` : 'First health inspection recorded',
			kind: 'opening',
			sources,
			date: latestDate
		};
	}

	const sla = raw.find((r) => r.src === 'SLA');
	if (sla) {
		const m = sla.text.match(/^([^·]+)·\s*(.+)$/);
		return {
			keep: true,
			label: m ? m[1].trim() : 'Pending liquor license',
			detail: m ? `Pending ${m[2].trim().toLowerCase()}` : sla.text.slice(0, 68),
			kind: 'license',
			sources,
			date: latestDate
		};
	}

	const dcwp = raw.find((r) => r.src === 'DCWP');
	if (dcwp) {
		const [name, cat] = dcwp.text.split(' · ');
		return {
			keep: true,
			label: name || 'New licensed business',
			detail: cat ? `New ${cat.toLowerCase()} license` : 'New DCWP retail license',
			kind: 'opening',
			sources,
			date: latestDate
		};
	}

	const sign = raw.find((r) => r.src === 'DOB' && /^Sign/i.test(r.text));
	if (sign) {
		const m = sign.text.match(/(?:WORDING\s*:\s*|SIGN\s*\()([A-Z0-9 &'.,\-]{2,40})/i);
		return {
			keep: true,
			label: m ? cleanName(m[1]) : 'Storefront sign filing',
			detail: 'Accessory storefront sign permit filed',
			kind: 'sign',
			sources,
			date: latestDate
		};
	}

	return {
		keep: true,
		label: 'Commercial buildout',
		detail: 'Ground-floor retail alteration filed with DOB',
		kind: 'buildout',
		sources,
		date: latestDate
	};
}

async function classifyBatchWithLlm(batch, dofYear) {
	const system = `You are a strict, minimalist NYC municipal data editor for nycstorefront.com.
Each item below is a building that was marked VACANT in NYC DOF ${dofYear} storefront tax filings, along with post-${dofYear} public filings (NY SLA pending liquor licenses, NYC DOB commercial permits/signs, newly inspected DOHMH restaurants, or newly issued DCWP retail licenses).

For EACH bbl in the input, decide whether these filings genuinely indicate a ground-floor commercial opening, storefront buildout, storefront sign, or newly licensed ground-floor business.

Strict rules:
- Set keep=false if the DOB work is upper-floor office/residential, building-wide maintenance (roof, facade, boiler, elevator, scaffold, temporary event), or clearly NOT a ground-floor retail/food/service storefront.
- Set keep=true for:
  * Any real NY SLA pending license (restaurant, bar, grocery, liquor store, club)
  * Any DOHMH newly inspected restaurant/cafe/bakery
  * Any storefront-type DCWP business (retail, electronics, salon, garage, laundromat, secondhand, etc.)
  * Any DOB ground-floor/cellar commercial buildout, restaurant/kitchen installation, retail fit-out, or business storefront sign.
  * Any DOB Full Demolition (DM) or New Building (NB) permit showing the former storefront was demolished or is being redeveloped into a new building/tower.
- When keep=true:
  * label: 2–5 words max. Use the exact clean business/brand name if known (strip LLC/INC/CORP; e.g. "Lidl Food Market", "Uka Omakase", "Glowbar", "Best Bagel & Coffee"). For demolitions use "Demolished"; for new ground-up towers use "Redevelopment" (or project name if stated). If DOB doesn't name the tenant, use plain factual category (e.g. "New veterinary clinic", "Ground-floor restaurant", "Ground-floor retail").
  * detail: 3–9 words max, plain matter-of-fact English, no exclamation marks, no hype, no "coming soon!" clichés (e.g. "Store fit-out, blade sign & grocery license", "Commercial kitchen hood & interior buildout", "Full demolition filed for new construction", "Pending restaurant liquor license", "First health inspection · coffee & tea").
  * kind: one of "opening" (new DOHMH/DCWP active business or named sign+fitout), "demolished" (DOB full demolition), "redevelopment" (DOB new building / ground-up tower), "license" (NY SLA pending), "sign" (DOB business sign only), or "buildout" (DOB commercial construction/fit-out).

Return ONLY valid JSON of shape:
{ "results": { "<bbl>": { "keep": true|false, "label": "...", "detail": "...", "kind": "opening"|"license"|"sign"|"buildout" } } }`;

	const compactInput = batch.map((c) => ({
		bbl: c.bbl,
		address: c.address,
		borough: c.borough,
		filings: c.raw.slice(0, 6)
	}));

	const todayLabel = new Date().toLocaleDateString('en-US', {
		timeZone: 'America/New_York',
		month: 'long',
		day: 'numeric',
		year: 'numeric'
	});
	const systemWithDate = `Today's date is ${todayLabel}. Never describe past months or seasons in future tense.\n\n${system}`;

	const body = {
		model: OPENROUTER_MODEL,
		models: [...new Set([OPENROUTER_MODEL, 'openai/gpt-4o-mini'])],
		messages: [
			{ role: 'system', content: systemWithDate },
			{ role: 'user', content: JSON.stringify(compactInput) }
		],
		temperature: 0.1,
		max_tokens: 2400,
		reasoning: { enabled: false },
		response_format: { type: 'json_object' }
	};

	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
				method: 'POST',
				signal: AbortSignal.timeout(45000),
				headers: {
					Authorization: `Bearer ${OPENROUTER_API_KEY}`,
					'Content-Type': 'application/json',
					'HTTP-Referer': 'https://nycstorefront.com',
					'X-Title': 'NYC Storefront Vacancy Openings Pipeline'
				},
				body: JSON.stringify(body)
			});
			if (!res.ok) {
				const t = await res.text().catch(() => '');
				throw new Error(`OpenRouter ${res.status}: ${t.slice(0, 160)}`);
			}
			const data = await res.json();
			const text = String(data.choices?.[0]?.message?.content || '')
				.replace(/^```(?:json)?\s*/i, '')
				.replace(/\s*```$/i, '')
				.trim();
			const start = text.indexOf('{');
			const end = text.lastIndexOf('}');
			if (start === -1 || end <= start) throw new Error('No JSON object in LLM response');
			const parsed = JSON.parse(text.slice(start, end + 1));
			if (parsed && parsed.results && typeof parsed.results === 'object') {
				return parsed.results;
			}
			throw new Error('Missing results map');
		} catch (err) {
			if (attempt === 0) {
				await new Promise((r) => setTimeout(r, 1200));
				continue;
			}
			console.warn('LLM batch failed, falling back deterministically:', err.message);
			return null;
		}
	}
	return null;
}

async function main() {
	const clustersFile = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-clusters.json'), 'utf8'));
	const dofYear =
		clustersFile.meta?.latestDofYear ??
		clustersFile.meta?.dofHistory?.[clustersFile.meta.dofHistory.length - 1]?.year ??
		2025;
	const sinceDate = `${dofYear + 1}-01-01`;

	// Load existing index for incremental caching
	let prevByBbl = {};
	let prevRejected = {};
	if (!RECLASSIFY_ALL && fs.existsSync(OUT_PATH)) {
		try {
			const prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
			if (prev.dofYear === dofYear) {
				prevByBbl = prev.byBbl || {};
				prevRejected = prev.rejected || {};
			}
		} catch {
			// ignore corrupt cache
		}
	}

	// 1. Collect all DOF-vacant BBLs across all clusters
	const condoMap = loadCondoUnitMap(DATA_DIR);
	const vacantByBbl = new Map();
	const vacantByAddr = new Map(); // `${boroCode}|${houseNum}|${street}` -> array of vacant entries
	const blocksByBoro = { '1': new Set(), '2': new Set(), '3': new Set(), '4': new Set(), '5': new Set() };

	const shardDir = path.join(DATA_DIR, 'clusters');
	const shardFiles = fs.readdirSync(shardDir).filter((f) => f.endsWith('.json'));
	for (const f of shardFiles) {
		const shard = JSON.parse(fs.readFileSync(path.join(shardDir, f), 'utf8'));
		const boroName = shard.cluster?.borough || '';
		for (const det of Object.values(shard.segmentDetails || {})) {
			for (const sf of det.storefronts || []) {
				if (!sf.vacant || !sf.bbl) continue;
				const bbl = String(sf.bbl).split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl)) continue;
				const boroCode = bbl[0];
				const blockNum = String(parseInt(bbl.slice(1, 6), 10));
				blocksByBoro[boroCode]?.add(blockNum);

				if (!vacantByBbl.has(bbl)) {
					vacantByBbl.set(bbl, {
						bbl,
						boroCode,
						borough: boroName,
						address: sf.address,
						lat: sf.lat,
						lng: sf.lng
					});
				}
				const n = normAddr(sf.address);
				const expanded = expandHouseNumbersForIndex(n);
				if (expanded) {
					for (const hNum of expanded.nums) {
						const k = `${boroCode}|${hNum}|${expanded.street}`;
						if (!vacantByAddr.has(k)) vacantByAddr.set(k, []);
						const arr = vacantByAddr.get(k);
						if (!arr.some((x) => x.bbl === bbl)) arr.push(vacantByBbl.get(bbl));
					}
				}
			}
		}
	}

	console.log(
		`Scanning post-${dofYear} (>= ${sinceDate}) filings for ${vacantByBbl.size.toLocaleString()} DOF-vacant BBLs...`
	);

	// Candidate raw filings accumulator: bbl -> OpeningRawFiling[]
	const rawByBbl = new Map();
	const addRaw = (rawBbl, src, date, text) => {
		const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
		if (!cleanText) return;
		const matchedBbls = condoMap.resolveTargetBbls(rawBbl, (b) => vacantByBbl.has(b));
		for (const bbl of matchedBbls) {
			if (!rawByBbl.has(bbl)) rawByBbl.set(bbl, []);
			const list = rawByBbl.get(bbl);
			const dedupeKey = `${src}|${cleanText.toLowerCase().slice(0, 70)}`;
			if (list.some((x) => `${x.src}|${x.text.toLowerCase().slice(0, 70)}` === dedupeKey)) continue;
			list.push({ src, date: String(date || '').slice(0, 10), text: cleanText.slice(0, 220) });
		}
	};

	// 2A. NY SLA Pending Liquor Licenses (all 5 NYC counties, single query!)
	const slaUrl =
		'https://data.ny.gov/resource/f8i8-k2gm.json?' +
		new URLSearchParams({
			$where: "upper(premises_county) in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND')",
			$limit: '10000'
		}).toString();

	// 2B. DOHMH newly inspected restaurants (first inspection >= sinceDate) in BBL chunks
	// Include condo billing BBLs (7501+) for vacant condo unit lots so DOHMH/DCWP filings on billing lots are captured.
	const queryBblSet = new Set(vacantByBbl.keys());
	for (const unitBbl of vacantByBbl.keys()) {
		const billing = condoMap.unitToBilling.get(unitBbl);
		if (billing) queryBblSet.add(billing);
	}
	const allVacantBbls = [...queryBblSet];
	const bblChunks = [];
	for (let i = 0; i < allVacantBbls.length; i += 250) {
		bblChunks.push(allVacantBbls.slice(i, i + 250));
	}

	// 2C. DOB NOW Jobs & Permits in smaller 30-block chunks to avoid 5,000-row truncation on busy Manhattan blocks
	const dobChunks = [];
	for (const [boroCode, blkSet] of Object.entries(blocksByBoro)) {
		const blks = [...blkSet];
		for (let i = 0; i < blks.length; i += 30) {
			dobChunks.push({ boroCode, boroUpper: BORO_UPPER[boroCode], blocks: blks.slice(i, i + 30) });
		}
	}

	console.log(
		`Querying NY SLA + ${bblChunks.length} DOHMH/DCWP chunks + ${dobChunks.length} DOB NOW block chunks...`
	);

	const [slaRows, dohmhResults, dcwpResults, dobJobResults, dobPermResults] = await Promise.all([
		fetchJson(slaUrl, 'NY SLA Pending'),
		runPool(bblChunks, 6, (chunk, i) => {
			const bblIn = chunk.map((b) => `'${b}'`).join(',');
			const url =
				'https://data.cityofnewyork.us/resource/43nn-pn8j.json?' +
				new URLSearchParams({
					$select: 'bbl,dba,cuisine_description,min(inspection_date) as first_dt',
					$where: `bbl in (${bblIn})`,
					$group: 'bbl,dba,cuisine_description',
					$having: `min(inspection_date) >= '${sinceDate}T00:00:00.000'`,
					$limit: '1000'
				}).toString();
			return fetchJson(url, `DOHMH#${i}`);
		}),
		runPool(bblChunks, 6, (chunk, i) => {
			const bblIn = chunk.map((b) => `'${b}'`).join(',');
			const url =
				'https://data.cityofnewyork.us/resource/w7w3-xahh.json?' +
				new URLSearchParams({
					$select: 'bbl,business_name,business_category,license_status,license_creation_date',
					$where: `bbl in (${bblIn}) AND license_creation_date >= '${sinceDate}'`,
					$limit: '1000'
				}).toString();
			return fetchJson(url, `DCWP#${i}`);
		}),
		runPool(dobChunks, 6, (chunk, i) => {
			const blkIn = chunk.blocks
				.flatMap((b) => [`'${b}'`, `'${b.padStart(5, '0')}'`])
				.join(',');
			const redevSinceDate = `${dofYear - 2}-01-01`;
			const url =
				'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
				new URLSearchParams({
					$select: 'block,lot,job_type,filing_date,filing_status,work_on_floor,sign,initial_cost,job_description',
					$where: `upper(borough)='${chunk.boroUpper}' AND block in (${blkIn}) AND (filing_date >= '${sinceDate}' OR (filing_date >= '${redevSinceDate}' AND job_type in ('NB','DM','Full Demolition','New Building')))`,
					$limit: '5000'
				}).toString();
			return fetchJson(url, `DOB-Jobs#${i}`).then((rows) => ({ boroCode: chunk.boroCode, rows }));
		}),
		runPool(dobChunks, 6, (chunk, i) => {
			const blkIn = chunk.blocks
				.flatMap((b) => [`'${b}'`, `'${b.padStart(5, '0')}'`])
				.join(',');
			const url =
				'https://data.cityofnewyork.us/resource/rbx6-tga4.json?' +
				new URLSearchParams({
					$select: 'block,lot,work_type,issued_date,job_description,owner_business_name',
					$where: `upper(borough)='${chunk.boroUpper}' AND block in (${blkIn}) AND issued_date >= '${sinceDate}'`,
					$limit: '5000'
				}).toString();
			return fetchJson(url, `DOB-Perms#${i}`).then((rows) => ({ boroCode: chunk.boroCode, rows }));
		})
	]);

	// Process NY SLA pending applications
	let slaMatched = 0;
	for (const r of slaRows) {
		const boroCode = SLA_COUNTY_TO_BORO[String(r.premises_county || '').trim().toUpperCase()];
		if (!boroCode) continue;
		const norm = normAddr(r.actual_address_of_premises);
		const m = norm.match(
			/^(\d+)\s+(.+?)(?:\s+(?:GROUND|1ST|STORE|UNIT|STE|FL|NORTH|SOUTH|EAST|WEST\s+SIDE|AKA|DBA|SPACE|FRONT|REAR|CELLAR|BASEMENT).*)?$/
		);
		if (!m) continue;
		const candidates = vacantByAddr.get(`${boroCode}|${m[1]}|${m[2]}`);
		if (!candidates || candidates.length === 0) continue;

		const coords = r.georeference?.coordinates;
		const slaLng = Array.isArray(coords) ? Number(coords[0]) : null;
		const slaLat = Array.isArray(coords) ? Number(coords[1]) : null;

		for (const v of candidates) {
			if (slaLat && slaLng && v.lat && v.lng && haversineM(v.lat, v.lng, slaLat, slaLng) > 150) {
				continue;
			}
			const name = cleanName(r.legalname) || 'Pending applicant';
			const desc = String(r.description || r.type || 'Liquor License').trim();
			const status = String(r.status || 'Pending')
				.replace(/([a-z])([A-Z])/g, '$1 $2')
				.trim();
			addRaw(v.bbl, 'SLA', '', `${name} · ${desc} (${status})`);
			slaMatched++;
		}
	}

	// Process DOHMH first-inspected restaurants
	let dohmhMatched = 0;
	for (const rows of dohmhResults) {
		for (const r of rows) {
			const bbl = String(r.bbl || '').split('.')[0].trim();
			const name = cleanName(r.dba);
			if (!name || !vacantByBbl.has(bbl)) continue;
			const cuisine =
				r.cuisine_description && !/^Other$/i.test(r.cuisine_description)
					? r.cuisine_description.trim()
					: '';
			addRaw(bbl, 'DOHMH', r.first_dt, cuisine ? `${name} · ${cuisine}` : name);
			dohmhMatched++;
		}
	}

	// Process DCWP new retail/service licenses
	let dcwpMatched = 0;
	for (const rows of dcwpResults) {
		for (const r of rows) {
			const bbl = String(r.bbl || '').split('.')[0].trim();
			const name = cleanName(r.business_name);
			const cat = String(r.business_category || '').trim();
			if (!name || !vacantByBbl.has(bbl)) continue;
			if (DCWP_EXCLUDE_CAT_RE.test(cat)) continue;
			addRaw(bbl, 'DCWP', r.license_creation_date, cat ? `${name} · ${cat}` : name);
			dcwpMatched++;
		}
	}

	// Process DOB NOW Jobs & Permits (pre-filtered for ground-floor commercial / signs)
	let dobMatched = 0;
	for (const { boroCode, rows } of dobJobResults) {
		for (const r of rows) {
			const blk = String(parseInt(r.block || '0', 10)).padStart(5, '0');
			const lot = String(parseInt(r.lot || '0', 10)).padStart(4, '0');
			const bbl = `${boroCode}${blk}${lot}`;
			if (!vacantByBbl.has(bbl)) continue;
			if (!isCandidateDobJob(r)) continue;
			const isSign = String(r.sign || '').toUpperCase() === 'YES';
			const redevKind = isDemoOrNewBldgJob(r);
			const cost = Number(r.initial_cost) >= 10000 ? ` ($${Math.round(Number(r.initial_cost)).toLocaleString()})` : '';
			const floorTag = r.work_on_floor ? ` [Fl: ${String(r.work_on_floor).trim()}]` : '';
			const prefix =
				redevKind === 'demolished'
					? `Demolition${cost}`
					: redevKind === 'redevelopment'
						? `New Building${cost}`
						: isSign
							? 'Sign Filing'
							: `${r.job_type || 'Alteration'}${cost}${floorTag}`;
			addRaw(bbl, 'DOB', r.filing_date, `${prefix}: ${r.job_description || r.job_type || 'Permit filed'}`);
			dobMatched++;
		}
	}
	for (const { boroCode, rows } of dobPermResults) {
		for (const r of rows) {
			const blk = String(parseInt(r.block || '0', 10)).padStart(5, '0');
			const lot = String(parseInt(r.lot || '0', 10)).padStart(4, '0');
			const bbl = `${boroCode}${blk}${lot}`;
			if (!vacantByBbl.has(bbl)) continue;
			if (!isCandidateDobJob({ ...r, sign: /SIGN/i.test(r.work_type || '') ? 'YES' : 'NO' })) continue;
			const prefix = /SIGN/i.test(r.work_type || '') ? 'Sign Permit' : `${r.work_type || 'Permit'}`;
			addRaw(bbl, 'DOB', r.issued_date, `${prefix}: ${r.job_description}`);
			dobMatched++;
		}
	}

	console.log(
		`Raw pre-filtered hits -> SLA: ${slaMatched}, DOHMH: ${dohmhMatched}, DCWP: ${dcwpMatched}, DOB: ${dobMatched} across ${rawByBbl.size} candidate BBLs`
	);

	// Outage guardrail: never overwrite a populated index with empty/collapsed results during an API outage
	if (rawByBbl.size < 50) {
		throw new Error(
			`Refusing to overwrite openings index: only ${rawByBbl.size} candidate BBLs returned (likely upstream API outage).`
		);
	}

	// 3. Separate unchanged cached BBLs from new/changed candidates needing LLM classification
	const finalByBbl = {};
	const finalRejected = {};
	const toClassify = [];

	for (const [bbl, rawList] of rawByBbl.entries()) {
		// Sort raw filings newest first (SLA has no date so put SLA & DOHMH near top)
		rawList.sort((a, b) => {
			const prio = { DOHMH: 0, SLA: 1, DCWP: 2, DOB: 3 };
			if (b.date !== a.date) return (b.date || '9999').localeCompare(a.date || '9999');
			return (prio[a.src] ?? 9) - (prio[b.src] ?? 9);
		});
		const sig = hashRaw(rawList);
		const prevKeep = prevByBbl[bbl];
		if (prevKeep && prevKeep.sig === sig) {
			finalByBbl[bbl] = prevKeep;
			continue;
		}
		if (prevRejected[bbl] && prevRejected[bbl] === sig) {
			finalRejected[bbl] = sig;
			continue;
		}
		const meta = vacantByBbl.get(bbl);
		toClassify.push({
			bbl,
			address: meta.address,
			borough: meta.borough,
			raw: rawList.slice(0, 6),
			sig
		});
	}

	console.log(
		`Incremental cache: ${Object.keys(finalByBbl).length} kept + ${Object.keys(finalRejected).length} rejected reused; ${toClassify.length} candidates to classify`
	);

	// 4. Optional Gemini Decision 2 pre-filter on DOB-only candidates (fast ~200ms, $0 output tokens)
	//    to drop upstairs apartment / boiler / roof / mechanical noise before generative summarization
	let filteredToClassify = toClassify;
	if (toClassify.length > 0 && OPENROUTER_API_KEY) {
		const dobOnly = toClassify.filter((c) => c.raw.every((r) => r.src === 'DOB'));
		if (dobOnly.length > 0) {
			let d2Rejected = 0;
			const droppedBbls = new Set();
			await runPool(dobOnly, 8, async (cand) => {
				try {
					const res = await fetch('https://openrouter.ai/api/v1/decisions', {
						method: 'POST',
						signal: AbortSignal.timeout(6000),
						headers: {
							Authorization: `Bearer ${OPENROUTER_API_KEY}`,
							'Content-Type': 'application/json'
						},
						body: JSON.stringify({
							model: OPENROUTER_DECISION_MODEL,
							state: `${cand.address}, ${cand.borough}, NY\n${cand.raw.map((r) => `[DOB ${r.date}] ${r.text}`).join('\n')}`,
							questions: {
								is_storefront_or_redev: {
									type: 'noul',
									instructions:
										'Do these NYC DOB filings indicate a ground-floor commercial storefront buildout/sign/opening, full building demolition, or new building construction?',
									criteria: {
										true: 'Ground-floor retail/restaurant buildout, storefront sign, full demolition, or new building',
										false: 'Residential apartment work, upper-floor office, boiler/HVAC/plumbing/roof/facade maintenance only'
									}
								}
							}
						})
					});
					if (!res.ok) return;
					const data = await res.json();
					const prob = data?.answers?.is_storefront_or_redev?.noul;
					if (typeof prob === 'number' && prob < 0.3) {
						finalRejected[cand.bbl] = cand.sig;
						droppedBbls.add(cand.bbl);
						d2Rejected++;
					}
				} catch {
					// Fail open to generative classifier
				}
			});
			if (d2Rejected > 0) {
				console.log(`Gemini Decision 2 pre-filter rejected ${d2Rejected}/${dobOnly.length} non-retail DOB filings.`);
				filteredToClassify = toClassify.filter((c) => !droppedBbls.has(c.bbl));
			}
		}
	}

	// 5. Classify remaining new/changed candidates via OpenRouter (batched 20 at a time, concurrency 4)
	if (filteredToClassify.length > 0 && OPENROUTER_API_KEY) {
		const batches = [];
		for (let i = 0; i < filteredToClassify.length; i += 20) {
			batches.push(filteredToClassify.slice(i, i + 20));
		}
		console.log(`Running OpenRouter (${OPENROUTER_MODEL}) on ${batches.length} batches...`);
		let llmKept = 0;
		let llmRejected = 0;
		await runPool(batches, 4, async (batch, bIdx) => {
			const resMap = await classifyBatchWithLlm(batch, dofYear);
			for (const cand of batch) {
				const sources = [...new Set(cand.raw.map((r) => r.src))];
				const latestDate =
					cand.raw
						.map((r) => r.date)
						.filter(Boolean)
						.sort()
						.pop() || '';
				const llm = resMap?.[cand.bbl];
				if (llm && llm.keep === false) {
					finalRejected[cand.bbl] = cand.sig;
					llmRejected++;
					continue;
				}
				if (llm && llm.keep === true && llm.label) {
					const validKinds = new Set(['opening', 'demolished', 'redevelopment', 'license', 'sign', 'buildout']);
					finalByBbl[cand.bbl] = {
						label: String(llm.label).trim().slice(0, 64),
						detail: String(llm.detail || '').trim().slice(0, 120),
						kind: validKinds.has(llm.kind) ? llm.kind : 'buildout',
						sources,
						date: latestDate,
						raw: cand.raw.slice(0, 4),
						sig: cand.sig
					};
					llmKept++;
				} else {
					const fb = deterministicFallback(cand);
					finalByBbl[cand.bbl] = {
						label: fb.label,
						detail: fb.detail,
						kind: fb.kind,
						sources: fb.sources,
						date: fb.date,
						raw: cand.raw.slice(0, 4),
						sig: cand.sig
					};
					llmKept++;
				}
			}
			if ((bIdx + 1) % 10 === 0 || bIdx + 1 === batches.length) {
				console.log(`  Batch ${bIdx + 1}/${batches.length} done`);
			}
		});
		console.log(`OpenRouter classification complete: ${llmKept} kept, ${llmRejected} filtered out`);
	} else if (!OPENROUTER_API_KEY && toClassify.length > 0) {
		console.log('OPENROUTER_API_KEY not set — using deterministic fallback for new candidates');
		for (const cand of toClassify) {
			const fb = deterministicFallback(cand);
			finalByBbl[cand.bbl] = {
				label: fb.label,
				detail: fb.detail,
				kind: fb.kind,
				sources: fb.sources,
				date: fb.date,
				raw: cand.raw.slice(0, 4),
				sig: cand.sig
			};
		}
	}

	// 4.5 Verify post-DOF filing BBLs against live Google Places (incremental 7-day cadence)
	// Upgrades confirmed operational businesses (e.g. LLC filing -> real brand name + kind="reopened")
	if (GOOGLE_MAPS_API_KEY && PLACES_LIMIT > 0) {
		const SEVEN_DAYS_MS = 1000 * 60 * 60 * 24 * 7;
		const nowMs = Date.now();
		const extractNum = (addr) => (String(addr || '').trim().match(/^(\d+[a-zA-Z]?(?:-\d+)?)\b/) || [])[1]?.toLowerCase() || '';
		const streetTok = (addr) =>
			String(addr || '')
				.toLowerCase()
				.replace(/^\d+[a-z]?(?:-\d+)?\s+/, '')
				.replace(/\b(street|st|avenue|ave|boulevard|blvd|road|rd|place|pl|drive|dr|west|east|north|south)\b/g, '')
				.replace(/[^a-z0-9]+/g, ' ')
				.trim()
				.split(/\s+/)[0] || '';

		const placesQueue = Object.entries(finalByBbl)
			.filter(([, entry]) => {
				if (entry.kind === 'demolished') return false;
				if (VERIFY_PLACES_ALL) return true;
				if (!entry.placesCheckedAt) return true;
				const checked = Date.parse(entry.placesCheckedAt);
				return !Number.isFinite(checked) || nowMs - checked >= SEVEN_DAYS_MS;
			})
			.slice(0, PLACES_LIMIT);

		if (placesQueue.length > 0) {
			console.log(`Verifying ${placesQueue.length} post-DOF BBLs against Google Places...`);
			let verifiedReopened = 0;
			const checkedIso = new Date().toISOString().slice(0, 10);

			await runPool(placesQueue, 6, async ([bbl, entry]) => {
				const meta = vacantByBbl.get(bbl);
				if (!meta || meta.lat == null || meta.lng == null) {
					entry.placesCheckedAt = checkedIso;
					return;
				}
				try {
					const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
						method: 'POST',
						signal: AbortSignal.timeout(6000),
						headers: {
							'Content-Type': 'application/json',
							'X-Goog-Api-Key': GOOGLE_MAPS_API_KEY,
							'X-Goog-FieldMask':
								'places.displayName,places.formattedAddress,places.businessStatus,places.rating,places.userRatingCount,places.primaryTypeDisplayName'
						},
						body: JSON.stringify({
							rankPreference: 'DISTANCE',
							maxResultCount: 20,
							locationRestriction: {
								circle: { center: { latitude: meta.lat, longitude: meta.lng }, radius: 32 }
							}
						})
					});
					entry.placesCheckedAt = checkedIso;
					if (!res.ok) return;
					const data = await res.json();
					const targetNum = extractNum(meta.address);
					const targetSt = normAddr(meta.address)
						.replace(/^\d+(?:-\d+)?\s+/, '')
						.replace(/\b(ST|AVE|BLVD|RD|PL|DR|PKWY|W|E|N|S)\b/g, '')
						.trim()
						.split(/\s+/)[0] || '';
					const UPPER_FLOOR_RE =
						/(?:\b(?:suite|ste|floor|fl|room|rm|apt)\s*\.?\s*(?:[2-9]\d*|1\d+)[a-z]?\b|\bunit\s*\.?\s*(?:[2-9]\d*|1\d{2,})[a-z]?\b|\b[2-9](?:nd|rd|th)\s+(?:floor|fl)\b|\b1\d(?:th)?\s+(?:floor|fl)\b|#\s*(?:[2-9]\d{1,3}|1\d{2,3})[a-z]?\b)/i;
					const NON_RETAIL_RE =
						/\b(bus\s+stop|subway\s+station|transit\s+station|corporate|office|coworking|law\s+firm|lawyer|attorney|consultant|accounting|financial|investment|venture|real\s+estate\s+agency|insurance\s+agency|wholesaler|manufacturer|lodging|apartment|condominium|dentist|doctor|clinic|medical|hospital|hotel|school|park|landmark|monument|plaza)\b/i;
					const matches = (data.places || []).filter((p) => {
						if (p.businessStatus !== 'OPERATIONAL') return false;
						if ((p.userRatingCount ?? 0) < 2) return false;
						const name = p.displayName?.text?.trim();
						const fmtAddr = p.formattedAddress?.trim() || '';
						const pType = p.primaryTypeDisplayName?.text || '';
						if (!name) return false;
						if (UPPER_FLOOR_RE.test(fmtAddr)) return false;
						if (NON_RETAIL_RE.test(pType)) return false;
						const pNum = extractNum(fmtAddr);
						const pStreetNorm = normAddr(fmtAddr.split(',')[0] || '');
						return Boolean(
							targetNum &&
								pNum === targetNum &&
								(!targetSt || pStreetNorm.includes(targetSt))
						);
					});
					matches.sort((a, b) => (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0));
					const top = matches[0];
					if (top) {
						const name = top.displayName.text.trim().slice(0, 64);
						const rating = typeof top.rating === 'number' ? top.rating : null;
						const reviews = typeof top.userRatingCount === 'number' ? top.userRatingCount : null;
						entry.label = name;
						entry.kind = 'reopened';
						entry.rating = rating;
						entry.reviewCount = reviews;
						entry.detail =
							rating && reviews
								? `Verified open · ${rating}★ (${reviews} Google reviews)`
								: `Verified open since DOF ${dofYear}`;
						if (!entry.sources.includes('PLACES')) {
							entry.sources = [...entry.sources, 'PLACES'];
						}
						verifiedReopened++;
					}
				} catch {
					// non-fatal
				}
			});
			console.log(`Google Places check complete: ${verifiedReopened} confirmed reopened`);
		}
	}

	// Sort keys deterministically so git diffs are minimal & clean!
	const sortedByBbl = {};
	for (const k of Object.keys(finalByBbl).sort()) {
		sortedByBbl[k] = finalByBbl[k];
	}
	const sortedRejected = {};
	for (const k of Object.keys(finalRejected).sort()) {
		sortedRejected[k] = finalRejected[k];
	}

	// Check if actual data changed vs existing file (ignoring generatedAt) so daily CI avoids empty commits
	let existingGeneratedAt = null;
	if (fs.existsSync(OUT_PATH)) {
		try {
			const prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
			if (
				prev.dofYear === dofYear &&
				JSON.stringify(prev.byBbl || {}) === JSON.stringify(sortedByBbl) &&
				JSON.stringify(prev.rejected || {}) === JSON.stringify(sortedRejected)
			) {
				existingGeneratedAt = prev.generatedAt;
			}
		} catch {
			// rewrite fresh
		}
	}

	const out = {
		generatedAt: existingGeneratedAt || new Date().toISOString(),
		dofYear,
		sinceDate,
		count: Object.keys(sortedByBbl).length,
		byBbl: sortedByBbl,
		rejected: sortedRejected
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(out));
	const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
	console.log(
		`\nWrote ${OUT_PATH}: ${out.count.toLocaleString()} verified post-${dofYear} commercial filings (${kb} KB)${existingGeneratedAt ? ' [unchanged]' : ''}`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
