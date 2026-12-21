#!/usr/bin/env node
/**
 * Builds static/data/nyc-corridor-context.json (~55 KB) and static/data/nyc-vz-corridors.json (~120 KB):
 *   1. NYC Business Improvement Districts (7jdm-inj8) overlapped against all 349 clusters
 *      -> per-cluster BID badge + citywide BID vs. Non-BID vacancy comparison.
 *   2. MTA Subway Station Monthly Ridership (data.ny.gov ak4z-sape)
 *      -> nearest subway complex, trailing-12m annual riders, 2019 pre-COVID recovery %,
 *         and YoY ridership momentum per cluster + citywide transit-recovery vs. vacancy tiers.
 *   3. NYC DOT Vision Zero Priority Corridors (36nr-7fbp, updated Dec 17, 2026) joined with
 *      official corridor names/limits (scripts/data/vz-2026-corridors-official.json),
 *      VZV Priority Intersections (tmt9-43em, 448 intersections), and
 *      VZV Street Improvement Projects – Corridors (if4c-w48d)
 *      -> per-cluster Vision Zero safety exposure + citywide/borough stats + lightweight map overlay GeoJSON.
 */
import fs from 'node:fs';

function loadSocrataToken() {
	if (process.env.SOCRATA_APP_TOKEN) return process.env.SOCRATA_APP_TOKEN.trim();
	try {
		const raw = fs.readFileSync('.env', 'utf8');
		const m = raw.match(/^SOCRATA_APP_TOKEN=(.+)$/m);
		if (m) return m[1].trim().replace(/^['"]|['"]$/g, '');
	} catch {
		// ignore
	}
	return '';
}

const SOCRATA_TOKEN = loadSocrataToken();

async function fetchJsonWithRetry(url, attempts = 8) {
	const headers = { Accept: 'application/json' };
	if (SOCRATA_TOKEN && url.includes('data.cityofnewyork.us')) {
		headers['X-App-Token'] = SOCRATA_TOKEN;
	}
	for (let i = 0; i < attempts; i++) {
		try {
			const res = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
			if (res.ok) return await res.json();
			if (res.status !== 429 && res.status < 500) {
				throw new Error(`HTTP ${res.status} on ${url.slice(0, 110)}`);
			}
		} catch (e) {
			if (i === attempts - 1) throw e;
		}
		await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
	}
	throw new Error(`Exhausted retries on ${url.slice(0, 110)}`);
}

function pointInRing(lng, lat, ring) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0];
		const yi = ring[i][1];
		const xj = ring[j][0];
		const yj = ring[j][1];
		const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function pointInPolygon(lng, lat, rings) {
	if (!rings || !rings.length || !pointInRing(lng, lat, rings[0])) return false;
	for (let i = 1; i < rings.length; i++) {
		if (pointInRing(lng, lat, rings[i])) return false;
	}
	return true;
}

function pointInGeom(lng, lat, geom) {
	if (!geom) return false;
	if (geom.type === 'Polygon') return pointInPolygon(lng, lat, geom.coordinates);
	if (geom.type === 'MultiPolygon') {
		for (const poly of geom.coordinates) {
			if (pointInPolygon(lng, lat, poly)) return true;
		}
	}
	return false;
}

function geomBbox(geom) {
	let minLng = Infinity;
	let minLat = Infinity;
	let maxLng = -Infinity;
	let maxLat = -Infinity;
	const walk = (arr) => {
		if (typeof arr[0] === 'number') {
			if (arr[0] < minLng) minLng = arr[0];
			if (arr[0] > maxLng) maxLng = arr[0];
			if (arr[1] < minLat) minLat = arr[1];
			if (arr[1] > maxLat) maxLat = arr[1];
			return;
		}
		for (const child of arr) walk(child);
	};
	if (geom?.coordinates) walk(geom.coordinates);
	return [minLng, minLat, maxLng, maxLat];
}

function haversineMeters(lat1, lng1, lat2, lng2) {
	const R = 6371000;
	const dLat = ((lat2 - lat1) * Math.PI) / 180;
	const dLng = ((lng2 - lng1) * Math.PI) / 180;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
	return 2 * R * Math.asin(Math.sqrt(a));
}

function shiftMonth(isoMonth, deltaMonths) {
	const [y, m] = isoMonth.slice(0, 7).split('-').map(Number);
	const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01T00:00:00.000`;
}

// 1. Load all 349 clusters and their storefront coordinates + street segments
const clustersFile = JSON.parse(fs.readFileSync('static/data/nyc-clusters.json', 'utf8'));
const clusters = clustersFile.clusters.features.map((f) => f.properties);

const clusterPoints = new Map();
const clusterSegDetails = new Map();
const allSegmentsForMatch = [];
for (const c of clusters) {
	const shard = JSON.parse(fs.readFileSync(`static/data/clusters/${c.id}.json`, 'utf8'));
	const pts = [];
	const segList = [];
	for (const det of Object.values(shard.segmentDetails || {})) {
		if (det.center) {
			allSegmentsForMatch.push([det.center[0], det.center[1], c.borough, det.streetName || '']);
		}
		if (det.id && Array.isArray(det.line) && det.line.length >= 2) {
			segList.push({
				id: det.id,
				streetName: det.streetName || '',
				line: det.line
			});
		}
		for (const sf of det.storefronts || []) {
			if (Number.isFinite(sf.lng) && Number.isFinite(sf.lat)) {
				pts.push([sf.lng, sf.lat, Boolean(sf.vacant), det.streetName || '']);
			}
		}
	}
	clusterPoints.set(c.id, pts);
	clusterSegDetails.set(c.id, segList);
}
console.log(`Loaded ${clusters.length} clusters.`);

// 2. Fetch NYC Business Improvement Districts (7jdm-inj8)
console.log('Fetching NYC Business Improvement Districts (7jdm-inj8)...');
const rawBids = await fetchJsonWithRetry(
	'https://data.cityofnewyork.us/resource/7jdm-inj8.json?$limit=200'
);
const bids = rawBids
	.filter((r) => r.the_geom && r.f_all_bi_2)
	.map((r) => {
		let url = String(r.f_all_bi_4 || '').trim();
		if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
		return {
			name: String(r.f_all_bi_2).trim(),
			borough: String(r.f_all_bi_1 || '').trim(),
			url: /^https?:\/\/.+\..+/i.test(url) ? url : null,
			yearFounded: parseInt(String(r.year_found || ''), 10) || null,
			geom: r.the_geom,
			bbox: geomBbox(r.the_geom)
		};
	});
console.log(`Loaded ${bids.length} NYC BIDs with boundaries.`);

// Map every cluster to overlapping BID(s) and compute exact storefront-level BID stats
const clusterBid = new Map();
const bidAgg = new Map(); // bidName -> { name, borough, url, yearFounded, total, vacant, clusters: Set }
let insideBidTotal = 0;
let insideBidVacant = 0;
let outsideBidTotal = 0;
let outsideBidVacant = 0;

for (const c of clusters) {
	const pts = clusterPoints.get(c.id) || [];
	const [cMinLng, cMinLat, cMaxLng, cMaxLat] = c.bbox;
	const candBids = bids.filter(
		(b) =>
			b.bbox[2] >= cMinLng - 0.002 &&
			b.bbox[0] <= cMaxLng + 0.002 &&
			b.bbox[3] >= cMinLat - 0.002 &&
			b.bbox[1] <= cMaxLat + 0.002
	);

	const hitsByBid = new Map();
	for (const [lng, lat, isVacant] of pts) {
		let matchedBid = null;
		for (const b of candBids) {
			if (lng < b.bbox[0] || lng > b.bbox[2] || lat < b.bbox[1] || lat > b.bbox[3]) continue;
			if (pointInGeom(lng, lat, b.geom)) {
				matchedBid = b;
				break;
			}
		}
		if (matchedBid) {
			insideBidTotal++;
			if (isVacant) insideBidVacant++;
			hitsByBid.set(matchedBid.name, (hitsByBid.get(matchedBid.name) || 0) + 1);
			let agg = bidAgg.get(matchedBid.name);
			if (!agg) {
				agg = {
					name: matchedBid.name,
					borough: matchedBid.borough || c.borough,
					url: matchedBid.url,
					yearFounded: matchedBid.yearFounded,
					total: 0,
					vacant: 0,
					clusterIds: new Set()
				};
				bidAgg.set(matchedBid.name, agg);
			}
			agg.total++;
			if (isVacant) agg.vacant++;
			agg.clusterIds.add(c.id);
		} else {
			outsideBidTotal++;
			if (isVacant) outsideBidVacant++;
		}
	}

	if (hitsByBid.size > 0 && pts.length > 0) {
		const [topName, topHits] = [...hitsByBid.entries()].sort((a, b) => b[1] - a[1])[0];
		const coveragePct = Math.round((topHits / pts.length) * 100);
		if (coveragePct >= 15 || topHits >= 8) {
			const bObj = bids.find((b) => b.name === topName);
			clusterBid.set(c.id, {
				name: topName,
				url: bObj?.url || null,
				yearFounded: bObj?.yearFounded || null,
				coveragePct
			});
		}
	}
}

const topBids = [...bidAgg.values()]
	.filter((b) => b.total >= 40)
	.map((b) => ({
		name: b.name,
		borough: b.borough,
		url: b.url,
		yearFounded: b.yearFounded,
		total: b.total,
		vacant: b.vacant,
		rate: Math.round((b.vacant / b.total) * 10000) / 10000,
		clusterId: [...b.clusterIds][0]
	}))
	.sort((a, b) => b.total - a.total)
	.slice(0, 18);

console.log(
	`BID coverage: ${clusterBid.size} clusters inside a BID; BID rate ${((insideBidVacant / Math.max(1, insideBidTotal)) * 100).toFixed(1)}% (${insideBidTotal} storefronts) vs non-BID ${((outsideBidVacant / Math.max(1, outsideBidTotal)) * 100).toFixed(1)}% (${outsideBidTotal} storefronts).`
);

// 3. Fetch MTA Subway Station Monthly Ridership (data.ny.gov ak4z-sape)
console.log('Fetching MTA Subway Station Monthly Ridership (ak4z-sape)...');
const latestRow = await fetchJsonWithRetry(
	'https://data.ny.gov/resource/ak4z-sape.json?$select=max(month)%20as%20m&$limit=1'
);
const latestMonth = String(latestRow?.[0]?.m || '2026-10-01T00:00:00.000');
const curStart = shiftMonth(latestMonth, -11); // trailing 12 months inclusive
const priorStart = shiftMonth(latestMonth, -23);
const priorEnd = shiftMonth(latestMonth, -12);

async function fetchSubwayPeriod(whereClause) {
	const params = new URLSearchParams({
		$select:
			'station_complex_id,station_complex,borough,avg(latitude) as lat,avg(longitude) as lng,sum(ridership) as riders,count(*) as months',
		$where: whereClause,
		$group: 'station_complex_id,station_complex,borough',
		$limit: '1000'
	});
	return await fetchJsonWithRetry(`https://data.ny.gov/resource/ak4z-sape.json?${params.toString()}`);
}

const [curStations, priorStations, base2019Stations] = await Promise.all([
	fetchSubwayPeriod(`month >= '${curStart}' AND month <= '${latestMonth}'`),
	fetchSubwayPeriod(`month >= '${priorStart}' AND month <= '${priorEnd}'`),
	fetchSubwayPeriod(`month >= '2019-01-01T00:00:00.000' AND month <= '2019-12-31T23:59:59.000'`)
]);

const priorById = new Map(priorStations.map((r) => [String(r.station_complex_id), Math.round(Number(r.riders) || 0)]));
const base2019ById = new Map(
	base2019Stations.map((r) => [String(r.station_complex_id), Math.round(Number(r.riders) || 0)])
);

const stations = curStations
	.map((r) => {
		const id = String(r.station_complex_id || '');
		const lat = Number(r.lat);
		const lng = Number(r.lng);
		const annualRiders = Math.round(Number(r.riders) || 0);
		if (!Number.isFinite(lat) || !Number.isFinite(lng) || annualRiders <= 0) return null;
		const riders2019 = base2019ById.get(id) || null;
		const ridersPrior = priorById.get(id) || null;
		const recoveryPct =
			riders2019 && riders2019 > 50000 ? Math.round((annualRiders / riders2019) * 1000) / 10 : null;
		const yoyPct =
			ridersPrior && ridersPrior > 50000
				? Math.round(((annualRiders - ridersPrior) / ridersPrior) * 1000) / 10
				: null;
		return {
			id,
			name: String(r.station_complex || '').trim(),
			borough: String(r.borough || '').trim(),
			lat,
			lng,
			annualRiders,
			riders2019,
			recoveryPct,
			yoyPct
		};
	})
	.filter(Boolean);

console.log(
	`Loaded ${stations.length} MTA subway station complexes (trailing 12m ending ${latestMonth.slice(0, 7)}).`
);

// Match each cluster to its nearest subway station (within 750m of cluster center or storefronts)
const byCluster = {};
const transitTiers = {
	strong: { label: 'Strong transit recovery (≥85% of 2019)', clusters: 0, total: 0, vacant: 0 },
	moderate: { label: 'Moderate recovery (70–85% of 2019)', clusters: 0, total: 0, vacant: 0 },
	lagging: { label: 'Lagging commuter traffic (<70% of 2019)', clusters: 0, total: 0, vacant: 0 },
	far: { label: 'No subway within 0.5 mi', clusters: 0, total: 0, vacant: 0 }
};

for (const c of clusters) {
	const [cLng, cLat] = c.center;
	let bestStation = null;
	let bestDist = Infinity;
	let nearbyCount = 0;

	for (const st of stations) {
		const d = haversineMeters(cLat, cLng, st.lat, st.lng);
		if (d <= 650) nearbyCount++;
		if (d < bestDist) {
			bestDist = d;
			bestStation = st;
		}
	}

	const bid = clusterBid.get(c.id) || null;
	const subway =
		bestStation && bestDist <= 800
			? {
					station: bestStation.name,
					distanceM: Math.round(bestDist),
					nearbyStations: Math.max(1, nearbyCount),
					annualRiders: bestStation.annualRiders,
					riders2019: bestStation.riders2019,
					recoveryPct: bestStation.recoveryPct,
					yoyPct: bestStation.yoyPct
				}
			: null;

	byCluster[c.id] = {
		...(bid ? { bid } : {}),
		...(subway ? { subway } : {})
	};

	const bucket =
		!subway || subway.recoveryPct === null
			? transitTiers.far
			: subway.recoveryPct >= 85
				? transitTiers.strong
				: subway.recoveryPct >= 70
					? transitTiers.moderate
					: transitTiers.lagging;
	bucket.clusters++;
	bucket.total += c.total_storefronts;
	bucket.vacant += c.vacant_storefronts;
}

const transitRecoveryTiers = Object.entries(transitTiers).map(([key, t]) => ({
	key,
	label: t.label,
	clusters: t.clusters,
	total: t.total,
	vacant: t.vacant,
	rate: t.total > 0 ? Math.round((t.vacant / t.total) * 10000) / 10000 : 0
}));

for (const t of transitRecoveryTiers) {
	console.log(`  ${t.label}: ${t.clusters} clusters, ${(t.rate * 100).toFixed(1)}% vacant (${t.total} storefronts)`);
}

// 4. NYC DOT Vision Zero Priority Corridors (36nr-7fbp), Priority Intersections (tmt9-43em),
//    and Street Improvement Projects – Corridors (if4c-w48d)
console.log('Fetching NYC DOT Vision Zero Priority Corridors (36nr-7fbp), Intersections (tmt9-43em) & SIPs (if4c-w48d)...');
const officialVz = JSON.parse(
	fs.readFileSync('scripts/data/vz-2026-corridors-official.json', 'utf8')
);
const [vzCorridorsGeo, vzIntersectionsRaw, vzSipsRaw] = await Promise.all([
	fetchJsonWithRetry('https://data.cityofnewyork.us/resource/36nr-7fbp.geojson?$limit=500'),
	fetchJsonWithRetry('https://data.cityofnewyork.us/resource/tmt9-43em.json?$limit=1000'),
	fetchJsonWithRetry('https://data.cityofnewyork.us/resource/if4c-w48d.json?$limit=5000')
]);

const M_PER_LAT = 111320.0;
const M_PER_LNG = 111320.0 * Math.cos((40.7128 * Math.PI) / 180);

function pointToSegMeters(px, py, x1, y1, x2, y2) {
	const dx = (x2 - x1) * M_PER_LNG;
	const dy = (y2 - y1) * M_PER_LAT;
	const px1 = (px - x1) * M_PER_LNG;
	const py1 = (py - y1) * M_PER_LAT;
	const l2 = dx * dx + dy * dy;
	if (l2 === 0) return Math.hypot(px1, py1);
	const t = Math.max(0, Math.min(1, (px1 * dx + py1 * dy) / l2));
	return Math.hypot(px1 - t * dx, py1 - t * dy);
}

function extractSegments(geom) {
	const lines = geom.type === 'MultiLineString' ? geom.coordinates : [geom.coordinates];
	const segs = [];
	let minLng = Infinity;
	let minLat = Infinity;
	let maxLng = -Infinity;
	let maxLat = -Infinity;
	for (const line of lines) {
		for (let i = 0; i < line.length - 1; i++) {
			const [x1, y1] = line[i];
			const [x2, y2] = line[i + 1];
			segs.push([x1, y1, x2, y2]);
			if (x1 < minLng) minLng = x1;
			if (x1 > maxLng) maxLng = x1;
			if (y1 < minLat) minLat = y1;
			if (y1 > maxLat) maxLat = y1;
			if (x2 < minLng) minLng = x2;
			if (x2 > maxLng) maxLng = x2;
			if (y2 < minLat) minLat = y2;
			if (y2 > maxLat) maxLat = y2;
		}
	}
	return { lines, segs, bbox: [minLng, minLat, maxLng, maxLat] };
}

function simplifyLineMeters(coords, tolMeters = 10) {
	if (coords.length <= 2) {
		return coords.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);
	}
	const keep = new Uint8Array(coords.length);
	keep[0] = 1;
	keep[coords.length - 1] = 1;
	const stack = [[0, coords.length - 1]];
	while (stack.length > 0) {
		const [start, end] = stack.pop();
		let maxDist = 0;
		let idx = -1;
		const [x1, y1] = coords[start];
		const [x2, y2] = coords[end];
		for (let i = start + 1; i < end; i++) {
			const d = pointToSegMeters(coords[i][0], coords[i][1], x1, y1, x2, y2);
			if (d > maxDist) {
				maxDist = d;
				idx = i;
			}
		}
		if (maxDist > tolMeters && idx !== -1) {
			keep[idx] = 1;
			stack.push([start, idx], [idx, end]);
		}
	}
	const out = [];
	for (let i = 0; i < coords.length; i++) {
		if (keep[i]) {
			out.push([Math.round(coords[i][0] * 1e5) / 1e5, Math.round(coords[i][1] * 1e5) / 1e5]);
		}
	}
	return out;
}

