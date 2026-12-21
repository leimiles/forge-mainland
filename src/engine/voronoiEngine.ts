import {
  BorderType,
  Chokepoint,
  DEMGrid,
  EraId,
  LinearFeature,
  MarshZone,
  RiverBasinId,
  RiverTier,
  RouteEdge,
  RouteType,
  Settlement,
  TerritoryAdjacency,
  TerritoryStats,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';
import { getMarshHydrology, getRiverHydrology, MARSH_ZONES } from '../data/warringStatesData';
import { getActiveRivers, gridToLonLat, lonLatToGrid, sampleElevationAt } from './demGenerator';

// Fast typed binary min-heap for multi-source Dijkstra on 45k grid cells
class MinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  push(key: number, val: number) {
    if (this.size >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float64Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    let i = this.size++;
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.vals[p];
      this.keys[p] = this.keys[i];
      this.vals[p] = this.vals[i];
      this.keys[i] = tk;
      this.vals[i] = tv;
      i = p;
    }
  }

  clear() {
    this.size = 0;
  }

  popVal(): number {
    const val = this.vals[0];
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size];
      this.vals[0] = this.vals[this.size];
      let i = 0;
      const half = this.size >> 1;
      while (i < half) {
        let left = (i << 1) + 1;
        const right = left + 1;
        if (right < this.size && this.keys[right] < this.keys[left]) {
          left = right;
        }
        if (this.keys[i] <= this.keys[left]) break;
        const tk = this.keys[i];
        const tv = this.vals[i];
        this.keys[i] = this.keys[left];
        this.vals[i] = this.vals[left];
        this.keys[left] = tk;
        this.vals[left] = tv;
        i = left;
      }
    }
    return val;
  }

  pop(): { key: number; val: number } {
    const key = this.keys[0];
    const val = this.popVal();
    return { key, val };
  }
}

// Simplify closed polygon ring using split-at-farthest Douglas-Peucker
function simplifyRing(pts: [number, number][], epsilon: number): [number, number][] {
  if (pts.length <= 4) return pts;

  const isClosed =
    pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
  const open = isClosed ? pts.slice(0, -1) : pts.slice();
  if (open.length < 3) return pts;

  const perpDist = (p: [number, number], a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-10) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };

  const dp = (list: [number, number][]): [number, number][] => {
    if (list.length <= 2) return list;
    let maxD = 0;
    let idx = 0;
    const end = list.length - 1;
    for (let i = 1; i < end; i++) {
      const d = perpDist(list[i], list[0], list[end]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > epsilon) {
      const left = dp(list.slice(0, idx + 1));
      const right = dp(list.slice(idx));
      return left.slice(0, -1).concat(right);
    }
    return [list[0], list[end]];
  };

  // Split closed ring into two halves at the vertex farthest from open[0]
  let farIdx = 1;
  let farDist = -1;
  for (let i = 1; i < open.length; i++) {
    const d = Math.hypot(open[i][0] - open[0][0], open[i][1] - open[0][1]);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }

  const half1 = dp(open.slice(0, farIdx + 1));
  const half2 = dp(open.slice(farIdx).concat([open[0]]));
  const merged = half1.slice(0, -1).concat(half2);

  // Guarantee valid closed GeoJSON ring (at least 4 coords = 3 distinct vertices + closing vertex)
  if (merged.length < 4) {
    return open.concat([[open[0][0], open[0][1]]]);
  }
  const first = merged[0];
  const last = merged[merged.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    merged.push([first[0], first[1]]);
  }
  return merged;
}

// Exact pixel-edge (crack-boundary) contour tracing for extracting clean GeoJSON Polygon outer ring
function traceTerritoryPolygon(
  ownerIndex: Int16Array,
  targetIdx: number,
  width: number,
  height: number,
  dem: DEMGrid
): [number, number][] {
  const isOwned = (x: number, y: number) =>
    x >= 0 && x < width && y >= 0 && y < height && ownerIndex[y * width + x] === targetIdx;

  // Directed boundary edges along pixel corners (0..width, 0..height), keeping owned pixels on the right
  // Key = vx + vy * (width + 1)
  const stride = width + 1;
  const outEdges = new Map<number, number[]>();
  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const k0 = y0 * stride + x0;
    const k1 = y1 * stride + x1;
    const list = outEdges.get(k0);
    if (list) list.push(k1);
    else outEdges.set(k0, [k1]);
  };

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (ownerIndex[rowOff + x] !== targetIdx) continue;
      if (!isOwned(x, y - 1)) addEdge(x, y, x + 1, y); // top: rightwards
      if (!isOwned(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1); // right: downwards
      if (!isOwned(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1); // bottom: leftwards
      if (!isOwned(x - 1, y)) addEdge(x, y + 1, x, y); // left: upwards
    }
  }

  if (outEdges.size === 0) return [];

  // Trace all closed loops and select the outer boundary with largest positive area (clockwise in image space = CCW in lon/lat)
  let bestLoop: [number, number][] = [];
  let bestArea = 0;

  while (outEdges.size > 0) {
    const firstEntry = outEdges.entries().next().value as [number, number[]] | undefined;
    if (!firstEntry) break;
    const startKey = firstEntry[0];
    const loopKeys: number[] = [startKey];

    let prevKey = -1;
    let currKey = startKey;
    const maxLoopSteps = width * height * 2;

    for (let step = 0; step < maxLoopSteps; step++) {
      const nextList = outEdges.get(currKey);
      if (!nextList || nextList.length === 0) break;

      let chosenIdx = 0;
      if (nextList.length > 1 && prevKey !== -1) {
        // Saddle corner: prefer right-most turn in image coords to stay on outer contour without crossing
        const px = prevKey % stride;
        const py = Math.floor(prevKey / stride);
        const cx = currKey % stride;
        const cy = Math.floor(currKey / stride);
        const inDx = cx - px;
        const inDy = cy - py;
        // Right turn vector in image coords (y-down) is (-inDy, inDx)
        const rDx = -inDy;
        const rDy = inDx;
        for (let i = 0; i < nextList.length; i++) {
          const nx = nextList[i] % stride;
          const ny = Math.floor(nextList[i] / stride);
          if (nx - cx === rDx && ny - cy === rDy) {
            chosenIdx = i;
            break;
          }
        }
      }

      const nextKey = nextList.splice(chosenIdx, 1)[0];
      if (nextList.length === 0) outEdges.delete(currKey);

      prevKey = currKey;
      currKey = nextKey;
      loopKeys.push(currKey);
      if (currKey === startKey) break;
    }

    if (loopKeys.length >= 4 && loopKeys[0] === loopKeys[loopKeys.length - 1]) {
      // Signed shoelace area in pixel-corner space (positive = clockwise outer ring in y-down image coords)
      let area2 = 0;
      const pts: [number, number][] = [];
      for (let i = 0; i < loopKeys.length - 1; i++) {
        const x1 = loopKeys[i] % stride;
        const y1 = Math.floor(loopKeys[i] / stride);
        const x2 = loopKeys[i + 1] % stride;
        const y2 = Math.floor(loopKeys[i + 1] / stride);
        area2 += x1 * y2 - x2 * y1;
        // Map pixel-corner (x1, y1) centered on pixel grid to geographic [lon, lat]
        const [lon, lat] = gridToLonLat(
          Math.max(0, Math.min(width - 1, x1 - 0.5)),
          Math.max(0, Math.min(height - 1, y1 - 0.5)),
          width,
          height,
          dem.bounds
        );
        pts.push([Number(lon.toFixed(4)), Number(lat.toFixed(4))]);
      }
      const signedArea = area2 * 0.5;
      if (signedArea > bestArea) {
        bestArea = signedArea;
        pts.push([pts[0][0], pts[0][1]]);
        bestLoop = pts;
      }
    }
  }

  if (bestLoop.length < 4) return [];
  return simplifyRing(bestLoop, 0.055);
}

export function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const WATERWAY_HEAT_RGB: [number, number, number] = [44, 174, 240];
export const WATERWAY_HEX = '#38BDF8';

/**
 * Single source of truth for land traversal resistance at any DEM pixel.
 * 1.0 = flat alluvial plain; ~2.5-4.0 = foothills/pass; 5.0+ = steep ridge/cliff.
 */
export function evaluateLandTraversalCost(
  elev: number,
  slopeVal: number,
  mtnNorm: number,
  config: VoronoiConfig
): number {
  const elevFactor = elev > 1350 ? ((elev - 1350) / 1350) * 1.55 : 0;
  const slopePenalty = slopeVal * config.slopeWeight;
  const mountainPenalty = mtnNorm * mtnNorm * config.mountainPenalty;
  return 1.0 + slopePenalty + mountainPenalty + elevFactor;
}

/**
 * Sample high-resolution (720x564 when real SRTM is loaded) terrain cost at geographic [lon, lat].
 */
export function sampleHDTraversalCostAt(
  dem: DEMGrid,
  config: VoronoiConfig,
  lon: number,
  lat: number,
  options?: { includeRiverCrossingPenalty?: boolean; riverPenaltyScale?: number }
): { cost: number; isLand: boolean; isRiver: boolean; elev: number } {
  const includeRiver = options?.includeRiverCrossingPenalty ?? false;
  const riverScale = options?.riverPenaltyScale ?? 0.55;

  if (dem.hdVisual) {
    const hd = dem.hdVisual;
    const [hx, hy] = lonLatToGrid(lon, lat, hd.width, hd.height, dem.bounds);
    const ix = Math.max(0, Math.min(hd.width - 1, Math.round(hx)));
    const iy = Math.max(0, Math.min(hd.height - 1, Math.round(hy)));
    const idx = iy * hd.width + ix;
    const land = hd.isLand[idx] === 1;
    const elev = hd.elevation[idx];
    const river = hd.isRiver[idx] === 1;
    if (!land) return { cost: 9999, isLand: false, isRiver: false, elev };
    let cost = evaluateLandTraversalCost(
      elev,
      hd.slope[idx],
      hd.isMountainBarrier[idx] / 255,
      config
    );
    if (includeRiver && river) {
      const wb = getWaterbodyKindAtLonLat(lon, lat, config.usePaleoGeography);
      if (wb === 'lake') cost = Math.max(cost + 5.8, 7.5);
      else if (wb === 'marsh') cost += Math.max(3.6, config.riverPenalty * 1.15);
      else cost += config.riverPenalty * riverScale;
    }
    return { cost, isLand: true, isRiver: river, elev };
  }

  const [gx, gy] = lonLatToGrid(lon, lat, dem.width, dem.height, dem.bounds);
  const ix = Math.max(0, Math.min(dem.width - 1, Math.round(gx)));
  const iy = Math.max(0, Math.min(dem.height - 1, Math.round(gy)));
  const idx = iy * dem.width + ix;
  const land = dem.isLand[idx] === 1;
  const elev = dem.elevation[idx];
  const river = dem.isRiver[idx] === 1;
  if (!land) return { cost: 9999, isLand: false, isRiver: false, elev };
  let cost = evaluateLandTraversalCost(
    elev,
    dem.slope[idx],
    dem.isMountainBarrier[idx] / 255,
    config
  );
  if (includeRiver && river) {
    const wb = getWaterbodyKindAtLonLat(lon, lat, config.usePaleoGeography);
    if (wb === 'lake') cost = Math.max(cost + 5.8, 7.5);
    else if (wb === 'marsh') cost += Math.max(3.6, config.riverPenalty * 1.15);
    else cost += config.riverPenalty * riverScale;
  }
  return { cost, isLand: true, isRiver: river, elev };
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

/**
 * Standardized Traffic-Heatmap Color Scale (shared 1:1 by both the 720x564 Cost Heatmap and Road Segments):
 * Green (畅通平原) -> Yellow-Green (微丘) -> Amber Yellow (丘陵/渡口) -> Orange (峻岭) -> Vivid Red (险峻绝壁)
 */
export function costToTrafficRgb(
  cost: number,
  variant: 'raster' | 'route' = 'raster'
): [number, number, number] {
  if (cost > 500) return [12, 24, 40];

  const stops: [number, [number, number, number]][] =
    variant === 'route'
      ? [
          [1.0, [34, 197, 94]],   // 畅通翠绿 (#22C55E)
          [1.65, [132, 204, 22]], // 平缓黄绿 (#84CC16)
          [2.65, [250, 204, 21]], // 丘陵琥珀黄 (#FACC15)
          [3.9, [249, 115, 22]],  // 峻岭橙红 (#F97316)
          [5.6, [239, 68, 68]],   // 险峻猩红 (#EF4444)
        ]
      : [
          [1.0, [26, 134, 82]],   // 深翠绿（叠合山影后极清晰）
          [1.7, [104, 168, 52]],  // 黄绿
          [2.75, [218, 176, 42]], // 琥珀黄
          [4.2, [224, 102, 34]],  // 橙红
          [6.4, [206, 42, 46]],   // 猩红绝壁
        ];

  if (cost <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [c0, rgb0] = stops[i];
    const [c1, rgb1] = stops[i + 1];
    if (cost <= c1) {
      return lerpRgb(rgb0, rgb1, (cost - c0) / (c1 - c0));
    }
  }
  return stops[stops.length - 1][1];
}

export function costToRouteHex(cost: number): string {
  const [r, g, b] = costToTrafficRgb(cost, 'route');
  return `rgb(${r},${g},${b})`;
}

export function getCostDifficultyLabel(cost: number, isLand: boolean, isRiver: boolean): {
  label: string;
  colorClass: string;
} {
  if (!isLand) return { label: '海域', colorClass: 'text-[#64748B]' };
  if (isRiver) return { label: '水路通道', colorClass: 'text-[#38BDF8]' };
  if (cost < 1.9) return { label: '畅通平途', colorClass: 'text-[#4ADE80]' };
  if (cost < 3.5) return { label: '丘陵缓阻', colorClass: 'text-[#FACC15]' };
  return { label: '险峻难行', colorClass: 'text-[#F87171]' };
}

function chaikinSmooth(pts: [number, number][], iterations = 2): [number, number][] {
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    if (cur.length < 3) return cur;
    const next: [number, number][] = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i];
      const b = cur[i + 1];
      next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

function snapLandCell(dem: DEMGrid, gx: number, gy: number): [number, number] {
  const { width, height, isLand } = dem;
  const sx = Math.max(0, Math.min(width - 1, Math.round(gx)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(gy)));
  if (isLand[sy * width + sx]) return [sx, sy];
  for (let r = 1; r <= 6; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = sx + dx;
        const ny = sy + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && isLand[ny * width + nx]) {
          return [nx, ny];
        }
      }
    }
  }
  return [sx, sy];
}

// Cached exact pixel distance to active vector river centerlines (eliminates left/right bank braiding!)
const riverCenterDistCache = new WeakMap<DEMGrid, { paleo: Float32Array | null; modern: Float32Array | null }>();

function getRiverCenterDistField(dem: DEMGrid, usePaleoGeography: boolean): Float32Array {
  let entry = riverCenterDistCache.get(dem);
  if (!entry) {
    entry = { paleo: null, modern: null };
    riverCenterDistCache.set(dem, entry);
  }
  const existing = usePaleoGeography ? entry.paleo : entry.modern;
  if (existing) return existing;

  const { width, height, bounds } = dem;
  const distField = new Float32Array(width * height);
  distField.fill(99);

  const rivers = getActiveRivers(usePaleoGeography);
  const pad = 3;
  for (const rv of rivers) {
    const pts = rv.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = lonLatToGrid(pts[i][0], pts[i][1], width, height, bounds);
      const [x1, y1] = lonLatToGrid(pts[i + 1][0], pts[i + 1][1], width, height, bounds);
      const minX = Math.max(0, Math.floor(Math.min(x0, x1)) - pad);
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1)) + pad);
      const minY = Math.max(0, Math.floor(Math.min(y0, y1)) - pad);
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1)) + pad);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;

      for (let py = minY; py <= maxY; py++) {
        const row = py * width;
        for (let px = minX; px <= maxX; px++) {
          let t = lenSq > 1e-6 ? ((px - x0) * dx + (py - y0) * dy) / lenSq : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const cx = x0 + t * dx;
          const cy = y0 + t * dy;
          const d = Math.hypot(px - cx, py - cy);
          if (d < distField[row + px]) {
            distField[row + px] = d;
          }
        }
      }
    }
  }

  if (usePaleoGeography) entry.paleo = distField;
  else entry.modern = distField;
  return distField;
}

// Precomputed bounding boxes for fast waterbody (lake vs marsh) lookups
interface WaterbodyBBox {
  kind: 'lake' | 'marsh';
  paleoOnly: boolean;
  polygon: [number, number][];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

const WATERBODY_BBOXES: WaterbodyBBox[] = MARSH_ZONES.map((m) => {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lo, la] of m.polygon) {
    if (lo < minLon) minLon = lo;
    if (lo > maxLon) maxLon = lo;
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
  }
  return {
    kind: m.kind,
    paleoOnly: m.paleoOnly,
    polygon: m.polygon,
    minLon,
    maxLon,
    minLat,
    maxLat,
  };
});

export function getWaterbodyKindAtLonLat(
  lon: number,
  lat: number,
  usePaleoGeography: boolean
): 'lake' | 'marsh' | null {
  let foundMarsh = false;
  for (let i = 0; i < WATERBODY_BBOXES.length; i++) {
    const wb = WATERBODY_BBOXES[i];
    if (wb.paleoOnly && !usePaleoGeography) continue;
    if (lon < wb.minLon || lon > wb.maxLon || lat < wb.minLat || lat > wb.maxLat) continue;
    if (pointInLonLatPolygon(lon, lat, wb.polygon)) {
      if (wb.kind === 'lake') return 'lake';
      foundMarsh = true;
    }
  }
  return foundMarsh ? 'marsh' : null;
}

// Cached per-DEM waterbody barrier grid for land A* routing:
// 0 = normal land/river, 1 = marsh interior, 2 = open lake interior,
// 3 = 1-cell lake shoreline margin, 4 = 1-cell marsh perimeter margin.
const waterbodyKindCache = new WeakMap<DEMGrid, { paleo: Uint8Array | null; modern: Uint8Array | null }>();

function getWaterbodyKindField(dem: DEMGrid, usePaleoGeography: boolean): Uint8Array {
  let entry = waterbodyKindCache.get(dem);
  if (!entry) {
    entry = { paleo: null, modern: null };
    waterbodyKindCache.set(dem, entry);
  }
  const existing = usePaleoGeography ? entry.paleo : entry.modern;
  if (existing) return existing;

  const { width, height, bounds } = dem;
  const field = new Uint8Array(width * height);

  for (let i = 0; i < WATERBODY_BBOXES.length; i++) {
    const wb = WATERBODY_BBOXES[i];
    if (wb.paleoOnly && !usePaleoGeography) continue;
    const [gx0, gy1] = lonLatToGrid(wb.minLon, wb.minLat, width, height, bounds);
    const [gx1, gy0] = lonLatToGrid(wb.maxLon, wb.maxLat, width, height, bounds);
    const minX = Math.max(0, Math.floor(Math.min(gx0, gx1)) - 1);
    const maxX = Math.min(width - 1, Math.ceil(Math.max(gx0, gx1)) + 1);
    const minY = Math.max(0, Math.floor(Math.min(gy0, gy1)) - 1);
    const maxY = Math.min(height - 1, Math.ceil(Math.max(gy0, gy1)) + 1);
    const code = wb.kind === 'lake' ? 2 : 1;

    for (let py = minY; py <= maxY; py++) {
      const row = py * width;
      for (let px = minX; px <= maxX; px++) {
        const [lon, lat] = gridToLonLat(px, py, width, height, bounds);
        if (pointInLonLatPolygon(lon, lat, wb.polygon)) {
          if (code > field[row + px]) {
            field[row + px] = code;
          }
        }
      }
    }
  }

  // Dilate 1-cell shoreline rim around lakes (code=3) and marshes (code=4) so land routes
  // hug dry outer shorelines cleanly without Chaikin smoothing slicing across coves/wetlands.
  for (let py = 0; py < height; py++) {
    const row = py * width;
    for (let px = 0; px < width; px++) {
      const idx = row + px;
      if (field[idx] !== 0) continue;
      let nearLake = false;
      let nearMarsh = false;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        const nRow = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = px + dx;
          if (nx < 0 || nx >= width) continue;
          const v = field[nRow + nx];
          if (v === 2) nearLake = true;
          else if (v === 1) nearMarsh = true;
        }
      }
      if (nearLake) field[idx] = 3;
      else if (nearMarsh) field[idx] = 4;
    }
  }

  if (usePaleoGeography) entry.paleo = field;
  else entry.modern = field;
  return field;
}

