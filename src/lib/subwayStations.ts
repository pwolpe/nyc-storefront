import rawStations from './data/subwayStations.json' with { type: 'json' };

type StationTuple = [string, number, number, string];
const STATIONS = rawStations as StationTuple[];

export interface NearbySubwayStop {
	name: string;
	routes: string[];
	walkMin: number;
	distanceMiles: number;
}

const MTA_COLORS: Record<string, { bg: string; fg: string }> = {
	'1': { bg: '#EE352E', fg: '#FFFFFF' },
	'2': { bg: '#EE352E', fg: '#FFFFFF' },
	'3': { bg: '#EE352E', fg: '#FFFFFF' },
	'4': { bg: '#00933C', fg: '#FFFFFF' },
	'5': { bg: '#00933C', fg: '#FFFFFF' },
	'6': { bg: '#00933C', fg: '#FFFFFF' },
	'7': { bg: '#B933AD', fg: '#FFFFFF' },
	A: { bg: '#0039A6', fg: '#FFFFFF' },
	C: { bg: '#0039A6', fg: '#FFFFFF' },
	E: { bg: '#0039A6', fg: '#FFFFFF' },
	B: { bg: '#FF6319', fg: '#FFFFFF' },
	D: { bg: '#FF6319', fg: '#FFFFFF' },
	F: { bg: '#FF6319', fg: '#FFFFFF' },
	M: { bg: '#FF6319', fg: '#FFFFFF' },
	G: { bg: '#6CBE45', fg: '#FFFFFF' },
	J: { bg: '#996633', fg: '#FFFFFF' },
	Z: { bg: '#996633', fg: '#FFFFFF' },
	L: { bg: '#A7A9AC', fg: '#FFFFFF' },
	N: { bg: '#FCCC0A', fg: '#111111' },
	Q: { bg: '#FCCC0A', fg: '#111111' },
	R: { bg: '#FCCC0A', fg: '#111111' },
	W: { bg: '#FCCC0A', fg: '#111111' },
	S: { bg: '#808183', fg: '#FFFFFF' },
	SIR: { bg: '#0039A6', fg: '#FFFFFF' }
};

export function mtaLineStyle(route: string): { bg: string; fg: string } {
	return MTA_COLORS[route.toUpperCase()] || { bg: '#475569', fg: '#FFFFFF' };
}

/**
 * 0ms nearest NYC subway complexes from static MTA coordinates (445 complexes).
 * Uses equirectangular NYC projection * 1.24 street-grid detour factor at 80m/min (~3 mph walking pace).
 */
export function nearestSubwayStops(
	lat: number | null | undefined,
	lng: number | null | undefined,
	limit = 3
): NearbySubwayStop[] {
	if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
	const cosLat = Math.cos((lat * Math.PI) / 180);
	const mPerDegLat = 111320;
	const mPerDegLng = 111320 * cosLat;

	const scored: Array<{ name: string; routes: string[]; distM: number }> = [];
	for (let i = 0; i < STATIONS.length; i++) {
		const [name, sLat, sLng, rStr] = STATIONS[i];
		const dy = (sLat - lat) * mPerDegLat;
		const dx = (sLng - lng) * mPerDegLng;
		const distM = Math.hypot(dx, dy);
		if (distM > 1400) continue; // ignore stops > ~20 min walk away
		scored.push({
			name,
			routes: rStr.split(' ').filter(Boolean),
			distM
		});
	}

	scored.sort((a, b) => a.distM - b.distM);

	// Prefer distinct line sets so we show 3 genuinely useful transit options (e.g. C/E, 1, F/M)
	const out: NearbySubwayStop[] = [];
	const seenRouteKeys = new Set<string>();
	for (const s of scored) {
		const rKey = s.routes.join(',');
		if (seenRouteKeys.has(rKey) && out.length >= 1) continue;
		seenRouteKeys.add(rKey);
		const walkMeters = s.distM * 1.24;
		const walkMin = Math.max(1, Math.round(walkMeters / 80));
		out.push({
			name: s.name,
			routes: s.routes.slice(0, 5),
			walkMin,
			distanceMiles: Math.round((walkMeters / 1609.34) * 100) / 100
		});
		if (out.length >= limit) break;
	}
	return out;
}
