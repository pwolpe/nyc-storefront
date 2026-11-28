import type { LayoutLoad } from './$types';
import type { ClustersFile, ComptrollerSummary, OpeningsIndexFile } from '$lib/types';

export const load: LayoutLoad = async ({ fetch }) => {
	const [clustersRes, comptrollerRes, openingsRes] = await Promise.all([
		fetch('/data/nyc-clusters.json'),
		fetch('/data/comptroller-summary.json'),
		fetch('/data/nyc-openings-index.json')
	]);
	const clustersData: ClustersFile = await clustersRes.json();
	const comptroller: ComptrollerSummary | null = comptrollerRes.ok
		? await comptrollerRes.json()
		: null;
	const openings: OpeningsIndexFile | null = openingsRes.ok ? await openingsRes.json() : null;
	return { clustersData, comptroller, openings };
};
