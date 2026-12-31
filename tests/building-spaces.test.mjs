import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildBriefCacheKey,
	buildBuildingSpaceLedger,
	extractAddressFloorHint,
	extractBuildingFrontages,
	findSpaceForTenant,
	frontageSlugFromAddress,
	matchAddressToFrontage,
	normalizeFrontageAddress,
	resolveFocusedFrontage,
	resolveFocusedTenantScope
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

test('normalizeFrontageAddress collapses NYC compound street spacing and spelling drift', () => {
	const mac1 = normalizeFrontageAddress('89 Mac Dougal St');
	const mac2 = normalizeFrontageAddress('89 Macdougal Street');
	const mac3 = normalizeFrontageAddress('89 McDougal St, New York, NY 10012');
	assert.ok(mac1 && mac2 && mac3);
	assert.equal(mac1.compactKey, mac2.compactKey);
	assert.equal(mac1.compactKey, mac3.compactKey);
	assert.equal(mac1.slug, '89-macdougal-st');
	assert.equal(mac1.display, '89 MacDougal St');
	assert.equal(mac1.fullDisplay, '89 MacDougal Street');

	const stMarks1 = normalizeFrontageAddress('12 Saint Marks Place');
	const stMarks2 = normalizeFrontageAddress('12 St Marks Pl');
	assert.ok(stMarks1 && stMarks2);
	assert.equal(stMarks1.compactKey, stMarks2.compactKey);

	const laGuardia1 = normalizeFrontageAddress('530 La Guardia Pl');
	const laGuardia2 = normalizeFrontageAddress('530 LaGuardia Place');
	assert.ok(laGuardia1 && laGuardia2);
	assert.equal(laGuardia1.compactKey, laGuardia2.compactKey);

	const bleecker1 = normalizeFrontageAddress('188 Bleeker St');
	const bleecker2 = normalizeFrontageAddress('188 Bleecker Street');
	assert.ok(bleecker1 && bleecker2);
	assert.equal(bleecker1.compactKey, bleecker2.compactKey);

	// Duplicate street suffix strings from raw DOF rows (e.g. Semma at 60 Greenwich Ave)
	const dup1 = normalizeFrontageAddress('60 Greenwich Avenue Greenwich Ave');
	const dup2 = normalizeFrontageAddress('60 Greenwich Ave');
	assert.ok(dup1 && dup2);
	assert.equal(dup1.compactKey, dup2.compactKey);
	assert.equal(dup1.display, '60 Greenwich Ave');

	// Space-separated house ranges from raw DOF rows (e.g. Pastis at 52-58 Gansevoort St)
	const spRange = normalizeFrontageAddress('54 56 Gansevoort St');
	assert.ok(spRange);
	assert.equal(spRange.display, '54-56 Gansevoort St');
	assert.deepEqual(spRange.houseRange, [54, 56]);

	assert.equal(extractAddressFloorHint('89 MacDougal St 2nd Floor'), 'upper');
	assert.equal(extractAddressFloorHint('89 MacDougal St Suite 402'), 'upper');
	assert.equal(extractAddressFloorHint('89 MacDougal St Basement'), 'basement');
	assert.equal(extractAddressFloorHint('262 WEST 15TH STREET GROUND FLOOR'), 'ground');
	assert.equal(extractAddressFloorHint('89 MacDougal St'), 'unknown');
});

