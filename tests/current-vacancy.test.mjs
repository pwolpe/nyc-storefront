import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	adjustLotForCurrentTruth,
	adjustSegmentForCurrentTruth,
	isConfirmedOperatingOpening
} from '../src/lib/currentVacancy.ts';

function makeLot(overrides = {}) {
	return {
		id: 'lot-1',
		bbl: '1001070050',
		address: '100 Main St',
		houseNum: '100',
		side: 'A',
		sideLabel: 'North',
		t: 0.5,
		x0: 0,
		x1: 0.2,
		frontFt: 25,
		floors: 5,
		unitsRes: 8,
		yearBuilt: 1920,
		bldgClass: 'C7',
		landUseLabel: 'Mixed Residential & Commercial',
		kind: 'occupied',
		isCorner: false,
		vacantCount: 0,
		occupiedCount: 1,
		clusterId: 'c-1',
		lat: 40.72,
		lng: -73.99,
		storefronts: [
			{
				address: '100 Main St',
				num: '100',
				bbl: '1001070050',
				vacant: false,
				activity: 'Restaurant',
				side: 'North',
				lat: 40.72,
				lng: -73.99
			}
		],
		...overrides
	};
}

test('adjustLotForCurrentTruth flips DOF-vacant storefront to occupied on confirmed reopening or DOHMH/DCWP opening', () => {
	const lot = makeLot({
		kind: 'vacant',
		vacantCount: 1,
		occupiedCount: 0,
		storefronts: [
			{
				address: '100 Main St',
				num: '100',
				bbl: '1001070050',
				vacant: true,
				activity: '',
				side: 'North',
				lat: 40.72,
				lng: -73.99
			}
		]
	});

	const reopened = adjustLotForCurrentTruth(lot, {
		openingsByBbl: {
			'1001070050': {
				label: 'Maman',
				detail: 'First DOHMH health inspection',
				kind: 'opening',
				sources: ['DOHMH'],
				date: '2026-04-10',
				raw: []
			}
		}
	});
	assert.equal(reopened.changed, true);
	assert.equal(reopened.liveStatus, 'reopened');
	assert.equal(reopened.lot.kind, 'occupied');
	assert.equal(reopened.lot.vacantCount, 0);
	assert.equal(reopened.lot.occupiedCount, 1);

	assert.equal(
		isConfirmedOperatingOpening({
			label: 'Buildout',
			detail: 'DOB permit',
			kind: 'opening',
			sources: ['DOB'],
			date: '2026-05-01',
			raw: []
		}),
		false
	);
});

test('adjustLotForCurrentTruth flips DOF-occupied storefront to vacant on City Marshal eviction or closure', () => {
	const single = makeLot({ kind: 'occupied', vacantCount: 0, occupiedCount: 1 });
	const evicted = adjustLotForCurrentTruth(single, {
		closingsByBbl: {
			'1001070050': {
				label: 'Commercial eviction executed',
				detail: 'NYC City Marshal executed commercial lockout on 2026-10-13 (GROUND FLOOR STORE)',
				kind: 'evicted',
				sources: ['MARSHAL'],
				date: '2026-10-13',
				raw: []
			}
		}
	});
	assert.equal(evicted.changed, true);
	assert.equal(evicted.liveStatus, 'evicted');
	assert.equal(evicted.lot.kind, 'vacant');
	assert.equal(evicted.lot.vacantCount, 1);
	assert.equal(evicted.lot.occupiedCount, 0);

	const multi = makeLot({ kind: 'occupied', vacantCount: 0, occupiedCount: 2 });
	const closed = adjustLotForCurrentTruth(multi, {
		liveByBbl: {
			'1001070050': {
				bbl: '1001070050',
				status: 'closed',
				businessName: 'Corner Deli',
				source: 'live_web',
				verifiedAt: '2026-09-01',
				dofYear: 2025
			}
		}
	});
	assert.equal(closed.changed, true);
	assert.equal(closed.liveStatus, 'closed');
	assert.equal(closed.lot.kind, 'mixed');
	assert.equal(closed.lot.vacantCount, 1);
	assert.equal(closed.lot.occupiedCount, 1);
});

