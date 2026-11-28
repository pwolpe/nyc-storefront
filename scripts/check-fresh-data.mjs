#!/usr/bin/env node
/**
 * Lightweight daily freshness probe (<3s, no heavy downloads).
 *
 * Checks:
 *  1. NYC Comptroller Google Sheet (latest quarter, total storefronts, vacant storefronts)
 *     + ArcGIS NTA reporting_date
 *  2. NYC DOF 92iy-9c3n (latest full Annual RPIE reporting_year with >= 40,000 geocoded rows)
 *
 * Compares live values against the bundled static/data/ JSONs (or an optional
 * --baseline-dir / --baseline-ref such as an already-open auto/data-refresh PR branch
 * so you never get duplicate PRs or repeat emails while reviewing an open PR).
 *
 * Writes GitHub Actions outputs to $GITHUB_OUTPUT when present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { detectDofYears } from './dof-years.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'static', 'data');

const SHEET_XLSX_URL =
	'https://docs.google.com/spreadsheets/d/1hul6428-S1Azg5hmCc-xFyZSIqsyQZ-CT1tobN8qDbI/export?format=xlsx';
const ARCGIS_CHECK_URL =
	'https://services2.arcgis.com/ZpsvDOsGv97WuKRh/arcgis/rest/services/nta_quarterly_gdf/FeatureServer/0/query?where=1%3D1&outFields=quarter,reporting_date&returnGeometry=false&resultRecordCount=1&f=json';

function readJsonFromRef(gitRef, relPath) {
	if (!gitRef) {
		return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
	}
	const txt = execSync(`git show ${gitRef}:${relPath}`, {
		cwd: ROOT,
		maxBuffer: 20 * 1024 * 1024
	}).toString('utf8');
	return JSON.parse(txt);
}

async function fetchLiveComptrollerHeadline() {
	const [sheetRes, arcRes] = await Promise.all([fetch(SHEET_XLSX_URL), fetch(ARCGIS_CHECK_URL)]);
	if (!sheetRes.ok) throw new Error(`Comptroller sheet HTTP ${sheetRes.status}`);
	const buf = Buffer.from(await sheetRes.arrayBuffer());
	const tmpXlsx = '/tmp/check_comptroller.xlsx';
	fs.writeFileSync(tmpXlsx, buf);

	const py = `
import json, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(${JSON.stringify(tmpXlsx)}) as z:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    sheets = [s.attrib.get("name") for s in wb.findall(".//m:sheet", ns)]
    ss = []
    if "xl/sharedStrings.xml" in z.namelist():
        sst = ET.fromstring(z.read("xl/sharedStrings.xml"))
        ss = ["".join(t.text or "" for t in si.findall(".//m:t", ns)) for si in sst.findall(".//m:si", ns)]
    idx = sheets.index("General_rates") + 1
    root = ET.fromstring(z.read(f"xl/worksheets/sheet{idx}.xml"))
    rows = []
    for r in root.findall(".//m:row", ns):
        rm = {}
        mx = 0
        for c in r.findall("m:c", ns):
            ref = c.attrib.get("r", "")
            col = "".join(ch for ch in ref if ch.isalpha())
            ci = 0
            for ch in col:
                ci = ci * 26 + (ord(ch.upper()) - ord('A') + 1)
            ci -= 1
            mx = max(mx, ci)
            t = c.attrib.get("t")
            v = c.find("m:v", ns)
            val = "" if v is None else (ss[int(v.text)] if t == "s" else v.text)
            rm[ci] = val
        rows.append([rm.get(k, "") for k in range(mx + 1)])
    print(json.dumps(rows))
`;
	const rows = JSON.parse(execSync(`python3 -c '${py.replace(/'/g, "'\\''")}'`).toString('utf8'));
	const qRows = rows.slice(1).filter((r) => r[0] && /^\d{4}\s+Q\d/.test(String(r[0])));
	if (qRows.length === 0) throw new Error('No quarterly rows found in Comptroller General_rates');
	const last = qRows[qRows.length - 1];
	const total = Math.round(Number(last[5]) || 0);
	const vacant = Math.round(Number(last[6]) || 0);
	const rate = Number(last[1]) || (total > 0 ? vacant / total : 0);

	let arcgisQuarter = null;
	if (arcRes.ok) {
		const arcJson = await arcRes.json();
		arcgisQuarter = arcJson.features?.[0]?.attributes?.quarter || null;
	}

	return {
		quarter: String(last[0]).trim(),
		arcgisQuarter,
		total,
		vacant,
		rate: Math.round(rate * 100000) / 100000
	};
}

function writeGhOutputs(outputs) {
	const outPath = process.env.GITHUB_OUTPUT;
	if (!outPath) return;
	const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v).replace(/\r?\n/g, ' ')}`);
	fs.appendFileSync(outPath, lines.join('\n') + '\n');
}

async function main() {
	const refArgIdx = process.argv.indexOf('--baseline-ref');
	const baselineRef = refArgIdx !== -1 ? process.argv[refArgIdx + 1] : null;
	const force = process.argv.includes('--force');

	const curComp = readJsonFromRef(baselineRef, 'static/data/comptroller-summary.json');
	const curClusters = readJsonFromRef(baselineRef, 'static/data/nyc-clusters.json');

	const curQuarter = curComp.latestQuarter || curComp.headline?.quarter || '';
	const curCompTotal = curComp.headline?.totalStorefronts ?? 0;
	const curCompVacant = curComp.headline?.vacantStorefronts ?? 0;

	const curDofYear =
		curClusters.meta?.latestDofYear ??
		curClusters.meta?.dofHistory?.[curClusters.meta.dofHistory.length - 1]?.year ??
		2025;

	const [liveComp, liveDof] = await Promise.all([fetchLiveComptrollerHeadline(), detectDofYears()]);

	const comptrollerChanged =
		liveComp.quarter !== curQuarter ||
		liveComp.total !== curCompTotal ||
		liveComp.vacant !== curCompVacant;

	const dofChanged = liveDof.latestYear > curDofYear;
	const hasUpdates = force || comptrollerChanged || dofChanged;

	const titleParts = [];
	if (comptrollerChanged) titleParts.push(`Comptroller ${liveComp.quarter}`);
	if (dofChanged) titleParts.push(`DOF ${liveDof.latestYear}`);
	if (titleParts.length === 0) titleParts.push(`Comptroller ${liveComp.quarter} & DOF ${liveDof.latestYear}`);
	const prTitle = `Data refresh: ${titleParts.join(' + ')}`;

	const summary = {
		baselineRef: baselineRef || 'HEAD',
		hasUpdates,
		comptrollerChanged,
		dofChanged,
		prTitle,
		comptroller: {
			current: { quarter: curQuarter, total: curCompTotal, vacant: curCompVacant },
			live: liveComp
		},
		dof: {
			currentYear: curDofYear,
			liveYear: liveDof.latestYear,
			liveRawCount: liveDof.latestRawCount
		}
	};

	console.log(JSON.stringify(summary, null, 2));

	writeGhOutputs({
		has_updates: hasUpdates,
		comptroller_changed: comptrollerChanged,
		dof_changed: dofChanged,
		cur_quarter: curQuarter,
		live_quarter: liveComp.quarter,
		cur_dof_year: curDofYear,
		live_dof_year: liveDof.latestYear,
		pr_title: prTitle
	});
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
