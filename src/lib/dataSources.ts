export type TrustTier = 'official_record' | 'live_signal' | 'derived' | 'ai_synthesis';

export type DatasetGroupKey = 'vacancy' | 'blocks' | 'tenants' | 'ownership' | 'imagery';

export interface DataSourceDef {
	id: SourceId;
	name: string;
	shortName: string;
	agency: string;
	cadence: string;
	trustTier: TrustTier;
	portal?: 'nyc' | 'ny';
	datasetId?: string;
	url?: string;
	caveat?: string;
	/** Group on /about page; omit for sub-datasets or synthetic/AI tiers covered under a parent chip */
	aboutGroup?: DatasetGroupKey;
	/** Label displayed on /about (supports {dofYear} token) */
	aboutLabel?: string;
}

export type SourceId =
	| 'dof_storefronts'
	| 'comptroller_census'
	| 'sla'
	| 'dob_permits'
	| 'lpc_permits'
	| 'marshal_evictions'
	| 'cannabis_enforcement'
	| 'google_places'
	| 'context_listings'
	| 'mappluto'
	| 'cscl'
	| 'lpc_landmarks'
	| 'sbs_bids'
	| 'mta_ridership'
	| 'dot_pedestrians'
	| 'housing_pipeline'
	| 'flood_risk'
	| 'nypd_collisions'
	| 'vision_zero'
	| 'open_streets'
	| 'permitted_events'
	| 'dohmh_inspections'
	| 'dcwp_businesses'
	| 'sla_archive'
	| 'dining_radar'
	| 'dining_honors'
	| 'dining_press'
	| 'cultural_press'
	| 'turnover_press'
	| 'sidewalk_cafes'
	| 'open_restaurants'
	| 'nys_retail_food'
	| 'oath_311'
	| 'oath_cases'
	| 'c311'
	| 'acris'
	| 'acris_ucc'
	| 'hpd_registrations'
	| 'nys_dos'
	| 'dof_assessment'
	| 'dof_coop_noi'
	| 'rent_stab'
	| 'tax_abatements'
	| 'dob_systems'
	| 'll84_energy'
	| 'dob_sheds'
	| 'hpd_violations'
	| 'hpd_litigation'
	| 'hpd_affordable'
	| 'hpd_aep'
	| 'dob_complaints'
	| 'hpd_bedbugs'
	| 'sec_cmbs'
	| 'dcp_zap'
	| 'dcp_pops'
	| 'google_street_view'
	| 'mapillary'
	| 'kartaview'
	| 'archives_1980s'
	| 'archives_1940s'
	| 'live_vacancy_model'
	| 'ai_field_note'
	| 'ai_diagnosis';

export const TRUST_TIER_META: Record<TrustTier, { label: string; dotColor: string }> = {
	official_record: { label: 'Official public record', dotColor: '#16794b' },
	live_signal: { label: 'Live external signal', dotColor: '#2563eb' },
	derived: { label: 'Calculated from public records', dotColor: '#9a6700' },
	ai_synthesis: { label: 'AI-assisted synthesis', dotColor: '#ff4200' }
};

export const ABOUT_GROUP_META: Array<{ key: DatasetGroupKey; label: string }> = [
	{ key: 'vacancy', label: 'Vacancy & Live Turnover' },
	{ key: 'blocks', label: 'Blocks, Transit & Safety' },
	{ key: 'tenants', label: 'Tenants & Street Activity' },
	{ key: 'ownership', label: 'Ownership, Co-ops, Finance & Health' },
	{ key: 'imagery', label: 'Street & Archival Imagery' }
];

