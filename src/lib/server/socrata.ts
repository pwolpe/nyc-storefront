import { env } from '$env/dynamic/private';

/**
 * Returns JSON headers for NYC Open Data (Socrata) requests,
 * attaching `X-App-Token` whenever `SOCRATA_APP_TOKEN` is configured.
 */
export function socrataHeaders(url: string): Record<string, string> {
	const headers: Record<string, string> = { Accept: 'application/json' };
	const token = (env.SOCRATA_APP_TOKEN || '').trim();
	if (token && url.includes('data.cityofnewyork.us')) {
		headers['X-App-Token'] = token;
	}
	return headers;
}
