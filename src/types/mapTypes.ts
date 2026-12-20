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

export interface RouteEdge {
  id: string;
  name?: string;
  nameSource?: RouteNameSource;
  scaleLevel?: 1 | 2;
  from: string;
  to: string;
  routeType: RouteType;
  chokepointIds: string[];
  note?: string;
}

export interface LinearFeature {
  id: string;
  name: string;
  kind: 'river' | 'mountain';
  scaleLevel?: 1 | 2;
  paleoOnly?: boolean;
  modernOnly?: boolean;
  widthKm: number;
  barrierStrength: number;
  points: [number, number][]; // [lon, lat]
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
  linkedWaterRouteId?: string;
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
 * Precomputed GIS geomorphology fractions per analysis cell (0..1),
 * derived from Hammond/USGS 9km-window local relief (<85m plain, 85-300m hill, >300m mountain),
 * authentic lake/marsh polygon areas + width-weighted river corridors,
 * and alpine wasteland exclusion (>=2800m).
 */
export interface DEMGeomorphology {
  habitableWeight: Float32Array;
  plainFrac: Float32Array;
  hillFrac: Float32Array;
  mountainFrac: Float32Array;
  waterFrac: Float32Array;
  habitableElevAvg: Float32Array;
  habitableElevMax: Float32Array;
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
  | { kind: 'faction'; id: FactionId }
  | { kind: 'geoRegion'; id: GeoRegionId }
  | null;
