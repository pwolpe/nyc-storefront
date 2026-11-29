import { explainPermitType, formatMonthYear } from './nycGlossary';
import { isRealGroundFloorPlace } from './stackingPlan';
export { isRealGroundFloorPlace };
import type {
	BuildingAcrisItem,
	BuildingDossier,
	BuildingLivePlace,
	LiveReconciliation,
	ResidentialProfile
} from './types';

export type TimelineEventKind = 'live' | 'tenant' | 'permit' | 'sale' | 'dof';

export interface UnifiedTimelineEvent {
	id: string;
	date: string; // YYYY-MM-DD (or YYYY-01-01 fallback)
	dateLabel: string;
	year: number;
	kind: TimelineEventKind;
	tone: 'positive' | 'negative' | 'warning' | 'neutral' | 'accent';
	title: string;
	detail?: string;
	badge: string;
	href?: string;
	hrefLabel?: string;
}

export interface TenantEraBar {
	id: string;
	name: string;
	category: string;
	status: 'live' | 'active' | 'recent' | 'former';
	startYear: number;
	endYear: number;
	startCol: number; // 1-based CSS grid column start
	endCol: number; // 1-based CSS grid column end (exclusive)
	rangeLabel: string;
}

export interface YearMilestoneBadge {
	kind: 'sale' | 'permit' | 'live';
	label: string;
	tone: 'positive' | 'warning' | 'accent' | 'negative';
}

function moneyCompact(n: number): string {
	if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
	if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
	return `$${n.toLocaleString()}`;
}

function parseYearFromDate(d: string | null | undefined): number | null {
	if (!d) return null;
	const m = d.match(/^(\d{4})/);
	if (!m) return null;
	const y = parseInt(m[1], 10);
	return y >= 1900 && y <= 2035 ? y : null;
}

function normalizeIsoDate(d: string | null | undefined, fallbackYear = 2020): string {
	if (!d) return `${fallbackYear}-01-01`;
	const clean = d.trim();
	if (/^\d{4}-\d{2}-\d{2}/.test(clean)) return clean.slice(0, 10);
	if (/^\d{4}-\d{2}$/.test(clean)) return `${clean}-01`;
	if (/^\d{4}$/.test(clean)) return `${clean}-06-15`;
	return `${fallbackYear}-01-01`;
}

function formatEventDate(iso: string, isYearOnly = false): string {
	if (isYearOnly) return iso.slice(0, 4);
	return formatMonthYear(iso) || iso.slice(0, 4);
}

/**
 * Build Named Tenant Era horizontal bars aligned strictly to the occupancy chart years (e.g. 2019..2026).
 */
