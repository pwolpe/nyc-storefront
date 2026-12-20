import type {
	BlockLot,
	ClosingSignal,
	LiveReconciliation,
	OpeningSignal,
	SegmentDetail,
	SegmentSummary
} from './types';

export interface CurrentVacancySignals {
	openingsByBbl?: Record<string, OpeningSignal>;
	closingsByBbl?: Record<string, ClosingSignal>;
	liveByBbl?: Record<string, LiveReconciliation>;
}

export type LotLiveStatus =
	| 'reopened'
	| 'evicted'
	| 'closed'
	| 'demolished'
	| 'redevelopment'
	| 'filing'
	| null;

export interface AdjustedLotResult {
	lot: BlockLot;
	changed: boolean;
	dofVacantCount: number;
	dofOccupiedCount: number;
	liveStatus: LotLiveStatus;
	openingSignal: OpeningSignal | null;
	closingSignal: ClosingSignal | null;
	liveRec: LiveReconciliation | null;
}

export interface AdjustedSegmentResult {
	vacant: number;
	total: number;
	rate: number;
	dofVacant: number;
	dofTotal: number;
	dofRate: number;
	reopenedCount: number;
	closedCount: number;
	evictedCount: number;
	redevCount: number;
	filingCount: number;
	activityCount: number;
	netVacantDelta: number;
	adjusted: boolean;
	topLabel: string;
	topSources: string;
	topKind: 'reopened' | 'evicted' | 'closed' | 'redev' | 'filing' | null;
}

function cleanBbl(raw: string | null | undefined): string {
	return (raw || '').split('.')[0].trim();
}

function collectLotBbls(lot: BlockLot): string[] {
	const set = new Set<string>();
	const main = cleanBbl(lot.bbl);
	if (main) set.add(main);
	for (const sf of lot.storefronts) {
		const sb = cleanBbl(sf.bbl);
		if (sb) set.add(sb);
	}
	return [...set];
}

function liveRecToOpeningSignal(rec: LiveReconciliation): OpeningSignal | null {
	if (rec.status === 'reopened') {
		const ratingStr =
			rec.rating && rec.reviewCount ? ` · ${rec.rating}★ (${rec.reviewCount} reviews)` : '';
		return {
			label: rec.businessName,
			detail: `Verified open since DOF ${rec.dofYear}${ratingStr}`,
			kind: 'reopened',
			sources: ['PLACES'],
			date: (rec.verifiedAt || '').slice(0, 10),
			raw: [],
			rating: rec.rating,
			reviewCount: rec.reviewCount
		};
	}
	if (rec.status === 'demolished' || rec.status === 'redevelopment') {
		return {
			label: rec.status === 'demolished' ? 'Demolished' : 'Redevelopment',
			detail:
				rec.status === 'demolished'
					? `Demolished for new construction (flagged vacant in DOF ${rec.dofYear})`
					: `Slated for redevelopment (flagged vacant in DOF ${rec.dofYear})`,
			kind: rec.status,
			sources: rec.source === 'dob_permit' ? ['DOB'] : ['PLACES'],
			date: (rec.verifiedAt || '').slice(0, 10),
			raw: []
		};
	}
	return null;
}

/**
 * Returns true when an OpeningSignal represents a storefront verified as operating
 * (confirmed via Google Places, or post-DOF live NYC Health Dept. inspection / active DCWP license),
 * as opposed to a pending DOB construction permit or pending SLA application.
 */
export function isConfirmedOperatingOpening(sig: OpeningSignal | null | undefined): boolean {
	if (!sig) return false;
	if (sig.kind === 'reopened') return true;
	if (sig.kind === 'opening' && (sig.sources.includes('DOHMH') || sig.sources.includes('DCWP'))) {
		return true;
	}
	return false;
}

/**
 * Computes our single best current understanding of a building's storefront vacancy,
 * folding verified post-DOF reopenings (vacant -> occupied) and post-DOF closings /
 * City Marshal commercial evictions (occupied -> vacant) directly onto the lot.
 */
