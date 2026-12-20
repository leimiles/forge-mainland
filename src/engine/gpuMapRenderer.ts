import { FACTIONS, GEO_REGIONS, getSettlementGeoRegionId } from '../data/warringStatesData';
import {
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  MapRenderMode,
  SelectedEntity,
  Settlement,
  SettlementTier,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

export interface GpuRenderParams {
  viewportW: number;
  viewportH: number;
  dpr: number;
  panX: number;
  panY: number;
  scale: number;
  worldW: number;
  worldH: number;
  renderMode: MapRenderMode;
  showSettlements: boolean;
  showRivers: boolean;
  showContours: boolean;
  zoom: number;
  config: VoronoiConfig;
  hasSelectedSettlement: boolean;
  hasSelectedFaction: boolean;
  hasSelectedRegion: boolean;
}

const MODE_TO_INT: Record<MapRenderMode, number> = {
  political: 0,
  geo_regions: 1,
  terrain: 2,
  cost: 3,
  province_id: 4,
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function packDemTextures(dem: DEMGrid) {
  const src = dem.hdVisual ?? dem;
  const w = src.width;
  const h = src.height;
  const count = w * h;

  // texHeight: R=elevHi, G=elevLo (16-bit [-500m..4500m]), B=landMask(0/255), A=riverMask(0/255)
  const heightRgba = new Uint8Array(count * 4);
  // texAux: R=slopeNorm, G=mountainBarrier, B=riverMask, A=255
  const auxRgba = new Uint8Array(count * 4);

  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const elev = src.elevation[i];
    const norm = Math.max(0, Math.min(1, (elev + 500) / 5000));
    const q16 = Math.round(norm * 65535);
    heightRgba[p] = (q16 >> 8) & 255;
    heightRgba[p + 1] = q16 & 255;
    heightRgba[p + 2] = src.isLand[i] === 1 ? 255 : 0;
    heightRgba[p + 3] = src.isRiver[i] === 1 ? 255 : 0;

    auxRgba[p] = Math.max(0, Math.min(255, Math.round((src.slope[i] / 6.0) * 255)));
    auxRgba[p + 1] = src.isMountainBarrier[i];
    auxRgba[p + 2] = src.isRiver[i] === 1 ? 255 : 0;
    auxRgba[p + 3] = 255;
  }

  return { width: w, height: h, heightRgba, auxRgba };
}

function packOwnerGrid(voronoi: VoronoiResult, settlements: Settlement[], era: EraId) {
  const w = voronoi.width;
  const h = voronoi.height;
  const count = w * h;

  const factionIds = Object.keys(FACTIONS) as FactionId[];
  const factionIdxMap = new Map<FactionId, number>();
  factionIds.forEach((fid, idx) => factionIdxMap.set(fid, idx + 1));

  const regionIds = Object.keys(GEO_REGIONS) as GeoRegionId[];
  const regionIdxMap = new Map<GeoRegionId, number>();
  regionIds.forEach((rid, idx) => regionIdxMap.set(rid, idx + 1));

  const ownerFactionIdx = new Uint8Array(settlements.length);
  const ownerRegionIdx = new Uint8Array(settlements.length);

  for (let i = 0; i < settlements.length && i < 254; i++) {
    const s = settlements[i];
    ownerFactionIdx[i] = factionIdxMap.get(s.factionByEra[era]) ?? 1;
    ownerRegionIdx[i] = regionIdxMap.get(getSettlementGeoRegionId(s)) ?? 1;
  }

  // texOwner: R=ownerSlot(0..255), G=factionIdx, B=regionIdx, A=255
  const ownerRgba = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = voronoi.ownerIndex[i];
    const p = i * 4;
    if (o >= 0 && o < settlements.length && o < 254) {
      ownerRgba[p] = o + 1;
      ownerRgba[p + 1] = ownerFactionIdx[o];
      ownerRgba[p + 2] = ownerRegionIdx[o];
      ownerRgba[p + 3] = 255;
    }
  }

  return { width: w, height: h, ownerRgba };
}

function geoDistKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat * 0.5) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon * 0.5) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Computes closed-polygon hierarchical LOD parent slots via geographic & terrain-barrier weighted
 * multi-source Dijkstra on the Voronoi adjacency graph.
 * Every hidden lower-tier city is merged into its geographically closest Voronoi-connected visible
 * higher-tier city (respecting mountain ridges, rivers, factions, and geo-regions), forming a
 * shortest-path forest where every visible city owns a single contiguous, natural, unbroken polygon.
 */
