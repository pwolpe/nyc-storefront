/**
 * Shared cost-protection & concurrency guardrails for all `/api/ai/*` endpoints:
 * - Bot / scraper User-Agent filter (blocks crawlers from spending LLM tokens on uncached POSTs)
 * - Bounded sliding-window per-IP rate limiter (applied only on cache misses)
 * - In-flight Promise deduplication so concurrent requests for the same BBL/block/cluster
 *   share a single upstream OpenRouter call instead of multiplying spend.
 */

const BOT_UA_RE =
	/\b(?:bot|crawler|spider|slurp|mediapartners|facebookexternalhit|twitterbot|linkedinbot|whatsapp|slackbot|discordbot|telegrambot|applebot|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot|oai-searchbot|perplexitybot|amazonbot|meta-externalagent|scrapy|wget|curl|python-requests|python-urllib|httpx|aiohttp|go-http-client|java\/|okhttp|libwww-perl)\b/i;

export function isBotRequest(request: Request): boolean {
	const ua = (request.headers.get('user-agent') || '').trim();
	if (!ua) return true;
	return BOT_UA_RE.test(ua);
}

export function getClientIpSafe(
	getClientAddress?: () => string,
	request?: Request
): string {
	// Behind Railway / Cloudflare proxies, prefer proxy-appended client IP so all visitors
	// do not share one internal proxy IP bucket. Use the rightmost x-forwarded-for entry
	// (appended by Railway's edge) to resist spoofed leading X-Forwarded-For values.
	if (request) {
		const cfIp = (request.headers.get('cf-connecting-ip') || '').trim();
		if (cfIp) return cfIp;
		const xff = (request.headers.get('x-forwarded-for') || '').trim();
		if (xff) {
			const parts = xff
				.split(',')
				.map((p) => p.trim())
				.filter(Boolean);
			if (parts.length > 0) return parts[parts.length - 1];
		}
		const realIp = (request.headers.get('x-real-ip') || '').trim();
		if (realIp) return realIp;
	}
	if (!getClientAddress) return 'unknown';
	try {
		return getClientAddress() || 'unknown';
	} catch {
		return 'unknown';
	}
}

const rateBuckets = new Map<string, Map<string, number[]>>();

export function checkAiRateLimit(
	bucket: string,
	ip: string,
	maxRequests: number,
	windowMs: number
): boolean {
	let hitsMap = rateBuckets.get(bucket);
	if (!hitsMap) {
		hitsMap = new Map<string, number[]>();
		rateBuckets.set(bucket, hitsMap);
	}
	const now = Date.now();
	const arr = (hitsMap.get(ip) || []).filter((t) => now - t < windowMs);
	if (arr.length >= maxRequests) {
		hitsMap.set(ip, arr);
		return true;
	}
	arr.push(now);
	hitsMap.set(ip, arr);
	if (hitsMap.size > 3000) {
		const oldest = hitsMap.keys().next().value;
		if (oldest !== undefined) hitsMap.delete(oldest);
	}
	return false;
}

const inFlightMap = new Map<string, Promise<unknown>>();

export function getInFlight<T>(key: string): Promise<T> | undefined {
	return inFlightMap.get(key) as Promise<T> | undefined;
}

export function registerInFlight<T>(key: string, promise: Promise<T>): Promise<T> {
	inFlightMap.set(key, promise);
	promise.finally(() => {
		if (inFlightMap.get(key) === promise) {
			inFlightMap.delete(key);
		}
	});
	return promise;
}

export function dedupeInFlight<T>(key: string, factory: () => Promise<T>): Promise<T> {
	const existing = getInFlight<T>(key);
	if (existing) return existing;
	return registerInFlight(key, factory());
}
