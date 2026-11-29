import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClusterShard } from '$lib/types';
import { sanitizePulseAddress } from '$lib/buildingSignals';
import { getOpeningsIndex } from './openingsIndex';
import { getAllLiveReconciliations } from './liveLedger';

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
	redev: number;
	filings: number;
	topLabel: string;
	topKind: 'reopened' | 'redev' | 'opening' | 'buildout';
}

export interface PulsePointProps {
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	label: string;
	kind: 'reopened' | 'redev' | 'opening' | 'buildout';
	detail: string;
	date?: string;
}

export interface LivePulseResponse {
	generatedAt: string;
	indexUpdatedAt?: string;
	totals: {
		clusters: number;
		totalBuildings: number;
		reopened: number;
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

export function findLocationByAddressOrCoord(
	address?: string,
	lat?: number | null,
	lng?: number | null
): { bbl: string; loc: BblLocation } | null {
	const map = getBblLocationMap();
	const target = normAddrKey(address || '');
	let best: { bbl: string; loc: BblLocation; score: number } | null = null;

	for (const [bbl, loc] of map.entries()) {
		let distM = Infinity;
		if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
			const dLat = (loc.lat - lat) * 111320;
			const dLng = (loc.lng - lng) * 111320 * 0.758;
			distM = Math.hypot(dLat, dLng);
			if (distM > 140) continue;
		} else if (!target.num) {
			continue;
		}

		const cand = normAddrKey(loc.address);
		const numMatch = Boolean(target.num && cand.num && target.num === cand.num);
		const streetMatch = Boolean(
			target.streetTok &&
				cand.streetTok &&
				(cand.streetTok === target.streetTok ||
					cand.streetTok.startsWith(target.streetTok) ||
					target.streetTok.startsWith(cand.streetTok))
		);

		let score = Infinity;
		if (numMatch && streetMatch) {
			score = distM < Infinity ? distM * 0.1 : 1;
		} else if (distM <= 32) {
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

export function buildLivePulsePayload(): LivePulseResponse {
	const locMap = getBblLocationMap();
	const openingsIdx = getOpeningsIndex();
	const openings = openingsIdx?.byBbl ?? {};
	const live = getAllLiveReconciliations();

	const byCluster: Record<string, ClusterPulseSummary> = {};
	const features: Array<GeoJSON.Feature<GeoJSON.Point, PulsePointProps>> = [];

	// Deduplicate by physical location (cid + address/coord) so condo alias BBLs don't double-count
	const seenPlace = new Set<string>();
	let totalReopened = 0;
	let totalRedev = 0;
	let totalFilings = 0;

	const ensureCluster = (cid: string): ClusterPulseSummary => {
		if (!byCluster[cid]) {
			byCluster[cid] = {
				total: 0,
				reopened: 0,
				redev: 0,
				filings: 0,
				topLabel: '',
				topKind: 'buildout'
			};
		}
		return byCluster[cid];
	};

	const kindPriority: Record<PulsePointProps['kind'], number> = {
		reopened: 4,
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
		rawDate?: string
	) => {
		const placeKey = `${loc.cid}:${Math.round(loc.lat * 20000)},${Math.round(loc.lng * 20000)}`;
		if (seenPlace.has(placeKey)) return;
		seenPlace.add(placeKey);

		const c = ensureCluster(loc.cid);
		c.total++;
		if (kind === 'reopened') {
			c.reopened++;
			totalReopened++;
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
				...(isoDate ? { date: isoDate } : {})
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
			addSignal(
				bbl,
				loc,
				'reopened',
				rec.businessName,
				`Confirmed reopened since DOF ${rec.dofYear}${ratingBit}`,
				rec.verifiedAt
			);
		} else if (rec.status === 'demolished' || rec.status === 'redevelopment') {
			addSignal(
				bbl,
				loc,
				'redev',
				rec.businessName || (rec.status === 'demolished' ? 'Demolished' : 'Redevelopment site'),
				rec.status === 'demolished' ? 'Demolished for new construction' : 'Slated for redevelopment',
				rec.verifiedAt
			);
		}
	}

	// 2. Prebuilt post-DOF openings, liquor licenses, DOB buildouts, and demolition/new-building filings
	for (const [bbl, sig] of Object.entries(openings)) {
		const loc = locMap.get(bbl);
		if (!loc || !loc.vacant) continue;
		const kind: PulsePointProps['kind'] =
			sig.kind === 'reopened'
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

	return {
		generatedAt: new Date().toISOString(),
		indexUpdatedAt: openingsIdx?.generatedAt,
		totals: {
			clusters: Object.keys(byCluster).length,
			totalBuildings: features.length,
			reopened: totalReopened,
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
