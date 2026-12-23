#!/usr/bin/env node
/**
 * Builds static/data/nyc-block-civic.json — lightweight block-level civic & street-life
 * context mapped directly to our walkable block segments:
 *   1. NYC DOT Open Streets (`uiay-nctu`) — partner community/merchant orgs & schedules
 *   2. NYC Permitted Events / SAPO (`bkfu-528j`, 2019–present):
 *      - Recurring Block Parties & named Block/Neighborhood Associations
 *      - Farmers Markets (2023–present)
 *      - Recurring Street Fairs / Single-Block Festivals (2023–present)
 *
 * Output is keyed by segment ID (`seg-*`) so block pages & AI Block Notes look it up in O(1)
 * and blocks with no records stay completely untouched.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
	cleanOrgDisplayName,
	extractBlockAssociationName,
	formatOpenStreetDays
} from '../src/lib/blockCivic.ts';

const CLUSTERS_DIR = path.resolve('static/data/clusters');
const OUT_PATH = path.resolve('static/data/nyc-block-civic.json');

function normStreet(s) {
	return String(s || '')
		.toLowerCase()
		.replace(/\bavenue of the americas\b/g, '6 ave')
		.replace(/\bfirst\b/g, '1')
		.replace(/\bsecond\b/g, '2')
		.replace(/\bthird\b/g, '3')
		.replace(/\bfourth\b/g, '4')
		.replace(/\bfifth\b/g, '5')
		.replace(/\bsixth\b/g, '6')
		.replace(/\bseventh\b/g, '7')
		.replace(/\beighth\b/g, '8')
		.replace(/\bninth\b/g, '9')
		.replace(/\btenth\b/g, '10')
		.replace(/\beleventh\b/g, '11')
		.replace(/\btwelfth\b/g, '12')
		.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
		.replace(/\bstreet\b/g, 'st')
		.replace(/\bavenue\b/g, 'ave')
		.replace(/\bboulevard\b/g, 'blvd')
		.replace(/\bplace\b/g, 'pl')
		.replace(/\broad\b/g, 'rd')
		.replace(/\bparkway\b/g, 'pkwy')
		.replace(/\bsquare\b/g, 'sq')
		.replace(/\bterrace\b/g, 'ter')
		.replace(/\bdrive\b/g, 'dr')
		.replace(/\bwest\b/g, 'w')
		.replace(/\beast\b/g, 'e')
		.replace(/\bnorth\b/g, 'n')
		.replace(/\bsouth\b/g, 's')
		.replace(/[^a-z0-9]/g, '');
}

function blockKey(boro, st, a, b) {
	const pair = [normStreet(a), normStreet(b)].sort().join('|');
	return `${normStreet(boro)}:${normStreet(st)}:${pair}`;
}

function distPtToLineM(lng, lat, line) {
	const kx = 111320 * Math.cos((lat * Math.PI) / 180);
	const ky = 111320;
	let best = Infinity;
	for (let i = 0; i < line.length - 1; i++) {
		const ax = (line[i][0] - lng) * kx;
		const ay = (line[i][1] - lat) * ky;
		const bx = (line[i + 1][0] - lng) * kx;
		const by = (line[i + 1][1] - lat) * ky;
		const vx = bx - ax;
		const vy = by - ay;
		const l2 = vx * vx + vy * vy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, (-ax * vx - ay * vy) / l2)) : 0;
		const d = Math.hypot(ax + t * vx, ay + t * vy);
		if (d < best) best = d;
	}
	return best;
}

async function fetchJson(url) {
	const res = await fetch(url, { headers: { Accept: 'application/json' } });
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
	return res.json();
}

async function main() {
	// 1. Index all unique mapped segments from static cluster shards
	const segById = new Map();
	const segsByKey = new Map();

	for (const file of fs.readdirSync(CLUSTERS_DIR)) {
		if (!file.endsWith('.json')) continue;
		const shard = JSON.parse(fs.readFileSync(path.join(CLUSTERS_DIR, file), 'utf8'));
		const boro = shard.cluster.borough;
		for (const s of shard.segments || []) {
			if (segById.has(s.id)) continue;
			const a = s.line[0];
			const b = s.line[s.line.length - 1];
			const rec = {
				id: s.id,
				boro,
				street: s.streetName,
				between: s.between,
				mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
			};
			segById.set(s.id, rec);

			const parts = String(s.between || '').split(/\s*[–—-]\s*/);
			if (parts.length >= 2) {
				const k = blockKey(boro, s.streetName, parts[0], parts[1]);
				if (!segsByKey.has(k)) segsByKey.set(k, []);
				segsByKey.get(k).push(rec);
			}
		}
	}

	console.log(`Loaded ${segById.size} unique mapped block segments.`);

	// Accumulators per segId
	const openStreetsBySeg = new Map();
	const blockPartiesBySeg = new Map(); // segId -> { years: Set<number>, assocCounts: Map<string, number> }
	const farmersMarketsBySeg = new Map(); // segId -> { name: string, latestYear: number }
	const streetFairsBySeg = new Map(); // segId -> { years: Set<number>, nameCounts: Map<string, number> }

	// 2. Fetch NYC DOT Open Streets (`uiay-nctu`)
	console.log('Fetching NYC DOT Open Streets (uiay-nctu)...');
	const osRows = await fetchJson('https://data.cityofnewyork.us/resource/uiay-nctu.json?$limit=2000');
	const osByStreet = new Map();
	for (const r of osRows) {
		const geom = r.the_geom;
		if (!geom?.coordinates) continue;
		const lines =
			geom.type === 'MultiLineString'
				? geom.coordinates
				: geom.type === 'LineString'
					? [geom.coordinates]
					: [];
		const k = `${normStreet(r.boroughname)}:${normStreet(r.appronstre)}`;
		if (!osByStreet.has(k)) osByStreet.set(k, []);
		const org = cleanOrgDisplayName(r.orgname);
		const days = formatOpenStreetDays(r.apprdayswe);
		const kind = r.reviewstat === 'approvedFullSchools' ? 'school' : 'community';
		for (const ln of lines) {
			osByStreet.get(k).push({ ln, org, days, kind });
		}
	}

	for (const seg of segById.values()) {
		const cands = osByStreet.get(`${normStreet(seg.boro)}:${normStreet(seg.street)}`);
		if (!cands) continue;
		let best = null;
		for (const c of cands) {
			const d = distPtToLineM(seg.mid[0], seg.mid[1], c.ln);
			if (d < 25) {
				// Prefer community Open Streets over school-only if both overlap
				if (!best || (best.kind === 'school' && c.kind === 'community') || d < best.d) {
					best = { ...c, d };
				}
			}
		}
		if (best) {
			openStreetsBySeg.set(seg.id, {
				org: best.org,
				...(best.days ? { days: best.days } : {}),
				kind: best.kind
			});
		}
	}

	// 3. Fetch NYC Permitted Events (`bkfu-528j`)
	console.log('Fetching NYC Permitted Events (bkfu-528j)...');
	const recentTypes = [
		'Block Party',
		'Farmers Market',
		'Single Block Festival',
		'Street Festival'
	];
	const whereRecent = recentTypes
		.map((t) => `event_type='${t}'`)
		.join(' OR ');

	const [recentRows, olderBlockParties] = await Promise.all([
		fetchJson(
			`https://data.cityofnewyork.us/resource/bkfu-528j.json?$select=event_name,event_type,event_borough,event_location,start_date_time&$where=(${encodeURIComponent(whereRecent)})%20AND%20start_date_time>=%272023-01-01T00:00:00%27&$limit=50000`
		),
		fetchJson(
			`https://data.cityofnewyork.us/resource/bkfu-528j.json?$select=event_name,event_type,event_borough,event_location,start_date_time&$where=event_type=%27Block%20Party%27%20AND%20start_date_time>=%272019-01-01T00:00:00%27%20AND%20start_date_time<%272023-01-01T00:00:00%27&$limit=50000`
		)
	]);

	console.log(
		`Fetched ${recentRows.length} recent (2023+) civic permits + ${olderBlockParties.length} (2019–2022) block parties.`
	);

	for (const r of [...recentRows, ...olderBlockParties]) {
		const yr = parseInt(String(r.start_date_time || '').slice(0, 4), 10);
		if (!Number.isFinite(yr) || yr < 2019) continue;
		const chunks = String(r.event_location || '').split(',');
		for (const ch of chunks) {
			const m = ch.match(/^\s*(.+?)\s+between\s+(.+?)\s+and\s+(.+?)\s*$/i);
			if (!m) continue;
			const hits = segsByKey.get(blockKey(r.event_borough, m[1], m[2], m[3]));
			if (!hits) continue;

			for (const seg of hits) {
				if (r.event_type === 'Block Party') {
					let entry = blockPartiesBySeg.get(seg.id);
					if (!entry) {
						entry = { years: new Set(), assocCounts: new Map() };
						blockPartiesBySeg.set(seg.id, entry);
					}
					entry.years.add(yr);
					const assoc = extractBlockAssociationName(r.event_name);
					if (assoc) {
						entry.assocCounts.set(assoc, (entry.assocCounts.get(assoc) || 0) + 1);
					}
				} else if (r.event_type === 'Farmers Market') {
					const name = cleanOrgDisplayName(r.event_name) || 'Farmers Market';
					const prev = farmersMarketsBySeg.get(seg.id);
					if (!prev || yr >= prev.latestYear) {
						farmersMarketsBySeg.set(seg.id, { name, latestYear: yr });
					}
				} else if (
					r.event_type === 'Single Block Festival' ||
					r.event_type === 'Street Festival'
				) {
					let entry = streetFairsBySeg.get(seg.id);
					if (!entry) {
						entry = { years: new Set(), nameCounts: new Map() };
						streetFairsBySeg.set(seg.id, entry);
					}
					entry.years.add(yr);
					const cleanName = cleanOrgDisplayName(
						String(r.event_name || '').replace(/\b20\d{2}\b/g, '').trim()
					);
					if (cleanName && cleanName.length >= 4) {
						entry.nameCounts.set(cleanName, (entry.nameCounts.get(cleanName) || 0) + 1);
					}
				}
			}
		}
	}

	// 4. Assemble compact bySegment dictionary (only high-signal records!)
	const bySegment = {};
	let openStreetBlocks = 0;
	let blockPartyBlocks = 0;
	let namedAssociations = 0;
	let farmersMarketBlocks = 0;
	let streetFairBlocks = 0;

	const allSegIds = new Set([
		...openStreetsBySeg.keys(),
		...blockPartiesBySeg.keys(),
		...farmersMarketsBySeg.keys(),
		...streetFairsBySeg.keys()
	]);

	for (const segId of [...allSegIds].sort()) {
		const rec = {};

		const os = openStreetsBySeg.get(segId);
		if (os) {
			rec.openStreet = os;
			openStreetBlocks++;
		}

		const bp = blockPartiesBySeg.get(segId);
		if (bp) {
			const yearsArr = [...bp.years].sort((a, b) => b - a);
			const latestYear = yearsArr[0];
			const topAssoc = [...bp.assocCounts.entries()].sort(
				(a, b) => b[1] - a[1] || b[0].length - a[0].length
			)[0]?.[0];
			// Keep ONLY blocks with a named association OR recurring (2+ years) block parties
			if (topAssoc || bp.years.size >= 2) {
				rec.blockParty = {
					years: bp.years.size,
					latestYear,
					...(topAssoc ? { association: topAssoc } : {})
				};
				blockPartyBlocks++;
				if (topAssoc) namedAssociations++;
			}
		}

		const fm = farmersMarketsBySeg.get(segId);
		if (fm) {
			rec.farmersMarket = fm;
			farmersMarketBlocks++;
		}

		const sf = streetFairsBySeg.get(segId);
		if (sf && sf.years.size >= 2) {
			const yearsArr = [...sf.years].sort((a, b) => b - a);
			const topName =
				[...sf.nameCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ||
				'Annual Street Fair';
			rec.streetFair = {
				name: topName,
				years: sf.years.size,
				latestYear: yearsArr[0]
			};
			streetFairBlocks++;
		}

		if (Object.keys(rec).length > 0) {
			bySegment[segId] = rec;
		}
	}

	const output = {
		generatedAt: new Date().toISOString().slice(0, 10),
		counts: {
			totalBlocks: Object.keys(bySegment).length,
			openStreetBlocks,
			blockPartyBlocks,
			namedAssociations,
			farmersMarketBlocks,
			streetFairBlocks
		},
		bySegment
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(output));
	const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
	console.log(`Wrote ${OUT_PATH} (${kb} KB):`, output.counts);

	// Print a few sample entries for verification
	const samples = Object.entries(bySegment)
		.filter(([, v]) => v.blockParty?.association || v.openStreet)
		.slice(0, 10);
	console.log('Sample entries:');
	for (const [id, v] of samples) {
		const s = segById.get(id);
		console.log(`  ${id} (${s.street}, ${s.between}, ${s.boro}):`, JSON.stringify(v));
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
