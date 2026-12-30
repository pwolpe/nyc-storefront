export interface LatLng {
	lat: number;
	lng: number;
}

export interface StreetViewMetadataRaw {
	status?: string;
	pano_id?: string;
	date?: string;
	copyright?: string;
	location?: {
		lat?: number;
		lng?: number;
	};
}

export interface ResolvedStreetView {
	available: boolean;
	date: string | null;
	panoId: string | null;
	heading: number | null;
	pitch: number;
	cameraLat: number | null;
	cameraLng: number | null;
	source: 'address' | 'parcel' | 'edge' | null;
}

export type ParcelGeometry = GeoJSON.Polygon | GeoJSON.MultiPolygon | null | undefined;

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Maximum distance from the parcel boundary to trust an address-geocoded Street View pano. */
export const MAX_ADDRESS_PANO_DIST_M = 28;
/** Absolute cap beyond which any Street View pano is clearly on a different block/corridor. */
export const MAX_VALID_PANO_DIST_M = 75;
/** Valid Street View pano ID format (Google 22-char IDs and base64/protobuf IDs, including `.`). */
export const VALID_STREET_VIEW_PANO_RE = /^[A-Za-z0-9_.-]{8,128}$/;

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const dLat = (lat2 - lat1) * DEG_TO_RAD;
	const dLng = (lng2 - lng1) * DEG_TO_RAD;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLng / 2) ** 2;
	return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Computes compass bearing in degrees [0, 360) from (fromLat, fromLng) to (toLat, toLng).
 * 0 = North, 90 = East, 180 = South, 270 = West.
 */
export function computeCompassBearing(
	fromLat: number,
	fromLng: number,
	toLat: number,
	toLng: number
): number {
	const phi1 = fromLat * DEG_TO_RAD;
	const phi2 = toLat * DEG_TO_RAD;
	const dLambda = (toLng - fromLng) * DEG_TO_RAD;
	const y = Math.sin(dLambda) * Math.cos(phi2);
	const x =
		Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
	const raw = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
	return Math.round(raw * 10) / 10;
}

/**
 * Google Street View user-contributed & Business View indoor 360° photospheres use long
 * base64 protobuf pano IDs starting with `CAoS`, whereas official Google Street View car
 * captures use 22-character IDs.
 */
export function isUserPhotospherePanoId(panoId: string | null | undefined): boolean {
	if (!panoId) return false;
	return /^CAoS/i.test(panoId.trim());
}

/**
 * Returns true when Google Street View metadata indicates an official Google capture
 * rather than a third-party user-contributed or indoor business photosphere.
 */
export function isGoogleCapturedPano(
	copyright: string | null | undefined,
	panoId?: string | null
): boolean {
	if (isUserPhotospherePanoId(panoId)) return false;
	if (!copyright) return false;
	return /\bgoogle\b/i.test(copyright);
}

/**
 * Non-building tax lots (parks, plazas, vacant land, utilities, transit rights-of-way)
 * frequently carry nominal/range PLUTO addresses that Google Geocoder resolves to an
 * unrelated building across the street (e.g., Greeley Square Park "894 Avenue Of The Americas"
 * resolving to the Dunkin' at 894 6th Ave south of W 32nd St).
 */
export function shouldSkipAddressGeocode(opts: {
	address?: string | null;
	bldgClass?: string | null;
	landUse?: string | number | null;
	landUseLabel?: string | null;
}): boolean {
	const addr = (opts.address || '').trim();
	if (!addr || addr.startsWith('BBL ')) return true;
	const cls = (opts.bldgClass || '').trim().toUpperCase();
	if (cls && /^[QVTUZ]/.test(cls)) return true;
	const lu = String(opts.landUse ?? '').replace(/^0+/, '').trim();
	if (lu === '7' || lu === '9' || lu === '11') return true;
	const label = (opts.landUseLabel || '').toLowerCase();
	if (
		label.includes('open space') ||
		label.includes('park') ||
		label.includes('vacant land') ||
		label.includes('transportation & utility')
	) {
		return true;
	}
	return false;
}

/**
 * Builds a clean address query string for Google Street View, including ZIP code when available
 * to prevent borough/neighborhood disambiguation errors (especially in Queens & Brooklyn).
 */
export function formatStreetViewAddress(
	address: string,
	borough: string,
	zipcode?: string | null
): string {
	const cleanAddr = (address || '').trim();
	const cleanBoro = (borough || 'New York').trim();
	const cleanZip = (zipcode || '').trim().replace(/\D/g, '').slice(0, 5);
	if (!cleanAddr) return '';
	return cleanZip
		? `${cleanAddr}, ${cleanBoro}, NY ${cleanZip}`
		: `${cleanAddr}, ${cleanBoro}, NY`;
}

function getPolygons(geom: ParcelGeometry): number[][][][] {
	if (!geom) return [];
	if (geom.type === 'Polygon') return [geom.coordinates];
	if (geom.type === 'MultiPolygon') return geom.coordinates;
	return [];
}

function pointInRingXY(x: number, y: number, ring: Array<[number, number]>): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0];
		const yi = ring[i][1];
		const xj = ring[j][0];
		const yj = ring[j][1];
		const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function closestOnSegmentXY(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number
): { x: number; y: number; dist: number; t: number; segLen: number } {
	const vx = bx - ax;
	const vy = by - ay;
	const l2 = vx * vx + vy * vy;
	if (l2 < 1e-9) {
		return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay), t: 0, segLen: 0 };
	}
	const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2));
	const x = ax + t * vx;
	const y = ay + t * vy;
	return { x, y, dist: Math.hypot(px - x, py - y), t, segLen: Math.sqrt(l2) };
}

function projectPolygons(
	geom: ParcelGeometry,
	refLat: number,
	refLng: number
): {
	kx: number;
	ky: number;
	polygons: Array<Array<Array<[number, number]>>>;
} {
	const kx = 111320 * Math.cos(refLat * DEG_TO_RAD);
	const ky = 111320;
	const rawPolys = getPolygons(geom);
	const polygons = rawPolys.map((poly) =>
		poly.map((ring) =>
			ring.map(([lng, lat]) => [(lng - refLng) * kx, (lat - refLat) * ky] as [number, number])
		)
	);
	return { kx, ky, polygons };
}

