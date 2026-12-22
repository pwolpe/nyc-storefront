#!/usr/bin/env node
/**
 * Builds a compact, verified NYC public culinary honors index (`static/data/nyc-dining-honors.json`)
 * from 100% free, non-paywalled official public sources:
 *   1. Michelin Guide NYC (guide.michelin.com — 3 Stars, 2 Stars, 1 Star, Bib Gourmand)
 *   2. James Beard Foundation NYC Award Winners (public announcements — 2022–2026 & America's Classics)
 *
 * Matches each honored restaurant to its exact NYC BBL, commercial cluster, and street segment
 * using our cluster shards + NYC tenants index (with NYC Planning GeoSearch fallback for honors
 * outside commercial clusters).
 */
import fs from 'node:fs';
import { foldTenantName, tenantNamesMatch } from '../src/lib/tenantStatus.js';

const NYC_BOUNDS = { minLat: 40.49, maxLat: 40.92, minLng: -74.26, maxLng: -73.7 };
const NYC_CITIES = new Set([
	'new york',
	'manhattan',
	'brooklyn',
	'queens',
	'bronx',
	'staten island',
	'astoria',
	'long island city',
	'flushing',
	'ridgewood',
	'jackson heights',
	'elmhurst',
	'woodside',
	'sunnyside',
	'forest hills',
	'bayside',
	'corona',
	'jamaica',
	'greenpoint',
	'williamsburg',
	'harlem',
	'riverdale'
]);

const MICHELIN_TIERS = [
	{
		slug: '3-stars-michelin',
		tier: '3-star',
		pinNames: new Set(['THREE_STARS']),
		distinctionRe: /\b3\s*star/i
	},
	{
		slug: '2-stars-michelin',
		tier: '2-star',
		pinNames: new Set(['TWO_STARS']),
		distinctionRe: /\b2\s*star/i
	},
	{
		slug: '1-star-michelin',
		tier: '1-star',
		pinNames: new Set(['ONE_STAR']),
		distinctionRe: /\b1\s*star/i
	},
	{
		slug: 'bib-gourmand',
		tier: 'bib-gourmand',
		pinNames: new Set(['BIB_GOURMAND']),
		distinctionRe: /\bbib\s*gourmand/i
	}
];

/**
 * Verified public James Beard Foundation NYC Award Winners (official JBF announcements).
 * Matched strictly to real NYC BBLs via our cluster/tenant index + NYC GeoSearch.
 */
const JAMES_BEARD_NYC_WINNERS = [
	{ name: 'Meju', address: '5-28 49th Ave', borough: 'Queens', award: '2026 Best Chef: NY State', year: 2026, cuisine: 'Korean' },
	{ name: 'Lei', address: '15 Doyers St', borough: 'Manhattan', award: '2026 Best New Restaurant', year: 2026, cuisine: 'Chinese Wine Bar' },
	{ name: 'Borgo', address: '124 E 27th St', borough: 'Manhattan', award: '2026 Beverage Service', year: 2026, cuisine: 'Italian' },
	{ name: 'Semma', address: '60 Greenwich Ave', borough: 'Manhattan', award: '2025 Best Chef: NY State', year: 2025, cuisine: 'South Indian' },
	{ name: 'Jungsik', address: '2 Harrison St', borough: 'Manhattan', award: '2025 Outstanding Chef', year: 2025, cuisine: 'Korean' },
	{ name: 'Atomix', address: '104 E 30th St', borough: 'Manhattan', award: '2025 Outstanding Hospitality', year: 2025, cuisine: 'Korean' },
	{ name: 'Frenchette', address: '241 W Broadway', borough: 'Manhattan', award: '2025 Outstanding Restaurateur', year: 2025, cuisine: 'French' },
	{ name: "Le Veau d'Or", address: '129 E 60th St', borough: 'Manhattan', award: '2025 Outstanding Restaurateur', year: 2025, cuisine: 'French' },
	{ name: 'Le Rock', address: '45 Rockefeller Plaza', borough: 'Manhattan', award: '2025 Outstanding Restaurateur', year: 2025, cuisine: 'French' },
	{ name: 'Superbueno', address: '13 1st Ave', borough: 'Manhattan', award: '2025 Cocktail Service', year: 2025, cuisine: 'Cocktail Bar' },
	{ name: 'Clover Hill', address: '20 Columbia Pl', borough: 'Brooklyn', award: '2024 Best Chef: NY State', year: 2024, cuisine: 'Contemporary' },
	{ name: "Sylvia's", address: '328 Malcolm X Blvd', borough: 'Manhattan', award: "2024 America's Classics", year: 2024, cuisine: 'Soul Food' },
	{ name: 'Dhamaka', address: '119 Delancey St', borough: 'Manhattan', award: '2022 Best Chef: NY State', year: 2022, cuisine: 'Indian' },
	{ name: 'The Four Horsemen', address: '295 Grand St', borough: 'Brooklyn', award: '2022 Outstanding Wine Program', year: 2022, cuisine: 'Wine Bar' },
	{ name: 'Wo Hop', address: '17 Mott St', borough: 'Manhattan', award: "2022 America's Classics", year: 2022, cuisine: 'Chinese' },
	{ name: 'Via Carota', address: '51 Grove St', borough: 'Manhattan', award: '2019 Best Chef: NYC', year: 2019, cuisine: 'Italian' },
	{ name: 'Balthazar', address: '80 Spring St', borough: 'Manhattan', award: '2019 Outstanding Restaurateur', year: 2019, cuisine: 'French Brasserie' },
	{ name: 'Le Bernardin', address: '155 W 51st St', borough: 'Manhattan', award: 'Outstanding Restaurant', year: 2018, cuisine: 'Seafood' },
	{ name: 'Gramercy Tavern', address: '42 E 20th St', borough: 'Manhattan', award: 'Outstanding Restaurant', year: 2008, cuisine: 'American' },
	{ name: "Nom Wah Tea Parlor", address: '13 Doyers St', borough: 'Manhattan', award: "America's Classics", year: 2016, cuisine: 'Dim Sum' }
];

