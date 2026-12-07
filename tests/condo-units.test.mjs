import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { byUnit } = JSON.parse(readFileSync('static/data/nyc-condo-units.json', 'utf8'));

test('condo units index maps storefront unit lots to their own billing lot', () => {
	assert.ok(Object.keys(byUnit).length > 2000, 'index should cover the citywide condo storefront units');
	for (const [unit, billing] of Object.entries(byUnit)) {
		assert.match(unit, /^[1-5]\d{9}$/);
		assert.match(billing, /^[1-5]\d{9}$/);
		assert.ok(Number(billing.slice(6)) >= 7500, `${billing} is a condo billing lot`);
	}
});

test('221 W 14th St store belongs to its own condo, not 214 W 15th St behind it', () => {
	assert.equal(byUnit['1007641101'], '1007647502');
	assert.ok(!Object.values(byUnit).includes('1007647505'), '214 W 15th St (1007647505) has no storefront unit');
});

test('through-block and corner condo stores resolve to the owning condo', () => {
	assert.equal(byUnit['1017741202'], '1017747501'); // 158 E 126th St store of 159 E 125th St
	assert.equal(byUnit['1012371001'], '1012377501'); // 251 W 89th St store of 2421 Broadway
});
