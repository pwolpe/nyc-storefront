#!/usr/bin/env node
/**
 * Daily NYC Storefront Data-Change Digest & Email Sender
 *
 * Diffs yesterday's committed `static/data/nyc-openings-index.json` (git HEAD)
 * against today's newly synced file, pulls live verified changes from
 * https://nycstorefront.com/api/daily-changes?hours=24, and emails a concise
 * Swiss-minimal daily briefing via Resend (RESEND_API_KEY + DIGEST_EMAIL_TO).
 *
 * Usage:
 *   node scripts/send-daily-digest.mjs             # sends email if changes > 0 and secrets set
 *   node scripts/send-daily-digest.mjs --always    # sends even on quiet days
 *   node scripts/send-daily-digest.mjs --dry-run   # prints digest summary without emailing
 */

import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SITE_URL = (process.env.SITE_URL || 'https://nycstorefront.com').replace(/\/$/, '');
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const DIGEST_EMAIL_TO = (process.env.DIGEST_EMAIL_TO || '').trim();
const DIGEST_EMAIL_FROM = (
	process.env.DIGEST_EMAIL_FROM || 'NYC Storefront Pulse <onboarding@resend.dev>'
).trim();
const OPENROUTER_API_KEY = (process.env.OPENROUTER_API_KEY || '').trim();

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const ALWAYS = args.has('--always');

const todayStr = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'America/New_York',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit'
}).format(new Date());

function loadJson(filePath) {
	if (!existsSync(filePath)) return null;
	return JSON.parse(readFileSync(filePath, 'utf8'));
}

function loadPreviousOpenings() {
	try {
		const raw = execSync('git show HEAD:static/data/nyc-openings-index.json', {
			encoding: 'utf8',
			maxBuffer: 25 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'ignore']
		});
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

function buildBblLookup() {
	const clustersFile = loadJson('static/data/nyc-clusters.json');
	const clusterMeta = new Map();
	for (const f of clustersFile?.clusters?.features || []) {
		clusterMeta.set(f.properties.id, f.properties);
	}

	const bblMap = new Map();
	const dir = 'static/data/clusters';
	if (existsSync(dir)) {
		for (const file of readdirSync(dir)) {
			if (!file.endsWith('.json')) continue;
			try {
				const shard = JSON.parse(readFileSync(join(dir, file), 'utf8'));
				const cid = shard.cluster?.id;
				const cm = clusterMeta.get(cid);
				for (const [sid, det] of Object.entries(shard.segmentDetails || {})) {
					for (const sf of det.storefronts || []) {
						const bbl = String(sf.bbl || '').split('.')[0].trim();
						if (!bbl) continue;
						if (!bblMap.has(bbl) || sf.vacant) {
							const addr = sf.address || `BBL ${bbl}`;
							const slug = addr
								.split(',')[0]
								.trim()
								.toLowerCase()
								.replace(/[^a-z0-9]+/g, '-')
								.replace(/^-+|-+$/g, '')
								.slice(0, 80);
							bblMap.set(bbl, {
								cid,
								sid,
								address: addr,
								borough: cm?.borough || 'NYC',
								clusterName: cm?.name || cid,
								url:
									slug && !/^bbl-\d+$/.test(slug)
										? `${SITE_URL}/building/${bbl}/${slug}`
										: `${SITE_URL}/building/${bbl}`
							});
						}
					}
				}
			} catch {
				// skip
			}
		}
	}
	return bblMap;
}

async function fetchLiveVerifiedChanges() {
	try {
		const res = await fetch(`${SITE_URL}/api/daily-changes?hours=24`, {
			signal: AbortSignal.timeout(8000)
		});
		if (!res.ok) return [];
		const data = await res.json();
		return Array.isArray(data?.events) ? data.events : [];
	} catch {
		return [];
	}
}

async function generateEditorsNote(summaryData) {
	if (!OPENROUTER_API_KEY) return '';
	try {
		const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			signal: AbortSignal.timeout(12000),
			headers: {
				Authorization: `Bearer ${OPENROUTER_API_KEY}`,
				'Content-Type': 'application/json',
				'HTTP-Referer': SITE_URL,
				'X-Title': 'NYC Storefront Daily Digest'
			},
			body: JSON.stringify({
				model: 'google/gemini-2.5-flash-lite',
				temperature: 0.2,
				max_tokens: 160,
				reasoning: { enabled: false },
				messages: [
					{
						role: 'system',
						content:
							'You are the editor of NYC Storefront Vacancy writing a crisp 2-sentence executive summary for a daily morning email digest. Highlight the most interesting reopenings, demolitions, or corridor spikes in plain English. No bullets, no markdown.'
					},
					{
						role: 'user',
						content: `Date: ${todayStr}\nChanges:\n${JSON.stringify(summaryData)}`
					}
				]
			})
		});
		if (!res.ok) return '';
		const data = await res.json();
		return (data?.choices?.[0]?.message?.content || '').trim();
	} catch {
		return '';
	}
}

