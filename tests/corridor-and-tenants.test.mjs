import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { explainSourceTag } from '../src/lib/nycGlossary.ts';

test('nyc-corridor-context.json covers every cluster with BID and MTA subway recovery data', () => {
	const clusters = JSON.parse(fs.readFileSync('static/data/nyc-clusters.json', 'utf8')).clusters.features;
	const ctx = JSON.parse(fs.readFileSync('static/data/nyc-corridor-context.json', 'utf8'));

	assert.ok(ctx.mtaLatestMonth && /^\d{4}-\d{2}$/.test(ctx.mtaLatestMonth));
	assert.ok(ctx.bidSummary.bidCount >= 50, 'should include NYC BIDs');
	assert.ok(ctx.bidSummary.clustersInBid >= 80, 'should map commercial clusters into BIDs');
	assert.ok(ctx.bidSummary.insideTotal > 5000 && ctx.bidSummary.outsideTotal > 10000);
	assert.ok(ctx.bidSummary.topBids.length >= 10);

	assert.equal(ctx.transitRecoveryTiers.length, 4);
	const tierClusters = ctx.transitRecoveryTiers.reduce((s, t) => s + t.clusters, 0);
	assert.equal(tierClusters, clusters.length, 'transit recovery tiers partition all clusters');

	let withSubway = 0;
	let withVz = 0;
	let mappedSafetySegs = 0;
	for (const f of clusters) {
		const id = f.properties.id;
		assert.ok(id in ctx.byCluster, `corridor context missing cluster ${id}`);
		if (ctx.byCluster[id].subway) withSubway++;
		if (ctx.byCluster[id].visionZero) {
			withVz++;
			mappedSafetySegs += Object.keys(ctx.byCluster[id].visionZero.segmentCorridor || {}).length;
		}
	}
	assert.ok(withSubway >= 200, 'most NYC clusters have a subway complex within 800m');
	assert.ok(withVz >= 200, 'most NYC clusters touch a Vision Zero Priority Corridor');
	assert.ok(mappedSafetySegs >= 3000, `expected >=3000 safety corridor blocks, got ${mappedSafetySegs}`);

	assert.ok(ctx.visionZeroSummary, 'includes Vision Zero Priority Corridors summary');
	assert.equal(ctx.visionZeroSummary.corridorCount, 195);
	assert.ok(ctx.visionZeroSummary.totalMiles > 550 && ctx.visionZeroSummary.totalMiles < 560);
	assert.equal(ctx.visionZeroSummary.boroughs.length, 5);
	assert.ok(ctx.visionZeroSummary.onCorridorTotal > 20000);
	assert.ok(ctx.visionZeroSummary.topHighVacancyCorridors.length >= 8);
});

test('nyc-vz-corridors.json contains all 195 named Vision Zero Priority Corridors', () => {
	const vz = JSON.parse(fs.readFileSync('static/data/nyc-vz-corridors.json', 'utf8'));
	assert.equal(vz.type, 'FeatureCollection');
	assert.equal(vz.features.length, 195);
	for (const f of vz.features) {
		assert.ok(f.properties.id && f.properties.name && f.properties.borough);
		assert.ok(!f.properties.name.startsWith('Priority Corridor '), `unmatched corridor: ${f.properties.id}`);
		assert.ok(f.properties.from && f.properties.to, `missing limits on ${f.properties.name}`);
		assert.ok(f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString');
	}
});

test('nyc-tenants-index.json includes DOHMH, DCWP, Dining Out NYC, NYS Retail Food, and OCM', () => {
	const idx = JSON.parse(fs.readFileSync('static/data/nyc-tenants-index.json', 'utf8'));
	const counts = { R: 0, L: 0, D: 0, G: 0, C: 0 };
	for (const rows of Object.values(idx.byBbl)) {
		for (const row of rows) {
			if (row[2] in counts) counts[row[2]]++;
		}
	}
	assert.ok(counts.R > 5000, `expected DOHMH rows, got ${counts.R}`);
	assert.ok(counts.L > 1000, `expected DCWP rows, got ${counts.L}`);
	assert.ok(counts.D >= 500, `expected Dining Out NYC rows, got ${counts.D}`);
	assert.ok(counts.G >= 1000, `expected NYS Retail Food rows, got ${counts.G}`);
	assert.ok(counts.C >= 20, `expected NYS OCM rows, got ${counts.C}`);
});

test('explainSourceTag formats all tenant registry source tags cleanly', () => {
	assert.equal(explainSourceTag('DOHMH'), 'Health Dept');
	assert.equal(explainSourceTag('DCWP'), 'Biz License');
	assert.equal(explainSourceTag('DINING_OUT'), 'Dining Out NYC');
	assert.equal(explainSourceTag('NYS_AG'), 'NYS Retail Food');
	assert.equal(explainSourceTag('OCM'), 'NYS Cannabis');
	assert.equal(explainSourceTag('OPEN_RESTAURANTS'), 'Outdoor Dining');
	assert.equal(explainSourceTag('OATH'), 'City Archive');
});
