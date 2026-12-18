import {
  BorderType,
  DEMGrid,
  RouteEdge,
  Settlement,
  TerritoryAdjacency,
  TerritoryStats,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';
import { gridToLonLat, lonLatToGrid } from './demGenerator';

// Fast typed binary min-heap for multi-source Dijkstra on 45k grid cells
class MinHeap {
  private keys: Float32Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  push(key: number, val: number) {
    if (this.size >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float32Array(nextCap);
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

  pop(): { key: number; val: number } {
    const key = this.keys[0];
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
    return { key, val };
  }
}

// Simplify polyline using Douglas-Peucker for compact, clean GeoJSON polygons
function simplifyRing(pts: [number, number][], epsilon: number): [number, number][] {
  if (pts.length <= 4) return pts;

  const perpDist = (p: [number, number], a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-10) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };

  const dp = (list: [number, number][]): [number, number][] => {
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

  const simplified = dp(pts);
  if (simplified.length >= 3) {
    const first = simplified[0];
    const last = simplified[simplified.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      simplified.push([first[0], first[1]]);
    }
  }
  return simplified;
}

// Moore-neighbor contour tracing for extracting a clean GeoJSON Polygon ring from ownerIndex raster
function traceTerritoryPolygon(
  ownerIndex: Int16Array,
  targetIdx: number,
  width: number,
  height: number,
  dem: DEMGrid
): [number, number][] {
  // Find topmost-leftmost pixel belonging to targetIdx
  let startX = -1;
  let startY = -1;
  outer: for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (ownerIndex[y * width + x] === targetIdx) {
        startX = x;
        startY = y;
        break outer;
      }
    }
  }
  if (startX === -1) return [];

  // 8-neighborhood clockwise starting from West
  const dx = [-1, -1, 0, 1, 1, 1, 0, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];

  const isOwned = (x: number, y: number) =>
    x >= 0 && x < width && y >= 0 && y < height && ownerIndex[y * width + x] === targetIdx;

  const rawPoints: [number, number][] = [];
  let cx = startX;
  let cy = startY;
  let dir = 0; // came from West (outside)
  const maxSteps = 2200;

  for (let step = 0; step < maxSteps; step++) {
    const [lon, lat] = gridToLonLat(cx, cy, width, height, dem.bounds);
    rawPoints.push([Number(lon.toFixed(3)), Number(lat.toFixed(3))]);

    let found = false;
    const startSearch = (dir + 5) % 8; // backtrack slightly to sweep clockwise
    for (let k = 0; k < 8; k++) {
      const nd = (startSearch + k) % 8;
      const nx = cx + dx[nd];
      const ny = cy + dy[nd];
      if (isOwned(nx, ny)) {
        cx = nx;
        cy = ny;
        dir = nd;
        found = true;
        break;
      }
    }
    if (!found) break;
    if (cx === startX && cy === startY && step > 2) break;
  }

  if (rawPoints.length < 3) return rawPoints;
  rawPoints.push(rawPoints[0]);
  return simplifyRing(rawPoints, 0.085);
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

export function computeRouteMetrics(
  route: RouteEdge,
  settlementsById: Record<string, Settlement>,
  dem: DEMGrid,
  config: VoronoiConfig
): { distanceKm: number; travelCost: number; maxElevationM: number; crossesMountain: boolean; crossesRiver: boolean } {
  const a = settlementsById[route.from];
  const b = settlementsById[route.to];
  if (!a || !b) {
    return { distanceKm: 0, travelCost: 0, maxElevationM: 0, crossesMountain: false, crossesRiver: false };
  }

  const distKm = haversineKm(a.lon, a.lat, b.lon, b.lat);
  const steps = Math.max(12, Math.round(distKm / 12));
  let costAcc = 0;
  let maxElev = 0;
  let mtnHits = 0;
  let riverHits = 0;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lon = a.lon + (b.lon - a.lon) * t;
    const lat = a.lat + (b.lat - a.lat) * t;
    const [gx, gy] = lonLatToGrid(lon, lat, dem.width, dem.height, dem.bounds);
    const x = Math.max(0, Math.min(dem.width - 1, Math.round(gx)));
    const y = Math.max(0, Math.min(dem.height - 1, Math.round(gy)));
    const idx = y * dem.width + x;

    const elev = dem.elevation[idx];
    if (elev > maxElev) maxElev = elev;
    const mtn = dem.isMountainBarrier[idx] / 255;
    if (mtn > 0.35) mtnHits++;
    if (dem.isRiver[idx]) riverHits++;

    let stepCost = 1 + dem.slope[idx] * config.slopeWeight * 0.65 + mtn * (config.mountainPenalty * 0.25);
    if (route.routeType === 'river_way') stepCost *= 0.65;
    if (route.routeType === 'mountain_trail') stepCost *= 1.15;
    costAcc += stepCost;
  }

  const avgMult = costAcc / (steps + 1);
  // Express travelCost in approximate ancient army marching days (~28 km/day on plains)
  const travelDays = (distKm / 28) * avgMult;

  return {
    distanceKm: Math.round(distKm),
    travelCost: Number(travelDays.toFixed(1)),
    maxElevationM: Math.round(maxElev),
    crossesMountain: mtnHits >= 2 || maxElev > 1150,
    crossesRiver: riverHits >= 1,
  };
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

  // 1. Build per-pixel traversal cost raster
  for (let i = 0; i < total; i++) {
    if (!isLand[i]) {
      costField[i] = 9999;
      continue;
    }
    const mtnNorm = isMountainBarrier[i] / 255;
    const elevFactor = elevation[i] > 1400 ? ((elevation[i] - 1400) / 1400) * 1.4 : 0;
    const slopePenalty = slope[i] * config.slopeWeight;
    const mountainPenalty = mtnNorm * mtnNorm * config.mountainPenalty;
    const riverPenalty = isRiver[i] ? config.riverPenalty : 0;
    costField[i] = 1.0 + slopePenalty + mountainPenalty + riverPenalty + elevFactor;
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
      const heap = new MinHeap(total * 2);
      const seedWeights = new Float32Array(settlements.length);

      for (let s = 0; s < settlements.length; s++) {
        const st = settlements[s];
        seedWeights[s] = Math.max(0.45, st.voronoiWeight);
        const [gx, gy] = lonLatToGrid(st.lon, st.lat, width, height, dem.bounds);
        const sx = Math.max(0, Math.min(width - 1, Math.round(gx)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(gy)));
        const sIdx = sy * width + sx;
        if (isLand[sIdx]) {
          distanceCost[sIdx] = 0;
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
                  distanceCost[nIdx] = 0;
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
        if (curDist > distanceCost[curIdx]) continue;

        const owner = ownerIndex[curIdx];
        const invWeight = 1.0 / seedWeights[owner];
        const cx = curIdx % width;
        const cy = (curIdx - cx) / width;

        for (let k = 0; k < 8; k++) {
          const nx = cx + nDx[k];
          const ny = cy + nDy[k];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (!isLand[nIdx]) continue;

          const edgeCost = ((costField[curIdx] + costField[nIdx]) * 0.5) * stepLen[k] * invWeight;
          const nextDist = curDist + edgeCost;
          if (nextDist < distanceCost[nIdx]) {
            distanceCost[nIdx] = nextDist;
            ownerIndex[nIdx] = owner;
            heap.push(nextDist, nIdx);
          }
        }
      }
    }
  }

  // 2. Compute border mask, terrain composition stats, and auto-detected border adjacencies
  const pixelCounts = new Int32Array(settlements.length);
  const elevSums = new Float64Array(settlements.length);
  const elevMaxs = new Float32Array(settlements.length);
  const plainCounts = new Int32Array(settlements.length);
  const hillCounts = new Int32Array(settlements.length);
  const mountainCounts = new Int32Array(settlements.length);
  const waterCounts = new Int32Array(settlements.length);

  // Pair adjacency accumulators: key = "minIdx_maxIdx"
  const pairStats = new Map<
    string,
    { a: number; b: number; len: number; mtnHits: number; riverHits: number }
  >();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const o = ownerIndex[idx];
      if (o < 0) continue;

      pixelCounts[o]++;
      const elev = elevation[idx];
      elevSums[o] += elev;
      if (elev > elevMaxs[o]) elevMaxs[o] = elev;

      if (isRiver[idx]) {
        waterCounts[o]++;
      } else if (elev > 1050 || isMountainBarrier[idx] > 110) {
        mountainCounts[o]++;
      } else if (elev > 380 || slope[idx] > 0.24) {
        hillCounts[o]++;
      } else {
        plainCounts[o]++;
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

  // Build route lookup for linking auto-detected adjacencies to explicit route edges
  const routeLookup = new Map<string, string>();
  for (const r of routes) {
    routeLookup.set(`${r.from}|${r.to}`, r.id);
    routeLookup.set(`${r.to}|${r.from}`, r.id);
  }

  // Approximate km² per grid pixel at 34°N
  const kmPerPxX = ((dem.bounds.lonMax - dem.bounds.lonMin) * 92) / width;
  const kmPerPxY = ((dem.bounds.latMax - dem.bounds.latMin) * 111) / height;
  const km2PerPx = kmPerPxX * kmPerPxY;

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
    const linkedRouteId = routeLookup.get(`${idA}|${idB}`);

    adjByIdx[rec.a].push({
      neighborId: idB,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId,
    });
    adjByIdx[rec.b].push({
      neighborId: idA,
      borderLengthPx: rec.len,
      borderType,
      passableWithoutChokepoint: borderType === 'plain',
      linkedRouteId,
    });
  }

  const statsById: Record<string, TerritoryStats> = {};
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    const px = Math.max(1, pixelCounts[i]);
    const polygonCoords = traceTerritoryPolygon(ownerIndex, i, width, height, dem);
    statsById[s.id] = {
      settlementId: s.id,
      pixelCount: pixelCounts[i],
      areaKm2Approx: Math.round(pixelCounts[i] * km2PerPx),
      avgElevationM: Math.round(elevSums[i] / px),
      maxElevationM: Math.round(elevMaxs[i]),
      terrainComposition: {
        plain: Number((plainCounts[i] / px).toFixed(2)),
        hill: Number((hillCounts[i] / px).toFixed(2)),
        mountain: Number((mountainCounts[i] / px).toFixed(2)),
        water: Number((waterCounts[i] / px).toFixed(2)),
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
