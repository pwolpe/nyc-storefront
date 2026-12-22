import type { BuildingLivePlace, ResidentialUnit, StackingPlanFloor } from './types';

const EXPLICIT_STOREFRONT_TYPE_RE =
	/\b(restaurant|cafe|coffee|bakery|bar|pub|tavern|lounge|brewery|winery|bistro|diner|pizzeria|steakhouse|deli|bagel|donut|ice\s+cream|dessert|juice|tea|sandwich|burger|sushi|ramen|taco|noodle|food|store|shop|market|supermarket|grocery|convenience|boutique|pharmacy|drugstore|salon|barber|spa|nail|beauty|gym|fitness|yoga|pilates|bank|credit\s+union|dry\s+clean|laundr|florist|flower|bookstore|book\s+store|clothing|shoe|jewelry|optician|eyewear|hardware|pet\s+store|veterinar|dentist|dental|clinic|urgent\s+care|medical|doctor|chiropractor|gallery|art\s+gallery|museum|theater|cinema|hotel|inn|hostel|club|liquor|wine|thrift|vintage|tailor|shoe\s+repair|locksmith|print\s+shop|shipping|post\s+office|auto\s+repair|car\s+wash|gas\s+station)\b/i;

const RETAIL_NAME_KW =
	/\b(restaurant|cafe|café|coffee|espresso|bakery|bake|bagel|donut|bar|pub|tavern|lounge|bistro|diner|kitchen|grill|pizza|pizzeria|sushi|ramen|taco|burger|deli|bodega|market|supermarket|grocery|shop|store|boutique|salon|barber|spa|nails?|cleaners?|laundry|laundromat|pharmacy|drugs|dental|optician|eyewear|bank|gym|fitness|pilates|yoga|florist|flower|wine|liquor|thrift|vintage|tailor|hardware|pet|vet|clinic|urgent\s+care|gallery|books?|bookstore|comics|tea|boba|gelato|ice\s+cream|hotel|theater|cinema|steakhouse|noodle|sichuan|thai|indian|mexican|italian|seafood|chicken)\b/i;

const NON_STOREFRONT_NAME_RE =
	/\b(co\.?\s+ltd\.?|ltd\.?|l\.?l\.?c\.?|inc\.?|corp\.?|corporation|holdings|partners|associates|advisors|advisory|ventures|capital|investors|management|mgmt|realty|properties|equities|consulting|consultants?|productions?|entertainment|publishing|communications|media|records|record\s+label|music|audio\s*lab|audiolab|marketing|advertising|public\s+relations|software|technologies|solutions|systems|recruiting|staffing|careers|law\s+office|attorneys?|lawyers?|architects?|engineering|accountants?|accounting|cpa|foundation|council|institute)\b/i;

const NON_STOREFRONT_PRIMARY_TYPE_RE =
	/\b(wholesaler|wholesale|showroom|manufacturer|distributor|importer|exporter|supplier|apparel\s+company|garment|textile|fashion\s+design|logistics|freight|mover|moving\s+company|moving_company|courier|storage\s+facility|truck\s+rental|taxi|limousine|pest\s+control|plumber|electrician|handyman|contractor|cleaning\s+service|janitorial|trading\s+company|public\s+bathroom|restroom|toilet|corporate\s+office|business\s+center|coworking|parking\s+lot|parking\s+garage|apartment\s+building|condominium|housing|transit\s+station|subway\s+station|bus\s+stop|atm|park|city\s+park|national\s+park|garden|botanical|playground|dog\s+park|tourist\s+attraction|historical\s+landmark|landmark|monument|memorial|scenic\s+spot|observation\s+deck|plaza|town\s+square|bridge|pier|marina|fountain|statue|sculpture|hiking|trail|sports\s+school|martial\s+arts|dance\s+school|music\s+school|language\s+school|tutoring|driving\s+school)\b/i;

/**
 * Filter out non-storefront sidewalk infrastructure (Citi Bike docks, ATMs, restrooms, drop boxes, transit stops),
 * upper-floor B2B/corporate/media office suites, and obvious zero-review non-NYC phantom/spam Google Places pins.
 */