function isPointInsidePolygonsXY(
	px: number,
	py: number,
	polygons: Array<Array<Array<[number, number]>>>
): boolean {
	for (const poly of polygons) {
		if (poly.length === 0) continue;
		if (!pointInRingXY(px, py, poly[0])) continue;
		let inHole = false;
		for (let h = 1; h < poly.length; h++) {
			if (pointInRingXY(px, py, poly[h])) {
				inHole = true;
				break;
			}
		}
		if (!inHole) return true;
	}
	return false;
}

function computePolygonCentroidLatLng(geom: ParcelGeometry): LatLng | null {
	const rawPolys = getPolygons(geom);
	let sumLng = 0;
	let sumLat = 0;
	let count = 0;
	for (const poly of rawPolys) {
		const ring = poly[0];
		if (!ring || ring.length < 3) continue;
		// Exclude duplicated closing vertex
		const n =
			ring.length > 1 &&
			ring[0][0] === ring[ring.length - 1][0] &&
			ring[0][1] === ring[ring.length - 1][1]
				? ring.length - 1
				: ring.length;
		for (let i = 0; i < n; i++) {
			sumLng += ring[i][0];
			sumLat += ring[i][1];
			count++;
		}
	}
	if (count === 0) return null;
	return { lat: sumLat / count, lng: sumLng / count };
}

/**
 * Exact minimum distance (in meters) from a point to the surveyed MapPLUTO parcel polygon.
 * Returns 0 when the point lies inside the parcel; falls back to centroid distance if no geometry.
 */
export function distanceToParcelMeters(
	lat: number,
	lng: number,
	parcelGeometry: ParcelGeometry,
	fallbackLat?: number | null,
	fallbackLng?: number | null
): number {
	const rawPolys = getPolygons(parcelGeometry);
	if (rawPolys.length > 0) {
		const { polygons } = projectPolygons(parcelGeometry, lat, lng);
		if (isPointInsidePolygonsXY(0, 0, polygons)) return 0;
		let minDist = Infinity;
		for (const poly of polygons) {
			const ext = poly[0];
			if (!ext || ext.length < 2) continue;
			for (let i = 0; i < ext.length - 1; i++) {
				const c = closestOnSegmentXY(0, 0, ext[i][0], ext[i][1], ext[i + 1][0], ext[i + 1][1]);
				if (c.dist < minDist) minDist = c.dist;
			}
		}
		if (Number.isFinite(minDist)) return minDist;
	}
	if (
		fallbackLat != null &&
		fallbackLng != null &&
		Number.isFinite(fallbackLat) &&
		Number.isFinite(fallbackLng)
	) {
		return haversineMeters(lat, lng, fallbackLat, fallbackLng);
	}
	return Infinity;
}

/**
 * Computes the optimal point on the building's street-facing facade for the Street View camera
 * to look at.
 *
 * Why facade edge instead of parcel centroid?
 * On a typical narrow NYC lot (20-25ft wide x 100ft deep), aiming at the deep parcel centroid
 * when the Street View car is offset 8-12m down the block shoots the ray *through the neighbor's
 * front wall*. Aiming at the center of the closest exterior facade edge locks the camera onto
 * the target building's own storefront.
 */
export function computeFacadeAimWithFacing(
	cameraLat: number,
	cameraLng: number,
	parcelGeometry: ParcelGeometry,
	fallbackLat?: number | null,
	fallbackLng?: number | null
): { aim: LatLng | null; facingCosine: number | null } {
	const rawPolys = getPolygons(parcelGeometry);
	const centroid =
		computePolygonCentroidLatLng(parcelGeometry) ||
		(fallbackLat != null &&
		fallbackLng != null &&
		Number.isFinite(fallbackLat) &&
		Number.isFinite(fallbackLng)
			? { lat: fallbackLat, lng: fallbackLng }
			: null);

	if (rawPolys.length > 0) {
		const { kx, ky, polygons } = projectPolygons(parcelGeometry, cameraLat, cameraLng);

		// If camera is inside the parcel (e.g., Street View Trekker inside a park/plaza),
		// look toward the parcel centroid when it's at least 2.5m away.
		if (isPointInsidePolygonsXY(0, 0, polygons)) {
			if (centroid && haversineMeters(cameraLat, cameraLng, centroid.lat, centroid.lng) >= 2.5) {
				return { aim: centroid, facingCosine: 1 };
			}
			return { aim: null, facingCosine: null };
		}

		interface EdgeHit {
			ax: number;
			ay: number;
			bx: number;
			by: number;
			nx: number;
			ny: number;
			t: number;
			dist: number;
			segLen: number;
			facingMid: number;
		}
		const hits: EdgeHit[] = [];
		for (const poly of polygons) {
			const ext = poly[0];
			if (!ext || ext.length < 2) continue;
			for (let i = 0; i < ext.length - 1; i++) {
				const ax = ext[i][0];
				const ay = ext[i][1];
				const bx = ext[i + 1][0];
				const by = ext[i + 1][1];
				const c = closestOnSegmentXY(0, 0, ax, ay, bx, by);
				if (c.segLen >= 0.5) {
					const mx = (ax + bx) / 2;
					const my = (ay + by) / 2;
					const midDist = Math.hypot(mx, my);
					// Compute outward-pointing unit normal (winding-order independent)
					let nx = -(by - ay) / c.segLen;
					let ny = (bx - ax) / c.segLen;
					const probeStep = Math.min(0.5, c.segLen * 0.2);
					if (isPointInsidePolygonsXY(mx + nx * probeStep, my + ny * probeStep, polygons)) {
						nx = -nx;
						ny = -ny;
					}
					// Cosine of angle between outward facade normal and vector from edge midpoint to camera (0, 0)
					const facingMid = midDist > 1e-6 ? (nx * -mx + ny * -my) / midDist : 0;
					hits.push({ ax, ay, bx, by, nx, ny, t: c.t, dist: c.dist, segLen: c.segLen, facingMid });
				}
			}
		}

		if (hits.length > 0) {
			hits.sort((a, b) => a.dist - b.dist);
			const closestDist = hits[0].dist;
			// Among real facade edges (>= 3m) near the closest point (e.g. two edges meeting at a lot corner),
			// pick the one most directly facing the camera so an offset car never latches onto a side party wall.
			const nearReal = hits.filter((h) => h.segLen >= 3.0 && h.dist <= closestDist + 1.8);
			const pool = nearReal.length > 0 ? nearReal : [hits[0]];
			pool.sort((a, b) => b.facingMid - a.facingMid || a.dist - b.dist);
			const best = pool[0];

			let tAim = 0.5;
			if (best.segLen > 25) {
				// Wide parcel / full-block building / park: aim near the camera's perpendicular foot
				// along the facade edge, kept away from corner tips and nudged gently toward center
				const margin = Math.min(0.25, 8 / best.segLen);
				const tClamped = Math.max(margin, Math.min(1 - margin, best.t));
				tAim = 0.75 * tClamped + 0.25 * 0.5;
			}

			const aimX = best.ax + tAim * (best.bx - best.ax);
			const aimY = best.ay + tAim * (best.by - best.ay);
			const aimDist = Math.hypot(aimX, aimY);
			if (aimDist >= 2.0) {
				const facingCosine = Math.round(((best.nx * -aimX + best.ny * -aimY) / aimDist) * 1000) / 1000;
				return {
					aim: {
						lat: cameraLat + aimY / ky,
						lng: cameraLng + aimX / kx
					},
					facingCosine
				};
			}
		}
	}

	if (centroid && haversineMeters(cameraLat, cameraLng, centroid.lat, centroid.lng) >= 2.0) {
		return { aim: centroid, facingCosine: null };
	}
	return { aim: null, facingCosine: null };
}

