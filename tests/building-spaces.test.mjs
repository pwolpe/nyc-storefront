import test from 'node:test';
import assert from 'node:assert/strict';
import {
	extractBuildingFrontages,
	frontageSlugFromAddress,
	normalizeFrontageAddress,
	resolveFocusedFrontage
} from '../src/lib/buildingSpaces.ts';

test('normalizeFrontageAddress normalizes PLUTO, DOF, GeoSearch, and Marshal variants identically', () => {
	const a = normalizeFrontageAddress('262 W15th Street');
	const b = normalizeFrontageAddress('262 West 15th Street');
	const c = normalizeFrontageAddress('262 WEST 15TH STREET GROUND FLOOR');
	const d = normalizeFrontageAddress('262 WEST 15 STREET, Manhattan, NY, USA');

	assert.ok(a && b && c && d);
	assert.equal(a.slug, '262-w-15th-st');
	assert.equal(a.fullDisplay, '262 West 15th Street');
	assert.equal(a.display, '262 W 15th St');
	assert.equal(b.slug, a.slug);
	assert.equal(c.slug, a.slug);
	assert.equal(d.slug, a.slug);

	const corner = normalizeFrontageAddress('100 8 Avenue');
	const corner2 = normalizeFrontageAddress('100 8th Ave');
	assert.ok(corner && corner2);
	assert.equal(corner.slug, '100-8th-ave');
	assert.equal(corner2.slug, '100-8th-ave');
	assert.equal(corner.fullDisplay, '100 8th Avenue');
	assert.equal(frontageSlugFromAddress('262 West 15th Street'), '262-w-15th-st');
});

test('extractBuildingFrontages discovers corner spaces on 100 8th Ave / 262 W 15th St', () => {
	const frontages = extractBuildingFrontages({
		primaryAddress: '100 8 Avenue',
		dofHistory: [
			{
				year: 2025,
				total: 1,
				vacant: 0,
				occupied: 1,
				units: [{ address: '100 8th Avenue', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }]
			},
			{
				year: 2024,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '262 West 15th Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '100 8th Avenue', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			},
			{
				year: 2020,
				total: 2,
				vacant: 1,
				occupied: 1,
				units: [
					{ address: '262 W15th Street', vacant: true, activity: 'No business reported', construction: false, leaseExpiry: null },
					{ address: '100 8th Ave', vacant: false, activity: 'Food Services', construction: false, leaseExpiry: null }
				]
			}
		],
		closingSignal: {
			label: 'Commercial eviction · 262 W 15th St (Ground Floor)',
			detail: 'NYC City Marshal executed commercial lockout on 2025-11-25',
			kind: 'evicted',
			sources: ['MARSHAL'],
			date: '2025-11-25',
			raw: [{ src: 'MARSHAL', date: '2025-11-25', text: '262 WEST 15TH STREET GROUND FLOOR' }]
		}
	});

	assert.equal(frontages.length, 2);
	assert.equal(frontages[0].slug, '100-8th-ave');
	assert.equal(frontages[0].isPrimary, true);
	assert.equal(frontages[0].hasMarshalEviction, false);

	assert.equal(frontages[1].slug, '262-w-15th-st');
	assert.equal(frontages[1].isPrimary, false);
	assert.equal(frontages[1].fullDisplay, '262 West 15th Street');
	assert.equal(frontages[1].hasMarshalEviction, true);
	assert.deepEqual(frontages[1].dofYearsSeen, [2024, 2020]);

	// Resolving ?space=262-w-15th-st returns the alternate frontage; primary returns null
	const focused = resolveFocusedFrontage(frontages, '262-w-15th-st');
	assert.equal(focused?.fullDisplay, '262 West 15th Street');
	assert.equal(resolveFocusedFrontage(frontages, '100-8th-ave'), null);
	assert.equal(resolveFocusedFrontage(frontages, ''), null);
});
