import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import { cleanAcrisPartyName } from '$lib/acrisParties';
import {
	detectAdjacentAssemblage,
	parseAffordableHousing,
	parseAirRightsTransfers,
	parseHpdAep,
	parseMajorDobFilings,
	parsePopsSpace,
	parseZapActions,
	type SameBlockPlutoLot
} from '$lib/buildingIntel';
import { extractCmbsAssetForAddress } from '$lib/cmbsParser';
import { classifyAssetClassFromPluto } from '$lib/realEstateGraph';
import { callOpenRouter, getFastModel, getOpenRouterKey } from '$lib/server/openrouter';
import { sanitizeFactualProse } from '$lib/proseSanitizer';
import { buildingHref } from '$lib/urls';
import type { BuildingRealEstateIntel, CmbsLoanIntel } from '$lib/types';
import type { RequestHandler } from './$types';

const intelCache = new PersistentCache<BuildingRealEstateIntel>(
	'building-intel-v2',
	1000 * 60 * 60 * 24, // 24h fresh
	2500,
	1000 * 60 * 60 * 24 * 14 // 14d SWR
);

const BORO_TITLE: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const SEC_HEADERS = {
	'User-Agent': 'NYCRealEstateAtlas/1.0 (contact@nycstorefront.com)',
	Accept: 'application/json, application/xml, text/xml, */*'
};

function escSoql(s: string): string {
	return s.replace(/'/g, "''");
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500): Promise<T[]> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const res = await globalThis.fetch(url, {
			signal: controller.signal,
			headers: socrataHeaders(url)
		});
		clearTimeout(timer);
		if (!res.ok) return [];
		const data = await res.json();
		return Array.isArray(data) ? data : [];
	} catch {
		return [];
	}
}

/**
 * Fetches live SEC EDGAR ABS-EE (CMBS) loan-level asset intelligence (EX-102 XML)
 * for qualifying commercial, office, hotel, or large multifamily NYC buildings.
 */
