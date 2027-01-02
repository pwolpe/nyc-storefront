#!/usr/bin/env node
/**
 * Golden-Building Browser QA & Invariant Suite (Playwright)
 *
 * Opens curated "weird & representative" NYC building pages in a real headless
 * browser (desktop 1440x900 + mobile 390x844), clicks through interactive UI
 * promises (Frontage Bay Map permit tiles, Ownership tab, etc.), and asserts
 * layout, content, and cross-component invariants.
 *
 * Usage:
 *   npm run qa:buildings                         # spins up local `node build` automatically
 *   npm run qa:buildings -- --url http://localhost:5173
 *   npm run qa:buildings -- --url https://nycstorefront.com --shots
 *   npm run qa:buildings -- --only 75-grand-st
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const GOLDEN_PATH = path.join(ROOT, 'scripts/qa-golden-buildings.json');
export const SHOTS_DIR = path.join(ROOT, 'tmp-qa-shots');

const args = process.argv.slice(2);
const flagVal = (name) => {
	const idx = args.indexOf(name);
	return idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : null;
};
const TARGET_URL = flagVal('--url');
const ONLY_ID = flagVal('--only');
const SAVE_SHOTS = args.includes('--shots');

const DANGLING_CITE_RE =
	/\b(?:as\s+(?:detailed|reported|listed|noted|shown|seen)|matching\s+records)\s+(?:on|by|via)\.|(?:according\s+to|per|via)\s+(?:and|or)\.|\b(?:built|constructed|designed|developed|opened|founded)\s+(?:in\s+\d{4}\s+)?by\s+(?:operates?|is|was|has|spans?|houses?|under)\b/i;
const FLOWERY_CLICHE_RE =
	/\b(?:standing\s+proudly|boasts?\b|boasting\b|nestled\b|vibrant\b|charming\b|bustling\b|timeless\b|beloved\b|iconic\b|rich\s+(?:history|tradition)|long-running\s+tradition)\b/i;
const TEMPLATE_LEAK_RE = /\b(?:undefined|NaN)\b|\[object Object\]/;
const GENERIC_PLACEHOLDER_STOP_RE =
	/^(?:industrial|commercial|unknown|retail|storefront|restaurant|business|vacant|empty|other|none|n\/a)$/i;

function foldAlphaNum(s) {
	return (s || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

/**
 * Extracts an explicit earlier opening/founding year for `tenantName` cited in the page's
 * Field Note or Timeline Highlights (ignoring building-construction years).
 */
function findCitedOpeningYear(tenantName, fieldNoteText, beatRows) {
	const curYear = new Date().getFullYear();
	const normName = foldAlphaNum(tenantName);
	const tokens = (tenantName || '')
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((w) => w.length >= 4 && !['the', 'and', 'new', 'york', 'nyc', 'bar', 'cafe', 'restaurant', 'grill', 'pizza', 'pizzeria', 'bakery', 'shop', 'store'].includes(w));

	const mentions = (txt) => {
		if (!normName) return false;
		if (foldAlphaNum(txt).includes(normName)) return true;
		const low = (txt || '').toLowerCase();
		return tokens.length > 0 && tokens.some((t) => low.includes(t));
	};

	const openVerbRe = /\b(?:open(?:ed|s|ing)?|debut(?:ed|s)?|founded|established|launched|operating\s+since|since)\b/i;
	const bldgOnlyRe = /\b(?:built|constructed|completed|erected|designed|acquired|purchased|sold)\b/i;
	const years = [];

	for (const row of beatRows || []) {
		const combined = `${row.year} ${row.text}`;
		if (bldgOnlyRe.test(row.text) && !openVerbRe.test(row.text)) continue;
		if (!openVerbRe.test(row.text) || !mentions(row.text)) continue;
		for (const m of combined.matchAll(/\b(18\d{2}|19\d{2}|20\d{2})\b/g)) {
			const y = parseInt(m[1], 10);
			if (y >= 1850 && y <= curYear) years.push(y);
		}
	}

	for (const sent of (fieldNoteText || '').split(/(?<=[.!?])\s+/)) {
		if (!sent || (bldgOnlyRe.test(sent) && !openVerbRe.test(sent))) continue;
		if (/\b(?:previously\s+housed|formerly\s+occupied|prior\s+tenant|operated\s+.*\s+until)\b/i.test(sent)) continue;
		const subjectOk =
			mentions(sent) ||
			/^(?:opened|founded|established|debuted|launched|the\s+(?:restaurant|brasserie|bakery|cafe|bar|pizzeria|shop|store|boutique|deli|diner|establishment))\b/i.test(sent.trim());
		if (!subjectOk) continue;
		const pats = [
			/\b(?:opened|debuted|founded|established|launched)\b[^.]{0,65}?\b(?:in\s+)?(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+)?(18\d{2}|19\d{2}|20\d{2})\b/gi,
			/\b(?:operating|open|serving|at\s+this\s+(?:address|location|space)|here)\s+since\s+(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+)?(18\d{2}|19\d{2}|20\d{2})\b/gi
		];
		for (const re of pats) {
			for (const m of sent.matchAll(re)) {
				const y = parseInt(m[1], 10);
				if (y >= 1850 && y <= curYear) years.push(y);
			}
		}
	}

	return years.length > 0 ? Math.min(...years) : null;
}

