export interface TemporalContext {
	isoDate: string;
	todayLabel: string;
	year: number;
	month: number; // 1..12 in America/New_York
	day: number;
	seasonLabel: string;
	elapsedSeasons: string[];
	elapsedMonthsLabel: string | null;
	promptBlock: string;
}

export interface StaleFutureMatch {
	phrase: string;
	matchedTime: string;
	reason: string;
}

const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];

const MONTH_LOOKUP: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12
};

function getNyDateParts(now: Date): { year: number; month: number; day: number } {
	try {
		const fmt = new Intl.DateTimeFormat('en-US', {
			timeZone: 'America/New_York',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric'
		});
		const parts = fmt.formatToParts(now);
		const year = Number(parts.find((p) => p.type === 'year')?.value);
		const month = Number(parts.find((p) => p.type === 'month')?.value);
		const day = Number(parts.find((p) => p.type === 'day')?.value);
		if (year && month && day) return { year, month, day };
	} catch {
		// fall back to UTC/local
	}
	return {
		year: now.getUTCFullYear(),
		month: now.getUTCMonth() + 1,
		day: now.getUTCDate()
	};
}

function describeCurrentSeason(month: number, year: number): string {
	if (month === 12) return `early winter ${year}`;
	if (month === 1) return `mid-winter ${year}`;
	if (month === 2) return `late winter ${year}`;
	if (month === 3) return `early spring ${year}`;
	if (month === 4) return `mid-spring ${year}`;
	if (month === 5) return `late spring ${year}`;
	if (month === 6) return `early summer ${year}`;
	if (month === 7) return `mid-summer ${year}`;
	if (month === 8) return `late summer ${year}`;
	if (month === 9) return `early fall ${year}`;
	if (month === 10) return `mid-fall ${year}`;
	return `late fall ${year}`;
}

/**
 * Returns NYC-timezone temporal grounding for every LLM call, including which
 * months and seasons within the current year have already elapsed.
 */
export function getTemporalContext(now: Date = new Date()): TemporalContext {
	const { year, month, day } = getNyDateParts(now);
	const monthName = MONTH_NAMES[month - 1] || 'January';
	const isoDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
	const todayLabel = `${monthName} ${day}, ${year}`;
	const seasonLabel = describeCurrentSeason(month, year);

	const elapsedSeasons: string[] = [];
	if (month >= 3) elapsedSeasons.push(`winter ${year}`);
	if (month >= 6) elapsedSeasons.push(`spring ${year}`);
	if (month >= 9) elapsedSeasons.push(`summer ${year}`);
	if (month >= 12) elapsedSeasons.push(`fall ${year}`);

	const elapsedMonthsLabel =
		month === 1
			? null
			: month === 2
				? `January ${year}`
				: `January–${MONTH_NAMES[month - 2]} ${year}`;

	const pastParts: string[] = [`${year - 1} or earlier`];
	if (elapsedMonthsLabel) pastParts.push(elapsedMonthsLabel);
	if (elapsedSeasons.length > 0) pastParts.push(elapsedSeasons.join(', '));

	const promptBlock = [
		`TEMPORAL ANCHOR: Today is ${todayLabel} (${seasonLabel}).`,
		`Already IN THE PAST: ${pastParts.join('; ')}.`,
		`Never describe any past year, past month, or already-elapsed season in present or future tense (e.g., never echo an old article saying a business "is slated to open in ${elapsedSeasons[elapsedSeasons.length - 1] || `${year - 1}`}"). Frame older previews in past tense and verify whether the business actually opened or was delayed by ${todayLabel}.`
	].join('\n');

	return {
		isoDate,
		todayLabel,
		year,
		month,
		day,
		seasonLabel,
		elapsedSeasons,
		elapsedMonthsLabel,
		promptBlock
	};
}

function isSeasonPast(season: string, targetYear: number, curYear: number, curMonth: number): boolean {
	if (targetYear < curYear) return true;
	if (targetYear > curYear) return false;
	const s = season.toLowerCase();
	if (s === 'winter') return curMonth >= 3;
	if (s === 'spring') return curMonth >= 6;
	if (s === 'summer') return curMonth >= 9;
	if (s === 'fall' || s === 'autumn') return curMonth >= 12;
	return false;
}

function isQuarterPast(q: number, targetYear: number, curYear: number, curMonth: number): boolean {
	if (targetYear < curYear) return true;
	if (targetYear > curYear) return false;
	return curMonth > q * 3;
}

function isMonthPast(targetMonth: number, targetYear: number, curYear: number, curMonth: number): boolean {
	if (targetYear < curYear) return true;
	if (targetYear > curYear) return false;
	return targetMonth < curMonth;
}