const ORDINAL_WORDS = {
	first: '1',
	second: '2',
	third: '3',
	fourth: '4',
	fifth: '5',
	sixth: '6',
	seventh: '7',
	eighth: '8',
	ninth: '9',
	tenth: '10',
	eleventh: '11',
	twelfth: '12'
};
const STREET_SUFFIXES = {
	street: 'st',
	avenue: 'ave',
	boulevard: 'blvd',
	road: 'rd',
	parkway: 'pkwy',
	drive: 'dr',
	place: 'pl',
	expressway: 'expy',
	turnpike: 'tpke',
	highway: 'hwy',
	lane: 'ln',
	terrace: 'ter',
	plaza: 'plz'
};

function normStreet(s) {
	let x = String(s || '').toLowerCase().trim();
	for (const [w, n] of Object.entries(ORDINAL_WORDS)) {
		x = x.replace(new RegExp(`\\b${w}\\b`, 'g'), n);
	}
	x = x.replace(/\b(east|west|north|south|[ewns])\b/g, ' ');
	x = x.replace(
		/\b(street|avenue|boulevard|road|parkway|drive|place|expressway|turnpike|highway|lane|terrace|plaza)\b/g,
		(m) => STREET_SUFFIXES[m] || m
	);
	x = x.replace(/(\d+)(st|nd|rd|th)\b/g, '$1');
	return x.replace(/[^a-z0-9]+/g, ' ').trim();
}

