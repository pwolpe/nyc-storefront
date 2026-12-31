/**
 * Shared client + server detector for NYC cultural storefronts beyond dining
 * (art galleries, indie cinemas, live music/jazz clubs, theaters, comedy clubs,
 * independent bookstores, record shops, and museums).
 *
 * Pure module with zero Node/SvelteKit imports so both `+page.svelte` and
 * server endpoints / unit tests use identical venue classification rules.
 */

import type { CulturalVenueKind } from './types.ts';

const EXPLICIT_SUB_DINING_RE =
	/\b(?:commissary|cafe\s+at|café\s+at|coffee\s+bar\s+at|bar\s+at|bistro\s+at|restaurant\s+at|kitchen\s+at|lounge\s+at)\b/i;

const SKIP_CULTURAL_CHAIN_RE = [
	/\bbarnes\s*(?:&|and)\s*noble\b/i,
	/\bamc\b(?:\s+theat(?:re|er)s?|\s+lincoln|\s+empire|\s+kips|\s+village|\s+magic|\s+orpheum|\s+84th|\s+34th|\s+19th)?/i,
	/\bregal\b(?:\s+cinemas?|\s+union|\s+times|\s+essex|\s+battery|\s+tangram)?/i,
	/\bcinemark\b/i,
	/\bguitar\s+center\b/i,
	/\bmichaels\b/i,
	/\bblick\s+art\b/i,
	/\burban\s+outfitters\b/i,
	/\bbooks[\s-]a[\s-]million\b/i
];