export function isRealGroundFloorPlace(p: BuildingLivePlace): boolean {
	if (p.businessStatus !== 'OPERATIONAL' || !p.isGroundFloorRetail) return false;
	const name = (p.name || '').trim();
	if (!name) return false;
	const lower = name.toLowerCase();
	const primary = (p.primaryType || '').trim();

	if (NON_STOREFRONT_PRIMARY_TYPE_RE.test(primary)) return false;

	if (
		/\b(citi\s*bike|citibike|atm|bitcoin\s*atm|btc\s*atm|coinflip|coin\s*cloud|allpoint|moneypass|libertyx|ecoatm|moneygram|western\s+union|ria\s+money\s+transfer|coinstar|redbox|keyme|minute\s*key|amazon\s+locker|amazon\s+hub|ups\s+drop|ups\s+access\s+point|fedex\s+drop|fedex\s+onsite|dhl\s+service\s+point|usps\s+collection|mail\s*box|blue\s+rhino|amerigas|glacier\s+water|primo\s+water|bus\s*stop|bus\s*station|subway\s*station|electric\s*vehicle\s*charging|ev\s*charging|parking\s*meter|shared\s+apt|apartment\s+rental|studio\s+apartment|\d+br\s+in\s+|bathroom|bathrooms|restroom|restrooms|toilet|toilets|washroom|men'?s\s+room|women'?s\s+room|lobby|elevator|mailroom|mail\s+room|loading\s+dock|trash\s+room|boiler\s+room|bike\s+room|package\s+room|leasing\s+office|management\s+office|superintendent|seating\s+steps|high\s+line|playground|dog\s+run|dog\s+park|bike\s+path|greenway|esplanade|promenade|overlook|viewing\s+platform|footbridge|pedestrian\s+bridge|community\s+garden)\b/i.test(
			lower
		) ||
		/^(?:\d+\s*(?:av|ave|st)|[ewns]\s*\d+\s*st)\s*\/\s*(?:\d+\s*(?:av|ave|st)|[ewns]\s*\d+\s*st)$/i.test(
			name
		) ||
		/^apartment\s+\d+\b/i.test(lower) ||
		/-\s*apartment$/i.test(lower)
	) {
		return false;
	}

	// Zero-review residential studios & short-term lodging pins (e.g. "Pryce Le Studio", Airbnb units)
	if (
		(p.reviewCount ?? 0) === 0 &&
		(/\b(art\s+studio|photo\s+studio|design\s+studio|music\s+studio|recording\s+studio|lodging|vacation\s+rental|short[- ]term\s+rental|guest\s+house)\b/i.test(
			primary
		) ||
			/\b(art\s+studio|le\s+studio|loft\s+studio|photo\s+studio)\b/i.test(lower))
	) {
		return false;
	}

	const hasExplicitStorefrontType = EXPLICIT_STOREFRONT_TYPE_RE.test(primary);
	const hasRetailNameKw = RETAIL_NAME_KW.test(lower);

	if (!hasExplicitStorefrontType) {
		if (NON_STOREFRONT_NAME_RE.test(lower) && !hasRetailNameKw) {
			return false;
		}
		const isGenericOrBlankType =
			!primary || /^(?:services?|business|establishment|point\s+of\s+interest|office)$/i.test(primary);
		if (isGenericOrBlankType && (p.reviewCount ?? 0) === 0 && !hasRetailNameKw) {
			return false;
		}
	}

	if (
		(p.reviewCount ?? 0) === 0 &&
		/\bof\s+(?:greater\s+)?(st\.?\s*louis|chicago|texas|florida|california|atlanta|dallas|houston|miami|seattle|boston|denver|phoenix)\b/i.test(
			lower
		)
	) {
		return false;
	}
	return true;
}

/**
 * Approximate NYC FY2026/2027 statutory property tax rates by DOF Tax Class.
 * Applied to DOF taxable assessed value (`curtxbtot` / `tentxbtot`).
 * Used strictly as an indicative estimate; individual exemptions/abatements (STAR, 421a, Coop/Condo abatement) vary.
 */
export function estimateAnnualPropertyTax(
	taxableAssessedValue: number | null,
	taxClass: string | null | undefined
): number | null {
	if (!taxableAssessedValue || taxableAssessedValue <= 0) return null;
	const cls = (taxClass || '').trim().toUpperCase();
	let rate = 0.125; // Default Tax Class 2 (co-ops, condos, multi-family): ~12.50%
	if (cls.startsWith('1')) {
		rate = 0.20085; // Tax Class 1 (1–3 family): ~20.085%
	} else if (cls.startsWith('4')) {
		rate = 0.10762; // Tax Class 4 (commercial / retail condo): ~10.762%
	} else if (cls.startsWith('3')) {
		rate = 0.12094;
	}
	return Math.round(taxableAssessedValue * rate);
}

