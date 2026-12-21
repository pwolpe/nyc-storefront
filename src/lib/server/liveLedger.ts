import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveReconciliation } from '$lib/types';

const MAX_AGE_MS = 1000 * 60 * 60 * 24 * 90; // 90 days
const MAX_ENTRIES = 5000;

class LiveReconciliationLedger {
	private map = new Map<string, LiveReconciliation>();
	private filePath: string | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;

	constructor() {
		try {
			const dir = process.env.CACHE_DIR || '/tmp/nycstorefront-cache';
			mkdirSync(dir, { recursive: true });
			this.filePath = join(dir, 'live-reconciliations-v1.json');
			const raw = readFileSync(this.filePath, 'utf8');
			const parsed = JSON.parse(raw) as Record<string, LiveReconciliation>;
			const now = Date.now();
			for (const [bbl, rec] of Object.entries(parsed)) {
				if (!rec || !rec.verifiedAt) continue;
				const ts = Date.parse(rec.verifiedAt);
				if (Number.isFinite(ts) && now - ts < MAX_AGE_MS) {
					this.map.set(bbl, rec);
				}
			}
		} catch {
			// Fresh ledger or read-only runtime
		}
	}

	get(bbl: string): LiveReconciliation | null {
		const clean = (bbl || '').split('.')[0].trim();
		if (!clean) return null;
		const hit = this.map.get(clean);
		if (!hit) return null;
		const ts = Date.parse(hit.verifiedAt);
		if (!Number.isFinite(ts) || Date.now() - ts >= MAX_AGE_MS) {
			this.map.delete(clean);
			return null;
		}
		return hit;
	}

	record(rec: LiveReconciliation): LiveReconciliation | null {
		const clean = (rec.bbl || '').split('.')[0].trim();
		if (!/^[1-5]\d{9}$/.test(clean)) return null;
		const fallbackName =
			rec.status === 'vacant'
				? 'Vacant storefront'
				: rec.status === 'closed'
					? 'Closed storefront'
					: rec.status === 'demolished'
						? 'Demolished'
						: rec.status === 'redevelopment'
							? 'Under construction'
							: '';
		const bizName = (rec.businessName || fallbackName).trim().slice(0, 80);
		if (!bizName) return null;

		const existing = this.map.get(clean);
		const previousRecord =
			rec.previousRecord !== undefined
				? rec.previousRecord
				: existing
					? {
							status: existing.status,
							businessName: existing.businessName,
							source: existing.source,
							verifiedAt: existing.verifiedAt,
							dofYear: existing.dofYear,
							note: existing.note ?? null
						}
					: null;

		const normalized: LiveReconciliation = {
			...rec,
			bbl: clean,
			businessName: bizName,
			previousRecord
		};
		if (this.map.has(clean)) this.map.delete(clean);
		this.map.set(clean, normalized);
		while (this.map.size > MAX_ENTRIES) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) break;
			this.map.delete(oldest);
		}
		this.schedulePersist();
		return normalized;
	}

	delete(bbl: string): void {
		const clean = (bbl || '').split('.')[0].trim();
		if (clean && this.map.delete(clean)) {
			this.schedulePersist();
		}
	}

	restorePrevious(bbl: string): LiveReconciliation | null {
		const clean = (bbl || '').split('.')[0].trim();
		if (!clean) return null;
		const existing = this.map.get(clean);
		if (!existing) return null;
		if (existing.previousRecord) {
			const restored: LiveReconciliation = {
				bbl: clean,
				status: existing.previousRecord.status,
				businessName: existing.previousRecord.businessName,
				source: existing.previousRecord.source,
				verifiedAt: existing.previousRecord.verifiedAt,
				dofYear: existing.previousRecord.dofYear,
				note: existing.previousRecord.note ?? null,
				previousRecord: null
			};
			this.map.set(clean, restored);
			this.schedulePersist();
			return restored;
		}
		this.map.delete(clean);
		this.schedulePersist();
		return null;
	}

	getAll(): Record<string, LiveReconciliation> {
		const now = Date.now();
		const out: Record<string, LiveReconciliation> = {};
		for (const [bbl, rec] of this.map.entries()) {
			const ts = Date.parse(rec.verifiedAt);
			if (Number.isFinite(ts) && now - ts < MAX_AGE_MS) {
				out[bbl] = rec;
			}
		}
		return out;
	}

	private schedulePersist(): void {
		if (!this.filePath || this.saveTimer) return;
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			if (!this.filePath) return;
			try {
				writeFileSync(this.filePath, JSON.stringify(this.getAll()), 'utf8');
			} catch {
				// Non-fatal
			}
		}, 1200);
	}
}

let singleton: LiveReconciliationLedger | null = null;

function getLedger(): LiveReconciliationLedger {
	if (!singleton) singleton = new LiveReconciliationLedger();
	return singleton;
}

export function getLiveReconciliation(bbl: string): LiveReconciliation | null {
	return getLedger().get(bbl);
}

export function recordLiveReconciliation(rec: LiveReconciliation): LiveReconciliation | null {
	return getLedger().record(rec);
}

export function clearLiveReconciliation(bbl: string): void {
	getLedger().delete(bbl);
}

export function restorePreviousReconciliation(bbl: string): LiveReconciliation | null {
	return getLedger().restorePrevious(bbl);
}

export function getAllLiveReconciliations(): Record<string, LiveReconciliation> {
	return getLedger().getAll();
}