export function computeFacadeAimPoint(
	cameraLat: number,
	cameraLng: number,
	parcelGeometry: ParcelGeometry,
	fallbackLat?: number | null,
	fallbackLng?: number | null
): LatLng | null {
	return computeFacadeAimWithFacing(cameraLat, cameraLng, parcelGeometry, fallbackLat, fallbackLng).aim;
}

/**
 * Computes up to 3 street-side coordinates 10m outside the parcel's longest distinct exterior edges.
 * Useful when a parcel's centroid is >50m from a street OR when coordinate lookup lands on an
 * interior pedestrian/Trekker pano (distM === 0) inside a park/plaza/campus.
 */
export function computeParcelEdgeProbePoints(
	parcelGeometry: ParcelGeometry,
	refLat?: number | null,
	refLng?: number | null,
	maxPoints = 3
): LatLng[] {
	const centroid =
		computePolygonCentroidLatLng(parcelGeometry) ||
		(refLat != null && refLng != null && Number.isFinite(refLat) && Number.isFinite(refLng)
			? { lat: refLat, lng: refLng }
			: null);
	if (!centroid || getPolygons(parcelGeometry).length === 0) return [];

	const { kx, ky, polygons } = projectPolygons(parcelGeometry, centroid.lat, centroid.lng);
	const edges: Array<{ ax: number; ay: number; bx: number; by: number; len: number }> = [];
	for (const poly of polygons) {
		const ext = poly[0];
		if (!ext || ext.length < 2) continue;
		for (let i = 0; i < ext.length - 1; i++) {
			const len = Math.hypot(ext[i + 1][0] - ext[i][0], ext[i + 1][1] - ext[i][1]);
			if (len >= 5) {
				edges.push({ ax: ext[i][0], ay: ext[i][1], bx: ext[i + 1][0], by: ext[i + 1][1], len });
			}
		}
	}
	if (edges.length === 0) return [];
	edges.sort((a, b) => b.len - a.len);

	const out: LatLng[] = [];
	for (const edge of edges) {
		if (out.length >= maxPoints) break;
		const mx = (edge.ax + edge.bx) / 2;
		const my = (edge.ay + edge.by) / 2;
		const nx = -(edge.by - edge.ay) / edge.len;
		const ny = (edge.bx - edge.ax) / edge.len;
		const testDist = 2.0;
		const sign = isPointInsidePolygonsXY(mx + nx * testDist, my + ny * testDist, polygons) ? -1 : 1;
		const step = 10.0 * sign;
		const pt = {
			lat: centroid.lat + (my + ny * step) / ky,
			lng: centroid.lng + (mx + nx * step) / kx
		};
		if (!out.some((p) => haversineMeters(p.lat, p.lng, pt.lat, pt.lng) < 8)) {
			out.push(pt);
		}
	}
	return out;
}

/**
 * Generates free roadway-center probe points (18m outside up to 4 parcel edges plus lateral
 * curb offsets around any hijacked indoor photosphere) so busy Midtown / SoHo storefronts
 * surrounded by third-party indoor business tours still lock onto an official Google car pano.
 */
