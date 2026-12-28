import type { PageLoad } from './$types';
import { getComptrollerSummary } from '$lib/staticDataCache';

export const load: PageLoad = async ({ fetch }) => {
	const comptroller = await getComptrollerSummary(fetch);
	return { comptroller };
};
