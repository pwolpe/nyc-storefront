import test from 'node:test';
import assert from 'node:assert/strict';
import {
	angularDiffDeg,
	computeAlternateProbePoints,
	computeCompassBearing,
	computeFacadeAimPoint,
	computeParcelEdgeProbePoint,
	distanceToParcelMeters,
	formatStreetViewAddress,
	isGoogleCapturedPano,
	selectAlternateStreetViewCandidates,
	selectBestKartaViewImage,
	selectBestMapillaryImage,
	selectBestStreetViewCandidate,
	shouldSkipAddressGeocode,
	VALID_STREET_VIEW_PANO_RE
} from '../src/lib/streetView.ts';
import { streetViewUrl } from '../src/lib/format.ts';

// Exact MapPLUTO polygon for Greeley Square Park (BBL 1008340001)
const GREELEY_SQUARE_POLYGON = {
	type: 'Polygon',
	coordinates: [
		[
			[-73.988277, 40.748412],
			[-73.9885, 40.748506],
			[-73.988183, 40.748942],
			[-73.988277, 40.748412]
		]
	]
};

test('shouldSkipAddressGeocode flags parks, vacant land, and missing/BBL addresses', () => {
	assert.equal(
		shouldSkipAddressGeocode({
			address: '894 Avenue Of The Americas',
			bldgClass: 'Q1',
			landUse: '09',
			landUseLabel: 'Open Space & Recreation'
		}),
		true
	);
	assert.equal(
		shouldSkipAddressGeocode({ address: 'BBL 1008340001', bldgClass: 'K1', landUse: '5' }),
		true
	);
	assert.equal(
		shouldSkipAddressGeocode({ address: '1260 Broadway', bldgClass: 'O4', landUse: '5' }),
		false
	);
});

test('Greeley Square Park (1008340001) rejects off-block 894 6th Ave Dunkin pano and aims at park', () => {
	// Simulated Google metadata for "894 Avenue Of The Americas" landing south of W 32nd St
	const wrongAddrMeta = {
		status: 'OK',
		pano_id: 'WRONG_DUNKIN_PANO_894_6TH',
		date: '2026-04',
		copyright: '© Google',
		location: { lat: 40.74816, lng: -73.98862 }
	};
	// Simulated Google metadata for parcel coordinates right on W 32nd St / Broadway edge of Greeley Sq
	const parkMeta = {
		status: 'OK',
		pano_id: 'RIGHT_GREELEY_PARK_PANO',
		date: '2026-04',
		copyright: '© Google',
		location: { lat: 40.74837, lng: -73.98836 }
	};

	const distWrong = distanceToParcelMeters(
		wrongAddrMeta.location.lat,
		wrongAddrMeta.location.lng,
		GREELEY_SQUARE_POLYGON
	);
	const distRight = distanceToParcelMeters(
		parkMeta.location.lat,
		parkMeta.location.lng,
		GREELEY_SQUARE_POLYGON
	);
	assert.ok(distWrong > 30, `expected off-block Dunkin pano >30m away, got ${distWrong.toFixed(1)}m`);
	assert.ok(distRight < 15, `expected park pano <15m away, got ${distRight.toFixed(1)}m`);

	// Even if bldgClass weren't Q1, distance check alone must reject the off-block address pano!
	const resNoClass = selectBestStreetViewCandidate({
		addressMeta: wrongAddrMeta,
		parcelMeta: parkMeta,
		parcelGeometry: GREELEY_SQUARE_POLYGON,
		lat: 40.7486109,
		lng: -73.988321,
		bldgClass: 'K1',
		landUse: '5',
		floors: 2
	});
	assert.equal(resNoClass.available, true);
	assert.equal(resNoClass.panoId, 'RIGHT_GREELEY_PARK_PANO');
	assert.equal(resNoClass.source, 'parcel');
	assert.ok(resNoClass.heading !== null && (resNoClass.heading >= 320 || resNoClass.heading <= 40),
		`expected heading roughly north into park, got ${resNoClass.heading}`);

	// With real Q1 park class, pitch is level (0)
	const resPark = selectBestStreetViewCandidate({
		addressMeta: wrongAddrMeta,
		parcelMeta: parkMeta,
		parcelGeometry: GREELEY_SQUARE_POLYGON,
		lat: 40.7486109,
		lng: -73.988321,
		bldgClass: 'Q1',
		landUse: '9',
		landUseLabel: 'Open Space & Recreation',
		floors: null
	});
	assert.equal(resPark.panoId, 'RIGHT_GREELEY_PARK_PANO');
	assert.equal(resPark.pitch, 0);
});

