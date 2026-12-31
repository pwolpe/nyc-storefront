export function pct(v: number | null | undefined, digits = 1): string {
	if (v === null || v === undefined || !Number.isFinite(v)) return '—';
	return `${(v * 100).toFixed(digits)}%`;
}

export function ptsDiff(a: number, b: number, digits = 1): string {
	const d = (a - b) * 100;
	const sign = d > 0 ? '+' : '';
	return `${sign}${d.toFixed(digits)} pts`;
}

export function numFmt(v: number | null | undefined): string {
	if (v === null || v === undefined || !Number.isFinite(v)) return '—';
	return Math.round(v).toLocaleString('en-US');
}

export function streetViewUrl(
	lat: number,
	lng: number,
	opts?: {
		heading?: number | null;
		pitch?: number | null;
		panoId?: string | null;
		cameraLat?: number | null;
		cameraLng?: number | null;
	}
): string {
	const vLat =
		opts?.cameraLat != null && Number.isFinite(opts.cameraLat) ? opts.cameraLat : lat;
	const vLng =
		opts?.cameraLng != null && Number.isFinite(opts.cameraLng) ? opts.cameraLng : lng;
	const params = new URLSearchParams({
		api: '1',
		map_action: 'pano',
		viewpoint: `${vLat},${vLng}`
	});
	if (opts?.panoId) params.set('pano', opts.panoId);
	if (opts?.heading != null && Number.isFinite(opts.heading)) {
		params.set('heading', String(Math.round(opts.heading * 10) / 10));
	}
	if (opts?.pitch != null && Number.isFinite(opts.pitch)) {
		params.set('pitch', String(Math.round(opts.pitch)));
	}
	return `https://www.google.com/maps/@?${params.toString()}`;
}

export function rateTone(rate: number): 'hot' | 'steady' | 'thriving' {
	if (rate >= 0.16) return 'hot';
	if (rate <= 0.085) return 'thriving';
	return 'steady';
}

export function deltaPts(delta: number | null | undefined, digits = 1): string {
	if (delta === null || delta === undefined || !Number.isFinite(delta)) return '—';
	const pts = delta * 100;
	if (Math.abs(pts) < 0.05) return '0.0 pts';
	const arrow = pts > 0 ? '↑' : '↓';
	return `${arrow} ${Math.abs(pts).toFixed(digits)} pts`;
}

export function deltaTone(delta: number | null | undefined, threshold = 0.004): 'worse' | 'better' | 'flat' {
	if (delta === null || delta === undefined || !Number.isFinite(delta)) return 'flat';
	if (delta >= threshold) return 'worse';
	if (delta <= -threshold) return 'better';
	return 'flat';
}

export function signedNum(v: number | null | undefined): string {
	if (v === null || v === undefined || !Number.isFinite(v)) return '—';
	const r = Math.round(v);
	return `${r > 0 ? '+' : ''}${r.toLocaleString('en-US')}`;
}

export interface MailingAddressParts {
	houseNumber?: string | null;
	street?: string | null;
	street2?: string | null;
	city?: string | null;
	state?: string | null;
	zip?: string | null;
}

function cleanAddressToken(v: string | null | undefined): string {
	return (v || '').trim().replace(/\s+/g, ' ');
}

function titleCaseAddressPart(raw: string): string {
	return cleanAddressToken(raw)
		.toLowerCase()
		.replace(/\b([a-z])/g, (c) => c.toUpperCase())
		.replace(/\bC\/o\b/g, 'C/O')
		.replace(/\bP\.o\./g, 'P.O.')
		.replace(/\bPo\s+Box\b/g, 'PO Box')
		.replace(/\bPmb\b/g, 'PMB')
		.replace(/\bLlc\b/g, 'LLC')
		.replace(/\bLlp\b/g, 'LLP')
		.replace(/\bLp\b/g, 'LP')
		.replace(/\bInc\b(?!\.)/g, 'Inc.')
		.replace(/\bCorp\b(?!\.)/g, 'Corp.')
		.replace(/\bLtd\b(?!\.)/g, 'Ltd.')
		.replace(/\bMgmt\b/g, 'Mgmt.')
		.replace(/\bNyc\b/g, 'NYC')
		.replace(/\bUsa\b/g, 'USA')
		.replace(/\b(Ne|Nw|Se|Sw)\b/g, (dir) => dir.toUpperCase())
		.replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, suf) => `${n}${suf.toLowerCase()}`);
}

/**
 * Formats a US/international registered office or mailing address from structured fields
 * (HPD registrations, NYS Dept. of State process addresses, etc.).
 * Preserves any 2-letter state abbreviation in uppercase and never fabricates "NY" when omitted.
 */
export function formatMailingAddress(parts: MailingAddressParts): string | null {
	const line1Raw = [cleanAddressToken(parts.houseNumber), cleanAddressToken(parts.street)]
		.filter(Boolean)
		.join(' ');
	const line2Raw = cleanAddressToken(parts.street2);
	const cityRaw = cleanAddressToken(parts.city);
	const stateRaw = cleanAddressToken(parts.state);
	const zipRaw = cleanAddressToken(parts.zip);

	const line1 = line1Raw ? titleCaseAddressPart(line1Raw) : '';
	const line2 =
		line2Raw &&
		line2Raw.toLowerCase() !== line1Raw.toLowerCase() &&
		line2Raw.toLowerCase() !== cityRaw.toLowerCase()
			? titleCaseAddressPart(line2Raw)
			: '';
	const city = cityRaw ? titleCaseAddressPart(cityRaw) : '';
	const state = stateRaw
		? /^[A-Za-z]{2}$/.test(stateRaw)
			? stateRaw.toUpperCase()
			: titleCaseAddressPart(stateRaw)
		: '';
	const zip = zipRaw
		? /^\d{5}(?:[-\s]?\d{4})?$/.test(zipRaw)
			? zipRaw.slice(0, 5)
			: zipRaw.toUpperCase()
		: '';

	const stateZip = [state, zip].filter(Boolean).join(' ');
	const locality =
		city && state
			? `${city}, ${stateZip}`
			: [city, stateZip].filter(Boolean).join(' ');

	const segments = [line1, line2, locality].filter(Boolean);
	return segments.length > 0 ? segments.join(', ') : null;
}

