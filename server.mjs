import { createRequire } from 'node:module';
import process from 'node:process';
import { handler } from './build/handler.js';
import { hasCacheControlHeader, staticCacheControlForPath } from './server-headers.mjs';

// Load node:http through CJS require so OpenTelemetry's http instrumentation
// wraps http.createServer without registering import-in-the-middle's ESM hook
// (which breaks Svelte 5 SSR live bindings like `ssr_context` on Node 26).
const require = createRequire(import.meta.url);
/** @type {typeof import('node:http')} */
const http = require('node:http');

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 3000);
const shutdownTimeoutMs = Number(process.env.SHUTDOWN_TIMEOUT || 30) * 1000;

/**
 * Wraps SvelteKit's adapter-node handler to attach Cache-Control headers on
 * static files served by `sirv` (which bypasses `src/hooks.server.ts`).
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
function requestListener(req, res) {
	if (req.method === 'GET' || req.method === 'HEAD') {
		const cc = staticCacheControlForPath(req.url);
		if (cc) {
			const origWriteHead = res.writeHead.bind(res);
			/** @type {typeof res.writeHead} */
			res.writeHead = function patchedWriteHead(statusCode, ...rest) {
				if (statusCode === 200 || statusCode === 304) {
					const headersArg = typeof rest[0] === 'string' ? rest[1] : rest[0];
					if (!res.getHeader('cache-control') && !hasCacheControlHeader(headersArg)) {
						res.setHeader('Cache-Control', cc);
					}
				}
				return origWriteHead(statusCode, ...rest);
			};
		}
	}

	handler(req, res);
}

const httpServer = http.createServer(requestListener);

const keepAliveTimeout = Number(process.env.KEEP_ALIVE_TIMEOUT);
if (Number.isFinite(keepAliveTimeout) && keepAliveTimeout > 0) {
	httpServer.keepAliveTimeout = keepAliveTimeout * 1000;
}

const headersTimeout = Number(process.env.HEADERS_TIMEOUT);
if (Number.isFinite(headersTimeout) && headersTimeout > 0) {
	httpServer.headersTimeout = headersTimeout * 1000;
}

httpServer.listen(port, host, () => {
	const addr = httpServer.address();
	const display =
		typeof addr === 'object' && addr ? `http://${addr.address}:${addr.port}` : `${host}:${port}`;
	console.log(`Listening on ${display}`);
});

/** @type {NodeJS.Timeout | undefined} */
let shutdownTimer;

/** @param {'SIGINT' | 'SIGTERM'} reason */
function gracefulShutdown(reason) {
	if (shutdownTimer) return;
	httpServer.closeIdleConnections();
	httpServer.close((err) => {
		if (err) return;
		if (shutdownTimer) clearTimeout(shutdownTimer);
		// @ts-expect-error SvelteKit custom shutdown event
		process.emit('sveltekit:shutdown', reason);
	});
	shutdownTimer = setTimeout(() => {
		httpServer.closeAllConnections();
	}, shutdownTimeoutMs);
	shutdownTimer.unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