test('computeFacadeAimPoint targets the building front wall instead of deep centroid on narrow NYC lots', () => {
	// Narrow 6m-wide x 30m-deep lot on the east side of an avenue running N-S
	const baseLat = 40.74;
	const baseLng = -73.99;
	const kx = 111320 * Math.cos((baseLat * Math.PI) / 180);
	const ky = 111320;
	const pt = (xM, yM) => [baseLng + xM / kx, baseLat + yM / ky];
	const narrowLot = {
		type: 'Polygon',
		coordinates: [[pt(0, -3), pt(30, -3), pt(30, 3), pt(0, 3), pt(0, -3)]]
	};

	// Street View car is 10m west in the street and 10m north of the building center
	const camLng = baseLng - 10 / kx;
	const camLat = baseLat + 10 / ky;

	const aim = computeFacadeAimPoint(camLat, camLng, narrowLot, baseLat, baseLng + 15 / kx);
	assert.ok(aim);
	// Front edge midpoint is at (x=0, y=0) -> bearing from (-10, +10) to (0, 0) is ~135° (SE)
	const bearing = computeCompassBearing(camLat, camLng, aim.lat, aim.lng);
	assert.ok(
		Math.abs(bearing - 135) < 2,
		`expected ~135° bearing straight at front facade midpoint, got ${bearing}°`
	);
});

test('selectBestStreetViewCandidate prefers official Google pano over third-party photosphere', () => {
	const lot = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.99, 40.74],
				[-73.9897, 40.74],
				[-73.9897, 40.7401],
				[-73.99, 40.7401],
				[-73.99, 40.74]
			]
		]
	};

	const userPhoto = {
		status: 'OK',
		pano_id: 'USER_PHOTOSPHERE_123',
		date: '2025-07',
		copyright: '© Random Photographer',
		location: { lat: 40.74005, lng: -73.9901 }
	};
	const googlePano = {
		status: 'OK',
		pano_id: 'OFFICIAL_GOOGLE_456',
		date: '2025-10',
		copyright: '© Google',
		location: { lat: 40.74005, lng: -73.99015 }
	};

	assert.equal(isGoogleCapturedPano(userPhoto.copyright), false);
	assert.equal(isGoogleCapturedPano(googlePano.copyright), true);

	const res = selectBestStreetViewCandidate({
		addressMeta: userPhoto,
		parcelMeta: googlePano,
		parcelGeometry: lot,
		lat: 40.74005,
		lng: -73.98985,
		bldgClass: 'K4',
		floors: 5
	});
	assert.equal(res.panoId, 'OFFICIAL_GOOGLE_456');
	assert.equal(res.source, 'parcel');
	assert.equal(res.pitch, 3);
	// Camera is west of the lot -> heading should be ~90° (due East)
	assert.ok(res.heading !== null && Math.abs(res.heading - 90) < 3, `expected ~90°, got ${res.heading}`);
});

