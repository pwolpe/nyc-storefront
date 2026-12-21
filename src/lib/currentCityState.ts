import type { ClusterProps, ClustersFile } from './types';
import type { ClusterPulseSummary, LivePulseResponse } from './server/pulseIndex';

export interface AdjustedClusterState {
	cluster: ClusterProps;
	dofVacant: number;
	dofRate: number;
	currentVacant: number;
	currentRate: number;
	totalStorefronts: number;
	reopened: number;
	closed: number;
	redev: number;
	filings: number;
	totalActivity: number;
	netDelta: number; // currentVacant - dofVacant (positive = more empty, negative = fewer empty)
	netOpenings: number; // reopened - closed (positive = net filled)
	/** Effective trajectory combining 2024->2025 DOF YoY + 2026 live adjustment */
	effectiveYoy: number | null;
	adjusted: boolean;
	topLabel: string;
	topKind: ClusterPulseSummary['topKind'] | null;
}

export interface AdjustedBoroughState {
	borough: string;
	clusterCount: number;
	totalStorefronts: number;
	dofVacant: number;
	dofRate: number;
	currentVacant: number;
	currentRate: number;
	reopened: number;
	closed: number;
	redev: number;
	filings: number;
	netDelta: number;
	netOpenings: number;
}

export interface StarterClusterItem {
	label: string;
	stat: string;
	tone: 'hot' | 'better' | 'worse';
	cluster: ClusterProps;
	state: AdjustedClusterState;
}

export interface CurrentCityState {
	dofYear: number;
	totalStorefronts: number;
	dofVacant: number;
	dofRate: number;
	currentVacant: number;
	currentRate: number;
	reopened: number;
	closed: number;
	redev: number;
	filings: number;
	totalActiveSites: number;
	netDelta: number; // currentVacant - dofVacant
	netOpenings: number; // reopened - closed
	rateDelta: number; // currentRate - dofRate
	adjusted: boolean;
	byCluster: Record<string, AdjustedClusterState>;
	clusters: AdjustedClusterState[];
	byBorough: AdjustedBoroughState[];
	trendBreakdown: {
		improving: number;
		worsening: number;
		stuck: number;
	};
}

const BOROUGH_ORDER = ['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'];

/**
 * Computes the single unified "Est. Current" state across every NYC cluster, borough,
 * and citywide total by folding verified post-DOF reopenings (-1 vacant) and confirmed
 * closings/evictions (+1 vacant) directly onto the latest DOF baseline.
 *
 * Used identically by Main Map (/), Cluster, Pulse, and Trends so every page stays
 * mathematically consistent.
 */