function decodeHtml(s) {
	return String(s || '')
		.replace(/&amp;/g, '&')
		.replace(/&apos;|&#39;|&#x27;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&nbsp;/g, ' ')
		.replace(/&middot;/g, '·')
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/\s+/g, ' ')
		.trim();
}

function haversineM(lat1, lng1, lat2, lng2) {
	const dLat = (lat2 - lat1) * 111320;
	const dLng = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
	return Math.round(Math.hypot(dLat, dLng));
}

function parseMichelinCards(html, tierCfg) {
	const out = [];
	// Split on each restaurant card div
	const chunks = html.split(/<div class="card__menu\s+selection-card/);
	for (let i = 1; i < chunks.length; i++) {
		const chunk = chunks[i].slice(0, 20000);
		const pinName = chunk.match(/data-map-pin-name="([^"]+)"/)?.[1] || '';
		const distinction = chunk.match(/data-dtm-distinction="([^"]+)"/)?.[1] || '';
		// Strictly keep cards matching this tier (excludes "related" cards at page bottom)
		if (!tierCfg.pinNames.has(pinName) && !tierCfg.distinctionRe.test(distinction)) continue;

		const lat = parseFloat(chunk.match(/data-lat="([^"]+)"/)?.[1] || '');
		const lng = parseFloat(chunk.match(/data-lng="([^"]+)"/)?.[1] || '');
		if (
			!Number.isFinite(lat) ||
			!Number.isFinite(lng) ||
			lat < NYC_BOUNDS.minLat ||
			lat > NYC_BOUNDS.maxLat ||
			lng < NYC_BOUNDS.minLng ||
			lng > NYC_BOUNDS.maxLng
		) {
			continue;
		}

		const city = decodeHtml(chunk.match(/data-dtm-city="([^"]+)"/)?.[1] || '');
		const district = decodeHtml(chunk.match(/data-dtm-district="([^"]+)"/)?.[1] || '');
		if (city && !NYC_CITIES.has(city.toLowerCase()) && !NYC_CITIES.has(district.toLowerCase())) {
			continue;
		}

		const rawName =
			chunk.match(/data-restaurant-name="([^"]+)"/)?.[1] ||
			chunk.match(/<h3 class="card__menu-content--title[^"]*"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/)?.[1]?.replace(/<[^>]+>/g, '') ||
			'';
		const name = decodeHtml(rawName);
		if (!name || name.length < 2) continue;

		const slugId =
			chunk.match(/href="[^"]*restaurants\?id=([^"&]+)"/)?.[1] ||
			chunk.match(/href="\/us\/en\/new-york-state\/[^/]+\/restaurant\/([^"?#]+)"/)?.[1] ||
			'';
		const michelinUrl = slugId
			? `https://guide.michelin.com/us/en/new-york-state/new-york/restaurant/${slugId}`
			: 'https://guide.michelin.com/us/en/new-york-state/new-york/restaurants';

		const footerMatches = [...chunk.matchAll(/card__menu-footer--score[^>]*>([\s\S]*?)<\/div>/g)]
			.map((m) => decodeHtml(m[1].replace(/<[^>]+>/g, ' ')));
		let price = '';
		let cuisine = '';
		for (const fm of footerMatches) {
			const pm = fm.match(/^(\${1,4})\s*[·•-]\s*(.+)$/);
			if (pm) {
				price = pm[1];
				cuisine = pm[2].trim();
				break;
			}
		}

		const borough =
			/brooklyn/i.test(district) || /brooklyn/i.test(city)
				? 'Brooklyn'
				: /queens|astoria|long island city|flushing|ridgewood|woodside|sunnyside|jackson heights|elmhurst/i.test(`${district} ${city}`)
					? 'Queens'
					: /bronx/i.test(`${district} ${city}`)
						? 'Bronx'
						: /staten/i.test(`${district} ${city}`)
							? 'Staten Island'
							: 'Manhattan';

		out.push({
			name,
			lat: Math.round(lat * 1e6) / 1e6,
			lng: Math.round(lng * 1e6) / 1e6,
			borough,
			cuisine: cuisine || 'Restaurant',
			price: price || '',
			michelin: tierCfg.tier,
			michelinUrl
		});
	}
	return out;
}

