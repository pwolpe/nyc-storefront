#!/usr/bin/env node
/**
 * Builds static/data/nyc-safety-index.json — NYC Street Safety & Crash Hotspots Index.
 *
 * Queries 100% public NYC Open Data NYPD Motor Vehicle Collisions (`h9gi-nx95`) for all
 * pedestrian & cyclist injury and fatal crashes across the last 24 months, snaps each crash
 * to our 349 commercial clusters and exact street block segments, groups intersection
 * hotspots, and combines with Vision Zero 2029 Priority Corridors and oldest sidewalk sheds.
 *
 * Usage:
 *   node scripts/build-safety-index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const OUT_PATH = path.join(DATA_DIR, 'nyc-safety-index.json');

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
const NYC_BOUNDS = { minLat: 40.49, maxLat: 40.92, minLng: -74.26, maxLng: -73.7 };

function socrataHeaders() {
	const h = { Accept: 'application/json' };
	if (SOCRATA_TOKEN) h['X-App-Token'] = SOCRATA_TOKEN;
	return h;
}

function titleStreet(raw) {
	const s = String(raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	return s
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`)
		.replace(/\bAve\b/g, 'Ave')
		.replace(/\bSt\b/g, 'St')
		.replace(/\bBlvd\b/g, 'Blvd')
		.replace(/\bPkwy\b/g, 'Pkwy')
		.replace(/\bExpy\b/g, 'Expy')
		.replace(/\bFdr\b/g, 'FDR');
}

function distToLineMeters(lng, lat, line) {
	const cosLat = Math.cos((lat * Math.PI) / 180);
	let bestSq = Infinity;
	for (let i = 0; i < line.length - 1; i++) {
		const [x1, y1] = line[i];
		const [x2, y2] = line[i + 1];
		const px = (lng - x1) * 111320 * cosLat;
		const py = (lat - y1) * 111320;
		const dx = (x2 - x1) * 111320 * cosLat;
		const dy = (y2 - y1) * 111320;
		const lenSq = dx * dx + dy * dy;
		let t = 0;
		if (lenSq > 0) t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
		const ex = px - t * dx;
		const ey = py - t * dy;
		const dSq = ex * ex + ey * ey;
		if (dSq < bestSq) bestSq = dSq;
	}
	return Math.sqrt(bestSq);
}

// Fast spatial grid (0.004 deg ~ 440m cells) for snapping 30k+ crashes to 14k segments in <1s
function buildSegmentSpatialGrid() {
	const clustersMeta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-clusters.json'), 'utf8'));
	const clusterById = new Map();
	for (const f of clustersMeta.clusters?.features || []) {
		clusterById.set(f.properties.id, f.properties);
	}

	const grid = new Map(); // `${gx},${gy}` -> seg[]
	const segMeta = new Map(); // sid -> { cid, sid, streetName, between, center, borough, clusterName }
	const CELL = 0.004;

	const shardFiles = fs
		.readdirSync(path.join(DATA_DIR, 'clusters'))
		.filter((f) => f.endsWith('.json'));

	for (const f of shardFiles) {
		const shard = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'clusters', f), 'utf8'));
		const cid = shard.cluster?.id;
		if (!cid || !Array.isArray(shard.segments)) continue;
		const cProps = clusterById.get(cid);
		const borough = cProps?.borough || 'Manhattan';
		const clusterName = cProps?.name || cid;

		for (const seg of shard.segments) {
			if (!seg.id || !Array.isArray(seg.line) || seg.line.length < 2) continue;
			let minLng = Infinity,
				maxLng = -Infinity,
				minLat = Infinity,
				maxLat = -Infinity;
			for (const [x, y] of seg.line) {
				if (x < minLng) minLng = x;
				if (x > maxLng) maxLng = x;
				if (y < minLat) minLat = y;
				if (y > maxLat) maxLat = y;
			}
			const rec = {
				cid,
				sid: seg.id,
				streetName: seg.streetName || '',
				between: seg.between || '',
				borough,
				clusterName,
				line: seg.line,
				center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2]
			};
			segMeta.set(seg.id, rec);

			const gx0 = Math.floor((minLng - 0.001) / CELL);
			const gx1 = Math.floor((maxLng + 0.001) / CELL);
			const gy0 = Math.floor((minLat - 0.001) / CELL);
			const gy1 = Math.floor((maxLat + 0.001) / CELL);
			for (let gx = gx0; gx <= gx1; gx++) {
				for (let gy = gy0; gy <= gy1; gy++) {
					const k = `${gx},${gy}`;
					if (!grid.has(k)) grid.set(k, []);
					grid.get(k).push(rec);
				}
			}
		}
	}

	function findNearestSegment(lng, lat, maxDistM = 65) {
		const gx = Math.floor(lng / CELL);
		const gy = Math.floor(lat / CELL);
		const cands = grid.get(`${gx},${gy}`);
		if (!cands || cands.length === 0) return null;
		let best = null;
		let bestDist = maxDistM;
		for (const s of cands) {
			const d = distToLineMeters(lng, lat, s.line);
			if (d < bestDist) {
				bestDist = d;
				best = s;
			}
		}
		return best;
	}

	return { clusterById, segMeta, findNearestSegment };
}

async function fetchNypdPedCycCrashes(sinceDate) {
	const all = [];
	const pageSize = 10000;
	for (let offset = 0; offset < 60000; offset += pageSize) {
		const url =
			'https://data.cityofnewyork.us/resource/h9gi-nx95.json?' +
			new URLSearchParams({
				$select:
					'crash_date,latitude,longitude,on_street_name,cross_street_name,borough,number_of_pedestrians_injured,number_of_pedestrians_killed,number_of_cyclist_injured,number_of_cyclist_killed',
				$where: `crash_date >= '${sinceDate}T00:00:00.000' AND latitude IS NOT NULL AND longitude IS NOT NULL AND (number_of_pedestrians_injured > 0 OR number_of_pedestrians_killed > 0 OR number_of_cyclist_injured > 0 OR number_of_cyclist_killed > 0)`,
				$order: 'crash_date DESC',
				$limit: String(pageSize),
				$offset: String(offset)
			}).toString();

		let rows = null;
		let lastErr = null;
		for (let attempt = 1; attempt <= 5; attempt++) {
			try {
				const res = await fetch(url, { headers: socrataHeaders(), signal: AbortSignal.timeout(45000) });
				if (res.ok) {
					const data = await res.json();
					if (!Array.isArray(data)) throw new Error('NYPD collisions returned non-array JSON');
					rows = data;
					break;
				}
				lastErr = new Error(`HTTP ${res.status}`);
				if (res.status !== 429 && res.status < 500) throw lastErr;
				console.warn(
					`  [warn] NYPD collisions offset=${offset} attempt ${attempt}/5 returned HTTP ${res.status}`
				);
			} catch (err) {
				lastErr = err;
				if (/HTTP 4(?!29)\d\d/.test(String(err?.message || ''))) throw err;
				console.warn(
					`  [warn] NYPD collisions offset=${offset} attempt ${attempt}/5 failed: ${err?.message || err}`
				);
			}
			if (attempt < 5) {
				await new Promise((r) => setTimeout(r, 1500 * attempt));
			}
		}
		if (!rows) {
			throw new Error(
				`NYPD collisions fetch failed at offset=${offset} after 5 attempts: ${lastErr?.message || lastErr}`
			);
		}
		if (rows.length === 0) break;
		all.push(...rows);
		if (rows.length < pageSize) break;
	}
	if (all.length < 1000) {
		throw new Error(`Refusing to overwrite safety index: only ${all.length} NYPD crash rows fetched`);
	}
	return all;
}

async function main() {
	console.log('Indexing NYC commercial street segments for spatial crash snapping...');
	const { clusterById, findNearestSegment } = buildSegmentSpatialGrid();

	const corridorCtx = fs.existsSync(path.join(DATA_DIR, 'nyc-corridor-context.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-corridor-context.json'), 'utf8'))
		: { byCluster: {} };

	const oldestShedsFile = fs.existsSync(path.join(DATA_DIR, 'nyc-oldest-sheds.json'))
		? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'nyc-oldest-sheds.json'), 'utf8'))
		: { sheds: [] };

	// Last 24 months of NYPD pedestrian & cyclist injury/fatal crashes
	const now = new Date();
	const sinceObj = new Date(now.getTime() - 730 * 86400 * 1000);
	const sinceDate = sinceObj.toISOString().slice(0, 10);
	console.log(`Fetching NYPD Motor Vehicle Collisions (pedestrian & cyclist injuries/fatalities since ${sinceDate})...`);
	const rows = await fetchNypdPedCycCrashes(sinceDate);
	console.log(`  fetched ${rows.length.toLocaleString()} pedestrian/cyclist injury & fatal crash records.`);

	let latestCrashDate = '';
	let cityPedInj = 0;
	let cityCycInj = 0;
	let cityKilled = 0;
	let matchedCrashes = 0;

	const clusterAgg = new Map();
	const segmentAgg = new Map(); // sid -> [pedInj, cycInj, killed, crashes]
	const cornerAgg = new Map(); // grid corner key -> hotspot stats

	const ensureCluster = (cid, borough, clusterName) => {
		if (!clusterAgg.has(cid)) {
			const vz = corridorCtx.byCluster?.[cid]?.visionZero ?? null;
			clusterAgg.set(cid, {
				cid,
				clusterName,
				borough,
				pedInjured: 0,
				cycInjured: 0,
				killed: 0,
				crashes: 0,
				vzCorridorPct: vz?.storefrontPct ?? 0,
				vzPriorityIntersections: vz?.priorityIntersections ?? 0,
				vzCorridors: (vz?.corridors || []).slice(0, 3),
				topCorner: null,
				topCornerCrashes: 0
			});
		}
		return clusterAgg.get(cid);
	};

	for (const r of rows) {
		const lat = parseFloat(r.latitude);
		const lng = parseFloat(r.longitude);
		if (
			!Number.isFinite(lat) ||
			!Number.isFinite(lng) ||
			lat < NYC_BOUNDS.minLat ||
			lat > NYC_BOUNDS.maxLat ||
			lng < NYC_BOUNDS.minLng ||
			lng > NYC_BOUNDS.maxLng
		) {
			continue;
		}
		const pedInj = parseInt(r.number_of_pedestrians_injured || '0', 10) || 0;
		const pedKill = parseInt(r.number_of_pedestrians_killed || '0', 10) || 0;
		const cycInj = parseInt(r.number_of_cyclist_injured || '0', 10) || 0;
		const cycKill = parseInt(r.number_of_cyclist_killed || '0', 10) || 0;
		const killed = pedKill + cycKill;
		if (pedInj + cycInj + killed === 0) continue;

		const dt = String(r.crash_date || '').slice(0, 10);
		if (dt && dt > latestCrashDate) latestCrashDate = dt;

		cityPedInj += pedInj;
		cityCycInj += cycInj;
		cityKilled += killed;

		const seg = findNearestSegment(lng, lat, 65);
		if (!seg) continue;
		matchedCrashes++;

		const c = ensureCluster(seg.cid, seg.borough, seg.clusterName);
		c.pedInjured += pedInj;
		c.cycInjured += cycInj;
		c.killed += killed;
		c.crashes++;

		const prevSeg = segmentAgg.get(seg.sid) || [0, 0, 0, 0];
		prevSeg[0] += pedInj;
		prevSeg[1] += cycInj;
		prevSeg[2] += killed;
		prevSeg[3] += 1;
		segmentAgg.set(seg.sid, prevSeg);

		// Snap to ~38m intersection grid to aggregate hotspot corners
		const cKey = `${seg.cid}:${Math.round(lat * 2600)},${Math.round(lng * 2000)}`;
		const onSt = titleStreet(r.on_street_name);
		const crossSt = titleStreet(r.cross_street_name);
		const cornerLabel =
			onSt && crossSt && onSt.toLowerCase() !== crossSt.toLowerCase()
				? `${onSt} & ${crossSt}`
				: onSt || seg.streetName;

		let corner = cornerAgg.get(cKey);
		if (!corner) {
			corner = {
				cid: seg.cid,
				sid: seg.sid,
				borough: seg.borough,
				clusterName: seg.clusterName,
				label: cornerLabel,
				lat: Math.round(lat * 1e5) / 1e5,
				lng: Math.round(lng * 1e5) / 1e5,
				pedInjured: 0,
				cycInjured: 0,
				killed: 0,
				crashes: 0,
				latestDate: dt
			};
			cornerAgg.set(cKey, corner);
		}
		if (cornerLabel.includes('&') && !corner.label.includes('&')) {
			corner.label = cornerLabel;
		}
		corner.pedInjured += pedInj;
		corner.cycInjured += cycInj;
		corner.killed += killed;
		corner.crashes++;
		if (dt && dt > corner.latestDate) corner.latestDate = dt;
	}

	// Ensure all 349 clusters appear in byCluster (even quiet ones) + attach topCorner
	const cornerByCluster = new Map();
	for (const co of cornerAgg.values()) {
		const prev = cornerByCluster.get(co.cid);
		const score = co.killed * 10 + co.pedInjured + co.cycInjured;
		const prevScore = prev ? prev.killed * 10 + prev.pedInjured + prev.cycInjured : -1;
		if (score > prevScore) cornerByCluster.set(co.cid, co);
	}

	const byCluster = {};
	for (const [cid, cProps] of clusterById.entries()) {
		const agg = ensureCluster(cid, cProps.borough || 'Manhattan', cProps.name || cid);
		const top = cornerByCluster.get(cid);
		if (top && top.crashes >= 2) {
			agg.topCorner = top.label;
			agg.topCornerCrashes = top.crashes;
		}
		byCluster[cid] = agg;
	}

	// Select top 450 highest-severity intersection hotspots across commercial NYC (all fatal corners + >=4 injuries)
	const hotspots = [...cornerAgg.values()]
		.filter((co) => co.killed > 0 || co.pedInjured + co.cycInjured >= 4)
		.sort(
			(a, b) =>
				b.killed - a.killed ||
				b.pedInjured + b.cycInjured - (a.pedInjured + a.cycInjured) ||
				b.crashes - a.crashes
		)
		.slice(0, 450);

	// Compact bySegment object (only segments with >= 1 crash)
	const bySegment = {};
	for (const [sid, tuple] of segmentAgg.entries()) {
		bySegment[sid] = tuple;
	}

	const topClusters = Object.values(byCluster)
		.sort(
			(a, b) =>
				b.pedInjured + b.cycInjured + b.killed * 5 - (a.pedInjured + a.cycInjured + a.killed * 5)
		)
		.slice(0, 20)
		.map((c) => ({
			cid: c.cid,
			clusterName: c.clusterName,
			borough: c.borough,
			pedInjured: c.pedInjured,
			cycInjured: c.cycInjured,
			killed: c.killed,
			crashes: c.crashes,
			vzCorridorPct: c.vzCorridorPct,
			topCorner: c.topCorner
		}));

	const payload = {
		generatedAt: new Date().toISOString(),
		sinceDate,
		latestCrashDate: latestCrashDate || now.toISOString().slice(0, 10),
		totals: {
			cityPedInjured: cityPedInj,
			cityCycInjured: cityCycInj,
			cityKilled,
			cityCrashes: rows.length,
			corridorCrashes: matchedCrashes,
			corridorPedInjured: Object.values(byCluster).reduce((s, c) => s + c.pedInjured, 0),
			corridorCycInjured: Object.values(byCluster).reduce((s, c) => s + c.cycInjured, 0),
			corridorKilled: Object.values(byCluster).reduce((s, c) => s + c.killed, 0),
			hotspotCount: hotspots.length,
			oldestShedCount: (oldestShedsFile.sheds || []).length
		},
		topClusters,
		byCluster,
		bySegment,
		hotspots
	};

	const tmpPath = `${OUT_PATH}.tmp`;
	fs.writeFileSync(tmpPath, JSON.stringify(payload));
	fs.renameSync(tmpPath, OUT_PATH);
	const sizeKb = Math.round(fs.statSync(OUT_PATH).size / 1024);
	console.log(
		`Wrote ${OUT_PATH}: ${matchedCrashes.toLocaleString()} corridor crashes (${payload.totals.corridorPedInjured.toLocaleString()} ped injured, ${payload.totals.corridorCycInjured.toLocaleString()} cyc injured, ${payload.totals.corridorKilled} killed; ${hotspots.length} hotspot corners, ${Object.keys(bySegment).length.toLocaleString()} blocks, ${sizeKb} KB).`
	);
	console.log(
		'  top dangerous corridors:',
		topClusters
			.slice(0, 6)
			.map((c) => `${c.clusterName} (${c.pedInjured} ped, ${c.cycInjured} cyc, ${c.killed} killed)`)
			.join(' | ')
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