test('extractBuildingFrontages prunes overlapping DOF sub-ranges on 52-58 Gansevoort St (Pastis)', () => {
	const frontages = extractBuildingFrontages({
		primaryAddress: '52-58 Gansevoort St',
		dofHistory: [
			{
				year: 2025,
				total: 3,
				vacant: 0,
				occupied: 3,
				units: [
					{ address: '52-56 Gansevoort', vacant: false, activity: 'Retail', construction: false, leaseExpiry: null },
					{ address: '54 56 Gansevoort St', vacant: false, activity: 'Food Services', construction: false, leaseExpiry: null },
					{ address: '52 Gansevoort St', vacant: false, activity: 'Retail', construction: false, leaseExpiry: null }
				]
			}
		],
		tenants: [
			{
				name: 'Pastis',
				category: 'French',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2019-06-01',
				lastDate: '2026-04-01',
				inspections: 10,
				address: '54 Gansevoort St'
			}
		]
	});

	const displays = frontages.map((f) => f.display);
	assert.ok(displays.includes('52-58 Gansevoort St'));
	assert.ok(displays.includes('52 Gansevoort St'));
	assert.ok(displays.includes('54 Gansevoort St'));
	assert.ok(!displays.some((d) => /54 56th|52-56|54-56/.test(d)), `unexpected redundant sub-ranges: ${displays.join(', ')}`);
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

test('buildBuildingSpaceLedger cleanly separates 87 MacDougal (Dame) and 89 MacDougal (Mermaid Oyster Bar) on 188 Bleecker St', () => {
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '188 Bleecker Street',
		dofHistory: [
			{
				year: 2025,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '87 Macdougal Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '89 Macdougal Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			},
			{
				year: 2023,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '188 Bleecker Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: '2023-12-31' },
					{ address: '188 Bleecker Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: '2023-12-31' }
				]
			}
		],
		activeTenants: [
			{
				name: 'Mermaid Oyster Bar',
				category: 'Seafood',
				source: 'DINING_OUT',
				status: 'active',
				firstDate: '2021-10-28',
				lastDate: '2026-07-28',
				inspections: 3,
				healthGrade: 'A',
				healthGradeDate: '2026-04-28',
				address: '89 MacDougal St'
			},
			{
				name: 'Dame',
				category: 'Seafood',
				source: 'DINING_OUT',
				status: 'active',
				firstDate: '2024-05-14',
				lastDate: '2026-07-02',
				inspections: 4,
				healthGrade: 'A',
				healthGradeDate: '2026-02-03',
				address: '87 Mac Dougal St'
			}
		],
		formerTenants: [
			{
				name: 'JG Melon',
				category: 'Restaurant (Outdoor Dining Archive)',
				source: 'OPEN_RESTAURANTS',
				status: 'former',
				firstDate: '2020-06-22',
				lastDate: '2020-06-22',
				inspections: 0,
				address: '89 Macdougal Street'
			},
			{
				name: 'Fukurou',
				category: 'Restaurant (SLA Archive)',
				source: 'SLA_ARCHIVE',
				status: 'former',
				firstDate: '2018-04-16',
				lastDate: '2020-04-30',
				inspections: 0,
				address: '87 Macdougal Street'
			},
			{
				name: 'Dla Restaurants',
				category: 'Storefront Business',
				source: 'OATH',
				status: 'former',
				firstDate: '2022-11-05',
				lastDate: '2022-11-05',
				inspections: 0
			}
		]
	});

	assert.equal(ledger.isMultiSpace, true);

	// Legacy hyphenated slug ?space=89-mac-dougal-st resolves cleanly to canonical 89-macdougal-st
	const focused89 = resolveFocusedFrontage(ledger.frontages, '89-mac-dougal-st');
	assert.ok(focused89);
	assert.equal(focused89.slug, '89-macdougal-st');
	assert.equal(focused89.display, '89 MacDougal St');

	const space89 = ledger.spaces.find((s) => s.frontage.slug === '89-macdougal-st');
	const space87 = ledger.spaces.find((s) => s.frontage.slug === '87-macdougal-st');
	assert.ok(space89 && space87);

	// 89 MacDougal ONLY contains Mermaid Oyster Bar + JG Melon (never Dame or Fukurou)
	assert.deepEqual(space89.activeTenants.map((t) => t.name), ['Mermaid Oyster Bar']);
	assert.deepEqual(space89.formerTenants.map((t) => t.name), ['JG Melon']);

	// 87 MacDougal ONLY contains Dame + Fukurou
	assert.deepEqual(space87.activeTenants.map((t) => t.name), ['Dame']);
	assert.deepEqual(space87.formerTenants.map((t) => t.name), ['Fukurou']);

	// Doorway-less OATH tenant lands honestly in lotWideFormer
	assert.deepEqual(ledger.lotWideFormer.map((t) => t.name), ['Dla Restaurants']);

	// Searching ?tenant=Dame or ?tenant=Mermaid Oyster Bar auto-resolves to the exact doorway
	assert.equal(findSpaceForTenant(ledger, 'Dame')?.frontage.slug, '87-macdougal-st');
	assert.equal(findSpaceForTenant(ledger, 'Mermaid Oyster Bar')?.frontage.slug, '89-macdougal-st');
	assert.equal(findSpaceForTenant(ledger, 'Dla Restaurants'), null);
});

