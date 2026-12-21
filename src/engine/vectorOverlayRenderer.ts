import {
  CHINA_BOUNDS,
  FACTIONS,
  getChokepointFaction,
  getRiverHydrology,
  getSettlementDisplayName,
  getSettlementGeoRegionId,
  HISTORICAL_HYDRAULICS,
  MARSH_ZONES,
  MOUNTAIN_RIDGES,
} from '../data/warringStatesData';
import { lonLatToGrid } from './demGenerator';
import { haversineKm } from './voronoiEngine';
import {
  Chokepoint,
  ChokepointKind,
  ChokepointTier,
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  LayerVisibility,
  LinearFeature,
  MapRenderMode,
  RouteEdge,
  RouteProfileProbe,
  SelectedEntity,
  Settlement,
  SettlementTier,
  ToolMode,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

export const WORLD_W = 1000;
export const WORLD_H = 820;
export const DETAIL_LOD_ZOOM = 1.85;
export const MAX_ZOOM = 8.0;

// Continuous 4-tier Settlement Size LOD thresholds (1.0x = LOD0 overview, 8.0x = deep local)
export const LOD_MEDIUM_START = 1.35;
export const LOD_MEDIUM_FULL = 1.95;
export const LOD_SMALL_START = 2.25;
export const LOD_SMALL_FULL = 2.95;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Pure-math continuous LOD opacity for settlement markers (0 = completely culled for zero draw cost).
 * - mega / large: always visible from LOD 0 (100%)
 * - medium: interpolated across 135% -> 195%
 * - small: interpolated across 225% -> 295% (fully expanded local region)
 */
export function getSettlementTierLodAlpha(tier: SettlementTier, zoom: number): number {
  if (tier === 'mega' || tier === 'large') return 1;
  if (tier === 'medium') {
    return clamp01((zoom - LOD_MEDIUM_START) / (LOD_MEDIUM_FULL - LOD_MEDIUM_START));
  }
  return clamp01((zoom - LOD_SMALL_START) / (LOD_SMALL_FULL - LOD_SMALL_START));
}

export function getSettlementLabelLodAlpha(tier: SettlementTier, zoom: number): number {
  if (tier === 'mega' || tier === 'large') return 1;
  if (tier === 'medium') {
    return clamp01((zoom - 1.48) / 0.52);
  }
  return clamp01((zoom - 2.4) / 0.6);
}

export function getTierCameraFocusZoom(tier: SettlementTier): number {
  switch (tier) {
    case 'mega':
      return 1.65;
    case 'large':
      return 1.85;
    case 'medium':
      return 2.25;
    case 'small':
      return 3.2;
  }
}

/**
 * Continuous 3-tier Chokepoint LOD opacity synced with settlement LOD brackets:
 * - large: always visible from LOD 0 (100%+)
 * - medium: interpolated across 135% -> 195%
 * - small: interpolated across 225% -> 295%
 */
export function getChokepointTierLodAlpha(
  tier: ChokepointTier | undefined,
  zoom: number
): number {
  const t: ChokepointTier = tier ?? 'medium';
  if (t === 'large') return 1;
  if (t === 'medium') {
    return clamp01((zoom - LOD_MEDIUM_START) / (LOD_MEDIUM_FULL - LOD_MEDIUM_START));
  }
  return clamp01((zoom - LOD_SMALL_START) / (LOD_SMALL_FULL - LOD_SMALL_START));
}

export function getChokepointLabelLodAlpha(
  tier: ChokepointTier | undefined,
  zoom: number
): number {
  const t: ChokepointTier = tier ?? 'medium';
  if (t === 'large') return 1;
  if (t === 'medium') {
    return clamp01((zoom - 1.48) / 0.52);
  }
  return clamp01((zoom - 2.4) / 0.6);
}

export function getChokepointCameraFocusZoom(tier: ChokepointTier | undefined): number {
  switch (tier ?? 'medium') {
    case 'large':
      return 1.85;
    case 'medium':
      return 2.25;
    case 'small':
      return 3.2;
  }
}

export function lonLatToWorld(lon: number, lat: number): [number, number] {
  const x = ((lon - CHINA_BOUNDS.lonMin) / (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin)) * WORLD_W;
  const y = ((CHINA_BOUNDS.latMax - lat) / (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin)) * WORLD_H;
  return [x, y];
}

export function worldToLonLat(x: number, y: number): [number, number] {
  const lon = CHINA_BOUNDS.lonMin + (x / WORLD_W) * (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin);
  const lat = CHINA_BOUNDS.latMax - (y / WORLD_H) * (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin);
  return [lon, lat];
}

export interface VectorRouteRenderItem {
  id: string;
  route: RouteEdge;
  worldPts: [number, number][];
  segments: { pts: [number, number][]; color: string }[];
  labelX: number;
  labelY: number;
  labelAngleRad: number;
  worldLen: number;
  displayName: string;
  minWx: number;
  maxWx: number;
  minWy: number;
  maxWy: number;
}

export interface ClippedRiverRenderItem {
  river: LinearFeature;
  worldRuns: [number, number][][];
  anchors: { wx: number; wy: number; angleRad: number }[];
  shortLabel: string;
  isTrunk: boolean;
  isSecondary: boolean;
}

export interface FactionLabelItem {
  factionId: FactionId;
  name: string;
  x: number;
  y: number;
  fontSize: number;
  color: string;
}

export interface GeoRegionLabelItem {
  regionId: GeoRegionId;
  name: string;
  x: number;
  y: number;
  fontSize: number;
  color: string;
}

export interface RiverBatch {
  path: Path2D;
  stroke: string;
  alpha: number;
  baseWidth: number;
  scaleLevel: 1 | 2;
}

export interface RouteColorBatch {
  color: string;
  path: Path2D;
  baseWidth: number;
  dashed: boolean;
}

export interface BatchedVectorPaths {
  coastPath: Path2D | null;
  mountainPathL1: Path2D | null;
  mountainPathL2: Path2D | null;
  riverBatches: RiverBatch[];
  // Routes pre-batched into separate Land & Water Path2D groups for independent toggling (<0.4ms/frame!)
  landCasingL1: Path2D;
  landCasingL2: Path2D;
  waterCasingL1: Path2D;
  waterCasingL2: Path2D;
  landBatchesL1: RouteColorBatch[];
  landBatchesL2: RouteColorBatch[];
  waterBatchesL1: RouteColorBatch[];
  waterBatchesL2: RouteColorBatch[];
  // Per-route Path2D for the 1..5 selected/hovered/incident routes drawn on top
  perRouteFull: Map<string, Path2D>;
  perRouteSegments: Map<string, { color: string; path: Path2D }[]>;
  // Per-river Path2D + native style for instant hover/selection highlight
  perRiverPath: Map<string, { path: Path2D; stroke: string; baseWidth: number }>;
}

export interface VectorSceneState {
  viewportW: number;
  viewportH: number;
  dpr: number;
  panX: number;
  panY: number;
  scale: number;
  zoom: number;
  dem: DEMGrid;
  voronoi: VoronoiResult;
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  routeItems: VectorRouteRenderItem[];
  clippedRivers: ClippedRiverRenderItem[];
  batchedPaths: BatchedVectorPaths;
  factionLabels: FactionLabelItem[];
  geoRegionLabels: GeoRegionLabelItem[];
  era: EraId;
  config: VoronoiConfig;
  layers: LayerVisibility;
  renderMode: MapRenderMode;
  toolMode: ToolMode;
  selected: SelectedEntity;
  connectStartId: string | null;
  hoveredRouteId: string | null;
  hoveredWaterFeature?: { kind: 'river' | 'marsh'; id: string } | null;
  placementPreview?: {
    wx: number;
    wy: number;
    kind: ChokepointKind;
    blockedReason?: string;
    widthM?: number;
    riverName?: string;
    isOptionalFord?: boolean;
  } | null;
  fordHighlightRuns?: {
    suitable: [number, number][][];
    optional: [number, number][][];
    unsuitable: [number, number][][];
  } | null;
  routeProfileProbe?: RouteProfileProbe | null;
  showProfile: boolean;
  profileLat: number;
}

export type VectorHitResult =
  | { kind: 'settlement'; id: string }
  | { kind: 'chokepoint'; id: string }
  | { kind: 'route'; id: string }
  | { kind: 'river'; id: string }
  | { kind: 'marsh'; id: string }
  | null;

const SANS_STACK =
  '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif';
const MONO_STACK = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

function appendPolylineToPath(path: Path2D, pts: [number, number][]) {
  if (pts.length < 2) return;
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    path.lineTo(pts[i][0], pts[i][1]);
  }
}

interface CachedMarshShape {
  path: Path2D;
  worldPts: [number, number][];
  minWx: number;
  maxWx: number;
  minWy: number;
  maxWy: number;
}

const marshShapeCache = new Map<string, CachedMarshShape>();

function getMarshWorldShape(id: string, polygon: [number, number][]): CachedMarshShape {
  const cached = marshShapeCache.get(id);
  if (cached) return cached;

  const wPts = polygon.map(([lon, lat]) => lonLatToWorld(lon, lat));
  let minWx = Infinity;
  let maxWx = -Infinity;
  let minWy = Infinity;
  let maxWy = -Infinity;
  for (const [wx, wy] of wPts) {
    if (wx < minWx) minWx = wx;
    if (wx > maxWx) maxWx = wx;
    if (wy < minWy) minWy = wy;
    if (wy > maxWy) maxWy = wy;
  }

  const path = new Path2D();
  const n = wPts.length;
  if (n >= 3) {
    // Smooth closed organic shoreline via midpoint quadratic spline
    const startX = (wPts[n - 1][0] + wPts[0][0]) * 0.5;
    const startY = (wPts[n - 1][1] + wPts[0][1]) * 0.5;
    path.moveTo(startX, startY);
    for (let i = 0; i < n; i++) {
      const curr = wPts[i];
      const next = wPts[(i + 1) % n];
      const midX = (curr[0] + next[0]) * 0.5;
      const midY = (curr[1] + next[1]) * 0.5;
      path.quadraticCurveTo(curr[0], curr[1], midX, midY);
    }
    path.closePath();
  }

  const entry: CachedMarshShape = { path, worldPts: wPts, minWx, maxWx, minWy, maxWy };
  marshShapeCache.set(id, entry);
  return entry;
}

