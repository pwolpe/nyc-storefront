import process from 'node:process';

/**
 * OpenTelemetry Node.js preload for Railway Tracing.
 *
 * Loaded via `node --import ./otel.mjs server.mjs`.
 * - No-ops cleanly in local dev/CI/QA when no OTLP endpoint is configured.
 * - On Railway (once Tracing is enabled on the service), Railway injects
 *   `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`,
 *   `OTEL_EXPORTER_OTLP_HEADERS`, and `OTEL_SERVICE_NAME` automatically.
 * - Forces metrics/logs exporters to `none` by default because Railway's OTLP
 *   receiver accepts traces only.
 * - Disables noisy low-level fs/dns/net auto-instrumentations and cloud metadata
 *   detectors by default.
 * - Intentionally does NOT register `@opentelemetry/instrumentation/hook.mjs`
 *   (`import-in-the-middle`), which breaks Svelte 5 SSR mutable ESM live bindings
 *   (`ssr_context` in `onDestroy`) under Node 26. Instead, `server.mjs` loads
 *   `node:http` via `createRequire` (patched cleanly by `require-in-the-middle`)
 *   and outgoing `fetch()` calls are traced via `undici`'s `diagnostics_channel`.
 */
const otlpEndpoint =
	process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

if (otlpEndpoint && process.env.OTEL_SDK_DISABLED !== 'true') {
	process.env.OTEL_METRICS_EXPORTER ||= 'none';
	process.env.OTEL_LOGS_EXPORTER ||= 'none';
	process.env.OTEL_NODE_DISABLED_INSTRUMENTATIONS ||= 'fs,dns,net';
	process.env.OTEL_NODE_RESOURCE_DETECTORS ||= 'env,host,os,process';

	await import('@opentelemetry/auto-instrumentations-node/register');
}
