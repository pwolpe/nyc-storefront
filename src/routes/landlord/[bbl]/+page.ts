import { browser } from '$app/environment';
import { landlordAcrisClientCache, xrayClientCache } from '$lib/clientCache';
import type { LandlordAcrisResponse, LandlordXrayResponse } from '$lib/types';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, url, fetch }) => {
	const bbl = (params.bbl || '').split('.')[0].replace(/\D/g, '').trim();
	const ownerParam = (url.searchParams.get('owner') || '').trim();

	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return {
			bbl,
			ownerParam,
			xray: null as LandlordXrayResponse | null,
			acris: null as LandlordAcrisResponse | null,
			acrisBblKey: ''
		};
	}

	const xrayCacheKey = ownerParam ? `${bbl}|${ownerParam.toUpperCase()}` : bbl;
	let xray: LandlordXrayResponse | null = browser ? (xrayClientCache.get(xrayCacheKey) ?? null) : null;

	if (!xray) {
		try {
			const qs = new URLSearchParams({ bbl, owner: ownerParam });
			const res = await fetch(`/api/landlord-xray?${qs.toString()}`);
			if (res.ok) {
				xray = (await res.json()) as LandlordXrayResponse;
				if (browser && xray) {
					xrayClientCache.set(xrayCacheKey, xray);
				}
			}
		} catch {
			xray = null;
		}
	}

	let acrisBblKey = '';
	let acris: LandlordAcrisResponse | null = null;

	if (xray) {
		const bblSet = new Set<string>([xray.bbl]);
		for (const b of xray.buildings ?? []) bblSet.add(b.bbl);
		for (const b of xray.otherBuildings ?? []) bblSet.add(b.bbl);
		const sortedBbls = [...bblSet].filter((x) => /^[1-5]\d{9}$/.test(x)).sort().slice(0, 35);
		acrisBblKey = sortedBbls.join(',');

		if (acrisBblKey) {
			acris = browser ? (landlordAcrisClientCache.get(acrisBblKey) ?? null) : null;
			if (!acris) {
				try {
					const acrisReq = fetch(`/api/landlord-acris?bbls=${encodeURIComponent(acrisBblKey)}`)
						.then(async (r) => (r.ok ? ((await r.json()) as LandlordAcrisResponse) : null))
						.catch(() => null);

					// On SSR, cap wait at 4.5s so slow upstream Socrata never stalls initial HTML;
					// if it doesn't beat the timer, the page hydrates ACRIS asynchronously on the client.
					acris = browser
						? await acrisReq
						: await Promise.race([
								acrisReq,
								new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500))
							]);

					if (browser && acris) {
						landlordAcrisClientCache.set(acrisBblKey, acris);
					}
				} catch {
					acris = null;
				}
			}
		}
	}

	return {
		bbl,
		ownerParam,
		xray,
		acris,
		acrisBblKey
	};
};
