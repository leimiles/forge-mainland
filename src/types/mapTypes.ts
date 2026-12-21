export type EraId = 'pingwang_dongqian' | 'sanjia_fenjin' | 'zhanguo_qixiong';

export type FactionId =
  | 'qin'
  | 'chu'
  | 'qi'
  | 'zhao'
  | 'wei'
  | 'han'
  | 'yan'
  | 'zhou'
  | 'song'
  | 'lu'
  | 'shu'
  | 'wu'
  | 'yue'
  | 'jin'
  | 'zheng'
  | 'chen'
  | 'wey'
  | 'yiqu'
  | 'beidi'
  | 'donghu'
  | 'dongyi'
  | 'xiongnu'
  | 'baiyue';

export type GeoRegionId =
  | 'guanzhong'
  | 'bashu'
  | 'hanzhong'
  | 'sanjin'
  | 'zhongyuan'
  | 'hebei'
  | 'liaodong'
  | 'qilu'
  | 'jianghan'
  | 'jianghuai'
  | 'jiangnan'
  | 'xiangnan';

export type SettlementTier = 'mega' | 'large' | 'medium' | 'small';

export type ChokepointTier = 'large' | 'medium' | 'small';

export type ChokepointKind = 'mountain_pass' | 'river_ford';

export type RouteType = 'official_road' | 'mountain_trail' | 'river_way';

export type BorderType = 'plain' | 'river' | 'mountain_ridge' | 'coast';

export type ToolMode = 'select' | 'add_settlement' | 'add_chokepoint' | 'connect_route';

export type MapRenderMode = 'political' | 'geo_regions' | 'terrain' | 'cost' | 'province_id';

export type WorkspaceTab = 'map' | 'schema' | 'table' | 'industry';

export interface GeoBounds {
  lonMin: number;
  lonMax: number;
  latMin: number;
  latMax: number;
}

export interface FactionInfo {
  id: FactionId;
  name: string;
  shortName: string;
  color: string;
  strokeColor: string;
  textColor: string;
}

export interface FactionEraProfile {
  ruler: string;
  capital: string;
  geoBase: string;
  status: string;
  summary: string;
  keyEvents: string[];
  sources: string;
}

export interface GeoRegionInfo {
  id: GeoRegionId;
  name: string;
  color: string;
  strokeColor: string;
  textColor: string;
  summary: string;
}

export interface GeoRegionDetail {
  boundaries: string;
  watershed: string;
  keyPasses: string[];
  strategicRole: string;
}

export interface Settlement {
  id: string;
  name: string;
  nameByEra?: Partial<Record<EraId, string>>;
  modernRef: string;
  lon: number;
  lat: number;
  tier: SettlementTier;
  scaleLevel?: 1 | 2;
  voronoiWeight: number;
  factionByEra: Record<EraId, FactionId>;
  provinceRgb: [number, number, number];
  note?: string;
}

export type ChokepointFactionId = FactionId | 'neutral';

export interface Chokepoint {
  id: string;
  name: string;
  modernRef: string;
  kind: ChokepointKind;
  tier: ChokepointTier;
  scaleLevel?: 1 | 2;
  lon: number;
  lat: number;
  factionByEra?: Record<EraId, ChokepointFactionId>;
  controlsRouteId?: string;
  note?: string;
}

export type RouteNameSource = 'historical' | 'geographic';

export type GraphNodeKind = 'settlement' | 'mountain_pass' | 'river_ford';

export interface GraphNodeInfo {
  id: string;
  kind: GraphNodeKind;
  name: string;
  lon: number;
  lat: number;
  settlement?: Settlement;
  chokepoint?: Chokepoint;
}

export interface RouteEdge {
  id: string;
  name?: string;
  nameSource?: RouteNameSource;
  scaleLevel?: 1 | 2;
  /** Unified graph vertex ID: may reference either a Settlement (`city_*`) or a Chokepoint (`pass_*`). */
  from: string;
  /** Unified graph vertex ID: may reference either a Settlement (`city_*`) or a Chokepoint (`pass_*`). */
  to: string;
  routeType: RouteType;
  chokepointIds: string[];
  activeEras?: EraId[];
  note?: string;
}