export function computeRoadwayEscapeProbePoints(
	parcelGeometry: ParcelGeometry,
	refLat?: number | null,
	refLng?: number | null,
	photosphereLat?: number | null,
	photosphereLng?: number | null,
	maxPoints = 6
): LatLng[] {
	const out: LatLng[] = [];
	const pushUnique = (pt: LatLng) => {
		if (out.length >= maxPoints) return;
		if (!out.some((p) => haversineMeters(p.lat, p.lng, pt.lat, pt.lng) < 9)) {
			out.push(pt);
		}
	};

	const centroid =
		computePolygonCentroidLatLng(parcelGeometry) ||
		(refLat != null && refLng != null && Number.isFinite(refLat) && Number.isFinite(refLng)
			? { lat: refLat, lng: refLng }
			: null);

	if (centroid && getPolygons(parcelGeometry).length > 0) {
		const { kx, ky, polygons } = projectPolygons(parcelGeometry, centroid.lat, centroid.lng);
		const edges: Array<{ ax: number; ay: number; bx: number; by: number; len: number }> = [];
		for (const poly of polygons) {
			const ext = poly[0];
			if (!ext || ext.length < 2) continue;
			for (let i = 0; i < ext.length - 1; i++) {
				const len = Math.hypot(ext[i + 1][0] - ext[i][0], ext[i + 1][1] - ext[i][1]);
				if (len >= 4) {
					edges.push({ ax: ext[i][0], ay: ext[i][1], bx: ext[i + 1][0], by: ext[i + 1][1], len });
				}
			}
		}

		// Sort by proximity to photosphere (street frontage!) if known, else longest first
		if (
			photosphereLat != null &&
			photosphereLng != null &&
			Number.isFinite(photosphereLat) &&
			Number.isFinite(photosphereLng)
		) {
			const px = (photosphereLng - centroid.lng) * kx;
			const py = (photosphereLat - centroid.lat) * ky;
			edges.sort((a, b) => {
				const da = closestOnSegmentXY(px, py, a.ax, a.ay, a.bx, a.by).dist;
				const db = closestOnSegmentXY(px, py, b.ax, b.ay, b.bx, b.by).dist;
				return da - db;
			});
		} else {
			edges.sort((a, b) => b.len - a.len);
		}

		// For the top street-facing edges, probe 18m out into the roadway + ±16m along the street
		for (let i = 0; i < Math.min(edges.length, 4); i++) {
			const edge = edges[i];
			const mx = (edge.ax + edge.bx) / 2;
			const my = (edge.ay + edge.by) / 2;
			const tx = (edge.bx - edge.ax) / edge.len;
			const ty = (edge.by - edge.ay) / edge.len;
			const nx = -ty;
			const ny = tx;
			const sign = isPointInsidePolygonsXY(mx + nx * 2.0, my + ny * 2.0, polygons) ? -1 : 1;
			const step = 18.0 * sign;

			pushUnique({
				lat: centroid.lat + (my + ny * step) / ky,
				lng: centroid.lng + (mx + nx * step) / kx
			});
			if (i === 0) {
				for (const lateral of [16, -16]) {
					pushUnique({
						lat: centroid.lat + (my + ny * step + ty * lateral) / ky,
						lng: centroid.lng + (mx + nx * step + tx * lateral) / kx
					});
				}
			}
		}
	}

	return out;
}

/**
 * Computes a street-side coordinate 10m outside the parcel's longest exterior edge midpoint.
 * Useful as a fallback probe for huge superblocks whose centroid sits >50m from any street.
 */
export function computeParcelEdgeProbePoint(
	parcelGeometry: ParcelGeometry,
	refLat?: number | null,
	refLng?: number | null
): LatLng | null {
	return computeParcelEdgeProbePoints(parcelGeometry, refLat, refLng, 1)[0] ?? null;
}

export function computeRecommendedPitch(opts: {
	bldgClass?: string | null;
	landUse?: string | number | null;
	landUseLabel?: string | null;
	floors?: number | null;
}): number {
	if (shouldSkipAddressGeocode({ address: 'placeholder', ...opts })) return 0;
	if (opts.floors != null && opts.floors > 6) return 5;
	return 3;
}

interface ParsedCandidate {
	source: 'address' | 'parcel' | 'edge';
	panoId: string;
	date: string | null;
	lat: number;
	lng: number;
	distM: number;
	isGoogle: boolean;
}

function parseMetadataCandidate(
	source: 'address' | 'parcel' | 'edge',
	meta: StreetViewMetadataRaw | null | undefined,
	parcelGeometry: ParcelGeometry,
	fallbackLat?: number | null,
	fallbackLng?: number | null
): ParsedCandidate | null {
	if (!meta || meta.status !== 'OK' || !meta.pano_id) return null;
	const lat = meta.location?.lat;
	const lng = meta.location?.lng;
	if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
		return null;
	}
	const distM = distanceToParcelMeters(lat, lng, parcelGeometry, fallbackLat, fallbackLng);
	if (!Number.isFinite(distM) || distM > MAX_VALID_PANO_DIST_M) return null;
	return {
		source,
		panoId: meta.pano_id,
		date: meta.date || null,
		lat,
		lng,
		distM,
		isGoogle: isGoogleCapturedPano(meta.copyright, meta.pano_id)
	};
}

/**
 * Selects the most accurate Street View panorama among address-geocoded, parcel-coordinate,
 * and optional street-edge metadata candidates, rejecting geocoder misses and third-party
 * photospheres, and computes an exact facade-facing heading.
 */