test('selectBestStreetViewCandidate keeps valid address pano for normal buildings and computes heading', () => {
	const lot = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.99, 40.74],
				[-73.9897, 40.74],
				[-73.9897, 40.7401],
				[-73.99, 40.7401],
				[-73.99, 40.74]
			]
		]
	};

	const addrMeta = {
		status: 'OK',
		pano_id: 'ADDR_FRONTAGE_PANO',
		date: '2026-05',
		copyright: '© Google',
		location: { lat: 40.74005, lng: -73.99012 }
	};
	const coordMeta = {
		status: 'OK',
		pano_id: 'SIDE_STREET_PANO',
		date: '2026-05',
		copyright: '© Google',
		location: { lat: 40.73992, lng: -73.98985 }
	};

	const res = selectBestStreetViewCandidate({
		addressMeta: addrMeta,
		parcelMeta: coordMeta,
		parcelGeometry: lot,
		lat: 40.74005,
		lng: -73.98985,
		bldgClass: 'O4',
		floors: 12
	});
	assert.equal(res.panoId, 'ADDR_FRONTAGE_PANO');
	assert.equal(res.source, 'address');
	assert.equal(res.pitch, 5);
});

test('computeParcelEdgeProbePoint steps 10m outside the parcel polygon', () => {
	const probe = computeParcelEdgeProbePoint(GREELEY_SQUARE_POLYGON, 40.7486109, -73.988321);
	assert.ok(probe);
	const dist = distanceToParcelMeters(probe.lat, probe.lng, GREELEY_SQUARE_POLYGON);
	assert.ok(dist >= 8 && dist <= 12, `expected probe ~10m outside parcel, got ${dist.toFixed(1)}m`);
});

test('formatStreetViewAddress includes ZIP code when present and streetViewUrl embeds pano & heading', () => {
	assert.equal(
		formatStreetViewAddress('1260 Broadway', 'Manhattan', '10001'),
		'1260 Broadway, Manhattan, NY 10001'
	);
	assert.equal(formatStreetViewAddress('1260 Broadway', 'Manhattan', ''), '1260 Broadway, Manhattan, NY');

	const url = streetViewUrl(40.74861, -73.98832, {
		panoId: 'TEST_PANO_ID',
		heading: 12.4,
		pitch: 0,
		cameraLat: 40.74837,
		cameraLng: -73.98836
	});
	assert.ok(url.includes('pano=TEST_PANO_ID'));
	assert.ok(url.includes('heading=12.4'));
	assert.ok(url.includes('pitch=0'));
	assert.ok(url.includes('viewpoint=40.74837%2C-73.98836'));
});

test('computeAlternateProbePoints generates down-block offsets and multi-side probes around Greeley Square Park', () => {
	const probes = computeAlternateProbePoints({
		parcelGeometry: GREELEY_SQUARE_POLYGON,
		cameraLat: 40.74837,
		cameraLng: -73.98836,
		lat: 40.7486109,
		lng: -73.988321
	});
	assert.ok(probes.length >= 4 && probes.length <= 5, `expected 4-5 probes, got ${probes.length}`);
	assert.ok(probes.some((p) => p.kind === 'offset'), 'includes down-block lateral offsets');
	assert.ok(probes.some((p) => p.kind === 'side'), 'includes alternate parcel side probes');
});

