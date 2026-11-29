import type { Handle, HandleServerError } from '@sveltejs/kit';
import { dev } from '$app/environment';

export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();
	const response = await resolve(event);
	const path = event.url.pathname;

	// Add browser + CDN cache headers for prebuilt static datasets so repeat visits are 0ms
	if (!dev && path.startsWith('/data/') && path.endsWith('.json')) {
		if (!response.headers.has('Cache-Control')) {
			response.headers.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
		}
	}

	if (path.startsWith('/api/')) {
		const dur = Math.round((performance.now() - start) * 10) / 10;
		response.headers.set('Server-Timing', `app;dur=${dur}`);
	}

	return response;
};

export const handleError: HandleServerError = ({ error, event, status, message }) => {
	// Suppress noisy 404 scanner/crawler probes (e.g. /.env, /wp-config.php, /ads.txt)
	// so they don't emit stderr lines that Railway classifies as runtime errors.
	if (status === 404) {
		return { message: 'Not Found' };
	}

	console.error(`[${status}] ${event.request.method} ${event.url.pathname}`, error);
	return { message };
};