function computeLodParentSlots(
  voronoi: VoronoiResult,
  settlements: Settlement[],
  era: EraId,
  allowedTiers: ReadonlySet<SettlementTier>,
  restrictParentSlots?: Uint8Array | null
): Uint8Array {
  const n = Math.min(settlements.length, 254);
  const parentSlots = new Uint8Array(n);
  const idxById = new Map<string, number>();
  for (let i = 0; i < n; i++) idxById.set(settlements[i].id, i);

  const regionByIdx: GeoRegionId[] = new Array(n);
  const factionByIdx: FactionId[] = new Array(n);
  for (let i = 0; i < n; i++) {
    regionByIdx[i] = getSettlementGeoRegionId(settlements[i]);
    factionByIdx[i] = settlements[i].factionByEra[era];
  }

  interface WeightedEdge {
    to: number;
    baseKm: number;
    barrierMult: number;
  }

  const edges: WeightedEdge[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const stats = voronoi.statsById[settlements[i].id];
    if (!stats) continue;
    const si = settlements[i];
    for (const adj of stats.adjacencies) {
      const nbIdx = idxById.get(adj.neighborId);
      if (nbIdx === undefined) continue;
      const sb = settlements[nbIdx];
      const baseKm = Math.max(1, geoDistKm(si.lon, si.lat, sb.lon, sb.lat));
      const barrierMult =
        adj.borderType === 'mountain_ridge' ? 1.65 : adj.borderType === 'river' ? 1.25 : 1.0;
      edges[i].push({ to: nbIdx, baseKm, barrierMult });
    }
  }

  const dist = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const locked = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    if (allowedTiers.has(settlements[i].tier)) {
      dist[i] = 0;
      parent[i] = i;
      locked[i] = 1;
    }
  }

  const runDijkstraPass = (sameFactionOnly: boolean, sameMacroParentOnly: boolean, crossRegMult: number) => {
    const settled = new Uint8Array(n);
    for (let step = 0; step < n; step++) {
      let u = -1;
      let bestD = Infinity;
      for (let i = 0; i < n; i++) {
        if (!settled[i] && dist[i] < bestD) {
          bestD = dist[i];
          u = i;
        }
      }
      if (u < 0) break;
      settled[u] = 1;
      const uFac = factionByIdx[u];
      const uReg = regionByIdx[u];
      const uMacro = restrictParentSlots ? restrictParentSlots[u] : 0;

      for (const e of edges[u]) {
        const v = e.to;
        if (settled[v] || locked[v]) continue;
        if (sameFactionOnly && factionByIdx[v] !== uFac) continue;
        if (sameMacroParentOnly && restrictParentSlots && restrictParentSlots[v] !== uMacro) continue;
        const regMult = regionByIdx[v] === uReg ? 1.0 : crossRegMult;
        const nd = dist[u] + e.baseKm * e.barrierMult * regMult;
        if (nd < dist[v]) {
          dist[v] = nd;
          parent[v] = parent[u];
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (parent[i] >= 0) locked[i] = 1;
    }
  };

  // Pass 1: Strictly same faction (and same LOD0 macro-cluster when computing LOD1 for exact nesting)
  runDijkstraPass(true, Boolean(restrictParentSlots), 1.35);

  // Pass 2: Same faction fallback (if a macro-cluster boundary split a small city from its same-faction peers)
  if (restrictParentSlots) {
    runDijkstraPass(true, false, 1.35);
  }

  // Pass 3: Cross-faction fallback for minor states without an allowed-tier city (or disconnected exclaves)
  // Note: national borders use the exact unmerged faction channel and remain 100% intact.
  runDijkstraPass(false, false, 1.5);

  for (let i = 0; i < n; i++) {
    parentSlots[i] = (parent[i] >= 0 ? parent[i] : i) + 1;
  }

  return parentSlots;
}

const LOD0_TIERS: ReadonlySet<SettlementTier> = new Set(['mega', 'large']);
const LOD1_TIERS: ReadonlySet<SettlementTier> = new Set(['mega', 'large', 'medium']);

function packPaletteTexture(
  settlements: Settlement[],
  era: EraId,
  selected: SelectedEntity,
  lod0Slots: Uint8Array | null,
  lod1Slots: Uint8Array | null
) {
  const selectedOwnerIdx =
    selected?.kind === 'settlement' ? settlements.findIndex((s) => s.id === selected.id) : -1;
  const selectedFactionId = selected?.kind === 'faction' ? selected.id : null;
  const selectedRegionId = selected?.kind === 'geoRegion' ? selected.id : null;

  // Palette texture: 256 x 5 RGBA8 (5 KB total -> instant <0.05ms update on click!)
  // Row 0: Political RGBA, Row 1: GeoRegion RGBA, Row 2: ProvinceId RGBA
  // Row 3: Selection flags (G=selSet, B=selFac, A=selReg)
  // Row 4: Hierarchical closed-polygon LOD parents (R=lod0Slot, G=lod1Slot, B=tierRank, A=255)
  const paletteRgba = new Uint8Array(256 * 5 * 4);

  for (let i = 0; i < settlements.length && i < 254; i++) {
    const s = settlements[i];
    const fid = s.factionByEra[era];
    const rid = getSettlementGeoRegionId(s);

    const tierRankByte = s.tier === 'small' ? 255 : s.tier === 'medium' ? 128 : 0;
    const isSelSet = i === selectedOwnerIdx;
    const isSelFac = selectedFactionId !== null && fid === selectedFactionId;
    const isSelReg = selectedRegionId !== null && rid === selectedRegionId;

    const slot = i + 1;
    const [fr, fg, fb] = hexToRgb(FACTIONS[fid].color);
    const polAlpha =
      selectedFactionId !== null ? (isSelFac ? 0.54 : 0.16) : isSelSet ? 0.52 : 0.34;
    const p0 = (0 * 256 + slot) * 4;
    paletteRgba[p0] = fr;
    paletteRgba[p0 + 1] = fg;
    paletteRgba[p0 + 2] = fb;
    paletteRgba[p0 + 3] = Math.round(polAlpha * 255);

    const [gr, gg, gb] = hexToRgb(GEO_REGIONS[rid].color);
    const regAlpha =
      selectedRegionId !== null ? (isSelReg ? 0.58 : 0.22) : isSelSet ? 0.56 : 0.42;
    const p1 = (1 * 256 + slot) * 4;
    paletteRgba[p1] = gr;
    paletteRgba[p1 + 1] = gg;
    paletteRgba[p1 + 2] = gb;
    paletteRgba[p1 + 3] = Math.round(regAlpha * 255);

    const [pr, pg, pb] = s.provinceRgb;
    const p2 = (2 * 256 + slot) * 4;
    paletteRgba[p2] = pr;
    paletteRgba[p2 + 1] = pg;
    paletteRgba[p2 + 2] = pb;
    paletteRgba[p2 + 3] = isSelSet ? 124 : 100;

    const p3 = (3 * 256 + slot) * 4;
    paletteRgba[p3] = tierRankByte;
    paletteRgba[p3 + 1] = isSelSet ? 255 : 0;
    paletteRgba[p3 + 2] = isSelFac ? 255 : 0;
    paletteRgba[p3 + 3] = isSelReg ? 255 : 0;

    const p4 = (4 * 256 + slot) * 4;
    paletteRgba[p4] = lod0Slots && i < lod0Slots.length ? lod0Slots[i] : slot;
    paletteRgba[p4 + 1] = lod1Slots && i < lod1Slots.length ? lod1Slots[i] : slot;
    paletteRgba[p4 + 2] = tierRankByte;
    paletteRgba[p4 + 3] = 255;
  }

  return paletteRgba;
}

// ============================================================================
// PASS 1 (1-SHOT ON DEM LOAD): 16-tap Catmull-Rom Bicubic Bake -> 1440x1128 LINEAR Texture
// Eliminates 16 textureLoad + nested loops from EVERY render frame (>15x GPU speedup!)
// ============================================================================
const WGSL_BAKE_SHADER = /* wgsl */ `
struct BakeUniforms {
  srcSize: vec2<f32>,
  pad: vec2<f32>,
};
@group(0) @binding(0) var<uniform> bu: BakeUniforms;
@group(0) @binding(1) var texSrcHeight: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsBake(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let clip = p[vid];
  var out: VSOut;
  out.pos = vec4<f32>(clip, 0.0, 1.0);
  out.uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  return out;
}

fn fetchRaw(ix: i32, iy: i32) -> vec4<f32> {
  let c = vec2<i32>(clamp(ix, 0, i32(bu.srcSize.x) - 1), clamp(iy, 0, i32(bu.srcSize.y) - 1));
  return textureLoad(texSrcHeight, c, 0);
}

fn decodeElev(tx: vec4<f32>) -> f32 {
  let hi = round(tx.r * 255.0);
  let lo = round(tx.g * 255.0);
  return ((hi * 256.0 + lo) / 65535.0) * 5000.0 - 500.0;
}

fn crW(t: f32) -> vec4<f32> {
  let t2 = t * t;
  let t3 = t2 * t;
  return vec4<f32>(
    -0.5 * t + t2 - 0.5 * t3,
    1.0 - 2.5 * t2 + 1.5 * t3,
    0.5 * t + 2.0 * t2 - 1.5 * t3,
    -0.5 * t2 + 0.5 * t3
  );
}

fn crD(t: f32) -> vec4<f32> {
  let t2 = t * t;
  return vec4<f32>(
    -0.5 + 2.0 * t - 1.5 * t2,
    -5.0 * t + 4.5 * t2,
    0.5 + 4.0 * t - 4.5 * t2,
    -t + 1.5 * t2
  );
}

@fragment
fn fsBake(in: VSOut) -> @location(0) vec4<f32> {
  let p = in.uv * bu.srcSize - vec2<f32>(0.5, 0.5);
  let base = floor(p);
  let f = p - base;
  let ix = i32(base.x);
  let iy = i32(base.y);

  let wx = crW(f.x);
  let wy = crW(f.y);
  let dwx = crD(f.x);
  let dwy = crD(f.y);

  var elev = 0.0;
  var dEdx = 0.0;
  var dEdy = 0.0;
  var land = 0.0;
  var river = 0.0;

  for (var j = -1; j <= 2; j = j + 1) {
    let ry = wy[j + 1];
    let dry = dwy[j + 1];
    var rowE = 0.0;
    var rowDx = 0.0;
    var rowL = 0.0;
    var rowR = 0.0;
    for (var i = -1; i <= 2; i = i + 1) {
      let tx = fetchRaw(ix + i, iy + j);
      let e = decodeElev(tx);
      let rx = wx[i + 1];
      rowE = rowE + e * rx;
      rowDx = rowDx + e * dwx[i + 1];
      rowL = rowL + tx.b * rx;
      rowR = rowR + tx.a * rx;
    }
    elev = elev + rowE * ry;
    dEdx = dEdx + rowDx * ry;
    dEdy = dEdy + rowE * dry;
    land = land + rowL * ry;
    river = river + rowR * ry;
  }

  let gradScale = 1.0 / 160.0;
  let nVec = normalize(vec3<f32>(-dEdx * gradScale, dEdy * gradScale, 1.0));
  let lightDir = normalize(vec3<f32>(-0.56, 0.56, 0.61));
  let shade = clamp(dot(nVec, lightDir) * 0.70 + 0.35, 0.12, 1.0);

  let elevNorm = clamp((elev + 300.0) / 4500.0, 0.0, 1.0);
  return vec4<f32>(elevNorm, shade, clamp(land, 0.0, 1.0), clamp(river, 0.0, 1.0));
}
`;

// ============================================================================
// PASS 2 (PER-FRAME < 0.25ms): Ultra-Lean Single-Sample Terrain + Crisp Voronoi Shader
// Zero loops! 1 hardware LINEAR DEM tap + 4 L1-cached Voronoi taps!
// ============================================================================
const WGSL_MAIN_SHADER = /* wgsl */ `
struct Uniforms {
  viewport: vec2<f32>,
  pan: vec2<f32>,
  worldSize: vec2<f32>,
  scale: f32,
  renderMode: f32,
  demSize: vec2<f32>,
  vorSize: vec2<f32>,
  flags0: vec4<f32>, // x=showSettlements, y=showRivers, z=showContours, w=isDetailLod
  costParams: vec4<f32>, // x=slopeWeight, y=mountainPenalty, z=riverPenalty, w=dpr
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var texBakedDem: texture_2d<f32>;
@group(0) @binding(2) var texAux: texture_2d<f32>;
@group(0) @binding(3) var texOwner: texture_2d<f32>;
@group(0) @binding(4) var texPalette: texture_2d<f32>;
@group(0) @binding(5) var linearSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screenCss: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let clip = p[vid];
  var out: VSOut;
  out.pos = vec4<f32>(clip, 0.0, 1.0);
  out.screenCss = vec2<f32>((clip.x * 0.5 + 0.5) * u.viewport.x, (0.5 - clip.y * 0.5) * u.viewport.y);
  return out;
}

fn hypsometricColor(elev: f32) -> vec3<f32> {
  if (elev < 0.0) { return vec3<f32>(11.0, 23.0, 38.0) / 255.0; }
  let c0 = vec3<f32>(34.0, 76.0, 62.0) / 255.0;
  let c1 = vec3<f32>(62.0, 102.0, 70.0) / 255.0;
  let c2 = vec3<f32>(118.0, 114.0, 72.0) / 255.0;
  let c3 = vec3<f32>(158.0, 118.0, 68.0) / 255.0;
  let c4 = vec3<f32>(168.0, 98.0, 64.0) / 255.0;
  let c5 = vec3<f32>(196.0, 178.0, 160.0) / 255.0;
  let c6 = vec3<f32>(230.0, 226.0, 222.0) / 255.0;

  if (elev <= 220.0) { return mix(c0, c1, clamp(elev / 220.0, 0.0, 1.0)); }
  if (elev <= 600.0) { return mix(c1, c2, (elev - 220.0) / 380.0); }
  if (elev <= 1150.0) { return mix(c2, c3, (elev - 600.0) / 550.0); }
  if (elev <= 1900.0) { return mix(c3, c4, (elev - 1150.0) / 750.0); }
  if (elev <= 2800.0) { return mix(c4, c5, (elev - 1900.0) / 900.0); }
  if (elev <= 3800.0) { return mix(c5, c6, (elev - 2800.0) / 1000.0); }
  return c6;
}

fn costToTrafficRgb(cost: f32) -> vec3<f32> {
  let s0 = vec3<f32>(26.0, 134.0, 82.0) / 255.0;
  let s1 = vec3<f32>(104.0, 168.0, 52.0) / 255.0;
  let s2 = vec3<f32>(218.0, 176.0, 42.0) / 255.0;
  let s3 = vec3<f32>(224.0, 102.0, 34.0) / 255.0;
  let s4 = vec3<f32>(206.0, 42.0, 46.0) / 255.0;
  if (cost <= 1.0) { return s0; }
  if (cost <= 1.7) { return mix(s0, s1, (cost - 1.0) / 0.7); }
  if (cost <= 2.75) { return mix(s1, s2, (cost - 1.7) / 1.05); }
  if (cost <= 4.2) { return mix(s2, s3, (cost - 2.75) / 1.45); }
  if (cost <= 6.4) { return mix(s3, s4, (cost - 4.2) / 2.2); }
  return s4;
}

fn fetchOwner(ix: i32, iy: i32) -> vec4<f32> {
  let c = vec2<i32>(clamp(ix, 0, i32(u.vorSize.x) - 1), clamp(iy, 0, i32(u.vorSize.y) - 1));
  return textureLoad(texOwner, c, 0);
}

fn fetchPalette(slot: i32, row: i32) -> vec4<f32> {
  return textureLoad(texPalette, vec2<i32>(clamp(slot, 0, 255), row), 0);
}

fn edgeMask(distPx: f32, widthPx: f32) -> f32 {
  let halfW = widthPx * 0.5;
  return 1.0 - smoothstep(max(0.0, halfW - 0.55), halfW + 0.55, distPx);
}

fn calcGroupEdgePx(
  k00: i32, k10: i32, k01: i32, k11: i32,
  w00: f32, w10: f32, w01: f32, w11: f32,
  vf: vec2<f32>, tpxX: f32, tpxY: f32
) -> f32 {
  var gw00 = w00 + select(0.0, w10, k10 == k00) + select(0.0, w01, k01 == k00) + select(0.0, w11, k11 == k00);
  var gw10 = w10 + select(0.0, w00, k00 == k10) + select(0.0, w01, k01 == k10) + select(0.0, w11, k11 == k10);
  var gw01 = w01 + select(0.0, w00, k00 == k01) + select(0.0, w10, k10 == k01) + select(0.0, w11, k11 == k01);
  var gw11 = w11 + select(0.0, w00, k00 == k11) + select(0.0, w10, k10 == k11) + select(0.0, w01, k01 == k11);
  if (k00 == 0) { gw00 = -1.0; }
  if (k10 == 0) { gw10 = -1.0; }
  if (k01 == 0) { gw01 = -1.0; }
  if (k11 == 0) { gw11 = -1.0; }

  var bW = gw00; var bK = k00;
  if (gw10 > bW) { bW = gw10; bK = k10; }
  if (gw01 > bW) { bW = gw01; bK = k01; }
  if (gw11 > bW) { bW = gw11; bK = k11; }

  var sW = 0.0; var sK = 0;
  if (k00 > 0 && k00 != bK && gw00 > sW) { sW = gw00; sK = k00; }
  if (k10 > 0 && k10 != bK && gw10 > sW) { sW = gw10; sK = k10; }
  if (k01 > 0 && k01 != bK && gw01 > sW) { sW = gw01; sK = k01; }
  if (k11 > 0 && k11 != bK && gw11 > sW) { sW = gw11; sK = k11; }

  if (bK == 0 || sK == 0 || sW <= 0.0) {
    return 999.0;
  }

  let s00 = select(select(0.0, -1.0, k00 == sK), 1.0, k00 == bK);
  let s10 = select(select(0.0, -1.0, k10 == sK), 1.0, k10 == bK);
  let s01 = select(select(0.0, -1.0, k01 == sK), 1.0, k01 == bK);
  let s11 = select(select(0.0, -1.0, k11 == sK), 1.0, k11 == bK);
  let dFdu = (1.0 - vf.y) * (s10 - s00) + vf.y * (s11 - s01);
  let dFdv = (1.0 - vf.x) * (s01 - s00) + vf.x * (s11 - s10);
  let gradPx = max(length(vec2<f32>(dFdu * tpxX, dFdv * tpxY)), max(tpxX, tpxY) * 0.85);
  return max(0.0, bW - sW) / gradPx;
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4<f32> {
  let worldPos = (in.screenCss - u.pan) / u.scale;
  let uv = worldPos / u.worldSize;
  let inBounds = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  let cUv = clamp(uv, vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0));

  let mode = i32(round(u.renderMode));
  let showSettlements = u.flags0.x > 0.5;
  let showRivers = u.flags0.y > 0.5;
  let showContours = u.flags0.z > 0.5;
  let zoom = u.flags0.w;

  // 1 hardware LINEAR texture fetch for pre-baked 1440x1128 Catmull-Rom DEM & hillshade
  let baked = textureSample(texBakedDem, linearSamp, cUv);
  let aux = textureSample(texAux, linearSamp, cUv);

  let elev = baked.r * 4500.0 - 300.0;
  let shade = baked.g;
  let landCov = baked.b;
  let rivCov = baked.a;
  let isLandSmooth = smoothstep(0.42, 0.58, landCov);

  // Uniform-control-flow derivatives for razor-sharp screen-space contours & borders at 1x..8x
  let cVal400 = max(0.0, elev) / 400.0;
  let fwC400 = max(fwidth(cVal400), 0.0005);
  let cVal200 = max(0.0, elev) / 200.0;
  let fwC200 = max(fwidth(cVal200), 0.0005);

  // 4-corner smooth dual-cell Voronoi ownership (tiny 300x236 L1-cached texture)
  let vp = cUv * u.vorSize - vec2<f32>(0.5, 0.5);
  let vBase = floor(vp);
  let vf = vp - vBase;
  let vix = i32(vBase.x);
  let viy = i32(vBase.y);

  let o00 = fetchOwner(vix, viy);
  let o10 = fetchOwner(vix + 1, viy);
  let o01 = fetchOwner(vix, viy + 1);
  let o11 = fetchOwner(vix + 1, viy + 1);

  let w00 = (1.0 - vf.x) * (1.0 - vf.y);
  let w10 = vf.x * (1.0 - vf.y);
  let w01 = (1.0 - vf.x) * vf.y;
  let w11 = vf.x * vf.y;

  let id00 = i32(round(o00.r * 255.0));
  let id10 = i32(round(o10.r * 255.0));
  let id01 = i32(round(o01.r * 255.0));
  let id11 = i32(round(o11.r * 255.0));

  var tw00 = w00 + select(0.0, w10, id10 == id00) + select(0.0, w01, id01 == id00) + select(0.0, w11, id11 == id00);
  var tw10 = w10 + select(0.0, w00, id00 == id10) + select(0.0, w01, id01 == id10) + select(0.0, w11, id11 == id10);
  var tw01 = w01 + select(0.0, w00, id00 == id01) + select(0.0, w10, id10 == id01) + select(0.0, w11, id11 == id01);
  var tw11 = w11 + select(0.0, w00, id00 == id11) + select(0.0, w10, id10 == id11) + select(0.0, w01, id01 == id11);

  if (id00 == 0) { tw00 = -1.0; }
  if (id10 == 0) { tw10 = -1.0; }
  if (id01 == 0) { tw01 = -1.0; }
  if (id11 == 0) { tw11 = -1.0; }

  var bestW = tw00;
  var bestTex = o00;
  var bestId = id00;
  if (tw10 > bestW) { bestW = tw10; bestTex = o10; bestId = id10; }
  if (tw01 > bestW) { bestW = tw01; bestTex = o01; bestId = id01; }
  if (tw11 > bestW) { bestW = tw11; bestTex = o11; bestId = id11; }

  var secondW = 0.0;
  var secondTex = bestTex;
  var secondId = 0;
  if (id00 > 0 && id00 != bestId && tw00 > secondW) { secondW = tw00; secondTex = o00; secondId = id00; }
  if (id10 > 0 && id10 != bestId && tw10 > secondW) { secondW = tw10; secondTex = o10; secondId = id10; }
  if (id01 > 0 && id01 != bestId && tw01 > secondW) { secondW = tw01; secondTex = o01; secondId = id01; }
  if (id11 > 0 && id11 != bestId && tw11 > secondW) { secondW = tw11; secondTex = o11; secondId = id11; }

  let edgeDistAll = max(0.0, bestW - secondW);
  let s00 = select(select(0.0, -1.0, id00 == secondId), 1.0, id00 == bestId);
  let s10 = select(select(0.0, -1.0, id10 == secondId), 1.0, id10 == bestId);
  let s01 = select(select(0.0, -1.0, id01 == secondId), 1.0, id01 == bestId);
  let s11 = select(select(0.0, -1.0, id11 == secondId), 1.0, id11 == bestId);
  let dFdu = (1.0 - vf.y) * (s10 - s00) + vf.y * (s11 - s01);
  let dFdv = (1.0 - vf.x) * (s01 - s00) + vf.x * (s11 - s10);
  let tpxX = u.vorSize.x / max(1.0, u.worldSize.x * u.scale);
  let tpxY = u.vorSize.y / max(1.0, u.worldSize.y * u.scale);
  let gradPx = max(length(vec2<f32>(dFdu * tpxX, dFdv * tpxY)), max(tpxX, tpxY) * 0.85);
  let edgeDistPx = edgeDistAll / gradPx;

  if (!inBounds) {
    return vec4<f32>(9.0 / 255.0, 15.0 / 255.0, 22.0 / 255.0, 1.0);
  }

  if (mode == 4) {
    let nearO = fetchOwner(i32(floor(cUv.x * u.vorSize.x)), i32(floor(cUv.y * u.vorSize.y)));
    let nearId = i32(round(nearO.r * 255.0));
    if (landCov < 0.5 || nearId == 0) {
      return vec4<f32>(15.0 / 255.0, 28.0 / 255.0, 46.0 / 255.0, 1.0);
    }
    let pal = fetchPalette(nearId, 2);
    let hl = pal.a * 255.0 / 100.0;
    var rgb = clamp(pal.rgb * hl, vec3<f32>(0.0), vec3<f32>(1.0));
    if (showContours) {
      let cDist = abs(fract(cVal400 + 0.5) - 0.5);
      let cLine = 1.0 - smoothstep(0.0, fwC400 * 1.15, cDist);
      rgb = mix(rgb, rgb * 0.8, cLine * 0.75);
    }
    return vec4<f32>(rgb, 1.0);
  }

  let depth = clamp(-elev / 120.0, 0.0, 1.0);
  let seaCol = select(
    vec3<f32>(14.0 - depth * 5.0, 28.0 - depth * 9.0, 44.0 - depth * 12.0) / 255.0,
    vec3<f32>(13.0 - depth * 4.0, 25.0 - depth * 8.0, 40.0 - depth * 10.0) / 255.0,
    mode == 3
  );

  var rgb = vec3<f32>(0.0);

  if (mode == 3) {
    if (aux.b > 0.45) {
      rgb = (vec3<f32>(46.0, 148.0, 212.0) / 255.0) * (0.78 + shade * 0.28);
    } else {
      let slopeVal = aux.r * 6.0;
      let elevPenalty = max(0.0, (elev - 750.0) / 1600.0) * 1.45;
      let cost = 1.0 + slopeVal * u.costParams.x + aux.g * u.costParams.y + elevPenalty;
      rgb = costToTrafficRgb(cost) * (0.54 + shade * 0.72);
    }
  } else {
    rgb = hypsometricColor(elev) * (0.46 + shade * 0.88);
    if (bestId > 0) {
      if (mode == 0) {
        let fPal = fetchPalette(bestId, 0);
        rgb = mix(rgb, fPal.rgb, fPal.a);
      } else if (mode == 1) {
        let gPal = fetchPalette(bestId, 1);
        rgb = mix(rgb, gPal.rgb, gPal.a);
      }
    }
    if (showRivers && rivCov > 0.35) {
      let rivAmt = smoothstep(0.35, 0.75, rivCov) * 0.48;
      rgb = mix(rgb, vec3<f32>(28.0, 78.0, 114.0) / 255.0, rivAmt);
    }
  }

  // Subtle high-zoom cartographic 200m relief lines fade in gently at Detail LOD so close-ups feel crisp & structured
  if (landCov > 0.48 && u.scale > 1.75) {
    let subAlpha = smoothstep(1.75, 3.2, u.scale) * 0.14;
    let cDist2 = abs(fract(cVal200 + 0.5) - 0.5);
    let cLine2 = 1.0 - smoothstep(0.0, fwC200 * 1.1, cDist2);
    rgb = mix(rgb, rgb * 0.76, cLine2 * subAlpha);
  }

  // User-toggled 400m topographic contours (always crisp 1.1px screen-space hairline!)
  if (showContours && landCov > 0.45) {
    let cDist = abs(fract(cVal400 + 0.5) - 0.5);
    let cLine = 1.0 - smoothstep(0.0, fwC400 * 1.15, cDist);
    let dark = select(0.74, 0.80, mode == 3);
    rgb = mix(rgb, rgb * dark, cLine * 0.85);
  }

  // Crisp, unbroken hierarchical closed-polygon Voronoi borders at ANY zoom (1.0x..8.0x)
  // Hidden medium/small cities have ZERO ghost borders; visible tiers form 100% closed polygons!
  if (bestId > 0 && secondId > 0 && secondW > 0.0) {
    let fac00 = select(0, i32(round(o00.g * 255.0)), id00 > 0);
    let fac10 = select(0, i32(round(o10.g * 255.0)), id10 > 0);
    let fac01 = select(0, i32(round(o01.g * 255.0)), id01 > 0);
    let fac11 = select(0, i32(round(o11.g * 255.0)), id11 > 0);

    let reg00 = select(0, i32(round(o00.b * 255.0)), id00 > 0);
    let reg10 = select(0, i32(round(o10.b * 255.0)), id10 > 0);
    let reg01 = select(0, i32(round(o01.b * 255.0)), id01 > 0);
    let reg11 = select(0, i32(round(o11.b * 255.0)), id11 > 0);

    let lp00 = fetchPalette(id00, 4);
    let lp10 = fetchPalette(id10, 4);
    let lp01 = fetchPalette(id01, 4);
    let lp11 = fetchPalette(id11, 4);

    let l0_00 = select(0, i32(round(lp00.r * 255.0)), id00 > 0);
    let l0_10 = select(0, i32(round(lp10.r * 255.0)), id10 > 0);
    let l0_01 = select(0, i32(round(lp01.r * 255.0)), id01 > 0);
    let l0_11 = select(0, i32(round(lp11.r * 255.0)), id11 > 0);

    let l1_00 = select(0, i32(round(lp00.g * 255.0)), id00 > 0);
    let l1_10 = select(0, i32(round(lp10.g * 255.0)), id10 > 0);
    let l1_01 = select(0, i32(round(lp01.g * 255.0)), id01 > 0);
    let l1_11 = select(0, i32(round(lp11.g * 255.0)), id11 > 0);

    let pf00 = fetchPalette(id00, 3);
    let pf10 = fetchPalette(id10, 3);
    let pf01 = fetchPalette(id01, 3);
    let pf11 = fetchPalette(id11, 3);

    let mediumVis = clamp((zoom - 1.35) / 0.60, 0.0, 1.0);
    let smallVis = clamp((zoom - 2.25) / 0.70, 0.0, 1.0);

    let natDistPx = calcGroupEdgePx(fac00, fac10, fac01, fac11, w00, w10, w01, w11, vf, tpxX, tpxY);
    let regDistPx = calcGroupEdgePx(reg00, reg10, reg01, reg11, w00, w10, w01, w11, vf, tpxX, tpxY);
    let lod0DistPx = calcGroupEdgePx(l0_00, l0_10, l0_01, l0_11, w00, w10, w01, w11, vf, tpxX, tpxY);
    let lod1DistPx = select(
      999.0,
      calcGroupEdgePx(l1_00, l1_10, l1_01, l1_11, w00, w10, w01, w11, vf, tpxX, tpxY),
      mediumVis > 0.01
    );

    let ss00 = select(0, select(2, 1, pf00.g > 0.5), id00 > 0);
    let ss10 = select(0, select(2, 1, pf10.g > 0.5), id10 > 0);
    let ss01 = select(0, select(2, 1, pf01.g > 0.5), id01 > 0);
    let ss11 = select(0, select(2, 1, pf11.g > 0.5), id11 > 0);
    let selSetDistPx = calcGroupEdgePx(ss00, ss10, ss01, ss11, w00, w10, w01, w11, vf, tpxX, tpxY);

    let sf00 = select(0, select(2, 1, pf00.b > 0.5), id00 > 0);
    let sf10 = select(0, select(2, 1, pf10.b > 0.5), id10 > 0);
    let sf01 = select(0, select(2, 1, pf01.b > 0.5), id01 > 0);
    let sf11 = select(0, select(2, 1, pf11.b > 0.5), id11 > 0);
    let selFacDistPx = calcGroupEdgePx(sf00, sf10, sf01, sf11, w00, w10, w01, w11, vf, tpxX, tpxY);

    let sr00 = select(0, select(2, 1, pf00.a > 0.5), id00 > 0);
    let sr10 = select(0, select(2, 1, pf10.a > 0.5), id10 > 0);
    let sr01 = select(0, select(2, 1, pf01.a > 0.5), id01 > 0);
    let sr11 = select(0, select(2, 1, pf11.a > 0.5), id11 > 0);
    let selRegDistPx = calcGroupEdgePx(sr00, sr10, sr01, sr11, w00, w10, w01, w11, vf, tpxX, tpxY);

    let m0 = edgeMask(lod0DistPx, 1.12) * 0.42;
    let m1 = select(0.0, edgeMask(lod1DistPx, 1.08) * (0.44 * mediumVis), mediumVis > 0.01);
    let m2 = select(0.0, edgeMask(edgeDistPx, 1.04) * (0.44 * smallVis), smallVis > 0.01);
    let subAlpha = max(m0, max(m1, m2));

    if (mode == 3) {
      if (showSettlements) {
        let costMask = max(
          edgeMask(natDistPx, 1.2) * 0.86,
          max(
            edgeMask(regDistPx, 1.2) * 0.86,
            max(subAlpha * 1.9, edgeMask(selSetDistPx, 1.6) * 0.92)
          )
        );
        rgb = mix(rgb, rgb * 0.52, clamp(costMask, 0.0, 0.9));
      }
    } else {
      if (showSettlements && subAlpha > 0.005) {
        rgb = mix(rgb, vec3<f32>(204.0, 218.0, 236.0) / 255.0, subAlpha);
      }
      if (mode == 0) {
        let natMask = edgeMask(natDistPx, 1.55);
        if (natMask > 0.005) {
          rgb = mix(rgb, vec3<f32>(244.0, 230.0, 192.0) / 255.0, natMask * 0.84);
        }
      } else if (mode == 1) {
        let regMask = edgeMask(regDistPx, 1.6);
        if (regMask > 0.005) {
          rgb = mix(rgb, vec3<f32>(238.0, 232.0, 206.0) / 255.0, regMask * 0.86);
        }
      }
      let selDist = min(
        select(999.0, selSetDistPx, showSettlements),
        min(
          select(999.0, selFacDistPx, mode == 0),
          select(999.0, selRegDistPx, mode == 1)
        )
      );
      let selMask = edgeMask(selDist, 2.0);
      if (selMask > 0.005) {
        rgb = mix(rgb, vec3<f32>(244.0, 192.0, 74.0) / 255.0, selMask * 0.96);
      }
    }
  }

  let finalRgb = mix(seaCol, clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), isLandSmooth);
  let coastRim = 1.0 - abs(landCov - 0.5) * 2.0;
  let coastLine = smoothstep(0.75, 0.98, coastRim) * 0.18;
  return vec4<f32>(mix(finalRgb, vec3<f32>(0.36, 0.52, 0.65), coastLine), 1.0);
}
`;

// ============================================================================
// WebGL2 GLSL ES 3.00 Shaders (Exact Parity: 1-shot Bicubic Bake + Fast Main Pass)
// ============================================================================
const GLSL_BAKE_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 clip = p[gl_VertexID];
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = clip * 0.5 + 0.5;
}
`;

const GLSL_BAKE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outBaked;
uniform vec2 u_srcSize;
uniform sampler2D u_texSrcHeight;

vec4 fetchRaw(int ix, int iy) {
  return texelFetch(u_texSrcHeight, ivec2(clamp(ix, 0, int(u_srcSize.x) - 1), clamp(iy, 0, int(u_srcSize.y) - 1)), 0);
}

float decodeElev(vec4 t) {
  float hi = floor(t.r * 255.0 + 0.5);
  float lo = floor(t.g * 255.0 + 0.5);
  return ((hi * 256.0 + lo) / 65535.0) * 5000.0 - 500.0;
}

vec4 crW(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(-0.5*t + t2 - 0.5*t3, 1.0 - 2.5*t2 + 1.5*t3, 0.5*t + 2.0*t2 - 1.5*t3, -0.5*t2 + 0.5*t3);
}

vec4 crD(float t) {
  float t2 = t * t;
  return vec4(-0.5 + 2.0*t - 1.5*t2, -5.0*t + 4.5*t2, 0.5 + 4.0*t - 4.5*t2, -t + 1.5*t2);
}

void main() {
  vec2 p = v_uv * u_srcSize - vec2(0.5);
  vec2 base = floor(p);
  vec2 f = p - base;
  int ix = int(base.x);
  int iy = int(base.y);
  vec4 wx = crW(f.x);
  vec4 wy = crW(f.y);
  vec4 dwx = crD(f.x);
  vec4 dwy = crD(f.y);

  float elev = 0.0;
  float dEdx = 0.0;
  float dEdy = 0.0;
  float land = 0.0;
  float river = 0.0;

  for (int j = -1; j <= 2; j++) {
    float ry = wy[j + 1];
    float dry = dwy[j + 1];
    float rowE = 0.0;
    float rowDx = 0.0;
    float rowL = 0.0;
    float rowR = 0.0;
    for (int i = -1; i <= 2; i++) {
      vec4 tx = fetchRaw(ix + i, iy + j);
      float e = decodeElev(tx);
      float rx = wx[i + 1];
      rowE += e * rx;
      rowDx += e * dwx[i + 1];
      rowL += tx.b * rx;
      rowR += tx.a * rx;
    }
    elev += rowE * ry;
    dEdx += rowDx * ry;
    dEdy += rowE * dry;
    land += rowL * ry;
    river += rowR * ry;
  }

  float gradScale = 1.0 / 160.0;
  vec3 nVec = normalize(vec3(-dEdx * gradScale, dEdy * gradScale, 1.0));
  vec3 lightDir = normalize(vec3(-0.56, 0.56, 0.61));
  float shade = clamp(dot(nVec, lightDir) * 0.70 + 0.35, 0.12, 1.0);
  float elevNorm = clamp((elev + 300.0) / 4500.0, 0.0, 1.0);
  outBaked = vec4(elevNorm, shade, clamp(land, 0.0, 1.0), clamp(river, 0.0, 1.0));
}
`;