/**
 * Detects prospective / future-tense opening language referring to a year, season,
 * quarter, or month that has ALREADY PASSED as of `now`.
 * Intentionally ignores valid past-tense framing ("was slated to open in summer 2026").
 */
export function detectStaleFutureOpening(
	text: string,
	now: Date = new Date()
): StaleFutureMatch | null {
	if (!text) return null;
	const ctx = getTemporalContext(now);

	// Match prospective / future-tense opening cues (capturing preceding 24 chars to exclude past-tense auxiliaries)
	const cueRegex =
		/\b(?:(?:is|are)\s+(?:slated|set|scheduled|expected|aiming|poised|projected|due|planned|planning)\b|will\s+(?:open|debut|launch|reopen)\b|(?:slated|set|scheduled|expected|aiming|poised|projected|due)\s+(?:to\s+(?:open|debut|launch|reopen|arrive)|for\b)|(?:opening|debuting|launching|coming)\s+(?:in|by|this)\b|targeting\s+(?:a\s+|an\s+)?)/gi;

	const pastLeadRegex =
		/\b(?:was|were|had\s+been|originally|previously|initially|earlier|formerly|once|first)\s*$/i;

	let m: RegExpExecArray | null;
	while ((m = cueRegex.exec(text)) !== null) {
		const lead = text.slice(Math.max(0, m.index - 24), m.index);
		if (pastLeadRegex.test(lead)) continue;

		// Inspect the 56-character window immediately following the prospective cue
		const windowStart = m.index;
		const afterCue = text.slice(m.index + m[0].length, m.index + m[0].length + 56);
		// Stop window at sentence boundary so we don't pair a cue with a date in the next sentence
		const sentenceSlice = afterCue.split(/[.!?]/)[0] || '';
		const fullSnippet = (m[0] + sentenceSlice).trim();

		// 1. Season + explicit year (e.g. "summer 2026", "early spring 2026")
		const seasonYear = sentenceSlice.match(
			/\b(?:(?:early|mid|late)[-\s]+)?(winter|spring|summer|fall|autumn)\s+(20\d{2})\b/i
		);
		if (seasonYear) {
			const season = seasonYear[1];
			const yr = Number(seasonYear[2]);
			if (isSeasonPast(season, yr, ctx.year, ctx.month)) {
				return {
					phrase: fullSnippet,
					matchedTime: `${season} ${yr}`,
					reason: `${season} ${yr} is already in the past as of ${ctx.todayLabel}`
				};
			}
			continue;
		}

		// 2. Unqualified "this summer" / "this spring"
		const thisSeason = sentenceSlice.match(/\bthis\s+(winter|spring|summer|fall|autumn)\b/i);
		if (thisSeason) {
			const season = thisSeason[1];
			if (isSeasonPast(season, ctx.year, ctx.year, ctx.month)) {
				return {
					phrase: fullSnippet,
					matchedTime: `this ${season}`,
					reason: `${season} ${ctx.year} is already in the past as of ${ctx.todayLabel}`
				};
			}
			continue;
		}

		// 3. Quarter + year (e.g. "Q2 2026")
		const quarterYear = sentenceSlice.match(/\bQ([1-4])\s+(20\d{2})\b/i);
		if (quarterYear) {
			const q = Number(quarterYear[1]);
			const yr = Number(quarterYear[2]);
			if (isQuarterPast(q, yr, ctx.year, ctx.month)) {
				return {
					phrase: fullSnippet,
					matchedTime: `Q${q} ${yr}`,
					reason: `Q${q} ${yr} is already in the past as of ${ctx.todayLabel}`
				};
			}
			continue;
		}

		// 4. Month + year (e.g. "July 2026", "late August 2026")
		const monthYear = sentenceSlice.match(
			/\b(?:(?:early|mid|late)[-\s]+)?(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(20\d{2})\b/i
		);
		if (monthYear) {
			const mo = MONTH_LOOKUP[monthYear[1].toLowerCase()];
			const yr = Number(monthYear[2]);
			if (mo && isMonthPast(mo, yr, ctx.year, ctx.month)) {
				return {
					phrase: fullSnippet,
					matchedTime: `${monthYear[1]} ${yr}`,
					reason: `${monthYear[1]} ${yr} is already in the past as of ${ctx.todayLabel}`
				};
			}
			continue;
		}

		// 5. Bare past year (e.g. "slated to open in 2025", "expected in late 2024")
		const bareYear = sentenceSlice.match(/\b(20\d{2})\b/);
		if (bareYear) {
			const yr = Number(bareYear[1]);
			if (yr < ctx.year) {
				return {
					phrase: text.slice(windowStart, m.index + m[0].length + (bareYear.index ?? 0) + 4).trim(),
					matchedTime: String(yr),
					reason: `${yr} is already in the past as of ${ctx.todayLabel}`
				};
			}
		}
	}

	return null;
}

/**
 * Determines whether a Building Field Note should trigger a targeted 2nd-hop
 * Detective web verification by business name to resolve past/unconfirmed openings.
 */
export function shouldRunDetectiveFollowUp(
	summary: string,
	verdictTag: string | undefined,
	hasConfirmedPlaceStatus: boolean,
	now: Date = new Date()
): { needed: boolean; reason: string; staleMatch: StaleFutureMatch | null } {
	const staleMatch = detectStaleFutureOpening(summary, now);
	if (staleMatch) {
		return { needed: true, reason: 'stale-future-tense', staleMatch };
	}

	if (hasConfirmedPlaceStatus) {
		return { needed: false, reason: 'confirmed-by-places', staleMatch: null };
	}

	const mentionsPlannedOpening =
		/\b(?:slated|scheduled|targeting|targeted|aiming|aimed|planned|announced|applied\s+for|liquor\s+license|coming\s+soon|expected\s+to\s+open|build-?out|debut)\b/i.test(
			summary
		);
	const alreadyConfirmsLiveStatus =
		/\b(?:now\s+open|currently\s+open|opened\s+in|open\s+and\s+operating|reviews\s+on\s+google|permanently\s+closed|closed\s+in\s+202[5-9]|never\s+opened|cancelled|canceled)\b/i.test(
			summary
		);
	const isPendingVerdict = Boolean(
		verdictTag && /\b(?:build-?out|planned|upcoming|pending|opening)\b/i.test(verdictTag)
	);

	if ((mentionsPlannedOpening || isPendingVerdict) && !alreadyConfirmsLiveStatus) {
		return { needed: true, reason: 'unconfirmed-opening', staleMatch: null };
	}

	return { needed: false, reason: 'clean', staleMatch: null };
}

/**
 * Fast-moving statuses (buildouts, planned openings, recent turnovers, active listings)
 * use a shorter 24h cache window so newly opened spots flip to "Now open" quickly.
 */
export function isFastMovingVerdict(verdictTag?: string): boolean {
	if (!verdictTag) return false;
	return /\b(?:build-?out|planned|opening|upcoming|pending|turnover|listing|delayed|unconfirmed)\b/i.test(
		verdictTag
	);
}

/**
 * Extracts likely named businesses from a draft Field Note so the Detective 2nd-hop
 * can cross-check them directly against Google Places before rewriting.
 */
export function extractCandidateNamesFromText(text: string): string[] {
	if (!text) return [];
	const candidates: string[] = [];
	const skipExact =
		/^(?:The|This|That|NYC|New York|Manhattan|Brooklyn|Queens|Bronx|Staten Island|Chelsea|SoHo|Tribeca|Midtown|Harlem|Astoria|Williamsburg|Bushwick|Upper|Lower|East|West|North|South|Department|DOF|DOB|SLA|DOHMH|DCWP|OATH|Google|Resy|Yelp|Eater|January|February|March|April|May|June|July|August|September|October|November|December|Winter|Spring|Summer|Fall|Autumn|Although|However|While|Since|After|Before|Originally|Initially|Previously|Building|Storefront|Commercial|Retail|Ground)$/i;
	const skipFirstWord =
		/^(?:The|This|That|Although|However|While|Since|After|Before|Originally|Initially|Previously|Meanwhile|Department|DOF|DOB|SLA|DOHMH|DCWP|OATH|January|February|March|April|May|June|July|August|September|October|November|December|Winter|Spring|Summer|Fall|Autumn)$/i;

	const re =
		/\b([A-Z][A-Za-z0-9&'’.-]+(?:\s+(?:[A-Z][A-Za-z0-9&'’.-]+|of|the|&|and|la|le|de)){0,3})\s+(?:is|was|were|had|has|applied|filed|targeted|targeting|announced|slated|scheduled|planned|expected|opened|debuted|will|aims?|aimed)\b/g;

	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const name = m[1].trim();
		if (name.length < 3 || name.length > 42) continue;
		const firstWord = name.split(/\s+/)[0];
		if (skipExact.test(name) || skipFirstWord.test(firstWord)) continue;
		if (!candidates.includes(name)) candidates.push(name);
		if (candidates.length >= 2) break;
	}
	return candidates;
}