export function selectBestStreetViewCandidate(opts: {
	addressMeta?: StreetViewMetadataRaw | null;
	parcelMeta?: StreetViewMetadataRaw | null;
	edgeMeta?: StreetViewMetadataRaw | null;
	edgeMetas?: Array<StreetViewMetadataRaw | null | undefined>;
	parcelGeometry: ParcelGeometry;
	lat?: number | null;
	lng?: number | null;
	bldgClass?: string | null;
	landUse?: string | number | null;
	landUseLabel?: string | null;
	floors?: number | null;
}): ResolvedStreetView {
	const pitch = computeRecommendedPitch(opts);
	const empty: ResolvedStreetView = {
		available: false,
		date: null,
		panoId: null,
		heading: null,
		pitch,
		cameraLat: null,
		cameraLng: null,
		source: null
	};

	const skipAddr = shouldSkipAddressGeocode({
		address: 'placeholder',
		bldgClass: opts.bldgClass,
		landUse: opts.landUse,
		landUseLabel: opts.landUseLabel
	});

	const addrCand = skipAddr
		? null
		: parseMetadataCandidate('address', opts.addressMeta, opts.parcelGeometry, opts.lat, opts.lng);
	const parcelCand = parseMetadataCandidate(
		'parcel',
		opts.parcelMeta,
		opts.parcelGeometry,
		opts.lat,
		opts.lng
	);
	const rawEdgeMetas = [
		...(opts.edgeMeta ? [opts.edgeMeta] : []),
		...(opts.edgeMetas || [])
	];
	const edgeCands = rawEdgeMetas
		.map((m) => parseMetadataCandidate('edge', m, opts.parcelGeometry, opts.lat, opts.lng))
		.filter((c): c is ParsedCandidate => c !== null);

	const hasGeom = getPolygons(opts.parcelGeometry).length > 0;
	const maxAddrDistM = hasGeom ? MAX_ADDRESS_PANO_DIST_M : 45;

	// Best non-address fallback: prefer official Google imagery, street-side exterior panos over
	// interior Trekker walkways (distM === 0), and — when an address-geocoded front door is known
	// (even if hijacked by an indoor photosphere) — prefer official Google panos on THAT front street
	// over a back-street loading dock on a through-block lot!
	const coordPool = [parcelCand, ...edgeCands].filter((c): c is ParsedCandidate => c !== null);
	coordPool.sort((a, b) => {
		if (a.isGoogle !== b.isGoogle) return a.isGoogle ? -1 : 1;
		const aInside = a.distM === 0;
		const bInside = b.distM === 0;
		if (aInside !== bInside && Math.max(a.distM, b.distM) <= 42) {
			return aInside ? 1 : -1;
		}
		if (addrCand && !addrCand.isGoogle && addrCand.distM <= maxAddrDistM) {
			const aFrontDist = haversineMeters(a.lat, a.lng, addrCand.lat, addrCand.lng);
			const bFrontDist = haversineMeters(b.lat, b.lng, addrCand.lat, addrCand.lng);
			const aOnFront = aFrontDist <= 38;
			const bOnFront = bFrontDist <= 38;
			if (aOnFront !== bOnFront) return aOnFront ? -1 : 1;
			if (aOnFront && bOnFront) {
				if (a.date && b.date && a.date !== b.date) return b.date.localeCompare(a.date);
				return aFrontDist - bFrontDist;
			}
		}
		// Among close exterior street-side panos (<= 24m from curb), prefer newer capture date
		const aClose = a.distM <= 24;
		const bClose = b.distM <= 24;
		if (aClose !== bClose) return aClose ? -1 : 1;
		if (aClose && bClose && a.date && b.date && a.date !== b.date) {
			return b.date.localeCompare(a.date);
		}
		return a.distM - b.distM;
	});
	const bestCoord = coordPool[0] ?? null;

	let chosen: ParsedCandidate | null = null;
	if (addrCand) {
		const addrTooFar = addrCand.distM > maxAddrDistM;
		const addrInsideButExteriorExists =
			addrCand.distM === 0 &&
			bestCoord !== null &&
			bestCoord.isGoogle &&
			bestCoord.distM > 0 &&
			bestCoord.distM <= 42;
		const coordMuchCloser =
			bestCoord !== null &&
			bestCoord.isGoogle &&
			bestCoord.distM > 0 &&
			addrCand.distM > bestCoord.distM + 15;
		const addrNotGoogleButCoordIs =
			!addrCand.isGoogle && bestCoord !== null && bestCoord.isGoogle && bestCoord.distM <= 55;

		if (
			!addrTooFar &&
			!addrInsideButExteriorExists &&
			!coordMuchCloser &&
			!addrNotGoogleButCoordIs
		) {
			chosen = addrCand;
		} else {
			chosen = bestCoord || (addrTooFar ? null : addrCand);
		}
	} else {
		chosen = bestCoord;
	}

	if (!chosen) return empty;

	const aim = computeFacadeAimPoint(
		chosen.lat,
		chosen.lng,
		opts.parcelGeometry,
		opts.lat,
		opts.lng
	);
	const heading = aim ? computeCompassBearing(chosen.lat, chosen.lng, aim.lat, aim.lng) : null;

	return {
		available: true,
		date: chosen.date,
		panoId: chosen.panoId,
		heading,
		pitch,
		cameraLat: chosen.lat,
		cameraLng: chosen.lng,
		source: chosen.source
	};
}

export interface AlternateProbePoint {
	lat: number;
	lng: number;
	kind: 'offset' | 'side';
}

export interface MapillaryImageRaw {
	id?: string;
	geometry?: { type?: string; coordinates?: [number, number] };
	computed_geometry?: { type?: string; coordinates?: [number, number] };
	compass_angle?: number;
	computed_compass_angle?: number;
	captured_at?: number;
	is_pano?: boolean;
	thumb_1024_url?: string;
}

export interface KartaViewImageRaw {
	id?: string | number;
	sequenceId?: string | number;
	sequenceIndex?: string | number;
	lat?: string | number;
	lng?: string | number;
	matchLat?: string | number;
	matchLng?: string | number;
	heading?: string | number;
	projection?: string;
	fieldOfView?: string | number;
	shotDate?: string;
	dateAdded?: string;
	imageLthUrl?: string;
	fileurlLTh?: string;
}

export interface SelectedAlternateView {
	id: string;
	provider: 'google' | 'mapillary' | 'kartaview';
	label: string;
	date: string | null;
	panoId?: string | null;
	heading?: number | null;
	pitch?: number | null;
	cameraLat: number;
	cameraLng: number;
	imageUrl?: string | null;
	externalUrl?: string | null;
}

/** Smallest angular difference between two compass bearings in degrees [0, 180]. */
export function angularDiffDeg(a: number, b: number): number {
	const d = Math.abs(((a - b) % 360 + 540) % 360 - 180);
	return Math.round(d * 10) / 10;
}

/** Human-readable vantage label based on where the camera stands relative to the building. */
export function describeVantageLabel(
	cameraLat: number,
	cameraLng: number,
	targetLat: number,
	targetLng: number,
	kind?: 'offset' | 'side'
): string {
	// Bearing FROM target TO camera indicates which side of the building the camera is standing on
	const sideBearing = computeCompassBearing(targetLat, targetLng, cameraLat, cameraLng);
	const dirs = ['North side', 'NE corner', 'East side', 'SE corner', 'South side', 'SW corner', 'West side', 'NW corner'];
	const idx = Math.round(sideBearing / 45) % 8;
	const base = dirs[idx];
	return kind === 'offset' ? `${base} (alt)` : base;
}

/**
 * Generates up to 5 street-side probe points around a parcel to discover alternate Street View angles:
 *  - ±15m down the block along the primary street/facade tangent (clears trucks, buses, trees)
 *  - 10m outward from up to 3 other distinct parcel exterior edges (captures corner & multi-frontage views)
 */