test('matchAddressToFrontage handles ranges, letter suffixes, and rejects upper-floor synthetic bays', () => {
	const frontages = extractBuildingFrontages({
		primaryAddress: '188 Bleecker Street',
		dofHistory: [
			{
				year: 2025,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '87 Macdougal Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '89 Macdougal Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			}
		],
		tenants: [
			{
				name: 'Upstairs Studio',
				category: 'Salon',
				source: 'DCWP',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				address: '91 MacDougal St Suite 300'
			},
			{
				name: 'Side Window',
				category: 'Cafe',
				source: 'DOHMH',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				address: '89A MacDougal St'
			}
		]
	});

	// Upper-floor suite and 89A suffix must NOT create synthetic extra frontages
	assert.deepEqual(
		frontages.map((f) => f.slug),
		['188-bleecker-st', '87-macdougal-st', '89-macdougal-st']
	);

	// Letter suffix 89A matches base bay 89
	assert.equal(matchAddressToFrontage('89A MacDougal St', frontages)?.slug, '89-macdougal-st');

	// Range spanning BOTH 87 and 89 returns null (ambiguous / lot-wide) instead of guessing one
	assert.equal(matchAddressToFrontage('87-89 MacDougal St', frontages), null);
});

test('buildBuildingSpaceLedger keeps single-storefront lots non-multi-space', () => {
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '410 West 14th Street',
		dofHistory: [
			{
				year: 2025,
				total: 1,
				vacant: 0,
				occupied: 1,
				units: [
					{ address: '410 West 14th Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			}
		],
		activeTenants: [
			{
				name: 'Single Shop',
				category: 'Restaurant',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2024-01-01',
				lastDate: '2026-01-01',
				inspections: 2,
				address: '410 W 14th St'
			}
		]
	});

	assert.equal(ledger.isMultiSpace, false);
	assert.equal(findSpaceForTenant(ledger, 'Single Shop'), null);
	assert.equal(
		resolveFocusedTenantScope({
			focusedTenant: 'Single Shop',
			ledger,
			latestDofTotal: 1
		}).active,
		false
	);
});

test('resolveFocusedTenantScope activates Tenant Lens for same-address multi-bay lots (79 MacDougal: Dante + Somssi)', () => {
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '79 Mac Dougal Street',
		dofHistory: [
			{
				year: 2025,
				total: 2,
				vacant: 0,
				occupied: 2,
				units: [
					{ address: '79 Macdougal St', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '79 Macdougal St', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			}
		],
		activeTenants: [
			{
				name: 'Dante',
				category: 'Italian',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2020-06-19',
				lastDate: '2026-08-25',
				inspections: 19,
				healthGrade: 'A',
				address: '79-81 MacDougal St',
				addresses: ['79 MacDougal St', '79-81 MacDougal St']
			},
			{
				name: 'Somssi',
				category: 'Food & Drink',
				source: 'DOHMH',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				awaitingInspection: true,
				address: '79 MacDougal St'
			}
		]
	});

	// Both share 79 MacDougal St -> not multi-address, so Tenant Lens handles ?tenant=Somssi
	assert.equal(ledger.isMultiSpace, false);

	const somssiScope = resolveFocusedTenantScope({
		focusedTenant: 'Somssi',
		ledger,
		latestDofTotal: 2
	});
	assert.equal(somssiScope.active, true);
	assert.equal(somssiScope.key, 'somssi');
	assert.equal(somssiScope.displayName, 'Somssi');
	assert.equal(somssiScope.unitCount, 2);
	assert.deepEqual(somssiScope.coTenants.map((t) => t.name), ['Dante']);
	assert.equal(buildBriefCacheKey('1005260028', '', somssiScope.key), '1005260028:tenant:somssi');

	const danteScope = resolveFocusedTenantScope({
		focusedTenant: 'Dante',
		ledger,
		latestDofTotal: 2
	});
	assert.equal(danteScope.active, true);
	assert.equal(danteScope.key, 'dante');
	assert.deepEqual(danteScope.coTenants.map((t) => t.name), ['Somssi']);

	// Empty ?tenant= stays in whole-building lens
	assert.equal(
		resolveFocusedTenantScope({ focusedTenant: '', ledger, latestDofTotal: 2 }).active,
		false
	);
	assert.equal(buildBriefCacheKey('1005260028', '', ''), '1005260028');
	assert.equal(buildBriefCacheKey('1005260025', '89-macdougal-st', ''), '1005260025:space:89-macdougal-st');
});

test('corner lot with 1 active primary tenant and 1 evicted side door allows selecting the primary tenant tab', () => {
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '100 8 Avenue',
		closingSignal: {
			bbl: '1007650001',
			kind: 'evicted',
			label: 'Commercial eviction · 262 W 15th St (Ground Floor)',
			detail: 'NYC City Marshal executed commercial lockout on 2025-11-25',
			date: '2025-11-25',
			sources: ['MARSHAL'],
			raw: [{ src: 'MARSHAL', date: '2025-11-25', text: '262 WEST 15TH STREET GROUND FLOOR' }]
		},
		activeTenants: [
			{
				name: 'Gourmet Deli On 8th Ave',
				category: 'Deli',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2018-01-01',
				lastDate: '2026-04-01',
				inspections: 6,
				address: '100 8th Ave'
			}
		]
	});

	assert.equal(ledger.spaces.length, 2);
	const deliScope = resolveFocusedTenantScope({
		focusedTenant: 'Gourmet Deli On 8th Ave',
		ledger,
		latestDofTotal: 2
	});
	assert.equal(deliScope.active, true);
	assert.equal(deliScope.displayName, 'Gourmet Deli On 8th Ave');
});

