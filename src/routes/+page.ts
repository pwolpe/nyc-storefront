import type { PageLoad } from './$types';
import { getComptrollerSummary, getFullClustersData } from '$lib/staticDataCache';

export const load: PageLoad = async ({ fetch }) => {
	const [clustersData, comptroller] = await Promise.all([
		getFullClustersData(fetch),
		getComptrollerSummary(fetch)
	]);
	return { clustersData, comptroller };
};
