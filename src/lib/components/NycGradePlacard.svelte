<script lang="ts">
	import { cite } from '$lib/cite';

	/**
	 * Restrained inline NYC official-style letter-grade micro-placards:
	 * - kind="food": NYC DOHMH Restaurant Sanitary Inspection Grade (A / B / C / Pending)
	 * - kind="energy": NYC DOB Local Law 33 Building Energy Efficiency Rating (A / B / C / D + score)
	 */
	let {
		kind,
		grade,
		score = null,
		date = null,
		label = null
	}: {
		kind: 'food' | 'energy';
		grade: 'A' | 'B' | 'C' | 'D' | 'Pending';
		score?: number | null;
		date?: string | null;
		label?: string | null;
	} = $props();

	const foodTitle = $derived.by(() => {
		const who = label ? `${label} — ` : '';
		const dt = date ? ` (${date.slice(0, 7)})` : '';
		if (grade === 'Pending') {
			return `${who}NYC DOHMH Health Inspection: Grade Pending${dt} — awaiting re-inspection or hearing before a final A, B, or C grade is posted`;
		}
		return `${who}NYC DOHMH Sanitary Inspection Grade ${grade}${dt}`;
	});

	const energyTitle = $derived.by(() => {
		const sc = score !== null && Number.isFinite(score) ? ` · Score ${score}/100` : '';
		const yr = date ? ` (${date.slice(0, 4)} filing)` : '';
		return `NYC Local Law 33 Building Energy Efficiency Rating: Grade ${grade}${sc}${yr}`;
	});
</script>

{#if kind === 'food'}
	<span
		class="nyc-placard-wrap"
		aria-label={foodTitle}
		use:cite={{
			source: 'dohmh_inspections',
			field: 'grade & grade_date',
			detail: foodTitle,
			asOf: date ? `Graded ${date.slice(0, 7)}` : undefined
		}}
	>
		<span class="nyc-food-sign g-{grade.toLowerCase()}">
			{#if grade === 'Pending'}
				<span class="fs-pending">Grade Pending</span>
			{:else}
				<span class="fs-letter">{grade}</span>
			{/if}
		</span>
	</span>
{:else}
	<span
		class="nyc-placard-wrap"
		aria-label={energyTitle}
		use:cite={{
			source: 'll84_energy',
			field: 'energy_star_score & letter_grade',
			detail: energyTitle,
			asOf: date ? `${date.slice(0, 4)} filing` : undefined
		}}
	>
		<span class="nyc-energy-sign g-{grade.toLowerCase()}">
			<span class="es-head">ENERGY</span>
			<span class="es-letter">{grade}</span>
			{#if score !== null && Number.isFinite(score)}
				<span class="es-score">{score}</span>
			{/if}
		</span>
	</span>
{/if}

<style>
	.nyc-placard-wrap {
		position: relative;
		display: inline-flex;
		align-items: center;
		vertical-align: middle;
		cursor: default;
		outline: none;
	}

	.nyc-tooltip {
		position: absolute;
		left: 50%;
		top: calc(100% + 7px);
		transform: translateX(-50%) translateY(-2px);
		z-index: 40;
		width: max-content;
		max-width: 260px;
		padding: 6px 9px;
		border-radius: 6px;
		background: #171717;
		color: #ffffff;
		font-family: var(--font-sans);
		font-size: 11px;
		font-weight: 500;
		line-height: 1.4;
		letter-spacing: 0;
		text-align: left;
		white-space: normal;
		box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
		opacity: 0;
		visibility: hidden;
		pointer-events: none;
		transition: opacity 110ms ease, transform 110ms ease, visibility 110ms ease;
	}

	.nyc-placard-wrap:hover .nyc-tooltip {
		opacity: 1;
		visibility: visible;
		transform: translateX(-50%) translateY(0);
	}
	/* Iconic NYC DOHMH restaurant window placard — kept tiny (19x20px) so it informs without shouting */
	.nyc-food-sign {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 19px;
		height: 20px;
		border-radius: 3px;
		border: 1.5px solid #0057b8;
		background: #0057b8;
		color: #ffffff;
		font-family: var(--font-sans);
		font-weight: 800;
		font-size: 12px;
		line-height: 1;
		flex-shrink: 0;
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.28);
		vertical-align: middle;
	}

	.nyc-food-sign.g-a {
		background: #0057b8;
		border-color: #004494;
	}

	.nyc-food-sign.g-b {
		background: #1d7a46;
		border-color: #155c34;
	}

	.nyc-food-sign.g-c {
		background: #d95f02;
		border-color: #b04b00;
	}

	.nyc-food-sign.g-pending {
		width: auto;
		height: 22px;
		padding: 0 7px;
		border-radius: 5px;
		border-width: 1px;
		background: #f3f4f6;
		border-color: #9ca3af;
		color: #374151;
		box-shadow: none;
	}

	.fs-letter {
		letter-spacing: -0.02em;
	}

	.fs-pending {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.01em;
		white-space: nowrap;
	}

	/* Iconic NYC DOB Local Law 33 Building Energy Efficiency plaque — compact 22px inline stamp */
	.nyc-energy-sign {
		display: inline-flex;
		align-items: stretch;
		height: 22px;
		border-radius: 4px;
		border: 1px solid #1e3a8a;
		background: #ffffff;
		overflow: hidden;
		flex-shrink: 0;
		vertical-align: middle;
		line-height: 1;
	}

	.es-head {
		display: inline-flex;
		align-items: center;
		padding: 0 5px;
		background: #1e3a8a;
		color: #ffffff;
		font-family: var(--font-mono);
		font-size: 8.5px;
		font-weight: 700;
		letter-spacing: 0.06em;
	}

	.es-letter {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 19px;
		padding: 0 4px;
		font-family: var(--font-sans);
		font-size: 12.5px;
		font-weight: 800;
	}

	.nyc-energy-sign.g-a .es-letter {
		color: #15803d;
		background: #f0fdf4;
	}

	.nyc-energy-sign.g-b .es-letter {
		color: #1d4ed8;
		background: #eff6ff;
	}

	.nyc-energy-sign.g-c .es-letter {
		color: #b45309;
		background: #fffbeb;
	}

	.nyc-energy-sign.g-d .es-letter {
		color: #b91c1c;
		background: #fef2f2;
	}

	.es-score {
		display: inline-flex;
		align-items: center;
		padding: 0 5px;
		border-left: 1px solid rgba(30, 58, 138, 0.16);
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: #334155;
		background: #f8fafc;
	}
</style>