/**
 * Detect whether a DOF owner name represents a corporate entity, LLC, sponsor, or trust
 * rather than an individual homeowner.
 */
export function isEntityOwnerName(owner: string | null | undefined): boolean {
	if (!owner) return false;
	const u = owner.toUpperCase();
	return /\b(LLC|L\.L\.C|INC|CORP|LP|L\.P|LLP|LTD|TRUST|PARTNERS|HOLDINGS|PROPERTIES|REALTY|ASSOCIATES|EQUITIES|VENTURES|INVESTMENTS|DEVELOPMENT|SPONSOR|OWNER|OWNERS|ESTATE|GROUP|CAPITAL|FUND|MGMT|MANAGEMENT|COMPANY|CO\.)\b/.test(
		u
	);
}

/**
 * Classify a condo/co-op unit from its NYC DOF building class and apartment label.
 */
export function classifyUnitCategory(
	bldgClass: string,
	aptNo: string,
	condoSuffix?: string | null
): ResidentialUnit['category'] {
	const cls = (bldgClass || '').trim().toUpperCase();
	const apt = (aptNo || '').trim().toUpperCase();
	const sfx = (condoSuffix || '').trim().toUpperCase();

	if (cls === 'RK' || /^RET|^STORE|^STR\d*|^SHOP/.test(apt)) return 'retail';
	if (cls === 'RP' || cls === 'RG' || /^P\d+|^PKG|^PARK|^GAR/.test(apt)) return 'parking';
	if (cls === 'RS' || /^ST\d+|^STOR|^BIN|^LOCK|^CELL|^CAGE/.test(apt)) return 'storage';
	if (
		cls === 'R5' ||
		cls === 'R7' ||
		cls === 'R8' ||
		cls === 'RB' ||
		cls === 'RH' ||
		cls === 'RW' ||
		sfx === 'C' ||
		/^COM|^OFF|^PROF|^MED/.test(apt)
	) {
		return 'commercial';
	}
	if (cls.startsWith('R') || cls.startsWith('D') || cls.startsWith('C') || sfx === 'R') {
		return 'residential';
	}
	return 'other';
}

/**
 * Extract apartment number from a DOF Sales address string like "458 WEST 20TH STREET, 2A"
 * when `apartment_number` is blank (very common for NYC co-ops in DOF annualized/rolling sales).
 */