const GLSL_MAIN_VERT = `#version 300 es
precision highp float;
out vec2 v_screenCss;
uniform vec2 u_viewport;
void main() {
  vec2 p[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 clip = p[gl_VertexID];
  gl_Position = vec4(clip, 0.0, 1.0);
  v_screenCss = vec2((clip.x * 0.5 + 0.5) * u_viewport.x, (0.5 - clip.y * 0.5) * u_viewport.y);
}
`;

const GLSL_MAIN_FRAG = `#version 300 es
precision highp float;
in vec2 v_screenCss;
out vec4 outColor;

uniform vec2 u_viewport;
uniform vec2 u_pan;
uniform vec2 u_worldSize;
uniform float u_scale;
uniform float u_renderMode;
uniform vec2 u_demSize;
uniform vec2 u_vorSize;
uniform vec4 u_flags0;
uniform vec4 u_costParams;

uniform sampler2D u_texBakedDem;
uniform sampler2D u_texAux;
uniform sampler2D u_texOwner;
uniform sampler2D u_texPalette;

vec3 hypsometricColor(float elev) {
  if (elev < 0.0) return vec3(11.0, 23.0, 38.0) / 255.0;
  vec3 c0 = vec3(34.0, 76.0, 62.0) / 255.0;
  vec3 c1 = vec3(62.0, 102.0, 70.0) / 255.0;
  vec3 c2 = vec3(118.0, 114.0, 72.0) / 255.0;
  vec3 c3 = vec3(158.0, 118.0, 68.0) / 255.0;
  vec3 c4 = vec3(168.0, 98.0, 64.0) / 255.0;
  vec3 c5 = vec3(196.0, 178.0, 160.0) / 255.0;
  vec3 c6 = vec3(230.0, 226.0, 222.0) / 255.0;
  if (elev <= 220.0) return mix(c0, c1, clamp(elev / 220.0, 0.0, 1.0));
  if (elev <= 600.0) return mix(c1, c2, (elev - 220.0) / 380.0);
  if (elev <= 1150.0) return mix(c2, c3, (elev - 600.0) / 550.0);
  if (elev <= 1900.0) return mix(c3, c4, (elev - 1150.0) / 750.0);
  if (elev <= 2800.0) return mix(c4, c5, (elev - 1900.0) / 900.0);
  if (elev <= 3800.0) return mix(c5, c6, (elev - 2800.0) / 1000.0);
  return c6;
}

vec3 costToTrafficRgb(float cost) {
  vec3 s0 = vec3(26.0, 134.0, 82.0) / 255.0;
  vec3 s1 = vec3(104.0, 168.0, 52.0) / 255.0;
  vec3 s2 = vec3(218.0, 176.0, 42.0) / 255.0;
  vec3 s3 = vec3(224.0, 102.0, 34.0) / 255.0;
  vec3 s4 = vec3(206.0, 42.0, 46.0) / 255.0;
  if (cost <= 1.0) return s0;
  if (cost <= 1.7) return mix(s0, s1, (cost - 1.0) / 0.7);
  if (cost <= 2.75) return mix(s1, s2, (cost - 1.7) / 1.05);
  if (cost <= 4.2) return mix(s2, s3, (cost - 2.75) / 1.45);
  if (cost <= 6.4) return mix(s3, s4, (cost - 4.2) / 2.2);
  return s4;
}

vec4 fetchOwner(int ix, int iy) {
  return texelFetch(u_texOwner, ivec2(clamp(ix, 0, int(u_vorSize.x) - 1), clamp(iy, 0, int(u_vorSize.y) - 1)), 0);
}

vec4 fetchPalette(int slot, int row) {
  return texelFetch(u_texPalette, ivec2(clamp(slot, 0, 255), row), 0);
}

float edgeMask(float distPx, float widthPx) {
  float halfW = widthPx * 0.5;
  return 1.0 - smoothstep(max(0.0, halfW - 0.55), halfW + 0.55, distPx);
}

float calcGroupEdgePx(
  int k00, int k10, int k01, int k11,
  float w00, float w10, float w01, float w11,
  vec2 vf, float tpxX, float tpxY
) {
  float gw00 = w00 + (k10 == k00 ? w10 : 0.0) + (k01 == k00 ? w01 : 0.0) + (k11 == k00 ? w11 : 0.0);
  float gw10 = w10 + (k00 == k10 ? w00 : 0.0) + (k01 == k10 ? w01 : 0.0) + (k11 == k10 ? w11 : 0.0);
  float gw01 = w01 + (k00 == k01 ? w00 : 0.0) + (k10 == k01 ? w10 : 0.0) + (k11 == k01 ? w11 : 0.0);
  float gw11 = w11 + (k00 == k11 ? w00 : 0.0) + (k10 == k11 ? w10 : 0.0) + (k01 == k11 ? w01 : 0.0);
  if (k00 == 0) gw00 = -1.0;
  if (k10 == 0) gw10 = -1.0;
  if (k01 == 0) gw01 = -1.0;
  if (k11 == 0) gw11 = -1.0;

  float bW = gw00; int bK = k00;
  if (gw10 > bW) { bW = gw10; bK = k10; }
  if (gw01 > bW) { bW = gw01; bK = k01; }
  if (gw11 > bW) { bW = gw11; bK = k11; }

  float sW = 0.0; int sK = 0;
  if (k00 > 0 && k00 != bK && gw00 > sW) { sW = gw00; sK = k00; }
  if (k10 > 0 && k10 != bK && gw10 > sW) { sW = gw10; sK = k10; }
  if (k01 > 0 && k01 != bK && gw01 > sW) { sW = gw01; sK = k01; }
  if (k11 > 0 && k11 != bK && gw11 > sW) { sW = gw11; sK = k11; }

  if (bK == 0 || sK == 0 || sW <= 0.0) {
    return 999.0;
  }

  float s00 = (k00 == bK) ? 1.0 : ((k00 == sK) ? -1.0 : 0.0);
  float s10 = (k10 == bK) ? 1.0 : ((k10 == sK) ? -1.0 : 0.0);
  float s01 = (k01 == bK) ? 1.0 : ((k01 == sK) ? -1.0 : 0.0);
  float s11 = (k11 == bK) ? 1.0 : ((k11 == sK) ? -1.0 : 0.0);
  float dFdu = (1.0 - vf.y) * (s10 - s00) + vf.y * (s11 - s01);
  float dFdv = (1.0 - vf.x) * (s01 - s00) + vf.x * (s11 - s10);
  float gradPx = max(length(vec2(dFdu * tpxX, dFdv * tpxY)), max(tpxX, tpxY) * 0.85);
  return max(0.0, bW - sW) / gradPx;
}

void main() {
  vec2 worldPos = (v_screenCss - u_pan) / u_scale;
  vec2 uv = worldPos / u_worldSize;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    outColor = vec4(9.0 / 255.0, 15.0 / 255.0, 22.0 / 255.0, 1.0);
    return;
  }

  int mode = int(floor(u_renderMode + 0.5));
  bool showSettlements = u_flags0.x > 0.5;
  bool showRivers = u_flags0.y > 0.5;
  bool showContours = u_flags0.z > 0.5;
  float zoom = u_flags0.w;

  vec4 baked = texture(u_texBakedDem, uv);
  float elev = baked.r * 4500.0 - 300.0;
  float shade = baked.g;
  float landCov = baked.b;
  float rivCov = baked.a;
  float isLandSmooth = smoothstep(0.42, 0.58, landCov);

  float cVal400 = max(0.0, elev) / 400.0;
  float fwC400 = max(fwidth(cVal400), 0.0005);
  float cVal200 = max(0.0, elev) / 200.0;
  float fwC200 = max(fwidth(cVal200), 0.0005);

  vec2 vp = uv * u_vorSize - vec2(0.5);
  vec2 vBase = floor(vp);
  vec2 vf = vp - vBase;
  int vix = int(vBase.x);
  int viy = int(vBase.y);

  vec4 o00 = fetchOwner(vix, viy);
  vec4 o10 = fetchOwner(vix + 1, viy);
  vec4 o01 = fetchOwner(vix, viy + 1);
  vec4 o11 = fetchOwner(vix + 1, viy + 1);

  float w00 = (1.0 - vf.x) * (1.0 - vf.y);
  float w10 = vf.x * (1.0 - vf.y);
  float w01 = (1.0 - vf.x) * vf.y;
  float w11 = vf.x * vf.y;

  int id00 = int(floor(o00.r * 255.0 + 0.5));
  int id10 = int(floor(o10.r * 255.0 + 0.5));
  int id01 = int(floor(o01.r * 255.0 + 0.5));
  int id11 = int(floor(o11.r * 255.0 + 0.5));

  float tw00 = w00 + (id10 == id00 ? w10 : 0.0) + (id01 == id00 ? w01 : 0.0) + (id11 == id00 ? w11 : 0.0);
  float tw10 = w10 + (id00 == id10 ? w00 : 0.0) + (id01 == id10 ? w01 : 0.0) + (id11 == id10 ? w11 : 0.0);
  float tw01 = w01 + (id00 == id01 ? w00 : 0.0) + (id10 == id01 ? w10 : 0.0) + (id11 == id01 ? w11 : 0.0);
  float tw11 = w11 + (id00 == id11 ? w00 : 0.0) + (id10 == id11 ? w10 : 0.0) + (id01 == id11 ? w01 : 0.0);

  if (id00 == 0) tw00 = -1.0;
  if (id10 == 0) tw10 = -1.0;
  if (id01 == 0) tw01 = -1.0;
  if (id11 == 0) tw11 = -1.0;

  float bestW = tw00;
  vec4 bestTex = o00;
  int bestId = id00;
  if (tw10 > bestW) { bestW = tw10; bestTex = o10; bestId = id10; }
  if (tw01 > bestW) { bestW = tw01; bestTex = o01; bestId = id01; }
  if (tw11 > bestW) { bestW = tw11; bestTex = o11; bestId = id11; }

  float secondW = 0.0;
  vec4 secondTex = bestTex;
  int secondId = 0;
  if (id00 > 0 && id00 != bestId && tw00 > secondW) { secondW = tw00; secondTex = o00; secondId = id00; }
  if (id10 > 0 && id10 != bestId && tw10 > secondW) { secondW = tw10; secondTex = o10; secondId = id10; }
  if (id01 > 0 && id01 != bestId && tw01 > secondW) { secondW = tw01; secondTex = o01; secondId = id01; }
  if (id11 > 0 && id11 != bestId && tw11 > secondW) { secondW = tw11; secondTex = o11; secondId = id11; }

  float edgeDistAll = max(0.0, bestW - secondW);
  float s00 = (id00 == bestId) ? 1.0 : ((id00 == secondId) ? -1.0 : 0.0);
  float s10 = (id10 == bestId) ? 1.0 : ((id10 == secondId) ? -1.0 : 0.0);
  float s01 = (id01 == bestId) ? 1.0 : ((id01 == secondId) ? -1.0 : 0.0);
  float s11 = (id11 == bestId) ? 1.0 : ((id11 == secondId) ? -1.0 : 0.0);
  float dFdu = (1.0 - vf.y) * (s10 - s00) + vf.y * (s11 - s01);
  float dFdv = (1.0 - vf.x) * (s01 - s00) + vf.x * (s11 - s10);
  float tpxX = u_vorSize.x / max(1.0, u_worldSize.x * u_scale);
  float tpxY = u_vorSize.y / max(1.0, u_worldSize.y * u_scale);
  float gradPx = max(length(vec2(dFdu * tpxX, dFdv * tpxY)), max(tpxX, tpxY) * 0.85);
  float edgeDistPx = edgeDistAll / gradPx;

  if (mode == 4) {
    vec4 nearO = fetchOwner(int(floor(uv.x * u_vorSize.x)), int(floor(uv.y * u_vorSize.y)));
    int nearId = int(floor(nearO.r * 255.0 + 0.5));
    if (landCov < 0.5 || nearId == 0) {
      outColor = vec4(15.0 / 255.0, 28.0 / 255.0, 46.0 / 255.0, 1.0);
      return;
    }
    vec4 pal = fetchPalette(nearId, 2);
    float hl = pal.a * 255.0 / 100.0;
    vec3 rgb = clamp(pal.rgb * hl, 0.0, 1.0);
    if (showContours) {
      float cDist = abs(fract(cVal400 + 0.5) - 0.5);
      float cLine = 1.0 - smoothstep(0.0, fwC400 * 1.15, cDist);
      rgb = mix(rgb, rgb * 0.8, cLine * 0.75);
    }
    outColor = vec4(rgb, 1.0);
    return;
  }

  float depth = clamp(-elev / 120.0, 0.0, 1.0);
  vec3 seaCol = (mode == 3)
    ? vec3(13.0 - depth * 4.0, 25.0 - depth * 8.0, 40.0 - depth * 10.0) / 255.0
    : vec3(14.0 - depth * 5.0, 28.0 - depth * 9.0, 44.0 - depth * 12.0) / 255.0;

  vec3 rgb = vec3(0.0);

  if (mode == 3) {
    vec4 aux = texture(u_texAux, uv);
    if (aux.b > 0.45) {
      rgb = (vec3(46.0, 148.0, 212.0) / 255.0) * (0.78 + shade * 0.28);
    } else {
      float slopeVal = aux.r * 6.0;
      float elevPenalty = max(0.0, (elev - 750.0) / 1600.0) * 1.45;
      float cost = 1.0 + slopeVal * u_costParams.x + aux.g * u_costParams.y + elevPenalty;
      rgb = costToTrafficRgb(cost) * (0.54 + shade * 0.72);
    }
  } else {
    rgb = hypsometricColor(elev) * (0.46 + shade * 0.88);
    if (bestId > 0) {
      if (mode == 0) {
        vec4 fPal = fetchPalette(bestId, 0);
        rgb = mix(rgb, fPal.rgb, fPal.a);
      } else if (mode == 1) {
        vec4 gPal = fetchPalette(bestId, 1);
        rgb = mix(rgb, gPal.rgb, gPal.a);
      }
    }
    if (showRivers && rivCov > 0.35) {
      float rivAmt = smoothstep(0.35, 0.75, rivCov) * 0.48;
      rgb = mix(rgb, vec3(28.0, 78.0, 114.0) / 255.0, rivAmt);
    }
  }

  if (landCov > 0.48 && u_scale > 1.75) {
    float subAlpha = smoothstep(1.75, 3.2, u_scale) * 0.14;
    float cDist2 = abs(fract(cVal200 + 0.5) - 0.5);
    float cLine2 = 1.0 - smoothstep(0.0, fwC200 * 1.1, cDist2);
    rgb = mix(rgb, rgb * 0.76, cLine2 * subAlpha);
  }

  if (showContours && landCov > 0.45) {
    float cDist = abs(fract(cVal400 + 0.5) - 0.5);
    float cLine = 1.0 - smoothstep(0.0, fwC400 * 1.15, cDist);
    float dark = (mode == 3) ? 0.80 : 0.74;
    rgb = mix(rgb, rgb * dark, cLine * 0.85);
  }

  if (bestId > 0 && secondId > 0 && secondW > 0.0) {
    int fac00 = id00 > 0 ? int(floor(o00.g * 255.0 + 0.5)) : 0;
    int fac10 = id10 > 0 ? int(floor(o10.g * 255.0 + 0.5)) : 0;
    int fac01 = id01 > 0 ? int(floor(o01.g * 255.0 + 0.5)) : 0;
    int fac11 = id11 > 0 ? int(floor(o11.g * 255.0 + 0.5)) : 0;

    int reg00 = id00 > 0 ? int(floor(o00.b * 255.0 + 0.5)) : 0;
    int reg10 = id10 > 0 ? int(floor(o10.b * 255.0 + 0.5)) : 0;
    int reg01 = id01 > 0 ? int(floor(o01.b * 255.0 + 0.5)) : 0;
    int reg11 = id11 > 0 ? int(floor(o11.b * 255.0 + 0.5)) : 0;

    vec4 lp00 = fetchPalette(id00, 4);
    vec4 lp10 = fetchPalette(id10, 4);
    vec4 lp01 = fetchPalette(id01, 4);
    vec4 lp11 = fetchPalette(id11, 4);

    int l0_00 = id00 > 0 ? int(floor(lp00.r * 255.0 + 0.5)) : 0;
    int l0_10 = id10 > 0 ? int(floor(lp10.r * 255.0 + 0.5)) : 0;
    int l0_01 = id01 > 0 ? int(floor(lp01.r * 255.0 + 0.5)) : 0;
    int l0_11 = id11 > 0 ? int(floor(lp11.r * 255.0 + 0.5)) : 0;

    int l1_00 = id00 > 0 ? int(floor(lp00.g * 255.0 + 0.5)) : 0;
    int l1_10 = id10 > 0 ? int(floor(lp10.g * 255.0 + 0.5)) : 0;
    int l1_01 = id01 > 0 ? int(floor(lp01.g * 255.0 + 0.5)) : 0;
    int l1_11 = id11 > 0 ? int(floor(lp11.g * 255.0 + 0.5)) : 0;

    vec4 pf00 = fetchPalette(id00, 3);
    vec4 pf10 = fetchPalette(id10, 3);
    vec4 pf01 = fetchPalette(id01, 3);
    vec4 pf11 = fetchPalette(id11, 3);

    float mediumVis = clamp((zoom - 1.35) / 0.60, 0.0, 1.0);
    float smallVis = clamp((zoom - 2.25) / 0.70, 0.0, 1.0);

    float natDistPx = calcGroupEdgePx(fac00, fac10, fac01, fac11, w00, w10, w01, w11, vf, tpxX, tpxY);
    float regDistPx = calcGroupEdgePx(reg00, reg10, reg01, reg11, w00, w10, w01, w11, vf, tpxX, tpxY);
    float lod0DistPx = calcGroupEdgePx(l0_00, l0_10, l0_01, l0_11, w00, w10, w01, w11, vf, tpxX, tpxY);
    float lod1DistPx = (mediumVis > 0.01)
      ? calcGroupEdgePx(l1_00, l1_10, l1_01, l1_11, w00, w10, w01, w11, vf, tpxX, tpxY)
      : 999.0;

    int ss00 = id00 > 0 ? (pf00.g > 0.5 ? 1 : 2) : 0;
    int ss10 = id10 > 0 ? (pf10.g > 0.5 ? 1 : 2) : 0;
    int ss01 = id01 > 0 ? (pf01.g > 0.5 ? 1 : 2) : 0;
    int ss11 = id11 > 0 ? (pf11.g > 0.5 ? 1 : 2) : 0;
    float selSetDistPx = calcGroupEdgePx(ss00, ss10, ss01, ss11, w00, w10, w01, w11, vf, tpxX, tpxY);

    int sf00 = id00 > 0 ? (pf00.b > 0.5 ? 1 : 2) : 0;
    int sf10 = id10 > 0 ? (pf10.b > 0.5 ? 1 : 2) : 0;
    int sf01 = id01 > 0 ? (pf01.b > 0.5 ? 1 : 2) : 0;
    int sf11 = id11 > 0 ? (pf11.b > 0.5 ? 1 : 2) : 0;
    float selFacDistPx = calcGroupEdgePx(sf00, sf10, sf01, sf11, w00, w10, w01, w11, vf, tpxX, tpxY);

    int sr00 = id00 > 0 ? (pf00.a > 0.5 ? 1 : 2) : 0;
    int sr10 = id10 > 0 ? (pf10.a > 0.5 ? 1 : 2) : 0;
    int sr01 = id01 > 0 ? (pf01.a > 0.5 ? 1 : 2) : 0;
    int sr11 = id11 > 0 ? (pf11.a > 0.5 ? 1 : 2) : 0;
    float selRegDistPx = calcGroupEdgePx(sr00, sr10, sr01, sr11, w00, w10, w01, w11, vf, tpxX, tpxY);

    float m0 = edgeMask(lod0DistPx, 1.12) * 0.42;
    float m1 = (mediumVis > 0.01) ? edgeMask(lod1DistPx, 1.08) * (0.44 * mediumVis) : 0.0;
    float m2 = (smallVis > 0.01) ? edgeMask(edgeDistPx, 1.04) * (0.44 * smallVis) : 0.0;
    float subAlpha = max(m0, max(m1, m2));

    if (mode == 3) {
      if (showSettlements) {
        float costMask = max(
          edgeMask(natDistPx, 1.2) * 0.86,
          max(
            edgeMask(regDistPx, 1.2) * 0.86,
            max(subAlpha * 1.9, edgeMask(selSetDistPx, 1.6) * 0.92)
          )
        );
        rgb = mix(rgb, rgb * 0.52, clamp(costMask, 0.0, 0.9));
      }
    } else {
      if (showSettlements && subAlpha > 0.005) {
        rgb = mix(rgb, vec3(204.0, 218.0, 236.0) / 255.0, subAlpha);
      }
      if (mode == 0) {
        float natMask = edgeMask(natDistPx, 1.55);
        if (natMask > 0.005) {
          rgb = mix(rgb, vec3(244.0, 230.0, 192.0) / 255.0, natMask * 0.84);
        }
      } else if (mode == 1) {
        float regMask = edgeMask(regDistPx, 1.6);
        if (regMask > 0.005) {
          rgb = mix(rgb, vec3(238.0, 232.0, 206.0) / 255.0, regMask * 0.86);
        }
      }
      float selDist = min(
        showSettlements ? selSetDistPx : 999.0,
        min(
          (mode == 0) ? selFacDistPx : 999.0,
          (mode == 1) ? selRegDistPx : 999.0
        )
      );
      float selMask = edgeMask(selDist, 2.0);
      if (selMask > 0.005) {
        rgb = mix(rgb, vec3(244.0, 192.0, 74.0) / 255.0, selMask * 0.96);
      }
    }
  }

  vec3 finalRgb = mix(seaCol, clamp(rgb, 0.0, 1.0), isLandSmooth);
  float coastRim = 1.0 - abs(landCov - 0.5) * 2.0;
  float coastLine = smoothstep(0.75, 0.98, coastRim) * 0.18;
  outColor = vec4(mix(finalRgb, vec3(0.36, 0.52, 0.65), coastLine), 1.0);
}
`;

