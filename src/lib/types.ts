export interface ClusterBorders {
	n: string;
	s: string;
	w: string;
	e: string;
	summary: string;
}

export interface ClusterEdgeLabel {
	street: string;
	side: 'N' | 'S' | 'E' | 'W';
	coord: [number, number];
}

export interface YearRatePoint {
	year: number;
	total: number;
	vacant: number;
	rate: number;
}

export interface ClusterProps {
	id: string;
	tier: 'hot' | 'steady' | 'thriving';
	name: string;
	borough: string;
	neighborhoods: string[];
	crossed_nta_count: number;
	crossed_ntas: string[];
	top_streets: string[];
	borders?: ClusterBorders;
	edge_labels?: ClusterEdgeLabel[];
	block_dist?: [number, number, number, number];
	total_storefronts: number;
	vacant_storefronts: number;
	vacancy_rate: number;
	history?: YearRatePoint[];
	yoy_change?: number | null;
	nta_q3_rate?: number | null;
	nta_qoq_change?: number | null;
	nta_q3_label?: string | null;
	street_count: number;
	segment_count: number;
	tax_block_count: number;
	compactness: number;
	area_km2: number;
	center: [number, number];
	bbox: [number, number, number, number];
}

export interface OpeningRawFiling {
	src: 'SLA' | 'DOB' | 'DOHMH' | 'DCWP';
	date: string;
	text: string;
}

export interface OpeningSignal {
	label: string;
	detail: string;
	kind: 'reopened' | 'demolished' | 'redevelopment' | 'opening' | 'license' | 'sign' | 'buildout';
	sources: Array<'SLA' | 'DOB' | 'DOHMH' | 'DCWP' | 'PLACES'>;
	date: string;
	raw: OpeningRawFiling[];
	sig?: string;
	rating?: number | null;
	reviewCount?: number | null;
	placesCheckedAt?: string;
}

export interface LiveReconciliation {
	bbl: string;
	status: 'reopened' | 'demolished' | 'redevelopment' | 'closed' | 'vacant';
	businessName: string;
	rating?: number | null;
	reviewCount?: number | null;
	primaryType?: string | null;
	source: 'google_places' | 'live_web' | 'dob_permit' | 'user_photo' | 'admin';
	verifiedAt: string;
	dofYear: number;
	note?: string | null;
	confidence?: 'high' | 'medium' | 'low' | null;
	address?: string | null;
	borough?: string | null;
	clusterId?: string | null;
	segmentId?: string | null;
	photoSignals?: string[] | null;
	previousRecord?: {
		status: 'reopened' | 'demolished' | 'redevelopment' | 'closed' | 'vacant';
		businessName: string;
		source: 'google_places' | 'live_web' | 'dob_permit' | 'user_photo' | 'admin';
		verifiedAt: string;
		dofYear: number;
		note?: string | null;
	} | null;
}

export interface OpeningsIndexFile {
	generatedAt: string;
	dofYear: number;
	sinceDate: string;
	count: number;
	byBbl: Record<string, OpeningSignal>;
	rejected?: Record<string, string>;
}

export interface ClosingRawFiling {
	src: 'MARSHAL' | 'DOHMH' | 'SLA';
	date: string;
	text: string;
}

export interface ClosingSignal {
	label: string;
	detail: string;
	kind: 'evicted' | 'closed';
	sources: Array<'MARSHAL' | 'DOHMH' | 'SLA'>;
	date: string;
	raw: ClosingRawFiling[];
}

export interface ClosingsIndexFile {
	generatedAt: string;
	dofYear: number;
	sinceDate: string;
	count: number;
	counts?: {
		evicted: number;
		closed: number;
	};
	byBbl: Record<string, ClosingSignal>;
}

export interface PrebakedListingAlt {
	url: string;
	broker: string | null;
	askingRent: string | null;
	isPdf?: boolean;
}

export interface ListingPricePoint {
	date: string;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
}

export interface PastListingRecord {
	url: string;
	broker: string | null;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	sqft: number | null;
	summary?: string | null;
	firstSeenAt: string;
	lastSeenAt: string;
	removedAt: string | null;
}

export interface ListingsHistoryEntry {
	firstSeenAt: string;
	lastSeenAt: string;
	priceHistory: ListingPricePoint[];
	priceDropPct?: number | null;
	pastListings: PastListingRecord[];
}

export interface ListingsHistoryFile {
	generatedAt: string;
	trackedBbls: number;
	priceDropCount: number;
	pastListingCount: number;
	byBbl: Record<string, ListingsHistoryEntry>;
}

export interface PrebakedListingSignal {
	bbl: string;
	address: string;
	borough: string | null;
	clusterId: string | null;
	lat: number | null;
	lng: number | null;
	url: string;
	title: string;
	broker: string | null;
	askingRent: string | null;
	sqft: number | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	snippet: string;
	isPdf: boolean;
	publishedAt: string | null;
	costarId: string | null;
	discoveredAt: string;
	firstSeenAt?: string;
	priceDropPct?: number | null;
	priceHistory?: ListingPricePoint[];
	photoUrl?: string | null;
	photos?: ListingPhotoItem[];
	ventedForFood?: boolean | null;
	specs?: BuildingListingSpecs | null;
	altUrls?: PrebakedListingAlt[];
}

export interface ListingsClusterStat {
	count: number;
	withRentCount: number;
	medianPsf: number | null;
	medianMonthly: number | null;
}

export interface ListingsIndexFile {
	generatedAt: string;
	count: number;
	withRentCount: number;
	byBbl: Record<string, PrebakedListingSignal>;
	clusterStats?: Record<string, ListingsClusterStat>;
}

export interface NearbyListingComp {
	bbl: string;
	address: string;
	borough: string | null;
	clusterId: string | null;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	sqft: number | null;
	broker: string | null;
	url: string;
	distanceMeters: number | null;
	sameCluster: boolean;
	sameTaxBlock?: boolean;
}

export interface ClustersFile {
	syncedAt: string;
	meta: {
		source: string;
		latestDofYear?: number;
		totalStorefronts: number;
		vacantStorefronts: number;
		citywideRate: number;
		dofHistory?: YearRatePoint[];
		segmentCount: number;
		dividingSegmentCount: number;
		taxBlockCount: number;
		clusterCount: number;
		hotCount: number;
		steadyCount: number;
		thrivingCount: number;
		improvingCount?: number;
		worseningCount?: number;
		crossingNtaCount: number;
		avgCompactness: number;
	};
	clusters: GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon, ClusterProps>;
}

export interface ComptrollerQuarter {
	quarter: string;
	vacancyRate: number;
	totalStorefronts: number;
	vacantStorefronts: number;
	smallBizStorefronts: number;
	smallBizVacant: number;
	rateChange: number | null;
	openings: number | null;
	closings: number | null;
	netChange: number | null;
	smallBizOpenings: number | null;
	smallBizClosings: number | null;
	smallBizNetChange: number | null;
	boroughs: Record<string, number>;
}

export interface ComptrollerSubcategory {
	name: string;
	vacancyRate: number;
	smallBizVacancyRate: number | null;
	total: number;
	vacant: number;
	share: number;
	smallBizTotal: number;
	smallBizVacant: number;
}

export interface ComptrollerNtaRanking {
	nta2020: string;
	ntaname: string;
	boroname: string;
	cdtaname: string;
	quarter: string;
	vacancy_rate: number;
	total_storefronts: number;
	vacant_storefronts: number;
	smallbiz_vacancy_rate: number;
	smallbiz_storefronts: number;
	smallbiz_vacant_storefronts: number;
	smallbiz_concentration: number;
	prior_vacancy_rate: number;
	vacancy_rate_change: number;
	smallbiz_vacancy_rate_change: number;
	sb_net_change_per_1k: number;
	valid_overall: boolean;
	center: [number, number];
}

