export type TenantSnapshotTuple = [string, string, string, 'a' | 'r' | 'f', string];
export type TenantHistoryTuple = [string, string, 'R' | 'D', string, string];

export function diffAndArchiveVanishedTenants(opts: {
	prevByBbl: Record<string, TenantSnapshotTuple[]>;
	nextByBbl: Record<string, TenantSnapshotTuple[]>;
	existingHistory?: Record<string, TenantHistoryTuple[]>;
	succeededSources: Set<string> | string[];
	todayIso?: string;
	maxPerBbl?: number;
}): {
	byBbl: Record<string, TenantHistoryTuple[]>;
	newlyArchived: number;
	totalEntries: number;
}
