import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClusterShard } from '$lib/types';
import { sanitizePulseAddress } from '$lib/buildingSignals';
import { normalizeFrontageAddress } from '$lib/buildingSpaces';
import { isConfirmedOperatingOpening } from '$lib/currentVacancy';
import { getOpeningsIndex } from './openingsIndex';
import { getClosingsIndex } from './closingsIndex';
import { getAllLiveReconciliations } from './liveLedger';
import { lookupCondoBillingBbl } from './condoUnitsIndex';

export interface BblLocation {
	cid: string;
	sid: string;
	lat: number;
	lng: number;
	address: string;
	vacant: boolean;
}

export interface ClusterPulseSummary {
	total: number;
	reopened: number;
	closed: number;
	redev: number;
	filings: number;
	topLabel: string;
	topKind: 'reopened' | 'closed' | 'redev' | 'opening' | 'buildout';
}

export interface PulsePointProps {
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	label: string;
	kind: 'reopened' | 'closed' | 'redev' | 'opening' | 'buildout';
	detail: string;
	date?: string;
	source?: 'google_places' | 'live_web' | 'dob_permit' | 'user_photo' | 'admin';
}

export interface LivePulseResponse {
	generatedAt: string;
	indexUpdatedAt?: string;
	totals: {
		clusters: number;
		totalBuildings: number;
		reopened: number;
		closed: number;
		redev: number;
		filings: number;
	};
	byCluster: Record<string, ClusterPulseSummary>;
	points: GeoJSON.FeatureCollection<GeoJSON.Point, PulsePointProps>;
}

let bblLocCache: Map<string, BblLocation> | null = null;

function resolveClustersDir(): string | null {
	const candidates = [
		join(process.cwd(), 'static/data/clusters'),
		join(process.cwd(), 'build/client/data/clusters')
	];
	for (const p of candidates) {
		if (existsSync(p)) return p;
	}
	return null;
}

export function getBblLocationMap(): Map<string, BblLocation> {
	if (bblLocCache) return bblLocCache;
	const map = new Map<string, BblLocation>();
	const dir = resolveClustersDir();
	if (!dir) {
		bblLocCache = map;
		return map;
	}

	try {
		const files = readdirSync(dir);
		for (const file of files) {
			if (!file.endsWith('.json')) continue;
			try {
				const raw = readFileSync(join(dir, file), 'utf8');
				const shard = JSON.parse(raw) as ClusterShard;
				const cid = shard.cluster?.id;
				if (!cid || !shard.segmentDetails) continue;
				for (const [sid, det] of Object.entries(shard.segmentDetails)) {
					for (const sf of det.storefronts || []) {
						const bbl = (sf.bbl || '').split('.')[0].trim();
						if (!bbl || !Number.isFinite(sf.lat) || !Number.isFinite(sf.lng)) continue;
						const prev = map.get(bbl);
						// Prefer keeping a vacant storefront record when a BBL appears multiple times
						if (!prev || (!prev.vacant && sf.vacant)) {
							map.set(bbl, {
								cid,
								sid,
								lat: sf.lat,
								lng: sf.lng,
								address: sanitizePulseAddress(sf.address, det.streetName),
								vacant: Boolean(sf.vacant)
							});
						}
					}
				}
			} catch {
				// skip corrupt shard
			}
		}
	} catch {
		// non-fatal
	}

	// Alias each condo unit storefront's parent billing BBL (7501+) so all ~3,000 condo buildings
	// resolve at 0ms in business-search, Live Pulse, and prebaked tenant lookups.
	const unitEntries = [...map.entries()];
	for (const [unitBbl, loc] of unitEntries) {
		const billingBbl = lookupCondoBillingBbl(unitBbl);
		if (!billingBbl) continue;
		const prev = map.get(billingBbl);
		if (!prev || (!prev.vacant && loc.vacant)) {
			map.set(billingBbl, loc);
		}
	}

	bblLocCache = map;
	return map;
}

function normAddrKey(raw: string): { num: string; streetTok: string } {
	const s = (raw || '')
		.toLowerCase()
		.split(',')[0]
		.replace(/\bavenue of the americas\b/g, '6th ave')
		.replace(/\bfirst\b/g, '1st')
		.replace(/\bsecond\b/g, '2nd')
		.replace(/\bthird\b/g, '3rd')
		.replace(/\bfourth\b/g, '4th')
		.replace(/\bfifth\b/g, '5th')
		.replace(/\bsixth\b/g, '6th')
		.replace(/\bseventh\b/g, '7th')
		.replace(/\beighth\b/g, '8th')
		.replace(/\bninth\b/g, '9th')
		.replace(/\btenth\b/g, '10th')
		.replace(/\beleventh\b/g, '11th')
		.replace(/\btwelfth\b/g, '12th')
		.trim();
	const m = s.match(/^(\d+[a-z]?(?:-\d+[a-z]?)?)\s+(.+)$/);
	if (!m) return { num: '', streetTok: '' };
	const num = m[1];
	const streetTok =
		m[2]
			.replace(/\b(street|st|avenue|ave|boulevard|blvd|road|rd|place|pl|drive|dr|west|east|north|south|w|e|n|s)\b/g, ' ')
			.replace(/[^a-z0-9]+/g, ' ')
			.trim()
			.split(/\s+/)[0] || '';
	return { num, streetTok };
}