export const DATA_SOURCES: Record<SourceId, DataSourceDef> = {
	// ── Vacancy & Live Turnover ──────────────────────────────────────────
	dof_storefronts: {
		id: 'dof_storefronts',
		name: 'NYC DOF Storefront Registry',
		shortName: 'NYC DOF',
		agency: 'NYC Dept. of Finance',
		cadence: 'Annual filings (2019–present)',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '92iy-9c3n',
		caveat: 'Deduplicated across Feb/June reporting waves; excludes some RPIE-exempt small lots.',
		aboutGroup: 'vacancy',
		aboutLabel: 'NYC DOF Storefront Registry (2019–{dofYear}, deduplicated)'
	},
	comptroller_census: {
		id: 'comptroller_census',
		name: 'NYC Comptroller / Live XYZ Street Census',
		shortName: 'Comptroller / Live XYZ',
		agency: 'NYC Office of the Comptroller',
		cadence: 'Quarterly street-level census',
		trustTier: 'official_record',
		url: 'https://comptroller.nyc.gov/services/for-the-public/storefront-vacancy/dashboard/',
		caveat: 'Includes smaller RPIE-exempt buildings not covered in DOF landlord filings.',
		aboutGroup: 'vacancy',
		aboutLabel: 'NYC Comptroller / Live XYZ Quarterly Census'
	},
	sla: {
		id: 'sla',
		name: 'NYS Liquor Authority Licenses',
		shortName: 'NYS SLA',
		agency: 'NYS Liquor Authority',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'ny',
		datasetId: '9s3h-dpkz',
		aboutGroup: 'vacancy',
		aboutLabel: 'NYS Liquor Authority (SLA)'
	},
	dob_permits: {
		id: 'dob_permits',
		name: 'DOB NOW Permits & Pre-Permit Job Filings',
		shortName: 'NYC DOB NOW',
		agency: 'NYC Dept. of Buildings',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'rbx6-tga4',
		caveat: 'Combines DOB NOW Approved Permits (rbx6-tga4) with DOB NOW Job Application Filings (w9ak-ipjd) for architect records and pre-permit plan review filings.',
		aboutGroup: 'vacancy',
		aboutLabel: 'DOB NOW Buildout, Sign & Demo Permits + Pre-Permit Job Filings'
	},
	lpc_permits: {
		id: 'lpc_permits',
		name: 'LPC Historic District & Storefront Permits',
		shortName: 'NYC LPC',
		agency: 'Landmarks Preservation Commission',
		cadence: 'Regularly updated',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'dpm2-m9mq',
		aboutGroup: 'vacancy',
		aboutLabel: 'LPC Historic District & Storefront Permits'
	},
	marshal_evictions: {
		id: 'marshal_evictions',
		name: 'NYC City Marshal Commercial Evictions',
		shortName: 'NYC Marshals',
		agency: 'NYC Dept. of Investigation',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '6z8x-wfk4',
		caveat: 'Marshal filings list the locked-out street address/unit only, never the evicted tenant name.',
		aboutGroup: 'vacancy',
		aboutLabel: 'DOI City Marshal Commercial Evictions'
	},
	cannabis_enforcement: {
		id: 'cannabis_enforcement',
		name: 'NYC Sheriff / OATH Unlicensed Cannabis Enforcement',
		shortName: 'NYC Sheriff / OATH',
		agency: 'NYC OATH & Office of the Sheriff',
		cadence: 'Regularly updated (citywide ABE* index)',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'jz4z-kudi',
		caveat: 'Covers NYC Sheriff OATH cannabis violation summonses (ABE1/ABE2). Does not include landlord Civil Court evictions or actions without an OATH summons.',
		aboutGroup: 'vacancy',
		aboutLabel: 'NYC Sheriff / OATH Unlicensed Cannabis Enforcement (2,090 buildings)'
	},
	google_places: {
		id: 'google_places',
		name: 'Google Places',
		shortName: 'Google Maps',
		agency: 'Google Maps Platform',
		cadence: 'Updated regularly',
		trustTier: 'live_signal',
		url: 'https://developers.google.com/maps/documentation/places/web-service/overview',
		caveat: 'Ratings, review counts, open/closed status, and storefront photos reflect live Google Maps listings.',
		aboutGroup: 'vacancy',
		aboutLabel: 'Google Places Live Status, Websites & Storefront Photos'
	},
	context_listings: {
		id: 'context_listings',
		name: 'Commercial Retail Lease Listings',
		shortName: 'Broker Listings',
		agency: 'Commercial Brokerages & Portals',
		cadence: 'Updated twice weekly',
		trustTier: 'live_signal',
		caveat: 'Active NYC retail lease listings, broker photos, asking rents, rent history, and corridor comps from commercial brokerages and listing portals.',
		aboutGroup: 'vacancy',
		aboutLabel: '5-Borough Retail Lease Listings, Asking-Rent History & Corridor Comps'
	},

	// ── Blocks, Transit & Safety ─────────────────────────────────────────
	mappluto: {
		id: 'mappluto',
		name: 'NYC Planning MapPLUTO',
		shortName: 'MapPLUTO',
		agency: 'NYC Dept. of City Planning',
		cadence: 'Semi-annual release',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '64uk-42ks',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Planning MapPLUTO & Air Rights (FAR)'
	},
	cscl: {
		id: 'cscl',
		name: 'NYC Street Centerlines (CSCL)',
		shortName: 'NYC CSCL',
		agency: 'NYC Office of Technology & Innovation',
		cadence: 'Quarterly release',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'inkn-q76z',
		aboutGroup: 'blocks',
		aboutLabel: 'CSCL Street Centerlines'
	},
	lpc_landmarks: {
		id: 'lpc_landmarks',
		name: 'LPC Historic Districts & Landmarks',
		shortName: 'NYC LPC',
		agency: 'Landmarks Preservation Commission',
		cadence: 'Updated on designation',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'gpmc-yuvp',
		aboutGroup: 'blocks',
		aboutLabel: 'LPC Historic Districts, Landmarks & Architect Portfolios'
	},
	sbs_bids: {
		id: 'sbs_bids',
		name: 'NYC Business Improvement Districts',
		shortName: 'NYC SBS',
		agency: 'NYC Small Business Services',
		cadence: 'Annual release',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '7jdm-inj8',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC SBS Business Improvement Districts'
	},
	mta_ridership: {
		id: 'mta_ridership',
		name: 'MTA Subway Station Ridership',
		shortName: 'MTA',
		agency: 'Metropolitan Transportation Authority',
		cadence: 'Monthly / Annual',
		trustTier: 'official_record',
		portal: 'ny',
		datasetId: 'ak4z-sape',
		aboutGroup: 'blocks',
		aboutLabel: 'MTA Subway Station Ridership'
	},
	dot_pedestrians: {
		id: 'dot_pedestrians',
		name: 'NYC DOT Bi-Annual Pedestrian Counts',
		shortName: 'NYC DOT',
		agency: 'NYC Dept. of Transportation',
		cadence: 'Bi-annual counts',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'cqsj-cfgu',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC DOT Bi-Annual Pedestrian Foot Traffic'
	},
	housing_pipeline: {
		id: 'housing_pipeline',
		name: 'NYC Planning Housing Database',
		shortName: 'NYC Planning',
		agency: 'NYC Dept. of City Planning',
		cadence: 'Semi-annual (2020–2026)',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'kyz5-72x5',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Planning Housing Pipeline (2020–2026)'
	},
	flood_risk: {
		id: 'flood_risk',
		name: 'NYC Flood Vulnerability Index',
		shortName: 'NYC MOCEJ',
		agency: 'Mayor’s Office of Climate & Environmental Justice',
		cadence: 'Periodic release',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'if4c-w48d',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Flood Vulnerability Index'
	},
	nypd_collisions: {
		id: 'nypd_collisions',
		name: 'NYPD Motor Vehicle Collisions',
		shortName: 'NYPD',
		agency: 'New York Police Department',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'h9gi-nx95',
		aboutGroup: 'blocks',
		aboutLabel: 'NYPD Motor Vehicle Collisions (Pedestrian & Cyclist Injuries)'
	},
	vision_zero: {
		id: 'vision_zero',
		name: 'DOT Vision Zero Priority Corridors & SIPs',
		shortName: 'DOT Vision Zero',
		agency: 'NYC Dept. of Transportation',
		cadence: 'Vision Zero 2029 plan',
		trustTier: 'official_record',
		url: 'https://www.nyc.gov/content/visionzero/pages/',
		aboutGroup: 'blocks',
		aboutLabel: 'DOT Vision Zero 2029 Corridors, Corners & SIPs'
	},
	open_streets: {
		id: 'open_streets',
		name: 'NYC DOT Open Streets',
		shortName: 'DOT Open Streets',
		agency: 'NYC Dept. of Transportation',
		cadence: 'Seasonal / ongoing approvals',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'uiay-nctu',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC DOT Open Streets & Community Partners'
	},
	permitted_events: {
		id: 'permitted_events',
		name: 'NYC Permitted Street Events (SAPO)',
		shortName: 'NYC SAPO',
		agency: 'Mayor’s Office of Citywide Event Coordination (CECM / SAPO)',
		cadence: '2019–present permits',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'bkfu-528j',
		caveat: 'Surfaces recurring block parties, named block associations, farmers markets, and street fairs on mapped commercial blocks.',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Permitted Events (SAPO Block Parties, Farmers Markets & Street Fairs)'
	},

	// ── Tenants & Street Activity ────────────────────────────────────────
	dohmh_inspections: {
		id: 'dohmh_inspections',
		name: 'DOHMH Restaurant Inspections & Grades',
		shortName: 'NYC DOHMH',
		agency: 'NYC Dept. of Health & Mental Hygiene',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '43nn-pn8j',
		aboutGroup: 'tenants',
		aboutLabel: 'DOHMH Restaurant Inspections, Letter Grades & Daily History Archive'
	},
	dcwp_businesses: {
		id: 'dcwp_businesses',
		name: 'DCWP Legally Operating Businesses',
		shortName: 'NYC DCWP',
		agency: 'NYC Dept. of Consumer & Worker Protection',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'w7w3-xahh',
		aboutGroup: 'tenants',
		aboutLabel: 'DCWP Operating Businesses'
	},
	sla_archive: {
		id: 'sla_archive',
		name: 'NYS SLA Historical Licenses (1981–present)',
		shortName: 'NYS SLA Archive',
		agency: 'NYS Liquor Authority',
		cadence: 'Active, pending & historical archive',
		trustTier: 'official_record',
		portal: 'ny',
		datasetId: 'f8i8-k2gm',
		aboutGroup: 'tenants',
		aboutLabel: 'NYS SLA Active, Pending & Inactive Licenses (1981–present)'
	},
	dining_radar: {
		id: 'dining_radar',
		name: 'NYC Dining Opening Radar',
		shortName: 'Dining Radar',
		agency: 'DOHMH + NYS SLA + DOB NOW',
		cadence: 'Daily refresh',
		trustTier: 'derived',
		caveat: 'Combines new awaiting-inspection DOHMH permits, pending/new SLA filings, and buildout permits.',
		aboutGroup: 'tenants',
		aboutLabel: 'NYC Dining Opening Radar (New Permits + Pending Liquor)'
	},
	dining_honors: {
		id: 'dining_honors',
		name: 'Michelin Guide NYC & James Beard Awards',
		shortName: 'Michelin / JBF',
		agency: 'Michelin Guide & James Beard Foundation',
		cadence: 'Annual awards',
		trustTier: 'live_signal',
		url: 'https://guide.michelin.com/us/en/new-york-state/new-york/restaurants',
		aboutGroup: 'tenants',
		aboutLabel: 'Michelin Guide NYC & James Beard Awards (Public Honors)'
	},
	dining_press: {
		id: 'dining_press',
		name: 'Dining Press & Guides',
		shortName: 'Press & Guides',
		agency: 'NYC Dining Critics & Guides',
		cadence: 'Cached live lookup',
		trustTier: 'live_signal',
		aboutGroup: 'tenants',
		aboutLabel: 'NYC Dining Reviews & Reservations (NYT, Infatuation, Eater, Grub Street, New Yorker, Punch, Resy/SevenRooms/OpenTable)'
	},
	cultural_press: {
		id: 'cultural_press',
		name: 'Cultural Storefront Press & Calendars',
		shortName: 'Cultural Press',
		agency: 'NYC Arts, Film, Music & Literary Guides',
		cadence: 'Cached live lookup',
		trustTier: 'live_signal',
		aboutGroup: 'tenants',
		aboutLabel: 'NYC Cultural Venues & Live Schedules (Screen Slate, Artforum, Artsy, BrooklynVegan, Playbill, New Yorker, NYT, Vulture, Hyperallergic, LitHub)'
	},
	turnover_press: {
		id: 'turnover_press',
		name: 'NYC Storefront Turnover Press',
		shortName: 'Local Press',
		agency: 'NYC Retail, Dining & Neighborhood Press',
		cadence: 'Cached live lookup',
		trustTier: 'live_signal',
		aboutGroup: 'tenants',
		aboutLabel: 'NYC Openings, Closings & Retail Lease Press (Eater NY, Grub Street, NYT, Gothamist, Hell Gate, Commercial Observer, The Real Deal, EV Grieve, Tribeca Citizen, West Side Rag)'
	},
	sidewalk_cafes: {
		id: 'sidewalk_cafes',
		name: 'NYC Historical Sidewalk Cafés',
		shortName: 'NYC DCWP',
		agency: 'NYC Dept. of Consumer & Worker Protection',
		cadence: 'Historical archive',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'qcdj-rwhu',
		aboutGroup: 'tenants',
		aboutLabel: 'NYC Historical Sidewalk Cafés'
	},
	open_restaurants: {
		id: 'open_restaurants',
		name: 'Dining Out NYC & Open Restaurants Archive',
		shortName: 'NYC DOT',
		agency: 'NYC Dept. of Transportation',
		cadence: 'Regularly updated',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'pitm-atqc',
		aboutGroup: 'tenants',
		aboutLabel: 'Dining Out NYC & Open Restaurants Archive'
	},
	nys_retail_food: {
		id: 'nys_retail_food',
		name: 'NYS Retail Food & OCM Cannabis Licenses',
		shortName: 'NYS Ag & Markets / OCM',
		agency: 'NYS Dept. of Agriculture & Markets / OCM',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'ny',
		datasetId: '9a8c-vfzj',
		aboutGroup: 'tenants',
		aboutLabel: 'NYS Retail Food & OCM Cannabis Licenses'
	},
	oath_311: {
		id: 'oath_311',
		name: 'OATH Enforcement & 311 Service Requests',
		shortName: 'NYC OATH / 311',
		agency: 'NYC OATH & 311',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'erm2-nwe9',
		aboutGroup: 'tenants',
		aboutLabel: 'OATH Enforcement & 311 Service Requests'
	},
	oath_cases: {
		id: 'oath_cases',
		name: 'NYC OATH Hearings & City Tickets',
		shortName: 'NYC OATH',
		agency: 'Office of Administrative Trials & Hearings',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'jz4z-kudi'
	},
	c311: {
		id: 'c311',
		name: 'NYC 311 Service Requests',
		shortName: 'NYC 311',
		agency: 'NYC Office of Technology & Innovation',
		cadence: 'Daily updates (2023–present)',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'erm2-nwe9',
		caveat: '311 reports pinned to an address often reflect street/sidewalk conditions rather than the building itself.'
	},

	// ── Ownership, Co-ops, Finance & Health ──────────────────────────────
	acris: {
		id: 'acris',
		name: 'NYC ACRIS Real Property Records & Parties',
		shortName: 'NYC ACRIS',
		agency: 'NYC Dept. of Finance (Office of the City Register)',
		cadence: 'Daily recordings',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'bnx9-e6tj',
		caveat: 'Joins ACRIS Real Property Master (bnx9-e6tj), Legals (8h5j-fqxa), and Parties (636b-3b5g) to surface buyers, sellers, lenders, and recorded commercial lease tenants.',
		aboutGroup: 'ownership',
		aboutLabel: 'NYC ACRIS Deeds, Mortgages, Commercial Leases & Recorded Parties'
	},
	acris_ucc: {
		id: 'acris_ucc',
		name: 'ACRIS Personal Property UCC-1 Filings',
		shortName: 'ACRIS UCC-1',
		agency: 'NYC Dept. of Finance (City Register)',
		cadence: 'Daily recordings',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '8h5j-fqxa',
		aboutGroup: 'ownership',
		aboutLabel: 'ACRIS Personal Property UCC-1 Co-op Share Loans'
	},
	hpd_registrations: {
		id: 'hpd_registrations',
		name: 'HPD Multiple Dwelling Registrations',
		shortName: 'NYC HPD',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'tesw-yqqr',
		aboutGroup: 'ownership',
		aboutLabel: 'HPD Registrations, Managing Agent Portfolios & Litigation'
	},
	nys_dos: {
		id: 'nys_dos',
		name: 'NYS Dept. of State Active Corporations & LLCs',
		shortName: 'NYS DOS',
		agency: 'NYS Dept. of State',
		cadence: 'Weekly updates',
		trustTier: 'official_record',
		portal: 'ny',
		datasetId: 'n9v6-gdp6',
		aboutGroup: 'ownership',
		aboutLabel: 'NYS Dept. of State Corporations & LLCs'
	},
	dof_assessment: {
		id: 'dof_assessment',
		name: 'DOF FY2027 Property Valuation & Assessment Roll',
		shortName: 'NYC DOF Roll',
		agency: 'NYC Dept. of Finance',
		cadence: 'Annual tax roll',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '8y4t-faws',
		aboutGroup: 'ownership',
		aboutLabel: 'DOF FY2027 Assessment Roll & Rolling Sales'
	},
	dof_coop_noi: {
		id: 'dof_coop_noi',
		name: 'DOF Co-op & Condo Comparable NOI',
		shortName: 'DOF NOI',
		agency: 'NYC Dept. of Finance',
		cadence: 'Annual valuation',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'myei-c3fa',
		aboutGroup: 'ownership',
		aboutLabel: 'DOF Co-op/Condo Comparable NOI'
	},
	rent_stab: {
		id: 'rent_stab',
		name: 'Rent Stabilization Counts (NYCDB / JustFix)',
		shortName: 'NYCDB / DHCR',
		agency: 'NYS DHCR via NYCDB / JustFix',
		cadence: 'Annual tax bill filings (2018–2024)',
		trustTier: 'official_record',
		url: 'https://github.com/nycdb/nycdb',
		aboutGroup: 'ownership',
		aboutLabel: 'Rent Stabilization (NYCDB / JustFix)'
	},
	tax_abatements: {
		id: 'tax_abatements',
		name: 'DOF Tax Abatements, Exemptions & Lien Lists',
		shortName: 'NYC DOF',
		agency: 'NYC Dept. of Finance',
		cadence: 'Annual / Lien Sale cycle',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'muvi-b6kx',
		aboutGroup: 'ownership',
		aboutLabel: 'Tax Abatements (421-a, J-51, ICAP, Co-op) & Lien Lists'
	},
	dob_systems: {
		id: 'dob_systems',
		name: 'DOB Certificates of Occupancy, Elevators & Boilers',
		shortName: 'NYC DOB',
		agency: 'NYC Dept. of Buildings',
		cadence: 'Daily / Inspection cycles',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'bs8b-p36w',
		aboutGroup: 'ownership',
		aboutLabel: 'DOB Certificates of Occupancy, Elevators & Boilers'
	},
	ll84_energy: {
		id: 'll84_energy',
		name: 'NYC LL84/33 Energy Grades, LL97 Carbon & LL11 Façade',
		shortName: 'NYC DOB / LL84',
		agency: 'NYC Dept. of Buildings',
		cadence: 'Annual benchmarking (25k+ sq ft)',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '5zyy-y8am',
		aboutGroup: 'ownership',
		aboutLabel: 'LL84/33 Energy Grades, LL97 Carbon Fines & LL11 Façade'
	},
	dob_sheds: {
		id: 'dob_sheds',
		name: 'DOB Sidewalk Sheds, Complaints, HPD Violations & Bedbugs',
		shortName: 'NYC DOB / HPD',
		agency: 'NYC DOB & HPD',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'rbx6-tga4',
		aboutGroup: 'ownership',
		aboutLabel: 'DOB Sidewalk Sheds (Age & Renewals), Complaints, HPD Violations & Bedbugs'
	},
	hpd_violations: {
		id: 'hpd_violations',
		name: 'HPD Housing Maintenance Code Violations',
		shortName: 'NYC HPD',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'wvxf-dwi5'
	},
	hpd_litigation: {
		id: 'hpd_litigation',
		name: 'HPD Housing Court Litigation',
		shortName: 'NYC HPD',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: '59kj-x8nc'
	},
	dob_complaints: {
		id: 'dob_complaints',
		name: 'DOB Building Complaints',
		shortName: 'NYC DOB',
		agency: 'NYC Dept. of Buildings',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'eabe-havv'
	},
	hpd_bedbugs: {
		id: 'hpd_bedbugs',
		name: 'HPD Annual Bedbug Reports',
		shortName: 'NYC HPD',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Annual owner filings',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'wz6d-d3jb'
	},
	hpd_affordable: {
		id: 'hpd_affordable',
		name: 'HPD Affordable Housing Production by Building',
		shortName: 'NYC HPD',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Quarterly updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'hg8x-zxpr',
		aboutGroup: 'ownership',
		aboutLabel: 'HPD Affordable Housing Production by Building'
	},
	hpd_aep: {
		id: 'hpd_aep',
		name: 'HPD Alternative Enforcement Program (AEP)',
		shortName: 'NYC HPD AEP',
		agency: 'NYC Housing Preservation & Development',
		cadence: 'Annual designation & status updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'hcir-3275',
		aboutGroup: 'ownership',
		aboutLabel: 'HPD Alternative Enforcement Program (AEP)'
	},
	sec_cmbs: {
		id: 'sec_cmbs',
		name: 'SEC EDGAR ABS-EE Commercial Mortgage (CMBS) Filings',
		shortName: 'SEC EDGAR CMBS',
		agency: 'U.S. Securities and Exchange Commission',
		cadence: 'Monthly servicer tapes (EX-102)',
		trustTier: 'official_record',
		url: 'https://www.sec.gov/edgar/search/#/forms=ABS-EE',
		caveat: 'Loan-level occupancy, NOI, DSCR, maturity, special servicing, and top commercial tenant leases for CMBS-securitized properties.',
		aboutGroup: 'ownership',
		aboutLabel: 'SEC EDGAR ABS-EE CMBS Debt, Occupancy, DSCR & Top Commercial Tenants'
	},
	dcp_zap: {
		id: 'dcp_zap',
		name: 'NYC Planning Zoning Application Portal (ZAP / ULURP)',
		shortName: 'NYC DCP ZAP',
		agency: 'NYC Dept. of City Planning',
		cadence: 'Daily updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'hgx4-8ukb',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Planning ZAP / ULURP Rezonings & Land Use Actions'
	},
	dcp_pops: {
		id: 'dcp_pops',
		name: 'NYC Privately Owned Public Spaces (POPS)',
		shortName: 'NYC DCP POPS',
		agency: 'NYC Dept. of City Planning',
		cadence: 'Periodic updates',
		trustTier: 'official_record',
		portal: 'nyc',
		datasetId: 'rvih-nhyn',
		aboutGroup: 'blocks',
		aboutLabel: 'NYC Privately Owned Public Spaces (POPS)'
	},

	// ── Street & Archival Imagery ────────────────────────────────────────
	google_street_view: {
		id: 'google_street_view',
		name: 'Google Street View',
		shortName: 'Street View',
		agency: 'Google Maps Platform',
		cadence: 'Latest street capture',
		trustTier: 'live_signal',
		url: 'https://www.google.com/streetview/',
		aboutGroup: 'imagery',
		aboutLabel: 'Google Street View'
	},
	mapillary: {
		id: 'mapillary',
		name: 'Mapillary Street-Level Imagery',
		shortName: 'Mapillary',
		agency: 'Mapillary',
		cadence: 'Community street captures',
		trustTier: 'live_signal',
		url: 'https://www.mapillary.com/',
		aboutGroup: 'imagery',
		aboutLabel: 'Mapillary Street-Level Imagery'
	},
	kartaview: {
		id: 'kartaview',
		name: 'KartaView Street-Level Imagery',
		shortName: 'KartaView',
		agency: 'KartaView (OpenStreetCam)',
		cadence: 'Community street captures',
		trustTier: 'live_signal',
		url: 'https://kartaview.org/',
		aboutGroup: 'imagery',
		aboutLabel: 'KartaView Street-Level Imagery'
	},
	archives_1980s: {
		id: 'archives_1980s',
		name: 'NYC Municipal Archives 1980s Tax Photos',
		shortName: '1980s Tax Photos',
		agency: 'NYC Dept. of Records (via 80s.nyc)',
		cadence: '1983–1988 citywide survey',
		trustTier: 'official_record',
		url: 'https://80s.nyc/',
		aboutGroup: 'imagery',
		aboutLabel: 'NYC Municipal Archives 1980s Tax Photos (80s.nyc)'
	},
	archives_1940s: {
		id: 'archives_1940s',
		name: 'NYC Municipal Archives 1940s Tax Photos',
		shortName: '1940s Tax Photos',
		agency: 'NYC Dept. of Records (via 1940s.nyc)',
		cadence: '1939–1941 WPA tax survey',
		trustTier: 'official_record',
		url: 'https://1940s.nyc/',
		aboutGroup: 'imagery',
		aboutLabel: 'NYC Municipal Archives 1940s Tax Photos (1940s.nyc)'
	},

	// ── Derived & AI Synthesis ───────────────────────────────────────────
	live_vacancy_model: {
		id: 'live_vacancy_model',
		name: 'Live Adjusted Storefront Vacancy',
		shortName: 'DOF + Live Signals',
		agency: 'NYC DOF + DOB / SLA / Marshals / Places',
		cadence: 'Updated continuously',
		trustTier: 'derived',
		caveat: 'Starts from deduplicated NYC DOF filings and reconciles post-DOF openings, evictions, and live Google Places signals.'
	},
	ai_field_note: {
		id: 'ai_field_note',
		name: 'AI Field Note (Records + Live Web)',
		shortName: 'AI Synthesis',
		agency: 'Synthesized from NYC records & web search',
		cadence: 'Updated regularly',
		trustTier: 'ai_synthesis',
		caveat: 'Written by an LLM grounded in the building’s public records, Google Places, and live web citations.'
	},
	ai_diagnosis: {
		id: 'ai_diagnosis',
		name: 'Vacancy Diagnosis',
		shortName: 'Diagnostic Model',
		agency: 'NYC records + AI classification',
		cadence: 'Computed on demand',
		trustTier: 'ai_synthesis',
		caveat: 'Deterministic rules from permits, FAR, sheds, and vacancy history paired with AI summary.'
	}
};

