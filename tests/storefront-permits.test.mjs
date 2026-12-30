import test from 'node:test';
import assert from 'node:assert/strict';
import {
	extractPermitTenantClue,
	formatDobStatusPlain,
	formatPermitFloorPlain,
	formatPermitScope,
	isActiveStorefrontPermit,
	selectActiveStorefrontWork,
	translateDobScopePlain
} from '../src/lib/storefrontPermits.ts';

const NOW = new Date('2026-12-29T18:00:00Z');

test('formatPermitScope converts ALL-CAPS DOB text to clean sentence case and trims boilerplate', () => {
	const raw =
		'EXTERIOR FACADE ALTERATIONS FOR GROUND-FLOOR TENANT: PARTIAL FACADE DEMOLITION; NEW ADA COMPLIANT DOOR AND HVAC LOUVER. NO CHANGE TO USE, OCCUPANCY, OR EGRESS.';
	const out = formatPermitScope(raw);
	assert.equal(
		out,
		'Exterior facade alterations for ground-floor tenant: Partial facade demolition; New ADA compliant door and HVAC louver.'
	);
});

test('extractPermitTenantClue extracts explicit tenant names and rejects engineering parentheticals', () => {
	assert.equal(
		extractPermitTenantClue(
			'Interior renovation to the existing ground-floor restaurant space (La Pecora Bianca), including selective modifications.'
		),
		'La Pecora Bianca'
	);
	assert.equal(
		extractPermitTenantClue('STOREFRONT RENOVATION FOR GROUND FLOOR (BLANK STREET COFFEE) AS PER PLANS'),
		'Blank Street Coffee'
	);
	assert.equal(extractPermitTenantClue('Interior renovation (non-structural) (Alt 2) (GC)'), null);
	assert.equal(extractPermitTenantClue('Filed Facade Alteration (Signage)'), null);
});

test('isActiveStorefrontPermit filters out expired, signed-off, upper-floor, and routine equipment permits', () => {
	// Active ground-floor renovation -> true
	assert.equal(
		isActiveStorefrontPermit(
			{
				date: '2026-08-04',
				expiredDate: '2027-05-09',
				jobType: 'M01418913-I1-GC',
				workType: 'General Construction',
				workOnFloor: 'Ground Floor',
				status: 'Permit Issued',
				description: 'Interior renovation to the existing ground-floor restaurant space (La Pecora Bianca).',
				owner: '119 WEST 3RD STREET REALTY LLC'
			},
			NOW
		),
		true
	);

	// Expired permit -> false
	assert.equal(
		isActiveStorefrontPermit(
			{
				date: '2024-05-02',
				expiredDate: '2025-05-02',
				jobType: 'M01034971-I1-GC',
				workType: 'General Construction',
				workOnFloor: 'Ground Floor',
				status: 'Permit Issued',
				description: 'Proposed window and door replacement for storefront.',
				owner: 'OWNER LLC'
			},
			NOW
		),
		false
	);

	// Signed-Off permit -> false
	assert.equal(
		isActiveStorefrontPermit(
			{
				date: '2026-09-01',
				expiredDate: '2027-09-01',
				jobType: 'M01400001-I1-GC',
				workType: 'General Construction',
				workOnFloor: 'Ground Floor',
				status: 'Signed-Off',
				description: 'Storefront interior renovation.',
				owner: 'OWNER LLC'
			},
			NOW
		),
		false
	);

	// Upper-floor apartment renovation -> false
	assert.equal(
		isActiveStorefrontPermit(
			{
				date: '2026-10-01',
				expiredDate: '2027-10-01',
				jobType: 'M01400002-I1-GC',
				workType: 'General Construction',
				workOnFloor: '4th Floor',
				status: 'Permit Issued',
				description: 'Renovation of kitchen and bathroom in Apt 4B.',
				owner: 'OWNER LLC'
			},
			NOW
		),
		false
	);

	// Sidewalk shed -> false
	assert.equal(
		isActiveStorefrontPermit(
			{
				date: '2026-11-01',
				expiredDate: '2027-11-01',
				jobType: 'M01400003-I1-SH',
				workType: 'Sidewalk Shed',
				workOnFloor: 'Ground Floor',
				status: 'Permit Issued',
				description: 'Installation of temporary heavy duty sidewalk shed.',
				owner: 'OWNER LLC'
			},
			NOW
		),
		false
	);
});