const clusterCentersForBoro = clusters.map((c) => [c.center[0], c.center[1], c.borough]);
function guessBorough(lng, lat) {
	let bestD = Infinity;
	let bestB = '';
	for (const [cx, cy, b] of clusterCentersForBoro) {
		const d = (lng - cx) ** 2 + (lat - cy) ** 2;
		if (d < bestD) {
			bestD = d;
			bestB = b;
		}
	}
	return bestB;
}

async function reverseGeocodeStreets(lng, lat) {
	try {
		const url = `https://geosearch.planninglabs.nyc/v2/reverse?point.lon=${lng}&point.lat=${lat}&size=5`;
		const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
		if (!r.ok) return { boro: null, streets: [] };
		const d = await r.json();
		const feats = d.features || [];
		if (!feats.length) return { boro: null, streets: [] };
		return {
			boro: feats[0].properties?.borough || null,
			streets: feats.map((f) => f.properties?.street || f.properties?.name || '').filter(Boolean)
		};
	} catch {
		return { boro: null, streets: [] };
	}
}

const vzFeatures = (vzCorridorsGeo.features || []).map((feat, idx) => {
	const { lines, segs, bbox } = extractSegments(feat.geometry);
	const pts = lines.flat();
	const mid = pts[Math.floor(pts.length / 2)] || [0, 0];
	const boro = guessBorough(mid[0], mid[1]);
	const miles = Number(feat.properties?.shape_leng || 0) / 5280;
	const step = Math.max(1, Math.floor(pts.length / 30));
	const counts = new Map();
	for (let i = 0; i < pts.length; i += step) {
		const [px, py] = pts[i];
		for (const [sx, sy, , sname] of allSegmentsForMatch) {
			if (Math.abs(px - sx) < 0.00045 && Math.abs(py - sy) < 0.00045) {
				const k = normStreet(sname);
				if (k) counts.set(k, (counts.get(k) || 0) + 1);
			}
		}
	}
	const topStreets = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
	return { idx, feat, lines, segs, bbox, pts, boro, miles, topStreets };
});

