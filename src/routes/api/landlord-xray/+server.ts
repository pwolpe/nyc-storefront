import { json, error } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { dedupeDofRows, parseDofVacant, parseDofYear } from '$lib/dofDedupe';
import { formatMailingAddress } from '$lib/format';
import { classifyPlutoBuildingClass, computePortfolioScale } from '$lib/landlordPortfolio';
import { PersistentCache } from '$lib/server/cache';
import { getBblLocationMap } from '$lib/server/pulseIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { buildingHref, clusterHref } from '$lib/urls';
import type { RequestHandler } from './$types';
import type {
	ClustersFile,
	ClusterShard,
	LandlordOfficer,
	LandlordOtherBuilding,
	LandlordPortfolioBuilding,
	LandlordXrayResponse
} from '$lib/types';

const BORO_NAMES: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const GENERIC_OWNERS = new Set([
	'UNAVAILABLE OWNER',
	'NAME NOT ON FILE',
	'CITY OF NEW YORK',
	'NYC DEPARTMENT OF HOUSING',
	'DCAS',
	'NYCHA',
	'NEW YORK CITY HOUSING AUTHORITY',
	'THE CITY OF NEW YORK',
	'BOARD OF EDUCATION',
	'PARKS AND RECREATION'
]);

const xrayCache = new PersistentCache<LandlordXrayResponse>('landlord-xray-v9', 1000 * 60 * 60 * 48, 1200);

const GENERIC_DOS_AGENT_RE =
	/\b(C\s*T\s+CORPORATION|CORPORATION\s+SERVICE|CSC\b|REGISTERED\s+AGENTS?|LEGALZOOM|INCFILE|NORTHWEST\s+REGISTERED|COGENCY|UNITED\s+CORPORATE|NATIONAL\s+REGISTERED|CAPITOL\s+SERVICES|HARVARD\s+BUSINESS|PARACORP|INCORP\s+SERVICES|ZENBUSINESS|SECRETARY\s+OF\s+STATE)\b/i;
let cachedClusters: ClustersFile | null = null;
const shardCache = new Map<string, ClusterShard>();

function titleCase(s: string): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLtd\b(?!\.)/g, 'Ltd.')
		.replace(/\bNy\b/g, 'NY')
		.replace(/\bNj\b/g, 'NJ')
		.replace(/\bCt\b/g, 'CT')
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

function escSoql(s: string): string {
	return s.replace(/'/g, "''");
}

async function fetchJsonResult<T>(
	url: string,
	timeoutMs = 6500,
	retries = 1
): Promise<{ ok: boolean; rows: T[] }> {
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			const res = await globalThis.fetch(url, {
				signal: controller.signal,
				headers: socrataHeaders(url)
			});
			clearTimeout(timer);
			if (res.ok) {
				const data = await res.json();
				return { ok: true, rows: Array.isArray(data) ? data : [] };
			}
			if (res.status < 500 && res.status !== 429) {
				return { ok: false, rows: [] };
			}
		} catch {
			// Retry transient timeout / network blip once
		}
	}
	return { ok: false, rows: [] };
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6500, retries = 1): Promise<T[]> {
	const { rows } = await fetchJsonResult<T>(url, timeoutMs, retries);
	return rows;
}

function makeBbl(boroid: string | undefined, block: string | undefined, lot: string | undefined): string {
	const b = String(boroid || '').trim();
	const blk = String(block || '').replace(/\D/g, '');
	const lt = String(lot || '').replace(/\D/g, '');
	if (!/^[1-5]$/.test(b) || !blk || !lt) return '';
	return `${b}${blk.padStart(5, '0')}${lt.padStart(4, '0')}`;
}

function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const xi = ring[i][0],
			yi = ring[i][1];
		const xj = ring[j][0],
			yj = ring[j][1];
		const intersect =
			yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function pointInGeom(
	lng: number,
	lat: number,
	geom: GeoJSON.Polygon | GeoJSON.MultiPolygon
): boolean {
	const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
	for (const poly of polys) {
		if (!pointInRing(lng, lat, poly[0])) continue;
		let inHole = false;
		for (let i = 1; i < poly.length; i++) {
			if (pointInRing(lng, lat, poly[i])) {
				inHole = true;
				break;
			}
		}
		if (!inHole) return true;
	}
	return false;
}

function distToLine(lng: number, lat: number, line: [number, number][]): number {
	let best = Infinity;
	for (let i = 0; i < line.length - 1; i++) {
		const [ax, ay] = line[i];
		const [bx, by] = line[i + 1];
		const vx = bx - ax;
		const vy = by - ay;
		const l2 = vx * vx + vy * vy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, ((lng - ax) * vx + (lat - ay) * vy) / l2)) : 0;
		const d = Math.hypot(lng - (ax + t * vx), lat - (ay + t * vy));
		if (d < best) best = d;
	}
	return best;
}