export function buildTenantEras(
	dossier: BuildingDossier,
	livePlaces: BuildingLivePlace[],
	liveReconciliation: LiveReconciliation | null,
	chartYears: number[]
): TenantEraBar[] {
	if (chartYears.length === 0) return [];
	const minYr = chartYears[0];
	const maxYr = chartYears[chartYears.length - 1];
	const seen = new Set<string>();
	const bars: TenantEraBar[] = [];

	const addBar = (
		name: string,
		category: string,
		status: TenantEraBar['status'],
		rawStart: number,
		rawEnd: number,
		rangeLabel: string
	) => {
		const norm = name.toLowerCase().replace(/[^a-z0-9]/g, '');
		if (!norm || seen.has(norm)) return;
		const clampedStart = Math.max(minYr, Math.min(maxYr, rawStart));
		const clampedEnd = Math.max(clampedStart, Math.min(maxYr, rawEnd));
		if (rawEnd < minYr) return; // entirely before chart window
		seen.add(norm);
		const startCol = chartYears.indexOf(clampedStart) + 1;
		const endCol = chartYears.indexOf(clampedEnd) + 2;
		if (startCol < 1 || endCol <= startCol) return;
		bars.push({
			id: `${norm}:${clampedStart}-${clampedEnd}`,
			name,
			category,
			status,
			startYear: clampedStart,
			endYear: clampedEnd,
			startCol,
			endCol,
			rangeLabel
		});
	};

	// 1. Live verified reopening or operational ground-floor Google Places first
	const liveOpPlaces = livePlaces.filter(isRealGroundFloorPlace);
	if (liveReconciliation?.status === 'reopened' && liveReconciliation.businessName) {
		const recYr = parseYearFromDate(liveReconciliation.verifiedAt) || maxYr;
		addBar(
			liveReconciliation.businessName,
			'Verified live opening',
			'live',
			Math.max(minYr, recYr),
			maxYr,
			`Open ${maxYr}`
		);
	}
	for (const p of liveOpPlaces.slice(0, 3)) {
		// Check if this place also exists in dossier.tenants so we get its full start year!
		const pNorm = p.name.toLowerCase().replace(/[^a-z0-9]/g, '');
		const match = dossier.tenants.find((t) => {
			const tNorm = t.name.toLowerCase().replace(/[^a-z0-9]/g, '');
			return tNorm === pNorm || tNorm.includes(pNorm) || pNorm.includes(tNorm);
		});
		const startYr = match ? parseYearFromDate(match.firstDate || match.lastDate) || maxYr : maxYr;
		addBar(
			p.name,
			p.primaryType || 'Live business',
			'live',
			startYr,
			maxYr,
			startYr < maxYr ? `${startYr}–${maxYr} (Live)` : `Live ${maxYr}`
		);
	}

	// 2. City-registered tenants (DOHMH, DCWP, Open Restaurants, OATH)
	for (const t of dossier.tenants) {
		const y1 = parseYearFromDate(t.firstDate) || parseYearFromDate(t.lastDate);
		const y2 = parseYearFromDate(t.lastDate) || y1;
		if (!y1 || !y2) continue;
		const rangeLabel =
			y1 === y2
				? `${y1}`
				: `${y1}–${t.status === 'active' ? `${Math.max(y2, maxYr)}` : y2}`;
		addBar(
			t.name,
			t.category,
			t.status,
			Math.min(y1, y2),
			t.status === 'active' ? Math.max(y2, maxYr) : Math.max(y1, y2),
			rangeLabel
		);
		if (bars.length >= 5) break;
	}

	// Sort chronologically by start year, then live/active first
	bars.sort((a, b) => a.startYear - b.startYear || b.endYear - a.endYear);
	return bars.slice(0, 5);
}

/**
 * Build per-year compact event markers (Sale, Permit, Reopened/Demo) for the 2019–2026 visual chart.
 */
export function buildYearEventsMap(
	dossier: BuildingDossier,
	acrisItems: BuildingAcrisItem[],
	liveReconciliation: LiveReconciliation | null,
	chartYears: number[]
): Record<number, YearMilestoneBadge[]> {
	const out: Record<number, YearMilestoneBadge[]> = {};
	const yearSet = new Set(chartYears);
	const push = (yr: number, badge: YearMilestoneBadge) => {
		if (!yearSet.has(yr)) return;
		const list = out[yr] || [];
		if (list.some((b) => b.kind === badge.kind)) return; // at most 1 marker per kind per year
		list.push(badge);
		out[yr] = list;
	};

	if (liveReconciliation) {
		const yr = parseYearFromDate(liveReconciliation.verifiedAt) || chartYears[chartYears.length - 1];
		if (yr) {
			if (liveReconciliation.status === 'reopened') {
				push(yr, { kind: 'live', label: 'Reopened', tone: 'positive' });
			} else if (liveReconciliation.status === 'demolished') {
				push(yr, { kind: 'live', label: 'Demolished', tone: 'warning' });
			} else if (liveReconciliation.status === 'redevelopment') {
				push(yr, { kind: 'live', label: 'Redev.', tone: 'warning' });
			} else if (liveReconciliation.status === 'closed') {
				push(yr, { kind: 'live', label: 'Closed', tone: 'negative' });
			}
		}
	}

	for (const doc of acrisItems) {
		const yr = parseYearFromDate(doc.date);
		if (!yr) continue;
		if (doc.kind === 'sale' && doc.amount && doc.amount >= 50000) {
			push(yr, { kind: 'sale', label: `Sold ${moneyCompact(doc.amount)}`, tone: 'accent' });
		}
	}

	for (const pm of dossier.permits) {
		const yr = parseYearFromDate(pm.date);
		if (!yr) continue;
		const jt = (pm.jobType || '').toUpperCase();
		if (jt === 'DM' || jt === 'NB' || jt === 'A1' || jt === 'ALT-CO' || jt === 'A2' || jt === 'ALT') {
			push(yr, {
				kind: 'permit',
				label: jt === 'DM' ? 'Demo permit' : jt === 'NB' ? 'New bldg' : 'Renovation',
				tone: jt === 'DM' ? 'warning' : 'accent'
			});
		}
	}

	return out;
}

