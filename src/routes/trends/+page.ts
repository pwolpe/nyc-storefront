import type { PageLoad } from './$types';
import { getComptrollerSummary, getFullCorridorContext } from '$lib/staticDataCache';

export const load: PageLoad = async ({ fetch }) => {
	const [comptroller, corridorContext] = await Promise.all([
		getComptrollerSummary(fetch),
		getFullCorridorContext(fetch)
	]);
	return { comptroller, corridorContext };
};
