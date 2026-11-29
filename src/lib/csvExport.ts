/**
 * Tiny zero-dependency CSV download helper for corridor, block, landlord,
 * district, and Live Pulse reports (built for reporters, BIDs, and block associations).
 */
export function downloadCsv(
	filename: string,
	headers: string[],
	rows: Array<Array<string | number | boolean | null | undefined>>
): void {
	const esc = (v: string | number | boolean | null | undefined): string => {
		if (v === null || v === undefined) return '';
		const s = String(v);
		if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
		return s;
	};
	const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
	const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