function parseBeatYearKey(label) {
	const raw = (label || '').trim();
	if (!raw) return 0;
	const years = [...raw.matchAll(/\b(1[6-9]\d{2}|20\d{2})\b/g)].map((m) => parseInt(m[1], 10));
	if (/\b(?:present|now|current|today|ongoing|live)\b/i.test(raw)) {
		return years.length > 0 ? Math.max(...years) * 100 + 99 : 999999;
	}
	if (years.length === 0) return 0;
	const latest = Math.max(...years);
	const months = {
		jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
		may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
		sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
	};
	let month = 0;
	for (const tok of raw.toLowerCase().match(/\b[a-z]+\b/g) || []) {
		if (months[tok]) month = months[tok];
	}
	return latest * 100 + month;
}

function hasUnmatchedClosingParen(text) {
	let depth = 0;
	for (const ch of text || '') {
		if (ch === '(') depth++;
		else if (ch === ')') {
			if (depth === 0) return true;
			depth--;
		}
	}
	return false;
}

export function resolveChromeExecutable() {
	if (process.env.PLAYWRIGHT_CHROME_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROME_PATH)) {
		return process.env.PLAYWRIGHT_CHROME_PATH;
	}
	for (const sysChrome of [
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser'
	]) {
		if (fs.existsSync(sysChrome)) return sysChrome;
	}
	const cacheRoot = path.join(process.env.HOME || '', 'Library/Caches/ms-playwright');
	if (fs.existsSync(cacheRoot)) {
		const dirs = fs.readdirSync(cacheRoot).filter((d) => d.startsWith('chromium')).sort().reverse();
		for (const d of dirs) {
			const candidates = [
				path.join(cacheRoot, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
				path.join(cacheRoot, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
				path.join(cacheRoot, d, 'chrome-linux/chrome')
			];
			for (const c of candidates) {
				if (fs.existsSync(c)) return c;
			}
		}
	}
	return undefined;
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const r = await fetch(`${baseUrl}/health`);
			if (r.ok) return true;
		} catch {}
		await new Promise((r) => setTimeout(r, 350));
	}
	return false;
}