test('adjustLotForCurrentTruth keeps DOB-only buildout filings as unconfirmed filings', () => {
	const lot = makeLot({ kind: 'vacant', vacantCount: 1, occupiedCount: 0 });
	const res = adjustLotForCurrentTruth(lot, {
		openingsByBbl: {
			'1001070050': {
				label: 'Interior retail buildout',
				detail: 'DOB alteration permit filed',
				kind: 'buildout',
				sources: ['DOB'],
				date: '2026-05-01',
				raw: []
			}
		}
	});
	assert.equal(res.changed, false);
	assert.equal(res.liveStatus, 'filing');
	assert.equal(res.lot.kind, 'vacant');
	assert.equal(res.lot.vacantCount, 1);
});

test('adjustSegmentForCurrentTruth deduplicates multi-unit BBLs and computes net block vacancy', () => {
	const baseSeg = {
		id: 'seg-1',
		streetSlug: 'main-st',
		streetName: 'Main St',
		between: '1st Ave – 2nd Ave',
		endA: '1st Ave',
		endB: '2nd Ave',
		isHoriz: true,
		rate: 0.25,
		vacant: 1,
		total: 4,
		isDividing: false,
		line: [
			[-73.99, 40.72],
			[-73.98, 40.72]
		]
	};
	const baseDet = {
		...baseSeg,
		sideLabels: ['North', 'South'],
		lengthM: 120,
		dividingClusters: [],
		center: [-73.985, 40.72],
		prevSegId: null,
		prevBetween: null,
		nextSegId: null,
		nextBetween: null,
		storefronts: [
			{ address: '10 Main St', num: '10', bbl: '1000010001', vacant: true, activity: '', side: 'North', lat: 40.72, lng: -73.99 },
			{ address: '12 Main St', num: '12', bbl: '1000010002', vacant: false, activity: 'Bar', side: 'North', lat: 40.72, lng: -73.988 },
			{ address: '12B Main St', num: '12B', bbl: '1000010002', vacant: false, activity: 'Cafe', side: 'North', lat: 40.72, lng: -73.988 },
			{ address: '14 Main St', num: '14', bbl: '1000010003', vacant: false, activity: 'Shop', side: 'South', lat: 40.72, lng: -73.985 }
		]
	};

	const allClear = adjustSegmentForCurrentTruth(baseSeg, baseDet, {
		openingsByBbl: {
			'1000010001': {
				label: 'Bakery',
				detail: 'First DOHMH inspection',
				kind: 'opening',
				sources: ['DOHMH'],
				date: '2026-06-01',
				raw: []
			}
		}
	});
	assert.equal(allClear.vacant, 0);
	assert.equal(allClear.rate, 0);
	assert.equal(allClear.netVacantDelta, -1);
	assert.equal(allClear.adjusted, true);

	const offset = adjustSegmentForCurrentTruth(baseSeg, baseDet, {
		openingsByBbl: {
			'1000010001': {
				label: 'Bakery',
				detail: 'Open',
				kind: 'reopened',
				sources: ['PLACES'],
				date: '2026-06-01',
				raw: []
			}
		},
		closingsByBbl: {
			'1000010002': {
				label: 'Commercial eviction executed',
				detail: 'Marshal lockout',
				kind: 'evicted',
				sources: ['MARSHAL'],
				date: '2026-08-10',
				raw: []
			}
		}
	});
	assert.equal(offset.reopenedCount, 1);
	assert.equal(offset.closedCount, 1);
	assert.equal(offset.evictedCount, 1);
	assert.equal(offset.vacant, 1);
	assert.equal(offset.netVacantDelta, 0);
	assert.equal(offset.topKind, 'evicted');
});

test('static/data/nyc-closings-index.json ships valid vetted commercial evictions and closures', () => {
	const raw = readFileSync(join(process.cwd(), 'static/data/nyc-closings-index.json'), 'utf8');
	const data = JSON.parse(raw);
	const entries = Object.entries(data.byBbl);

	assert.equal(data.count, entries.length);
	assert.ok(entries.length > 200, `expected >200 closings, got ${entries.length}`);
	assert.ok((data.counts?.evicted ?? 0) > 100, 'expected >100 commercial evictions');
	assert.ok((data.counts?.closed ?? 0) > 20, 'expected >20 DOHMH/SLA closures');

	for (const [bbl, sig] of entries) {
		assert.match(bbl, /^[1-5]\d{9}$/);
		assert.ok(sig.kind === 'evicted' || sig.kind === 'closed');
		assert.ok(sig.label.length > 3);
		assert.ok(sig.sources.length > 0);
		assert.doesNotMatch(sig.detail, /\(\s*[2-9]\d{3}\s*\)/);
	}
});