export interface ComptrollerSummary {
	syncedAt: string;
	sourceUpdated: string;
	latestQuarter: string;
	headline: ComptrollerQuarter;
	quarters: ComptrollerQuarter[];
	subcategories: ComptrollerSubcategory[];
	rankings: {
		highestVacancyNtas: ComptrollerNtaRanking[];
		lowestVacancyNtas: ComptrollerNtaRanking[];
		biggestWorseningNtas: ComptrollerNtaRanking[];
		biggestImprovingNtas: ComptrollerNtaRanking[];
	};
}

export interface BorderCluster {
	id: string;
	name: string;
	vacancy_rate: number;
	vacant_storefronts: number;
	total_storefronts: number;
	tier: 'hot' | 'steady' | 'thriving';
	center: [number, number];
	sharedStreets: string[];
}

export interface StreetSummary {
	slug: string;
	name: string;
	isHoriz: boolean;
	rate: number;
	vacant: number;
	total: number;
	segmentIds: string[];
}

export interface ContextStreetLine {
	id: string;
	name: string;
	between: string;
	line: [number, number][];
}

export interface SegmentSummary {
	id: string;
	streetSlug: string;
	streetName: string;
	between: string;
	endA: string;
	endB: string;
	isHoriz: boolean;
	rate: number;
	vacant: number;
	total: number;
	prevRate?: number | null;
	prevVacant?: number;
	prevTotal?: number;
	yoyChange?: number | null;
	vacantDelta?: number | null;
	isDividing: boolean;
	line: [number, number][];
}

export interface StorefrontItem {
	address: string;
	num: string;
	bbl?: string;
	vacant: boolean;
	activity: string;
	side: string;
	clusterId?: string;
	lat: number;
	lng: number;
}

export interface BlockNavTarget {
	clusterId: string;
	segId: string;
	streetName: string;
	between: string;
}

export interface BlockNavLinks {
	up: BlockNavTarget | null;
	down: BlockNavTarget | null;
	left: BlockNavTarget | null;
	right: BlockNavTarget | null;
	turnLeft: BlockNavTarget | null;
	turnRight: BlockNavTarget | null;
}

export interface SegmentDetail {
	id: string;
	streetSlug: string;
	streetName: string;
	between: string;
	endA: string;
	endB: string;
	isHoriz: boolean;
	sideLabels: [string, string];
	lengthM: number;
	rate: number;
	vacant: number;
	total: number;
	prevRate?: number | null;
	prevVacant?: number;
	prevTotal?: number;
	yoyChange?: number | null;
	vacantDelta?: number | null;
	isDividing: boolean;
	dividingClusters: Array<{
		id: string;
		name: string;
		vacancy_rate: number;
	}>;
	line: [number, number][];
	center: [number, number];
	prevSegId: string | null;
	prevBetween: string | null;
	nextSegId: string | null;
	nextBetween: string | null;
	nav?: BlockNavLinks | null;
	storefronts: StorefrontItem[];
}

export interface TractRateItem {
	id: string;
	rate: number;
	ebRate: number;
	vacant: number;
	total: number;
}

export interface ClusterShard {
	cluster: ClusterProps;
	gridAngleDeg: number;
	geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
	tractRates?: TractRateItem[];
	borderClusters: BorderCluster[];
	streetsList: StreetSummary[];
	segments: SegmentSummary[];
	contextLines: ContextStreetLine[];
	segmentDetails: Record<string, SegmentDetail>;
}

export type BlockLotKind =
	| 'vacant'
	| 'occupied'
	| 'mixed'
	| 'residential'
	| 'civic'
	| 'park'
	| 'commercial'
	| 'other';

export interface BlockLot {
	id: string;
	bbl: string;
	address: string;
	houseNum: string;
	side: 'A' | 'B';
	sideLabel: string;
	t: number; // IRL 0..1 position along segment (endA -> endB)
	x0: number; // laid-out left edge 0..1 (non-overlapping)
	x1: number; // laid-out right edge 0..1 (non-overlapping)
	frontFt: number;
	floors: number;
	unitsRes: number;
	rentStabUnits?: number | null;
	yearBuilt: number | null;
	bldgClass: string;
	landUseLabel: string;
	kind: BlockLotKind;
	isCorner: boolean;
	vacantCount: number;
	occupiedCount: number;
	clusterId: string | null;
	lat: number;
	lng: number;
	storefronts: StorefrontItem[];
}

export interface BlockLotsResponse {
	clusterId: string;
	segmentId: string;
	plutoLoaded: boolean;
	plutoCount: number;
	sideA: BlockLot[];
	sideB: BlockLot[];
	initialTenants?: Record<string, BlockTenantInfo>;
}

export interface TenantRecord {
	name: string;
	category: string;
	source: 'DOHMH' | 'DCWP' | 'DINING_OUT' | 'NYS_AG' | 'OCM' | 'HONOR' | 'PLACES' | 'SLA_PENDING';
	status: 'active' | 'recent' | 'former';
	lastDate: string | null;
	honor?: 'michelin' | 'bib' | 'beard' | null;
}

export interface ClusterBidInfo {
	name: string;
	url: string | null;
	yearFounded: number | null;
	coveragePct: number;
}

export interface ClusterSubwayInfo {
	station: string;
	distanceM: number;
	nearbyStations: number;
	annualRiders: number;
	riders2019: number | null;
	recoveryPct: number | null;
	yoyPct: number | null;
}

export interface VisionZeroCorridorMeta {
	from: string;
	to: string;
	miles: number;
	priorSips: number;
	latestSipYear: number | null;
}

export interface ClusterVisionZeroInfo {
	storefrontPct: number;
	onCorridorCount: number;
	corridors: string[];
	corridorMeta?: Record<string, VisionZeroCorridorMeta>;
	segmentCorridor?: Record<string, string>;
	segmentCorner?: Record<string, string>;
	priorityIntersections: number;
	priorSipCount: number;
	latestSipYear: number | null;
}

export interface ClusterPedestrianInfo {
	latestPeriod: string;
	peakPm: number;
	peakMd: number;
	peakAm: number;
	avgPeakHour: number;
	yoyPct: number | null;
	vs2019Pct: number | null;
	topLocation: string;
	siteCount: number;
}

export interface ClusterHousingPipelineInfo {
	ntaName: string;
	completed2020To2026: number;
	underConstruction: number;
	plannedUnits: number;
	baseUnits2020: number;
	growthPct: number | null;
}

export interface ClusterFloodRiskInfo {
	highRiskPct: number;
	maxIndex: number;
	tier: 'high' | 'moderate';
}

export interface ClusterCorridorContext {
	bid?: ClusterBidInfo;
	subway?: ClusterSubwayInfo;
	visionZero?: ClusterVisionZeroInfo;
	pedestrians?: ClusterPedestrianInfo;
	housingPipeline?: ClusterHousingPipelineInfo;
	floodRisk?: ClusterFloodRiskInfo;
}

export interface VisionZeroBoroughSummary {
	borough: string;
	corridors: number;
	miles: number;
	onTotal: number;
	onVacant: number;
	onRate: number;
	offTotal: number;
	offVacant: number;
	offRate: number;
	sharePct: number;
}

export interface VisionZeroCorridorItem {
	id: string;
	name: string;
	borough: string;
	from: string;
	to: string;
	miles: number;
	total: number;
	vacant: number;
	rate: number;
	priorSipCount: number;
	latestSipYear: number | null;
	priorityIntersections: number;
	primaryClusterId: string;
	primaryClusterName: string;
}

