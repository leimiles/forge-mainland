import { CHINA_BOUNDS, MARSH_ZONES, MOUNTAIN_RIDGES, RIVERS } from '../data/warringStatesData';
import { DEMGrid, EraId, GeoBounds, LinearFeature } from '../types/mapTypes';

export const DEM_WIDTH = 300;
export const DEM_HEIGHT = 236;

// Simplified eastern China coastline polygon (counter-clockwise / closed) covering modern shore.
// Anything west/inland of this coastal boundary inside our bounding box is land.
const MODERN_COAST_POINTS: [number, number][] = [
  [123.5, 42.0],
  [123.5, 39.8],
  [122.4, 39.1], // Liaodong
  [121.2, 38.8], // Dalian tip
  [121.9, 39.9],
  [121.1, 40.8], // Liaodong Bay head
  [119.8, 40.0], // Shanhaiguan
  [118.8, 39.1],
  [117.75, 39.0], // Tianjin modern coast
  [117.95, 38.1],
  [119.1, 37.55], // Yellow river delta
  [120.2, 37.35], // Laizhou Bay
  [121.5, 37.55],
  [122.65, 37.35], // Shandong tip
  [121.8, 36.75],
  [120.4, 36.05], // Qingdao
  [119.35, 35.05], // Rizhao / Lianyungang
  [119.85, 34.4],
  [120.85, 33.1], // Yancheng
  [121.95, 31.65], // Yangtze mouth
  [121.85, 30.85],
  [120.9, 30.25], // Hangzhou Bay
  [122.15, 29.85], // Ningbo
  [121.6, 28.4], // Taizhou
  [120.6, 27.1], // Wenzhou
  [119.7, 25.9], // Fuzhou
  [119.0, 25.5],
];

// Paleo-coastline (Warring States BCE ~400): Tianjin / Hebei and Northern Jiangsu shorelines sat ~40-70km further inland
const PALEO_COAST_POINTS: [number, number][] = [
  [123.5, 42.0],
  [123.5, 39.8],
  [122.4, 39.1],
  [121.2, 38.8],
  [121.9, 39.9],
  [121.1, 40.8],
  [119.7, 40.0],
  [118.4, 39.15],
  [117.15, 39.05], // Ancient Bohai shoreline inland near modern Tianjin west
  [117.35, 38.15],
  [118.35, 37.45], // Before modern Yellow River delta
  [119.9, 37.2],
  [121.4, 37.5],
  [122.65, 37.35],
  [121.8, 36.75],
  [120.4, 36.05],
  [119.25, 35.0],
  [119.4, 34.1], // Ancient Subei coastline further west
  [120.1, 32.8],
  [120.95, 31.9], // Ancient Yangtze estuary wider funnel
  [121.2, 31.1],
  [120.7, 30.25],
  [122.0, 29.8],
  [121.5, 28.4],
  [120.55, 27.1],
  [119.65, 25.9],
  [118.95, 25.5],
];

function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function getPolygonBBox(poly: [number, number][]): [number, number, number, number] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x, y] = poly[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, maxX, minY, maxY];
}

function buildLandPolygon(coast: [number, number][]): [number, number][] {
  return [
    [100.0, 43.0],
    [124.0, 43.0],
    ...coast,
    [119.0, 24.5],
    [100.0, 24.5],
  ];
}

// Deterministic value noise for realistic terrain micro-relief
function hash2(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number): number {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    v += amp * smoothNoise(x * freq, y * freq);
    freq *= 2.05;
    amp *= 0.48;
  }
  return v;
}

function distToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

