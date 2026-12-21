import { CHINA_BOUNDS, MARSH_ZONES } from '../data/warringStatesData';
import { DEMGrid, EraId, VoronoiConfig } from '../types/mapTypes';
import { getActiveRivers, gridToLonLat, lonLatToGrid } from './demGenerator';
import { getCachedRiverFordProfile } from './voronoiEngine';

export const HEIGHTMAP_16_MAX_M = 6000;
export const NORMAL_MAP_VERTICAL_EXAGGERATION = 8.0;
export const SLOPE_MAP_MAX_DEG = 25.0;

// ---- Pure TypeScript RFC 2083 + RFC 1950 PNG Binary Encoder (16-bit Grayscale & 8-bit RGBA) ----

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % MOD;
    s2 = (s2 + s1) % MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

/**
 * Wraps raw bytes in a valid RFC 1950 zlib stream using uncompressed DEFLATE stored blocks (BTYPE=00).
 * Synchronous, zero external dependencies, 100% compliant with Blender / Python / libpng / Node zlib.
 */
function wrapZlibStored(raw: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const out = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
  let pos = 0;

  // zlib header: CMF=0x78 (DEFLATE, 32K window), FLG=0x01 (check bits valid, no preset dict)
  out[pos++] = 0x78;
  out[pos++] = 0x01;

  let offset = 0;
  for (let b = 0; b < numBlocks; b++) {
    const remaining = raw.length - offset;
    const len = Math.min(MAX_BLOCK, remaining);
    const isFinal = b === numBlocks - 1 ? 1 : 0;
    const nlen = (~len) & 0xffff;

    out[pos++] = isFinal; // BFINAL | BTYPE=00
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(offset, offset + len), pos);
      pos += len;
      offset += len;
    }
  }

  const checksum = adler32(raw);
  out[pos++] = (checksum >>> 24) & 0xff;
  out[pos++] = (checksum >>> 16) & 0xff;
  out[pos++] = (checksum >>> 8) & 0xff;
  out[pos++] = checksum & 0xff;

  return out;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

function assemblePng(
  width: number,
  height: number,
  bitDepth: 8 | 16,
  colorType: 0 | 6,
  scanlines: Uint8Array
): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = bitDepth;
  ihdrData[9] = colorType;
  ihdrData[10] = 0; // compression: deflate
  ihdrData[11] = 0; // filter: adaptive
  ihdrData[12] = 0; // interlace: none

  const ihdr = makePngChunk('IHDR', ihdrData);
  const idat = makePngChunk('IDAT', wrapZlibStored(scanlines));
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let p = 0;
  out.set(sig, p);
  p += sig.length;
  out.set(ihdr, p);
  p += ihdr.length;
  out.set(idat, p);
  p += idat.length;
  out.set(iend, p);
  return out;
}

// ---- Math & Geometry Helpers ----

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function pointInPolygon(lon: number, lat: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-9) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = clamp01(((px - ax) * abx + (py - ay) * aby) / lenSq);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

/**
 * Computes true geodesic terrain gradient (dz/dx_east, dz/dy_south) in dimensionless meters/meter
 * using a 3x3 Sobel kernel at true cosine-latitude metric spacing.
 */
function computeGeodesicGradientAt(
  elevation: Float32Array,
  isLand: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  bounds: DEMGrid['bounds']
): { dzdxEast: number; dzdySouth: number } {
  const x0 = Math.max(0, x - 1);
  const x2 = Math.min(width - 1, x + 1);
  const y0 = Math.max(0, y - 1);
  const y2 = Math.min(height - 1, y + 1);

  const sample = (sx: number, sy: number) => {
    const idx = sy * width + sx;
    return isLand[idx] ? Math.max(0, elevation[idx]) : 0;
  };

  const tl = sample(x0, y0);
  const tc = sample(x, y0);
  const tr = sample(x2, y0);
  const ml = sample(x0, y);
  const mr = sample(x2, y);
  const bl = sample(x0, y2);
  const bc = sample(x, y2);
  const br = sample(x2, y2);

  const [, lat] = gridToLonLat(x, y, width, height, bounds);
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const dxM = ((bounds.lonMax - bounds.lonMin) / Math.max(1, width - 1)) * 111320 * cosLat;
  const dyM = ((bounds.latMax - bounds.latMin) / Math.max(1, height - 1)) * 110574;

  // 3x3 Sobel (divided by 8 * spacing)
  const dzdxEast = (tr + 2 * mr + br - (tl + 2 * ml + bl)) / (8 * dxM);
  const dzdySouth = (bl + 2 * bc + br - (tl + 2 * tc + tr)) / (8 * dyM);
  return { dzdxEast, dzdySouth };
}

