import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import { cleanAcrisPartyName } from '$lib/acrisParties';
import { formatCompactMoney } from '$lib/landlordPortfolio';
import { buildingHref } from '$lib/urls';
import type { DevelopmentRadarItem, DevelopmentRadarResponse } from '$lib/types';
import type { RequestHandler } from './$types';

const devRadarCache = new PersistentCache<DevelopmentRadarResponse>(
	'dev-radar-v2',
	1000 * 60 * 60 * 6, // 6h fresh
	8,
	1000 * 60 * 60 * 24 // 24h SWR
);

const BORO_CODE: Record<string, string> = {
	manhattan: '1',
	bronx: '2',
	brooklyn: '3',
	queens: '4',
	'staten island': '5'
};

const BORO_NAME: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

function titleCase(s: string | null | undefined): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, d, suf) => `${d}${suf.toLowerCase()}`);
}

function makeBblFromBoroName(boro?: string, block?: string, lot?: string): string | null {
	const bCode = BORO_CODE[(boro || '').trim().toLowerCase()];
	const blk = parseInt((block || '').trim(), 10);
	const lt = parseInt((lot || '').trim(), 10);
	if (!bCode || !Number.isFinite(blk) || !Number.isFinite(lt) || blk <= 0 || lt <= 0) return null;
	return `${bCode}${String(blk).padStart(5, '0')}${String(lt).padStart(4, '0')}`;
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 8500): Promise<T[]> {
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

async function fetchFreshDevelopmentRadar(): Promise<DevelopmentRadarResponse> {
	// Fetch Active ZAP/ULURP zoning projects, DOB NOW New Buildings / Full Demos / Conversions, and ACRIS Air Rights in parallel
	const [zapProjects, dobNewBuilds, dobDemos, dobConversions, airRightsMasters] = await Promise.all([
		fetchJsonSafe<Record<string, unknown>>(
			'https://data.cityofnewyork.us/resource/hgx4-8ukb.json?' +
				new URLSearchParams({
					$where: "project_status='Active' AND ulurp_non='ULURP'",
					$order: 'app_filed_date DESC',
					$limit: '30'
				}).toString(),
			8500
		),
		fetchJsonSafe<Record<string, unknown>>(
			'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
				new URLSearchParams({
					$where: "job_type='New Building' AND filing_status != 'Filing Withdrawn'",
					$order: 'filing_date DESC',
					$limit: '35'
				}).toString(),
			8500
		),
		fetchJsonSafe<Record<string, unknown>>(
			'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
				new URLSearchParams({
					$where: "job_type='Full Demolition' AND filing_status != 'Filing Withdrawn'",
					$order: 'filing_date DESC',
					$limit: '25'
				}).toString(),
			8500
		),
		fetchJsonSafe<Record<string, unknown>>(
			'https://data.cityofnewyork.us/resource/w9ak-ipjd.json?' +
				new URLSearchParams({
					$where: "job_type='Alteration CO' AND filing_status != 'Filing Withdrawn' AND proposed_dwelling_units is not null",
					$order: 'filing_date DESC',
					$limit: '40'
				}).toString(),
			8500
		),
		fetchJsonSafe<Record<string, unknown>>(
			'https://data.cityofnewyork.us/resource/bnx9-e6tj.json?' +
				new URLSearchParams({
					$select: 'document_id,doc_type,document_date,recorded_datetime,document_amt',
					$where: "doc_type in ('AIRRIGHT','DEVR') AND document_id >= '2023' AND document_id < '3'",
					$order: 'recorded_datetime DESC',
					$limit: '18'
				}).toString(),
			8500
		)
	]);

	// Resolve BBLs for ZAP projects & Air Rights transfers in parallel
	const zapIds = zapProjects.map((r) => String(r.project_id || '').trim()).filter(Boolean).slice(0, 30);
	const airDocIds = airRightsMasters.map((r) => String(r.document_id || '').trim()).filter(Boolean).slice(0, 18);

	const [zapBbls, airLegals] = await Promise.all([
		zapIds.length > 0
			? fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/2iga-a6mk.json?' +
						new URLSearchParams({
							$select: 'project_id,bbl,validated_borough',
							$where: `project_id in (${zapIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',')})`,
							$limit: '120'
						}).toString(),
					7500
				)
			: Promise.resolve([]),
		airDocIds.length > 0
			? fetchJsonSafe<Record<string, unknown>>(
					'https://data.cityofnewyork.us/resource/8h5j-fqxa.json?' +
						new URLSearchParams({
							$select: 'document_id,borough,block,lot',
							$where: `document_id in (${airDocIds.map((id) => `'${id.replace(/'/g, '')}'`).join(',')})`,
							$limit: '60'
						}).toString(),
					7500
				)
			: Promise.resolve([])
	]);

	const bblByZapId = new Map<string, string>();
	for (const r of zapBbls) {
		const pid = String(r.project_id || '').trim();
		const bbl = String(r.bbl || '').split('.')[0].trim();
		if (pid && /^[1-5]\d{9}$/.test(bbl) && !bblByZapId.has(pid)) {
			bblByZapId.set(pid, bbl);
		}
	}

	const bblByAirDoc = new Map<string, string>();
	for (const l of airLegals) {
		const id = String(l.document_id || '').trim();
		const b = String(l.borough || '').trim();
		const blk = parseInt(String(l.block || '').trim(), 10);
		const lt = parseInt(String(l.lot || '').trim(), 10);
		if (id && /^[1-5]$/.test(b) && Number.isFinite(blk) && Number.isFinite(lt) && blk > 0 && lt > 0) {
			if (!bblByAirDoc.has(id)) {
				bblByAirDoc.set(id, `${b}${String(blk).padStart(5, '0')}${String(lt).padStart(4, '0')}`);
			}
		}
	}

	// Lookup MapPLUTO addresses for air-rights BBLs
	const airBblList = [...new Set(bblByAirDoc.values())];
	const airAddrByBbl = new Map<string, string>();
	if (airBblList.length > 0) {
		const plutoRows = await fetchJsonSafe<{ bbl?: string; address?: string }>(
			'https://data.cityofnewyork.us/resource/64uk-42ks.json?' +
				new URLSearchParams({
					$select: 'bbl,address',
					$where: `bbl in (${airBblList.map((b) => `'${b}'`).join(',')})`,
					$limit: '40'
				}).toString(),
			6000
		);
		for (const p of plutoRows) {
			const bbl = (p.bbl || '').split('.')[0].trim();
			if (bbl && p.address) airAddrByBbl.set(bbl, titleCase(p.address));
		}
	}

	const items: DevelopmentRadarItem[] = [];
	const counts = { ulurp: 0, new_building: 0, demolition: 0, conversion: 0, air_rights: 0 };

	for (const r of zapProjects) {
		const pid = String(r.project_id || '').trim();
		const name = titleCase(String(r.project_name || ''));
		if (!pid || !name) continue;
		const bbl = bblByZapId.get(pid) ?? null;
		const boro = String(r.borough || '').trim() || (bbl ? BORO_NAME[bbl[0]] : 'NYC');
		const brief = String(r.project_brief || '').trim();
		const date = String(r.certified_referred || r.app_filed_date || '').slice(0, 10) || 'Active';
		counts.ulurp++;
		items.push({
			id: `ulurp:${pid}`,
			kind: 'ulurp',
			kindLabel: 'ULURP Rezoning',
			date,
			title: name,
			subtitle: brief ? (brief.length > 150 ? brief.slice(0, 147).trimEnd() + '…' : brief) : `NYC DCP ${String(r.actions || 'Land Use Action')}`,
			bbl,
			address: name,
			borough: boro,
			buildingHref: bbl ? buildingHref(bbl, { address: name }) : null,
			externalUrl: `https://zap.planning.nyc.gov/projects/${encodeURIComponent(pid)}`,
			metricBadge: String(r.public_status || r.project_status || 'ULURP'),
			applicantOrOwner: String(r.primary_applicant || '').trim() || null
		});
	}

	for (const r of dobNewBuilds) {
		const job = String(r.job_filing_number || '').trim();
		const addr = titleCase(`${r.house_no || ''} ${r.street_name || ''}`.trim());
		const boro = String(r.borough || '').trim() || 'NYC';
		const bbl = makeBblFromBoroName(boro, String(r.block || ''), String(r.lot || ''));
		if (!job || !addr) continue;
		const stories = Number(r.proposed_no_of_stories) || null;
		const units = Number(r.proposed_dwelling_units) || null;
		const cost = Number(r.initial_cost) || null;
		const parts: string[] = [];
		if (stories) parts.push(`${stories} fl`);
		if (units) parts.push(`${units} units`);
		if (cost && cost >= 500_000) parts.push(formatCompactMoney(cost));
		counts.new_building++;
		items.push({
			id: `nb:${job}`,
			kind: 'new_building',
			kindLabel: 'New Building',
			date: String(r.filing_date || '').slice(0, 10),
			title: addr,
			subtitle: `${String(r.filing_status || 'Filed')} · DOB ${job}`,
			bbl,
			address: addr,
			borough: boro,
			buildingHref: bbl ? buildingHref(bbl, { address: addr }) : null,
			externalUrl: null,
			metricBadge: parts.length > 0 ? parts.join(' · ') : 'New Build',
			applicantOrOwner: cleanAcrisPartyName(String(r.owner_s_business_name || '')) || null
		});
	}

	for (const r of dobDemos) {
		const job = String(r.job_filing_number || '').trim();
		const addr = titleCase(`${r.house_no || ''} ${r.street_name || ''}`.trim());
		const boro = String(r.borough || '').trim() || 'NYC';
		const bbl = makeBblFromBoroName(boro, String(r.block || ''), String(r.lot || ''));
		if (!job || !addr) continue;
		counts.demolition++;
		items.push({
			id: `dm:${job}`,
			kind: 'demolition',
			kindLabel: 'Full Demolition',
			date: String(r.filing_date || '').slice(0, 10),
			title: addr,
			subtitle: `${String(r.filing_status || 'Filed')} · DOB ${job}`,
			bbl,
			address: addr,
			borough: boro,
			buildingHref: bbl ? buildingHref(bbl, { address: addr }) : null,
			externalUrl: null,
			metricBadge: 'Full Demo',
			applicantOrOwner: cleanAcrisPartyName(String(r.owner_s_business_name || '')) || null
		});
	}

	for (const r of dobConversions) {
		const job = String(r.job_filing_number || '').trim();
		const addr = titleCase(`${r.house_no || ''} ${r.street_name || ''}`.trim());
		const boro = String(r.borough || '').trim() || 'NYC';
		const bbl = makeBblFromBoroName(boro, String(r.block || ''), String(r.lot || ''));
		const propUnits = Number(r.proposed_dwelling_units) || 0;
		const existUnits = Number(r.existing_dwelling_units) || 0;
		if (!job || !addr || propUnits < 5 || propUnits <= existUnits) continue;
		const netNew = propUnits - existUnits;
		counts.conversion++;
		items.push({
			id: `conv:${job}`,
			kind: 'conversion',
			kindLabel: existUnits === 0 ? 'Commercial → Resi Conversion' : 'Major Residential Expansion',
			date: String(r.filing_date || '').slice(0, 10),
			title: addr,
			subtitle: `${existUnits === 0 ? '0 → ' : `${existUnits} → `}${propUnits} residential units · ${String(r.filing_status || 'Filed')}`,
			bbl,
			address: addr,
			borough: boro,
			buildingHref: bbl ? buildingHref(bbl, { address: addr }) : null,
			externalUrl: null,
			metricBadge: `+${netNew} units`,
			applicantOrOwner: cleanAcrisPartyName(String(r.owner_s_business_name || '')) || null
		});
	}

	for (const m of airRightsMasters) {
		const id = String(m.document_id || '').trim();
		const bbl = bblByAirDoc.get(id) ?? null;
		if (!id || !bbl) continue;
		const addr = airAddrByBbl.get(bbl) || `BBL ${bbl}`;
		const boro = BORO_NAME[bbl[0]] || 'NYC';
		const amt = Number(m.document_amt) || null;
		counts.air_rights++;
		items.push({
			id: `air:${id}`,
			kind: 'air_rights',
			kindLabel: 'Air Rights Transfer',
			date: String(m.recorded_datetime || m.document_date || '').slice(0, 10),
			title: addr,
			subtitle: `ACRIS ${String(m.doc_type || 'AIRRIGHT')} recorded`,
			bbl,
			address: addr,
			borough: boro,
			buildingHref: buildingHref(bbl, { address: addr }),
			externalUrl: null,
			metricBadge: amt && amt > 0 ? formatCompactMoney(amt) : 'Air Rights',
			applicantOrOwner: null
		});
	}

	items.sort((a, b) => {
		const aIso = /^\d{4}-\d{2}-\d{2}/.test(a.date) ? a.date : '0000-00-00';
		const bIso = /^\d{4}-\d{2}-\d{2}/.test(b.date) ? b.date : '0000-00-00';
		return bIso.localeCompare(aIso);
	});

	return {
		generatedAt: new Date().toISOString(),
		counts,
		items: items.slice(0, 110)
	};
}

export const GET: RequestHandler = async () => {
	const cached = devRadarCache.getWithStatus('citywide');
	if (cached) {
		if (cached.stale) {
			devRadarCache.revalidate('citywide', fetchFreshDevelopmentRadar);
		}
		return json(cached.data, {
			headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=21600' }
		});
	}
	const data = await fetchFreshDevelopmentRadar();
	devRadarCache.set('citywide', data);
	return json(data, {
		headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=21600' }
	});
};
