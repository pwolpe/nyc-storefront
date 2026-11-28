import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buildCompactHoverEntries, hoverGridToGeoJSON } from '../src/lib/hoverHeatmap.ts';

test('buildCompactHoverEntries filters dividing segments to hovered cluster and sorts ascending by rate', () => {
	const mockShard = {
		cluster: { id: 'c-a' },
		segments: [
			{
				id: 'seg-border-neighbor-only',
				isDividing: true,
				vacant: 3,
				total: 5,
				rate: 0.6,
				line: [
					[-73.99, 40.74],
					[-73.989, 40.74]
				]
			},
			{
				id: 'seg-hot-top',
				isDividing: false,
				vacant: 4,
				total: 5,
				rate: 0.8,
				line: [
					[-73.986, 40.74],
					[-73.985, 40.74]
				]
			},
			{
				id: 'seg-border-mixed',
				isDividing: true,
				vacant: 3,
				total: 6,
				rate: 0.5,
				line: [
					[-73.988, 40.74],
					[-73.987, 40.74]
				]
			}
		],
		segmentDetails: {
			'seg-border-neighbor-only': {
				storefronts: [
					{ vacant: true, clusterId: 'c-b', lat: 40.7401, lng: -73.9895 },
					{ vacant: false, clusterId: 'c-a', lat: 40.7399, lng: -73.9895 }
				]
			},
			'seg-border-mixed': {
				storefronts: [
					{ vacant: true, clusterId: 'c-a', lat: 40.7399, lng: -73.9875 },
					{ vacant: false, clusterId: 'c-a', lat: 40.7399, lng: -73.9875 },
					{ vacant: true, clusterId: 'c-b', lat: 40.7401, lng: -73.9875 }
				]
			},
			'seg-hot-top': { storefronts: [] }
		}
	};

	const entries = buildCompactHoverEntries(mockShard);
	assert.equal(entries.length, 3);
	// Ascending order: clear (0) -> 0.5 -> 0.8
	assert.equal(entries[0][0], 0);
	assert.equal(entries[1][0], 0.5);
	assert.equal(entries[2][0], 0.8);

	const geo = hoverGridToGeoJSON({ 'c-a': entries });
	assert.equal(geo.features.length, 3);
	assert.equal(geo.features[2].properties.cid, 'c-a');
	assert.equal(geo.features[2].properties.rate, 0.8);
});

test('static/data/nyc-hover-grid.json covers every cluster in nyc-clusters.json', () => {
	const clustersFile = JSON.parse(readFileSync('static/data/nyc-clusters.json', 'utf8'));
	const hoverGrid = JSON.parse(readFileSync('static/data/nyc-hover-grid.json', 'utf8'));

	for (const f of clustersFile.clusters.features) {
		const id = f.properties.id;
		assert.ok(Array.isArray(hoverGrid[id]), `missing hover grid entries for ${id}`);
	}
	const geo = hoverGridToGeoJSON(hoverGrid);
	assert.ok(geo.features.length >= 13000, `expected citywide segments, got ${geo.features.length}`);
});