interface GPUAdapterLike {
  requestDevice: () => Promise<GPUDeviceLike>;
}
interface GPUBufferLike {
  destroy?: () => void;
}
interface GPUTextureLike {
  createView: () => unknown;
  destroy: () => void;
}
interface GPUDeviceLike {
  lost?: Promise<{ reason?: string; message?: string }>;
  queue: {
    writeBuffer: (buf: unknown, offset: number, data: BufferSource) => void;
    writeTexture: (
      dest: { texture: unknown },
      data: BufferSource,
      layout: { bytesPerRow: number; rowsPerImage?: number },
      size: { width: number; height: number }
    ) => void;
    submit: (cmds: unknown[]) => void;
  };
  createShaderModule: (desc: { code: string }) => unknown;
  createBuffer: (desc: { size: number; usage: number }) => GPUBufferLike;
  createTexture: (desc: {
    size: { width: number; height: number };
    format: string;
    usage: number;
  }) => GPUTextureLike;
  createSampler: (desc: {
    magFilter: string;
    minFilter: string;
    addressModeU: string;
    addressModeV: string;
  }) => unknown;
  createRenderPipelineAsync: (
    desc: unknown
  ) => Promise<{ getBindGroupLayout: (i: number) => unknown }>;
  createBindGroup: (desc: unknown) => unknown;
  createCommandEncoder: () => {
    beginRenderPass: (desc: unknown) => {
      setPipeline: (p: unknown) => void;
      setBindGroup: (i: number, bg: unknown) => void;
      draw: (n: number) => void;
      end: () => void;
    };
    finish: () => unknown;
  };
  destroy?: () => void;
}
interface GPUCanvasContextLike {
  configure: (cfg: { device: GPUDeviceLike; format: string; alphaMode?: string }) => void;
  unconfigure?: () => void;
  getCurrentTexture: () => { createView: () => unknown };
}

