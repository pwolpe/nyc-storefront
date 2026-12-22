export type MapLens = 'storefronts' | 'dining' | 'safety';

export function parseMapLens(raw: string | null | undefined): MapLens {
	const v = String(raw || '').trim().toLowerCase();
	if (v === 'dining' || v === 'restaurants') return 'dining';
	if (v === 'safety') return 'safety';
	return 'storefronts';
}

/**
 * Carries a non-default lens cleanly across City -> Cluster -> Block navigation,
 * while keeping default `storefronts` URLs completely clean without query noise.
 */
export function withLens(href: string, lens: MapLens): string {
	if (!lens || lens === 'storefronts') return href;
	const [pathPart, hashPart] = href.split('#');
	const sep = pathPart.includes('?') ? '&' : '?';
	if (/[?&]lens=/.test(pathPart)) {
		const replaced = pathPart.replace(/([?&]lens=)[^&]*/, `$1${lens}`);
		return hashPart ? `${replaced}#${hashPart}` : replaced;
	}
	const out = `${pathPart}${sep}lens=${lens}`;
	return hashPart ? `${out}#${hashPart}` : out;
}