// Match 195 shapes to the 195 official named press-release corridors
const officialList = officialVz.corridors;
const vzMatched = new Map();
const usedOfficial = new Set();

const pass1Pairs = [];
for (const g of vzFeatures) {
	for (let oi = 0; oi < officialList.length; oi++) {
		const o = officialList[oi];
		if (o.borough !== g.boro) continue;
		const mdiff = Math.abs(g.miles - o.miles);
		if (mdiff > 0.25) continue;
		const on = normStreet(o.name);
		let nh = 0;
		for (const [gn, cnt] of g.topStreets) {
			if (gn === on || (on.length >= 4 && (on.includes(gn) || gn.includes(on)))) {
				nh = Math.max(nh, cnt);
			}
		}
		if (nh > 0) pass1Pairs.push([nh * 100 - mdiff * 50, g.idx, oi]);
	}
}
pass1Pairs.sort((a, b) => b[0] - a[0]);
for (const [, gi, oi] of pass1Pairs) {
	if (vzMatched.has(gi) || usedOfficial.has(oi)) continue;
	vzMatched.set(gi, oi);
	usedOfficial.add(oi);
}

// Pass 2: 5-point frequency reverse geocode for any corridors outside commercial storefront clusters
const unmatchedVz = vzFeatures.filter((g) => !vzMatched.has(g.idx));
for (const g of unmatchedVz) {
	const n = g.pts.length;
	const sampleIdx = [0.15, 0.32, 0.5, 0.68, 0.85].map((f) => Math.min(n - 1, Math.floor(n * f)));
	const boroCounts = new Map();
	const revCounts = new Map();
	for (const si of sampleIdx) {
		const [px, py] = g.pts[si];
		const res = await reverseGeocodeStreets(px, py);
		if (res.boro) boroCounts.set(res.boro, (boroCounts.get(res.boro) || 0) + 1);
		for (const st of new Set(res.streets.map(normStreet).filter(Boolean))) {
			revCounts.set(st, (revCounts.get(st) || 0) + 1);
		}
	}
	if (boroCounts.size > 0) {
		g.boro = [...boroCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
	}
	g.revCounts = revCounts;
}

const pass2Pairs = [];
for (const g of unmatchedVz) {
	for (let oi = 0; oi < officialList.length; oi++) {
		if (usedOfficial.has(oi)) continue;
		const o = officialList[oi];
		if (o.borough !== g.boro) continue;
		const mdiff = Math.abs(g.miles - o.miles);
		if (mdiff > 0.25) continue;
		const on = normStreet(o.name);
		let hits = 0;
		for (const [gn, cnt] of g.revCounts || []) {
			if (gn === on || (on.length >= 4 && (on.includes(gn) || gn.includes(on)))) hits += cnt * 3;
		}
		for (const [gn, cnt] of g.topStreets) {
			if (gn === on || (on.length >= 4 && (on.includes(gn) || gn.includes(on)))) hits += cnt;
		}
		pass2Pairs.push([hits * 100 - mdiff * 60, g.idx, oi]);
	}
}
pass2Pairs.sort((a, b) => b[0] - a[0]);
for (const [, gi, oi] of pass2Pairs) {
	if (vzMatched.has(gi) || usedOfficial.has(oi)) continue;
	vzMatched.set(gi, oi);
	usedOfficial.add(oi);
}

console.log(`Matched ${vzMatched.size}/${vzFeatures.length} Vision Zero Priority Corridors to official names.`);

// Parse Priority Intersections (tmt9-43em)
const vzIntersections = vzIntersectionsRaw
	.map((r) => {
		const lng = Number(r.long ?? r.the_geom?.coordinates?.[0]);
		const lat = Number(r.lat ?? r.the_geom?.coordinates?.[1]);
		if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
		return {
			lng,
			lat,
			label: [r.street_1, r.street_2].filter(Boolean).join(' & ')
		};
	})
	.filter(Boolean);

// Parse DOT Street Improvement Projects – Corridors (if4c-w48d)
const vzSips = vzSipsRaw
	.filter((r) => r.the_geom)
	.map((r) => {
		const { lines, bbox } = extractSegments(r.the_geom);
		const pts = lines.flat();
		const step = Math.max(1, Math.floor(pts.length / 8));
		const samplePts = [];
		for (let i = 0; i < pts.length; i += step) samplePts.push(pts[i]);
		if (pts.length > 1) samplePts.push(pts[pts.length - 1]);
		const year = parseInt(String(r.sip_year || r.end_date || '').slice(0, 4), 10) || null;
		return {
			name: String(r.pjct_name || '').trim(),
			year,
			bbox,
			samplePts
		};
	});

// Enrich every Priority Corridor with name/limits, intersections, prior SIPs, and storefront stats
const VZ_STOREFRONT_THRESH_M = 35;
const VZ_INTERSECTION_THRESH_M = 50;
const VZ_SIP_THRESH_M = 35;
const VZ_PAD = 0.0006;

const enrichedCorridors = vzFeatures.map((g, seq) => {
	const oi = vzMatched.get(g.idx);
	const off = oi !== undefined ? officialList[oi] : null;
	const name = off?.name || `Priority Corridor ${seq + 1}`;
	const borough = off?.borough || g.boro;
	const from = off?.from || '';
	const to = off?.to || '';
	const miles = off?.miles ?? Math.round(g.miles * 10) / 10;

	// Count Priority Intersections along this corridor
	let intersections = 0;
	for (const pt of vzIntersections) {
		if (
			pt.lng < g.bbox[0] - VZ_PAD ||
			pt.lng > g.bbox[2] + VZ_PAD ||
			pt.lat < g.bbox[1] - VZ_PAD ||
			pt.lat > g.bbox[3] + VZ_PAD
		) {
			continue;
		}
		for (const [x1, y1, x2, y2] of g.segs) {
			if (pointToSegMeters(pt.lng, pt.lat, x1, y1, x2, y2) <= VZ_INTERSECTION_THRESH_M) {
				intersections++;
				break;
			}
		}
	}

	// Count prior DOT SIP corridor projects overlapping this corridor (requiring >=2 sample points close so cross-streets don't false-match)
	let priorSips = 0;
	let latestSipYear = null;
	for (const sip of vzSips) {
		if (
			sip.bbox[2] < g.bbox[0] - VZ_PAD ||
			sip.bbox[0] > g.bbox[2] + VZ_PAD ||
			sip.bbox[3] < g.bbox[1] - VZ_PAD ||
			sip.bbox[1] > g.bbox[3] + VZ_PAD
		) {
			continue;
		}
		let closePts = 0;
		for (const [px, py] of sip.samplePts) {
			for (const [x1, y1, x2, y2] of g.segs) {
				if (pointToSegMeters(px, py, x1, y1, x2, y2) <= VZ_SIP_THRESH_M) {
					closePts++;
					break;
				}
			}
			if (closePts >= 2) break;
		}
		if (closePts >= 2) {
			priorSips++;
			if (sip.year && (!latestSipYear || sip.year > latestSipYear)) latestSipYear = sip.year;
		}
	}

	return {
		id: `vz-${seq + 1}`,
		name,
		borough,
		from,
		to,
		miles,
		bbox: g.bbox,
		segs: g.segs,
		lines: g.lines,
		intersections,
		priorSips,
		latestSipYear,
		total: 0,
		vacant: 0,
		clusterHits: new Map()
	};
});

// Overlap every cluster's storefronts & Priority Intersections against the 195 corridors
let vzOnTotal = 0;
let vzOnVacant = 0;
let vzOffTotal = 0;
let vzOffVacant = 0;
let vzClustersExposed = 0;
const vzBoroStats = new Map();
const BORO_ORDER = ['Queens', 'Bronx', 'Staten Island', 'Brooklyn', 'Manhattan'];
for (const b of BORO_ORDER) {
	const bCorrs = enrichedCorridors.filter((c) => c.borough === b);
	vzBoroStats.set(b, {
		borough: b,
		corridors: bCorrs.length,
		miles: Math.round(bCorrs.reduce((s, c) => s + c.miles, 0) * 10) / 10,
		onTotal: 0,
		onVacant: 0,
		offTotal: 0,
		offVacant: 0
	});
}

for (const c of clusters) {
	const pts = clusterPoints.get(c.id) || [];
	const [cMinLng, cMinLat, cMaxLng, cMaxLat] = c.bbox;
	const candCorridors = enrichedCorridors.filter(
		(vc) =>
			vc.bbox[2] >= cMinLng - VZ_PAD &&
			vc.bbox[0] <= cMaxLng + VZ_PAD &&
			vc.bbox[3] >= cMinLat - VZ_PAD &&
			vc.bbox[1] <= cMaxLat + VZ_PAD
	);

	let cOn = 0;
	const corrHits = new Map();
	const matchedCorridors = new Set();
	const bStat = vzBoroStats.get(c.borough);

	for (const [lng, lat, isVacant] of pts) {
		let matchedAny = false;
		for (const vc of candCorridors) {
			if (
				lng < vc.bbox[0] - VZ_PAD ||
				lng > vc.bbox[2] + VZ_PAD ||
				lat < vc.bbox[1] - VZ_PAD ||
				lat > vc.bbox[3] + VZ_PAD
			) {
				continue;
			}
			let hitVc = false;
			for (const [x1, y1, x2, y2] of vc.segs) {
				if (pointToSegMeters(lng, lat, x1, y1, x2, y2) <= VZ_STOREFRONT_THRESH_M) {
					hitVc = true;
					break;
				}
			}
			if (hitVc) {
				matchedAny = true;
				vc.total++;
				if (isVacant) vc.vacant++;
				vc.clusterHits.set(c.id, (vc.clusterHits.get(c.id) || 0) + 1);
				corrHits.set(vc.name, (corrHits.get(vc.name) || 0) + 1);
				matchedCorridors.add(vc);
			}
		}
		if (matchedAny) {
			cOn++;
			vzOnTotal++;
			if (isVacant) vzOnVacant++;
			if (bStat) {
				bStat.onTotal++;
				if (isVacant) bStat.onVacant++;
			}
		} else {
			vzOffTotal++;
			if (isVacant) vzOffVacant++;
			if (bStat) {
				bStat.offTotal++;
				if (isVacant) bStat.offVacant++;
			}
		}
	}

	// Count Priority Intersections inside cluster bbox + near cluster storefronts
	let cIntersections = 0;
	for (const pt of vzIntersections) {
		if (
			pt.lng < cMinLng - VZ_PAD ||
			pt.lng > cMaxLng + VZ_PAD ||
			pt.lat < cMinLat - VZ_PAD ||
			pt.lat > cMaxLat + VZ_PAD
		) {
			continue;
		}
		if (pts.some(([lng, lat]) => haversineMeters(lat, lng, pt.lat, pt.lng) <= 120)) {
			cIntersections++;
		}
	}

	// Match exact 1-block segments running ALONG a Priority Corridor (both quarter-points within 28m,
	// so cross-streets intersecting at one corner never false-match!) + Priority Intersection corners
	const segsInCluster = clusterSegDetails.get(c.id) || [];
	const segmentCorridor = {};
	const segmentCorner = {};
	const corridorMeta = {};
	const candIntersections = vzIntersections.filter(
		(pt) =>
			pt.lng >= cMinLng - VZ_PAD &&
			pt.lng <= cMaxLng + VZ_PAD &&
			pt.lat >= cMinLat - VZ_PAD &&
			pt.lat <= cMaxLat + VZ_PAD
	);

	for (const seg of segsInCluster) {
		const p0 = seg.line[0];
		const p1 = seg.line[seg.line.length - 1];
		const q1 = [p0[0] + (p1[0] - p0[0]) * 0.25, p0[1] + (p1[1] - p0[1]) * 0.25];
		const q2 = [p0[0] + (p1[0] - p0[0]) * 0.75, p0[1] + (p1[1] - p0[1]) * 0.75];

		let bestVc = null;
		let bestDist = Infinity;
		for (const vc of candCorridors) {
			if (
				Math.max(p0[0], p1[0]) < vc.bbox[0] - VZ_PAD ||
				Math.min(p0[0], p1[0]) > vc.bbox[2] + VZ_PAD ||
				Math.max(p0[1], p1[1]) < vc.bbox[1] - VZ_PAD ||
				Math.min(p0[1], p1[1]) > vc.bbox[3] + VZ_PAD
			) {
				continue;
			}
			let d1 = Infinity;
			let d2 = Infinity;
			for (const [x1, y1, x2, y2] of vc.segs) {
				const cur1 = pointToSegMeters(q1[0], q1[1], x1, y1, x2, y2);
				if (cur1 < d1) d1 = cur1;
				const cur2 = pointToSegMeters(q2[0], q2[1], x1, y1, x2, y2);
				if (cur2 < d2) d2 = cur2;
			}
			if (d1 <= 28 && d2 <= 28) {
				const avgD = (d1 + d2) / 2;
				if (avgD < bestDist) {
					bestDist = avgD;
					bestVc = vc;
				}
			}
		}

		if (bestVc) {
			segmentCorridor[seg.id] = bestVc.name;
			if (!corridorMeta[bestVc.name]) {
				corridorMeta[bestVc.name] = {
					from: bestVc.from,
					to: bestVc.to,
					miles: bestVc.miles,
					priorSips: bestVc.priorSips,
					latestSipYear: bestVc.latestSipYear
				};
			}
		}

		// Check if either corner of this block is one of NYC DOT's 448 Priority Intersections
		for (const pt of candIntersections) {
			if (
				haversineMeters(p0[1], p0[0], pt.lat, pt.lng) <= 38 ||
				haversineMeters(p1[1], p1[0], pt.lat, pt.lng) <= 38
			) {
				segmentCorner[seg.id] = pt.label;
				break;
			}
		}
	}

	const segCorrCount = Object.keys(segmentCorridor).length;
	const segCornerCount = Object.keys(segmentCorner).length;
	if ((cOn >= 3 && pts.length > 0) || segCorrCount > 0 || segCornerCount > 0) {
		if (cOn >= 3 && pts.length > 0) vzClustersExposed++;
		const topCorridors = [...corrHits.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 3)
			.map(([name]) => name);
		const priorSipCount = [...matchedCorridors].reduce((s, vc) => s + vc.priorSips, 0);
		let latestSipYear = null;
		for (const vc of matchedCorridors) {
			if (vc.latestSipYear && (!latestSipYear || vc.latestSipYear > latestSipYear)) {
				latestSipYear = vc.latestSipYear;
			}
		}
		byCluster[c.id].visionZero = {
			storefrontPct: pts.length > 0 ? Math.round((cOn / pts.length) * 100) : 0,
			onCorridorCount: cOn,
			corridors: topCorridors.length > 0 ? topCorridors : Object.keys(corridorMeta).slice(0, 3),
			corridorMeta,
			segmentCorridor,
			...(segCornerCount > 0 ? { segmentCorner } : {}),
			priorityIntersections: cIntersections,
			priorSipCount,
			latestSipYear
		};
	}
}

const clusterByIdMap = new Map(clusters.map((c) => [c.id, c]));

// Build simplified GeoJSON for CityMap's lazy-loaded Safety Corridors overlay
const vzGeoFeatures = enrichedCorridors.map((vc) => {
	const topClusterEntry = [...vc.clusterHits.entries()].sort((a, b) => b[1] - a[1])[0] || null;
	const primaryCluster = topClusterEntry ? clusterByIdMap.get(topClusterEntry[0]) : null;
	const rate = vc.total > 0 ? Math.round((vc.vacant / vc.total) * 10000) / 10000 : 0;
	const simplifiedLines = vc.lines
		.map((line) => simplifyLineMeters(line, 10))
		.filter((line) => line.length >= 2);
	return {
		type: 'Feature',
		properties: {
			id: vc.id,
			name: vc.name,
			borough: vc.borough,
			from: vc.from,
			to: vc.to,
			miles: vc.miles,
			total: vc.total,
			vacant: vc.vacant,
			rate,
			intersections: vc.intersections,
			priorSips: vc.priorSips,
			latestSipYear: vc.latestSipYear,
			primaryClusterId: primaryCluster?.id || null,
			primaryClusterName: primaryCluster?.name || null
		},
		geometry:
			simplifiedLines.length === 1
				? { type: 'LineString', coordinates: simplifiedLines[0] }
				: { type: 'MultiLineString', coordinates: simplifiedLines }
	};
});

const vzOverlayPath = 'static/data/nyc-vz-corridors.json';
fs.writeFileSync(
	vzOverlayPath,
	JSON.stringify({
		type: 'FeatureCollection',
		generatedAt: new Date().toISOString(),
		announcedAt: officialVz.announcedAt,
		targetYear: officialVz.targetCompletionYear,
		sourceUrl: officialVz.url,
		features: vzGeoFeatures
	})
);
const vzSizeKb = Math.round(fs.statSync(vzOverlayPath).size / 1024);
console.log(
	`Wrote ${vzOverlayPath} (${vzSizeKb} KB uncompressed, ${vzGeoFeatures.length} corridors).`
);

const topHighVacancyCorridors = vzGeoFeatures
	.map((f) => f.properties)
	.filter((p) => p.total >= 50 && p.primaryClusterId)
	.sort((a, b) => b.rate - a.rate || b.vacant - a.vacant)
	.slice(0, 10)
	.map((p) => ({
		id: p.id,
		name: p.name,
		borough: p.borough,
		from: p.from,
		to: p.to,
		miles: p.miles,
		total: p.total,
		vacant: p.vacant,
		rate: p.rate,
		priorSipCount: p.priorSips,
		latestSipYear: p.latestSipYear,
		priorityIntersections: p.intersections,
		primaryClusterId: p.primaryClusterId,
		primaryClusterName: p.primaryClusterName
	}));

const visionZeroSummary = {
	corridorCount: enrichedCorridors.length,
	totalMiles: officialVz.totalMiles,
	intersectionCount: vzIntersections.length,
	announcedAt: officialVz.announcedAt,
	targetYear: officialVz.targetCompletionYear,
	sourceUrl: officialVz.url,
	onCorridorTotal: vzOnTotal,
	onCorridorVacant: vzOnVacant,
	onCorridorRate: vzOnTotal > 0 ? Math.round((vzOnVacant / vzOnTotal) * 10000) / 10000 : 0,
	offCorridorTotal: vzOffTotal,
	offCorridorVacant: vzOffVacant,
	offCorridorRate: vzOffTotal > 0 ? Math.round((vzOffVacant / vzOffTotal) * 10000) / 10000 : 0,
	clustersExposed: vzClustersExposed,
	boroughs: BORO_ORDER.map((b) => {
		const s = vzBoroStats.get(b);
		const bTot = s.onTotal + s.offTotal;
		return {
			borough: s.borough,
			corridors: s.corridors,
			miles: s.miles,
			onTotal: s.onTotal,
			onVacant: s.onVacant,
			onRate: s.onTotal > 0 ? Math.round((s.onVacant / s.onTotal) * 10000) / 10000 : 0,
			offTotal: s.offTotal,
			offVacant: s.offVacant,
			offRate: s.offTotal > 0 ? Math.round((s.offVacant / s.offTotal) * 10000) / 10000 : 0,
			sharePct: bTot > 0 ? Math.round((s.onTotal / bTot) * 1000) / 10 : 0
		};
	}),
	topHighVacancyCorridors
};

console.log(
	`Vision Zero overlap: ${vzOnTotal} storefronts on Priority Corridors (${(visionZeroSummary.onCorridorRate * 100).toFixed(1)}% vacant) vs ${vzOffTotal} off (${(visionZeroSummary.offCorridorRate * 100).toFixed(1)}% vacant); ${vzClustersExposed}/${clusters.length} clusters exposed.`
);

// 5. NYC DOT Bi-Annual Pedestrian Counts (cqsj-cfgu, updated through Sept 2026)
console.log('Fetching NYC DOT Bi-Annual Pedestrian Counts (cqsj-cfgu)...');
const rawPedRows = await fetchJsonWithRetry(
	'https://data.cityofnewyork.us/resource/cqsj-cfgu.json?$limit=500'
);

function parsePedNum(v) {
	const n = parseInt(String(v || '').replace(/,/g, '').trim(), 10);
	return Number.isFinite(n) && n > 0 ? n : null;
}

// Discover latest, prior-year, and 2019 period prefixes dynamically from columns (e.g. sept26, oct25, sept19)
const sampleKeys = Object.keys(rawPedRows[0] || {});
const periodMatches = [];
for (const k of sampleKeys) {
	const m = k.match(/^([a-z]+)_?(\d{2})_pm$/i);
	if (!m) continue;
	const monRaw = m[1].toLowerCase();
	const yr = 2000 + parseInt(m[2], 10);
	const monNum = monRaw.startsWith('may') ? 5 : monRaw.startsWith('jun') ? 6 : monRaw.startsWith('sep') ? 9 : monRaw.startsWith('oct') ? 10 : 0;
	if (!monNum || yr < 2007 || yr > 2035) continue;
	const prefix = k.replace(/_pm$/i, '');
	const label = `${monNum <= 6 ? (monNum === 6 ? 'Jun' : 'May') : monNum === 9 ? 'Sep' : 'Oct'} ${yr}`;
	periodMatches.push({ prefix, yr, monNum, sortKey: yr * 100 + monNum, label });
}
periodMatches.sort((a, b) => b.sortKey - a.sortKey);
const latestPeriod = periodMatches[0] || { prefix: 'sept26', yr: 2026, monNum: 9, label: 'Sep 2026' };
const priorPeriod =
	periodMatches.find((p) => p.yr === latestPeriod.yr - 1 && Math.abs(p.monNum - latestPeriod.monNum) <= 2) ||
	periodMatches.find((p) => p.yr === latestPeriod.yr - 1) ||
	null;
const base2019Period =
	periodMatches.find((p) => p.yr === 2019 && Math.abs(p.monNum - latestPeriod.monNum) <= 2) ||
	periodMatches.find((p) => p.yr === 2019) ||
	null;

const pedSites = rawPedRows
	.map((r) => {
		const coords = r.the_geom?.coordinates;
		if (!Array.isArray(coords) || coords.length < 2) return null;
		const [lng, lat] = coords;
		if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
		const pm = parsePedNum(r[`${latestPeriod.prefix}_pm`]);
		const md = parsePedNum(r[`${latestPeriod.prefix}_md`]);
		const am = parsePedNum(r[`${latestPeriod.prefix}_am`]);
		const vals = [am, md, pm].filter((n) => n !== null);
		if (vals.length === 0) return null;
		const avgPeak = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);

		const priorPm = priorPeriod ? parsePedNum(r[`${priorPeriod.prefix}_pm`]) : null;
		const base19Pm = base2019Period ? parsePedNum(r[`${base2019Period.prefix}_pm`]) : null;
		const street = String(r.street_nam || '').trim();
		const fromSt = String(r.from_stree || '').trim();
		const toSt = String(r.to_street || '').trim();
		const locLabel = [street, fromSt && toSt ? `(${fromSt}–${toSt})` : fromSt || '']
			.filter(Boolean)
			.join(' ');

		return {
			lng,
			lat,
			pm: pm ?? avgPeak,
			md: md ?? avgPeak,
			am: am ?? avgPeak,
			avgPeak,
			priorPm,
			base19Pm,
			locLabel
		};
	})
	.filter(Boolean);

