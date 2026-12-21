import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	adjustLotForCurrentTruth,
	adjustSegmentForCurrentTruth,
	computePostDofTimelineYears,
	detectPartialMarshalEviction,
	formatMarshalEvictionLabel,
	formatMarshalSpaceLabel,
	getLivePeriodLabels,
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

test('getLivePeriodLabels rolls cleanly from 2026 into 2026-2027 and then 2027 once DOF 2026 lands', () => {
	const dec2026 = getLivePeriodLabels(2025, new Date('2026-12-21T12:00:00Z'));
	assert.equal(dec2026.shortRange, "'26");
	assert.equal(dec2026.fullRange, '2026');

	const feb2027 = getLivePeriodLabels(2025, new Date('2027-02-10T12:00:00Z'));
	assert.equal(feb2027.shortRange, "'26–'27");
	assert.equal(feb2027.fullRange, '2026–2027');

	const aug2027AfterDof = getLivePeriodLabels(2026, new Date('2027-08-01T12:00:00Z'));
	assert.equal(aug2027AfterDof.shortRange, "'27");
	assert.equal(aug2027AfterDof.fullRange, '2027');
});

test('Time Machine asOfYear filtering and computePostDofTimelineYears separate 2026 vs 2027 events', () => {
	const lot26 = makeLot({ id: 'lot-26', bbl: '1001070050', kind: 'vacant', vacantCount: 1, occupiedCount: 0 });
	const lot27 = makeLot({ id: 'lot-27', bbl: '1001070051', kind: 'occupied', vacantCount: 0, occupiedCount: 1 });
	const lotFiling = makeLot({ id: 'lot-f', bbl: '1001070052', kind: 'vacant', vacantCount: 1, occupiedCount: 0 });

	const signals = {
		openingsByBbl: {
			'1001070050': {
				label: 'Cafe 2026',
				detail: 'Reopened in 2026',
				kind: 'reopened',
				sources: ['PLACES'],
				date: '2026-06-15',
				raw: []
			},
			'1001070052': {
				label: 'Buildout permit',
				detail: 'DOB filing',
				kind: 'buildout',
				sources: ['DOB'],
				date: '2026-11-01',
				raw: []
			}
		},
		closingsByBbl: {
			'1001070051': {
				label: 'Commercial eviction executed',
				detail: 'Marshal lockout in 2027',
				kind: 'evicted',
				sources: ['MARSHAL'],
				date: '2027-02-04',
				raw: []
			}
		}
	};

	// In 2026, only 2026 stop exists even if currentYear is 2026
	assert.deepEqual(
		computePostDofTimelineYears({ dofYear: 2025, lots: [lot26, lotFiling], signals, currentYear: 2026 }),
		[2026]
	);
	// Filings-only block still gets a 2026 Est. stop
	assert.deepEqual(
		computePostDofTimelineYears({ dofYear: 2025, lots: [lotFiling], signals, currentYear: 2026 }),
		[2026]
	);
	// Quiet block with zero post-DOF signals gets no artificial Est. stop
	assert.deepEqual(
		computePostDofTimelineYears({ dofYear: 2025, lots: [makeLot({ bbl: '1009990001' })], signals, currentYear: 2027 }),
		[]
	);
	// In 2027 with a 2027 eviction, both [2026, 2027] stops appear!
	assert.deepEqual(
		computePostDofTimelineYears({ dofYear: 2025, lots: [lot26, lot27], signals, currentYear: 2027 }),
		[2026, 2027]
	);

	// Scrubbing to 2026 Est. applies the 2026 reopening, NOT the 2027 eviction
	const lot27In2026 = adjustLotForCurrentTruth(lot27, signals, { asOfYear: 2026, dofYear: 2025 });
	assert.equal(lot27In2026.changed, false);
	assert.equal(lot27In2026.lot.kind, 'occupied');

	// Scrubbing to 2027 Est. applies the 2027 eviction
	const lot27In2027 = adjustLotForCurrentTruth(lot27, signals, { asOfYear: 2027, dofYear: 2025 });
	assert.equal(lot27In2027.changed, true);
	assert.equal(lot27In2027.liveStatus, 'evicted');
	assert.equal(lot27In2027.lot.kind, 'vacant');
});