export type RiverTier = 'major_barrier' | 'regional_trunk' | 'tributary' | 'canal';

export type RiverCrossRule = 'ford_required' | 'fordable';

export type RiverBasinId =
  | 'yellow'
  | 'yangtze'
  | 'huai'
  | 'ji'
  | 'hai_liao'
  | 'zhemin'
  | 'shandong_coastal'
  | 'canal_link';

export type WaterBodyPassability = 'impassable_lake' | 'extreme_marsh';

export type WaterDepthClass = 'deep_lake' | 'shallow_lake' | 'seasonal_marsh';

export type WaterNavigationClass = 'large_vessel' | 'shallow_craft' | 'unnavigable';

export type RiverChannelScale =
  | 'great_river'
  | 'major_river'
  | 'regional_river'
  | 'canal_channel'
  | 'tributary_stream';

export type RiverFlowRegime = 'calm' | 'moderate' | 'rapids';

export type RiverReachScale =
  | 'great_waterway'
  | 'wide_river'
  | 'regional_channel'
  | 'canal_channel'
  | 'narrow_stream';

export type RiverFleetCapacity = 'large_fleet' | 'shallow_craft' | 'unnavigable';

export interface LinearFeature {
  id: string;
  name: string;
  kind: 'river' | 'mountain';
  scaleLevel?: 1 | 2;
  paleoOnly?: boolean;
  modernOnly?: boolean;
  activeEras?: EraId[];
  widthKm: number;
  barrierStrength: number;
  points: [number, number][]; // [lon, lat]
  riverTier?: RiverTier;
  basin?: RiverBasinId;
  defaultCrossRule?: RiverCrossRule;
  channelScale?: RiverChannelScale;
  navigationClass?: WaterNavigationClass;
  navigable?: boolean;
  note?: string;
}

export interface MarshZone {
  id: string;
  name: string;
  kind: 'lake' | 'marsh';
  scaleLevel?: 1 | 2;
  paleoOnly: boolean;
  lon: number;
  lat: number;
  polygon: [number, number][]; // authentic closed-loop shoreline vertices [lon, lat][]
  basin?: RiverBasinId;
  passability?: WaterBodyPassability;
  depthClass?: WaterDepthClass;
  navigationClass?: WaterNavigationClass;
  navigable?: boolean;
  note?: string;
}

export interface HydraulicLandmark {
  id: string;
  name: string;
  shortLabel: string;
  lon: number;
  lat: number;
  builtPeriod: string;
  builder: string;
  activeEras: EraId[];
  note: string;
}

export interface VoronoiConfig {
  mode: 'cost_weighted' | 'euclidean';
  slopeWeight: number;
  mountainPenalty: number;
  riverPenalty: number;
  usePaleoGeography: boolean;
}

export interface LayerVisibility {
  settlements: boolean;
  passes: boolean;
  fords: boolean;
  landRoutes: boolean;
  waterRoutes: boolean;
  rivers: boolean;
  mountains: boolean;
  contours: boolean;
}

export interface TerritoryAdjacency {
  neighborId: string;
  borderLengthPx: number;
  borderType: BorderType;
  passableWithoutChokepoint: boolean;
  linkedRouteId?: string;
  viaChokepointId?: string;
  linkedWaterRouteId?: string;
}

export interface TerritoryDerivedMetrics {
  cavalrySuitability: number; // 0..100 骑兵/车战适宜度
  farmingSuitability: number; // 0..100 农耕适宜度
  defenseRuggedness: number; // 0..100 防御崎岖度 (Riley TRI)
  avgTriM: number; // 平均地形崎岖度 (m, Riley 1999)
  navigableRiverKm: number; // 境内水系里程 (km，严格基于自然底图河网裁剪，独立于人工水路航道)
  riverDensityPer1000Km2: number; // 河网密度 (km / 1000 km²)
  coastlineKm: number; // 有效海岸线里程 (km, Crofton 无偏弧长)
  isCoastal: boolean; // 是否临海
}

