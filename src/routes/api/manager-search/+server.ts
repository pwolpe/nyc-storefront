import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import {
	managingAgentHref,
	managingAgentSlug,
	normalizeAgentName,
	normalizeHouseNumber,
	normalizeZip5,
	parseManagerSearchQuery,
	scoreManagerSearchCandidate,
	titleCaseAgentName
} from '$lib/managingAgent';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import type { ManagingAgentSearchHit } from '$lib/types';

interface HpdAgentRow {
	corporationname?: string;
	firstname?: string;
	lastname?: string;
	businesshousenumber?: string;
	businessstreetname?: string;
	businesscity?: string;
	businessstate?: string;
	businesszip?: string;
	count?: string;
}

const searchCache = new PersistentCache<ManagingAgentSearchHit[]>(
	'manager-search-v1',
	1000 * 60 * 60 * 12,
	1000
);

function escSoql(s: string): string {
	return (s || '').replace(/'/g, "''");
}

async function fetchHpdAgents(where: string, limit = 60, timeoutMs = 4500): Promise<HpdAgentRow[]> {
	const url =
		'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
		new URLSearchParams({
			$select:
				'corporationname,firstname,lastname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip,count(*)',
			$where: where,
			$group:
				'corporationname,firstname,lastname,businesshousenumber,businessstreetname,businesscity,businessstate,businesszip',
			$order: 'count DESC',
			$limit: String(limit)
		}).toString();

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await globalThis.fetch(url, {
			signal: controller.signal,
			headers: socrataHeaders(url)
		});
		clearTimeout(timer);
		if (!res.ok) return [];
		const data = await res.json();
		return Array.isArray(data) ? (data as HpdAgentRow[]) : [];
	} catch {
		clearTimeout(timer);
		return [];
	}
}

function formatOfficeDisplay(row: HpdAgentRow): string | null {
	const street = [row.businesshousenumber?.trim(), row.businessstreetname?.trim()]
		.filter(Boolean)
		.join(' ');
	const cityLine = [
		row.businesscity?.trim(),
		row.businessstate?.trim(),
		normalizeZip5(row.businesszip)
	]
		.filter(Boolean)
		.join(' ');
	const combined = [street, cityLine].filter(Boolean).join(', ');
	return combined ? titleCaseAgentName(combined) : null;
}

function parseNycOfficeFromAddress(formattedAddress: string): {
	houseNumber: string;
	zip: string;
} | null {
	const zipMatch = formattedAddress.match(/\bNY\s+(\d{5})\b/);
	if (!zipMatch) return null;
	const streetPart = formattedAddress.split(',')[0]?.trim() || '';
	const houseMatch = streetPart.match(/^(\d+[A-Za-z0-9-]*)\s+/);
	if (!houseMatch) return null;
	return {
		houseNumber: normalizeHouseNumber(houseMatch[1]),
		zip: normalizeZip5(zipMatch[1])
	};
}

async function lookupOfficeViaGooglePlaces(
	query: string,
	mapsKey: string
): Promise<Array<{ houseNumber: string; zip: string; placeName: string }>> {
	if (!mapsKey || query.length < 4) return [];
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 2800);
	try {
		const res = await globalThis.fetch('https://places.googleapis.com/v1/places:searchText', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				'Content-Type': 'application/json',
				'X-Goog-Api-Key': mapsKey,
				'X-Goog-FieldMask': 'places.displayName,places.formattedAddress'
			},
			body: JSON.stringify({
				textQuery: `${query} property management New York`,
				maxResultCount: 3,
				locationBias: {
					circle: {
						center: { latitude: 40.7306, longitude: -73.9866 },
						radius: 30000
					}
				}
			})
		});
		clearTimeout(timer);
		if (!res.ok) return [];
		const data = (await res.json()) as {
			places?: Array<{ displayName?: { text?: string }; formattedAddress?: string }>;
		};
		const offices: Array<{ houseNumber: string; zip: string; placeName: string }> = [];
		const seen = new Set<string>();
		for (const p of data.places || []) {
			const addr = p.formattedAddress?.trim() || '';
			const parsed = parseNycOfficeFromAddress(addr);
			if (!parsed || !parsed.houseNumber || !parsed.zip) continue;
			const key = `${parsed.houseNumber}|${parsed.zip}`;
			if (seen.has(key)) continue;
			seen.add(key);
			offices.push({
				...parsed,
				placeName: p.displayName?.text?.trim() || query
			});
		}
		return offices;
	} catch {
		clearTimeout(timer);
		return [];
	}
}

interface AggregatedAgent {
	normKey: string;
	bestRawName: string;
	bestRawCount: number;
	totalCount: number;
	officeMap: Map<string, { count: number; houseNumber: string | null; zip: string | null }>;
	contactCounts: Map<string, number>;
	firstNames: Set<string>;
	lastNames: Set<string>;
	matchedViaOffice: boolean;
}

