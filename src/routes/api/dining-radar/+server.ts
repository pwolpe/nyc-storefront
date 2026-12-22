import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDiningHonorsIndex } from '$lib/server/diningHonorsIndex';
import { getDiningRadarIndex } from '$lib/server/diningRadarIndex';
import type {
	DiningClusterSummary,
	DiningMapPointProps,
	DiningRadarApiResponse,
	DiningSegmentSummary,
	MichelinTier
} from '$lib/types';

function formatHonorBadge(michelin: MichelinTier | null, jamesBeard: string | null): string {
	if (michelin === '3-star') return '★★★ Michelin';
	if (michelin === '2-star') return '★★ Michelin';
	if (michelin === '1-star') return '★ Michelin';
	if (michelin === 'bib-gourmand') return 'Bib Gourmand';
	if (jamesBeard) return `James Beard · ${jamesBeard}`;
	return 'Honored';
}

export const GET: RequestHandler = async ({ url }) => {
	const mode = url.searchParams.get('mode') || 'full';
	const clusterFilter = (url.searchParams.get('cluster') || '').trim();
	const honors = getDiningHonorsIndex();
	const radar = getDiningRadarIndex();

	// Fast cluster-scoped payload for Cluster & Block Dining lens
	if (clusterFilter) {
		const clusterHonors = honors.items.filter((h) => h.cid === clusterFilter);
		const clusterRadar = radar.items.filter((it) => it.cid === clusterFilter);
		const bySegment: Record<string, DiningSegmentSummary> = {};
		const ensureSeg = (sid: string) => {
			if (!bySegment[sid]) {
				bySegment[sid] = { honors: 0, michelinStars: 0, justOpened: 0, liquorPending: 0, total: 0 };
			}
			return bySegment[sid];
		};
		for (const h of clusterHonors) {
			if (!h.sid) continue;
			const s = ensureSeg(h.sid);
			s.honors++;
			if (h.michelin && h.michelin !== 'bib-gourmand') s.michelinStars++;
			s.total++;
		}
		for (const it of clusterRadar) {
			if (!it.sid) continue;
			const s = ensureSeg(it.sid);
			if (it.stage === 'just_opened') s.justOpened++;
			else if (it.stage === 'liquor_pending') s.liquorPending++;
			s.total++;
		}
		return json(
			{
				clusterId: clusterFilter,
				honors: clusterHonors,
				radar: clusterRadar,
				bySegment
			},
			{ headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' } }
		);
	}

	// Build cluster & segment dining density rollups for City & Cluster Dining lens
	const byCluster: Record<string, DiningClusterSummary> = {};
	const bySegment: Record<string, DiningSegmentSummary> = {};
	const ensureCluster = (cid: string) => {
		if (!byCluster[cid]) {
			byCluster[cid] = {
				honors: 0,
				michelinStars: 0,
				justOpened: 0,
				liquorPending: 0,
				buildout: 0,
				total: 0,
				topNames: []
			};
		}
		return byCluster[cid];
	};
	const ensureSegment = (sid: string) => {
		if (!bySegment[sid]) {
			bySegment[sid] = { honors: 0, michelinStars: 0, justOpened: 0, liquorPending: 0, total: 0 };
		}
		return bySegment[sid];
	};

	for (const h of honors.items) {
		if (h.cid) {
			const c = ensureCluster(h.cid);
			c.honors++;
			if (h.michelin && h.michelin !== 'bib-gourmand') c.michelinStars++;
			c.total++;
			if (c.topNames.length < 3) c.topNames.push(h.name);
		}
		if (h.sid) {
			const s = ensureSegment(h.sid);
			s.honors++;
			if (h.michelin && h.michelin !== 'bib-gourmand') s.michelinStars++;
			s.total++;
		}
	}
	for (const it of radar.items) {
		if (it.cid) {
			const c = ensureCluster(it.cid);
			if (it.stage === 'just_opened') c.justOpened++;
			else if (it.stage === 'liquor_pending') c.liquorPending++;
			else c.buildout++;
			c.total++;
			if (c.topNames.length < 3 && (it.stage === 'liquor_pending' || it.previousTenant)) {
				c.topNames.push(it.name);
			}
		}
		if (it.sid) {
			const s = ensureSegment(it.sid);
			if (it.stage === 'just_opened') s.justOpened++;
			else if (it.stage === 'liquor_pending') s.liquorPending++;
			s.total++;
		}
	}

	// Build sleek, deduplicated GeoJSON for the opt-in City Map `★ Dining` overlay:
	// 1. All 159 Michelin Stars / Bib Gourmand / James Beard winners (highest visual priority)
	// 2. All Liquor License Pending restaurants (2–6 months out)
	// 3. Top recent Just Opened restaurants (dated SLA Active + storied rooms with prior-tenant history, capped for snappy map rendering)
	const features: Array<GeoJSON.Feature<GeoJSON.Point, DiningMapPointProps>> = [];
	const seenCoord = new Set<string>();

	const pushPoint = (
		lng: number,
		lat: number,
		props: DiningMapPointProps
	) => {
		if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
		const key = `${props.bbl}:${Math.round(lat * 10000)},${Math.round(lng * 10000)}:${props.kind}`;
		if (seenCoord.has(key)) return;
		seenCoord.add(key);
		features.push({
			type: 'Feature',
			geometry: { type: 'Point', coordinates: [lng, lat] },
			properties: props
		});
	};

	// Radar openings first (lower z-order on map so Michelin gold stars sit crisply on top!)
	let addedOpened = 0;
	for (const it of radar.items) {
		if (it.stage === 'just_opened') {
			// Include dated SLA Active openings + openings with room history up to 450 map pins
			if (!it.date && !it.previousTenant) continue;
			if (addedOpened >= 450) continue;
			addedOpened++;
			pushPoint(it.lng, it.lat, {
				kind: 'just_opened',
				name: it.name,
				bbl: it.bbl,
				cid: it.cid,
				sid: it.sid,
				address: it.address,
				borough: it.borough,
				clusterName: it.clusterName,
				badge: 'Just Opened',
				cuisine: it.cuisine || it.licenseType || 'Restaurant',
				previousTenant: it.previousTenant,
				date: it.date
			});
		} else if (it.stage === 'liquor_pending') {
			pushPoint(it.lng, it.lat, {
				kind: 'liquor_pending',
				name: it.name,
				bbl: it.bbl,
				cid: it.cid,
				sid: it.sid,
				address: it.address,
				borough: it.borough,
				clusterName: it.clusterName,
				badge: 'Liquor License Pending',
				cuisine: it.licenseType || 'Pending Restaurant / Bar',
				previousTenant: it.previousTenant,
				date: it.date
			});
		}
	}

	// Bib Gourmand & James Beard next
	for (const h of honors.items) {
		const isStar = h.michelin === '3-star' || h.michelin === '2-star' || h.michelin === '1-star';
		if (isStar) continue;
		pushPoint(h.lng, h.lat, {
			kind: 'bib_or_beard',
			name: h.name,
			bbl: h.bbl,
			cid: h.cid,
			sid: h.sid,
			address: h.address,
			borough: h.borough,
			clusterName: h.clusterName,
			badge: formatHonorBadge(h.michelin, h.jamesBeard),
			cuisine: h.cuisine,
			previousTenant: null,
			date: h.jamesBeardYear ? String(h.jamesBeardYear) : null
		});
	}

	// Michelin 1★/2★/3★ on top!
	for (const h of honors.items) {
		const isStar = h.michelin === '3-star' || h.michelin === '2-star' || h.michelin === '1-star';
		if (!isStar) continue;
		pushPoint(h.lng, h.lat, {
			kind: 'michelin_star',
			name: h.name,
			bbl: h.bbl,
			cid: h.cid,
			sid: h.sid,
			address: h.address,
			borough: h.borough,
			clusterName: h.clusterName,
			badge: formatHonorBadge(h.michelin, h.jamesBeard),
			cuisine: h.cuisine,
			previousTenant: null,
			date: null
		});
	}

	const mapPoints: GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps> = {
		type: 'FeatureCollection',
		features
	};

	if (mode === 'map') {
		return json(
			{
				honors: {
					syncedAt: honors.syncedAt,
					total: honors.total,
					michelinCount: honors.michelinCount,
					jamesBeardCount: honors.jamesBeardCount
				},
				radar: {
					generatedAt: radar.generatedAt,
					totals: radar.totals
				},
				byCluster,
				mapPoints
			},
			{ headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' } }
		);
	}

	const payload: DiningRadarApiResponse = {
		honors: {
			syncedAt: honors.syncedAt,
			total: honors.total,
			michelinCount: honors.michelinCount,
			jamesBeardCount: honors.jamesBeardCount,
			items: honors.items
		},
		radar: {
			generatedAt: radar.generatedAt,
			sinceDate: radar.sinceDate,
			totals: radar.totals,
			topCorridors: radar.topCorridors,
			items: radar.items
		},
		byCluster,
		bySegment,
		mapPoints
	};

	return json(payload, {
		headers: { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' }
	});
};
