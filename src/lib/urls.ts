/**
 * Canonical flat, cluster-independent URL builders for NYC Storefront Vacancy.
 *
 * - Clusters:  /cluster/<slug>                             (e.g. /cluster/west-village-hudson-st-and-bleecker-st)
 * - Blocks:    /block/<borough>/<street>/<between>         (e.g. /block/manhattan/christopher-st/hudson-st-to-greenwich-st)
 * - Buildings: /building/<bbl>/<address-slug>              (e.g. /building/1006300030/679-greenwich-st)
 *
 * Neither Block nor Building URLs embed ephemeral cluster IDs (`c-*`) or synthetic
 * segment indices (`seg-*`), so shared links stay durable even when clusters re-form.
 */

export function slugifyUrlPart(raw: string | null | undefined): string {
	return String(raw || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/\u2013|\u2014/g, ' to ')
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

export function clusterSlug(cluster: { id: string; name?: string | null }): string {
	return slugifyUrlPart(cluster.name) || cluster.id;
}

export function clusterHref(cluster: { id: string; name?: string | null }): string {
	return `/cluster/${encodeURIComponent(clusterSlug(cluster))}`;
}

export function blockSlugParts(opts: {
	borough: string;
	streetName: string;
	between: string;
}): { borough: string; street: string; between: string; key: string } {
	const borough = slugifyUrlPart(opts.borough) || 'nyc';
	const street = slugifyUrlPart(opts.streetName) || 'street';
	const between = slugifyUrlPart(opts.between) || 'block';
	return { borough, street, between, key: `${borough}/${street}/${between}` };
}

export function blockHref(opts: {
	borough: string;
	streetName: string;
	between: string;
}): string {
	const p = blockSlugParts(opts);
	return `/block/${encodeURIComponent(p.borough)}/${encodeURIComponent(p.street)}/${encodeURIComponent(p.between)}`;
}

export function addressSlug(address: string | null | undefined): string {
	const clean = String(address || '')
		.split(',')[0]
		.trim();
	if (!clean || /^bbl\s+\d+/i.test(clean)) return '';
	return slugifyUrlPart(clean).slice(0, 80);
}

export interface BuildingHrefOptions {
	address?: string | null;
	tenant?: string | null;
	space?: string | null;
	from?: string | null;
	lens?: string | null;
}

export function buildingHref(bbl: string, opts: BuildingHrefOptions = {}): string {
	const cleanBbl = String(bbl || '').split('.')[0].trim();
	const slug = addressSlug(opts.address);
	const base = slug ? `/building/${cleanBbl}/${slug}` : `/building/${cleanBbl}`;
	const qs = new URLSearchParams();
	if (opts.space) qs.set('space', opts.space);
	if (opts.tenant) qs.set('tenant', opts.tenant);
	if (opts.from) qs.set('from', opts.from);
	if (opts.lens && opts.lens !== 'storefronts') qs.set('lens', opts.lens);
	const query = qs.toString();
	return query ? `${base}?${query}` : base;
}

const BORO_BY_CODE: Record<string, string> = {
	'1': 'Manhattan',
	'2': 'Bronx',
	'3': 'Brooklyn',
	'4': 'Queens',
	'5': 'Staten Island'
};

export function boroughNameFromBbl(bbl: string): string {
	return BORO_BY_CODE[String(bbl || '')[0]] || 'New York';
}