function aggregateRows(
	rows: Array<HpdAgentRow & { _viaOffice?: boolean }>
): AggregatedAgent[] {
	const map = new Map<string, AggregatedAgent>();
	for (const r of rows) {
		const rawName = (r.corporationname || '').trim();
		if (rawName.length < 2) continue;
		const normKey = normalizeAgentName(rawName);
		if (!normKey) continue;
		const cnt = parseInt(r.count || '0', 10) || 1;
		const house = normalizeHouseNumber(r.businesshousenumber) || null;
		const zip = normalizeZip5(r.businesszip) || null;
		const officeDisp = formatOfficeDisplay(r);
		const fn = (r.firstname || '').trim();
		const ln = (r.lastname || '').trim();
		const fullContact = [fn, ln].filter(Boolean).join(' ').trim();

		let entry = map.get(normKey);
		if (!entry) {
			entry = {
				normKey,
				bestRawName: rawName,
				bestRawCount: cnt,
				totalCount: 0,
				officeMap: new Map(),
				contactCounts: new Map(),
				firstNames: new Set(),
				lastNames: new Set(),
				matchedViaOffice: Boolean(r._viaOffice)
			};
			map.set(normKey, entry);
		}
		entry.totalCount += cnt;
		if (r._viaOffice) entry.matchedViaOffice = true;
		if (cnt > entry.bestRawCount) {
			entry.bestRawName = rawName;
			entry.bestRawCount = cnt;
		}
		if (officeDisp) {
			const prev = entry.officeMap.get(officeDisp);
			entry.officeMap.set(officeDisp, {
				count: (prev?.count || 0) + cnt,
				houseNumber: house || prev?.houseNumber || null,
				zip: zip || prev?.zip || null
			});
		}
		if (fn) entry.firstNames.add(fn.toUpperCase());
		if (ln) entry.lastNames.add(ln.toUpperCase());
		if (fullContact) {
			const dispContact = titleCaseAgentName(fullContact);
			entry.contactCounts.set(dispContact, (entry.contactCounts.get(dispContact) || 0) + cnt);
		}
	}
	return [...map.values()];
}