function escHtml(s) {
	return String(s || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

async function main() {
	const current = loadJson('static/data/nyc-openings-index.json');
	const prev = loadPreviousOpenings();
	if (!current?.byBbl) {
		console.log('No current nyc-openings-index.json found. Exiting.');
		return;
	}

	const bblMap = buildBblLookup();
	const prevByBbl = prev?.byBbl || {};
	const currByBbl = current.byBbl || {};

	const added = [];
	const upgraded = [];
	let removedCount = 0;

	for (const [bbl, sig] of Object.entries(currByBbl)) {
		const loc = bblMap.get(bbl) || {
			address: `BBL ${bbl}`,
			borough: 'NYC',
			clusterName: 'NYC',
			url: `${SITE_URL}/pulse`
		};
		const old = prevByBbl[bbl];
		if (!old) {
			added.push({ bbl, ...sig, ...loc });
		} else if (old.kind !== sig.kind && ['reopened', 'demolished', 'redevelopment'].includes(sig.kind)) {
			upgraded.push({ bbl, prevKind: old.kind, ...sig, ...loc });
		}
	}

	for (const bbl of Object.keys(prevByBbl)) {
		if (!currByBbl[bbl]) removedCount++;
	}

	const liveEvents = await fetchLiveVerifiedChanges();

	const newlyReopened = [
		...upgraded.filter((x) => x.kind === 'reopened'),
		...added.filter((x) => x.kind === 'reopened')
	];
	const newlyRedev = [
		...upgraded.filter((x) => x.kind === 'demolished' || x.kind === 'redevelopment'),
		...added.filter((x) => x.kind === 'demolished' || x.kind === 'redevelopment')
	];
	const newFilings = added.filter(
		(x) => !['reopened', 'demolished', 'redevelopment'].includes(x.kind)
	);

	// Top clusters by new activity today
	const clusterTally = new Map();
	for (const item of [...newlyReopened, ...newlyRedev, ...newFilings]) {
		const key = item.clusterName || 'NYC';
		clusterTally.set(key, (clusterTally.get(key) || 0) + 1);
	}
	const hotCorridors = [...clusterTally.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5);

	const totalMoves = newlyReopened.length + newlyRedev.length + newFilings.length + liveEvents.length;

	console.log(
		`[daily-digest ${todayStr}] totalMoves=${totalMoves} reopened=${newlyReopened.length} redev=${newlyRedev.length} newFilings=${newFilings.length} liveTips=${liveEvents.length} removed=${removedCount}`
	);

	if (totalMoves === 0 && !ALWAYS && !DRY_RUN) {
		console.log('No notable data changes in the last 24h — skipping email.');
		return;
	}

	const editorsNote = await generateEditorsNote({
		totalActiveIndex: current.count,
		newlyReopened: newlyReopened.slice(0, 8).map((x) => `${x.label} at ${x.address} (${x.clusterName})`),
		newlyRedev: newlyRedev.slice(0, 6).map((x) => `${x.label} at ${x.address} (${x.clusterName})`),
		newFilingsCount: newFilings.length,
		sampleNewFilings: newFilings.slice(0, 8).map((x) => `${x.label} (${x.sources?.join('+')}) at ${x.address}`),
		liveVerifiedTips: liveEvents.slice(0, 6).map((e) => `${e.kind}: ${e.label} at ${e.address}`),
		hotCorridors
	});

	const subjectParts = [];
	if (newlyReopened.length > 0) subjectParts.push(`${newlyReopened.length} reopened`);
	if (newlyRedev.length > 0) subjectParts.push(`${newlyRedev.length} demo/redev`);
	if (newFilings.length > 0) subjectParts.push(`+${newFilings.length} new filings`);
	if (liveEvents.length > 0) subjectParts.push(`${liveEvents.length} live updates`);
	const subject =
		subjectParts.length > 0
			? `NYC Storefront Pulse (${todayStr}): ${subjectParts.join(', ')}`
			: `NYC Storefront Pulse (${todayStr}): ${current.count} active post-DOF sites`;

	const renderListHtml = (title, items, badgeColor) => {
		if (items.length === 0) return '';
		const rows = items
			.slice(0, 12)
			.map(
				(x) => `
			<tr>
				<td style="padding:8px 0;border-bottom:1px solid #ecece8;">
					<a href="${escHtml(x.url)}" style="color:#111111;font-weight:600;text-decoration:none;font-size:14px;">${escHtml(x.label)}</a>
					<div style="font-size:12px;color:#666660;margin-top:2px;">
						${escHtml(x.address)} · ${escHtml(x.borough)} · ${escHtml(x.clusterName)}${x.detail ? ` — ${escHtml(x.detail)}` : ''}
					</div>
				</td>
				<td style="padding:8px 0 8px 12px;border-bottom:1px solid #ecece8;text-align:right;vertical-align:top;white-space:nowrap;">
					<a href="${escHtml(x.url)}" style="font-family:monospace;font-size:11px;color:${badgeColor};text-decoration:none;font-weight:700;">Open →</a>
				</td>
			</tr>`
			)
			.join('');
		return `
		<h2 style="font-family:monospace;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:${badgeColor};margin:24px 0 8px;">${escHtml(title)} (${items.length})</h2>
		<table style="width:100%;border-collapse:collapse;">${rows}</table>`;
	};

	const html = `
<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#f8f8f7;font-family:-apple-system,BlinkMacSystemFont,'Inter',sans-serif;color:#111111;">
	<div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e6e6e2;border-radius:10px;padding:26px 28px;">
		<div style="font-family:monospace;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#666660;">NYC Storefront Vacancy · Daily Pulse · ${escHtml(todayStr)}</div>
		<h1 style="font-size:21px;letter-spacing:-0.02em;margin:6px 0 12px;">Today’s NYC Ground-Floor Changes</h1>
		${editorsNote ? `<p style="font-size:14px;line-height:1.6;color:#222220;background:#f6f6f3;border-left:3px solid #111111;padding:10px 14px;border-radius:4px;margin:0 0 16px;">${escHtml(editorsNote)}</p>` : ''}
		<table style="width:100%;border-collapse:collapse;border-top:1px solid #e6e6e2;border-bottom:1px solid #e6e6e2;margin:12px 0;">
			<tr>
				<td style="padding:10px 0;"><strong style="font-family:monospace;font-size:18px;color:#0e7c4f;">${newlyReopened.length}</strong><div style="font-size:11px;color:#666660;">Reopened</div></td>
				<td style="padding:10px 0;"><strong style="font-family:monospace;font-size:18px;color:#475569;">${newlyRedev.length}</strong><div style="font-size:11px;color:#666660;">Demo / Redev</div></td>
				<td style="padding:10px 0;"><strong style="font-family:monospace;font-size:18px;color:#0d9488;">+${newFilings.length}</strong><div style="font-size:11px;color:#666660;">New Filings</div></td>
				<td style="padding:10px 0;"><strong style="font-family:monospace;font-size:18px;color:#111111;">${current.count}</strong><div style="font-size:11px;color:#666660;">Total Active</div></td>
			</tr>
		</table>
		${renderListHtml('Newly Confirmed Reopenings', newlyReopened, '#0e7c4f')}
		${renderListHtml('Demolitions & Redevelopment Sites', newlyRedev, '#475569')}
		${renderListHtml(
			'Verified Live Street Updates (24h)',
			liveEvents.map((e) => ({
				label: `${e.kind.toUpperCase()}: ${e.label}`,
				address: e.address,
				borough: e.borough,
				clusterName: 'Live tip',
				detail: e.note,
				url: e.href?.startsWith('http') ? e.href : `${SITE_URL}${e.href || '/pulse'}`
			})),
			'#0e7c4f'
		)}
		${renderListHtml('Top New Post-DOF Openings & Buildout Filings', newFilings, '#0f766e')}
		${
			hotCorridors.length > 0
				? `<p style="font-size:12px;color:#666660;margin-top:20px;"><strong>Most active corridors today:</strong> ${hotCorridors.map(([name, cnt]) => `${escHtml(name)} (${cnt})`).join(' · ')}</p>`
				: ''
		}
		<div style="margin-top:24px;padding-top:14px;border-top:1px solid #e6e6e2;font-family:monospace;font-size:11px;">
			<a href="${SITE_URL}/pulse" style="color:#111111;font-weight:700;text-decoration:none;">Explore full Live Pulse →</a>
			&nbsp;·&nbsp;
			<a href="${SITE_URL}/trends" style="color:#666660;text-decoration:none;">Citywide Trends</a>
			&nbsp;·&nbsp;
			<a href="${SITE_URL}" style="color:#666660;text-decoration:none;">NYC Map</a>
		</div>
	</div>
</body>
</html>`;

	const textLines = [
		subject,
		'',
		editorsNote || '',
		`Reopened: ${newlyReopened.length} | Demo/Redev: ${newlyRedev.length} | New filings: +${newFilings.length} | Live updates: ${liveEvents.length} | Total tracked: ${current.count}`,
		'',
		...newlyReopened.slice(0, 10).map((x) => `[REOPENED] ${x.label} — ${x.address} (${x.url})`),
		...newlyRedev.slice(0, 8).map((x) => `[DEMO/REDEV] ${x.label} — ${x.address} (${x.url})`),
		...newFilings.slice(0, 10).map((x) => `[NEW FILING] ${x.label} — ${x.address} (${x.url})`),
		'',
		`Full Live Pulse: ${SITE_URL}/pulse`
	];

	if (DRY_RUN) {
		console.log('\n--- DRY RUN DIGEST ---');
		console.log(textLines.filter(Boolean).join('\n'));
		return;
	}

	if (!RESEND_API_KEY || !DIGEST_EMAIL_TO) {
		console.log(
			'Skipping email send: set RESEND_API_KEY and DIGEST_EMAIL_TO in GitHub Actions secrets to activate daily emails.'
		);
		return;
	}

	const recipients = DIGEST_EMAIL_TO.split(',')
		.map((s) => s.trim())
		.filter(Boolean);

	const res = await fetch('https://api.resend.com/emails', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${RESEND_API_KEY}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			from: DIGEST_EMAIL_FROM,
			to: recipients,
			subject,
			html,
			text: textLines.join('\n')
		})
	});

	if (!res.ok) {
		const err = await res.text().catch(() => '');
		throw new Error(`Resend API error ${res.status}: ${err.slice(0, 200)}`);
	}
	const sent = await res.json();
	console.log(`Daily digest email sent to ${recipients.join(', ')} (id=${sent.id || 'ok'})`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