export function computeAlternateProbePoints(opts: {
	parcelGeometry: ParcelGeometry;
	cameraLat?: number | null;
	cameraLng?: number | null;
	lat?: number | null;
	lng?: number | null;
}): AlternateProbePoint[] {
	const centroid =
		computePolygonCentroidLatLng(opts.parcelGeometry) ||
		(opts.lat != null && opts.lng != null && Number.isFinite(opts.lat) && Number.isFinite(opts.lng)
			? { lat: opts.lat, lng: opts.lng }
			: null);
	if (!centroid) return [];

	const refLat = centroid.lat;
	const refLng = centroid.lng;
	const kx = 111320 * Math.cos(refLat * DEG_TO_RAD);
	const ky = 111320;
	const toLatLng = (xM: number, yM: number): LatLng => ({
		lat: refLat + yM / ky,
		lng: refLng + xM / kx
	});

	const probes: AlternateProbePoint[] = [];
	const pushUnique = (pt: LatLng, kind: 'offset' | 'side') => {
		if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) return;
		if (probes.some((p) => haversineMeters(p.lat, p.lng, pt.lat, pt.lng) < 7)) return;
		probes.push({ lat: pt.lat, lng: pt.lng, kind });
	};

	const hasCam =
		opts.cameraLat != null &&
		opts.cameraLng != null &&
		Number.isFinite(opts.cameraLat) &&
		Number.isFinite(opts.cameraLng);

	// 1. ±9m lateral shifts perpendicular to camera->centroid axis (clears buses/trucks/SUVs without drifting onto neighboring buildings)
	if (hasCam) {
		const camX = (opts.cameraLng! - refLng) * kx;
		const camY = (opts.cameraLat! - refLat) * ky;
		const aim = computeFacadeAimPoint(
			opts.cameraLat!,
			opts.cameraLng!,
			opts.parcelGeometry,
			opts.lat,
			opts.lng
		);
		const aimX = aim ? (aim.lng - refLng) * kx : 0;
		const aimY = aim ? (aim.lat - refLat) * ky : 0;
		let dx = aimX - camX;
		let dy = aimY - camY;
		const len = Math.hypot(dx, dy);
		if (len >= 1) {
			dx /= len;
			dy /= len;
			// Tangent along the street is perpendicular to camera->facade ray
			const tx = -dy;
			const ty = dx;
			pushUnique(toLatLng(camX + tx * 9, camY + ty * 9), 'offset');
			pushUnique(toLatLng(camX - tx * 9, camY - ty * 9), 'offset');
		}
	}

	// 2. Outward-stepped midpoints of distinct parcel exterior edges (>= 10m long)
	const rawPolys = getPolygons(opts.parcelGeometry);
	if (rawPolys.length > 0) {
		const { polygons } = projectPolygons(opts.parcelGeometry, refLat, refLng);
		interface EdgeInfo {
			mx: number;
			my: number;
			nx: number;
			ny: number;
			len: number;
			probeX: number;
			probeY: number;
		}
		const edges: EdgeInfo[] = [];
		for (const poly of polygons) {
			const ext = poly[0];
			if (!ext || ext.length < 2) continue;
			for (let i = 0; i < ext.length - 1; i++) {
				const ax = ext[i][0];
				const ay = ext[i][1];
				const bx = ext[i + 1][0];
				const by = ext[i + 1][1];
				const len = Math.hypot(bx - ax, by - ay);
				if (len < 10) continue;
				const mx = (ax + bx) / 2;
				const my = (ay + by) / 2;
				let nx = -(by - ay) / len;
				let ny = (bx - ax) / len;
				if (isPointInsidePolygonsXY(mx + nx * 1.5, my + ny * 1.5, polygons)) {
					nx = -nx;
					ny = -ny;
				}
				edges.push({
					mx,
					my,
					nx,
					ny,
					len,
					probeX: mx + nx * 10,
					probeY: my + ny * 10
				});
			}
		}

		// Deduplicate parcel exterior edges by outward normal direction so serrated/multi-segment
		// edges on one street never crowd out the opposite avenue on rectangular superblocks
		// (e.g. Penn South 631 x 198 ft: W 24th, W 23rd, 8th Ave, 9th Ave).
		// Sort longest first, pick the longest edge for each distinct outward normal (~30°),
		// and prioritize sides farther from the primary camera (which already has ±9m offsets).
		edges.sort((a, b) => b.len - a.len);
		const distinctSides: EdgeInfo[] = [];
		for (const e of edges) {
			const sameSide = distinctSides.some((d) => d.nx * e.nx + d.ny * e.ny > 0.85);
			if (!sameSide) {
				distinctSides.push(e);
			}
		}
		if (hasCam && distinctSides.length > 1) {
			distinctSides.sort((a, b) => {
				const da = haversineMeters(
					toLatLng(a.probeX, a.probeY).lat,
					toLatLng(a.probeX, a.probeY).lng,
					opts.cameraLat!,
					opts.cameraLng!
				);
				const db = haversineMeters(
					toLatLng(b.probeX, b.probeY).lat,
					toLatLng(b.probeX, b.probeY).lng,
					opts.cameraLat!,
					opts.cameraLng!
				);
				// Push the primary camera's own side last (it already has ±9m lateral offset probes),
				// keeping longest-first ordering among the other sides.
				const aNearPrimary = da < 30;
				const bNearPrimary = db < 30;
				if (aNearPrimary !== bNearPrimary) return aNearPrimary ? 1 : -1;
				return b.len - a.len;
			});
		}

		for (const e of distinctSides) {
			if (probes.length >= 6) break;
			const pt = toLatLng(e.probeX, e.probeY);
			if (hasCam && haversineMeters(pt.lat, pt.lng, opts.cameraLat!, opts.cameraLng!) < 9) {
				continue;
			}
			pushUnique(pt, 'side');
		}
	} else if (probes.length < 4) {
		// No polygon fallback: cardinal 15m probes around parcel coordinate
		const baseLat = hasCam ? opts.cameraLat! : refLat;
		const baseLng = hasCam ? opts.cameraLng! : refLng;
		const bx = (baseLng - refLng) * kx;
		const by = (baseLat - refLat) * ky;
		for (const [ox, oy] of [
			[16, 0],
			[-16, 0],
			[0, 16],
			[0, -16]
		]) {
			if (probes.length >= 4) break;
			pushUnique(toLatLng(bx + ox, by + oy), 'offset');
		}
	}

	return probes.slice(0, 6);
}