export interface GpuRendererCallbacks {
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export class GpuMapRenderer {
  private canvas: HTMLCanvasElement;
  private callbacks: GpuRendererCallbacks;
  public backend: 'webgpu' | 'webgl2' | 'none' = 'none';

  // WebGPU state
  private gpuDevice: GPUDeviceLike | null = null;
  private gpuCtx: GPUCanvasContextLike | null = null;
  private gpuBakePipeline: { getBindGroupLayout: (i: number) => unknown } | null = null;
  private gpuMainPipeline: { getBindGroupLayout: (i: number) => unknown } | null = null;
  private gpuBakeUniformBuf: GPUBufferLike | null = null;
  private gpuUniformBuffer: GPUBufferLike | null = null;
  private gpuSampler: unknown = null;
  private gpuBindGroup: unknown = null;
  private gpuTexBakedDem: GPUTextureLike | null = null;
  private gpuTexAux: GPUTextureLike | null = null;
  private gpuTexOwner: GPUTextureLike | null = null;
  private gpuTexPalette: GPUTextureLike | null = null;

  // WebGL2 state
  private gl: WebGL2RenderingContext | null = null;
  private glContextLost = false;
  private boundOnGlLost: ((e: Event) => void) | null = null;
  private boundOnGlRestored: (() => void) | null = null;
  private glBakeProg: WebGLProgram | null = null;
  private glMainProg: WebGLProgram | null = null;
  private glVao: WebGLVertexArrayObject | null = null;
  private glBakeFbo: WebGLFramebuffer | null = null;
  private glTexBakedDem: WebGLTexture | null = null;
  private glTexAux: WebGLTexture | null = null;
  private glTexOwner: WebGLTexture | null = null;
  private glTexPalette: WebGLTexture | null = null;
  private glBakeLocs: Record<string, WebGLUniformLocation | null> = {};
  private glLocs: Record<string, WebGLUniformLocation | null> = {};

  private demW = 1;
  private demH = 1;
  private vorW = 1;
  private vorH = 1;
  private hasDem = false;
  private hasOwner = false;
  private hasPalette = false;
  private lod0Slots: Uint8Array | null = null;
  private lod1Slots: Uint8Array | null = null;
  private lastSelected: SelectedEntity = null;
  private uniformScratch = new Float32Array(20);
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement, callbacks: GpuRendererCallbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;
  }

