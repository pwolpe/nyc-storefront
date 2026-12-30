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
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const GOLDEN_PATH = path.join(ROOT, 'scripts/qa-golden-buildings.json');
const SHOTS_DIR = path.join(ROOT, 'tmp-qa-shots');

const args = process.argv.slice(2);
const flagVal = (name) => {
	const idx = args.indexOf(name);
	return idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : null;
};
const TARGET_URL = flagVal('--url');
const ONLY_ID = flagVal('--only');
const SAVE_SHOTS = args.includes('--shots');

const DANGLING_CITE_RE =
	/\b(?:as\s+(?:detailed|reported|listed|noted|shown|seen)|matching\s+records)\s+(?:on|by|via)\.|(?:according\s+to|per|via)\s+(?:and|or)\./i;
const FLOWERY_CLICHE_RE =
	/\b(?:standing\s+proudly|boasts\b|nestled\b|vibrant\b|charming\b|bustling\b|timeless\b|beloved\b)\b/i;
const TEMPLATE_LEAK_RE = /\b(?:undefined|NaN)\b|\[object Object\]/;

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

function resolveChromeExecutable() {
	if (process.env.PLAYWRIGHT_CHROME_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROME_PATH)) {
		return process.env.PLAYWRIGHT_CHROME_PATH;
	}
	const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	if (fs.existsSync(macChrome)) return macChrome;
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

async function startLocalProdServer(port = 4179) {
	const buildEntry = path.join(ROOT, 'build/index.js');
	if (!fs.existsSync(buildEntry)) {
		throw new Error('Missing build/index.js — run `npm run build` first (or pass `--url http://localhost:5173`).');
	}
	const nodeArgs = fs.existsSync(path.join(ROOT, '.env'))
		? ['--env-file=.env', 'build/index.js']
		: ['build/index.js'];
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

async function auditCase(browser, baseUrl, item) {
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
		if (Array.isArray(item.mustIncludeAny) && item.mustIncludeAny.length > 0) {
			const lowerBody = bodyText.toLowerCase();
			if (!item.mustIncludeAny.some((n) => lowerBody.includes(n.toLowerCase()))) {
				failures.push(`Missing any of expected texts: ${item.mustIncludeAny.map((n) => `"${n}"`).join(', ')}`);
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
					warnings.push(`Field Note cliché detected (AGENTS.md Rule #2): "${cliche[0]}"`);
				}
				if (hasUnmatchedClosingParen(noteText)) {
					failures.push('Field Note contains an unmatched stray closing parenthesis ")"');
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

			// 8. Promoted Stacking Plan + Condo / KPI orphan-row layout invariants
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
			if (item.expectNoOrphanKpi) {
				const kpiOrphans = await checkGridForOrphanLastRow(page, '.kpi-strip');
				const compOrphans = await checkGridForOrphanLastRow(page, '.comps-grid');
				failures.push(...kpiOrphans, ...compOrphans);
			}

			// 9. Ownership & Money tab (ACRIS parties) check when requested
			if (item.checkOwnershipTabText) {
				const ownerTab = page.locator('button[role="tab"]', { hasText: /Ownership/i }).first();
				if ((await ownerTab.count()) > 0) {
					await ownerTab.click();
					await page.waitForTimeout(600);
					const tabText = await page.evaluate(() => document.body.innerText || '');
					if (!tabText.toLowerCase().includes(item.checkOwnershipTabText.toLowerCase())) {
						failures.push(`Ownership tab missing expected ACRIS party "${item.checkOwnershipTabText}"`);
					}
				}
			}
		}

		// 10. Save desktop screenshot on --shots or failure
		if (SAVE_SHOTS || failures.length > 0) {
			fs.mkdirSync(SHOTS_DIR, { recursive: true });
			await page.screenshot({ path: path.join(SHOTS_DIR, `${item.id}-desktop.png`), fullPage: false });
		}

		// 11. Mobile viewport (390x844) overflow check
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(250);
		const mobileOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth - window.innerWidth
		);
		if (mobileOverflow > 2) {
			failures.push(`Mobile horizontal overflow: +${mobileOverflow}px at 390x844`);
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

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
