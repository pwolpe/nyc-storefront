import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAiRateLimit, dedupeInFlight, getClientIpSafe, isBotRequest } from '../src/lib/server/aiGuard.ts';

test('isBotRequest blocks crawlers/scrapers and allows real browsers', () => {
	const mkReq = (ua) => new Request('https://nycstorefront.com/api/ai/building-brief', { headers: ua ? { 'user-agent': ua } : {} });

	assert.equal(isBotRequest(mkReq('')), true);
	assert.equal(isBotRequest(mkReq('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')), true);
	assert.equal(isBotRequest(mkReq('GPTBot/1.0')), true);
	assert.equal(isBotRequest(mkReq('curl/8.4.0')), true);
	assert.equal(isBotRequest(mkReq('python-requests/2.31.0')), true);

	assert.equal(
		isBotRequest(mkReq('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')),
		false
	);
	assert.equal(
		isBotRequest(mkReq('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')),
		false
	);
});

test('dedupeInFlight coalesces concurrent calls for the same key into one upstream call', async () => {
	let runs = 0;
	const work = async () => {
		runs++;
		await new Promise((r) => setTimeout(r, 30));
		return `result-${runs}`;
	};

	const [a, b, c] = await Promise.all([
		dedupeInFlight('test:1007677501', work),
		dedupeInFlight('test:1007677501', work),
		dedupeInFlight('test:1007677501', work)
	]);

	assert.equal(runs, 1);
	assert.equal(a, 'result-1');
	assert.equal(b, 'result-1');
	assert.equal(c, 'result-1');

	// After completion, a subsequent call runs fresh
	const d = await dedupeInFlight('test:1007677501', work);
	assert.equal(runs, 2);
	assert.equal(d, 'result-2');
});

test('checkAiRateLimit enforces per-IP sliding window limit', () => {
	const bucket = `test-bucket-${Date.now()}`;
	const ip = '203.0.113.42';
	assert.equal(checkAiRateLimit(bucket, ip, 3, 60_000), false);
	assert.equal(checkAiRateLimit(bucket, ip, 3, 60_000), false);
	assert.equal(checkAiRateLimit(bucket, ip, 3, 60_000), false);
	assert.equal(checkAiRateLimit(bucket, ip, 3, 60_000), true);
	// Different IP is unaffected
	assert.equal(checkAiRateLimit(bucket, '203.0.113.99', 3, 60_000), false);
});

test('getClientIpSafe prefers proxy-appended client IP over internal proxy getClientAddress', () => {
	const proxyAddr = () => '100.64.0.1';
	const req1 = new Request('https://nycstorefront.com/api/ai/building-brief', {
		headers: { 'x-forwarded-for': '198.51.100.7' }
	});
	assert.equal(getClientIpSafe(proxyAddr, req1), '198.51.100.7');

	// Uses rightmost x-forwarded-for entry to prevent spoofed leading IPs bypassing rate limits
	const reqSpoof = new Request('https://nycstorefront.com/api/ai/building-brief', {
		headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.55' }
	});
	assert.equal(getClientIpSafe(proxyAddr, reqSpoof), '203.0.113.55');

	const reqCf = new Request('https://nycstorefront.com/api/ai/building-brief', {
		headers: { 'cf-connecting-ip': '203.0.113.88', 'x-forwarded-for': '1.2.3.4' }
	});
	assert.equal(getClientIpSafe(proxyAddr, reqCf), '203.0.113.88');

	// Falls back to getClientAddress when no proxy headers present
	const reqDirect = new Request('https://nycstorefront.com/api/ai/building-brief');
	assert.equal(getClientIpSafe(proxyAddr, reqDirect), '100.64.0.1');
});