async function lookupSecCmbsForAddress(address: string): Promise<CmbsLoanIntel | null> {
	const cleanAddr = (address || '')
		.replace(/\bAve\b/gi, 'Avenue')
		.replace(/\bSt\b/gi, 'Street')
		.replace(/\bPlz\b/gi, 'Plaza')
		.replace(/\bBlvd\b/gi, 'Boulevard')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleanAddr || !/^\d+/.test(cleanAddr)) return null;

	try {
		const searchUrl =
			'https://efts.sec.gov/LATEST/search-index?' +
			new URLSearchParams({
				q: `"${cleanAddr}"`,
				forms: 'ABS-EE',
				dateRange: 'custom',
				startdt: '2024-01-01',
				enddt: '2028-01-01'
			}).toString();

		const sRes = await globalThis.fetch(searchUrl, {
			headers: SEC_HEADERS,
			signal: AbortSignal.timeout(5500)
		});
		if (!sRes.ok) return null;
		const sData = (await sRes.json()) as {
			hits?: {
				hits?: Array<{
					_id?: string;
					_source?: {
						ciks?: string[];
						display_names?: string[];
						file_date?: string;
						file_type?: string;
					};
				}>;
			};
		};
		const hits = sData?.hits?.hits ?? [];
		if (hits.length === 0) return null;

		// Group hits by distinct trust (CIK), preferring EX-102 hits and newest filing date first.
		// If a trust's newest EX-102 no longer contains the asset (e.g., loan paid off while EX-103 kept a comment),
		// keep one earlier filing from that trust as a fallback candidate so we still recover the latest reported CMBS tape.
		type SecHit = NonNullable<NonNullable<typeof sData.hits>['hits']>[number];
		const validHits = hits.filter((h) => h._id && h._source?.ciks?.[0]);
		const byCik = new Map<string, SecHit[]>();
		for (const h of validHits) {
			const cik = String(parseInt(h._source!.ciks![0], 10));
			const arr = byCik.get(cik) ?? [];
			arr.push(h);
			byCik.set(cik, arr);
		}

		const candidates: SecHit[] = [];
		const fallbacks: SecHit[] = [];
		const seenAdsh = new Set<string>();
		const pushUnique = (target: SecHit[], h: SecHit | undefined) => {
			if (!h?._id) return;
			const adsh = h._id.split(':')[0];
			if (!adsh || seenAdsh.has(adsh)) return;
			seenAdsh.add(adsh);
			target.push(h);
		};

		for (const list of byCik.values()) {
			list.sort((a, b) => {
				const a102 = a._source?.file_type === 'EX-102' ? 1 : 0;
				const b102 = b._source?.file_type === 'EX-102' ? 1 : 0;
				if (b102 !== a102) return b102 - a102;
				return (b._source?.file_date || '').localeCompare(a._source?.file_date || '');
			});
			pushUnique(candidates, list[0]);
			// Pick an earlier filing (~midpoint in time) as fallback if newest monthly tape exited the pool
			if (list.length >= 2) {
				const byDate = [...list].sort((a, b) =>
					(b._source?.file_date || '').localeCompare(a._source?.file_date || '')
				);
				const mid = byDate[Math.min(byDate.length - 1, Math.max(1, Math.floor(byDate.length * 0.6)))];
				pushUnique(fallbacks, mid);
				if (byDate.length >= 4) {
					pushUnique(fallbacks, byDate[byDate.length - 1]);
				}
			}
		}

		candidates.sort((a, b) => (b._source?.file_date || '').localeCompare(a._source?.file_date || ''));
		const ordered = [...candidates.slice(0, 3), ...fallbacks.slice(0, 2)].slice(0, 4);

		for (const hit of ordered) {
			const [adsh, matchedFile] = (hit._id || '').split(':');
			const cikNum = String(parseInt(hit._source!.ciks![0], 10));
			const adshCompact = adsh.replace(/-/g, '');
			const trustRaw = (hit._source?.display_names?.[0] || 'CMBS Trust')
				.replace(/\s*\(CIK\s+\d+\)\s*$/i, '')
				.trim();
			const filingDate = hit._source?.file_date || '';

			let ex102Name: string | null =
				matchedFile && /102.*\.xml$/i.test(matchedFile) ? matchedFile : null;

			if (!ex102Name) {
				// Find the EX-102 asset XML inside the filing directory (avoid huge >4.5MB files)
				const dirRes = await globalThis.fetch(
					`https://www.sec.gov/Archives/edgar/data/${cikNum}/${adshCompact}/index.json`,
					{ headers: SEC_HEADERS, signal: AbortSignal.timeout(4500) }
				);
				if (!dirRes.ok) continue;
				const dirJson = (await dirRes.json()) as {
					directory?: { item?: Array<{ name?: string; size?: string }> };
				};
				const ex102 = (dirJson?.directory?.item ?? []).find(
					(i) => i.name && /102.*\.xml$/i.test(i.name) && (!i.size || Number(i.size) < 4_500_000)
				);
				ex102Name = ex102?.name ?? null;
			}
			if (!ex102Name) continue;

			const xmlUrl = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${adshCompact}/${ex102Name}`;
			const xmlRes = await globalThis.fetch(xmlUrl, {
				headers: SEC_HEADERS,
				signal: AbortSignal.timeout(6500)
			});
			if (!xmlRes.ok) continue;
			const xmlText = await xmlRes.text();
			const parsed = extractCmbsAssetForAddress(xmlText, cleanAddr, {
				trustName: trustRaw,
				cik: cikNum,
				accessionNumber: adsh,
				filingDate,
				secUrl: `https://www.sec.gov/Archives/edgar/data/${cikNum}/${adshCompact}/${adsh}-index.htm`
			});
			if (parsed) return parsed;
		}
	} catch {
		// Graceful fallback — SEC EDGAR lookup is best-effort enrichment
	}
	return null;
}

