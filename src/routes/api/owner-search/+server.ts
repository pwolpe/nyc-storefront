import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { PersistentCache } from '$lib/server/cache';
import { socrataHeaders } from '$lib/server/socrata';
import { parseOwnerSearchQuery } from '$lib/landlordPortfolio';
import type { LandlordOwnerSearchHit } from '$lib/types';
import type { RequestHandler } from './$types';

const ownerSearchCache = new PersistentCache<LandlordOwnerSearchHit[]>(
	'owner-search-v1',
	1000 * 60 * 60 * 12,
	800
);

function escSoql(s: string): string {
	return s.replace(/'/g, "''");
}

function titleCase(s: string): string {
	return (s || '')
		.trim()
		.replace(/\s+/g, ' ')
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLp\b/g, 'LP')
		.replace(/\bLlp\b/g, 'LLP')
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

function makeBbl(boroid: string | undefined, block: string | undefined, lot: string | undefined): string {
	const b = String(boroid || '').trim();
	const blk = String(block || '').replace(/\D/g, '');
	const lt = String(lot || '').replace(/\D/g, '');
	if (!/^[1-5]$/.test(b) || !blk || !lt) return '';
	return `${b}${blk.padStart(5, '0')}${lt.padStart(4, '0')}`;
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 4500): Promise<T[]> {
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

export const GET: RequestHandler = async ({ url }) => {
	const q = (url.searchParams.get('q') || '').trim();
	const parsed = parseOwnerSearchQuery(q);
	if (parsed.kind === 'skip') {
		return json({ hits: [] });
	}

	const cacheKey = `${parsed.kind}|${parsed.rawUpper}`;
	const cached = ownerSearchCache.get(cacheKey);
	if (cached) {
		return json(
			{ hits: cached },
			{ headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=21600' } }
		);
	}

	type PersonAggRow = {
		fn?: string;
		ln?: string;
		businesszip?: string;
		bldgs?: string;
		sample_reg?: string;
	};
	type CorpAggRow = {
		corp?: string;
		businesszip?: string;
		bldgs?: string;
		sample_reg?: string;
	};
	type RegRow = {
		registrationid?: string;
		boroid?: string;
		block?: string;
		lot?: string;
		housenumber?: string;
		streetname?: string;
	};

	const candidates: Array<{
		name: string;
		roleLabel: string;
		zip: string | null;
		buildingCount: number;
		sampleRegId: string;
		ownerParam: string;
		score: number;
	}> = [];

	if (parsed.kind === 'person_full' && parsed.first && parsed.last) {
		const fn = escSoql(parsed.first);
		const ln = escSoql(parsed.last);
		const initial = escSoql(parsed.first[0]);
		// Match exact first name OR first-initial (e.g. "Abraham Sanieoff" -> "A Sanieoff")
		const where = `type in ('HeadOfficer','IndividualOwner') AND upper(lastname)='${ln}' AND (starts_with(upper(firstname),'${fn}') OR upper(firstname)='${initial}')`;
		const rows = await fetchJsonSafe<PersonAggRow>(
			'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
				new URLSearchParams({
					$select:
						'upper(firstname) as fn, upper(lastname) as ln, businesszip, count(distinct registrationid) as bldgs, max(registrationid) as sample_reg',
					$where: where,
					$group: 'upper(firstname), upper(lastname), businesszip',
					$order: 'bldgs DESC',
					$limit: '6'
				}).toString(),
			4500
		);
		for (const r of rows) {
			const cnt = parseInt(r.bldgs || '0', 10);
			if (!r.sample_reg || !r.ln || cnt < 1) continue;
			const full = titleCase(`${r.fn || ''} ${r.ln}`.trim());
			const exactFirst = (r.fn || '').toUpperCase().startsWith(parsed.first);
			const baseScore = exactFirst ? 98 : 92;
			candidates.push({
				name: full,
				roleLabel: 'HPD Owner / Head Officer',
				zip: r.businesszip?.trim().slice(0, 5) || null,
				buildingCount: cnt,
				sampleRegId: r.sample_reg.trim(),
				ownerParam: '',
				score: baseScore + Math.min(10, cnt)
			});
		}
	} else if (parsed.kind === 'person_single' && parsed.last) {
		const ln = escSoql(parsed.last);
		const rows = await fetchJsonSafe<PersonAggRow>(
			'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
				new URLSearchParams({
					$select:
						'upper(firstname) as fn, upper(lastname) as ln, businesszip, count(distinct registrationid) as bldgs, max(registrationid) as sample_reg',
					$where: `type in ('HeadOfficer','IndividualOwner') AND upper(lastname)='${ln}'`,
					$group: 'upper(firstname), upper(lastname), businesszip',
					$order: 'bldgs DESC',
					$limit: '6'
				}).toString(),
			4500
		);
		for (const r of rows) {
			const cnt = parseInt(r.bldgs || '0', 10);
			if (!r.sample_reg || !r.ln || cnt < 2) continue;
			const full = titleCase(`${r.fn || ''} ${r.ln}`.trim());
			candidates.push({
				name: full,
				roleLabel: 'HPD Owner / Head Officer',
				zip: r.businesszip?.trim().slice(0, 5) || null,
				buildingCount: cnt,
				sampleRegId: r.sample_reg.trim(),
				ownerParam: '',
				score: 86 + Math.min(12, cnt)
			});
		}
	} else if (parsed.kind === 'entity') {
		const prefix = escSoql(parsed.rawUpper);
		const rows = await fetchJsonSafe<CorpAggRow>(
			'https://data.cityofnewyork.us/resource/feu5-w2e2.json?' +
				new URLSearchParams({
					$select:
						'upper(corporationname) as corp, businesszip, count(distinct registrationid) as bldgs, max(registrationid) as sample_reg',
					$where: `type='CorporateOwner' AND starts_with(upper(corporationname),'${prefix}')`,
					$group: 'upper(corporationname), businesszip',
					$order: 'bldgs DESC',
					$limit: '6'
				}).toString(),
			4500
		);
		for (const r of rows) {
			const cnt = parseInt(r.bldgs || '0', 10);
			if (!r.sample_reg || !r.corp || cnt < 1) continue;
			const cleanCorp = titleCase(r.corp);
			candidates.push({
				name: cleanCorp,
				roleLabel: 'HPD Corporate Owner',
				zip: r.businesszip?.trim().slice(0, 5) || null,
				buildingCount: cnt,
				sampleRegId: r.sample_reg.trim(),
				ownerParam: r.corp.trim(),
				score: 94 + Math.min(8, cnt)
			});
		}
	}

	if (candidates.length === 0) {
		ownerSearchCache.set(cacheKey, []);
		return json({ hits: [] });
	}

	// Resolve sample_reg IDs -> BBLs in one fast batched query
	const regIds = [...new Set(candidates.map((c) => c.sampleRegId))];
	const regIn = regIds.map((id) => `'${escSoql(id)}'`).join(',');
	const regRows = await fetchJsonSafe<RegRow>(
		'https://data.cityofnewyork.us/resource/tesw-yqqr.json?' +
			new URLSearchParams({
				$select: 'registrationid,boroid,block,lot,housenumber,streetname',
				$where: `registrationid in (${regIn})`,
				$limit: '20'
			}).toString(),
		4500
	);

	const regById = new Map<string, { bbl: string; address: string | null }>();
	for (const r of regRows) {
		const id = (r.registrationid || '').trim();
		const bbl = makeBbl(r.boroid, r.block, r.lot);
		if (!id || !bbl) continue;
		const addr = titleCase(`${r.housenumber || ''} ${r.streetname || ''}`.trim()) || null;
		regById.set(id, { bbl, address: addr });
	}

	const hits: LandlordOwnerSearchHit[] = [];
	const seenKey = new Set<string>();
	for (const c of candidates) {
		const reg = regById.get(c.sampleRegId);
		if (!reg) continue;
		const dedupeKey = `${c.name.toLowerCase()}|${c.zip || ''}`;
		if (seenKey.has(dedupeKey)) continue;
		seenKey.add(dedupeKey);
		const href = c.ownerParam
			? `/landlord/${reg.bbl}?owner=${encodeURIComponent(c.ownerParam)}`
			: `/landlord/${reg.bbl}`;
		hits.push({
			name: c.name,
			roleLabel: c.roleLabel,
			zip: c.zip,
			buildingCount: c.buildingCount,
			sampleBbl: reg.bbl,
			sampleAddress: reg.address,
			href,
			score: c.score
		});
		if (hits.length >= 4) break;
	}

	hits.sort((a, b) => b.score - a.score || b.buildingCount - a.buildingCount);
	ownerSearchCache.set(cacheKey, hits);

	return json(
		{ hits },
		{ headers: { 'Cache-Control': dev ? 'no-store' : 'public, max-age=1800, s-maxage=21600' } }
	);
};