export interface VisionZeroCorridorOverlayProps {
	id: string;
	name: string;
	borough: string;
	from: string;
	to: string;
	miles: number;
	total: number;
	vacant: number;
	rate: number;
	intersections: number;
	priorSips: number;
	latestSipYear: number | null;
	primaryClusterId: string | null;
	primaryClusterName: string | null;
}

export interface VisionZeroCorridorsGeoJSON
	extends GeoJSON.FeatureCollection<
		GeoJSON.LineString | GeoJSON.MultiLineString,
		VisionZeroCorridorOverlayProps
	> {
	generatedAt: string;
	announcedAt: string;
	targetYear: number;
	sourceUrl: string;
}

export interface VisionZeroSummary {
	corridorCount: number;
	totalMiles: number;
	intersectionCount: number;
	announcedAt: string;
	targetYear: number;
	sourceUrl: string;
	onCorridorTotal: number;
	onCorridorVacant: number;
	onCorridorRate: number;
	offCorridorTotal: number;
	offCorridorVacant: number;
	offCorridorRate: number;
	clustersExposed: number;
	boroughs: VisionZeroBoroughSummary[];
	topHighVacancyCorridors: VisionZeroCorridorItem[];
}

export interface BidLeaderboardItem {
	name: string;
	borough: string;
	url: string | null;
	yearFounded: number | null;
	total: number;
	vacant: number;
	rate: number;
	clusterId: string;
}

export interface TransitRecoveryTier {
	key: 'strong' | 'moderate' | 'lagging' | 'far';
	label: string;
	clusters: number;
	total: number;
	vacant: number;
	rate: number;
}

export interface CorridorContextFile {
	generatedAt: string;
	mtaLatestMonth: string;
	mtaWindowLabel: string;
	bidSummary: {
		bidCount: number;
		clustersInBid: number;
		insideTotal: number;
		insideVacant: number;
		insideRate: number;
		outsideTotal: number;
		outsideVacant: number;
		outsideRate: number;
		topBids: BidLeaderboardItem[];
	};
	transitRecoveryTiers: TransitRecoveryTier[];
	visionZeroSummary?: VisionZeroSummary;
	pedestrianSummary?: {
		latestPeriod: string;
		siteCount: number;
		clustersCovered: number;
		medianPeakPm: number;
		yoyPct: number | null;
		vs2019Pct: number | null;
	};
	housingPipelineSummary?: {
		completed2020To2026: number;
		underConstruction: number;
		clustersCovered: number;
	};
	byCluster: Record<string, ClusterCorridorContext>;
}

export interface BlockTenantInfo {
	tenants: TenantRecord[];
	vacantYears: number;
	vacantSinceYear: number | null;
	priorActivity: string | null;
	byYear?: Record<string, { v: number; o: number }>;
}

export interface BlockTenantsResponse {
	byBbl: Record<string, BlockTenantInfo>;
	years?: number[];
}

export type LandlordBuildingCategory = 'walkup' | 'elevator' | 'commercial' | 'mixed' | 'other';

export interface LandlordPortfolioBuilding {
	bbl: string;
	address: string;
	borough: string;
	vacant: number;
	total: number;
	vacantYears: number;
	href: string | null;
	isCurrent: boolean;
	lat?: number | null;
	lng?: number | null;
	bldgArea?: number | null;
	residentialUnits?: number | null;
	bldgClass?: string | null;
	buildingCategory?: LandlordBuildingCategory | null;
	yearBuilt?: number | null;
	floors?: number | null;
}

export interface LandlordOtherBuilding {
	bbl: string;
	address: string;
	borough: string;
	href: string | null;
	isCurrent: boolean;
	lat?: number | null;
	lng?: number | null;
	bldgArea?: number | null;
	residentialUnits?: number | null;
	bldgClass?: string | null;
	buildingCategory?: LandlordBuildingCategory | null;
	yearBuilt?: number | null;
	floors?: number | null;
}

export interface LandlordOfficer {
	name: string;
	role: 'Individual Owner' | 'Head Officer' | 'Officer' | 'Shareholder';
	title?: string | null;
	buildingCount?: number;
}

export interface LandlordPortfolioScale {
	totalSqft: number;
	totalResidentialUnits: number;
	matchedPlutoBuildings: number;
	boroughCounts: Record<string, number>;
	categoryCounts: Record<LandlordBuildingCategory, number>;
	categoryShares: Array<{
		category: LandlordBuildingCategory;
		label: string;
		count: number;
		pct: number;
	}>;
}

export type LandlordAcrisDealKind = 'sale' | 'financing' | 'lease' | 'foreclosure';

export interface LandlordAcrisDeal {
	documentId: string;
	date: string;
	kind: LandlordAcrisDealKind;
	docType: string;
	label: string;
	amount: number | null;
	bbls: string[];
	addresses: string[];
	party1: string | null;
	party2: string | null;
	normalizedLender: string | null;
	counterpartySummary: string | null;
	collapsedDocCount: number;
	isRefinance: boolean;
}

export interface LandlordLenderSummary {
	name: string;
	dealCount: number;
	totalAmount: number;
	latestDate: string;
	rawNames: string[];
}

export interface LandlordAcrisActivityWindow {
	months: number;
	acquisitionsCount: number;
	acquisitionsVolume: number;
	financingsCount: number;
	financingsVolume: number;
	foreclosuresCount: number;
	leasesCount: number;
}

export interface LandlordAcrisResponse {
	bblCount: number;
	deals: LandlordAcrisDeal[];
	lenders: LandlordLenderSummary[];
	recent24m: LandlordAcrisActivityWindow;
	latestFilingDate: string | null;
}

export interface LandlordXrayResponse {
	bbl: string;
	plutoOwner: string;
	entityName: string;
	matchedVia:
		| 'HPD Managing Agent'
		| 'HPD Head Officer'
		| 'HPD Corporate Owner'
		| 'NYS DOS Registry'
		| 'NYC Owner Name';
	businessAddress: string | null;
	businessAddressSource?: 'hpd' | 'nys_dos' | null;
	totalBuildings: number;
	commercialBuildings: number;
	totalStorefronts: number;
	vacantStorefronts: number;
	buildings: LandlordPortfolioBuilding[];
	otherBuildings?: LandlordOtherBuilding[];
	hpdLitigation?: {
		total: number;
		open: number;
		judgements: number;
	} | null;
	hpdViolations?: {
		total: number;
		classA: number;
		classB: number;
		classC: number;
	} | null;
	managingAgent?: string | null;
	officers?: LandlordOfficer[];
	portfolioOfficers?: LandlordOfficer[];
	portfolioScale?: LandlordPortfolioScale | null;
}

export interface LandlordOwnerSearchHit {
	name: string;
	roleLabel: string;
	zip: string | null;
	buildingCount: number;
	sampleBbl: string;
	sampleAddress: string | null;
	href: string;
	score: number;
}

export interface ManagingAgentOffice {
	houseNumber: string | null;
	streetName: string | null;
	city?: string | null;
	state?: string | null;
	zip: string | null;
	display: string | null;
}

export interface ResidentialManagingAgent {
	name: string;
	office: ManagingAgentOffice | null;
	contactName: string | null;
	boardOfficer: string | null;
}

export interface ManagingAgentVariantMatch {
	rawName: string;
	displayName: string;
	office: string | null;
	zip: string | null;
	registrationCount: number;
	method: 'exact' | 'ai_decision' | 'heuristic';
	confidence: number;
}

export interface ManagingAgentBuilding {
	bbl: string;
	address: string;
	borough: string;
	zipcode: string | null;
	buildingKind: 'coop' | 'condo' | 'rental' | 'mixed' | 'other';
	buildingClass: string | null;
	residentialUnits: number;
	totalUnits: number;
	yearBuilt: number | null;
	stories: number | null;
	ownerName: string | null;
	matchedVariant: string;
	lastRegistrationDate: string | null;
	registrationEndDate: string | null;
	isRegistrationCurrent: boolean;
	openHpdClassC: number;
	openHpdTotal: number;
	hpdLitigationOpen: number;
	hpdLitigationTotal: number;
	storefrontsTotal: number;
	storefrontsVacant: number;
	href: string | null;
	isSeed: boolean;
}

