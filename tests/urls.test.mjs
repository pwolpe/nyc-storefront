import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
	addressSlug,
	blockHref,
	boroughNameFromBbl,
	buildingHref,
	clusterHref,
	clusterSlug,
	slugifyUrlPart
} from '../src/lib/urls.ts';

test('slugifyUrlPart normalizes punctuation, en-dashes, ampersands, and accents', () => {
	assert.equal(slugifyUrlPart('Hudson St – Greenwich St'), 'hudson-st-to-greenwich-st');
	assert.equal(slugifyUrlPart('West Village: Hudson St & Bleecker St'), 'west-village-hudson-st-and-bleecker-st');
	assert.equal(slugifyUrlPart('Café L’Ami'), 'cafe-l-ami');
});

test('canonical flat URL builders produce cluster-independent URLs', () => {
	assert.equal(
		clusterHref({ id: 'c-187', name: 'West Village: Hudson St & Bleecker St' }),
		'/cluster/west-village-hudson-st-and-bleecker-st'
	);
	assert.equal(clusterHref({ id: 'c-187' }), '/cluster/c-187');

	assert.equal(
		blockHref({
			borough: 'Manhattan',
			streetName: 'Christopher St',
			between: 'Hudson St – Greenwich St'
		}),
		'/block/manhattan/christopher-st/hudson-st-to-greenwich-st'
	);

	assert.equal(
		buildingHref('1006300030', { address: '679 Greenwich St' }),
		'/building/1006300030/679-greenwich-st'
	);
	assert.equal(
		buildingHref('1005870046', {
			address: '19 Commerce St, New York, NY',
			tenant: 'Sushi Nakazawa New York'
		}),
		'/building/1005870046/19-commerce-st?tenant=Sushi+Nakazawa+New+York'
	);
	assert.equal(buildingHref('1006300030', { address: 'BBL 1006300030' }), '/building/1006300030');
	assert.equal(addressSlug('679 Greenwich St, Manhattan'), '679-greenwich-st');
	assert.equal(boroughNameFromBbl('1006300030'), 'Manhattan');
	assert.equal(boroughNameFromBbl('3012340001'), 'Brooklyn');
});

test('every cluster in nyc-clusters.json produces a unique readable slug', () => {
	const data = JSON.parse(
		fs.readFileSync(path.join(process.cwd(), 'static/data/nyc-clusters.json'), 'utf8')
	);
	const seen = new Map();
	for (const f of data.clusters.features) {
		const slug = clusterSlug(f.properties);
		assert.ok(slug && !slug.includes('/'), `invalid cluster slug: ${slug}`);
		assert.equal(
			seen.has(slug),
			false,
			`duplicate cluster slug "${slug}" for ${f.properties.id} and ${seen.get(slug)}`
		);
		seen.set(slug, f.properties.id);
	}
	assert.ok(seen.size >= 340);
});