// ---- 1. Pure 16-bit Heightmap (PNG + .r16 RAW, Un-carved Pure SRTM Elevation) ----

export interface Heightmap16Data {
  width: number;
  height: number;
  values: Uint16Array; // 0 = ocean, 1..65535 = 0..HEIGHTMAP_16_MAX_M
  minLandElevM: number;
  maxLandElevM: number;
}

export function buildHeightmap16Data(dem: DEMGrid): Heightmap16Data {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand } = src;
  const values = new Uint16Array(width * height);
  let minLand = Infinity;
  let maxLand = 0;

  for (let i = 0; i < width * height; i++) {
    if (!isLand[i]) {
      values[i] = 0;
      continue;
    }
    const elev = Math.max(0, elevation[i]);
    if (elev < minLand) minLand = elev;
    if (elev > maxLand) maxLand = elev;
    const norm = clamp01(elev / HEIGHTMAP_16_MAX_M);
    values[i] = 1 + Math.round(norm * 65534);
  }

  return {
    width,
    height,
    values,
    minLandElevM: Number.isFinite(minLand) ? Math.round(minLand) : 0,
    maxLandElevM: Math.round(maxLand),
  };
}

/**
 * Encodes a true 16-bit single-channel grayscale PNG (RFC 2083, bitDepth=16, colorType=0, big-endian).
 * Ready for Blender Displace Modifier / Shader Displacement Node (Color Space: Non-Color).
 */
export function encodeHeightmap16Png(dem: DEMGrid): Uint8Array {
  const hm = buildHeightmap16Data(dem);
  const rowBytes = hm.width * 2;
  const scanlines = new Uint8Array(hm.height * (rowBytes + 1));

  for (let y = 0; y < hm.height; y++) {
    const dstRow = y * (rowBytes + 1);
    scanlines[dstRow] = 0; // Filter type 0 (None)
    const srcRow = y * hm.width;
    for (let x = 0; x < hm.width; x++) {
      const v = hm.values[srcRow + x];
      const off = dstRow + 1 + x * 2;
      scanlines[off] = (v >>> 8) & 0xff; // Big-endian high byte
      scanlines[off + 1] = v & 0xff; // Big-endian low byte
    }
  }

  return assemblePng(hm.width, hm.height, 16, 0, scanlines);
}

/**
 * Encodes a raw unsigned 16-bit little-endian .r16 heightmap binary (Unity Terrain / Houdini / Blender RAW).
 */
export function encodeHeightmapR16(dem: DEMGrid): Uint8Array {
  const hm = buildHeightmap16Data(dem);
  const out = new Uint8Array(hm.values.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < hm.values.length; i++) {
    view.setUint16(i * 2, hm.values[i], true); // Explicit little-endian
  }
  return out;
}

// ---- 2. Water & Land-Sea Mask (R=Ocean, G=Lakes/Marshes, B=Rivers/Canals, A=255) ----