export interface ManagingAgentPortfolioResponse {
	slug: string;
	canonicalName: string;
	seedName: string;
	seedBbl: string | null;
	primaryOffice: string | null;
	allOffices: string[];
	resolution: {
		usedAiDecision: boolean;
		model: string | null;
		candidatesEvaluated: number;
		variantsMerged: ManagingAgentVariantMatch[];
		variantsRejectedCount: number;
	};
	summary: {
		totalBuildings: number;
		currentRegistrations: number;
		totalResidentialUnits: number;
		coopCount: number;
		condoCount: number;
		rentalCount: number;
		otherCount: number;
		boroughCounts: Record<string, number>;
		openHpdClassC: number;
		openHpdTotal: number;
		hpdLitigationOpen: number;
		hpdLitigationTotal: number;
		storefrontsTotal: number;
		storefrontsVacant: number;
		commercialBuildings: number;
	};
	buildings: ManagingAgentBuilding[];
}

export interface ManagingAgentSearchHit {
	name: string;
	rawName: string;
	slug: string;
	href: string;
	office: string | null;
	houseNumber: string | null;
	zip: string | null;
	contactName: string | null;
	registrationCount: number;
	score: number;
	matchKind: 'exact' | 'prefix' | 'contains' | 'acronym' | 'contact' | 'office' | 'fuzzy';
	matchedAlias?: string | null;
}

export interface ArchitectVariantMatch {
	rawName: string;
	buildingCount: number;
	method: 'exact' | 'ai_decision' | 'heuristic';
	confidence: number;
}

export interface ArchitectBuilding {
	bbl: string;
	bin: string | null;
	address: string;
	buildingName: string | null;
	borough: string;
	yearLow: number | null;
	yearDisplay: string | null;
	style: string | null;
	secondaryStyle: string | null;
	material: string | null;
	buildType: string | null;
	originalUse: string | null;
	originalOwner: string | null;
	historicDistrict: string | null;
	creditRaw: string;
	href: string | null;
	isSeed: boolean;
}

export interface ArchitectPortfolioResponse {
	slug: string;
	canonicalName: string;
	seedName: string;
	seedBbl: string | null;
	resolution: {
		usedAiDecision: boolean;
		model: string | null;
		variantsMerged: ArchitectVariantMatch[];
		variantsRejectedCount: number;
	};
	summary: {
		totalBuildings: number;
		earliestYear: number | null;
		latestYear: number | null;
		boroughCounts: Record<string, number>;
		topStyles: Array<{ style: string; count: number }>;
		topDistricts: Array<{ district: string; count: number }>;
	};
	buildings: ArchitectBuilding[];
}

export interface OldestShedEntry {
	bbl: string;
	address: string;
	borough: string;
	jobFilingNumber: string;
	firstIssuedDate: string;
	latestExpirationDate: string;
	renewals: number;
	ageDays: number;
	ageYears: number;
	ownerName: string | null;
	buildingClass: string | null;
	href: string | null;
}

export interface OldestShedsFile {
	generatedAt: string;
	totalActiveShedsSampled: number;
	sheds: OldestShedEntry[];
}

export interface StreetViewAuditResult {
	configured: boolean;
	bbl: string;
	visualStatus: 'open' | 'vacant' | 'construction' | 'unclear';
	confidence?: number;
	signageText: string | null;
	signals: string[];
	summary: string;
	discrepancy: {
		flagged: boolean;
		headline: string;
	} | null;
	captureDate: string | null;
}

export interface BuildingDofYear {
	year: number;
	total: number;
	vacant: number;
	occupied: number;
	units: Array<{
		address: string;
		vacant: boolean;
		activity: string;
		construction: boolean;
		leaseExpiry?: string | null;
	}>;
}

export interface BuildingDroppedSignal {
	priorYear: number;
	priorCount: number;
	latestYear: number;
	latestCount: number;
	droppedCount: number;
	priorAddresses: string[];
}

export interface BuildingOathItem {
	date: string;
	agency: string;
	respondent: string;
	address: string;
	description: string;
	status: string;
	amount: number | null;
}

export interface Building311Item {
	date: string;
	address: string;
	type: string;
	descriptor: string;
	status: string;
}

export interface BuildingPermitItem {
	date: string;
	expiredDate?: string | null;
	jobType: string;
	jobFilingNumber?: string | null;
	workType: string;
	workOnFloor?: string | null;
	status: string;
	description: string;
	estimatedCost?: number | null;
	contractor?: string | null;
	architect?: string | null;
	owner: string;
	ownerName?: string | null;
	permitAddress?: string | null;
	isPendingFiling?: boolean;
}

export interface TenantRelocationLink {
	bbl: string;
	address: string;
	href: string;
	distanceM: number | null;
	kind: 'nearby_move' | 'other_location';
}

export interface BuildingTenantItem {
	name: string;
	category: string;
	source:
		| 'DOHMH'
		| 'DCWP'
		| 'OPEN_RESTAURANTS'
		| 'OATH'
		| 'DINING_OUT'
		| 'NYS_AG'
		| 'OCM'
		| 'SLA_ACTIVE'
		| 'SLA_ARCHIVE'
		| 'SIDEWALK_CAFE'
		| 'DOHMH_ARCHIVE'
		| 'WEB_ARCHIVE'
		| 'GOOGLE_PLACES';
	status: 'active' | 'recent' | 'former';
	firstDate: string | null;
	lastDate: string | null;
	inspections: number;
	healthGrade?: 'A' | 'B' | 'C' | 'Pending' | null;
	healthGradeDate?: string | null;
	awaitingInspection?: boolean;
	rating?: number | null;
	reviewCount?: number | null;
	/** Primary street doorway address from city records (e.g. "89 MacDougal St") */
	address?: string | null;
	/** Distinct street addresses observed across merged city records for this tenant */
	addresses?: string[];
	/** Sub-unit/bay hint when official records specify one (e.g. "South store", "North store") */
	bayNote?: string | null;
	/** Optional predecessor link when web/records confirm which active tenant replaced this one (e.g. "Somssi") */
	replacedBy?: string | null;
	/** If a former tenant is still actively operating at another NYC building (e.g. Mermaid Oyster Bar moved 79 -> 89 MacDougal) */
	relocatedTo?: TenantRelocationLink | null;
}

export interface ListingSpaceItem {
	label: string;
	floor: string | null;
	sqft: number | null;
	askingRent: string | null;
	monthlyRentUsd?: number | null;
	annualPerSqftUsd?: number | null;
	status?: string | null;
}

export interface ListingPhotoItem {
	url: string;
	alt: string | null;
}

export interface BuildingListingSpecs {
	listingStatus: 'for_lease' | 'leased' | 'off_market' | 'unknown';
	listingType?: 'direct_lease' | 'sublease' | 'assignment' | 'key_money' | 'unknown';
	isGroundFloorRetail: boolean | null;
	summary?: string | null;
	askingRent: string | null;
	rentPeriod: 'monthly' | 'per_sf_yr' | 'annual' | 'upon_request' | null;
	monthlyRentUsd?: number | null;
	annualPerSqftUsd?: number | null;
	leaseType?: string | null;
	leaseTerm?: string | null;
	keyMoney?: string | null;
	groundSqft: number | null;
	basementSqft: number | null;
	totalSqft?: number | null;
	psfIsBlended?: boolean;
	basementNotes?: string | null;
	frontageFt: number | null;
	ceilingHeightFt: number | null;
	ventedForFood: boolean | null;
	useNotes?: string | null;
	possession?: string | null;
	floorLevel: string | null;
	brokerage: string | null;
	brokerContact?: string | null;
	brokerPhone?: string | null;
	brokerEmail?: string | null;
	listingDate: string | null;
	daysOnMarket?: number | null;
	highlights?: string[];
	infrastructureTags?: string[];
	spaces?: ListingSpaceItem[];
	photos?: ListingPhotoItem[];
	flyerPdfUrl?: string | null;
}

