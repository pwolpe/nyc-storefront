<script lang="ts">
	import type { PageData } from './$types';
	import { numFmt, pct } from '$lib/format';
	import { computeCurrentCityState } from '$lib/currentCityState';
	import { getLivePeriodLabels } from '$lib/currentVacancy';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();
	const meta = $derived(data.clustersData.meta);
	const cityState = $derived(computeCurrentCityState(data.clustersData, liveSignals.livePulse));
	const cityRate = $derived(cityState.currentRate);
	const dofYear = $derived(cityState.dofYear);
	const liveLabels = $derived(getLivePeriodLabels(dofYear));
	const hl = $derived(data.comptroller?.headline ?? null);

	const datasetGroups = $derived<Array<{ label: string; items: string[] }>>([
		{
			label: 'Vacancy & Live Turnover',
			items: [
				`NYC DOF Storefront Registry (2019–${dofYear}, deduplicated)`,
				'NYC Comptroller / Live XYZ Quarterly Census',
				'NYS Liquor Authority (SLA)',
				'DOB NOW Buildout, Sign & Demo Permits',
				'LPC Historic District & Storefront Permits',
				'DOI City Marshal Commercial Evictions',
				'NYC Sheriff / OATH Cannabis Enforcement',
				'Google Places Live Status & Websites',
				'Community Photo Check-Ins (Vision AI-verified)'
			]
		},
		{
			label: 'Blocks, Transit & Safety',
			items: [
				'NYC Planning MapPLUTO & Air Rights (FAR)',
				'CSCL Street Centerlines',
				'LPC Historic Districts, Landmarks & Architect Portfolios',
				'NYC SBS Business Improvement Districts',
				'MTA Subway Station Ridership',
				'NYC DOT Bi-Annual Pedestrian Foot Traffic',
				'NYC Planning Housing Pipeline (2020–2026)',
				'NYC Flood Vulnerability Index',
				'NYPD Motor Vehicle Collisions (Pedestrian & Cyclist Injuries)',
				'DOT Vision Zero 2029 Corridors, Corners & SIPs'
			]
		},
		{
			label: 'Tenants & Street Activity',
			items: [
				'DOHMH Restaurant Inspections, Letter Grades & Daily History Archive',
				'DCWP Operating Businesses',
				'NYS SLA Active, Pending & Inactive Licenses (1981–present)',
				'NYC Dining Opening Radar (New Permits + Pending Liquor)',
				'Michelin Guide NYC & James Beard Awards (Public Honors)',
				'NYC Historical Sidewalk Cafés',
				'Dining Out NYC & Open Restaurants Archive',
				'NYS Retail Food & OCM Cannabis Licenses',
				'OATH Enforcement & 311 Service Requests'
			]
		},
		{
			label: 'Ownership, Co-ops, Finance & Health',
			items: [
				'NYC ACRIS Deeds, Mortgages, Leases & Co-op Transfers',
				'ACRIS Personal Property UCC-1 Co-op Share Loans',
				'HPD Registrations, Managing Agent Portfolios & Litigation',
				'NYS Dept. of State Corporations & LLCs',
				'DOF FY2027 Assessment Roll & Rolling Sales',
				'DOF Co-op/Condo Comparable NOI',
				'Rent Stabilization (NYCDB / JustFix)',
				'Tax Abatements (421-a, J-51, ICAP, Co-op) & Lien Lists',
				'DOB Certificates of Occupancy, Elevators & Boilers',
				'LL84/33 Energy Grades, LL97 Carbon Fines & LL11 Façade',
				'DOB Sidewalk Sheds (Age & Renewals), Complaints, HPD Violations & Bedbugs'
			]
		},
		{
			label: 'Street & Archival Imagery',
			items: [
				'Google Street View (parcel-targeted)',
				'Mapillary Street-Level Imagery',
				'NYC Municipal Archives 1980s Tax Photos (80s.nyc)',
				'NYC Municipal Archives 1940s Tax Photos (1940s.nyc)'
			]
		}
	]);
</script>