/**
 * Street tokens match exactly, or by prefix for named streets ("christopher" / "christ").
 * Numbered streets must be equal ignoring ordinals: "5" (5 Avenue) is not "58th".
 */
function streetToksMatch(a: string, b: string): boolean {
	if (!a || !b) return false;
	if (/^\d/.test(a) || /^\d/.test(b)) {
		return a.replace(/(st|nd|rd|th)$/, '') === b.replace(/(st|nd|rd|th)$/, '');
	}
	return a === b || a.startsWith(b) || b.startsWith(a);
}

/**
 * Street match allowing one typo ("23rd" vs "33rd"), but not a different street ("warren" vs "murray") and not
 * an adjacent numbered street ("14th" vs "15th"): house numbers line up back-to-back across parallel streets.
 */
function streetToksNearMatch(a: string, b: string): boolean {
	if (streetToksMatch(a, b)) return true;
	if (!a || !b || Math.abs(a.length - b.length) > 1) return false;
	const na = parseInt(a, 10);
	const nb = parseInt(b, 10);
	if (Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) <= 1) return false;
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	const restA = a.slice(i);
	const restB = b.slice(i);
	return restA.slice(1) === restB.slice(1) || restA.slice(1) === restB || restA === restB.slice(1);
}

function isCondoUnitLotOnBlock(bbl: string, boroBlock: string): boolean {
	if (bbl.slice(0, 6) !== boroBlock) return false;
	const lot = parseInt(bbl.slice(6, 10), 10);
	return lot >= 1001 && lot < 7500;
}

/**
 * Resolve an address (and optional coordinate) to a known storefront BBL.
 *
 * An exact house number + street match wins. Otherwise a storefront within 32 m is accepted.
 *
 * Building-level callers must pass `forBbl` (the lot being resolved), which makes the match ownership-aware:
 *   - A condo unit storefront whose Digital Tax Map billing lot is `forBbl` is this building's own store, even
 *     when filed on the other street of a corner or through-block building (2421 Broadway <-> 251 W 89th St).
 *   - A condo unit owned by a different billing lot is never adopted by a condo billing lot (214 W 15th St
 *     1007647505 had been taking 221 W 14th St's store 1007641101, 29 m away behind it).
 *   - Otherwise the proximity fallback needs the same house number on a street one typo away (PLUTO files
 *     1007297508 as "424 West 23rd St"; its storefront is 424 W 33rd St), never the back-to-back street
 *     (45 Warren St is not 45 Murray St), or an unmapped condo unit lot on the same tax block and street
 *     (address ranges, DOF-truncated Queens numbers).
 * A bare-distance match would otherwise adopt a neighbour: a regular lot, another block, or the next street.
 */
export function findLocationByAddressOrCoord(
	address?: string,
	lat?: number | null,
	lng?: number | null,
	opts: { forBbl?: string; boroughCode?: string } = {}
): { bbl: string; loc: BblLocation } | null {
	const map = getBblLocationMap();
	const targetNorm = normalizeFrontageAddress(address || '');
	const target = normAddrKey(address || '');
	const forBbl = opts.forBbl && /^[1-5]\d{9}$/.test(opts.forBbl) ? opts.forBbl : null;
	const forBlock = forBbl ? forBbl.slice(0, 6) : null;
	const forIsCondoBilling = forBbl ? parseInt(forBbl.slice(6, 10), 10) >= 7500 : false;
	const reqBoro =
		(opts.boroughCode && /^[1-5]$/.test(opts.boroughCode) ? opts.boroughCode : null) ||
		(forBbl ? forBbl[0] : null);
	let best: { bbl: string; loc: BblLocation; score: number } | null = null;

	for (const [bbl, loc] of map.entries()) {
		if (reqBoro && bbl[0] !== reqBoro) continue;

		let distM = Infinity;
		if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
			const dLat = (loc.lat - lat) * 111320;
			const dLng = (loc.lng - lng) * 111320 * 0.758;
			distM = Math.hypot(dLat, dLng);
			if (distM > 140) continue;
		} else if (!targetNorm && !target.num) {
			continue;
		}

		const candNorm = normalizeFrontageAddress(loc.address);
		const cand = normAddrKey(loc.address);
		const exactCanonical = Boolean(
			targetNorm && candNorm && targetNorm.compactKey === candNorm.compactKey
		);
		const numMatch = Boolean(target.num && cand.num && target.num === cand.num);
		const streetMatch = Boolean(
			(targetNorm && candNorm && targetNorm.compactStreetKey === candNorm.compactStreetKey) ||
				(!targetNorm && streetToksMatch(target.streetTok, cand.streetTok))
		);
		const ownerBilling = forBbl ? lookupCondoBillingBbl(bbl) : null;

		let score = Infinity;
		if (ownerBilling && ownerBilling === forBbl) {
			score = distM < Infinity ? distM * 0.05 : 0.5;
		} else if (ownerBilling && forIsCondoBilling) {
			continue;
		} else if (exactCanonical) {
			score = distM < Infinity ? distM * 0.1 : 1;
		} else if (
			forBbl &&
			distM <= 32 &&
			((numMatch && streetToksNearMatch(target.streetTok, cand.streetTok)) ||
				(streetMatch && !ownerBilling && forBlock !== null && isCondoUnitLotOnBlock(bbl, forBlock)))
		) {
			score = distM + 40;
		} else {
			continue;
		}

		if (!best || score < best.score) {
			best = { bbl, loc, score };
		}
	}

	return best ? { bbl: best.bbl, loc: best.loc } : null;
}