export interface BuildingListingSignal {
	status: 'for_lease' | 'off_market' | 'unknown';
	askingRent?: string | null;
	broker?: string | null;
	url?: string | null;
	source?: 'ai_brief' | 'context_dev';
	specs?: BuildingListingSpecs | null;
}

export interface LeaseXrayCandidate {
	url: string;
	title: string;
	broker: string | null;
	askingRent: string | null;
	sqft: number | null;
	isPdf: boolean;
	snippet?: string;
}

export interface LeaseXrayData {
	bbl: string;
	status: 'for_lease' | 'off_market' | 'unknown';
	address: string;
	borough: string | null;
	askingRent: string | null;
	monthlyRentUsd: number | null;
	annualPerSqftUsd: number | null;
	broker: string | null;
	url: string | null;
	specs: BuildingListingSpecs | null;
	candidates: LeaseXrayCandidate[];
	deepScraped: boolean;
	fallbackSearched?: boolean;
	source?: 'prescan' | 'live' | 'cache';
	nearbyComps?: NearbyListingComp[];
	corridorMedianPsf?: number | null;
	corridorListingCount?: number;
	priceHistory?: ListingPricePoint[];
	priceDropPct?: number | null;
	pastListings?: PastListingRecord[];
	persistedWindowSign?: { signageText: string; captureDate: string | null; observedAt: string } | null;
	message?: string;
}

export interface BuildingStoryBeat {
	year: string;
	headline: string;
	tone?: 'positive' | 'negative' | 'warning' | 'accent' | 'neutral';
}

export interface TenantResolutionResult {
	/**
	 * Pairs of business names on this building confirmed by Decision 2 to be the SAME establishment
	 * (e.g. ["8th Ave Food Corp", "Gourmet Deli & Pizza"]). Applied symmetrically & transitively.
	 */
	sameBusinessPairs: Array<[string, string]>;
	/**
	 * Live Google Places names classified by Decision 2 as real walk-in ground-floor storefronts (true)
	 * vs. upstairs offices, apartments, lodging, kiosks, or spam pins (false).
	 */
	placeStorefrontVerdicts: Record<string, boolean>;
	/**
	 * Former-tenant names whose cross-neighborhood relocation links were evaluated by Decision 2:
	 * false suppresses bogus generic-name links; true keeps distinctive brand links.
	 */
	relocationVerdicts?: Record<string, boolean>;
	/** Model ID used (e.g. "google/gemini-decision-2") */
	model?: string;
}

export interface BuildingLivePlace {
	name: string;
	businessStatus: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY' | 'UNKNOWN';
	rating: number | null;
	reviewCount: number | null;
	primaryType: string | null;
	isGroundFloorRetail: boolean;
	mapsUrl: string | null;
	websiteUrl?: string | null;
	openNow?: boolean | null;
	photoName?: string | null;
	photoCandidates?: import('./heroPhotoPicker').PlacePhotoCandidate[];
	formattedAddress?: string | null;
}

export type VacancyArchetype =
	| 'opening_soon'
	| 'land_bank_redev'
	| 'physical_legal_bottleneck'
	| 'chronic_mismatch'
	| 'newly_vacant';

export interface VacancyDiagnosisResult {
	configured: boolean;
	bbl: string;
	archetype: VacancyArchetype;
	archetypeLabel: string;
	headline: string;
	explanation: string;
	evidence: string[];
	retailGapNote: string | null;
	confidence: 'high' | 'medium' | 'low';
}

export interface HistoricPhotoResponse {
	available: boolean;
	bbl: string;
	matchedBbl: string | null;
	era: '1980s';
	yearLabel: string;
	imageUrl: string | null;
	sourceLabel: string;
	archiveUrl: string;
}

export interface BuildingAcrisItem {
	documentId: string;
	date: string;
	docType: string;
	label: string;
	kind: 'sale' | 'mortgage' | 'lease' | 'zoning' | 'other';
	amount: number | null;
	party1?: string | null;
	party2?: string | null;
	partySummary?: string | null;
}

export type MichelinTier = '3-star' | '2-star' | '1-star' | 'bib-gourmand';

export interface DiningHonorBadge {
	name: string;
	michelin: MichelinTier | null;
	michelinUrl: string | null;
	jamesBeard: string | null;
	jamesBeardYear: number | null;
	jamesBeardUrl: string | null;
	cuisine: string;
	price: string;
}

export interface DiningHonorItem extends DiningHonorBadge {
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	borough: string;
	clusterName: string;
	lat: number;
	lng: number;
}

export type DiningPressSourceId =
	| 'nytimes'
	| 'infatuation'
	| 'eater'
	| 'grubstreet'
	| 'newyorker'
	| 'punch';

export type DiningBookingSourceId = 'resy' | 'sevenrooms' | 'opentable' | 'tock';

export interface DiningPressLink {
	source: DiningPressSourceId;
	label: string;
	kindLabel: string;
	url: string;
	title: string;
	publishedAt: string | null;
}

export interface DiningBookingLink {
	source: DiningBookingSourceId;
	label: string;
	url: string;
}

export interface DiningPressLookupResult {
	configured: boolean;
	skippedChain?: boolean;
	restaurantName: string;
	press: DiningPressLink[];
	booking: DiningBookingLink | null;
	instagram?: string | null;
	cached?: boolean;
}

export type CulturalVenueKind =
	| 'gallery'
	| 'cinema'
	| 'music'
	| 'theater'
	| 'comedy'
	| 'bookstore'
	| 'records'
	| 'museum';

export type CulturalPressSourceId =
	| 'nytimes'
	| 'newyorker'
	| 'vulture'
	| 'artforum'
	| 'hyperallergic'
	| 'artsy'
	| 'screenslate'
	| 'brooklynvegan'
	| 'ohmyrockness'
	| 'playbill'
	| 'lithub'
	| 'gothamist'
	| 'wikipedia';

export interface CulturalPressLink {
	source: CulturalPressSourceId;
	label: string;
	kindLabel: string;
	url: string;
	title: string;
	publishedAt: string | null;
	usefulnessScore: number;
}

export interface CulturalScheduleLink {
	source: CulturalPressSourceId;
	label: string;
	url: string;
	title: string;
}

export interface CulturalPressLookupResult {
	configured: boolean;
	skippedChain?: boolean;
	venueName: string;
	venueKind: CulturalVenueKind;
	schedule: CulturalScheduleLink | null;
	press: CulturalPressLink[];
	cached?: boolean;
}

export type TurnoverPressKind = 'opening' | 'closing' | 'vacant';

export type TurnoverPressSourceId =
	| 'nytimes'
	| 'eater'
	| 'grubstreet'
	| 'gothamist'
	| 'hellgate'
	| 'commercialobserver'
	| 'therealdeal'
	| 'evgrieve'
	| 'tribecacitizen'
	| 'westsiderag'
	| 'brownstoner'
	| 'greenpointers';

export interface TurnoverPressLink {
	source: TurnoverPressSourceId;
	label: string;
	url: string;
	title: string;
	publishedAt: string | null;
	usefulnessScore: number;
}

export interface TurnoverPressLookupResult {
	configured: boolean;
	address: string;
	kind: TurnoverPressKind;
	press: TurnoverPressLink[];
	cached?: boolean;
}