/**
 * Build the Unified Building Timeline merging Live 2026 signals, ACRIS sales/mortgages,
 * DOF unit/building sales, DOB permits, Named Tenants, and meaningful DOF occupancy transitions.
 */
export function buildUnifiedTimeline(params: {
	dossier: BuildingDossier;
	acrisItems: BuildingAcrisItem[];
	livePlaces: BuildingLivePlace[];
	liveReconciliation: LiveReconciliation | null;
	openingSignal: {
		kind: string;
		label: string;
		date?: string | null;
		source?: string;
	} | null;
	residential: ResidentialProfile | null;
}): UnifiedTimelineEvent[] {
	const { dossier, acrisItems, livePlaces, liveReconciliation, openingSignal, residential } = params;
	const events: UnifiedTimelineEvent[] = [];

	// 1. Live Post-DOF Reconciliation / Opening Signal
	if (liveReconciliation) {
		const iso = normalizeIsoDate(liveReconciliation.verifiedAt, 2026);
		const yr = parseYearFromDate(iso) || 2026;
		const statusTitle =
			liveReconciliation.status === 'reopened'
				? `${liveReconciliation.businessName || 'New business'} verified open`
				: liveReconciliation.status === 'demolished'
					? 'Site demolished / cleared for redevelopment'
					: liveReconciliation.status === 'redevelopment'
						? 'Major redevelopment / site overhaul underway'
						: 'Storefront confirmed closed';
		events.push({
			id: `live-rec-${iso}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'live',
			tone:
				liveReconciliation.status === 'reopened'
					? 'positive'
					: liveReconciliation.status === 'closed'
						? 'negative'
						: 'warning',
			title: statusTitle,
			detail:
				liveReconciliation.rating && liveReconciliation.reviewCount
					? `Google Places: ${liveReconciliation.rating.toFixed(1)}★ (${liveReconciliation.reviewCount} reviews) · Post-DOF ${liveReconciliation.dofYear}`
					: `Verified post-DOF ${liveReconciliation.dofYear} update`,
			badge: 'Live Signal'
		});
	} else if (openingSignal && openingSignal.label) {
		const iso = normalizeIsoDate(openingSignal.date, 2026);
		const yr = parseYearFromDate(iso) || 2026;
		events.push({
			id: `live-open-${iso}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'live',
			tone: openingSignal.kind === 'demolished' ? 'warning' : 'positive',
			title: openingSignal.label,
			detail: openingSignal.source ? `Post-DOF filing (${openingSignal.source})` : 'Post-DOF activity signal',
			badge: 'Live Filing'
		});
	}

	// 2. ACRIS Deeds, Mortgages, Commercial Leases, Air Rights
	for (const doc of acrisItems) {
		if (!doc.date) continue;
		const iso = normalizeIsoDate(doc.date, 2020);
		const yr = parseYearFromDate(iso) || 2020;
		events.push({
			id: `acris-${doc.documentId}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'sale',
			tone: doc.kind === 'sale' ? 'accent' : 'neutral',
			title: doc.amount ? `${doc.label} — ${moneyCompact(doc.amount)}` : doc.label,
			detail: `Recorded NYC ACRIS filing (${doc.docType})`,
			badge: doc.kind === 'sale' ? 'Deed' : doc.kind === 'lease' ? 'Lease' : 'Financing',
			href: `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentImageView?doc_id=${encodeURIComponent(doc.documentId)}`,
			hrefLabel: 'ACRIS ↗'
		});
	}

	// 3. Top Residential Unit Sales (from /api/residential — adds condo/co-op closings that don't show on billing-lot ACRIS!)
	if (residential && residential.sales.length > 0) {
		// Include up to 8 most recent arms-length unit sales (skip duplicates already in ACRIS on exact date+price)
		const acrisKeys = new Set(acrisItems.map((a) => `${a.date}|${a.amount || 0}`));
		let added = 0;
		for (const s of residential.sales) {
			if (s.price < 50000) continue;
			if (acrisKeys.has(`${s.date}|${s.price}`)) continue;
			const yr = parseYearFromDate(s.date) || 2024;
			events.push({
				id: `res-sale-${s.date}-${s.unit || s.lot}-${s.price}`,
				date: s.date,
				dateLabel: formatEventDate(s.date),
				year: yr,
				kind: 'sale',
				tone: 'accent',
				title: s.unit
					? `Unit ${s.unit} sold for ${moneyCompact(s.price)}`
					: `Property sold for ${moneyCompact(s.price)}`,
				detail: [
					s.pricePerSqft ? `$${s.pricePerSqft.toLocaleString()}/sf` : null,
					s.sqft ? `${s.sqft.toLocaleString()} sq ft` : null,
					'NYC DOF Recorded Sale'
				]
					.filter(Boolean)
					.join(' · '),
				badge: s.unit ? 'Unit Sale' : 'Sale'
			});
			added += 1;
			if (added >= 8) break;
		}
	}

	// 4. DOB Renovation / Build-out / Demo Permits
	for (const pm of dossier.permits.slice(0, 10)) {
		if (!pm.date) continue;
		const iso = normalizeIsoDate(pm.date, 2020);
		const yr = parseYearFromDate(iso) || 2020;
		const label = explainPermitType(pm.jobType, pm.workType);
		const jt = (pm.jobType || '').toUpperCase();
		events.push({
			id: `permit-${iso}-${pm.jobType}-${pm.workType}-${events.length}`,
			date: iso,
			dateLabel: formatEventDate(iso),
			year: yr,
			kind: 'permit',
			tone: jt === 'DM' ? 'warning' : 'neutral',
			title: label,
			detail:
				pm.description && pm.description.toUpperCase() !== pm.jobType.toUpperCase()
					? `${pm.description} · ${pm.status}`
					: pm.status,
			badge: 'DOB Permit'
		});
	}

	// 5. Named Tenant Licensing & Inspection Spans
	for (const t of dossier.tenants.slice(0, 10)) {
		const rawDate = t.lastDate || t.firstDate;
		if (!rawDate) continue;
		const iso = normalizeIsoDate(rawDate, 2020);
		const yr = parseYearFromDate(iso) || 2020;
		const span =
			t.firstDate && t.lastDate && t.firstDate !== t.lastDate
				? `${t.firstDate} → ${t.lastDate}`
				: rawDate;
		events.push({
			id: `tenant-${t.name}-${iso}`,
			date: iso,
			dateLabel: formatEventDate(iso, rawDate.length === 4),
			year: yr,
			kind: 'tenant',
			tone: t.status === 'active' ? 'positive' : 'neutral',
			title: `${t.name} (${t.category})`,
			detail: `${t.status === 'former' ? 'Former tenant' : 'Registered business'} · ${t.source} records ${span}${t.inspections > 0 ? ` · ${t.inspections} inspections` : ''}`,
			badge: t.status === 'former' ? 'Former Tenant' : 'Business'
		});
	}

	// 6. Meaningful DOF Occupancy Transitions (oldest -> newest so we detect state shifts cleanly)
	const dofAsc = [...dossier.dofHistory].sort((a, b) => a.year - b.year);
	let prevVac: number | null = null;
	let prevTot: number | null = null;
	for (let i = 0; i < dofAsc.length; i++) {
		const yrRec = dofAsc[i];
		const isFirst = i === 0;
		const isLast = i === dofAsc.length - 1;
		const statusChanged = prevVac !== yrRec.vacant || prevTot !== yrRec.total;
		const leaseEndedUnit = yrRec.units.find((u) => u.vacant && u.leaseExpiry);
		const constructionUnit = yrRec.units.find((u) => u.construction);

		if (isFirst || isLast || statusChanged || leaseEndedUnit || constructionUnit) {
			let title = '';
			let tone: UnifiedTimelineEvent['tone'] = 'neutral';
			if (yrRec.vacant > 0 && yrRec.occupied === 0) {
				title =
					prevVac === 0
						? `Storefront went vacant (${yrRec.vacant} of ${yrRec.total} empty)`
						: `Reported vacant (${yrRec.vacant} of ${yrRec.total} empty)`;
				tone = 'negative';
			} else if (yrRec.vacant === 0) {
				title =
					prevVac !== null && prevVac > 0
						? `Storefront leased — all ${yrRec.occupied} open`
						: `All ${yrRec.occupied} ${yrRec.occupied === 1 ? 'storefront' : 'storefronts'} open`;
				tone = 'positive';
			} else {
				title = `${yrRec.vacant} of ${yrRec.total} storefronts empty (${yrRec.occupied} open)`;
				tone = 'warning';
			}

			const detailParts: string[] = [];
			if (leaseEndedUnit?.leaseExpiry) {
				detailParts.push(`Lease ended ${formatMonthYear(leaseEndedUnit.leaseExpiry)}`);
			}
			if (constructionUnit) {
				detailParts.push('Active construction reported');
			}
			const namedAct = yrRec.units.find(
				(u) => !u.vacant && u.activity && u.activity !== 'Commercial' && u.activity !== 'No business reported'
			)?.activity;
			if (namedAct && yrRec.year <= 2022) {
				detailParts.push(`Category: ${namedAct}`);
			}

			events.push({
				id: `dof-${yrRec.year}`,
				date: `${yrRec.year}-12-31`,
				dateLabel: `DOF ${yrRec.year}`,
				year: yrRec.year,
				kind: 'dof',
				tone,
				title,
				detail: detailParts.length > 0 ? detailParts.join(' · ') : 'Annual NYC DOF storefront tax filing',
				badge: 'DOF Filing'
			});
		}
		prevVac = yrRec.vacant;
		prevTot = yrRec.total;
	}

	if (dossier.droppedSignal) {
		const ds = dossier.droppedSignal;
		events.push({
			id: `dof-dropped-${ds.latestYear}`,
			date: `${ds.latestYear}-12-31`,
			dateLabel: `DOF ${ds.latestYear}`,
			year: ds.latestYear,
			kind: 'dof',
			tone: 'warning',
			title:
				ds.latestCount === 0
					? `Dropped off DOF storefront roll (was ${ds.priorCount} in ${ds.priorYear})`
					: `Fewer storefronts filed (${ds.latestCount} vs ${ds.priorCount} in ${ds.priorYear})`,
			detail: 'Often signals residential conversion, unit combination, or an omitted filing',
			badge: 'DOF Filing'
		});
	}

	// Live operational places not already covered by liveReconciliation
	if (!liveReconciliation && livePlaces.length > 0) {
		const op = livePlaces.find(isRealGroundFloorPlace);
		if (op) {
			events.push({
				id: `live-place-${op.name}`,
				date: '2026-11-01',
				dateLabel: 'Live 2026',
				year: 2026,
				kind: 'live',
				tone: 'positive',
				title: `${op.name} operating at ground floor`,
				detail: op.rating
					? `Google Places: ${op.rating.toFixed(1)}★ (${op.reviewCount || 0} reviews)${op.openNow === true ? ' · Open now' : ''}`
					: 'Verified active on Google Places',
				badge: 'Live Places',
				href: op.mapsUrl || undefined,
				hrefLabel: op.mapsUrl ? 'Maps ↗' : undefined
			});
		}
	}

	// Sort newest first
	events.sort((a, b) => b.date.localeCompare(a.date));
	return events;
}
