/**
 * Pure helpers for resolving NYC Municipal Archives 1980s Tax Photos by 10-digit BBL
 * (via the open 80s.nyc archival photo index: https://github.com/bdon/80s.nyc).
 */

export const ARCHIVE_80S_BASE = 'https://80snyc.bdon.org';

export function parseBblParts(bbl: string): { boro: string; block: string; lot: string; clean: string } | null {
	const clean = (bbl || '').split('.')[0].replace(/\D/g, '').trim();
	if (!/^[1-5]\d{9}$/.test(clean)) return null;
	return {
		clean,
		boro: clean[0],
		block: clean.slice(1, 6),
		lot: clean.slice(6, 10)
	};
}

export function build80sTaxPhotoUrl(bbl: string): string | null {
	const parts = parseBblParts(bbl);
	if (!parts) return null;
	return `${ARCHIVE_80S_BASE}/photos/${parts.boro}/${parts.block}/${parts.lot}.jpg`;
}

/**
 * Orders candidate BBLs for 1980s tax-photo lookup.
 * Condo billing lots (7501+) often didn't exist in the 1980s, so non-75xx alias lots are tried right after
 * (or alongside) the primary BBL.
 */
export function buildHistoricCandidateBbls(primaryBbl: string, aliases: string[] = []): string[] {
	const primary = parseBblParts(primaryBbl);
	if (!primary) return [];

	const seen = new Set<string>();
	const nonCondo: string[] = [];
	const condoBilling: string[] = [];

	const classify = (raw: string) => {
		const p = parseBblParts(raw);
		if (!p || seen.has(p.clean)) return;
		seen.add(p.clean);
		const lotNum = parseInt(p.lot, 10);
		if (lotNum >= 7501 && lotNum <= 7599) {
			condoBilling.push(p.clean);
		} else {
			nonCondo.push(p.clean);
		}
	};

	classify(primary.clean);
	for (const a of aliases) classify(a);

	// Prefer non-75xx lots first when primary is a condo billing lot
	return [...nonCondo, ...condoBilling].slice(0, 4);
}