async function fetchMichelinNyc() {
	const byKey = new Map();
	for (const tierCfg of MICHELIN_TIERS) {
		const baseUrl = `https://guide.michelin.com/us/en/new-york-state/new-york/restaurants/${tierCfg.slug}`;
		const res = await fetch(baseUrl, { signal: AbortSignal.timeout(15000) });
		if (!res.ok) {
			console.warn(`Michelin ${tierCfg.slug} returned HTTP ${res.status}`);
			continue;
		}
		const firstHtml = await res.text();
		const pageNums = [...firstHtml.matchAll(/\/page\/(\d+)/g)].map((m) => Number(m[1]));
		const maxPage = Math.min(8, pageNums.length ? Math.max(...pageNums) : 1);

		const htmls = [firstHtml];
		for (let p = 2; p <= maxPage; p++) {
			const pr = await fetch(`${baseUrl}/page/${p}`, { signal: AbortSignal.timeout(15000) });
			if (pr.ok) htmls.push(await pr.text());
		}

		let tierCount = 0;
		for (const html of htmls) {
			for (const item of parseMichelinCards(html, tierCfg)) {
				const k = `${foldTenantName(item.name)}:${Math.round(item.lat * 1000)}:${Math.round(item.lng * 1000)}`;
				if (!byKey.has(k)) {
					byKey.set(k, item);
					tierCount++;
				}
			}
		}
		console.log(`  Michelin ${tierCfg.tier}: ${tierCount} NYC restaurants (${maxPage} page${maxPage > 1 ? 's' : ''})`);
	}
	return [...byKey.values()];
}

// Build cluster storefront + tenant lookup for 0ms BBL/cluster matching
function loadClusterAndTenantLookup() {
	const clustersMeta = JSON.parse(fs.readFileSync('static/data/nyc-clusters.json', 'utf8'));
	const clusterById = new Map();
	for (const f of clustersMeta.clusters?.features || []) {
		clusterById.set(f.properties.id, f.properties);
	}

	const tenantsRaw = JSON.parse(fs.readFileSync('static/data/nyc-tenants-index.json', 'utf8'));
	const tenantsByBbl = tenantsRaw.byBbl || {};

	const locations = [];
	const byBbl = new Map();
	const shardFiles = fs.readdirSync('static/data/clusters').filter((f) => f.endsWith('.json'));
	for (const f of shardFiles) {
		const shard = JSON.parse(fs.readFileSync(`static/data/clusters/${f}`, 'utf8'));
		const cid = shard.cluster?.id;
		if (!cid || !shard.segmentDetails) continue;
		const cProps = clusterById.get(cid);
		for (const [sid, det] of Object.entries(shard.segmentDetails)) {
			for (const sf of det.storefronts || []) {
				const bbl = String(sf.bbl || '').split('.')[0].trim();
				if (!/^[1-5]\d{9}$/.test(bbl)) continue;
				const rec = {
					bbl,
					cid,
					sid,
					address: sf.address || det.streetName || '',
					borough: cProps?.borough || 'Manhattan',
					clusterName: cProps?.name || cid,
					lat: sf.lat,
					lng: sf.lng,
					tenants: (tenantsByBbl[bbl] || []).map((r) => r[0])
				};
				if (!byBbl.has(bbl)) {
					byBbl.set(bbl, rec);
					locations.push(rec);
				}
			}
		}
	}
	return { locations, byBbl };
}