/**
 * Filters, deduplicates, and aims alternate Google Street View metadata candidates so every
 * returned angle is a genuinely distinct, parcel-adjacent vantage point.
 */
export function selectAlternateStreetViewCandidates(opts: {
	candidates: Array<{ meta: StreetViewMetadataRaw | null | undefined; kind: 'offset' | 'side' }>;
	primaryPanoId?: string | null;
	primaryCameraLat?: number | null;
	primaryCameraLng?: number | null;
	primaryHeading?: number | null;
	parcelGeometry: ParcelGeometry;
	lat?: number | null;
	lng?: number | null;
	pitch?: number | null;
	maxResults?: number;
}): SelectedAlternateView[] {
	const maxResults = opts.maxResults ?? 3;
	const pitch = opts.pitch != null && Number.isFinite(opts.pitch) ? opts.pitch : 4;
	const maxDistM = getPolygons(opts.parcelGeometry).length > 0 ? 42 : 55;
	const centroid =
		computePolygonCentroidLatLng(opts.parcelGeometry) ||
		(opts.lat != null && opts.lng != null ? { lat: opts.lat, lng: opts.lng } : null);

	interface ScoredAlt {
		panoId: string;
		date: string | null;
		lat: number;
		lng: number;
		heading: number | null;
		distM: number;
		isGoogle: boolean;
		kind: 'offset' | 'side';
		angleFromPrimary: number;
	}

	const seenPanos = new Set<string>();
	if (opts.primaryPanoId) seenPanos.add(opts.primaryPanoId);

	const valid: ScoredAlt[] = [];
	const hasGeom = getPolygons(opts.parcelGeometry).length > 0;
	for (const item of opts.candidates) {
		const m = item.meta;
		if (!m || m.status !== 'OK' || !m.pano_id) continue;
		if (seenPanos.has(m.pano_id)) continue;
		const cLat = m.location?.lat;
		const cLng = m.location?.lng;
		if (typeof cLat !== 'number' || typeof cLng !== 'number' || !Number.isFinite(cLat) || !Number.isFinite(cLng)) {
			continue;
		}
		const distM = distanceToParcelMeters(cLat, cLng, opts.parcelGeometry, opts.lat, opts.lng);
		if (!Number.isFinite(distM) || distM === 0 || distM > maxDistM) continue;

		const { aim, facingCosine } = computeFacadeAimWithFacing(
			cLat,
			cLng,
			opts.parcelGeometry,
			opts.lat,
			opts.lng
		);
		// Reject oblique grazing angles (< ~48° off perpendicular) that frame the neighboring building
		// instead of the target parcel (e.g. stepping onto 77 MacDougal when 79 MacDougal has scaffolding).
		if (hasGeom && facingCosine !== null && facingCosine < 0.66) continue;
		const heading = aim ? computeCompassBearing(cLat, cLng, aim.lat, aim.lng) : null;

		const distFromPrimary =
			opts.primaryCameraLat != null && opts.primaryCameraLng != null
				? haversineMeters(cLat, cLng, opts.primaryCameraLat, opts.primaryCameraLng)
				: Infinity;
		const angleFromPrimary =
			heading != null && opts.primaryHeading != null
				? angularDiffDeg(heading, opts.primaryHeading)
				: 90;

		// Skip near-identical frames (< 6m away AND < 18° angle change from primary)
		if (distFromPrimary < 6 && angleFromPrimary < 18) continue;

		seenPanos.add(m.pano_id);
		valid.push({
			panoId: m.pano_id,
			date: m.date || null,
			lat: cLat,
			lng: cLng,
			heading,
			distM,
			isGoogle: isGoogleCapturedPano(m.copyright, m.pano_id),
			kind: item.kind,
			angleFromPrimary
		});
	}

	// Prefer official Google panos, then diverse viewpoints (closest first among distinct sides)
	valid.sort((a, b) => {
		if (a.isGoogle !== b.isGoogle) return a.isGoogle ? -1 : 1;
		// Slightly prefer genuine alternate-angle offsets/sides with clear separation
		const aClose = a.distM <= 24 ? 0 : 1;
		const bClose = b.distM <= 24 ? 0 : 1;
		if (aClose !== bClose) return aClose - bClose;
		return b.angleFromPrimary - a.angleFromPrimary || a.distM - b.distM;
	});

	const selected: SelectedAlternateView[] = [];
	for (const cand of valid) {
		if (selected.length >= maxResults) break;
		// Ensure alternates are also meaningfully distinct from each other
		const tooCloseToPicked = selected.some((s) => {
			const d = haversineMeters(cand.lat, cand.lng, s.cameraLat, s.cameraLng);
			const a =
				cand.heading != null && s.heading != null ? angularDiffDeg(cand.heading, s.heading) : 90;
			return d < 7 && a < 20;
		});
		if (tooCloseToPicked) continue;

		const refLat = centroid?.lat ?? opts.lat ?? cand.lat;
		const refLng = centroid?.lng ?? opts.lng ?? cand.lng;
		const label = describeVantageLabel(cand.lat, cand.lng, refLat, refLng, cand.kind);

		selected.push({
			id: `sv:${cand.panoId}`,
			provider: 'google',
			label,
			date: cand.date,
			panoId: cand.panoId,
			heading: cand.heading,
			pitch,
			cameraLat: cand.lat,
			cameraLng: cand.lng,
			imageUrl: null,
			externalUrl: null
		});
	}

	return selected;
}

/**
 * Selects the best non-panoramic Mapillary street-level photo aimed squarely at the target parcel.
 * Rejects equirectangular 360° thumbnails (`is_pano: true`) and forward-facing dashcam frames
 * looking away down the street (`angularDiffDeg > 42°`).
 */