export function isValidSourceId(id: string | null | undefined): id is SourceId {
	return Boolean(id && Object.prototype.hasOwnProperty.call(DATA_SOURCES, id));
}

export function sourceDatasetUrl(def: DataSourceDef): string | null {
	if (def.url) return def.url;
	if (def.datasetId && def.portal === 'ny') {
		return `https://data.ny.gov/d/${def.datasetId}`;
	}
	if (def.datasetId) {
		return `https://data.cityofnewyork.us/d/${def.datasetId}`;
	}
	return null;
}

export function getAboutDatasetGroups(
	dofYear: number
): Array<{ key: DatasetGroupKey; label: string; items: Array<{ id: SourceId; label: string; url: string | null }> }> {
	return ABOUT_GROUP_META.map((group) => ({
		key: group.key,
		label: group.label,
		items: Object.values(DATA_SOURCES)
			.filter((d) => d.aboutGroup === group.key)
			.map((d) => ({
				id: d.id,
				label: (d.aboutLabel || d.name).replace('{dofYear}', String(dofYear)),
				url: sourceDatasetUrl(d)
			}))
	}));
}

/** Map a tenant record's upstream source tag to its canonical SourceId. */
export function sourceForTenantRecord(source: string | null | undefined): SourceId {
	const s = (source || '').toUpperCase().trim();
	if (s === 'DOHMH') return 'dohmh_inspections';
	if (s === 'DCWP') return 'dcwp_businesses';
	if (s === 'SLA') return 'sla';
	if (s === 'SLA_ARCHIVE') return 'sla_archive';
	if (s === 'SIDEWALK_CAFE') return 'sidewalk_cafes';
	if (s === 'OPEN_RESTAURANTS') return 'open_restaurants';
	if (s === 'NYS_FOOD' || s === 'OCM_CANNABIS') return 'nys_retail_food';
	if (s === 'LIVE_PLACES') return 'google_places';
	if (s === 'WEB') return 'ai_field_note';
	return 'dof_storefronts';
}

/** Map an opening/closing signal's source tag(s) to canonical SourceId(s). */
export function sourcesForLiveSignal(sources: string[] | null | undefined): SourceId[] {
	const out: SourceId[] = [];
	const add = (id: SourceId) => {
		if (!out.includes(id)) out.push(id);
	};
	for (const raw of sources || []) {
		const s = raw.toUpperCase();
		if (s.includes('MARSHAL')) add('marshal_evictions');
		else if (s.includes('SLA')) add('sla');
		else if (s.includes('DOHMH')) add('dohmh_inspections');
		else if (s.includes('DCWP')) add('dcwp_businesses');
		else if (s.includes('DOB')) add('dob_permits');
		else if (s.includes('LPC')) add('lpc_permits');
		else if (s.includes('CANNABIS') || s.includes('SHERIFF') || s.includes('OATH')) add('cannabis_enforcement');
		else if (s.includes('PLACE') || s.includes('GOOGLE')) add('google_places');
		else if (s.includes('CONTEXT')) add('context_listings');
		else if (s.includes('WEB')) add('ai_field_note');
	}
	return out.length > 0 ? out : ['live_vacancy_model'];
}