test('selectAlternateStreetViewCandidates deduplicates primary/near-duplicate panos and picks distinct angles', () => {
	const primaryLat = 40.74837;
	const primaryLng = -73.98836;
	const res = selectAlternateStreetViewCandidates({
		primaryPanoId: 'PRIMARY_SOUTH_PANO',
		primaryCameraLat: primaryLat,
		primaryCameraLng: primaryLng,
		primaryHeading: 355,
		parcelGeometry: GREELEY_SQUARE_POLYGON,
		lat: 40.7486109,
		lng: -73.988321,
		pitch: 0,
		candidates: [
			// Duplicate of primary pano -> must drop
			{
				kind: 'offset',
				meta: {
					status: 'OK',
					pano_id: 'PRIMARY_SOUTH_PANO',
					date: '2026-04',
					copyright: '© Google',
					location: { lat: primaryLat, lng: primaryLng }
				}
			},
			// Near-identical spot 2m away with nearly same heading -> must drop
			{
				kind: 'offset',
				meta: {
					status: 'OK',
					pano_id: 'TOO_CLOSE_PANO',
					date: '2026-04',
					copyright: '© Google',
					location: { lat: primaryLat, lng: primaryLng + 0.00002 }
				}
			},
			// Way too far (>42m) -> must drop
			{
				kind: 'side',
				meta: {
					status: 'OK',
					pano_id: 'FAR_AWAY_PANO',
					date: '2026-04',
					copyright: '© Google',
					location: { lat: 40.7478, lng: -73.9889 }
				}
			},
			// Valid Broadway (East side) pano looking West into Greeley Square Park
			{
				kind: 'side',
				meta: {
					status: 'OK',
					pano_id: 'BROADWAY_EAST_PANO',
					date: '2026-04',
					copyright: '© Google',
					location: { lat: 40.74868, lng: -73.9881 }
				}
			},
			// Valid 6th Ave (West side) pano looking East into Greeley Square Park
			{
				kind: 'side',
				meta: {
					status: 'OK',
					pano_id: 'SIXTH_AVE_WEST_PANO',
					date: '2026-03',
					copyright: '© Google',
					location: { lat: 40.74872, lng: -73.98848 }
				}
			}
		]
	});

	assert.equal(res.length, 2);
	const ids = res.map((a) => a.panoId);
	assert.ok(ids.includes('BROADWAY_EAST_PANO'));
	assert.ok(ids.includes('SIXTH_AVE_WEST_PANO'));
	assert.ok(!ids.includes('PRIMARY_SOUTH_PANO'));
	assert.ok(!ids.includes('TOO_CLOSE_PANO'));
	assert.ok(!ids.includes('FAR_AWAY_PANO'));

	const east = res.find((a) => a.panoId === 'BROADWAY_EAST_PANO');
	assert.ok(east && east.heading != null && east.heading >= 230 && east.heading <= 310,
		`expected Broadway pano looking West, got ${east?.heading}`);
	assert.equal(east?.pitch, 0);
});

test('selectBestMapillaryImage rejects 360 panos and dashcams looking away, selects aligned facade shot', () => {
	assert.equal(angularDiffDeg(355, 5), 10);
	assert.equal(angularDiffDeg(90, 270), 180);

	// Parcel on East side of street (lon -73.9900 to -73.9897), camera stands West at -73.99015 -> facade is due East (~90°)
	const lot = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.99, 40.74],
				[-73.9897, 40.74],
				[-73.9897, 40.7401],
				[-73.99, 40.7401],
				[-73.99, 40.74]
			]
		]
	};

	const best = selectBestMapillaryImage({
		parcelGeometry: lot,
		lat: 40.74005,
		lng: -73.98985,
		images: [
			// Equirectangular 360 pano -> must skip
			{
				id: 'mly-360',
				is_pano: true,
				computed_geometry: { type: 'Point', coordinates: [-73.99015, 40.74005] },
				computed_compass_angle: 90,
				captured_at: Date.UTC(2026, 5, 1),
				thumb_1024_url: 'https://cdn.example/360.jpg'
			},
			// Dashcam driving North (compass 0°, 90° off the building facade) -> must skip
			{
				id: 'mly-dashcam-north',
				is_pano: false,
				computed_geometry: { type: 'Point', coordinates: [-73.99015, 40.74005] },
				computed_compass_angle: 0,
				captured_at: Date.UTC(2026, 6, 1),
				thumb_1024_url: 'https://cdn.example/north.jpg'
			},
			// Older flat photo aimed at building
			{
				id: 'mly-old-aligned',
				is_pano: false,
				computed_geometry: { type: 'Point', coordinates: [-73.99015, 40.74005] },
				computed_compass_angle: 95,
				captured_at: Date.UTC(2021, 3, 15),
				thumb_1024_url: 'https://cdn.example/old.jpg'
			},
			// Newer flat photo aimed cleanly at the building facade (~88°) -> winner!
			{
				id: 'mly-recent-aligned',
				is_pano: false,
				computed_geometry: { type: 'Point', coordinates: [-73.99015, 40.74005] },
				computed_compass_angle: 88,
				captured_at: Date.UTC(2025, 8, 12),
				thumb_1024_url: 'https://cdn.example/recent.jpg'
			}
		]
	});

	assert.ok(best);
	assert.equal(best.provider, 'mapillary');
	assert.equal(best.id, 'mly:mly-recent-aligned');
	assert.equal(best.date, '2025-09');
	assert.equal(best.imageUrl, 'https://cdn.example/recent.jpg');
	assert.ok(best.externalUrl?.includes('pKey=mly-recent-aligned'));
});