export type DiningRadarStage = 'just_opened' | 'liquor_pending' | 'buildout';

export interface DiningRadarItem {
	name: string;
	stage: DiningRadarStage;
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	borough: string;
	clusterName: string;
	lat: number;
	lng: number;
	cuisine: string | null;
	licenseType: string | null;
	date: string | null;
	sources: string[];
	detail: string;
	previousTenant: string | null;
	previousPeriod: string | null;
	previousTenants: string[];
	formerHonor: string | null;
}

export interface DiningRadarCorridor {
	cid: string;
	clusterName: string;
	borough: string;
	total: number;
	justOpened: number;
	liquorPending: number;
	buildout: number;
	withHistory: number;
}

export interface DiningMapPointProps {
	kind: 'michelin_star' | 'bib_or_beard' | 'just_opened' | 'liquor_pending';
	name: string;
	bbl: string;
	cid: string;
	sid: string;
	address: string;
	borough: string;
	clusterName: string;
	badge: string;
	cuisine: string;
	previousTenant: string | null;
	date: string | null;
}

export interface DiningClusterSummary {
	honors: number;
	michelinStars: number;
	justOpened: number;
	liquorPending: number;
	buildout: number;
	total: number;
	topNames: string[];
}

export interface DiningSegmentSummary {
	honors: number;
	michelinStars: number;
	justOpened: number;
	liquorPending: number;
	total: number;
}

export interface DiningRadarApiResponse {
	honors: {
		syncedAt: string;
		total: number;
		michelinCount: number;
		jamesBeardCount: number;
		items: DiningHonorItem[];
	};
	radar: {
		generatedAt: string;
		sinceDate: string;
		totals: {
			total: number;
			justOpened: number;
			liquorPending: number;
			buildout: number;
			withHistory: number;
			formerHonorRooms: number;
			corridors: number;
		};
		topCorridors: DiningRadarCorridor[];
		items: DiningRadarItem[];
	};
	byCluster: Record<string, DiningClusterSummary>;
	bySegment: Record<string, DiningSegmentSummary>;
	mapPoints: GeoJSON.FeatureCollection<GeoJSON.Point, DiningMapPointProps>;
}

export interface SafetyClusterStats {
	cid: string;
	clusterName: string;
	borough: string;
	pedInjured: number;
	cycInjured: number;
	killed: number;
	crashes: number;
	vzCorridorPct: number;
	vzPriorityIntersections: number;
	vzCorridors: string[];
	topCorner: string | null;
	topCornerCrashes: number;
}

export interface SafetyHotspot {
	cid: string;
	sid: string;
	borough: string;
	clusterName: string;
	label: string;
	lat: number;
	lng: number;
	pedInjured: number;
	cycInjured: number;
	killed: number;
	crashes: number;
	latestDate: string;
}

export interface SafetyIndexFile {
	generatedAt: string;
	sinceDate: string;
	latestCrashDate: string;
	totals: {
		cityPedInjured: number;
		cityCycInjured: number;
		cityKilled: number;
		cityCrashes: number;
		corridorCrashes: number;
		corridorPedInjured: number;
		corridorCycInjured: number;
		corridorKilled: number;
		hotspotCount: number;
		oldestShedCount: number;
	};
	topClusters: Array<{
		cid: string;
		clusterName: string;
		borough: string;
		pedInjured: number;
		cycInjured: number;
		killed: number;
		crashes: number;
		vzCorridorPct: number;
		topCorner: string | null;
	}>;
	byCluster: Record<string, SafetyClusterStats>;
	bySegment: Record<string, [number, number, number, number]>;
	hotspots: SafetyHotspot[];
}

export interface SafetyHotspotPointProps {
	cid: string;
	sid: string;
	borough: string;
	clusterName: string;
	label: string;
	pedInjured: number;
	cycInjured: number;
	killed: number;
	crashes: number;
	latestDate: string;
	severity: 'fatal' | 'severe' | 'high';
}

export interface SafetyApiResponse {
	generatedAt: string;
	sinceDate: string;
	latestCrashDate: string;
	totals: SafetyIndexFile['totals'];
	topClusters: SafetyIndexFile['topClusters'];
	byCluster: Record<string, SafetyClusterStats>;
	hotspotPoints: GeoJSON.FeatureCollection<GeoJSON.Point, SafetyHotspotPointProps>;
	vzCorridors: GeoJSON.FeatureCollection;
}

export interface BuildingDossier {
	/** True when the NYC DOF storefront lookup failed or timed out: dofHistory is unknown, not empty. */
	dofUnavailable?: boolean;
	bbl: string;
	borough: string;
	block: string;
	lot: string;
	address: string;
	ownerName: string;
	isCondo?: boolean;
	zipcode: string;
	zoning: string;
	bldgClass: string;
	landUseLabel: string;
	historicDistrict?: string | null;
	landmarkName?: string | null;
	builtFar?: number | null;
	maxAllowedFar?: number | null;
	unusedFarRatio?: number | null;
	yearBuilt: number | null;
	floors: number | null;
	lotFrontFt: number | null;
	lotDepthFt: number | null;
	bldgAreaSqft: number | null;
	retailAreaSqft: number | null;
	resAreaSqft: number | null;
	unitsRes: number;
	unitsTotal: number;
	assessedTotal: number | null;
	assessedLand: number | null;
	councilDistrict: string;
	lat: number | null;
	lng: number | null;
	parcelGeometry: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
	streetViewAvailable: boolean;
	streetViewDate: string | null;
	streetViewPanoId?: string | null;
	streetViewHeading?: number | null;
	streetViewPitch?: number | null;
	streetViewCameraLat?: number | null;
	streetViewCameraLng?: number | null;
	streetViewSource?: 'address' | 'parcel' | 'edge' | null;
	tenants: BuildingTenantItem[];
	dofHistory: BuildingDofYear[];
	droppedSignal: BuildingDroppedSignal | null;
	consecutiveVacantYears: number;
	oathCases: BuildingOathItem[];
	complaints311: Building311Item[];
	permits: BuildingPermitItem[];
	activeSidewalkShed?: import('./buildingSignals').ActiveSidewalkShed | null;
	diningOutCafe?: string | null;
	diningHonors?: DiningHonorBadge[];
	acris?: BuildingAcrisItem[];
	lastSale?: { date: string; amount: number; buyer?: string | null; seller?: string | null } | null;
	lastDeed?: {
		date: string;
		amount: number | null;
		isLegacy?: boolean;
		buyer?: string | null;
		seller?: string | null;
	} | null;
	latestMortgage?: { date: string; amount: number; label: string; lender?: string | null } | null;
	cannabisEnforcement?: BuildingCannabisEnforcement | null;
}

export interface StreetViewAlternate {
	id: string;
	provider: 'google' | 'mapillary' | 'kartaview';
	label: string;
	date: string | null;
	panoId?: string | null;
	heading?: number | null;
	pitch?: number | null;
	cameraLat: number;
	cameraLng: number;
	imageUrl?: string | null;
	externalUrl?: string | null;
}

export interface StreetViewAlternatesResponse {
	bbl: string;
	alternates: StreetViewAlternate[];
	mapillaryConfigured: boolean;
}

export type {
	BestPlacePhotoKind,
	HeroPhotoSelectionResponse,
	HeroPlaceMeta,
	HeroStreetViewChoice,
	PlacePhotoCandidate
} from './heroPhotoPicker';

export type ResidentialOwnershipKind =
	| 'condo'
	| 'coop'
	| 'rental'
	| 'townhouse'
	| 'mixed'
	| 'civic'
	| 'other';

export interface UnitSaleRecord {
	date: string;
	price: number;
	unit: string;
	lot: string;
	sqft: number | null;
	pricePerSqft: number | null;
	bldgClass: string;
	source: 'DOF_ROLLING' | 'DOF_ANNUAL' | 'ACRIS_TRANSFER';
	buyer?: string | null;
}