export function extractAptFromSalesRow(
	apartmentNumber: string | null | undefined,
	address: string | null | undefined
): string {
	const direct = normalizeUnitNumber(apartmentNumber || '');
	if (direct) return direct;
	const addr = (address || '').trim();
	const commaIdx = addr.lastIndexOf(',');
	if (commaIdx !== -1) {
		const tail = addr.slice(commaIdx + 1).trim();
		const cleaned = normalizeUnitNumber(tail);
		if (cleaned) return cleaned;
	}
	const hashMatch = addr.match(/(?:#|APT\.?|UNIT|STE\.?)\s*([A-Z0-9-]+)\s*$/i);
	if (hashMatch) return normalizeUnitNumber(hashMatch[1]);
	return '';
}

export function normalizeUnitNumber(raw: string): string {
	let s = (raw || '').trim().toUpperCase();
	if (!s) return '';
	s = s.replace(/^(APT\.?|UNIT|SUITE|STE\.?|#)\s*/i, '').trim();
	s = s.replace(/\s+/g, '');
	// Drop bogus placeholder tokens
	if (s === 'N/A' || s === 'NONE' || s === '0' || s === '-') return '';
	return s;
}

export interface ParsedFloorLine {
	floorKey: string;
	floorLabel: string;
	floorOrder: number;
	lineKey: string;
	structured: boolean;
}

/**
 * Parse NYC apartment identifiers into a stacking-plan floor row + vertical line column.
 * Handles: 4A, 12B, 3NW, 204, 1405, PH, PH1, PHA, LPH, G1, GDN, M2, B1, RET, COMM, RES.
 */
export function parseFloorAndLine(
	rawUnit: string,
	category: ResidentialUnit['category'],
	buildingStories: number | null = null
): ParsedFloorLine {
	const u = normalizeUnitNumber(rawUnit);

	if (category === 'storage') {
		return { floorKey: 'STOR', floorLabel: 'Storage', floorOrder: -3, lineKey: u || 'ST', structured: false };
	}
	if (category === 'parking') {
		return { floorKey: 'PKG', floorLabel: 'Parking', floorOrder: -2, lineKey: u || 'P', structured: false };
	}
	if (category === 'retail' || category === 'commercial') {
		return {
			floorKey: 'COM',
			floorLabel: category === 'retail' ? 'Retail' : 'Commercial',
			floorOrder: 0,
			lineKey: u || (category === 'retail' ? 'RET' : 'COM'),
			structured: false
		};
	}

	if (!u || u === 'RES' || u === 'CONDO') {
		return { floorKey: 'RES', floorLabel: 'Res', floorOrder: 1, lineKey: u || 'RES', structured: false };
	}

	// Lower Penthouse (LPH / LPH1 / LPHA)
	const lphMatch = u.match(/^LPH[-]?([A-Z0-9]*)$/);
	if (lphMatch) {
		return {
			floorKey: 'LPH',
			floorLabel: 'LPH',
			floorOrder: 998,
			lineKey: lphMatch[1] || 'LPH',
			structured: true
		};
	}

	// Penthouse (PH, PH1, PHA, PH-2B, PENT1)
	const phMatch = u.match(/^(?:PH|PENT(?:HOUSE)?)[-]?([A-Z0-9]*)$/);
	if (phMatch) {
		return {
			floorKey: 'PH',
			floorLabel: 'PH',
			floorOrder: 999,
			lineKey: phMatch[1] || 'PH',
			structured: true
		};
	}

	// Duplex/Townhouse/Maisonette (TH1, M1, MAISON)
	const thMatch = u.match(/^TH[-]?([A-Z0-9]*)$/);
	if (thMatch) {
		return {
			floorKey: '1',
			floorLabel: 'Fl 1',
			floorOrder: 1,
			lineKey: `TH${thMatch[1] || ''}`,
			structured: true
		};
	}

	// Garden / Ground / Parlor / Lobby
	const grdMatch = u.match(/^(?:GDN|GRD|G|PAR|PARLOR|L|LOBBY)[-]?([A-Z0-9]*)$/);
	if (grdMatch) {
		const isGarden = /^G/.test(u);
		const isParlor = /^PAR/.test(u);
		return {
			floorKey: isGarden ? 'G' : isParlor ? 'P' : '1',
			floorLabel: isGarden ? 'Garden' : isParlor ? 'Parlor' : 'Fl 1',
			floorOrder: isGarden ? 0.5 : isParlor ? 1.5 : 1,
			lineKey: grdMatch[1] || (isGarden ? 'G' : 'A'),
			structured: true
		};
	}

	// Mezzanine
	const mezMatch = u.match(/^(?:MEZ|MZ|M)[-]?([A-Z0-9]*)$/);
	if (mezMatch) {
		return {
			floorKey: 'M',
			floorLabel: 'Mezz',
			floorOrder: 1.5,
			lineKey: mezMatch[1] || 'M',
			structured: true
		};
	}

	// Basement / Cellar
	const bsmtMatch = u.match(/^(?:B|BS|BSMT|CELL)[-]?([A-Z0-9]*)$/);
	if (bsmtMatch) {
		return {
			floorKey: 'B',
			floorLabel: 'Bsmt',
			floorOrder: -1,
			lineKey: bsmtMatch[1] || 'B',
			structured: true
		};
	}

	// Standard NYC floor + letter/direction line: 4A, 12B, 3NW, 5-E, 2F, 3R, 10AB, 2A/B
	const stdMatch = u.match(/^(\d{1,2})[-]?([A-Z]{1,3}(?:\/[A-Z])?\d?)$/);
	if (stdMatch) {
		const fl = parseInt(stdMatch[1], 10);
		if (fl >= 1 && fl <= 99) {
			return {
				floorKey: String(fl),
				floorLabel: `Fl ${fl}`,
				floorOrder: fl,
				lineKey: stdMatch[2],
				structured: true
			};
		}
	}

	// 3- or 4-digit hotel/condo style: 204 -> Floor 2, Line 04; 1405 -> Floor 14, Line 05
	const num34 = u.match(/^(\d{1,2})(\d{2})([A-Z]?)$/);
	if (num34) {
		const fl = parseInt(num34[1], 10);
		const maxFloors = buildingStories && buildingStories > 0 ? Math.max(buildingStories + 4, 12) : 90;
		if (fl >= 1 && fl <= maxFloors) {
			return {
				floorKey: String(fl),
				floorLabel: `Fl ${fl}`,
				floorOrder: fl,
				lineKey: `${num34[2]}${num34[3] || ''}`,
				structured: true
			};
		}
	}

	// Simple floor-only number (1..60): e.g. floor-through units "2", "3", "4"
	const flOnly = u.match(/^(\d{1,2})$/);
	if (flOnly) {
		const fl = parseInt(flOnly[1], 10);
		if (fl >= 1 && fl <= 60) {
			return {
				floorKey: String(fl),
				floorLabel: `Fl ${fl}`,
				floorOrder: fl,
				lineKey: 'FL',
				structured: true
			};
		}
	}

	return {
		floorKey: 'OTHER',
		floorLabel: 'Units',
		floorOrder: 1,
		lineKey: u,
		structured: false
	};
}

/**
 * Group units into an architectural top-down Stacking Plan (Penthouse -> Top Floor -> Fl 1 -> Retail/Commercial -> Storage/Parking)
 * and compute ordered vertical line columns.
 */
export function buildStackingPlan(units: ResidentialUnit[]): {
	floors: StackingPlanFloor[];
	lines: string[];
	hasStructuredGrid: boolean;
} {
	if (units.length === 0) {
		return { floors: [], lines: [], hasStructuredGrid: false };
	}

	const floorMap = new Map<string, StackingPlanFloor>();
	const stdLineCounts = new Map<string, number>();
	const allLineCounts = new Map<string, number>();
	const resFloorKeys = new Set<string>();

	for (const u of units) {
		const isComRow = u.category === 'retail' || u.category === 'commercial' || u.category === 'parking' || u.category === 'storage';
		const isPenthouse = u.floorKey === 'PH' || u.floorKey === 'LPH';
		const label =
			u.floorKey === 'PH'
				? 'PH'
				: u.floorKey === 'LPH'
					? 'LPH'
					: u.floorKey === 'G'
						? 'Garden'
						: u.floorKey === 'P'
							? 'Parlor'
							: u.floorKey === 'M'
								? 'Mezz'
								: u.floorKey === 'B'
									? 'Bsmt'
									: u.floorKey === 'COM'
										? u.category === 'retail'
											? 'Retail'
											: 'Comm.'
										: u.floorKey === 'PKG'
											? 'Parking'
											: u.floorKey === 'STOR'
												? 'Storage'
												: /^\d+$/.test(u.floorKey)
													? `Fl ${u.floorKey}`
													: 'Units';

		let fl = floorMap.get(u.floorKey);
		if (!fl) {
			fl = {
				floorKey: u.floorKey,
				floorLabel: label,
				floorOrder: u.floorOrder,
				isCommercialRow: isComRow,
				units: []
			};
			floorMap.set(u.floorKey, fl);
		}
		fl.units.push(u);

		if (!isComRow && u.floorKey !== 'RES' && u.floorKey !== 'OTHER') {
			resFloorKeys.add(u.floorKey);
			allLineCounts.set(u.lineKey, (allLineCounts.get(u.lineKey) || 0) + 1);
			if (!isPenthouse) {
				stdLineCounts.set(u.lineKey, (stdLineCounts.get(u.lineKey) || 0) + 1);
			}
		}
	}

	// Determine canonical ordered line columns from standard floors (PH rows span flexibly across the top!)
	const sourceLineMap = stdLineCounts.size > 0 ? stdLineCounts : allLineCounts;
	const lines = [...sourceLineMap.keys()].sort((a, b) =>
		a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
	);

	// Sort units within each floor by lineKey / unitNumber
	for (const fl of floorMap.values()) {
		fl.units.sort((a, b) => {
			const cmpLine = a.lineKey.localeCompare(b.lineKey, undefined, {
				numeric: true,
				sensitivity: 'base'
			});
			if (cmpLine !== 0) return cmpLine;
			return a.unitNumber.localeCompare(b.unitNumber, undefined, {
				numeric: true,
				sensitivity: 'base'
			});
		});
	}

	// Sort floors top-down (PH -> highest floor -> 1 -> Commercial -> Basement -> Parking -> Storage)
	const floors = [...floorMap.values()].sort((a, b) => b.floorOrder - a.floorOrder);

	// True structured grid when we have at least 2 distinct numbered residential floors and <= 16 line columns
	// (if a mega-building has 30+ irregular lines, each floor still stacks cleanly as a horizontal strip!)
	const hasStructuredGrid = resFloorKeys.size >= 2 && lines.length >= 1 && lines.length <= 14;

	return { floors, lines, hasStructuredGrid };
}

export function medianOf(nums: number[]): number | null {
	if (nums.length === 0) return null;
	const sorted = [...nums].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? Math.round(sorted[mid])
		: Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}
