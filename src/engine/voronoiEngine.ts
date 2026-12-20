import {
  BorderType,
  Chokepoint,
  DEMGrid,
  RouteEdge,
  RouteType,
  Settlement,
  TerritoryAdjacency,
  TerritoryStats,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';
import { getActiveRivers, gridToLonLat, lonLatToGrid } from './demGenerator';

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
      cost += config.riverPenalty * riverScale;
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
    cost += config.riverPenalty * riverScale;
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
          : isRiver[idx]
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
        riverCrossingPen;
    } else {
      base =
        1.0 +
        s * (4.5 + config.slopeWeight * 0.85) +
        m * m * (6.5 + config.mountainPenalty * 1.15) +
        elevPen +
        riverCrossingPen;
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
  const maxExpansions = 18000;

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
  if (coords.length <= 2) return coords;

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
  const a = settlementsById[route.from];
  const b = settlementsById[route.to];
  if (!a || !b) return [];

  const midPasses: [number, number][] = [];
  if (route.routeType !== 'river_way') {
    const validPasses: Chokepoint[] = [];
    for (const cid of route.chokepointIds) {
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

    const segCoords: [number, number][] = segPixels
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
    const a = settlementsById[r.from];
    const b = settlementsById[r.to];
    if (!a || !b) {
      result[r.id] = [];
      continue;
    }
    let passSig = '';
    if (r.routeType !== 'river_way' && r.chokepointIds.length > 0) {
      const parts: string[] = [];
      for (const cid of r.chokepointIds) {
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

export function computeRouteMetrics(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  dem: DEMGrid,
  config: VoronoiConfig,
  pathCoords?: [number, number][]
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
  const a = settlementsById[route.from];
  const b = settlementsById[route.to];
  if (!a || !b) {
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

  const pts: [number, number][] =
    pathCoords && pathCoords.length >= 2
      ? pathCoords
      : [
          [a.lon, a.lat],
          [b.lon, b.lat],
        ];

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
        includeRiverCrossingPenalty: route.routeType !== 'river_way',
        riverPenaltyScale: 0.45,
      });

      if (sample.elev > maxElev) maxElev = sample.elev;
      if (sample.isRiver) riverHits++;

      const segCost = route.routeType === 'river_way' ? 0.65 : sample.cost;
      if (segCost > maxSegCost) maxSegCost = segCost;
      if (segCost > 3.2) mtnHits++;

      if (route.routeType === 'river_way') {
        smoothKm += subKm;
        weightedCostKm += subKm * 0.62;
      } else {
        if (segCost < 1.9) smoothKm += subKm;
        else if (segCost < 3.5) moderateKm += subKm;
        else hardKm += subKm;

        let stepMult = 1 + (segCost - 1) * 0.48;
        if (route.routeType === 'mountain_trail') stepMult *= 1.12;
        weightedCostKm += subKm * stepMult;
      }
    }
  }

  const denom = Math.max(1e-3, totalDistKm);
  // Distance-weighted mean terrain resistance factor (1.00x = flat plain, <1.0x = waterway, >2.0x = rugged mountain)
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

      // Accumulate effective habitable territory geomorphology (Hammond/USGS 9km local relief + real marsh/river area)
      if (distanceCost[idx] <= effectiveCostCap) {
        if (geo) {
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

  // Build dual-channel route lookups (land + waterway) for linking auto-detected adjacencies
  const landRouteLookup = new Map<string, string>();
  const waterRouteLookup = new Map<string, string>();
  for (const r of routes) {
    const targetMap = r.routeType === 'river_way' ? waterRouteLookup : landRouteLookup;
    targetMap.set(`${r.from}|${r.to}`, r.id);
    targetMap.set(`${r.to}|${r.from}`, r.id);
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
    const linkedRouteId = landRouteLookup.get(`${idA}|${idB}`);
    const linkedWaterRouteId = waterRouteLookup.get(`${idA}|${idB}`);

    adjByIdx[rec.a].push({
      neighborId: idB,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId,
      linkedWaterRouteId,
    });
    adjByIdx[rec.b].push({
      neighborId: idA,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId,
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
    const polygonCoords = traceTerritoryPolygon(ownerIndex, i, width, height, dem);
    statsById[s.id] = {
      settlementId: s.id,
      pixelCount: Math.max(1, Math.round(areaKm2)), // Effective area weight for faction/region aggregates
      areaKm2Approx: Math.round(areaKm2),
      totalVoronoiAreaKm2: Math.round(rawAreaKm2[i]),
      avgElevationM: avgElev,
      maxElevationM: maxElev,
      terrainComposition,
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
