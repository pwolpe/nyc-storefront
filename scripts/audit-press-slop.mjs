#!/usr/bin/env node
/**
 * Live Anti-Slop Press Audit Harness (`npm run qa:press-slop`).
 *
 * Runs real Context.dev search-index lookups + `google/gemini-decision-2` scoring across a
 * curated benchmark of NYC storefronts — including famous classics, neighborhood spots,
 * cultural icons, active buildouts/evictions, AND deliberate negative controls (ordinary
 * delis/dry cleaners that MUST return 0 links instead of hallucinated link slop).
 *
 * Verifies:
 * 1. Zero links on negative controls (no link slop!)
 * 2. NY Times strictly #1 on dining when present
 * 3. Zero duplicate URLs or outlets
 * 4. Shows exact side-by-side Deterministic vs. Decision-2 kept & REJECTED links with scores.
 */

import {
	applyDiningPressDecisionScores,
	buildDiningPressDecisionPlan,
	lookupDiningPressLinks
} from '../src/lib/server/diningPress.ts';
import { lookupCulturalPressLinks } from '../src/lib/server/culturalPress.ts';
import { lookupTurnoverPressLinks } from '../src/lib/server/turnoverPress.ts';

const CONTEXT_KEY = (process.env.CONTEXT_DEV_API_KEY || '').trim();
const OPENROUTER_KEY = (process.env.OPENROUTER_API_KEY || '').trim();

if (!CONTEXT_KEY) {
	console.error('Missing CONTEXT_DEV_API_KEY in environment.');
	process.exit(1);
}