export function buildWaterMaskRgba(
  dem: DEMGrid,
  config: VoronoiConfig,
  era: EraId
): { width: number; height: number; data: Uint8ClampedArray } {
  const src = dem.hdVisual ?? dem;
  const { width, height, isLand } = src;
  const data = new Uint8ClampedArray(width * height * 4);

  // Precompute active lake/marsh polygons with fast bounding boxes
  const activeMarshes = MARSH_ZONES.filter((m) => !m.paleoOnly || config.usePaleoGeography).map(
    (m) => {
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
      return { marsh: m, minLon, maxLon, minLat, maxLat };
    }
  );

  // Pass 1: Ocean (R) + Inland Lakes & Ancient Marshes (G)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      data[p + 3] = 255;
      if (!isLand[idx]) {
        data[p] = 255;
        continue;
      }
      const [lon, lat] = gridToLonLat(x, y, width, height, dem.bounds);
      let gVal = 0;
      for (const entry of activeMarshes) {
        if (
          lon < entry.minLon ||
          lon > entry.maxLon ||
          lat < entry.minLat ||
          lat > entry.maxLat
        ) {
          continue;
        }
        if (pointInPolygon(lon, lat, entry.marsh.polygon)) {
          gVal = Math.max(gVal, entry.marsh.kind === 'lake' ? 255 : 140);
          if (gVal === 255) break;
        }
      }
      data[p + 1] = gVal;
    }
  }

  // Pass 2: Active Rivers & Canals (B) rasterized from single-source RiverFordProfile width samples
  const rivers = getActiveRivers(config.usePaleoGeography, era);
  for (const rv of rivers) {
    if (rv.points.length < 2) continue;
    const prof = getCachedRiverFordProfile(rv, dem, config.usePaleoGeography);
    const samples = prof.samples;
    if (samples.length < 2) continue;

    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const [ax, ay] = lonLatToGrid(a.lon, a.lat, width, height, dem.bounds);
      const [bx, by] = lonLatToGrid(b.lon, b.lat, width, height, dem.bounds);
      const avgW = (a.estimatedWidthM + b.estimatedWidthM) * 0.5;
      const radiusPx = Math.max(0.95, Math.min(3.5, 0.72 + Math.sqrt(avgW / 120) * 0.85));
      const coreStrength = Math.max(150, Math.min(255, Math.round(135 + Math.sqrt(avgW / 150) * 58)));

      const minX = Math.max(0, Math.floor(Math.min(ax, bx) - radiusPx - 1));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radiusPx + 1));
      const minY = Math.max(0, Math.floor(Math.min(ay, by) - radiusPx - 1));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radiusPx + 1));

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const idx = py * width + px;
          if (!isLand[idx]) continue;
          const d = Math.sqrt(distSqPointToSegment(px, py, ax, ay, bx, by));
          if (d > radiusPx) continue;
          const falloff = d <= radiusPx * 0.45 ? 1 : 1 - (d - radiusPx * 0.45) / (radiusPx * 0.55);
          const bVal = Math.round(coreStrength * clamp01(falloff));
          const p = idx * 4;
          if (bVal > data[p + 2]) data[p + 2] = bVal;
        }
      }
    }
  }

  return { width, height, data };
}

// ---- 3. Biome Splatmap (R=Plain, G=Hill/Loess, B=Mountain/Rock, 1-R-G-B=Alpine, A=255) ----

export function buildBiomeSplatmapRgba(dem: DEMGrid): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand, isMountainBarrier } = src;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y2 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      data[p + 3] = 255;
      if (!isLand[idx]) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        continue;
      }

      const x0 = Math.max(0, x - 1);
      const x2 = Math.min(width - 1, x + 1);
      let minE = Infinity;
      let maxE = -Infinity;
      for (let ny = y0; ny <= y2; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x2; nx++) {
          const ni = row + nx;
          const e = isLand[ni] ? Math.max(0, elevation[ni]) : 0;
          if (e < minE) minE = e;
          if (e > maxE) maxE = e;
        }
      }
      const localReliefM = Math.max(0, maxE - minE);
      const elev = Math.max(0, elevation[idx]);
      const ridgeBoost = (isMountainBarrier[idx] / 255) * 0.42;

      const wAlpine = smoothstep(2450, 3150, elev);
      const rem = 1 - wAlpine;

      const mRaw = clamp01(smoothstep(185, 420, localReliefM) + ridgeBoost * (1 - smoothstep(0, 120, 260 - localReliefM)));
      const pRaw =
        (1 - mRaw) *
        (1 - smoothstep(55, 165, localReliefM)) *
        (1 - 0.6 * smoothstep(580, 1300, elev));
      const hRaw = Math.max(0, 1 - mRaw - pRaw);

      let r = Math.round(rem * pRaw * 255);
      let g = Math.round(rem * hRaw * 255);
      let b = Math.round(rem * mRaw * 255);

      // Guarantee R + G + B <= 255 so W_alpine = max(0, 1 - R - G - B) stays exact in Blender
      const sum = r + g + b;
      if (sum > 255) {
        const scale = 255 / sum;
        r = Math.floor(r * scale);
        g = Math.floor(g * scale);
        b = Math.floor(b * scale);
      }

      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
    }
  }

  return { width, height, data };
}

// ---- 4a. Tangent-Space Normal Map (OpenGL +Y Up for Blender) ----