test('selectActiveStorefrontWork bundles trades under same job filing and pairs recent LPC approvals (117 7th Ave S)', () => {
	const permits = [
		{
			date: '2026-11-24',
			expiredDate: '2027-11-24',
			jobType: 'M01471203-I1-GC',
			jobFilingNumber: 'M01471203-I1',
			workType: 'General Construction',
			workOnFloor: 'Ground Floor',
			status: 'Permit Issued',
			description:
				'EXTERIOR FACADE ALTERATIONS FOR GROUND-FLOOR TENANT: NEW CUSTOM SWINGING DOOR AND GLASS STOREFRONT TO MATCH EXISTING.',
			estimatedCost: 45000,
			contractor: 'Sky Construction Mgmt LLC',
			owner: '119 WEST 3RD STREET REALTY LLC',
			ownerName: 'Danny Bensusan',
			permitAddress: '117 7 Avenue South'
		},
		{
			date: '2026-08-04',
			expiredDate: '2027-05-09',
			jobType: 'M01418913-I1-GC',
			jobFilingNumber: 'M01418913-I1',
			workType: 'General Construction',
			workOnFloor: 'Ground Floor',
			status: 'Permit Issued',
			description:
				'Interior renovation to the existing ground-floor restaurant space (La Pecora Bianca), including selective modifications. No change to use, occupancy, or egress.',
			estimatedCost: 85004,
			contractor: 'Sky Construction Mgmt LLC',
			owner: '119 WEST 3RD STREET REALTY LLC',
			ownerName: 'Danny Bensusan',
			permitAddress: '117 7 Avenue South'
		},
		{
			date: '2026-08-06',
			expiredDate: '2027-05-09',
			jobType: 'M01418913-I1-PL',
			jobFilingNumber: 'M01418913-I1',
			workType: 'Plumbing',
			workOnFloor: 'Ground Floor',
			status: 'Permit Issued',
			description:
				'Interior renovation to the existing ground-floor restaurant space (La Pecora Bianca), plumbing modifications.',
			estimatedCost: 85004,
			contractor: 'Sky Construction Mgmt LLC',
			owner: '119 WEST 3RD STREET REALTY LLC',
			ownerName: 'Danny Bensusan',
			permitAddress: '117 7 Avenue South'
		},
		{
			date: '2023-03-24',
			expiredDate: '2024-03-24',
			jobType: 'M00843787-I1-FN',
			jobFilingNumber: 'M00843787-I1',
			workType: 'Construction Fence',
			status: 'Signed-Off',
			description: 'Installation of temporary construction fence.',
			owner: '119 WEST 3RD STREET REALTY LLC'
		}
	];

	const lpcPermits = [
		{
			docket: 'LPC-27-02991',
			date: '2026-09-18',
			issueDate: '2026-10-07',
			workTypes: 'Filing any work, Storefront Infill: Entrance and doors, Interior Alterations',
			permitType: 'Certificate of No Effect',
			applicant: 'Sol Building Consulting Services'
		},
		{
			docket: 'LPC-25-00498',
			date: '2024-07-15',
			issueDate: '2024-07-24',
			workTypes: 'Historic Alteration',
			permitType: 'Withdrawn at Staff Level',
			applicant: 'MariottiStudio'
		}
	];

	const res = selectActiveStorefrontWork(permits, lpcPermits, NOW);
	assert.ok(res);
	assert.equal(res.permits.length, 2, 'bundles GC + Plumbing under same job filing');
	assert.equal(res.permits[0].permitNumber, 'M01471203-I1-GC');
	assert.equal(res.permits[1].permitNumber, 'M01418913-I1-GC');
	assert.deepEqual(res.permits[1].extraTrades, ['Plumbing']);
	assert.equal(res.permits[1].tenantClue, 'La Pecora Bianca');
	assert.equal(res.permits[1].ownerName, 'Danny Bensusan');
	assert.equal(res.totalEstimatedCost, 130004);
	assert.equal(res.latestExpiry, '2027-11-24');
	assert.equal(res.lpcPermits.length, 1);
	assert.equal(res.lpcPermits[0].docket, 'LPC-27-02991');
});

test('selectActiveStorefrontWork handles pending pre-permit DOB NOW filings, Place of Assembly, and architect attribution', () => {
	const permits = [
		{
			date: '2026-11-12',
			expiredDate: null,
			jobType: 'M01501234-I1',
			jobFilingNumber: 'M01501234-I1',
			workType: 'Place of Assembly · General Construction',
			workOnFloor: 'Ground Floor',
			status: 'Under DOB Review',
			description: 'Alteration · Place of Assembly · General Construction (Ground Floor)',
			estimatedCost: 220000,
			architect: 'Susanna Chan, RA · Takfen Architecture',
			owner: '119 WEST 3RD STREET REALTY LLC',
			ownerName: 'Danny Bensusan',
			permitAddress: '117 7 Avenue South',
			isPendingFiling: true
		},
		{
			date: '2025-05-01',
			expiredDate: null,
			jobType: 'M01200000-I1',
			jobFilingNumber: 'M01200000-I1',
			workType: 'General Construction',
			workOnFloor: 'Ground Floor',
			status: 'Under DOB Review',
			description: 'Stale pending filing from over 12 months ago',
			estimatedCost: 50000,
			owner: '119 WEST 3RD STREET REALTY LLC',
			isPendingFiling: true
		}
	];

	const res = selectActiveStorefrontWork(permits, [], NOW);
	assert.ok(res);
	assert.equal(res.permits.length, 1, 'keeps recent pending filing and filters stale >12m filing');
	assert.equal(res.permits[0].isPendingFiling, true);
	assert.equal(res.permits[0].architect, 'Susanna Chan, RA · Takfen Architecture');
	assert.equal(res.latestExpiry, null);
});