export function computeCurrentCityState(
	clustersData: ClustersFile,
	pulse: LivePulseResponse | null | undefined
): CurrentCityState {
	const dofHistory = clustersData.meta.dofHistory ?? [];
	const dofYear =
		clustersData.meta.latestDofYear ?? dofHistory[dofHistory.length - 1]?.year ?? 2025;

	const byCluster: Record<string, AdjustedClusterState> = {};
	const clusters: AdjustedClusterState[] = [];

	const boroMap = new Map<
		string,
		{
			borough: string;
			clusterCount: number;
			totalStorefronts: number;
			dofVacant: number;
			currentVacant: number;
			reopened: number;
			closed: number;
			redev: number;
			filings: number;
		}
	>();
	for (const b of BOROUGH_ORDER) {
		boroMap.set(b, {
			borough: b,
			clusterCount: 0,
			totalStorefronts: 0,
			dofVacant: 0,
			currentVacant: 0,
			reopened: 0,
			closed: 0,
			redev: 0,
			filings: 0
		});
	}

	let sumTotal = 0;
	let sumDofVacant = 0;
	let sumCurrentVacant = 0;
	let sumReopened = 0;
	let sumClosed = 0;
	let sumRedev = 0;
	let sumFilings = 0;
	let improving = 0;
	let worsening = 0;
	let stuck = 0;

	for (const feat of clustersData.clusters.features) {
		const c = feat.properties;
		const p = pulse?.byCluster?.[c.id] ?? null;
		const total = c.total_storefronts || 0;
		const dofVac = c.vacant_storefronts || 0;
		const dofRate = total > 0 ? dofVac / total : c.vacancy_rate;

		const reopened = p?.reopened ?? 0;
		const closed = p?.closed ?? 0;
		const redev = p?.redev ?? 0;
		const filings = p?.filings ?? 0;
		const totalActivity = p?.total ?? 0;

		const currentVac = Math.max(0, Math.min(total, dofVac - reopened + closed));
		const currentRate = total > 0 ? currentVac / total : dofRate;
		const netDelta = currentVac - dofVac;
		const netOpenings = reopened - closed;

		// Effective trajectory: 2024->2025 DOF rate change plus any 2026 live rate shift
		const liveRateShift = currentRate - dofRate;
		const effectiveYoy =
			typeof c.yoy_change === 'number'
				? c.yoy_change + liveRateShift
				: netDelta !== 0
					? liveRateShift
					: null;

		const st: AdjustedClusterState = {
			cluster: c,
			dofVacant: dofVac,
			dofRate,
			currentVacant: currentVac,
			currentRate,
			totalStorefronts: total,
			reopened,
			closed,
			redev,
			filings,
			totalActivity,
			netDelta,
			netOpenings,
			effectiveYoy,
			adjusted: netDelta !== 0,
			topLabel: p?.topLabel ?? '',
			topKind: p?.topKind ?? null
		};

		byCluster[c.id] = st;
		clusters.push(st);

		sumTotal += total;
		sumDofVacant += dofVac;
		sumCurrentVacant += currentVac;
		sumReopened += reopened;
		sumClosed += closed;
		sumRedev += redev;
		sumFilings += filings;

		const yoy = effectiveYoy ?? 0;
		if (yoy <= -0.015) improving++;
		else if (yoy >= 0.015) worsening++;
		else if (currentRate >= 0.16) stuck++;

		const bRow = boroMap.get(c.borough);
		if (bRow) {
			bRow.clusterCount++;
			bRow.totalStorefronts += total;
			bRow.dofVacant += dofVac;
			bRow.currentVacant += currentVac;
			bRow.reopened += reopened;
			bRow.closed += closed;
			bRow.redev += redev;
			bRow.filings += filings;
		}
	}

	const totalStorefronts = sumTotal || clustersData.meta.totalStorefronts;
	const dofVacant = sumTotal > 0 ? sumDofVacant : clustersData.meta.vacantStorefronts;
	const dofRate = totalStorefronts > 0 ? dofVacant / totalStorefronts : clustersData.meta.citywideRate;
	const currentVacant = sumTotal > 0 ? sumCurrentVacant : dofVacant;
	const currentRate = totalStorefronts > 0 ? currentVacant / totalStorefronts : dofRate;

	const byBorough: AdjustedBoroughState[] = [...boroMap.values()].map((b) => ({
		...b,
		dofRate: b.totalStorefronts > 0 ? b.dofVacant / b.totalStorefronts : 0,
		currentRate: b.totalStorefronts > 0 ? b.currentVacant / b.totalStorefronts : 0,
		netDelta: b.currentVacant - b.dofVacant,
		netOpenings: b.reopened - b.closed
	}));

	return {
		dofYear,
		totalStorefronts,
		dofVacant,
		dofRate,
		currentVacant,
		currentRate,
		reopened: sumReopened,
		closed: sumClosed,
		redev: sumRedev,
		filings: sumFilings,
		totalActiveSites: pulse?.totals.totalBuildings ?? sumReopened + sumClosed + sumRedev + sumFilings,
		netDelta: currentVacant - dofVacant,
		netOpenings: sumReopened - sumClosed,
		rateDelta: currentRate - dofRate,
		adjusted: currentVacant !== dofVacant,
		byCluster,
		clusters,
		byBorough,
		trendBreakdown: { improving, worsening, stuck }
	};
}

/**
 * Selects live-adjusted notable starter clusters (Most empty / Rebound / Fastest rising)
 * for the Main Map idle card so featured chips always match live polygon colors.
 */
export function selectStarterClusters(
	cityState: CurrentCityState,
	fmtPct: (v: number, digits?: number) => string,
	fmtDeltaPts: (v: number | null | undefined, digits?: number) => string
): StarterClusterItem[] {
	const big = cityState.clusters.filter((s) => s.totalStorefronts >= 65);
	const hardest = [...big].sort((a, b) => b.currentRate - a.currentRate)[0];
	const rebound = [...big]
		.filter(
			(s) =>
				typeof s.effectiveYoy === 'number' &&
				s.effectiveYoy <= -0.02 &&
				s.cluster.id !== hardest?.cluster.id
		)
		.sort((a, b) => (a.effectiveYoy ?? 0) - (b.effectiveYoy ?? 0))[0];
	const rising = [...big]
		.filter(
			(s) =>
				typeof s.effectiveYoy === 'number' &&
				s.effectiveYoy >= 0.02 &&
				s.cluster.id !== hardest?.cluster.id &&
				s.cluster.id !== rebound?.cluster.id
		)
		.sort((a, b) => (b.effectiveYoy ?? 0) - (a.effectiveYoy ?? 0))[0];

	const items: StarterClusterItem[] = [];
	if (hardest) {
		items.push({
			label: 'Most empty',
			stat: fmtPct(hardest.currentRate, 0),
			tone: 'hot',
			cluster: hardest.cluster,
			state: hardest
		});
	}
	if (rebound) {
		items.push({
			label: 'Rebound',
			stat: fmtDeltaPts(rebound.effectiveYoy, 1),
			tone: 'better',
			cluster: rebound.cluster,
			state: rebound
		});
	}
	if (rising) {
		items.push({
			label: 'Fastest rising',
			stat: fmtDeltaPts(rising.effectiveYoy, 1),
			tone: 'worse',
			cluster: rising.cluster,
			state: rising
		});
	}
	return items;
}
