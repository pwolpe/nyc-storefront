<script lang="ts">
	import type { PageData } from './$types';
	import { numFmt, pct } from '$lib/format';
	import TopBar from '$lib/components/TopBar.svelte';

	let { data }: { data: PageData } = $props();
	const meta = $derived(data.clustersData.meta);
	const cityRate = $derived(meta.citywideRate);
	const dofYear = $derived(
		meta.latestDofYear ?? meta.dofHistory?.[meta.dofHistory.length - 1]?.year ?? 2025
	);
	const hl = $derived(data.comptroller?.headline ?? null);
</script>

<svelte:head>
	<title>About | NYC Storefront Vacancy</title>
	<meta name="description" content="How NYC Storefront Vacancy combines NYC DOF, MapPLUTO, ACRIS, DOB, HPD, and live public records block by block." />
	<meta property="og:url" content="https://nycstorefront.com/about" />
	<meta property="og:title" content="About — NYC Storefront Vacancy" />
	<meta property="og:description" content="How NYC Storefront Vacancy maps every commercial block in New York City from public records." />
	<meta property="og:image" content="https://nycstorefront.com/og-card.png" />
	<meta name="twitter:title" content="About — NYC Storefront Vacancy" />
	<meta name="twitter:image" content="https://nycstorefront.com/og-card.png" />
</svelte:head>