test('selectActiveStorefrontWork scopes permits to a specific doorway on multi-bay lots (75–85 Grand St)', () => {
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
		}
	];

	const whole = selectActiveStorefrontWork(permits, [], NOW);
	assert.equal(whole?.permits.length, 2);
	assert.equal(whole?.permits[0].workOnFloor, '1st Floor');
	assert.equal(whole?.permits[0].scope, 'Construction of interior partitions, ceilings, floors, doors and frames.');

	const only79 = selectActiveStorefrontWork(permits, [], NOW, '79 Grand St');
	assert.equal(only79?.permits.length, 1);
	assert.equal(only79?.permits[0].permitAddress, '79 Grand Street');

	const only75 = selectActiveStorefrontWork(permits, [], NOW, '75 Grand St');
	assert.equal(only75, null);
});

test('Plain-English DOB translator & project bundler make cryptic multi-filing jobs intelligible', () => {
	assert.equal(formatPermitFloorPlain('Cellar, Floor Number(s) 001 through 001'), '1st Floor & Cellar');
	assert.equal(formatPermitFloorPlain('Basement/Sub-basement, Floor Number(s) 001 through 001'), '1st Floor & Basement');
	assert.equal(formatPermitFloorPlain('Open Space'), 'Exterior');
	assert.equal(formatDobStatusPlain('Plans approved by NYC DOB; work permit not yet pulled', true), 'Plans approved (permit not yet pulled)');
	assert.equal(
		translateDobScopePlain('Providing pollution control precipitation for existing pizza oven exhaust duct'),
		'Pizza oven exhaust smoke & odor filter'
	);
	assert.equal(
		translateDobScopePlain('HEREBY FILING FOR THE RELOCATION AND INSTALLATION OF PLUMBING FIXTURES. NO CHANGE TO USE OCCUPANCY OR EGRESS.'),
		'Plumbing fixture relocation & new hookups'
	);
	assert.equal(
		translateDobScopePlain('INSTALLATION OF AN ILLUMINATED BUSINESS ACCESSORY SIGN . NO CHANGE IN USE, EGRESS OR OCCUPANCY.'),
		'Illuminated storefront sign installation'
	);

	// Bobwhite Counter: 4 sub-filings under M01436548 collapse into 1 readable $62.5k project
	const bobwhitePermits = [
		{
			date: '2026-12-04',
			expiredDate: null,
			jobType: 'M01436548-P1',
			jobFilingNumber: 'M01436548-P1',
			workType: 'General Construction',
			workOnFloor: 'Cellar, Floor Number(s) 001 through 001',
			status: 'Plans Approved',
			description: 'Filed Cellar, Floor Number(s) 001 through 001 Alteration (General Construction) — Plans approved by NYC DOB; work permit not yet pulled.',
			estimatedCost: 40000,
			owner: '301 W 17 LLC',
			permitAddress: '143 8th Ave',
			isPendingFiling: true
		},
		{
			date: '2026-11-27',
			expiredDate: null,
			jobType: 'M01436548-P3',
			jobFilingNumber: 'M01436548-P3',
			workType: 'Plumbing',
			workOnFloor: 'Cellar, Floor Number(s) 001 through 001',
			status: 'Plans Approved',
			description: 'Filed Cellar, Floor Number(s) 001 through 001 Alteration (Plumbing) — Plans approved by NYC DOB; work permit not yet pulled.',
			estimatedCost: 22500,
			owner: '301 W 17 LLC',
			permitAddress: '143 8th Ave',
			isPendingFiling: true
		},
		{
			date: '2026-10-19',
			expiredDate: '2027-10-19',
			jobType: 'M01436548-I1-GC',
			jobFilingNumber: 'M01436548-I1',
			workType: 'General Construction',
			workOnFloor: 'Cellar, Floor Number(s) 001 through 001',
			status: 'Permit Issued',
			description: 'Interior renovation of an existing commercial space. No changes to use, occupancy, or egress.',
			estimatedCost: 40000,
			owner: '301 W 17 LLC',
			permitAddress: '143 8th Ave',
			isPendingFiling: false
		}
	];
	const bobWork = selectActiveStorefrontWork(bobwhitePermits, [], NOW, '143 8th Ave');
	assert.ok(bobWork);
	assert.equal(bobWork.permits.length, 1);
	assert.equal(bobWork.rawFilingCount, 3);
	assert.equal(bobWork.totalEstimatedCost, 40000);
	assert.match(bobWork.summaryHeadline, /1st Floor & Cellar interior storefront buildout/i);
	assert.match(bobWork.summarySubline, /General Construction permit active/i);
	assert.match(bobWork.summarySubline, /Plumbing plans approved/i);
});
