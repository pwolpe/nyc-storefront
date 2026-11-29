<script lang="ts">
	import type {
		BuildingAcrisItem,
		BuildingDossier,
		BuildingLivePlace,
		LiveReconciliation,
		ResidentialProfile
	} from '$lib/types';

	let {
		dossier,
		residential = null,
		acris = [],
		livePlaces = [],
		liveReconciliation = null
	}: {
		dossier: BuildingDossier;
		residential?: ResidentialProfile | null;
		acris?: BuildingAcrisItem[];
		livePlaces?: BuildingLivePlace[];
		liveReconciliation?: LiveReconciliation | null;
	} = $props();

	let question = $state('');
	let askedQuestion = $state('');
	let answer = $state('');
	let citations = $state<Array<{ title: string; url: string }>>([]);
	let loading = $state(false);
	let activeController: AbortController | null = null;

	// Reset cleanly when switching buildings
	let lastBbl = $state('');
	$effect(() => {
		if (dossier.bbl !== lastBbl) {
			lastBbl = dossier.bbl;
			activeController?.abort();
			question = '';
			askedQuestion = '';
			answer = '';
			citations = [];
			loading = false;
		}
	});

	// Smart contextual 1-click starter chips tailored to THIS exact building
	const starterChips = $derived.by(() => {
		const chips: string[] = [];
		const latest = dossier.dofHistory[0];
		if (residential?.rentStabilization) {
			chips.push('Rent stabilization trend?');
		} else if (residential && residential.units.length >= 3) {
			chips.push('Top unit sales & bulk owners?');
		}
		if (latest && latest.vacant > 0 && liveReconciliation?.status !== 'reopened') {
			chips.push('Why is it empty?');
		} else if (dossier.tenants.length > 0 || dossier.dofHistory.length > 0) {
			chips.push('What was here before?');
		}
		if (
			(residential?.taxAbatements && residential.taxAbatements.length > 0) ||
			residential?.hpdViolations ||
			residential?.energyGrade ||
			dossier.activeSidewalkShed
		) {
			chips.push('Building health & taxes?');
		} else if (acris.length > 0 || dossier.assessedTotal) {
			chips.push('Sales & mortgage history?');
		}
		return chips.slice(0, 3);
	});

	function buildFactsContext(): string {
		const lines: string[] = [];
		lines.push(
			`Property: ${dossier.address}, ${dossier.borough} ${dossier.zipcode || ''}; Built ${dossier.yearBuilt || 'unknown'}; ${dossier.floors || '?'} floors; ${dossier.landUseLabel} (Class ${dossier.bldgClass || '?'}, Zoning ${dossier.zoning || '?'}); Lot ${dossier.lotFrontFt || '?'}x${dossier.lotDepthFt || '?'}ft; Bldg ${dossier.bldgAreaSqft || '?'} sqft; Retail ${dossier.retailAreaSqft || 0} sqft; Units: ${dossier.unitsRes} res / ${dossier.unitsTotal} total; Owner: ${dossier.ownerName}; Tax Assessed: $${dossier.assessedTotal?.toLocaleString() || '?'}.`
		);
		if (dossier.historicDistrict || dossier.landmarkName) {
			lines.push(`Landmark/Historic: ${dossier.historicDistrict || dossier.landmarkName}.`);
		}
		if (dossier.unusedFarRatio && dossier.builtFar && dossier.maxAllowedFar) {
			lines.push(
				`FAR: built ${dossier.builtFar} of ${dossier.maxAllowedFar} max (${Math.round(dossier.unusedFarRatio * 100)}% unused air rights).`
			);
		}
		if (dossier.activeSidewalkShed) {
			lines.push(
				`Active DOB Sidewalk Shed: issued ${dossier.activeSidewalkShed.issuedDate}, expires ${dossier.activeSidewalkShed.expiredDate} (~${dossier.activeSidewalkShed.monthsUp} months up).`
			);
		}
		if (liveReconciliation) {
			lines.push(
				`Live status: ${liveReconciliation.status} (${liveReconciliation.businessName}${liveReconciliation.rating ? `, ${liveReconciliation.rating}★/${liveReconciliation.reviewCount} reviews` : ''}).`
			);
		}
		if (livePlaces.length > 0) {
			lines.push(
				`Google Places live: ${livePlaces
					.slice(0, 4)
					.map((p) => `${p.name} [${p.businessStatus}${p.rating ? ` ${p.rating}★` : ''}]`)
					.join('; ')}.`
			);
		}
		if (dossier.dofHistory.length > 0) {
			lines.push(
				`DOF Storefront History: ${dossier.dofHistory
					.slice(0, 7)
					.map((y) => `${y.year}: ${y.vacant}/${y.total} vacant`)
					.join(', ')} (consecutive vacant yrs: ${dossier.consecutiveVacantYears}).`
			);
		}
		if (dossier.tenants.length > 0) {
			lines.push(
				`NYC Tenant Records: ${dossier.tenants
					.slice(0, 6)
					.map((t) => `${t.name} (${t.category}, ${t.status}, ${t.firstDate || '?'}..${t.lastDate || '?'})`)
					.join('; ')}.`
			);
		}
		if (dossier.permits.length > 0) {
			lines.push(
				`Recent DOB Permits: ${dossier.permits
					.slice(0, 4)
					.map((p) => `${p.date} ${p.jobType} ${p.workType}: ${p.description.slice(0, 90)}`)
					.join('; ')}.`
			);
		}
		if (acris.length > 0) {
			lines.push(
				`ACRIS Deeds/Mortgages: ${acris
					.slice(0, 5)
					.map((a) => `${a.date} ${a.label}${a.amount ? ` $${a.amount.toLocaleString()}` : ''}`)
					.join('; ')}.`
			);
		}
		if (residential) {
			const rParts = [`${residential.ownershipLabel} (${residential.residentialUnitCount} res units)`];
			if (residential.stats.medianSalePrice) {
				rParts.push(`median sale $${residential.stats.medianSalePrice.toLocaleString()}`);
			}
			if (residential.stats.medianPricePerSqft) {
				rParts.push(`median $${residential.stats.medianPricePerSqft}/sf`);
			}
			if (residential.estBuildingAnnualTax) {
				rParts.push(`est annual tax $${residential.estBuildingAnnualTax.toLocaleString()}`);
			}
			if (residential.sponsorConcentration) {
				rParts.push(
					`top holder ${residential.sponsorConcentration.topOwner} owns ${residential.sponsorConcentration.unitCount} units (${residential.sponsorConcentration.pctOfUnits}%)`
				);
			}
			lines.push(`Residential Profile: ${rParts.join(', ')}.`);
			if (residential.rentStabilization) {
				const rs = residential.rentStabilization;
				lines.push(
					`DOF Rent Stabilization: ${rs.latestUnits} units in ${rs.latestYear} (was ${rs.earliestUnits} in ${rs.earliestYear}, net ${rs.netChange >= 0 ? '+' : ''}${rs.netChange}, peak ${rs.peakUnits}).`
				);
			}
			if (residential.hpdViolations) {
				const h = residential.hpdViolations;
				lines.push(`HPD Open Violations: ${h.openTotal} total (${h.openClassC} Class C hazardous, ${h.openClassB} B, ${h.openClassA} A).`);
			}
			if (residential.energyGrade?.grade) {
				const eg = residential.energyGrade;
				lines.push(
					`NYC LL33 Energy Grade: ${eg.grade} (score ${eg.score}/100, ${eg.reportYear || 'latest'}${eg.ghgTons ? `, ${eg.ghgTons} tons CO2e/yr` : ''}).`
				);
			}
			if (residential.bedbugReport) {
				const bb = residential.bedbugReport;
				lines.push(
					`HPD Bedbug Filing (${bb.filingDate}): ${bb.infestedUnits} infested units (${bb.eradicatedUnits} eradicated) of ${bb.totalUnits || '?'} units.`
				);
			}
			if (residential.taxAbatements && residential.taxAbatements.length > 0) {
				lines.push(
					`DOF Tax Abatements: ${residential.taxAbatements.map((a) => `${a.program} (code ${a.code})`).join(', ')}.`
				);
			}
			if (residential.taxLien) {
				lines.push(
					`DOF Tax Lien Sale: ${residential.taxLien.cycle} (${residential.taxLien.month}${residential.taxLien.waterDebtOnly ? ', water debt only' : ''}).`
				);
			}
			if (residential.facadeSafety) {
				lines.push(
					`NYC DOB Local Law 11 (FISP) Façade Safety: ${residential.facadeSafety.label}${residential.facadeSafety.cycle ? ` (Cycle ${residential.facadeSafety.cycle})` : ''}.`
				);
			}
			if (residential.marshalEvictions && residential.marshalEvictions.total > 0) {
				const ev = residential.marshalEvictions;
				lines.push(
					`NYC Marshal Executed Evictions (2017–2026): ${ev.total} total (${ev.commercial} commercial, ${ev.residential} residential${ev.latestDate ? `, latest ${ev.latestDate}` : ''}).`
				);
			}
			if (residential.blockComps && residential.blockComps.length > 0) {
				lines.push(
					`Same-Block Comps: ${residential.blockComps
						.slice(0, 3)
						.map((c) => `${c.address} $${c.medianPrice.toLocaleString()}${c.medianPsf ? ` ($${c.medianPsf}/sf)` : ''}`)
						.join('; ')}.`
				);
			}
		}
		if (dossier.oathCases.length > 0) {
			lines.push(`OATH Tickets: ${dossier.oathCases.length} recent (latest ${dossier.oathCases[0].date}: ${dossier.oathCases[0].respondent} — ${dossier.oathCases[0].description.slice(0, 80)}).`);
		}
		if (dossier.complaints311.length > 0) {
			lines.push(`311 Complaints (2023+): ${dossier.complaints311.length} recent (top: ${dossier.complaints311[0].type}).`);
		}
		return lines.join('\n');
	}

	async function runAsk(qText: string) {
		const clean = qText.trim();
		if (!clean || loading) return;
		activeController?.abort();
		const controller = new AbortController();
		activeController = controller;

		askedQuestion = clean;
		question = '';
		answer = '';
		citations = [];
		loading = true;

		try {
			const resp = await fetch('/api/ai/building-ask', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/x-ndjson, application/json'
				},
				body: JSON.stringify({
					bbl: dossier.bbl,
					address: dossier.address,
					borough: dossier.borough,
					question: clean,
					facts: buildFactsContext()
				}),
				signal: controller.signal
			});
			if (!resp.ok) {
				answer = 'Unable to answer right now — try again in a moment.';
				return;
			}
			const ct = resp.headers.get('content-type') || '';
			if (ct.includes('ndjson') && resp.body) {
				const reader = resp.body.getReader();
				const decoder = new TextDecoder();
				let buf = '';
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					buf += decoder.decode(value, { stream: true });
					let nl: number;
					while ((nl = buf.indexOf('\n')) !== -1) {
						const line = buf.slice(0, nl).trim();
						buf = buf.slice(nl + 1);
						if (!line) continue;
						try {
							const ev = JSON.parse(line) as {
								type?: string;
								delta?: string;
								answer?: string;
								citations?: Array<{ title: string; url: string }>;
								message?: string;
							};
							if (ev.type === 'token' && ev.delta) {
								answer += ev.delta;
							} else if (ev.type === 'done') {
								if (ev.answer) answer = ev.answer;
								if (Array.isArray(ev.citations)) citations = ev.citations.slice(0, 4);
							} else if (ev.type === 'error' && ev.message) {
								answer = ev.message;
							}
						} catch {
							// ignore
						}
					}
				}
			} else {
				const data = (await resp.json()) as {
					answer?: string;
					citations?: Array<{ title: string; url: string }>;
				};
				answer = data.answer || '';
				citations = Array.isArray(data.citations) ? data.citations.slice(0, 4) : [];
			}
		} catch {
			if (!controller.signal.aborted) {
				answer = 'Unable to answer right now — try again in a moment.';
			}
		} finally {
			if (!controller.signal.aborted) loading = false;
		}
	}

	function clearAnswer() {
		activeController?.abort();
		askedQuestion = '';
		answer = '';
		loading = false;
	}