const CULTURAL_NAME_RULES: ReadonlyArray<{ kind: CulturalVenueKind; re: RegExp }> = [
	{
		kind: 'cinema',
		re: /\b(film\s+forum|metrograph|ifc\s+center|anthology\s+film|angelika|quad\s+cinema|paris\s+theater|nitehawk|syndicated|roxy\s+cinema|bam\s+rose|alamo\s+drafthouse|cinema\s+village|sunshine\s+cinema|cinema|movie\s+theat(?:er|re)|film\s+center|film\s+society|spectacle\s+theater)\b/i
	},
	{
		kind: 'comedy',
		re: /\b(comedy\s+cellar|gotham\s+comedy|comedy\s+club|stand\s+nyc|carolines|upright\s+citizens|ucb\s+theat(?:er|re)|caveat|eastville\s+comedy|new\s+york\s+comedy|bell\s+house|union\s+hall|improv)\b/i
	},
	{
		kind: 'music',
		re: /\b(village\s+vanguard|blue\s+note|smalls\s+jazz|mezzrow|smoke\s+jazz|birdland|zinc\s+bar|jazz\s+gallery|jazz\s+club|baby(?:'|’)?s\s+all\s+right|bowery\s+ballroom|mercury\s+lounge|music\s+hall\s+of\s+williamsburg|elsewhere|market\s+hotel|tv\s+eye|le\s+poisson\s+rouge|nublu|arlene(?:'|’)?s\s+grocery|rockwood\s+music|webster\s+hall|irving\s+plaza|terminal\s+5|brooklyn\s+steel|national\s+sawdust|roulette\s+intermedium|knitting\s+factory|cbgb|max(?:'|’)?s\s+kansas\s+city|symphony\s+space|live\s+music|music\s+venue|concert\s+hall)\b/i
	},
	{
		kind: 'theater',
		re: /\b(public\s+theat(?:er|re)|st\.?\s*ann(?:'|’)?s\s+warehouse|playwrights\s+horizons|signature\s+theat(?:er|re)|lucille\s+lortel|cherry\s+lane|mcc\s+theat(?:er|re)|roundabout|atlantic\s+theat(?:er|re)|new\s+york\s+theat(?:er|re)\s+workshop|la\s+mama|soho\s+rep|here\s+arts|bam\s+|brooklyn\s+academy\s+of\s+music|playhouse|repertory|theat(?:er|re))\b/i
	},
	{
		kind: 'records',
		re: /\b(record\s+store|record\s+shop|records\b|vinyl\b|rough\s+trade|generation\s+records|other\s+music|bleecker\s+street\s+records|human\s+head\s+records|superior\s+elevation|captured\s+tracks|academy\s+records|ergot\s+records|limited\s+to\s+one)\b/i
	},
	{
		kind: 'bookstore',
		re: /\b(bookstore|book\s+store|bookshop|book\s+shop|books\b|mcnally\s+jackson|strand\s+book|books\s+are\s+magic|yu\s*(?:&|and)\s*me\s+books|three\s+lives|housing\s+works\s+bookstore|rizzoli|taschen|printed\s+matter|bluestockings|p&t\s+knitwear|sweet\s+pickle\s+books|book\s+culture|powerhouse\s+arena|greenlight\s+bookstore|unnameable\s+books|word\s+bookstore|st\.?\s*mark(?:'|’)?s\s+bookshop|forbidden\s+planet|midtown\s+comics|desert\s+island|comic\s+book)\b/i
	},
	{
		kind: 'gallery',
		re: /\b(art\s+gallery|gallery\b|galleries\b|david\s+zwirner|gagosian|pace\s+gallery|hauser\s*(?:&|and)\s*wirth|gladstone\s+gallery|matthew\s+marks|luhring\s+augustine|petzel|lehmann\s+maupin|tanya\s+bonakdar|sikkema|lisson\s+gallery|perrotin|marian\s+goodman|miguel\s+abreu|p\.?p\.?o\.?w|salon\s+94|jack\s+shainman|kasmin|dia\s+chelsea|white\s+columns|artists\s+space|swiss\s+institute|drawing\s+center)\b/i
	},
	{
		kind: 'museum',
		re: /\b(museum|tenement\s+museum|new\s+museum|whitney|guggenheim|moma|frick|morgan\s+library|rubin\s+museum|fotografiska|poster\s+house|transit\s+museum|noguchi|ps1)\b/i
	}
];

const PLACE_TYPE_TO_CULTURAL_KIND: Record<string, CulturalVenueKind> = {
	art_gallery: 'gallery',
	book_store: 'bookstore',
	movie_theater: 'cinema',
	performing_arts_theater: 'theater',
	concert_hall: 'music',
	comedy_club: 'comedy',
	museum: 'museum',
	cultural_center: 'museum',
	cultural_landmark: 'museum'
};

export function isSkippedCulturalChain(name: string): boolean {
	const clean = String(name || '').trim();
	if (clean.length < 2) return true;
	return SKIP_CULTURAL_CHAIN_RE.some((re) => re.test(clean));
}

/**
 * Classifies a storefront as a cultural venue if its name, category, or Google Places primaryType
 * clearly identifies a gallery, cinema, live music/jazz club, theater, comedy club, bookstore,
 * record shop, or museum.
 *
 * Explicitly returns `null` for standalone restaurants/cafés nested inside cultural venues
 * (e.g. "The Commissary at Metrograph") so those stay in Dining mode.
 */
export function classifyCulturalVenueKind(opts: {
	name: string;
	category?: string | null;
	primaryType?: string | null;
}): CulturalVenueKind | null {
	const name = String(opts.name || '').trim();
	if (!name || name.length < 2) return null;
	if (isSkippedCulturalChain(name)) return null;

	// Standalone restaurant/café inside a cultural space (e.g. "The Commissary at Metrograph") stays Dining
	if (EXPLICIT_SUB_DINING_RE.test(name)) return null;

	// Guard against false positives like "Gallery Hair Salon", "Cinema Dental", "Bookkeeping"
	if (/\b(?:hair|nail|salon|spa|barber|dental|dentist|clinic|medical|optician|laundry|cleaners|bank|realty|real\s+estate|insurance|accounting|bookkeeping|pharmacy|liquor|wine\s+&\s+spirits|auto|car\s+wash|storage|hardware|frame|framing)\b/i.test(`${name} ${opts.category || ''}`)) {
		return null;
	}

	// 1. Name rules first (catches iconic hybrid venues like "Yu & Me Books" or "Village Vanguard"
	//    even when NYC DOHMH lists their category as "Coffee/Tea" or "American")
	for (const rule of CULTURAL_NAME_RULES) {
		if (rule.re.test(name)) return rule.kind;
	}

	// 2. Google Places primaryType (exact structured match)
	const pt = String(opts.primaryType || '').trim().toLowerCase();
	if (pt && PLACE_TYPE_TO_CULTURAL_KIND[pt]) {
		return PLACE_TYPE_TO_CULTURAL_KIND[pt];
	}

	// 3. Category text fallback (skipping overly generic food/retail categories)
	const cat = String(opts.category || '').trim();
	if (cat) {
		for (const rule of CULTURAL_NAME_RULES) {
			if (rule.re.test(cat)) return rule.kind;
		}
	}

	return null;
}