test('15 W 34th St rejects CAoS indoor business photosphere and prefers front-street Google pano over rear loading dock', () => {
	const poly = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.98585, 40.74901],
				[-73.98545, 40.74901],
				[-73.98545, 40.74952],
				[-73.98585, 40.74952],
				[-73.98585, 40.74901]
			]
		]
	};
	const resolved = selectBestStreetViewCandidate({
		addressMeta: {
			status: 'OK',
			pano_id: 'CAoSFkNJSE0wb2dLRUlDQWdJQ0VyNWY0WVE.',
			date: '2016-06',
			copyright: '© Threshold 360',
			location: { lat: 40.74898, lng: -73.98579 }
		},
		parcelMeta: {
			status: 'OK',
			pano_id: 'CAoSFkNJSE0wb2dLRUlDQWdJREV0dTdaTFE.',
			date: '2016-04',
			copyright: '© Eleonora Vendetta',
			location: { lat: 40.74905, lng: -73.98571 }
		},
		edgeMetas: [
			// Rear W 35th St loading dock official Google pano
			{
				status: 'OK',
				pano_id: '7QEgG2bEnxdspq7ei3zYZA',
				date: '2026-04',
				copyright: '© 2026 Google',
				location: { lat: 40.74962, lng: -73.98528 }
			},
			// Front W 34th St official Google car pano
			{
				status: 'OK',
				pano_id: 'S69r48bn9U5PXQjp-MjgQQ',
				date: '2026-04',
				copyright: '© 2026 Google',
				location: { lat: 40.74889, lng: -73.98562 }
			}
		],
		parcelGeometry: poly,
		lat: 40.74923,
		lng: -73.98563,
		floors: 12
	});

	assert.equal(resolved.available, true);
	assert.equal(resolved.panoId, 'S69r48bn9U5PXQjp-MjgQQ');
	assert.equal(resolved.date, '2026-04');
});