async function resolveBuildingHref(
	bbl: string,
	lat: number | null,
	lng: number | null,
	fetchFn: typeof fetch
): Promise<string | null> {
	if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
	if (!cachedClusters) {
		const res = await fetchFn('/data/nyc-clusters.json');
		if (!res.ok) return null;
		cachedClusters = (await res.json()) as ClustersFile;
	}
	let hit = cachedClusters.clusters.features.find((f) => {
		const b = f.properties.bbox;
		if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) return false;
		return pointInGeom(lng, lat, f.geometry);
	});
	if (!hit) {
		let bestD = Infinity;
		for (const f of cachedClusters.clusters.features) {
			const d = Math.hypot(f.properties.center[0] - lng, f.properties.center[1] - lat);
			if (d < bestD) {
				bestD = d;
				hit = f;
			}
		}
		if (bestD > 0.015) return null;
	}
	if (!hit) return null;

	const cid = hit.properties.id;
	let shard = shardCache.get(cid);
	if (!shard) {
		const sRes = await fetchFn(`/data/clusters/${cid}.json`);
		if (!sRes.ok) return clusterHref(hit.properties);
		shard = (await sRes.json()) as ClusterShard;
		shardCache.set(cid, shard);
	}

	// First check exact BBL presence in any segment's storefronts
	for (const seg of shard.segments) {
		const det = shard.segmentDetails[seg.id];
		if (det?.storefronts?.some((sf) => (sf.bbl || '').split('.')[0] === bbl)) {
			return buildingHref(bbl);
		}
	}

	// Fallback: nearest segment by geometry
	let bestSegId: string | null = null;
	let bestD = Infinity;
	for (const seg of shard.segments) {
		const d = distToLine(lng, lat, seg.line);
		if (d < bestD) {
			bestD = d;
			bestSegId = seg.id;
		}
	}
	if (bestSegId && bestD < 0.002) {
		return buildingHref(bbl);
	}
	return clusterHref(hit.properties);
}