export const GET: RequestHandler = async ({ url, platform }) => {
	const rawQ = (url.searchParams.get('q') || '').trim().slice(0, 120);
	const includeAll = url.searchParams.get('all') === '1';
	const parsed = parseManagerSearchQuery(rawQ);

	if (parsed.normalized.length < 2 || parsed.isAddressLike) {
		return json({ hits: [] as ManagingAgentSearchHit[], parsedQuery: parsed.cleaned });
	}

	const cacheKey = `${parsed.normalized}|${parsed.isUrl ? 'u' : 'q'}|${includeAll ? '1' : '0'}`;
	const cached = searchCache.get(cacheKey);
	if (cached) {
		return json(
			{ hits: cached, parsedQuery: parsed.cleaned },
			{ headers: { 'Cache-Control': 'public, max-age=300' } }
		);
	}

	const queries: Array<Promise<HpdAgentRow[]>> = [];

	// 1. Direct prefix & contains lookup on corporationname
	const primaryLike = parsed.coreStem.length >= 3 ? parsed.coreStem : parsed.normalized;
	const clauses: string[] = [`upper(corporationname) like '${escSoql(primaryLike)}%'`];
	if (parsed.normalized !== primaryLike && parsed.normalized.length >= 4) {
		clauses.push(`upper(corporationname) like '${escSoql(parsed.normalized)}%'`);
	}
	if (primaryLike.length >= 4) {
		clauses.push(`upper(corporationname) like '%${escSoql(primaryLike)}%'`);
	}
	queries.push(
		fetchHpdAgents(
			`type='Agent' AND corporationname IS NOT NULL AND (${clauses.join(' OR ')})`,
			75
		)
	);

	// 2. Acronym lookup (catches DBA -> initials like "Wright Realty Group" -> "WRG Property Management")
	if (
		parsed.acronym &&
		(parsed.acronym.length >= 3 || (parsed.acronym.length === 2 && parsed.hasPmIntent))
	) {
		const acr = escSoql(parsed.acronym);
		queries.push(
			fetchHpdAgents(
				`type='Agent' AND corporationname IS NOT NULL AND (upper(corporationname) like '${acr} %' OR upper(corporationname) = '${acr}')`,
				60
			)
		);
	}

	// 3. Full person name lookup (e.g. "Kevin Wright")
	if (parsed.tokens.length === 2 && !parsed.hasPmIntent) {
		const [t0, t1] = parsed.tokens;
		if (t0.length >= 2 && t1.length >= 3) {
			queries.push(
				fetchHpdAgents(
					`type='Agent' AND corporationname IS NOT NULL AND upper(firstname) like '${escSoql(t0)}%' AND upper(lastname) = '${escSoql(t1)}'`,
					40
				)
			);
		}
	}

	const batches = await Promise.all(queries);
	const combinedRows: Array<HpdAgentRow & { _viaOffice?: boolean }> = batches.flat();

	const buildRankedHits = (rows: Array<HpdAgentRow & { _viaOffice?: boolean }>) => {
		const agg = aggregateRows(rows);
		const hits: ManagingAgentSearchHit[] = [];
		for (const a of agg) {
			let primaryOffice: string | null = null;
			let primaryHouse: string | null = null;
			let primaryZip: string | null = null;
			let bestOffCount = -1;
			for (const [disp, info] of a.officeMap.entries()) {
				if (info.count > bestOffCount) {
					bestOffCount = info.count;
					primaryOffice = disp;
					primaryHouse = info.houseNumber;
					primaryZip = info.zip;
				}
			}
			let topContact: string | null = null;
			let bestContactCnt = -1;
			for (const [cName, cCnt] of a.contactCounts.entries()) {
				if (cCnt > bestContactCnt) {
					bestContactCnt = cCnt;
					topContact = cName;
				}
			}

			const { score, matchKind } = scoreManagerSearchCandidate(parsed, {
				rawName: a.bestRawName,
				registrationCount: a.totalCount,
				officeDisplay: primaryOffice,
				houseNumber: primaryHouse,
				zip: primaryZip,
				contactFirstNames: [...a.firstNames],
				contactLastNames: [...a.lastNames],
				matchedViaOffice: a.matchedViaOffice
			});
			if (score <= 0) continue;

			// In compact TopBar search without explicit PM keywords, filter out 1-filing LLCs unless exact/strong prefix
			if (
				!includeAll &&
				!parsed.hasPmIntent &&
				!parsed.isUrl &&
				a.totalCount < 2 &&
				score < 108
			) {
				continue;
			}

			const displayName = titleCaseAgentName(a.bestRawName);
			const officeObj =
				primaryHouse || primaryZip
					? {
							houseNumber: primaryHouse,
							streetName: null,
							zip: primaryZip,
							display: primaryOffice
						}
					: null;
			const matchedAlias =
				matchKind === 'acronym' || matchKind === 'office'
					? parsed.domainHost || titleCaseAgentName(parsed.cleaned)
					: null;

			hits.push({
				name: displayName,
				rawName: a.bestRawName,
				slug: managingAgentSlug(displayName) || 'managing-agent',
				href: managingAgentHref(displayName, { office: officeObj }),
				office: primaryOffice,
				houseNumber: primaryHouse,
				zip: primaryZip,
				contactName: topContact,
				registrationCount: a.totalCount,
				score,
				matchKind,
				matchedAlias
			});
		}
		hits.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			return b.registrationCount - a.registrationCount;
		});
		return hits.slice(0, includeAll ? 12 : 4);
	};

	let ranked = buildRankedHits(combinedRows);

	// 4. Optional Office Address Bridge via Google Places when direct/acronym search finds nothing
	if (ranked.length === 0 && (parsed.hasPmIntent || parsed.isUrl) && parsed.cleaned.length >= 4) {
		const mapsKey = (
			env.GOOGLE_MAPS_API_KEY ||
			(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
			''
		).trim();
		if (mapsKey) {
			const offices = await lookupOfficeViaGooglePlaces(parsed.cleaned, mapsKey);
			if (offices.length > 0) {
				const officeBatches = await Promise.all(
					offices.slice(0, 2).map((o) =>
						fetchHpdAgents(
							`type='Agent' AND corporationname IS NOT NULL AND upper(businesshousenumber)='${escSoql(o.houseNumber)}' AND starts_with(businesszip,'${escSoql(o.zip)}')`,
							30,
							3500
						)
					)
				);
				const officeRows = officeBatches.flat();
				// Guard against shared Midtown office towers: only mark as matchedViaOffice if this address
				// has a small number of distinct managing agents (<= 4) or shares a token/surname/acronym.
				const distinctCorps = new Set(
					officeRows.map((r) => normalizeAgentName(r.corporationname || '')).filter(Boolean)
				);
				const smallOffice = distinctCorps.size > 0 && distinctCorps.size <= 4;
				const annotated = officeRows
					.filter((r) => {
						if (smallOffice) return true;
						const ln = (r.lastname || '').trim().toUpperCase();
						const cn = normalizeAgentName(r.corporationname || '');
						return (
							parsed.distinctive.some((t) => t.length >= 4 && (ln === t || cn.includes(t))) ||
							Boolean(parsed.acronym && cn.startsWith(parsed.acronym))
						);
					})
					.map((r) => ({ ...r, _viaOffice: true }));

				if (annotated.length > 0) {
					ranked = buildRankedHits(annotated);
				}
			}
		}
	}

	if (ranked.length > 0) {
		searchCache.set(cacheKey, ranked);
	}

	return json(
		{ hits: ranked, parsedQuery: parsed.cleaned },
		{
			headers: {
				'Cache-Control': 'public, max-age=300'
			}
		}
	);
};