let pedClustersCovered = 0;
const allSitePms = pedSites.map((s) => s.pm).sort((a, b) => a - b);
const pedYoyPairs = pedSites.filter((s) => s.priorPm && s.priorPm >= 100);
const ped2019Pairs = pedSites.filter((s) => s.base19Pm && s.base19Pm >= 100);

for (const c of clusters) {
	const [cLng, cLat] = c.center;
	const nearby = [];
	for (const s of pedSites) {
		const d = haversineMeters(cLat, cLng, s.lat, s.lng);
		if (d <= 650) nearby.push({ ...s, d });
	}
	if (nearby.length === 0) continue;
	nearby.sort((a, b) => a.d - b.d);
	const top = nearby[0];
	const avgPm = Math.round(nearby.reduce((a, b) => a + b.pm, 0) / nearby.length);
	const avgMd = Math.round(nearby.reduce((a, b) => a + b.md, 0) / nearby.length);
	const avgAm = Math.round(nearby.reduce((a, b) => a + b.am, 0) / nearby.length);
	const avgPeakHour = Math.round(nearby.reduce((a, b) => a + b.avgPeak, 0) / nearby.length);

	const yoyList = nearby.filter((s) => s.priorPm && s.priorPm >= 100);
	const yoyPct =
		yoyList.length > 0
			? Math.round(
					((yoyList.reduce((a, b) => a + b.pm, 0) - yoyList.reduce((a, b) => a + b.priorPm, 0)) /
						yoyList.reduce((a, b) => a + b.priorPm, 0)) *
						1000
				) / 10
			: null;
	const b19List = nearby.filter((s) => s.base19Pm && s.base19Pm >= 100);
	const vs2019Pct =
		b19List.length > 0
			? Math.round(
					(b19List.reduce((a, b) => a + b.pm, 0) / b19List.reduce((a, b) => a + b.base19Pm, 0)) *
						1000
				) / 10
			: null;

	byCluster[c.id] = {
		...(byCluster[c.id] || {}),
		pedestrians: {
			latestPeriod: latestPeriod.label,
			peakPm: avgPm,
			peakMd: avgMd,
			peakAm: avgAm,
			avgPeakHour,
			yoyPct,
			vs2019Pct,
			topLocation: top.locLabel,
			siteCount: nearby.length
		}
	};
	pedClustersCovered++;
}