export function selectBestMapillaryImage(opts: {
	images: MapillaryImageRaw[];
	parcelGeometry: ParcelGeometry;
	lat?: number | null;
	lng?: number | null;
}): SelectedAlternateView | null {
	const maxDistM = getPolygons(opts.parcelGeometry).length > 0 ? 45 : 55;
	let best: { score: number; view: SelectedAlternateView } | null = null;

	for (const img of opts.images) {
		if (!img?.id || !img.thumb_1024_url || img.is_pano) continue;
		const coords = img.computed_geometry?.coordinates || img.geometry?.coordinates;
		if (!Array.isArray(coords) || coords.length < 2) continue;
		const [cLng, cLat] = coords;
		if (typeof cLat !== 'number' || typeof cLng !== 'number' || !Number.isFinite(cLat) || !Number.isFinite(cLng)) {
			continue;
		}
		const compass =
			typeof img.computed_compass_angle === 'number' && Number.isFinite(img.computed_compass_angle)
				? img.computed_compass_angle
				: typeof img.compass_angle === 'number' && Number.isFinite(img.compass_angle)
					? img.compass_angle
					: null;
		if (compass === null) continue;

		const distM = distanceToParcelMeters(cLat, cLng, opts.parcelGeometry, opts.lat, opts.lng);
		if (!Number.isFinite(distM) || distM > maxDistM) continue;

		const aim = computeFacadeAimPoint(cLat, cLng, opts.parcelGeometry, opts.lat, opts.lng);
		if (!aim) continue;
		const bearingToFacade = computeCompassBearing(cLat, cLng, aim.lat, aim.lng);
		const angleDiff = angularDiffDeg(compass, bearingToFacade);
		if (angleDiff > 42) continue;

		// Score: favor recent captures (2022+), tightly aimed toward the facade, and ~8-22m away
		const yearNum =
			typeof img.captured_at === 'number' && Number.isFinite(img.captured_at)
				? new Date(img.captured_at).getUTCFullYear()
				: 2018;
		const recencyScore = Math.max(0, (yearNum - 2018) * 8);
		const aimScore = Math.max(0, 42 - angleDiff);
		const distPenalty = Math.abs(distM - 14) * 0.6;
		const score = recencyScore + aimScore - distPenalty;

		let dateStr: string | null = null;
		if (typeof img.captured_at === 'number' && Number.isFinite(img.captured_at) && img.captured_at > 0) {
			const dt = new Date(img.captured_at);
			if (!Number.isNaN(dt.getTime())) {
				dateStr = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
			}
		}

		if (!best || score > best.score) {
			best = {
				score,
				view: {
					id: `mly:${img.id}`,
					provider: 'mapillary',
					label: 'Mapillary street photo',
					date: dateStr,
					panoId: null,
					heading: Math.round(compass * 10) / 10,
					pitch: 0,
					cameraLat: cLat,
					cameraLng: cLng,
					imageUrl: img.thumb_1024_url,
					externalUrl: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(img.id)}&focus=photo`
				}
			};
		}
	}

	return best?.view ?? null;
}

/**
 * Selects the best flat (non-360°) KartaView street-level photo aimed squarely at the target parcel.
 * Rejects 360° spherical projections, forward-facing dashcams looking away down the street, and
 * stale pre-2020 captures.
 */
export function selectBestKartaViewImage(opts: {
	images: KartaViewImageRaw[];
	parcelGeometry: ParcelGeometry;
	lat?: number | null;
	lng?: number | null;
	minYear?: number;
}): SelectedAlternateView | null {
	const minYear = opts.minYear ?? 2020;
	const maxDistM = getPolygons(opts.parcelGeometry).length > 0 ? 40 : 50;
	let best: { score: number; view: SelectedAlternateView } | null = null;

	for (const img of opts.images) {
		const id = img?.id != null ? String(img.id).trim() : '';
		const imageUrl = (img?.imageLthUrl || img?.fileurlLTh || '').trim();
		if (!id || !imageUrl) continue;
		if (String(img.projection || '').toUpperCase() === 'SPHERE') continue;
		if (Number(img.fieldOfView) >= 180) continue;

		const cLat = Number(img.matchLat ?? img.lat);
		const cLng = Number(img.matchLng ?? img.lng);
		if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) continue;

		const compass = Number(img.heading);
		if (!Number.isFinite(compass) || compass === 0) continue;

		const rawDate = (img.shotDate || img.dateAdded || '').trim();
		const yearMatch = rawDate.match(/^(\d{4})-(\d{2})/);
		const yearNum = yearMatch ? parseInt(yearMatch[1], 10) : 0;
		if (yearNum < minYear) continue;

		const distM = distanceToParcelMeters(cLat, cLng, opts.parcelGeometry, opts.lat, opts.lng);
		if (!Number.isFinite(distM) || distM === 0 || distM > maxDistM) continue;

		const { aim, facingCosine } = computeFacadeAimWithFacing(
			cLat,
			cLng,
			opts.parcelGeometry,
			opts.lat,
			opts.lng
		);
		if (!aim) continue;
		if (facingCosine !== null && facingCosine < 0.62) continue;

		const bearingToFacade = computeCompassBearing(cLat, cLng, aim.lat, aim.lng);
		const angleDiff = angularDiffDeg(compass, bearingToFacade);
		if (angleDiff > 42) continue;

		const recencyScore = Math.max(0, (yearNum - 2019) * 10);
		const aimScore = Math.max(0, 42 - angleDiff);
		const distPenalty = Math.abs(distM - 12) * 0.6;
		const score = recencyScore + aimScore - distPenalty;

		const dateStr = yearMatch ? `${yearMatch[1]}-${yearMatch[2]}` : null;
		const seqId = img.sequenceId != null ? String(img.sequenceId).trim() : '';
		const seqIdx = img.sequenceIndex != null ? String(img.sequenceIndex).trim() : '';
		const externalUrl =
			seqId && seqIdx
				? `https://kartaview.org/details/${encodeURIComponent(seqId)}/${encodeURIComponent(seqIdx)}/track-info`
				: 'https://kartaview.org/map/';

		if (!best || score > best.score) {
			best = {
				score,
				view: {
					id: `kv:${id}`,
					provider: 'kartaview',
					label: 'KartaView street photo',
					date: dateStr,
					panoId: null,
					heading: Math.round(compass * 10) / 10,
					pitch: 0,
					cameraLat: cLat,
					cameraLng: cLng,
					imageUrl,
					externalUrl
				}
			};
		}
	}

	return best?.view ?? null;
}