export function buildNormalMapOpenGLRgba(
  dem: DEMGrid,
  verticalExaggeration = NORMAL_MAP_VERTICAL_EXAGGERATION
): { width: number; height: number; data: Uint8ClampedArray } {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand } = src;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      if (!isLand[idx]) {
        data[p] = 128;
        data[p + 1] = 128;
        data[p + 2] = 255;
        data[p + 3] = 255;
        continue;
      }

      const { dzdxEast, dzdySouth } = computeGeodesicGradientAt(
        elevation,
        isLand,
        width,
        height,
        x,
        y,
        dem.bounds
      );

      // OpenGL (+Y North/Up for Blender):
      // nx = -dz/dEast, ny = -dz/dNorth = +dz/dSouth, nz = 1
      let nx = -dzdxEast * verticalExaggeration;
      let ny = dzdySouth * verticalExaggeration;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      data[p] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      data[p + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      data[p + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      data[p + 3] = 255;
    }
  }

  return { width, height, data };
}

// ---- 4b. Geodesic Slope Map (8-bit Linear 0..25 deg) ----

export function buildSlopeMapRgba(dem: DEMGrid): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand } = src;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      data[p + 3] = 255;
      if (!isLand[idx]) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        continue;
      }

      const { dzdxEast, dzdySouth } = computeGeodesicGradientAt(
        elevation,
        isLand,
        width,
        height,
        x,
        y,
        dem.bounds
      );
      const slopeDeg = Math.atan(Math.hypot(dzdxEast, dzdySouth)) * (180 / Math.PI);
      const v = Math.round(clamp01(slopeDeg / SLOPE_MAP_MAX_DEG) * 255);
      data[p] = v;
      data[p + 1] = v;
      data[p + 2] = v;
    }
  }

  return { width, height, data };
}

// ---- 5. River Flowmap (OpenGL +Y Up for Blender: R=vx_east, G=vy_north, B=speed, A=255) ----

export function buildRiverFlowmapOpenGLRgba(
  dem: DEMGrid,
  config: VoronoiConfig,
  era: EraId
): { width: number; height: number; data: Uint8ClampedArray } {
  const src = dem.hdVisual ?? dem;
  const { width, height, isLand } = src;
  const n = width * height;
  const sumVx = new Float32Array(n);
  const sumVy = new Float32Array(n);
  const sumSpeed = new Float32Array(n);
  const sumW = new Float32Array(n);

  const rivers = getActiveRivers(config.usePaleoGeography, era);
  for (const rv of rivers) {
    if (rv.points.length < 2) continue;
    // Guaranteed upstream -> downstream orientation from single-source hydrology profile
    const prof = getCachedRiverFordProfile(rv, dem, config.usePaleoGeography);
    const samples = prof.samples;
    if (samples.length < 2) continue;

    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const midLat = (a.lat + b.lat) * 0.5;
      const cosLat = Math.max(0.25, Math.cos((midLat * Math.PI) / 180));
      const dEastKm = (b.lon - a.lon) * 111.32 * cosLat;
      const dNorthKm = (b.lat - a.lat) * 110.57;
      const segLen = Math.hypot(dEastKm, dNorthKm);
      if (segLen < 1e-5) continue;
      const vx = dEastKm / segLen; // +1 = East (+X in Blender UV)
      const vy = dNorthKm / segLen; // +1 = North (+Y in Blender UV)

      const avgGrad = (a.gradientMPerKm + b.gradientMPerKm) * 0.5;
      const speed = clamp01(0.28 + Math.min(1, avgGrad / 2.2) * 0.72);
      const avgW = (a.estimatedWidthM + b.estimatedWidthM) * 0.5;
      // Slightly wider feathered corridor than Water Mask so bilinear sampling near banks stays directional
      const radiusPx = Math.max(2.2, Math.min(5.2, 1.9 + Math.sqrt(avgW / 120) * 0.95));
      const riverPriority = 0.5 + Math.sqrt(avgW / 120);

      const [ax, ay] = lonLatToGrid(a.lon, a.lat, width, height, dem.bounds);
      const [bx, by] = lonLatToGrid(b.lon, b.lat, width, height, dem.bounds);
      const minX = Math.max(0, Math.floor(Math.min(ax, bx) - radiusPx - 1));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radiusPx + 1));
      const minY = Math.max(0, Math.floor(Math.min(ay, by) - radiusPx - 1));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radiusPx + 1));

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const idx = py * width + px;
          if (!isLand[idx]) continue;
          const d = Math.sqrt(distSqPointToSegment(px, py, ax, ay, bx, by));
          if (d > radiusPx) continue;
          const falloff = 1 - d / radiusPx;
          const w = falloff * falloff * riverPriority;
          sumVx[idx] += vx * w;
          sumVy[idx] += vy * w;
          sumSpeed[idx] += speed * w;
          sumW[idx] += w;
        }
      }
    }
  }

  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const w = sumW[i];
    if (w <= 1e-6) {
      data[p] = 128;
      data[p + 1] = 128;
      data[p + 2] = 0;
      data[p + 3] = 255;
      continue;
    }
    const len = Math.hypot(sumVx[i], sumVy[i]);
    const vx = len > 1e-6 ? sumVx[i] / len : 0;
    const vy = len > 1e-6 ? sumVy[i] / len : 0;
    const speed = clamp01(sumSpeed[i] / w);

    data[p] = Math.max(0, Math.min(255, Math.round(128 + vx * 127)));
    data[p + 1] = Math.max(0, Math.min(255, Math.round(128 + vy * 127)));
    data[p + 2] = Math.max(0, Math.min(255, Math.round(speed * 255)));
    data[p + 3] = 255;
  }

  return { width, height, data };
}

