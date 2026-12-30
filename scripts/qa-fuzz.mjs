#!/usr/bin/env node
/**
 * Stratified Randomized Fuzz Crawler (`npm run qa:fuzz`)
 *
 * Samples unseen NYC buildings across 6 distinct real-world archetypes from
 * `static/data/` and runs ALL universal "One Page, One Story" invariants from
 * `scripts/qa-buildings.mjs` (cross-card date agreement, self-predecessor check,
 * focused-doorway scope isolation, Bay Map click-through promises, cliché check,
 * layout/overflow/orphan-row invariants, zero API 5xx / JS errors).
 *
 * Usage:
 *   npm run qa:fuzz                         # 12 diverse unseen buildings against local `node build`
 *   npm run qa:fuzz -- --n 24 --seed 42
 *   npm run qa:fuzz -- --url https://nycstorefront.com --n 12
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { auditCase, resolveChromeExecutable, startLocalProdServer } from './qa-buildings.mjs';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'static/data');
const GOLDEN_PATH = path.join(ROOT, 'scripts/qa-golden-buildings.json');
const FUZZ_SHOTS_DIR = path.join(ROOT, 'tmp-qa-fuzz-shots');

const args = process.argv.slice(2);
const flagVal = (name) => {
	const idx = args.indexOf(name);
	return idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : null;
};
const TARGET_URL = flagVal('--url');
const TOTAL_N = Math.max(6, parseInt(flagVal('--n') || '12', 10) || 12);
const SEED = parseInt(flagVal('--seed') || String(Date.now() % 100000), 10);
const SAVE_SHOTS = args.includes('--shots');

function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function shuffleWithRng(arr, rng) {
	const copy = [...arr];
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		[copy[i], copy[j]] = [copy[j], copy[i]];
	}
	return copy;
}

function slugAddr(addr) {
	return (addr || 'building')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
}

function loadJsonSafe(filePath) {
	try {
		return JSON.parse(fs.readFileSync(filePath, 'utf8'));
	} catch {
		return null;
	}
}

function buildStratifiedSample(totalN, seed) {
	const rng = mulberry32(seed);
	const golden = loadJsonSafe(GOLDEN_PATH) || [];
	const goldenBbls = new Set(
		golden
			.map((g) => (g.path || '').match(/\/building\/(\d{10})\b/)?.[1])
			.filter(Boolean)
	);

	const usedBbls = new Set(goldenBbls);
	const buckets = {
		iconic_dining: [],
		new_opening_permit: [],
		eviction_closing: [],
		active_lease: [],
		boutique_condo: [],
		multi_storefront: []
	};

	// 1. Iconic / Michelin / James Beard restaurants (?tenant= lens — stress tests founding years!)
	const honors = loadJsonSafe(path.join(DATA_DIR, 'nyc-dining-honors.json'));
	for (const item of honors?.items || []) {
		if (!item.bbl || !item.name) continue;
		buckets.iconic_dining.push({
			bbl: item.bbl,
			archetype: 'iconic_dining',
			label: `[Iconic Dining] ${item.name} (${item.address || item.bbl})`,
			path: `/building/${item.bbl}/${slugAddr(item.address)}?tenant=${encodeURIComponent(item.name)}`
		});
	}

	// 2. Post-DOF openings & active DOB buildouts (stress tests permit slip & predecessor recovery!)
	const openings = loadJsonSafe(path.join(DATA_DIR, 'nyc-openings-index.json'));
	for (const [bbl, info] of Object.entries(openings?.byBbl || {})) {
		if (!/^\d{10}$/.test(bbl)) continue;
		buckets.new_opening_permit.push({
			bbl,
			archetype: 'new_opening_permit',
			label: `[Opening/Permit] ${info.label || bbl} (${bbl})`,
			path: `/building/${bbl}/building`,
			clickPermitBays: true
		});
	}

	// 3. City Marshal commercial evictions & closings (stress tests eviction honesty & partial-eviction logic!)
	const closings = loadJsonSafe(path.join(DATA_DIR, 'nyc-closings-index.json'));
	for (const [bbl, info] of Object.entries(closings?.byBbl || {})) {
		if (!/^\d{10}$/.test(bbl)) continue;
		buckets.eviction_closing.push({
			bbl,
			archetype: 'eviction_closing',
			label: `[Eviction/Closing] ${info.label || bbl} (${bbl})`,
			path: `/building/${bbl}/building`
		});
	}

	// 4. Active retail listings (stress tests Lease card ↔ Field Note status coherence!)
	const listings = loadJsonSafe(path.join(DATA_DIR, 'nyc-listings-lite.json'));
	const listingItems = Array.isArray(listings)
		? listings
		: Array.isArray(listings?.items)
			? listings.items
			: Object.entries(listings?.byBbl || {}).map(([bbl, v]) => ({ bbl, ...v }));
	for (const item of listingItems) {
		const bbl = (item.bbl || '').split('.')[0];
		if (!/^\d{10}$/.test(bbl)) continue;
		buckets.active_lease.push({
			bbl,
			archetype: 'active_lease',
			label: `[For Lease] ${item.address || bbl} (${item.askingRent || 'listed'})`,
			path: `/building/${bbl}/${slugAddr(item.address)}`
		});
	}

	// 5. Condo buildings (stress tests promoted Stacking Plan & KPI orphan-row invariant!)
	const condos = loadJsonSafe(path.join(DATA_DIR, 'nyc-condo-units.json'));
	for (const [bbl, info] of Object.entries(condos?.byBbl || condos || {})) {
		if (!/^\d{10}$/.test(bbl)) continue;
		buckets.boutique_condo.push({
			bbl,
			archetype: 'boutique_condo',
			label: `[Condo] ${info?.address || bbl}`,
			path: `/building/${bbl}/${slugAddr(info?.address)}`
		});
	}

	// 6. Multi-storefront / multi-tenant buildings (stress tests Bay Map deduplication & ?tenant= scoping!)
	const tenantsIdx = loadJsonSafe(path.join(DATA_DIR, 'nyc-tenants-index.json'));
	for (const [bbl, rows] of Object.entries(tenantsIdx?.byBbl || {})) {
		if (!/^\d{10}$/.test(bbl) || !Array.isArray(rows) || rows.length < 3) continue;
		const pickTenant = rows.find((r) => r.name && r.status === 'active') || rows[0];
		buckets.multi_storefront.push({
			bbl,
			archetype: 'multi_storefront',
			label: `[Multi-Storefront] ${pickTenant?.name || bbl} (${rows.length} tenants on ${bbl})`,
			path: pickTenant?.name
				? `/building/${bbl}/building?tenant=${encodeURIComponent(pickTenant.name)}`
				: `/building/${bbl}/building`,
			clickPermitBays: true
		});
	}

	const keys = Object.keys(buckets);
	const shuffled = Object.fromEntries(keys.map((k) => [k, shuffleWithRng(buckets[k], rng)]));
	const picked = [];
	let round = 0;
	while (picked.length < totalN && round < 20) {
		let addedThisRound = false;
		for (const k of keys) {
			if (picked.length >= totalN) break;
			const list = shuffled[k];
			while (list.length > 0) {
				const cand = list.pop();
				if (usedBbls.has(cand.bbl)) continue;
				usedBbls.add(cand.bbl);
				picked.push({
					...cand,
					id: `fuzz-${cand.archetype}-${cand.bbl}`
				});
				addedThisRound = true;
				break;
			}
		}
		if (!addedThisRound) break;
		round++;
	}

	return picked;
}

async function main() {
	const cases = buildStratifiedSample(TOTAL_N, SEED);
	if (cases.length === 0) {
		console.error('Could not sample any buildings from static/data/');
		process.exit(1);
	}

	let serverChild = null;
	let baseUrl = TARGET_URL;
	if (!baseUrl) {
		const started = await startLocalProdServer(4181);
		serverChild = started.child;
		baseUrl = started.baseUrl;
	}

	const executablePath = resolveChromeExecutable();
	const browser = await chromium.launch({
		headless: true,
		...(executablePath ? { executablePath } : {})
	});

	console.log(
		`\nRunning Stratified Fuzz QA (${cases.length} unseen buildings, seed=${SEED}) against ${baseUrl}\n`
	);

	let totalFailures = 0;
	let totalWarnings = 0;
	const failedCases = [];

	try {
		for (const item of cases) {
			const t0 = Date.now();
			const { failures, warnings } = await auditCase(browser, baseUrl, item, {
				saveShots: SAVE_SHOTS,
				shotsDir: FUZZ_SHOTS_DIR
			});
			const ms = Date.now() - t0;
			if (failures.length === 0) {
				console.log(`  PASS  ${item.id} (${ms}ms) — ${item.label}`);
			} else {
				console.log(`  FAIL  ${item.id} (${ms}ms) — ${item.label}`);
				console.log(`        URL: ${baseUrl}${item.path}`);
				for (const f of failures) console.log(`        ✖ ${f}`);
				totalFailures += failures.length;
				failedCases.push({ ...item, failures });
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
		`\nFuzz Summary (seed=${SEED}): ${cases.length} unseen buildings checked, ${failedCases.length} failed (${totalFailures} total invariant failures), ${totalWarnings} warning(s).${
			SAVE_SHOTS || totalFailures > 0 ? ` Screenshots in ${path.relative(ROOT, FUZZ_SHOTS_DIR)}/` : ''
		}\n`
	);
	process.exit(totalFailures > 0 ? 1 : 0);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