export interface UnitRenovationInfo {
	year: string;
	date: string;
	cost: number | null;
	scope: string;
}

export interface ResidentialUnit {
	id: string;
	unitNumber: string;
	lot: string;
	unitBbl: string | null;
	floorKey: string;
	floorOrder: number;
	lineKey: string;
	category: 'residential' | 'retail' | 'commercial' | 'parking' | 'storage' | 'other';
	bldgClass: string;
	sqft: number | null;
	commonInterestPct: number | null;
	owner: string | null;
	isEntityOwner: boolean;
	lender?: string | null;
	lenderDate?: string | null;
	lastReno?: UnitRenovationInfo | null;
	unitSource?: 'dof' | 'sales' | 'acris_transfer' | 'acris_ucc' | 'dob_permit';
	marketValue: number | null;
	taxableValue: number | null;
	estAnnualTax: number | null;
	estMonthlyTax: number | null;
	lastSalePrice: number | null;
	lastSaleDate: string | null;
	lastSalePsf: number | null;
	sales: UnitSaleRecord[];
}

export interface CoopIntelligence {
	managingAgent: string | null;
	boardOfficer: string | null;
	underlyingMortgage: {
		amount: number;
		date: string;
		label: string;
		lender: string | null;
	} | null;
	estDebtPerUnit: number | null;
	hasGroundLease: boolean;
	acrisTransferUnitCount: number;
	uccLoanUnitCount: number;
	dobRenoUnitCount: number;
	hasCoopTaxAbatement: boolean;
	abatementAmount: number | null;
}

export interface BuildingCertificateOfOccupancy {
	number: string | null;
	issuedDate: string | null;
	status: string | null;
	jobType: string | null;
	dwellingUnits: number | null;
	source: 'dob_now' | 'legacy';
}

export interface BuildingElevatorsSummary {
	total: number;
	active: number;
	outOfService: number;
	passenger: number;
	freight: number;
	latestStatusDate: string | null;
}

export interface BuildingBoilersSummary {
	total: number;
	defects: number;
	latestInspection: string | null;
}

export interface BuildingHpdLitigationCase {
	date: string;
	type: string;
	status: string;
	judgement: boolean;
	respondent: string;
}

export interface BuildingHpdLitigationSummary {
	total: number;
	open: number;
	judgements: number;
	recentCases: BuildingHpdLitigationCase[];
}

export interface BuildingDobComplaintItem {
	date: string;
	category: string;
	status: string;
	disposition: string;
	isStopWork: boolean;
}

export interface BuildingDobComplaintsSummary {
	total: number;
	active: number;
	stopWorkOrders: number;
	recent: BuildingDobComplaintItem[];
}

export interface BuildingLpcPermit {
	docket: string;
	date: string;
	issueDate: string | null;
	workTypes: string;
	permitType: string;
	applicant: string | null;
}

export interface BuildingLl97Exposure {
	ghgTons: number;
	grossSqft: number;
	occupancyGroup: 'Residential (R-2)' | 'Commercial / Office' | 'Hotel';
	limit2024Tons: number;
	limit2030Tons: number;
	estFine2024: number;
	estFine2030: number;
	estFinePerUnit2030: number | null;
	compliant2024: boolean;
	compliant2030: boolean;
}

export interface BuildingLpcArchitecture {
	style: string | null;
	secondaryStyle: string | null;
	material: string | null;
	architect: string | null;
	originalOwner: string | null;
	buildType: string | null;
	dateBuilt: string | null;
	historicDistrict: string | null;
}

export interface BuildingCannabisEnforcement {
	count: number;
	latestDate: string | null;
	earliestDate?: string | null;
	agency: string | null;
	respondent: string | null;
	address?: string | null;
	charge?: string | null;
	totalPenalty: number;
	isCannabis?: boolean;
}

export interface StackingPlanFloor {
	floorKey: string;
	floorLabel: string;
	floorOrder: number;
	isCommercialRow: boolean;
	units: ResidentialUnit[];
}

export interface HpdViolationsSummary {
	openClassC: number;
	openClassB: number;
	openClassA: number;
	openClassI: number;
	openTotal: number;
}

export interface DofComparableValuation {
	reportYear: string | null;
	estimatedGrossIncome: number | null;
	grossIncomePerSqft: number | null;
	estimatedExpense: number | null;
	expensePerSqft: number | null;
	netOperatingIncome: number | null;
	fullMarketValue: number | null;
	marketValuePerSqft: number | null;
}

export interface RentStabilizationInfo {
	latestYear: number;
	latestUnits: number;
	earliestYear: number;
	earliestUnits: number;
	peakUnits: number;
	netChange: number;
	history: Array<{ year: number; units: number | null }>;
}

export interface NearbyBuildingComp {
	address: string;
	kind: 'condo' | 'coop' | 'townhouse' | 'rental';
	salesCount: number;
	medianPrice: number;
	medianPsf: number | null;
	latestDate: string;
	href: string | null;
}

export interface ResidentialProfile {
	bbl: string;
	ownershipKind: ResidentialOwnershipKind;
	ownershipLabel: string;
	taxClass: string | null;
	condoNumber: string | null;
	coopNumber: string | null;
	totalUnits: number;
	residentialUnitCount: number;
	commercialUnitCount: number;
	stories: number | null;
	grossSqft: number | null;
	lastAlterationYear: number | null;
	dofMarketValue: number | null;
	dofTaxableValue: number | null;
	isTaxExempt?: boolean;
	estBuildingAnnualTax: number | null;
	estMedianMonthlyUnitTax: number | null;
	units: ResidentialUnit[];
	stackingFloors: StackingPlanFloor[];
	stackingLines: string[];
	hasStructuredGrid: boolean;
	isReconstructedFromSales: boolean;
	sales: UnitSaleRecord[];
	stats: {
		salesCount: number;
		recentSales24m: number;
		medianSalePrice: number | null;
		medianPricePerSqft: number | null;
		minSalePrice: number | null;
		maxSalePrice: number | null;
		medianUnitSqft: number | null;
	};
	sponsorConcentration: {
		topOwner: string;
		unitCount: number;
		pctOfUnits: number;
		commonInterestPct: number | null;
	} | null;
	hpdViolations: HpdViolationsSummary | null;
	dofComparable: DofComparableValuation | null;
	rentStabilization: RentStabilizationInfo | null;
	blockComps: NearbyBuildingComp[];
	energyGrade?: import('./buildingSignals').BuildingEnergyGrade | null;
	bedbugReport?: import('./buildingSignals').BuildingBedbugReport | null;
	taxAbatements?: import('./buildingSignals').BuildingTaxAbatement[];
	taxLien?: import('./buildingSignals').BuildingTaxLien | null;
	facadeSafety?: import('./buildingSignals').BuildingFacadeSafety | null;
	marshalEvictions?: import('./buildingSignals').BuildingEvictionsSummary | null;
	coopIntel?: CoopIntelligence | null;
	certificateOfOccupancy?: BuildingCertificateOfOccupancy | null;
	elevators?: BuildingElevatorsSummary | null;
	boilers?: BuildingBoilersSummary | null;
	hpdLitigation?: BuildingHpdLitigationSummary | null;
	dobComplaints?: BuildingDobComplaintsSummary | null;
	lpcPermits?: BuildingLpcPermit[];
	cannabisEnforcement?: BuildingCannabisEnforcement | null;
	ll97Exposure?: BuildingLl97Exposure | null;
	lpcArchitecture?: BuildingLpcArchitecture | null;
	managingAgent?: ResidentialManagingAgent | null;
}