// Reusable generation-stamped scratch pool for A* routing (eliminates ~110MB/call TypedArray churn!)
interface AStarScratch {
  total: number;
  gScore: Float64Array;
  parent: Int32Array;
  gStamp: Uint32Array;
  closedStamp: Uint32Array;
  stamp: number;
  heap: MinHeap;
}

let sharedAStarScratch: AStarScratch | null = null;

function acquireAStarScratch(total: number): AStarScratch {
  if (!sharedAStarScratch || sharedAStarScratch.total !== total) {
    sharedAStarScratch = {
      total,
      gScore: new Float64Array(total),
      parent: new Int32Array(total),
      gStamp: new Uint32Array(total),
      closedStamp: new Uint32Array(total),
      stamp: 0,
      heap: new MinHeap(4096),
    };
  }
  const s = sharedAStarScratch;
  s.stamp++;
  if (s.stamp >= 0xfffffffe) {
    s.gStamp.fill(0);
    s.closedStamp.fill(0);
    s.stamp = 1;
  }
  s.heap.clear();
  return s;
}

// Reusable corridor scratch for multi-chokepoint routes (avoids per-route Uint8Array allocation)
let sharedCorridorBuf: Uint8Array | null = null;

function acquireCorridorBuffer(total: number): Uint8Array {
  if (!sharedCorridorBuf || sharedCorridorBuf.length !== total) {
    sharedCorridorBuf = new Uint8Array(total);
  } else {
    sharedCorridorBuf.fill(0);
  }
  return sharedCorridorBuf;
}

// Bounded per-DEM cache for individual computed routes (dragging 1 city only recomputes its 2-6 incident routes)
const routePathCacheByDem = new WeakMap<DEMGrid, Map<string, [number, number][]>>();
const MAX_CACHED_ROUTE_PATHS = 420;

// 8-directional terrain-aware A* least-cost path between two geo points on the real SRTM DEM
interface SegmentAStarOptions {
  /** Softly penalized grid indices from prior segments so leaving a chokepoint never backtracks into itself */
  visitedCorridor?: Uint8Array;
}

/**
 * Runs 8-directional terrain A* on the DEM grid and returns the raw grid pixel indices (from start to end).
 * Separating pixel routing from polyline simplification lets multi-chokepoint routes:
 *  1) apply a soft anti-backtracking corridor penalty across segments (eliminating junction hairpin/pretzel loops),
 *  2) simplify & smooth the entire route in one unified direction-symmetric pass.
 */
function findTerrainSegmentPixels(
  fromLon: number,
  fromLat: number,
  toLon: number,
  toLat: number,
  routeType: RouteType,
  dem: DEMGrid,
  config: VoronoiConfig,
  opts?: SegmentAStarOptions
): number[] | null {
  const { width, height, isLand, elevation, slope, isRiver, isMountainBarrier } = dem;
  const total = width * height;
  const riverCenterDist = getRiverCenterDistField(dem, config.usePaleoGeography);
  const waterbodyKind =
    routeType === 'river_way' ? null : getWaterbodyKindField(dem, config.usePaleoGeography);

  const [gx0, gy0] = lonLatToGrid(fromLon, fromLat, width, height, dem.bounds);
  const [gx1, gy1] = lonLatToGrid(toLon, toLat, width, height, dem.bounds);
  const [sx, sy] = snapLandCell(dem, gx0, gy0);
  const [ex, ey] = snapLandCell(dem, gx1, gy1);

  if (sx === ex && sy === ey) {
    return [sy * width + sx];
  }

  const startIdx = sy * width + sx;
  const endIdx = ey * width + ex;

  const scratch = acquireAStarScratch(total);
  const { gScore, parent, gStamp, closedStamp, stamp, heap } = scratch;
  const visitedCorridor = opts?.visitedCorridor;

  const cellCost = (idx: number): number => {
    if (!isLand[idx]) {
      return routeType === 'river_way' ? 5.5 : 80;
    }
    const s = slope[idx];
    const m = isMountainBarrier[idx] / 255;
    const e = elevation[idx];
    const centerD = riverCenterDist ? riverCenterDist[idx] : 99;

    if (routeType === 'river_way') {
      // Pin strictly onto 1-pixel vector river centerlines so shared waterways never weave/cross
      if (centerD <= 2.2) return 0.10 + centerD * 0.35;
      if (isRiver[idx]) return 0.24;
      const elevPen = e > 700 ? ((e - 700) / 600) * 3.5 : 0;
      return 2.4 + s * 9.5 + m * m * 18.0 + elevPen;
    }

    // Open lakes (太湖/洞庭/彭蠡/巢湖/山阴古泽) are impassable to land roads (forces shoreline detour);
    // Ancient marshes (云梦泽/大野泽/大陆泽/荥泽) impose severe muddy-bog impedance (forces dry-rim routing).
    const wb = waterbodyKind ? waterbodyKind[idx] : 0;
    if (wb === 2) {
      return 95.0;
    }

    const waterbodyPen =
      wb === 1
        ? routeType === 'official_road'
          ? 38.0
          : 22.0
        : wb === 3
          ? routeType === 'official_road'
            ? 3.8
            : 2.4
          : wb === 4
            ? routeType === 'official_road'
              ? 2.2
              : 1.2
            : 0;

    // Meaningful river-crossing barrier on the centerline so land roads hug ONE riverbank
    // cleanly instead of hopping back-and-forth across meanders/valleys (zero land×water braiding),
    // while still permitting a single clean crossing whenever endpoints lie on opposite banks.
    const riverCrossingPen =
      centerD <= 1.25
        ? routeType === 'official_road'
          ? 9.6 + config.riverPenalty * 1.0
          : 5.8 + config.riverPenalty * 0.7
        : centerD <= 2.1
          ? routeType === 'official_road'
            ? 2.6
            : 1.7
          : isRiver[idx] && wb === 0
            ? 2.6
            : 0;

    const elevPen = e > 1100 ? ((e - 1100) / 900) * 2.2 : 0;
    let base: number;
    if (routeType === 'mountain_trail') {
      base =
        1.0 +
        s * (3.5 + config.slopeWeight * 0.65) +
        m * m * (4.5 + config.mountainPenalty * 0.9) +
        elevPen +
        riverCrossingPen +
        waterbodyPen;
    } else {
      base =
        1.0 +
        s * (4.5 + config.slopeWeight * 0.85) +
        m * m * (6.5 + config.mountainPenalty * 1.15) +
        elevPen +
        riverCrossingPen +
        waterbodyPen;
    }

    // Softly repel subsequent chokepoint segments from retracing earlier segments (prevents U-turn loops)
    if (visitedCorridor && visitedCorridor[idx]) {
      base *= visitedCorridor[idx] === 2 ? 5.2 : 2.6;
    }
    return base;
  };

  // Admissible heuristic scale (minimum possible step cost)
  const hScale = routeType === 'river_way' ? 0.10 : 0.92;
  const heuristic = (x: number, y: number): number => {
    const dx = (x - ex) * 0.85;
    const dy = y - ey;
    return Math.hypot(dx, dy) * hScale;
  };

  gScore[startIdx] = 0;
  gStamp[startIdx] = stamp;
  parent[startIdx] = -1;
  heap.push(heuristic(sx, sy), startIdx);

  const nDx = [1, -1, 0, 0, 1, -1, 1, -1];
  const nDy = [0, 0, 1, -1, 1, 1, -1, -1];
  const stepLen = [0.85, 0.85, 1.0, 1.0, 1.31, 1.31, 1.31, 1.31];

  let reached = false;
  let expansions = 0;
  const maxExpansions = 26000;

  while (heap.size > 0 && expansions < maxExpansions) {
    const cur = heap.popVal();
    if (closedStamp[cur] === stamp) continue;
    if (cur === endIdx) {
      reached = true;
      break;
    }
    closedStamp[cur] = stamp;
    expansions++;

    const cx = cur % width;
    const cy = (cur - cx) / width;
    const curCost = cellCost(cur);
    const curG = gScore[cur];

    for (let k = 0; k < 8; k++) {
      const nx = cx + nDx[k];
      const ny = cy + nDy[k];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (closedStamp[ni] === stamp) continue;

      const edgeCost = ((curCost + cellCost(ni)) * 0.5) * stepLen[k];
      const tentativeG = curG + edgeCost;
      if (gStamp[ni] !== stamp || tentativeG < gScore[ni]) {
        gScore[ni] = tentativeG;
        gStamp[ni] = stamp;
        parent[ni] = cur;
        heap.push(tentativeG + heuristic(nx, ny), ni);
      }
    }
  }

  if (!reached) return null;

  const indices: number[] = [];
  let trace = endIdx;
  while (trace !== -1) {
    indices.push(trace);
    if (trace === startIdx) break;
    trace = gStamp[trace] === stamp ? parent[trace] : -1;
  }
  indices.reverse();
  return indices;
}

function segmentsProperlyIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number]
): boolean {
  const ccw = (p1: [number, number], p2: [number, number], p3: [number, number]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(c, d, a);
  const d2 = ccw(c, d, b);
  const d3 = ccw(a, b, c);
  const d4 = ccw(a, b, d);
  return ((d1 > 1e-10 && d2 < -1e-10) || (d1 < -1e-10 && d2 > 1e-10)) &&
    ((d3 > 1e-10 && d4 < -1e-10) || (d3 < -1e-10 && d4 > 1e-10));
}

function segmentIntersectionPoint(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number]
): [number, number] | null {
  const rX = b[0] - a[0];
  const rY = b[1] - a[1];
  const sX = d[0] - c[0];
  const sY = d[1] - c[1];
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sY - (c[1] - a[1]) * sX) / denom;
  return [a[0] + t * rX, a[1] + t * rY];
}

/**
 * Untangles any residual self-intersection loop in a polyline while preserving pinned chokepoints.
 * If a loop does not contain a pinned chokepoint, excises the loop cleanly at the crossing point;
 * if it wraps around a chokepoint, re-routes cleanly through the chokepoint without crossing.
 */
function untangleSelfIntersections(
  pts: [number, number][],
  pinnedTargets: [number, number][]
): [number, number][] {
  let cur = pts.slice();
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    outer: for (let i = 0; i < cur.length - 3; i++) {
      for (let j = i + 2; j < cur.length - 1; j++) {
        if (!segmentsProperlyIntersect(cur[i], cur[i + 1], cur[j], cur[j + 1])) continue;
        // Check whether any pinned chokepoint lies inside the loop [i+1 .. j]
        let insidePin: [number, number] | null = null;
        for (const pin of pinnedTargets) {
          for (let k = i + 1; k <= j; k++) {
            if (Math.hypot(cur[k][0] - pin[0], cur[k][1] - pin[1]) < 0.03) {
              insidePin = pin;
              break;
            }
          }
          if (insidePin) break;
        }
        const xPt = segmentIntersectionPoint(cur[i], cur[i + 1], cur[j], cur[j + 1]);
        if (insidePin) {
          // Collapse the crossing pinch into a clean direct pass through the chokepoint
          cur = [...cur.slice(0, i + 1), insidePin, ...cur.slice(j + 1)];
        } else if (xPt) {
          cur = [...cur.slice(0, i + 1), xPt, ...cur.slice(j + 1)];
        } else {
          cur = [...cur.slice(0, i + 1), ...cur.slice(j + 1)];
        }
        changed = true;
        break outer;
      }
    }
    if (!changed) break;
  }
  return cur;
}

function simplifyAndSmoothCoords(
  coords: [number, number][],
  isWaterway: boolean,
  pinnedWaypoints: [number, number][]
): [number, number][] {
  if (coords.length <= 2) {
    return coords.map(([lo, la]) => [Number(lo.toFixed(4)), Number(la.toFixed(4))]);
  }

  // Direction-symmetric collinear compression: forward & reverse paths along any shared valley/river
  // yield bit-for-bit identical vertices, eliminating phase-mismatch braiding between adjacent routes!
  const isPinned = (pt: [number, number]) =>
    pinnedWaypoints.some((w) => Math.hypot(pt[0] - w[0], pt[1] - w[1]) < 1e-4);

  const collinear: [number, number][] = [coords[0]];
  for (let i = 1; i < coords.length - 1; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const c = coords[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) > 1e-7 || isPinned(b)) {
      collinear.push(b);
    }
  }
  collinear.push(coords[coords.length - 1]);

  // For land roads, also apply direction-symmetric Ramer-Douglas-Peucker to smooth pixel stair-steps
  // without introducing phase asymmetry between routes sharing a corridor.
  let simplified = collinear;
  if (!isWaterway && collinear.length > 3) {
    const rdp = (pts: [number, number][], eps: number): [number, number][] => {
      if (pts.length <= 2) return pts;
      const first = pts[0];
      const last = pts[pts.length - 1];
      const dx = last[0] - first[0];
      const dy = last[1] - first[1];
      const len = Math.hypot(dx, dy);
      let maxD = -1;
      let maxIdx = -1;
      for (let i = 1; i < pts.length - 1; i++) {
        if (isPinned(pts[i])) {
          maxD = Infinity;
          maxIdx = i;
          break;
        }
        const d =
          len > 1e-9
            ? Math.abs(dy * pts[i][0] - dx * pts[i][1] + last[0] * first[1] - last[1] * first[0]) / len
            : Math.hypot(pts[i][0] - first[0], pts[i][1] - first[1]);
        if (d > maxD) {
          maxD = d;
          maxIdx = i;
        }
      }
      if (maxD > eps && maxIdx > 0) {
        const left = rdp(pts.slice(0, maxIdx + 1), eps);
        const right = rdp(pts.slice(maxIdx), eps);
        return [...left.slice(0, -1), ...right];
      }
      return [first, last];
    };
    simplified = rdp(collinear, 0.045);
  }

  let smoothed = chaikinSmooth(simplified, 2);
  smoothed[0] = coords[0];
  smoothed[smoothed.length - 1] = coords[coords.length - 1];

  // Gently seat the closest smoothed vertex back onto each intermediate chokepoint so the road
  // visibly threads right through the pass diamond with a smooth tangent (no sharp V-kink).
  for (const pin of pinnedWaypoints) {
    let bestIdx = -1;
    let bestD = Infinity;
    for (let i = 1; i < smoothed.length - 1; i++) {
      const d = Math.hypot(smoothed[i][0] - pin[0], smoothed[i][1] - pin[1]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx > 0 && bestD < 0.09) {
      smoothed[bestIdx] = [pin[0], pin[1]];
    }
  }

  smoothed = untangleSelfIntersections(smoothed, pinnedWaypoints);
  return smoothed.map(([lo, la]) => [Number(lo.toFixed(4)), Number(la.toFixed(4))]);
}

/**
 * Computes the true terrain-following geographic path of a strategic route on the real DEM.
 * - Land routes sort multiple bound passes spatially along A->B, prevent chokepoint backtracking loops
 *   via a soft corridor penalty, and simplify/smooth in one unified symmetric pass.
 * - Waterways (river_way) are strictly determined by DEM + river centerlines and NEVER bent by fords (津渡).
 */
export function computeRoutePath(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  chokepointsById: Record<string, Chokepoint>,
  dem: DEMGrid,
  config: VoronoiConfig
): [number, number][] {
  const a = settlementsById[route.from] ?? chokepointsById[route.from];
  const b = settlementsById[route.to] ?? chokepointsById[route.to];
  if (!a || !b) return [];

  const midPasses: [number, number][] = [];
  if (route.routeType !== 'river_way') {
    const validPasses: Chokepoint[] = [];
    for (const cid of route.chokepointIds) {
      if (cid === route.from || cid === route.to) continue;
      const cp = chokepointsById[cid];
      if (cp && cp.kind !== 'river_ford') validPasses.push(cp);
    }
    // Sort multiple bound passes spatially along the A -> B chord so reverse binding order never causes 8-loops
    if (validPasses.length > 1) {
      const cosLat = Math.cos((((a.lat + b.lat) * 0.5) * Math.PI) / 180);
      const abx = (b.lon - a.lon) * cosLat;
      const aby = b.lat - a.lat;
      const abLenSq = abx * abx + aby * aby || 1;
      validPasses.sort((p1, p2) => {
        const t1 = ((p1.lon - a.lon) * cosLat * abx + (p1.lat - a.lat) * aby) / abLenSq;
        const t2 = ((p2.lon - a.lon) * cosLat * abx + (p2.lat - a.lat) * aby) / abLenSq;
        return t1 - t2;
      });
    }
    for (const cp of validPasses) {
      midPasses.push([cp.lon, cp.lat]);
    }
  }

  const waypoints: [number, number][] = [[a.lon, a.lat], ...midPasses, [b.lon, b.lat]];
  const { width, height } = dem;
  const visitedCorridor = waypoints.length > 2 ? acquireCorridorBuffer(width * height) : undefined;

  const rawCoords: [number, number][] = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [w0Lon, w0Lat] = waypoints[i];
    const [w1Lon, w1Lat] = waypoints[i + 1];
    const segPixels = findTerrainSegmentPixels(
      w0Lon,
      w0Lat,
      w1Lon,
      w1Lat,
      route.routeType,
      dem,
      config,
      visitedCorridor && i > 0 ? { visitedCorridor } : undefined
    );

    const segCoords: [number, number][] =
      segPixels && segPixels.length >= 2
        ? segPixels.map((idx) => {
            const tx = idx % width;
            const ty = (idx - tx) / width;
            return gridToLonLat(tx, ty, width, height, dem.bounds);
          })
        : [
            [w0Lon, w0Lat],
            [w1Lon, w1Lat],
          ];
    segCoords[0] = [w0Lon, w0Lat];
    segCoords[segCoords.length - 1] = [w1Lon, w1Lat];

    if (i === 0) {
      rawCoords.push(...segCoords);
    } else {
      rawCoords.push(...segCoords.slice(1));
    }

    // Mark traversed corridor cells (with 1-pixel halo) for subsequent segments, leaving a 2-pixel
    // clearance around the exit chokepoint itself so the next segment can depart smoothly.
    if (visitedCorridor && segPixels && i < waypoints.length - 2) {
      const endPx = segPixels[segPixels.length - 1];
      const endX = endPx % width;
      const endY = (endPx - endX) / width;
      for (const idx of segPixels) {
        const px = idx % width;
        const py = (idx - px) / width;
        if (Math.hypot(px - endX, py - endY) <= 2.4) continue;
        visitedCorridor[idx] = 2;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = px + dx;
            const ny = py + dy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            if (Math.hypot(nx - endX, ny - endY) <= 2.4) continue;
            const ni = ny * width + nx;
            if (visitedCorridor[ni] < 1) visitedCorridor[ni] = 1;
          }
        }
      }
    }
  }

  return simplifyAndSmoothCoords(rawCoords, route.routeType === 'river_way', midPasses);
}