<div class="page-shell">
	<TopBar {cityRate} clustersData={data.clustersData} section="About" />

	<main class="about-wrap">
		<article class="about-card surface">
			<div class="about-hero">
				<span class="kicker">About</span>
				<h1>Keeping New York’s ground floor alive</h1>
				<p class="lead">
					New York works best when ground-floor vacancy is low: when corners are lit up,
					small businesses can take a chance on a block, and streets feel alive. I built this site
					in the hope that seeing the city clearly, block by block, helps us learn what’s working,
					spot what’s stuck, and make New York even better.
				</p>
				<div class="hero-stats">
					<div class="hs-cell">
						<strong>{numFmt(meta.clusterCount)}</strong>
						<span>Street-aligned clusters</span>
					</div>
					<div class="hs-cell">
						<strong>{numFmt(meta.segmentCount)}</strong>
						<span>Commercial blocks</span>
					</div>
					<div class="hs-cell">
						<strong>{numFmt(meta.totalStorefronts)}</strong>
						<span>DOF storefronts · {pct(cityRate, 1)} empty</span>
					</div>
				</div>
			</div>

			<div class="clusters-note">
				<span class="kicker">Two Datasets, Two Rates</span>
				<p>
					You’ll see two different citywide vacancy numbers across this site —
					<strong>{hl ? pct(hl.vacancyRate, 2) : '11.32%'}</strong> on the homepage and Trends page,
					and <strong>{pct(cityRate, 1)}</strong> as the citywide baseline for clusters and blocks.
					Both are right; they come from two different NYC datasets built for different jobs:
				</p>
				<div class="hood-grid">
					<div class="hood-card">
						<strong>
							Comptroller / Live XYZ · {hl ? `${pct(hl.vacancyRate, 2)} (${hl.quarter})` : '11.32% (2026 Q3)'}
						</strong>
						<p>
							An on-foot street census of {hl ? numFmt(hl.totalStorefronts) : '141,744'} physical storefronts
							({hl ? numFmt(hl.vacantStorefronts) : '16,047'} empty), updated quarterly. Because it is only
							published at the city, borough, and neighborhood level, we use it for the citywide
							headline and Trends.
						</p>
					</div>
					<div class="hood-card">
						<strong>NYC Dept. of Finance · {pct(cityRate, 1)} ({dofYear})</strong>
						<p>
							Annual landlord tax filings covering {numFmt(meta.totalStorefronts)} registered storefronts
							({numFmt(meta.vacantStorefronts)} empty). It is the only public dataset published building by
							building, so it powers every cluster, block elevation, and building dossier. It runs lower
							than the Comptroller’s rate because fewer properties must file and landlords underreport
							vacancies.
						</p>
					</div>
				</div>
			</div>

			<div class="clusters-note">
				<span class="kicker">Why Clusters Instead of Neighborhoods?</span>
				<p>
					Official city maps group storefronts by ZIP code or census neighborhood, which often blurs
					together bustling avenues and struggling stretches, or splits a single shopping corridor
					right down the middle.
				</p>
				<p>
					The {numFmt(meta.clusterCount)} clusters here take a cue from Supreme Court Justice Anthony
					Kennedy, who argued in redistricting opinions like
					<a
						href="https://tile.loc.gov/storage-services/service/ll/usrep/usrep541/usrep541267/usrep541267.pdf"
						target="_blank"
						rel="noopener noreferrer"><em>Vieth v. Jubelirer</em> (PDF) ↗</a
					>
					that modern data and simple geometric rules (keeping regions compact and contiguous) can
					reveal real communities on the ground rather than arbitrary lines. Neighboring blocks with
					similar vacancy rates are grouped from the street up into tight, street-aligned pockets so
					real patterns stand out cleanly.
				</p>
			</div>

			<div class="prose">
				<span class="kicker">How This Started</span>
				<p>
					This started as a Thanksgiving Day project with Gemini Neon after reading Mark Levine’s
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
					>
					— I’ve followed Mark’s local data updates since his COVID-era posts and wanted to see how
					much deeper NYC’s public data could take us, street by street and building by building.
				</p>

				<p>
					I’m Paul Wolpe, a New Yorker who wants to see this city thrive, and co-founder of the
					<strong>Wonderful West 15th Street Block Association</strong>. Everything here is open
					source (MIT) on
					<a
						href="https://github.com/pwolpe/nyc-storefront"
						target="_blank"
						rel="noopener noreferrer">GitHub ↗</a
					>
					— journalists, researchers, block associations, and other cities are welcome to inspect
					and build on it.
				</p>
			</div>

			<div class="hood-section">
				<span class="kicker">What’s Under the Hood</span>
				<div class="hood-grid">
					<div class="hood-card">
						<strong>Block-level architecture</strong>
						<p>
							Every street elevation is raycast live from NYC MapPLUTO parcel polygons, showing true
							building widths, heights, corner wraps, chronic multi-year vacancies, rent-stabilized
							lots, historic districts, unused air rights (FAR), and a playable 2019–{dofYear} Time
							Machine.
						</p>
					</div>
					<div class="hood-card">
						<strong>Two-layer truth &amp; Live Pulse</strong>
						<p>
							Annual DOF tax filings are cleaned of duplicate Feb/June reports (~1,700/yr) and
							scrambled 2023+ codes, then layered with live Google Places checks, DOB demolition &amp;
							buildout permits, and liquor filings across every building, block, cluster, and the
							dated citywide Live Pulse feed.
						</p>
					</div>
					<div class="hood-card">
						<strong>Landlord X-Ray, Scorecards &amp; Finance</strong>
						<p>
							Unmasks shell LLCs via NYC HPD and the NY State Dept. of State LLC registry, pairs them
							with NYC ACRIS deeds, mortgages &amp; commercial leases, and publishes shareable
							Landlord &amp; City Council District scorecards.
						</p>
					</div>
					<div class="hood-card">
						<strong>Condo, Co-op &amp; Building Health</strong>
						<p>
							Unlock interactive floor-by-line stacking plans built from the NYC DOF 2027 Property
							Assessment Roll and unit-level sales — alongside rent-stabilization history, estimated
							taxes, LL33 energy grades, HPD violations, LL11 façade safety, tax abatements, and
							City Marshal evictions.
						</p>
					</div>
					<div class="hood-card">
						<strong>Unified Timeline, Tenant Eras &amp; Live Photos</strong>
						<p>
							Every building weaves DOF occupancy shifts, former-to-active tenant eras, DOB permits,
							ACRIS sales, and live 2026 openings into one chronological timeline — alongside Street
							View, live Google Places photos, asking-rent detection, and 1940s tax-photo / ZoLa
							links.
						</p>
					</div>
				</div>
			</div>

			<div class="sources">
				<span class="kicker">Public Data Sources</span>
				<dl class="src-grid">
					<dt>Storefront Registry</dt>
					<dd>
						NYC Dept. of Finance (2019–{dofYear} filings, cleaned of duplicate Feb/June reports and
						scrambled 2023+ activity codes)
					</dd>

					<dt>Quarterly Trends</dt>
					<dd>NYC Comptroller / Live XYZ Storefront Vacancy Census (2023 Q3 – 2026 Q3)</dd>

					<dt>Parcels, Zoning &amp; Landmarks</dt>
					<dd>
						NYC Planning MapPLUTO (lot footprints, built vs. allowed FAR air rights, LPC Historic
						Districts &amp; Landmarks) and CSCL Street Centerlines
					</dd>

					<dt>Deeds, Mortgages &amp; Leases</dt>
					<dd>
						NYC Dept. of Finance ACRIS Real Property Master &amp; Legals (recorded sales,
						refinancings, commercial leases, air-rights transfers, and zoning lot mergers)
					</dd>

					<dt>Condo, Co-op &amp; Building Health</dt>
					<dd>
						NYC DOF FY2027 Property Valuation &amp; Assessment Roll (unit square footage, common
						interest %, tax class, owners), DOF Annualized &amp; Rolling Sales (through 2026) with
						same-block comps, DOF Co-op/Condo Comparable NOI valuations, DOF Rent Stabilization
						counts (2018–2024 via NYCDB / JustFix), DOF Property Tax Exemptions &amp; Abatements
						(421-a, J-51, ICAP), DOF Tax Lien Sale Lists, NYC Local Law 84 / 33 Building Energy Grades
						&amp; GHG emissions, DOB Local Law 11 (FISP) Façade Safety Inspections (Safe / SWARMP /
						Unsafe), NYC Dept. of Investigation City Marshal Executed Evictions (2017–2026), NYC HPD
						Open Housing Violations &amp; Annual Bedbug Reports (through 2026), and active DOB
						Sidewalk Shed permits
					</dd>

					<dt>Ownership &amp; Shell LLCs</dt>
					<dd>
						NYC HPD Building Registrations &amp; Contacts (residential/mixed-use) and NY State Dept.
						of State Active Corporations &amp; LLC Registry (pure-commercial properties)
					</dd>

					<dt>Tenants &amp; City Records</dt>
					<dd>
						NYC DOHMH Restaurant Inspections, DCWP Operating Businesses, Open Restaurants Archive
						(2020–2023), OATH Historical Enforcement, DOB Permits, and 311 Service Requests
					</dd>

					<dt>Post-{dofYear} Live Signals</dt>
					<dd>
						NY State Liquor Authority active/pending licenses, NYC DOB NOW buildout, sign,
						demolition (DM) &amp; new-building (NB) permits, Google Places live status &amp; photos,
						Google Street View, and live local web reporting
					</dd>

					<dt>Corridor Context &amp; Safety</dt>
					<dd>
						NYC SBS Business Improvement Districts (<code>7jdm-inj8</code>), MTA Subway Station
						Monthly Ridership (<code>ak4z-sape</code>), and NYC DOT Vision Zero Priority Corridors
						(<code>36nr-7fbp</code>), Priority Intersections (<code>tmt9-43em</code>), and Street
						Improvement Projects (<code>if4c-w48d</code>)
					</dd>
				</dl>
			</div>

			<div class="foot-row">
				<a href="/" class="back-btn">← Back to NYC Map</a>
				<span class="foot-meta">MIT Open Source</span>
			</div>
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
		max-width: 720px;
		margin: 0 auto;
		padding: 36px 20px 64px;
	}

	.about-card {
		padding: 28px 32px;
		display: flex;
		flex-direction: column;
		gap: 20px;
	}

	.about-hero {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.about-card h1 {
		font-size: 26px;
		letter-spacing: -0.028em;
		line-height: 1.15;
	}

	.lead {
		margin: 2px 0 0;
		font-size: 15px;
		line-height: 1.62;
		color: var(--ink);
		font-weight: 400;
	}

	.hero-stats {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin-top: 8px;
		padding-top: 12px;
		border-top: 1px solid var(--rule);
	}

	.hs-cell {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.hs-cell strong {
		font-family: var(--font-mono);
		font-size: 16px;
		font-weight: 700;
		color: var(--ink);
		letter-spacing: -0.02em;
	}

	.hs-cell span {
		font-size: 11px;
		color: var(--muted);
	}

	.prose {
		padding-top: 16px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.prose p {
		margin: 0;
		font-size: 14px;
		line-height: 1.65;
		color: var(--ink-soft);
	}

	.clusters-note p strong {
		color: var(--ink);
		font-weight: 600;
	}

	.prose a,
	.clusters-note a {
		color: var(--ink);
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 3px;
		transition: color 0.12s ease, text-decoration-color 0.12s ease;
	}

	.prose a:hover,
	.clusters-note a:hover {
		color: var(--accent);
		text-decoration-color: var(--accent);
	}

	.clusters-note,
	.hood-section,
	.sources {
		padding-top: 16px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.clusters-note p {
		margin: 0;
		font-size: 14px;
		line-height: 1.65;
		color: var(--ink-soft);
	}

	.hood-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	.hood-card {
		padding: 11px 13px;
		border-radius: var(--radius-sm);
		background: var(--page);
		border: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.hood-card strong {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
	}

	.hood-card p {
		margin: 0;
		font-size: 12px;
		line-height: 1.5;
		color: var(--muted);
	}

	.src-grid {
		display: grid;
		grid-template-columns: 175px 1fr;
		gap: 6px 14px;
		margin: 0;
		font-size: 12.5px;
	}

	.src-grid dt {
		font-family: var(--font-mono);
		font-size: 11px;
		color: var(--ink);
		font-weight: 500;
	}

	.src-grid dd {
		margin: 0;
		color: var(--muted);
	}

	.foot-row {
		padding-top: 14px;
		border-top: 1px solid var(--rule);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.back-btn,
	.foot-meta {
		font-family: var(--font-mono);
		font-size: 11.5px;
		font-weight: 500;
		text-decoration: none;
		color: var(--muted);
	}

	.back-btn {
		color: var(--ink);
	}

	.back-btn:hover {
		color: var(--accent);
	}

	@media (max-width: 640px) {
		.about-card {
			padding: 20px;
		}
		.hero-stats,
		.hood-grid,
		.src-grid {
			grid-template-columns: 1fr;
		}
		.src-grid {
			gap: 2px;
		}
		.src-grid dd {
			margin-bottom: 8px;
		}
	}
</style>