async function synthesizeComplexSignals(
	intel: BuildingRealEstateIntel,
	address: string,
	platform?: App.Platform
): Promise<string | null> {
	const signalCount =
		(intel.cmbs ? 2 : 0) +
		(intel.assemblage ? 1 : 0) +
		(intel.zapActions.length > 0 ? 1 : 0) +
		(intel.airRightsTransfers.length > 0 ? 1 : 0) +
		(intel.majorFilings.some((f) => f.isConversionCandidate || f.isNewBuildingOrDemo) ? 1 : 0) +
		(intel.hpdAep?.isActive ? 1 : 0);

	if (signalCount < 2) return null;

	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) return null;

	const facts: string[] = [`Property: ${address} (${intel.assetClassLabel})`];
	if (intel.cmbs) {
		const c = intel.cmbs;
		facts.push(
			`CMBS (${c.trustName}, filed ${c.filingDate}): occupancy ${c.occupancyAtSecuritizationPct ?? '?'}% -> ${c.mostRecentOccupancyPct ?? '?'}%, DSCR ${c.mostRecentDscr?.toFixed(2) ?? '?'}x, maturity ${c.maturityDate ?? '?'}, rate ${c.interestRatePct ?? '?'}%, special servicing: ${c.inSpecialServicing ? 'ACTIVE' : 'no'}, top tenants: ${c.topTenants.map((t) => `${t.name} (${t.leaseExpiration?.slice(0, 4) || '?'})`).join(', ') || 'none'}.`
		);
	}
	if (intel.assemblage) facts.push(`Assemblage: ${intel.assemblage.summaryLine}`);
	if (intel.zapActions[0]) {
		const z = intel.zapActions[0];
		facts.push(`DCP ZAP/ULURP: ${z.projectName} (${z.projectStatus}, ${z.ulurpNon || 'Land Use'})`);
	}
	if (intel.airRightsTransfers[0]) {
		facts.push(`ACRIS Air Rights: ${intel.airRightsTransfers[0].label} (${intel.airRightsTransfers[0].date})`);
	}
	if (intel.majorFilings[0]) {
		const f = intel.majorFilings[0];
		facts.push(`DOB Major Filing: ${f.jobType} (${f.filingDate}, status ${f.filingStatus}${f.estimatedCost ? `, est $${f.estimatedCost.toLocaleString()}` : ''})`);
	}
	if (intel.hpdAep?.isActive) {
		facts.push(`HPD Alternative Enforcement Program: ACTIVE since ${intel.hpdAep.startDate || '?'}`);
	}

	try {
		const res = await callOpenRouter({
			apiKey,
			model: getFastModel(platform),
			system:
				'You are a factual NYC real estate analyst. Write ONE crisp, plain-English sentence (max 32 words) synthesizing the most material investment, debt, zoning, or physical takeaway from the records. Strictly neutral and factual — no hype, no flowery adjectives, no speculation beyond the numbers provided.',
			user: facts.join('\n'),
			maxTokens: 90,
			temperature: 0.1,
			timeoutMs: 5500
		});
		const clean = sanitizeFactualProse(res.text || '').trim();
		return clean.length >= 20 ? clean : null;
	} catch {
		return null;
	}
}

