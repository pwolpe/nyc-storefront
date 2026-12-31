import assert from 'node:assert/strict';
import test from 'node:test';

import { formatMailingAddress } from '../src/lib/format.ts';

test('formatMailingAddress preserves out-of-state NYS DOS addresses (e.g. Birley Propco LLC in Miami, FL)', () => {
	assert.equal(
		formatMailingAddress({
			street: '1001 south miami avenue',
			city: 'MIAMI',
			state: 'FL',
			zip: '33130'
		}),
		'1001 South Miami Avenue, Miami, FL 33130'
	);
});

test('formatMailingAddress preserves all 2-letter US state codes and never fabricates NY when omitted', () => {
	assert.equal(
		formatMailingAddress({
			houseNumber: '500',
			street: 'CAPITOL MALL',
			city: 'SACRAMENTO',
			state: 'CA',
			zip: '95814-4794'
		}),
		'500 Capitol Mall, Sacramento, CA 95814'
	);

	assert.equal(
		formatMailingAddress({
			street: '1209 ORANGE STREET',
			city: 'WILMINGTON',
			state: 'DE',
			zip: '19801'
		}),
		'1209 Orange Street, Wilmington, DE 19801'
	);

	assert.equal(
		formatMailingAddress({
			street: '1001 south miami avenue',
			city: 'MIAMI',
			state: null,
			zip: '33130'
		}),
		'1001 South Miami Avenue, Miami 33130'
	);
});

test('formatMailingAddress handles address_2, compass directionals, ordinals, and C/O lines', () => {
	assert.equal(
		formatMailingAddress({
			street: '3323 NE 163rd Street',
			street2: 'Suite 402',
			city: 'North Miami Beach',
			state: 'FL',
			zip: '33160'
		}),
		'3323 NE 163rd Street, Suite 402, North Miami Beach, FL 33160'
	);

	assert.equal(
		formatMailingAddress({
			street: 'C/O LISA PODWIRNY',
			street2: '2399 SE BELVEDERE ST',
			city: 'PORT SAINT LUCIE',
			state: 'FL',
			zip: '34984'
		}),
		'C/O Lisa Podwirny, 2399 SE Belvedere St, Port Saint Lucie, FL 34984'
	);

	assert.equal(
		formatMailingAddress({
			houseNumber: '1185',
			street: '6TH AVENUE',
			city: 'NEW YORK',
			state: 'NY',
			zip: '10036'
		}),
		'1185 6th Avenue, New York, NY 10036'
	);

	assert.equal(formatMailingAddress({}), null);
});
