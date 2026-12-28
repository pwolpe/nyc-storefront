/**
 * Pure allowlist + URL helper for our disk-cached `/api/listing-photo` image proxy.
 * Ensures only trusted commercial real-estate listing image hosts can be fetched & cached.
 */

const ALLOWED_LISTING_PHOTO_HOST_RE =
	/(?:^|\.)(?:loopnet\.co(?:m|\.uk)|showcase\.com|cityfeet\.com|crexi\.com|commercialsearch\.com|commercialcafe\.com|commercialedge\.com|ripcony\.com|meridiancapital\.com|meridianretail\.com|winick\.com|kassinsabbagh\.com|ksrny\.com|cbre\.com|cushmanwakefield\.com|jll\.com|nmrk\.com|newmark\.com|colliers\.com|savills\.us|absre\.com|lee-associates\.com|kaufmanorganization\.com|tri-?statecr\.com|verada(?:retail)?\.com|commercialacq\.com|retailbymona\.com|katzretail\.com|schuckmanrealty\.com|wonica\.com|iprg\.com|thorequities\.com|esrtreit\.com|tfc\.com|twotreesny\.com|brodsky\.com|okadaco\.com|corbettdullea\.com|highcapgroup\.com|crownretail\.com|friedlandproperties\.com|ajclarke\.com|42floors\.com|squarefoot\.com|spacelist\.co|rescommercial\.com|cloudinary\.com|imgix\.net|cloudfront\.net|amazonaws\.com|wp\.com|squarespace-cdn\.com|wixstatic\.com|b-cdn\.net|svdcdn\.com)$/i;

export function isAllowedListingPhotoUrl(rawUrl: string | null | undefined): boolean {
	if (!rawUrl || typeof rawUrl !== 'string') return false;
	const trimmed = rawUrl.trim();
	if (trimmed.length < 12 || trimmed.length > 1000) return false;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
		const host = parsed.hostname.toLowerCase();
		if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
			return false;
		}
		return ALLOWED_LISTING_PHOTO_HOST_RE.test(host);
	} catch {
		return false;
	}
}

/**
 * Returns the cached `/api/listing-photo?url=...` proxy path for allowlisted broker image URLs,
 * or falls back to the raw URL if already relative.
 */
export function cachedListingPhotoSrc(rawUrl: string | null | undefined): string {
	if (!rawUrl) return '';
	if (rawUrl.startsWith('/api/listing-photo')) return rawUrl;
	if (!isAllowedListingPhotoUrl(rawUrl)) return rawUrl;
	return `/api/listing-photo?url=${encodeURIComponent(rawUrl)}`;
}

const NON_HERO_SCHEMATIC_RE =
	/\b(?:floor\s*plan|site\s*plan|location\s*map|aerial\s*map|area\s*map|neighborhood\s*map|retail\s*map|transit\s*map|demographics|traffic\s*count|plat\s*map|survey|schematic)\b/i;

const EXTERIOR_HERO_RE =
	/\b(?:building\s*photo|exterior|storefront|facade|street\s*view|streetfront|frontage|primary\s*photo|outside)\b/i;

/**
 * Ranks broker listing photos for hero display:
 * - Exterior/building/storefront photos float to the front.
 * - Normal unlabelled broker photos preserve original broker order (brokers put their hero shot first).
 * - Floorplans, area maps, and demographic charts are pushed to the back and never chosen as the default hero.
 */
export function orderListingPhotosForHero<T extends { url: string; alt?: string | null }>(
	photos: T[]
): { ordered: T[]; hasSuitableHero: boolean } {
	if (!Array.isArray(photos) || photos.length === 0) {
		return { ordered: [], hasSuitableHero: false };
	}
	const scored = photos.map((photo, idx) => {
		const hay = `${photo.alt || ''} ${photo.url || ''}`;
		let score = 0;
		if (NON_HERO_SCHEMATIC_RE.test(hay)) score = -10;
		else if (EXTERIOR_HERO_RE.test(photo.alt || '')) score = 5;
		return { photo, idx, score };
	});
	scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
	const hasSuitableHero = scored.some((s) => s.score >= 0);
	return { ordered: scored.map((s) => s.photo), hasSuitableHero };
}
