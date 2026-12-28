/**
 * Pure deterministic parsers for commercial retail directory feeds (LoopNet paginated
 * retail-for-lease directories, direct brokerage pages like RIPCO) and longitudinal
 * listing history / price-drop tracking.
 *
 * Zero external dependencies — shared between `scripts/build-listings-index.mjs`
 * and unit tests (`tests/context-listings.test.mjs`).
 */

export function decodeHtmlEntities(raw) {
	if (!raw) return '';
	return String(raw)
		.replace(/&quot;/g, '"')
		.replace(/&#x27;|&#39;|&apos;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&nbsp;/g, ' ')
		.replace(/&ndash;|&mdash;/g, '-')
		.replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
			const code = parseInt(hex, 16);
			return Number.isFinite(code) ? String.fromCharCode(code) : '';
		})
		.replace(/&#(\d+);/g, (_m, dec) => {
			const code = parseInt(dec, 10);
			return Number.isFinite(code) ? String.fromCharCode(code) : '';
		});
}

function stripTags(html) {
	return decodeHtmlEntities(
		String(html || '')
			.replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
			.replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
			.replace(/<[^>]+>/g, ' ')
	)
		.replace(/\s+/g, ' ')
		.trim();
}

function readAttr(tagHtml, attrName) {
	const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
	const m = tagHtml.match(re);
	return m ? decodeHtmlEntities(m[1]).trim() : '';
}