function findNearestClusterContext(lat, lng, locations) {
	let best = null;
	let bestDist = Infinity;
	for (const loc of locations) {
		if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) continue;
		if (Math.abs(loc.lat - lat) > 0.015 || Math.abs(loc.lng - lng) > 0.02) continue;
		const d = haversineM(lat, lng, loc.lat, loc.lng);
		if (d < bestDist) {
			bestDist = d;
			best = loc;
		}
	}
	return bestDist <= 1200 ? best : null;
}

function cleanDisplayAddress(raw) {
	const s = String(raw || '').trim().replace(/\s+/g, ' ');
	if (!s) return '';
	// Fix duplicated street names like "60 Greenwich Ave Greenwich Ave"
	return s.replace(/^(\d+[A-Z]?(?:-\d+)?\s+)(.+?)\s+\2$/i, '$1$2');
}

function matchClusterLocation(name, lat, lng, locations) {
	let bestNameMatch = null;
	let bestNameDist = Infinity;

	for (const loc of locations) {
		if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) continue;
		if (Math.abs(loc.lat - lat) > 0.0025 || Math.abs(loc.lng - lng) > 0.003) continue;
		const d = haversineM(lat, lng, loc.lat, loc.lng);
		if (d <= 150 && loc.tenants.some((t) => tenantNamesMatch(t, name))) {
			if (d < bestNameDist) {
				bestNameDist = d;
				bestNameMatch = loc;
			}
		}
	}
	return bestNameMatch;
}

async function geocodeAddressToNyc(address, borough) {
	try {
		const q = `${address}, ${borough}, NY`;
		const url = `https://geosearch.planninglabs.nyc/v2/search?text=${encodeURIComponent(q)}&size=1`;
		const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return null;
		const data = await res.json();
		const feat = data.features?.[0];
		const coords = feat?.geometry?.coordinates;
		const bbl = String(feat?.properties?.addendum?.pad?.bbl || '').replace(/\D/g, '');
		if (!coords || coords.length < 2) return null;
		return { lng: coords[0], lat: coords[1], bbl: /^[1-5]\d{9}$/.test(bbl) ? bbl : '' };
	} catch {
		return null;
	}
}

async function reverseGeocodeBbl(lat, lng) {
	try {
		const url = `https://geosearch.planninglabs.nyc/v2/reverse?point.lat=${lat}&point.lon=${lng}&size=1`;
		const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return null;
		const data = await res.json();
		const feat = data.features?.[0];
		const bbl = String(feat?.properties?.addendum?.pad?.bbl || '').replace(/\D/g, '');
		const name = feat?.properties?.name || '';
		return { bbl: /^[1-5]\d{9}$/.test(bbl) ? bbl : '', address: name };
	} catch {
		return null;
	}
}

