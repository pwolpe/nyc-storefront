import type { Handle, HandleServerError } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

const COMPRESSIBLE_CT_RE = /^(?:text\/(?:html|plain|css|javascript|xml|csv)|application\/(?:json|javascript|xml|ld\+json|manifest\+json)|image\/svg\+xml)/i;

export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();
	const activeSpan = trace.getActiveSpan();
	if (!event.isSubRequest && activeSpan && event.route.id) {
		activeSpan.setAttribute('http.route', event.route.id);
		activeSpan.updateName(`${event.request.method} ${event.route.id}`);
	}

	const response = await resolve(event);
	const path = event.url.pathname;

	// Fallback Cache-Control for static datasets when not served via server.mjs (e.g. vite preview);
	// in production, server.mjs sets Cache-Control at the HTTP layer before sirv sends static files.
	if (!dev && response.status === 200 && path.startsWith('/data/') && path.endsWith('.json')) {
		if (!response.headers.has('Cache-Control')) {
			response.headers.set('Cache-Control', 'public, max-age=900, s-maxage=3600, stale-while-revalidate=86400');
		}
	}

	if (path.startsWith('/api/')) {
		const dur = Math.round((performance.now() - start) * 10) / 10;
		response.headers.set('Server-Timing', `app;dur=${dur}`);
	}

	// Compress dynamic SSR HTML & JSON responses for external browser requests
	// (adapter-node only pre-compresses static/ files; Railway proxy passes dynamic Node responses through uncompressed).
	// Skip internal SSR subrequests, SSE streams, small payloads, and already-encoded responses.
	if (
		!dev &&
		!event.isSubRequest &&
		event.request.method !== 'HEAD' &&
		response.status >= 200 &&
		response.status !== 204 &&
		response.status !== 304 &&
		!response.headers.has('content-encoding')
	) {
		const ct = response.headers.get('content-type') || '';
		const accept = event.request.headers.get('accept-encoding') || '';
		const useBr = /\bbr\b/i.test(accept);
		const useGzip = !useBr && /\bgzip\b/i.test(accept);
		if ((useBr || useGzip) && COMPRESSIBLE_CT_RE.test(ct) && !ct.includes('text/event-stream')) {
			const rawBuf = Buffer.from(await response.arrayBuffer());
			if (rawBuf.byteLength >= 1024) {
				const compressed = useBr
					? brotliCompressSync(rawBuf, {
							params: {
								[zlibConstants.BROTLI_PARAM_QUALITY]: 4,
								[zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT
							}
						})
					: gzipSync(rawBuf, { level: 6 });
				const headers = new Headers(response.headers);
				headers.set('content-encoding', useBr ? 'br' : 'gzip');
				headers.set('content-length', String(compressed.byteLength));
				const prevVary = headers.get('vary');
				if (!prevVary) {
					headers.set('vary', 'Accept-Encoding');
				} else if (!/\baccept-encoding\b/i.test(prevVary)) {
					headers.set('vary', `${prevVary}, Accept-Encoding`);
				}
				return new Response(compressed, {
					status: response.status,
					statusText: response.statusText,
					headers
				});
			}
			// Re-wrap small buffer since we already consumed the body stream
			return new Response(rawBuf, {
				status: response.status,
				statusText: response.statusText,
				headers: response.headers
			});
		}
	}

	return response;
};

export const handleError: HandleServerError = ({ error, event, status, message }) => {
	// Suppress noisy 404 scanner/crawler probes (e.g. /.env, /wp-config.php, /ads.txt)
	// so they don't emit stderr lines that Railway classifies as runtime errors.
	if (status === 404) {
		return { message: 'Not Found' };
	}

	if (status >= 500) {
		const activeSpan = trace.getActiveSpan();
		if (activeSpan) {
			if (error instanceof Error) {
				activeSpan.recordException(error);
			}
			activeSpan.setStatus({
				code: SpanStatusCode.ERROR,
				message: error instanceof Error ? error.message : message
			});
		}
	}

	console.error(`[${status}] ${event.request.method} ${event.url.pathname}`, error);
	return { message };
};