/**
 * Returns the nearest commercial cluster + street segment context for any NYC coordinate
 * (used so valid NYC BBLs not filed in DOF — e.g. Pastis at 52 Gansevoort St — still open
 * directly at `/building/{exactBbl}/{address-slug}`).
 */
export function findNearestClusterContext(
	lat: number,
	lng: number,
	maxDistM = 1500
): { cid: string; sid: string; address: string; lat: number; lng: number } | null {
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
	const map = getBblLocationMap();
	let best: BblLocation | null = null;
	let bestDist = maxDistM;
	for (const loc of map.values()) {
		if (Math.abs(loc.lat - lat) > 0.018 || Math.abs(loc.lng - lng) > 0.024) continue;
		const dLat = (loc.lat - lat) * 111320;
		const dLng = (loc.lng - lng) * 111320 * 0.758;
		const distM = Math.hypot(dLat, dLng);
		if (distM < bestDist) {
			bestDist = distM;
			best = loc;
		}
	}
	return best
		? { cid: best.cid, sid: best.sid, address: best.address, lat: best.lat, lng: best.lng }
		: null;
}

export function buildLivePulsePayload(): LivePulseResponse {
	const locMap = getBblLocationMap();
	const openingsIdx = getOpeningsIndex();
	const openings = openingsIdx?.byBbl ?? {};
	const closingsIdx = getClosingsIndex();
	const closings = closingsIdx?.byBbl ?? {};
	const live = getAllLiveReconciliations();

	const byCluster: Record<string, ClusterPulseSummary> = {};
	const features: Array<GeoJSON.Feature<GeoJSON.Point, PulsePointProps>> = [];

	// Deduplicate by physical location (cid + address/coord) so condo alias BBLs don't double-count
	const seenPlace = new Set<string>();
	let totalReopened = 0;
	let totalClosed = 0;
	let totalRedev = 0;
	let totalFilings = 0;

	const ensureCluster = (cid: string): ClusterPulseSummary => {
		if (!byCluster[cid]) {
			byCluster[cid] = {
				total: 0,
				reopened: 0,
				closed: 0,
				redev: 0,
				filings: 0,
				topLabel: '',
				topKind: 'buildout'
			};
		}
		return byCluster[cid];
	};

	const kindPriority: Record<PulsePointProps['kind'], number> = {
		reopened: 5,
		closed: 4,
		redev: 3,
		opening: 2,
		buildout: 1
	};

	const addSignal = (
		bbl: string,
		loc: BblLocation,
		kind: PulsePointProps['kind'],
		label: string,
		detail: string,
		rawDate?: string,
		source?: PulsePointProps['source']
	) => {
		const placeKey = `${loc.cid}:${Math.round(loc.lat * 20000)},${Math.round(loc.lng * 20000)}`;
		if (seenPlace.has(placeKey)) return;
		seenPlace.add(placeKey);

		const c = ensureCluster(loc.cid);
		c.total++;
		if (kind === 'reopened') {
			c.reopened++;
			totalReopened++;
		} else if (kind === 'closed') {
			c.closed++;
			totalClosed++;
		} else if (kind === 'redev') {
			c.redev++;
			totalRedev++;
		} else {
			c.filings++;
			totalFilings++;
		}

		if (!c.topLabel || kindPriority[kind] > kindPriority[c.topKind]) {
			c.topLabel = label;
			c.topKind = kind;
		}

		const isoDate =
			rawDate && /^\d{4}-\d{2}-\d{2}/.test(rawDate.trim()) ? rawDate.trim().slice(0, 10) : undefined;

		features.push({
			type: 'Feature',
			geometry: {
				type: 'Point',
				coordinates: [loc.lng, loc.lat]
			},
			properties: {
				bbl,
				cid: loc.cid,
				sid: loc.sid,
				address: loc.address,
				label,
				kind,
				detail,
				...(isoDate ? { date: isoDate } : {}),
				...(source ? { source } : {})
			}
		});
	};

	// Skip upper-floor corporate HQs mistakenly flagged as ground-floor retail reopenings
	const NON_RETAIL_CORP_HQ_RE =
		/^(blackstone|kkr|apollo global|carlyle group|citadel|goldman sachs|morgan stanley|jpmorgan|blackrock|bridgewater|two sigma|point72|millennium management|kirkland\s*&\s*ellis|skadden|wachtell|cravath|sullivan\s*&\s*cromwell|mckinsey|bain\s*&\s*company|boston consulting|deloitte|pwc|ey\b|kpmg)$/i;

	// 1. Live verified reconciliations take top precedence (reopened, demolished, redevelopment)
	for (const [bbl, rec] of Object.entries(live)) {
		const loc = locMap.get(bbl);
		if (!loc) continue;
		if (rec.status === 'reopened') {
			if (NON_RETAIL_CORP_HQ_RE.test((rec.businessName || '').trim())) continue;
			const ratingBit = rec.rating ? ` · ${rec.rating.toFixed(1)}★` : '';
			const detail =
				rec.source === 'user_photo'
					? `Community photo · AI-verified open${rec.note ? ` — ${rec.note}` : ''}`
					: `Confirmed reopened since DOF ${rec.dofYear}${ratingBit}`;
			addSignal(bbl, loc, 'reopened', rec.businessName, detail, rec.verifiedAt, rec.source);
		} else if (rec.status === 'closed' || rec.status === 'vacant') {
			const detail =
				rec.source === 'user_photo'
					? `Community photo · AI-verified vacant${rec.note ? ` — ${rec.note}` : ''}`
					: `Confirmed closed since DOF ${rec.dofYear}`;
			const lbl =
				rec.status === 'vacant'
					? rec.businessName || 'Vacant storefront'
					: rec.businessName
						? `${rec.businessName} · Closed`
						: 'Confirmed closed';
			addSignal(bbl, loc, 'closed', lbl, detail, rec.verifiedAt, rec.source);
		} else if (rec.status === 'demolished' || rec.status === 'redevelopment') {
			const detail =
				rec.source === 'user_photo'
					? `Community photo · AI-verified construction${rec.note ? ` — ${rec.note}` : ''}`
					: rec.status === 'demolished'
						? 'Demolished for new construction'
						: 'Slated for redevelopment';
			addSignal(
				bbl,
				loc,
				'redev',
				rec.businessName || (rec.status === 'demolished' ? 'Demolished' : 'Redevelopment site'),
				detail,
				rec.verifiedAt,
				rec.source
			);
		}
	}

	// 2. Prebuilt post-DOF openings, liquor licenses, DOB buildouts, and demolition/new-building filings
	for (const [bbl, sig] of Object.entries(openings)) {
		const loc = locMap.get(bbl);
		if (!loc || !loc.vacant) continue;
		const kind: PulsePointProps['kind'] =
			isConfirmedOperatingOpening(sig)
				? 'reopened'
				: sig.kind === 'demolished' || sig.kind === 'redevelopment'
					? 'redev'
					: sig.kind === 'opening' || sig.kind === 'license'
						? 'opening'
						: 'buildout';
		addSignal(
			bbl,
			loc,
			kind,
			sig.label,
			sig.detail || sig.sources.join(' + '),
			sig.date || sig.placesCheckedAt
		);
	}

	// 3. Prebuilt post-DOF commercial closings (City Marshal evictions, unreopened DOHMH closures, unreplaced SLA expirations)
	for (const [bbl, sig] of Object.entries(closings)) {
		const loc = locMap.get(bbl);
		if (!loc || loc.vacant) continue;
		addSignal(
			bbl,
			loc,
			'closed',
			sig.label,
			sig.detail || sig.sources.join(' + '),
			sig.date
		);
	}

	const latestIndexUpdatedAt =
		[openingsIdx?.generatedAt, closingsIdx?.generatedAt].filter(Boolean).sort().pop() || undefined;

	return {
		generatedAt: new Date().toISOString(),
		indexUpdatedAt: latestIndexUpdatedAt,
		totals: {
			clusters: Object.keys(byCluster).length,
			totalBuildings: features.length,
			reopened: totalReopened,
			closed: totalClosed,
			redev: totalRedev,
			filings: totalFilings
		},
		byCluster,
		points: {
			type: 'FeatureCollection',
			features
		}
	};
}