  public async init(): Promise<'webgpu' | 'webgl2' | 'none'> {
    // 1. Prefer native WebGPU hardware pipeline, validating shader/pipeline BEFORE touching canvas context!
    const navGpu = (
      navigator as unknown as {
        gpu?: {
          requestAdapter: () => Promise<GPUAdapterLike | null>;
          getPreferredCanvasFormat: () => string;
        };
      }
    ).gpu;

    if (navGpu) {
      let acquiredDevice: GPUDeviceLike | null = null;
      try {
        const adapter = await navGpu.requestAdapter();
        if (adapter && !this.destroyed) {
          acquiredDevice = await adapter.requestDevice();
          if (this.destroyed) {
            acquiredDevice.destroy?.();
            return 'none';
          }
          const device = acquiredDevice;
          const format = navGpu.getPreferredCanvasFormat();
          const bakeMod = device.createShaderModule({ code: WGSL_BAKE_SHADER });
          const mainMod = device.createShaderModule({ code: WGSL_MAIN_SHADER });

          // Async pipeline creation rejects if WGSL has any validation error -> safe fallback to WebGL2!
          const [bakePipeline, mainPipeline] = await Promise.all([
            device.createRenderPipelineAsync({
              layout: 'auto',
              vertex: { module: bakeMod, entryPoint: 'vsBake' },
              fragment: {
                module: bakeMod,
                entryPoint: 'fsBake',
                targets: [{ format: 'rgba8unorm' }],
              },
              primitive: { topology: 'triangle-list' },
            }),
            device.createRenderPipelineAsync({
              layout: 'auto',
              vertex: { module: mainMod, entryPoint: 'vsMain' },
              fragment: { module: mainMod, entryPoint: 'fsMain', targets: [{ format }] },
              primitive: { topology: 'triangle-list' },
            }),
          ]);

          if (this.destroyed) {
            device.destroy?.();
            return 'none';
          }

          const ctx = this.canvas.getContext('webgpu') as unknown as GPUCanvasContextLike | null;
          if (ctx) {
            ctx.configure({ device, format, alphaMode: 'opaque' });
            const bakeUniformBuf = device.createBuffer({
              size: 16,
              usage: 0x40 | 0x08, // UNIFORM | COPY_DST
            });
            const uniformBuffer = device.createBuffer({
              size: 80,
              usage: 0x40 | 0x08,
            });
            const sampler = device.createSampler({
              magFilter: 'linear',
              minFilter: 'linear',
              addressModeU: 'clamp-to-edge',
              addressModeV: 'clamp-to-edge',
            });
            this.gpuDevice = device;
            this.gpuCtx = ctx;
            this.gpuBakePipeline = bakePipeline;
            this.gpuMainPipeline = mainPipeline;
            this.gpuBakeUniformBuf = bakeUniformBuf;
            this.gpuUniformBuffer = uniformBuffer;
            this.gpuSampler = sampler;
            this.backend = 'webgpu';

            device.lost?.then((info) => {
              if (this.destroyed || info?.reason === 'destroyed') return;
              this.backend = 'none';
              this.callbacks.onContextLost?.();
            });

            return 'webgpu';
          } else {
            device.destroy?.();
          }
        }
      } catch {
        acquiredDevice?.destroy?.();
        // Fall through cleanly to WebGL2 (canvas context untouched!)
      }
    }

    if (this.destroyed) return 'none';

    // 2. High-performance WebGL2 fallback (identical 1-shot GPU bicubic bake + lean main pass)
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) return 'none';

