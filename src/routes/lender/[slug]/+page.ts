import type { LenderPortfolioResponse } from '$lib/types';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, fetch }) => {
	const slug = (params.slug || '').trim();
	if (!slug) {
		return { slug: '', lender: null as LenderPortfolioResponse | null };
	}

	let lender: LenderPortfolioResponse | null = null;
	try {
		const res = await fetch(`/api/lender?slug=${encodeURIComponent(slug)}`);
		if (res.ok) {
			lender = (await res.json()) as LenderPortfolioResponse;
		}
	} catch {
		lender = null;
	}

	return { slug, lender };
};