export const GET: RequestHandler = async ({ url, fetch }) => {
	const rawBbl = (url.searchParams.get('bbl') || '').replace(/\D/g, '');
	const plutoOwnerParam = (url.searchParams.get('owner') || '').trim().slice(0, 120);
	if (!/^[1-5]\d{9}$/.test(rawBbl)) {
		throw error(400, 'Invalid NYC BBL');
	}

	const ownerKey = plutoOwnerParam.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 48);
	const cacheKey = ownerKey ? `${rawBbl}|${ownerKey}` : rawBbl;
	const cached = xrayCache.get(cacheKey);
	if (cached) {
		return json(cached, {
			headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200' }
		});
	}

	const boro = rawBbl[0];
	const blockNum = String(parseInt(rawBbl.slice(1, 6), 10));
	const lotNum = String(parseInt(rawBbl.slice(6, 10), 10));

	type HpdReg = {
		registrationid?: string;
		boroid?: string;
		block?: string;
		lot?: string;
		housenumber?: string;
		streetname?: string;
		lastregistrationdate?: string;
	};
	type HpdContact = {
		registrationid?: string;
		type?: string;
		title?: string;
		corporationname?: string;
		firstname?: string;
		lastname?: string;
		businesshousenumber?: string;
		businessstreetname?: string;
		businesscity?: string;
		businessstate?: string;
		businesszip?: string;
	};
	type PlutoRow = {
		bbl?: string;
		address?: string;
		borough?: string;
		ownername?: string;
		latitude?: string;
		longitude?: string;
		bldgarea?: string;
		unitsres?: string;
		bldgclass?: string;
		yearbuilt?: string;
		numfloors?: string;
	};
	type DofRow = {
		borough_block_lot?: string;
		reporting_year?: string;
		filing_due_date?: string;
		vacant_on_12_31?: string;
		property_street_address_or?: string;
		latitude?: string;
		longitude?: string;
	};

	// 1. Check HPD Registration for this BBL
	const regUrl =
		'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
		new URLSearchParams({
			boroid: boro,
			block: blockNum,
			lot: lotNum,
			$order: 'lastregistrationdate DESC',
			$limit: '3'
		}).toString();

	const regsRes = await fetchJsonResult<HpdReg>(regUrl, 6000, 1);
	let hpdLookupFailed = !regsRes.ok;
	const regs = regsRes.rows;
	const latestRegId = regs[0]?.registrationid?.trim() || '';

	let entityName = plutoOwnerParam || 'Owner';
	let matchedVia: LandlordXrayResponse['matchedVia'] = 'NYC Owner Name';
	let businessAddress: string | null = null;
	let businessAddressSource: LandlordXrayResponse['businessAddressSource'] = null;
	let managingAgent: string | null = null;
	let officers: LandlordOfficer[] = [];
	let matchedRegIds: string[] = [];
	const portfolioMap = new Map<
		string,
		{ bbl: string; address: string; borough: string; lat: number | null; lng: number | null }
	>();

	if (latestRegId) {
		const contactsUrl =
			'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
			new URLSearchParams({
				registrationid: latestRegId,
				$limit: '20'
			}).toString();
		const contactsRes = await fetchJsonResult<HpdContact>(contactsUrl, 6000, 1);
		if (!contactsRes.ok) hpdLookupFailed = true;
		const contacts = contactsRes.rows;

		const headOfficer = contacts.find(
			(c) => c.type === 'HeadOfficer' && c.firstname && c.lastname && c.businesszip
		);
		const agentCorp = contacts.find(
			(c) => c.type === 'Agent' && c.corporationname && c.corporationname.trim().length > 3
		);
		const agentPerson = contacts.find(
			(c) => c.type === 'Agent' && c.firstname && c.lastname
		);
		if (agentCorp?.corporationname) {
			managingAgent = titleCase(agentCorp.corporationname);
		} else if (agentPerson?.firstname && agentPerson?.lastname) {
			managingAgent = titleCase(`${agentPerson.firstname} ${agentPerson.lastname}`);
		}
		const corpOwner = contacts.find(
			(c) =>
				c.type === 'CorporateOwner' &&
				c.corporationname &&
				c.corporationname.trim().length > 3
		);

		// Extract distinct owner-side HPD officers / principals (never mixing in Agent or SiteManager)
		const roleMap: Record<string, { role: LandlordOfficer['role']; rank: number }> = {
			individualowner: { role: 'Individual Owner', rank: 0 },
			headofficer: { role: 'Head Officer', rank: 1 },
			officer: { role: 'Officer', rank: 2 },
			shareholder: { role: 'Shareholder', rank: 3 }
		};
		const officerByKey = new Map<string, { officer: LandlordOfficer; rank: number }>();
		for (const c of contacts) {
			const meta = roleMap[(c.type || '').trim().toLowerCase()];
			if (!meta) continue;
			const rawName = [c.firstname, c.lastname].filter(Boolean).join(' ').trim();
			if (rawName.length < 3) continue;
			const cleanName = titleCase(rawName);
			const key = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (!key) continue;
			const rawTitle = (c.title || '').trim();
			const cleanTitle =
				rawTitle && !/^(n\/a|none|officer|head\s*officer|owner|member|mgr|manager)$/i.test(rawTitle)
					? titleCase(rawTitle)
					: null;
			const prev = officerByKey.get(key);
			if (!prev || meta.rank < prev.rank) {
				officerByKey.set(key, {
					officer: { name: cleanName, role: meta.role, ...(cleanTitle ? { title: cleanTitle } : {}) },
					rank: meta.rank
				});
			}
		}
		officers = [...officerByKey.values()]
			.sort((a, b) => a.rank - b.rank || a.officer.name.localeCompare(b.officer.name))
			.map((x) => x.officer)
			.slice(0, 6);

		const pickContact = headOfficer || agentCorp || corpOwner || null;
		if (pickContact) {
			const addrParts = [
				pickContact.businesshousenumber,
				pickContact.businessstreetname,
				pickContact.businesscity,
				pickContact.businessstate,
				pickContact.businesszip
			].filter((v) => Boolean(v && v.trim()));
			if (addrParts.length >= 2) {
				businessAddress = formatMailingAddress({
					houseNumber: pickContact.businesshousenumber,
					street: pickContact.businessstreetname,
					city: pickContact.businesscity,
					state: pickContact.businessstate,
					zip: pickContact.businesszip
				});
				if (businessAddress) businessAddressSource = 'hpd';
			}
		}

		const strategies: Array<{
			name: string;
			via: LandlordXrayResponse['matchedVia'];
			where: string;
		}> = [];

		if (headOfficer?.firstname && headOfficer?.lastname && headOfficer?.businesszip) {
			const fn = headOfficer.firstname.trim().toUpperCase();
			const ln = headOfficer.lastname.trim().toUpperCase();
			const zip = headOfficer.businesszip.trim().slice(0, 5);
			const corpHint = agentCorp?.corporationname
				? ` (${titleCase(agentCorp.corporationname)})`
				: corpOwner?.corporationname
					? ` (${titleCase(corpOwner.corporationname)})`
					: '';
			strategies.push({
				name: `${titleCase(`${fn} ${ln}`)}${corpHint}`,
				via: 'HPD Head Officer',
				where: `upper(firstname)='${escSoql(fn)}' AND upper(lastname)='${escSoql(ln)}' AND starts_with(businesszip,'${escSoql(zip)}')`
			});
		}
		if (agentCorp?.corporationname) {
			const cn = agentCorp.corporationname.trim().toUpperCase();
			strategies.push({
				name: titleCase(cn),
				via: 'HPD Managing Agent',
				where: `upper(corporationname)='${escSoql(cn)}'`
			});
		}
		if (corpOwner?.corporationname) {
			const cn = corpOwner.corporationname.trim().toUpperCase();
			strategies.push({
				name: titleCase(cn),
				via: 'HPD Corporate Owner',
				where: `upper(corporationname)='${escSoql(cn)}'`
			});
		}

		// Try HeadOfficer first; if that only finds 1 building, expand to Managing Agent / Corporate Owner!
		let chosenRegIds: string[] = [];
		for (const strat of strategies) {
			const sibContactsUrl =
				'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
				new URLSearchParams({
					$select: 'registrationid',
					$where: strat.where,
					$group: 'registrationid',
					$limit: '80'
				}).toString();
			const sibContacts = await fetchJsonSafe<{ registrationid?: string }>(sibContactsUrl, 6000);
			const ids = [...new Set(sibContacts.map((r) => r.registrationid).filter(Boolean) as string[])].slice(
				0,
				65
			);
			if (ids.length > chosenRegIds.length) {
				chosenRegIds = ids;
				entityName = strat.name;
				matchedVia = strat.via;
			}
			if (chosenRegIds.length >= 2) break;
		}

		if (chosenRegIds.length > 0) {
			matchedRegIds = chosenRegIds;
			const regIn = chosenRegIds.map((id) => `'${escSoql(id)}'`).join(',');
			const sibRegsUrl =
				'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
				new URLSearchParams({
					$select: 'boroid,block,lot,housenumber,streetname',
					$where: `registrationid in (${regIn})`,
					$limit: '100'
				}).toString();
			const sibRegs = await fetchJsonSafe<HpdReg>(sibRegsUrl, 6000);
			for (const r of sibRegs) {
				const bbl = makeBbl(r.boroid, r.block, r.lot);
				if (!bbl || portfolioMap.has(bbl)) continue;
				const addr = titleCase(`${r.housenumber || ''} ${r.streetname || ''}`.trim());
				portfolioMap.set(bbl, {
					bbl,
					address: addr || `BBL ${bbl}`,
					borough: BORO_NAMES[bbl[0]] || 'NYC',
					lat: null,
					lng: null
				});
			}
		}
	}

	// 2. Fallback for pure commercial / non-HPD buildings (or if HPD returned <= 1 building): check MapPLUTO exact ownername
	const upperPlutoOwner = plutoOwnerParam.toUpperCase().replace(/\s+/g, ' ').trim();
	if (
		portfolioMap.size <= 1 &&
		upperPlutoOwner.length >= 4 &&
		!GENERIC_OWNERS.has(upperPlutoOwner) &&
		!upperPlutoOwner.includes('CONDO')
	) {
		const plutoUrl =
			'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
			new URLSearchParams({
				$select: 'bbl,address,borough,ownername,latitude,longitude',
				$where: `upper(ownername)='${escSoql(upperPlutoOwner)}'`,
				$limit: '60'
			}).toString();
		const plutoRows = await fetchJsonSafe<PlutoRow>(plutoUrl, 6000);
		if (plutoRows.length > portfolioMap.size) {
			matchedVia = 'NYC Owner Name';
			entityName = plutoOwnerParam;
			for (const r of plutoRows) {
				const bbl = (r.bbl || '').split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl) || portfolioMap.has(bbl)) continue;
				const lat = r.latitude ? Number(r.latitude) : null;
				const lng = r.longitude ? Number(r.longitude) : null;
				portfolioMap.set(bbl, {
					bbl,
					address: titleCase(r.address || `BBL ${bbl}`),
					borough: BORO_NAMES[bbl[0]] || 'NYC',
					lat: Number.isFinite(lat) ? lat : null,
					lng: Number.isFinite(lng) ? lng : null
				});
			}
		}
	}

	// 2b. NYS Dept. of State Corporations & LLC Registry fallback for pure commercial buildings:
	//     unmasks commercial-only shell LLCs that don't register with HPD by matching their NY DOS service-of-process firm/address!
	if (
		!latestRegId &&
		portfolioMap.size <= 3 &&
		upperPlutoOwner.length >= 6 &&
		/\b(LLC|L\.L\.C|INC|CORP|LP|L\.P|LLP|PARTNERS|REALTY|PROPERTIES|ASSOCIATES|HOLDINGS)\b/.test(
			upperPlutoOwner
		) &&
		!GENERIC_OWNERS.has(upperPlutoOwner) &&
		!upperPlutoOwner.includes('CONDO')
	) {
		type DosRow = {
			current_entity_name?: string;
			dos_process_name?: string;
			dos_process_address_1?: string;
			dos_process_address_2?: string;
			dos_process_city?: string;
			dos_process_state?: string;
			dos_process_zip?: string;
		};
		const dosExactUrl =
			'https://data.ny.gov/resource/n9v6-gdp6.json?' +
			new URLSearchParams({
				$select:
					'current_entity_name,dos_process_name,dos_process_address_1,dos_process_address_2,dos_process_city,dos_process_state,dos_process_zip',
				$where: `current_entity_name='${escSoql(upperPlutoOwner)}'`,
				$limit: '3'
			}).toString();
		const dosRows = await fetchJsonSafe<DosRow>(dosExactUrl, 2800);
		const dosHit = dosRows[0];
		if (dosHit) {
			const procName = (dosHit.dos_process_name || '').trim().toUpperCase();
			const procAddr = (dosHit.dos_process_address_1 || '').trim().toUpperCase();
			const procAddr2 = (dosHit.dos_process_address_2 || '').trim().toUpperCase();
			const procCity = (dosHit.dos_process_city || '').trim().toUpperCase();
			const procState = (dosHit.dos_process_state || '').trim().toUpperCase();
			const procZip = (dosHit.dos_process_zip || '').trim().slice(0, 5);
			const isGenericAgent =
				GENERIC_DOS_AGENT_RE.test(procName) ||
				GENERIC_DOS_AGENT_RE.test(procAddr) ||
				GENERIC_DOS_AGENT_RE.test(procAddr2);

			if (!isGenericAgent && (procAddr.length >= 5 || procAddr2.length >= 5)) {
				if (!businessAddress) {
					businessAddress = formatMailingAddress({
						street: procAddr,
						street2: procAddr2,
						city: procCity,
						state: procState,
						zip: procZip
					});
					if (businessAddress) businessAddressSource = 'nys_dos';
				}

				// If DOS process name reveals a real parent management firm / law office / principal, link sibling LLCs!
				const hasDistinctProcName =
					procName.length >= 5 &&
					procName !== upperPlutoOwner &&
					!/^THE\s+LLC$/i.test(procName) &&
					!/^C\/O\s*$/i.test(procName);

				if (hasDistinctProcName && procZip.length === 5) {
					const sibDosUrl =
						'https://data.ny.gov/resource/n9v6-gdp6.json?' +
						new URLSearchParams({
							$select: 'current_entity_name',
							$where: `dos_process_name='${escSoql(procName)}' AND starts_with(dos_process_zip,'${escSoql(procZip)}')`,
							$limit: '35'
						}).toString();
					const sibDos = await fetchJsonSafe<{ current_entity_name?: string }>(sibDosUrl, 3000);
					const sibNames = [
						...new Set(
							sibDos
								.map((r) => (r.current_entity_name || '').trim().toUpperCase())
								.filter((n) => n.length >= 4 && !GENERIC_OWNERS.has(n))
						)
					].slice(0, 30);

					if (sibNames.length > 0) {
						const nameIn = sibNames.map((n) => `'${escSoql(n)}'`).join(',');
						const sibPlutoUrl =
							'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
							new URLSearchParams({
								$select: 'bbl,address,borough,ownername,latitude,longitude',
								$where: `upper(ownername) in (${nameIn})`,
								$limit: '60'
							}).toString();
						const sibPluto = await fetchJsonSafe<PlutoRow>(sibPlutoUrl, 3500);
						if (sibPluto.length > portfolioMap.size || hasDistinctProcName) {
							matchedVia = 'NYS DOS Registry';
							entityName = `${titleCase(procName.replace(/^C\/O\s+/i, ''))} (via ${titleCase(upperPlutoOwner)})`;
							for (const r of sibPluto) {
								const bbl = (r.bbl || '').split('.')[0].trim();
								if (!/^[1-5]\d{9}$/.test(bbl) || portfolioMap.has(bbl)) continue;
								const lat = r.latitude ? Number(r.latitude) : null;
								const lng = r.longitude ? Number(r.longitude) : null;
								portfolioMap.set(bbl, {
									bbl,
									address: titleCase(r.address || `BBL ${bbl}`),
									borough: BORO_NAMES[bbl[0]] || 'NYC',
									lat: Number.isFinite(lat) ? lat : null,
									lng: Number.isFinite(lng) ? lng : null
								});
							}
						}
					}
				}
			}
		}
	}

	// Ensure current BBL is included
	if (!portfolioMap.has(rawBbl)) {
		portfolioMap.set(rawBbl, {
			bbl: rawBbl,
			address: `BBL ${rawBbl}`,
			borough: BORO_NAMES[rawBbl[0]] || 'NYC',
			lat: null,
			lng: null
		});
	}

	const allBbls = [...portfolioMap.keys()].slice(0, 60);

	// 3. Query DOF Storefront Registry, MapPLUTO scale/coords, HPD Litigation, and portfolio-wide HPD officers in parallel
	const bblIn = allBbls.map((b) => `'${b}'`).join(',');
	const dofUrl =
		'https://data.cityofnewyork.us/resource/92iy-9c3n.json?' +
		new URLSearchParams({
			$select:
				'borough_block_lot,reporting_year,filing_due_date,vacant_on_12_31,property_street_address_or,latitude,longitude',
			$where: `borough_block_lot in (${bblIn})`,
			$limit: '3000'
		}).toString();

	const plutoScaleUrl =
		'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
		new URLSearchParams({
			$select: 'bbl,address,borough,bldgarea,unitsres,bldgclass,yearbuilt,numfloors,latitude,longitude',
			$where: `bbl in (${bblIn})`,
			$limit: '80'
		}).toString();

	const litBbls = [...portfolioMap.keys()].slice(0, 25);
	const bblOrClause = litBbls
		.map((b) => `(boroid='${b[0]}' AND block='${parseInt(b.slice(1, 6), 10)}' AND lot='${parseInt(b.slice(6, 10), 10)}')`)
		.join(' OR ');

	const litPromise =
		litBbls.length > 0
			? fetchJsonSafe<{ casestatus?: string; casejudgement?: string }>(
					'https://data.cityofnewyork.us/resource/59kj-x8nc.json?' +
						new URLSearchParams({
							$select: 'casestatus,casejudgement',
							$where: bblOrClause,
							$limit: '250'
						}).toString(),
					4500
				)
			: Promise.resolve([]);

	const violPromise =
		litBbls.length > 0
			? fetchJsonSafe<{ class?: string; cnt?: string }>(
					'https://data.cityofnewyork.us/resource/wvxf-dwi5.json?' +
						new URLSearchParams({
							$select: 'class, count(*) as cnt',
							$where: `(${bblOrClause}) AND violationstatus='Open'`,
							$group: 'class',
							$limit: '10'
						}).toString(),
					4500
				)
			: Promise.resolve([]);

	const portfolioOfficersPromise =
		matchedRegIds.length >= 2
			? fetchJsonSafe<HpdContact>(
					'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
						new URLSearchParams({
							$select: 'registrationid,type,title,firstname,lastname',
							$where: `registrationid in (${matchedRegIds
								.slice(0, 45)
								.map((id) => `'${escSoql(id)}'`)
								.join(',')}) AND type in ('IndividualOwner','HeadOfficer','Officer','Shareholder')`,
							$limit: '400'
						}).toString(),
					4500
				)
			: Promise.resolve([]);

	const [rawDofRows, plutoScaleRows, litRows, violRows, portfolioContactRows] = await Promise.all([
		fetchJsonSafe<DofRow>(dofUrl, 7000),
		fetchJsonSafe<PlutoRow>(plutoScaleUrl, 6000),
		litPromise,
		violPromise,
		portfolioOfficersPromise
	]);

	// Index MapPLUTO metadata by BBL
	const plutoByBbl = new Map<
		string,
		{
			address: string;
			lat: number | null;
			lng: number | null;
			bldgArea: number | null;
			residentialUnits: number | null;
			bldgClass: string | null;
			yearBuilt: number | null;
			floors: number | null;
		}
	>();
	for (const r of plutoScaleRows) {
		const bbl = (r.bbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(bbl)) continue;
		const lat = r.latitude != null ? Number(r.latitude) : null;
		const lng = r.longitude != null ? Number(r.longitude) : null;
		const area = r.bldgarea != null ? Number(r.bldgarea) : null;
		const res = r.unitsres != null ? Number(r.unitsres) : null;
		const yr = r.yearbuilt != null ? Number(r.yearbuilt) : null;
		const fl = r.numfloors != null ? Number(r.numfloors) : null;
		plutoByBbl.set(bbl, {
			address: r.address ? titleCase(r.address) : '',
			lat: lat !== null && Number.isFinite(lat) ? lat : null,
			lng: lng !== null && Number.isFinite(lng) ? lng : null,
			bldgArea: area !== null && Number.isFinite(area) && area > 0 ? Math.round(area) : null,
			residentialUnits: res !== null && Number.isFinite(res) && res >= 0 ? Math.round(res) : null,
			bldgClass: (r.bldgclass || '').trim().toUpperCase() || null,
			yearBuilt: yr !== null && Number.isFinite(yr) && yr > 1700 ? Math.round(yr) : null,
			floors: fl !== null && Number.isFinite(fl) && fl > 0 ? Math.round(fl) : null
		});
		const meta = portfolioMap.get(bbl);
		if (meta) {
			if (meta.lat === null && lat !== null && Number.isFinite(lat) && lng !== null && Number.isFinite(lng)) {
				meta.lat = lat;
				meta.lng = lng;
			}
			if (meta.address.startsWith('BBL ') && r.address) {
				meta.address = titleCase(r.address);
			}
		}
	}

	const portfolioScale = computePortfolioScale(
		allBbls.map((bbl) => {
			const meta = portfolioMap.get(bbl);
			const pm = plutoByBbl.get(bbl);
			return {
				bbl,
				borough: meta?.borough || BORO_NAMES[bbl[0]] || 'NYC',
				bldgArea: pm?.bldgArea ?? null,
				residentialUnits: pm?.residentialUnits ?? null,
				bldgClass: pm?.bldgClass ?? null
			};
		})
	);

	// Aggregate distinct HPD officers/shareholders across all matched portfolio registrations
	let portfolioOfficers: LandlordOfficer[] = [];
	if (portfolioContactRows.length > 0) {
		const roleMap: Record<string, { role: LandlordOfficer['role']; rank: number }> = {
			individualowner: { role: 'Individual Owner', rank: 0 },
			headofficer: { role: 'Head Officer', rank: 1 },
			officer: { role: 'Officer', rank: 2 },
			shareholder: { role: 'Shareholder', rank: 3 }
		};
		const byKey = new Map<
			string,
			{ officer: LandlordOfficer; rank: number; regIds: Set<string> }
		>();
		for (const c of portfolioContactRows) {
			const meta = roleMap[(c.type || '').trim().toLowerCase()];
			if (!meta) continue;
			const rawName = [c.firstname, c.lastname].filter(Boolean).join(' ').trim();
			if (rawName.length < 3) continue;
			const cleanName = titleCase(rawName);
			const key = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '');
			if (!key) continue;
			const rawTitle = (c.title || '').trim();
			const cleanTitle =
				rawTitle && !/^(n\/a|none|officer|head\s*officer|owner|member|mgr|manager)$/i.test(rawTitle)
					? titleCase(rawTitle)
					: null;
			const regId = (c.registrationid || '').trim();
			let entry = byKey.get(key);
			if (!entry) {
				entry = {
					officer: { name: cleanName, role: meta.role, ...(cleanTitle ? { title: cleanTitle } : {}) },
					rank: meta.rank,
					regIds: new Set()
				};
				byKey.set(key, entry);
			} else if (meta.rank < entry.rank) {
				entry.rank = meta.rank;
				entry.officer.role = meta.role;
				if (cleanTitle) entry.officer.title = cleanTitle;
			}
			if (regId) entry.regIds.add(regId);
		}
		portfolioOfficers = [...byKey.values()]
			.map((x) => ({
				...x.officer,
				buildingCount: x.regIds.size || 1
			}))
			.sort(
				(a, b) =>
					(b.buildingCount ?? 0) - (a.buildingCount ?? 0) ||
					a.name.localeCompare(b.name)
			)
			.slice(0, 10);
	}

	const cleanDof = dedupeDofRows(rawDofRows);

	const byBblYear = new Map<
		string,
		{
			years: Map<number, { vacant: number; total: number }>;
			address: string;
			lat: number | null;
			lng: number | null;
		}
	>();

	for (const r of cleanDof) {
		const bbl = (r.borough_block_lot || '').split('.')[0].trim();
		const yr = parseDofYear(r.reporting_year);
		const isVac = parseDofVacant(r.vacant_on_12_31);
		if (!bbl || !yr || isVac === null) continue;
		if (!byBblYear.has(bbl)) {
			byBblYear.set(bbl, {
				years: new Map(),
				address: r.property_street_address_or ? titleCase(r.property_street_address_or) : '',
				lat: r.latitude ? Number(r.latitude) : null,
				lng: r.longitude ? Number(r.longitude) : null
			});
		}
		const rec = byBblYear.get(bbl)!;
		if (!rec.address && r.property_street_address_or) rec.address = titleCase(r.property_street_address_or);
		if (rec.lat === null && r.latitude && Number.isFinite(Number(r.latitude))) {
			rec.lat = Number(r.latitude);
			rec.lng = Number(r.longitude);
		}
		const bucket = rec.years.get(yr) || { vacant: 0, total: 0 };
		bucket.total++;
		if (isVac) bucket.vacant++;
		rec.years.set(yr, bucket);
	}

	const scored: Array<{
		bbl: string;
		address: string;
		borough: string;
		vacant: number;
		total: number;
		vacantYears: number;
		lat: number | null;
		lng: number | null;
		isCurrent: boolean;
	}> = [];

	let totalStorefronts = 0;
	let vacantStorefronts = 0;

	for (const [bbl, meta] of portfolioMap.entries()) {
		const dof = byBblYear.get(bbl);
		if (!dof) continue;
		const yearsDesc = [...dof.years.keys()].sort((a, b) => b - a);
		const latestYr = yearsDesc[0];
		if (!latestYr || latestYr < 2024) continue;
		const latest = dof.years.get(latestYr)!;
		let streak = 0;
		for (const yr of yearsDesc) {
			if ((dof.years.get(yr)?.vacant ?? 0) > 0) streak++;
			else break;
		}
		totalStorefronts += latest.total;
		vacantStorefronts += latest.vacant;

		scored.push({
			bbl,
			address: meta.address.startsWith('BBL ') && dof.address ? dof.address : meta.address,
			borough: meta.borough,
			vacant: latest.vacant,
			total: latest.total,
			vacantYears: streak,
			lat: meta.lat ?? dof.lat,
			lng: meta.lng ?? dof.lng,
			isCurrent: bbl === rawBbl
		});
	}

	// Sort: vacant buildings first (most vacant -> longest streak), then other commercial buildings
	scored.sort((a, b) => {
		if (b.vacant !== a.vacant) return b.vacant - a.vacant;
		if (b.vacantYears !== a.vacantYears) return b.vacantYears - a.vacantYears;
		if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
		return b.total - a.total;
	});

	const topBuildings = scored.slice(0, 50);
	const scoredBbls = new Set(scored.map((b) => b.bbl));
	const locMap = getBblLocationMap();
	let fallbackLookups = 0;
	const buildings: LandlordPortfolioBuilding[] = await Promise.all(
		topBuildings.map(async (b) => {
			const loc = locMap.get(b.bbl);
			const pm = plutoByBbl.get(b.bbl);
			const lat = b.lat ?? pm?.lat ?? loc?.lat ?? null;
			const lng = b.lng ?? pm?.lng ?? loc?.lng ?? null;
			const fastHref = loc ? buildingHref(b.bbl, { address: b.address }) : null;
			let href: string | null = null;
			if (!b.isCurrent) {
				if (fastHref) {
					href = fastHref;
				} else if (fallbackLookups < 12) {
					fallbackLookups++;
					href = (await resolveBuildingHref(b.bbl, lat, lng, fetch)) ?? buildingHref(b.bbl, { address: b.address });
				} else {
					href = buildingHref(b.bbl, { address: b.address });
				}
			}
			return {
				bbl: b.bbl,
				address: b.address,
				borough: b.borough,
				vacant: b.vacant,
				total: b.total,
				vacantYears: b.vacantYears,
				href,
				isCurrent: b.isCurrent,
				lat,
				lng,
				bldgArea: pm?.bldgArea ?? null,
				residentialUnits: pm?.residentialUnits ?? null,
				bldgClass: pm?.bldgClass ?? null,
				buildingCategory: pm?.bldgClass ? classifyPlutoBuildingClass(pm.bldgClass) : null,
				yearBuilt: pm?.yearBuilt ?? null,
				floors: pm?.floors ?? null
			};
		})
	);

	// Also surface linked residential / non-DOF-storefront NYC buildings so portfolios aren't hidden!
	const otherBuildings: LandlordOtherBuilding[] = [...portfolioMap.values()]
		.filter((m) => !scoredBbls.has(m.bbl))
		.sort((a, b) => (a.bbl === rawBbl ? -1 : b.bbl === rawBbl ? 1 : a.address.localeCompare(b.address)))
		.slice(0, 45)
		.map((m) => {
			const loc = locMap.get(m.bbl);
			const pm = plutoByBbl.get(m.bbl);
			const lat = m.lat ?? pm?.lat ?? loc?.lat ?? null;
			const lng = m.lng ?? pm?.lng ?? loc?.lng ?? null;
			return {
				bbl: m.bbl,
				address: m.address,
				borough: m.borough,
				href: buildingHref(m.bbl, { address: m.address }),
				isCurrent: m.bbl === rawBbl,
				lat,
				lng,
				bldgArea: pm?.bldgArea ?? null,
				residentialUnits: pm?.residentialUnits ?? null,
				bldgClass: pm?.bldgClass ?? null,
				buildingCategory: pm?.bldgClass ? classifyPlutoBuildingClass(pm.bldgClass) : null,
				yearBuilt: pm?.yearBuilt ?? null,
				floors: pm?.floors ?? null
			};
		});

	let hpdLitigation: LandlordXrayResponse['hpdLitigation'] = null;
	if (litRows.length > 0) {
		let open = 0;
		let judgements = 0;
		for (const r of litRows) {
			const st = (r.casestatus || '').trim();
			if (st && !/closed|dismiss|discontinued|settled/i.test(st)) open++;
			if (/^(yes|y|true|1)$/i.test((r.casejudgement || '').trim())) judgements++;
		}
		hpdLitigation = { total: litRows.length, open, judgements };
	}

	let hpdViolations: LandlordXrayResponse['hpdViolations'] = null;
	if (violRows.length > 0) {
		let classA = 0;
		let classB = 0;
		let classC = 0;
		for (const r of violRows) {
			const cls = (r.class || '').trim().toUpperCase();
			const n = parseInt(r.cnt || '0', 10);
			if (!Number.isFinite(n) || n <= 0) continue;
			if (cls === 'A') classA += n;
			else if (cls === 'B') classB += n;
			else if (cls === 'C') classC += n;
		}
		const total = classA + classB + classC;
		if (total > 0) {
			hpdViolations = { total, classA, classB, classC };
		}
	}

	const responseData: LandlordXrayResponse = {
		bbl: rawBbl,
		plutoOwner: plutoOwnerParam,
		entityName,
		matchedVia,
		businessAddress,
		...(businessAddressSource ? { businessAddressSource } : {}),
		totalBuildings: portfolioMap.size,
		commercialBuildings: scored.length,
		totalStorefronts,
		vacantStorefronts,
		buildings,
		otherBuildings,
		hpdLitigation,
		hpdViolations,
		managingAgent,
		...(officers.length > 0 ? { officers } : {}),
		...(portfolioOfficers.length > 0 ? { portfolioOfficers } : {}),
		portfolioScale
	};

	const shouldCache =
		!hpdLookupFailed || portfolioMap.size > 1 || officers.length > 0 || Boolean(entityName && entityName !== plutoOwnerParam);
	if (shouldCache) {
		xrayCache.set(cacheKey, responseData);
	}

	return json(responseData, {
		headers: {
			'Cache-Control':
				dev || !shouldCache ? 'no-store' : 'public, max-age=3600, s-maxage=43200'
		}
	});
};