export function adjustLotForCurrentTruth(
	lot: BlockLot,
	signals: CurrentVacancySignals
): AdjustedLotResult {
	const openingsByBbl = signals.openingsByBbl ?? {};
	const closingsByBbl = signals.closingsByBbl ?? {};
	const liveByBbl = signals.liveByBbl ?? {};

	const bbls = collectLotBbls(lot);
	let liveRec: LiveReconciliation | null = null;
	let openingSignal: OpeningSignal | null = null;
	let closingSignal: ClosingSignal | null = null;

	for (const b of bbls) {
		if (!liveRec && liveByBbl[b]) liveRec = liveByBbl[b];
		if (!openingSignal && openingsByBbl[b]) openingSignal = openingsByBbl[b];
		if (!closingSignal && closingsByBbl[b]) closingSignal = closingsByBbl[b];
	}

	// 1. DOF-vacant building with post-DOF reopening, redevelopment, or opening filing
	if (lot.vacantCount > 0) {
		const liveAsOpening = liveRec ? liveRecToOpeningSignal(liveRec) : null;
		const effOpening = liveAsOpening ?? openingSignal;

		if (isConfirmedOperatingOpening(effOpening) && effOpening) {
			const nextVacant = Math.max(0, lot.vacantCount - 1);
			const nextOccupied = lot.occupiedCount + 1;
			const nextKind: BlockLot['kind'] = nextVacant === 0 ? 'occupied' : 'mixed';
			const normalizedOpening: OpeningSignal =
				effOpening.kind === 'reopened' ? effOpening : { ...effOpening, kind: 'reopened' };
			return {
				lot: {
					...lot,
					vacantCount: nextVacant,
					occupiedCount: nextOccupied,
					kind: nextKind
				},
				changed: true,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: 'reopened',
				openingSignal: normalizedOpening,
				closingSignal: null,
				liveRec
			};
		}

		if (effOpening?.kind === 'demolished' || effOpening?.kind === 'redevelopment') {
			return {
				lot,
				changed: false,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: effOpening.kind,
				openingSignal: effOpening,
				closingSignal: null,
				liveRec
			};
		}

		if (effOpening) {
			return {
				lot,
				changed: false,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: 'filing',
				openingSignal: effOpening,
				closingSignal: null,
				liveRec
			};
		}
	}

	// 2. DOF-occupied building with post-DOF confirmed closure or City Marshal commercial eviction
	if (lot.occupiedCount > 0) {
		const liveClosed = liveRec?.status === 'closed';
		if (liveClosed || closingSignal) {
			const effClosing: ClosingSignal = closingSignal ?? {
				label: liveRec?.businessName ? `${liveRec.businessName} · Closed` : 'Confirmed closed',
				detail: `Verified closed since DOF ${liveRec?.dofYear ?? 2025}`,
				kind: 'closed',
				sources: [],
				date: (liveRec?.verifiedAt || '').slice(0, 10),
				raw: []
			};
			const nextOccupied = Math.max(0, lot.occupiedCount - 1);
			const nextVacant = lot.vacantCount + 1;
			const nextKind: BlockLot['kind'] = nextOccupied === 0 ? 'vacant' : 'mixed';
			return {
				lot: {
					...lot,
					vacantCount: nextVacant,
					occupiedCount: nextOccupied,
					kind: nextKind
				},
				changed: true,
				dofVacantCount: lot.vacantCount,
				dofOccupiedCount: lot.occupiedCount,
				liveStatus: effClosing.kind === 'evicted' ? 'evicted' : 'closed',
				openingSignal: null,
				closingSignal: effClosing,
				liveRec
			};
		}
	}

	return {
		lot,
		changed: false,
		dofVacantCount: lot.vacantCount,
		dofOccupiedCount: lot.occupiedCount,
		liveStatus: null,
		openingSignal: null,
		closingSignal: null,
		liveRec
	};
}

/**
 * Computes a block segment's current net vacancy count and rate by applying confirmed
 * post-DOF reopenings (-1 vacant per physical BBL) and confirmed post-DOF closings /
 * commercial evictions (+1 vacant per physical BBL).
 */