function minDistToPolyline(lon: number, lat: number, pts: [number, number][]): number {
  let minSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const dSq = distToSegmentSq(lon, lat, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

function gaussian2D(
  lon: number,
  lat: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): number {
  const dx = (lon - cx) / rx;
  const dy = (lat - cy) / ry;
  return Math.exp(-(dx * dx + dy * dy));
}

export function gridToLonLat(
  gx: number,
  gy: number,
  width: number,
  height: number,
  bounds: GeoBounds = CHINA_BOUNDS
): [number, number] {
  const lon = bounds.lonMin + (gx / (width - 1)) * (bounds.lonMax - bounds.lonMin);
  const lat = bounds.latMax - (gy / (height - 1)) * (bounds.latMax - bounds.latMin);
  return [lon, lat];
}

export function lonLatToGrid(
  lon: number,
  lat: number,
  width: number,
  height: number,
  bounds: GeoBounds = CHINA_BOUNDS
): [number, number] {
  const gx = ((lon - bounds.lonMin) / (bounds.lonMax - bounds.lonMin)) * (width - 1);
  const gy = ((bounds.latMax - lat) / (bounds.latMax - bounds.latMin)) * (height - 1);
  return [gx, gy];
}

export function getActiveRivers(usePaleoGeography: boolean, era?: EraId): LinearFeature[] {
  return RIVERS.filter((r) => {
    if (usePaleoGeography && r.modernOnly) return false;
    if (!usePaleoGeography && r.paleoOnly) return false;
    if (era && r.activeEras && !r.activeEras.includes(era)) return false;
    return true;
  });
}

export function generateChinaDEM(usePaleoGeography: boolean): DEMGrid {
  const width = DEM_WIDTH;
  const height = DEM_HEIGHT;
  const bounds = CHINA_BOUNDS;
  const total = width * height;

  const elevation = new Float32Array(total);
  const isLand = new Uint8Array(total);
  const isRiver = new Uint8Array(total);
  const isMountainBarrier = new Uint8Array(total);
  const slope = new Float32Array(total);
  const hillshade = new Uint8Array(total);
  const fallbackWaterFrac = new Float32Array(total);

  const landPoly = buildLandPolygon(usePaleoGeography ? PALEO_COAST_POINTS : MODERN_COAST_POINTS);
  const activeRivers = getActiveRivers(usePaleoGeography);

  // Known pass saddles where ridges dip naturally so cost-weighted Voronoi forms realistic chokepoint corridors
  const passSaddles: [number, number, number][] = [
    [110.92, 34.62, 0.38], // 函谷关
    [110.61, 33.71, 0.34], // 武关
    [107.06, 34.28, 0.30], // 散关
    [105.56, 32.21, 0.34], // 剑门关
    [114.01, 38.03, 0.34], // 井陉关
    [116.07, 40.29, 0.32], // 居庸关
    [114.08, 31.83, 0.35], // 冥阨塞
    [118.67, 36.18, 0.30], // 穆陵关
  ];

  // True China 2nd-to-3rd Step geographic boundary (太行山 → 伏牛山 → 巫山 → 雪峰山)
  const step2BoundaryLon = (lat: number): number => {
    if (lat >= 35.0) {
      // 太行山北段 35°N(113.0°E) -> 41°N(116.2°E)
      return 113.0 + ((lat - 35.0) / 6.0) * 3.2;
    }
    if (lat >= 31.0) {
      // 伏牛/桐柏西缘到巫山 31°N(110.6°E) -> 35°N(113.0°E)
      return 110.6 + ((lat - 31.0) / 4.0) * 2.4;
    }
    // 巫山到雪峰山 25.5°N(110.2°E) -> 31°N(110.6°E)
    return 110.2 + ((lat - 25.5) / 5.5) * 0.4;
  };

  const smoothstep = (edge0: number, edge1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  const ridgedNoise = (x: number, y: number): number => {
    const n1 = 1 - Math.abs(fbm(x, y) * 2 - 1);
    const n2 = 1 - Math.abs(fbm(x * 2.1 + 11.4, y * 2.1 + 5.7) * 2 - 1);
    return n1 * n1 * 0.68 + n2 * n2 * 0.32;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const [lon, lat] = gridToLonLat(x, y, width, height, bounds);

      const land = pointInPolygon(lon, lat, landPoly);
      isLand[idx] = land ? 1 : 0;

      if (!land) {
        elevation[idx] = -60;
        continue;
      }

      // Organic domain-warped coordinates so plateaus and mountain chains look natural instead of geometric
      const warpX = (fbm(lon * 0.85 + 3.1, lat * 0.85 + 7.4) - 0.5) * 0.95;
      const warpY = (fbm(lon * 0.85 + 19.7, lat * 0.85 + 13.2) - 0.5) * 0.85;
      const wLon = lon + warpX;
      const wLat = lat + warpY;

      // 1. Base macro elevation: Continuous China Three-Step Topographic Staircase (西高东低)
      // Third step eastern plains baseline (~35m - 90m)
      let elev = 35 + fbm(lon * 1.4, lat * 1.4) * 55;

      // Second step transition west of Taihang - Wushan - Xuefeng line (rises to ~1050m - 1450m plateau)
      const boundary2 = step2BoundaryLon(wLat);
      const step2Factor = smoothstep(boundary2 + 1.1, boundary2 - 1.4, wLon);
      elev += step2Factor * (1020 + 260 * fbm(lon * 0.7, lat * 0.7));

      // First step edge: Western Sichuan / Qinghai-Tibet eastern margin (rises sharply to ~3200m - 4100m)
      const step1Boundary = 104.2 + (wLat > 34 ? (wLat - 34) * 0.12 : (34 - wLat) * -0.08);
      const step1Factor = smoothstep(step1Boundary + 0.9, step1Boundary - 2.2, wLon);
      elev += step1Factor * (2250 + 680 * ridgedNoise(lon * 1.6, lat * 1.6));

      // Gentle Inner Mongolia / Northern Yan highland shelf (north of 40°N)
      elev += smoothstep(39.7, 41.4, wLat) * 620 * (1 - step2Factor * 0.5);

      // Southeast & Jiangnan rolling hills (south of Yangtze, east of 111°E)
      const southHills =
        smoothstep(30.6, 28.2, wLat) * smoothstep(110.5, 113.0, wLon) * (1 - step2Factor * 0.4);
      elev += southHills * (340 + 420 * ridgedNoise(lon * 1.3, lat * 1.3));

      // Shandong & Liaodong peninsular hills
      elev += 380 * gaussian2D(wLon, wLat, 118.0, 36.1, 1.35, 0.75);
      elev += 360 * gaussian2D(wLon, wLat, 122.7, 40.6, 1.2, 1.1);

      // 2. Carve major historic basins cleanly into the 2nd step plateau
      // Sichuan Basin (surrounded by Tibetan margin, Qinling/Daba, Wushan, Yungui)
      const sichuanMask = gaussian2D(wLon, wLat, 105.4, 30.35, 2.05, 1.4);
      elev = elev * (1 - 0.74 * sichuanMask) + 330 * (0.74 * sichuanMask);

      // Guanzhong (Wei River) Plain
      const guanzhongMask = gaussian2D(wLon, wLat, 108.8, 34.42, 1.75, 0.46);
      elev = elev * (1 - 0.76 * guanzhongMask) + 360 * (0.76 * guanzhongMask);

      // Hanzhong Basin (tucked between Qinling & Daba)
      const hanzhongMask = gaussian2D(wLon, wLat, 107.2, 33.05, 1.1, 0.34);
      elev = elev * (1 - 0.66 * hanzhongMask) + 480 * (0.66 * hanzhongMask);

      // Fen River Valley (Jinyang - Anyi corridor inside Shanxi)
      const fenMask = gaussian2D(wLon, wLat, 112.15, 36.75, 0.58, 1.65);
      elev = elev * (1 - 0.48 * fenMask) + 640 * (0.48 * fenMask);

      // Nanyang Basin
      const nanyangMask = gaussian2D(wLon, wLat, 112.5, 32.95, 0.95, 0.78);
      elev = elev * (1 - 0.62 * nanyangMask) + 135 * (0.62 * nanyangMask);

      // 3. Domain-warped ridged mountain chains (max-blended so junctions never spike unnaturally)
      let barrierIntensity = 0;
      let maxRidgeLift = 0;
      const ridgeTexture = 0.55 + 0.65 * ridgedNoise(lon * 2.2, lat * 2.2);
      const fineWarpLon = lon + (fbm(lon * 1.6 + 5.2, lat * 1.6 + 2.8) - 0.5) * 0.48;
      const fineWarpLat = lat + (fbm(lon * 1.6 + 14.1, lat * 1.6 + 9.4) - 0.5) * 0.48;

      for (const ridge of MOUNTAIN_RIDGES) {
        const dDeg = minDistToPolyline(fineWarpLon, fineWarpLat, ridge.points);
        const radiusDeg = (ridge.widthKm / 110) * 1.18;
        if (dDeg < radiusDeg * 2.0) {
          const baseFalloff = Math.exp(-(dDeg * dDeg) / (2 * radiusDeg * radiusDeg * 0.44));
          // Keep barrier intensity smooth for Dijkstra while sculpting organic peaks for DEM elevation
          barrierIntensity = Math.max(barrierIntensity, baseFalloff * ridge.barrierStrength);
          const lift = baseFalloff * ridge.barrierStrength * 1280 * ridgeTexture;
          if (lift > maxRidgeLift) maxRidgeLift = lift;
        }
      }
      elev += maxRidgeLift;

      // Carve historic pass saddles subtly into mountain barriers
      for (const [plon, plat, prad] of passSaddles) {
        const d = Math.hypot(lon - plon, lat - plat);
        if (d < prad) {
          const dip = Math.exp(-(d * d) / (2 * prad * prad * 0.25));
          elev *= 1 - 0.36 * dip;
          barrierIntensity *= 1 - 0.72 * dip;
        }
      }

      // Multi-scale organic topographic texture across highlands & hills
      const microRelief =
        (ridgedNoise(lon * 3.1, lat * 3.1) - 0.38) * (elev > 600 ? 320 : elev > 200 ? 130 : 32);
      elev = Math.max(8, elev + microRelief);

      elevation[idx] = elev;
      isMountainBarrier[idx] = Math.min(255, Math.round(barrierIntensity * 255));

      // Check river corridor raster with gentle valley incision
      for (const river of activeRivers) {
        const dDeg = minDistToPolyline(lon, lat, river.points);
        const rRad = (river.widthKm / 110) * 0.75;
        if (dDeg <= rRad * 1.8) {
          const valleyBlend = Math.exp(-(dDeg * dDeg) / (2 * rRad * rRad));
          elevation[idx] = Math.max(5, elevation[idx] * (1 - 0.22 * valleyBlend));
          if (dDeg <= rRad) {
            isRiver[idx] = 1;
            const isTrunk = river.id.includes('yellow') || river.id.includes('yangtze');
            const wf = isTrunk ? 0.22 : river.barrierStrength >= 0.45 ? 0.14 : 0.09;
            if (fallbackWaterFrac[idx] < wf) fallbackWaterFrac[idx] = wf;
            break;
          }
        }
      }

      // Check ancient marshes & lakes (authentic irregular shoreline polygons = 100% water/wetland)
      for (const marsh of MARSH_ZONES) {
        if (marsh.paleoOnly && !usePaleoGeography) continue;
        if (pointInPolygon(lon, lat, marsh.polygon)) {
          isRiver[idx] = 1;
          fallbackWaterFrac[idx] = 1.0;
          elevation[idx] = Math.min(elevation[idx], 22);
          break;
        }
      }
    }
  }

  // Compute slope & Lambertian hillshade (NW 315° sun azimuth, 42° altitude)
  const sunX = -0.58;
  const sunY = -0.58;
  const sunZ = 0.57;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!isLand[idx]) {
        slope[idx] = 0;
        hillshade[idx] = 90;
        continue;
      }

      const xm = Math.max(0, x - 1);
      const xp = Math.min(width - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(height - 1, y + 1);

      const dzdx = (elevation[y * width + xp] - elevation[y * width + xm]) / 520;
      const dzdy = (elevation[yp * width + x] - elevation[ym * width + x]) / 520;

      const gradMag = Math.hypot(dzdx, dzdy);
      slope[idx] = Math.min(1, gradMag / 2.2);

      // Normal vector
      const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const nx = -dzdx * invLen;
      const ny = -dzdy * invLen;
      const nz = invLen;

      const dot = Math.max(0.15, Math.min(1, nx * sunX + ny * sunY + nz * sunZ));
      hillshade[idx] = Math.round(dot * 255);
    }
  }

  // Precompute GIS local-relief geomorphology, Riley TRI, suitability & coastline for procedural fallback DEM
  const habitableWeight = new Float32Array(total);
  const plainFrac = new Float32Array(total);
  const hillFrac = new Float32Array(total);
  const mountainFrac = new Float32Array(total);
  const waterFrac = new Float32Array(total);
  const habitableElevAvg = new Float32Array(total);
  const habitableElevMax = new Float32Array(total);
  const triAvg = new Float32Array(total);
  const cavalryAvg = new Float32Array(total);
  const farmingAvg = new Float32Array(total);
  const coastlineKm = new Float32Array(total);

  const dLonF = bounds.lonMax - bounds.lonMin;
  const dLatF = bounds.latMax - bounds.latMin;
  const kmPerFY = (dLatF * 110.574) / height;

  for (let y = 0; y < height; y++) {
    const lat = bounds.latMax - ((y + 0.5) / height) * dLatF;
    const kmPerFX = (dLonF * 111.32 * Math.cos((lat * Math.PI) / 180)) / width;
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!isLand[idx]) continue;

      let edgeKm = 0;
      if (x > 0 && !isLand[idx - 1]) edgeKm += kmPerFY;
      if (x + 1 < width && !isLand[idx + 1]) edgeKm += kmPerFY;
      if (y > 0 && !isLand[idx - width]) edgeKm += kmPerFX;
      if (y + 1 < height && !isLand[idx + width]) edgeKm += kmPerFX;
      if (edgeKm > 0) coastlineKm[idx] = edgeKm * 0.7854;

      const e = elevation[idx];
      if (e >= 2800) continue;
      let mn = e;
      let mx = e;
      let sqDiff = 0;
      let nbCnt = 0;
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      for (let ky = y0; ky <= y1; ky++) {
        for (let kx = x0; kx <= x1; kx++) {
          if (ky === y && kx === x) continue;
          const kIdx = ky * width + kx;
          if (!isLand[kIdx]) continue;
          const ke = elevation[kIdx];
          if (ke < mn) mn = ke;
          if (ke > mx) mx = ke;
          const d = ke - e;
          sqDiff += d * d;
          nbCnt++;
        }
      }
      const relief = Math.max(0, mx - mn);
      const tri = nbCnt > 0 ? Math.sqrt(sqDiff / nbCnt) : 0;
      const wf = fallbackWaterFrac[idx];
      const lf = 1 - wf;
      habitableWeight[idx] = 1;
      waterFrac[idx] = wf;
      if (relief > 300) mountainFrac[idx] = lf;
      else if (relief >= 85) hillFrac[idx] = lf;
      else plainFrac[idx] = lf;
      habitableElevAvg[idx] = e;
      habitableElevMax[idx] = e;
      triAvg[idx] = tri;

      const southBlend = Math.max(0, Math.min(1, (33.4 - lat) / 2.6));
      const lowlandBlend = Math.max(0, Math.min(1, (65 - e) / 55));
      const paddyPenalty = 1 - southBlend * lowlandBlend * (isRiver[idx] ? 0.56 : 0.44);
      cavalryAvg[idx] = Math.exp(-Math.pow(relief / 160, 1.85)) * Math.max(0, 1 - wf * 1.45) * paddyPenalty;

      const arable =
        wf >= 0.99
          ? 0
          : lf *
            (relief < 85
              ? 1.0
              : relief <= 220
                ? 0.58 - ((relief - 85) / 135) * 0.34
                : Math.max(0.06, 0.24 - ((relief - 220) / 400) * 0.18));
      const elevFactor =
        e <= 550
          ? 1.0
          : e <= 1150
            ? 1.0 - ((e - 550) / 600) * 0.38
            : Math.max(0.12, 0.62 - ((e - 1150) / 1400) * 0.5);
      const latFactor =
        lat <= 38.5 ? 1.0 + southBlend * 0.06 : Math.max(0.6, 1.0 - (lat - 38.5) * 0.11);
      farmingAvg[idx] = Math.min(1, arable * elevFactor * latFactor * (isRiver[idx] ? 1.12 : 0.96));
    }
  }

  return {
    width,
    height,
    bounds,
    elevation,
    isLand,
    isRiver,
    isMountainBarrier,
    slope,
    hillshade,
    geomorphology: {
      habitableWeight,
      plainFrac,
      hillFrac,
      mountainFrac,
      waterFrac,
      habitableElevAvg,
      habitableElevMax,
      triAvg,
      cavalryAvg,
      farmingAvg,
      coastlineKm,
    },
  };
}

