import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, Minus, Mountain, Plus } from 'lucide-react';
import {
  CHINA_BOUNDS,
  FACTIONS,
  GEO_REGIONS,
  getSettlementGeoRegionId,
  MARSH_ZONES,
  MOUNTAIN_RIDGES,
} from '../data/warringStatesData';
import { getActiveRivers, getCoastlinePoints, lonLatToGrid } from '../engine/demGenerator';
import {
  Chokepoint,
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  LayerVisibility,
  MapRenderMode,
  RouteEdge,
  SelectedEntity,
  Settlement,
  ToolMode,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

export interface CameraTarget {
  lon: number;
  lat: number;
  zoom: number;
  nonce: number;
}

interface MapCanvasProps {
  dem: DEMGrid;
  voronoi: VoronoiResult;
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  routePaths: Record<string, [number, number][]>;
  era: EraId;
  config: VoronoiConfig;
  layers: LayerVisibility;
  renderMode: MapRenderMode;
  toolMode: ToolMode;
  selected: SelectedEntity;
  cameraTarget: CameraTarget | null;
  onSelect: (entity: SelectedEntity) => void;
  onMoveSettlement: (id: string, lon: number, lat: number) => void;
  onMoveChokepoint: (id: string, lon: number, lat: number) => void;
  onAddSettlement: (lon: number, lat: number) => void;
  onAddChokepoint: (lon: number, lat: number) => void;
  onToggleRoute: (fromId: string, toId: string) => void;
}

// Logical SVG/Canvas coordinate space (matches China aspect ~1.22:1)
const WORLD_W = 1000;
const WORLD_H = 820;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerpColor(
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

// High-clarity cartographic hypsometric ramp highlighting China's Three-Step Staircase (西高东低)
function hypsometricColor(elev: number): [number, number, number] {
  if (elev < 0) return [11, 23, 38];
  const stops: [number, [number, number, number]][] = [
    [0, [34, 76, 62]],      // 东海/华北与江汉平原 (第三阶梯 <200m)
    [220, [62, 102, 70]],   // 盆地与冲积平原边缘
    [600, [118, 114, 72]],  // 丘陵与河谷过渡带
    [1150, [158, 118, 68]], // 黄土/山西/云贵高原 (第二阶梯)
    [1900, [168, 98, 64]],  // 秦岭/太行/大巴山脊
    [2800, [196, 178, 160]],// 川西高原/横断山脉 (第一阶梯边缘)
    [3800, [230, 226, 222]],// 高寒雪峰
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [e0, c0] = stops[i];
    const [e1, c1] = stops[i + 1];
    if (elev <= e1) {
      return lerpColor(c0, c1, (elev - e0) / (e1 - e0));
    }
  }
  return stops[stops.length - 1][1];
}

function costHeatmapColor(cost: number): [number, number, number] {
  if (cost > 500) return [11, 20, 32];
  const t = Math.max(0, Math.min(1, (cost - 1) / 11));
  if (t < 0.35) {
    const k = t / 0.35;
    return [
      Math.round(24 + k * 28),
      Math.round(48 + k * 74),
      Math.round(74 + k * 24),
    ];
  }
  if (t < 0.7) {
    const k = (t - 0.35) / 0.35;
    return [
      Math.round(52 + k * 158),
      Math.round(122 + k * 28),
      Math.round(98 - k * 64),
    ];
  }
  const k = (t - 0.7) / 0.3;
  return [
    Math.round(210 + k * 24),
    Math.round(150 - k * 88),
    Math.round(34 + k * 16),
  ];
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

export const MapCanvas: React.FC<MapCanvasProps> = ({
  dem,
  voronoi,
  settlements,
  chokepoints,
  routes,
  routePaths,
  era,
  config,
  layers,
  renderMode,
  toolMode,
  selected,
  cameraTarget,
  onSelect,
  onMoveSettlement,
  onMoveChokepoint,
  onAddSettlement,
  onAddChokepoint,
  onToggleRoute,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rasterCanvasRef = useRef<HTMLCanvasElement>(null);

  // Pan/zoom transform in container coordinates
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [connectStartId, setConnectStartId] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(true);
  const [profileLat, setProfileLat] = useState(31.0);
  const [hoverInfo, setHoverInfo] = useState<{
    lon: number;
    lat: number;
    elev: number;
    ownerName: string;
    regionName: string;
    cost: number;
  } | null>(null);

  const dragStateRef = useRef<{
    type: 'pan' | 'settlement' | 'chokepoint' | null;
    id?: string;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  }>({
    type: null,
    startClientX: 0,
    startClientY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
  });

  // Reset route-connect start when leaving connect mode
  useEffect(() => {
    if (toolMode !== 'connect_route') {
      setConnectStartId(null);
    }
  }, [toolMode]);

  // Smooth jump to camera bookmark / selected table row
  useEffect(() => {
    if (!cameraTarget || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const [wx, wy] = lonLatToWorld(cameraTarget.lon, cameraTarget.lat);
    const scale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H) * cameraTarget.zoom;
    const targetPanX = rect.width / 2 - wx * scale;
    const targetPanY = rect.height / 2 - wy * scale;
    setZoom(cameraTarget.zoom);
    setPan({ x: targetPanX, y: targetPanY });
  }, [cameraTarget]);

  // Center map cleanly on initial mount
  useEffect(() => {
    const centerView = () => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H) * 0.96;
      setZoom(0.96);
      setPan({
        x: (rect.width - WORLD_W * baseScale) / 2,
        y: (rect.height - WORLD_H * baseScale) / 2,
      });
    };
    centerView();
  }, []);

  const getBaseScale = () => {
    if (!containerRef.current) return 1;
    const rect = containerRef.current.getBoundingClientRect();
    return Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
  };

  const clientToWorld = (clientX: number, clientY: number): [number, number] => {
    if (!containerRef.current) return [0, 0];
    const rect = containerRef.current.getBoundingClientRect();
    const baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    const scale = baseScale * zoom;
    const wx = (clientX - rect.left - pan.x) / scale;
    const wy = (clientY - rect.top - pan.y) / scale;
    return [wx, wy];
  };

  // Paint the offscreen DEM + Voronoi raster into rasterCanvas (uses full 720x564 HD SRTM when available!)
  useEffect(() => {
    const canvas = rasterCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const useHD = Boolean(dem.hdVisual) && (renderMode === 'hybrid' || renderMode === 'dem');
    const visW = useHD ? dem.hdVisual!.width : dem.width;
    const visH = useHD ? dem.hdVisual!.height : dem.height;
    const vW = dem.width;
    const vH = dem.height;

    if (canvas.width !== visW || canvas.height !== visH) {
      canvas.width = visW;
      canvas.height = visH;
    }

    const img = ctx.createImageData(visW, visH);
    const data = img.data;

    const factionRgbByOwner = settlements.map((s) => hexToRgb(FACTIONS[s.factionByEra[era]].color));
    const factionIdByOwner = settlements.map((s) => s.factionByEra[era]);
    const geoRegionIdByOwner = settlements.map((s) => getSettlementGeoRegionId(s));
    const geoRegionRgbByOwner = geoRegionIdByOwner.map((gid) => hexToRgb(GEO_REGIONS[gid].color));
    const selectedOwnerIdx =
      selected?.kind === 'settlement'
        ? settlements.findIndex((s) => s.id === selected.id)
        : -1;

    const elevArr = useHD ? dem.hdVisual!.elevation : dem.elevation;
    const landArr = useHD ? dem.hdVisual!.isLand : dem.isLand;
    const shadeArr = useHD ? dem.hdVisual!.hillshade : dem.hillshade;
    const scaleX = vW / visW;
    const scaleY = vH / visH;

    for (let y = 0; y < visH; y++) {
      const vy = Math.min(vH - 1, Math.floor(y * scaleY));
      const vRow = vy * vW;
      const hRow = y * visW;

      for (let x = 0; x < visW; x++) {
        const idx = hRow + x;
        const p = idx * 4;
        const vx = Math.min(vW - 1, Math.floor(x * scaleX));
        const vIdx = vRow + vx;
        const isLand = landArr[idx] === 1;
        const owner = voronoi.ownerIndex[vIdx];

        if (renderMode === 'province_id') {
          if (!isLand || owner < 0) {
            data[p] = 15;
            data[p + 1] = 28;
            data[p + 2] = 46;
            data[p + 3] = 255;
          } else {
            const [r, g, b] = settlements[owner].provinceRgb;
            const highlight = owner === selectedOwnerIdx ? 1.24 : 1;
            data[p] = Math.min(255, Math.round(r * highlight));
            data[p + 1] = Math.min(255, Math.round(g * highlight));
            data[p + 2] = Math.min(255, Math.round(b * highlight));
            data[p + 3] = 255;
          }
          continue;
        }

        if (renderMode === 'cost') {
          const [r, g, b] = costHeatmapColor(voronoi.costField[vIdx]);
          const borderDim = (layers.settlements || layers.voronoiFill) && voronoi.borderMask[vIdx] ? 0.55 : 1;
          data[p] = Math.round(r * borderDim);
          data[p + 1] = Math.round(g * borderDim);
          data[p + 2] = Math.round(b * borderDim);
          data[p + 3] = 255;
          continue;
        }

        // Base DEM or Hybrid rendering (720x564 HD real SRTM!)
        if (!isLand) {
          // Subtle bathymetry shading from real underwater elevation
          const depth = Math.min(1, Math.max(0, -elevArr[idx] / 120));
          data[p] = Math.round(14 - depth * 5);
          data[p + 1] = Math.round(28 - depth * 9);
          data[p + 2] = Math.round(44 - depth * 12);
          data[p + 3] = 255;
          continue;
        }

        const elev = elevArr[idx];
        const shade = shadeArr[idx] / 255;
        let [r, g, b] = layers.dem ? hypsometricColor(elev) : [34, 44, 56];

        // Apply crisp Lambertian hillshade modulation
        if (layers.dem) {
          const shadeFactor = 0.46 + shade * 0.88;
          r *= shadeFactor;
          g *= shadeFactor;
          b *= shadeFactor;
        }

        // Contour elevation intervals (every 400m)
        if (layers.contours && x > 0 && y > 0) {
          const band = Math.floor(elev / 400);
          const bandL = Math.floor(elevArr[idx - 1] / 400);
          const bandU = Math.floor(elevArr[idx - visW] / 400);
          if (band !== bandL || band !== bandU) {
            r *= 0.72;
            g *= 0.72;
            b *= 0.72;
          }
        }

        // Blend Geographic Macro-Region Fill OR Faction Voronoi Fill in hybrid mode
        if (renderMode === 'hybrid' && owner >= 0) {
          if (layers.geoRegions) {
            const [gr, gg, gb] = geoRegionRgbByOwner[owner];
            const alpha = owner === selectedOwnerIdx ? 0.56 : 0.42;
            r = r * (1 - alpha) + gr * alpha;
            g = g * (1 - alpha) + gg * alpha;
            b = b * (1 - alpha) + gb * alpha;
          } else if (layers.voronoiFill) {
            const [fr, fg, fb] = factionRgbByOwner[owner];
            const alpha = owner === selectedOwnerIdx ? 0.52 : 0.34;
            r = r * (1 - alpha) + fr * alpha;
            g = g * (1 - alpha) + fg * alpha;
            b = b * (1 - alpha) + fb * alpha;
          }
        }

        // Subtle water/marsh tint on raster if rivers layer is enabled
        if (layers.rivers && dem.isRiver[vIdx]) {
          r = r * 0.52 + 28 * 0.48;
          g = g * 0.52 + 78 * 0.48;
          b = b * 0.52 + 114 * 0.48;
        }

        // Crisp 1-2px Macro-Region / National Borders vs City Territory Borders at HD resolution
        if (owner >= 0 && (layers.settlements || layers.voronoiFill || layers.geoRegions)) {
          const rightVx = Math.min(vW - 1, Math.floor((x + 1) * scaleX));
          const downVy = Math.min(vH - 1, Math.floor((y + 1) * scaleY));
          const leftVx = Math.max(0, Math.floor((x - 1) * scaleX));
          const upVy = Math.max(0, Math.floor((y - 1) * scaleY));

          const nR = voronoi.ownerIndex[vy * vW + rightVx];
          const nD = voronoi.ownerIndex[downVy * vW + vx];
          const nL = voronoi.ownerIndex[vy * vW + leftVx];
          const nU = voronoi.ownerIndex[upVy * vW + vx];

          const isDiff =
            (nR >= 0 && nR !== owner) ||
            (nD >= 0 && nD !== owner) ||
            (nL >= 0 && nL !== owner) ||
            (nU >= 0 && nU !== owner);

          if (isDiff) {
            const myFaction = factionIdByOwner[owner];
            const isNationalBorder =
              (nR >= 0 && nR !== owner && factionIdByOwner[nR] !== myFaction) ||
              (nD >= 0 && nD !== owner && factionIdByOwner[nD] !== myFaction) ||
              (nL >= 0 && nL !== owner && factionIdByOwner[nL] !== myFaction) ||
              (nU >= 0 && nU !== owner && factionIdByOwner[nU] !== myFaction);

            const myRegion = geoRegionIdByOwner[owner];
            const isGeoRegionBorder =
              (nR >= 0 && nR !== owner && geoRegionIdByOwner[nR] !== myRegion) ||
              (nD >= 0 && nD !== owner && geoRegionIdByOwner[nD] !== myRegion) ||
              (nL >= 0 && nL !== owner && geoRegionIdByOwner[nL] !== myRegion) ||
              (nU >= 0 && nU !== owner && geoRegionIdByOwner[nU] !== myRegion);

            const isSelectedBorder = layers.settlements && owner === selectedOwnerIdx;
            if (isSelectedBorder) {
              r = 240;
              g = 186;
              b = 68;
            } else if (isGeoRegionBorder && layers.geoRegions) {
              r = r * 0.2 + 238 * 0.8;
              g = g * 0.2 + 232 * 0.8;
              b = b * 0.2 + 206 * 0.8;
            } else if (isNationalBorder && layers.voronoiFill) {
              r = r * 0.22 + 242 * 0.78;
              g = g * 0.22 + 228 * 0.78;
              b = b * 0.22 + 190 * 0.78;
            } else if (layers.settlements) {
              r = r * 0.56 + 196 * 0.44;
              g = g * 0.56 + 212 * 0.44;
              b = b * 0.56 + 230 * 0.44;
            }
          }
        }

        data[p] = Math.max(0, Math.min(255, Math.round(r)));
        data[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
        data[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
        data[p + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
  }, [dem, voronoi, settlements, era, layers, renderMode, selected]);

  const settlementsById = useMemo(
    () => Object.fromEntries(settlements.map((s) => [s.id, s])),
    [settlements]
  );

  const activeRivers = useMemo(
    () => getActiveRivers(config.usePaleoGeography),
    [config.usePaleoGeography]
  );

  const coastPointsStr = useMemo(() => {
    const pts = getCoastlinePoints(config.usePaleoGeography);
    return pts.map(([lon, lat]) => lonLatToWorld(lon, lat).join(',')).join(' ');
  }, [config.usePaleoGeography]);

  // Compute the largest contiguous territory centroid for each active faction (Paradox/Total War style country labels)
  const factionLabels = useMemo(() => {
    const { width, height, ownerIndex } = voronoi;
    const total = width * height;
    const factionIds: FactionId[] = Object.keys(FACTIONS) as FactionId[];
    const factionIndexMap = new Map<FactionId, number>();
    factionIds.forEach((fid, idx) => factionIndexMap.set(fid, idx));

    const pixelFaction = new Int16Array(total);
    pixelFaction.fill(-1);
    for (let i = 0; i < total; i++) {
      const o = ownerIndex[i];
      if (o >= 0 && settlements[o]) {
        const fi = factionIndexMap.get(settlements[o].factionByEra[era]);
        if (fi !== undefined) pixelFaction[i] = fi;
      }
    }

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const bestByFaction = new Map<
      FactionId,
      { count: number; sumX: number; sumY: number; minX: number; maxX: number }
    >();

    for (let i = 0; i < total; i++) {
      const fi = pixelFaction[i];
      if (fi < 0 || visited[i]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      visited[i] = 1;

      let count = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = width;
      let maxX = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        count++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;

        const neighbors = [
          cx + 1 < width ? cur + 1 : -1,
          cx - 1 >= 0 ? cur - 1 : -1,
          cy + 1 < height ? cur + width : -1,
          cy - 1 >= 0 ? cur - width : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && !visited[n] && pixelFaction[n] === fi) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const fid = factionIds[fi];
      const existing = bestByFaction.get(fid);
      if (!existing || count > existing.count) {
        bestByFaction.set(fid, { count, sumX, sumY, minX, maxX });
      }
    }

    const results: {
      factionId: FactionId;
      name: string;
      x: number;
      y: number;
      fontSize: number;
      color: string;
    }[] = [];

    for (const [fid, comp] of bestByFaction.entries()) {
      if (comp.count < 40) continue;
      const gx = comp.sumX / comp.count;
      const gy = comp.sumY / comp.count;
      const wx = (gx / (width - 1)) * WORLD_W;
      const wy = (gy / (height - 1)) * WORLD_H;
      const spanPx = ((comp.maxX - comp.minX) / width) * WORLD_W;
      const sizeFromArea = Math.sqrt(comp.count) * 0.42;
      const fontSize = Math.max(13, Math.min(27, Math.min(sizeFromArea, spanPx * 0.32)));
      const info = FACTIONS[fid];
      results.push({
        factionId: fid,
        name: info.name,
        x: wx,
        y: wy,
        fontSize,
        color: info.textColor,
      });
    }

    return results;
  }, [voronoi, settlements, era]);

  // Sample West-to-East DEM elevation profile along selected latitude (uses full HD SRTM when loaded)
  const elevationProfile = useMemo(() => {
    const srcW = dem.hdVisual ? dem.hdVisual.width : dem.width;
    const srcH = dem.hdVisual ? dem.hdVisual.height : dem.height;
    const srcElev = dem.hdVisual ? dem.hdVisual.elevation : dem.elevation;
    const srcLand = dem.hdVisual ? dem.hdVisual.isLand : dem.isLand;

    const [, gy] = lonLatToGrid(110, profileLat, srcW, srcH, dem.bounds);
    const y = Math.max(0, Math.min(srcH - 1, Math.round(gy)));
    const samples: { lon: number; elev: number }[] = [];
    const step = Math.max(1, Math.floor(srcW / 180));
    let maxE = 1000;
    for (let x = 0; x < srcW; x += step) {
      const idx = y * srcW + x;
      const e = srcLand[idx] ? srcElev[idx] : 0;
      const lon =
        CHINA_BOUNDS.lonMin + (x / (srcW - 1)) * (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin);
      samples.push({ lon, elev: Math.max(0, e) });
      if (e > maxE) maxE = e;
    }
    const maxScale = Math.max(3200, Math.ceil(maxE / 500) * 500);
    return { samples, maxScale };
  }, [dem, profileLat]);

  // Compute largest contiguous territory centroid for each Geographic Macro-Region (地理区块)
  const geoRegionLabels = useMemo(() => {
    if (!layers.geoRegions) return [];
    const { width, height, ownerIndex } = voronoi;
    const total = width * height;
    const regionIds: GeoRegionId[] = Object.keys(GEO_REGIONS) as GeoRegionId[];
    const regionIndexMap = new Map<GeoRegionId, number>();
    regionIds.forEach((rid, idx) => regionIndexMap.set(rid, idx));

    const pixelRegion = new Int16Array(total);
    pixelRegion.fill(-1);
    for (let i = 0; i < total; i++) {
      const o = ownerIndex[i];
      if (o >= 0 && settlements[o]) {
        const ri = regionIndexMap.get(getSettlementGeoRegionId(settlements[o]));
        if (ri !== undefined) pixelRegion[i] = ri;
      }
    }

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const bestByRegion = new Map<
      GeoRegionId,
      { count: number; sumX: number; sumY: number; minX: number; maxX: number }
    >();

    for (let i = 0; i < total; i++) {
      const ri = pixelRegion[i];
      if (ri < 0 || visited[i]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      visited[i] = 1;

      let count = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = width;
      let maxX = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        count++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;

        const neighbors = [
          cx + 1 < width ? cur + 1 : -1,
          cx - 1 >= 0 ? cur - 1 : -1,
          cy + 1 < height ? cur + width : -1,
          cy - 1 >= 0 ? cur - width : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && !visited[n] && pixelRegion[n] === ri) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const rid = regionIds[ri];
      const existing = bestByRegion.get(rid);
      if (!existing || count > existing.count) {
        bestByRegion.set(rid, { count, sumX, sumY, minX, maxX });
      }
    }

    const results: {
      regionId: GeoRegionId;
      name: string;
      x: number;
      y: number;
      fontSize: number;
      color: string;
    }[] = [];

    for (const [rid, comp] of bestByRegion.entries()) {
      if (comp.count < 35) continue;
      const gx = comp.sumX / comp.count;
      const gy = comp.sumY / comp.count;
      const wx = (gx / (width - 1)) * WORLD_W;
      const wy = (gy / (height - 1)) * WORLD_H;
      const spanPx = ((comp.maxX - comp.minX) / width) * WORLD_W;
      const sizeFromArea = Math.sqrt(comp.count) * 0.34;
      const fontSize = Math.max(11.5, Math.min(20, Math.min(sizeFromArea, spanPx * 0.24)));
      const info = GEO_REGIONS[rid];
      results.push({
        regionId: rid,
        name: info.name,
        x: wx,
        y: wy,
        fontSize,
        color: info.textColor,
      });
    }

    return results;
  }, [voronoi, settlements, layers.geoRegions]);

  // Pointer handlers
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    const oldScale = baseScale * zoom;
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    const nextZoom = Math.max(0.7, Math.min(4.2, zoom * factor));
    const newScale = baseScale * nextZoom;

    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const wx = (mx - pan.x) / oldScale;
    const wy = (my - pan.y) / oldScale;

    setZoom(nextZoom);
    setPan({
      x: mx - wx * newScale,
      y: my - wy * newScale,
    });
  };

  const handlePointerDownCanvas = (e: React.PointerEvent) => {
    if (e.button !== 0) return;

    if (toolMode === 'add_settlement' || toolMode === 'add_chokepoint') {
      const [wx, wy] = clientToWorld(e.clientX, e.clientY);
      const [lon, lat] = worldToLonLat(wx, wy);
      if (
        lon >= CHINA_BOUNDS.lonMin &&
        lon <= CHINA_BOUNDS.lonMax &&
        lat >= CHINA_BOUNDS.latMin &&
        lat <= CHINA_BOUNDS.latMax
      ) {
        if (toolMode === 'add_settlement') onAddSettlement(lon, lat);
        else onAddChokepoint(lon, lat);
      }
      return;
    }

    dragStateRef.current = {
      type: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const [wx, wy] = clientToWorld(e.clientX, e.clientY);
    const [lon, lat] = worldToLonLat(wx, wy);

    if (
      lon >= CHINA_BOUNDS.lonMin &&
      lon <= CHINA_BOUNDS.lonMax &&
      lat >= CHINA_BOUNDS.latMin &&
      lat <= CHINA_BOUNDS.latMax
    ) {
      const [gx, gy] = lonLatToGrid(lon, lat, dem.width, dem.height, dem.bounds);
      const ix = Math.max(0, Math.min(dem.width - 1, Math.round(gx)));
      const iy = Math.max(0, Math.min(dem.height - 1, Math.round(gy)));
      const idx = iy * dem.width + ix;
      const owner = voronoi.ownerIndex[idx];

      let exactElev = Math.round(dem.elevation[idx]);
      let exactLand = dem.isLand[idx] === 1;
      if (dem.hdVisual) {
        const [hx, hy] = lonLatToGrid(lon, lat, dem.hdVisual.width, dem.hdVisual.height, dem.bounds);
        const hix = Math.max(0, Math.min(dem.hdVisual.width - 1, Math.round(hx)));
        const hiy = Math.max(0, Math.min(dem.hdVisual.height - 1, Math.round(hy)));
        const hIdx = hiy * dem.hdVisual.width + hix;
        exactElev = Math.round(dem.hdVisual.elevation[hIdx]);
        exactLand = dem.hdVisual.isLand[hIdx] === 1;
      }

      const ownerSettlement = exactLand && owner >= 0 ? settlements[owner] : undefined;
      const regionName = !exactLand
        ? '海域'
        : ownerSettlement
        ? GEO_REGIONS[getSettlementGeoRegionId(ownerSettlement)].name
        : '未分区';

      setHoverInfo({
        lon,
        lat,
        elev: exactLand ? exactElev : -1,
        ownerName: exactLand ? (ownerSettlement ? ownerSettlement.name : '无归属') : '海域',
        regionName,
        cost: Number(voronoi.costField[idx].toFixed(1)),
      });
    } else {
      setHoverInfo(null);
    }

    const drag = dragStateRef.current;
    if (!drag.type) return;

    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;

    if (drag.type === 'pan') {
      setPan({ x: drag.startPanX + dx, y: drag.startPanY + dy });
    } else if (drag.type === 'settlement' && drag.id) {
      const clampedLon = Math.max(CHINA_BOUNDS.lonMin + 0.2, Math.min(CHINA_BOUNDS.lonMax - 0.2, lon));
      const clampedLat = Math.max(CHINA_BOUNDS.latMin + 0.2, Math.min(CHINA_BOUNDS.latMax - 0.2, lat));
      onMoveSettlement(drag.id, Number(clampedLon.toFixed(3)), Number(clampedLat.toFixed(3)));
    } else if (drag.type === 'chokepoint' && drag.id) {
      const clampedLon = Math.max(CHINA_BOUNDS.lonMin + 0.2, Math.min(CHINA_BOUNDS.lonMax - 0.2, lon));
      const clampedLat = Math.max(CHINA_BOUNDS.latMin + 0.2, Math.min(CHINA_BOUNDS.latMax - 0.2, lat));
      onMoveChokepoint(drag.id, Number(clampedLon.toFixed(3)), Number(clampedLat.toFixed(3)));
    }
  };

  const handlePointerUp = () => {
    const drag = dragStateRef.current;
    if (drag.type === 'pan' && !drag.moved && toolMode === 'select') {
      onSelect(null);
    }
    dragStateRef.current.type = null;
  };

  const startNodeDrag = (
    e: React.PointerEvent,
    type: 'settlement' | 'chokepoint',
    id: string
  ) => {
    e.stopPropagation();

    if (toolMode === 'connect_route' && type === 'settlement') {
      if (!connectStartId) {
        setConnectStartId(id);
        onSelect({ kind: 'settlement', id });
      } else if (connectStartId === id) {
        setConnectStartId(null);
      } else {
        onToggleRoute(connectStartId, id);
        setConnectStartId(null);
      }
      return;
    }

    onSelect({ kind: type, id });
    if (toolMode === 'select') {
      dragStateRef.current = {
        type,
        id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        moved: false,
      };
      if (containerRef.current) {
        containerRef.current.setPointerCapture(e.pointerId);
      }
    }
  };

  const resetView = () => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H) * 0.96;
    setZoom(0.96);
    setPan({
      x: (rect.width - WORLD_W * baseScale) / 2,
      y: (rect.height - WORLD_H * baseScale) / 2,
    });
  };

  const adjustZoom = (mult: number) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    const oldScale = baseScale * zoom;
    const nextZoom = Math.max(0.7, Math.min(4.2, zoom * mult));
    const newScale = baseScale * nextZoom;
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const wx = (cx - pan.x) / oldScale;
    const wy = (cy - pan.y) / oldScale;
    setZoom(nextZoom);
    setPan({ x: cx - wx * newScale, y: cy - wy * newScale });
  };

  const baseScale = getBaseScale();
  const effectiveScale = baseScale * zoom;

  const cursorClass =
    toolMode === 'add_settlement' || toolMode === 'add_chokepoint'
      ? 'cursor-crosshair'
      : toolMode === 'connect_route'
        ? 'cursor-pointer'
        : 'cursor-grab active:cursor-grabbing';

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDownCanvas}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={`relative flex-1 h-full overflow-hidden bg-[#090F16] select-none ${cursorClass}`}
    >
      {/* Subtle coordinate graticule backdrop */}
      <div
        className="absolute inset-0 pointer-events-none opacity-25"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, rgba(139, 155, 176, 0.28) 1px, transparent 0)',
          backgroundSize: '28px 28px',
        }}
      />

      {/* Transformed Map Stage */}
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width: WORLD_W,
          height: WORLD_H,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${effectiveScale})`,
        }}
      >
        {/* Raster Layer (DEM + Voronoi + Hillshade + Cost / Province ID) */}
        <canvas
          ref={rasterCanvasRef}
          className="w-full h-full block"
          style={{
            imageRendering: renderMode === 'province_id' ? 'pixelated' : 'auto',
          }}
        />

        {/* Vector Cartographic Overlay */}
        <svg
          viewBox={`0 0 ${WORLD_W} ${WORLD_H}`}
          className="absolute inset-0 w-full h-full overflow-visible"
        >
          {/* Lat/Lon Graticule Lines */}
          {[105, 110, 115, 120].map((lon) => {
            const [x] = lonLatToWorld(lon, 34);
            return (
              <g key={`lon_${lon}`} className="pointer-events-none">
                <line
                  x1={x}
                  y1={0}
                  x2={x}
                  y2={WORLD_H}
                  stroke="#94A3B8"
                  strokeOpacity={0.12}
                  strokeWidth={0.8 / zoom}
                  strokeDasharray="3 4"
                />
                <text
                  x={x + 4}
                  y={14}
                  fill="#64748B"
                  fontSize={9 / Math.sqrt(zoom)}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {lon}°E
                </text>
              </g>
            );
          })}
          {[28, 32, 36, 40].map((lat) => {
            const [, y] = lonLatToWorld(105, lat);
            return (
              <g key={`lat_${lat}`} className="pointer-events-none">
                <line
                  x1={0}
                  y1={y}
                  x2={WORLD_W}
                  y2={y}
                  stroke="#94A3B8"
                  strokeOpacity={0.12}
                  strokeWidth={0.8 / zoom}
                  strokeDasharray="3 4"
                />
                <text
                  x={6}
                  y={y - 4}
                  fill="#64748B"
                  fontSize={9 / Math.sqrt(zoom)}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {lat}°N
                </text>
              </g>
            );
          })}

          {/* Synthetic coastline stroke only needed when real satellite DEM is not loaded */}
          {!dem.isRealSatellite && (
            <polyline
              points={coastPointsStr}
              fill="none"
              stroke="#5C7C99"
              strokeOpacity={0.55}
              strokeWidth={1.1 / Math.sqrt(zoom)}
              className="pointer-events-none"
            />
          )}

          {/* Ancient Marshes & Lakes */}
          {layers.rivers &&
            MARSH_ZONES.filter((m) => !m.paleoOnly || config.usePaleoGeography).map((m) => {
              const [cx, cy] = lonLatToWorld(m.lon, m.lat);
              const rx = (m.rx / (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin)) * WORLD_W;
              const ry = (m.ry / (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin)) * WORLD_H;
              return (
                <g key={m.id} className="pointer-events-none">
                  <ellipse
                    cx={cx}
                    cy={cy}
                    rx={rx}
                    ry={ry}
                    transform={`rotate(${m.angleDeg} ${cx} ${cy})`}
                    fill="#1D5C7A"
                    fillOpacity={0.42}
                    stroke="#4BA3C7"
                    strokeOpacity={0.55}
                    strokeWidth={0.8 / Math.sqrt(zoom)}
                    strokeDasharray="2 2"
                  />
                  <text
                    x={cx}
                    y={cy + 3}
                    textAnchor="middle"
                    fill="#93C5FD"
                    fillOpacity={0.82}
                    fontSize={9.5 / Math.sqrt(zoom)}
                    fontWeight={500}
                  >
                    {m.name}
                  </text>
                </g>
              );
            })}

          {/* Major & Tributary Rivers with Cartographic Labels */}
          {layers.rivers &&
            activeRivers.map((river) => {
              const pts = river.points.map(([lon, lat]) => lonLatToWorld(lon, lat).join(',')).join(' ');
              const isTrunk = river.id.includes('yellow') || river.id.includes('yangtze');
              const isSecondary = !isTrunk && river.barrierStrength >= 0.45;

              // Short crisp cartographic display name
              const shortLabel =
                river.id === 'river_yellow_paleo'
                  ? '古黄河'
                  : river.id === 'river_yellow_modern'
                    ? '黄河'
                    : river.id === 'river_yangtze'
                      ? '长江'
                      : river.id === 'river_zhejiang'
                        ? '浙江'
                        : river.name;

              // Choose clean anchor indices along each river so labels sit on open stretches
              const anchorRatios = isTrunk ? [0.34, 0.84] : [0.5];

              return (
                <g key={river.id} className="pointer-events-none">
                  <polyline
                    points={pts}
                    fill="none"
                    stroke={river.paleoOnly ? '#53A8D8' : '#3C8DBC'}
                    strokeOpacity={isTrunk ? 0.88 : isSecondary ? 0.65 : 0.48}
                    strokeWidth={(isTrunk ? 2.2 : isSecondary ? 1.35 : 0.95) / Math.sqrt(zoom)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {anchorRatios.map((ratio, idx) => {
                    const pIdx = Math.max(
                      1,
                      Math.min(river.points.length - 2, Math.round((river.points.length - 1) * ratio))
                    );
                    const prev = river.points[pIdx - 1];
                    const curr = river.points[pIdx];
                    const next = river.points[pIdx + 1] ?? curr;
                    const [px, py] = lonLatToWorld(prev[0], prev[1]);
                    const [cx, cy] = lonLatToWorld(curr[0], curr[1]);
                    const [nx, ny] = lonLatToWorld(next[0], next[1]);
                    let angle = (Math.atan2(ny - py, nx - px) * 180) / Math.PI;
                    // Keep text always readable left-to-right
                    if (angle > 90) angle -= 180;
                    if (angle < -90) angle += 180;
                    // Clamp steep vertical tilt slightly for legibility
                    angle = Math.max(-55, Math.min(55, angle));

                    return (
                      <text
                        key={`${river.id}_lbl_${idx}`}
                        x={cx}
                        y={cy - 4 / Math.sqrt(zoom)}
                        transform={`rotate(${angle.toFixed(1)} ${cx.toFixed(1)} ${cy.toFixed(1)})`}
                        textAnchor="middle"
                        fill={isTrunk ? '#93D5FA' : '#7DC4EC'}
                        fillOpacity={isTrunk ? 0.92 : isSecondary ? 0.82 : 0.72}
                        fontSize={(isTrunk ? 9.5 : isSecondary ? 8.2 : 7.4) / Math.sqrt(zoom)}
                        fontWeight={isTrunk ? 600 : 500}
                        fontStyle="italic"
                        style={{
                          paintOrder: 'stroke',
                          stroke: '#0B1117',
                          strokeWidth: (isTrunk ? 2.6 : 2.1) / Math.sqrt(zoom),
                        }}
                      >
                        {shortLabel}
                      </text>
                    );
                  })}
                </g>
              );
            })}

          {/* Mountain Range Labels (omit crude dashed lines when real SRTM satellite DEM is active) */}
          {layers.mountains &&
            MOUNTAIN_RIDGES.map((ridge) => {
              const pts = ridge.points.map(([lon, lat]) => lonLatToWorld(lon, lat).join(',')).join(' ');
              const mid = ridge.points[Math.floor(ridge.points.length / 2)];
              const [mx, my] = lonLatToWorld(mid[0], mid[1]);
              return (
                <g key={ridge.id} className="pointer-events-none">
                  {!dem.isRealSatellite && (
                    <polyline
                      points={pts}
                      fill="none"
                      stroke="#C7A97E"
                      strokeOpacity={0.48}
                      strokeWidth={2.0 / Math.sqrt(zoom)}
                      strokeDasharray="5 4"
                      strokeLinecap="round"
                    />
                  )}
                  <text
                    x={mx}
                    y={my - 5 / Math.sqrt(zoom)}
                    textAnchor="middle"
                    fill="#D4BC96"
                    fillOpacity={0.78}
                    fontSize={9.5 / Math.sqrt(zoom)}
                    fontWeight={600}
                    style={{ paintOrder: 'stroke', stroke: '#0B1117', strokeWidth: 2.5 / Math.sqrt(zoom) }}
                  >
                    {ridge.name}
                  </text>
                </g>
              );
            })}

          {/* Terrain-Following Strategic Routes (A* Least-Cost Paths on Real SRTM DEM) */}
          {layers.routes &&
            routes.map((route) => {
              const a = settlementsById[route.from];
              const b = settlementsById[route.to];
              if (!a || !b) return null;

              const geoPts = routePaths[route.id];
              let d = '';
              if (geoPts && geoPts.length >= 2) {
                d = geoPts
                  .map(([lon, lat], idx) => {
                    const [wx, wy] = lonLatToWorld(lon, lat);
                    return `${idx === 0 ? 'M' : 'L'}${wx.toFixed(1)},${wy.toFixed(1)}`;
                  })
                  .join(' ');
              } else {
                const [x1, y1] = lonLatToWorld(a.lon, a.lat);
                const [x2, y2] = lonLatToWorld(b.lon, b.lat);
                d = `M${x1},${y1} L${x2},${y2}`;
              }

              const isSelectedRoute = selected?.kind === 'route' && selected.id === route.id;
              const isConnectedToSelected =
                selected?.kind === 'settlement' &&
                (route.from === selected.id || route.to === selected.id);

              const strokeColor =
                isSelectedRoute || isConnectedToSelected
                  ? '#F2B84B'
                  : route.routeType === 'river_way'
                    ? '#60A5FA'
                    : route.routeType === 'mountain_trail'
                      ? '#D99B26'
                      : '#CBD5E1';

              const strokeDash =
                route.routeType === 'mountain_trail'
                  ? '4 3'
                  : route.routeType === 'river_way'
                    ? '2 3'
                    : undefined;

              return (
                <g
                  key={route.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect({ kind: 'route', id: route.id });
                  }}
                  className="cursor-pointer"
                >
                  {/* Wide invisible hit target */}
                  <path d={d} fill="none" stroke="transparent" strokeWidth={10 / Math.sqrt(zoom)} />
                  <path
                    d={d}
                    fill="none"
                    stroke={strokeColor}
                    strokeOpacity={isSelectedRoute ? 1 : isConnectedToSelected ? 0.94 : 0.54}
                    strokeWidth={
                      (isSelectedRoute ? 2.6 : isConnectedToSelected ? 2.0 : 1.25) / Math.sqrt(zoom)
                    }
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={strokeDash}
                  />
                </g>
              );
            })}

          {/* Chokepoints (关隘 / 津渡) */}
          {layers.chokepoints &&
            chokepoints.map((cp) => {
              const [x, y] = lonLatToWorld(cp.lon, cp.lat);
              const isSelected = selected?.kind === 'chokepoint' && selected.id === cp.id;
              const sz = (isSelected ? 5.6 : 4.2) / Math.sqrt(zoom);
              const fillColor =
                cp.kind === 'river_ford'
                  ? '#38BDF8'
                  : cp.kind === 'fortified_gate'
                    ? '#F59E0B'
                    : '#E07A5F';

              return (
                <g
                  key={cp.id}
                  transform={`translate(${x}, ${y})`}
                  onPointerDown={(e) => startNodeDrag(e, 'chokepoint', cp.id)}
                  className="cursor-pointer"
                >
                  <polygon
                    points={`0,${-sz} ${sz},0 0,${sz} ${-sz},0`}
                    fill={fillColor}
                    stroke={isSelected ? '#FFFFFF' : '#0B1117'}
                    strokeWidth={(isSelected ? 1.8 : 1.1) / Math.sqrt(zoom)}
                  />
                  <text
                    x={0}
                    y={sz + 8.5 / Math.sqrt(zoom)}
                    textAnchor="middle"
                    fill={isSelected ? '#FDE68A' : '#E2C6A0'}
                    fontSize={8.5 / Math.sqrt(zoom)}
                    fontWeight={500}
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#090F16',
                      strokeWidth: 2.6 / Math.sqrt(zoom),
                    }}
                  >
                    {cp.name}
                  </text>
                </g>
              );
            })}

          {/* Geographic Macro-Region Labels (tied to 地理区块 layer) */}
          {layers.geoRegions && (renderMode === 'hybrid' || renderMode === 'province_id') && (
            <g className="pointer-events-none">
              {geoRegionLabels.map((gl) => {
                const scaledSize = gl.fontSize / Math.pow(zoom, 0.35);
                const opacity = layers.settlements ? 0.68 : 0.96;
                return (
                  <text
                    key={gl.regionId}
                    x={gl.x}
                    y={gl.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={gl.color}
                    fillOpacity={opacity}
                    fontSize={scaledSize}
                    fontWeight={700}
                    letterSpacing={scaledSize * 0.14}
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#090F16',
                      strokeOpacity: layers.settlements ? 0.65 : 0.9,
                      strokeWidth: (layers.settlements ? 3.0 : 4.2) / Math.sqrt(zoom),
                      strokeLinejoin: 'round',
                    }}
                  >
                    {gl.name}
                  </text>
                );
              })}
            </g>
          )}

          {/* Grand-Strategy Faction / Country Name Labels (tied to 势力与国界 layer) */}
          {!layers.geoRegions &&
            layers.voronoiFill &&
            (renderMode === 'hybrid' || renderMode === 'province_id') && (
              <g className="pointer-events-none">
                {factionLabels.map((fl) => {
                  const scaledSize = fl.fontSize / Math.pow(zoom, 0.35);
                  const opacity = layers.settlements ? 0.44 : 0.92;
                  return (
                    <text
                      key={fl.factionId}
                      x={fl.x}
                      y={fl.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={fl.color}
                      fillOpacity={opacity}
                      fontSize={scaledSize}
                      fontWeight={700}
                      letterSpacing={scaledSize * 0.22}
                      style={{
                        paintOrder: 'stroke',
                        stroke: '#090F16',
                        strokeOpacity: layers.settlements ? 0.42 : 0.85,
                        strokeWidth: (layers.settlements ? 2.6 : 4.2) / Math.sqrt(zoom),
                        strokeLinejoin: 'round',
                      }}
                    >
                      {fl.name}
                    </text>
                  );
                })}
              </g>
            )}

          {/* Settlements (城池 / 都城) */}
          {layers.settlements &&
            settlements.map((st) => {
              const [x, y] = lonLatToWorld(st.lon, st.lat);
              const faction = FACTIONS[st.factionByEra[era]];
              const isSelected = selected?.kind === 'settlement' && selected.id === st.id;
              const isConnectSource = connectStartId === st.id;
              const isValidNeighborTarget =
                toolMode === 'connect_route' &&
                connectStartId !== null &&
                connectStartId !== st.id &&
                (voronoi.statsById[connectStartId]?.adjacencies.some((a) => a.neighborId === st.id) ||
                  routes.some(
                    (r) =>
                      (r.from === connectStartId && r.to === st.id) ||
                      (r.from === st.id && r.to === connectStartId)
                  ));
              const isDimmedInConnect =
                toolMode === 'connect_route' &&
                connectStartId !== null &&
                !isConnectSource &&
                !isValidNeighborTarget;
              const r =
                (st.tier === 'imperial' || st.tier === 'capital'
                  ? 5.8
                  : st.tier === 'fortress'
                    ? 4.6
                    : 3.8) / Math.sqrt(zoom);

              return (
                <g
                  key={st.id}
                  transform={`translate(${x}, ${y})`}
                  onPointerDown={(e) => startNodeDrag(e, 'settlement', st.id)}
                  className="cursor-pointer"
                  opacity={isDimmedInConnect ? 0.35 : 1}
                >
                  {(isSelected || isConnectSource || isValidNeighborTarget) && (
                    <circle
                      r={r + 4.5 / Math.sqrt(zoom)}
                      fill="none"
                      stroke={
                        isConnectSource
                          ? '#38BDF8'
                          : isValidNeighborTarget
                            ? '#34D399'
                            : '#F2B84B'
                      }
                      strokeWidth={1.6 / Math.sqrt(zoom)}
                      strokeDasharray={isConnectSource || isValidNeighborTarget ? '3 2' : undefined}
                    />
                  )}
                  {st.tier === 'imperial' ? (
                    <rect
                      x={-r}
                      y={-r}
                      width={r * 2}
                      height={r * 2}
                      fill={faction.strokeColor}
                      stroke="#FFFBEB"
                      strokeWidth={1.4 / Math.sqrt(zoom)}
                    />
                  ) : (
                    <circle
                      r={r}
                      fill={faction.strokeColor}
                      stroke={isSelected ? '#FFFFFF' : '#0B1117'}
                      strokeWidth={(isSelected ? 1.8 : 1.3) / Math.sqrt(zoom)}
                    />
                  )}
                  {st.tier === 'capital' && (
                    <circle r={r * 0.42} fill="#0B1117" className="pointer-events-none" />
                  )}
                  <text
                    x={0}
                    y={-r - 4.5 / Math.sqrt(zoom)}
                    textAnchor="middle"
                    fill={isSelected ? '#FFFFFF' : '#F1F5F9'}
                    fontSize={(st.tier === 'capital' || st.tier === 'imperial' ? 11.5 : 10) / Math.sqrt(zoom)}
                    fontWeight={st.tier === 'capital' || st.tier === 'imperial' ? 700 : 500}
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#090F16',
                      strokeWidth: 3.2 / Math.sqrt(zoom),
                      strokeLinejoin: 'round',
                    }}
                  >
                    {st.name}
                  </text>
                </g>
              );
            })}

          {/* West-to-East Cross-Section Slice Indicator Line */}
          {showProfile && (
            <g className="pointer-events-none">
              {(() => {
                const [, py] = lonLatToWorld(110, profileLat);
                return (
                  <>
                    <line
                      x1={0}
                      y1={py}
                      x2={WORLD_W}
                      y2={py}
                      stroke="#F2B84B"
                      strokeOpacity={0.75}
                      strokeWidth={1.3 / Math.sqrt(zoom)}
                      strokeDasharray="6 4"
                    />
                    <text
                      x={12}
                      y={py - 5 / Math.sqrt(zoom)}
                      fill="#F2B84B"
                      fontSize={9 / Math.sqrt(zoom)}
                      fontFamily="JetBrains Mono, monospace"
                      style={{
                        paintOrder: 'stroke',
                        stroke: '#090F16',
                        strokeWidth: 2.5 / Math.sqrt(zoom),
                      }}
                    >
                      剖面线 {profileLat.toFixed(1)}°N（西 → 东）
                    </text>
                  </>
                );
              })()}
            </g>
          )}
        </svg>
      </div>

      {/* Top-Left Hypsometric Elevation Legend & Real DEM Source Attribution */}
      {(renderMode === 'hybrid' || renderMode === 'dem') && layers.dem && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-3 left-3 px-3 py-2 bg-[#0D141C]/90 border border-[#243040] rounded-md pointer-events-auto"
        >
          <div className="flex items-center justify-between gap-4 text-[10px] text-[#94A3B8] mb-1">
            <span>海拔阶梯（西高东低）</span>
            <span className="font-mono text-[#CBD5E1]">米 (m)</span>
          </div>
          <div
            className="w-48 h-2 rounded-sm"
            style={{
              background:
                'linear-gradient(90deg, rgb(34,76,62) 0%, rgb(62,102,70) 18%, rgb(118,114,72) 38%, rgb(158,118,68) 60%, rgb(168,98,64) 78%, rgb(225,220,215) 100%)',
            }}
          />
          <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#7D8FA6] mt-1">
            <span>0</span>
            <span>500</span>
            <span>1500</span>
            <span>3000+</span>
          </div>
          {dem.sourceLabel && (
            <div className="mt-1.5 pt-1.5 border-t border-[#1E293B] text-[10px] text-[#94A3B8] max-w-[215px] truncate">
              {dem.sourceLabel}
            </div>
          )}
        </div>
      )}

      {/* Top-Right Interactive West-to-East Elevation Cross-Section Widget */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute top-3 right-3 w-[290px] bg-[#0D141C]/92 border border-[#243040] rounded-md shadow-lg pointer-events-auto overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setShowProfile((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between text-xs text-[#E6EDF3] hover:bg-[#151F2C] transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <Mountain className="w-3.5 h-3.5 text-[#D99B26]" />
            <span>东西向海拔剖面（三级阶梯）</span>
          </span>
          {showProfile ? (
            <ChevronUp className="w-3.5 h-3.5 text-[#8B9BB0]" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[#8B9BB0]" />
          )}
        </button>

        {showProfile && (
          <div className="px-3 pb-3 pt-1 border-t border-[#1E293B] flex flex-col gap-2">
            {/* Preset classic latitude slices */}
            <div className="grid grid-cols-3 gap-1">
              {[
                { lat: 31.0, label: '31°N 川江' },
                { lat: 34.4, label: '34.4°N 关中' },
                { lat: 37.5, label: '37.5°N 太行' },
              ].map((p) => (
                <button
                  key={p.lat}
                  type="button"
                  onClick={() => setProfileLat(p.lat)}
                  className={`py-1 text-[10px] font-mono rounded border transition-colors cursor-pointer ${
                    Math.abs(profileLat - p.lat) < 0.15
                      ? 'bg-[#1B2838] border-[#D99B26]/70 text-[#F5D38E]'
                      : 'bg-[#090F16] border-[#1F2A38] text-[#8B9BB0] hover:text-[#E6EDF3]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Live SVG Elevation Profile Chart */}
            <div className="relative bg-[#080D14] border border-[#1B2533] rounded px-1.5 pt-2 pb-1">
              <svg viewBox="0 0 260 66" className="w-full h-[66px] block">
                <defs>
                  <linearGradient id="profileFill" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#D4CBC1" stopOpacity="0.55" />
                    <stop offset="35%" stopColor="#B8824A" stopOpacity="0.48" />
                    <stop offset="70%" stopColor="#6E8B5B" stopOpacity="0.42" />
                    <stop offset="100%" stopColor="#2E6B58" stopOpacity="0.35" />
                  </linearGradient>
                </defs>
                {/* Reference elevation lines: 1000m, 2000m */}
                {[1000, 2000].map((refE) => {
                  const y = 60 - (refE / elevationProfile.maxScale) * 54;
                  return (
                    <g key={refE}>
                      <line
                        x1={0}
                        y1={y}
                        x2={260}
                        y2={y}
                        stroke="#334155"
                        strokeOpacity={0.45}
                        strokeDasharray="2 3"
                        strokeWidth={0.7}
                      />
                      <text
                        x={258}
                        y={y - 2}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize={7.5}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {refE}m
                      </text>
                    </g>
                  );
                })}

                {/* Filled terrain curve */}
                {(() => {
                  const pts = elevationProfile.samples;
                  const polyPts = pts.map((s, idx) => {
                    const px = (idx / Math.max(1, pts.length - 1)) * 260;
                    const py = 60 - (s.elev / elevationProfile.maxScale) * 54;
                    return `${px.toFixed(1)},${py.toFixed(1)}`;
                  });
                  const areaPath = `M0,60 L${polyPts.join(' L')} L260,60 Z`;
                  const linePath = `M${polyPts.join(' L')}`;
                  return (
                    <>
                      <path d={areaPath} fill="url(#profileFill)" />
                      <path d={linePath} fill="none" stroke="#E5A93B" strokeWidth={1.4} />
                    </>
                  );
                })()}
              </svg>
              <div className="flex justify-between text-[10px] text-[#7D8FA6] mt-0.5 px-0.5">
                <span>西 · 102°E（高原）</span>
                <span>中部（盆地/高原）</span>
                <span>东 · 123°E（平原/海）</span>
              </div>
            </div>

            {/* Fine latitude slider */}
            <label className="flex items-center gap-2 text-[10px] text-[#8B9BB0]">
              <span className="whitespace-nowrap">剖面纬度</span>
              <input
                type="range"
                min={26.5}
                max={41.0}
                step={0.2}
                value={profileLat}
                onChange={(e) => setProfileLat(Number(e.target.value))}
                className="flex-1"
              />
              <span className="font-mono tabular-nums text-[#CBD5E1] w-11 text-right">
                {profileLat.toFixed(1)}°N
              </span>
            </label>
          </div>
        )}
      </div>

      {/* Mode Hint Banner when placing nodes or connecting routes */}
      {toolMode !== 'select' && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-[#111822]/95 border border-[#D99B26]/50 rounded-md text-xs text-[#F5D38E] shadow-lg pointer-events-none">
          {toolMode === 'add_settlement' && '点击陆地任意位置添加新城池，Voronoi 疆域将实时重算'}
          {toolMode === 'add_chokepoint' && '点击山隘或渡口位置放置新关隘'}
          {toolMode === 'connect_route' &&
            (connectStartId
              ? `已选「${settlementsById[connectStartId]?.name}」：请点击绿环标出的相邻辖区城池建路/断路（禁止跨区直连）`
              : '点击起点城池：按 SLG 拓扑规范，仅支持相邻辖区之间自动沿真实地形寻路建道')}
        </div>
      )}

      {/* Bottom-left Cartographic Cursor Telemetry */}
      <div className="absolute bottom-3 left-3 flex items-center gap-3 px-3 py-1.5 bg-[#0D141C]/90 border border-[#243040] rounded-md text-xs text-[#94A3B8] font-mono tabular-nums pointer-events-none">
        {hoverInfo ? (
          <>
            <span>
              {hoverInfo.lon.toFixed(2)}°E, {hoverInfo.lat.toFixed(2)}°N
            </span>
            <span className="text-[#334155]">·</span>
            <span>高程 {hoverInfo.elev < 0 ? '海面' : `${hoverInfo.elev}m`}</span>
            <span className="text-[#334155]">·</span>
            <span>通行代价 {hoverInfo.cost > 500 ? '不可行' : `${hoverInfo.cost}×`}</span>
            <span className="text-[#334155]">·</span>
            <span className="text-[#E2E8F0] font-sans">
              {layers.geoRegions
                ? `地理区块：${hoverInfo.regionName}（${hoverInfo.ownerName}）`
                : `归属：${hoverInfo.ownerName}`}
            </span>
          </>
        ) : (
          <span className="font-sans">移动鼠标探查 DEM 高程、通行代价与 Voronoi 归属 · 拖拽城池可实时校准</span>
        )}
      </div>

      {/* Bottom-right Zoom & View Controls */}
      <div className="absolute bottom-3 right-3 flex items-center gap-1 p-1 bg-[#0D141C]/92 border border-[#243040] rounded-md">
        <button
          type="button"
          onClick={() => adjustZoom(1.25)}
          title="放大"
          className="p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1A2433] rounded transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <span className="px-1.5 text-[11px] font-mono tabular-nums text-[#94A3B8]">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => adjustZoom(0.8)}
          title="缩小"
          className="p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1A2433] rounded transition-colors cursor-pointer"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-4 bg-[#243040] mx-0.5" />
        <button
          type="button"
          onClick={resetView}
          title="复位视野"
          className="p-1.5 text-[#CBD5E1] hover:text-white hover:bg-[#1A2433] rounded transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