export function computeAllRoutePaths(
  routes: RouteEdge[],
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  dem: DEMGrid,
  config: VoronoiConfig
): Record<string, [number, number][]> {
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const chokepointsById = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
  let cache = routePathCacheByDem.get(dem);
  if (!cache) {
    cache = new Map<string, [number, number][]>();
    routePathCacheByDem.set(dem, cache);
  }
  const cfgKey = `${config.usePaleoGeography ? 1 : 0}|${config.slopeWeight.toFixed(2)}|${config.mountainPenalty.toFixed(2)}|${config.riverPenalty.toFixed(2)}`;
  const result: Record<string, [number, number][]> = {};
  for (const r of routes) {
    const a = settlementsById[r.from] ?? chokepointsById[r.from];
    const b = settlementsById[r.to] ?? chokepointsById[r.to];
    if (!a || !b) {
      result[r.id] = [];
      continue;
    }
    let passSig = '';
    if (r.routeType !== 'river_way' && r.chokepointIds.length > 0) {
      const parts: string[] = [];
      for (const cid of r.chokepointIds) {
        if (cid === r.from || cid === r.to) continue;
        const cp = chokepointsById[cid];
        if (cp && cp.kind !== 'river_ford') {
          parts.push(`${cp.lon.toFixed(4)},${cp.lat.toFixed(4)}`);
        }
      }
      parts.sort();
      passSig = parts.join(';');
    }
    const cacheKey = `${r.routeType}|${a.lon.toFixed(4)},${a.lat.toFixed(4)}>${b.lon.toFixed(4)},${b.lat.toFixed(4)}|${passSig}|${cfgKey}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      result[r.id] = cached;
      continue;
    }
    const computed = computeRoutePath(r, settlementsById, chokepointsById, dem, config);
    if (cache.size >= MAX_CACHED_ROUTE_PATHS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(cacheKey, computed);
    result[r.id] = computed;
  }
  return result;
}

export const FORD_WATERWAY_LOCK_KM = 10;

export function closestPointOnLonLatPolyline(
  lon: number,
  lat: number,
  pts: [number, number][]
): { lon: number; lat: number; distKm: number } {
  if (!pts || pts.length === 0) return { lon, lat, distKm: Infinity };
  const cosLat = Math.cos((lat * Math.PI) / 180);
  if (pts.length === 1) {
    const d = Math.hypot((lon - pts[0][0]) * cosLat * 111.32, (lat - pts[0][1]) * 111.32);
    return { lon: pts[0][0], lat: pts[0][1], distKm: d };
  }
  let bestDist = Infinity;
  let bestLon = pts[0][0];
  let bestLat = pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const dx = (x2 - x1) * cosLat;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 1e-12 ? (((lon - x1) * cosLat) * dx + (lat - y1) * dy) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = x1 + (x2 - x1) * t;
    const py = y1 + (y2 - y1) * t;
    const dKm = Math.hypot((lon - px) * cosLat * 111.32, (lat - py) * 111.32);
    if (dKm < bestDist) {
      bestDist = dKm;
      bestLon = px;
      bestLat = py;
    }
  }
  return { lon: bestLon, lat: bestLat, distKm: bestDist };
}

/**
 * Projects a geographic coordinate onto the closest point across all waterway (river_way) polylines.
 * Used to constrain river_ford (津渡) sliding strictly along the connected waterway network.
 */
export function projectPointToWaterways(
  lon: number,
  lat: number,
  routes: RouteEdge[],
  routePaths: Record<string, [number, number][]> | undefined,
  maxDistKm = Infinity
): { lon: number; lat: number; distKm: number; routeId: string } | null {
  if (!routePaths) return null;
  let best: { lon: number; lat: number; distKm: number; routeId: string } | null = null;
  for (const r of routes) {
    if (r.routeType !== 'river_way') continue;
    const pts = routePaths[r.id];
    if (!pts || pts.length < 2) continue;
    const proj = closestPointOnLonLatPolyline(lon, lat, pts);
    if (proj.distKm <= maxDistKm && (!best || proj.distKm < best.distKm)) {
      best = { lon: proj.lon, lat: proj.lat, distKm: proj.distKm, routeId: r.id };
    }
  }
  return best;
}

/**
 * Returns every waterway (river_way) whose polyline passes through / sits under a river_ford (津渡).
 */
export function getLockedWaterwaysForFord(
  ford: Pick<Chokepoint, 'lon' | 'lat' | 'kind'>,
  routes: RouteEdge[],
  routePaths: Record<string, [number, number][]> | undefined,
  thresholdKm = FORD_WATERWAY_LOCK_KM
): RouteEdge[] {
  if (ford.kind !== 'river_ford' || !routePaths) return [];
  const matches: { route: RouteEdge; distKm: number }[] = [];
  for (const r of routes) {
    if (r.routeType !== 'river_way') continue;
    const pts = routePaths[r.id];
    if (!pts || pts.length < 2) continue;
    const proj = closestPointOnLonLatPolyline(ford.lon, ford.lat, pts);
    if (proj.distKm <= thresholdKm) {
      matches.push({ route: r, distKm: proj.distKm });
    }
  }
  matches.sort((a, b) => a.distKm - b.distKm);
  return matches.map((m) => m.route);
}

/**
 * Returns every river_ford (津渡) spatially locking a given waterway route.
 */
export function getFordsLockingWaterway(
  routeId: string,
  chokepoints: Chokepoint[],
  routePaths: Record<string, [number, number][]> | undefined,
  thresholdKm = FORD_WATERWAY_LOCK_KM
): Chokepoint[] {
  const pts = routePaths?.[routeId];
  if (!pts || pts.length < 2) return [];
  const matches: { cp: Chokepoint; distKm: number }[] = [];
  for (const cp of chokepoints) {
    if (cp.kind !== 'river_ford') continue;
    const proj = closestPointOnLonLatPolyline(cp.lon, cp.lat, pts);
    if (proj.distKm <= thresholdKm) {
      matches.push({ cp, distKm: proj.distKm });
    }
  }
  matches.sort((a, b) => a.distKm - b.distKm);
  return matches.map((m) => m.cp);
}

export interface WaterwayThalwegSample {
  valleyElev: number;
  gorgeRelief: number;
  avgMtn: number;
}

/**
 * Sample true river thalweg (minimum elevation in a 3x3 ~9km window so polylines never spike onto
 * riverside hills) plus canyon confinement relief (max - min) and mountain ridge barrier factor.
 */
export function sampleWaterwayThalwegAt(
  dem: DEMGrid,
  lon: number,
  lat: number
): WaterwayThalwegSample {
  const src = dem.hdVisual ?? dem;
  const [hx, hy] = lonLatToGrid(lon, lat, src.width, src.height, dem.bounds);
  const cx = Math.max(0, Math.min(src.width - 1, Math.round(hx)));
  const cy = Math.max(0, Math.min(src.height - 1, Math.round(hy)));

  let minE = Infinity;
  let maxE = -Infinity;
  let sumMtn = 0;
  let cnt = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= src.height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx;
      if (nx < 0 || nx >= src.width) continue;
      const idx = ny * src.width + nx;
      const e = Math.max(0, src.elevation[idx]);
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
      sumMtn += src.isMountainBarrier[idx] / 255;
      cnt++;
    }
  }

  const valleyElev = Number.isFinite(minE) ? minE : 0;
  const gorgeRelief = Number.isFinite(maxE) ? maxE - valleyElev : 0;
  const avgMtn = cnt > 0 ? sumMtn / cnt : 0;
  return { valleyElev, gorgeRelief, avgMtn };
}

/**
 * Pure hydro-geomorphic waterway navigation resistance (0.55x golden canal/delta -> 1.45x canyon rapids).
 */
export function evaluateWaterwayPointCost(
  thalweg: WaterwayThalwegSample,
  reachGradMPerKm: number
): number {
  const gradPen = Math.min(0.32, Math.max(0, reachGradMPerKm - 0.35) * 0.085);
  const gorgePen = Math.min(0.45, Math.max(0, thalweg.gorgeRelief - 140) / 1400);
  const ridgePen = thalweg.avgMtn * thalweg.avgMtn * 0.25;
  const headPen =
    thalweg.valleyElev > 220
      ? Math.min(0.18, ((thalweg.valleyElev - 220) / 700) * 0.18)
      : 0;
  return Number(Math.min(1.45, 0.55 + gradPen + gorgePen + ridgePen + headPen).toFixed(2));
}

/**
 * Compute DEM-derived per-segment navigation costs for a waterway polyline (one value per consecutive edge).
 */
export function computeWaterwaySegmentCosts(
  pathCoords: [number, number][],
  dem: DEMGrid
): { segmentCosts: number[]; avgSegmentCost: number } {
  if (pathCoords.length < 2) {
    return { segmentCosts: [], avgSegmentCost: 0.55 };
  }

  const cumKm: number[] = [0];
  let totalKm = 0;
  for (let i = 0; i < pathCoords.length - 1; i++) {
    totalKm += haversineKm(
      pathCoords[i][0],
      pathCoords[i][1],
      pathCoords[i + 1][0],
      pathCoords[i + 1][1]
    );
    cumKm.push(totalKm);
  }

  const segCount = pathCoords.length - 1;
  const midKm: number[] = new Array(segCount);
  const thalwegs: WaterwayThalwegSample[] = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const midLon = (pathCoords[i][0] + pathCoords[i + 1][0]) * 0.5;
    const midLat = (pathCoords[i][1] + pathCoords[i + 1][1]) * 0.5;
    midKm[i] = (cumKm[i] + cumKm[i + 1]) * 0.5;
    thalwegs[i] = sampleWaterwayThalwegAt(dem, midLon, midLat);
  }

  const segmentCosts: number[] = new Array(segCount);
  let sum = 0;
  for (let i = 0; i < segCount; i++) {
    // Expand reach window to ~20km total (+/-10km) for stable hydro gradient
    let lo = i;
    while (lo > 0 && midKm[i] - midKm[lo] < 10) lo--;
    let hi = i;
    while (hi < segCount - 1 && midKm[hi] - midKm[i] < 10) hi++;
    const reachKm = Math.max(10, midKm[hi] - midKm[lo]);
    const reachGrad = Math.abs(thalwegs[hi].valleyElev - thalwegs[lo].valleyElev) / reachKm;
    const c = evaluateWaterwayPointCost(thalwegs[i], reachGrad);
    segmentCosts[i] = c;
    sum += c;
  }

  return {
    segmentCosts,
    avgSegmentCost: Number((sum / Math.max(1, segCount)).toFixed(2)),
  };
}

export function computeRouteMetrics(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  dem: DEMGrid,
  config: VoronoiConfig,
  pathCoords?: [number, number][],
  chokepointsById?: Record<string, Chokepoint>
): {
  distanceKm: number;
  traversalIndex: number;
  effectiveCostKm: number;
  maxElevationM: number;
  maxSegmentCost: number;
  crossesMountain: boolean;
  crossesRiver: boolean;
  difficultyBreakdown: { smooth: number; moderate: number; hard: number };
} {
  const a = settlementsById[route.from] ?? chokepointsById?.[route.from];
  const b = settlementsById[route.to] ?? chokepointsById?.[route.to];
  const hasPath = Boolean(pathCoords && pathCoords.length >= 2);
  if ((!a || !b) && !hasPath) {
    return {
      distanceKm: 0,
      traversalIndex: 1,
      effectiveCostKm: 0,
      maxElevationM: 0,
      maxSegmentCost: 1,
      crossesMountain: false,
      crossesRiver: false,
      difficultyBreakdown: { smooth: 1, moderate: 0, hard: 0 },
    };
  }

  const pts: [number, number][] = hasPath
    ? pathCoords!
    : [
        [a!.lon, a!.lat],
        [b!.lon, b!.lat],
      ];

  // Dynamic DEM-derived hydro-geomorphic evaluation for waterways
  if (route.routeType === 'river_way') {
    const cumKm: number[] = [0];
    let totalDistKm = 0;
    for (let s = 0; s < pts.length - 1; s++) {
      totalDistKm += haversineKm(pts[s][0], pts[s][1], pts[s + 1][0], pts[s + 1][1]);
      cumKm.push(totalDistKm);
    }
    const denom = Math.max(1e-3, totalDistKm);
    const sampleCount = Math.max(8, Math.round(totalDistKm / 10) + 1);
    const wSamples: { d: number; th: WaterwayThalwegSample }[] = [];
    let segIdx = 0;
    for (let k = 0; k < sampleCount; k++) {
      const d = (k / (sampleCount - 1)) * totalDistKm;
      while (segIdx < pts.length - 2 && cumKm[segIdx + 1] < d) segIdx++;
      const segLen = Math.max(1e-6, cumKm[segIdx + 1] - cumKm[segIdx]);
      const t = Math.max(0, Math.min(1, (d - cumKm[segIdx]) / segLen));
      const lon = pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * t;
      const lat = pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * t;
      wSamples.push({ d, th: sampleWaterwayThalwegAt(dem, lon, lat) });
    }

    let weightedCostKm = 0;
    let maxElev = 0;
    let maxSegCost = 0.55;
    let rapidsHits = 0;
    let smoothKm = 0;
    let moderateKm = 0;
    let hardKm = 0;
    const stepKm = totalDistKm / sampleCount;

    for (let k = 0; k < sampleCount; k++) {
      const prev = wSamples[Math.max(0, k - 1)];
      const next = wSamples[Math.min(sampleCount - 1, k + 1)];
      const reachKm = Math.max(10, next.d - prev.d);
      const reachGrad = Math.abs(next.th.valleyElev - prev.th.valleyElev) / reachKm;
      const segCost = evaluateWaterwayPointCost(wSamples[k].th, reachGrad);

      if (wSamples[k].th.valleyElev > maxElev) maxElev = wSamples[k].th.valleyElev;
      if (segCost > maxSegCost) maxSegCost = segCost;
      if (segCost >= 0.92) rapidsHits++;

      if (segCost < 0.68) smoothKm += stepKm;
      else if (segCost < 0.92) moderateKm += stepKm;
      else hardKm += stepKm;

      weightedCostKm += stepKm * segCost;
    }

    const traversalIndex = weightedCostKm / denom;
    return {
      distanceKm: Math.round(totalDistKm),
      traversalIndex: Number(traversalIndex.toFixed(2)),
      effectiveCostKm: Math.round(weightedCostKm),
      maxElevationM: Math.round(maxElev),
      maxSegmentCost: Number(maxSegCost.toFixed(2)),
      crossesMountain: rapidsHits >= 2 || maxSegCost >= 1.15,
      crossesRiver: true,
      difficultyBreakdown: {
        smooth: Number((smoothKm / denom).toFixed(2)),
        moderate: Number((moderateKm / denom).toFixed(2)),
        hard: Number((hardKm / denom).toFixed(2)),
      },
    };
  }

  let totalDistKm = 0;
  let weightedCostKm = 0;
  let maxElev = 0;
  let maxSegCost = 1;
  let mtnHits = 0;
  let riverHits = 0;
  let smoothKm = 0;
  let moderateKm = 0;
  let hardKm = 0;

  for (let s = 0; s < pts.length - 1; s++) {
    const [lon1, lat1] = pts[s];
    const [lon2, lat2] = pts[s + 1];
    const segKm = haversineKm(lon1, lat1, lon2, lat2);
    totalDistKm += segKm;
    const subSteps = Math.max(1, Math.round(segKm / 10));
    const subKm = segKm / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const t = (i + 0.5) / subSteps;
      const lon = lon1 + (lon2 - lon1) * t;
      const lat = lat1 + (lat2 - lat1) * t;
      const sample = sampleHDTraversalCostAt(dem, config, lon, lat, {
        includeRiverCrossingPenalty: true,
        riverPenaltyScale: 0.45,
      });

      if (sample.elev > maxElev) maxElev = sample.elev;
      if (sample.isRiver) riverHits++;

      const segCost = sample.cost;
      if (segCost > maxSegCost) maxSegCost = segCost;
      if (segCost > 3.2) mtnHits++;

      if (segCost < 1.9) smoothKm += subKm;
      else if (segCost < 3.5) moderateKm += subKm;
      else hardKm += subKm;

      let stepMult = 1 + (segCost - 1) * 0.48;
      if (route.routeType === 'mountain_trail') stepMult *= 1.12;
      weightedCostKm += subKm * stepMult;
    }
  }

  const denom = Math.max(1e-3, totalDistKm);
  // Distance-weighted mean terrain resistance factor (1.00x = flat plain, >2.0x = rugged mountain)
  const traversalIndex = weightedCostKm / denom;

  return {
    distanceKm: Math.round(totalDistKm),
    traversalIndex: Number(traversalIndex.toFixed(2)),
    effectiveCostKm: Math.round(weightedCostKm),
    maxElevationM: Math.round(maxElev),
    maxSegmentCost: Number(maxSegCost.toFixed(1)),
    crossesMountain: mtnHits >= 2 || maxElev > 1150,
    crossesRiver: riverHits >= 1,
    difficultyBreakdown: {
      smooth: Number((smoothKm / denom).toFixed(2)),
      moderate: Number((moderateKm / denom).toFixed(2)),
      hard: Number((hardKm / denom).toFixed(2)),
    },
  };
}

export type RouteProfileLevel =
  | 'water_smooth'
  | 'water_moderate'
  | 'water_hard'
  | 'smooth'
  | 'moderate'
  | 'hard';

export interface RouteProfileSample {
  distKm: number;
  lon: number;
  lat: number;
  elevM: number;
  cost: number;
  isRiver: boolean;
  level: RouteProfileLevel;
}

export interface RouteProfileSpan {
  index: number;
  startKm: number;
  endKm: number;
  lengthKm: number;
  level: RouteProfileLevel;
  label: string;
  avgCost: number;
  maxCost: number;
  maxElevM: number;
  hasRiver: boolean;
  coords: [number, number][];
  midLon: number;
  midLat: number;
  midDistKm: number;
  midElevM: number;
}

export interface RouteProfileChokepoint {
  id: string;
  name: string;
  kind: 'mountain_pass' | 'river_ford';
  distKm: number;
  elevM: number;
}

export interface RouteProfileData {
  totalKm: number;
  minElevM: number;
  maxElevM: number;
  samples: RouteProfileSample[];
  spans: RouteProfileSpan[];
  chokepoints: RouteProfileChokepoint[];
}

export function getRouteLevelLabel(level: RouteProfileLevel, hasRiver: boolean): string {
  if (level === 'water_smooth') return '平缓水道';
  if (level === 'water_moderate') return '急流浅滩';
  if (level === 'water_hard') return '峡谷险滩';
  if (level === 'hard') return '崎岖险段';
  if (level === 'moderate') return hasRiver ? '丘陵涉水' : '丘陵缓阻';
  return hasRiver ? '平川涉水' : '平川坦途';
}

export function computeRouteProfile(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  chokepointsOnRoute: Chokepoint[],
  dem: DEMGrid,
  config: VoronoiConfig,
  pathCoords?: [number, number][],
  chokepointsById?: Record<string, Chokepoint>
): RouteProfileData {
  const a = settlementsById[route.from] ?? chokepointsById?.[route.from];
  const b = settlementsById[route.to] ?? chokepointsById?.[route.to];
  const hasPath = Boolean(pathCoords && pathCoords.length >= 2);
  if ((!a || !b) && !hasPath) {
    return { totalKm: 0, minElevM: 0, maxElevM: 0, samples: [], spans: [], chokepoints: [] };
  }

  const pts: [number, number][] = hasPath
    ? pathCoords!
    : [
        [a!.lon, a!.lat],
        [b!.lon, b!.lat],
      ];

  // Build cumulative distance along polyline vertices
  const cumKm: number[] = [0];
  let totalKm = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    totalKm += haversineKm(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    cumKm.push(totalKm);
  }
  if (totalKm <= 1e-3) {
    return { totalKm: 0, minElevM: 0, maxElevM: 0, samples: [], spans: [], chokepoints: [] };
  }

  const targetCount = Math.max(24, Math.min(84, Math.round(totalKm / 4.5) + 1));
  const samples: RouteProfileSample[] = [];
  let minElevM = Infinity;
  let maxElevM = -Infinity;

  const isWater = route.routeType === 'river_way';
  const rawPts: { d: number; lon: number; lat: number }[] = [];
  let segIdx = 0;
  for (let k = 0; k < targetCount; k++) {
    const d = (k / (targetCount - 1)) * totalKm;
    while (segIdx < pts.length - 2 && cumKm[segIdx + 1] < d) segIdx++;
    const segLen = Math.max(1e-6, cumKm[segIdx + 1] - cumKm[segIdx]);
    const t = Math.max(0, Math.min(1, (d - cumKm[segIdx]) / segLen));
    const lon = pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * t;
    const lat = pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * t;
    rawPts.push({ d, lon, lat });
  }

  if (isWater) {
    const thalwegs = rawPts.map((p) => sampleWaterwayThalwegAt(dem, p.lon, p.lat));
    for (let k = 0; k < targetCount; k++) {
      let lo = k;
      while (lo > 0 && rawPts[k].d - rawPts[lo].d < 10) lo--;
      let hi = k;
      while (hi < targetCount - 1 && rawPts[hi].d - rawPts[k].d < 10) hi++;
      const reachKm = Math.max(10, rawPts[hi].d - rawPts[lo].d);
      const reachGrad = Math.abs(thalwegs[hi].valleyElev - thalwegs[lo].valleyElev) / reachKm;
      const cost = evaluateWaterwayPointCost(thalwegs[k], reachGrad);
      const elevM = Math.max(0, Math.round(thalwegs[k].valleyElev));
      const level: RouteProfileLevel =
        cost < 0.68 ? 'water_smooth' : cost < 0.92 ? 'water_moderate' : 'water_hard';

      if (elevM < minElevM) minElevM = elevM;
      if (elevM > maxElevM) maxElevM = elevM;

      samples.push({
        distKm: Number(rawPts[k].d.toFixed(1)),
        lon: rawPts[k].lon,
        lat: rawPts[k].lat,
        elevM,
        cost,
        isRiver: true,
        level,
      });
    }
  } else {
    for (let k = 0; k < targetCount; k++) {
      const { d, lon, lat } = rawPts[k];
      const hit = sampleHDTraversalCostAt(dem, config, lon, lat, {
        includeRiverCrossingPenalty: true,
        riverPenaltyScale: 0.45,
      });
      const elevM = Math.max(0, Math.round(hit.elev));
      const cost = Number(Math.min(12, Math.max(1, hit.cost)).toFixed(2));
      const level: RouteProfileLevel =
        cost < 1.9 ? 'smooth' : cost < 3.5 ? 'moderate' : 'hard';

      if (elevM < minElevM) minElevM = elevM;
      if (elevM > maxElevM) maxElevM = elevM;

      samples.push({
        distKm: Number(d.toFixed(1)),
        lon,
        lat,
        elevM,
        cost,
        isRiver: hit.isRiver,
        level,
      });
    }
  }

  // Smooth isolated 1-sample classification flickers (unless hard bottleneck or land river crossing)
  const effectiveLevels: RouteProfileLevel[] = samples.map((s) => s.level);
  for (let i = 1; i < samples.length - 1; i++) {
    const prev = effectiveLevels[i - 1];
    const cur = effectiveLevels[i];
    const next = effectiveLevels[i + 1];
    if (
      prev === next &&
      cur !== prev &&
      cur !== 'hard' &&
      cur !== 'water_hard' &&
      (isWater || !samples[i].isRiver)
    ) {
      effectiveLevels[i] = prev;
    }
  }

  // Group into contiguous start-to-end narrative spans
  const spans: RouteProfileSpan[] = [];
  let spanStart = 0;
  while (spanStart < samples.length) {
    const lvl = effectiveLevels[spanStart];
    let spanEnd = spanStart;
    while (spanEnd + 1 < samples.length && effectiveLevels[spanEnd + 1] === lvl) {
      spanEnd++;
    }
    const coordEnd = Math.min(samples.length - 1, spanEnd + 1);
    const slice = samples.slice(spanStart, coordEnd + 1);
    const core = samples.slice(spanStart, spanEnd + 1);
    const startKm = slice[0].distKm;
    const endKm = slice[slice.length - 1].distKm;
    const avgCost = core.reduce((acc, s) => acc + s.cost, 0) / Math.max(1, core.length);
    const maxCost = core.reduce((acc, s) => Math.max(acc, s.cost), 0);
    const spanMaxElev = core.reduce((acc, s) => Math.max(acc, s.elevM), 0);
    const hasRiver = core.some((s) => s.isRiver);
    const midSample = core[Math.floor(core.length / 2)];

    spans.push({
      index: spans.length,
      startKm: Math.round(startKm),
      endKm: Math.round(endKm),
      lengthKm: Math.max(1, Math.round(endKm - startKm)),
      level: lvl,
      label: getRouteLevelLabel(lvl, hasRiver),
      avgCost: Number(avgCost.toFixed(2)),
      maxCost: Number(maxCost.toFixed(isWater ? 2 : 1)),
      maxElevM: spanMaxElev,
      hasRiver,
      coords: slice.map((s) => [s.lon, s.lat] as [number, number]),
      midLon: midSample.lon,
      midLat: midSample.lat,
      midDistKm: midSample.distKm,
      midElevM: midSample.elevM,
    });

    spanStart = spanEnd + 1;
  }

  // Project attached chokepoints / fords onto their nearest distance along the profile
  const projectedCps: RouteProfileChokepoint[] = chokepointsOnRoute
    .map((cp) => {
      let bestSample = samples[0];
      let bestD2 = Infinity;
      for (const s of samples) {
        const d2 = (s.lon - cp.lon) ** 2 + (s.lat - cp.lat) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestSample = s;
        }
      }
      return {
        id: cp.id,
        name: cp.name,
        kind: cp.kind,
        distKm: bestSample.distKm,
        elevM: bestSample.elevM,
      };
    })
    .sort((x, y) => x.distKm - y.distKm);

  return {
    totalKm: Math.round(totalKm),
    minElevM: Number.isFinite(minElevM) ? minElevM : 0,
    maxElevM: Number.isFinite(maxElevM) ? maxElevM : 0,
    samples,
    spans,
    chokepoints: projectedCps,
  };
}

interface VoronoiDijkstraScratch {
  total: number;
  heap: MinHeap;
  dist64: Float64Array;
  settled: Uint8Array;
}

let sharedVoronoiScratch: VoronoiDijkstraScratch | null = null;

function acquireVoronoiDijkstraScratch(total: number): VoronoiDijkstraScratch {
  if (!sharedVoronoiScratch || sharedVoronoiScratch.total !== total) {
    sharedVoronoiScratch = {
      total,
      heap: new MinHeap(total * 2),
      dist64: new Float64Array(total),
      settled: new Uint8Array(total),
    };
  }
  sharedVoronoiScratch.heap.clear();
  sharedVoronoiScratch.dist64.fill(Infinity);
  sharedVoronoiScratch.settled.fill(0);
  return sharedVoronoiScratch;
}

export function computeVoronoiTerritories(
  dem: DEMGrid,
  settlements: Settlement[],
  routes: RouteEdge[],
  config: VoronoiConfig
): VoronoiResult {
  const t0 = performance.now();
  const { width, height, isLand, elevation, slope, isRiver, isMountainBarrier } = dem;
  const total = width * height;

  const ownerIndex = new Int16Array(total);
  ownerIndex.fill(-1);
  const costField = new Float32Array(total);
  const distanceCost = new Float32Array(total);
  distanceCost.fill(Infinity);
  const borderMask = new Uint8Array(total);

  // 1. Build per-pixel traversal cost raster using the unified land traversal cost formula
  for (let i = 0; i < total; i++) {
    if (!isLand[i]) {
      costField[i] = 9999;
      continue;
    }
    const baseLand = evaluateLandTraversalCost(
      elevation[i],
      slope[i],
      isMountainBarrier[i] / 255,
      config
    );
    const riverPenalty = isRiver[i] ? config.riverPenalty : 0;
    costField[i] = baseLand + riverPenalty;
  }

  if (settlements.length > 0) {
    if (config.mode === 'euclidean') {
      // Pure Euclidean weighted Voronoi (for demonstrating why straight-line Voronoi cuts across Qinling/Taihang)
      const seeds = settlements.map((s) => {
        const [gx, gy] = lonLatToGrid(s.lon, s.lat, width, height, dem.bounds);
        return { gx, gy, weight: Math.max(0.4, s.voronoiWeight) };
      });

      // Latitude aspect correction (~cos 34°)
      const xScale = 0.83;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = y * width + x;
          if (!isLand[idx]) continue;
          let best = Infinity;
          let bestIdx = 0;
          for (let s = 0; s < seeds.length; s++) {
            const dx = (x - seeds[s].gx) * xScale;
            const dy = y - seeds[s].gy;
            const d = Math.hypot(dx, dy) / seeds[s].weight;
            if (d < best) {
              best = d;
              bestIdx = s;
            }
          }
          ownerIndex[idx] = bestIdx;
          distanceCost[idx] = best;
        }
      }
    } else {
      // Industry-standard Multi-Source Dijkstra Cost-Weighted Voronoi
      // Uses reusable scratch TypedArrays + strict settled mask to avoid multi-MB GC spikes during drag/slider edits
      const vScratch = acquireVoronoiDijkstraScratch(total);
      const { heap, dist64, settled } = vScratch;
      const seedWeights = new Float32Array(settlements.length);

      for (let s = 0; s < settlements.length; s++) {
        const st = settlements[s];
        seedWeights[s] = Math.max(0.45, st.voronoiWeight);
        const [gx, gy] = lonLatToGrid(st.lon, st.lat, width, height, dem.bounds);
        const sx = Math.max(0, Math.min(width - 1, Math.round(gx)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(gy)));
        const sIdx = sy * width + sx;
        if (isLand[sIdx]) {
          dist64[sIdx] = 0;
          ownerIndex[sIdx] = s;
          heap.push(0, sIdx);
        } else {
          // Snap slightly inland if placed right on coast
          let snapped = false;
          for (let r = 1; r <= 5 && !snapped; r++) {
            for (let dy = -r; dy <= r && !snapped; dy++) {
              for (let dx = -r; dx <= r && !snapped; dx++) {
                const nx = sx + dx;
                const ny = sy + dy;
                if (nx >= 0 && nx < width && ny >= 0 && ny < height && isLand[ny * width + nx]) {
                  const nIdx = ny * width + nx;
                  dist64[nIdx] = 0;
                  ownerIndex[nIdx] = s;
                  heap.push(0, nIdx);
                  snapped = true;
                }
              }
            }
          }
        }
      }

      // 8-directional neighbor offsets with aspect-adjusted step lengths
      const nDx = [1, -1, 0, 0, 1, -1, 1, -1];
      const nDy = [0, 0, 1, -1, 1, 1, -1, -1];
      const stepLen = [0.85, 0.85, 1.0, 1.0, 1.31, 1.31, 1.31, 1.31];

      while (heap.size > 0) {
        const { key: curDist, val: curIdx } = heap.pop();
        if (settled[curIdx]) continue;
        settled[curIdx] = 1;

        const owner = ownerIndex[curIdx];
        const invWeight = 1.0 / seedWeights[owner];
        const cx = curIdx % width;
        const cy = (curIdx - cx) / width;

        for (let k = 0; k < 8; k++) {
          const nx = cx + nDx[k];
          const ny = cy + nDy[k];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (!isLand[nIdx] || settled[nIdx]) continue;

          const edgeCost = ((costField[curIdx] + costField[nIdx]) * 0.5) * stepLen[k] * invWeight;
          const nextDist = curDist + edgeCost;
          if (nextDist < dist64[nIdx]) {
            dist64[nIdx] = nextDist;
            ownerIndex[nIdx] = owner;
            heap.push(nextDist, nIdx);
          }
        }
      }

      for (let i = 0; i < total; i++) {
        distanceCost[i] = dist64[i];
      }
    }
  }

  // 2. Compute border mask, GIS-standard territory geomorphology stats, and auto-detected border adjacencies
  // Cosine-latitude geodesic km² per grid pixel row (removes ~21% north-south distortion across 25.5°N–42°N)
  const dLonDeg = dem.bounds.lonMax - dem.bounds.lonMin;
  const dLatDeg = dem.bounds.latMax - dem.bounds.latMin;
  const kmPerPxY = (dLatDeg * 110.574) / height;
  const rowKm2 = new Float64Array(height);
  for (let y = 0; y < height; y++) {
    const latDeg = dem.bounds.latMax - ((y + 0.5) / height) * dLatDeg;
    const kmPerPxX = (dLonDeg * 111.32 * Math.cos((latDeg * Math.PI) / 180)) / width;
    rowKm2[y] = kmPerPxX * kmPerPxY;
  }

  // Paradox/SLG-style effective administrative reach cap (prevents edge cities from absorbing remote alpine/steppe wilderness)
  const effectiveCostCap = config.mode === 'euclidean' ? 24 : 32;
  const geo = dem.geomorphology;

  const rawPixelCounts = new Int32Array(settlements.length);
  const rawAreaKm2 = new Float64Array(settlements.length);
  const rawElevSums = new Float64Array(settlements.length);
  const rawElevMaxs = new Float32Array(settlements.length);

  // Area-weighted accumulators over effective habitable territory (elevation < 2800m & within admin reach)
  const effAreaKm2 = new Float64Array(settlements.length);
  const effElevAreaSum = new Float64Array(settlements.length);
  const effElevMaxs = new Float32Array(settlements.length);
  const effPlainArea = new Float64Array(settlements.length);
  const effHillArea = new Float64Array(settlements.length);
  const effMountainArea = new Float64Array(settlements.length);
  const effWaterArea = new Float64Array(settlements.length);
  const effTriArea = new Float64Array(settlements.length);
  const effCavalryArea = new Float64Array(settlements.length);
  const effFarmingArea = new Float64Array(settlements.length);
  const effCoastlineKm = new Float64Array(settlements.length);

  // Pair adjacency accumulators: key = "minIdx_maxIdx"
  const pairStats = new Map<
    string,
    { a: number; b: number; len: number; mtnHits: number; riverHits: number }
  >();

  for (let y = 0; y < height; y++) {
    const cellKm2 = rowKm2[y];
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const o = ownerIndex[idx];
      if (o < 0) continue;

      rawPixelCounts[o]++;
      rawAreaKm2[o] += cellKm2;
      const elev = elevation[idx];
      rawElevSums[o] += elev * cellKm2;
      if (elev > rawElevMaxs[o]) rawElevMaxs[o] = elev;

      // Accumulate effective habitable territory geomorphology & strategic suitability
      if (distanceCost[idx] <= effectiveCostCap) {
        if (geo) {
          effCoastlineKm[o] += geo.coastlineKm[idx];
          const hw = geo.habitableWeight[idx];
          if (hw > 0) {
            const wArea = cellKm2 * hw;
            effAreaKm2[o] += wArea;
            effElevAreaSum[o] += geo.habitableElevAvg[idx] * wArea;
            if (geo.habitableElevMax[idx] > effElevMaxs[o]) {
              effElevMaxs[o] = geo.habitableElevMax[idx];
            }
            effPlainArea[o] += geo.plainFrac[idx] * wArea;
            effHillArea[o] += geo.hillFrac[idx] * wArea;
            effMountainArea[o] += geo.mountainFrac[idx] * wArea;
            effWaterArea[o] += geo.waterFrac[idx] * wArea;
            effTriArea[o] += geo.triAvg[idx] * wArea;
            effCavalryArea[o] += geo.cavalryAvg[idx] * wArea;
            effFarmingArea[o] += geo.farmingAvg[idx] * wArea;
          }
        } else if (elev < 2800) {
          effAreaKm2[o] += cellKm2;
          effElevAreaSum[o] += elev * cellKm2;
          if (elev > effElevMaxs[o]) effElevMaxs[o] = elev;
          if (isRiver[idx]) effWaterArea[o] += cellKm2 * 0.25;
          const lf = isRiver[idx] ? 0.75 : 1.0;
          if (isMountainBarrier[idx] > 110) effMountainArea[o] += cellKm2 * lf;
          else if (slope[idx] > 0.16) effHillArea[o] += cellKm2 * lf;
          else effPlainArea[o] += cellKm2 * lf;
        }
      }

      // Check 4-neighbors for territory border & pair adjacency
      let isBorder = false;
      const checks = [
        [x + 1, y],
        [x, y + 1],
        [x - 1, y],
        [x, y - 1],
      ];
      for (const [nx, ny] of checks) {
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nOwner = ownerIndex[ny * width + nx];
        if (nOwner !== o) {
          isBorder = true;
          if (nOwner >= 0 && nOwner > o) {
            const key = `${o}_${nOwner}`;
            let rec = pairStats.get(key);
            if (!rec) {
              rec = { a: o, b: nOwner, len: 0, mtnHits: 0, riverHits: 0 };
              pairStats.set(key, rec);
            }
            rec.len++;
            if (isMountainBarrier[idx] > 95 || isMountainBarrier[ny * width + nx] > 95 || elev > 1250) {
              rec.mtnHits++;
            }
            if (isRiver[idx] || isRiver[ny * width + nx]) {
              rec.riverHits++;
            }
          }
        }
      }
      if (isBorder) borderMask[idx] = 1;
    }
  }

  // Exact vector polyline clipping of active rivers & canals onto each settlement's effective territory (~0.3ms)
  const effRiverKm = new Float64Array(settlements.length);
  const activeRivers = getActiveRivers(config.usePaleoGeography);
  for (let rIdx = 0; rIdx < activeRivers.length; rIdx++) {
    const pts = activeRivers[rIdx].points;
    for (let s = 0; s < pts.length - 1; s++) {
      const [lo0, la0] = pts[s];
      const [lo1, la1] = pts[s + 1];
      const midLat = (la0 + la1) * 0.5;
      const segKm = Math.hypot(
        (lo1 - lo0) * 111.32 * Math.cos((midLat * Math.PI) / 180),
        (la1 - la0) * 110.574
      );
      if (segKm <= 0) continue;
      const steps = Math.max(1, Math.ceil(segKm / 2.5));
      const stepKm = segKm / steps;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const lon = lo0 + (lo1 - lo0) * t;
        const lat = la0 + (la1 - la0) * t;
        const vx = Math.max(
          0,
          Math.min(width - 1, Math.round(((lon - dem.bounds.lonMin) / dLonDeg) * (width - 1)))
        );
        const vy = Math.max(
          0,
          Math.min(height - 1, Math.round(((dem.bounds.latMax - lat) / dLatDeg) * (height - 1)))
        );
        const vIdx = vy * width + vx;
        const o = ownerIndex[vIdx];
        if (o >= 0 && distanceCost[vIdx] <= effectiveCostCap) {
          effRiverKm[o] += stepKm;
        }
      }
    }
  }

  // Build dual-channel route lookups (direct 1-hop + 2-hop via pass/ford nodes) for territory adjacencies
  const settlementIdSet = new Set(settlements.map((s) => s.id));
  const landRouteLookup = new Map<string, { routeId: string; viaChokepointId?: string }>();
  const waterRouteLookup = new Map<string, string>();
  const landLinksByChokepoint = new Map<string, { settlementId: string; routeId: string }[]>();

  for (const r of routes) {
    if (r.routeType === 'river_way') {
      waterRouteLookup.set(`${r.from}|${r.to}`, r.id);
      waterRouteLookup.set(`${r.to}|${r.from}`, r.id);
      continue;
    }
    const fromIsCity = settlementIdSet.has(r.from);
    const toIsCity = settlementIdSet.has(r.to);
    if (fromIsCity && toIsCity) {
      landRouteLookup.set(`${r.from}|${r.to}`, { routeId: r.id });
      landRouteLookup.set(`${r.to}|${r.from}`, { routeId: r.id });
    } else if (fromIsCity && !toIsCity) {
      const list = landLinksByChokepoint.get(r.to) ?? [];
      list.push({ settlementId: r.from, routeId: r.id });
      landLinksByChokepoint.set(r.to, list);
    } else if (!fromIsCity && toIsCity) {
      const list = landLinksByChokepoint.get(r.from) ?? [];
      list.push({ settlementId: r.to, routeId: r.id });
      landLinksByChokepoint.set(r.from, list);
    }
  }

  for (const [cpId, links] of landLinksByChokepoint.entries()) {
    for (let i = 0; i < links.length; i++) {
      for (let j = i + 1; j < links.length; j++) {
        if (links[i].settlementId === links[j].settlementId) continue;
        const kAB = `${links[i].settlementId}|${links[j].settlementId}`;
        const kBA = `${links[j].settlementId}|${links[i].settlementId}`;
        if (!landRouteLookup.has(kAB)) {
          landRouteLookup.set(kAB, { routeId: links[i].routeId, viaChokepointId: cpId });
        }
        if (!landRouteLookup.has(kBA)) {
          landRouteLookup.set(kBA, { routeId: links[j].routeId, viaChokepointId: cpId });
        }
      }
    }
  }

  const adjByIdx: TerritoryAdjacency[][] = settlements.map(() => []);
  for (const rec of pairStats.values()) {
    if (rec.len < 2) continue;
    const mtnRatio = rec.mtnHits / rec.len;
    const riverRatio = rec.riverHits / rec.len;
    let borderType: BorderType = 'plain';
    if (mtnRatio >= 0.38) borderType = 'mountain_ridge';
    else if (riverRatio >= 0.25) borderType = 'river';

    const idA = settlements[rec.a].id;
    const idB = settlements[rec.b].id;
    const linkAB = landRouteLookup.get(`${idA}|${idB}`);
    const linkBA = landRouteLookup.get(`${idB}|${idA}`);
    const linkedWaterRouteId = waterRouteLookup.get(`${idA}|${idB}`);

    adjByIdx[rec.a].push({
      neighborId: idB,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId: linkAB?.routeId,
      viaChokepointId: linkAB?.viaChokepointId,
      linkedWaterRouteId,
    });
    adjByIdx[rec.b].push({
      neighborId: idA,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId: linkBA?.routeId,
      viaChokepointId: linkBA?.viaChokepointId,
      linkedWaterRouteId,
    });
  }

  // Largest-remainder rounding to 2 decimals so plain + hill + mountain + water always sums cleanly to 1.00
  const normalizeFourWay = (p: number, h: number, m: number, w: number) => {
    const totalW = p + h + m + w;
    if (totalW <= 0) return { plain: 0, hill: 0, mountain: 1, water: 0 };
    const raw = [(p / totalW) * 100, (h / totalW) * 100, (m / totalW) * 100, (w / totalW) * 100];
    const floors = raw.map((v) => Math.floor(v));
    let rem = 100 - floors.reduce((a, b) => a + b, 0);
    const order = raw
      .map((v, idx) => ({ idx, frac: v - floors[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < rem && k < order.length; k++) {
      floors[order[k].idx]++;
    }
    return {
      plain: Number((floors[0] / 100).toFixed(2)),
      hill: Number((floors[1] / 100).toFixed(2)),
      mountain: Number((floors[2] / 100).toFixed(2)),
      water: Number((floors[3] / 100).toFixed(2)),
    };
  };

  const statsById: Record<string, TerritoryStats> = {};
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    const hasEff = effAreaKm2[i] > 1;
    const areaKm2 = hasEff ? effAreaKm2[i] : rawAreaKm2[i];
    const avgElev = hasEff
      ? Math.round(effElevAreaSum[i] / effAreaKm2[i])
      : Math.round(rawElevSums[i] / Math.max(1, rawAreaKm2[i]));
    const maxElev = hasEff ? Math.round(effElevMaxs[i]) : Math.round(rawElevMaxs[i]);
    const terrainComposition = hasEff
      ? normalizeFourWay(effPlainArea[i], effHillArea[i], effMountainArea[i], effWaterArea[i])
      : { plain: 0, hill: 0, mountain: 1, water: 0 };

    const avgTriM = hasEff && geo ? Math.round(effTriArea[i] / effAreaKm2[i]) : 180;
    const defenseRuggedness = Math.min(
      100,
      Math.max(0, Math.round((Math.log1p(avgTriM / 20) / Math.log1p(340 / 20)) * 100))
    );
    const cavalrySuitability =
      hasEff && geo ? Math.min(100, Math.max(0, Math.round((effCavalryArea[i] / effAreaKm2[i]) * 100))) : 0;
    const farmingSuitability =
      hasEff && geo ? Math.min(100, Math.max(0, Math.round((effFarmingArea[i] / effAreaKm2[i]) * 100))) : 0;
    const navigableRiverKm = Math.round(effRiverKm[i]);
    const riverDensityPer1000Km2 = Number(((effRiverKm[i] / Math.max(1, areaKm2)) * 1000).toFixed(1));
    // Suppress 1-2px estuary sliver noise (<15km) so inland cities never falsely report as coastal
    const rawCoastKm = effCoastlineKm[i];
    const coastlineKm = rawCoastKm >= 15 ? Math.round(rawCoastKm) : 0;

    const polygonCoords = traceTerritoryPolygon(ownerIndex, i, width, height, dem);
    statsById[s.id] = {
      settlementId: s.id,
      pixelCount: Math.max(1, Math.round(areaKm2)), // Effective area weight for faction/region aggregates
      areaKm2Approx: Math.round(areaKm2),
      totalVoronoiAreaKm2: Math.round(rawAreaKm2[i]),
      avgElevationM: avgElev,
      maxElevationM: maxElev,
      terrainComposition,
      derivedMetrics: {
        cavalrySuitability,
        farmingSuitability,
        defenseRuggedness,
        avgTriM,
        navigableRiverKm,
        riverDensityPer1000Km2,
        coastlineKm,
        isCoastal: coastlineKm > 0,
      },
      polygonCoords,
      adjacencies: adjByIdx[i].sort((a, b) => b.borderLengthPx - a.borderLengthPx),
    };
  }

  return {
    width,
    height,
    ownerIndex,
    costField,
    distanceCost,
    borderMask,
    statsById,
    computeTimeMs: Number((performance.now() - t0).toFixed(1)),
  };
}

// ============================================================================
// NATURAL RIVER & LAKE/MARSH HYDROLOGY ANALYTICS (SRTM + GEODESIC)
// ============================================================================

export type RiverSlopeBand = 'low' | 'medium' | 'steep' | 'extreme';

/**
 * Continuous dark-cartography color ramp for objective river slope gradient (m/km):
 * 0.0 (sky cyan) -> 0.4 (teal) -> 1.1 (warm amber) -> 2.4 (orange) -> >=4.5 (coral red).
 */
export function gradientToSlopeHex(gradientMPerKm: number): string {
  const g = Math.max(0, Number.isFinite(gradientMPerKm) ? gradientMPerKm : 0);
  const stops: [number, [number, number, number]][] = [
    [0.0, [56, 189, 248]], // #38BDF8 sky cyan
    [0.4, [45, 212, 191]], // #2DD4BF teal
    [1.1, [251, 191, 36]], // #FBBF24 amber
    [2.4, [249, 115, 22]], // #F97316 orange
    [4.5, [239, 68, 68]], // #EF4444 coral red
  ];
  let rgb: [number, number, number] = stops[stops.length - 1][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [g0, c0] = stops[i];
    const [g1, c1] = stops[i + 1];
    if (g <= g1) {
      const t = Math.max(0, Math.min(1, (g - g0) / Math.max(1e-6, g1 - g0)));
      rgb = [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
      ];
      break;
    }
  }
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export interface RiverProfileSample {
  lon: number;
  lat: number;
  distKm: number;
  elevM: number;
  gradientMPerKm: number;
  slopeBand: RiverSlopeBand;
}

export interface RiverReachSpan {
  index: number;
  startKm: number;
  endKm: number;
  lengthKm: number;
  startElevM: number;
  endElevM: number;
  dropM: number;
  avgGradientMPerKm: number;
  slopeBand: RiverSlopeBand;
  coords: [number, number][];
  segmentColors: string[];
  midLon: number;
  midLat: number;
  midElevM: number;
}

export interface RiverFordPin {
  id: string;
  name: string;
  tier: Chokepoint['tier'];
  distKm: number;
  elevM: number;
  lon: number;
  lat: number;
}

export interface RiverHydrologyMetrics {
  lengthKm: number;
  highElevM: number;
  lowElevM: number;
  elevationDropM: number;
  avgGradientMPerKm: number;
  maxGradientMPerKm: number;
  traversedSettlementIds: string[];
  nearbyFords: Chokepoint[];
  overlappingWaterRoutes: RouteEdge[];
  samples: RiverProfileSample[];
  reaches: RiverReachSpan[];
  fordPins: RiverFordPin[];
  slopeBreakdown: { low: number; medium: number; steep: number; extreme: number };
  minWidthM: number;
  maxWidthM: number;
  wideKm: number;
  suitableFordKm: number;
}

export interface MarshHydrologyMetrics {
  areaKm2: number;
  perimeterKm: number;
  avgElevM: number;
  adjacentSettlementIds: string[];
  nearbyFords: Chokepoint[];
}

function minDistKmPointToPolyline(
  lon: number,
  lat: number,
  pts: [number, number][]
): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return haversineKm(lon, lat, pts[0][0], pts[0][1]);
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let bestKm = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = (bx - ax) * cosLat;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-10) {
      t = Math.max(0, Math.min(1, (((lon - ax) * cosLat) * dx + (lat - ay) * dy) / lenSq));
    }
    const px = ax + t * (bx - ax);
    const py = ay + t * (by - ay);
    const d = haversineKm(lon, lat, px, py);
    if (d < bestKm) bestKm = d;
  }
  return bestKm;
}

function projectPointDistAlongPolyline(
  lon: number,
  lat: number,
  pts: [number, number][],
  cumKm: number[]
): { distKm: number; minKm: number } {
  if (pts.length === 0) return { distKm: 0, minKm: Infinity };
  if (pts.length === 1) return { distKm: 0, minKm: haversineKm(lon, lat, pts[0][0], pts[0][1]) };
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let bestKm = Infinity;
  let bestDistKm = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = (bx - ax) * cosLat;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-10) {
      t = Math.max(0, Math.min(1, (((lon - ax) * cosLat) * dx + (lat - ay) * dy) / lenSq));
    }
    const px = ax + t * (bx - ax);
    const py = ay + t * (by - ay);
    const d = haversineKm(lon, lat, px, py);
    if (d < bestKm) {
      bestKm = d;
      bestDistKm = cumKm[i] + (cumKm[i + 1] - cumKm[i]) * t;
    }
  }
  return { distKm: bestDistKm, minKm: bestKm };
}

export function classifySlopeBand(gradientMPerKm: number, isCanal: boolean): RiverSlopeBand {
  if (isCanal) return 'low';
  if (gradientMPerKm >= 3.0) return 'extreme';
  if (gradientMPerKm >= 1.2) return 'steep';
  if (gradientMPerKm >= 0.4) return 'medium';
  return 'low';
}

export type WaterwayFlowDirection = 'from_to_downstream' | 'to_from_downstream' | 'flat';

export interface WaterwayRiverRef {
  id: string;
  name: string;
  riverTier: RiverTier;
  basin: RiverBasinId;
  overlapKm: number;
  minWidthM: number;
  maxWidthM: number;
}

export interface WaterwayMarshRef {
  id: string;
  name: string;
  kind: 'lake' | 'marsh';
  basin: RiverBasinId;
  overlapKm: number;
}

export interface WaterwaySliceSample {
  lon: number;
  lat: number;
  distKm: number;
  elevM: number;
  gradientMPerKm: number;
  slopeBand: RiverSlopeBand;
  widthM: number | null;
  riverId: string | null;
  riverName: string | null;
  marshId: string | null;
  marshName: string | null;
  isCanal: boolean;
}

export interface WaterwaySliceReach {
  index: number;
  startKm: number;
  endKm: number;
  lengthKm: number;
  startElevM: number;
  endElevM: number;
  dropM: number;
  elevDeltaM: number;
  avgGradientMPerKm: number;
  slopeBand: RiverSlopeBand;
  coords: [number, number][];
  segmentColors: string[];
  midLon: number;
  midLat: number;
  midElevM: number;
}

export interface WaterwaySliceMetrics {
  lengthKm: number;
  fromElevM: number;
  toElevM: number;
  highElevM: number;
  lowElevM: number;
  elevationDropM: number;
  flowDirection: WaterwayFlowDirection;
  downstreamFromId: string | null;
  downstreamToId: string | null;
  avgGradientMPerKm: number;
  maxGradientMPerKm: number;
  slopeBreakdown: { low: number; medium: number; steep: number; extreme: number };
  viaRivers: WaterwayRiverRef[];
  viaMarshes: WaterwayMarshRef[];
  bottleneckWidthMinM: number | null;
  bottleneckWidthMaxM: number | null;
  bottleneckRiverId: string | null;
  bottleneckRiverName: string | null;
  bottleneckRiverTier: RiverTier | null;
  hasCanalSegment: boolean;
  hasLakeSegment: boolean;
  lockingFords: Chokepoint[];
  fordPins: RiverFordPin[];
  samples: WaterwaySliceSample[];
  reaches: WaterwaySliceReach[];
}

const RIVER_TIER_RANK: Record<RiverTier, number> = {
  tributary: 0,
  canal: 1,
  regional_trunk: 2,
  major_barrier: 3,
};

function projectPointOnRiverProfileSamples(
  lon: number,
  lat: number,
  samples: RiverFordSample[]
): { distKm: number; elevM: number; gradientMPerKm: number; widthM: number } {
  if (samples.length === 0) {
    return { distKm: Infinity, elevM: 0, gradientMPerKm: 0, widthM: 0 };
  }
  if (samples.length === 1) {
    const s = samples[0];
    return {
      distKm: haversineKm(lon, lat, s.lon, s.lat),
      elevM: s.elevM,
      gradientMPerKm: s.gradientMPerKm,
      widthM: s.estimatedWidthM,
    };
  }
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let bestDistKm = Infinity;
  let bestElev = samples[0].elevM;
  let bestGrad = samples[0].gradientMPerKm;
  let bestWidth = samples[0].estimatedWidthM;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = (b.lon - a.lon) * cosLat;
    const dy = b.lat - a.lat;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-10) {
      t = Math.max(0, Math.min(1, (((lon - a.lon) * cosLat) * dx + (lat - a.lat) * dy) / lenSq));
    }
    const px = a.lon + t * (b.lon - a.lon);
    const py = a.lat + t * (b.lat - a.lat);
    const d = haversineKm(lon, lat, px, py);
    if (d < bestDistKm) {
      bestDistKm = d;
      bestElev = a.elevM + t * (b.elevM - a.elevM);
      bestGrad = a.gradientMPerKm + t * (b.gradientMPerKm - a.gradientMPerKm);
      bestWidth = a.estimatedWidthM + t * (b.estimatedWidthM - a.estimatedWidthM);
    }
  }
  return {
    distKm: bestDistKm,
    elevM: Math.round(bestElev),
    gradientMPerKm: Number(bestGrad.toFixed(2)),
    widthM: Math.round(bestWidth),
  };
}

/**
 * Single-source-of-truth waterway slice metrics.
 * Inherits objective hydrology (elevation, slope gradient, 4-band slope breakdown, channel width,
 * river tier, basin) directly from the underlying active rivers and lakes/marshes traversed
 * between route.from and route.to — eliminating duplicate resistance formulas.
 */
export function computeWaterwaySliceMetrics(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  chokepoints: Chokepoint[],
  dem: DEMGrid,
  config: VoronoiConfig,
  pathCoords?: [number, number][],
  era?: EraId,
  chokepointsById?: Record<string, Chokepoint>
): WaterwaySliceMetrics {
  const a = settlementsById[route.from] ?? chokepointsById?.[route.from];
  const b = settlementsById[route.to] ?? chokepointsById?.[route.to];
  const hasPath = Boolean(pathCoords && pathCoords.length >= 2);
  if ((!a || !b) && !hasPath) {
    return {
      lengthKm: 0,
      fromElevM: 0,
      toElevM: 0,
      highElevM: 0,
      lowElevM: 0,
      elevationDropM: 0,
      flowDirection: 'flat',
      downstreamFromId: null,
      downstreamToId: null,
      avgGradientMPerKm: 0,
      maxGradientMPerKm: 0,
      slopeBreakdown: { low: 1, medium: 0, steep: 0, extreme: 0 },
      viaRivers: [],
      viaMarshes: [],
      bottleneckWidthMinM: null,
      bottleneckWidthMaxM: null,
      bottleneckRiverId: null,
      bottleneckRiverName: null,
      bottleneckRiverTier: null,
      hasCanalSegment: false,
      hasLakeSegment: false,
      lockingFords: [],
      fordPins: [],
      samples: [],
      reaches: [],
    };
  }

  const pts: [number, number][] = hasPath
    ? pathCoords!
    : [
        [a!.lon, a!.lat],
        [b!.lon, b!.lat],
      ];

  const cumKm: number[] = [0];
  let totalKm = 0;
  let rMinLon = Infinity;
  let rMaxLon = -Infinity;
  let rMinLat = Infinity;
  let rMaxLat = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [lo, la] = pts[i];
    if (lo < rMinLon) rMinLon = lo;
    if (lo > rMaxLon) rMaxLon = lo;
    if (la < rMinLat) rMinLat = la;
    if (la > rMaxLat) rMaxLat = la;
    if (i > 0) {
      totalKm += haversineKm(pts[i - 1][0], pts[i - 1][1], lo, la);
      cumKm.push(totalKm);
    }
  }

  const bboxPadDeg = 0.38;
  const activeRivers = getActiveRivers(config.usePaleoGeography, era);
  const candidateRivers = activeRivers
    .filter((rv) => {
      for (const [lo, la] of rv.points) {
        if (
          lo >= rMinLon - bboxPadDeg &&
          lo <= rMaxLon + bboxPadDeg &&
          la >= rMinLat - bboxPadDeg &&
          la <= rMaxLat + bboxPadDeg
        ) {
          return true;
        }
      }
      return false;
    })
    .map((rv) => {
      const hydro = getRiverHydrology(rv);
      const prof = getCachedRiverFordProfile(rv, dem, config.usePaleoGeography);
      return { river: rv, hydro, prof };
    });

  const activeMarshes = MARSH_ZONES.filter(
    (m) => !m.paleoOnly || config.usePaleoGeography
  ).filter((m) => {
    for (const [lo, la] of m.polygon) {
      if (
        lo >= rMinLon - bboxPadDeg &&
        lo <= rMaxLon + bboxPadDeg &&
        la >= rMinLat - bboxPadDeg &&
        la <= rMaxLat + bboxPadDeg
      ) {
        return true;
      }
    }
    return false;
  });

  // Resample along route.from -> route.to (~6km step, 24..84 points)
  const sampleCount = Math.max(24, Math.min(84, Math.round(totalKm / 6) + 1));
  const resampled: { lon: number; lat: number; distKm: number }[] = [];
  if (totalKm > 1e-3) {
    let segIdx = 0;
    for (let k = 0; k < sampleCount; k++) {
      const targetKm = (k / (sampleCount - 1)) * totalKm;
      while (segIdx < cumKm.length - 2 && cumKm[segIdx + 1] < targetKm) segIdx++;
      const segLen = Math.max(1e-6, cumKm[segIdx + 1] - cumKm[segIdx]);
      const t = Math.max(0, Math.min(1, (targetKm - cumKm[segIdx]) / segLen));
      resampled.push({
        lon: pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * t,
        lat: pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * t,
        distKm: targetKm,
      });
    }
  } else {
    resampled.push({ lon: pts[0][0], lat: pts[0][1], distKm: 0 });
  }

  const stepKm = totalKm / Math.max(1, resampled.length - 1);

  interface RawSliceHit {
    lon: number;
    lat: number;
    distKm: number;
    elevM: number;
    gradientMPerKm: number | null; // null if fallback needed
    widthM: number | null;
    riverId: string | null;
    riverName: string | null;
    riverTier: RiverTier | null;
    riverBasin: RiverBasinId | null;
    marshId: string | null;
    marshName: string | null;
    marshKind: 'lake' | 'marsh' | null;
    marshBasin: RiverBasinId | null;
    isCanal: boolean;
  }

  const rawHits: RawSliceHit[] = resampled.map((p) => {
    // 1. Check lakes / marshes containing point (or within 4.5km shoreline)
    let hitLake: MarshZone | null = null;
    let strictInsideLake = false;
    let hitMarsh: MarshZone | null = null;
    for (const m of activeMarshes) {
      if (pointInLonLatPolygon(p.lon, p.lat, m.polygon)) {
        if (m.kind === 'lake') {
          hitLake = m;
          strictInsideLake = true;
          break;
        } else if (!hitMarsh) {
          hitMarsh = m;
        }
      }
    }
    if (!hitLake) {
      for (const m of activeMarshes) {
        if (m.kind !== 'lake') continue;
        if (minDistKmPointToPolyline(p.lon, p.lat, m.polygon) <= 12) {
          hitLake = m;
          break;
        }
      }
    }

    // 2. Find closest candidate river profile sample
    let bestRiver: (typeof candidateRivers)[number] | null = null;
    let bestProj = { distKm: Infinity, elevM: 0, gradientMPerKm: 0, widthM: 0 };
    for (const cand of candidateRivers) {
      const proj = projectPointOnRiverProfileSamples(p.lon, p.lat, cand.prof.samples);
      if (proj.distKm < bestProj.distKm) {
        bestProj = proj;
        bestRiver = cand;
      }
    }

    // Points strictly inside an open lake bind directly to the lake (unless right on a river channel < 3.5km)
    if (hitLake && (!bestRiver || (strictInsideLake ? bestProj.distKm > 3.5 : bestProj.distKm > 10))) {
      const mh = getMarshHydrology(hitLake);
      const elev = Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, p.lon, p.lat).valleyElev));
      return {
        lon: p.lon,
        lat: p.lat,
        distKm: p.distKm,
        elevM: elev,
        gradientMPerKm: 0,
        widthM: null,
        riverId: null,
        riverName: null,
        riverTier: null,
        riverBasin: null,
        marshId: hitLake.id,
        marshName: hitLake.name,
        marshKind: hitLake.kind,
        marshBasin: mh.basin,
        isCanal: false,
      };
    }

    if (bestRiver && bestProj.distKm <= 24) {
      const isCanal = bestRiver.hydro.riverTier === 'canal';
      const mh = hitLake ? getMarshHydrology(hitLake) : hitMarsh ? getMarshHydrology(hitMarsh) : null;
      const assocMarsh = hitLake ?? hitMarsh;
      return {
        lon: p.lon,
        lat: p.lat,
        distKm: p.distKm,
        elevM: bestProj.elevM,
        gradientMPerKm: isCanal ? 0 : bestProj.gradientMPerKm,
        widthM: bestProj.widthM,
        riverId: bestRiver.river.id,
        riverName: bestRiver.river.name,
        riverTier: bestRiver.hydro.riverTier,
        riverBasin: bestRiver.hydro.basin,
        marshId: assocMarsh ? assocMarsh.id : null,
        marshName: assocMarsh ? assocMarsh.name : null,
        marshKind: assocMarsh ? assocMarsh.kind : null,
        marshBasin: mh ? mh.basin : null,
        isCanal,
      };
    }

    if (hitLake || hitMarsh) {
      const m = (hitLake ?? hitMarsh)!;
      const mh = getMarshHydrology(m);
      const elev = Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, p.lon, p.lat).valleyElev));
      return {
        lon: p.lon,
        lat: p.lat,
        distKm: p.distKm,
        elevM: elev,
        gradientMPerKm: 0,
        widthM: null,
        riverId: null,
        riverName: null,
        riverTier: null,
        riverBasin: null,
        marshId: m.id,
        marshName: m.name,
        marshKind: m.kind,
        marshBasin: mh.basin,
        isCanal: false,
      };
    }

    const elev = Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, p.lon, p.lat).valleyElev));
    return {
      lon: p.lon,
      lat: p.lat,
      distKm: p.distKm,
      elevM: elev,
      gradientMPerKm: null,
      widthM: null,
      riverId: null,
      riverName: null,
      riverTier: null,
      riverBasin: null,
      marshId: null,
      marshName: null,
      marshKind: null,
      marshBasin: null,
      isCanal: false,
    };
  });

  // Light 3-point elevation smoothing to avoid abrupt jumps at river-to-river or river-to-lake joins
  const smoothElevs = rawHits.map((h, i) => {
    if (i === 0 || i === rawHits.length - 1) return h.elevM;
    return Math.round(rawHits[i - 1].elevM * 0.22 + h.elevM * 0.56 + rawHits[i + 1].elevM * 0.22);
  });

  // Fill any unmatched fallback sample gradient with the same ±12km window formula as natural rivers
  const samples: WaterwaySliceSample[] = rawHits.map((h, i) => {
    let grad = h.gradientMPerKm;
    if (grad === null) {
      let l = i;
      while (l > 0 && h.distKm - rawHits[l].distKm < 12) l--;
      let r = i;
      while (r < rawHits.length - 1 && rawHits[r].distKm - h.distKm < 12) r++;
      const winKm = Math.max(10, rawHits[r].distKm - rawHits[l].distKm);
      grad = Number((Math.abs(smoothElevs[l] - smoothElevs[r]) / winKm).toFixed(2));
    }
    return {
      lon: h.lon,
      lat: h.lat,
      distKm: Number(h.distKm.toFixed(1)),
      elevM: smoothElevs[i],
      gradientMPerKm: grad,
      slopeBand: classifySlopeBand(grad, h.isCanal),
      widthM: h.widthM,
      riverId: h.riverId,
      riverName: h.riverName,
      marshId: h.marshId,
      marshName: h.marshName,
      isCanal: h.isCanal,
    };
  });

  // Aggregate traversed rivers & lakes/marshes in traversal order (filtering single-sample grazing noise)
  const riverAgg = new Map<
    string,
    {
      id: string;
      name: string;
      riverTier: RiverTier;
      basin: RiverBasinId;
      firstIdx: number;
      count: number;
      minWidthM: number;
      maxWidthM: number;
    }
  >();
  const marshAgg = new Map<
    string,
    {
      id: string;
      name: string;
      kind: 'lake' | 'marsh';
      basin: RiverBasinId;
      firstIdx: number;
      count: number;
    }
  >();

  for (let i = 0; i < rawHits.length; i++) {
    const h = rawHits[i];
    if (h.riverId && h.riverName && h.riverTier && h.riverBasin) {
      const prev = riverAgg.get(h.riverId);
      const w = h.widthM ?? 0;
      if (!prev) {
        riverAgg.set(h.riverId, {
          id: h.riverId,
          name: h.riverName,
          riverTier: h.riverTier,
          basin: h.riverBasin,
          firstIdx: i,
          count: 1,
          minWidthM: w > 0 ? w : Infinity,
          maxWidthM: w,
        });
      } else {
        prev.count++;
        if (w > 0 && w < prev.minWidthM) prev.minWidthM = w;
        if (w > prev.maxWidthM) prev.maxWidthM = w;
      }
    }
    if (h.marshId && h.marshName && h.marshKind && h.marshBasin) {
      const prev = marshAgg.get(h.marshId);
      if (!prev) {
        marshAgg.set(h.marshId, {
          id: h.marshId,
          name: h.marshName,
          kind: h.marshKind,
          basin: h.marshBasin,
          firstIdx: i,
          count: 1,
        });
      } else {
        prev.count++;
      }
    }
  }

  const allRiverRefs = Array.from(riverAgg.values()).sort((x, y) => x.firstIdx - y.firstIdx);
  let keptRivers = allRiverRefs.filter((r) => {
    const overlapKm = r.count * stepKm;
    const frac = r.count / Math.max(1, samples.length);
    return r.count >= 2 && (overlapKm >= 16 || frac >= 0.18);
  });
  if (keptRivers.length === 0 && allRiverRefs.length > 0) {
    keptRivers = [[...allRiverRefs].sort((x, y) => y.count - x.count)[0]];
  }
  const viaRivers: WaterwayRiverRef[] = keptRivers.map((r) => ({
    id: r.id,
    name: r.name,
    riverTier: r.riverTier,
    basin: r.basin,
    overlapKm: Math.max(1, Math.round(r.count * stepKm)),
    minWidthM: Number.isFinite(r.minWidthM) ? r.minWidthM : 0,
    maxWidthM: r.maxWidthM,
  }));

  const viaMarshes: WaterwayMarshRef[] = Array.from(marshAgg.values())
    .filter((m) => m.count >= 2 || m.kind === 'lake')
    .sort((x, y) => x.firstIdx - y.firstIdx)
    .map((m) => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      basin: m.basin,
      overlapKm: Math.max(1, Math.round(m.count * stepKm)),
    }));

  // Bottleneck width & tier from kept traversed rivers (narrowest section governs fleet draft/beam)
  let bottleneckWidthMinM: number | null = null;
  let bottleneckWidthMaxM: number | null = null;
  let bottleneckRiverId: string | null = null;
  let bottleneckRiverName: string | null = null;
  let bottleneckRiverTier: RiverTier | null = null;

  for (const r of viaRivers) {
    if (r.minWidthM > 0) {
      if (
        bottleneckWidthMinM === null ||
        r.minWidthM < bottleneckWidthMinM ||
        (r.minWidthM === bottleneckWidthMinM &&
          bottleneckRiverTier !== null &&
          RIVER_TIER_RANK[r.riverTier] < RIVER_TIER_RANK[bottleneckRiverTier])
      ) {
        bottleneckWidthMinM = r.minWidthM;
        bottleneckRiverId = r.id;
        bottleneckRiverName = r.name;
        bottleneckRiverTier = r.riverTier;
      }
    }
    if (r.maxWidthM > 0 && (bottleneckWidthMaxM === null || r.maxWidthM > bottleneckWidthMaxM)) {
      bottleneckWidthMaxM = r.maxWidthM;
    }
  }

  // Smooth isolated 1-sample slopeBand flickers (preserving extreme canyon drops)
  const effectiveBands: RiverSlopeBand[] = samples.map((s) => s.slopeBand);
  for (let i = 1; i < effectiveBands.length - 1; i++) {
    if (
      effectiveBands[i - 1] === effectiveBands[i + 1] &&
      effectiveBands[i] !== effectiveBands[i - 1] &&
      effectiveBands[i] !== 'extreme'
    ) {
      effectiveBands[i] = effectiveBands[i - 1];
    }
  }

  // Group consecutive samples into contiguous reaches by slopeBand (identical UX to RiverHydrologyMetrics)
  interface RawReachGroup {
    startIdx: number;
    endIdx: number;
    slopeBand: RiverSlopeBand;
  }
  const rawGroups: RawReachGroup[] = [];
  for (let i = 0; i < samples.length - 1; i++) {
    const band = effectiveBands[i];
    const last = rawGroups[rawGroups.length - 1];
    if (last && last.slopeBand === band) {
      last.endIdx = i + 1;
    } else {
      rawGroups.push({ startIdx: i, endIdx: i + 1, slopeBand: band });
    }
  }

  const minSpanKm = Math.min(35, Math.max(12, totalKm * 0.07));
  while (rawGroups.length > 1) {
    let shortestIdx = -1;
    let shortestKm = Infinity;
    for (let g = 0; g < rawGroups.length; g++) {
      const grp = rawGroups[g];
      const km = samples[grp.endIdx].distKm - samples[grp.startIdx].distKm;
      if (km < shortestKm) {
        shortestKm = km;
        shortestIdx = g;
      }
    }
    if (shortestIdx < 0 || shortestKm >= minSpanKm) break;

    const prev = shortestIdx > 0 ? rawGroups[shortestIdx - 1] : null;
    const next = shortestIdx < rawGroups.length - 1 ? rawGroups[shortestIdx + 1] : null;
    const cur = rawGroups[shortestIdx];
    const prevKm = prev ? samples[prev.endIdx].distKm - samples[prev.startIdx].distKm : -1;
    const nextKm = next ? samples[next.endIdx].distKm - samples[next.startIdx].distKm : -1;

    if (prev !== null && (next === null || prevKm >= nextKm)) {
      prev.endIdx = cur.endIdx;
      rawGroups.splice(shortestIdx, 1);
    } else if (next) {
      next.startIdx = cur.startIdx;
      rawGroups.splice(shortestIdx, 1);
    } else {
      break;
    }
    for (let g = rawGroups.length - 1; g > 0; g--) {
      if (rawGroups[g].slopeBand === rawGroups[g - 1].slopeBand) {
        rawGroups[g - 1].endIdx = rawGroups[g].endIdx;
        rawGroups.splice(g, 1);
      }
    }
  }

  const reaches: WaterwaySliceReach[] = rawGroups.map((grp, idx) => {
    const startS = samples[grp.startIdx];
    const endS = samples[grp.endIdx];
    const midIdx = Math.floor((grp.startIdx + grp.endIdx) / 2);
    const midS = samples[midIdx];
    const spanLenKm = Math.max(1, Math.round(endS.distKm - startS.distKm));
    const elevDeltaM = endS.elevM - startS.elevM;
    const dropM = Math.abs(elevDeltaM);
    let gradSum = 0;
    let gradCount = 0;
    const coords: [number, number][] = [];
    const segmentColors: string[] = [];
    for (let k = grp.startIdx; k <= grp.endIdx; k++) {
      coords.push([samples[k].lon, samples[k].lat]);
      gradSum += samples[k].gradientMPerKm;
      gradCount++;
      if (k < grp.endIdx) {
        const segG =
          samples[k].isCanal && samples[k + 1].isCanal
            ? 0
            : (samples[k].gradientMPerKm + samples[k + 1].gradientMPerKm) * 0.5;
        segmentColors.push(gradientToSlopeHex(segG));
      }
    }
    const avgG = Number((gradSum / Math.max(1, gradCount)).toFixed(2));
    return {
      index: idx,
      startKm: Math.round(startS.distKm),
      endKm: Math.round(endS.distKm),
      lengthKm: spanLenKm,
      startElevM: startS.elevM,
      endElevM: endS.elevM,
      dropM,
      elevDeltaM,
      avgGradientMPerKm: avgG,
      slopeBand: grp.slopeBand,
      coords,
      segmentColors,
      midLon: midS.lon,
      midLat: midS.lat,
      midElevM: midS.elevM,
    };
  });

  let lowKm = 0;
  let medKm = 0;
  let steepKm = 0;
  let extremeKm = 0;
  for (const rc of reaches) {
    if (rc.slopeBand === 'low') lowKm += rc.lengthKm;
    else if (rc.slopeBand === 'medium') medKm += rc.lengthKm;
    else if (rc.slopeBand === 'steep') steepKm += rc.lengthKm;
    else extremeKm += rc.lengthKm;
  }
  const totalReachKm = Math.max(1, lowKm + medKm + steepKm + extremeKm);
  const slopeBreakdown = {
    low: Number((lowKm / totalReachKm).toFixed(2)),
    medium: Number((medKm / totalReachKm).toFixed(2)),
    steep: Number((steepKm / totalReachKm).toFixed(2)),
    extreme: Number((extremeKm / totalReachKm).toFixed(2)),
  };

  const fromElevM = samples.length > 0 ? samples[0].elevM : 0;
  const toElevM = samples.length > 0 ? samples[samples.length - 1].elevM : 0;
  const highElevM = samples.length > 0 ? Math.max(...samples.map((s) => s.elevM)) : 0;
  const lowElevM = samples.length > 0 ? Math.min(...samples.map((s) => s.elevM)) : 0;
  const elevationDropM = Math.abs(fromElevM - toElevM);

  const flowDirection: WaterwayFlowDirection =
    elevationDropM <= 8
      ? 'flat'
      : fromElevM > toElevM
        ? 'from_to_downstream'
        : 'to_from_downstream';
  const downstreamFromId =
    flowDirection === 'from_to_downstream'
      ? route.from
      : flowDirection === 'to_from_downstream'
        ? route.to
        : null;
  const downstreamToId =
    flowDirection === 'from_to_downstream'
      ? route.to
      : flowDirection === 'to_from_downstream'
        ? route.from
        : null;

  const avgGradientMPerKm =
    samples.length > 0
      ? Number(
          (samples.reduce((acc, s) => acc + s.gradientMPerKm, 0) / samples.length).toFixed(2)
        )
      : 0;
  const maxGradientMPerKm =
    samples.length > 0
      ? Number(Math.max(...samples.map((s) => s.gradientMPerKm)).toFixed(2))
      : 0;

  // Locking fords along this waterway + projected km on the waterway profile
  const routePathMap: Record<string, [number, number][]> = { [route.id]: pts };
  const lockingFords = getFordsLockingWaterway(route.id, chokepoints, routePathMap);
  const fordPins: RiverFordPin[] = lockingFords
    .map((cp) => {
      const proj = projectPointDistAlongPolyline(cp.lon, cp.lat, pts, cumKm);
      let elevAtFord = fromElevM;
      if (samples.length > 0) {
        let closest = samples[0];
        let minDiff = Math.abs(samples[0].distKm - proj.distKm);
        for (const s of samples) {
          const d = Math.abs(s.distKm - proj.distKm);
          if (d < minDiff) {
            minDiff = d;
            closest = s;
          }
        }
        elevAtFord = closest.elevM;
      }
      return {
        id: cp.id,
        name: cp.name,
        tier: cp.tier,
        distKm: Math.round(proj.distKm),
        elevM: elevAtFord,
        lon: cp.lon,
        lat: cp.lat,
      };
    })
    .sort((x, y) => x.distKm - y.distKm);

  return {
    lengthKm: Math.round(totalKm),
    fromElevM,
    toElevM,
    highElevM,
    lowElevM,
    elevationDropM,
    flowDirection,
    downstreamFromId,
    downstreamToId,
    avgGradientMPerKm,
    maxGradientMPerKm,
    slopeBreakdown,
    viaRivers,
    viaMarshes,
    bottleneckWidthMinM,
    bottleneckWidthMaxM,
    bottleneckRiverId,
    bottleneckRiverName,
    bottleneckRiverTier,
    hasCanalSegment: viaRivers.some((r) => r.riverTier === 'canal'),
    hasLakeSegment: viaMarshes.some((m) => m.kind === 'lake'),
    lockingFords,
    fordPins,
    samples,
    reaches,
  };
}

export function computeRiverHydrologyMetrics(
  river: LinearFeature,
  dem: DEMGrid,
  voronoi: VoronoiResult,
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  routePaths: Record<string, [number, number][]>
): RiverHydrologyMetrics {
  const rawPts = river.points;
  const startRawElev =
    rawPts.length > 0
      ? Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, rawPts[0][0], rawPts[0][1]).valleyElev))
      : 0;
  const endRawElev =
    rawPts.length > 0
      ? Math.max(
          0,
          Math.round(
            sampleWaterwayThalwegAt(dem, rawPts[rawPts.length - 1][0], rawPts[rawPts.length - 1][1])
              .valleyElev
          )
        )
      : 0;

  // Always orient polyline Upstream (Source) -> Downstream (Mouth)
  const pts: [number, number][] =
    rawPts.length >= 2 && startRawElev < endRawElev - 15 ? [...rawPts].reverse() : rawPts;

  const rawCumKm: number[] = [0];
  let lengthKm = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    lengthKm += haversineKm(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    rawCumKm.push(lengthKm);
  }

  const isCanal = river.riverTier === 'canal';

  // Fine longitudinal resampling (~8 km step, 32..120 points) from Source -> Mouth
  const sampleCount = Math.max(32, Math.min(120, Math.round(lengthKm / 8) + 1));
  const resampledPts: { lon: number; lat: number; distKm: number }[] = [];
  if (pts.length >= 2 && lengthKm > 0) {
    let segIdx = 0;
    for (let s = 0; s < sampleCount; s++) {
      const targetKm = (s / (sampleCount - 1)) * lengthKm;
      while (segIdx < rawCumKm.length - 2 && rawCumKm[segIdx + 1] < targetKm) {
        segIdx++;
      }
      const segLen = Math.max(1e-6, rawCumKm[segIdx + 1] - rawCumKm[segIdx]);
      const t = Math.max(0, Math.min(1, (targetKm - rawCumKm[segIdx]) / segLen));
      resampledPts.push({
        lon: pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * t,
        lat: pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * t,
        distKm: targetKm,
      });
    }
  } else if (pts.length === 1) {
    resampledPts.push({ lon: pts[0][0], lat: pts[0][1], distKm: 0 });
  }

  // Sample real SRTM valley thalweg at every longitudinal point + 3-point light smoothing
  const rawThalwegs = resampledPts.map((p) => sampleWaterwayThalwegAt(dem, p.lon, p.lat));
  const preSmoothElevs = rawThalwegs.map((tw, i) => {
    const prev = rawThalwegs[Math.max(0, i - 1)].valleyElev;
    const next = rawThalwegs[Math.min(rawThalwegs.length - 1, i + 1)].valleyElev;
    return Math.max(0, prev * 0.25 + tw.valleyElev * 0.5 + next * 0.25);
  });

  // Hydrological PAVA (Pool Adjacent Violators) non-increasing conditioning:
  // A natural river flows downhill from source to mouth; removes coarse SRTM canyon-rim uphill artifacts
  // while preserving true downstream drop & step transitions (L2-optimal monotone fit).
  const blocks: { sum: number; count: number; start: number; end: number }[] = [];
  for (let i = 0; i < preSmoothElevs.length; i++) {
    blocks.push({ sum: preSmoothElevs[i], count: 1, start: i, end: i });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sum / prev.count < last.sum / last.count) {
        prev.sum += last.sum;
        prev.count += last.count;
        prev.end = last.end;
        blocks.pop();
      } else {
        break;
      }
    }
  }
  const smoothElevs = new Array<number>(preSmoothElevs.length);
  for (const b of blocks) {
    const avg = Math.max(0, Math.round(b.sum / b.count));
    for (let i = b.start; i <= b.end; i++) smoothElevs[i] = avg;
  }

  // Compute local downstream slope gradient over a ±12km window, then 3-point smooth for continuous color transitions
  const rawGradients = resampledPts.map((p, i) => {
    let leftIdx = i;
    while (leftIdx > 0 && p.distKm - resampledPts[leftIdx].distKm < 12) leftIdx--;
    let rightIdx = i;
    while (
      rightIdx < resampledPts.length - 1 &&
      resampledPts[rightIdx].distKm - p.distKm < 12
    ) {
      rightIdx++;
    }
    const winKm = Math.max(10, resampledPts[rightIdx].distKm - resampledPts[leftIdx].distKm);
    const dropWindow = Math.max(0, smoothElevs[leftIdx] - smoothElevs[rightIdx]);
    return dropWindow / winKm;
  });

  const samples: RiverProfileSample[] = resampledPts.map((p, i) => {
    const prevG = rawGradients[Math.max(0, i - 1)];
    const curG = rawGradients[i];
    const nextG = rawGradients[Math.min(rawGradients.length - 1, i + 1)];
    const smoothedG = prevG * 0.22 + curG * 0.56 + nextG * 0.22;
    const gradientMPerKm = Number(Math.max(smoothedG, curG * 0.85).toFixed(2));
    return {
      lon: p.lon,
      lat: p.lat,
      distKm: Number(p.distKm.toFixed(1)),
      elevM: smoothElevs[i],
      gradientMPerKm,
      slopeBand: classifySlopeBand(gradientMPerKm, isCanal),
    };
  });

  // Smooth isolated 1-sample classification flickers (preserving extreme canyon drops)
  const effectiveBands: RiverSlopeBand[] = samples.map((s) => s.slopeBand);
  for (let i = 1; i < effectiveBands.length - 1; i++) {
    if (
      effectiveBands[i - 1] === effectiveBands[i + 1] &&
      effectiveBands[i] !== effectiveBands[i - 1] &&
      effectiveBands[i] !== 'extreme'
    ) {
      effectiveBands[i] = effectiveBands[i - 1];
    }
  }

  const highElevM =
    samples.length > 0 ? Math.max(...samples.map((s) => s.elevM)) : Math.max(startRawElev, endRawElev);
  const lowElevM =
    samples.length > 0 ? Math.min(...samples.map((s) => s.elevM)) : Math.min(startRawElev, endRawElev);
  const elevationDropM = Math.max(0, highElevM - lowElevM);
  const avgGradientMPerKm = Number((elevationDropM / Math.max(1, lengthKm)).toFixed(2));
  const maxGradientMPerKm =
    samples.length > 0 ? Number(Math.max(...samples.map((s) => s.gradientMPerKm)).toFixed(2)) : 0;

  // Group consecutive samples by objective slope band into contiguous elevation/gradient reaches
  interface RawReachGroup {
    startIdx: number;
    endIdx: number;
    slopeBand: RiverSlopeBand;
  }
  const rawGroups: RawReachGroup[] = [];
  for (let i = 0; i < samples.length - 1; i++) {
    const band = effectiveBands[i];
    const last = rawGroups[rawGroups.length - 1];
    if (last && last.slopeBand === band) {
      last.endIdx = i + 1;
    } else {
      rawGroups.push({
        startIdx: i,
        endIdx: i + 1,
        slopeBand: band,
      });
    }
  }

  // Absorb tiny micro-slivers only (capped at 55 km so long rivers preserve real canyons/transitions)
  const minSpanKm = Math.min(55, Math.max(18, lengthKm * 0.045));
  while (rawGroups.length > 1) {
    let shortestIdx = -1;
    let shortestKm = Infinity;
    for (let g = 0; g < rawGroups.length; g++) {
      const grp = rawGroups[g];
      const km = samples[grp.endIdx].distKm - samples[grp.startIdx].distKm;
      if (km < shortestKm) {
        shortestKm = km;
        shortestIdx = g;
      }
    }
    if (shortestIdx < 0 || shortestKm >= minSpanKm) break;

    const prev = shortestIdx > 0 ? rawGroups[shortestIdx - 1] : null;
    const next = shortestIdx < rawGroups.length - 1 ? rawGroups[shortestIdx + 1] : null;
    const cur = rawGroups[shortestIdx];
    const prevKm = prev ? samples[prev.endIdx].distKm - samples[prev.startIdx].distKm : -1;
    const nextKm = next ? samples[next.endIdx].distKm - samples[next.startIdx].distKm : -1;

    if (prev !== null && (next === null || prevKm >= nextKm)) {
      prev.endIdx = cur.endIdx;
      rawGroups.splice(shortestIdx, 1);
    } else if (next) {
      next.startIdx = cur.startIdx;
      rawGroups.splice(shortestIdx, 1);
    } else {
      break;
    }
    for (let g = rawGroups.length - 1; g > 0; g--) {
      if (rawGroups[g].slopeBand === rawGroups[g - 1].slopeBand) {
        rawGroups[g - 1].endIdx = rawGroups[g].endIdx;
        rawGroups.splice(g, 1);
      }
    }
  }

  const reaches: RiverReachSpan[] = rawGroups.map((grp, idx) => {
    const startS = samples[grp.startIdx];
    const endS = samples[grp.endIdx];
    const midIdx = Math.floor((grp.startIdx + grp.endIdx) / 2);
    const midS = samples[midIdx];
    const spanLenKm = Math.max(1, Math.round(endS.distKm - startS.distKm));
    const dropM = Math.max(0, startS.elevM - endS.elevM);
    const spanGrad = Number((dropM / Math.max(1, endS.distKm - startS.distKm)).toFixed(2));
    const coords: [number, number][] = [];
    const segmentColors: string[] = [];
    for (let k = grp.startIdx; k <= grp.endIdx; k++) {
      coords.push([samples[k].lon, samples[k].lat]);
      if (k < grp.endIdx) {
        const segG = (samples[k].gradientMPerKm + samples[k + 1].gradientMPerKm) * 0.5;
        segmentColors.push(gradientToSlopeHex(isCanal ? 0 : segG));
      }
    }
    return {
      index: idx,
      startKm: Math.round(startS.distKm),
      endKm: Math.round(endS.distKm),
      lengthKm: spanLenKm,
      startElevM: startS.elevM,
      endElevM: endS.elevM,
      dropM,
      avgGradientMPerKm: spanGrad,
      slopeBand: grp.slopeBand,
      coords,
      segmentColors,
      midLon: midS.lon,
      midLat: midS.lat,
      midElevM: midS.elevM,
    };
  });

  let lowKm = 0;
  let medKm = 0;
  let steepKm = 0;
  let extremeKm = 0;
  for (const rc of reaches) {
    if (rc.slopeBand === 'low') lowKm += rc.lengthKm;
    else if (rc.slopeBand === 'medium') medKm += rc.lengthKm;
    else if (rc.slopeBand === 'steep') steepKm += rc.lengthKm;
    else extremeKm += rc.lengthKm;
  }
  const totalReachKm = Math.max(1, lowKm + medKm + steepKm + extremeKm);
  const slopeBreakdown = {
    low: Number((lowKm / totalReachKm).toFixed(2)),
    medium: Number((medKm / totalReachKm).toFixed(2)),
    steep: Number((steepKm / totalReachKm).toFixed(2)),
    extreme: Number((extremeKm / totalReachKm).toFixed(2)),
  };

  // Traversed settlement territories along river
  const traversedSettlementIds: string[] = [];
  const seenSettlement = new Set<string>();
  for (const s of samples) {
    const [gx, gy] = lonLatToGrid(s.lon, s.lat, voronoi.width, voronoi.height, dem.bounds);
    const ix = Math.max(0, Math.min(voronoi.width - 1, Math.round(gx)));
    const iy = Math.max(0, Math.min(voronoi.height - 1, Math.round(gy)));
    const owner = voronoi.ownerIndex[iy * voronoi.width + ix];
    if (owner >= 0 && settlements[owner]) {
      const sid = settlements[owner].id;
      if (!seenSettlement.has(sid)) {
        seenSettlement.add(sid);
        traversedSettlementIds.push(sid);
      }
    }
  }

  // River fords situated along / adjacent to this river (<= 30 km) + projected km on profile
  const nearbyFords: Chokepoint[] = [];
  const fordPins: RiverFordPin[] = [];
  for (const cp of chokepoints) {
    if (cp.kind !== 'river_ford') continue;
    const proj = projectPointDistAlongPolyline(cp.lon, cp.lat, pts, rawCumKm);
    if (proj.minKm <= 30) {
      nearbyFords.push(cp);
      let elevAtFord = lowElevM;
      if (samples.length > 0) {
        let closest = samples[0];
        let minDiff = Math.abs(samples[0].distKm - proj.distKm);
        for (const s of samples) {
          const d = Math.abs(s.distKm - proj.distKm);
          if (d < minDiff) {
            minDiff = d;
            closest = s;
          }
        }
        elevAtFord = closest.elevM;
      }
      fordPins.push({
        id: cp.id,
        name: cp.name,
        tier: cp.tier,
        distKm: Math.round(proj.distKm),
        elevM: elevAtFord,
        lon: cp.lon,
        lat: cp.lat,
      });
    }
  }
  fordPins.sort((a, b) => a.distKm - b.distKm);

  // Manual river_way routes running along this natural river
  const overlappingWaterRoutes = routes.filter((r) => {
    if (r.routeType !== 'river_way') return false;
    const rp = routePaths[r.id];
    if (!rp || rp.length < 2) return false;
    let hits = 0;
    const step = Math.max(1, Math.floor(rp.length / 8));
    for (let i = 0; i < rp.length; i += step) {
      if (minDistKmPointToPolyline(rp[i][0], rp[i][1], pts) <= 22) hits++;
    }
    return hits >= 2;
  });

  const fordProf = getCachedRiverFordProfile(river, dem, true);

  return {
    lengthKm: Math.round(lengthKm),
    highElevM,
    lowElevM,
    elevationDropM,
    avgGradientMPerKm,
    maxGradientMPerKm,
    traversedSettlementIds,
    nearbyFords,
    overlappingWaterRoutes,
    samples,
    reaches,
    fordPins,
    slopeBreakdown,
    minWidthM: fordProf.minWidthM,
    maxWidthM: fordProf.maxWidthM,
    wideKm: fordProf.wideKm,
    suitableFordKm: fordProf.suitableKm,
  };
}

export function computeMarshHydrologyMetrics(
  marsh: MarshZone,
  dem: DEMGrid,
  voronoi: VoronoiResult,
  settlements: Settlement[],
  chokepoints: Chokepoint[]
): MarshHydrologyMetrics {
  const poly = marsh.polygon;
  const n = poly.length;

  // Geodesic perimeter (km)
  let perimeterKm = 0;
  for (let i = 0; i < n; i++) {
    const next = poly[(i + 1) % n];
    perimeterKm += haversineKm(poly[i][0], poly[i][1], next[0], next[1]);
  }

  // Geodesic polygon area (km², Shoelace scaled by local cos(lat))
  const cosLat = Math.cos((marsh.lat * Math.PI) / 180);
  const kmPerLon = 111.32 * cosLat;
  const kmPerLat = 110.57;
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    twiceArea += x1 * kmPerLon * (y2 * kmPerLat) - x2 * kmPerLon * (y1 * kmPerLat);
  }
  const areaKm2 = Math.round(Math.abs(twiceArea) * 0.5);

  const avgElevM = Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, marsh.lon, marsh.lat).valleyElev));

  // Adjacent settlement territories around centroid & shoreline vertices
  const adjacentSettlementIds: string[] = [];
  const seen = new Set<string>();
  const sampleCoords: [number, number][] = [[marsh.lon, marsh.lat], ...poly];
  for (const [lon, lat] of sampleCoords) {
    const [gx, gy] = lonLatToGrid(lon, lat, voronoi.width, voronoi.height, dem.bounds);
    const ix = Math.max(0, Math.min(voronoi.width - 1, Math.round(gx)));
    const iy = Math.max(0, Math.min(voronoi.height - 1, Math.round(gy)));
    const owner = voronoi.ownerIndex[iy * voronoi.width + ix];
    if (owner >= 0 && settlements[owner]) {
      const sid = settlements[owner].id;
      if (!seen.has(sid)) {
        seen.add(sid);
        adjacentSettlementIds.push(sid);
      }
    }
  }

  // Fords near shoreline (<= 45 km)
  const closedPoly: [number, number][] = n > 0 ? [...poly, poly[0]] : [];
  const nearbyFords = chokepoints.filter(
    (cp) => cp.kind === 'river_ford' && minDistKmPointToPolyline(cp.lon, cp.lat, closedPoly) <= 45
  );

  return {
    areaKm2,
    perimeterKm: Math.round(perimeterKm),
    avgElevM,
    adjacentSettlementIds,
    nearbyFords,
  };
}

export const FORD_REQUIRED_WIDTH_M = 180;

export type RiverFordSuitability =
  | 'suitable'
  | 'too_narrow'
  | 'steep_rapids'
  | 'steep_gorge'
  | 'marsh_bog';

export interface RiverFordSample {
  lon: number;
  lat: number;
  distKm: number;
  progress01: number;
  elevM: number;
  gradientMPerKm: number;
  estimatedWidthM: number;
  minBankReliefM: number;
  suitability: RiverFordSuitability;
}

export interface RiverFordProfile {
  riverId: string;
  riverName: string;
  lengthKm: number;
  minWidthM: number;
  maxWidthM: number;
  samples: RiverFordSample[];
  cumKm: number[];
  suitableRuns: [number, number][][];
  optionalRuns: [number, number][][];
  unsuitableWideRuns: {
    coords: [number, number][];
    reason: Exclude<RiverFordSuitability, 'suitable' | 'too_narrow'>;
  }[];
  suitableKm: number;
  wideKm: number;
}

export interface RiverFordPointEvaluation {
  river: LinearFeature;
  distToRiverKm: number;
  snappedLon: number;
  snappedLat: number;
  estimatedWidthM: number;
  gradientMPerKm: number;
  minBankReliefM: number;
  suitability: RiverFordSuitability;
  reasonText: string;
}

export interface BlockingRiverCrossing {
  river: LinearFeature;
  crossingLon: number;
  crossingLat: number;
  estimatedWidthM: number;
}

export interface MajorRiverCrossingCheck {
  blocked: boolean;
  blockingRivers: LinearFeature[];
  blockingCrossings: BlockingRiverCrossing[];
  suggestedFords: Chokepoint[];
  candidatePath: [number, number][];
}

function pointInLonLatPolygon(lon: number, lat: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Estimates local river channel width (meters) along its downstream course (progress01: 0=source -> 1=mouth).
 * Width grows naturally with basin accumulation from upper headwaters to lower trunk, with slight
 * hydraulic narrowing in steep bedrock canyons.
 */
export function estimateLocalRiverWidthM(
  river: LinearFeature,
  progress01: number,
  gradientMPerKm: number
): number {
  const hydro = getRiverHydrology(river);
  const p = Math.max(0, Math.min(1, progress01));
  let baseWidth = 60;

  if (hydro.channelScale === 'canal_channel' || hydro.riverTier === 'canal') {
    baseWidth = 75 + 45 * p;
  } else if (hydro.channelScale === 'great_river') {
    // Yellow River & Yangtze: wide trunk channels soon after headwaters, broadening to >1km near mouth
    baseWidth = 135 + 1265 * Math.pow(p, 0.85);
  } else if (hydro.channelScale === 'major_river') {
    if (hydro.crossRule === 'ford_required') {
      // Han, Huai, Ji, Zhejiang: upper headwaters (<26% progress) are narrow/bridgeable (<180m),
      // while mid/lower trunk reaches expand to 180-490m and require dedicated river fords.
      baseWidth = 60 + 430 * Math.pow(p, 0.92);
    } else {
      // Wei, Fen, Xiang, Gan, Jialing, Min, Liao: largely bridgeable/wadeable (<180m) except very lowest confluence
      baseWidth = 35 + 155 * Math.pow(p, 1.15);
    }
  } else if (hydro.channelScale === 'regional_river') {
    baseWidth = 24 + 106 * Math.pow(p, 1.1);
  } else {
    baseWidth = 14 + 56 * Math.pow(p, 1.1);
  }

  // Steep bedrock gorges constrict channel width slightly
  if (hydro.riverTier !== 'canal' && gradientMPerKm >= 1.4) {
    baseWidth *= 0.82;
  }
  return Math.round(baseWidth);
}

export function getFordSuitabilityLabel(suitability: RiverFordSuitability): string {
  switch (suitability) {
    case 'suitable':
      return '宜建津渡';
    case 'too_narrow':
      return '可建支流/运河渡口';
    case 'steep_rapids':
      return '急流险滩';
    case 'steep_gorge':
      return '峡谷陡岸';
    case 'marsh_bog':
      return '沼泽漫滩';
  }
}

export function isFordSuitabilityBlocked(suitability: RiverFordSuitability): boolean {
  return (
    suitability === 'steep_rapids' ||
    suitability === 'steep_gorge' ||
    suitability === 'marsh_bog'
  );
}

const riverFordProfileCache = new WeakMap<DEMGrid, Map<string, RiverFordProfile>>();

export function getCachedRiverFordProfile(
  river: LinearFeature,
  dem: DEMGrid,
  usePaleoGeography: boolean
): RiverFordProfile {
  let demMap = riverFordProfileCache.get(dem);
  if (!demMap) {
    demMap = new Map<string, RiverFordProfile>();
    riverFordProfileCache.set(dem, demMap);
  }
  const cacheKey = `${river.id}|${usePaleoGeography ? 1 : 0}`;
  const cached = demMap.get(cacheKey);
  if (cached) return cached;

  const rawPts = river.points;
  const startRawElev =
    rawPts.length > 0
      ? Math.max(0, Math.round(sampleWaterwayThalwegAt(dem, rawPts[0][0], rawPts[0][1]).valleyElev))
      : 0;
  const endRawElev =
    rawPts.length > 0
      ? Math.max(
          0,
          Math.round(
            sampleWaterwayThalwegAt(dem, rawPts[rawPts.length - 1][0], rawPts[rawPts.length - 1][1])
              .valleyElev
          )
        )
      : 0;
  const pts: [number, number][] =
    rawPts.length >= 2 && startRawElev < endRawElev - 15 ? [...rawPts].reverse() : rawPts;

  const rawCumKm: number[] = [0];
  let lengthKm = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    lengthKm += haversineKm(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    rawCumKm.push(lengthKm);
  }

  const hydro = getRiverHydrology(river);
  const isCanal = hydro.riverTier === 'canal';
  const sampleCount = Math.max(24, Math.min(120, Math.round(lengthKm / 9) + 1));
  const resampled: { lon: number; lat: number; distKm: number }[] = [];
  if (pts.length >= 2 && lengthKm > 0) {
    let segIdx = 0;
    for (let s = 0; s < sampleCount; s++) {
      const targetKm = (s / (sampleCount - 1)) * lengthKm;
      while (segIdx < rawCumKm.length - 2 && rawCumKm[segIdx + 1] < targetKm) segIdx++;
      const segLen = Math.max(1e-6, rawCumKm[segIdx + 1] - rawCumKm[segIdx]);
      const t = Math.max(0, Math.min(1, (targetKm - rawCumKm[segIdx]) / segLen));
      resampled.push({
        lon: pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * t,
        lat: pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * t,
        distKm: targetKm,
      });
    }
  } else if (pts.length === 1) {
    resampled.push({ lon: pts[0][0], lat: pts[0][1], distKm: 0 });
  }

  // PAVA non-increasing thalweg elevations (identical to computeRiverHydrologyMetrics)
  const rawThalwegs = resampled.map((p) => sampleWaterwayThalwegAt(dem, p.lon, p.lat));
  const preSmooth = rawThalwegs.map((tw, i) => {
    const prev = rawThalwegs[Math.max(0, i - 1)].valleyElev;
    const next = rawThalwegs[Math.min(rawThalwegs.length - 1, i + 1)].valleyElev;
    return Math.max(0, prev * 0.25 + tw.valleyElev * 0.5 + next * 0.25);
  });
  const blocks: { sum: number; count: number; start: number; end: number }[] = [];
  for (let i = 0; i < preSmooth.length; i++) {
    blocks.push({ sum: preSmooth[i], count: 1, start: i, end: i });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sum / prev.count < last.sum / last.count) {
        prev.sum += last.sum;
        prev.count += last.count;
        prev.end = last.end;
        blocks.pop();
      } else break;
    }
  }
  const smoothElevs = new Array<number>(preSmooth.length);
  for (const b of blocks) {
    const avg = Math.max(0, Math.round(b.sum / b.count));
    for (let i = b.start; i <= b.end; i++) smoothElevs[i] = avg;
  }

  const rawGradients = resampled.map((p, i) => {
    let l = i;
    while (l > 0 && p.distKm - resampled[l].distKm < 12) l--;
    let r = i;
    while (r < resampled.length - 1 && resampled[r].distKm - p.distKm < 12) r++;
    const winKm = Math.max(10, resampled[r].distKm - resampled[l].distKm);
    return Math.max(0, smoothElevs[l] - smoothElevs[r]) / winKm;
  });

  const downstreamGradients = resampled.map((p, i) => {
    let r = i;
    while (r < resampled.length - 1 && resampled[r].distKm - p.distKm < 18) r++;
    const winKm = Math.max(8, resampled[r].distKm - p.distKm);
    return Math.max(0, smoothElevs[i] - smoothElevs[r]) / winKm;
  });

  // Active marsh bogs (mudflats/wetlands, not open lakes)
  const activeBogs = MARSH_ZONES.filter(
    (m) => m.kind === 'marsh' && (!m.paleoOnly || usePaleoGeography)
  );

  const samples: RiverFordSample[] = resampled.map((p, i) => {
    const prevG = rawGradients[Math.max(0, i - 1)];
    const curG = rawGradients[i];
    const nextG = rawGradients[Math.min(rawGradients.length - 1, i + 1)];
    const grad = Number(Math.max(prevG * 0.22 + curG * 0.56 + nextG * 0.22, curG * 0.85).toFixed(2));
    const downGrad = downstreamGradients[i];
    const progress01 = lengthKm > 0 ? p.distKm / lengthKm : 0;
    const widthM = estimateLocalRiverWidthM(river, progress01, grad);

    // Sample transverse left/right bank relief at ±10km perpendicular to local river tangent
    const pPrev = resampled[Math.max(0, i - 1)];
    const pNext = resampled[Math.min(resampled.length - 1, i + 1)];
    const cosLat = Math.cos((p.lat * Math.PI) / 180);
    const tx = (pNext.lon - pPrev.lon) * cosLat;
    const ty = pNext.lat - pPrev.lat;
    const tLen = Math.hypot(tx, ty) || 1;
    // Perpendicular unit vector in km -> deg
    const nxDeg = (-ty / tLen) * (10 / (111.32 * Math.max(0.3, cosLat)));
    const nyDeg = (tx / tLen) * (10 / 110.57);
    const leftElev = sampleElevationAt(dem, p.lon + nxDeg, p.lat + nyDeg);
    const rightElev = sampleElevationAt(dem, p.lon - nxDeg, p.lat - nyDeg);
    const leftRelief = Math.max(0, leftElev - smoothElevs[i]);
    const rightRelief = Math.max(0, rightElev - smoothElevs[i]);
    const minBankReliefM = Math.round(Math.min(leftRelief, rightRelief));
    const avgBankReliefM = (leftRelief + rightRelief) * 0.5;

    let inBog = false;
    for (const bog of activeBogs) {
      if (pointInLonLatPolygon(p.lon, p.lat, bog.polygon)) {
        inBog = true;
        break;
      }
    }

    let suitability: RiverFordSuitability;
    if (!isCanal && ((grad >= 1.4 && downGrad >= 0.75) || grad >= 3.2)) {
      // Interior rapids/cataract reaches (gorge exits like Mengjin flatten immediately downstream and remain fordable)
      suitability = 'steep_rapids';
    } else if (!isCanal && (minBankReliefM >= 260 || (avgBankReliefM >= 380 && minBankReliefM >= 180))) {
      suitability = 'steep_gorge';
    } else if (inBog) {
      suitability = 'marsh_bog';
    } else if (widthM < FORD_REQUIRED_WIDTH_M) {
      suitability = 'too_narrow';
    } else {
      suitability = 'suitable';
    }

    return {
      lon: p.lon,
      lat: p.lat,
      distKm: Number(p.distKm.toFixed(1)),
      progress01,
      elevM: smoothElevs[i],
      gradientMPerKm: grad,
      estimatedWidthM: widthM,
      minBankReliefM,
      suitability,
    };
  });

  // Smooth isolated 1-sample suitability flickers so map highlights stay clean
  for (let i = 1; i < samples.length - 1; i++) {
    if (
      samples[i - 1].suitability === samples[i + 1].suitability &&
      samples[i].suitability !== samples[i - 1].suitability
    ) {
      samples[i].suitability = samples[i - 1].suitability;
    }
  }

  // Group into contiguous runs for fast map rendering
  const suitableRuns: [number, number][][] = [];
  const optionalRuns: [number, number][][] = [];
  const unsuitableWideRuns: {
    coords: [number, number][];
    reason: Exclude<RiverFordSuitability, 'suitable' | 'too_narrow'>;
  }[] = [];
  let suitableKm = 0;
  let wideKm = 0;

  let curSuitable: [number, number][] = [];
  let curOptional: [number, number][] = [];
  let curUnsuitable: {
    coords: [number, number][];
    reason: Exclude<RiverFordSuitability, 'suitable' | 'too_narrow'>;
  } | null = null;

  const flushSuitable = () => {
    if (curSuitable.length >= 2) suitableRuns.push(curSuitable);
    curSuitable = [];
  };
  const flushOptional = () => {
    if (curOptional.length >= 2) optionalRuns.push(curOptional);
    curOptional = [];
  };
  const flushUnsuitable = () => {
    if (curUnsuitable && curUnsuitable.coords.length >= 2) {
      unsuitableWideRuns.push(curUnsuitable);
    }
    curUnsuitable = null;
  };

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const segKm = Math.max(0, b.distKm - a.distKm);
    const isWide = a.estimatedWidthM >= FORD_REQUIRED_WIDTH_M;
    if (isWide) wideKm += segKm;

    if (a.suitability === 'suitable') {
      suitableKm += segKm;
      flushOptional();
      flushUnsuitable();
      if (curSuitable.length === 0) curSuitable.push([a.lon, a.lat]);
      curSuitable.push([b.lon, b.lat]);
    } else if (a.suitability === 'too_narrow') {
      flushSuitable();
      flushUnsuitable();
      if (curOptional.length === 0) curOptional.push([a.lon, a.lat]);
      curOptional.push([b.lon, b.lat]);
    } else {
      flushSuitable();
      flushOptional();
      if (curUnsuitable && curUnsuitable.reason === a.suitability) {
        curUnsuitable.coords.push([b.lon, b.lat]);
      } else {
        flushUnsuitable();
        curUnsuitable = {
          coords: [
            [a.lon, a.lat],
            [b.lon, b.lat],
          ],
          reason: a.suitability,
        };
      }
    }
  }
  flushSuitable();
  flushOptional();
  flushUnsuitable();

  const minWidthM = samples.length > 0 ? Math.min(...samples.map((s) => s.estimatedWidthM)) : 0;
  const maxWidthM = samples.length > 0 ? Math.max(...samples.map((s) => s.estimatedWidthM)) : 0;

  const profile: RiverFordProfile = {
    riverId: river.id,
    riverName: river.name,
    lengthKm: Math.round(lengthKm),
    minWidthM,
    maxWidthM,
    samples,
    cumKm: samples.map((s) => s.distKm),
    suitableRuns,
    optionalRuns,
    unsuitableWideRuns,
    suitableKm: Math.round(suitableKm),
    wideKm: Math.round(wideKm),
  };

  demMap.set(cacheKey, profile);
  return profile;
}

export function evaluateRiverPointFordProfile(
  river: LinearFeature,
  lon: number,
  lat: number,
  dem: DEMGrid,
  usePaleoGeography: boolean
): RiverFordPointEvaluation {
  const profile = getCachedRiverFordProfile(river, dem, usePaleoGeography);
  const sampleCoords: [number, number][] = profile.samples.map((s) => [s.lon, s.lat]);
  const proj = closestPointOnLonLatPolyline(lon, lat, sampleCoords);

  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < profile.samples.length; i++) {
    const s = profile.samples[i];
    const d = haversineKm(proj.lon, proj.lat, s.lon, s.lat);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }

  const s = profile.samples[bestIdx] ?? {
    lon: proj.lon,
    lat: proj.lat,
    distKm: 0,
    progress01: 0,
    elevM: 0,
    gradientMPerKm: 0,
    estimatedWidthM: 60,
    minBankReliefM: 0,
    suitability: 'too_narrow' as RiverFordSuitability,
  };

  let reasonText = '';
  if (s.suitability === 'suitable') {
    reasonText = `宽约 ${s.estimatedWidthM}m · 坡降 ${s.gradientMPerKm.toFixed(2)} m/km，水缓岸平宜建宽河津渡`;
  } else if (s.suitability === 'too_narrow') {
    reasonText = `该段河宽约 ${s.estimatedWidthM}m（<${FORD_REQUIRED_WIDTH_M}m），可设支流/运河渡口（陆路亦允许直跨）`;
  } else if (s.suitability === 'steep_rapids') {
    reasonText = `该段坡降达 ${s.gradientMPerKm.toFixed(2)} m/km，属急流险滩，水流湍急不宜摆渡`;
  } else if (s.suitability === 'steep_gorge') {
    reasonText = `该段两岸峡谷高差约 ${s.minBankReliefM}m，陡崖绝壁车马难以下滩建渡`;
  } else {
    reasonText = `该段陷入沼泽漫滩，岸基泥泞分汊，不宜修筑稳固津渡`;
  }

  return {
    river,
    distToRiverKm: proj.distKm,
    snappedLon: proj.lon,
    snappedLat: proj.lat,
    estimatedWidthM: s.estimatedWidthM,
    gradientMPerKm: s.gradientMPerKm,
    minBankReliefM: s.minBankReliefM,
    suitability: s.suitability,
    reasonText,
  };
}

/**
 * Evaluates a geographic point against the closest active natural river / canal (within `maxDistKm`)
 * for interactive ford placement and geomorphological validation.
 */
export function evaluateNearestRiverFordSuitability(
  lon: number,
  lat: number,
  dem: DEMGrid,
  usePaleoGeography: boolean,
  maxDistKm = 24,
  era?: EraId
): RiverFordPointEvaluation | null {
  const rivers = getActiveRivers(usePaleoGeography, era);
  let best: RiverFordPointEvaluation | null = null;
  for (const rv of rivers) {
    if (rv.points.length < 2) continue;
    const coarse = closestPointOnLonLatPolyline(lon, lat, rv.points);
    if (coarse.distKm > maxDistKm) continue;
    const ev = evaluateRiverPointFordProfile(rv, lon, lat, dem, usePaleoGeography);
    if (ev.distToRiverKm <= maxDistKm && (!best || ev.distToRiverKm < best.distToRiverKm)) {
      best = ev;
    }
  }
  return best;
}

function segmentIntersection2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): { t: number; u: number; x: number; y: number } | null {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-12) return null;
  const qpX = cx - ax;
  const qpY = cy - ay;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { t, u, x: ax + t * rX, y: ay + t * rY };
  }
  return null;
}

/**
 * Per-Reach River-Width Crossing Guard for land routes (`official_road` / `mountain_trail`).
 * Instead of blanket whole-river blocking, inspects the exact crossing point along each active river:
 * - Narrow/shallow reaches (`estimatedWidthM < FORD_REQUIRED_WIDTH_M` = 180m) may be crossed directly by land roads.
 * - Wide trunk reaches (`estimatedWidthM >= 180m`) block direct land crossing unless at least one endpoint
 *   is a `river_ford` situated on that river (<= 28 km).
 */
export function detectMajorRiverCrossingForLandRoute(
  fromNode: { id: string; lon: number; lat: number; kind: 'settlement' | 'mountain_pass' | 'river_ford' },
  toNode: { id: string; lon: number; lat: number; kind: 'settlement' | 'mountain_pass' | 'river_ford' },
  routeType: RouteType,
  dem: DEMGrid,
  config: VoronoiConfig,
  chokepoints: Chokepoint[],
  existingPath?: [number, number][]
): MajorRiverCrossingCheck {
  if (routeType === 'river_way') {
    return {
      blocked: false,
      blockingRivers: [],
      blockingCrossings: [],
      suggestedFords: [],
      candidatePath: existingPath ?? [],
    };
  }

  let path = existingPath;
  if (!path || path.length < 2) {
    const tempNodes: Record<string, Chokepoint> = {
      [fromNode.id]: {
        id: fromNode.id,
        name: fromNode.id,
        modernRef: '',
        kind: fromNode.kind === 'river_ford' ? 'river_ford' : 'mountain_pass',
        tier: 'medium',
        lon: fromNode.lon,
        lat: fromNode.lat,
      },
      [toNode.id]: {
        id: toNode.id,
        name: toNode.id,
        modernRef: '',
        kind: toNode.kind === 'river_ford' ? 'river_ford' : 'mountain_pass',
        tier: 'medium',
        lon: toNode.lon,
        lat: toNode.lat,
      },
    };
    const tempRoute: RouteEdge = {
      id: '__crossing_check__',
      from: fromNode.id,
      to: toNode.id,
      routeType,
      chokepointIds: [],
    };
    path = computeRoutePath(tempRoute, {}, tempNodes, dem, config);
  }

  if (path.length < 2) {
    return {
      blocked: false,
      blockingRivers: [],
      blockingCrossings: [],
      suggestedFords: [],
      candidatePath: path,
    };
  }

  const pathCumKm: number[] = [0];
  for (let i = 0; i < path.length - 1; i++) {
    pathCumKm.push(pathCumKm[i] + haversineKm(path[i][0], path[i][1], path[i + 1][0], path[i + 1][1]));
  }

  const activeRivers = getActiveRivers(config.usePaleoGeography).filter((rv) => rv.points.length >= 2);
  const blockingRivers: LinearFeature[] = [];
  const blockingCrossings: BlockingRiverCrossing[] = [];
  const suggestedFordMap = new Map<string, { cp: Chokepoint; scoreKm: number }>();

  for (const rv of activeRivers) {
    // Quick skip: rivers whose max width never reaches FORD_REQUIRED_WIDTH_M can always be crossed directly
    const fordProfile = getCachedRiverFordProfile(rv, dem, config.usePaleoGeography);
    if (fordProfile.maxWidthM < FORD_REQUIRED_WIDTH_M) continue;

    // Exempt if either endpoint is a river_ford situated on this river (<= 28 km)
    if (
      fromNode.kind === 'river_ford' &&
      closestPointOnLonLatPolyline(fromNode.lon, fromNode.lat, rv.points).distKm <= 28
    ) {
      continue;
    }
    if (
      toNode.kind === 'river_ford' &&
      closestPointOnLonLatPolyline(toNode.lon, toNode.lat, rv.points).distKm <= 28
    ) {
      continue;
    }

    const hits: { segIdx: number; pathKm: number; lon: number; lat: number }[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const [ax, ay] = path[i];
      const [bx, by] = path[i + 1];
      const segLenKm = pathCumKm[i + 1] - pathCumKm[i];
      const minPx = Math.min(ax, bx);
      const maxPx = Math.max(ax, bx);
      const minPy = Math.min(ay, by);
      const maxPy = Math.max(ay, by);
      for (let j = 0; j < rv.points.length - 1; j++) {
        const [cx, cy] = rv.points[j];
        const [dx, dy] = rv.points[j + 1];
        if (Math.max(cx, dx) < minPx || Math.min(cx, dx) > maxPx) continue;
        if (Math.max(cy, dy) < minPy || Math.min(cy, dy) > maxPy) continue;
        const hit = segmentIntersection2D(ax, ay, bx, by, cx, cy, dx, dy);
        if (hit) {
          const hitKm = pathCumKm[i] + hit.t * segLenKm;
          if (hits.length === 0 || Math.abs(hitKm - hits[hits.length - 1].pathKm) > 0.5) {
            hits.push({ segIdx: i, pathKm: hitKm, lon: hit.x, lat: hit.y });
          }
        }
      }
    }

    if (hits.length === 0) continue;

    let trueCrossingHit: { lon: number; lat: number } | null = null;
    if (hits.length % 2 === 1) {
      trueCrossingHit = hits[Math.floor(hits.length / 2)];
    } else {
      for (let h = 0; h < hits.length - 1; h += 2) {
        const startIdx = hits[h].segIdx + 1;
        const endIdx = hits[h + 1].segIdx;
        let maxExcursion = 0;
        for (let k = startIdx; k <= endIdx && k < path.length; k++) {
          const d = closestPointOnLonLatPolyline(path[k][0], path[k][1], rv.points).distKm;
          if (d > maxExcursion) maxExcursion = d;
        }
        if (maxExcursion >= 10) {
          trueCrossingHit = hits[h];
          break;
        }
      }
    }

    if (!trueCrossingHit) continue;

    // Ignore hairline centerline touch right at an endpoint that literally sits on the river centerline (<= 2 km)
    const fromDistToRv = closestPointOnLonLatPolyline(fromNode.lon, fromNode.lat, rv.points).distKm;
    const toDistToRv = closestPointOnLonLatPolyline(toNode.lon, toNode.lat, rv.points).distKm;
    if (
      (fromDistToRv <= 2.0 && haversineKm(trueCrossingHit.lon, trueCrossingHit.lat, fromNode.lon, fromNode.lat) <= 4.0) ||
      (toDistToRv <= 2.0 && haversineKm(trueCrossingHit.lon, trueCrossingHit.lat, toNode.lon, toNode.lat) <= 4.0)
    ) {
      continue;
    }

    // Evaluate local channel width at the EXACT crossing point!
    const evalAtCrossing = evaluateRiverPointFordProfile(
      rv,
      trueCrossingHit.lon,
      trueCrossingHit.lat,
      dem,
      config.usePaleoGeography
    );
    if (evalAtCrossing.estimatedWidthM < FORD_REQUIRED_WIDTH_M) {
      // Narrow/shallow reach of this river -> land route can bridge or wade directly!
      continue;
    }

    blockingRivers.push(rv);
    blockingCrossings.push({
      river: rv,
      crossingLon: trueCrossingHit.lon,
      crossingLat: trueCrossingHit.lat,
      estimatedWidthM: evalAtCrossing.estimatedWidthM,
    });

    for (const cp of chokepoints) {
      if (cp.kind !== 'river_ford') continue;
      if (closestPointOnLonLatPolyline(cp.lon, cp.lat, rv.points).distKm <= 30) {
        const scoreKm =
          haversineKm(fromNode.lon, fromNode.lat, cp.lon, cp.lat) +
          haversineKm(cp.lon, cp.lat, toNode.lon, toNode.lat);
        const prev = suggestedFordMap.get(cp.id);
        if (!prev || scoreKm < prev.scoreKm) {
          suggestedFordMap.set(cp.id, { cp, scoreKm });
        }
      }
    }
  }

  const suggestedFords = Array.from(suggestedFordMap.values())
    .sort((a, b) => a.scoreKm - b.scoreKm)
    .slice(0, 3)
    .map((x) => x.cp);

  return {
    blocked: blockingRivers.length > 0,
    blockingRivers,
    blockingCrossings,
    suggestedFords,
    candidatePath: path,
  };
}