export function sampleElevationAt(dem: DEMGrid, lon: number, lat: number): number {
  if (dem.hdVisual) {
    const [gx, gy] = lonLatToGrid(lon, lat, dem.hdVisual.width, dem.hdVisual.height, dem.bounds);
    const x = Math.max(0, Math.min(dem.hdVisual.width - 1, Math.round(gx)));
    const y = Math.max(0, Math.min(dem.hdVisual.height - 1, Math.round(gy)));
    return Math.round(dem.hdVisual.elevation[y * dem.hdVisual.width + x]);
  }
  const [gx, gy] = lonLatToGrid(lon, lat, dem.width, dem.height, dem.bounds);
  const x = Math.max(0, Math.min(dem.width - 1, Math.round(gx)));
  const y = Math.max(0, Math.min(dem.height - 1, Math.round(gy)));
  return Math.round(dem.elevation[y * dem.width + x]);
}

export function getCoastlinePoints(usePaleoGeography: boolean): [number, number][] {
  return usePaleoGeography ? PALEO_COAST_POINTS : MODERN_COAST_POINTS;
}

export interface RawElevationRaster {
  width: number;
  height: number;
  elevation: Float32Array; // meters, <= 0 is ocean
  sourceLabel: string;
}

/**
 * Loads the bundled real NASA SRTM / GMTED2010 Terrarium DEM PNG (720x564, EPSG:4326)
 */
