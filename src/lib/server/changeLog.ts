import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface VerifiedChangeEvent {
	id: string;
	at: string;
	bbl: string;
	address: string;
	borough: string;
	href: string;
	kind: 'reopened' | 'closed' | 'demolished' | 'redevelopment' | 'for_lease';
	label: string;
	note: string;
	source: 'local_tip_verified' | 'live_reconciliation';
}

const MAX_EVENTS = 250;
let loaded = false;
let events: VerifiedChangeEvent[] = [];

function resolvePath(): string {
	const dir = process.env.CACHE_DIR || join(process.cwd(), '.cache');
	return join(dir, 'verified-changes-v1.json');
}

function ensureLoaded(): void {
	if (loaded) return;
	loaded = true;
	const p = resolvePath();
	if (!existsSync(p)) return;
	try {
		const raw = JSON.parse(readFileSync(p, 'utf8')) as { events?: VerifiedChangeEvent[] };
		if (Array.isArray(raw?.events)) events = raw.events;
	} catch {
		events = [];
	}
}

function persist(): void {
	const p = resolvePath();
	try {
		const dir = dirname(p);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		const tmp = `${p}.tmp`;
		writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), events }), 'utf8');
		renameSync(tmp, p);
	} catch {
		// non-fatal
	}
}

export function recordVerifiedChange(evt: Omit<VerifiedChangeEvent, 'id' | 'at'>): VerifiedChangeEvent {
	ensureLoaded();
	const entry: VerifiedChangeEvent = {
		...evt,
		id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
		at: new Date().toISOString()
	};
	// Deduplicate same BBL + kind within last 24h
	const cutoff = Date.now() - 1000 * 60 * 60 * 24;
	events = [
		entry,
		...events.filter(
			(e) =>
				!(
					e.bbl === entry.bbl &&
					e.kind === entry.kind &&
					new Date(e.at).getTime() > cutoff
				)
		)
	].slice(0, MAX_EVENTS);
	persist();
	return entry;
}

export function getRecentVerifiedChanges(sinceHours = 24 * 30): VerifiedChangeEvent[] {
	ensureLoaded();
	const cutoff = Date.now() - sinceHours * 3600 * 1000;
	return events.filter((e) => new Date(e.at).getTime() >= cutoff);
}