<svelte:head>
	<title>About | NYC Storefront Vacancy</title>
	<meta
		name="description"
		content="How NYC Storefront Vacancy combines 25+ NYC public datasets, live turnover signals, archival photos, and AI diagnostics block by block."
	/>
	<meta property="og:url" content="https://nycstorefront.com/about" />
	<meta property="og:title" content="About — NYC Storefront Vacancy" />
	<meta
		property="og:description"
		content="How NYC Storefront Vacancy maps every commercial block in New York City from public records."
	/>
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="About — NYC Storefront Vacancy" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="About" />

	<main class="about-wrap">
		<article class="about-card surface">
			<!-- 1. Mission & Live Scope -->
			<header class="about-hero">
				<span class="kicker">About</span>
				<h1>Keeping New York’s ground floor alive</h1>
				<p class="lead">
					New York works best when ground-floor vacancy is low: when corners are lit up, small
					businesses can take a chance on a block, and streets feel alive. This site weaves
					25+ public datasets, live storefront signals, archival imagery, and AI diagnostics into
					one walkable map of every commercial block in the city.
				</p>

				<div class="hero-stats">
					<div class="hs-cell">
						<strong>{numFmt(meta.clusterCount)}</strong>
						<span>Street-aligned clusters</span>
					</div>
					<div class="hs-cell">
						<strong>{numFmt(meta.segmentCount)}</strong>
						<span>Walkable blocks</span>
					</div>
					<div class="hs-cell">
						<strong>{numFmt(cityState.totalStorefronts)}</strong>
						<span>
							Tracked storefronts · {pct(cityState.currentRate, 1)} empty{cityState.adjusted
								? ` (${liveLabels.shortRange} live)`
								: ''}
						</span>
					</div>
				</div>
			</header>

			<!-- 2. What the Site Does (4 crisp pillars) -->
			<section class="sec">
				<span class="kicker">What You Can Explore</span>
				<div class="pillar-grid">
					<div class="pillar">
						<strong>City → Cluster → Block → Door</strong>
						<p>
							Blocks are grouped into {numFmt(meta.clusterCount)} tight, street-aligned clusters
							rather than arbitrary ZIP codes (inspired by Justice Anthony Kennedy’s compactness
							argument in
							<a
								href="https://tile.loc.gov/storage-services/service/ll/usrep/usrep541/usrep541267/usrep541267.pdf"
								target="_blank"
								rel="noopener noreferrer"><em>Vieth v. Jubelirer</em> ↗</a
							>). Switch seamlessly between <strong>Storefronts</strong>, <strong>Dining</strong>,
							and <strong>Street Safety</strong> lenses across City, Cluster, and Block views, with a
							playable 2019–{liveLabels.currentYear} Time Machine and one-tap <em>Walk My Block</em>
							GPS mode.
						</p>
					</div>

					<div class="pillar">
						<strong>One Live Citywide Picture</strong>
						<p>
							Annual NYC DOF landlord filings (scrubbed of ~1,700 duplicate Feb/June reports and
							corrupted 2023+ codes) update in real time with post-{dofYear} reopenings, evictions,
							DOB/SLA filings, a dedicated <a href="/pulse?view=dining">Dining Radar</a> (new
							restaurant permits, pending liquor licenses &amp; Michelin/James Beard honors), and
							Vision-AI verified community photo check-ins across the
							<a href="/">Map</a>, <a href="/pulse">Pulse</a>, and <a href="/trends">Trends</a>.
						</p>
					</div>

					<div class="pillar">
						<strong>AI Diagnosis, History &amp; Time Travel</strong>
						<p>
							Inspect <strong>1981–present</strong> former tenants, drag the
							<strong>1980s ↔ Today</strong> Municipal Archives wipe slider, ask any building a
							question over all 25+ datasets, and get instant AI diagnoses explaining <em>why</em>
							empty spaces sit dark.
						</p>
					</div>

					<div class="pillar">
						<strong>Landlord X-Ray &amp; Building Health</strong>
						<p>
							Trace linked ownership and <a href="/manager">managing-agent portfolios</a> via HPD
							&amp; NYS DOS, inspect ACRIS deeds, mortgages &amp; leases, open condo/co-op
							floor-by-line stacking plans, and track rent-stabilization history, energy grades,
							façade safety, sidewalk sheds, and Council District scorecards.
						</p>
					</div>
				</div>

				<p class="rate-note">
					<strong>Why you’ll see two citywide rates:</strong>
					Our building-level rate (<strong>{pct(cityState.currentRate, 1)}</strong> across
					{numFmt(cityState.totalStorefronts)} tracked storefronts) comes from NYC DOF filings
					updated with live {liveLabels.fullRange} openings &amp; closings — the only public dataset
					published door by door. We benchmark it on the homepage and
					<a href="/trends">Trends</a> against the NYC Comptroller / Live XYZ quarterly street census
					(<strong>{hl ? pct(hl.vacancyRate, 2) : '11.32%'}</strong> across
					{hl ? numFmt(hl.totalStorefronts) : '141,744'} storefronts in {hl?.quarter || '2026 Q3'}),
					which includes smaller RPIE-exempt buildings.
				</p>
			</section>

			<!-- 3. Who Built This -->
			<section class="sec origin">
				<span class="kicker">Who Built This</span>
				<p>
					I’m <strong>Paul Wolpe</strong>, a New Yorker and co-founder of the
					<strong>Wonderful West 15th Street Block Association</strong>. I wanted a clearer picture
					of why certain corners stay dark while others bounce back — so after reading Mark Levine’s
					<a
						href="https://x.com/marklevinenyc/status/2125612130007134597?s=46"
						target="_blank"
						rel="noopener noreferrer">post on NYC storefront vacancies ↗</a
					>
					and exploring the Comptroller’s
					<a
						href="https://comptroller.nyc.gov/services/for-the-public/storefront-vacancy/dashboard/"
						target="_blank"
						rel="noopener noreferrer">Storefront Vacancy Dashboard ↗</a
					>, I started building this over Thanksgiving with <strong>Gemini Neon</strong> to see how
					far NYC’s public records could go door by door. Everything is open source (MIT) on
					<a
						href="https://github.com/pwolpe/nyc-storefront"
						target="_blank"
						rel="noopener noreferrer">GitHub ↗</a
					>
					for neighbors, journalists, block associations, and other cities to inspect and build on.
				</p>
			</section>

			<!-- 4. Concise Categorized Dataset Index -->
			<section class="sec">
				<span class="kicker">Public Data &amp; Imagery Sources</span>
				<div class="ds-groups">
					{#each datasetGroups as g}
						<div class="ds-row">
							<span class="ds-cat">{g.label}</span>
							<div class="ds-chips">
								{#each g.items as item}
									<span class="ds-chip">{item}</span>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			</section>

			<footer class="foot-row">
				<a href="/" class="back-btn">← Back to NYC Map</a>
				<div class="foot-links">
					<a href="/pulse">Live Pulse</a>
					<span>·</span>
					<a href="/trends">Trends</a>
					<span>·</span>
					<span>MIT Open Source</span>
				</div>
			</footer>
		</article>
	</main>
</div>

<style>
	.page-shell {
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--page);
	}

	.about-wrap {
		flex: 1;
		width: 100%;
		max-width: 780px;
		margin: 0 auto;
		padding: 32px 20px 64px;
	}

	.about-card {
		padding: 28px 32px;
		display: flex;
		flex-direction: column;
		gap: 22px;
	}

	.about-hero {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.about-card h1 {
		font-size: 27px;
		letter-spacing: -0.028em;
		line-height: 1.14;
		margin: 0;
	}

	.lead {
		margin: 2px 0 0;
		font-size: 15px;
		line-height: 1.62;
		color: var(--ink);
	}

	.hero-stats {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 10px;
		margin-top: 8px;
		padding-top: 12px;
		border-top: 1px solid var(--rule);
	}

	.hs-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.hs-cell strong {
		font-family: var(--font-mono);
		font-size: 17px;
		font-weight: 700;
		color: var(--ink);
		letter-spacing: -0.02em;
	}

	.hs-cell span {
		font-size: 11.5px;
		color: var(--muted);
		line-height: 1.35;
	}

	.sec {
		padding-top: 18px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 11px;
	}

	.pillar-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	.pillar {
		padding: 12px 14px;
		border-radius: var(--radius-sm);
		background: var(--page);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.pillar strong {
		font-size: 13px;
		font-weight: 650;
		color: var(--ink);
	}

	.pillar p {
		margin: 0;
		font-size: 12.75px;
		line-height: 1.55;
		color: var(--ink-soft);
	}

	.rate-note {
		margin: 2px 0 0;
		padding: 10px 13px;
		border-radius: var(--radius-sm);
		background: var(--quiet);
		border: 1px solid var(--rule);
		font-size: 12.75px;
		line-height: 1.55;
		color: var(--ink-soft);
	}

	.rate-note strong {
		color: var(--ink);
	}

	.origin p {
		margin: 0;
		font-size: 14px;
		line-height: 1.65;
		color: var(--ink-soft);
	}

	.origin strong {
		color: var(--ink);
		font-weight: 600;
	}

	.about-card a:not(.back-btn) {
		color: var(--ink);
		text-decoration: underline;
		text-decoration-style: dotted;
		text-decoration-color: rgba(24, 24, 27, 0.35);
		text-underline-offset: 3px;
		transition: color 0.12s ease, text-decoration-color 0.12s ease;
	}

	.about-card a:not(.back-btn):hover {
		color: var(--accent);
		text-decoration-style: solid;
		text-decoration-color: currentColor;
	}

	.ds-groups {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.ds-row {
		display: grid;
		grid-template-columns: 165px minmax(0, 1fr);
		gap: 10px;
		align-items: start;
	}

	.ds-cat {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		padding-top: 4px;
	}

	.ds-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.ds-chip {
		font-size: 11.5px;
		line-height: 1.35;
		padding: 3px 8px;
		border-radius: 5px;
		background: var(--page);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
	}

	.foot-row {
		margin-top: 4px;
		padding-top: 16px;
		border-top: 1px solid var(--rule);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.back-btn {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 600;
		color: var(--ink);
		text-decoration: none;
		padding: 6px 11px;
		border-radius: 6px;
		border: 1px solid var(--line);
		background: var(--page);
		transition: background 0.12s ease;
	}

	.back-btn:hover {
		background: var(--quiet);
	}

	.foot-links {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--muted);
	}

	@media (max-width: 640px) {
		.about-card {
			padding: 20px 18px;
		}
		.hero-stats,
		.pillar-grid {
			grid-template-columns: 1fr;
		}
		.ds-row {
			grid-template-columns: 1fr;
			gap: 5px;
		}
	}
</style>
