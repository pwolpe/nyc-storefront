#!/usr/bin/env node
/**
 * Builds a concise before/after Markdown summary comparing `main` (git HEAD) against
 * the freshly rebuilt static/data/ files, for use as the GitHub Pull Request body.
 *
 * Usage:
 *   node scripts/pr-summary.mjs > /tmp/pr_body.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');

function readHeadJson(relPath) {
	const txt = execSync(`git show HEAD:${relPath}`, {
		cwd: ROOT,
		maxBuffer: 20 * 1024 * 1024
	}).toString('utf8');
	return JSON.parse(txt);
}

function readWorkJson(relPath) {
	return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

const pct = (r, d = 2) => `${(Number(r || 0) * 100).toFixed(d)}%`;
const num = (n) => Number(n || 0).toLocaleString('en-US');

const oldComp = readHeadJson('static/data/comptroller-summary.json');
const newComp = readWorkJson('static/data/comptroller-summary.json');
const oldClus = readHeadJson('static/data/nyc-clusters.json');
const newClus = readWorkJson('static/data/nyc-clusters.json');

const oldDofYr =
	oldClus.meta.latestDofYear ??
	oldClus.meta.dofHistory?.[oldClus.meta.dofHistory.length - 1]?.year ??
	2025;
const newDofYr =
	newClus.meta.latestDofYear ??
	newClus.meta.dofHistory?.[newClus.meta.dofHistory.length - 1]?.year ??
	2025;

const lines = [
	'## New NYC Storefront Data Available',
	'',
	'Automated daily check detected fresh city data, rebuilt `static/data/`, and passed `npm run check` + `npm test`.',
	'',
	'### Before vs. After',
	'',
	'| Dataset | Before (`main`) | After (this PR) |',
	'|---|---|---|',
	`| **NYC Comptroller / Live XYZ** | **${oldComp.latestQuarter}** · ${pct(oldComp.headline.vacancyRate, 2)} (${num(oldComp.headline.vacantStorefronts)} / ${num(oldComp.headline.totalStorefronts)}) | **${newComp.latestQuarter}** · ${pct(newComp.headline.vacancyRate, 2)} (${num(newComp.headline.vacantStorefronts)} / ${num(newComp.headline.totalStorefronts)}) |`,
	`| **NYC Dept. of Finance (deduped)** | **${oldDofYr}** · ${pct(oldClus.meta.citywideRate, 2)} (${num(oldClus.meta.vacantStorefronts)} / ${num(oldClus.meta.totalStorefronts)}) | **${newDofYr}** · ${pct(newClus.meta.citywideRate, 2)} (${num(newClus.meta.vacantStorefronts)} / ${num(newClus.meta.totalStorefronts)}) |`,
	`| **Clusters / Blocks** | ${num(oldClus.meta.clusterCount)} clusters · ${num(oldClus.meta.segmentCount)} blocks | ${num(newClus.meta.clusterCount)} clusters · ${num(newClus.meta.segmentCount)} blocks |`,
	'',
	'### Comptroller Borough Rates (' + newComp.latestQuarter + ')',
	'',
	'| Borough | Rate |',
	'|---|---|',
	...Object.entries(newComp.headline.boroughs || {}).map(
		([b, r]) => `| ${b} | ${pct(r, 2)} |`
	),
	'',
	'### How to release',
	'1. Review the numbers above (or run `git fetch && git checkout auto/data-refresh && npm run dev` locally to inspect).',
	'2. Click **Merge pull request** when ready — Railway will auto-deploy `main`.'
];

console.log(lines.join('\n'));
