import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildStackingPlan,
	classifyUnitCategory,
	estimateAnnualPropertyTax,
	extractAptFromSalesRow,
	isEntityOwnerName,
	isRealGroundFloorPlace,
	parseFloorAndLine
} from '../src/lib/stackingPlan.ts';

test('parseFloorAndLine handles standard NYC apts, penthouses, numeric floors, and retail', () => {
	const a4 = parseFloorAndLine('4A', 'residential', 8);
	assert.equal(a4.floorKey, '4');
	assert.equal(a4.lineKey, 'A');
	assert.equal(a4.floorOrder, 4);

	const ph1 = parseFloorAndLine('PH1', 'residential', 8);
	assert.equal(ph1.floorKey, 'PH');
	assert.equal(ph1.lineKey, '1');
	assert.equal(ph1.floorOrder, 999);

	const n1405 = parseFloorAndLine('1405', 'residential', 20);
	assert.equal(n1405.floorKey, '14');
	assert.equal(n1405.lineKey, '05');

	const ret = parseFloorAndLine('RET', 'retail', 5);
	assert.equal(ret.floorKey, 'COM');
	assert.equal(ret.floorOrder, 0);
});

test('extractAptFromSalesRow extracts co-op apt from trailing address comma', () => {
	assert.equal(extractAptFromSalesRow('', '458 WEST 20TH STREET, 2A'), '2A');
	assert.equal(extractAptFromSalesRow('3C', '422 WEST 20TH STREET, 3C'), '3C');
	assert.equal(extractAptFromSalesRow('', '406 WEST 20TH STREET'), '');
});

test('estimateAnnualPropertyTax applies NYC tax class rates cleanly', () => {
	assert.equal(estimateAnnualPropertyTax(212484, '1'), 42677);
	assert.equal(estimateAnnualPropertyTax(975400, '2'), 121925);
	assert.equal(estimateAnnualPropertyTax(100000, '4'), 10762);
	assert.equal(estimateAnnualPropertyTax(0, '2'), null);
});

test('isEntityOwnerName distinguishes LLCs and trusts from individuals', () => {
	assert.equal(isEntityOwnerName('Sp-Creh 19 Highline LLC'), true);
	assert.equal(isEntityOwnerName('458 West 20th Street Owners Inc.'), true);
	assert.equal(isEntityOwnerName('Carr, Sharon A'), false);
});

test('buildStackingPlan keeps penthouse flexible while aligning standard floor lines', () => {
	const mkUnit = (unitNumber, cat = 'residential') => {
		const p = parseFloorAndLine(unitNumber, cat, 6);
		return {
			id: unitNumber,
			unitNumber,
			lot: '1001',
			unitBbl: null,
			floorKey: p.floorKey,
			floorOrder: p.floorOrder,
			lineKey: p.lineKey,
			category: cat,
			bldgClass: 'R4',
			sqft: 900,
			commonInterestPct: 10,
			owner: 'Owner',
			isEntityOwner: false,
			marketValue: 500000,
			taxableValue: 200000,
			estAnnualTax: 25000,
			estMonthlyTax: 2083,
			lastSalePrice: 1200000,
			lastSaleDate: '2025-05-01',
			lastSalePsf: 1333,
			sales: []
		};
	};

	const plan = buildStackingPlan([
		mkUnit('RET', 'retail'),
		mkUnit('1A'),
		mkUnit('1B'),
		mkUnit('2A'),
		mkUnit('2B'),
		mkUnit('PH1')
	]);

	assert.equal(plan.hasStructuredGrid, true);
	assert.deepEqual(plan.lines, ['A', 'B']);
	assert.deepEqual(
		plan.floors.map((f) => f.floorKey),
		['PH', '2', '1', 'COM']
	);
	assert.equal(classifyUnitCategory('RK', 'RET', 'C'), 'retail');
});

test('isRealGroundFloorPlace filters Citi Bike, ATMs, restrooms, upper-floor offices, and non-NYC spam', () => {
	const mk = (name, reviewCount = 0, primaryType = 'bar') => ({
		name,
		businessStatus: 'OPERATIONAL',
		rating: reviewCount > 0 ? 4.5 : null,
		reviewCount,
		primaryType,
		isGroundFloorRetail: true,
		mapsUrl: null
	});
	// Real ground-floor retail kept
	assert.equal(isRealGroundFloorPlace(mk('The Celly', 34, 'Bar')), true);
	assert.equal(isRealGroundFloorPlace(mk('Bar Lento New York', 45, 'Bar')), true);
	assert.equal(isRealGroundFloorPlace(mk('Rough Trade Records', 500, 'Record Store')), true);
	assert.equal(isRealGroundFloorPlace(mk('Capital One Café', 120, 'Cafe')), true);
	// Infrastructure, restrooms, in-store kiosks, and non-NYC spam rejected
	assert.equal(isRealGroundFloorPlace(mk('Citi Bike: W 29 St & 9 Ave', 5, 'Services')), false);
	assert.equal(isRealGroundFloorPlace(mk('SealmaxxPlus of Greater St. Louis', 0, null)), false);
	assert.equal(isRealGroundFloorPlace(mk('Bitcoin ATM', 2, 'ATM')), false);
	assert.equal(isRealGroundFloorPlace(mk('MoneyGram', 2, 'Banking and Finance')), false);
	assert.equal(isRealGroundFloorPlace(mk('Western Union', 4, 'Banking and Finance')), false);
	assert.equal(isRealGroundFloorPlace(mk('Coinstar', 3, 'Services')), false);
	assert.equal(isRealGroundFloorPlace(mk('23rd Street Lawn and Seating Steps', 0, 'Tourist Attraction')), false);
	assert.equal(isRealGroundFloorPlace(mk('Pryce Le Studio', 0, 'Art Studio')), false);
	assert.equal(isRealGroundFloorPlace(mk('Apartment 1287: Chelsea - Studio Apartment', 0, 'Lodging')), false);
	assert.equal(isRealGroundFloorPlace(mk('Bathroom', 1, 'Public Bathroom')), false);
	assert.equal(isRealGroundFloorPlace(mk('Bathroom', 0, null)), false);
	// Upper-floor corporate / media / music offices rejected when not explicit retail
	assert.equal(isRealGroundFloorPlace(mk('Tommy Boy Music', 7, 'Services')), false);
	assert.equal(isRealGroundFloorPlace(mk('Disinformation Co Ltd', 1, null)), false);
	assert.equal(isRealGroundFloorPlace(mk('Proove Accountable Media', 0, 'Services')), false);
	assert.equal(isRealGroundFloorPlace(mk('audiolab', 0, 'Services')), false);
	// Dispatch / moving services pinned at residential/mixed buildings rejected
	assert.equal(isRealGroundFloorPlace(mk('Man With A Van NYC', 123, 'Mover')), false);
});

test('static/data/nyc-rentstab.json ships 45k+ NYC buildings with 2018-2024 counts', async () => {
	const fs = await import('node:fs');
	const raw = JSON.parse(fs.readFileSync('static/data/nyc-rentstab.json', 'utf8'));
	assert.ok(raw.count > 45000);
	assert.deepEqual(raw.years, [2018, 2019, 2020, 2021, 2022, 2023, 2024]);
	const sampleKey = Object.keys(raw.byBbl)[0];
	assert.match(sampleKey, /^[1-5]\d{9}$/);
	assert.equal(raw.byBbl[sampleKey].length, 7);
});