test('1008400004 (1026 6th Ave / 66 W 39th St) rejects interior 2011 Google pano & CAoS photospheres in favor of exterior 2026 Google street car pano', () => {
	const poly1008400004 = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.985065, 40.752683],
				[-73.985219, 40.752472],
				[-73.98519, 40.75246],
				[-73.985216, 40.752425],
				[-73.985288, 40.752455],
				[-73.985344, 40.752378],
				[-73.98563, 40.752499],
				[-73.985516, 40.752655],
				[-73.985317, 40.75257],
				[-73.985195, 40.752738],
				[-73.985065, 40.752683]
			]
		]
	};

	// Trailing periods in base64 Google pano IDs must pass VALID_STREET_VIEW_PANO_RE
	assert.equal(VALID_STREET_VIEW_PANO_RE.test('CAoSFkNJSE0wb2dLRUlDQWdJQ0JfWldqVlE.'), true);
	assert.equal(VALID_STREET_VIEW_PANO_RE.test('CCR3v4dvdUDb9R5_tcsswg'), true);
	assert.equal(VALID_STREET_VIEW_PANO_RE.test('../evil'), false);

	const resolved = selectBestStreetViewCandidate({
		// Mis-geocoded 350m away
		addressMeta: {
			status: 'OK',
			pano_id: '53qo14XCBnk-dOg3rD8VhA',
			date: '2026-04',
			copyright: '© 2026 Google',
			location: { lat: 40.751302, lng: -73.989269 }
		},
		// Interior 2011 Google Business View pano inside the parcel (distM === 0)
		parcelMeta: {
			status: 'OK',
			pano_id: '6o4l9ii2enff7HaqNGlhMw',
			date: '2011-08',
			copyright: '© 2026 Google',
			location: { lat: 40.75255, lng: -73.98542 }
		},
		edgeMetas: [
			// Third-party photosphere on 39th St
			{
				status: 'OK',
				pano_id: 'CAoSFkNJSE0wb2dLRUlDQWdJQ0JfWldqVlE.',
				date: '2023-01',
				copyright: '© Andrew Matsuoka',
				location: { lat: 40.752312, lng: -73.985696 }
			},
			// Official 2026 Google Street View car pano outside on 39th St
			{
				status: 'OK',
				pano_id: 'bTwv9T5rNyY4cNI1xYlS6g',
				date: '2026-04',
				copyright: '© 2026 Google',
				location: { lat: 40.752203, lng: -73.985662 }
			}
		],
		parcelGeometry: poly1008400004,
		lat: 40.7525383,
		lng: -73.9853463,
		floors: 5
	});

	assert.equal(resolved.available, true);
	assert.equal(resolved.panoId, 'bTwv9T5rNyY4cNI1xYlS6g');
	assert.equal(resolved.date, '2026-04');
});

test('selectAlternateStreetViewCandidates rejects oblique neighbor-building panos (77 MacDougal when targeting 79 MacDougal)', () => {
	// Rectangular lot on west side of MacDougal St (frontage ~15m along East edge, x=0, y in [-7.5, +7.5])
	const baseLat = 40.72885;
	const baseLng = -74.00179;
	const kx = 111320 * Math.cos((baseLat * Math.PI) / 180);
	const ky = 111320;
	const pt = (xM, yM) => [baseLng + xM / kx, baseLat + yM / ky];
	const lot79 = {
		type: 'Polygon',
		coordinates: [[pt(-20, -7.5), pt(0, -7.5), pt(0, 7.5), pt(-20, 7.5), pt(-20, -7.5)]]
	};

	const res = selectAlternateStreetViewCandidates({
		primaryPanoId: 'PRIMARY_79_MACDOUGAL',
		primaryCameraLat: baseLat,
		primaryCameraLng: baseLng + 10 / kx,
		primaryHeading: 270,
		parcelGeometry: lot79,
		lat: baseLat,
		lng: baseLng - 10 / kx,
		pitch: 3,
		candidates: [
			// Oblique neighbor camera 24m south down the street (77 MacDougal St) -> grazing angle, must drop!
			{
				kind: 'offset',
				meta: {
					status: 'OK',
					pano_id: 'NEIGHBOR_77_MACDOUGAL',
					date: '2024-09',
					copyright: '© 2026 Google',
					location: { lat: baseLat - 24 / ky, lng: baseLng + 10 / kx }
				}
			},
			// Close flanking camera 7m north squarely facing 79 MacDougal -> must keep!
			{
				kind: 'offset',
				meta: {
					status: 'OK',
					pano_id: 'FLANK_79_MACDOUGAL',
					date: '2024-09',
					copyright: '© 2026 Google',
					location: { lat: baseLat + 7 / ky, lng: baseLng + 10 / kx }
				}
			}
		]
	});

	assert.equal(res.length, 1);
	assert.equal(res[0].panoId, 'FLANK_79_MACDOUGAL');
});

