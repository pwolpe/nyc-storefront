/**
 * Pure allowlist + URL helper for our disk-cached `/api/listing-photo` image proxy.
 * Ensures only trusted commercial real-estate listing image hosts can be fetched & cached.
 */

const ALLOWED_LISTING_PHOTO_HOST_RE =
	/(?:^|\.)(?:loopnet\.co(?:m|\.uk)|showcase\.com|cityfeet\.com|crexi\.com|commercialsearch\.com|commercialcafe\.com|commercialedge\.com|ripcony\.com|meridiancapital\.com|meridianretail\.com|winick\.com|kassinsabbagh\.com|ksrny\.com|cbre\.com|cushmanwakefield\.com|jll\.com|nmrk\.com|newmark\.com|colliers\.com|savills\.us|absre\.com|lee-associates\.com|kaufmanorganization\.com|tri-?statecr\.com|verada(?:retail)?\.com|commercialacq\.com|wonica\.com|iprg\.com|thorequities\.com|esrtreit\.com|tfc\.com|twotreesny\.com|brodsky\.com|okadaco\.com|corbettdullea\.com|highcapgroup\.com|crownretail\.com|friedlandproperties\.com|ajclarke\.com|42floors\.com|squarefoot\.com|spacelist\.co|rescommercial\.com|cloudinary\.com|imgix\.net|cloudfront\.net|amazonaws\.com|wp\.com|squarespace-cdn\.com|wixstatic\.com)$/i;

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
