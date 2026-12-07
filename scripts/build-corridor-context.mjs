#!/usr/bin/env node
/**
 * Builds static/data/nyc-corridor-context.json (~45 KB):
 *   1. NYC Business Improvement Districts (7jdm-inj8) overlapped against all 349 clusters
 *      -> per-cluster BID badge + citywide BID vs. Non-BID vacancy comparison.
 *   2. MTA Subway Station Monthly Ridership (data.ny.gov ak4z-sape)
 *      -> nearest subway complex, trailing-12m annual riders, 2019 pre-COVID recovery %,
 *         and YoY ridership momentum per cluster + citywide transit-recovery vs. vacancy tiers.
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

// 1. Load all 349 clusters and their storefront coordinates
const clustersFile = JSON.parse(fs.readFileSync('static/data/nyc-clusters.json', 'utf8'));
const clusters = clustersFile.clusters.features.map((f) => f.properties);

const clusterPoints = new Map();
for (const c of clusters) {
	const shard = JSON.parse(fs.readFileSync(`static/data/clusters/${c.id}.json`, 'utf8'));
	const pts = [];
	for (const det of Object.values(shard.segmentDetails || {})) {
		for (const sf of det.storefronts || []) {
			if (Number.isFinite(sf.lng) && Number.isFinite(sf.lat)) {
				pts.push([sf.lng, sf.lat, Boolean(sf.vacant)]);
			}
		}
	}
	clusterPoints.set(c.id, pts);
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
	byCluster
};

const outPath = 'static/data/nyc-corridor-context.json';
fs.writeFileSync(outPath, JSON.stringify(payload));
const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
console.log(`Wrote ${outPath} (${sizeKb} KB uncompressed).`);
