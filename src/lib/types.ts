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
	source: 'DOHMH' | 'DCWP' | 'DINING_OUT' | 'NYS_AG' | 'OCM';
	status: 'active' | 'recent' | 'former';
	lastDate: string | null;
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

export interface ClusterCorridorContext {
	bid?: ClusterBidInfo;
	subway?: ClusterSubwayInfo;
	visionZero?: ClusterVisionZeroInfo;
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

export interface LandlordPortfolioBuilding {
	bbl: string;
	address: string;
	borough: string;
	vacant: number;
	total: number;
	vacantYears: number;
	href: string | null;
	isCurrent: boolean;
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
	totalBuildings: number;
	commercialBuildings: number;
	totalStorefronts: number;
	vacantStorefronts: number;
	buildings: LandlordPortfolioBuilding[];
	otherBuildings?: Array<{
		bbl: string;
		address: string;
		borough: string;
		href: string | null;
		isCurrent: boolean;
	}>;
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
	jobType: string;
	workType: string;
	status: string;
	description: string;
	owner: string;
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
		| 'SLA_ARCHIVE'
		| 'SIDEWALK_CAFE'
		| 'WEB_ARCHIVE';
	status: 'active' | 'recent' | 'former';
	firstDate: string | null;
	lastDate: string | null;
	inspections: number;
}

export interface BuildingListingSignal {
	status: 'for_lease' | 'off_market' | 'unknown';
	askingRent?: string | null;
	broker?: string | null;
	url?: string | null;
}

export interface BuildingStoryBeat {
	year: string;
	headline: string;
	tone?: 'positive' | 'negative' | 'warning' | 'accent' | 'neutral';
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
	acris?: BuildingAcrisItem[];
	lastSale?: { date: string; amount: number } | null;
	latestMortgage?: { date: string; amount: number; label: string } | null;
}

export interface StreetViewAlternate {
	id: string;
	provider: 'google' | 'mapillary';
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
	source: 'DOF_ROLLING' | 'DOF_ANNUAL';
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
	marketValue: number | null;
	taxableValue: number | null;
	estAnnualTax: number | null;
	estMonthlyTax: number | null;
	lastSalePrice: number | null;
	lastSaleDate: string | null;
	lastSalePsf: number | null;
	sales: UnitSaleRecord[];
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
}
