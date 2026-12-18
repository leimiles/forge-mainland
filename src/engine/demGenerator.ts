import { CHINA_BOUNDS, MARSH_ZONES, MOUNTAIN_RIDGES, RIVERS } from '../data/warringStatesData';
import { DEMGrid, GeoBounds, LinearFeature } from '../types/mapTypes';

export const DEM_WIDTH = 240;
export const DEM_HEIGHT = 188;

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

export function getActiveRivers(usePaleoGeography: boolean): LinearFeature[] {
  return RIVERS.filter((r) => {
    if (usePaleoGeography && r.modernOnly) return false;
    if (!usePaleoGeography && r.paleoOnly) return false;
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

      // Base macro elevation: China's Three-Step Topographic Staircase
      let elev = 45;

      // 1st step edge: Western Sichuan / Qinghai-Tibet eastern margin
      if (lon < 105.2) {
        const t = Math.max(0, (105.2 - lon) / 3.4);
        elev += t * t * 3400;
      }

      // 2nd step: Loess Plateau & Shanxi Plateau
      elev += 1080 * gaussian2D(lon, lat, 108.4, 37.2, 3.6, 2.5);
      elev += 920 * gaussian2D(lon, lat, 112.2, 37.4, 1.9, 2.3);
      // Inner Mongolia / Yanbei highland
      elev += 980 * gaussian2D(lon, lat, 114.5, 41.2, 4.5, 1.6);
      // Yunnan-Guizhou / Western Hunan highland
      elev += 1150 * gaussian2D(lon, lat, 106.2, 26.8, 3.4, 2.5);
      elev += 680 * gaussian2D(lon, lat, 110.2, 27.5, 2.2, 2.1);

      // Major basins carved down cleanly
      // Sichuan Basin
      const sichuanMask = gaussian2D(lon, lat, 105.2, 30.4, 2.1, 1.35);
      elev = elev * (1 - 0.72 * sichuanMask) + 340 * (0.72 * sichuanMask);

      // Guanzhong (Wei River) Basin
      const guanzhongMask = gaussian2D(lon, lat, 108.7, 34.45, 1.8, 0.48);
      elev = elev * (1 - 0.76 * guanzhongMask) + 370 * (0.76 * guanzhongMask);

      // Hanzhong Basin (between Qinling & Daba)
      const hanzhongMask = gaussian2D(lon, lat, 107.2, 33.05, 1.15, 0.35);
      elev = elev * (1 - 0.68 * hanzhongMask) + 490 * (0.68 * hanzhongMask);

      // Fen River Valley (Jinyang - Anyi corridor)
      const fenMask = gaussian2D(lon, lat, 112.1, 36.8, 0.55, 1.65);
      elev = elev * (1 - 0.52 * fenMask) + 620 * (0.52 * fenMask);

      // Nanyang Basin
      const nanyangMask = gaussian2D(lon, lat, 112.5, 32.95, 0.95, 0.75);
      elev = elev * (1 - 0.65 * nanyangMask) + 140 * (0.65 * nanyangMask);

      // North China Plain & Yangtze-Huai Plain flattening
      const ncpMask = gaussian2D(lon, lat, 116.2, 35.8, 2.8, 3.0);
      elev *= 1 - 0.55 * ncpMask;
      const yzPlainMask = gaussian2D(lon, lat, 117.4, 31.8, 3.2, 1.9);
      elev *= 1 - 0.5 * yzPlainMask;

      // Mountain Ridge Chains (also populate barrier intensity raster)
      let barrierIntensity = 0;
      for (const ridge of MOUNTAIN_RIDGES) {
        const dDeg = minDistToPolyline(lon, lat, ridge.points);
        const radiusDeg = ridge.widthKm / 110;
        if (dDeg < radiusDeg * 1.8) {
          const factor = Math.exp(-(dDeg * dDeg) / (2 * radiusDeg * radiusDeg * 0.42));
          elev += factor * ridge.barrierStrength * 1650;
          barrierIntensity = Math.max(barrierIntensity, factor * ridge.barrierStrength);
        }
      }

      // Carve historic pass saddles subtly into mountain barriers
      for (const [plon, plat, prad] of passSaddles) {
        const d = Math.hypot(lon - plon, lat - plat);
        if (d < prad) {
          const dip = Math.exp(-(d * d) / (2 * prad * prad * 0.25));
          elev *= 1 - 0.42 * dip;
          barrierIntensity *= 1 - 0.72 * dip;
        }
      }

      // Subtle Liaodong hills
      elev += 460 * gaussian2D(lon, lat, 122.8, 40.6, 1.1, 1.2);
      // Jiangnan / Southeast hills
      elev += 520 * gaussian2D(lon, lat, 117.5, 27.6, 2.6, 1.8);

      // Organic fractal relief detail
      const detail = (fbm(lon * 1.65, lat * 1.65) - 0.48) * (elev > 400 ? 340 : 85);
      elev = Math.max(8, elev + detail);

      elevation[idx] = elev;
      isMountainBarrier[idx] = Math.min(255, Math.round(barrierIntensity * 255));

      // Check river corridor raster
      for (const river of activeRivers) {
        const dDeg = minDistToPolyline(lon, lat, river.points);
        const rRad = (river.widthKm / 110) * 0.72;
        if (dDeg <= rRad) {
          isRiver[idx] = 1;
          elevation[idx] = Math.max(5, elevation[idx] * 0.72);
          break;
        }
      }

      // Check ancient marshes & lakes
      for (const marsh of MARSH_ZONES) {
        if (marsh.paleoOnly && !usePaleoGeography) continue;
        const rad = (marsh.angleDeg * Math.PI) / 180;
        const dx = lon - marsh.lon;
        const dy = lat - marsh.lat;
        const rx = dx * Math.cos(rad) + dy * Math.sin(rad);
        const ry = -dx * Math.sin(rad) + dy * Math.cos(rad);
        if ((rx * rx) / (marsh.rx * marsh.rx) + (ry * ry) / (marsh.ry * marsh.ry) <= 1.0) {
          isRiver[idx] = 1;
          elevation[idx] = Math.min(elevation[idx], 22);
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
  };
}

export function sampleElevationAt(dem: DEMGrid, lon: number, lat: number): number {
  const [gx, gy] = lonLatToGrid(lon, lat, dem.width, dem.height, dem.bounds);
  const x = Math.max(0, Math.min(dem.width - 1, Math.round(gx)));
  const y = Math.max(0, Math.min(dem.height - 1, Math.round(gy)));
  return Math.round(dem.elevation[y * dem.width + x]);
}

export function getCoastlinePoints(usePaleoGeography: boolean): [number, number][] {
  return usePaleoGeography ? PALEO_COAST_POINTS : MODERN_COAST_POINTS;
}