export async function loadRealChinaSRTM(): Promise<RawElevationRaster> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas 2D unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const w = canvas.width;
      const h = canvas.height;
      const pixels = ctx.getImageData(0, 0, w, h).data;
      canvas.width = 0;
      canvas.height = 0;
      const elevation = new Float32Array(w * h);
      for (let i = 0; i < elevation.length; i++) {
        const p = i * 4;
        const r = pixels[p];
        const g = pixels[p + 1];
        const b = pixels[p + 2];
        elevation[i] = r * 256 + g + b / 256 - 32768;
      }
      resolve({
        width: w,
        height: h,
        elevation,
        sourceLabel: 'NASA SRTM + GMTED2010 真实卫星海拔 (720×564)',
      });
    };
    img.onerror = () => reject(new Error('无法加载真实 SRTM 海拔底图'));
    img.src = '/data/china_srtm_dem.png';
  });
}

/**
 * Decodes a user-uploaded DEM PNG (supports both Terrarium RGB and standard Grayscale 0-255 heightmaps)
 */
export async function decodeUploadedDEMImage(
  file: File,
  grayscaleMaxElevM = 4500
): Promise<RawElevationRaster> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const targetW = 720;
        const targetH = 564;
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const pixels = ctx.getImageData(0, 0, targetW, targetH).data;
        canvas.width = 0;
        canvas.height = 0;

        // Detect whether image is grayscale (R≈G≈B) or Terrarium RGB
        let colorDiffAcc = 0;
        const sampleCount = Math.min(2000, targetW * targetH);
        const stride = Math.max(1, Math.floor((targetW * targetH) / sampleCount));
        for (let i = 0; i < targetW * targetH; i += stride) {
          const p = i * 4;
          colorDiffAcc += Math.abs(pixels[p] - pixels[p + 1]) + Math.abs(pixels[p + 1] - pixels[p + 2]);
        }
        const isGrayscale = colorDiffAcc / sampleCount < 4;

        const elevation = new Float32Array(targetW * targetH);
        for (let i = 0; i < elevation.length; i++) {
          const p = i * 4;
          const r = pixels[p];
          const g = pixels[p + 1];
          const b = pixels[p + 2];
          if (isGrayscale) {
            // Treat pure black (<=2) as ocean (-20m), rest mapped linearly 0..grayscaleMaxElevM
            elevation[i] = r <= 2 ? -20 : (r / 255) * grayscaleMaxElevM;
          } else {
            elevation[i] = r * 256 + g + b / 256 - 32768;
          }
        }
        resolve({
          width: targetW,
          height: targetH,
          elevation,
          sourceLabel: `自定义导入 DEM · ${file.name} (${isGrayscale ? '灰度高度图' : 'Terrarium RGB'})`,
        });
      };
      img.onerror = () => reject(new Error('图片读取失败，请上传 PNG 格式高度图'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Builds a dual-resolution DEMGrid from real satellite elevation raster:
 * - Full 720x564 hdVisual for razor-sharp canyons, cliffs, watersheds, and hillshade
 * - 240x188 analysis grid for <10ms real-time Cost-Weighted Voronoi with authentic DEM slope & ridge barriers
 */
export function buildDEMFromRaster(
  raw: RawElevationRaster,
  usePaleoGeography: boolean
): DEMGrid {
  const hdW = raw.width;
  const hdH = raw.height;
  const hdTotal = hdW * hdH;
  const bounds = CHINA_BOUNDS;

  const hdElevation = new Float32Array(raw.elevation);
  const hdIsLand = new Uint8Array(hdTotal);
  const hdSlope = new Float32Array(hdTotal);
  const hdHillshade = new Uint8Array(hdTotal);

  const paleoLandPoly = usePaleoGeography ? buildLandPolygon(PALEO_COAST_POINTS) : null;

  // 1. Determine authentic ocean vs land mask via BFS flood-fill from open-sea map edges
  // (Prevents inland depressions like Lake Taihu or low-lying Jiangsu/Tianjin flatlands from becoming ocean holes)
  const isOcean = new Uint8Array(hdTotal);
  const bfsQueue = new Int32Array(hdTotal);
  let qHead = 0;
  let qTail = 0;

  const trySeedOcean = (x: number, y: number) => {
    const idx = y * hdW + x;
    if (isOcean[idx]) return;
    if (hdElevation[idx] <= 0.6) {
      isOcean[idx] = 1;
      bfsQueue[qTail++] = idx;
    }
  };

  for (let y = 0; y < hdH; y++) {
    trySeedOcean(hdW - 1, y);
  }
  for (let x = Math.floor(hdW * 0.6); x < hdW; x++) {
    trySeedOcean(x, hdH - 1);
    trySeedOcean(x, 0);
  }
  // Also seed Bohai Sea interior center so Bohai is guaranteed connected even if Liaodong/Shandong nearly pinch
  const [bohaiX, bohaiY] = lonLatToGrid(119.6, 38.6, hdW, hdH, bounds);
  trySeedOcean(Math.round(bohaiX), Math.round(bohaiY));

  while (qHead < qTail) {
    const cur = bfsQueue[qHead++];
    const cx = cur % hdW;
    const cy = (cur - cx) / hdW;
    if (cx > 0) {
      const ni = cur - 1;
      if (!isOcean[ni] && hdElevation[ni] <= 0.6) {
        isOcean[ni] = 1;
        bfsQueue[qTail++] = ni;
      }
    }
    if (cx + 1 < hdW) {
      const ni = cur + 1;
      if (!isOcean[ni] && hdElevation[ni] <= 0.6) {
        isOcean[ni] = 1;
        bfsQueue[qTail++] = ni;
      }
    }
    if (cy > 0) {
      const ni = cur - hdW;
      if (!isOcean[ni] && hdElevation[ni] <= 0.6) {
        isOcean[ni] = 1;
        bfsQueue[qTail++] = ni;
      }
    }
    if (cy + 1 < hdH) {
      const ni = cur + hdW;
      if (!isOcean[ni] && hdElevation[ni] <= 0.6) {
        isOcean[ni] = 1;
        bfsQueue[qTail++] = ni;
      }
    }
  }

  for (let y = 0; y < hdH; y++) {
    const lat = bounds.latMax - (y / (hdH - 1)) * (bounds.latMax - bounds.latMin);
    for (let x = 0; x < hdW; x++) {
      const idx = y * hdW + x;
      const lon = bounds.lonMin + (x / (hdW - 1)) * (bounds.lonMax - bounds.lonMin);
      let land = isOcean[idx] === 0;
      let elev = hdElevation[idx];

      // Apply historical ancient coastline recession along Bohai & Subei alluvial coast (<14m lowland)
      if (land && paleoLandPoly && lon > 116.8 && elev < 14) {
        if (!pointInPolygon(lon, lat, paleoLandPoly)) {
          land = false;
          elev = -12;
          hdElevation[idx] = elev;
        }
      }

      if (land && elev < 2) {
        hdElevation[idx] = 2;
      }
      hdIsLand[idx] = land ? 1 : 0;
    }
  }

  // 2. Compute multi-directional crisp Lambertian Hillshade & true topographic slope at full 720x564
  // Pixel spacing at 720x564 is ~2.75 km -> vertical exaggeration ~3.2x brings out real canyons & cliffs
  const cellScaleM = 580;
  const sun1X = -0.60, sun1Y = -0.58, sun1Z = 0.55; // NW primary light
  const sun2X = -0.22, sun2Y = -0.78, sun2Z = 0.58; // NNW fill light for subtle valley readability

  for (let y = 0; y < hdH; y++) {
    for (let x = 0; x < hdW; x++) {
      const idx = y * hdW + x;
      if (!hdIsLand[idx]) {
        hdSlope[idx] = 0;
        hdHillshade[idx] = 92;
        continue;
      }

      const xm = Math.max(0, x - 1);
      const xp = Math.min(hdW - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(hdH - 1, y + 1);

      const dzdx = (hdElevation[y * hdW + xp] - hdElevation[y * hdW + xm]) / (2 * cellScaleM);
      const dzdy = (hdElevation[yp * hdW + x] - hdElevation[ym * hdW + x]) / (2 * cellScaleM);

      const grad = Math.hypot(dzdx, dzdy);
      hdSlope[idx] = Math.min(1, grad / 1.35);

      const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const nx = -dzdx * invLen;
      const ny = -dzdy * invLen;
      const nz = invLen;

      const d1 = Math.max(0.1, Math.min(1, nx * sun1X + ny * sun1Y + nz * sun1Z));
      const d2 = Math.max(0.1, Math.min(1, nx * sun2X + ny * sun2Y + nz * sun2Z));
      const shade = d1 * 0.72 + d2 * 0.28;
      hdHillshade[idx] = Math.round(shade * 255);
    }
  }

  const activeRivers = getActiveRivers(usePaleoGeography);

  // Calibrated real SRTM mountain pass corridors so narrow 200m canyons are preserved clearly in both HD and analysis grids
  const calibratedPasses: [number, number, number][] = [
    [110.88, 34.67, 0.24], // 函谷关
    [110.61, 33.63, 0.22], // 武关
    [107.09, 34.34, 0.22], // 大散关
    [105.56, 32.21, 0.22], // 剑门关
    [114.01, 38.03, 0.22], // 井陉关
    [116.09, 40.27, 0.22], // 居庸关
    [114.05, 31.83, 0.22], // 冥阨塞
    [118.67, 36.18, 0.20], // 穆陵关
    [110.72, 30.95, 0.24], // 捍关 / 长江三峡
  ];

  // 2b. Compute crisp 720x564 HD mountain barriers, GIS local-relief landform classes, Riley TRI & river/marsh water fractions
  const hdIsRiver = new Uint8Array(hdTotal);
  const hdMountainBarrier = new Uint8Array(hdTotal);
  const hdLandClass = new Uint8Array(hdTotal); // 0=plain (<85m), 1=hill (85-300m), 2=mountain (>300m) — Hammond/USGS 9km window
  const hdRelief3x3 = new Float32Array(hdTotal); // 9km-window local relief (m)
  const hdTri = new Float32Array(hdTotal); // Riley (1999) Terrain Ruggedness Index (m)
  const hdWaterFrac = new Float32Array(hdTotal); // 0..1 water/wetland area fraction per HD pixel
  const hdRiverProx = new Uint8Array(hdTotal); // 1 within ~15km of active river/lake (irrigation & riparian wetland corridor)

  for (let y = 0; y < hdH; y++) {
    const lat = bounds.latMax - (y / (hdH - 1)) * (bounds.latMax - bounds.latMin);
    const ym = Math.max(0, y - 1);
    const yp = Math.min(hdH - 1, y + 1);
    for (let x = 0; x < hdW; x++) {
      const idx = y * hdW + x;
      if (!hdIsLand[idx]) continue;

      const xm = Math.max(0, x - 1);
      const xp = Math.min(hdW - 1, x + 1);
      const eC = hdElevation[idx];
      let minE = eC;
      let maxE = eC;
      let minE3 = eC;
      let maxE3 = eC;
      let sqDiff = 0;
      let nbCnt = 0;
      const eL = hdElevation[y * hdW + xm];
      const eR = hdElevation[y * hdW + xp];
      const eU = hdElevation[ym * hdW + x];
      const eD = hdElevation[yp * hdW + x];
      if (eL < minE) minE = eL; if (eL > maxE) maxE = eL;
      if (eR < minE) minE = eR; if (eR > maxE) maxE = eR;
      if (eU < minE) minE = eU; if (eU > maxE) maxE = eU;
      if (eD < minE) minE = eD; if (eD > maxE) maxE = eD;

      // Full 3x3 land-only neighborhood (~8.3km x 9.7km) for Hammond/USGS standard local relief + Riley TRI
      for (let ky = ym; ky <= yp; ky++) {
        const kRow = ky * hdW;
        for (let kx = xm; kx <= xp; kx++) {
          const kIdx = kRow + kx;
          if (!hdIsLand[kIdx]) continue;
          const ke = hdElevation[kIdx];
          if (ke < minE3) minE3 = ke;
          if (ke > maxE3) maxE3 = ke;
          if (ky !== y || kx !== x) {
            const d = ke - eC;
            sqDiff += d * d;
            nbCnt++;
          }
        }
      }
      const relief3x3 = Math.max(0, maxE3 - minE3);
      hdRelief3x3[idx] = relief3x3;
      hdTri[idx] = nbCnt > 0 ? Math.sqrt(sqDiff / nbCnt) : 0;
      if (relief3x3 > 300) hdLandClass[idx] = 2;
      else if (relief3x3 >= 85) hdLandClass[idx] = 1;
      else hdLandClass[idx] = 0;

      const localRelief = Math.max(0, maxE - minE);
      const reliefBarrier = Math.max(0, Math.min(1, (localRelief - 170) / 620));
      const slopeBarrier = Math.max(0, Math.min(1, (hdSlope[idx] - 0.12) / 0.44));
      const alpineBarrier = Math.max(0, Math.min(1, (eC - 1350) / 1750));
      let barrier = Math.min(1, slopeBarrier * 0.62 + reliefBarrier * 0.44 + alpineBarrier * 0.46);

      const lon = bounds.lonMin + (x / (hdW - 1)) * (bounds.lonMax - bounds.lonMin);
      for (let p = 0; p < calibratedPasses.length; p++) {
        const [plon, plat, prad] = calibratedPasses[p];
        const dl = lon - plon;
        const da = lat - plat;
        if (Math.abs(dl) < prad && Math.abs(da) < prad) {
          const d2 = dl * dl + da * da;
          if (d2 < prad * prad) {
            const dip = Math.exp(-d2 / (2 * prad * prad * 0.24));
            barrier *= 1 - 0.66 * dip;
          }
        }
      }

      hdMountainBarrier[idx] = Math.round(barrier * 255);
    }
  }

  // Fast stamp of navigable major rivers onto 720x564 HD mask (<1ms)
  const pxPerDegX = (hdW - 1) / (bounds.lonMax - bounds.lonMin);
  const pxPerDegY = (hdH - 1) / (bounds.latMax - bounds.latMin);

  for (const river of activeRivers) {
    const isTrunk = river.id.includes('yellow') || river.id.includes('yangtze');
    const isMajor = river.barrierStrength >= 0.3;
    const radiusPx = isTrunk ? 1.85 : river.barrierStrength >= 0.45 ? 1.25 : 0.95;
    const riverWaterFrac = isTrunk
      ? 0.38
      : river.barrierStrength >= 0.45
        ? 0.24
        : isMajor
          ? 0.16
          : 0.10;
    const rCeil = Math.ceil(radiusPx);
    const pts = river.points;
    for (let s = 0; s < pts.length - 1; s++) {
      const [x0, y0] = lonLatToGrid(pts[s][0], pts[s][1], hdW, hdH, bounds);
      const [x1, y1] = lonLatToGrid(pts[s + 1][0], pts[s + 1][1], hdW, hdH, bounds);
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const cx = x0 + (x1 - x0) * t;
        const cy = y0 + (y1 - y0) * t;
        // Stamp real width-weighted water fraction onto 1-px HD river centerline (all active rivers & canals)
        const cpx = Math.max(0, Math.min(hdW - 1, Math.round(cx)));
        const cpy = Math.max(0, Math.min(hdH - 1, Math.round(cy)));
        const cIdx = cpy * hdW + cpx;
        if (hdIsLand[cIdx] && hdWaterFrac[cIdx] < riverWaterFrac) {
          hdWaterFrac[cIdx] = riverWaterFrac;
        }
        // Mark ~15km irrigation/riparian proximity corridor around every active river
        for (let dy = -5; dy <= 5; dy++) {
          const ny = cpy + dy;
          if (ny < 0 || ny >= hdH) continue;
          const nRow = ny * hdW;
          for (let dx = -5; dx <= 5; dx++) {
            const nx = cpx + dx;
            if (nx < 0 || nx >= hdW) continue;
            if (dx * dx + dy * dy <= 25) hdRiverProx[nRow + nx] = 1;
          }
        }
        if (!isMajor) continue;
        const ix0 = Math.max(0, Math.floor(cx - rCeil));
        const ix1 = Math.min(hdW - 1, Math.ceil(cx + rCeil));
        const iy0 = Math.max(0, Math.floor(cy - rCeil));
        const iy1 = Math.min(hdH - 1, Math.ceil(cy + rCeil));
        for (let py = iy0; py <= iy1; py++) {
          for (let px = ix0; px <= ix1; px++) {
            const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
            if (d2 <= radiusPx * radiusPx) {
              const hIdx = py * hdW + px;
              if (hdIsLand[hIdx]) {
                hdIsRiver[hIdx] = 1;
                hdMountainBarrier[hIdx] = Math.round(hdMountainBarrier[hIdx] * 0.45);
              }
            }
          }
        }
      }
    }
  }

  // Fast bbox-culled stamp of ancient lakes & marshes (authentic shoreline polygons = 100% water/wetland)
  const activeMarshes = MARSH_ZONES.filter((m) => !m.paleoOnly || usePaleoGeography).map((m) => ({
    marsh: m,
    bbox: getPolygonBBox(m.polygon),
  }));

  for (const { marsh, bbox } of activeMarshes) {
    const [minLon, maxLon, minLat, maxLat] = bbox;
    const [gx0, gy1] = lonLatToGrid(minLon, minLat, hdW, hdH, bounds);
    const [gx1, gy0] = lonLatToGrid(maxLon, maxLat, hdW, hdH, bounds);
    const x0 = Math.max(0, Math.floor(gx0) - 1);
    const x1 = Math.min(hdW - 1, Math.ceil(gx1) + 1);
    const y0 = Math.max(0, Math.floor(gy0) - 1);
    const y1 = Math.min(hdH - 1, Math.ceil(gy1) + 1);
    for (let py = y0; py <= y1; py++) {
      const lat = bounds.latMax - (py / (hdH - 1)) * (bounds.latMax - bounds.latMin);
      if (lat < minLat || lat > maxLat) continue;
      for (let px = x0; px <= x1; px++) {
        const lon = bounds.lonMin + (px / (hdW - 1)) * (bounds.lonMax - bounds.lonMin);
        if (lon < minLon || lon > maxLon) continue;
        if (pointInPolygon(lon, lat, marsh.polygon)) {
          const hIdx = py * hdW + px;
          if (hdIsLand[hIdx]) {
            hdIsRiver[hIdx] = 1;
            hdWaterFrac[hIdx] = 1.0;
            hdRiverProx[hIdx] = 1;
          }
        }
      }
    }
  }

  // 3. Downsample cleanly to 240x188 analysis grid for real-time Dijkstra Voronoi
  const width = DEM_WIDTH;
  const height = DEM_HEIGHT;
  const total = width * height;

  const elevation = new Float32Array(total);
  const isLand = new Uint8Array(total);
  const isRiver = new Uint8Array(total);
  const isMountainBarrier = new Uint8Array(total);
  const slope = new Float32Array(total);
  const hillshade = new Uint8Array(total);

  // Pre-aggregated HD geomorphology & suitability rasters per analysis cell (zero runtime overhead during Voronoi drag)
  const habitableWeight = new Float32Array(total);
  const plainFrac = new Float32Array(total);
  const hillFrac = new Float32Array(total);
  const mountainFrac = new Float32Array(total);
  const waterFrac = new Float32Array(total);
  const habitableElevAvg = new Float32Array(total);
  const habitableElevMax = new Float32Array(total);
  const triAvg = new Float32Array(total);
  const cavalryAvg = new Float32Array(total);
  const farmingAvg = new Float32Array(total);
  const coastlineKm = new Float32Array(total);

  const dLonHD = bounds.lonMax - bounds.lonMin;
  const dLatHD = bounds.latMax - bounds.latMin;
  const kmPerHdY = (dLatHD * 110.574) / hdH;

  for (let y = 0; y < height; y++) {
    const sy0 = Math.floor((y / height) * hdH);
    const sy1 = Math.min(hdH, Math.max(sy0 + 1, Math.floor(((y + 1) / height) * hdH)));

    for (let x = 0; x < width; x++) {
      const sx0 = Math.floor((x / width) * hdW);
      const sx1 = Math.min(hdW, Math.max(sx0 + 1, Math.floor(((x + 1) / width) * hdW)));

      let landPx = 0;
      let countPx = 0;
      let elevSum = 0;
      let minElev = 9999;
      let maxElev = -9999;
      let slopeSum = 0;
      let maxSlope = 0;
      let shadeSum = 0;

      // Subpixel GIS geomorphology & strategic suitability accumulators (excluding alpine wasteland >= 2800m)
      let habPx = 0;
      let habElevSum = 0;
      let habElevMax = 0;
      let pAcc = 0;
      let hAcc = 0;
      let mAcc = 0;
      let wAcc = 0;
      let triAcc = 0;
      let cavAcc = 0;
      let farmAcc = 0;
      let coastAcc = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const hLat = bounds.latMax - ((sy + 0.5) / hdH) * dLatHD;
        const kmPerHdX = (dLonHD * 111.32 * Math.cos((hLat * Math.PI) / 180)) / hdW;
        const southBlend = Math.max(0, Math.min(1, (33.4 - hLat) / 2.6));
        const latFarmFactor =
          hLat <= 38.5 ? 1.0 + southBlend * 0.06 : Math.max(0.6, 1.0 - (hLat - 38.5) * 0.11);

        for (let sx = sx0; sx < sx1; sx++) {
          const hIdx = sy * hdW + sx;
          countPx++;
          const e = hdElevation[hIdx];
          elevSum += e;
          if (e < minElev) minElev = e;
          if (e > maxElev) maxElev = e;
          slopeSum += hdSlope[hIdx];
          if (hdSlope[hIdx] > maxSlope) maxSlope = hdSlope[hIdx];
          shadeSum += hdHillshade[hIdx];

          if (hdIsLand[hIdx]) {
            landPx++;
            // Crofton-corrected (pi/4 = 0.7854) unbiased HD coastline length
            let edgeKm = 0;
            if (sx > 0 && !hdIsLand[hIdx - 1]) edgeKm += kmPerHdY;
            if (sx + 1 < hdW && !hdIsLand[hIdx + 1]) edgeKm += kmPerHdY;
            if (sy > 0 && !hdIsLand[hIdx - hdW]) edgeKm += kmPerHdX;
            if (sy + 1 < hdH && !hdIsLand[hIdx + hdW]) edgeKm += kmPerHdX;
            if (edgeKm > 0) coastAcc += edgeKm * 0.7854;

            if (e < 2800) {
              habPx++;
              const clampedE = Math.max(1, e);
              habElevSum += clampedE;
              if (clampedE > habElevMax) habElevMax = clampedE;
              const wf = hdWaterFrac[hIdx];
              const lf = 1 - wf;
              wAcc += wf;
              const cls = hdLandClass[hIdx];
              if (cls === 0) pAcc += lf;
              else if (cls === 1) hAcc += lf;
              else mAcc += lf;

              const relief = hdRelief3x3[hIdx];
              triAcc += hdTri[hIdx];

              // Cavalry/chariot suitability (0..1): open ground * dry * subtropical lowland paddy-wetland factor
              const relCav = Math.exp(-Math.pow(relief / 160, 1.85));
              const dryCav = Math.max(0, 1 - wf * 1.45);
              const lowlandBlend = Math.max(0, Math.min(1, (65 - clampedE) / 55));
              const paddyPenalty = 1 - southBlend * lowlandBlend * (hdRiverProx[hIdx] ? 0.56 : 0.44);
              cavAcc += relCav * dryCav * paddyPenalty;

              // Arable farming suitability (0..1): terrain arable * thermal (elev + lat) * irrigation proximity
              const arable =
                wf >= 0.99
                  ? 0
                  : lf *
                    (relief < 85
                      ? 1.0
                      : relief <= 220
                        ? 0.58 - ((relief - 85) / 135) * 0.34
                        : Math.max(0.06, 0.24 - ((relief - 220) / 400) * 0.18));
              const elevFactor =
                clampedE <= 550
                  ? 1.0
                  : clampedE <= 1150
                    ? 1.0 - ((clampedE - 550) / 600) * 0.38
                    : Math.max(0.12, 0.62 - ((clampedE - 1150) / 1400) * 0.5);
              const irrigBoost = hdRiverProx[hIdx] ? 1.12 : 0.94;
              farmAcc += Math.min(1, arable * elevFactor * latFarmFactor * irrigBoost);
            }
          }
        }
      }

      const idx = y * width + x;
      const land = landPx * 2 >= countPx;
      isLand[idx] = land ? 1 : 0;
      const avgElev = elevSum / Math.max(1, countPx);
      const avgSlope = slopeSum / Math.max(1, countPx);
      const blendedSlope = avgSlope * 0.65 + maxSlope * 0.35;
      elevation[idx] = land ? Math.max(1, avgElev) : Math.min(-5, avgElev);
      slope[idx] = blendedSlope;
      hillshade[idx] = Math.round(shadeSum / Math.max(1, countPx));
      coastlineKm[idx] = coastAcc;

      if (land && habPx > 0) {
        habitableWeight[idx] = habPx / Math.max(1, landPx);
        plainFrac[idx] = pAcc / habPx;
        hillFrac[idx] = hAcc / habPx;
        mountainFrac[idx] = mAcc / habPx;
        waterFrac[idx] = wAcc / habPx;
        habitableElevAvg[idx] = habElevSum / habPx;
        habitableElevMax[idx] = habElevMax;
        triAvg[idx] = triAcc / habPx;
        cavalryAvg[idx] = cavAcc / habPx;
        farmingAvg[idx] = farmAcc / habPx;
      }

      if (!land) continue;

      // Derive authentic mountain barrier directly from real SRTM ruggedness (slope + local relief + alpine altitude)
      // Flat high-altitude basins (e.g. 上党 940m, 晋阳 770m) stay navigable while steep ridges form sharp barriers.
      const localRelief = Math.max(0, maxElev - minElev);
      const reliefBarrier = Math.max(0, Math.min(1, (localRelief - 260) / 850));
      const slopeBarrier = Math.max(0, Math.min(1, (blendedSlope - 0.13) / 0.46));
      const alpineBarrier = Math.max(0, Math.min(1, (avgElev - 1350) / 1750));
      let realBarrier = Math.min(1, slopeBarrier * 0.62 + reliefBarrier * 0.45 + alpineBarrier * 0.48);

      const [lon, lat] = gridToLonLat(x, y, width, height, bounds);

      // Preserve sub-pixel gorge passability at calibrated historical passes
      for (const [plon, plat, prad] of calibratedPasses) {
        const d = Math.hypot(lon - plon, lat - plat);
        if (d < prad) {
          const dip = Math.exp(-(d * d) / (2 * prad * prad * 0.25));
          realBarrier *= 1 - 0.65 * dip;
          slope[idx] *= 1 - 0.45 * dip;
        }
      }

      isMountainBarrier[idx] = Math.round(realBarrier * 255);

      // Historical navigable river corridor raster (includes trunk rivers & key navigable tributaries/canals)
      for (const river of activeRivers) {
        if (river.barrierStrength < 0.3) continue;
        const dDeg = minDistToPolyline(lon, lat, river.points);
        const rRad = (river.widthKm / 110) * (river.barrierStrength >= 0.45 ? 0.72 : 0.58);
        if (dDeg <= rRad) {
          isRiver[idx] = 1;
          // Major river canyons remain valleys rather than impassable mountain peaks
          isMountainBarrier[idx] = Math.round(isMountainBarrier[idx] * 0.5);
          break;
        }
      }

      // Ancient marshes & lakes raster (authentic shoreline polygons)
      for (const { marsh, bbox } of activeMarshes) {
        if (lon < bbox[0] || lon > bbox[1] || lat < bbox[2] || lat > bbox[3]) continue;
        if (pointInPolygon(lon, lat, marsh.polygon)) {
          isRiver[idx] = 1;
          break;
        }
      }
    }
  }

  return {
    width,
    height,
    bounds,
    elevation,
    isLand,
    isRiver,
    isMountainBarrier,
    slope,
    hillshade,
    isRealSatellite: true,
    sourceLabel: raw.sourceLabel,
    geomorphology: {
      habitableWeight,
      plainFrac,
      hillFrac,
      mountainFrac,
      waterFrac,
      habitableElevAvg,
      habitableElevMax,
      triAvg,
      cavalryAvg,
      farmingAvg,
      coastlineKm,
    },
    hdVisual: {
      width: hdW,
      height: hdH,
      elevation: hdElevation,
      isLand: hdIsLand,
      hillshade: hdHillshade,
      slope: hdSlope,
      isRiver: hdIsRiver,
      isMountainBarrier: hdMountainBarrier,
    },
  };
}