test('formatMarshalEvictionLabel formats raw Marshal addresses cleanly without guessing tenant names', () => {
	assert.equal(
		formatMarshalSpaceLabel('262 WEST 15TH STREET GROUND FLOOR'),
		'262 W 15th St (Ground Floor)'
	);
	assert.equal(
		formatMarshalEvictionLabel('262 WEST 15TH STREET GROUND FLOOR'),
		'Commercial eviction · 262 W 15th St (Ground Floor)'
	);
	assert.equal(
		formatMarshalSpaceLabel('117-119 EAST 7TH  ST REET (WEST STORE)'),
		'117-119 E 7th St (West Store)'
	);
	assert.equal(
		formatMarshalSpaceLabel('494 EIGHTH AVENUE AKA 264 WEST 35TH ST (STREET LEVEL)'),
		'494 8th Ave / 264 W 35th St (Street Level)'
	);
	assert.equal(
		formatMarshalSpaceLabel('165 NINTH AVENUE PORTION OF GROUND FLOOR AND BASEMENT (.)'),
		'165 9th Ave (Ground Fl Portion)'
	);
	assert.equal(formatMarshalEvictionLabel(''), 'Commercial eviction executed');
});

test('detectPartialMarshalEviction flags side-street and multi-bay lockouts without marking open bodegas closed', () => {
	// 100 8th Ave (open bodega) vs 262 W 15th St (locked-out side-street shop) on corner BBL 1007640071
	const cornerPartial = detectPartialMarshalEviction({
		closingSignal: {
			label: 'Commercial eviction · 262 W 15th St (Ground Floor)',
			detail: 'NYC City Marshal executed commercial lockout on 2025-11-25',
			kind: 'evicted',
			sources: ['MARSHAL'],
			date: '2025-11-25',
			raw: [{ src: 'MARSHAL', date: '2025-11-25', text: '262 WEST 15TH STREET GROUND FLOOR' }]
		},
		buildingAddress: '100 8 Avenue',
		latestDofTotal: 1,
		maxHistoricalDofTotal: 2,
		hasDroppedUnit: true,
		liveOperationalCount: 1,
		activeTenantCount: 1
	});
	assert.equal(cornerPartial.isPartial, true);
	assert.equal(cornerPartial.differentFrontage, true);
	assert.equal(cornerPartial.evictedSpace, '262 W 15th St (Ground Floor)');

	// Single-storefront same-address eviction with no live open retail stays full eviction
	const singleFull = detectPartialMarshalEviction({
		closingSignal: {
			label: 'Commercial eviction · 193 Spring St',
			detail: 'NYC City Marshal executed commercial lockout on 2026-02-13',
			kind: 'evicted',
			sources: ['MARSHAL'],
			date: '2026-02-13',
			raw: [{ src: 'MARSHAL', date: '2026-02-13', text: '193 SPRING STREET' }]
		},
		buildingAddress: '193 Spring Street',
		latestDofTotal: 1,
		maxHistoricalDofTotal: 1,
		hasDroppedUnit: false,
		liveOperationalCount: 0,
		activeTenantCount: 0
	});
	assert.equal(singleFull.isPartial, false);
	assert.equal(singleFull.differentFrontage, false);
});

test('static/data/nyc-closings-index.json never attributes unnamed Marshal evictions to another tenant', () => {
	const raw = readFileSync(join(process.cwd(), 'static/data/nyc-closings-index.json'), 'utf8');
	const parsed = JSON.parse(raw);
	const evictedEntries = Object.entries(parsed.byBbl).filter(([, sig]) => sig.kind === 'evicted');
	assert.ok(evictedEntries.length > 0);
	for (const [bbl, sig] of evictedEntries) {
		assert.match(
			sig.label,
			/^Commercial eviction\b/,
			`BBL ${bbl} Marshal eviction must not guess a business name: got "${sig.label}"`
		);
	}
	assert.equal(
		parsed.byBbl['1007640071']?.label,
		'Commercial eviction · 262 W 15th St (Ground Floor)'
	);
});