</script>

<div class="qa-wrap">
	<form
		class="qa-form"
		onsubmit={(e) => {
			e.preventDefault();
			runAsk(question);
		}}
	>
		<span class="qa-spark" aria-hidden="true">✦</span>
		<input
			type="text"
			bind:value={question}
			placeholder="Ask anything about {dossier.address}…"
			maxlength="200"
			aria-label="Ask a factual question about {dossier.address}"
		/>
		{#if question.trim()}
			<button type="submit" class="qa-go" disabled={loading}>
				{loading ? '…' : 'Ask →'}
			</button>
		{/if}
	</form>

	{#if !askedQuestion && starterChips.length > 0}
		<div class="qa-chips">
			{#each starterChips as chip}
				<button type="button" class="qa-chip" onclick={() => runAsk(chip)}>
					{chip}
				</button>
			{/each}
		</div>
	{/if}

	{#if askedQuestion}
		<div class="qa-answer" aria-live="polite">
			<div class="qa-a-head">
				<span class="qa-q-label">{askedQuestion}</span>
				<button type="button" class="qa-clear" onclick={clearAnswer} title="Dismiss answer">×</button>
			</div>
			<p class="qa-a-text">
				{#if answer}
					{answer}{#if loading}<span class="qa-caret" aria-hidden="true"></span>{/if}
				{:else}
					<span class="qa-thinking">Checking NYC records…</span>
				{/if}
			</p>
			{#if citations.length > 0}
				<div class="qa-cites">
					{#each citations as c}
						<a href={c.url} target="_blank" rel="noopener noreferrer" class="qa-cite" title={c.url}>
							{c.title} ↗
						</a>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.qa-wrap {
		margin-top: 6px;
		padding-top: 8px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.qa-form {
		display: flex;
		align-items: center;
		gap: 6px;
		background: var(--page);
		border: 1px solid var(--rule);
		border-radius: 6px;
		padding: 3px 6px 3px 8px;
		transition: border-color 0.14s ease, background 0.14s ease;
	}

	.qa-form:focus-within {
		border-color: var(--ink);
		background: #ffffff;
	}

	.qa-spark {
		font-size: 10px;
		color: var(--muted);
		flex: none;
	}

	.qa-form input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		font-family: var(--font-body);
		font-size: 12px;
		color: var(--ink);
		padding: 3px 0;
		outline: none;
	}

	.qa-form input::placeholder {
		color: var(--muted-light);
	}

	.qa-go {
		flex: none;
		border: 0;
		background: var(--ink);
		color: #ffffff;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 4px;
		cursor: pointer;
	}

	.qa-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.qa-chip {
		border: 1px solid var(--rule);
		background: transparent;
		color: var(--muted);
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 2px 7px;
		border-radius: 4px;
		cursor: pointer;
		transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
	}

	.qa-chip:hover {
		border-color: var(--ink);
		color: var(--ink);
		background: var(--page);
	}

	.qa-answer {
		background: var(--page);
		border: 1px solid var(--rule);
		border-radius: 6px;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.qa-a-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.qa-q-label {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 600;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}

	.qa-clear {
		border: 0;
		background: transparent;
		color: var(--muted);
		font-size: 14px;
		line-height: 1;
		cursor: pointer;
		padding: 0 3px;
	}

	.qa-clear:hover {
		color: var(--ink);
	}

	.qa-a-text {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.48;
		color: var(--ink);
	}

	.qa-thinking {
		color: var(--muted);
		font-family: var(--font-mono);
		font-size: 11px;
	}

	.qa-caret {
		display: inline-block;
		width: 6px;
		height: 12px;
		margin-left: 2px;
		vertical-align: -1px;
		background: var(--ink);
		animation: qaBlink 0.8s steps(2, start) infinite;
	}

	.qa-cites {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 2px;
	}

	.qa-cite {
		font-family: var(--font-mono);
		font-size: 9.5px;
		color: var(--muted);
		background: #ffffff;
		border: 1px solid var(--rule);
		border-radius: 999px;
		padding: 1.5px 7px;
		text-decoration: none;
		max-width: 190px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.qa-cite:hover {
		border-color: var(--ink);
		color: var(--ink);
	}

	@keyframes qaBlink {
		to {
			opacity: 0;
		}
	}
</style>