test('Queens hyphenated primary address matches its own slug and never fabricates a second frontage', () => {
	const norm = normalizeFrontageAddress('82-15 Roosevelt Ave');
	assert.ok(norm);
	assert.equal(norm.slug, '82-15-roosevelt-ave');
	const frontages = extractBuildingFrontages({ primaryAddress: '82-15 Roosevelt Ave' });
	assert.equal(resolveFocusedFrontage(frontages, '82-15-roosevelt-ave'), null);
});

test('Pastis / 52-58 Gansevoort St: collapses "54 56th", links Pastis Google Place to 54 Gansevoort, discovers 58 Gansevoort, and activates Tenant Lens with ?space=&tenant=', () => {
	// Ordinal space-separated range ("54 56th Gansevoort St") collapses to "54-56 Gansevoort St"
	// without breaking numbered streets like "54 56th St"; trailing bay compass words ("South", "N")
	// after street suffix are stripped so SLA/OATH notes never create phantom frontages.
	assert.equal(normalizeFrontageAddress('54 56th Gansevoort St')?.display, '54-56 Gansevoort St');
	assert.equal(normalizeFrontageAddress('54 56th St')?.display, '54 56th St');
	assert.equal(normalizeFrontageAddress('79 81st MacDougal St South')?.display, '79-81 MacDougal St');
	assert.equal(normalizeFrontageAddress('79 81st MacDougal St N')?.display, '79-81 MacDougal St');

	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '52 Gansevoort Street',
		dofHistory: [
			{
				year: 2024,
				total: 3,
				vacant: 0,
				occupied: 3,
				units: [
					{ address: '52-58 Gansevoort Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '52-58 Gansevoort Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
					{ address: '52-58 Gansevoort Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
				]
			}
		],
		activeTenants: [
			{
				name: 'Pastis',
				category: 'French',
				source: 'DOHMH',
				status: 'active',
				firstDate: '2020-06-19',
				lastDate: '2026-08-27',
				inspections: 7,
				healthGrade: 'A',
				address: '54 Gansevoort St',
				addresses: ['54 Gansevoort St', '52-56 Gansevoort St', '54 56th Gansevoort St', '52 Gansevoort St']
			},
			{
				name: 'AP House New York',
				category: 'Store',
				source: 'GOOGLE_PLACES',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				address: '52 Gansevoort St',
				addresses: ['52 Gansevoort St']
			},
			{
				name: 'Bottega Veneta New York Meatpacking',
				category: 'Store',
				source: 'GOOGLE_PLACES',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 0,
				address: '58 Gansevoort St',
				addresses: ['58 Gansevoort St']
			}
		],
		livePlaces: [
			{
				name: 'Pastis',
				formattedAddress: '52 Gansevoort St, New York, NY 10014, USA',
				businessStatus: 'OPERATIONAL',
				rating: 4.6,
				reviewCount: 3429,
				primaryType: 'Restaurant',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=1'
			},
			{
				name: 'AP House New York',
				formattedAddress: '52 Gansevoort St, New York, NY 10014, USA',
				businessStatus: 'OPERATIONAL',
				rating: 4.1,
				reviewCount: 93,
				primaryType: 'Store',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=2'
			},
			{
				name: 'Bottega Veneta New York Meatpacking',
				formattedAddress: '58 Gansevoort St, New York, NY 10014, USA',
				businessStatus: 'OPERATIONAL',
				rating: 4.3,
				reviewCount: 6,
				primaryType: 'Store',
				isGroundFloorRetail: true,
				mapsUrl: 'https://maps.google.com/?cid=3'
			}
		]
	});

	assert.equal(ledger.isMultiSpace, true);
	const slugs = ledger.frontages.map((f) => f.slug);
	assert.ok(!slugs.includes('54-56th-gansevoort-st'), 'must never spawn phantom 54-56th frontage');
	assert.deepEqual(slugs, ['52-gansevoort-st', '54-gansevoort-st', '58-gansevoort-st']);

	const sp52 = ledger.spaces.find((s) => s.frontage.slug === '52-gansevoort-st');
	const sp54 = ledger.spaces.find((s) => s.frontage.slug === '54-gansevoort-st');
	const sp58 = ledger.spaces.find((s) => s.frontage.slug === '58-gansevoort-st');
	assert.deepEqual(sp52?.activeTenants.map((t) => t.name), ['AP House New York']);
	assert.deepEqual(sp54?.activeTenants.map((t) => t.name), ['Pastis']);
	assert.deepEqual(sp54?.livePlaces.map((p) => p.name), ['Pastis'], 'Pastis Google Place reconciles onto 54 Gansevoort St');
	assert.deepEqual(sp58?.activeTenants.map((t) => t.name), ['Bottega Veneta New York Meatpacking']);

	// Focusing ?space=54-gansevoort-st&tenant=Pastis activates the Tenant Lens cleanly
	const scope = resolveFocusedTenantScope({
		focusedTenant: 'Pastis',
		ledger,
		focusedSpace: sp54,
		latestDofTotal: 3
	});
	assert.equal(scope.active, true);
	assert.equal(scope.displayName, 'Pastis');
	assert.equal(scope.unitCount, 3);
});

test('normalizeFrontageAddress fixes NYC DOF SOURTH typo and collapses 174 180 7TH AVE S range', () => {
	const typo = normalizeFrontageAddress('178 7TH AVENUE SOURTH');
	const clean = normalizeFrontageAddress('178 7th Ave S');
	assert.ok(typo && clean);
	assert.equal(typo.compactKey, clean.compactKey);
	assert.equal(typo.display, '178 7th Ave S');

	const rangeTypo = normalizeFrontageAddress('174 180 7TH AVENUE SOURTH');
	assert.ok(rangeTypo);
	assert.equal(rangeTypo.display, '174-180 7th Ave S');
	assert.equal(rangeTypo.compactStreetKey, clean.compactStreetKey);

	// NYC DOF 20-char truncation on 6th Ave ("323 AVENUE OF THE AMER" == "323 6th Ave")
	const trunc6 = normalizeFrontageAddress('323 AVENUE OF THE AMER');
	const clean6 = normalizeFrontageAddress('323 6th Ave');
	assert.ok(trunc6 && clean6);
	assert.equal(trunc6.compactKey, clean6.compactKey);
});