async function callDecision2({ state, questions, timeoutMs = 4500 }) {
	if (!OPENROUTER_KEY) return { answers: {} };
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch('https://openrouter.ai/api/v1/decisions', {
			method: 'POST',
			signal: controller.signal,
			headers: {
				Authorization: `Bearer ${OPENROUTER_KEY}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': 'https://nycstorefront.com',
				'X-Title': 'NYC Storefront Press Slop Audit'
			},
			body: JSON.stringify({
				model: 'google/gemini-decision-2',
				state,
				questions
			})
		});
		if (!res.ok) return { answers: {} };
		const data = await res.json();
		return { answers: data.answers || {}, model: data.model };
	} finally {
		clearTimeout(timer);
	}
}

/** Wraps callDecision2 to record every kept & rejected candidate with exact rel/val scores. */
function makeInstrumentedRanker(traceOut) {
	return async ({ state, questions, timeoutMs }) => {
		const dec = await callDecision2({ state, questions, timeoutMs });
		const candLines = state
			.split('\n')
			.filter((l) => /^c\d+\s*\|/.test(l))
			.map((l) => {
				const parts = l.split('|').map((s) => s.trim());
				return { id: parts[0], label: parts[1], raw: l };
			});
		for (let i = 0; i < candLines.length; i++) {
			const rel = dec.answers?.[`rel_${i}`]?.noul;
			const val = dec.answers?.[`val_${i}`]?.score;
			traceOut.push({
				idx: i,
				line: candLines[i].raw,
				rel: typeof rel === 'number' ? Number(rel.toFixed(3)) : null,
				val: typeof val === 'number' ? Number(val.toFixed(2)) : null
			});
		}
		return dec;
	};
}

const CASES = [
	// 1. Dining (famous, apostrophe classic, neighborhood, and negative control)
	{
		type: 'dining',
		label: 'Somssi (79 MacDougal — new Michelin)',
		input: { name: 'Somssi', borough: 'Manhattan', category: 'Korean' },
		expectMinPress: 1,
		expectNytFirstIfPresent: true
	},
	{
		type: 'dining',
		label: 'Balthazar (80 Spring — classic with 30yr NYT archive)',
		input: { name: 'Balthazar', borough: 'Manhattan', category: 'French' },
		expectMinPress: 1,
		expectNytFirstIfPresent: true
	},
	{
		type: 'dining',
		label: "Raoul's (180 Prince — apostrophe classic)",
		input: { name: "Raoul's", borough: 'Manhattan', category: 'French' },
		expectMinPress: 1,
		expectNytFirstIfPresent: true
	},
	{
		type: 'dining',
		label: '100 8th Ave Gourmet Deli [NEGATIVE CONTROL — must return 0]',
		input: { name: '100 8th Ave Gourmet Deli', borough: 'Manhattan', category: 'Deli' },
		expectZero: true
	},

	// 2. Cultural storefronts
	{
		type: 'cultural',
		label: 'Village Vanguard (178 7th Ave S — jazz icon)',
		input: { name: 'Village Vanguard', venueKind: 'music', borough: 'Manhattan', address: '178 7th Ave S' },
		expectMinPress: 1
	},
	{
		type: 'cultural',
		label: 'IFC Center (323 6th Ave — indie cinema)',
		input: { name: 'IFC Center', venueKind: 'cinema', borough: 'Manhattan', address: '323 6th Ave' },
		expectMinPress: 1,
		expectSchedule: 'Screen Slate'
	},
	{
		type: 'cultural',
		label: 'Metrograph (7 Ludlow St — indie cinema)',
		input: { name: 'Metrograph', venueKind: 'cinema', borough: 'Manhattan', address: '7 Ludlow St' },
		expectSchedule: 'Screen Slate'
	},
	{
		type: 'cultural',
		label: 'David Zwirner (533 W 19th St — Chelsea gallery)',
		input: { name: 'David Zwirner', venueKind: 'gallery', borough: 'Manhattan', address: '533 W 19th St' },
		expectMinPress: 1
	},

	// 3. Turnover / Opening & Closing storefronts (positive real-world closing + negative controls)
	{
		type: 'turnover',
		label: '21 W 52nd St — 21 Club (shuttered icon — should surface closing press)',
		input: { address: '21 W 52nd St', kind: 'closing', borough: 'Manhattan', tenantName: '21 Club' },
		expectMinPress: 1
	},
	{
		type: 'turnover',
		label: '115 7th Ave S — La Pecora Bianca buildout',
		input: { address: '115 7th Ave S', kind: 'opening', borough: 'Manhattan', tenantName: 'La Pecora Bianca' }
	},
	{
		type: 'turnover',
		label: '75 Grand St — SoHo corner retail lease/buildout [must reject 75 Grand Ave Brooklyn slop]',
		input: { address: '75 Grand St', kind: 'vacant', borough: 'Manhattan' },
		expectZero: true
	},
	{
		type: 'turnover',
		label: '262 W 15th St — Marshal eviction [must NOT attach unrelated Chelsea slop]',
		input: { address: '262 W 15th St', kind: 'closing', borough: 'Manhattan' },
		expectZero: true
	}
];

let failures = 0;
let totalCandidates = 0;
let totalKept = 0;
let totalRejected = 0;

console.log(`\nNYC Storefront Anti-Slop Press Audit (${CASES.length} live cases | Decision 2: ${OPENROUTER_KEY ? 'ON' : 'OFF'})\n`);

for (const c of CASES) {
	const trace = [];
	const ranker = OPENROUTER_KEY ? makeInstrumentedRanker(trace) : undefined;
	let res;
	if (c.type === 'dining') {
		res = await lookupDiningPressLinks(c.input, { apiKey: CONTEXT_KEY, decisionRanker: ranker });
	} else if (c.type === 'cultural') {
		res = await lookupCulturalPressLinks(c.input, { apiKey: CONTEXT_KEY, decisionRanker: ranker });
	} else {
		res = await lookupTurnoverPressLinks(c.input, { apiKey: CONTEXT_KEY, decisionRanker: ranker });
	}

	const keptUrls = new Set((res.press || []).map((p) => p.url));
	const rejected = trace.filter((t) => {
		const url = t.line.split('|').pop()?.trim() || '';
		return !keptUrls.has(url);
	});
	totalCandidates += trace.length;
	totalKept += (res.press || []).length;
	totalRejected += rejected.length;

	const caseErrs = [];
	if (c.expectZero && (res.press || []).length > 0) {
		caseErrs.push(`NEGATIVE CONTROL FAILED: returned ${res.press.length} links (${res.press.map((p) => p.title).join('; ')})`);
	}
	if (c.expectMinPress && (res.press || []).length < c.expectMinPress) {
		caseErrs.push(`Expected >= ${c.expectMinPress} press links, got ${(res.press || []).length}`);
	}
	if (c.expectSchedule && res.schedule?.label !== c.expectSchedule) {
		caseErrs.push(`Expected schedule "${c.expectSchedule}", got "${res.schedule?.label || 'none'}"`);
	}
	if (c.expectNytFirstIfPresent && (res.press || []).some((p) => p.source === 'nytimes') && res.press[0].source !== 'nytimes') {
		caseErrs.push(`NY Times present but not first: [${res.press.map((p) => p.source).join(', ')}]`);
	}
	// Check zero duplicate outlets
	const sources = (res.press || []).map((p) => p.source);
	if (new Set(sources).size !== sources.length) {
		caseErrs.push(`Duplicate outlet detected: [${sources.join(', ')}]`);
	}

	const badge = caseErrs.length === 0 ? 'PASS' : 'FAIL';
	if (caseErrs.length > 0) failures += caseErrs.length;

	console.log(`[${badge}] (${c.type.toUpperCase()}) ${c.label}`);
	if (res.booking) console.log(`  BOOKING : ${res.booking.label} -> ${res.booking.url}`);
	if (res.schedule) console.log(`  SCHEDULE: ${res.schedule.label} -> ${res.schedule.url}`);
	if ((res.press || []).length === 0) {
		console.log(`  KEPT    : (none — clean!)`);
	} else {
		for (const p of res.press) {
			const scoreStr = typeof p.usefulnessScore === 'number' ? ` [score=${p.usefulnessScore}]` : '';
			console.log(`  KEPT    : ${p.label}${scoreStr} | ${p.title} (${p.publishedAt || 'undated'}) -> ${p.url}`);
		}
	}
	for (const r of rejected) {
		console.log(`  DROPPED : rel=${r.rel} val=${r.val} | ${r.line}`);
	}
	for (const e of caseErrs) {
		console.log(`  ✖ ${e}`);
	}
	console.log('');
}

console.log(`Summary: ${CASES.length} cases | ${totalCandidates} Decision-2 candidates evaluated -> ${totalKept} kept, ${totalRejected} slop/duplicates dropped | ${failures} failure(s).`);
if (failures > 0) process.exit(1);
