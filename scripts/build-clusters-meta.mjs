#!/usr/bin/env node
/**
 * Generates static/data/nyc-clusters-meta.json from static/data/nyc-clusters.json.
 *
 * Strips polygon coordinates (geometry.coordinates -> []) and CityMap-only edge_labels
 * so non-map routes (/building, /pulse, /block, /about, /trends, /manager, /landlord)
 * do not embed ~445 KB of map geometry in every SSR HTML document.
 *
 * Map routes (/ and /cluster/[id]) load the full static/data/nyc-clusters.json directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'static', 'data', 'nyc-clusters.json');
const OUT = path.join(ROOT, 'static', 'data', 'nyc-clusters-meta.json');

const full = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const lite = {
	syncedAt: full.syncedAt,
	meta: full.meta,
	clusters: {
		type: 'FeatureCollection',
		features: (full.clusters?.features || []).map((f) => {
			const props = { ...f.properties };
			delete props.edge_labels;
			return {
				type: 'Feature',
				properties: props,
				geometry: { type: 'Polygon', coordinates: [] }
			};
		})
	}
};

const jsonStr = JSON.stringify(lite);
fs.writeFileSync(OUT, jsonStr, 'utf8');

const srcBuf = fs.readFileSync(SRC);
const outBuf = Buffer.from(jsonStr, 'utf8');
console.log(
	`Wrote ${path.relative(ROOT, OUT)}: ${(srcBuf.length / 1024).toFixed(1)} KB -> ${(outBuf.length / 1024).toFixed(1)} KB raw | ` +
		`${(zlib.brotliCompressSync(srcBuf).length / 1024).toFixed(1)} KB -> ${(zlib.brotliCompressSync(outBuf).length / 1024).toFixed(1)} KB brotli`
);