// ---- Browser Canvas Preview & Binary Download Helpers ----

function rgbaToCanvasDataUrl(width: number, height: number, data: Uint8ClampedArray): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(width, height);
  img.data.set(data);
  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

export function renderWaterMaskDataUrl(dem: DEMGrid, config: VoronoiConfig, era: EraId): string {
  const { width, height, data } = buildWaterMaskRgba(dem, config, era);
  return rgbaToCanvasDataUrl(width, height, data);
}

export function renderBiomeSplatmapDataUrl(dem: DEMGrid): string {
  const { width, height, data } = buildBiomeSplatmapRgba(dem);
  return rgbaToCanvasDataUrl(width, height, data);
}

export function renderNormalMapOpenGLDataUrl(dem: DEMGrid): string {
  const { width, height, data } = buildNormalMapOpenGLRgba(dem);
  return rgbaToCanvasDataUrl(width, height, data);
}

export function renderSlopeMapDataUrl(dem: DEMGrid): string {
  const { width, height, data } = buildSlopeMapRgba(dem);
  return rgbaToCanvasDataUrl(width, height, data);
}

export function renderRiverFlowmapOpenGLDataUrl(
  dem: DEMGrid,
  config: VoronoiConfig,
  era: EraId
): string {
  const { width, height, data } = buildRiverFlowmapOpenGLRgba(dem, config, era);
  return rgbaToCanvasDataUrl(width, height, data);
}

/**
 * Generates an 8-bit preview DataURL for the 16-bit pure SRTM heightmap (actual download uses true 16-bit PNG / .r16).
 */
export function renderHeightmap16PreviewDataUrl(dem: DEMGrid): string {
  const hm = buildHeightmap16Data(dem);
  const data = new Uint8ClampedArray(hm.width * hm.height * 4);
  for (let i = 0; i < hm.values.length; i++) {
    const v8 = hm.values[i] >>> 8;
    const p = i * 4;
    data[p] = v8;
    data[p + 1] = v8;
    data[p + 2] = v8;
    data[p + 3] = 255;
  }
  return rgbaToCanvasDataUrl(hm.width, hm.height, data);
}

export function triggerBinaryDownload(
  filename: string,
  bytes: Uint8Array,
  mime = 'application/octet-stream'
) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Manifest metadata entries for all 3D Blender-ready raster maps (synced directly into manifest.json).
 */