const pedestrianSummary = {
	latestPeriod: latestPeriod.label,
	siteCount: pedSites.length,
	clustersCovered: pedClustersCovered,
	medianPeakPm: allSitePms.length > 0 ? allSitePms[Math.floor(allSitePms.length / 2)] : 0,
	yoyPct:
		pedYoyPairs.length > 0
			? Math.round(
					((pedYoyPairs.reduce((a, b) => a + b.pm, 0) - pedYoyPairs.reduce((a, b) => a + b.priorPm, 0)) /
						pedYoyPairs.reduce((a, b) => a + b.priorPm, 0)) *
						1000
				) / 10
			: null,
	vs2019Pct:
		ped2019Pairs.length > 0
			? Math.round(
					(ped2019Pairs.reduce((a, b) => a + b.pm, 0) / ped2019Pairs.reduce((a, b) => a + b.base19Pm, 0)) *
						1000
				) / 10
			: null
};
console.log(
	`DOT Pedestrian Counts (${latestPeriod.label}): ${pedSites.length} monitoring sites matched to ${pedClustersCovered}/${clusters.length} clusters (median PM peak: ${pedestrianSummary.medianPeakPm}/hr, vs 2019: ${pedestrianSummary.vs2019Pct ?? 'n/a'}%).`
);