export async function startLocalProdServer(port = 4179) {
	const handlerEntry = path.join(ROOT, 'build/handler.js');
	if (!fs.existsSync(handlerEntry)) {
		throw new Error('Missing build/handler.js — run `npm run build` first (or pass `--url http://localhost:5173`).');
	}
	const nodeArgs = fs.existsSync(path.join(ROOT, '.env'))
		? ['--env-file=.env', '--import', './otel.mjs', 'server.mjs']
		: ['--import', './otel.mjs', 'server.mjs'];
	const child = spawn(process.execPath, nodeArgs, {
		cwd: ROOT,
		env: {
			...process.env,
			PORT: String(port),
			HOST: '127.0.0.1',
			ORIGIN: `http://127.0.0.1:${port}`,
			PROTOCOL_HEADER: '',
			HOST_HEADER: ''
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const baseUrl = `http://127.0.0.1:${port}`;
	const ok = await waitForHealth(baseUrl, 20000);
	if (!ok) {
		child.kill('SIGTERM');
		throw new Error(`Local production server did not become healthy at ${baseUrl}/health`);
	}
	return { child, baseUrl };
}

function stripStreetSuffix(label) {
	return label
		.toLowerCase()
		.replace(/\s+/g, '')
		.replace(/(?:st|street|aves?|avenue|blvd|boulevard|pl|place|rd|road|pkwy|ln|sq)$/, '');
}

async function checkGridForOrphanLastRow(page, selector) {
	return page.evaluate((sel) => {
		const grids = [...document.querySelectorAll(sel)];
		const issues = [];
		for (const g of grids) {
			const kids = [...g.children].filter((el) => {
				const st = window.getComputedStyle(el);
				return st.display !== 'none' && el.getBoundingClientRect().height > 0;
			});
			if (kids.length < 4) continue;
			const rows = new Map();
			for (const el of kids) {
				const top = Math.round(el.getBoundingClientRect().top / 6) * 6;
				rows.set(top, (rows.get(top) || 0) + 1);
			}
			const sortedTops = [...rows.keys()].sort((a, b) => a - b);
			if (sortedTops.length >= 2) {
				const firstRowCount = rows.get(sortedTops[0]);
				const lastRowCount = rows.get(sortedTops[sortedTops.length - 1]);
				if (firstRowCount >= 3 && lastRowCount === 1) {
					issues.push(`${sel}: ${kids.length} items rendered with a 1-item orphan last row (first row had ${firstRowCount})`);
				}
			}
		}
		return issues;
	}, selector);
}

export async function auditCase(browser, baseUrl, item, opts = {}) {
	const saveShots = opts.saveShots ?? SAVE_SHOTS;
	const shotsDir = opts.shotsDir ?? SHOTS_DIR;
	const failures = [];
	const warnings = [];
	const fullUrl = `${baseUrl}${item.path}`;

	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();

	const pageErrors = [];
	const api5xx = [];
	page.on('pageerror', (err) => pageErrors.push(err.message));
	page.on('response', (res) => {
		if (res.url().includes('/api/') && res.status() >= 500) {
			api5xx.push(`${res.status()} ${res.url()}`);
		}
	});

	try {
		const resp = await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
		if (!resp || resp.status() !== 200) {
			failures.push(`HTTP ${resp ? resp.status() : 'no response'} on ${item.path}`);
			return { failures, warnings };
		}

		// Wait for client hydration + non-blocking ACRIS / residential / bay map settling
		await page.waitForTimeout(2600);

		if (item.waitForSelector) {
			await page
				.locator(item.waitForSelector)
				.first()
				.waitFor({ state: 'visible', timeout: 18000 })
				.catch(() => {
					failures.push(`Timed out waiting for selector "${item.waitForSelector}"`);
				});
			await page.waitForTimeout(400);
		}

		// For building pages, wait for the async Field Note (.story-box.ai-upgraded) to finish
		// streaming so Highlights, web-discovered former tenants, and Spotlight lineage are
		// actually tested after rendering (instead of silently passing on a loading skeleton).
		if (!item.isStaticPage) {
			const hasStoryBox = (await page.locator('.story-box').count().catch(() => 0)) > 0;
			if (hasStoryBox) {
				await page
					.waitForFunction(
						() => {
							const box = document.querySelector('.story-box');
							if (!box) return true;
							const upgraded = box.classList.contains('ai-upgraded');
							const loading = box.classList.contains('ai-loading');
							const caret = box.querySelector('.stream-caret');
							const verifying = box.querySelector('.fn-verdict.verifying');
							return upgraded && !loading && !caret && !verifying;
						},
						null,
						{ timeout: 24000 }
					)
					.catch(() => {
						warnings.push('Field Note did not finish upgrading within 24s');
					});
				await page.waitForTimeout(600);
			}
		}

		// 1. Runtime & API cleanliness
		if (pageErrors.length > 0) failures.push(`Uncaught pageerror: ${pageErrors.join(' | ')}`);
		if (api5xx.length > 0) failures.push(`API 5xx responses: ${api5xx.join(' | ')}`);

		// 2. Desktop layout: zero horizontal overflow
		const desktopOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth - window.innerWidth
		);
		if (desktopOverflow > 2) {
			failures.push(`Desktop horizontal overflow: +${desktopOverflow}px at 1440x900`);
		}

		// 3. Content sanity checks
		const bodyText = await page.evaluate(() => document.body.innerText || '');
		const leakMatch = bodyText.match(TEMPLATE_LEAK_RE);
		if (leakMatch) {
			failures.push(`Rendered template leak found in page text: "${leakMatch[0]}"`);
		}
		const danglingMatch = bodyText.match(DANGLING_CITE_RE);
		if (danglingMatch) {
			failures.push(`Dangling stripped-citation phrase: "${danglingMatch[0]}"`);
		}
		for (const needle of item.mustIncludeText || []) {
			if (!bodyText.toLowerCase().includes(needle.toLowerCase())) {
				failures.push(`Missing expected text "${needle}"`);
			}
		}
		for (const forbidden of item.mustNotIncludeText || []) {
			if (bodyText.toLowerCase().includes(forbidden.toLowerCase())) {
				failures.push(`Forbidden text "${forbidden}" appeared in page text`);
			}
		}
		if (Array.isArray(item.forbidHrefSubstrings) && item.forbidHrefSubstrings.length > 0) {
			const allHrefs = await page.evaluate(() =>
				Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') || '')
			);
			for (const badSub of item.forbidHrefSubstrings) {
				const hit = allHrefs.find((h) => h.toLowerCase().includes(badSub.toLowerCase()));
				if (hit) {
					failures.push(`Forbidden href substring "${badSub}" found in rendered link "${hit}"`);
				}
			}
		}
		if (Array.isArray(item.mustIncludeAny) && item.mustIncludeAny.length > 0) {
			const lowerBody = bodyText.toLowerCase();
			if (!item.mustIncludeAny.some((n) => lowerBody.includes(n.toLowerCase()))) {
				failures.push(`Missing any of expected texts: ${item.mustIncludeAny.map((n) => `"${n}"`).join(', ')}`);
			}
		}
		if (item.clickLenderChip) {
			const beforeCount = await page.locator('.acris-card .deal-row').count().catch(() => 0);
			const chip = page.locator('.lender-chip', { hasText: item.clickLenderChip }).first();
			if ((await chip.count()) === 0) {
				failures.push(`Expected lender filter chip "${item.clickLenderChip}", but none rendered`);
			} else {
				await chip.click();
				await page.waitForTimeout(300);
				const filteredCount = await page.locator('.acris-card .deal-row').count().catch(() => 0);
				if (filteredCount === 0) {
					failures.push(`Clicking lender chip "${item.clickLenderChip}" left 0 deals`);
				}
				const filteredText = (await page.locator('.acris-card .deal-rows').first().innerText().catch(() => '')).toLowerCase();
				if (!filteredText.includes(item.clickLenderChip.toLowerCase())) {
					failures.push(`Filtered deals after clicking "${item.clickLenderChip}" did not contain "${item.clickLenderChip}"`);
				}
				// Clear filter again
				await chip.click();
				await page.waitForTimeout(250);
				const restoredCount = await page.locator('.acris-card .deal-row').count().catch(() => 0);
				if (restoredCount < beforeCount) {
					failures.push(`Clearing lender chip "${item.clickLenderChip}" did not restore deals (${restoredCount} < ${beforeCount})`);
				}
			}
		}
		if (item.clickXrayDrawer) {
			const pill = page.locator('.xray-pill').first();
			if ((await pill.count()) === 0) {
				failures.push('Expected Landlord X-Ray pill (.xray-pill) to render, but it was not found');
			} else {
				await pill.click();
				await page.locator('.xray-drawer').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
				// Wait up to 9s for lazy portfolio ACRIS financing posture to hydrate
				await page
					.waitForFunction(
						() => (document.querySelector('.xray-drawer')?.textContent || '').includes('Past 24 mo ACRIS'),
						null,
						{ timeout: 9000 }
					)
					.catch(() => {});
				const drawerText = (await page.locator('.xray-drawer').first().innerText().catch(() => '')).toLowerCase();
				for (const needle of item.expectXrayDrawerTexts || []) {
					if (!drawerText.includes(needle.toLowerCase())) {
						failures.push(`Landlord X-Ray drawer missing expected text "${needle}"`);
					}
				}
			}
		}
		if (Array.isArray(item.mustNotIncludeInSpotlight) && item.mustNotIncludeInSpotlight.length > 0) {
			const spotText = (
				await page.locator('.storefront-spotlight').first().innerText().catch(() => '')
			).toLowerCase();
			for (const forbidden of item.mustNotIncludeInSpotlight) {
				if (spotText.includes(forbidden.toLowerCase())) {
					failures.push(`Forbidden text "${forbidden}" leaked into Storefront Spotlight`);
				}
			}
		}
		if (Array.isArray(item.mustNotHaveLineageStop) && item.mustNotHaveLineageStop.length > 0) {
			const stopNames = (
				await page.locator('.htb-rail .htb-stop-name').allInnerTexts().catch(() => [])
			).map((s) => s.trim().toLowerCase());
			for (const forbidden of item.mustNotHaveLineageStop) {
				if (stopNames.includes(forbidden.toLowerCase())) {
					failures.push(`Forbidden lineage stop "${forbidden}" rendered in WHAT USED TO BE HERE`);
				}
			}
		}
		if (Array.isArray(item.mustHaveLineageStop) && item.mustHaveLineageStop.length > 0) {
			const stopNames = (
				await page.locator('.htb-rail .htb-stop-name').allInnerTexts().catch(() => [])
			).map((s) => s.trim().toLowerCase());
			for (const required of item.mustHaveLineageStop) {
				if (!stopNames.some((n) => n.includes(required.toLowerCase()))) {
					failures.push(`Missing required lineage stop "${required}" in WHAT USED TO BE HERE (found: [${stopNames.join(', ')}])`);
				}
			}
		}
		if (item.expectRoomLineage) {
			const hasLineage = await page.locator('.htb-rail-wrap').first().isVisible().catch(() => false);
			if (!hasLineage) {
				failures.push('Expected "WHAT USED TO BE HERE" room lineage rail (.htb-rail-wrap) to render, but it is missing');
			}
		}

		if (!item.isStaticPage) {
			// 4. Field Note above-the-fold & factual-tone checks (MacBook Air 1440x900)
			const storyBox = page.locator('.story-box').first();
			const bayTileCount = await page.locator('.bay-map .bm-tile').count().catch(() => 0);
			const maxFoldTop = bayTileCount >= 8 ? 840 : 760;
			if ((await storyBox.count()) > 0) {
				const rect = await storyBox.boundingBox();
				if (rect && rect.y > maxFoldTop) {
					failures.push(`Field Note pushed below the fold on 1440x900 (top=${Math.round(rect.y)}px > ${maxFoldTop}px)`);
				}
				const noteText = await storyBox.innerText();
				const cliche = noteText.match(FLOWERY_CLICHE_RE);
				if (cliche) {
					failures.push(`Field Note cliché detected (AGENTS.md Rule #2): "${cliche[0]}"`);
				}
				if (hasUnmatchedClosingParen(noteText)) {
					failures.push('Field Note contains an unmatched stray closing parenthesis ")"');
				}
				if (/\b(?:18|19|20)\d{2}(?:\s*[-–—]\s*(?:18|19|20)\d{2})?\s*\|[^|\n]+\|/.test(noteText)) {
					failures.push('Field Note leaked raw pipe-delimited FORMER/TIMELINE metadata into prose');
				}
				const fnSummaryText = (
					await page.locator('.story-box .fn-summary').first().innerText().catch(() => '')
				).trim();
				if (fnSummaryText) {
					if (/^[a-z]/.test(fnSummaryText)) {
						failures.push(
							`Field Note summary starts with a lowercase word (likely stripped subject/citation): "${fnSummaryText.slice(0, 60)}"`
						);
					}
					const headlessMatch = fnSummaryText.match(
						/(?:^|[.!?]\s+)(?:reports?|notes?|shows?|states?|confirms?|indicates?|says?|writes?|adds?|lists?)\s+that\b/
					);
					if (headlessMatch) {
						failures.push(
							`Field Note contains a subjectless reporting clause: "${headlessMatch[0].trim()}"`
						);
					}
				}
			}

			// 4b. Timeline Highlights chronological order, minimum count & clean punctuation invariant
			const beatYears = await page.locator('.story-beats .sb-year').allInnerTexts().catch(() => []);
			if (typeof item.minStoryBeats === 'number' && beatYears.length < item.minStoryBeats) {
				failures.push(
					`Expected at least ${item.minStoryBeats} Timeline Highlights (.story-beats), found ${beatYears.length}`
				);
			}
			if (beatYears.length >= 2) {
				const keys = beatYears.map(parseBeatYearKey);
				for (let i = 1; i < keys.length; i++) {
					if (keys[i] > 0 && keys[i - 1] > 0 && keys[i] > keys[i - 1]) {
						failures.push(
							`Timeline Highlights out of newest-first order: "${beatYears[i - 1]}" followed by "${beatYears[i]}"`
						);
						break;
					}
				}
			}
			const beatTexts = await page.locator('.story-beats .sb-text').allInnerTexts().catch(() => []);
			for (const bt of beatTexts) {
				if (hasUnmatchedClosingParen(bt)) {
					failures.push(`Timeline Highlight contains an unmatched stray closing paren: "${bt}"`);
				}
				const beatCliche = bt.match(FLOWERY_CLICHE_RE);
				if (beatCliche) {
					failures.push(`Timeline Highlight cliché detected (AGENTS.md Rule #2): "${beatCliche[0]}"`);
				}
			}

			// 4c. UNIVERSAL "ONE PAGE, ONE STORY" INVARIANTS (run on EVERY building page — zero hardcoding!)
			const lineageStops = await page
				.evaluate(() => {
					const items = [...document.querySelectorAll('.htb-rail .htb-stop:not(.is-historic)')];
					return items.map((el) => ({
						name: (el.querySelector('.htb-stop-name')?.textContent || '').trim(),
						sub: (el.querySelector('.htb-stop-sub')?.textContent || '').trim(),
						current: el.classList.contains('is-current')
					}));
				})
				.catch(() => []);

			if (lineageStops.length > 0) {
				const curStop = lineageStops.find((s) => s.current) || null;
				const normCur = curStop ? foldAlphaNum(curStop.name) : '';

				// (i) No generic placeholder stops & no self-predecessor variants (e.g. "Balthazar-Baker" before "Balthazar")
				for (const st of lineageStops) {
					if (st.current) continue;
					if (GENERIC_PLACEHOLDER_STOP_RE.test(st.name)) {
						failures.push(`Universal invariant: generic placeholder stop "${st.name}" in WHAT USED TO BE HERE`);
					}
					const normStop = foldAlphaNum(st.name);
					if (
						normCur.length >= 6 &&
						normStop.length >= 6 &&
						(normStop === normCur || normStop.startsWith(normCur) || normCur.startsWith(normStop))
					) {
						failures.push(
							`Universal invariant: active tenant self-duplicate "${st.name}" shown as former predecessor of "${curStop.name}"`
						);
					}
				}

				// (ii) Cross-card opening-year agreement: Field Note / Highlights founding year vs Room Lineage start year
				if (curStop) {
					const curYearsMatch = curStop.sub.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
					const curStartYr = curYearsMatch ? parseInt(curYearsMatch[1], 10) : null;
					const fnSummaryText = await page.locator('.story-box .fn-summary').first().innerText().catch(() => '');
					const beatRows = beatYears.map((y, idx) => ({ year: y, text: beatTexts[idx] || '' }));
					const citedOpeningYr = findCitedOpeningYear(curStop.name, fnSummaryText, beatRows);

					if (curStartYr && citedOpeningYr && curStartYr > citedOpeningYr + 1) {
						failures.push(
							`Universal date contradiction: Field Note/Highlights say "${curStop.name}" opened in ${citedOpeningYr}, but WHAT USED TO BE HERE shows "${curStop.sub}"`
						);
					}
					// Catch duplicate "New New" formatting bugs
					if (/\bNew\s+New\b/i.test(curStop.sub)) {
						failures.push(`Duplicate tenure label in Room Lineage: "${curStop.sub}"`);
					}
				}
			}

			// (iii) Focused-doorway scope isolation: when ?space= or ?tenant= selects one Bay Map tile,
			//       sibling-only doorway tenants must NEVER leak into Spotlight lineage / era chips.
			const isScopedUrl = /[?&](?:space|tenant)=/i.test(item.path);
			if (isScopedUrl) {
				const bayScopeLeak = await page
					.evaluate(() => {
						const activeTile = document.querySelector('.bay-map .bm-tile.active');
						const spotlight = document.querySelector('.storefront-spotlight');
						if (!activeTile || !spotlight) return null;
						const activeText = (activeTile.textContent || '').toLowerCase();
						const spotLineageText = (
							spotlight.querySelector('.htb-rail-wrap, .era-section')?.textContent || ''
						).toLowerCase();
						if (!spotLineageText) return null;
						const ignoreRe =
							/^(?:commercial bay|vacant|evicted|new permit|dob review|plans approved|active permit|for lease|side doorway|main doorway|buildout|sign plans)$/i;
						const siblingTiles = [
							...document.querySelectorAll('.bay-map .bm-street:not(.is-lotwide) .bm-tile:not(.active)')
						];
						const leaks = [];
						for (const tile of siblingTiles) {
							const tenantEl = tile.querySelector('.bm-tenant, .bm-sub');
							const raw = (tenantEl?.textContent || '').split('·')[0].replace(/\s*\+\d+$/, '').trim();
							if (!raw || raw.length < 5 || ignoreRe.test(raw)) continue;
							const low = raw.toLowerCase();
							if (activeText.includes(low)) continue; // shared tenant across bays is fine
							if (spotLineageText.includes(low)) {
								leaks.push(raw);
							}
						}
						return leaks.length > 0 ? leaks : null;
					})
					.catch(() => null);
				if (bayScopeLeak && bayScopeLeak.length > 0) {
					failures.push(
						`Universal scope leak: sibling-doorway tenant(s) [${bayScopeLeak.join(', ')}] leaked into focused doorway Spotlight`
					);
				}
			}

			// (v) Cross-card closure contradiction: if Field Note states a named business closed / previously
			//     housed here, that same business must NOT render as a green active chip in STOREFRONT TENANTS.
			const activeEraNames = await page
				.locator('.storefront-spotlight .era-chip.status-active .era-name, .storefront-spotlight .era-chip.status-live .era-name')
				.allInnerTexts()
				.catch(() => []);
			if (activeEraNames.length > 0) {
				const fnTextRaw = await page.locator('.story-box .fn-summary').first().innerText().catch(() => '');
				const fnLow = fnTextRaw.toLowerCase();
				for (const activeName of activeEraNames) {
					const clean = activeName.trim();
					if (clean.length < 4) continue;
					const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
					const closedRe = new RegExp(
						`(?:previously\\s+housed|formerly\\s+housed|former\\s+site\\s+of)\\s+${esc}\\b|\\b${esc}\\b[^.]{0,80}\\b(?:closure\\s+in\\s+20\\d{2}|closed\\s+in\\s+20\\d{2}|shuttered\\s+in\\s+20\\d{2})`,
						'i'
					);
					if (closedRe.test(fnLow)) {
						failures.push(
							`Universal closure contradiction: Field Note says "${clean}" closed/previously occupied space, but STOREFRONT TENANTS renders it as active`
						);
					}
				}
			}

			// (iv) Status coherence: never show bare "Now open" verdict next to an unexplained active For Lease card
			const verdictText = (await page.locator('.story-box .fn-verdict').first().innerText().catch(() => '')).trim();
			const hasVisibleForLease = await page
				.locator('.lx-card, .lease-card')
				.filter({ hasText: /For Lease|Asking Rent/i })
				.first()
				.isVisible()
				.catch(() => false);
			if (/^now\s+open$/i.test(verdictText) && hasVisibleForLease) {
				const fnText = (await page.locator('.story-box .fn-summary').first().innerText().catch(() => '')).toLowerCase();
				if (!/\b(?:for lease|listing|sublease|available|bay|bays|storefronts|turnover|partial)\b/.test(fnText)) {
					failures.push(
						'Universal status contradiction: Field Note verdict is bare "Now open" alongside an active For Lease card without explaining multi-bay split or turnover'
					);
				}
			}

			// 5. Frontage Bay Map invariants
			const bayMap = page.locator('.bay-map');
			const hasBayMap = (await bayMap.count()) > 0;
			if (item.expectBayMap === true && !hasBayMap) {
				failures.push('Expected Frontage Bay Map (.bay-map) to render, but it is missing');
			}
			if (item.expectBayMap === false && hasBayMap) {
				failures.push('Expected Frontage Bay Map (.bay-map) to stay hidden on this building, but it rendered');
			}

			if (typeof item.mustIncludeHeroCaption === 'string' && item.mustIncludeHeroCaption.trim()) {
				const expectedCap = item.mustIncludeHeroCaption.trim().toLowerCase();
				await page
					.waitForFunction(
						(needle) => {
							const el = document.querySelector('.hv-caption');
							return Boolean(el && (el.textContent || '').toLowerCase().includes(needle));
						},
						expectedCap,
						{ timeout: 10000 }
					)
					.catch(() => {});
				const actualCap = (await page.locator('.hv-caption').first().innerText().catch(() => '')).trim();
				if (!actualCap.toLowerCase().includes(expectedCap)) {
					failures.push(
						`Expected hero photo caption (.hv-caption) to include "${item.mustIncludeHeroCaption}", got "${actualCap}"`
					);
				}
			}

			if (hasBayMap) {
				// No phantom duplicate street headers (e.g. "W 13th" vs "W 13th St" or "7th Ave" vs "7th Ave S")
				const streetNames = await bayMap.locator('.bm-street:not(.is-lotwide) .bm-street-name').allInnerTexts();
				const seenStems = new Map();
				for (const name of streetNames) {
					const stem = stripStreetSuffix(name);
					if (seenStems.has(stem)) {
						failures.push(`Duplicate/phantom street group in Bay Map: "${seenStems.get(stem)}" vs "${name}"`);
					} else {
						seenStems.set(stem, name);
					}
				}

				// Unique bay doorway labels
				const doorLabels = await bayMap.locator('.bm-street:not(.is-lotwide) .bm-door').allInnerTexts();
				const seenDoors = new Set();
				for (const dl of doorLabels) {
					const key = dl.trim().toLowerCase();
					if (seenDoors.has(key)) {
						failures.push(`Duplicate doorway tile in Bay Map: "${dl}"`);
					}
					seenDoors.add(key);
				}

				// CLICK-THROUGH PROMISE INVARIANT:
				// Every bay tile advertising a buildout/permit/sign filing must reveal <section class="dob-slip"> when clicked!
				if (item.clickPermitBays) {
					const tiles = bayMap.locator('.bm-street:not(.is-lotwide) .bm-tile');
					const count = await tiles.count();
					let clickedCount = 0;
					for (let i = 0; i < count; i++) {
						const tile = tiles.nth(i);
						const txt = await tile.innerText();
						if (/\b(?:buildout|sign\s+plans|active\s+permit|plans\s+approved|dob\s+review)\b/i.test(txt)) {
							clickedCount++;
							await tile.click();
							await page.waitForTimeout(400);
							const slipVisible = await page.locator('section.dob-slip').isVisible().catch(() => false);
							if (!slipVisible) {
								failures.push(
									`Broken UI promise: clicked Bay Map tile "${txt.replace(/\s+/g, ' ')}" but active permit slip (<section class="dob-slip">) was NOT visible`
								);
							}
						}
					}
					if (clickedCount > 0) {
						await bayMap.locator('.bm-whole-btn').click();
						await page.waitForTimeout(300);
					}
				}
			}

			// 6. Active DOB Permit slip presence expectation
			const hasDobSlip = (await page.locator('section.dob-slip').count()) > 0;
			if (item.expectDobSlip === true && !hasDobSlip) {
				failures.push('Expected Active Storefront Permit slip (section.dob-slip) to render, but it is missing');
			}
			if (item.expectDobSlip === false && hasDobSlip) {
				failures.push('Expected no Active Storefront Permit slip on this building, but section.dob-slip rendered');
			}

			// 7. Lease context check on multi-bay partial listings
			if (item.checkLeaseContext) {
				const hasContextCue =
					bodyText.includes('Partial building') || bodyText.includes('Exact bay not specified');
				if (!hasContextCue) {
					failures.push('Expected multi-bay lease context cue ("Partial building" or "Exact bay not specified")');
				}
			}

			// 8. Promoted Stacking Plan + universal KPI/Comps orphan-row layout invariant
			if (item.expectPromotedStackingPlan) {
				const stackingVisible = await page
					.locator('.stacking-wrap, .sp-card, .kpi-strip')
					.first()
					.isVisible()
					.catch(() => false);
				if (!stackingVisible) {
					failures.push(
						'Expected Residential Stacking Plan to be promoted visibly on load (not hidden inside Ownership tab)'
					);
				}
			}
			const kpiOrphans = await checkGridForOrphanLastRow(page, '.kpi-strip');
			const compOrphans = await checkGridForOrphanLastRow(page, '.comps-grid');
			failures.push(...kpiOrphans, ...compOrphans);

			// 8b. Dining & Cultural Press + Booking/Schedule deep-link invariants
			const wantsPressCheck = Boolean(
				item.expectPressFirst ||
					item.expectAnyPress ||
					(Array.isArray(item.expectPressSources) && item.expectPressSources.length > 0) ||
					(Array.isArray(item.forbidPressSources) && item.forbidPressSources.length > 0) ||
					item.expectBookingLabel ||
					item.expectScheduleLabel
			);
			if (wantsPressCheck) {
				await page.locator('.press-guides-line .pg-link').first().waitFor({ state: 'visible', timeout: 9000 }).catch(() => {});
				const pressLabels = await page
					.locator('.press-guides-line .pg-link')
					.allInnerTexts()
					.then((arr) => arr.map((t) => t.replace(/↗/g, '').trim()))
					.catch(() => []);
				const hasContextKey = Boolean(process.env.CONTEXT_DEV_API_KEY);
				if (pressLabels.length === 0) {
					if (hasContextKey) {
						failures.push('Expected .press-guides-line deep links to render for this storefront, but none appeared');
					} else {
						warnings.push('Skipped press assertion (CONTEXT_DEV_API_KEY not set in environment)');
					}
				} else {
					if (item.expectPressFirst && pressLabels[0] !== item.expectPressFirst) {
						failures.push(
							`Expected first press link to be "${item.expectPressFirst}", got "${pressLabels[0]}" (all: ${pressLabels.join(', ')})`
						);
					}
					for (const want of item.expectPressSources || []) {
						if (!pressLabels.includes(want)) {
							failures.push(
								`Expected press link "${want}" in .press-guides-line, got [${pressLabels.join(', ')}]`
							);
						}
					}
					for (const bad of item.forbidPressSources || []) {
						if (pressLabels.includes(bad)) {
							failures.push(
								`Forbidden press source "${bad}" leaked into .press-guides-line (got [${pressLabels.join(', ')}])`
							);
						}
					}
				}
				const wantUtil = item.expectBookingLabel || item.expectScheduleLabel;
				if (wantUtil && hasContextKey) {
					const utilVisible = await page
						.locator('.rf-link.rf-book, .sfr-actions .sfr-btn')
						.filter({ hasText: wantUtil })
						.first()
						.isVisible()
						.catch(() => false);
					if (!utilVisible) {
						failures.push(`Expected booking/schedule deep link "${wantUtil}" to be visible`);
					}
				}
			}

			// 9. Ownership & Money tab (ACRIS parties & Residential card) check when requested
			const ownershipNeedles = [
				...(item.checkOwnershipTabText ? [item.checkOwnershipTabText] : []),
				...(Array.isArray(item.checkOwnershipTabTexts) ? item.checkOwnershipTabTexts : [])
			];
			if (item.clickUnitsTenureLink) {
				const tenureBtn = page.locator('.sidebar-facts .ms-link').first();
				if ((await tenureBtn.count()) === 0) {
					failures.push('Expected clickable Building Units tenure button (.sidebar-facts .ms-link), but none rendered');
				} else {
					await tenureBtn.click();
					await page.waitForTimeout(600);
					const rentalNoteVisible = await page
						.locator('.res-card, .callout-strip.rental-note')
						.first()
						.isVisible()
						.catch(() => false);
					if (!rentalNoteVisible) {
						failures.push('Clicked Building Units tenure link but Residential card (.res-card) did not become visible');
					}
				}
			}
			const ownershipForbids = Array.isArray(item.forbidOwnershipTabTexts)
				? item.forbidOwnershipTabTexts
				: [];
			if (ownershipNeedles.length > 0 || ownershipForbids.length > 0) {
				const ownerTab = page.locator('button[role="tab"]', { hasText: /Ownership/i }).first();
				if ((await ownerTab.count()) > 0) {
					await ownerTab.click();
					await page.waitForTimeout(600);
					const tabText = await page.evaluate(() => document.body.innerText || '');
					for (const needle of ownershipNeedles) {
						if (!tabText.toLowerCase().includes(needle.toLowerCase())) {
							failures.push(`Ownership tab missing expected text "${needle}"`);
						}
					}
					for (const bad of ownershipForbids) {
						if (tabText.toLowerCase().includes(bad.toLowerCase())) {
							failures.push(`Ownership tab leaked forbidden text "${bad}"`);
						}
					}
					if (Array.isArray(item.forbidHrefSubstrings) && item.forbidHrefSubstrings.length > 0) {
						const tabHrefs = await page.evaluate(() =>
							Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') || '')
						);
						for (const badSub of item.forbidHrefSubstrings) {
							const hit = tabHrefs.find((h) => h.toLowerCase().includes(badSub.toLowerCase()));
							if (hit) {
								failures.push(`Ownership tab leaked forbidden href "${badSub}" in "${hit}"`);
							}
						}
					}
				} else {
					failures.push('Expected Ownership & Money tab button, but it was not found');
				}
			}

			// 9b. Provenance hover tooltip check when requested
			if (Array.isArray(item.checkCiteSelectors) && item.checkCiteSelectors.length > 0) {
				for (const sel of item.checkCiteSelectors) {
					const el = page.locator(sel).first();
					if ((await el.count()) === 0) {
						failures.push(`Provenance check: selector "${sel}" not found`);
						continue;
					}
					await el.scrollIntoViewIfNeeded().catch(() => {});
					await el.hover();
					await page.waitForTimeout(750);
					const provVisible = await page.locator('.prov-card').first().isVisible().catch(() => false);
					if (!provVisible) {
						failures.push(`Provenance check: hovering "${sel}" did not open .prov-card citation tooltip`);
					}
					await page.keyboard.press('Escape').catch(() => {});
					await page.waitForTimeout(150);
				}
			}
		}

		// 10. Save desktop screenshot on --shots or failure
		if (saveShots || failures.length > 0) {
			fs.mkdirSync(shotsDir, { recursive: true });
			await page.screenshot({ path: path.join(shotsDir, `${item.id}-desktop.png`), fullPage: false });
		}

		// 11. Mobile viewport (390x844) overflow & spotlight layout checks
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(250);
		const mobileOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth - window.innerWidth
		);
		if (mobileOverflow > 2) {
			failures.push(`Mobile horizontal overflow: +${mobileOverflow}px at 390x844`);
		}
		if (!item.isStaticPage) {
			const mobileLayoutIssues = await page.evaluate((requireSpotlight) => {
				const issues = [];
				const row = document.querySelector('.spot-featured-row');
				if (requireSpotlight && !row) {
					issues.push('Expected .spot-featured-row on mobile, but none rendered');
				}
				if (row) {
					const rowRect = row.getBoundingClientRect();
					const left = row.querySelector('.sfr-left');
					const actions = row.querySelector('.sfr-actions');
					if (left && rowRect.width > 0) {
						const leftRect = left.getBoundingClientRect();
						if (leftRect.width < rowRect.width * 0.85) {
							issues.push(
								`Mobile .sfr-left squeezed to ${Math.round(leftRect.width)}px inside ${Math.round(rowRect.width)}px .spot-featured-row`
							);
						}
						if (actions) {
							const actRect = actions.getBoundingClientRect();
							if (actRect.width > 0 && actRect.height > 0) {
								if (actRect.top < leftRect.bottom - 2) {
									issues.push(
										`Mobile .sfr-actions did not stack below .sfr-left (actions top ${Math.round(actRect.top)}px < left bottom ${Math.round(leftRect.bottom)}px)`
									);
								}
								if (actRect.right > rowRect.right + 2) {
									issues.push(
										`Mobile .sfr-actions overflows .spot-featured-row right edge (+${Math.round(actRect.right - rowRect.right)}px)`
									);
								}
							}
						}
					}
				}
				const rail = document.querySelector('.htb-rail');
				if (rail) {
					const railRect = rail.getBoundingClientRect();
					if (rail.scrollWidth > rail.clientWidth + 2) {
						issues.push(
							`Mobile .htb-rail clips lineage stops horizontally (scrollWidth ${rail.scrollWidth}px > clientWidth ${rail.clientWidth}px)`
						);
					}
					for (const stop of rail.querySelectorAll('.htb-stop')) {
						const sr = stop.getBoundingClientRect();
						if (sr.width > 0 && sr.right > railRect.right + 2) {
							const label = (stop.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
							issues.push(`Mobile lineage stop "${label}" extends past .htb-rail right edge`);
						}
					}
				}
				return issues;
			}, Boolean(item.expectMobileSpotlightStacked));
			failures.push(...mobileLayoutIssues);
		}
	} finally {
		await context.close();
	}

	return { failures, warnings };
}

async function main() {
	const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
	const cases = ONLY_ID ? golden.filter((g) => g.id === ONLY_ID) : golden;
	if (cases.length === 0) {
		console.error(`No golden case matched --only ${ONLY_ID}`);
		process.exit(1);
	}

	let serverChild = null;
	let baseUrl = TARGET_URL;
	if (!baseUrl) {
		const started = await startLocalProdServer();
		serverChild = started.child;
		baseUrl = started.baseUrl;
	}

	const executablePath = resolveChromeExecutable();
	const browser = await chromium.launch({
		headless: true,
		...(executablePath ? { executablePath } : {})
	});

	console.log(`\nRunning Golden-Building QA Suite (${cases.length} pages) against ${baseUrl}\n`);

	let totalFailures = 0;
	let totalWarnings = 0;

	try {
		for (const item of cases) {
			const t0 = Date.now();
			const { failures, warnings } = await auditCase(browser, baseUrl, item);
			const ms = Date.now() - t0;
			if (failures.length === 0) {
				console.log(`  PASS  ${item.id} (${ms}ms) — ${item.label}`);
			} else {
				console.log(`  FAIL  ${item.id} (${ms}ms) — ${item.label}`);
				for (const f of failures) console.log(`        ✖ ${f}`);
				totalFailures += failures.length;
			}
			for (const w of warnings) {
				console.log(`        ⚠ ${w}`);
				totalWarnings++;
			}
		}
	} finally {
		await browser.close();
		if (serverChild) serverChild.kill('SIGTERM');
	}

	console.log(
		`\nSummary: ${cases.length} checked, ${totalFailures} failure(s), ${totalWarnings} warning(s).${
			SAVE_SHOTS || totalFailures > 0 ? ` Screenshots in ${path.relative(ROOT, SHOTS_DIR)}/` : ''
		}\n`
	);
	process.exit(totalFailures > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