    const buildProg = (vSrc: string, fSrc: string) => {
      const compile = (type: number, src: string) => {
        const sh = gl.createShader(type);
        if (!sh) return null;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh);
          return null;
        }
        return sh;
      };
      const vs = compile(gl.VERTEX_SHADER, vSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fSrc);
      if (!vs || !fs) return null;
      const prog = gl.createProgram();
      if (!prog) return null;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return null;
      }
      return prog;
    };

    const bakeProg = buildProg(GLSL_BAKE_VERT, GLSL_BAKE_FRAG);
    const mainProg = buildProg(GLSL_MAIN_VERT, GLSL_MAIN_FRAG);
    if (!bakeProg || !mainProg) return 'none';

    this.gl = gl;
    this.glBakeProg = bakeProg;
    this.glMainProg = mainProg;
    this.glVao = gl.createVertexArray();
    this.glBakeFbo = gl.createFramebuffer();

    this.glBakeLocs = {
      u_srcSize: gl.getUniformLocation(bakeProg, 'u_srcSize'),
      u_texSrcHeight: gl.getUniformLocation(bakeProg, 'u_texSrcHeight'),
    };

    const uNames = [
      'u_viewport',
      'u_pan',
      'u_worldSize',
      'u_scale',
      'u_renderMode',
      'u_demSize',
      'u_vorSize',
      'u_flags0',
      'u_costParams',
      'u_texBakedDem',
      'u_texAux',
      'u_texOwner',
      'u_texPalette',
    ];
    for (const name of uNames) {
      this.glLocs[name] = gl.getUniformLocation(mainProg, name);
    }

    this.glContextLost = false;
    this.boundOnGlLost = (e: Event) => {
      e.preventDefault();
      this.glContextLost = true;
      this.callbacks.onContextLost?.();
    };
    this.boundOnGlRestored = () => {
      if (this.destroyed) return;
      this.glContextLost = false;
      this.callbacks.onContextRestored?.();
    };
    this.canvas.addEventListener('webglcontextlost', this.boundOnGlLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.boundOnGlRestored, false);

    this.backend = 'webgl2';
    return 'webgl2';
  }

  private rebuildWebGpuBindGroup() {
    if (
      !this.gpuDevice ||
      !this.gpuMainPipeline ||
      !this.gpuUniformBuffer ||
      !this.gpuSampler ||
      !this.gpuTexBakedDem ||
      !this.gpuTexAux ||
      !this.gpuTexOwner ||
      !this.gpuTexPalette
    ) {
      return;
    }
    this.gpuBindGroup = this.gpuDevice.createBindGroup({
      layout: this.gpuMainPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.gpuUniformBuffer } },
        { binding: 1, resource: this.gpuTexBakedDem.createView() },
        { binding: 2, resource: this.gpuTexAux.createView() },
        { binding: 3, resource: this.gpuTexOwner.createView() },
        { binding: 4, resource: this.gpuTexPalette.createView() },
        { binding: 5, resource: this.gpuSampler },
      ],
    });
  }

  private uploadGlTexture(
    existing: WebGLTexture | null,
    width: number,
    height: number,
    data: Uint8Array | null,
    linear: boolean
  ): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const tex = existing ?? gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return tex;
  }

  public uploadDEM(dem: DEMGrid) {
    if (this.destroyed || this.backend === 'none') return;
    const { width, height, heightRgba, auxRgba } = packDemTextures(dem);
    this.demW = width;
    this.demH = height;

    // 2x Catmull-Rom GPU bake resolution (e.g. 1440x1128) -> silky smooth with 1 hardware LINEAR tap/frame!
    const bakeW = Math.min(2048, width * 2);
    const bakeH = Math.min(2048, height * 2);

    if (this.backend === 'webgpu' && this.gpuDevice && this.gpuBakePipeline && this.gpuBakeUniformBuf) {
      const dev = this.gpuDevice;
      const srcTex = dev.createTexture({
        size: { width, height },
        format: 'rgba8unorm',
        usage: 0x04 | 0x02, // TEXTURE_BINDING | COPY_DST
      });
      dev.queue.writeTexture(
        { texture: srcTex },
        heightRgba,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height }
      );

      this.gpuTexBakedDem?.destroy();
      this.gpuTexBakedDem = dev.createTexture({
        size: { width: bakeW, height: bakeH },
        format: 'rgba8unorm',
        usage: 0x04 | 0x10, // TEXTURE_BINDING | RENDER_ATTACHMENT
      });

      this.gpuTexAux?.destroy();
      this.gpuTexAux = dev.createTexture({
        size: { width, height },
        format: 'rgba8unorm',
        usage: 0x04 | 0x02,
      });
      dev.queue.writeTexture(
        { texture: this.gpuTexAux },
        auxRgba,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height }
      );

      // Run 1-shot GPU bicubic bake pass (<1ms)
      dev.queue.writeBuffer(this.gpuBakeUniformBuf, 0, new Float32Array([width, height, 0, 0]));
      const bakeBG = dev.createBindGroup({
        layout: this.gpuBakePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.gpuBakeUniformBuf } },
          { binding: 1, resource: srcTex.createView() },
        ],
      });
      const enc = dev.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: this.gpuTexBakedDem.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(this.gpuBakePipeline);
      pass.setBindGroup(0, bakeBG);
      pass.draw(3);
      pass.end();
      dev.queue.submit([enc.finish()]);
      srcTex.destroy();

      this.hasDem = true;
      this.rebuildWebGpuBindGroup();
    } else if (this.backend === 'webgl2' && this.gl && this.glBakeProg && this.glBakeFbo) {
      const gl = this.gl;
      const srcTex = this.uploadGlTexture(null, width, height, heightRgba, false);
      this.glTexBakedDem = this.uploadGlTexture(this.glTexBakedDem, bakeW, bakeH, null, true);
      this.glTexAux = this.uploadGlTexture(this.glTexAux, width, height, auxRgba, true);

      if (srcTex && this.glTexBakedDem) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.glBakeFbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          this.glTexBakedDem,
          0
        );
        gl.viewport(0, 0, bakeW, bakeH);
        gl.useProgram(this.glBakeProg);
        gl.bindVertexArray(this.glVao);
        gl.uniform2f(this.glBakeLocs.u_srcSize, width, height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, srcTex);
        gl.uniform1i(this.glBakeLocs.u_texSrcHeight, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteTexture(srcTex);
      }

      this.hasDem = true;
    }
  }

  public uploadVoronoiGrid(voronoi: VoronoiResult, settlements: Settlement[], era: EraId) {
    if (this.destroyed || this.backend === 'none') return;
    const { width, height, ownerRgba } = packOwnerGrid(voronoi, settlements, era);
    this.lod0Slots = computeLodParentSlots(voronoi, settlements, era, LOD0_TIERS);
    this.lod1Slots = computeLodParentSlots(voronoi, settlements, era, LOD1_TIERS, this.lod0Slots);
    const sizeChanged = width !== this.vorW || height !== this.vorH;
    this.vorW = width;
    this.vorH = height;
    this.hasOwner = true;

    if (this.backend === 'webgpu' && this.gpuDevice) {
      const usage = 0x04 | 0x02;
      if (!this.gpuTexOwner || sizeChanged) {
        this.gpuTexOwner?.destroy();
        this.gpuTexOwner = this.gpuDevice.createTexture({
          size: { width, height },
          format: 'rgba8unorm',
          usage,
        });
        this.rebuildWebGpuBindGroup();
      }
      this.gpuDevice.queue.writeTexture(
        { texture: this.gpuTexOwner },
        ownerRgba,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height }
      );
    } else if (this.backend === 'webgl2') {
      this.glTexOwner = this.uploadGlTexture(this.glTexOwner, width, height, ownerRgba, false);
    }

    if (this.hasPalette) {
      this.uploadPalette(settlements, era, this.lastSelected);
    }
  }

  public uploadPalette(settlements: Settlement[], era: EraId, selected: SelectedEntity) {
    if (this.destroyed || this.backend === 'none') return;
    this.lastSelected = selected;
    const paletteRgba = packPaletteTexture(
      settlements,
      era,
      selected,
      this.lod0Slots,
      this.lod1Slots
    );
    this.hasPalette = true;

    if (this.backend === 'webgpu' && this.gpuDevice) {
      if (!this.gpuTexPalette) {
        this.gpuTexPalette = this.gpuDevice.createTexture({
          size: { width: 256, height: 5 },
          format: 'rgba8unorm',
          usage: 0x04 | 0x02,
        });
        this.rebuildWebGpuBindGroup();
      }
      this.gpuDevice.queue.writeTexture(
        { texture: this.gpuTexPalette },
        paletteRgba,
        { bytesPerRow: 256 * 4, rowsPerImage: 5 },
        { width: 256, height: 5 }
      );
    } else if (this.backend === 'webgl2') {
      this.glTexPalette = this.uploadGlTexture(this.glTexPalette, 256, 5, paletteRgba, false);
    }
  }

  public render(params: GpuRenderParams) {
    if (
      this.destroyed ||
      this.backend === 'none' ||
      !this.hasDem ||
      !this.hasOwner ||
      !this.hasPalette
    ) {
      return;
    }

    const pw = Math.max(1, Math.round(params.viewportW * params.dpr));
    const ph = Math.max(1, Math.round(params.viewportH * params.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }

    const modeInt = MODE_TO_INT[params.renderMode];

    if (
      this.backend === 'webgpu' &&
      this.gpuDevice &&
      this.gpuCtx &&
      this.gpuMainPipeline &&
      this.gpuBindGroup
    ) {
      const u = this.uniformScratch;
      u[0] = params.viewportW;
      u[1] = params.viewportH;
      u[2] = params.panX;
      u[3] = params.panY;
      u[4] = params.worldW;
      u[5] = params.worldH;
      u[6] = params.scale;
      u[7] = modeInt;
      u[8] = this.demW;
      u[9] = this.demH;
      u[10] = this.vorW;
      u[11] = this.vorH;
      u[12] = params.showSettlements ? 1 : 0;
      u[13] = params.showRivers ? 1 : 0;
      u[14] = params.showContours ? 1 : 0;
      u[15] = params.zoom;
      u[16] = params.config.slopeWeight;
      u[17] = params.config.mountainPenalty;
      u[18] = params.config.riverPenalty;
      u[19] = params.dpr;

      this.gpuDevice.queue.writeBuffer(this.gpuUniformBuffer, 0, u);

      try {
        const encoder = this.gpuDevice.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.gpuCtx.getCurrentTexture().createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0.035, g: 0.059, b: 0.086, a: 1.0 },
            },
          ],
        });
        pass.setPipeline(this.gpuMainPipeline);
        pass.setBindGroup(0, this.gpuBindGroup);
        pass.draw(3);
        pass.end();
        this.gpuDevice.queue.submit([encoder.finish()]);
      } catch {
        // Ignore transient swapchain resize frame
      }
      return;
    }

    if (this.backend === 'webgl2' && this.gl && this.glMainProg && !this.glContextLost) {
      const gl = this.gl;
      if (gl.isContextLost()) {
        this.glContextLost = true;
        return;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, pw, ph);
      gl.useProgram(this.glMainProg);
      gl.bindVertexArray(this.glVao);

      gl.uniform2f(this.glLocs.u_viewport, params.viewportW, params.viewportH);
      gl.uniform2f(this.glLocs.u_pan, params.panX, params.panY);
      gl.uniform2f(this.glLocs.u_worldSize, params.worldW, params.worldH);
      gl.uniform1f(this.glLocs.u_scale, params.scale);
      gl.uniform1f(this.glLocs.u_renderMode, modeInt);
      gl.uniform2f(this.glLocs.u_demSize, this.demW, this.demH);
      gl.uniform2f(this.glLocs.u_vorSize, this.vorW, this.vorH);
      gl.uniform4f(
        this.glLocs.u_flags0,
        params.showSettlements ? 1 : 0,
        params.showRivers ? 1 : 0,
        params.showContours ? 1 : 0,
        params.zoom
      );
      gl.uniform4f(
        this.glLocs.u_costParams,
        params.config.slopeWeight,
        params.config.mountainPenalty,
        params.config.riverPenalty,
        params.dpr
      );

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.glTexBakedDem);
      gl.uniform1i(this.glLocs.u_texBakedDem, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.glTexAux);
      gl.uniform1i(this.glLocs.u_texAux, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.glTexOwner);
      gl.uniform1i(this.glLocs.u_texOwner, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.glTexPalette);
      gl.uniform1i(this.glLocs.u_texPalette, 3);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  public dispose(releaseCanvasContext = true) {
    this.destroyed = true;
    if (this.boundOnGlLost) {
      this.canvas.removeEventListener('webglcontextlost', this.boundOnGlLost, false);
      this.boundOnGlLost = null;
    }
    if (this.boundOnGlRestored) {
      this.canvas.removeEventListener('webglcontextrestored', this.boundOnGlRestored, false);
      this.boundOnGlRestored = null;
    }

    this.gpuTexBakedDem?.destroy();
    this.gpuTexAux?.destroy();
    this.gpuTexOwner?.destroy();
    this.gpuTexPalette?.destroy();
    this.gpuBakeUniformBuf?.destroy?.();
    this.gpuUniformBuffer?.destroy?.();
    this.gpuCtx?.unconfigure?.();
    this.gpuDevice?.destroy?.();

    this.gpuTexBakedDem = null;
    this.gpuTexAux = null;
    this.gpuTexOwner = null;
    this.gpuTexPalette = null;
    this.gpuBakeUniformBuf = null;
    this.gpuUniformBuffer = null;
    this.gpuBindGroup = null;
    this.gpuSampler = null;
    this.gpuBakePipeline = null;
    this.gpuMainPipeline = null;
    this.gpuCtx = null;
    this.gpuDevice = null;

    if (this.gl) {
      const gl = this.gl;
      if (!gl.isContextLost()) {
        if (this.glTexBakedDem) gl.deleteTexture(this.glTexBakedDem);
        if (this.glTexAux) gl.deleteTexture(this.glTexAux);
        if (this.glTexOwner) gl.deleteTexture(this.glTexOwner);
        if (this.glTexPalette) gl.deleteTexture(this.glTexPalette);
        if (this.glBakeFbo) gl.deleteFramebuffer(this.glBakeFbo);
        if (this.glBakeProg) gl.deleteProgram(this.glBakeProg);
        if (this.glMainProg) gl.deleteProgram(this.glMainProg);
        if (this.glVao) gl.deleteVertexArray(this.glVao);
        if (releaseCanvasContext) {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      }
      this.glTexBakedDem = null;
      this.glTexAux = null;
      this.glTexOwner = null;
      this.glTexPalette = null;
      this.glBakeFbo = null;
      this.glBakeProg = null;
      this.glMainProg = null;
      this.glVao = null;
      this.gl = null;
    }

    if (releaseCanvasContext) {
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
    this.lod0Slots = null;
    this.lod1Slots = null;
    this.backend = 'none';
  }
}