// 6. NYC Planning Housing Database by 2020 NTA (kyz5-72x5) joined with 2020 NTA WGS84 boundaries (9nt8-h7nd)
console.log('Fetching NYC Planning Housing Database by 2020 NTA (kyz5-72x5 + 9nt8-h7nd)...');
const [ntaGeo, dcpHousingRows, floodRaw] = await Promise.all([
	fetchJsonWithRetry('https://data.cityofnewyork.us/resource/9nt8-h7nd.geojson?$limit=400'),
	fetchJsonWithRetry(
		'https://data.cityofnewyork.us/resource/kyz5-72x5.json?$select=nta2010,ntaname2010,comp2020,comp2021,comp2022,comp2023,comp2024,comp2025,comp2026,cenunits20,filed,approved,permitted&$limit=400'
	),
	fetchJsonWithRetry('https://data.cityofnewyork.us/resource/mrjc-v9pm.geojson?$select=geoid,fshri,ss_80s,the_geom&$where=fshri%20in(%274%27,%275%27)&$limit=2500')
]);

const housingByNta = new Map();
for (const r of dcpHousingRows) {
	const code = String(r.nta2010 || '').trim().toUpperCase();
	if (!code) continue;
	const n = (v) => Math.max(0, Math.round(Number(v) || 0));
	const completed2020To2026 =
		n(r.comp2020) +
		n(r.comp2021) +
		n(r.comp2022) +
		n(r.comp2023) +
		n(r.comp2024) +
		n(r.comp2025) +
		n(r.comp2026);
	const underConstruction = n(r.permitted);
	const plannedUnits = n(r.approved) + n(r.filed);
	const baseUnits2020 = n(r.cenunits20);
	const growthPct =
		baseUnits2020 >= 200
			? Math.round(((completed2020To2026 + underConstruction) / baseUnits2020) * 1000) / 10
			: null;
	housingByNta.set(code, {
		ntaName: String(r.ntaname2010 || code).trim(),
		completed2020To2026,
		underConstruction,
		plannedUnits,
		baseUnits2020,
		growthPct
	});
}

