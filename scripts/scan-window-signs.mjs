#!/usr/bin/env node
/**
 * Self-updating 5-borough Street View "For Lease" window-sign scanner.
 *
 * Strategy (zero waste, stays current forever):
 *   1. Uses Google's FREE Street View Metadata API ($0) to check capture dates across:
 *      (a) existing saved window-sign BBLs — if a newer Street View car drove by and the
 *          sign is gone (leased/reopened), automatically retires the stale sign;
 *      (b) unlisted DOF-vacant BBLs (skipping active portal listings & reopened/demolished lots)
 *          where `meta.date >= MIN_DATE` AND `meta.date > lastCheckedDate`!
 *   2. Stage 1: Fetches compact 640x400 image + fast vision classification for `hasForLeaseSign`.
 *   3. Stage 2 (ONLY on confirmed signs): Fetches zoomed 1024x640 (fov=45) crop and transcribes
 *      ONLY clearly legible brokerage name, phone number, or URL. Never guesses blurry digits.
 *   4. Writes compact static/data/nyc-window-signs.json + scripts/data/window-signs-state.json.
 *
 * Usage:
 *   node scripts/scan-window-signs.mjs [--mode=diff] [--limit=250] [--min-date=2025-06] [--meta-budget=1800]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');
const CLUSTERS_DIR = path.join(DATA_DIR, 'clusters');
const LISTINGS_PATH = path.join(DATA_DIR, 'nyc-listings-index.json');
const OPENINGS_PATH = path.join(DATA_DIR, 'nyc-openings-index.json');
const CLOSINGS_PATH = path.join(DATA_DIR, 'nyc-closings-index.json');
const OUT_PATH = path.join(DATA_DIR, 'nyc-window-signs.json');
const STATE_DIR = path.join(ROOT, 'scripts', 'data');
const STATE_PATH = path.join(STATE_DIR, 'window-signs-state.json');

if (!process.env.GOOGLE_MAPS_API_KEY || !process.env.OPENROUTER_API_KEY) {
	const envPath = path.join(ROOT, '.env');
	if (fs.existsSync(envPath)) {
		for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
			if (!m) continue;
			const val = m[2].replace(/^['"]|['"]$/g, '').trim();
			if (!process.env[m[1]]) process.env[m[1]] = val;
		}
	}
}

const MAPS_KEY = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
const OR_KEY = (process.env.OPENROUTER_API_KEY || '').trim();
const MODE_ARG = process.argv.find((a) => a.startsWith('--mode='));
const MODE = MODE_ARG ? MODE_ARG.split('=')[1].trim().toLowerCase() : 'diff';
const LIMIT_ARG = process.argv.find((a) => a.startsWith('--limit='));
const LIMIT = LIMIT_ARG ? Math.max(1, parseInt(LIMIT_ARG.split('=')[1], 10) || 200) : 200;
const META_BUDGET_ARG = process.argv.find((a) => a.startsWith('--meta-budget='));
const META_BUDGET = META_BUDGET_ARG
	? Math.max(100, parseInt(META_BUDGET_ARG.split('=')[1], 10) || 1200)
	: Math.max(Math.round(LIMIT * 3.5), 900);
const MIN_DATE_ARG = process.argv.find((a) => a.startsWith('--min-date='));
const MIN_DATE = MIN_DATE_ARG ? MIN_DATE_ARG.split('=')[1].trim() : '2025-06';
const CONCURRENCY = 6;

const BORO_NAMES = { '1': 'Manhattan', '2': 'Bronx', '3': 'Brooklyn', '4': 'Queens', '5': 'Staten Island' };

function computeHeading(camLat, camLng, targetLat, targetLng) {
	const toRad = (d) => (d * Math.PI) / 180;
	const toDeg = (r) => (r * 180) / Math.PI;
	const dLng = toRad(targetLng - camLng);
	const y = Math.sin(dLng) * Math.cos(toRad(targetLat));
	const x =
		Math.cos(toRad(camLat)) * Math.sin(toRad(targetLat)) -
		Math.sin(toRad(camLat)) * Math.cos(toRad(targetLat)) * Math.cos(dLng);
	return Math.round(((toDeg(Math.atan2(y, x)) + 360) % 360) * 10) / 10;
}

async function runPool(items, concurrency, fn) {
	const out = [];
	let idx = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (idx < items.length) {
			const cur = idx++;
			out[cur] = await fn(items[cur], cur);
		}
	});
	await Promise.all(workers);
	return out;
}

function allocateBoroughTargets(candidates, limit) {
	const shares = { '1': 0.40, '3': 0.25, '4': 0.18, '2': 0.12, '5': 0.05 };
	const byBoro = { '1': [], '2': [], '3': [], '4': [], '5': [] };
	for (const c of candidates) {
		if (byBoro[c.boroCode]) byBoro[c.boroCode].push(c);
	}
	for (const arr of Object.values(byBoro)) arr.sort((a, b) => b.priority - a.priority);
	const picked = [];
	const seen = new Set();
	for (const [code, share] of Object.entries(shares)) {
		const quota = Math.max(1, Math.round(limit * share));
		for (const item of byBoro[code].slice(0, quota)) {
			if (picked.length >= limit) break;
			picked.push(item);
			seen.add(item.bbl);
		}
	}
	if (picked.length < limit) {
		for (const item of candidates.sort((a, b) => b.priority - a.priority)) {
			if (picked.length >= limit) break;
			if (!seen.has(item.bbl)) {
				picked.push(item);
				seen.add(item.bbl);
			}
		}
	}
	return picked.slice(0, limit);
}

async function fetchSvMetadata(lat, lng, address, borough) {
	const loc = lat && lng ? `${lat},${lng}` : `${address}, ${borough}, NY`;
	const url = `https://maps.googleapis.com/maps/api/streetview/metadata?location=${encodeURIComponent(loc)}&source=outdoor&radius=35&key=${MAPS_KEY}`;
	const controller = new AbortController();
	const t = setTimeout(() => controller.abort(), 7000);
	try {
		const r = await fetch(url, { signal: controller.signal });
		if (!r.ok) return null;
		const d = await r.json();
		if (d.status !== 'OK' || !d.pano_id) return null;
		return {
			panoId: d.pano_id,
			date: d.date || null,
			camLat: d.location?.lat ?? null,
			camLng: d.location?.lng ?? null
		};
	} catch {
		return null;
	} finally {
		clearTimeout(t);
	}
}

async function fetchSvImageDataUrl(panoId, heading, size = '640x400', fov = 78) {
	const params = new URLSearchParams({
		size,
		scale: '1',
		fov: String(fov),
		pitch: '4',
		pano: panoId,
		return_error_code: 'true',
		key: MAPS_KEY
	});
	if (heading != null) params.set('heading', String(heading));
	const controller = new AbortController();
	const t = setTimeout(() => controller.abort(), 9000);
	try {
		const r = await fetch(`https://maps.googleapis.com/maps/api/streetview?${params.toString()}`, {
			signal: controller.signal
		});
		if (!r.ok) return null;
		const buf = Buffer.from(await r.arrayBuffer());
		const mime = r.headers.get('content-type') || 'image/jpeg';
		return `data:${mime};base64,${buf.toString('base64')}`;
	} catch {
		return null;
	} finally {
		clearTimeout(t);
	}
}

async function callVisionOpenRouter({ imageDataUrl, system, user, maxTokens = 90, jsonMode = false }) {
	const models = ['google/gemini-3.5-flash-lite', 'openai/gpt-6-luna'];
	for (const model of models) {
		const controller = new AbortController();
		const t = setTimeout(() => controller.abort(), 14000);
		try {
			const reasoning = /^google\/gemini-3/i.test(model) ? { effort: 'minimal' } : { enabled: false };
			const body = {
				model,
				temperature: 0,
				max_tokens: maxTokens,
				reasoning,
				...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
				messages: [
					{ role: 'system', content: system },
					{
						role: 'user',
						content: [
							{ type: 'text', text: user },
							{ type: 'image_url', image_url: { url: imageDataUrl } }
						]
					}
				]
			};
			const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${OR_KEY}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(body),
				signal: controller.signal
			});
			if (!r.ok) continue;
			const d = await r.json();
			const txt = d?.choices?.[0]?.message?.content?.trim() || '';
			if (txt) return txt;
		} catch {
			// try fallback model
		} finally {
			clearTimeout(t);
		}
	}
	return '';
}

async function inspectStorefrontSign(rec, counters) {
	const wideUrl = await fetchSvImageDataUrl(rec.panoId, rec.heading, '640x400', 78);
	if (!wideUrl) return { ok: false, hasSign: false, text: null };
	counters.svImagesFetched++;

	const clsRaw = await callVisionOpenRouter({
		imageDataUrl: wideUrl,
		jsonMode: true,
		maxTokens: 90,
		system:
			'Inspect ONLY the ground-floor commercial storefront in this NYC street-level photo. Return strict JSON: {"hasForLeaseSign": boolean, "confidence": number (0 to 1), "visualStatus": "vacant"|"open"|"construction"|"unclear"}. Set hasForLeaseSign=true ONLY if a commercial For Lease, For Rent, or Space Available sign/banner is clearly visible on the ground-floor storefront.',
		user: `Is there a commercial For Lease / For Rent sign on the ground-floor storefront at ${rec.address}, ${rec.borough}, NY?`
	});

	let parsed = null;
	try {
		parsed = JSON.parse(clsRaw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim());
	} catch {}
	if (!parsed || parsed.hasForLeaseSign !== true || (Number(parsed.confidence) || 0) < 0.72) {
		return { ok: true, hasSign: false, text: null };
	}

	const zoomUrl = (await fetchSvImageDataUrl(rec.panoId, rec.heading, '1024x640', 45)) || wideUrl;
	if (zoomUrl !== wideUrl) counters.svImagesFetched++;

	const ocrRaw = await callVisionOpenRouter({
		imageDataUrl: zoomUrl,
		jsonMode: false,
		maxTokens: 80,
		system:
			'Transcribe ONLY clearly legible commercial "For Lease" / "For Rent" / "Space Available" sign details from this street-level photo. Return ONE plain factual line with brokerage/owner name, phone number, and/or website if clearly readable (max 95 chars). NEVER guess blurry digits or invent names. If unreadable, reply exactly NONE.',
		user: `Read any clearly legible brokerage name, phone number, or URL from the ground-floor For Lease / For Rent sign at ${rec.address}, ${rec.borough}, NY.`
	});

	const cleaned = ocrRaw
		.replace(/^["'`\s]+|["'`\s]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	const hasUsefulSignSignal =
		/(?:\(?\d{3}\)?[-.\s]*\d{3}[-.\s]*\d{4}|\.[a-z]{2,4}\b|for\s+(?:rent|lease)|space\s+available|by\s+owner|realty|real\s+estate|commercial|retail|properties|brokers?|management|newmark|cbre|jll|ripco|meridian|compass|ksr|katz|besen|tristate|winick|colliers|cushman|savills|lee\s*&)/i.test(
			cleaned
		);
	if (
		cleaned &&
		cleaned.length >= 4 &&
		cleaned.length <= 110 &&
		hasUsefulSignSignal &&
		!/^(?:none|n\/a|unreadable|not\s+readable|cannot\s+read|no\s+sign)/i.test(cleaned)
	) {
		return { ok: true, hasSign: true, text: cleaned };
	}
	return { ok: true, hasSign: true, text: null };
}

async function main() {
	if (!MAPS_KEY || !OR_KEY) {
		console.error('Missing GOOGLE_MAPS_API_KEY or OPENROUTER_API_KEY');
		process.exit(1);
	}

	const listedBbls = new Set(
		fs.existsSync(LISTINGS_PATH)
			? Object.keys(JSON.parse(fs.readFileSync(LISTINGS_PATH, 'utf8')).byBbl || {})
			: []
	);
	const reopenedBbls = new Set();
	if (fs.existsSync(OPENINGS_PATH)) {
		const op = JSON.parse(fs.readFileSync(OPENINGS_PATH, 'utf8'));
		for (const [bbl, sig] of Object.entries(op.byBbl || {})) {
			if (sig?.kind === 'reopened' || sig?.kind === 'demolished' || sig?.kind === 'redevelopment') {
				reopenedBbls.add(bbl);
			}
		}
	}
	const closingBbls = new Set(
		fs.existsSync(CLOSINGS_PATH)
			? Object.keys(JSON.parse(fs.readFileSync(CLOSINGS_PATH, 'utf8')).byBbl || {})
			: []
	);

	let existingOut = { byBbl: {}, scannedBbls: [] };
	if (fs.existsSync(OUT_PATH)) {
		try {
			existingOut = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8')) || existingOut;
		} catch {}
	}
	let state = { checkedDateByBbl: {} };
	if (fs.existsSync(STATE_PATH)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
			if (parsed && typeof parsed.checkedDateByBbl === 'object') state = parsed;
		} catch {}
	}
	const checkedDateByBbl = state.checkedDateByBbl;
	const alreadyScanned = new Set(existingOut.scannedBbls || Object.keys(existingOut.byBbl || {}));
	const byBbl = { ...(existingOut.byBbl || {}) };

	// Seed checkedDateByBbl from existing saved signs so we know their baseline capture dates
	for (const [bbl, sign] of Object.entries(byBbl)) {
		if (sign?.captureDate && (!checkedDateByBbl[bbl] || sign.captureDate > checkedDateByBbl[bbl])) {
			checkedDateByBbl[bbl] = sign.captureDate;
		}
	}

	// Collect all DOF-vacant BBLs across 349 clusters (with coordinates)
	const allVacantByBbl = new Map();
	for (const f of fs.readdirSync(CLUSTERS_DIR).filter((x) => x.endsWith('.json'))) {
		const j = JSON.parse(fs.readFileSync(path.join(CLUSTERS_DIR, f), 'utf8'));
		const clusterId = j.cluster?.id || f.replace(/\.json$/, '');
		for (const seg of Object.values(j.segmentDetails || {})) {
			for (const sf of seg.storefronts || []) {
				if (!sf.vacant) continue;
				const bbl = String(sf.bbl || '').split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl)) continue;
				const prev = allVacantByBbl.get(bbl);
				if (prev) {
					prev.vacantCount++;
				} else {
					allVacantByBbl.set(bbl, {
						bbl,
						boroCode: bbl[0],
						borough: BORO_NAMES[bbl[0]] || 'Manhattan',
						address: sf.address || '',
						clusterId,
						lat: sf.lat,
						lng: sf.lng,
						vacantCount: 1,
						priority: 10 + (closingBbls.has(bbl) ? 35 : 0)
					});
				}
			}
		}
	}
	for (const rec of allVacantByBbl.values()) {
		rec.priority += rec.vacantCount * 15;
	}

	const counters = { svImagesFetched: 0 };
	let retiredCount = 0;

	// Step A: Auto-retire existing window signs if building reopened/demolished OR a newer Street View capture no longer shows a sign
	const existingSignEntries = Object.entries(byBbl);
	if (MODE === 'diff' && existingSignEntries.length > 0) {
		const toReverify = [];
		for (const [bbl, sign] of existingSignEntries) {
			if (reopenedBbls.has(bbl)) {
				delete byBbl[bbl];
				retiredCount++;
				console.log(`  RETIRED [${sign.borough}] ${sign.address}: building reopened/demolished`);
				continue;
			}
			const rec = allVacantByBbl.get(bbl);
			if (!rec) continue;
			toReverify.push({ rec, sign });
		}
		await runPool(toReverify, 10, async ({ rec, sign }) => {
			const meta = await fetchSvMetadata(rec.lat, rec.lng, rec.address, rec.borough);
			if (!meta || !meta.date) return;
			if (!sign.captureDate || meta.date <= sign.captureDate) return;
			const heading =
				meta.camLat != null && meta.camLng != null && rec.lat && rec.lng
					? computeHeading(meta.camLat, meta.camLng, rec.lat, rec.lng)
					: null;
			const res = await inspectStorefrontSign({ ...rec, panoId: meta.panoId, heading }, counters);
			checkedDateByBbl[rec.bbl] = meta.date;
			if (res.ok && !res.hasSign) {
				delete byBbl[rec.bbl];
				retiredCount++;
				console.log(`  RETIRED [${rec.borough}] ${rec.address}: sign gone in newer Street View (${sign.captureDate} -> ${meta.date})`);
			} else if (res.ok && res.text) {
				byBbl[rec.bbl] = {
					...sign,
					signageText: res.text,
					captureDate: meta.date,
					observedAt: new Date().toISOString()
				};
				console.log(`  UPDATED [${rec.borough}] ${rec.address} (${meta.date}): ${res.text}`);
			}
		});
	}

	// Step B: Free ($0) metadata diff across unlisted vacant BBLs — scan ONLY captures >= MIN_DATE newer than last checked date
	const candidatePool = [];
	for (const rec of allVacantByBbl.values()) {
		if (listedBbls.has(rec.bbl) || reopenedBbls.has(rec.bbl)) continue;
		if (byBbl[rec.bbl]) continue; // already have active sign (handled in Step A)
		// In diff mode, prioritize never-checked BBLs first, then previously checked ones to catch newly driven Street View cars
		const prevDate = checkedDateByBbl[rec.bbl] || (alreadyScanned.has(rec.bbl) ? '2025-01' : '');
		if (MODE !== 'diff' && alreadyScanned.has(rec.bbl)) continue;
		candidatePool.push({
			...rec,
			prevDate,
			priority: rec.priority + (prevDate ? 0 : 100)
		});
	}

	const metaPool = allocateBoroughTargets(candidatePool, META_BUDGET);
	console.log(
		`Checking FREE Street View metadata for ${metaPool.length} unlisted vacant BBLs (mode=${MODE}, minDate=${MIN_DATE})...`
	);

	const freshTargets = [];
	await runPool(metaPool, 14, async (rec) => {
		const meta = await fetchSvMetadata(rec.lat, rec.lng, rec.address, rec.borough);
		if (!meta || !meta.date) return;
		if (meta.date < MIN_DATE) {
			checkedDateByBbl[rec.bbl] = meta.date;
			return;
		}
		if (rec.prevDate && meta.date <= rec.prevDate) {
			return; // Same or older Street View capture we already checked — $0 spent!
		}
		const heading =
			meta.camLat != null && meta.camLng != null && rec.lat && rec.lng
				? computeHeading(meta.camLat, meta.camLng, rec.lat, rec.lng)
				: null;
		freshTargets.push({ ...rec, panoId: meta.panoId, captureDate: meta.date, heading });
	});

	const targets = allocateBoroughTargets(freshTargets, LIMIT);
	console.log(`Selected ${targets.length} new/updated (${MIN_DATE}+) storefronts for 2-stage vision scan...`);

	let scanned = 0;
	let signsDetected = 0;
	let signsLegible = 0;

	await runPool(targets, CONCURRENCY, async (rec) => {
		const res = await inspectStorefrontSign(rec, counters);
		if (!res.ok) return;
		scanned++;
		alreadyScanned.add(rec.bbl);
		checkedDateByBbl[rec.bbl] = rec.captureDate;
		if (!res.hasSign) return;
		signsDetected++;
		if (res.text) {
			signsLegible++;
			byBbl[rec.bbl] = {
				bbl: rec.bbl,
				address: rec.address,
				borough: rec.borough,
				clusterId: rec.clusterId,
				signageText: res.text,
				captureDate: rec.captureDate,
				observedAt: new Date().toISOString()
			};
			console.log(`  SIGN [${rec.borough}] ${rec.address} (${rec.captureDate}): ${res.text}`);
		}
	});

	const out = {
		generatedAt: new Date().toISOString(),
		scannedCount: alreadyScanned.size,
		signCount: Object.keys(byBbl).length,
		hitRatePct: scanned > 0 ? Math.round((signsLegible / scanned) * 1000) / 10 : 0,
		byBbl,
		scannedBbls: [...alreadyScanned]
	};

	fs.writeFileSync(OUT_PATH, JSON.stringify(out) + '\n', 'utf8');
	fs.mkdirSync(STATE_DIR, { recursive: true });
	fs.writeFileSync(
		STATE_PATH,
		JSON.stringify({ updatedAt: out.generatedAt, checkedDateByBbl }) + '\n',
		'utf8'
	);

	console.log(
		`\nWindow-sign diff complete: scanned=${scanned} | signsDetected=${signsDetected} (${scanned ? ((signsDetected / scanned) * 100).toFixed(1) : 0}%) | legibleOCR=${signsLegible} (${out.hitRatePct}%) | retired=${retiredCount} | svImagesFetched=${counters.svImagesFetched} (~$${(counters.svImagesFetched * 0.007).toFixed(2)} Google Maps) | total saved=${out.signCount}`
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