function normalizeCostarHighResUrl(rawUrl, srcset = '') {
	const candidate = srcset || rawUrl || '';
	const match117 = candidate.match(/https?:\/\/images\d*\.loopnet\.co(?:m|\.uk)\/i2\/[^"'\s,<>]+\/117\/image\.(?:jpe?g|png|webp)/i);
	if (match117) return match117[0];
	const match116 = candidate.match(/https?:\/\/images\d*\.loopnet\.co(?:m|\.uk)\/i2\/[^"'\s,<>]+\/(?:116|118|115)\/image\.(?:jpe?g|png|webp)/i);
	if (match116) return match116[0];
	return rawUrl || '';
}

function extractLoopNetCardPhotos(cardHtml) {
	const out = [];
	const seenHashes = new Set();

	const pushPhoto = (rawUrl, srcset, alt) => {
		const url = normalizeCostarHighResUrl(rawUrl, srcset);
		if (!url || !/^https?:\/\//i.test(url)) return;
		const hashMatch = url.match(/\/i2\/([^/]+)\/(?:112|114|115|116|117|118)\//i);
		if (!hashMatch) return;
		const hash = hashMatch[1].toLowerCase();
		if (seenHashes.has(hash)) return;
		if (/avatar|agent|broker|logo|aerial|map/i.test(alt || '') && out.length >= 2) {
			// Still allow aerials/plans later if few photos exist; skip agent/logo always
			if (/avatar|agent|broker|logo/i.test(alt || '')) return;
		}
		seenHashes.add(hash);
		const cleanAlt = (alt || '')
			.replace(/^[^-–]+[-–]\s*(?:Retail|Commercial|Multiple\s+Space\s+Uses)\s+for\s+Lease\s*[-–]\s*/i, '')
			.replace(/\s+/g, ' ')
			.trim();
		out.push({
			url,
			alt: (cleanAlt || `Listing photo ${out.length + 1}`).slice(0, 100)
		});
	};

	// 1. Primary visible slide(s)
	const imgRe = /<img\b[^>]*class="[^"]*embla__slide__img[^"]*"[^>]*>/gi;
	let im;
	while ((im = imgRe.exec(cardHtml)) !== null) {
		const tag = im[0];
		pushPhoto(readAttr(tag, 'src'), readAttr(tag, 'srcset'), readAttr(tag, 'alt'));
		if (out.length >= 6) return out;
	}

	// 2. Deferred carousel JSON array
	const deferredRaw = readAttr(cardHtml, 'data-carousel-deferred');
	if (deferredRaw) {
		try {
			const arr = JSON.parse(deferredRaw);
			if (Array.isArray(arr)) {
				for (const item of arr) {
					if (!item || typeof item !== 'object') continue;
					pushPhoto(item.s || item.url || '', item.ss || '', item.a || item.alt || '');
					if (out.length >= 6) break;
				}
			}
		} catch {
			// Fallback regex on raw string
			const urlRe = /https?:\/\/images\d*\.loopnet\.co(?:m|\.uk)\/i2\/[^"'\s\\<>]+\/(?:117|116|115)\/image\.(?:jpe?g|png|webp)/gi;
			let um;
			while ((um = urlRe.exec(deferredRaw)) !== null) {
				pushPhoto(um[0], '', '');
				if (out.length >= 6) break;
			}
		}
	}

	return out;
}

export function extractRentFromCardText(text) {
	if (!text) return null;
	// Range PSF: "$90.00 - $105.00 SF/YR" or "$42 - $55 /SF/YR"
	const psfRange = text.match(
		/\$\s?(\d{2,4}(?:\.\d{1,2})?)\s*[-–]\s*\$?\s?(\d{2,4}(?:\.\d{1,2})?)\s*(?:\/\s*)?(?:SF\/YR|SF\s*\/\s*YR|\/SF|PSF)\b/i
	);
	if (psfRange) {
		const lo = Math.round(Number(psfRange[1]));
		const hi = Math.round(Number(psfRange[2]));
		if (lo >= 15 && hi <= 2500 && lo <= hi) {
			return lo === hi ? `$${lo}/SF` : `$${lo}–$${hi}/SF`;
		}
	}
	// Single PSF: "$42.00 SF/YR" or "$85/SF/YR"
	const psfSingle = text.match(/\$\s?(\d{2,4}(?:\.\d{1,2})?)\s*(?:\/\s*)?(?:SF\/YR|SF\s*\/\s*YR|\/SF|PSF|per\s+sq\.?\s*ft)\b/i);
	if (psfSingle) {
		const amt = Math.round(Number(psfSingle[1]));
		if (amt >= 15 && amt <= 2500) return `$${amt}/SF`;
	}
	// Monthly: "$12,500/MO" or "$12,500 /MO" or "$12,500/month"
	const monthly = text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{4,6})\s*(?:\/\s*mo(?:nth)?|per\s+month|monthly)\b/i);
	if (monthly) {
		const amt = Number(monthly[1].replace(/,/g, ''));
		if (amt >= 1200 && amt <= 500000) return `$${Math.round(amt).toLocaleString('en-US')}/mo`;
	}
	// Annual: "$180,000/YR"
	const annual = text.match(/\$\s?(\d{2,3}(?:,\d{3})+)\s*(?:\/\s*yr|\/\s*year|per\s+year|annually)\b/i);
	if (annual) {
		const amt = Number(annual[1].replace(/,/g, ''));
		if (amt >= 15000 && amt <= 6000000) return `$${Math.round(amt).toLocaleString('en-US')}/yr`;
	}
	return null;
}

export function extractSqftFromCardText(text) {
	if (!text) return null;
	// Prefer explicit available retail SF ranges like "1,200 - 3,500 SF" or "2,400 SF Retail Available"
	const m = text.match(/\b(\d{1,3}(?:,\d{3})+|\d{3,5})(?:\s*[-–]\s*(?:\d{1,3}(?:,\d{3})+|\d{3,5}))?\s*(?:SF|sq\.?\s*ft\.?)\b/i);
	if (!m) return null;
	const val = Number(m[1].replace(/,/g, ''));
	if (!Number.isFinite(val) || val < 150 || val > 150000) return null;
	return val;
}

/**
 * Parses a LoopNet retail-for-lease directory HTML page (`/search/retail-space/{borough}-ny/for-lease/{page}/`)
 * into structured listing card candidates (typically ~40 cards per page, 0 LLM credits).
 */
export function parseLoopNetDirectoryHtml(html, defaultBoroCode = null) {
	if (!html || typeof html !== 'string') return [];
	const articles = html.match(/<article\b[^>]*class="[^"]*placard[^"]*"[\s\S]*?<\/article>/gi) || [];
	const out = [];
	const seenIds = new Set();

	for (const cardHtml of articles) {
		const openTagEnd = cardHtml.indexOf('>');
		const openTag = openTagEnd > 0 ? cardHtml.slice(0, openTagEnd + 1) : '';
		const listingId = readAttr(openTag, 'data-listing-id') || readAttr(openTag, 'data-lk');
		const txType = readAttr(openTag, 'data-automation-transaction-type');
		if (txType && !/ForLease|Both/i.test(txType)) continue;

		const linkMatch = cardHtml.match(/<a\b[^>]*class="[^"]*placard-link[^"]*"[^>]*>/i)
			|| cardHtml.match(/<a\b[^>]*href="(https?:\/\/www\.loopnet\.com\/Listing\/[^"]+)"[^>]*>/i);
		if (!linkMatch) continue;
		const linkTag = linkMatch[0];
		const rawHref = readAttr(linkTag, 'href');
		if (!rawHref || !/\/Listing\//i.test(rawHref)) continue;
		const url = rawHref.startsWith('http') ? rawHref : `https://www.loopnet.com${rawHref}`;
		const idKey = listingId || url.toLowerCase();
		if (seenIds.has(idKey)) continue;
		seenIds.add(idKey);

		const shareTitle = readAttr(openTag, 'data-share-title');
		const linkTitle = readAttr(linkTag, 'title');
		const postalCode = readAttr(openTag, 'data-automation-postal-code');
		const city = readAttr(openTag, 'data-automation-city');
		const propType = readAttr(openTag, 'data-automation-property-type');
		const listingType = readAttr(openTag, 'data-automation-listing-type');

		// Filter out pure non-retail industrial/office/land cards unless the card explicitly says Retail/Storefront/ShoppingCenter
		const typeSignal = `${propType} ${listingType} ${linkTitle} ${shareTitle}`;
		const hasRetailHint = /\b(?:retail|storefront|shopping\s*center|restaurant|cafe|ground\s*floor|commercial\s+space)\b/i.test(
			typeSignal
		);
		if (
			/^(?:Industrial|Office|Multifamily|Land|Hospitality|HealthCare|Specialty)$/i.test(propType) &&
			!hasRetailHint
		) {
			continue;
		}

		const plainText = stripTags(cardHtml);
		// Skip cards explicitly marked office-only with no retail mention
		if (/\boffice\s+for\s+lease\b/i.test(linkTitle) && !/\bretail\b/i.test(linkTitle)) continue;

		const askingRent = extractRentFromCardText(plainText);
		const sqft = extractSqftFromCardText(plainText);
		const photos = extractLoopNetCardPhotos(cardHtml);

		// Extract candidate address string from shareTitle ("Property Name | 123 Main St, New York, NY 10001") or linkTitle
		let addressText = '';
		if (shareTitle) {
			const parts = shareTitle.split('|').map((s) => s.trim()).filter(Boolean);
			addressText = parts.find((p) => /^\d+/.test(p)) || parts[parts.length - 1] || shareTitle;
		} else if (linkTitle) {
			addressText = linkTitle.replace(/^More\s+details\s+for\s+/i, '').trim();
		}

		// Clean short snippet from card data
		const snippetBits = [];
		if (sqft) snippetBits.push(`${sqft.toLocaleString('en-US')} SF retail space`);
		if (askingRent) snippetBits.push(`asking ${askingRent}`);
		const spacesMatch = plainText.match(/\b(\d+)\s+(?:Retail\s+)?Spaces?\s+Available\b/i);
		if (spacesMatch) snippetBits.push(`${spacesMatch[1]} retail spaces available`);
		if (shareTitle && shareTitle.includes('|')) {
			const labelPart = shareTitle.split('|')[0].trim();
			if (labelPart && !/^\d+\s/.test(labelPart) && labelPart.length <= 60) {
				snippetBits.unshift(labelPart);
			}
		}

		out.push({
			listingId: listingId || null,
			url,
			shareTitle,
			linkTitle,
			addressText,
			city,
			postalCode,
			boroCode: defaultBoroCode,
			askingRent,
			sqft,
			broker: 'LoopNet',
			photos,
			snippet: snippetBits.join(' · ').slice(0, 200)
		});
	}

	return out;
}

/**
 * Parses a direct RIPCO NYC retail property page (fetched directly for 0 Context.dev credits).
 */
export function parseRipcoListingHtml(html, url) {
	if (!html || typeof html !== 'string' || html.length < 120) return null;
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	const ogImgMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/i)
		|| html.match(/<meta[^>]+content=["'](https?:\/\/[^"']+)["'][^>]+property=["']og:image["']/i);
	const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
		|| html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);

	const title = stripTags(titleMatch ? titleMatch[1] : '');
	const h1 = stripTags(h1Match ? h1Match[1] : '');
	const metaDesc = decodeHtmlEntities(descMatch ? descMatch[1] : '').trim();
	const bodyText = stripTags(html).slice(0, 12000);

	// Skip leased / off-market pages
	if (/\b(?:100%\s+leased|fully\s+leased|no\s+longer\s+available|off[- ]market)\b/i.test(`${title} ${h1} ${metaDesc}`)) {
		return null;
	}
	// Require NYC ZIP or explicit NYC borough mention in page text/URL so NJ/LI/CT properties never leak in
	const combinedLoc = `${url} ${title} ${h1} ${metaDesc} ${bodyText.slice(0, 3500)}`;
	const hasNycZip = /\b(10[0-4]\d\d|11[1-46]\d\d)\b/.test(combinedLoc);
	const hasNycBoro = /\b(?:new\s+york,\s*ny|manhattan|brooklyn|queens|bronx|staten\s+island|astoria|flushing|long\s+island\s+city|williamsburg|greenpoint|park\s+slope|bushwick|harlem|soho|chelsea|tribeca|midtown|flatiron|west\s+village|east\s+village|lower\s+east\s+side)\b/i.test(
		combinedLoc
	);
	if (!hasNycZip && !hasNycBoro) return null;
	// Reject explicit suburban states if no NYC zip
	if (!hasNycZip && /\b(?:new\s+jersey|,\s*nj\b|connecticut|,\s*ct\b|florida|,\s*fl\b|long\s+island|nassau|suffolk|westchester|white\s+plains|yonkers|new\s+rochelle)\b/i.test(`${title} ${h1} ${metaDesc}`)) {
		return null;
	}

	const askingRent = extractRentFromCardText(bodyText);
	const sqft = extractSqftFromCardText(bodyText);
	const photos = [];
	if (ogImgMatch && ogImgMatch[1] && !/logo|icon|placeholder|favicon/i.test(ogImgMatch[1])) {
		photos.push({ url: ogImgMatch[1], alt: h1 || title || 'RIPCO listing photo' });
	}

	return {
		url,
		title: (h1 || title || 'RIPCO Retail Listing').slice(0, 140),
		addressText: `${h1} ${title} ${metaDesc}`.trim(),
		askingRent,
		sqft,
		broker: 'RIPCO',
		photos,
		snippet: (metaDesc || `${h1 || title}${sqft ? ` · ${sqft.toLocaleString('en-US')} SF` : ''}`).slice(0, 200)
	};
}

/**
 * Parses a direct Friedland Properties NYC retail listing page (0 Context.dev credits).
 */
export function parseFriedlandListingHtml(html, url) {
	if (!html || typeof html !== 'string' || html.length < 120) return null;
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	const ogImgMatch =
		html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/i) ||
		html.match(/<meta[^>]+content=["'](https?:\/\/[^"']+)["'][^>]+property=["']og:image["']/i);
	const descMatch =
		html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
		html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);

	const title = stripTags(titleMatch ? titleMatch[1] : '');
	const h1 = stripTags(h1Match ? h1Match[1] : '');
	const metaDesc = decodeHtmlEntities(descMatch ? descMatch[1] : '').trim();
	const bodyText = stripTags(html).slice(0, 10000);

	if (/\b(?:100%\s+leased|fully\s+leased|no\s+available|sold|off[- ]market)\b/i.test(`${title} ${h1} ${metaDesc}`)) {
		return null;
	}
	// Require availability / retail signal so portfolio showcase pages with no open space are skipped
	if (!/\b(?:available|for\s+lease|retail|storefront|ground\s*floor|sq\.?\s*ft|sf)\b/i.test(`${title} ${h1} ${bodyText.slice(0, 3500)}`)) {
		return null;
	}
	const askingRent = extractRentFromCardText(bodyText);
	const sqft = extractSqftFromCardText(bodyText);
	const photos = [];
	if (ogImgMatch && ogImgMatch[1] && !/logo|icon|placeholder|favicon/i.test(ogImgMatch[1])) {
		photos.push({ url: ogImgMatch[1], alt: h1 || title || 'Friedland Properties listing photo' });
	}
	return {
		url,
		title: (h1 || title || 'Friedland Properties Retail').slice(0, 140),
		addressText: `${h1} ${title} ${metaDesc}`.trim(),
		askingRent,
		sqft,
		broker: 'Friedland Properties',
		photos,
		snippet: (metaDesc || `${h1 || title}${sqft ? ` · ${sqft.toLocaleString('en-US')} SF` : ''}`).slice(0, 200)
	};
}

/**
 * Strict deterministic parser for direct NYC retail broker/landlord property pages
 * (Commercial Acquisitions, Verada Retail, Thor Equities, Empire State Realty Trust, etc.)
 * fetched directly from sitemaps for 0 Context.dev credits.
 */
export function parseDirectBrokerListingHtml(html, url, brokerLabel) {
	if (!html || typeof html !== 'string' || html.length < 120) return null;
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	const ogImgMatch =
		html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/i) ||
		html.match(/<meta[^>]+content=["'](https?:\/\/[^"']+)["'][^>]+property=["']og:image["']/i);
	const descMatch =
		html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
		html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);

	const title = stripTags(titleMatch ? titleMatch[1] : '');
	const h1 = stripTags(h1Match ? h1Match[1] : '');
	const metaDesc = decodeHtmlEntities(descMatch ? descMatch[1] : '').trim();
	const bodyText = stripTags(html).slice(0, 10000);
	const headText = `${url} ${title} ${h1} ${metaDesc}`;
	const sampleText = `${headText} ${bodyText.slice(0, 3500)}`;

	// Reject leased, sold, off-market, for-sale / development sites, industrial-only, multifamily-only, or pure office/upper-floor pages
	if (
		/\b(?:100%\s+leased|fully\s+leased|recently\s+leased|no\s+longer\s+available|off[- ]market|for\s+sale\b|development\s+site|investment\s+sale|building\s+for\s+sale|sold\b)\b/i.test(headText) ||
		/(?:[-—–|]\s*leased\b|\bstatus\s*:\s*leased\b|\bleased\s+to\b)/i.test(sampleText)
	) {
		return null;
	}
	if (
		/\b(?:office\s+space\s+for\s+lease|community\s+facility\s*\/?\s*office|medical\s+office\s+for\s+lease|warehouse\s+for\s+lease|industrial\s+space|second\s*(?:&|and)\s*third\s+floor|(?:2nd|3rd|4th|5th)\s+floor\s+(?:office|retail|space))\b/i.test(
			`${title} ${h1}`
		) &&
		!/\b(?:ground\s*floor|storefront)\b/i.test(`${title} ${h1}`)
	) {
		return null;
	}
	if (/(?:-industrial-space|-multifamily|-office-space|\/residential\/|\/office\/)/i.test(url)) {
		if (!/\b(?:retail|storefront|ground\s*floor)\b/i.test(sampleText)) return null;
	}
	const hasGroundRetail = /\b(?:retail|storefront|ground\s*floor|street\s*level|restaurant|cafe|food\s+use|commercial\s+space)\b/i.test(
		sampleText
	);
	if (!hasGroundRetail) return null;
	if (
		/\b(?:(?:2nd|3rd|4th|5th|6th|\d{2}th)\s+floor\s+office|office\s+for\s+lease\s+on\s+the\s+(?:2nd|3rd|4th|5th))\b/i.test(
			sampleText
		) &&
		!/\b(?:ground\s*floor\s+retail|street[- ]level\s+retail|retail\s+for\s+lease|storefront\s+for\s+lease)\b/i.test(
			sampleText
		)
	) {
		return null;
	}

	// Verify NYC location (prevent NJ/FL/London/suburban properties from institutional portfolios like Thor)
	const hasNycZip = /\b(10[0-4]\d\d|11[1-46]\d\d)\b/.test(sampleText);
	const hasNycBoro = /\b(?:new\s+york,\s*ny|manhattan|brooklyn|queens|bronx|staten\s+island|soho|tribeca|chelsea|midtown|williamsburg|greenpoint|dumbo|bushwick|bed-?stuy|flatbush|crown\s+heights|bay\s+ridge|astoria|flushing|long\s+island\s+city|jamaica|harlem|west\s+village|east\s+village|lower\s+east\s+side)\b/i.test(
		sampleText
	);
	if (!hasNycZip && !hasNycBoro) return null;
	if (
		!hasNycZip &&
		/\b(?:miami|chicago|london|paris|madrid|los\s+angeles|san\s+francisco|new\s+jersey|,\s*nj\b|connecticut|,\s*ct\b|florida|,\s*fl\b|texas|,\s*tx\b|california|,\s*ca\b)\b/i.test(
			headText
		)
	) {
		return null;
	}

	const askingRent = extractRentFromCardText(bodyText);
	const sqft = extractSqftFromCardText(bodyText);
	const photos = [];
	if (ogImgMatch && ogImgMatch[1] && !/logo|icon|placeholder|favicon/i.test(ogImgMatch[1])) {
		photos.push({ url: ogImgMatch[1], alt: h1 || title || `${brokerLabel} listing photo` });
	}

	return {
		url,
		title: (h1 || title || `${brokerLabel} Retail`).slice(0, 140),
		addressText: `${h1} ${title} ${metaDesc}`.trim(),
		askingRent,
		sqft,
		broker: brokerLabel,
		photos,
		snippet: (metaDesc || `${h1 || title}${sqft ? ` · ${sqft.toLocaleString('en-US')} SF` : ''}`).slice(0, 200)
	};
}

export function computeHistoryPriceDropPct(priceHistory) {
	if (!Array.isArray(priceHistory) || priceHistory.length < 2) return null;
	const first = priceHistory[0];
	const last = priceHistory[priceHistory.length - 1];
	// Require observations on different dates so intraday parser/SF normalization never looks like a price cut
	if (first.date && last.date && first.date === last.date) return null;
	// Prefer per-SF rate when both points have it (immune to multi-space SF basis changes)
	if (first.annualPerSqftUsd && last.annualPerSqftUsd && first.annualPerSqftUsd > 0) {
		const pct = Math.round(((last.annualPerSqftUsd - first.annualPerSqftUsd) / first.annualPerSqftUsd) * 100);
		return pct === 0 ? null : pct;
	}
	if (first.monthlyRentUsd && last.monthlyRentUsd && first.monthlyRentUsd > 0) {
		const pct = Math.round(((last.monthlyRentUsd - first.monthlyRentUsd) / first.monthlyRentUsd) * 100);
		return pct === 0 ? null : pct;
	}
	return null;
}

/**
 * Pure longitudinal history builder:
 * - Preserves `firstSeenAt` and appends `priceHistory` points when asking rent changes.
 * - Computes `priceDropPct` (negative = price cut, positive = increase).
 * - Archives listings explicitly removed as off-market/leased OR absent > 10 days into `pastListings` (cap 3 per BBL).
 */
export function buildListingsHistoryUpdate({
	prevHistory = null,
	prevIndex = null,
	currentByBbl = {},
	explicitlyRemovedBbls = new Set(),
	nowIso = new Date().toISOString()
}) {
	const today = nowIso.slice(0, 10);
	const nowMs = Date.parse(nowIso) || Date.now();
	const ARCHIVE_AFTER_MS = 1000 * 60 * 60 * 24 * 7;

	const prevHistoryByBbl = prevHistory?.byBbl || {};
	const prevIndexByBbl = prevIndex?.byBbl || {};
	const nextHistoryByBbl = {};

	const allBbls = new Set([
		...Object.keys(prevHistoryByBbl),
		...Object.keys(prevIndexByBbl),
		...Object.keys(currentByBbl)
	]);

	let priceDropCount = 0;
	let pastListingCount = 0;

	for (const bbl of allBbls) {
		const prevH = prevHistoryByBbl[bbl];
		const prevEntry = prevIndexByBbl[bbl];
		const cur = currentByBbl[bbl];

		const priceHistory = Array.isArray(prevH?.priceHistory) ? [...prevH.priceHistory] : [];
		const pastListings = Array.isArray(prevH?.pastListings) ? [...prevH.pastListings] : [];

		// Seed priceHistory from prevIndex if this is our first run building history
		if (
			priceHistory.length === 0 &&
			prevEntry &&
			(prevEntry.askingRent || prevEntry.monthlyRentUsd || prevEntry.annualPerSqftUsd)
		) {
			priceHistory.push({
				date: (prevEntry.discoveredAt || nowIso).slice(0, 10),
				askingRent: prevEntry.askingRent ?? null,
				monthlyRentUsd: prevEntry.monthlyRentUsd ?? null,
				annualPerSqftUsd: prevEntry.annualPerSqftUsd ?? null
			});
		}

		if (cur) {
			const firstSeenAt = prevH?.firstSeenAt || prevEntry?.firstSeenAt || prevEntry?.discoveredAt || cur.discoveredAt || nowIso;
			const lastSeenAt = nowIso;

			// If the URL switched to a brand-new listing on the same BBL, archive the prior one
			if (
				prevEntry?.url &&
				prevEntry.url.toLowerCase() !== (cur.url || '').toLowerCase() &&
				!pastListings.some((p) => (p.url || '').toLowerCase() === prevEntry.url.toLowerCase())
			) {
				pastListings.unshift({
					url: prevEntry.url,
					broker: prevEntry.broker ?? null,
					askingRent: prevEntry.askingRent ?? null,
					monthlyRentUsd: prevEntry.monthlyRentUsd ?? null,
					annualPerSqftUsd: prevEntry.annualPerSqftUsd ?? null,
					sqft: prevEntry.sqft ?? null,
					summary: prevEntry.specs?.summary || prevEntry.snippet || null,
					firstSeenAt: prevEntry.firstSeenAt || prevEntry.discoveredAt || firstSeenAt,
					lastSeenAt: prevEntry.discoveredAt || nowIso,
					removedAt: nowIso
				});
			}

			if (cur.askingRent || cur.monthlyRentUsd || cur.annualPerSqftUsd) {
				const lastPoint = priceHistory[priceHistory.length - 1];
				const nextPoint = {
					date: today,
					askingRent: cur.askingRent ?? null,
					monthlyRentUsd: cur.monthlyRentUsd ?? null,
					annualPerSqftUsd: cur.annualPerSqftUsd ?? null
				};
				if (lastPoint && lastPoint.date === today) {
					// Update today's observation in place instead of creating a bogus same-day price delta
					priceHistory[priceHistory.length - 1] = nextPoint;
				} else {
					const changed =
						!lastPoint ||
						(cur.annualPerSqftUsd != null && lastPoint.annualPerSqftUsd != null
							? lastPoint.annualPerSqftUsd !== cur.annualPerSqftUsd
							: lastPoint.monthlyRentUsd !== (cur.monthlyRentUsd ?? null) ||
								lastPoint.annualPerSqftUsd !== (cur.annualPerSqftUsd ?? null));
					if (changed) {
						priceHistory.push(nextPoint);
					}
				}
			}

			const trimmedPrices = priceHistory.slice(-16);
			const trimmedPast = pastListings.slice(0, 3);
			const priceDropPct = computeHistoryPriceDropPct(trimmedPrices);

			// Annotate active listing in-place so static index has instant badges
			cur.firstSeenAt = firstSeenAt;
			if (priceDropPct != null) cur.priceDropPct = priceDropPct;
			if (trimmedPrices.length >= 2) cur.priceHistory = trimmedPrices;

			if (priceDropPct != null && priceDropPct <= -3) priceDropCount++;
			pastListingCount += trimmedPast.length;

			nextHistoryByBbl[bbl] = {
				firstSeenAt,
				lastSeenAt,
				priceHistory: trimmedPrices,
				...(priceDropPct != null ? { priceDropPct } : {}),
				pastListings: trimmedPast
			};
		} else {
			// Not currently active — archive if explicitly purged or stale > 10 days
			const prevLastSeenIso = prevH?.lastSeenAt || prevEntry?.discoveredAt || nowIso;
			const ageMs = nowMs - (Date.parse(prevLastSeenIso) || nowMs);
			const shouldArchive =
				prevEntry &&
				prevEntry.url &&
				(explicitlyRemovedBbls.has(bbl) || ageMs >= ARCHIVE_AFTER_MS);

			if (
				shouldArchive &&
				!pastListings.some((p) => (p.url || '').toLowerCase() === prevEntry.url.toLowerCase())
			) {
				pastListings.unshift({
					url: prevEntry.url,
					broker: prevEntry.broker ?? null,
					askingRent: prevEntry.askingRent ?? null,
					monthlyRentUsd: prevEntry.monthlyRentUsd ?? null,
					annualPerSqftUsd: prevEntry.annualPerSqftUsd ?? null,
					sqft: prevEntry.sqft ?? null,
					summary: prevEntry.specs?.summary || prevEntry.snippet || null,
					firstSeenAt: prevH?.firstSeenAt || prevEntry.firstSeenAt || prevEntry.discoveredAt || nowIso,
					lastSeenAt: prevLastSeenIso,
					removedAt: nowIso
				});
			}

			const trimmedPast = pastListings.slice(0, 3);
			if (trimmedPast.length > 0) {
				pastListingCount += trimmedPast.length;
				nextHistoryByBbl[bbl] = {
					firstSeenAt: prevH?.firstSeenAt || prevEntry?.discoveredAt || nowIso,
					lastSeenAt: prevLastSeenIso,
					priceHistory: priceHistory.slice(-16),
					pastListings: trimmedPast
				};
			}
		}
	}

	return {
		generatedAt: nowIso,
		trackedBbls: Object.keys(nextHistoryByBbl).length,
		priceDropCount,
		pastListingCount,
		byBbl: nextHistoryByBbl
	};
}