const ntaPolys = (ntaGeo.features || [])
	.filter((f) => f.geometry && f.properties?.nta2020)
	.map((f) => ({
		code: String(f.properties.nta2020).trim().toUpperCase(),
		name: String(f.properties.ntaname || '').trim(),
		geom: f.geometry,
		bbox: geomBbox(f.geometry)
	}));

let housingClustersCovered = 0;
let sumCompleted = 0;
let sumUnderConst = 0;
const seenNtas = new Set();

for (const c of clusters) {
	const [cLng, cLat] = c.center;
	let hitNta = null;
	for (const np of ntaPolys) {
		const [minLng, minLat, maxLng, maxLat] = np.bbox;
		if (cLng < minLng || cLng > maxLng || cLat < minLat || cLat > maxLat) continue;
		if (pointInGeom(cLng, cLat, np.geom)) {
			hitNta = np;
			break;
		}
	}
	if (!hitNta) continue;
	const hp = housingByNta.get(hitNta.code);
	if (!hp) continue;
	byCluster[c.id] = {
		...(byCluster[c.id] || {}),
		housingPipeline: hp
	};
	housingClustersCovered++;
	if (!seenNtas.has(hitNta.code)) {
		seenNtas.add(hitNta.code);
		sumCompleted += hp.completed2020To2026;
		sumUnderConst += hp.underConstruction;
	}
}

const housingPipelineSummary = {
	completed2020To2026: sumCompleted,
	underConstruction: sumUnderConst,
	clustersCovered: housingClustersCovered
};
console.log(
	`DCP Housing Pipeline (2020–2026): matched ${housingClustersCovered}/${clusters.length} clusters (${sumCompleted.toLocaleString()} completed, ${sumUnderConst.toLocaleString()} permitted/under construction).`
);

// 7. NYC Flood Vulnerability Index (mrjc-v9pm, FSHRI 4–5 = high coastal/stormwater flood vulnerability)
const floodPolys = (floodRaw.features || [])
	.filter((f) => f.geometry && f.properties?.fshri)
	.map((f) => ({
		fshri: parseInt(String(f.properties.fshri), 10) || 4,
		geom: f.geometry,
		bbox: geomBbox(f.geometry)
	}));

let floodClustersFlagged = 0;
for (const c of clusters) {
	const pts = clusterPoints.get(c.id) || [];
	if (pts.length === 0) continue;
	let inFlood = 0;
	let maxIdx = 0;
	for (const [lng, lat] of pts) {
		for (const fp of floodPolys) {
			const [minLng, minLat, maxLng, maxLat] = fp.bbox;
			if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue;
			if (pointInGeom(lng, lat, fp.geom)) {
				inFlood++;
				if (fp.fshri > maxIdx) maxIdx = fp.fshri;
				break;
			}
		}
	}
	const pctInFlood = Math.round((inFlood / pts.length) * 100);
	if (pctInFlood >= 20) {
		byCluster[c.id] = {
			...(byCluster[c.id] || {}),
			floodRisk: {
				highRiskPct: pctInFlood,
				maxIndex: maxIdx,
				tier: pctInFlood >= 50 || maxIdx >= 5 ? 'high' : 'moderate'
			}
		};
		floodClustersFlagged++;
	}
}
console.log(
	`NYC Flood Vulnerability Index (mrjc-v9pm): ${floodPolys.length} high-vulnerability tracts matched to ${floodClustersFlagged}/${clusters.length} clusters.`
);

const payload = {
	generatedAt: new Date().toISOString(),
	mtaLatestMonth: latestMonth.slice(0, 7),
	mtaWindowLabel: `${curStart.slice(0, 7)} – ${latestMonth.slice(0, 7)}`,
	bidSummary: {
		bidCount: bids.length,
		clustersInBid: clusterBid.size,
		insideTotal: insideBidTotal,
		insideVacant: insideBidVacant,
		insideRate: insideBidTotal > 0 ? Math.round((insideBidVacant / insideBidTotal) * 10000) / 10000 : 0,
		outsideTotal: outsideBidTotal,
		outsideVacant: outsideBidVacant,
		outsideRate: outsideBidTotal > 0 ? Math.round((outsideBidVacant / outsideBidTotal) * 10000) / 10000 : 0,
		topBids
	},
	transitRecoveryTiers,
	visionZeroSummary,
	pedestrianSummary,
	housingPipelineSummary,
	byCluster
};

const outPath = 'static/data/nyc-corridor-context.json';
fs.writeFileSync(outPath, JSON.stringify(payload));
const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
console.log(`Wrote ${outPath} (${sizeKb} KB uncompressed).`);