export function build3DRasterManifestEntries(hdW: number, hdH: number, era: EraId) {
  return {
    dem_heightmap_16bit_png: {
      filename: `dem_heightmap_16bit_${hdW}x${hdH}.png`,
      raw_filename: `dem_heightmap_16bit_${hdW}x${hdH}.r16`,
      width: hdW,
      height: hdH,
      format: '16-bit unsigned grayscale PNG (big-endian) & .r16 raw binary (little-endian)',
      description:
        '纯净真实 NASA SRTM 16-bit 高精度高度图（65536 级无台阶，未下挖河床），Blender 中 Color Space 选 Non-Color 接入 Displace / Displacement 节点。',
      encoding: {
        ocean_value_u16: 0,
        land_range_u16: [1, 65535],
        elevation_min_m: 0,
        elevation_max_m: HEIGHTMAP_16_MAX_M,
        vertical_step_m: Number((HEIGHTMAP_16_MAX_M / 65534).toFixed(4)),
        decode_formula: `elevation_m = ((u16 - 1) / 65534) * ${HEIGHTMAP_16_MAX_M}`,
        bounds: CHINA_BOUNDS,
      },
    },
    water_mask: {
      filename: `water_mask_${era}_${hdW}x${hdH}.png`,
      width: hdW,
      height: hdH,
      format: '8-bit RGBA PNG (Alpha=255 恒定不透明，避免 Blender Premultiplied Alpha 破坏通道)',
      description:
        '海陆与先秦古水体分通道掩膜，供 Blender 切海陆边界、按需下挖河床与湖盆及驱动水面材质。',
      channels: {
        R: '海洋掩膜（255=海洋，0=陆地）',
        G: '内陆湖泽（255=洞庭/太湖/彭蠡/巢湖/山阴古泽等湖泊，140=云梦/大野/荥泽/大陆泽等古沼泽）',
        B: '当前历史时期激活江河与运河（按真实渐进估算河宽抗锯齿光栅化）',
        A: '255（恒定不透明）',
      },
    },
    biome_splatmap: {
      filename: `biome_splatmap_${hdW}x${hdH}.png`,
      width: hdW,
      height: hdH,
      format: '8-bit RGBA PNG (RGB 归一化权重，Alpha=255)',
      description:
        '基于真实 9km 局部起伏度与海拔生成的四地貌材质权重图，导入 Blender 可直接驱动多材质自动混合。',
      channels: {
        R: '平原农田 / 冲积低地权重',
        G: '丘陵 / 黄土台地权重',
        B: '山地裸岩 / 险峻山脊权重',
        implicit_4th_biome: '高寒雪线/荒漠权重 = max(0, 1 - R - G - B)（陆地区域；海洋 RGB 均为 0）',
        A: '255（恒定不透明）',
      },
    },
    normal_map_opengl: {
      filename: `normal_map_opengl_${hdW}x${hdH}.png`,
      width: hdW,
      height: hdH,
      format: '8-bit RGB Tangent-Space Normal Map (OpenGL +Y Up)',
      description:
        'Blender / OpenGL 切线空间法线图（Color Space 设为 Non-Color 接入 Normal Map 节点），按真实余弦纬度间距 3×3 Sobel 计算。',
      encoding: {
        convention: 'OpenGL (+X East, +Y North/Up, +Z Up)',
        vertical_exaggeration: NORMAL_MAP_VERTICAL_EXAGGERATION,
        flat_value_rgb: [128, 128, 255],
      },
    },
    slope_map: {
      filename: `slope_map_${hdW}x${hdH}.png`,
      width: hdW,
      height: hdH,
      format: '8-bit Grayscale PNG',
      description:
        '真实大地测量坡度灰度图（0°–25° 线性映射到 0–255），供 Blender 自动识别陡崖露岩与缓坡植草。',
      encoding: {
        ocean_value: 0,
        slope_range_deg: [0, SLOPE_MAP_MAX_DEG],
        decode_formula: `slope_deg = (pixel / 255) * ${SLOPE_MAP_MAX_DEG}`,
      },
    },
    river_flowmap_opengl: {
      filename: `river_flowmap_opengl_${era}_${hdW}x${hdH}.png`,
      width: hdW,
      height: hdH,
      format: '8-bit RGB Flowmap (OpenGL +Y Up, Alpha=255)',
      description:
        '基于当前时期激活河网真实上下游顺流方向与局部坡降生成的河流流向图（Blender OpenGL +Y 朝北），河岸带羽化过渡防止 UV 采样渗黑。',
      channels: {
        R: '东西向流速向量 vx（128=0，>128 向东，0..255 对应 -1..+1）',
        G: '南北向流速向量 vy（OpenGL +Y 朝上：128=0，>128 向北，0..255 对应 -1..+1）',
        B: '相对流速强度（0=无水流，急流峡谷趋近 255，平缓河网约 75–120）',
        neutral_rgb: [128, 128, 0],
      },
    },
  };
}