async function main() {
	console.log('Loading NYC cluster & tenant lookup...');
	const { locations, byBbl } = loadClusterAndTenantLookup();
	console.log(`  indexed ${locations.length} commercial BBLs across cluster shards.`);

	console.log('Fetching official Michelin Guide NYC (3-Star, 2-Star, 1-Star, Bib Gourmand)...');
	const michelinItems = await fetchMichelinNyc();

	const merged = [];
	const byFoldedAndLoc = new Map();

	// 1. Match Michelin restaurants to NYC BBLs + clusters
	for (const m of michelinItems) {
		let loc = matchClusterLocation(m.name, m.lat, m.lng, locations);
		let bbl = loc?.bbl || '';
		let address = loc?.address || '';
		if (!bbl) {
			const rev = await reverseGeocodeBbl(m.lat, m.lng);
			if (rev?.bbl) {
				bbl = rev.bbl;
				address = rev.address || '';
				loc = byBbl.get(bbl) || null;
			}
		}
		if (!bbl) continue;
		const fallbackCtx = !loc ? findNearestClusterContext(m.lat, m.lng, locations) : null;

		const item = {
			name: m.name,
			bbl,
			cid: loc?.cid || fallbackCtx?.cid || '',
			sid: loc?.sid || fallbackCtx?.sid || '',
			address: cleanDisplayAddress(loc?.address || address || ''),
			borough: loc?.borough || m.borough,
			clusterName: loc?.clusterName || fallbackCtx?.clusterName || m.borough,
			lat: m.lat,
			lng: m.lng,
			cuisine: m.cuisine,
			price: m.price,
			michelin: m.michelin,
			michelinUrl: m.michelinUrl,
			jamesBeard: null,
			jamesBeardYear: null,
			jamesBeardUrl: null
		};
		merged.push(item);
		byFoldedAndLoc.set(foldTenantName(m.name), item);
	}

	// 2. Merge James Beard NYC winners (enriches existing Michelin entries or adds standalone JBF winners!)
	console.log(`Matching ${JAMES_BEARD_NYC_WINNERS.length} James Beard NYC winners...`);
	for (const jb of JAMES_BEARD_NYC_WINNERS) {
		const existing = merged.find((x) => tenantNamesMatch(x.name, jb.name));
		if (existing) {
			existing.jamesBeard = jb.award;
			existing.jamesBeardYear = jb.year;
			existing.jamesBeardUrl = 'https://www.jamesbeard.org/awards';
			continue;
		}
		const geo = await geocodeAddressToNyc(jb.address, jb.borough);
		if (!geo) continue;
		const loc = (geo.bbl ? byBbl.get(geo.bbl) : null) || matchClusterLocation(jb.name, geo.lat, geo.lng, locations);
		const bbl = loc?.bbl || geo.bbl;
		if (!bbl) continue;
		const fallbackCtx = !loc ? findNearestClusterContext(geo.lat, geo.lng, locations) : null;
		merged.push({
			name: jb.name,
			bbl,
			cid: loc?.cid || fallbackCtx?.cid || '',
			sid: loc?.sid || fallbackCtx?.sid || '',
			address: cleanDisplayAddress(loc?.address || jb.address),
			borough: loc?.borough || jb.borough,
			clusterName: loc?.clusterName || fallbackCtx?.clusterName || jb.borough,
			lat: Math.round(geo.lat * 1e6) / 1e6,
			lng: Math.round(geo.lng * 1e6) / 1e6,
			cuisine: jb.cuisine,
			price: '',
			michelin: null,
			michelinUrl: null,
			jamesBeard: jb.award,
			jamesBeardYear: jb.year,
			jamesBeardUrl: 'https://www.jamesbeard.org/awards'
		});
	}

	const tierRank = { '3-star': 4, '2-star': 3, '1-star': 2, 'bib-gourmand': 1 };
	merged.sort(
		(a, b) =>
			(tierRank[b.michelin] || 0) - (tierRank[a.michelin] || 0) ||
			(b.jamesBeardYear || 0) - (a.jamesBeardYear || 0) ||
			a.name.localeCompare(b.name)
	);

	// Compact byBbl map for 0ms lookup on building pages
	const outByBbl = {};
	for (const it of merged) {
		if (!outByBbl[it.bbl]) outByBbl[it.bbl] = [];
		outByBbl[it.bbl].push({
			name: it.name,
			michelin: it.michelin,
			michelinUrl: it.michelinUrl,
			jamesBeard: it.jamesBeard,
			jamesBeardYear: it.jamesBeardYear,
			jamesBeardUrl: it.jamesBeardUrl,
			cuisine: it.cuisine,
			price: it.price
		});
	}

	const michelinCount = merged.filter((x) => x.michelin).length;
	const jbCount = merged.filter((x) => x.jamesBeard).length;
	const inClusterCount = merged.filter((x) => x.cid && x.sid).length;

	const outPath = 'static/data/nyc-dining-honors.json';
	fs.writeFileSync(
		outPath,
		JSON.stringify({
			syncedAt: new Date().toISOString(),
			total: merged.length,
			michelinCount,
			jamesBeardCount: jbCount,
			inClusterCount,
			items: merged,
			byBbl: outByBbl
		})
	);
	const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
	console.log(
		`Wrote ${outPath}: ${merged.length} NYC honored restaurants (${michelinCount} Michelin, ${jbCount} James Beard; ${inClusterCount} inside commercial clusters, ${sizeKb} KB).`
	);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