// ── All-NYC Real Estate Graph: Lenders, Deal Tape, Development, CMBS & Building Intel ──

export type RealEstateAssetClass =
	| 'office'
	| 'multifamily'
	| 'condo_coop'
	| 'retail'
	| 'mixed_use'
	| 'hotel'
	| 'industrial_auto'
	| 'development_land'
	| 'other';

export interface LenderSearchHit {
	name: string;
	slug: string;
	href: string;
	category: string;
	score: number;
}

export interface LenderDealItem {
	documentId: string;
	date: string;
	docType: string;
	label: string;
	amount: number | null;
	bbl: string;
	address: string;
	borough: string;
	assetClass: RealEstateAssetClass;
	assetClassLabel: string;
	bldgArea: number | null;
	residentialUnits: number | null;
	borrower: string | null;
	borrowerHref: string | null;
	buildingHref: string;
	lat: number | null;
	lng: number | null;
	collapsedDocCount: number;
	isRefinance: boolean;
}

export interface LenderBorrowerSummary {
	name: string;
	dealCount: number;
	totalAmount: number;
	latestDate: string;
	sampleBbl: string;
	href: string;
}

export interface LenderPortfolioResponse {
	slug: string;
	name: string;
	matchedPatterns: string[];
	summaryLine: string;
	totalDeals: number;
	totalVolume: number;
	uniqueBuildings: number;
	medianLoan: number | null;
	latestFilingDate: string | null;
	boroughCounts: Record<string, number>;
	assetClassCounts: Array<{ assetClass: RealEstateAssetClass; label: string; count: number; volume: number }>;
	topBorrowers: LenderBorrowerSummary[];
	deals: LenderDealItem[];
	mapPoints: Array<{
		bbl: string;
		address: string;
		borough: string;
		lat: number;
		lng: number;
		vacant: number;
		total: number;
		bldgArea: number | null;
		residentialUnits: number | null;
		href: string;
		isCurrent?: boolean;
	}>;
}

export type DealTapeKind = 'sale' | 'financing' | 'foreclosure' | 'air_rights';

export interface DealTapeItem {
	documentId: string;
	date: string;
	kind: DealTapeKind;
	docType: string;
	label: string;
	amount: number | null;
	pricePerSqft: number | null;
	bbl: string;
	address: string;
	borough: string;
	assetClass: RealEstateAssetClass;
	assetClassLabel: string;
	bldgArea: number | null;
	residentialUnits: number | null;
	party1: string | null;
	party2: string | null;
	normalizedLender: string | null;
	lenderSlug: string | null;
	buildingHref: string;
	landlordHref: string;
	collapsedDocCount: number;
}

export interface DealTapeResponse {
	generatedAt: string;
	windowDays: number;
	totalDeals: number;
	totalVolume: number;
	counts: {
		sale: number;
		financing: number;
		foreclosure: number;
		air_rights: number;
	};
	deals: DealTapeItem[];
}

export interface CmbsTenantLease {
	name: string;
	sqft: number | null;
	leaseExpiration: string | null;
}

export interface CmbsLoanIntel {
	trustName: string;
	cik: string;
	accessionNumber: string;
	filingDate: string;
	secUrl: string;
	propertyName: string;
	propertyAddress: string;
	propertyTypeCode: string | null;
	netRentableSqft: number | null;
	originators: string | null;
	primaryServicer: string | null;
	originalLoanAmount: number | null;
	currentBalance: number | null;
	interestRatePct: number | null;
	maturityDate: string | null;
	isInterestOnly: boolean;
	valuationAtSecuritization: number | null;
	mostRecentValuation: number | null;
	occupancyAtSecuritizationPct: number | null;
	mostRecentOccupancyPct: number | null;
	noiAtSecuritization: number | null;
	mostRecentNoi: number | null;
	mostRecentRevenue: number | null;
	mostRecentOpex: number | null;
	financialsPeriodEnd: string | null;
	dscrAtSecuritization: number | null;
	mostRecentDscr: number | null;
	specialServicerTransferDate: string | null;
	masterServicerReturnDate: string | null;
	inSpecialServicing: boolean;
	paymentStatusCode: string | null;
	isWatchlistOrDistressed: boolean;
	topTenants: CmbsTenantLease[];
}

export interface ZapZoningAction {
	projectId: string;
	projectName: string;
	projectBrief: string | null;
	projectStatus: string;
	publicStatus: string | null;
	ulurpNon: string | null;
	actions: string | null;
	primaryApplicant: string | null;
	certifiedDate: string | null;
	zapUrl: string;
}

export interface PopsSpaceInfo {
	popsNumber: string;
	publicSpaceType: string;
	sizeRequired: string | null;
	hoursRequired: string | null;
	amenitiesRequired: string | null;
	yearCompleted: string | null;
	developer: string | null;
	architect: string | null;
}

export interface AffordableHousingInfo {
	projectName: string;
	constructionType: string | null;
	startDate: string | null;
	totalUnits: number;
	affordableUnits: number;
	extremelyLowUnits: number;
	veryLowUnits: number;
	lowIncomeUnits: number;
	moderateIncomeUnits: number;
	middleIncomeUnits: number;
	extendedAffordability: boolean;
}

export interface HpdAepStatus {
	status: string;
	startDate: string | null;
	round: string | null;
	bcViolationsAtStart: number | null;
	isActive: boolean;
}

export interface AirRightsTransferItem {
	documentId: string;
	date: string;
	docType: string;
	label: string;
	amount: number | null;
	counterparty: string | null;
}

export interface CommercialFitoutFiling {
	jobFilingNumber: string;
	filingDate: string;
	jobType: string;
	filingStatus: string;
	workOnFloor: string | null;
	estimatedCost: number | null;
	proposedStories: number | null;
	proposedDwellingUnits: number | null;
	ownerBusiness: string | null;
	applicantName: string | null;
	isConversionCandidate: boolean;
	isNewBuildingOrDemo: boolean;
}

export interface AdjacentAssemblageLot {
	bbl: string;
	lotNumber: number;
	address: string;
	ownerName: string;
	lotAreaSqft: number | null;
	bldgAreaSqft: number | null;
	unusedFarSqft: number;
	matchReason: 'same_owner' | 'same_principal';
	href: string;
}

export interface AdjacentAssemblageSummary {
	adjacentLots: AdjacentAssemblageLot[];
	combinedLotAreaSqft: number;
	combinedExistingSqft: number;
	combinedUnusedAirRightsSqft: number;
	summaryLine: string;
}

export interface BuildingRealEstateIntel {
	bbl: string;
	assetClass: RealEstateAssetClass;
	assetClassLabel: string;
	zapActions: ZapZoningAction[];
	pops: PopsSpaceInfo | null;
	affordableHousing: AffordableHousingInfo | null;
	hpdAep: HpdAepStatus | null;
	airRightsTransfers: AirRightsTransferItem[];
	majorFilings: CommercialFitoutFiling[];
	assemblage: AdjacentAssemblageSummary | null;
	cmbs: CmbsLoanIntel | null;
	aiSynthesis?: string | null;
}

export type DevelopmentRadarKind = 'ulurp' | 'new_building' | 'demolition' | 'conversion' | 'air_rights';

export interface DevelopmentRadarItem {
	id: string;
	kind: DevelopmentRadarKind;
	kindLabel: string;
	date: string;
	title: string;
	subtitle: string;
	bbl: string | null;
	address: string;
	borough: string;
	buildingHref: string | null;
	externalUrl: string | null;
	metricBadge: string | null;
	applicantOrOwner: string | null;
}

export interface DevelopmentRadarResponse {
	generatedAt: string;
	counts: {
		ulurp: number;
		new_building: number;
		demolition: number;
		conversion: number;
		air_rights: number;
	};
	items: DevelopmentRadarItem[];
}

