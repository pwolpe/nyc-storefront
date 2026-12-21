#!/usr/bin/env node
/**
 * Builds static/data/nyc-oldest-sheds.json:
 * Queries NYC DOB NOW Approved Permits (`rbx6-tga4`) for currently active Sidewalk Shed
 * job filings grouped by `job_filing_number`, finding the earliest initial issuance date
 * across renewals, enriching with MapPLUTO (`64uk-42ks`), and linking to site building URLs.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CLUSTERS_PATH = path.join(ROOT, 'static/data/nyc-clusters.json');
const CLUSTERS_DIR = path.join(ROOT, 'static/data/clusters');
const OUT_PATH = path.join(ROOT, 'static/data/nyc-oldest-sheds.json');

const BORO_CODES = {
	MANHATTAN: '1',
	BRONX: '2',
	BROOKLYN: '3',
	QUEENS: '4',
	'STATEN ISLAND': '5'
};

function titleCase(s) {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

function makeBbl(borough, block, lot) {
	const b = BORO_CODES[(borough || '').trim().toUpperCase()] || '';
	const blk = String(block || '').replace(/\D/g, '');
	const lt = String(lot || '').replace(/\D/g, '');
	if (!b || !blk || !lt) return '';
	return `${b}${blk.padStart(5, '0')}${lt.padStart(4, '0')}`;
}

function pointInRing(lng, lat, ring) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0],
			yi = ring[i][1];
		const xj = ring[j][0],
			yj = ring[j][1];
		const intersect =
			yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function pointInGeom(lng, lat, geom) {
	const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
	for (const poly of polys) {
		if (!pointInRing(lng, lat, poly[0])) continue;
		let inHole = false;
		for (let i = 1; i < poly.length; i++) {
			if (pointInRing(lng, lat, poly[i])) {
				inHole = true;
				break;
			}
		}
		if (!inHole) return true;
	}
	return false;
}

function distToLine(lng, lat, line) {
	let best = Infinity;
	for (let i = 0; i < line.length - 1; i++) {
		const [ax, ay] = line[i];
		const [bx, by] = line[i + 1];
		const vx = bx - ax;
		const vy = by - ay;
		const l2 = vx * vx + vy * vy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, ((lng - ax) * vx + (lat - ay) * vy) / l2)) : 0;
		const d = Math.hypot(lng - (ax + t * vx), lat - (ay + t * vy));
		if (d < best) best = d;
	}
	return best;
}

async function fetchJson(url) {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
	return res.json();
}

async function main() {
	const todayIso = new Date().toISOString().slice(0, 10);
	const todayMs = Date.parse(`${todayIso}T00:00:00Z`);

	// Pull top 120 oldest continuously renewed active sidewalk sheds across NYC
	const shedUrl =
		'https://data.cityofnewyork.us/resource/rbx6-tga4.json?' +
		new URLSearchParams({
			$select:
				'borough,block,lot,house_no,street_name,job_filing_number,min(issued_date) as first_issued,max(expired_date) as latest_exp,count(*) as renewals',
			$where: "work_type='Sidewalk Shed'",
			$group: 'borough,block,lot,house_no,street_name,job_filing_number',
			$having: `max(expired_date) >= '${todayIso}'`,
			$order: 'first_issued ASC',
			$limit: '130'
		}).toString();

	console.log('Querying NYC DOB NOW active sidewalk sheds...');
	const rawSheds = await fetchJson(shedUrl);
	console.log(`Received ${rawSheds.length} oldest active shed job filings.`);

	// Deduplicate by BBL keeping the oldest active shed per building
	const byBbl = new Map();
	for (const r of rawSheds) {
		const bbl = makeBbl(r.borough, r.block, r.lot);
		if (!bbl || byBbl.has(bbl)) continue;
		const firstIssued = (r.first_issued || '').slice(0, 10);
		const latestExp = (r.latest_exp || '').slice(0, 10);
		if (!firstIssued || !latestExp) continue;
		const startMs = Date.parse(`${firstIssued}T00:00:00Z`);
		const ageDays = Math.max(0, Math.round((todayMs - startMs) / (1000 * 60 * 60 * 24)));
		byBbl.set(bbl, {
			bbl,
			address: titleCase(`${r.house_no || ''} ${r.street_name || ''}`.trim()),
			borough: titleCase(r.borough || ''),
			jobFilingNumber: (r.job_filing_number || '').trim(),
			firstIssuedDate: firstIssued,
			latestExpirationDate: latestExp,
			renewals: parseInt(r.renewals || '1', 10) || 1,
			ageDays,
			ageYears: Math.round((ageDays / 365.25) * 10) / 10
		});
	}

	const entries = [...byBbl.values()].slice(0, 90);

	// Enrich with MapPLUTO for owner, building class, and coordinates
	const bblList = entries.map((e) => e.bbl);
	const plutoByBbl = new Map();
	for (let i = 0; i < bblList.length; i += 45) {
		const chunk = bblList.slice(i, i + 45);
		const inList = chunk.map((b) => `'${b}'`).join(',');
		const plutoUrl =
			'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
			new URLSearchParams({
				$select: 'bbl,address,ownername,bldgclass,latitude,longitude',
				$where: `bbl in (${inList})`,
				$limit: '100'
			}).toString();
		const rows = await fetchJson(plutoUrl);
		for (const r of rows) {
			const b = String(r.bbl || '').split('.')[0].trim();
			if (b) plutoByBbl.set(b, r);
		}
	}

	// Load local clusters + shards for exact internal building links
	const clustersData = JSON.parse(fs.readFileSync(CLUSTERS_PATH, 'utf8'));
	const shardMap = new Map();
	const exactBblHref = new Map();
	for (const file of fs.readdirSync(CLUSTERS_DIR)) {
		if (!file.endsWith('.json')) continue;
		const cid = file.replace(/\.json$/, '');
		const shard = JSON.parse(fs.readFileSync(path.join(CLUSTERS_DIR, file), 'utf8'));
		shardMap.set(cid, shard);
		for (const seg of shard.segments || []) {
			const det = shard.segmentDetails?.[seg.id];
			for (const sf of det?.storefronts || []) {
				const b = (sf.bbl || '').split('.')[0].trim();
				if (b && !exactBblHref.has(b)) {
					exactBblHref.set(b, `/cluster/${cid}/block/${seg.id}/building/${b}`);
				}
			}
		}
	}

	function resolveHref(bbl, lat, lng) {
		if (exactBblHref.has(bbl)) return exactBblHref.get(bbl);
		if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
		let hit = clustersData.clusters.features.find((f) => {
			const b = f.properties.bbox;
			if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) return false;
			return pointInGeom(lng, lat, f.geometry);
		});
		if (!hit) {
			let bestD = Infinity;
			for (const f of clustersData.clusters.features) {
				const d = Math.hypot(f.properties.center[0] - lng, f.properties.center[1] - lat);
				if (d < bestD) {
					bestD = d;
					hit = f;
				}
			}
			if (bestD > 0.025) return null;
		}
		if (!hit) return null;
		const cid = hit.properties.id;
		const shard = shardMap.get(cid);
		if (!shard) return `/cluster/${cid}`;
		let bestSegId = null;
		let bestD = Infinity;
		for (const seg of shard.segments || []) {
			const d = distToLine(lng, lat, seg.line);
			if (d < bestD) {
				bestD = d;
				bestSegId = seg.id;
			}
		}
		return bestSegId && bestD < 0.01 ? `/cluster/${cid}/block/${bestSegId}/building/${bbl}` : `/cluster/${cid}`;
	}

	const sheds = entries.map((e) => {
		const pl = plutoByBbl.get(e.bbl);
		const lat = pl?.latitude ? parseFloat(pl.latitude) : NaN;
		const lng = pl?.longitude ? parseFloat(pl.longitude) : NaN;
		return {
			...e,
			address: pl?.address ? titleCase(pl.address) : e.address,
			ownerName: pl?.ownername ? titleCase(pl.ownername) : null,
			buildingClass: (pl?.bldgclass || '').trim().toUpperCase() || null,
			href: resolveHref(e.bbl, lat, lng)
		};
	});

	const out = {
		generatedAt: todayIso,
		totalActiveShedsSampled: rawSheds.length,
		sheds
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
	console.log(`Wrote ${sheds.length} oldest active NYC sidewalk sheds to ${OUT_PATH}`);
	console.log('Top 5:', sheds.slice(0, 5).map((s) => `${s.address} (${s.borough}) · ${s.ageYears} yrs · ${s.renewals} renewals → ${s.href}`));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
