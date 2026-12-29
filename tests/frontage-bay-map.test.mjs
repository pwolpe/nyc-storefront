import test from 'node:test';
import assert from 'node:assert/strict';
import {
	buildBuildingSpaceLedger,
	extractBuildingFrontages,
	normalizeFrontageAddress
} from '../src/lib/buildingSpaces.ts';
import { selectActiveStorefrontWork } from '../src/lib/storefrontPermits.ts';
import { buildFrontageBayMap } from '../src/lib/frontageBayMap.ts';

const NOW = new Date('2026-12-29T18:00:00Z');

test('normalizeFrontageAddress preserves NYC fractional house numbers (31 1/2 Greene St)', () => {
	const a = normalizeFrontageAddress('31 1/2 Greene Street');
	const b = normalizeFrontageAddress('31½ Greene St');
	assert.ok(a && b);
	assert.equal(a.display, '31½ Greene St');
	assert.equal(a.fullDisplay, '31 1/2 Greene Street');
	assert.equal(a.streetKey, 'greene st');
	assert.equal(a.compactKey, b.compactKey);
});

test('buildFrontageBayMap maps multi-street corner lot with active permits + unassigned partial lease (75–85 Grand / 31½ Greene)', () => {
	const permits = [
		{
			date: '2026-11-30',
			expiredDate: '2027-04-01',
			jobType: 'M01457758-S1-GC',
			jobFilingNumber: 'M01457758-S1',
			workType: 'General Construction',
			workOnFloor: 'Floor Number(s) 1 through 1',
			status: 'Permit Issued',
			description: 'construction of interior partitions, ceilings, floors, doors and frames.',
			estimatedCost: 450000,
			owner: 'GRAND LOFT CORPORATION',
			permitAddress: '31 1/2 Greene Street'
		},
		{
			date: '2026-07-10',
			expiredDate: '2027-07-10',
			jobType: 'M01366158-I1-GC',
			jobFilingNumber: 'M01366158-I1',
			workType: 'General Construction',
			workOnFloor: 'Ground Floor',
			status: 'Permit Issued',
			description: 'Interior renovation to existing commercial tenant space at first floor.',
			estimatedCost: 60000,
			owner: 'GRAND LOFT CORPORATION',
			permitAddress: '79 Grand Street'
		},
		{
			date: '2026-09-21',
			expiredDate: null,
			jobType: 'M00849869-P2',
			jobFilingNumber: 'M00849869-P2',
			workType: 'Signage',
			workOnFloor: 'Facade',
			status: 'Plans Approved (Pre-Permit)',
			description: 'Filed Facade Alteration (Signage) — Plans approved by NYC DOB; work permit not yet pulled.',
			estimatedCost: 1275,
			owner: '',
			permitAddress: '81 Grand Street',
			isPendingFiling: true
		}
	];

	const dofHistory = [
		{
			year: 2025,
			total: 5,
			vacant: 0,
			occupied: 5,
			units: [
				{ address: '75 Grand Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
				{ address: '79 Grand Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
				{ address: '81 Grand Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
				{ address: '83 Grand Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null },
				{ address: '85 Grand Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }
			]
		}
	];

	const activeTenants = [
		{
			name: 'Hästens',
			category: 'Furniture Store',
			source: 'GOOGLE_PLACES',
			status: 'active',
			firstDate: null,
			lastDate: null,
			inspections: 0,
			address: '75 Grand St'
		}
	];

	const work = selectActiveStorefrontWork(permits, [], NOW);
	const permitAddrs = (work?.permits ?? []).map((p) => p.permitAddress);
	const frontages = extractBuildingFrontages({
		primaryAddress: '75 Grand Street',
		dofHistory,
		tenants: activeTenants,
		permitAddresses: permitAddrs
	});
	const ledger = buildBuildingSpaceLedger({
		primaryAddress: '75 Grand Street',
		dofHistory,
		activeTenants,
		permitAddresses: permitAddrs
	});

	const model = buildFrontageBayMap({
		primaryAddress: '75 Grand Street',
		frontages,
		spaceLedger: ledger,
		activePermits: work?.permits ?? [],
		activeListing: {
			status: 'for_lease',
			address: '75 Grand St',
			groundSqft: 3986,
			totalSqft: 3986,
			broker: 'LoopNet',
			listingType: 'direct_lease'
		},
		retailAreaSqft: 14194,
		lotFrontFt: 160,
		lotDepthFt: 96
	});

	assert.ok(model);
	assert.equal(model.totalDoorways, 6);
	assert.equal(model.streetCount, 2);
	assert.equal(model.streetGroups[0].streetLabel, 'Grand St');
	assert.equal(model.streetGroups[0].roleLabel, 'Main frontage');
	assert.deepEqual(
		model.streetGroups[0].bays.map((b) => b.doorLabel),
		['75 Grand', '79 Grand', '81 Grand', '83 Grand', '85 Grand']
	);
	assert.equal(model.streetGroups[0].bays[0].statusLine, 'Hästens');
	assert.equal(model.streetGroups[0].bays[1].statusLine, '$60k buildout');
	assert.equal(model.streetGroups[0].bays[2].statusLine, 'Sign plans');

	assert.equal(model.streetGroups[1].streetLabel, 'Greene St');
	assert.equal(model.streetGroups[1].roleLabel, 'Corner / side doorway');
	assert.equal(model.streetGroups[1].bays[0].doorLabel, '31½ Greene');
	assert.equal(model.streetGroups[1].bays[0].statusLine, '$450k buildout');

	assert.ok(model.lotWideListing, 'partial listing on 5-bay lot stays honestly in lot-wide strip');
	assert.equal(model.lotWideListing.label, 'For Lease · 3,986 of 14,194 SF');
});

test('buildFrontageBayMap stays silent (returns null) on normal single-storefront buildings', () => {
	const dofHistory = [
		{
			year: 2025,
			total: 1,
			vacant: 0,
			occupied: 1,
			units: [{ address: '306 West 13 Street', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }]
		}
	];
	const frontages = extractBuildingFrontages({ primaryAddress: '306 West 13 Street', dofHistory });
	const ledger = buildBuildingSpaceLedger({ primaryAddress: '306 West 13 Street', dofHistory });

	const model = buildFrontageBayMap({
		primaryAddress: '306 West 13 Street',
		frontages,
		spaceLedger: ledger
	});
	assert.equal(model, null);
});

test('extractBuildingFrontages merges suffix-less and Ave/Ave-S duplicates on the same lot', () => {
	const f1 = extractBuildingFrontages({
		primaryAddress: '306 West 13 Street',
		dofHistory: [
			{
				year: 2025,
				total: 1,
				vacant: 0,
				occupied: 1,
				units: [{ address: '306 WEST 13', vacant: false, activity: 'Commercial', construction: false, leaseExpiry: null }]
			}
		]
	});
	assert.equal(f1.length, 1);
	assert.equal(f1[0].display, '306 W 13th St');

	const f2 = extractBuildingFrontages({
		primaryAddress: '115 7 Avenue South',
		tenants: [
			{
				name: 'Ficuzza',
				category: 'Restaurant',
				source: 'DOHMH',
				status: 'active',
				firstDate: null,
				lastDate: null,
				inspections: 1,
				address: '117 7TH AVE'
			}
		],
		permitAddresses: ['117 7 Avenue South']
	});
	assert.equal(f2.length, 2);
	assert.deepEqual(
		f2.map((x) => x.display),
		['115 7th Ave S', '117 7th Ave S']
	);
});