export function adjustSegmentForCurrentTruth(
	seg: SegmentSummary,
	det: SegmentDetail | undefined,
	signals: CurrentVacancySignals
): AdjustedSegmentResult {
	const openingsByBbl = signals.openingsByBbl ?? {};
	const closingsByBbl = signals.closingsByBbl ?? {};
	const liveByBbl = signals.liveByBbl ?? {};

	const seenVacantBbls = new Set<string>();
	const seenOccupiedBbls = new Set<string>();
	const seenActivityBbls = new Set<string>();

	let reopenedCount = 0;
	let closedCount = 0;
	let evictedCount = 0;
	let redevCount = 0;
	let filingCount = 0;

	let topLabel = '';
	let topSources = '';
	let topKind: AdjustedSegmentResult['topKind'] = null;

	const kindPrio: Record<NonNullable<AdjustedSegmentResult['topKind']>, number> = {
		evicted: 5,
		reopened: 4,
		closed: 3,
		redev: 2,
		filing: 1
	};

	const considerTop = (
		kind: NonNullable<AdjustedSegmentResult['topKind']>,
		label: string,
		sources: string
	) => {
		if (!topKind || kindPrio[kind] > kindPrio[topKind]) {
			topKind = kind;
			topLabel = label;
			topSources = sources;
		}
	};

	for (const sf of det?.storefronts ?? []) {
		const b = cleanBbl(sf.bbl);
		if (!b) continue;

		if (sf.vacant) {
			if (seenVacantBbls.has(b)) continue;
			const rec = liveByBbl[b];
			const sig = openingsByBbl[b];
			if (rec?.status === 'reopened' || isConfirmedOperatingOpening(sig)) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				reopenedCount++;
				considerTop(
					'reopened',
					`Reopened · ${rec?.businessName || sig?.label || 'Active business'}`,
					rec?.status === 'reopened' ? 'LIVE' : sig?.sources.join('+') || 'LIVE'
				);
			} else if (
				rec?.status === 'demolished' ||
				rec?.status === 'redevelopment' ||
				sig?.kind === 'demolished' ||
				sig?.kind === 'redevelopment'
			) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				redevCount++;
				considerTop(
					'redev',
					rec?.status === 'demolished' || sig?.kind === 'demolished'
						? 'Demolished · New construction'
						: 'Redevelopment site',
					rec?.source === 'dob_permit' || sig ? 'DOB' : 'LIVE'
				);
			} else if (sig) {
				seenVacantBbls.add(b);
				seenActivityBbls.add(b);
				filingCount++;
				considerTop('filing', sig.label, sig.sources.join('+'));
			}
		} else {
			if (seenOccupiedBbls.has(b)) continue;
			const rec = liveByBbl[b];
			const csig = closingsByBbl[b];
			if (rec?.status === 'closed' || csig) {
				seenOccupiedBbls.add(b);
				seenActivityBbls.add(b);
				closedCount++;
				if (csig?.kind === 'evicted') {
					evictedCount++;
					considerTop(
						'evicted',
						csig.label,
						csig.sources.join('+') || 'MARSHAL'
					);
				} else {
					considerTop(
						'closed',
						csig?.label || (rec?.businessName ? `${rec.businessName} · Closed` : 'Confirmed closed'),
						csig?.sources.join('+') || 'LIVE'
					);
				}
			}
		}
	}

	const dofTotal = seg.total;
	const dofVacant = seg.vacant;
	const dofRate = seg.rate;

	const vacant = Math.max(0, Math.min(dofTotal, dofVacant - reopenedCount + closedCount));
	const rate = dofTotal > 0 ? vacant / dofTotal : 0;
	const netVacantDelta = vacant - dofVacant;

	return {
		vacant,
		total: dofTotal,
		rate,
		dofVacant,
		dofTotal,
		dofRate,
		reopenedCount,
		closedCount,
		evictedCount,
		redevCount,
		filingCount,
		activityCount: seenActivityBbls.size,
		netVacantDelta,
		adjusted: netVacantDelta !== 0,
		topLabel,
		topSources,
		topKind
	};
}
