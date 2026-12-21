import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCurrentCityState, selectStarterClusters } from '../src/lib/currentCityState.ts';
import { deltaPts, pct } from '../src/lib/format.ts';

const MOCK_CLUSTERS = {
	meta: {
		citywideRate: 0.12,
		totalStorefronts: 300,
		vacantStorefronts: 36,
		clusterCount: 3,
		segmentCount: 30,
		latestDofYear: 2025,
		dofHistory: [
			{ year: 2024, rate: 0.13, vacant: 39, total: 300 },
			{ year: 2025, rate: 0.12, vacant: 36, total: 300 }
		]
	},
	clusters: {
		type: 'FeatureCollection',
		features: [
			{
				type: 'Feature',
				geometry: { type: 'Polygon', coordinates: [] },
				properties: {
					id: 'c-1',
					name: 'Midtown Test: 5th Ave',
					borough: 'Manhattan',
					total_storefronts: 100,
					vacant_storefronts: 20,
					vacancy_rate: 0.2,
					yoy_change: 0.0,
					center: [-73.98, 40.75],
					bbox: [-73.99, 40.74, -73.97, 40.76]
				}
			},
			{
				type: 'Feature',
				geometry: { type: 'Polygon', coordinates: [] },
				properties: {
					id: 'c-2',
					name: 'Williamsburg Test: Bedford Ave',
					borough: 'Brooklyn',
					total_storefronts: 100,
					vacant_storefronts: 10,
					vacancy_rate: 0.1,
					yoy_change: -0.02,
					center: [-73.96, 40.71],
					bbox: [-73.97, 40.7, -73.95, 40.72]
				}
			},
			{
				type: 'Feature',
				geometry: { type: 'Polygon', coordinates: [] },
				properties: {
					id: 'c-3',
					name: 'Astoria Test: Steinway St',
					borough: 'Queens',
					total_storefronts: 100,
					vacant_storefronts: 6,
					vacancy_rate: 0.06,
					yoy_change: 0.01,
					center: [-73.92, 40.76],
					bbox: [-73.93, 40.75, -73.91, 40.77]
				}
			}
		]
	}
};

const MOCK_PULSE = {
	generatedAt: '2026-12-21T00:00:00Z',
	totals: { clusters: 3, totalBuildings: 16, reopened: 6, closed: 9, redev: 0, filings: 1 },
	byCluster: {
		// Midtown: 5 reopened, 0 closed -> 20 -> 15 vacant (15%), effectiveYoy = -0.05 (moves from stuck to improving!)
		'c-1': { total: 5, reopened: 5, closed: 0, redev: 0, filings: 0, topLabel: 'Cafe', topKind: 'reopened' },
		// Williamsburg: 1 reopened, 1 closed -> unchanged 10 vacant (10%)
		'c-2': { total: 3, reopened: 1, closed: 1, redev: 0, filings: 1, topLabel: 'Bar', topKind: 'reopened' },
		// Astoria: 0 reopened, 8 closed -> 6 -> 14 vacant (14%), effectiveYoy = +0.09 (becomes fastest rising!)
		'c-3': { total: 8, reopened: 0, closed: 8, redev: 0, filings: 0, topLabel: 'Eviction', topKind: 'closed' }
	},
	points: { type: 'FeatureCollection', features: [] }
};

test('computeCurrentCityState rolls up cluster, borough, and citywide live estimates identically', () => {
	const state = computeCurrentCityState(MOCK_CLUSTERS, MOCK_PULSE);

	assert.equal(state.dofYear, 2025);
	assert.equal(state.dofVacant, 36);
	assert.equal(state.reopened, 6);
	assert.equal(state.closed, 9);
	assert.equal(state.currentVacant, 39); // 36 - 6 + 9
	assert.equal(state.netDelta, 3);
	assert.equal(state.netOpenings, -3);
	assert.equal(state.adjusted, true);
	assert.ok(Math.abs(state.currentRate - 0.13) < 1e-9);

	// Cluster-level checks
	assert.equal(state.byCluster['c-1'].currentVacant, 15);
	assert.ok(Math.abs(state.byCluster['c-1'].effectiveYoy - -0.05) < 1e-9);
	assert.equal(state.byCluster['c-3'].currentVacant, 14);
	assert.ok(Math.abs(state.byCluster['c-3'].effectiveYoy - 0.09) < 1e-9);

	// Borough rollup checks
	const mn = state.byBorough.find((b) => b.borough === 'Manhattan');
	const qn = state.byBorough.find((b) => b.borough === 'Queens');
	assert.equal(mn?.currentVacant, 15);
	assert.equal(mn?.netOpenings, 5);
	assert.equal(qn?.currentVacant, 14);
	assert.equal(qn?.netOpenings, -8);

	// Trend breakdown reflects live shifts (c-1 + c-2 improving, c-3 worsening, 0 stuck)
	assert.deepEqual(state.trendBreakdown, { improving: 2, worsening: 1, stuck: 0 });
});

test('selectStarterClusters reflects live-adjusted rates and effective trajectories', () => {
	const state = computeCurrentCityState(MOCK_CLUSTERS, MOCK_PULSE);
	const starters = selectStarterClusters(state, pct, deltaPts);

	const hardest = starters.find((s) => s.label === 'Most empty');
	const rebound = starters.find((s) => s.label === 'Rebound');
	const rising = starters.find((s) => s.label === 'Fastest rising');

	assert.equal(hardest?.cluster.id, 'c-1');
	assert.equal(hardest?.stat, '15%');
	assert.equal(rebound?.cluster.id, 'c-2'); // c-1 already taken by Most empty
	assert.equal(rising?.cluster.id, 'c-3');
	assert.equal(rising?.stat, '↑ 9.0 pts');
});