export interface TerritoryStats {
  settlementId: string;
  pixelCount: number;
  areaKm2Approx: number; // Effective habitable territory area (km², cosine-latitude geodesic)
  totalVoronoiAreaKm2?: number; // Full raw Voronoi polygon area before alpine-wasteland & admin-reach trimming
  avgElevationM: number;
  maxElevationM: number;
  terrainComposition: {
    plain: number;
    hill: number;
    mountain: number;
    water: number;
  };
  derivedMetrics: TerritoryDerivedMetrics;
  polygonCoords: [number, number][]; // simplified closed ring [lon, lat]
  adjacencies: TerritoryAdjacency[];
}

export interface HDVisualDEM {
  width: number;
  height: number;
  elevation: Float32Array;
  isLand: Uint8Array;
  hillshade: Uint8Array;
  slope: Float32Array;
  isRiver: Uint8Array;
  isMountainBarrier: Uint8Array;
}

/**
 * Precomputed GIS geomorphology & strategic suitability fractions per analysis cell,
 * derived from Hammond/USGS 9km-window local relief (<85m plain, 85-300m hill, >300m mountain),
 * Riley (1999) TRI ruggedness, authentic lake/marsh polygon areas + width-weighted river corridors,
 * Crofton-corrected HD coastline arc length, and alpine wasteland exclusion (>=2800m).
 */
export interface DEMGeomorphology {
  habitableWeight: Float32Array;
  plainFrac: Float32Array;
  hillFrac: Float32Array;
  mountainFrac: Float32Array;
  waterFrac: Float32Array;
  habitableElevAvg: Float32Array;
  habitableElevMax: Float32Array;
  triAvg: Float32Array; // Mean Riley TRI (m) of habitable subpixels
  cavalryAvg: Float32Array; // 0..1 cavalry/chariot suitability
  farmingAvg: Float32Array; // 0..1 arable farming suitability
  coastlineKm: Float32Array; // Crofton-corrected coastline length (km) contained in this cell
}

export interface DEMGrid {
  width: number;
  height: number;
  bounds: GeoBounds;
  elevation: Float32Array; // meters, <0 is ocean
  isLand: Uint8Array; // 1 land, 0 ocean
  isRiver: Uint8Array; // 1 river/marsh
  isMountainBarrier: Uint8Array; // 0-255 mountain barrier intensity
  slope: Float32Array; // normalized slope 0..1
  hillshade: Uint8Array; // 0..255
  isRealSatellite?: boolean;
  sourceLabel?: string;
  hdVisual?: HDVisualDEM;
  geomorphology?: DEMGeomorphology;
}

export interface VoronoiResult {
  width: number;
  height: number;
  ownerIndex: Int16Array; // index into settlements[], -1 for ocean
  costField: Float32Array; // traversal cost per pixel (for cost heatmap)
  distanceCost: Float32Array; // accumulated cost from nearest seed
  borderMask: Uint8Array; // 1 if pixel lies on territory boundary
  statsById: Record<string, TerritoryStats>;
  computeTimeMs: number;
}

export type SelectedEntity =
  | { kind: 'settlement'; id: string }
  | { kind: 'chokepoint'; id: string }
  | { kind: 'route'; id: string }
  | { kind: 'river'; id: string }
  | { kind: 'marsh'; id: string }
  | { kind: 'faction'; id: FactionId }
  | { kind: 'geoRegion'; id: GeoRegionId }
  | null;

export interface RouteProfileProbe {
  targetKind?: 'route' | 'river' | 'waterway';
  routeId: string;
  lon: number;
  lat: number;
  distKm: number;
  elevM: number;
  cost: number;
  level: 'water_smooth' | 'water_moderate' | 'water_hard' | 'smooth' | 'moderate' | 'hard';
  label: string;
  subtitle?: string;
  colorHex?: string;
  spanCoords?: [number, number][];
  spanColors?: string[];
}

