import {
	DATA_SOURCES,
	isValidSourceId,
	sourceDatasetUrl,
	type DataSourceDef,
	type SourceId
} from './dataSources';

export interface CiteSpec {
	source?: SourceId;
	sources?: SourceId[];
	/** Specific upstream field(s), e.g. "places.rating & userRatingCount" */
	field?: string;
	/** Instance-specific detail, e.g. "Pastis · 52 Gansevoort St" */
	detail?: string;
	/** Freshness override, e.g. "2025 filing" or "Inspected 2026-01" */
	asOf?: string;
	/** Plain-English formula for derived/calculated figures */
	formula?: string;
	/** Optional direct record/provider link for this specific datum */
	href?: string | null;
	/** Label for the direct link (defaults to "View record ↗") */
	hrefLabel?: string;
	/** Optional caveat override */
	caveat?: string;
}

export type CiteInput = SourceId | CiteSpec | null | undefined | false;

export interface ResolvedCitation {
	sources: DataSourceDef[];
	primary: DataSourceDef;
	field?: string;
	detail?: string;
	asOf?: string;
	formula?: string;
	href: string | null;
	hrefLabel: string;
	caveat?: string;
}

const citeStore = new WeakMap<Element, CiteSpec>();

function normalizeInput(input: CiteInput): CiteSpec | null {
	if (!input) return null;
	if (typeof input === 'string') {
		return isValidSourceId(input) ? { source: input } : null;
	}
	return input;
}

/**
 * Svelte action to attach traceable data lineage to any element with zero visual noise at rest.
 * Surfaces on deliberate long-hover (~550ms) or double-click / double-tap.
 *
 * Usage:
 *   <span use:cite={'google_places'}>4.6★ (3,429)</span>
 *   <strong use:cite={{ source: 'dof_storefronts', field: 'Vacancy rate', asOf: '2025' }}>11.4%</strong>
 */
export function cite(node: Element, input: CiteInput) {
	let hadNativeTitle = false;
	let savedTitle = '';

	const apply = (next: CiteInput) => {
		const spec = normalizeInput(next);
		if (!spec) {
			citeStore.delete(node);
			node.removeAttribute('data-cite');
			if (hadNativeTitle && savedTitle && !node.getAttribute('title')) {
				node.setAttribute('title', savedTitle);
			}
			return;
		}
		citeStore.set(node, spec);
		node.setAttribute('data-cite', '1');
		// Prevent browser's unstyled native title tooltip from colliding with the lineage card
		const nativeTitle = node.getAttribute('title');
		if (nativeTitle) {
			hadNativeTitle = true;
			savedTitle = nativeTitle;
			if (!node.getAttribute('aria-label')) {
				node.setAttribute('aria-label', nativeTitle);
			}
			node.removeAttribute('title');
		}
	};

	apply(input);

	return {
		update(next: CiteInput) {
			apply(next);
		},
		destroy() {
			citeStore.delete(node);
		}
	};
}

function parseSourceIdsAttr(raw: string | null | undefined): SourceId[] {
	if (!raw || raw === '1' || raw === 'true') return [];
	return raw
		.split(/[,\s]+/)
		.map((s) => s.trim())
		.filter((s): s is SourceId => isValidSourceId(s));
}

/**
 * Resolve full provenance metadata for a DOM element marked with `use:cite` or `data-cite`.
 * Falls back to the nearest ancestor `[data-cite-scope]` when `data-cite` has no explicit SourceId.
 */
export function resolveCitationForElement(el: Element | null): ResolvedCitation | null {
	if (!el) return null;
	const actionSpec = citeStore.get(el);
	const rawAttr = el.getAttribute('data-cite');

	const ids: SourceId[] = [];
	const pushId = (id: SourceId | undefined) => {
		if (id && isValidSourceId(id) && !ids.includes(id)) ids.push(id);
	};

	if (actionSpec) {
		pushId(actionSpec.source);
		for (const s of actionSpec.sources || []) pushId(s);
	}
	if (ids.length === 0) {
		for (const s of parseSourceIdsAttr(rawAttr)) pushId(s);
	}
	if (ids.length === 0) {
		const scopeEl = el.closest('[data-cite-scope]');
		for (const s of parseSourceIdsAttr(scopeEl?.getAttribute('data-cite-scope'))) pushId(s);
	}

	if (ids.length === 0) return null;

	const sources = ids.map((id) => DATA_SOURCES[id]);
	const primary = sources[0];

	const scopeEl = el.closest('[data-cite-scope]');
	const field = actionSpec?.field || el.getAttribute('data-cite-field') || undefined;
	const detail =
		actionSpec?.detail ||
		el.getAttribute('data-cite-detail') ||
		scopeEl?.getAttribute('data-cite-detail') ||
		undefined;
	const asOf =
		actionSpec?.asOf ||
		el.getAttribute('data-cite-asof') ||
		scopeEl?.getAttribute('data-cite-asof') ||
		undefined;
	const formula = actionSpec?.formula || el.getAttribute('data-cite-formula') || undefined;
	const caveat = actionSpec?.caveat || primary.caveat;

	const datasetUrl = sourceDatasetUrl(primary);
	const href = actionSpec?.href || el.getAttribute('data-cite-href') || datasetUrl;
	const hrefLabel =
		actionSpec?.hrefLabel ||
		(actionSpec?.href
			? 'Open source ↗'
			: primary.datasetId
				? primary.portal === 'ny'
					? 'NYS Open Data ↗'
					: 'NYC Open Data ↗'
				: 'Source portal ↗');

	return {
		sources,
		primary,
		field,
		detail,
		asOf,
		formula,
		href,
		hrefLabel,
		caveat
	};
}
