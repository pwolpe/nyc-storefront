import { json, error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { dev } from '$app/environment';
import { cleanDofActivity, dedupeDofRows, parseDofVacant, parseDofYear } from '$lib/dofDedupe';
import { normalizeFrontageAddress } from '$lib/buildingSpaces';
import { classifyDohmhTenant } from '$lib/tenantStatus';
import { detectActiveSidewalkShed, normalizeDohmhGrade } from '$lib/buildingSignals';
import {
	addressMatchesBuildingFrontages,
	boroCodeToSlaCounty,
	cleanArchiveBusinessName,
	extractPremisesBayHint,
	isDbaLessSlaHoldingEntity,
	parseHistoricalAddress
} from '$lib/historicalTenants';
import {
	computeParcelEdgeProbePoints,
	computeRoadwayEscapeProbePoints,
	distanceToParcelMeters,
	formatStreetViewAddress,
	isGoogleCapturedPano,
	selectBestStreetViewCandidate,
	shouldSkipAddressGeocode,
	type StreetViewMetadataRaw
} from '$lib/streetView';
import { PersistentCache } from '$lib/server/cache';
import {
	lookupCondoBillingBbl,
	lookupCondoUnitsForBillingBbl,
	resolveCondoBillingBblLive
} from '$lib/server/condoUnitsIndex';
import { findLocationByAddressOrCoord } from '$lib/server/pulseIndex';
import { socrataHeaders } from '$lib/server/socrata';
import { findActiveRelocationForTenant, lookupPrebakedTenants } from '$lib/server/tenantsIndex';
import { lookupTenantHistory } from '$lib/server/tenantHistoryIndex';
import { lookupDiningHonors } from '$lib/server/diningHonorsIndex';
import { lookupCannabisRaid } from '$lib/server/cannabisIndex';
import type { RequestHandler } from './$types';
import type {
	BuildingDossier,
	BuildingDofYear,
	BuildingDroppedSignal,
	BuildingOathItem,
	Building311Item,
	BuildingPermitItem,
	BuildingTenantItem
} from '$lib/types';

const BORO_NAMES: Record<string, string> = {
	'1': 'MANHATTAN',
	'2': 'BRONX',
	'3': 'BROOKLYN',
	'4': 'QUEENS',
	'5': 'STATEN ISLAND'
};

const BORO_DISPLAY: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

const LANDUSE_LABELS: Record<string, string> = {
	'1': '1–2 Family Residential',
	'2': 'Multi-Family Walk-Up',
	'3': 'Elevator Apartment',
	'4': 'Mixed Residential & Commercial',
	'5': 'Commercial & Office',
	'6': 'Industrial & Manufacturing',
	'7': 'Transportation & Utility',
	'8': 'Public Facilities & Institutions',
	'9': 'Open Space & Recreation',
	'10': 'Parking Facility',
	'11': 'Vacant Land'
};

/**
 * MapPLUTO puts all R1 (2–10 unit condo) buildings into landuse '2' ("Multi-Family Walk-Up")
 * even though NYC DOF class R1 doesn't specify stairs vs. elevator. Only label a building
 * "Multi-Family Walk-Up" when its building class actually denotes a walk-up (C* or R2).
 */
function resolveLandUseLabel(landuse: string | undefined, bldgClass: string | undefined): string {
	const base = LANDUSE_LABELS[landuse || ''] || 'Building';
	const cls = (bldgClass || '').trim().toUpperCase();
	if (base === 'Multi-Family Walk-Up' && cls && !cls.startsWith('C') && cls !== 'R2') {
		return cls.startsWith('R') ? 'Residential Condo' : 'Multi-Family Residential';
	}
	return base;
}

function titleCase(s: string): string {
	return s
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bPllc\b/g, 'PLLC')
		.replace(/\bLlp\b/g, 'LLP')
		.replace(/\bLp\b/g, 'LP')
		.replace(/\bPc\b/g, 'PC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLtd\b(?!\.)/g, 'Ltd.')
		.replace(/\b(Nyc|Nycha|Mta|Dcas|Doe|Usps|Nyu|Cuny|Usa|Aia)\b/g, (m) => m.toUpperCase())
		.replace(/(?<=\s)\b(Of|And|For)\b(?=\s)/g, (m) => m.toLowerCase());
}

function cleanBusinessName(raw: string): string {
	let s = (raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	for (let i = 0; i < 2; i++) {
		const next = s
			.replace(
				/[,.]?\s+\b(INC|INCORPORATED|L\.?L\.?C|CORP|CORPORATION|LTD|LIMITED|L\.?P|CO|N\.?Y)\b\.?(?:\s+(?:I|II|III|IV|V|\d{1,2}))?\s*$/i,
				''
			)
			.trim();
		if (next.length >= 2 && next !== s) s = next;
		else break;
	}
	if (!s) return '';
	return s
		.toLowerCase()
		.replace(/(^|[\s\-/&(])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
		.replace(/\b(Nyc|Bbq|Cvs|Atm|Usa|Dba|Pj|Ii|Iii)\b/g, (m) => m.toUpperCase());
}

function cleanAddr(raw: string): string {
	const s = (raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	return s
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`)
		.replace(/\bSreet\b/gi, 'Street');
}

function extractHouseNum(raw: string): string {
	const m = (raw || '').trim().match(/^(\d+[A-Z]?(?:-\d+[A-Z]?)?)\b/i);
	return m ? m[1].toUpperCase() : '';
}

// `onFail` lets callers tell "upstream returned no rows" apart from "upstream failed/timed out",
// so a transient Socrata outage is never cached as a building with no filings.
// When `retries > 0`, fast transient 429/5xx responses (like Socrata's 0.3s 503s) are retried
// within the same overall `timeoutMs` budget.
async function fetchJsonSafe<T>(
	url: string,
	timeoutMs = 8000,
	onFail?: () => void,
	retries = 0
): Promise<T[]> {
	const deadline = Date.now() + timeoutMs;
	const headers = socrataHeaders(url);

	for (let attempt = 0; attempt <= retries; attempt++) {
		const remaining = deadline - Date.now();
		if (remaining < 400) break;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), remaining);
		try {
			const res = await globalThis.fetch(url, {
				signal: controller.signal,
				headers
			});
			if (res.ok) {
				const data = await res.json();
				if (Array.isArray(data)) return data;
				onFail?.();
				return [];
			}
			const retryable = res.status === 429 || res.status >= 500;
			if (!retryable || attempt === retries || deadline - Date.now() < 1500) {
				onFail?.();
				return [];
			}
		} catch {
			if (attempt === retries || deadline - Date.now() < 1500) {
				onFail?.();
				return [];
			}
		} finally {
			clearTimeout(timer);
		}
		await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
	}
	onFail?.();
	return [];
}

// Dossiers whose DOF storefront lookup failed are still returned (flagged `dofUnavailable`),
// but never cached, so a reload retries instead of serving "No filing" for 24h.
function isCacheable(d: BuildingDossier | null): d is BuildingDossier {
	return !!d && !d.dofUnavailable && (d.dofHistory.length > 0 || d.yearBuilt !== null);
}

async function fetchObjectSafe<T>(url: string, timeoutMs = 5500): Promise<T | null> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await globalThis.fetch(url, {
			signal: controller.signal,
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) return null;
		return (await res.json()) as T;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

const dossierCache = new PersistentCache<BuildingDossier>(
	'building-dossier-v21',
	1000 * 60 * 60 * 24, // fresh 24h
	2000,
	1000 * 60 * 60 * 24 * 30 // SWR up to 30d
);
const dossierInflight = new Map<string, Promise<BuildingDossier>>();

export const GET: RequestHandler = async ({ url, platform }) => {
	const rawBbl = (url.searchParams.get('bbl') || '').split('.')[0].trim();
	if (!/^[1-5]\d{9}$/.test(rawBbl)) {
		throw error(400, 'Invalid 10-digit NYC BBL');
	}

	const aliasBbls = [
		...new Set(
			(url.searchParams.get('alias') || '')
				.split(',')
				.map((s) => s.split('.')[0].trim())
				.filter((s) => /^[1-5]\d{9}$/.test(s) && s !== rawBbl)
		)
	]
		.sort()
		.slice(0, 6);

	const apiKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();

	const aliasKey = aliasBbls.length > 0 ? `:a=${aliasBbls.join(',')}` : '';
	const cacheKey = `v36:${rawBbl}${aliasKey}:${apiKey ? 'sv' : 'nosv'}`;
	const cached = dossierCache.getWithStatus(cacheKey);
	if (cached) {
		if (cached.stale) {
			// Keep serving the stale-but-complete copy if the refresh comes back incomplete.
			dossierCache.revalidate(cacheKey, () =>
				fetchFreshDossier(rawBbl, aliasBbls, apiKey).then((d) => (isCacheable(d) ? d : null))
			);
		}
		const payload =
			cached.data.landUseLabel === 'Multi-Family Walk-Up'
				? { ...cached.data, landUseLabel: resolveLandUseLabel('2', cached.data.bldgClass) }
				: cached.data;
		return json(payload, {
			headers: {
				'Cache-Control': dev ? 'no-store' : 'public, max-age=3600, s-maxage=43200, stale-while-revalidate=86400'
			}
		});
	}

	let inflight = dossierInflight.get(cacheKey);
	if (!inflight) {
		inflight = fetchFreshDossier(rawBbl, aliasBbls, apiKey)
			.then((d) => {
				if (isCacheable(d)) {
					dossierCache.set(cacheKey, d);
				}
				return d;
			})
			.finally(() => {
				dossierInflight.delete(cacheKey);
			});
		dossierInflight.set(cacheKey, inflight);
	}
	const dossier = await inflight;

	return json(dossier, {
		headers: {
			'Cache-Control':
				dev || !isCacheable(dossier)
					? 'no-store'
					: 'public, max-age=3600, s-maxage=43200, stale-while-revalidate=86400'
		}
	});
};

async function fetchFreshDossier(
	rawBbl: string,
	aliasBbls: string[],
	apiKey: string
): Promise<BuildingDossier> {
	const boroCode = rawBbl[0];
	const blockNum = parseInt(rawBbl.slice(1, 6), 10);
	const lotNum = parseInt(rawBbl.slice(6, 10), 10);
	const blockPad5 = String(blockNum).padStart(5, '0');
	const lotPad4 = String(lotNum).padStart(4, '0');
	const lotPad5 = String(lotNum).padStart(5, '0');
	const boroUpper = BORO_NAMES[boroCode] || 'MANHATTAN';
	const boroDisplay = BORO_DISPLAY[boroCode] || 'New York';
	// Commercial/residential condo unit BBLs (lots 1001–7499, e.g. 1008351001 at 46 W 34th St)
	// are NOT indexed in MapPLUTO — resolve parent condo billing lot (7501+) statically or live via Digital Tax Map.
	const condoParentBbl =
		lotNum >= 1001 && lotNum < 7500
			? lookupCondoBillingBbl(rawBbl) || (await resolveCondoBillingBblLive(rawBbl))
			: null;
	const plutoBbl = condoParentBbl || rawBbl;
	const plutoLotNum = parseInt(plutoBbl.slice(6, 10), 10);
	const plutoLotPad4 = String(plutoLotNum).padStart(4, '0');
	const plutoLotPad5 = String(plutoLotNum).padStart(5, '0');
	const isCondoBilling = plutoLotNum >= 7500;
	const knownCondoUnits = isCondoBilling ? lookupCondoUnitsForBillingBbl(plutoBbl) : [];
	const explicitBbls = [
		...new Set([rawBbl, ...(condoParentBbl ? [condoParentBbl] : []), ...knownCondoUnits, ...aliasBbls])
	];
	const explicitBblIn = explicitBbls.map((b) => `'${b}'`).join(',');

	// 1. PLUTO full property profile (includes free historic district, landmark, and zoning FAR air-rights fields!)
	// For condo billing lots (7500+), fetch the small tax block (~5-50 lots) so we can automatically link
	// pre-condo lots (same owner / same building, e.g. 1007297508 <-> 1007290163 at 424 W 33rd St) in 0 extra round trips!
	const plutoSelect =
		'bbl,address,ownername,zipcode,zonedist1,bldgclass,landuse,yearbuilt,numfloors,lotfront,lotdepth,bldgarea,retailarea,resarea,unitsres,unitstotal,assesstot,assessland,council,latitude,longitude,histdist,landmark,builtfar,commfar,residfar';
	const plutoWhere = isCondoBilling
		? `borocode=${boroCode} AND block=${blockNum}`
		: `borocode=${boroCode} AND block=${blockNum} AND lot=${plutoLotNum}`;
	const plutoUrl = `https://data.cityofnewyork.us/resource/64uk-42ks.json?$select=${encodeURIComponent(plutoSelect)}&$where=${encodeURIComponent(plutoWhere)}&$limit=${isCondoBilling ? 120 : 1}`;

	// 2. Multi-year NYC DOF Storefront Registry
	// For condo billing lots (7500+), DOF often files under condo unit BBLs (1xxx) OR pre-condo BBLs on the same tax block
	const dofWhere = isCondoBilling
		? `borough_block_lot like '${boroCode}${blockPad5}%'`
		: explicitBbls.length > 1
			? `borough_block_lot in (${explicitBblIn})`
			: `borough_block_lot='${rawBbl}'`;
	const dofUrl = `https://data.cityofnewyork.us/resource/92iy-9c3n.json?$where=${encodeURIComponent(dofWhere)}&$order=reporting_year%20DESC&$limit=${isCondoBilling ? 500 : 120}`;

	// 3. NYC OATH Hearings & Enforcement (include both condo billing lot and known unit lots)
	const oathBoro = boroCode === '5' ? 'STATEN IS' : boroUpper;
	const oathLots = [
		...new Set(
			explicitBbls
				.filter((b) => b.slice(0, 6) === `${boroCode}${blockPad5}`)
				.map((b) => String(parseInt(b.slice(6, 10), 10)).padStart(4, '0'))
		)
	].slice(0, 12);
	const oathLotClause =
		oathLots.length > 1
			? `violation_location_lot_no in (${oathLots.map((l) => `'${l}'`).join(',')})`
			: `violation_location_lot_no='${oathLots[0] || lotPad4}'`;
	const oathUrl = `https://data.cityofnewyork.us/resource/jz4z-kudi.json?$select=${encodeURIComponent('violation_date,issuing_agency,respondent_last_name,violation_location_house,violation_location_street_name,charge_1_code_description,violation_details,hearing_status,total_violation_amount')}&$where=${encodeURIComponent(`violation_location_borough='${oathBoro}' AND violation_location_block_no='${blockPad5}' AND ${oathLotClause}`)}&$order=violation_date%20DESC&$limit=20`;

	// 4. NYC 311 Service Requests
	const c311Where =
		explicitBbls.length > 1
			? `bbl in (${explicitBblIn}) AND created_date >= '2023-01-01'`
			: `bbl='${rawBbl}' AND created_date >= '2023-01-01'`;
	const c311Url = `https://data.cityofnewyork.us/resource/erm2-nwe9.json?$select=${encodeURIComponent('created_date,incident_address,complaint_type,descriptor,status')}&$where=${encodeURIComponent(c311Where)}&$order=created_date%20DESC&$limit=20`;

	// 5. NYC DOB NOW + Legacy DOB Permits (work_permit + expired_date/expiration_date for 0-extra-call active Sidewalk Shed detection)
	const condoUnitLotNums = knownCondoUnits
		.filter((b) => b.slice(0, 6) === `${boroCode}${blockPad5}`)
		.slice(0, 8)
		.flatMap((b) => {
			const n = parseInt(b.slice(6, 10), 10);
			return [String(n), String(n).padStart(4, '0'), String(n).padStart(5, '0')];
		});
	const dobLots = [
		...new Set([String(lotNum), lotPad4, lotPad5, String(plutoLotNum), plutoLotPad4, plutoLotPad5, ...condoUnitLotNums])
	];
	const dobLotIn = dobLots.map((l) => `'${l}'`).join(',');
	const dobNowUrl = `https://data.cityofnewyork.us/resource/rbx6-tga4.json?$select=${encodeURIComponent('job_filing_number,issued_date,expired_date,work_permit,work_type,work_on_floor,permit_status,job_description,estimated_job_costs,applicant_business_name,owner_business_name,owner_name,house_no,street_name')}&$where=${encodeURIComponent(`upper(borough)='${boroUpper}' AND block in ('${blockNum}','${blockPad5}') AND lot in (${dobLotIn})`)}&$order=issued_date%20DESC&$limit=50`;

	// 5b. DOB NOW: Build – Job Application Filings (w9ak-ipjd) — enriches issued permits with Architect/Engineer
	//     and surfaces pre-permit ground-floor / Place of Assembly / Demolition filings months before permit issuance.
	const dobNowFilingsUrl = `https://data.cityofnewyork.us/resource/w9ak-ipjd.json?$select=${encodeURIComponent('job_filing_number,filing_status,job_type,work_on_floor,initial_cost,current_status_date,applicant_professional_title,applicant_first_name,applicant_last_name,applicant_business_name,general_construction_work_type_,sign,place_of_assembly_work_type_,full_demolition_work_type_,plumbing_work_type,mechanical_systems_work_type_,structural_work_type_,house_no,street_name')}&$where=${encodeURIComponent(`upper(borough)='${boroUpper}' AND block in ('${blockNum}','${blockPad5}') AND lot in (${dobLotIn})`)}&$order=current_status_date%20DESC&$limit=24`;

	const dobLegacyLots = [
		...new Set([
			lotPad5,
			plutoLotPad5,
			...knownCondoUnits
				.filter((b) => b.slice(0, 6) === `${boroCode}${blockPad5}`)
				.slice(0, 8)
				.map((b) => String(parseInt(b.slice(6, 10), 10)).padStart(5, '0'))
		])
	];
	const dobLegacyUrl = `https://data.cityofnewyork.us/resource/ipu4-2q9a.json?$select=${encodeURIComponent('issuance_date,expiration_date,job_type,work_type,permit_status,permit_subtype,owner_s_business_name')}&$where=${encodeURIComponent(`borough='${boroUpper}' AND block='${blockPad5}' AND lot in (${dobLegacyLots.map((l) => `'${l}'`).join(',')})`)}&$order=issuance_date%20DESC&$limit=16`;

	// 6. NYC DOHMH Restaurant Inspections (for condo billing lots, pull block-wide & filter strictly to matched sibling/unit BBLs!)
	const tenantWhere = isCondoBilling
		? `bbl like '${boroCode}${blockPad5}%'`
		: explicitBbls.length > 1
			? `bbl in (${explicitBblIn})`
			: `bbl='${rawBbl}'`;
	const dohmhUrl =
		'https://data.cityofnewyork.us/resource/43nn-pn8j.json?' +
		new URLSearchParams({
			$select:
				'bbl,dba,cuisine_description,building,street,grade,min(inspection_date) as first_dt,max(inspection_date) as last_dt,max(grade_date) as last_grade_dt,count(*) as cnt',
			$where: tenantWhere,
			$group: 'bbl,dba,cuisine_description,building,street,grade',
			$order: 'last_dt DESC',
			$limit: isCondoBilling ? '260' : '50'
		}).toString();

	// 7. NYC DCWP Legally Operating Businesses (non-food retail, salons, vintage, garages, smoke shops)
	const dcwpUrl =
		'https://data.cityofnewyork.us/resource/w7w3-xahh.json?' +
		new URLSearchParams({
			$select: 'bbl,business_name,business_category,license_status,license_creation_date,lic_expir_dd,address_building,address_street_name',
			$where: tenantWhere,
			$order: 'license_status ASC, lic_expir_dd DESC',
			$limit: isCondoBilling ? '200' : '40'
		}).toString();

	// 7b. NYC Open Restaurants Archive (2020–2023) — preserves closed restaurants purged by DOHMH
	const openRestUrl =
		'https://data.cityofnewyork.us/resource/pitm-atqc.json?' +
		new URLSearchParams({
			$select: 'bbl,restaurant_name,doing_business_as_dba,business_address,time_of_submission',
			$where: tenantWhere,
			$limit: isCondoBilling ? '100' : '20'
		}).toString();

	// 7c. Historical OATH grouped respondents — recovers named former storefront businesses (and their doorway address!) at this lot
	const oathHistUrl =
		'https://data.cityofnewyork.us/resource/jz4z-kudi.json?' +
		new URLSearchParams({
			$select:
				'respondent_last_name,min(violation_date) as first_dt,max(violation_date) as last_dt,count(*) as cnt,max(violation_location_house) as house_no,max(violation_location_street_name) as street_name',
			$where: `violation_location_borough='${oathBoro}' AND violation_location_block_no='${blockPad5}' AND ${oathLotClause} AND respondent_last_name IS NOT NULL`,
			$group: 'respondent_last_name',
			$order: 'cnt DESC',
			$limit: '120'
		}).toString();

	// 8. Surveyed MapPLUTO parcel polygon + redundant PLUTO attributes (0-extra-call fallback if Socrata 64uk-42ks ever times out!)
	const parcelUrl =
		'https://services5.arcgis.com/GfwWNkhOj9bNBqoJ/arcgis/rest/services/MAPPLUTO/FeatureServer/0/query?' +
		new URLSearchParams({
			where: `BBL=${plutoBbl}`,
			outFields:
				'BBL,Address,OwnerName,ZipCode,ZoneDist1,BldgClass,LandUse,YearBuilt,NumFloors,LotFront,LotDepth,BldgArea,RetailArea,ResArea,UnitsRes,UnitsTotal,AssessTot,AssessLand,Council,Latitude,Longitude,HistDist,Landmark,BuiltFAR,CommFAR,ResidFAR',
			geometryPrecision: '6',
			outSR: '4326',
			f: 'geojson'
		}).toString();

	type ParcelGeo = {
		features?: Array<{
			properties?: Record<string, string | number | null | undefined>;
			geometry?: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
		}>;
	};

	const normBbl = (v: string | undefined) => (v || '').split('.')[0].trim();

	const fetchSvMetaRaw = (
		location: string,
		source: 'outdoor' | 'google' = 'outdoor',
		radius?: number
	): Promise<StreetViewMetadataRaw | null> => {
		if (!apiKey || !location) return Promise.resolve(null);
		const params: Record<string, string> = { location, source, key: apiKey };
		if (radius != null) params.radius = String(radius);
		const metaUrl =
			'https://maps.googleapis.com/maps/api/streetview/metadata?' +
			new URLSearchParams(params).toString();
		return fetchObjectSafe<StreetViewMetadataRaw>(metaUrl, 3500);
	};

	const fetchSvMeta = async (
		location: string,
		opts?: { preferGoogleSource?: boolean; radius?: number }
	): Promise<StreetViewMetadataRaw | null> => {
		if (!apiKey || !location) return null;
		if (opts?.preferGoogleSource) {
			const gMeta = await fetchSvMetaRaw(location, 'google', opts.radius);
			if (gMeta?.status === 'OK' && isGoogleCapturedPano(gMeta.copyright, gMeta.pano_id)) {
				return gMeta;
			}
			return fetchSvMetaRaw(location, 'outdoor', opts.radius);
		}
		const outMeta = await fetchSvMetaRaw(location, 'outdoor', opts?.radius);
		if (outMeta?.status === 'OK' && isGoogleCapturedPano(outMeta.copyright, outMeta.pano_id)) {
			return outMeta;
		}
		const gMeta = await fetchSvMetaRaw(location, 'google', opts?.radius);
		if (gMeta?.status === 'OK' && isGoogleCapturedPano(gMeta.copyright, gMeta.pano_id)) {
			return gMeta;
		}
		return outMeta;
	};

	// Fire PLUTO first and immediately overlap the free ($0) Street View metadata checks
	// (both address + parcel coordinates) with the slower Socrata queries (OATH / DOF / DOB)
	// so we can reject geocoder misses (e.g., parks/nominal addresses) and compute an exact
	// facade-facing heading with zero extra latency.
	const plutoPromise = fetchJsonSafe<Record<string, string>>(plutoUrl, 5500, undefined, 1);
	const earlySvPromise = apiKey
		? plutoPromise.then(async (rows) => {
				const p =
					rows.find((r) => normBbl(r.bbl) === plutoBbl || normBbl(r.bbl) === rawBbl) ||
					rows.find((r) => parseInt(normBbl(r.bbl).slice(6, 10), 10) === plutoLotNum) ||
					rows[0];
				if (!p) return null;
				const pAddr = cleanAddr(p.address || '');
				const pZip = (p.zipcode || '').trim();
				const pLat = parseFloat(p.latitude || '');
				const pLng = parseFloat(p.longitude || '');
				const skipAddr = shouldSkipAddressGeocode({
					address: pAddr,
					bldgClass: p.bldgclass,
					landUse: p.landuse
				});
				const addrLoc =
					!skipAddr && pAddr ? formatStreetViewAddress(pAddr, boroDisplay, pZip) : '';
				const coordLoc =
					Number.isFinite(pLat) && Number.isFinite(pLng) ? `${pLat},${pLng}` : '';
				if (!addrLoc && !coordLoc) return null;
				const [addressMeta, parcelMeta] = await Promise.all([
					addrLoc ? fetchSvMeta(addrLoc) : Promise.resolve(null),
					coordLoc ? fetchSvMeta(coordLoc) : Promise.resolve(null)
				]);
				return {
					addr: pAddr,
					addressMeta,
					parcelMeta
				};
			})
		: Promise.resolve(null);

	let dofFailed = false;
	const [
		plutoRows,
		rawDofRows,
		oathRows,
		c311Rows,
		dobNowRows,
		dobNowFilingRows,
		dobLegacyRows,
		dohmhRows,
		dcwpRows,
		openRestRows,
		oathHistRows,
		parcelGeo,
		earlySv
	] = await Promise.all([
		plutoPromise,
		// DOF is the one source the page can't do without; Socrata intermittently returns fast 503s
		// or takes 7-10s on 92iy-9c3n, so give it an 11.5s budget with retries on transient 429/5xx.
		fetchJsonSafe<Record<string, string>>(
			dofUrl,
			11500,
			() => {
				dofFailed = true;
			},
			2
		),
		fetchJsonSafe<Record<string, string>>(oathUrl, 4500),
		fetchJsonSafe<Record<string, string>>(c311Url, 3200),
		fetchJsonSafe<Record<string, string>>(dobNowUrl, 6500, undefined, 1),
		fetchJsonSafe<Record<string, string>>(dobNowFilingsUrl, 5500, undefined, 1),
		fetchJsonSafe<Record<string, string>>(dobLegacyUrl, 4500),
		fetchJsonSafe<Record<string, string>>(dohmhUrl, 3500),
		fetchJsonSafe<Record<string, string>>(dcwpUrl, 3500),
		fetchJsonSafe<Record<string, string>>(openRestUrl, 3200),
		fetchJsonSafe<Record<string, string>>(oathHistUrl, 7500),
		fetchObjectSafe<ParcelGeo>(parcelUrl, 3500),
		earlySvPromise
	]);
	// Normalize ArcGIS MapPLUTO fallback properties (lowercase keys) if Socrata PLUTO timed out
	const arcPropsRaw = parcelGeo?.features?.[0]?.properties;
	const arcPluto: Record<string, string> = {};
	if (arcPropsRaw) {
		for (const [k, v] of Object.entries(arcPropsRaw)) {
			if (v !== null && v !== undefined && v !== '') {
				arcPluto[k.toLowerCase()] = String(v);
			}
		}
	}

	const pluto =
		plutoRows.find((r) => normBbl(r.bbl) === plutoBbl || normBbl(r.bbl) === rawBbl) ||
		plutoRows.find((r) => parseInt(normBbl(r.bbl).slice(6, 10), 10) === plutoLotNum) ||
		plutoRows[0] ||
		arcPluto;
	const plutoAddr = cleanAddr(pluto.address || '');
	const plutoHouseNum = extractHouseNum(pluto.address || '');
	const plutoLat = parseFloat(pluto.latitude || '');
	const plutoLng = parseFloat(pluto.longitude || '');
	const plutoStreetWords = (pluto.address || '')
		.toUpperCase()
		.replace(/^\d+[A-Z]?(?:-\d+[A-Z]?)?\s+/i, '')
		.replace(/[^A-Z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length >= 2 && !['ST', 'STREET', 'AVE', 'AVENUE', 'WEST', 'EAST', 'NORTH', 'SOUTH', 'W', 'E', 'N', 'S'].includes(w));

	// Discover sibling / pre-condo BBLs for condo billing lots (e.g. 1007297508 <-> 1007290163 at 424 W 33rd St)
	const GENERIC_OWNER_RE =
		/^(UNAVAILABLE\s+OWNER|CONDOMINIUM|CONDO\b|BOARD\s+OF\s+MANAGERS|NYC\b|CITY\s+OF\s+NEW\s+YORK|DEPT\s+OF|OWNER\b)/i;
	const normOwner = (pluto.ownername || '').trim().toUpperCase().replace(/\s+/g, ' ');
	const hasSpecificOwner = normOwner.length >= 6 && !GENERIC_OWNER_RE.test(normOwner);

	const siblingPlutoRows: Record<string, string>[] = [];
	const baseMatchedBbls = new Set<string>(explicitBbls);
	if (isCondoBilling && plutoRows.length > 1) {
		for (const r of plutoRows) {
			const rBbl = normBbl(r.bbl);
			if (!/^[1-5]\d{9}$/.test(rBbl) || rBbl === rawBbl) continue;
			const rLot = parseInt(rBbl.slice(6, 10), 10);
			if (!Number.isFinite(rLot) || rLot >= 7500) continue; // never merge two distinct condo towers
			const rOwner = (r.ownername || '').trim().toUpperCase().replace(/\s+/g, ' ');
			const rNum = extractHouseNum(r.address || '');
			const rLat = parseFloat(r.latitude || '');
			const rLng = parseFloat(r.longitude || '');
			const closeCoords =
				Number.isFinite(plutoLat) &&
				Number.isFinite(plutoLng) &&
				Number.isFinite(rLat) &&
				Number.isFinite(rLng) &&
				Math.abs(plutoLat - rLat) < 0.0005 &&
				Math.abs(plutoLng - rLng) < 0.0006;

			const sameOwnerMatch = hasSpecificOwner && rOwner === normOwner;
			const sameHouseCloseMatch = Boolean(plutoHouseNum && rNum && rNum === plutoHouseNum && closeCoords);
			if (sameOwnerMatch || sameHouseCloseMatch) {
				baseMatchedBbls.add(rBbl);
				siblingPlutoRows.push(r);
			}
		}
	}

	// Discover storefront condo unit BBL immediately from our 0ms in-memory cluster index (e.g. 1007677501 -> 1007671001)
	if (isCondoBilling && plutoAddr) {
		const matchedStorefront = findLocationByAddressOrCoord(plutoAddr, plutoLat, plutoLng, {
			forBbl: rawBbl
		});
		if (matchedStorefront?.bbl && /^[1-5]\d{9}$/.test(matchedStorefront.bbl)) {
			baseMatchedBbls.add(matchedStorefront.bbl);
		}
	}

	// Filter condo block-level DOF rows to THIS building's BBL, explicit alias BBLs, pre-condo sibling BBLs, or condo unit BBLs
	let dofRows = rawDofRows.filter((r) => baseMatchedBbls.has(normBbl(r.borough_block_lot || r.bbl)));
	// If block-wide LIKE query timed out on a busy condo block, retry fast indexed exact-BBL lookup (~240ms)
	if (dofRows.length === 0 && isCondoBilling && baseMatchedBbls.size > 1) {
		const exactIn = [...baseMatchedBbls].map((b) => `'${b}'`).join(',');
		const exactDofUrl = `https://data.cityofnewyork.us/resource/92iy-9c3n.json?$where=${encodeURIComponent(`borough_block_lot in (${exactIn})`)}&$order=reporting_year%20DESC&$limit=120`;
		let retryFailed = false;
		dofRows = await fetchJsonSafe<Record<string, string>>(
			exactDofUrl,
			6000,
			() => {
				retryFailed = true;
			},
			1
		);
		dofFailed = retryFailed;
	}
	const plutoNormFrontage = normalizeFrontageAddress(pluto.address || '');
	const knownCondoFrontages = [
		...(plutoNormFrontage ? [plutoNormFrontage] : []),
		...dofRows
			.map((r) =>
				normalizeFrontageAddress(
					r.property_street_address_or || `${r.property_number || ''} ${r.property_street || ''}`
				)
			)
			.filter((n): n is NonNullable<typeof n> => Boolean(n))
	];
	const condoMatchesPlutoAddr = (rawRowAddr: string): boolean => {
		if (knownCondoFrontages.length === 0) return false;
		const rowNorm = normalizeFrontageAddress(rawRowAddr);
		if (!rowNorm) return false;
		return knownCondoFrontages.some((kf) => {
			if (kf.compactKey === rowNorm.compactKey) return true;
			if (kf.compactStreetKey === rowNorm.compactStreetKey && kf.houseRange && rowNorm.houseRange) {
				if (kf.houseRange[0] % 2 !== rowNorm.houseRange[0] % 2) return false;
				return (
					(rowNorm.houseRange[0] >= kf.houseRange[0] && rowNorm.houseRange[1] <= kf.houseRange[1]) ||
					(kf.houseRange[0] >= rowNorm.houseRange[0] && kf.houseRange[1] <= rowNorm.houseRange[1])
				);
			}
			return false;
		});
	};

	if (dofRows.length === 0 && isCondoBilling && rawDofRows.length > 0) {
		dofRows = rawDofRows.filter((r) => {
			const rowBbl = normBbl(r.borough_block_lot || r.bbl);
			const rowLot = parseInt(rowBbl.slice(6, 10), 10);
			if (!Number.isFinite(rowLot) || rowLot < 1000) return false;
			const rowAddr = String(
				r.property_street_address_or || `${r.property_number || ''} ${r.property_street || ''}`
			).toUpperCase();
			if (condoMatchesPlutoAddr(rowAddr)) return true;
			const rowNum = extractHouseNum(rowAddr);
			if (plutoHouseNum && rowNum && rowNum === plutoHouseNum) {
				if (plutoStreetWords.length === 0) return true;
				return plutoStreetWords.some((w) => rowAddr.includes(w));
			}
			return false;
		});
	}

	// Build final matched BBL set (billing lot + aliases + pre-condo siblings + matched DOF condo units)
	const allMatchedBbls = new Set<string>(baseMatchedBbls);
	for (const r of dofRows) {
		const rb = normBbl(r.borough_block_lot || r.bbl);
		if (/^[1-5]\d{9}$/.test(rb)) allMatchedBbls.add(rb);
	}

	// For condo billing lots, DOHMH/DCWP/Open Restaurants sometimes stamp a stale pre-condo or
	// adjacent easement BBL on the same tax block (e.g. 515 W 18th St -> High Line lot 1006900029
	// instead of Lantern House 1006907503). Recover same-block rows whose canonical frontage matches PLUTO.
	const filteredDohmhRows = isCondoBilling
		? dohmhRows.filter(
				(r) =>
					allMatchedBbls.has(normBbl(r.bbl)) ||
					condoMatchesPlutoAddr(`${r.building || ''} ${r.street || ''}`)
			)
		: dohmhRows;
	const filteredDcwpRows = isCondoBilling
		? dcwpRows.filter(
				(r) =>
					allMatchedBbls.has(normBbl(r.bbl)) ||
					condoMatchesPlutoAddr(`${r.address_building || ''} ${r.address_street_name || ''}`)
			)
		: dcwpRows;
	const filteredOpenRestRows = isCondoBilling
		? openRestRows.filter(
				(r) =>
					allMatchedBbls.has(normBbl(r.bbl)) ||
					condoMatchesPlutoAddr(r.business_address || '')
			)
		: openRestRows;

	// Deduplicate Feb 15 supplemental filings whenever the same (BBL, reporting_year) filed its June Annual RPIE
	dofRows = dedupeDofRows(dofRows);

	// Build multi-year DOF Storefront timeline
	const byYear = new Map<number, BuildingDofYear>();
	for (const r of dofRows) {
		const yr = parseDofYear(r.reporting_year);
		if (!yr) continue;
		const vacant = parseDofVacant(r.vacant_on_12_31);
		if (vacant === null) continue;
		const cleanedAct = cleanDofActivity(r.primary_business_activity, yr, vacant);
		const activity = cleanedAct || (vacant ? 'No business reported' : 'Commercial');
		const construction = String(r.construction_reported || '').trim().toUpperCase() === 'YES' || String(r.construction_reported || '').trim().toUpperCase() === 'Y';
		const rawLease = String(r.expir_dt_of_most_recent_lease || '').slice(0, 10);
		const leaseExpiry = /^\d{4}-\d{2}-\d{2}$/.test(rawLease) && !rawLease.startsWith('1900') ? rawLease : null;
		const addr = cleanAddr(
			r.property_street_address_or || `${r.property_number || ''} ${r.property_street || ''}`
		);

		if (!byYear.has(yr)) {
			byYear.set(yr, { year: yr, total: 0, vacant: 0, occupied: 0, units: [] });
		}
		const bucket = byYear.get(yr)!;
		bucket.total += 1;
		if (vacant) bucket.vacant += 1;
		else bucket.occupied += 1;
		bucket.units.push({ address: addr || plutoAddr, vacant, activity, construction, leaseExpiry });
	}

	const dofHistory = [...byYear.values()].sort((a, b) => b.year - a.year);

	// Detect Dropped / Disappeared Storefront Units
	let droppedSignal: BuildingDroppedSignal | null = null;
	if (dofHistory.length >= 2) {
		const latest = dofHistory[0];
		const recentPrior = dofHistory.filter((y) => y.year < latest.year && y.year >= latest.year - 2);
		let peak: BuildingDofYear | null = null;
		for (const p of recentPrior) {
			if (!peak || p.total > peak.total) peak = p;
		}
		if (peak && peak.total > latest.total) {
			const latestAddrs = new Set(latest.units.map((u) => u.address.toLowerCase()));
			const missing = [
				...new Set(
					peak.units.map((u) => u.address).filter((a) => a && !latestAddrs.has(a.toLowerCase()))
				)
			];
			droppedSignal = {
				priorYear: peak.year,
				priorCount: peak.total,
				latestYear: latest.year,
				latestCount: latest.total,
				droppedCount: peak.total - latest.total,
				priorAddresses: missing.length ? missing : [...new Set(peak.units.map((u) => u.address))]
			};
		}
	} else {
		const expectedLatestDofYr = Math.max(2025, new Date().getFullYear() - 1);
		if (dofHistory.length === 1 && dofHistory[0].year < expectedLatestDofYr) {
			const prior = dofHistory[0];
			droppedSignal = {
				priorYear: prior.year,
				priorCount: prior.total,
				latestYear: expectedLatestDofYr,
				latestCount: 0,
				droppedCount: prior.total,
				priorAddresses: [...new Set(prior.units.map((u) => u.address))]
			};
		}
	}

	let consecutiveVacantYears = 0;
	for (const yr of dofHistory) {
		if (yr.vacant > 0) consecutiveVacantYears += 1;
		else break;
	}

	// Merge & deduplicate DOHMH + DCWP + Dining Out + historical archive tenant records while preserving per-doorway addresses
	const plutoNorm = normalizeFrontageAddress(plutoAddr);
	const normalizeTenantAddr = (raw: string | null | undefined): string | null => {
		const cleaned = cleanAddr(raw || '');
		if (!cleaned || cleaned.length < 4) return null;
		const norm = normalizeFrontageAddress(cleaned);
		return norm ? norm.display : cleaned;
	};
	const mergeTenantAddresses = (
		aList: Array<string | null | undefined>,
		bList: Array<string | null | undefined>
	): { address: string | null; addresses?: string[] } => {
		const byKey = new Map<string, { display: string; isPrimary: boolean }>();
		for (const raw of [...aList, ...bList]) {
			const clean = normalizeTenantAddr(raw);
			if (!clean) continue;
			const norm = normalizeFrontageAddress(clean);
			const k = norm ? norm.compactKey : clean.toLowerCase();
			if (!byKey.has(k)) {
				byKey.set(k, {
					display: clean,
					isPrimary: Boolean(norm && plutoNorm && norm.compactKey === plutoNorm.compactKey)
				});
			}
		}
		if (byKey.size === 0) return { address: null };
		const entries = [...byKey.values()];
		// Prefer a specific non-primary doorway (e.g. "89 MacDougal St") over the generic lot address ("188 Bleecker St")
		const preferred = entries.find((e) => !e.isPrimary) ?? entries[0];
		return {
			address: preferred.display,
			addresses: entries.map((e) => e.display)
		};
	};

	const tenantMap = new Map<string, BuildingTenantItem>();
	const addTenant = (item: BuildingTenantItem) => {
		const cleanNm = (item.name || '').trim();
		if (!cleanNm || /^(?:null|none|n\/a|unknown|undefined)$/i.test(cleanNm)) return;
		const key = cleanNm
			.normalize('NFD')
			.replace(/[\u0300-\u036f]/g, '')
			.toLowerCase()
			.replace(/&/g, ' ')
			.replace(/\band\b/g, ' ')
			.replace(/[^a-z0-9]/g, '');
		if (!key) return;
		const itemAddrInfo = mergeTenantAddresses([item.address, ...(item.addresses || [])], []);
		const normalizedItem: BuildingTenantItem = {
			...item,
			...(itemAddrInfo.address ? { address: itemAddrInfo.address } : {}),
			...(itemAddrInfo.addresses ? { addresses: itemAddrInfo.addresses } : {})
		};
		const existing = tenantMap.get(key);
		if (!existing) {
			tenantMap.set(key, normalizedItem);
			return;
		}
		const rank = { active: 3, recent: 2, former: 1 };
		// Pick the most recent valid DOHMH health grade across merged inspection rows
		let bestGrade = existing.healthGrade ?? null;
		let bestGradeDate = existing.healthGradeDate ?? null;
		if (normalizedItem.healthGrade) {
			if (!bestGrade || (normalizedItem.healthGradeDate || '') > (bestGradeDate || '')) {
				bestGrade = normalizedItem.healthGrade;
				bestGradeDate = normalizedItem.healthGradeDate ?? null;
			}
		}
		const mergedFirst =
			existing.firstDate && normalizedItem.firstDate
				? existing.firstDate < normalizedItem.firstDate
					? existing.firstDate
					: normalizedItem.firstDate
				: normalizedItem.firstDate || existing.firstDate;
		const mergedLast =
			existing.lastDate && normalizedItem.lastDate
				? existing.lastDate > normalizedItem.lastDate
					? existing.lastDate
					: normalizedItem.lastDate
				: normalizedItem.lastDate || existing.lastDate;
		const mergedInspections =
			existing.source === 'DOHMH' && normalizedItem.source === 'DOHMH'
				? existing.inspections + normalizedItem.inspections
				: Math.max(existing.inspections, normalizedItem.inspections);
		const mergedAwaitingInspection =
			!bestGrade &&
			!mergedLast &&
			Boolean(existing.awaitingInspection || normalizedItem.awaitingInspection);
		const mergedAddrInfo = mergeTenantAddresses(
			[existing.address, ...(existing.addresses || [])],
			[normalizedItem.address, ...(normalizedItem.addresses || [])]
		);
		const mergedBayNote = existing.bayNote || normalizedItem.bayNote || null;

		const sourcePriority: Record<string, number> = {
			DOHMH: 1,
			DINING_OUT: 2,
			OCM: 2,
			NYS_AG: 3,
			DCWP: 4,
			SLA_ACTIVE: 5,
			OATH: 6,
			OPEN_RESTAURANTS: 7,
			SLA_ARCHIVE: 8,
			SIDEWALK_CAFE: 8
		};
		const existingSrcRank = sourcePriority[existing.source] ?? 9;
		const normSrcRank = sourcePriority[normalizedItem.source] ?? 9;
		const base =
			rank[normalizedItem.status] > rank[existing.status] ||
			(rank[normalizedItem.status] === rank[existing.status] &&
				(normSrcRank < existingSrcRank ||
					(normSrcRank === existingSrcRank &&
						(normalizedItem.lastDate || '') > (existing.lastDate || ''))))
				? normalizedItem
				: existing;

		tenantMap.set(key, {
			...base,
			firstDate: mergedFirst,
			lastDate: mergedLast,
			inspections: mergedInspections,
			healthGrade: bestGrade,
			healthGradeDate: bestGradeDate,
			...(mergedAddrInfo.address ? { address: mergedAddrInfo.address } : {}),
			...(mergedAddrInfo.addresses ? { addresses: mergedAddrInfo.addresses } : {}),
			...(mergedBayNote ? { bayNote: mergedBayNote } : {}),
			...(mergedAwaitingInspection ? { awaitingInspection: true } : { awaitingInspection: false })
		});
	};

	for (const row of filteredDohmhRows) {
		if (!row.dba) continue;
		const name = cleanBusinessName(row.dba);
		const classified = classifyDohmhTenant({
			firstDateRaw: row.first_dt,
			lastDateRaw: row.last_dt,
			gradeDateRaw: row.last_grade_dt
		});
		const healthGrade = normalizeDohmhGrade(row.grade);
		const healthGradeDate = healthGrade ? classified.gradeDate : null;
		const cat =
			row.cuisine_description && row.cuisine_description !== 'Other'
				? row.cuisine_description
				: 'Food & Drink';
		const dohmhAddr = `${(row.building || '').trim()} ${(row.street || '').trim()}`
			.replace(/\s+/g, ' ')
			.trim();
		addTenant({
			name,
			category: cat,
			source: 'DOHMH',
			status: classified.status,
			firstDate: classified.firstDate,
			lastDate: classified.lastDate,
			inspections: classified.awaitingInspection ? 0 : parseInt(row.cnt || '0', 10) || 0,
			healthGrade,
			healthGradeDate,
			address: dohmhAddr || null,
			...(classified.awaitingInspection ? { awaitingInspection: true } : {})
		});
	}

	const todayIso = new Date().toISOString().slice(0, 10);
	for (const row of filteredDcwpRows) {
		if (!row.business_name) continue;
		const name = cleanBusinessName(row.business_name);
		const st = (row.license_status || '').toLowerCase();
		const status: BuildingTenantItem['status'] = st === 'active' ? 'active' : 'former';
		const dcwpAddr = `${(row.address_building || '').trim()} ${(row.address_street_name || '').trim()}`
			.replace(/\s+/g, ' ')
			.trim();
		const createdIso = (row.license_creation_date || '').slice(0, 10) || null;
		const rawExpiry = (row.lic_expir_dd || '').slice(0, 10) || null;
		// Never store a future license expiration date (e.g. 2028-06-30) as lastDate, which would
		// outrank actual recent DOHMH inspections and overwrite restaurant metadata.
		const safeLastDate =
			rawExpiry && rawExpiry > todayIso ? createdIso || todayIso : rawExpiry || createdIso;
		addTenant({
			name,
			category: (row.business_category || 'Licensed Business').split(' - ')[0],
			source: 'DCWP',
			status,
			firstDate: createdIso,
			lastDate: safeLastDate,
			inspections: 0,
			address: dcwpAddr || null
		});
	}

	// Pre-baked NYC/NYS registries (0ms): Dining Out NYC active cafes, NYS Retail Food Stores
	// (bodegas/delis/supermarkets/pharmacies), and NYS OCM active adult-use cannabis dispensaries.
	const prebakedByBbl = lookupPrebakedTenants(allMatchedBbls);
	const diningOutTypes = new Set<string>();
	for (const info of Object.values(prebakedByBbl)) {
		for (const t of info.tenants) {
			if (t.source === 'DINING_OUT') {
				const m = t.category.match(/\(([^)]+)\)/);
				diningOutTypes.add(m ? m[1] : 'Outdoor Café');
			}
			if (t.source === 'DINING_OUT' || t.source === 'NYS_AG' || t.source === 'OCM') {
				addTenant({
					name: t.name,
					category: t.category,
					source: t.source,
					status: t.status,
					firstDate: t.lastDate,
					lastDate: t.lastDate,
					inspections: 0
				});
			}
		}
	}
	const diningOutCafe =
		diningOutTypes.size > 0 ? [...diningOutTypes].sort().join(' & ') : null;

	// Open Restaurants Archive (2020-2023): recovers closed restaurants deleted from active DOHMH roster
	for (const row of filteredOpenRestRows) {
		let rawName = (row.doing_business_as_dba || row.restaurant_name || '').trim();
		if (!rawName) continue;
		const dbaMatch = rawName.match(/\bD\/?B\/?A\.?\s+(.+)$/i);
		if (dbaMatch && dbaMatch[1].trim().length >= 2) {
			rawName = dbaMatch[1].trim();
		}
		const name = cleanBusinessName(rawName);
		const subDt = (row.time_of_submission || '').slice(0, 10) || null;
		addTenant({
			name,
			category: 'Restaurant (Outdoor Dining Archive)',
			source: 'OPEN_RESTAURANTS',
			status: 'former',
			firstDate: subDt,
			lastDate: subDt,
			inspections: 0,
			address: (row.business_address || '').trim() || null
		});
	}

	// Daily DOHMH / Dining Out snapshot archive (0ms): preserves closed or re-concepted restaurants
	// that NYC Open Data silently deletes once a permit ends or changes DBA.
	for (const archived of lookupTenantHistory(allMatchedBbls)) {
		addTenant(archived);
	}

	// Multi-decade historical + active liquor storefront lookup:
	// - NYS SLA Inactive Licenses (6dg3-2z7i, 1981–present), sorted newest-first so 2015–2026 closures never truncate
	// - NYS SLA Active Licenses (9s3h-dpkz), capturing exact license start dates, bay notes, and active bars/restaurants
	// - NYC Historical Sidewalk Café Licenses (qcdj-rwhu, ~2000–2020)
	// Matched strictly against ALL street frontages on this parcel (including space-separated ranges like "79 81 MACDOUGAL ST").
	const buildingFrontages = [
		...new Set(
			[
				plutoAddr,
				...dofHistory.flatMap((yr) => yr.units.map((u) => u.address)),
				...filteredDohmhRows.map((r) => `${(r.building || '').trim()} ${(r.street || '').trim()}`),
				...filteredDcwpRows.map(
					(r) => `${(r.address_building || '').trim()} ${(r.address_street_name || '').trim()}`
				),
				...filteredOpenRestRows.map((r) => (r.business_address || '').trim())
			]
				.map((a) => (a || '').trim())
				.filter((a) => a.length >= 4 && !a.startsWith('BBL '))
		)
	].slice(0, 14);

	const zip5 = (pluto.zipcode || '').trim().slice(0, 5);
	// Guarantee at least one house number from each distinct street before slicing so wide ranges never crowd out cross streets
	const primaryNums: string[] = [];
	const secondaryNums: string[] = [];
	const seenStreetsForNums = new Set<string>();
	for (const addr of buildingFrontages) {
		const parsed = parseHistoricalAddress(addr);
		if (!parsed) continue;
		for (let idx = 0; idx < parsed.houseNums.length; idx++) {
			const n = parsed.houseNums[idx];
			if (idx === 0 && !seenStreetsForNums.has(parsed.streetCore)) {
				seenStreetsForNums.add(parsed.streetCore);
				primaryNums.push(n);
			} else {
				secondaryNums.push(n);
			}
		}
	}
	const houseNums = [...new Set([...primaryNums, ...secondaryNums])].slice(0, 10);

	if (buildingFrontages.length > 0 && houseNums.length > 0) {
		const slaCounty = boroCodeToSlaCounty(boroCode);
		const slaInactiveNumClauses = houseNums
			.map(
				(n) =>
					`actual_address_of_premises like '${n}%' OR actual_address_of_premises like '%-${n} %' OR actual_address_of_premises like '% ${n} %'`
			)
			.join(' OR ');
		const slaInactiveWhere = zip5
			? `premises_county='${slaCounty}' AND zip_code like '${zip5}%' AND (${slaInactiveNumClauses})`
			: `premises_county='${slaCounty}' AND (${slaInactiveNumClauses})`;
		const slaInactiveUrl =
			'https://data.ny.gov/resource/6dg3-2z7i.json?' +
			new URLSearchParams({
				$select:
					'dba,legalname,description,actual_address_of_premises,original_issue_date,expiration_date',
				$where: slaInactiveWhere,
				$order: 'expiration_date DESC',
				$limit: '100'
			}).toString();

		const slaActiveNumClauses = houseNums
			.map(
				(n) =>
					`actualaddressofpremises like '${n}%' OR actualaddressofpremises like '%-${n} %' OR actualaddressofpremises like '% ${n} %'`
			)
			.join(' OR ');
		const slaActiveWhere = zip5
			? `premisescounty='${slaCounty}' AND zipcode like '${zip5}%' AND (${slaActiveNumClauses})`
			: `premisescounty='${slaCounty}' AND (${slaActiveNumClauses})`;
		const slaActiveUrl =
			'https://data.ny.gov/resource/9s3h-dpkz.json?' +
			new URLSearchParams({
				$select:
					'dba,legalname,description,actualaddressofpremises,originalissuedate,expirationdate',
				$where: slaActiveWhere,
				$order: 'originalissuedate DESC',
				$limit: '40'
			}).toString();

		const cafeBuildingIn = houseNums.map((n) => `'${n}'`).join(',');
		const cafeWhere = zip5
			? `zip='${zip5}' AND building in (${cafeBuildingIn})`
			: `building in (${cafeBuildingIn})`;
		const sidewalkCafeUrl =
			'https://data.cityofnewyork.us/resource/qcdj-rwhu.json?' +
			new URLSearchParams({
				$select: 'business_name,business_name2,building,street,submit_date,expiration_date',
				$where: cafeWhere,
				$limit: '25'
			}).toString();

		const [slaInactiveRows, slaActiveRows, cafeRows] = await Promise.all([
			fetchJsonSafe<Record<string, string>>(slaInactiveUrl, 3400),
			fetchJsonSafe<Record<string, string>>(slaActiveUrl, 3200),
			fetchJsonSafe<Record<string, string>>(sidewalkCafeUrl, 2800)
		]);

		const activeFoodTenantsBeforeSla = [...tenantMap.values()].filter(
			(t) => t.status === 'active' && (t.source === 'DOHMH' || t.source === 'DINING_OUT')
		);

		for (const row of slaActiveRows) {
			const premAddr = (row.actualaddressofpremises || '').trim();
			if (!premAddr || !addressMatchesBuildingFrontages(premAddr, buildingFrontages)) continue;
			const hasFoodAtDoor = activeFoodTenantsBeforeSla.some((t) =>
				t.address
					? addressMatchesBuildingFrontages(premAddr, [t.address, ...(t.addresses || [])])
					: buildingFrontages.length <= 1
			);
			if (isDbaLessSlaHoldingEntity(row.dba, row.legalname, hasFoodAtDoor)) continue;
			const name = cleanArchiveBusinessName(row.dba, row.legalname);
			if (!name || name.length < 2) continue;
			const issueDate = (row.originalissuedate || '').slice(0, 10) || null;
			const desc = (row.description || '').trim();
			const bayNote = extractPremisesBayHint(premAddr);
			addTenant({
				name,
				category: desc || 'Restaurant / Bar',
				source: 'SLA_ACTIVE',
				status: 'active',
				firstDate: issueDate,
				lastDate: issueDate,
				inspections: 0,
				address: premAddr || null,
				...(bayNote ? { bayNote } : {})
			});
		}

		for (const row of slaInactiveRows) {
			const premAddr = (row.actual_address_of_premises || '').trim();
			if (!premAddr || !addressMatchesBuildingFrontages(premAddr, buildingFrontages)) continue;
			if (isDbaLessSlaHoldingEntity(row.dba, row.legalname, false)) continue;
			const name = cleanArchiveBusinessName(row.dba, row.legalname);
			if (!name || name.length < 2) continue;
			const firstDate = (row.original_issue_date || '').slice(0, 10) || null;
			const lastDate = (row.expiration_date || '').slice(0, 10) || firstDate;
			const desc = (row.description || '').trim();
			const category = desc ? `${desc} (SLA Archive)` : 'Restaurant / Bar (SLA Archive)';
			const bayNote = extractPremisesBayHint(premAddr);
			addTenant({
				name,
				category,
				source: 'SLA_ARCHIVE',
				status: 'former',
				firstDate,
				lastDate,
				inspections: 0,
				address: premAddr || null,
				...(bayNote ? { bayNote } : {})
			});
		}

		for (const row of cafeRows) {
			const cafeAddr = `${(row.building || '').trim()} ${(row.street || '').trim()}`.trim();
			if (!cafeAddr || !addressMatchesBuildingFrontages(cafeAddr, buildingFrontages)) continue;
			const name = cleanArchiveBusinessName(row.business_name2, row.business_name);
			if (!name || name.length < 2) continue;
			const firstDate = (row.submit_date || '').slice(0, 10) || null;
			const lastDate = (row.expiration_date || '').slice(0, 10) || firstDate;
			addTenant({
				name,
				category: 'Restaurant (Sidewalk Café Archive)',
				source: 'SIDEWALK_CAFE',
				status: 'former',
				firstDate,
				lastDate,
				inspections: 0,
				address: cafeAddr || null
			});
		}
	}

	// Historical OATH commercial respondents: recovers named former storefront businesses (e.g. Grand Sichuan, Pet Central)
	const STOREFRONT_KW =
		/\b(RESTAURANT|RESTAURANTS|CAFE|COFFEE|ESPRESSO|TEA|BAR|PUB|TAVERN|LOUNGE|GRILL|DELI|DELICATESSEN|PIZZA|PIZZERIA|BAKERY|BAKE|CAKE|CAKES|CUPCAKE|CUPCAKES|PATISSERIE|PASTRY|DONUT|DONUTS|GELATO|CREAMERY|CHOCOLATE|SWEETS|MARKET|SUPERMARKET|GROCERY|BODEGA|PHARMACY|DRUGS|CLEANERS|CLEANER|LAUNDRY|LAUNDROMAT|SALON|BARBER|NAIL|SPA|SHOP|STORE|CLOTHING|APPAREL|VINTAGE|BOUTIQUE|GALLERY|STUDIO|GYM|FITNESS|WINE|LIQUOR|SPIRITS|DINER|BISTRO|KITCHEN|NOODLE|SUSHI|RAMEN|TACO|BAGEL|BURGER|CHICKEN|SEAFOOD|STEAK|SICHUAN|THAI|INDIAN|MEXICAN|ITALIAN|PET|FLOWER|FLORIST|BOOKS|BOOKSTORE|OPTICAL|EYEWEAR|DENTAL|BANK|HARDWARE|TAILOR|JEWELRY|SHOES|RECORDS|MUSIC|TOYS|GIFT|SMOKE|VAPE)\b/i;
	const NON_TENANT_KW =
		/\b(OWNER|OWNERS|EQUITIES|EQUITES|REALTY|RLTY|REAL\s+ESTATE|MGMT|MANAGEMENT|PROPERTIES|PROPERTY|HOLDINGS|HOLDING|INVESTORS|INVESTMENT|INVESTMENTS|CAPITAL|VENTURES|FUND|ADVISORS|ADVISORY|LEASING|LANDLORD|SPONSOR|CONDO|CONDOMINIUM|CONDIMINIUM|BOARD OF MANAGERS|ESTATES|ASSOCIATES|PARTNERS|PARTNERSHIP|TRUST|DEVELOPMENT|DEVELOPERS|HOUSING|RESIDENCE|TOWER|LOFTS|LOFT|CONSOLIDATED EDISON|CON EDISON|CONED|VERIZON|NATIONAL GRID|SPECTRUM|TIME WARNER|EMPIRE CITY SUBWAY|HAULING|CARTING|DEMOLITION|EXCAVATION|WRECKING|SCRAP|WASTE|RECYCLING|DISPOSAL|ENVIRONMENTAL|ABATEMENT|ASBESTOS|TRANSPORT|TRUCKING|ENGINEERING|CONSTRUCTION|CONTRACTING|CONTRACTORS|PLUMBING|ELECTRIC|ELECTRICAL|MECHANICAL|SCAFFOLD|SCAFFOLDING|WATERPROOFING|ROOFING|MASONRY|IRONWORK|MILLWORK|INTERIORS|SOLUTIONS|ARCHITECTS?|ARCH\s+MW|ARCHMW|ELEVATOR|FIRE SYSTEMS|TREAS FOR|COMMITTEE|ACTION CENTER|DEPT OF|CITY OF NEW YORK|MTA|NYCHA|C O |C\/O )\b/i;

	const ownerTokens = (pluto.ownername || '')
		.toUpperCase()
		.replace(/[^A-Z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length >= 4 && !['CORP', 'INC', 'LLC', 'LTD', 'REALTY', 'OWNER', 'UNAVAILABLE'].includes(w));

	const inferOathCategory = (upper: string): string => {
		if (/\b(RESTAURANT|SICHUAN|BISTRO|DINER|KITCHEN|PIZZA|SUSHI|RAMEN|TACO|GRILL|THAI|NOODLE|SEAFOOD|STEAK)\b/.test(upper)) {
			return 'Restaurant';
		}
		if (/\b(CAFE|COFFEE|ESPRESSO|BAKERY|BAKE|CAKE|CAKES|CUPCAKE|PATISSERIE|PASTRY|DONUT|BAGEL|GELATO|CREAMERY|TEA)\b/.test(upper)) return 'Cafe / Bakery';
		if (/\b(BAR|PUB|TAVERN|LOUNGE|WINE|LIQUOR)\b/.test(upper)) return 'Bar / Spirits';
		if (/\b(SUPERMARKET|MARKET|GROCERY|DELI|BODEGA)\b/.test(upper)) return 'Grocery / Market';
		if (/\b(CLEANERS|CLEANER|LAUNDRY|LAUNDROMAT|TAILOR)\b/.test(upper)) return 'Cleaners / Services';
		if (/\b(CLOTHING|APPAREL|VINTAGE|BOUTIQUE|SHOES)\b/.test(upper)) return 'Retail / Apparel';
		if (/\b(SALON|BARBER|NAIL|SPA)\b/.test(upper)) return 'Salon / Personal Care';
		if (/\b(PET)\b/.test(upper)) return 'Pet Store';
		if (/\b(PHARMACY|OPTICAL|DENTAL)\b/.test(upper)) return 'Pharmacy / Health';
		return 'Storefront Business';
	};

	// First collapse OATH spelling variants of the same business BEFORE applying repeat-citation thresholds
	// (e.g. "BILLY MARK'S WEST" 2023 + "BILLY MARKS WEST" 2017 + "BILLYMARKS WEST INC" 2012-2016 -> 1 tenant 2012-2023)
	const effectiveOathHistRows: Record<string, string>[] =
		oathHistRows.length > 0
			? oathHistRows
			: oathRows
					.filter((r) => Boolean(r.respondent_last_name))
					.map((r) => ({
						respondent_last_name: String(r.respondent_last_name || ''),
						first_dt: String(r.violation_date || ''),
						last_dt: String(r.violation_date || ''),
						cnt: '1',
						house_no: String(r.violation_location_house || ''),
						street_name: String(r.violation_location_street_name || '')
					}));

	const oathBizMap = new Map<
		string,
		{
			name: string;
			category: string;
			firstDate: string;
			lastDate: string;
			cnt: number;
			hasStorefrontKw: boolean;
			hasCorpSuffix: boolean;
			address: string | null;
		}
	>();

	for (const row of effectiveOathHistRows) {
		const raw = String(row.respondent_last_name || '').trim();
		if (!raw || raw.length < 4) continue;
		const upper = raw.toUpperCase();
		if (NON_TENANT_KW.test(upper)) continue;
		const hasStorefrontKw = STOREFRONT_KW.test(upper);
		const hasCorpSuffix = /\b(INC|INCORPORATED|LLC|CORP|CORPORATION|LTD|CO)\b/.test(upper);
		// Skip address-based landlord LLCs like "11 EAST 36TH LLC", "229 9TH AVE", or "ELK 220 E 23"
		if (plutoHouseNum && !hasStorefrontKw) {
			if (new RegExp(`^${plutoHouseNum}\\b`).test(upper)) continue;
			const hasHouseNum = new RegExp(`\\b${plutoHouseNum}\\b`).test(upper);
			const hasStreetTok =
				plutoStreetWords.some((w) => new RegExp(`\\b${w}(?:ST|ND|RD|TH)?\\b`).test(upper)) ||
				new RegExp(`\\b${plutoHouseNum}\\s+(?:E|W|N|S|EAST|WEST|NORTH|SOUTH)\\b`).test(upper);
			if (hasHouseNum && hasStreetTok) continue;
		}
		// Skip matches to building owner name
		if (ownerTokens.length > 0 && ownerTokens.some((tok) => upper.includes(tok))) continue;

		const cleaned = cleanBusinessName(raw)
			.replace(/\b(Intl|International)\s+\d+$/i, '')
			.replace(/\b24$/i, '')
			.trim();
		if (!cleaned || cleaned.length < 4) continue;
		// Skip brandless generic category-only OATH stubs (e.g. "Deli And Grocery", "Pizza Shop")
		if (
			/^(?:(?:the\s+)?(?:deli|delicatessen|grocery|grocer|bodega|market|supermarket|pizza|pizzeria|restaurant|cafe|coffee|bakery|bagel|bar|pub|lounge|grill|kitchen|cleaners?|laundry|laundromat|salon|barber|nails?|spa|pharmacy|smoke|vape|wine|liquor|flower|florist|shop|store|food|foods)(?:\s+(?:&|and)\s+|\s+)?){1,3}$/i.test(
				cleaned
			)
		) {
			continue;
		}
		// Skip OATH clerk typos of the building's own street name when no storefront keyword matched
		// (e.g. "Gansevoot St", "Ganesvoort St" on 52 Gansevoort St)
		if (!hasStorefrontKw && /\b(?:St|Street|Ave|Avenue|Blvd|Pl|Place|Rd|Road)\s*$/i.test(cleaned)) {
			const cleanStem = cleaned
				.toUpperCase()
				.replace(/\b(?:ST|STREET|AVE|AVENUE|BLVD|PL|PLACE|RD|ROAD)\s*$/i, '')
				.replace(/[^A-Z0-9]/g, '');
			const streetMatchesTypo = plutoStreetWords.some((sw) => {
				if (sw.length < 5 || Math.abs(sw.length - cleanStem.length) > 2) return false;
				let i = 0,
					j = 0,
					edits = 0;
				while (i < sw.length && j < cleanStem.length && edits <= 2) {
					if (sw[i] === cleanStem[j]) {
						i++;
						j++;
					} else {
						edits++;
						if (sw.length > cleanStem.length) i++;
						else if (cleanStem.length > sw.length) j++;
						else {
							i++;
							j++;
						}
					}
				}
				edits += sw.length - i + (cleanStem.length - j);
				return edits <= 2;
			});
			if (streetMatchesTypo) continue;
		}
		// Skip opaque SPE/shell LLC names when no storefront keyword matched (e.g. "Wfny I", "Abc Xyz Ii")
		if (!hasStorefrontKw && (/\b(?:I|II|III|IV|V)\s*$/i.test(cleaned) || !/[aeiouy]{1}/i.test(cleaned.split(/\s+/)[0] || ''))) {
			continue;
		}

		// Collapse variants ignoring spaces/apostrophes/connectors ("&" / "and", e.g. "Gourmet Deli Pizza" == "Gourmet Deli And Pizza")
		// and also collapse first-2-word stems with 1-2 char clerk typos ("Sichnan"/"Sichuan")
		const compactStem = cleaned
			.toLowerCase()
			.replace(/&/g, ' ')
			.replace(/\band\b/g, ' ')
			.replace(/[^a-z0-9]/g, '');
		const words = cleaned
			.toLowerCase()
			.replace(/[^a-z0-9\s]/g, '')
			.split(/\s+/)
			.filter((w) => w.length >= 2 && !['the', 'lm', 'ny', 'nyc', 'inc', 'llc'].includes(w));
		let stem = compactStem.length >= 6 ? compactStem : words.slice(0, 2).join(' ') || cleaned.toLowerCase();
		if (!oathBizMap.has(stem) && stem.length >= 7) {
			for (const existingKey of oathBizMap.keys()) {
				if (existingKey.startsWith(stem) || stem.startsWith(existingKey)) {
					stem = existingKey;
					break;
				}
				if (Math.abs(existingKey.length - stem.length) > 1) continue;
				let i = 0,
					j = 0,
					edits = 0;
				while (i < existingKey.length && j < stem.length && edits <= 2) {
					if (existingKey[i] === stem[j]) {
						i++;
						j++;
					} else {
						edits++;
						if (existingKey.length > stem.length) i++;
						else if (stem.length > existingKey.length) j++;
						else {
							i++;
							j++;
						}
					}
				}
				edits += existingKey.length - i + (stem.length - j);
				if (edits <= 2) {
					stem = existingKey;
					break;
				}
			}
		}
		const firstDt = (row.first_dt || '').slice(0, 10);
		const lastDt = (row.last_dt || '').slice(0, 10);
		const cnt = parseInt(row.cnt || '1', 10) || 1;
		const cat = inferOathCategory(upper);
		const rawOathAddr = `${String(row.house_no || '').trim()} ${String(row.street_name || '').trim()}`.trim();
		const oathAddr = rawOathAddr ? cleanAddr(rawOathAddr) : null;

		const prev = oathBizMap.get(stem);
		if (!prev) {
			oathBizMap.set(stem, {
				name: cleaned,
				category: cat,
				firstDate: firstDt,
				lastDate: lastDt,
				cnt,
				hasStorefrontKw,
				hasCorpSuffix,
				address: oathAddr
			});
		} else {
			prev.cnt += cnt;
			prev.hasStorefrontKw = prev.hasStorefrontKw || hasStorefrontKw;
			prev.hasCorpSuffix = prev.hasCorpSuffix || hasCorpSuffix;
			if (!prev.address && oathAddr) prev.address = oathAddr;
			if (cat !== 'Storefront Business' && prev.category === 'Storefront Business') {
				prev.category = cat;
			}
			if (firstDt && (!prev.firstDate || firstDt < prev.firstDate)) prev.firstDate = firstDt;
			if (lastDt && (!prev.lastDate || lastDt > prev.lastDate)) prev.lastDate = lastDt;
			// Prefer the cleaner/more descriptive name (e.g. "Billymark's West" / "Grand Sichuan Restaurant")
			if (cleaned.length >= prev.name.length && !/internatinal/i.test(cleaned)) {
				prev.name = cleaned;
			}
		}
	}

	// Build respondent -> doorway address lookup from recent OATH rows so historical OATH tenants keep their doorway when available
	const oathAddrByKey = new Map<string, string>();
	for (const r of oathRows) {
		const resp = cleanBusinessName(r.respondent_last_name || '');
		const addr = `${(r.violation_location_house || '').trim()} ${(r.violation_location_street_name || '').trim()}`.trim();
		if (!resp || !addr) continue;
		const rk = resp.toLowerCase().replace(/[^a-z0-9]/g, '');
		if (rk && !oathAddrByKey.has(rk)) oathAddrByKey.set(rk, addr);
	}

	for (const biz of oathBizMap.values()) {
		// Keep high-precision commercial tenants: explicit storefront keyword OR repeat corporate entity (>=2 combined citations)
		if (!biz.hasStorefrontKw && !(biz.cnt >= 2 && biz.hasCorpSuffix)) continue;
		const lastYr = parseInt((biz.lastDate || '').slice(0, 4), 10) || 0;
		const bk = biz.name.toLowerCase().replace(/[^a-z0-9]/g, '');
		addTenant({
			name: biz.name,
			category: biz.category,
			source: 'OATH',
			status: lastYr >= 2025 ? 'recent' : 'former',
			firstDate: biz.firstDate || null,
			lastDate: biz.lastDate || null,
			inspections: 0,
			address: biz.address || oathAddrByKey.get(bk) || null
		});
	}

	const rank = { active: 3, recent: 2, former: 1 };
	const tenants = [...tenantMap.values()]
		.map((t) => {
			if (t.status !== 'former') return t;
			const relocatedTo = findActiveRelocationForTenant({
				name: t.name,
				excludeBbls: allMatchedBbls,
				lat: Number.isFinite(plutoLat) ? plutoLat : null,
				lng: Number.isFinite(plutoLng) ? plutoLng : null
			});
			return relocatedTo ? { ...t, relocatedTo } : t;
		})
		.sort(
			(a, b) => rank[b.status] - rank[a.status] || (b.lastDate || '').localeCompare(a.lastDate || '')
		);

	const oathCases: BuildingOathItem[] = oathRows.slice(0, 16).map((r) => ({
		date: (r.violation_date || '').slice(0, 10),
		agency: titleCase(r.issuing_agency || 'NYC Agency'),
		respondent: r.respondent_last_name || '',
		address: cleanAddr(`${r.violation_location_house || ''} ${r.violation_location_street_name || ''}`),
		description: r.charge_1_code_description || r.violation_details || 'Enforcement notice',
		status: titleCase(r.hearing_status || ''),
		amount: Number.isFinite(parseFloat(r.total_violation_amount || ''))
			? Math.round(parseFloat(r.total_violation_amount))
			: null
	}));

	const complaints311: Building311Item[] = c311Rows.slice(0, 16).map((r) => ({
		date: (r.created_date || '').slice(0, 10),
		address: cleanAddr(r.incident_address || ''),
		type: r.complaint_type || '311 Report',
		descriptor: r.descriptor || '',
		status: r.status || ''
	}));

	// Index DOB NOW Job Application Filings by job_filing_number to attach Architect/Engineer to issued permits
	// and surface pre-permit active ground-floor filings (3–6 months before permit issuance).
	const formatFilingArchitect = (f: Record<string, string>): string | null => {
		const first = (f.applicant_first_name || '').trim();
		const last = (f.applicant_last_name || '').trim();
		const prof = (f.applicant_professional_title || '').trim().toUpperCase();
		const firm = (f.applicant_business_name || '').trim();
		const person = [first, last].filter(Boolean).join(' ');
		const personClean = person ? `${titleCase(person)}${prof && /^(?:RA|PE)$/.test(prof) ? `, ${prof}` : ''}` : '';
		const firmClean = firm && !/^(?:n\/a|none|unknown|-+|self)$/i.test(firm) ? titleCase(firm) : '';
		if (personClean && firmClean && !firmClean.toLowerCase().includes(last.toLowerCase())) {
			return `${personClean} · ${firmClean}`;
		}
		return firmClean || personClean || null;
	};

	const filingByJobNum = new Map<string, Record<string, string>>();
	for (const f of dobNowFilingRows) {
		const jn = (f.job_filing_number || '').trim().toUpperCase();
		if (jn && !filingByJobNum.has(jn)) filingByJobNum.set(jn, f);
	}

	const issuedJobNums = new Set<string>();
	const permitsNow: BuildingPermitItem[] = dobNowRows.map((r) => {
		const rawCost = parseFloat(r.estimated_job_costs || '');
		const estimatedCost = Number.isFinite(rawCost) && rawCost >= 100 ? Math.round(rawCost) : null;
		const permitAddr =
			r.house_no && r.street_name ? cleanAddr(`${r.house_no} ${r.street_name}`) : null;
		const rawOwnerPerson = (r.owner_name || '').trim();
		const ownerName =
			rawOwnerPerson && !/^(?:n\/a|none|unknown|-+)$/i.test(rawOwnerPerson)
				? titleCase(rawOwnerPerson)
				: null;
		const rawContractor = (r.applicant_business_name || '').trim();
		const contractor =
			rawContractor && !/^(?:n\/a|none|unknown|-+)$/i.test(rawContractor)
				? titleCase(rawContractor)
				: null;
		const rawFloor = (r.work_on_floor || '').trim();
		const jnKey = (r.job_filing_number || '').trim().toUpperCase();
		if (jnKey) issuedJobNums.add(jnKey);
		const matchedFiling = jnKey ? filingByJobNum.get(jnKey) : undefined;
		return {
			date: (r.issued_date || '').slice(0, 10),
			expiredDate: r.expired_date ? r.expired_date.slice(0, 10) : null,
			jobType: r.work_permit || 'DOB NOW',
			jobFilingNumber: r.job_filing_number || null,
			workType: r.work_type || '',
			workOnFloor: rawFloor || null,
			status: titleCase(r.permit_status || 'Issued'),
			description: r.job_description || r.work_type || 'Building work permit',
			estimatedCost,
			contractor,
			architect: matchedFiling ? formatFilingArchitect(matchedFiling) : null,
			owner: r.owner_business_name || '',
			ownerName,
			permitAddress: permitAddr
		};
	});

	// Surface genuinely pending pre-permit DOB NOW filings (in plan exam / objections / plans approved, not yet permitted)
	const pendingCutoffIso = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
	const permitsPending: BuildingPermitItem[] = [];
	const seenPendingJobs = new Set<string>();
	for (const f of dobNowFilingRows) {
		const jnRaw = (f.job_filing_number || '').trim();
		const jnKey = jnRaw.toUpperCase();
		if (!jnKey || issuedJobNums.has(jnKey) || seenPendingJobs.has(jnKey)) continue;
		const rawStatus = (f.filing_status || '').trim();
		if (!/^(?:Plan Examiner Review|Chief Plan Examiner|Pending Plan Examiner|Pending QA|Pending CPE|Approved|Objections)/i.test(rawStatus)) {
			continue;
		}
		const statusDate = (f.current_status_date || '').slice(0, 10);
		if (!statusDate || statusDate < pendingCutoffIso) continue;
		seenPendingJobs.add(jnKey);

		const isYes = (v: string | undefined) => /^(?:YES|Y|1|TRUE)$/i.test((v || '').trim());
		const trades: string[] = [];
		if (isYes(f.full_demolition_work_type_)) trades.push('Full Demolition');
		if (isYes(f.place_of_assembly_work_type_)) trades.push('Place of Assembly');
		if (isYes(f.general_construction_work_type_)) trades.push('General Construction');
		if (isYes(f.sign)) trades.push('Signage');
		if (isYes(f.structural_work_type_)) trades.push('Structural');
		if (isYes(f.mechanical_systems_work_type_)) trades.push('Mechanical');
		if (isYes(f.plumbing_work_type)) trades.push('Plumbing');

		const jobTypeLabel = (f.job_type || 'Alteration').trim();
		const primaryWork = trades[0] || jobTypeLabel;
		const rawFloor = (f.work_on_floor || '').trim();
		const rawCost = parseFloat(f.initial_cost || '');
		const estimatedCost = Number.isFinite(rawCost) && rawCost >= 100 ? Math.round(rawCost) : null;
		const permitAddr =
			f.house_no && f.street_name ? cleanAddr(`${f.house_no} ${f.street_name}`) : null;
		const statusLabel = /^Approved$/i.test(rawStatus)
			? 'Plans Approved (Pre-Permit)'
			: /^Objections$/i.test(rawStatus)
				? 'DOB Plan Objections'
				: 'Under DOB Review';
		const scopeParts = [
			`Filed ${rawFloor ? `${rawFloor} ` : ''}${jobTypeLabel}`,
			trades.length > 0 ? `(${trades.join(', ')})` : null
		].filter(Boolean);
		const description = `${scopeParts.join(' ')} — ${statusLabel === 'Plans Approved (Pre-Permit)' ? 'Plans approved by NYC DOB; work permit not yet pulled.' : `${rawStatus} at NYC DOB.`}`;

		permitsPending.push({
			date: statusDate,
			expiredDate: null,
			jobType: jnRaw,
			jobFilingNumber: jnRaw,
			workType: primaryWork,
			workOnFloor: rawFloor || null,
			status: statusLabel,
			description,
			estimatedCost,
			contractor: null,
			architect: formatFilingArchitect(f),
			owner: '',
			ownerName: null,
			permitAddress: permitAddr,
			isPendingFiling: true
		});
	}

	const permitsLegacy: BuildingPermitItem[] = dobLegacyRows.map((r) => ({
		date: (r.issuance_date || '').slice(0, 10),
		expiredDate: r.expiration_date ? r.expiration_date.slice(0, 10) : null,
		jobType: r.job_type || 'Permit',
		workType: [r.work_type, r.permit_subtype].filter(Boolean).join(' · '),
		status: titleCase(r.permit_status || 'Issued'),
		description: [r.job_type, r.work_type, r.permit_subtype].filter(Boolean).join(' — '),
		owner: r.owner_s_business_name || ''
	}));

	const permits = [...permitsNow, ...permitsPending, ...permitsLegacy]
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, 18);
	const activeSidewalkShed = detectActiveSidewalkShed(dobNowRows, undefined, dobLegacyRows);

	const parseNum = (v: string | undefined): number | null => {
		const n = parseFloat(v || '');
		return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
	};

	const lat = Number.isFinite(plutoLat) ? plutoLat : null;
	const lng = Number.isFinite(plutoLng) ? plutoLng : null;

	// Guard against PLUTO clerk address typos on condo billing lots (e.g. 1007297508 says "424 West 23rd St"
	// on Block 729 while sibling lot 1007290163 & all DOF filings say "424 West 33 Street"!)
	let bestAddr = plutoAddr;
	if (isCondoBilling && plutoAddr && plutoHouseNum) {
		const sameNumSibling = siblingPlutoRows.find((r) => extractHouseNum(r.address || '') === plutoHouseNum);
		const sameNumDof = dofHistory
			.flatMap((y) => y.units)
			.find((u) => extractHouseNum(u.address || '') === plutoHouseNum);
		const candAddr = cleanAddr(sameNumSibling?.address || sameNumDof?.address || '');
		if (candAddr && extractHouseNum(candAddr) === plutoHouseNum) {
			const candUpper = candAddr.toUpperCase();
			const plutoMatchesCand = plutoStreetWords.some((w) => candUpper.includes(w));
			if (!plutoMatchesCand) {
				// Confirm other lots on this tax block use candAddr's street (not plutoAddr's typo street)
				const candWords = candUpper
					.replace(/^\d+[A-Z]?(?:-\d+[A-Z]?)?\s+/i, '')
					.replace(/[^A-Z0-9\s]/g, ' ')
					.split(/\s+/)
					.filter((w) => w.length >= 2 && !['ST', 'STREET', 'AVE', 'AVENUE', 'WEST', 'EAST', 'NORTH', 'SOUTH', 'W', 'E', 'N', 'S'].includes(w));
				const otherBlockAddrs = plutoRows
					.filter(
						(r) =>
							normBbl(r.bbl) !== rawBbl &&
							extractHouseNum(r.address || '') !== plutoHouseNum
					)
					.map((r) => (r.address || '').toUpperCase());
				const candHits = otherBlockAddrs.filter((a) => candWords.some((w) => a.includes(w))).length;
				const plutoHits = otherBlockAddrs.filter((a) => plutoStreetWords.some((w) => a.includes(w))).length;
				if (candHits > plutoHits) {
					bestAddr = candAddr;
				}
			}
		}
	}
	const finalAddress = bestAddr || dofHistory[0]?.units[0]?.address || `BBL ${rawBbl}`;

	const parcelGeometry = parcelGeo?.features?.[0]?.geometry ?? null;
	const landUseLabel = resolveLandUseLabel(pluto.landuse, pluto.bldgclass);
	const floorsNum = parseNum(pluto.numfloors);

	// Validate & aim Street View using free metadata + surveyed parcel geometry.
	// Reuse overlapped earlySv lookups when address matches; re-query only if condo typo-correction
	// changed finalAddress or Socrata PLUTO timed out and ArcGIS provided the fallback fields.
	let addressMeta: StreetViewMetadataRaw | null = null;
	let parcelMeta: StreetViewMetadataRaw | null = earlySv?.parcelMeta ?? null;
	let edgeMetas: Array<StreetViewMetadataRaw | null> = [];

	if (apiKey) {
		const skipAddr = shouldSkipAddressGeocode({
			address: finalAddress,
			bldgClass: pluto.bldgclass,
			landUse: pluto.landuse,
			landUseLabel
		});

		const needFreshAddr =
			!skipAddr &&
			Boolean(finalAddress) &&
			(!earlySv || earlySv.addr !== finalAddress);
		const needFreshParcel = !parcelMeta && lat !== null && lng !== null;

		if (needFreshAddr || needFreshParcel) {
			const [freshAddr, freshParcel] = await Promise.all([
				needFreshAddr
					? fetchSvMeta(formatStreetViewAddress(finalAddress, boroDisplay, pluto.zipcode))
					: Promise.resolve(earlySv?.addressMeta ?? null),
				needFreshParcel
					? fetchSvMeta(`${lat},${lng}`)
					: Promise.resolve(parcelMeta)
			]);
			addressMeta = freshAddr;
			parcelMeta = freshParcel;
		} else {
			addressMeta = skipAddr ? null : (earlySv?.addressMeta ?? null);
		}

		// Initial selection against parcel geometry; if no official Google street-side pano landed cleanly
		// (e.g., huge superblock whose centroid is >50m from the street, an interior park/plaza Trekker
		// pano with dist=0 / heading=null, or a 3rd-party photosphere), probe outside up to 3 parcel edges.
		const preliminary = selectBestStreetViewCandidate({
			addressMeta,
			parcelMeta,
			parcelGeometry,
			lat,
			lng,
			bldgClass: pluto.bldgclass,
			landUse: pluto.landuse,
			landUseLabel,
			floors: floorsNum
		});

		const chosenMeta =
			preliminary.source === 'address' ? addressMeta : preliminary.source === 'parcel' ? parcelMeta : null;
		const landedInsideParcel =
			preliminary.cameraLat !== null &&
			preliminary.cameraLng !== null &&
			distanceToParcelMeters(preliminary.cameraLat, preliminary.cameraLng, parcelGeometry, lat, lng) === 0;
		const hasOfficialGoogle = isGoogleCapturedPano(chosenMeta?.copyright, chosenMeta?.pano_id);
		const isStalePano = Boolean(preliminary.date && preliminary.date < '2019-01');
		const needsEdgeProbe =
			Boolean(parcelGeometry) &&
			(!preliminary.available ||
				preliminary.heading === null ||
				landedInsideParcel ||
				!hasOfficialGoogle ||
				isStalePano);
		if (needsEdgeProbe) {
			// When the address geocode landed on the front street but got hijacked by a third-party
			// indoor/sidewalk photosphere (e.g. Threshold 360 on W 34th St), probe the FRONT street's
			// roadway centerline + ±16m curb offsets first using `source=google` so through-block
			// buildings stay on official Street View car panos rather than UGC photospheres or rear alleys.
			const probes = !hasOfficialGoogle
				? computeRoadwayEscapeProbePoints(
						parcelGeometry,
						lat,
						lng,
						preliminary.cameraLat,
						preliminary.cameraLng,
						6
					)
				: computeParcelEdgeProbePoints(parcelGeometry, lat, lng, 4);
			if (probes.length > 0) {
				edgeMetas = await Promise.all(
					probes.map((p) =>
						fetchSvMeta(`${p.lat.toFixed(6)},${p.lng.toFixed(6)}`, {
							preferGoogleSource: true,
							radius: 30
						})
					)
				);
			}
			const foundGoogleInWave1 = [addressMeta, parcelMeta, ...edgeMetas].some(
				(m) => m?.status === 'OK' && isGoogleCapturedPano(m.copyright, m.pano_id)
			);
			if (!foundGoogleInWave1) {
				const fallbackProbes = !hasOfficialGoogle
					? computeParcelEdgeProbePoints(parcelGeometry, lat, lng, 4)
					: computeRoadwayEscapeProbePoints(
							parcelGeometry,
							lat,
							lng,
							preliminary.cameraLat,
							preliminary.cameraLng,
							6
						);
				if (fallbackProbes.length > 0) {
					const escapeMetas = await Promise.all(
						fallbackProbes.map((p) =>
							fetchSvMeta(`${p.lat.toFixed(6)},${p.lng.toFixed(6)}`, {
								preferGoogleSource: true,
								radius: 35
							})
						)
					);
					edgeMetas = [...edgeMetas, ...escapeMetas];
				}
			}
		}
	}

	const resolvedSv = selectBestStreetViewCandidate({
		addressMeta,
		parcelMeta,
		edgeMetas,
		parcelGeometry,
		lat,
		lng,
		bldgClass: pluto.bldgclass,
		landUse: pluto.landuse,
		landUseLabel,
		floors: floorsNum
	});
	const streetViewAvailable = resolvedSv.available;
	const streetViewDate = resolvedSv.date;

	const isCondo =
		isCondoBilling || lotNum >= 1001 || Boolean(condoParentBbl) || /^R/i.test(pluto.bldgclass || '');
	const rawOwner = (pluto.ownername || '').trim();
	const ownerIsUnavailable = !rawOwner || /^UNAVAILABLE\s+OWNER$/i.test(rawOwner);
	const cleanOwner = ownerIsUnavailable
		? isCondo
			? 'Condo association (individually owned units)'
			: 'Not listed in city records'
		: titleCase(rawOwner);

	const parseFar = (v: string | undefined): number | null => {
		const n = parseFloat(v || '');
		return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
	};
	const builtFar = parseFar(pluto.builtfar);
	const commFar = parseFar(pluto.commfar) ?? 0;
	const residFar = parseFar(pluto.residfar) ?? 0;
	const maxAllowedFar = Math.max(commFar, residFar) > 0 ? Math.max(commFar, residFar) : null;
	const unusedFarRatio =
		builtFar !== null && maxAllowedFar !== null && maxAllowedFar > builtFar
			? Math.round(((maxAllowedFar - builtFar) / maxAllowedFar) * 100) / 100
			: null;

	const historicDistrict = (pluto.histdist || '').trim() || null;
	const landmarkName = (pluto.landmark || '').trim() || null;

	const diningHonors = lookupDiningHonors(allMatchedBbls);
	const cannabisEnforcement =
		[...allMatchedBbls].map((b) => lookupCannabisRaid(b)).find((c) => Boolean(c)) ?? null;

	const dossier: BuildingDossier = {
		bbl: rawBbl,
		borough: boroDisplay,
		block: String(blockNum),
		lot: String(lotNum),
		address: finalAddress,
		ownerName: cleanOwner,
		isCondo,
		zipcode: pluto.zipcode || '',
		zoning: pluto.zonedist1 || '',
		bldgClass: pluto.bldgclass || '',
		landUseLabel,
		historicDistrict,
		landmarkName,
		builtFar,
		maxAllowedFar,
		unusedFarRatio,
		yearBuilt: parseNum(pluto.yearbuilt),
		floors: floorsNum,
		lotFrontFt: parseNum(pluto.lotfront),
		lotDepthFt: parseNum(pluto.lotdepth),
		bldgAreaSqft: parseNum(pluto.bldgarea),
		retailAreaSqft: parseNum(pluto.retailarea),
		resAreaSqft: parseNum(pluto.resarea),
		unitsRes: parseInt(pluto.unitsres || '0', 10) || 0,
		unitsTotal: parseInt(pluto.unitstotal || '0', 10) || 0,
		assessedTotal: parseNum(pluto.assesstot),
		assessedLand: parseNum(pluto.assessland),
		councilDistrict: pluto.council || '',
		lat,
		lng,
		parcelGeometry,
		streetViewAvailable,
		streetViewDate,
		streetViewPanoId: resolvedSv.panoId,
		streetViewHeading: resolvedSv.heading,
		streetViewPitch: resolvedSv.pitch,
		streetViewCameraLat: resolvedSv.cameraLat,
		streetViewCameraLng: resolvedSv.cameraLng,
		streetViewSource: resolvedSv.source,
		tenants,
		dofHistory,
		droppedSignal,
		consecutiveVacantYears,
		oathCases,
		complaints311,
		permits,
		activeSidewalkShed,
		diningOutCafe,
		...(diningHonors.length > 0 ? { diningHonors } : {}),
		...(cannabisEnforcement ? { cannabisEnforcement } : {})
	};

	if (dofFailed) dossier.dofUnavailable = true;
	return dossier;
}