test('selectBestKartaViewImage rejects 360 spheres, stale pre-2020 shots, and misaligned dashcams', () => {
	const lot = {
		type: 'Polygon',
		coordinates: [
			[
				[-73.99, 40.74],
				[-73.9897, 40.74],
				[-73.9897, 40.7401],
				[-73.99, 40.7401],
				[-73.99, 40.74]
			]
		]
	};

	const best = selectBestKartaViewImage({
		parcelGeometry: lot,
		lat: 40.74005,
		lng: -73.98985,
		images: [
			// 360 sphere -> must skip
			{
				id: 'kv-sphere',
				projection: 'SPHERE',
				fieldOfView: '360',
				lat: '40.74005',
				lng: '-73.99015',
				heading: '90',
				shotDate: '2025-05-01 12:00:00',
				imageLthUrl: 'https://cdn.kartaview.org/sphere.jpg'
			},
			// Pre-2020 -> must skip
			{
				id: 'kv-old',
				projection: 'PLANE',
				lat: '40.74005',
				lng: '-73.99015',
				heading: '90',
				shotDate: '2018-08-01 12:00:00',
				imageLthUrl: 'https://cdn.kartaview.org/old.jpg'
			},
			// Dashcam looking north (90° off east-facing facade) -> must skip
			{
				id: 'kv-north',
				projection: 'PLANE',
				lat: '40.74005',
				lng: '-73.99015',
				heading: '5',
				shotDate: '2025-06-01 12:00:00',
				imageLthUrl: 'https://cdn.kartaview.org/north.jpg'
			},
			// Recent aligned flat photo aimed east (~88°) -> winner!
			{
				id: 'kv-good',
				sequenceId: '999',
				sequenceIndex: '42',
				projection: 'PLANE',
				lat: '40.74005',
				lng: '-73.99015',
				heading: '88',
				shotDate: '2025-09-14 14:22:00',
				imageLthUrl: 'https://cdn.kartaview.org/good.jpg'
			}
		]
	});

	assert.ok(best);
	assert.equal(best.provider, 'kartaview');
	assert.equal(best.id, 'kv:kv-good');
	assert.equal(best.date, '2025-09');
	assert.equal(best.imageUrl, 'https://cdn.kartaview.org/good.jpg');
	assert.ok(best.externalUrl?.includes('/details/999/42/'));
});

test('computeAlternateProbePoints probes all 4 sides of a 631x198ft rectangular superblock (including opposite avenue)', () => {
	// Simulated Penn South superblock: 192m E-W (8th Ave to 9th Ave) x 60m N-S (W 23rd to W 24th)
	const baseLat = 40.7457;
	const baseLng = -73.9985;
	const kx = 111320 * Math.cos((baseLat * Math.PI) / 180);
	const ky = 111320;
	const pt = (xM, yM) => [baseLng + xM / kx, baseLat + yM / ky];
	const superblock = {
		type: 'Polygon',
		coordinates: [[pt(-96, -30), pt(96, -30), pt(96, 30), pt(-96, 30), pt(-96, -30)]]
	};

	// Primary camera stands 10m west of the 9th Ave side (x = -106, y = 0)
	const camLat = baseLat;
	const camLng = baseLng - 106 / kx;

	const probes = computeAlternateProbePoints({
		parcelGeometry: superblock,
		cameraLat: camLat,
		cameraLng: camLng,
		lat: baseLat,
		lng: baseLng
	});

	const sideProbes = probes.filter((p) => p.kind === 'side');
	// Must include the opposite East avenue (8th Ave, x ≈ +106m -> lng > baseLng + 96/kx)
	const hasEastAveProbe = sideProbes.some((p) => (p.lng - baseLng) * kx > 98);
	const hasNorthStProbe = sideProbes.some((p) => (p.lat - baseLat) * ky > 32);
	const hasSouthStProbe = sideProbes.some((p) => (p.lat - baseLat) * ky < -32);
	assert.equal(hasEastAveProbe, true, 'must probe the opposite East avenue (8th Ave)');
	assert.equal(hasNorthStProbe, true, 'must probe the North side street');
	assert.equal(hasSouthStProbe, true, 'must probe the South side street');
});