export const GET: RequestHandler = async ({ url, platform }) => {
	const rawBbl = (url.searchParams.get('bbl') || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(rawBbl)) {
		throw error(400, 'Invalid 10-digit BBL');
	}

	const addressParam = (url.searchParams.get('address') || '').trim();
	const bldgClassParam = (url.searchParams.get('bldgClass') || '').trim();
	const bldgAreaParam = Number(url.searchParams.get('bldgArea') || '0') || 0;
	const portfolioBblsParam = (url.searchParams.get('portfolioBbls') || '')
		.split(',')
		.map((s) => s.trim())
		.filter((s) => /^[1-5]\d{9}$/.test(s));

	const boro = rawBbl[0];
	const blockInt = parseInt(rawBbl.slice(1, 6), 10);
	const lotInt = parseInt(rawBbl.slice(6, 10), 10);
	const boroTitle = BORO_TITLE[boro] || 'Manhattan';

	const cacheKey = `${rawBbl}:${portfolioBblsParam.slice(0, 6).sort().join(',')}`;

	const fetchFreshIntel = async (): Promise<BuildingRealEstateIntel> => {
		// 1. Fire all NYC Open Data queries + same-block MapPLUTO + ACRIS legals in parallel
		const [zapBblRows, popsRows, affRows, aepRows, dobRows, blockPlutoRows, acrisLegals] =
			await Promise.all([
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/2iga-a6mk.json?' +
						new URLSearchParams({
							$select: 'project_id',
							$where: `bbl='${rawBbl}'`,
							$limit: '12'
						}).toString(),
					5500
				),
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/rvih-nhyn.json?' +
						new URLSearchParams({
							$where: `borocode='${boro}' AND tax_block='${blockInt}' AND tax_lot='${lotInt}'`,
							$limit: '3'
						}).toString(),
					5500
				),
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/hg8x-zxpr.json?' +
						new URLSearchParams({
							$where: `bbl='${rawBbl}'`,
							$limit: '5'
						}).toString(),
					5500
				),
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/hcir-3275.json?' +
						new URLSearchParams({
							$where: `bbl='${rawBbl}'`,
							$limit: '5'
						}).toString(),
					5500
				),
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
						new URLSearchParams({
							$select:
								'job_filing_number,filing_status,filing_date,job_type,work_on_floor,initial_cost,proposed_no_of_stories,proposed_dwelling_units,existing_dwelling_units,owner_s_business_name,applicant_first_name,applicant_last_name',
							$where: `borough='${escSoql(boroTitle)}' AND block='${String(blockInt).padStart(5, '0')}' AND lot='${String(lotInt).padStart(4, '0')}'`,
							$order: 'filing_date DESC',
							$limit: '35'
						}).toString(),
					6500
				),
				fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
						new URLSearchParams({
							$select:
								'bbl,lot,address,ownername,bldgclass,lotarea,bldgarea,builtfar,residfar,commfar,facilfar,unitsres,unitstotal,officearea,retailarea,latitude,longitude',
							$where: `borocode='${boro}' AND block='${blockInt}'`,
							$limit: '120'
						}).toString(),
					6500
				),
				fetchJsonSafe<{ document_id?: string }>(
					'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
						new URLSearchParams({
							$select: 'document_id',
							$where: `borough='${boro}' AND block='${blockInt}' AND lot='${lotInt}'`,
							$order: 'document_id DESC',
							$limit: '80'
						}).toString(),
					6000
				)
			]);

		// Resolve seed lot metadata from same-block MapPLUTO
		const blockLots: SameBlockPlutoLot[] = [];
		let seedRaw: Record<string, unknown> | null = null;
		for (const r of blockPlutoRows) {
			const b = String(r.bbl || '').split('.')[0].trim();
			if (!b) continue;
			if (b === rawBbl) seedRaw = r;
			blockLots.push({
				bbl: b,
				lot: parseInt(String(r.lot || '0'), 10) || 0,
				address: String(r.address || '').trim(),
				ownername: String(r.ownername || '').trim(),
				lotarea: r.lotarea ? Number(r.lotarea) || null : null,
				bldgarea: r.bldgarea ? Number(r.bldgarea) || null : null,
				builtfar: r.builtfar ? Number(r.builtfar) || null : null,
				residfar: r.residfar ? Number(r.residfar) || null : null,
				commfar: r.commfar ? Number(r.commfar) || null : null,
				facilfar: r.facilfar ? Number(r.facilfar) || null : null,
				lat: r.latitude ? Number(r.latitude) || null : null,
				lng: r.longitude ? Number(r.longitude) || null : null
			});
		}

		const seedLot = blockLots.find((l) => l.bbl === rawBbl) ?? null;
		const resolvedAddr = addressParam || seedLot?.address || '';
		const resolvedBldgClass = bldgClassParam || String(seedRaw?.bldgclass || '');
		const resolvedBldgArea = bldgAreaParam || seedLot?.bldgarea || 0;
		const { assetClass, label: assetClassLabel } = classifyAssetClassFromPluto({
			bldgClass: resolvedBldgClass,
			residentialUnits: seedRaw?.unitsres ? Number(seedRaw.unitsres) : null,
			commercialUnits:
				seedRaw?.unitstotal && seedRaw?.unitsres
					? Math.max(0, Number(seedRaw.unitstotal) - Number(seedRaw.unitsres))
					: null,
			officeArea: seedRaw?.officearea ? Number(seedRaw.officearea) : null,
			retailArea: seedRaw?.retailarea ? Number(seedRaw.retailarea) : null,
			bldgArea: resolvedBldgArea
		});

		// 2. Follow-up parallel fetches: ZAP project details, ACRIS Air Rights/Zoning docs, and SEC EDGAR CMBS (for large commercial/office/hotel/multifamily)
		const zapProjectIds = [
			...new Set(zapBblRows.map((r) => String(r.project_id || '').trim()).filter(Boolean))
		].slice(0, 10);
		const acrisDocIds = [
			...new Set(acrisLegals.map((r) => (r.document_id || '').trim()).filter((id) => id.length >= 10 && !id.startsWith('FT_')))
		].slice(0, 50);

		const shouldCheckCmbs =
			resolvedAddr.length >= 5 &&
			(assetClass === 'office' ||
				assetClass === 'hotel' ||
				resolvedBldgArea >= 35_000 ||
				(assetClass === 'retail' && resolvedBldgArea >= 18_000));

		const [zapDetailRows, airMasterRows, cmbs] = await Promise.all([
			zapProjectIds.length > 0
				? fetchJsonSafe<Record<string, unknown>>(
						'https://data.cityofnewyork.us/resource/hgx4-8ukb.json?' +
							new URLSearchParams({
								$where: `project_id in (${zapProjectIds.map((id) => `'${escSoql(id)}'`).join(',')})`,
								$limit: '12'
							}).toString(),
						5500
					)
				: Promise.resolve([]),
			acrisDocIds.length > 0
				? fetchJsonSafe<{
						document_id?: string;
						doc_type?: string;
						document_date?: string;
						recorded_datetime?: string;
						document_amt?: string;
					}>(
						'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
							new URLSearchParams({
								$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
								$where: `document_id in (${acrisDocIds.map((id) => `'${escSoql(id)}'`).join(',')}) AND doc_type in ('AIRRIGHT','DEVR','ZONE')`,
								$limit: '15'
							}).toString(),
						5500
					)
				: Promise.resolve([]),
			shouldCheckCmbs ? lookupSecCmbsForAddress(resolvedAddr) : Promise.resolve(null)
		]);

		// Lookup counterparty for any ACRIS Air Rights docs
		const airPartyByDoc = new Map<string, string>();
		if (airMasterRows.length > 0) {
			const ids = airMasterRows.map((m) => `'${escSoql(m.document_id || '')}'`).join(',');
			const partyRows = await fetchJsonSafe<{ document_id?: string; name?: string; party_type?: string }>(
				'https://data.cityofnewyork.us/resource/636b-3b5g.json?' +
					new URLSearchParams({
						$select: 'document_id,party_type,name',
						$where: `document_id in (${ids})`,
						$limit: '30'
					}).toString(),
				4500
			);
			for (const p of partyRows) {
				const id = (p.document_id || '').trim();
				if (id && p.name && (p.party_type === '2' || !airPartyByDoc.has(id))) {
					airPartyByDoc.set(id, cleanAcrisPartyName(p.name) || p.name);
				}
			}
		}

		// Also check unpadded DOB block/lot if padded returned empty (DOB NOW stores unpadded block/lot on some records)
		let finalDobRows = dobRows;
		if (finalDobRows.length === 0) {
			finalDobRows = await fetchJsonSafe<Record<string, unknown>>(
				'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
					new URLSearchParams({
						$select:
							'job_filing_number,filing_status,filing_date,job_type,work_on_floor,initial_cost,proposed_no_of_stories,proposed_dwelling_units,existing_dwelling_units,owner_s_business_name,applicant_first_name,applicant_last_name',
						$where: `borough='${escSoql(boroTitle)}' AND block='${blockInt}' AND lot='${lotInt}'`,
						$order: 'filing_date DESC',
						$limit: '35'
					}).toString(),
				5500
			);
		}

		const assemblage = seedLot
			? detectAdjacentAssemblage({
					seedLot,
					blockLots,
					portfolioBbls: portfolioBblsParam.length > 0 ? new Set(portfolioBblsParam) : undefined,
					buildHref: (id, addr) => buildingHref(id, { address: addr })
				})
			: null;

		const result: BuildingRealEstateIntel = {
			bbl: rawBbl,
			assetClass,
			assetClassLabel,
			zapActions: parseZapActions(zapDetailRows),
			pops: parsePopsSpace(popsRows),
			affordableHousing: parseAffordableHousing(affRows),
			hpdAep: parseHpdAep(aepRows),
			airRightsTransfers: parseAirRightsTransfers(airMasterRows, airPartyByDoc),
			majorFilings: parseMajorDobFilings(finalDobRows, assetClass),
			assemblage,
			cmbs,
			aiSynthesis: null
		};

		result.aiSynthesis = await synthesizeComplexSignals(result, resolvedAddr || `BBL ${rawBbl}`, platform);
		return result;
	};

	const cached = intelCache.getWithStatus(cacheKey);
	if (cached) {
		if (cached.stale) {
			intelCache.revalidate(cacheKey, fetchFreshIntel);
		}
		return json(cached.data, {
			headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=43200' }
		});
	}

	const data = await fetchFreshIntel();
	intelCache.set(cacheKey, data);

	return json(data, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=43200' }
	});
};