function pointInWorldPolygon(wx: number, wy: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > wy !== yj > wy && wx < ((xj - xi) * (wy - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Pre-builds world-space Path2D batches ONCE whenever routes/rivers/coastline change.
 * Rendering ALL 96 multi-colored routes + 43 rivers takes ~18 GPU-backed Path2D strokes (<0.4ms/frame)!
 */
export function buildBatchedVectorPaths(
  routeItems: VectorRouteRenderItem[],
  clippedRivers: ClippedRiverRenderItem[],
  coastWorldPts: [number, number][]
): BatchedVectorPaths {
  let coastPath: Path2D | null = null;
  if (coastWorldPts.length >= 2) {
    coastPath = new Path2D();
    appendPolylineToPath(coastPath, coastWorldPts);
  }

  let mountainPathL1: Path2D | null = null;
  let mountainPathL2: Path2D | null = null;
  for (const ridge of MOUNTAIN_RIDGES) {
    if (ridge.points.length < 2) continue;
    const wPts = ridge.points.map(([lon, lat]) => lonLatToWorld(lon, lat));
    if ((ridge.scaleLevel ?? 1) === 2) {
      if (!mountainPathL2) mountainPathL2 = new Path2D();
      appendPolylineToPath(mountainPathL2, wPts);
    } else {
      if (!mountainPathL1) mountainPathL1 = new Path2D();
      appendPolylineToPath(mountainPathL1, wPts);
    }
  }

  // Batch rivers by (scaleLevel, hydrology tier / barrier status) + build per-river paths for highlight
  const riverMap = new Map<string, RiverBatch>();
  const perRiverPath = new Map<string, { path: Path2D; stroke: string; baseWidth: number }>();
  for (const item of clippedRivers) {
    const lvl: 1 | 2 = (item.river.scaleLevel ?? 1) === 2 ? 2 : 1;
    const hydro = getRiverHydrology(item.river);
    const isBarrier = hydro.crossRule === 'ford_required' || hydro.riverTier === 'major_barrier';
    const stroke = isBarrier
      ? item.river.paleoOnly
        ? '#58B8EB'
        : '#46A4DA'
      : hydro.riverTier === 'canal'
        ? '#4AC0DF'
        : hydro.riverTier === 'regional_trunk'
          ? '#3F92C2'
          : '#367CA6';
    const alpha = isBarrier
      ? 0.92
      : hydro.riverTier === 'canal'
        ? 0.74
        : hydro.riverTier === 'regional_trunk'
          ? 0.7
          : 0.54;
    const baseWidth = item.isTrunk
      ? 2.55
      : isBarrier
        ? 2.05
        : hydro.riverTier === 'regional_trunk'
          ? 1.45
          : hydro.riverTier === 'canal'
            ? 1.3
            : 0.95;
    const key = `${lvl}|${stroke}|${baseWidth}|${alpha}`;
    let batch = riverMap.get(key);
    if (!batch) {
      batch = { path: new Path2D(), stroke, alpha, baseWidth, scaleLevel: lvl };
      riverMap.set(key, batch);
    }
    const singlePath = new Path2D();
    for (const run of item.worldRuns) {
      appendPolylineToPath(batch.path, run);
      appendPolylineToPath(singlePath, run);
    }
    perRiverPath.set(item.river.id, { path: singlePath, stroke, baseWidth });
  }

  const landCasingL1 = new Path2D();
  const landCasingL2 = new Path2D();
  const waterCasingL1 = new Path2D();
  const waterCasingL2 = new Path2D();
  const landBatchMapL1 = new Map<string, RouteColorBatch>();
  const landBatchMapL2 = new Map<string, RouteColorBatch>();
  const waterBatchMapL1 = new Map<string, RouteColorBatch>();
  const waterBatchMapL2 = new Map<string, RouteColorBatch>();
  const perRouteFull = new Map<string, Path2D>();
  const perRouteSegments = new Map<string, { color: string; path: Path2D }[]>();

  // Ensure waterways are batched before land roads for clean overdraw order
  const sorted = [...routeItems].sort((a, b) => {
    const ar = a.route.routeType === 'river_way' ? 0 : 1;
    const br = b.route.routeType === 'river_way' ? 0 : 1;
    return ar - br;
  });

  for (const item of sorted) {
    const isL2 = (item.route.scaleLevel ?? 1) === 2;
    const isWater = item.route.routeType === 'river_way';
    const fullP = new Path2D();
    appendPolylineToPath(fullP, item.worldPts);
    perRouteFull.set(item.id, fullP);

    if (isWater) {
      appendPolylineToPath(isL2 ? waterCasingL2 : waterCasingL1, item.worldPts);
    } else {
      appendPolylineToPath(isL2 ? landCasingL2 : landCasingL1, item.worldPts);
    }

    const dashed = item.route.routeType === 'mountain_trail';
    const baseWidth = isWater ? 2.15 : dashed ? 1.7 : 2.1;
    const targetMap = isWater
      ? isL2
        ? waterBatchMapL2
        : waterBatchMapL1
      : isL2
        ? landBatchMapL2
        : landBatchMapL1;

    const perSegs: { color: string; path: Path2D }[] = [];
    for (const seg of item.segments) {
      const sp = new Path2D();
      appendPolylineToPath(sp, seg.pts);
      perSegs.push({ color: seg.color, path: sp });

      const key = `${dashed ? 'd' : 's'}|${seg.color}`;
      let batch = targetMap.get(key);
      if (!batch) {
        batch = { color: seg.color, path: new Path2D(), baseWidth, dashed };
        targetMap.set(key, batch);
      }
      appendPolylineToPath(batch.path, seg.pts);
    }
    perRouteSegments.set(item.id, perSegs);
  }

  return {
    coastPath,
    mountainPathL1,
    mountainPathL2,
    riverBatches: Array.from(riverMap.values()),
    landCasingL1,
    landCasingL2,
    waterCasingL1,
    waterCasingL2,
    landBatchesL1: Array.from(landBatchMapL1.values()),
    landBatchesL2: Array.from(landBatchMapL2.values()),
    waterBatchesL1: Array.from(waterBatchMapL1.values()),
    waterBatchesL2: Array.from(waterBatchMapL2.values()),
    perRouteFull,
    perRouteSegments,
    perRiverPath,
  };
}

// ============================================================================
// High-DPI Canonical Label Sprite Atlas Cache
// Eliminates 100% of per-frame CPU CJK ctx.strokeText() overhead during zoom/pan/resize!
// Each label is rasterized ONCE at 2x Retina canonical size, then blitted via drawImage (<0.003ms/label).
// ============================================================================
interface CachedLabelSprite {
  canvas: HTMLCanvasElement;
  baseFontSize: number;
  logicalW: number;
  logicalH: number;
}

const labelSpriteCache = new Map<string, CachedLabelSprite>();
const MAX_LABEL_SPRITES = 260;

function releaseSpriteCanvas(sprite: CachedLabelSprite) {
  sprite.canvas.width = 0;
  sprite.canvas.height = 0;
}

export function clearLabelSpriteCache() {
  for (const sprite of labelSpriteCache.values()) {
    releaseSpriteCanvas(sprite);
  }
  labelSpriteCache.clear();
}

function getOrCreateLabelSprite(
  text: string,
  fill: string,
  stroke: string,
  strokeRatio: number,
  weight: number,
  italic: boolean,
  mono: boolean,
  letterSpacingRatio: number,
  largeTier: boolean
): CachedLabelSprite {
  const key = `${text}|${fill}|${stroke}|${strokeRatio.toFixed(2)}|${weight}|${italic ? 1 : 0}|${mono ? 1 : 0}|${letterSpacingRatio.toFixed(2)}|${largeTier ? 1 : 0}`;
  const existing = labelSpriteCache.get(key);
  if (existing) {
    // Refresh LRU recency so active viewport labels stay hot
    labelSpriteCache.delete(key);
    labelSpriteCache.set(key, existing);
    return existing;
  }

  while (labelSpriteCache.size >= MAX_LABEL_SPRITES) {
    const firstKey = labelSpriteCache.keys().next().value;
    if (firstKey === undefined) break;
    const evicted = labelSpriteCache.get(firstKey);
    if (evicted) releaseSpriteCanvas(evicted);
    labelSpriteCache.delete(firstKey);
  }

  // Canonical high-res raster size (always >= target Retina pixel size -> razor-sharp at 70%..800% zoom!)
  const baseFontSize = largeTier ? 34 : 20;
  const rasterScale = (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) > 1.25 ? 2 : 1.5;
  const font = `${italic ? 'italic ' : ''}${weight} ${baseFontSize}px ${mono ? MONO_STACK : SANS_STACK}`;
  const strokeWidth = baseFontSize * strokeRatio;
  const letterSpacing = baseFontSize * letterSpacingRatio;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = font;

  const chars = letterSpacing > 0.4 ? Array.from(text) : null;
  let textW = 0;
  let charWidths: number[] = [];
  if (chars && chars.length > 1) {
    charWidths = chars.map((ch) => ctx.measureText(ch).width);
    textW = charWidths.reduce((a, b) => a + b, 0) + letterSpacing * (chars.length - 1);
  } else {
    textW = ctx.measureText(text).width;
  }

  const padX = Math.ceil(strokeWidth + 6);
  const padY = Math.ceil(strokeWidth + 5);
  const logicalW = Math.max(4, Math.ceil(textW + padX * 2));
  const logicalH = Math.max(4, Math.ceil(baseFontSize * 1.35 + padY * 2));

  canvas.width = logicalW * rasterScale;
  canvas.height = logicalH * rasterScale;

  ctx.setTransform(rasterScale, 0, 0, rasterScale, 0, 0);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const cy = logicalH * 0.5;
  if (chars && chars.length > 1) {
    let cursor = (logicalW - textW) * 0.5;
    for (let i = 0; i < chars.length; i++) {
      const cx = cursor + charWidths[i] * 0.5;
      if (strokeWidth > 0) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = strokeWidth;
        ctx.strokeText(chars[i], cx, cy);
      }
      ctx.fillStyle = fill;
      ctx.fillText(chars[i], cx, cy);
      cursor += charWidths[i] + letterSpacing;
    }
  } else {
    const cx = logicalW * 0.5;
    if (strokeWidth > 0) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = strokeWidth;
      ctx.strokeText(text, cx, cy);
    }
    ctx.fillStyle = fill;
    ctx.fillText(text, cx, cy);
  }

  const sprite: CachedLabelSprite = { canvas, baseFontSize, logicalW, logicalH };
  labelSpriteCache.set(key, sprite);
  return sprite;
}

function drawCachedLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fontSize: number,
  fill: string,
  stroke: string,
  strokeRatio: number,
  weight = 500,
  alpha = 1,
  angleRad = 0,
  italic = false,
  mono = false,
  letterSpacingRatio = 0,
  align: 'center' | 'left' = 'center'
) {
  const sprite = getOrCreateLabelSprite(
    text,
    fill,
    stroke,
    strokeRatio,
    weight,
    italic,
    mono,
    letterSpacingRatio,
    fontSize > 16
  );
  const ratio = fontSize / sprite.baseFontSize;
  const drawW = sprite.logicalW * ratio;
  const drawH = sprite.logicalH * ratio;

  if (angleRad === 0) {
    const prevAlpha = ctx.globalAlpha;
    if (alpha !== prevAlpha) ctx.globalAlpha = alpha;
    const dx = align === 'left' ? x : x - drawW * 0.5;
    ctx.drawImage(sprite.canvas, dx, y - drawH * 0.5, drawW, drawH);
    if (alpha !== prevAlpha) ctx.globalAlpha = prevAlpha;
  } else {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(angleRad);
    ctx.drawImage(sprite.canvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
    ctx.restore();
  }
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const ox = px - ax;
    const oy = py - ay;
    return ox * ox + oy * oy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Ultra-fast Retina viewport-space 2D vector & typography overlay renderer (<1.0ms/frame!).
 * Uses pre-built world-space Path2D batches + 2x Retina cached label sprites.
 */
export function drawVectorOverlay(canvas: HTMLCanvasElement, state: VectorSceneState) {
  const {
    viewportW,
    viewportH,
    dpr,
    panX,
    panY,
    scale,
    zoom,
    dem,
    voronoi,
    settlements,
    chokepoints,
    routes,
    routeItems,
    clippedRivers,
    batchedPaths,
    factionLabels,
    geoRegionLabels,
    era,
    config,
    layers,
    renderMode,
    toolMode,
    selected,
    connectStartId,
    hoveredRouteId,
    showProfile,
    profileLat,
  } = state;

  if (viewportW <= 0 || viewportH <= 0) return;

  const pw = Math.max(1, Math.round(viewportW * dpr));
  const ph = Math.max(1, Math.round(viewportH * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewportW, viewportH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const isDetailLod = zoom >= DETAIL_LOD_ZOOM;
  const detailFade = clamp01((zoom - LOD_MEDIUM_START) / (LOD_MEDIUM_FULL - LOD_MEDIUM_START));
  const k = Math.max(0.82, Math.min(1.36, scale / Math.sqrt(zoom)));
  const invScale = 1 / scale;

  const mapLeft = panX;
  const mapTop = panY;
  const mapRight = panX + WORLD_W * scale;
  const mapBottom = panY + WORLD_H * scale;

  // Clip all map vector elements to the map boundary rectangle
  ctx.save();
  ctx.beginPath();
  ctx.rect(mapLeft, mapTop, WORLD_W * scale, WORLD_H * scale);
  ctx.clip();

  // 1. Lat / Lon Graticule Lines (screen-space, 8 strokes total)
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  const lonCoords: [number, number][] = [];
  for (const lon of [105, 110, 115, 120]) {
    const [wx] = lonLatToWorld(lon, 34);
    const sx = panX + wx * scale;
    if (sx < -20 || sx > viewportW + 20) continue;
    ctx.moveTo(sx, Math.max(0, mapTop));
    ctx.lineTo(sx, Math.min(viewportH, mapBottom));
    lonCoords.push([lon, sx]);
  }
  const latCoords: [number, number][] = [];
  for (const lat of [28, 32, 36, 40]) {
    const [, wy] = lonLatToWorld(105, lat);
    const sy = panY + wy * scale;
    if (sy < -20 || sy > viewportH + 20) continue;
    ctx.moveTo(Math.max(0, mapLeft), sy);
    ctx.lineTo(Math.min(viewportW, mapRight), sy);
    latCoords.push([lat, sy]);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#64748B';
  ctx.font = `500 ${Math.round(9.5 * k)}px ${MONO_STACK}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const labelY = Math.max(8, mapTop + 6);
  if (labelY < viewportH - 16) {
    for (const [lon, sx] of lonCoords) {
      ctx.fillText(`${lon}°E`, sx + 4, labelY);
    }
  }
  ctx.textBaseline = 'bottom';
  const labelX = Math.max(8, mapLeft + 6);
  if (labelX < viewportW - 40) {
    for (const [lat, sy] of latCoords) {
      ctx.fillText(`${lat}°N`, labelX, sy - 3);
    }
  }
  ctx.restore();

  // ============================================================================
  // WORLD-SPACE BATCHED PATH2D PASS (~16 GPU-backed draw calls total, ZERO vertex loops!)
  // ============================================================================
  ctx.save();
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * panX, dpr * panY);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 2. Synthetic coastline (only if real satellite DEM not loaded)
  if (!dem.isRealSatellite && batchedPaths.coastPath) {
    ctx.strokeStyle = 'rgba(92, 124, 153, 0.55)';
    ctx.lineWidth = (1.15 * k) * invScale;
    ctx.stroke(batchedPaths.coastPath);
  }

  // 3. Rivers & Ancient Lakes / Marshes (world-space Path2D pass, drawn cleanly below strategic routes)
  if (layers.rivers) {
    // 3a. Authentic irregular lake & marsh shoreline polygons
    for (const m of MARSH_ZONES) {
      if (m.paleoOnly && !config.usePaleoGeography) continue;
      const isSelectedMarsh = selected?.kind === 'marsh' && selected.id === m.id;
      const isHoveredMarsh =
        state.hoveredWaterFeature?.kind === 'marsh' && state.hoveredWaterFeature.id === m.id;
      if ((m.scaleLevel ?? 1) === 2 && detailFade <= 0.01 && !isSelectedMarsh && !isHoveredMarsh) {
        continue;
      }
      const mAlpha =
        isSelectedMarsh || isHoveredMarsh ? 1 : (m.scaleLevel ?? 1) === 2 ? detailFade : 1;
      const shape = getMarshWorldShape(m.id, m.polygon);
      const sx0 = panX + shape.minWx * scale;
      const sx1 = panX + shape.maxWx * scale;
      const sy0 = panY + shape.minWy * scale;
      const sy1 = panY + shape.maxWy * scale;
      if (sx1 < -30 || sx0 > viewportW + 30 || sy1 < -30 || sy0 > viewportH + 30) {
        continue;
      }

      const isLake = m.kind === 'lake';
      ctx.globalAlpha = mAlpha;
      ctx.fillStyle = isLake
        ? isSelectedMarsh || isHoveredMarsh
          ? 'rgba(24, 96, 134, 0.64)'
          : 'rgba(20, 82, 114, 0.54)'
        : isSelectedMarsh || isHoveredMarsh
          ? 'rgba(32, 108, 136, 0.50)'
          : 'rgba(27, 94, 118, 0.38)';
      ctx.fill(shape.path);

      ctx.strokeStyle = isLake
        ? 'rgba(92, 182, 222, 0.72)'
        : 'rgba(84, 168, 202, 0.58)';
      ctx.lineWidth = (isLake ? 0.95 : 0.85) * k * invScale;
      if (isLake || isSelectedMarsh || isHoveredMarsh) {
        ctx.setLineDash([]);
      } else {
        ctx.setLineDash([3.0 * k * invScale, 2.5 * k * invScale]);
      }
      ctx.stroke(shape.path);
    }
    ctx.setLineDash([]);

    // 3b. Rivers (batched into Path2D strokes by hydrology tier)
    for (const rb of batchedPaths.riverBatches) {
      if (rb.scaleLevel === 2 && detailFade <= 0.01) continue;
      ctx.globalAlpha = rb.scaleLevel === 2 ? rb.alpha * detailFade : rb.alpha;
      ctx.strokeStyle = rb.stroke;
      ctx.lineWidth = rb.baseWidth * k * invScale;
      ctx.stroke(rb.path);
    }
    ctx.globalAlpha = 1;
  }

  // 4. Synthetic mountain ridge strokes (only if real DEM not loaded)
  if (layers.mountains && !dem.isRealSatellite) {
    ctx.strokeStyle = 'rgba(199, 169, 126, 0.48)';
    ctx.lineWidth = (2.0 * k) * invScale;
    ctx.setLineDash([5 * k * invScale, 4 * k * invScale]);
    if (batchedPaths.mountainPathL1) ctx.stroke(batchedPaths.mountainPathL1);
    if (detailFade > 0.01 && batchedPaths.mountainPathL2) {
      ctx.globalAlpha = detailFade;
      ctx.stroke(batchedPaths.mountainPathL2);
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([]);
  }

  // 5. Strategic Routes (Independent Water & Land Path2D batches, waterways drawn below land roads)
  const hasSettlementSelected = selected?.kind === 'settlement';
  const showAnyRoutes = layers.landRoutes || layers.waterRoutes;
  if (showAnyRoutes) {
    const baseOpacity = hasSettlementSelected ? 0.52 : renderMode === 'cost' ? 0.95 : 0.88;

    const drawRouteBatches = (batches: RouteColorBatch[], alphaMult: number) => {
      ctx.globalAlpha = baseOpacity * alphaMult;
      for (const b of batches) {
        ctx.strokeStyle = b.color;
        ctx.lineWidth = (b.baseWidth * k) * invScale;
        if (b.dashed) {
          ctx.setLineDash([4.8 * k * invScale, 3.4 * k * invScale]);
        } else {
          ctx.setLineDash([]);
        }
        ctx.stroke(b.path);
      }
      ctx.setLineDash([]);
    };

    // 5a. Waterways (casing + blue航道)
    if (layers.waterRoutes) {
      ctx.strokeStyle = '#070C12';
      ctx.globalAlpha = baseOpacity * 0.86;
      ctx.lineWidth = (3.75 * k) * invScale;
      ctx.stroke(batchedPaths.waterCasingL1);
      if (detailFade > 0.01) {
        ctx.globalAlpha = baseOpacity * 0.86 * detailFade;
        ctx.stroke(batchedPaths.waterCasingL2);
      }
      drawRouteBatches(batchedPaths.waterBatchesL1, 1);
      if (detailFade > 0.01) {
        drawRouteBatches(batchedPaths.waterBatchesL2, detailFade);
      }
    }

    // 5b. Land Roads & Mountain Trails (casing + heat-colored segments)
    if (layers.landRoutes) {
      ctx.strokeStyle = '#070C12';
      ctx.globalAlpha = baseOpacity * 0.86;
      ctx.lineWidth = (3.75 * k) * invScale;
      ctx.stroke(batchedPaths.landCasingL1);
      if (detailFade > 0.01) {
        ctx.globalAlpha = baseOpacity * 0.86 * detailFade;
        ctx.stroke(batchedPaths.landCasingL2);
      }
      drawRouteBatches(batchedPaths.landBatchesL1, 1);
      if (detailFade > 0.01) {
        drawRouteBatches(batchedPaths.landBatchesL2, detailFade);
      }
    }

    // 5c. Selected / Hovered / Incident highlight routes drawn crisp on top (at most 1-6 routes)
    for (const item of routeItems) {
      const route = item.route;
      const isWater = route.routeType === 'river_way';
      if (isWater ? !layers.waterRoutes : !layers.landRoutes) continue;
      const isSelectedRoute = selected?.kind === 'route' && selected.id === route.id;
      const isHovered = hoveredRouteId === route.id;
      const isConnected =
        (selected?.kind === 'settlement' || selected?.kind === 'chokepoint') &&
        (route.from === selected.id || route.to === selected.id);
      if (!isSelectedRoute && !isHovered && !isConnected) continue;

      const fullP = batchedPaths.perRouteFull.get(item.id);
      const segs = batchedPaths.perRouteSegments.get(item.id);
      if (!fullP || !segs) continue;

      const dashed = route.routeType === 'mountain_trail';
      const baseW = route.routeType === 'river_way' ? 2.15 : dashed ? 1.7 : 2.1;
      const coreW = (isSelectedRoute ? baseW + 1.2 : isConnected ? baseW + 0.55 : baseW) * k;
      const casingW = coreW + 1.65 * k;

      if (isSelectedRoute || isHovered) {
        ctx.globalAlpha = isSelectedRoute ? 0.8 : 0.48;
        ctx.strokeStyle = isSelectedRoute ? '#FEF08A' : '#E2E8F0';
        ctx.lineWidth = (casingW + (isSelectedRoute ? 2.8 : 2.0) * k) * invScale;
        ctx.setLineDash([]);
        ctx.stroke(fullP);
      }

      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = '#070C12';
      ctx.lineWidth = casingW * invScale;
      ctx.setLineDash([]);
      ctx.stroke(fullP);

      ctx.globalAlpha = 1;
      ctx.lineWidth = coreW * invScale;
      if (dashed) ctx.setLineDash([4.8 * k * invScale, 3.4 * k * invScale]);
      for (const s of segs) {
        ctx.strokeStyle = s.color;
        ctx.stroke(s.path);
      }
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }

  // 5d. Hovered / Selected Natural Rivers & Lakes/Marshes Highlight
  // Uses the exact same visual grammar as routes: yellow (#FEF08A) / pale (#E2E8F0) outer glow
  // + dark casing (#070C12) + preserved native water-blue core!
  if (layers.rivers) {
    const hoveredRiverId =
      state.hoveredWaterFeature?.kind === 'river' ? state.hoveredWaterFeature.id : null;
    const selectedRiverId = selected?.kind === 'river' ? selected.id : null;

    const drawHighlightedRiver = (riverId: string, isSel: boolean) => {
      const rv = batchedPaths.perRiverPath.get(riverId);
      if (!rv) return;
      const baseW = Math.max(1.75, rv.baseWidth);
      const coreW = (isSel ? baseW + 0.95 : baseW + 0.35) * k;
      const casingW = coreW + 1.65 * k;

      ctx.setLineDash([]);
      // 1. Outer selection / hover outline (identical to routes)
      ctx.globalAlpha = isSel ? 0.8 : 0.48;
      ctx.strokeStyle = isSel ? '#FEF08A' : '#E2E8F0';
      ctx.lineWidth = (casingW + (isSel ? 2.8 : 2.0) * k) * invScale;
      ctx.stroke(rv.path);

      // 2. Dark separator casing (identical to routes)
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = '#070C12';
      ctx.lineWidth = casingW * invScale;
      ctx.stroke(rv.path);

      // 3. Original river blue core preserved
      ctx.globalAlpha = 1;
      ctx.strokeStyle = rv.stroke;
      ctx.lineWidth = coreW * invScale;
      ctx.stroke(rv.path);
    };

    if (hoveredRiverId && hoveredRiverId !== selectedRiverId) {
      drawHighlightedRiver(hoveredRiverId, false);
    }
    if (selectedRiverId) {
      drawHighlightedRiver(selectedRiverId, true);
    }

    // Crisp outer-glow shoreline highlight for hovered / selected lake or marsh (water fill stays blue)
    const hoveredMarshId =
      state.hoveredWaterFeature?.kind === 'marsh' ? state.hoveredWaterFeature.id : null;
    const selectedMarshId = selected?.kind === 'marsh' ? selected.id : null;
    if (hoveredMarshId || selectedMarshId) {
      for (const m of MARSH_ZONES) {
        if (m.paleoOnly && !config.usePaleoGeography) continue;
        const isSel = selectedMarshId === m.id;
        const isHov = hoveredMarshId === m.id && !isSel;
        if (!isSel && !isHov) continue;
        const shape = getMarshWorldShape(m.id, m.polygon);
        const coreW = (isSel ? 1.55 : 1.25) * k;
        const casingW = coreW + 1.45 * k;
        ctx.setLineDash([]);

        ctx.globalAlpha = isSel ? 0.8 : 0.48;
        ctx.strokeStyle = isSel ? '#FEF08A' : '#E2E8F0';
        ctx.lineWidth = (casingW + (isSel ? 2.6 : 1.8) * k) * invScale;
        ctx.stroke(shape.path);

        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = '#070C12';
        ctx.lineWidth = casingW * invScale;
        ctx.stroke(shape.path);

        ctx.globalAlpha = 1;
        ctx.strokeStyle = m.kind === 'lake' ? '#5CB6DE' : '#54A8CA';
        ctx.lineWidth = coreW * invScale;
        ctx.stroke(shape.path);
      }
    }
    ctx.globalAlpha = 1;
  }

  ctx.restore(); // Back to crisp CSS-pixel DPR transform!

  // ============================================================================
  // SCREEN-SPACE MARKERS & CACHED RETINA SPRITE LABELS (<0.5ms total!)
  // ============================================================================

  // 6. Ancient Marshes & Lakes Labels (cached Retina sprites; shoreline polygons drawn in world-space pass 3a)
  if (layers.rivers) {
    const hoveredWater = state.hoveredWaterFeature;
    for (const m of MARSH_ZONES) {
      if (m.paleoOnly && !config.usePaleoGeography) continue;
      const isSelectedMarsh = selected?.kind === 'marsh' && selected.id === m.id;
      const isHoveredMarsh = hoveredWater?.kind === 'marsh' && hoveredWater.id === m.id;
      if ((m.scaleLevel ?? 1) === 2 && detailFade <= 0.01 && !isSelectedMarsh && !isHoveredMarsh) {
        continue;
      }
      const mAlpha =
        isSelectedMarsh || isHoveredMarsh ? 1 : (m.scaleLevel ?? 1) === 2 ? detailFade : 1;
      const [wx, wy] = lonLatToWorld(m.lon, m.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      if (sx < -60 || sx > viewportW + 60 || sy < -40 || sy > viewportH + 40) {
        continue;
      }

      const labelSize = (isSelectedMarsh ? 10.8 : isHoveredMarsh ? 10.2 : 9.4) * k;
      const labelColor = isSelectedMarsh
        ? '#FEF08A'
        : isHoveredMarsh
          ? '#E0F2FE'
          : m.kind === 'lake'
            ? '#BAE6FD'
            : '#93C5FD';
      const labelWeight = isSelectedMarsh ? 700 : isHoveredMarsh ? 600 : 500;
      const labelAlpha = isSelectedMarsh || isHoveredMarsh ? 1 : 0.86 * mAlpha;
      drawCachedLabel(ctx, m.name, sx, sy + 2, labelSize, labelColor, '#090F16', 0.26, labelWeight, labelAlpha);
    }

    // River labels (cached sprites)
    for (const item of clippedRivers) {
      const isSelectedRiver = selected?.kind === 'river' && selected.id === item.river.id;
      const isHoveredRiver = hoveredWater?.kind === 'river' && hoveredWater.id === item.river.id;
      if ((item.river.scaleLevel ?? 1) === 2 && detailFade <= 0.01 && !isSelectedRiver && !isHoveredRiver) {
        continue;
      }
      const rAlpha =
        isSelectedRiver || isHoveredRiver ? 1 : (item.river.scaleLevel ?? 1) === 2 ? detailFade : 1;
      const baseFontSize = item.isTrunk ? 9.8 : item.isSecondary ? 8.5 : 7.8;
      const fontSize = (isSelectedRiver ? Math.max(10.6, baseFontSize + 1.2) : isHoveredRiver ? Math.max(10.0, baseFontSize + 0.8) : baseFontSize) * k;
      const fill = isSelectedRiver
        ? '#FEF08A'
        : isHoveredRiver
          ? '#E0F2FE'
          : item.isTrunk
            ? '#93D5FA'
            : '#7DC4EC';
      const weight = isSelectedRiver ? 700 : isHoveredRiver || item.isTrunk ? 600 : 500;
      const alpha =
        isSelectedRiver || isHoveredRiver
          ? 1
          : (item.isTrunk ? 0.92 : item.isSecondary ? 0.82 : 0.76) * rAlpha;
      for (const anc of item.anchors) {
        const sx = panX + anc.wx * scale;
        const sy = panY + anc.wy * scale;
        if (sx < -40 || sx > viewportW + 40 || sy < -30 || sy > viewportH + 30) continue;
        drawCachedLabel(
          ctx,
          item.shortLabel,
          sx,
          sy - 4.5 * k,
          fontSize,
          fill,
          '#0B1117',
          0.28,
          weight,
          alpha,
          anc.angleRad,
          true
        );
      }
    }

    // Era-accurate pre-Qin hydraulic engineering landmarks (e.g. 芍陂, 引漳十二渠)
    for (const h of HISTORICAL_HYDRAULICS) {
      if (!h.activeEras.includes(era)) continue;
      const [wx, wy] = lonLatToWorld(h.lon, h.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      if (sx < -60 || sx > viewportW + 60 || sy < -40 || sy > viewportH + 40) continue;

      const r = 3.2 * k;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r * 1.15, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r * 1.15, sy);
      ctx.closePath();
      ctx.fillStyle = 'rgba(12, 74, 110, 0.92)';
      ctx.fill();
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = Math.max(0.9, 1.05 * k);
      ctx.stroke();
      ctx.restore();

      drawCachedLabel(ctx, h.shortLabel, sx, sy + r + 7.5 * k, 8.6 * k, '#7DD3FC', '#090F16', 0.28, 600, 0.88);
    }
  }

  // 7. Mountain Range Labels (cached sprites)
  if (layers.mountains) {
    for (const ridge of MOUNTAIN_RIDGES) {
      if ((ridge.scaleLevel ?? 1) === 2 && detailFade <= 0.01) continue;
      const mAlpha = (ridge.scaleLevel ?? 1) === 2 ? detailFade : 1;
      const mid = ridge.points[Math.floor(ridge.points.length / 2)];
      const [mx, my] = lonLatToWorld(mid[0], mid[1]);
      const sx = panX + mx * scale;
      const sy = panY + my * scale;
      if (sx < -60 || sx > viewportW + 60 || sy < -30 || sy > viewportH + 30) continue;
      drawCachedLabel(
        ctx,
        ridge.name,
        sx,
        sy - 5 * k,
        9.8 * k,
        '#D4BC96',
        '#0B1117',
        0.28,
        600,
        0.8 * mAlpha
      );
    }
  }

  // 8. Collision-Free Angled Cartographic Labels for Named Routes (cached sprites!)
  if (showAnyRoutes) {
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];

    if (layers.settlements) {
      for (const s of settlements) {
        const isVisibleLabel =
          getSettlementLabelLodAlpha(s.tier, zoom) > 0.15 ||
          (selected?.kind === 'settlement' && selected.id === s.id);
        if (!isVisibleLabel) continue;
        const [wx, wy] = lonLatToWorld(s.lon, s.lat);
        const sx = panX + wx * scale;
        const sy = panY + wy * scale;
        if (sx < -40 || sx > viewportW + 40 || sy < -40 || sy > viewportH + 40) continue;
        placed.push({ x0: sx - 24 * k, y0: sy - 20 * k, x1: sx + 24 * k, y1: sy + 10 * k });
      }
    }

    const overlaps = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 0; i < placed.length; i++) {
        const b = placed[i];
        if (!(x1 < b.x0 || x0 > b.x1 || y1 < b.y0 || y0 > b.y1)) return true;
      }
      return false;
    };

    type RouteLabelCand = {
      item: VectorRouteRenderItem;
      sx: number;
      sy: number;
      priority: number;
      isHighlight: boolean;
      isIncident: boolean;
    };

    const cands: RouteLabelCand[] = [];
    for (const item of routeItems) {
      const route = item.route;
      if (route.routeType === 'river_way' ? !layers.waterRoutes : !layers.landRoutes) continue;
      if (item.worldLen < 10) continue;

      const isSelected = selected?.kind === 'route' && selected.id === route.id;
      const isHovered = hoveredRouteId === route.id;
      const isIncident =
        (selected?.kind === 'settlement' || selected?.kind === 'chokepoint') &&
        (route.from === selected.id || route.to === selected.id);
      if ((route.scaleLevel ?? 1) === 2 && detailFade <= 0.15 && !isSelected && !isHovered && !isIncident) {
        continue;
      }

      const sx = panX + item.labelX * scale;
      const sy = panY + item.labelY * scale;
      if (sx < -50 || sx > viewportW + 50 || sy < -30 || sy > viewportH + 30) continue;

      const isHistorical = route.nameSource === 'historical';
      if (!isSelected && !isHovered && !isIncident && !isHistorical && zoom < 1.32) continue;
      if (!isSelected && !isHovered && !isIncident && item.worldLen * scale < 34) continue;

      let priority = 0;
      if (isSelected) priority = 1000;
      else if (isHovered) priority = 900;
      else if (isIncident) priority = 500 + (isHistorical ? 40 : 0);
      else if (isHistorical) priority = 200 + Math.min(80, item.worldLen * 0.4);
      else priority = 50 + Math.min(50, item.worldLen * 0.3);

      cands.push({
        item,
        sx,
        sy,
        priority,
        isHighlight: isSelected || isHovered,
        isIncident,
      });
    }

    cands.sort((a, b) => b.priority - a.priority);

    for (const c of cands) {
      const fontSize = (c.isHighlight ? 10.2 : c.isIncident ? 9.0 : 8.2) * k;
      const halfW = c.item.displayName.length * fontSize * 0.54 + 4;
      const halfH = fontSize * 0.65 + 2;
      const x0 = c.sx - halfW;
      const y0 = c.sy - halfH;
      const x1 = c.sx + halfW;
      const y1 = c.sy + halfH;
      if (c.isHighlight || !overlaps(x0, y0, x1, y1)) {
        placed.push({ x0, y0, x1, y1 });
        const isWater = c.item.route.routeType === 'river_way';
        const fill = c.isHighlight
          ? '#FEF08A'
          : isWater
            ? '#93D5FA'
            : c.isIncident
              ? '#F8FAFC'
              : '#E2E8F0';
        drawCachedLabel(
          ctx,
          c.item.displayName,
          c.sx,
          c.sy,
          fontSize,
          fill,
          '#080D14',
          c.isHighlight ? 0.34 : 0.31,
          c.isHighlight ? 600 : 500,
          c.isHighlight ? 1 : c.isIncident ? 0.95 : 0.86,
          c.item.labelAngleRad,
          isWater
        );
      }
    }
  }

  // Precompute valid unified-node connect targets when in connect_route mode
  const validConnectTargetIds = new Set<string>();
  if (toolMode === 'connect_route' && connectStartId !== null) {
    const startSt = settlements.find((s) => s.id === connectStartId);
    const startCp = startSt ? undefined : chokepoints.find((c) => c.id === connectStartId);
    const startNode = startSt ?? startCp;
    if (startNode) {
      const getOwnerSettlementId = (lon: number, lat: number): string | null => {
        const [gx, gy] = lonLatToGrid(lon, lat, voronoi.width, voronoi.height, dem.bounds);
        const ix = Math.max(0, Math.min(voronoi.width - 1, Math.round(gx)));
        const iy = Math.max(0, Math.min(voronoi.height - 1, Math.round(gy)));
        const ownerIdx = voronoi.ownerIndex[iy * voronoi.width + ix];
        return ownerIdx >= 0 && settlements[ownerIdx] ? settlements[ownerIdx].id : null;
      };
      const startOwnerId = startSt ? startSt.id : getOwnerSettlementId(startNode.lon, startNode.lat);
      const startAdjIds = new Set(
        startOwnerId ? (voronoi.statsById[startOwnerId]?.adjacencies.map((a) => a.neighborId) ?? []) : []
      );
      const existingNeighbors = new Set<string>();
      for (const r of routes) {
        if (r.from === connectStartId) existingNeighbors.add(r.to);
        else if (r.to === connectStartId) existingNeighbors.add(r.from);
      }

      for (const st of settlements) {
        if (st.id === connectStartId) continue;
        if (existingNeighbors.has(st.id)) {
          validConnectTargetIds.add(st.id);
          continue;
        }
        if (startSt) {
          if (startAdjIds.has(st.id)) validConnectTargetIds.add(st.id);
        } else {
          if (
            st.id === startOwnerId ||
            startAdjIds.has(st.id) ||
            haversineKm(startNode.lon, startNode.lat, st.lon, st.lat) <= 220
          ) {
            validConnectTargetIds.add(st.id);
          }
        }
      }

      for (const cp of chokepoints) {
        if (cp.id === connectStartId) continue;
        if (existingNeighbors.has(cp.id)) {
          validConnectTargetIds.add(cp.id);
          continue;
        }
        const cpOwnerId = getOwnerSettlementId(cp.lon, cp.lat);
        if (
          (cpOwnerId && (cpOwnerId === startOwnerId || startAdjIds.has(cpOwnerId))) ||
          haversineKm(startNode.lon, startNode.lat, cp.lon, cp.lat) <= 220
        ) {
          validConnectTargetIds.add(cp.id);
        }
      }
    }
  }

  // 9. Chokepoints (Independent toggles for 关隘 passes vs 津渡 fords, with 3-tier LOD & political faction frame)
  if (layers.passes || layers.fords) {
    const isPoliticalMode = renderMode === 'political';
    for (const cp of chokepoints) {
      if (cp.kind === 'river_ford' ? !layers.fords : !layers.passes) continue;
      const isSelected = selected?.kind === 'chokepoint' && selected.id === cp.id;
      const isConnectSource = toolMode === 'connect_route' && connectStartId === cp.id;
      const isValidConnectTarget = toolMode === 'connect_route' && validConnectTargetIds.has(cp.id);
      const isDimmedInConnect =
        toolMode === 'connect_route' &&
        connectStartId !== null &&
        !isConnectSource &&
        !isValidConnectTarget;
      const cpFactionId = getChokepointFaction(cp, era);
      const isFactionMatch = selected?.kind === 'faction' && selected.id === cpFactionId;
      const isDimmedByFaction = selected?.kind === 'faction' && selected.id !== cpFactionId;
      const tier: ChokepointTier = cp.tier ?? 'medium';
      const isForcedVisible =
        isSelected || isFactionMatch || isConnectSource || isValidConnectTarget || toolMode === 'connect_route';
      const lodAlpha = isForcedVisible ? 1 : getChokepointTierLodAlpha(tier, zoom);
      if (lodAlpha <= 0.01) continue;

      const [wx, wy] = lonLatToWorld(cp.lon, cp.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      if (sx < -40 || sx > viewportW + 40 || sy < -40 || sy > viewportH + 40) continue;

      const baseSz = tier === 'large' ? 5.0 : tier === 'medium' ? 4.2 : 3.4;
      const sz = (isSelected || isConnectSource ? baseSz + 1.4 : isFactionMatch || isValidConnectTarget ? baseSz + 0.7 : baseSz) * k;
      const typeColor = cp.kind === 'river_ford' ? '#38BDF8' : '#E07A5F';
      const effectiveAlpha = isDimmedInConnect
        ? lodAlpha * 0.32
        : isDimmedByFaction
          ? lodAlpha * 0.34
          : lodAlpha;

      ctx.globalAlpha = effectiveAlpha;
      if (isConnectSource || isValidConnectTarget) {
        ctx.beginPath();
        ctx.arc(sx, sy, sz + 5.0 * k, 0, Math.PI * 2);
        ctx.strokeStyle = isConnectSource ? '#38BDF8' : '#34D399';
        ctx.lineWidth = 1.65 * k;
        ctx.setLineDash([3.2, 2.2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (isPoliticalMode) {
        const outerSz = sz + 1.45 * k;
        const faction = cpFactionId !== 'neutral' ? FACTIONS[cpFactionId] : null;
        // Outer diamond shows faction ownership (or muted neutral slate)
        ctx.beginPath();
        ctx.moveTo(sx, sy - outerSz);
        ctx.lineTo(sx + outerSz, sy);
        ctx.lineTo(sx, sy + outerSz);
        ctx.lineTo(sx - outerSz, sy);
        ctx.closePath();
        ctx.fillStyle = faction ? faction.color : '#2B3645';
        ctx.fill();
        ctx.strokeStyle = isSelected
          ? '#FFFFFF'
          : isFactionMatch
            ? '#FEF08A'
            : faction
              ? faction.strokeColor
              : '#64748B';
        ctx.lineWidth = (isSelected ? 1.9 : isFactionMatch ? 1.65 : tier === 'large' ? 1.4 : 1.2) * k;
        ctx.stroke();

        // Crisp inner core preserves instant 关隘 (terracotta) vs 津渡 (cyan) distinction
        const innerSz = sz * 0.54;
        ctx.beginPath();
        ctx.moveTo(sx, sy - innerSz);
        ctx.lineTo(sx + innerSz, sy);
        ctx.lineTo(sx, sy + innerSz);
        ctx.lineTo(sx - innerSz, sy);
        ctx.closePath();
        ctx.fillStyle = typeColor;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(sx, sy - sz);
        ctx.lineTo(sx + sz, sy);
        ctx.lineTo(sx, sy + sz);
        ctx.lineTo(sx - sz, sy);
        ctx.closePath();
        ctx.fillStyle = typeColor;
        ctx.fill();
        ctx.strokeStyle = isSelected ? '#FFFFFF' : '#0B1117';
        ctx.lineWidth = (isSelected ? 1.9 : tier === 'large' ? 1.35 : 1.15) * k;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      const labelAlpha =
        isSelected || isFactionMatch || isConnectSource || isValidConnectTarget
          ? 1
          : getChokepointLabelLodAlpha(tier, zoom);
      if (labelAlpha > 0.04) {
        const fontSize = (tier === 'large' ? 9.6 : tier === 'medium' ? 9.0 : 8.5) * k;
        const labelOffset = isPoliticalMode ? sz + 8.8 * k : sz + 7.5 * k;
        drawCachedLabel(
          ctx,
          cp.name,
          sx,
          sy + labelOffset,
          fontSize,
          isSelected || isFactionMatch || isConnectSource || isValidConnectTarget ? '#FDE68A' : '#E2C6A0',
          '#090F16',
          0.3,
          tier === 'large' ? 600 : 500,
          isDimmedInConnect ? labelAlpha * 0.35 : isDimmedByFaction ? labelAlpha * 0.42 : labelAlpha
        );
      }
    }
  }

  // 9a. Highlight River Reaches for Ford Placement (when add_chokepoint tool is active)
  if (state.toolMode === 'add_chokepoint' && state.fordHighlightRuns) {
    const { suitable, optional, unsuitable } = state.fordHighlightRuns;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Optional tributary / canal reaches (<180m, non-mandatory): gentle sky-blue glow
    if (optional.length > 0) {
      ctx.beginPath();
      for (const run of optional) {
        if (run.length < 2) continue;
        ctx.moveTo(panX + run[0][0] * scale, panY + run[0][1] * scale);
        for (let i = 1; i < run.length; i++) {
          ctx.lineTo(panX + run[i][0] * scale, panY + run[i][1] * scale);
        }
      }
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 5.4 * k;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(125, 211, 252, 0.68)';
      ctx.lineWidth = 1.7 * k;
      ctx.stroke();
    }

    // Unsuitable reaches (steep rapids / steep gorge / marsh bog): coral-red dashed corridor
    if (unsuitable.length > 0) {
      ctx.beginPath();
      for (const run of unsuitable) {
        if (run.length < 2) continue;
        ctx.moveTo(panX + run[0][0] * scale, panY + run[0][1] * scale);
        for (let i = 1; i < run.length; i++) {
          ctx.lineTo(panX + run[i][0] * scale, panY + run[i][1] * scale);
        }
      }
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.72)';
      ctx.lineWidth = 3.0 * k;
      ctx.setLineDash([4.5 * k, 4.0 * k]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Suitable wide reaches (>=180m mandatory ford corridors): luminous teal-emerald corridor + crisp center glow
    if (suitable.length > 0) {
      ctx.beginPath();
      for (const run of suitable) {
        if (run.length < 2) continue;
        ctx.moveTo(panX + run[0][0] * scale, panY + run[0][1] * scale);
        for (let i = 1; i < run.length; i++) {
          ctx.lineTo(panX + run[i][0] * scale, panY + run[i][1] * scale);
        }
      }
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.28)';
      ctx.lineWidth = 7.4 * k;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(45, 212, 191, 0.92)';
      ctx.lineWidth = 2.6 * k;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 9b. Live Chokepoint / Ford Placement Snap Preview
  if (state.placementPreview && state.toolMode === 'add_chokepoint') {
    const { wx, wy, kind, blockedReason, widthM, riverName, isOptionalFord } = state.placementPreview;
    const sx = panX + wx * scale;
    const sy = panY + wy * scale;
    const isFord = kind === 'river_ford';
    const isBlocked = Boolean(blockedReason);
    const previewColor = isBlocked
      ? '#F87171'
      : isFord
        ? isOptionalFord
          ? '#38BDF8'
          : '#2DD4BF'
        : '#E07A5F';
    const sz = 5.4 * k;

    ctx.save();
    if (isFord || isBlocked) {
      ctx.beginPath();
      ctx.arc(sx, sy, sz + 5.5 * k, 0, Math.PI * 2);
      ctx.strokeStyle = isBlocked
        ? 'rgba(248, 113, 113, 0.85)'
        : isOptionalFord
          ? 'rgba(56, 189, 248, 0.82)'
          : 'rgba(45, 212, 191, 0.82)';
      ctx.lineWidth = 1.45 * k;
      ctx.setLineDash([3 * k, 2.5 * k]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 0.94;
    ctx.beginPath();
    ctx.moveTo(sx, sy - sz);
    ctx.lineTo(sx + sz, sy);
    ctx.lineTo(sx, sy + sz);
    ctx.lineTo(sx - sz, sy);
    ctx.closePath();
    ctx.fillStyle = previewColor;
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5 * k;
    ctx.stroke();
    ctx.restore();

    const shortRiver = riverName ? riverName.replace(/（.*）/, '') : '';
    const previewLabel = isBlocked
      ? `不宜建渡 · ${shortRiver ? `${shortRiver} ` : ''}${blockedReason}${widthM ? ` (${widthM}m)` : ''}`
      : isFord
        ? isOptionalFord
          ? `可建渡口（非强制）· ${shortRiver ? `${shortRiver} ` : ''}${widthM ? `约${widthM}m` : ''}`
          : `宽河必渡 · 宜建津渡 · ${shortRiver ? `${shortRiver} ` : ''}${widthM ? `宽约${widthM}m` : ''}`
        : '陆地 · 关隘';

    drawCachedLabel(
      ctx,
      previewLabel,
      sx,
      sy - sz - 10 * k,
      9.4 * k,
      isBlocked ? '#FECACA' : isFord ? (isOptionalFord ? '#BAE6FD' : '#99F6E4') : '#FED7AA',
      '#090F16',
      0.34,
      600,
      0.96
    );
  }

  // 10. Geographic Macro-Region Labels (cached sprites!)
  if (renderMode === 'geo_regions') {
    const labelScale = Math.min(1.65, scale / Math.pow(zoom, 0.35));
    const hasRegionSel = selected?.kind === 'geoRegion';
    for (const gl of geoRegionLabels) {
      const sx = panX + gl.x * scale;
      const sy = panY + gl.y * scale;
      if (sx < -120 || sx > viewportW + 120 || sy < -60 || sy > viewportH + 60) continue;
      const isSel = selected?.kind === 'geoRegion' && selected.id === gl.regionId;
      const fontSize = (isSel ? gl.fontSize * 1.08 : gl.fontSize) * labelScale;
      const alpha = isSel ? 1 : hasRegionSel ? 0.32 : layers.settlements ? 0.68 : 0.96;
      drawCachedLabel(
        ctx,
        gl.name,
        sx,
        sy,
        fontSize,
        isSel ? '#FEF08A' : gl.color,
        '#090F16',
        0.22,
        700,
        alpha,
        0,
        false,
        false,
        0.14
      );
    }
  }

  // 11. Grand-Strategy Faction Labels (cached sprites!)
  if (renderMode === 'political') {
    const labelScale = Math.min(1.65, scale / Math.pow(zoom, 0.35));
    const hasFactionSel = selected?.kind === 'faction';
    for (const fl of factionLabels) {
      const sx = panX + fl.x * scale;
      const sy = panY + fl.y * scale;
      if (sx < -120 || sx > viewportW + 120 || sy < -60 || sy > viewportH + 60) continue;
      const isSel = selected?.kind === 'faction' && selected.id === fl.factionId;
      const fontSize = (isSel ? fl.fontSize * 1.08 : fl.fontSize) * labelScale;
      const alpha = isSel ? 0.98 : hasFactionSel ? 0.24 : layers.settlements ? 0.44 : 0.92;
      drawCachedLabel(
        ctx,
        fl.name,
        sx,
        sy,
        fontSize,
        isSel ? '#FEF08A' : fl.color,
        '#090F16',
        0.2,
        700,
        alpha,
        0,
        false,
        false,
        0.22
      );
    }
  }

  // 12. Settlements (4-tier size hierarchy: mega/large at LOD0, medium 1.35x-1.95x, small 2.25x-2.95x)
  // Fully culled when tier LOD alpha <= 0.01 for minimal draw & label overhead!
  if (layers.settlements) {
    const drawSettlement = (st: Settlement) => {
      const isSelected = selected?.kind === 'settlement' && selected.id === st.id;
      const isConnectSource = toolMode === 'connect_route' && connectStartId === st.id;
      const isValidNeighborTarget =
        toolMode === 'connect_route' && validConnectTargetIds.has(st.id);
      const isForcedVisible = isSelected || isConnectSource || isValidNeighborTarget;
      const lodAlpha = isForcedVisible ? 1 : getSettlementTierLodAlpha(st.tier, zoom);
      if (lodAlpha <= 0.01) return;

      const [wx, wy] = lonLatToWorld(st.lon, st.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      if (sx < -50 || sx > viewportW + 50 || sy < -50 || sy > viewportH + 50) return;

      const faction = FACTIONS[st.factionByEra[era]];
      const isDimmedInConnect =
        toolMode === 'connect_route' &&
        connectStartId !== null &&
        !isConnectSource &&
        !isValidNeighborTarget;
      const isDimmedByAreaSelection =
        (selected?.kind === 'faction' && st.factionByEra[era] !== selected.id) ||
        (selected?.kind === 'geoRegion' && getSettlementGeoRegionId(st) !== selected.id);

      const lodScale = 0.8 + 0.2 * lodAlpha;
      const baseR =
        st.tier === 'mega'
          ? 6.2
          : st.tier === 'large'
            ? 5.0
            : st.tier === 'medium'
              ? 4.2
              : 3.4;
      const r = baseR * k * lodScale;
      const baseAlpha = isDimmedInConnect ? 0.35 : isDimmedByAreaSelection ? 0.48 : 1;
      const markerAlpha = baseAlpha * lodAlpha;

      ctx.globalAlpha = markerAlpha;
      if (isSelected || isConnectSource || isValidNeighborTarget) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 4.5 * k, 0, Math.PI * 2);
        ctx.strokeStyle = isConnectSource
          ? '#38BDF8'
          : isValidNeighborTarget
            ? '#34D399'
            : '#F2B84B';
        ctx.lineWidth = 1.7 * k;
        if (isConnectSource || isValidNeighborTarget) ctx.setLineDash([3.2, 2.2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (st.tier === 'mega') {
        // Double-ring metropolis marker (pure scale tier, decoupled from political role)
        ctx.beginPath();
        ctx.arc(sx, sy, r + 2.0 * k, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(254, 243, 199, 0.72)';
        ctx.lineWidth = 1.15 * k;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = faction.strokeColor;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#FFFFFF' : '#0B1117';
      ctx.lineWidth = (isSelected ? 1.9 : st.tier === 'mega' ? 1.55 : 1.3) * k;
      ctx.stroke();

      if (st.tier === 'mega' || st.tier === 'large') {
        ctx.beginPath();
        ctx.arc(sx, sy, r * (st.tier === 'mega' ? 0.42 : 0.36), 0, Math.PI * 2);
        ctx.fillStyle = st.tier === 'mega' ? '#FEF3C7' : '#0B1117';
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      const labelLodAlpha = isForcedVisible ? 1 : getSettlementLabelLodAlpha(st.tier, zoom);
      if (labelLodAlpha > 0.02) {
        const fontSize =
          (st.tier === 'mega'
            ? 12.2
            : st.tier === 'large'
              ? 11.1
              : st.tier === 'medium'
                ? 10.1
                : 9.3) * k;
        const fontWeight = st.tier === 'mega' ? 700 : st.tier === 'large' ? 600 : 500;
        drawCachedLabel(
          ctx,
          getSettlementDisplayName(st, era),
          sx,
          sy - r - (st.tier === 'mega' ? 7.8 : 6.2) * k,
          fontSize,
          isSelected ? '#FFFFFF' : st.tier === 'small' ? '#E2E8F0' : '#F1F5F9',
          '#090F16',
          0.29,
          fontWeight,
          baseAlpha * labelLodAlpha
        );
      }
    };

    const selId = selected?.kind === 'settlement' ? selected.id : null;
    const isConnectMode = toolMode === 'connect_route' && connectStartId !== null;

    // Tiered draw order (small -> medium -> large -> mega -> selected) with zero-cost early skip at LOD 0
    if (zoom > LOD_SMALL_START || isConnectMode) {
      for (const st of settlements) {
        if (st.tier === 'small' && st.id !== selId) drawSettlement(st);
      }
    }
    if (zoom > LOD_MEDIUM_START || isConnectMode) {
      for (const st of settlements) {
        if (
          st.tier !== 'small' &&
          st.tier !== 'large' &&
          st.tier !== 'mega' &&
          st.id !== selId
        ) {
          drawSettlement(st);
        }
      }
    }
    for (const st of settlements) {
      if (st.tier === 'large' && st.id !== selId) drawSettlement(st);
    }
    for (const st of settlements) {
      if (st.tier === 'mega' && st.id !== selId) drawSettlement(st);
    }
    if (selId) {
      const selSt = settlements.find((s) => s.id === selId);
      if (selSt) drawSettlement(selSt);
    }
  }

  // 13. West-to-East Cross-Section Slice Indicator Line
  if (showProfile) {
    const [, wy] = lonLatToWorld(110, profileLat);
    const sy = panY + wy * scale;
    if (sy >= -20 && sy <= viewportH + 20) {
      ctx.save();
      ctx.strokeStyle = 'rgba(242, 184, 75, 0.78)';
      ctx.lineWidth = 1.4 * k;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.max(0, mapLeft), sy);
      ctx.lineTo(Math.min(viewportW, mapRight), sy);
      ctx.stroke();
      ctx.restore();

      // Draw transient slider latitude label directly so dragging never pollutes labelSpriteCache
      ctx.save();
      const profFontSize = 9.8 * k;
      ctx.font = `500 ${profFontSize.toFixed(1)}px ${MONO_STACK}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = profFontSize * 0.28;
      ctx.strokeStyle = '#090F16';
      ctx.fillStyle = '#F2B84B';
      const profText = `剖面线 ${profileLat.toFixed(1)}°N（西 → 东）`;
      const profX = Math.max(12, mapLeft + 12);
      const profY = sy - 11 * k;
      ctx.strokeText(profText, profX, profY);
      ctx.fillText(profText, profX, profY);
      ctx.restore();
    }
  }

  // 14. Interactive Along-Route / Along-River / Along-Waterway Profile Probe
  const routeProbe = state.routeProfileProbe;
  const probeMatchesSelection =
    routeProbe &&
    ((routeProbe.targetKind ?? 'route') === 'river'
      ? selected?.kind === 'river' && selected.id === routeProbe.routeId
      : selected?.kind === 'route' && selected.id === routeProbe.routeId);
  if (probeMatchesSelection && routeProbe) {
    const probeColor =
      routeProbe.colorHex ||
      (routeProbe.level === 'water_smooth'
        ? '#38BDF8'
        : routeProbe.level === 'water_moderate'
          ? '#F59E0B'
          : routeProbe.level === 'water_hard'
            ? '#F97316'
            : routeProbe.level === 'hard'
              ? '#EF4444'
              : routeProbe.level === 'moderate'
                ? '#F59E0B'
                : '#22C55E');

    // Highlight exact sub-segment polyline (or full river/waterway profile gradient) when hovering
    if (routeProbe.spanCoords && routeProbe.spanCoords.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const screenPts: [number, number][] = routeProbe.spanCoords.map(([lon, lat]) => {
        const [wx, wy] = lonLatToWorld(lon, lat);
        return [panX + wx * scale, panY + wy * scale];
      });

      // Outer bright halo + crisp dark casing so the slope gradient pops cleanly over the water-blue river
      ctx.beginPath();
      for (let i = 0; i < screenPts.length; i++) {
        if (i === 0) ctx.moveTo(screenPts[i][0], screenPts[i][1]);
        else ctx.lineTo(screenPts[i][0], screenPts[i][1]);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(6.8, 7.8 * k);
      ctx.stroke();

      const hasPerSegColors =
        routeProbe.spanColors && routeProbe.spanColors.length === screenPts.length - 1;
      if (hasPerSegColors && routeProbe.spanColors) {
        ctx.strokeStyle = '#070C12';
        ctx.lineWidth = Math.max(5.2, 6.0 * k);
        ctx.stroke();

        ctx.lineWidth = Math.max(3.6, 4.3 * k);
        for (let i = 0; i < screenPts.length - 1; i++) {
          ctx.beginPath();
          ctx.moveTo(screenPts[i][0], screenPts[i][1]);
          ctx.lineTo(screenPts[i + 1][0], screenPts[i + 1][1]);
          ctx.strokeStyle = routeProbe.spanColors[i];
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = probeColor;
        ctx.lineWidth = Math.max(4.0, 4.6 * k);
        ctx.stroke();
      }
      ctx.restore();
    }

    const [pwx, pwy] = lonLatToWorld(routeProbe.lon, routeProbe.lat);
    const psx = panX + pwx * scale;
    const psy = panY + pwy * scale;
    if (psx >= -80 && psx <= viewportW + 80 && psy >= -60 && psy <= viewportH + 60) {
      ctx.save();
      // Outer soft halo
      ctx.beginPath();
      ctx.arc(psx, psy, 11 * k, 0, Math.PI * 2);
      ctx.fillStyle = `${probeColor}33`;
      ctx.fill();

      // Crisp dark casing + color core
      ctx.beginPath();
      ctx.arc(psx, psy, 5.2 * k, 0, Math.PI * 2);
      ctx.fillStyle = '#090F16';
      ctx.fill();
      ctx.lineWidth = Math.max(2, 2.2 * k);
      ctx.strokeStyle = '#F8FAFC';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(psx, psy, 3.1 * k, 0, Math.PI * 2);
      ctx.fillStyle = probeColor;
      ctx.fill();

      // Compact tactical callout pill above probe
      const isHydroProbe =
        routeProbe.targetKind === 'river' || routeProbe.targetKind === 'waterway';
      const text = isHydroProbe
        ? `${Math.round(routeProbe.distKm)}km · ${routeProbe.elevM}m · ${routeProbe.label}${
            routeProbe.subtitle ? ` · ${routeProbe.subtitle}` : ''
          }`
        : `${Math.round(routeProbe.distKm)}km · ${routeProbe.elevM}m · ${routeProbe.cost.toFixed(1)}× ${routeProbe.label}`;
      const fontSize = Math.max(10, 10.2 * k);
      ctx.font = `600 ${fontSize.toFixed(1)}px ${SANS_STACK}`;
      const textW = ctx.measureText(text).width;
      const padX = 7 * k;
      const pillW = textW + padX * 2;
      const pillH = fontSize + 8 * k;
      const pillX = Math.max(8, Math.min(viewportW - pillW - 8, psx - pillW / 2));
      const pillY = Math.max(8, psy - 15 * k - pillH);

      ctx.fillStyle = 'rgba(11, 17, 23, 0.94)';
      ctx.strokeStyle = probeColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#F1F5F9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Pure-math spatial hit-test in viewport CSS pixels (<0.15ms).
/**
 * Ordered hit-test stack for interactive vector entities at a screen point.
 * Point nodes (Settlements / Chokepoints) return exclusively; linear/areal features
 * (Routes, Natural Rivers, Lakes/Marshes) return all overlapping candidates in priority order
 * so repeated clicks can cycle cleanly between an overlapping waterway and the underlying river.
 */
export function hitTestVectorSceneCandidates(
  screenX: number,
  screenY: number,
  state: VectorSceneState
): NonNullable<VectorHitResult>[] {
  const {
    panX,
    panY,
    scale,
    zoom,
    settlements,
    chokepoints,
    routeItems,
    layers,
    selected,
    hoveredRouteId,
  } = state;
  const detailVisible = zoom >= LOD_MEDIUM_START + 0.1;

  if (layers.settlements) {
    let bestId: string | null = null;
    let bestD2 = 14 * 14;
    for (const st of settlements) {
      const isSelected = selected?.kind === 'settlement' && selected.id === st.id;
      if (
        !isSelected &&
        state.toolMode !== 'connect_route' &&
        getSettlementTierLodAlpha(st.tier, zoom) <= 0.12
      ) {
        continue;
      }
      const [wx, wy] = lonLatToWorld(st.lon, st.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      const dx = screenX - sx;
      const dy = screenY - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestId = st.id;
      }
    }
    if (bestId) return [{ kind: 'settlement', id: bestId }];
  }

  if (layers.passes || layers.fords) {
    let bestId: string | null = null;
    let bestD2 = 12 * 12;
    for (const cp of chokepoints) {
      if (cp.kind === 'river_ford' ? !layers.fords : !layers.passes) continue;
      const isSelected = selected?.kind === 'chokepoint' && selected.id === cp.id;
      if (
        !isSelected &&
        state.toolMode !== 'connect_route' &&
        getChokepointTierLodAlpha(cp.tier, zoom) <= 0.12
      ) {
        continue;
      }
      const [wx, wy] = lonLatToWorld(cp.lon, cp.lat);
      const sx = panX + wx * scale;
      const sy = panY + wy * scale;
      const dx = screenX - sx;
      const dy = screenY - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestId = cp.id;
      }
    }
    if (bestId) return [{ kind: 'chokepoint', id: bestId }];
  }

  const hits: NonNullable<VectorHitResult>[] = [];

  if (layers.landRoutes || layers.waterRoutes) {
    const pad = 9;
    let bestId: string | null = null;
    let bestD2 = 8.5 * 8.5;

    for (const item of routeItems) {
      const route = item.route;
      if (route.routeType === 'river_way' ? !layers.waterRoutes : !layers.landRoutes) continue;
      const isSelectedRoute = selected?.kind === 'route' && selected.id === route.id;
      const isHovered = hoveredRouteId === route.id;
      const isConnected =
        (selected?.kind === 'settlement' || selected?.kind === 'chokepoint') &&
        (route.from === selected.id || route.to === selected.id);
      if (
        (route.scaleLevel ?? 1) === 2 &&
        !detailVisible &&
        !isSelectedRoute &&
        !isConnected &&
        !isHovered
      ) {
        continue;
      }

      if (
        screenX < panX + item.minWx * scale - pad ||
        screenX > panX + item.maxWx * scale + pad ||
        screenY < panY + item.minWy * scale - pad ||
        screenY > panY + item.maxWy * scale + pad
      ) {
        continue;
      }

      const pts = item.worldPts;
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = panX + pts[i][0] * scale;
        const ay = panY + pts[i][1] * scale;
        const bx = panX + pts[i + 1][0] * scale;
        const by = panY + pts[i + 1][1] * scale;
        const d2 = pointToSegmentDistSq(screenX, screenY, ax, ay, bx, by);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestId = item.id;
        }
      }
    }
    if (bestId) hits.push({ kind: 'route', id: bestId });
  }

  // Natural Rivers & Lakes/Marshes (same 8.5px hit radius as routes)
  if (layers.rivers) {
    let bestRiverId: string | null = null;
    let bestRiverD2 = 8.5 * 8.5;
    for (const item of state.clippedRivers) {
      const isSelectedRiver = selected?.kind === 'river' && selected.id === item.river.id;
      const isHoveredRiver =
        state.hoveredWaterFeature?.kind === 'river' && state.hoveredWaterFeature.id === item.river.id;
      if ((item.river.scaleLevel ?? 1) === 2 && !detailVisible && !isSelectedRiver && !isHoveredRiver) {
        continue;
      }
      for (const run of item.worldRuns) {
        for (let i = 0; i < run.length - 1; i++) {
          const ax = panX + run[i][0] * scale;
          const ay = panY + run[i][1] * scale;
          const bx = panX + run[i + 1][0] * scale;
          const by = panY + run[i + 1][1] * scale;
          const d2 = pointToSegmentDistSq(screenX, screenY, ax, ay, bx, by);
          if (d2 < bestRiverD2) {
            bestRiverD2 = d2;
            bestRiverId = item.river.id;
          }
        }
      }
    }
    if (bestRiverId) hits.push({ kind: 'river', id: bestRiverId });

    // Lakes & Marshes polygon hit-test in world coordinates
    const wx = (screenX - panX) / scale;
    const wy = (screenY - panY) / scale;
    for (const m of MARSH_ZONES) {
      if (m.paleoOnly && !state.config.usePaleoGeography) continue;
      const isSelectedMarsh = selected?.kind === 'marsh' && selected.id === m.id;
      const isHoveredMarsh =
        state.hoveredWaterFeature?.kind === 'marsh' && state.hoveredWaterFeature.id === m.id;
      if ((m.scaleLevel ?? 1) === 2 && !detailVisible && !isSelectedMarsh && !isHoveredMarsh) continue;
      const shape = getMarshWorldShape(m.id, m.polygon);
      if (wx < shape.minWx || wx > shape.maxWx || wy < shape.minWy || wy > shape.maxWy) continue;
      if (pointInWorldPolygon(wx, wy, shape.worldPts)) {
        hits.push({ kind: 'marsh', id: m.id });
        break;
      }
    }
  }

  return hits;
}

/**
 * Top-priority hit-test for interactive vector entities.
 */
export function hitTestVectorScene(
  screenX: number,
  screenY: number,
  state: VectorSceneState
): VectorHitResult {
  return hitTestVectorSceneCandidates(screenX, screenY, state)[0] ?? null;
}

/**
 * Snaps a screen cursor coordinate onto the closest currently-visible waterway (river_way) polyline.
 * Respects `layers.waterRoutes` and LOD visibility so invisible waterways never capture placement clicks.
 */
export function snapScreenToVisibleWaterway(
  screenX: number,
  screenY: number,
  state: VectorSceneState,
  maxScreenDist = 14
): { wx: number; wy: number; lon: number; lat: number; routeId: string } | null {
  const { panX, panY, scale, zoom, layers, routeItems, selected, hoveredRouteId } = state;
  if (!layers.waterRoutes) return null;

  const detailVisible = zoom >= DETAIL_LOD_ZOOM;
  const pad = maxScreenDist + 2;
  let bestD2 = maxScreenDist * maxScreenDist;
  let bestWx = 0;
  let bestWy = 0;
  let bestRouteId: string | null = null;

  for (const item of routeItems) {
    const route = item.route;
    if (route.routeType !== 'river_way') continue;
    const isSelectedRoute = selected?.kind === 'route' && selected.id === route.id;
    const isHovered = hoveredRouteId === route.id;
    const isConnected =
      (selected?.kind === 'settlement' || selected?.kind === 'chokepoint') &&
      (route.from === selected.id || route.to === selected.id);
    if (
      (route.scaleLevel ?? 1) === 2 &&
      !detailVisible &&
      !isSelectedRoute &&
      !isConnected &&
      !isHovered
    ) {
      continue;
    }

    if (
      screenX < panX + item.minWx * scale - pad ||
      screenX > panX + item.maxWx * scale + pad ||
      screenY < panY + item.minWy * scale - pad ||
      screenY > panY + item.maxWy * scale + pad
    ) {
      continue;
    }

    const pts = item.worldPts;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = panX + pts[i][0] * scale;
      const ay = panY + pts[i][1] * scale;
      const bx = panX + pts[i + 1][0] * scale;
      const by = panY + pts[i + 1][1] * scale;
      const abx = bx - ax;
      const aby = by - ay;
      const lenSq = abx * abx + aby * aby;
      let t = lenSq > 1e-6 ? ((screenX - ax) * abx + (screenY - ay) * aby) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + abx * t;
      const py = ay + aby * t;
      const d2 = (screenX - px) * (screenX - px) + (screenY - py) * (screenY - py);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestWx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t;
        bestWy = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t;
        bestRouteId = item.id;
      }
    }
  }

  if (!bestRouteId) return null;
  const [lon, lat] = worldToLonLat(bestWx, bestWy);
  return { wx: bestWx, wy: bestWy, lon, lat, routeId: bestRouteId };
}
