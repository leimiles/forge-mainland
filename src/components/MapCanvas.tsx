import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, Minus, Mountain, Plus } from 'lucide-react';
import {
  CHINA_BOUNDS,
  FACTIONS,
  GEO_REGIONS,
  getRouteDisplayName,
  getSettlementGeoRegionId,
  inferGeoRegionFromLonLat,
  MARSH_ZONES,
  MOUNTAIN_RIDGES,
} from '../data/warringStatesData';
import { getActiveRivers, getCoastlinePoints, lonLatToGrid } from '../engine/demGenerator';
import {
  costToRouteHex,
  costToTrafficRgb,
  evaluateLandTraversalCost,
  getCostDifficultyLabel,
  sampleHDTraversalCostAt,
  WATERWAY_HEAT_RGB,
  WATERWAY_HEX,
} from '../engine/voronoiEngine';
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
  const [hoveredRouteId, setHoveredRouteId] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [profileLat, setProfileLat] = useState(31.0);
  const [hoverInfo, setHoverInfo] = useState<{
    lon: number;
    lat: number;
    elev: number;
    ownerName: string;
    regionName: string;
    cost: number;
    isLand: boolean;
    isRiver: boolean;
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

    const useHD = Boolean(dem.hdVisual) && renderMode !== 'province_id';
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
    const selectedFactionId = selected?.kind === 'faction' ? selected.id : null;
    const selectedGeoRegionId = selected?.kind === 'geoRegion' ? selected.id : null;

    const elevArr = useHD ? dem.hdVisual!.elevation : dem.elevation;
    const landArr = useHD ? dem.hdVisual!.isLand : dem.isLand;
    const shadeArr = useHD ? dem.hdVisual!.hillshade : dem.hillshade;
    const slopeArr = useHD ? dem.hdVisual!.slope : dem.slope;
    const riverArr = useHD ? dem.hdVisual!.isRiver : dem.isRiver;
    const mtnArr = useHD ? dem.hdVisual!.isMountainBarrier : dem.isMountainBarrier;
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
            const [pr, pg, pb] = settlements[owner].provinceRgb;
            const highlight = owner === selectedOwnerIdx ? 1.24 : 1;
            let r = Math.min(255, pr * highlight);
            let g = Math.min(255, pg * highlight);
            let b = Math.min(255, pb * highlight);
            if (layers.contours && x > 0 && y > 0) {
              const band = Math.floor(elevArr[idx] / 400);
              const bandL = Math.floor(elevArr[idx - 1] / 400);
              const bandU = Math.floor(elevArr[idx - visW] / 400);
              if (band !== bandL || band !== bandU) {
                r *= 0.84;
                g *= 0.84;
                b *= 0.84;
              }
            }
            data[p] = Math.round(r);
            data[p + 1] = Math.round(g);
            data[p + 2] = Math.round(b);
            data[p + 3] = 255;
          }
          continue;
        }

        if (renderMode === 'cost') {
          if (!isLand) {
            const depth = Math.min(1, Math.max(0, -elevArr[idx] / 120));
            data[p] = Math.round(13 - depth * 4);
            data[p + 1] = Math.round(25 - depth * 8);
            data[p + 2] = Math.round(40 - depth * 10);
            data[p + 3] = 255;
            continue;
          }

          const shade = shadeArr[idx] / 255;
          let r: number;
          let g: number;
          let b: number;

          if (riverArr[idx] === 1) {
            // Navigable rivers & lakes render as clear blue waterway arteries on the cost heatmap
            const wShade = 0.78 + shade * 0.28;
            r = WATERWAY_HEAT_RGB[0] * wShade;
            g = WATERWAY_HEAT_RGB[1] * wShade;
            b = WATERWAY_HEAT_RGB[2] * wShade;
          } else {
            const hdLandCost = evaluateLandTraversalCost(
              elevArr[idx],
              slopeArr[idx],
              mtnArr[idx] / 255,
              config
            );
            const [cr, cg, cb] = costToTrafficRgb(hdLandCost, 'raster');
            const shadeFactor = 0.54 + shade * 0.72;
            r = cr * shadeFactor;
            g = cg * shadeFactor;
            b = cb * shadeFactor;
          }

          // Optional 400m contour lines on cost heatmap for ridge-to-cost verification
          if (layers.contours && x > 0 && y > 0) {
            const band = Math.floor(elevArr[idx] / 400);
            const bandL = Math.floor(elevArr[idx - 1] / 400);
            const bandU = Math.floor(elevArr[idx - visW] / 400);
            if (band !== bandL || band !== bandU) {
              r *= 0.78;
              g *= 0.78;
              b *= 0.78;
            }
          }

          // Subtle crisp territory borders when 城池与辖区 is toggled on
          if (owner >= 0 && layers.settlements) {
            const rightVx = Math.min(vW - 1, Math.floor((x + 1) * scaleX));
            const downVy = Math.min(vH - 1, Math.floor((y + 1) * scaleY));
            const nR = voronoi.ownerIndex[vy * vW + rightVx];
            const nD = voronoi.ownerIndex[downVy * vW + vx];
            if ((nR >= 0 && nR !== owner) || (nD >= 0 && nD !== owner)) {
              r *= 0.58;
              g *= 0.58;
              b *= 0.58;
            }
          }

          data[p] = Math.max(0, Math.min(255, Math.round(r)));
          data[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
          data[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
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
        let [r, g, b] = hypsometricColor(elev);

        // Apply crisp Lambertian hillshade modulation
        const shadeFactor = 0.46 + shade * 0.88;
        r *= shadeFactor;
        g *= shadeFactor;
        b *= shadeFactor;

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

        // Blend Political Faction OR Geographic Macro-Region Fill strictly by Map Mode
        if (owner >= 0) {
          if (renderMode === 'geo_regions') {
            const [gr, gg, gb] = geoRegionRgbByOwner[owner];
            const alpha =
              selectedGeoRegionId !== null
                ? geoRegionIdByOwner[owner] === selectedGeoRegionId
                  ? 0.58
                  : 0.22
                : owner === selectedOwnerIdx
                  ? 0.56
                  : 0.42;
            r = r * (1 - alpha) + gr * alpha;
            g = g * (1 - alpha) + gg * alpha;
            b = b * (1 - alpha) + gb * alpha;
          } else if (renderMode === 'political') {
            const [fr, fg, fb] = factionRgbByOwner[owner];
            const alpha =
              selectedFactionId !== null
                ? factionIdByOwner[owner] === selectedFactionId
                  ? 0.54
                  : 0.16
                : owner === selectedOwnerIdx
                  ? 0.52
                  : 0.34;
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
        const showNationalBorders = renderMode === 'political';
        const showGeoRegionBorders = renderMode === 'geo_regions';
        if (owner >= 0 && (layers.settlements || showNationalBorders || showGeoRegionBorders)) {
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
            const isSelectedFactionOuter =
              showNationalBorders &&
              selectedFactionId !== null &&
              myFaction === selectedFactionId &&
              isNationalBorder;
            const isSelectedRegionOuter =
              showGeoRegionBorders &&
              selectedGeoRegionId !== null &&
              myRegion === selectedGeoRegionId &&
              isGeoRegionBorder;
            if (isSelectedBorder || isSelectedFactionOuter || isSelectedRegionOuter) {
              r = 240;
              g = 186;
              b = 68;
            } else if (isGeoRegionBorder && showGeoRegionBorders) {
              r = r * 0.2 + 238 * 0.8;
              g = g * 0.2 + 232 * 0.8;
              b = b * 0.2 + 206 * 0.8;
            } else if (isNationalBorder && showNationalBorders) {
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
  }, [dem, voronoi, settlements, era, config, layers, renderMode, selected]);

  const settlementsById = useMemo(
    () => Object.fromEntries(settlements.map((s) => [s.id, s])),
    [settlements]
  );

  // Precompute unified per-segment difficulty-colored SVG paths + midpoint label anchors for every strategic route
  const routeRenderData = useMemo(() => {
    const map: Record<
      string,
      {
        fullD: string;
        segments: { d: string; color: string }[];
        labelX: number;
        labelY: number;
        labelAngle: number;
        worldLen: number;
      }
    > = {};

    const computeLabelAnchor = (pts: [number, number][], perpShift = 0) => {
      if (pts.length < 2) return { labelX: 0, labelY: 0, labelAngle: 0, worldLen: 0 };
      const cum: number[] = [0];
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        cum.push(total);
      }
      const target = total * 0.5;
      let segIdx = 0;
      for (let i = 0; i < cum.length - 1; i++) {
        if (cum[i + 1] >= target) {
          segIdx = i;
          break;
        }
      }
      const segLen = Math.max(1e-4, cum[segIdx + 1] - cum[segIdx]);
      const t = (target - cum[segIdx]) / segLen;
      const p0 = pts[segIdx];
      const p1 = pts[segIdx + 1];
      let mx = p0[0] + (p1[0] - p0[0]) * t;
      let my = p0[1] + (p1[1] - p0[1]) * t;

      // Use a slightly wider chord around midpoint for smooth tangent angle
      const back = pts[Math.max(0, segIdx - 1)];
      const fwd = pts[Math.min(pts.length - 1, segIdx + 2)];
      const dx = fwd[0] - back[0];
      const dy = fwd[1] - back[1];
      const dLen = Math.hypot(dx, dy) || 1;
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle > 90) angle -= 180;
      if (angle < -90) angle += 180;
      angle = Math.max(-52, Math.min(52, angle));

      if (perpShift !== 0) {
        // Offset perpendicular to path tangent so twin land/water labels separate cleanly
        const nx = -dy / dLen;
        const ny = dx / dLen;
        mx += nx * perpShift;
        my += ny * perpShift;
      }

      return { labelX: mx, labelY: my, labelAngle: angle, worldLen: total };
    };

    const pairKeyOf = (aId: string, bId: string) => (aId < bId ? `${aId}|${bId}` : `${bId}|${aId}`);
    const densify = (rawPts: [number, number][]) => {
      const densePts: [number, number][] = [rawPts[0]];
      for (let i = 0; i < rawPts.length - 1; i++) {
        const p0 = rawPts[i];
        const p1 = rawPts[i + 1];
        const distDeg = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const steps = Math.max(1, Math.ceil(distDeg / 0.12));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          densePts.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
        }
      }
      return densePts;
    };

    // First pass: build all land routes and index their world coordinates by city pair
    const landWorldByPair = new Map<string, [number, number][]>();

    for (const route of routes) {
      if (route.routeType === 'river_way') continue;
      const a = settlementsById[route.from];
      const b = settlementsById[route.to];
      if (!a || !b) continue;

      const rawPts: [number, number][] =
        routePaths[route.id] && routePaths[route.id].length >= 2
          ? routePaths[route.id]
          : [
              [a.lon, a.lat],
              [b.lon, b.lat],
            ];

      const densePts = densify(rawPts);
      const worldPts = densePts.map(([lon, lat]) => lonLatToWorld(lon, lat));
      landWorldByPair.set(pairKeyOf(route.from, route.to), worldPts);

      const fullD = worldPts
        .map(([wx, wy], idx) => `${idx === 0 ? 'M' : 'L'}${wx.toFixed(1)},${wy.toFixed(1)}`)
        .join(' ');

      // Sample real HD DEM traversal cost at each sub-segment midpoint
      const rawCosts: number[] = [];
      for (let i = 0; i < densePts.length - 1; i++) {
        const midLon = (densePts[i][0] + densePts[i + 1][0]) * 0.5;
        const midLat = (densePts[i][1] + densePts[i + 1][1]) * 0.5;
        const sample = sampleHDTraversalCostAt(dem, config, midLon, midLat, {
          includeRiverCrossingPenalty: true,
          riverPenaltyScale: 0.48,
        });
        rawCosts.push(sample.isLand ? sample.cost : 4.2);
      }

      // Light 3-tap smoothing for clean organic color transitions while keeping steep passes vivid red
      const smoothCosts = rawCosts.map((c, idx) => {
        const prev = rawCosts[Math.max(0, idx - 1)];
        const next = rawCosts[Math.min(rawCosts.length - 1, idx + 1)];
        const avg = prev * 0.22 + c * 0.56 + next * 0.22;
        return Math.max(avg, c * 0.86);
      });

      const segments: { d: string; color: string }[] = [];
      let curColor = '';
      let curCoords: [number, number][] = [];

      const flush = () => {
        if (curCoords.length >= 2) {
          const d = curCoords
            .map(([wx, wy], idx) => `${idx === 0 ? 'M' : 'L'}${wx.toFixed(1)},${wy.toFixed(1)}`)
            .join(' ');
          segments.push({ d, color: curColor });
        }
      };

      for (let i = 0; i < smoothCosts.length; i++) {
        const qCost = Math.round(smoothCosts[i] / 0.35) * 0.35;
        const color = costToRouteHex(qCost);
        const pA = worldPts[i];
        const pB = worldPts[i + 1];

        if (color === curColor && curCoords.length > 0) {
          curCoords.push(pB);
        } else {
          flush();
          curColor = color;
          curCoords = [pA, pB];
        }
      }
      flush();

      const anchor = computeLabelAnchor(worldPts, -5.2);
      map[route.id] = { fullD, segments, ...anchor };
    }

    // Second pass: build blue waterways, adding a subtle local perpendicular offset only where a twin land route overlaps in a narrow canyon
    for (const route of routes) {
      if (route.routeType !== 'river_way') continue;
      const a = settlementsById[route.from];
      const b = settlementsById[route.to];
      if (!a || !b) continue;

      const rawPts: [number, number][] =
        routePaths[route.id] && routePaths[route.id].length >= 2
          ? routePaths[route.id]
          : [
              [a.lon, a.lat],
              [b.lon, b.lat],
            ];

      const densePts = densify(rawPts);
      const baseWorld = densePts.map(([lon, lat]) => lonLatToWorld(lon, lat));
      const twinLand = landWorldByPair.get(pairKeyOf(route.from, route.to));

      const finalWorld: [number, number][] = baseWorld.map(([wx, wy], i) => {
        if (!twinLand || i === 0 || i === baseWorld.length - 1) return [wx, wy];
        let minD = Infinity;
        for (let j = 0; j < twinLand.length; j++) {
          const d = Math.hypot(wx - twinLand[j][0], wy - twinLand[j][1]);
          if (d < minD) minD = d;
        }
        if (minD >= 5.8) return [wx, wy];
        const prev = baseWorld[Math.max(0, i - 1)];
        const next = baseWorld[Math.min(baseWorld.length - 1, i + 1)];
        const tx = next[0] - prev[0];
        const ty = next[1] - prev[1];
        const len = Math.hypot(tx, ty) || 1;
        // Smooth taper near endpoints so both routes enter city centers cleanly
        const endTaper = Math.min(1, i / 3, (baseWorld.length - 1 - i) / 3);
        const shift = 2.6 * (1 - minD / 5.8) * endTaper;
        return [wx + (-ty / len) * shift, wy + (tx / len) * shift];
      });

      const fullD = finalWorld
        .map(([wx, wy], idx) => `${idx === 0 ? 'M' : 'L'}${wx.toFixed(1)},${wy.toFixed(1)}`)
        .join(' ');

      const anchor = computeLabelAnchor(finalWorld, 6.2);
      map[route.id] = {
        fullD,
        segments: [{ d: fullD, color: WATERWAY_HEX }],
        ...anchor,
      };
    }

    return map;
  }, [routes, routePaths, settlementsById, dem, config]);

  // Collision-avoided cartographic route labels (always show selected/hovered/incident; reveal historical & geographic labels cleanly with zoom)
  const visibleRouteLabels = useMemo(() => {
    if (!layers.routes) return [];

    const invZ = 1 / Math.sqrt(zoom);
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];

    // Reserve settlement dot & label boxes so route names never collide with city names
    if (layers.settlements) {
      for (const s of settlements) {
        const [sx, sy] = lonLatToWorld(s.lon, s.lat);
        placed.push({
          x0: sx - 20 * invZ,
          y0: sy - 16 * invZ,
          x1: sx + 20 * invZ,
          y1: sy + 9 * invZ,
        });
      }
    }

    const overlaps = (box: { x0: number; y0: number; x1: number; y1: number }) =>
      placed.some(
        (b) => !(box.x1 < b.x0 || box.x0 > b.x1 || box.y1 < b.y0 || box.y0 > b.y1)
      );

    type Candidate = {
      route: RouteEdge;
      name: string;
      x: number;
      y: number;
      angle: number;
      priority: number;
      isHighlight: boolean;
      isIncident: boolean;
    };

    const candidates: Candidate[] = [];
    for (const route of routes) {
      const rData = routeRenderData[route.id];
      if (!rData || rData.worldLen < 12) continue;

      const isSelected = selected?.kind === 'route' && selected.id === route.id;
      const isHovered = hoveredRouteId === route.id;
      const isIncident =
        selected?.kind === 'settlement' &&
        (route.from === selected.id || route.to === selected.id);
      const isHistorical = route.nameSource === 'historical';

      // At overview zoom, show highlighted, incident, and landmark historical routes; as user zooms in, reveal all geographic routes
      if (!isSelected && !isHovered && !isIncident && !isHistorical && zoom < 1.32) continue;
      if (!isSelected && !isHovered && !isIncident && rData.worldLen * zoom < 34) continue;

      let priority = 0;
      if (isSelected) priority = 1000;
      else if (isHovered) priority = 900;
      else if (isIncident) priority = 500 + (isHistorical ? 40 : 0);
      else if (isHistorical) priority = 200 + Math.min(80, rData.worldLen * 0.4);
      else priority = 50 + Math.min(50, rData.worldLen * 0.3);

      candidates.push({
        route,
        name: getRouteDisplayName(route, settlementsById),
        x: rData.labelX,
        y: rData.labelY,
        angle: rData.labelAngle,
        priority,
        isHighlight: isSelected || isHovered,
        isIncident,
      });
    }

    candidates.sort((a, b) => b.priority - a.priority);

    const accepted: Candidate[] = [];
    for (const c of candidates) {
      const fontSize = (c.isHighlight ? 9.5 : c.isIncident ? 8.3 : 7.6) * invZ;
      const halfW = (c.name.length * fontSize * 0.56) + 3 * invZ;
      const halfH = fontSize * 0.65 + 2 * invZ;
      const box = {
        x0: c.x - halfW,
        y0: c.y - halfH,
        x1: c.x + halfW,
        y1: c.y + halfH,
      };

      if (c.isHighlight || !overlaps(box)) {
        placed.push(box);
        accepted.push(c);
      }
    }

    return accepted;
  }, [layers.routes, layers.settlements, routes, routeRenderData, settlements, settlementsById, selected, hoveredRouteId, zoom]);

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
    if (renderMode !== 'geo_regions') return [];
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
  }, [voronoi, settlements, renderMode]);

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
        : GEO_REGIONS[inferGeoRegionFromLonLat(lon, lat)].name;

      const hdSample = sampleHDTraversalCostAt(dem, config, lon, lat, {
        includeRiverCrossingPenalty: false,
      });

      setHoverInfo({
        lon,
        lat,
        elev: exactLand ? exactElev : -1,
        ownerName: exactLand ? (ownerSettlement ? ownerSettlement.name : '无归属') : '海域',
        regionName,
        cost: Number((hdSample.isLand ? hdSample.cost : 9999).toFixed(1)),
        isLand: exactLand,
        isRiver: hdSample.isRiver,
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

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;
    if (drag.type === 'pan' && !drag.moved && toolMode === 'select') {
      const [wx, wy] = clientToWorld(e.clientX, e.clientY);
      const [lon, lat] = worldToLonLat(wx, wy);

      let resolved = false;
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

        let exactLand = dem.isLand[idx] === 1;
        if (dem.hdVisual) {
          const [hx, hy] = lonLatToGrid(
            lon,
            lat,
            dem.hdVisual.width,
            dem.hdVisual.height,
            dem.bounds
          );
          const hix = Math.max(0, Math.min(dem.hdVisual.width - 1, Math.round(hx)));
          const hiy = Math.max(0, Math.min(dem.hdVisual.height - 1, Math.round(hy)));
          exactLand = dem.hdVisual.isLand[hiy * dem.hdVisual.width + hix] === 1;
        }

        const ownerSettlement = exactLand && owner >= 0 ? settlements[owner] : undefined;
        if (ownerSettlement) {
          if (renderMode === 'geo_regions') {
            const rid = getSettlementGeoRegionId(ownerSettlement);
            onSelect(
              selected?.kind === 'geoRegion' && selected.id === rid
                ? null
                : { kind: 'geoRegion', id: rid }
            );
            resolved = true;
          } else if (renderMode === 'political') {
            const fid = ownerSettlement.factionByEra[era];
            onSelect(
              selected?.kind === 'faction' && selected.id === fid
                ? null
                : { kind: 'faction', id: fid }
            );
            resolved = true;
          } else if (renderMode === 'province_id') {
            onSelect(
              selected?.kind === 'settlement' && selected.id === ownerSettlement.id
                ? null
                : { kind: 'settlement', id: ownerSettlement.id }
            );
            resolved = true;
          }
        }
      }

      if (!resolved) {
        onSelect(null);
      }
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

          {/* Terrain-Following Strategic Routes with Unified Traffic-Heatmap Difficulty Coloring + Blue Waterways */}
          {layers.routes &&
            [...routes]
              .sort((a, b) => {
                // Draw waterways first, land roads second, and selected route on top for clean parallel readability
                const aSel = selected?.kind === 'route' && selected.id === a.id ? 2 : 0;
                const bSel = selected?.kind === 'route' && selected.id === b.id ? 2 : 0;
                if (aSel !== bSel) return aSel - bSel;
                const aRank = a.routeType === 'river_way' ? 0 : 1;
                const bRank = b.routeType === 'river_way' ? 0 : 1;
                return aRank - bRank;
              })
              .map((route) => {
              const rData = routeRenderData[route.id];
              if (!rData) return null;

              const isSelectedRoute = selected?.kind === 'route' && selected.id === route.id;
              const isConnectedToSelected =
                selected?.kind === 'settlement' &&
                (route.from === selected.id || route.to === selected.id);
              const hasSettlementSelected = selected?.kind === 'settlement';

              const baseWidth =
                route.routeType === 'river_way'
                  ? 2.1
                  : route.routeType === 'mountain_trail'
                    ? 1.65
                    : 2.05;
              const coreWidth =
                (isSelectedRoute ? baseWidth + 1.15 : isConnectedToSelected ? baseWidth + 0.55 : baseWidth) /
                Math.sqrt(zoom);
              const casingWidth = coreWidth + 1.55 / Math.sqrt(zoom);

              const opacity = isSelectedRoute
                ? 1
                : isConnectedToSelected
                  ? 0.98
                  : hasSettlementSelected
                    ? 0.52
                    : renderMode === 'cost'
                      ? 0.95
                      : 0.88;

              const strokeDash =
                route.routeType === 'mountain_trail'
                  ? `${4.5 / Math.sqrt(zoom)} ${3.2 / Math.sqrt(zoom)}`
                  : undefined;

              return (
                <g
                  key={route.id}
                  onPointerDown={(e) => {
                    if (
                      e.button !== 0 ||
                      toolMode === 'add_settlement' ||
                      toolMode === 'add_chokepoint'
                    ) {
                      return;
                    }
                    e.stopPropagation();
                    onSelect({ kind: 'route', id: route.id });
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                  onPointerEnter={() => setHoveredRouteId(route.id)}
                  onPointerLeave={() =>
                    setHoveredRouteId((cur) => (cur === route.id ? null : cur))
                  }
                  className="cursor-pointer"
                  opacity={hoveredRouteId === route.id ? 1 : opacity}
                >
                  {/* Wide invisible hit target */}
                  <path
                    d={rData.fullD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14 / Math.sqrt(zoom)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Luminous selection/hover halo behind casing so selection never obscures the heat gradient */}
                  {(isSelectedRoute || hoveredRouteId === route.id) && (
                    <path
                      d={rData.fullD}
                      fill="none"
                      stroke={isSelectedRoute ? '#FEF08A' : '#E2E8F0'}
                      strokeOpacity={isSelectedRoute ? 0.78 : 0.45}
                      strokeWidth={casingWidth + (isSelectedRoute ? 2.6 : 1.8) / Math.sqrt(zoom)}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {/* Dark cartographic casing keeps green/yellow/red roads & blue waterways razor-sharp over any basemap */}
                  <path
                    d={rData.fullD}
                    fill="none"
                    stroke="#070C12"
                    strokeOpacity={0.86}
                    strokeWidth={casingWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Per-segment heat-colored road strokes (Green=畅通 -> Yellow=缓阻 -> Red=险峻; Blue=水运) */}
                  {rData.segments.map((seg, idx) => (
                    <path
                      key={idx}
                      d={seg.d}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth={coreWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={strokeDash}
                    />
                  ))}
                </g>
              );
            })}

          {/* Collision-Free Angled Cartographic Labels for Named Land Roads & Waterways */}
          {layers.routes && visibleRouteLabels.length > 0 && (
            <g className="pointer-events-none">
              {visibleRouteLabels.map((lbl) => {
                const isWater = lbl.route.routeType === 'river_way';
                const invZ = 1 / Math.sqrt(zoom);
                const fontSize = (lbl.isHighlight ? 9.4 : lbl.isIncident ? 8.2 : 7.5) * invZ;
                const fill = lbl.isHighlight
                  ? '#FEF08A'
                  : isWater
                    ? '#93D5FA'
                    : lbl.isIncident
                      ? '#F8FAFC'
                      : '#E2E8F0';
                return (
                  <text
                    key={`rlbl_${lbl.route.id}`}
                    x={lbl.x}
                    y={lbl.y}
                    transform={`rotate(${lbl.angle.toFixed(1)} ${lbl.x.toFixed(1)} ${lbl.y.toFixed(1)})`}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={fill}
                    fillOpacity={lbl.isHighlight ? 1 : lbl.isIncident ? 0.94 : 0.84}
                    fontSize={fontSize}
                    fontWeight={lbl.isHighlight ? 600 : 500}
                    fontStyle={isWater ? 'italic' : 'normal'}
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#080D14',
                      strokeWidth: (lbl.isHighlight ? 3.2 : 2.5) * invZ,
                      strokeLinejoin: 'round',
                    }}
                  >
                    {lbl.name}
                  </text>
                );
              })}
            </g>
          )}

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

          {/* Geographic Macro-Region Labels (exclusively in 地理大区 Map Mode) */}
          {renderMode === 'geo_regions' && (
            <g className="pointer-events-none">
              {geoRegionLabels.map((gl) => {
                const scaledSize = gl.fontSize / Math.pow(zoom, 0.35);
                const isSel = selected?.kind === 'geoRegion' && selected.id === gl.regionId;
                const hasRegionSel = selected?.kind === 'geoRegion';
                const opacity = isSel
                  ? 1
                  : hasRegionSel
                    ? 0.32
                    : layers.settlements
                      ? 0.68
                      : 0.96;
                return (
                  <text
                    key={gl.regionId}
                    x={gl.x}
                    y={gl.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={isSel ? '#FEF08A' : gl.color}
                    fillOpacity={opacity}
                    fontSize={isSel ? scaledSize * 1.08 : scaledSize}
                    fontWeight={700}
                    letterSpacing={scaledSize * 0.14}
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#090F16',
                      strokeOpacity: isSel ? 0.95 : layers.settlements ? 0.65 : 0.9,
                      strokeWidth: (isSel ? 4.4 : layers.settlements ? 3.0 : 4.2) / Math.sqrt(zoom),
                      strokeLinejoin: 'round',
                    }}
                  >
                    {gl.name}
                  </text>
                );
              })}
            </g>
          )}

          {/* Grand-Strategy Faction / Country Name Labels (exclusively in 政治势力 Map Mode) */}
          {renderMode === 'political' && (
              <g className="pointer-events-none">
                {factionLabels.map((fl) => {
                  const scaledSize = fl.fontSize / Math.pow(zoom, 0.35);
                  const isSel = selected?.kind === 'faction' && selected.id === fl.factionId;
                  const hasFactionSel = selected?.kind === 'faction';
                  const opacity = isSel
                    ? 0.98
                    : hasFactionSel
                      ? 0.24
                      : layers.settlements
                        ? 0.44
                        : 0.92;
                  return (
                    <text
                      key={fl.factionId}
                      x={fl.x}
                      y={fl.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={isSel ? '#FEF08A' : fl.color}
                      fillOpacity={opacity}
                      fontSize={isSel ? scaledSize * 1.08 : scaledSize}
                      fontWeight={700}
                      letterSpacing={scaledSize * 0.22}
                      style={{
                        paintOrder: 'stroke',
                        stroke: '#090F16',
                        strokeOpacity: isSel ? 0.95 : layers.settlements ? 0.42 : 0.85,
                        strokeWidth:
                          (isSel ? 4.4 : layers.settlements ? 2.6 : 4.2) / Math.sqrt(zoom),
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
              const isDimmedByAreaSelection =
                (selected?.kind === 'faction' && st.factionByEra[era] !== selected.id) ||
                (selected?.kind === 'geoRegion' && getSettlementGeoRegionId(st) !== selected.id);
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
                  opacity={isDimmedInConnect ? 0.35 : isDimmedByAreaSelection ? 0.48 : 1}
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

      {/* Top-Left Standardized Legend: Elevation Staircase OR HD Cost Heatmap + Route Difficulty Scale */}
      {renderMode === 'cost' ? (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-3 left-3 px-3 py-2.5 bg-[#0D141C]/92 border border-[#243040] rounded-md pointer-events-auto w-[238px]"
        >
          <div className="flex items-center justify-between gap-3 text-[10px] text-[#CBD5E1] font-medium mb-1.5">
            <span>通行代价热图 · 道路同色标尺</span>
            <span className="font-mono text-[#7D8FA6]">720×564 HD</span>
          </div>
          <div
            className="w-full h-2.5 rounded-sm"
            style={{
              background:
                'linear-gradient(90deg, #22C55E 0%, #84CC16 24%, #FACC15 50%, #F97316 74%, #EF4444 100%)',
            }}
          />
          <div className="flex justify-between text-[10px] text-[#94A3B8] mt-1">
            <span className="text-[#4ADE80]">畅通 1×</span>
            <span className="text-[#FACC15]">丘陵 2.7×</span>
            <span className="text-[#F87171]">险峻 5.5×+</span>
          </div>
          <div className="mt-2 pt-2 border-t border-[#1E293B] flex flex-col gap-1 text-[10px] text-[#94A3B8]">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-4 h-[2.5px] rounded bg-[#38BDF8]" />
                <span className="text-[#7DD3FC]">水路 / 通航大河</span>
              </span>
              <span className="font-mono text-[#7D8FA6]">顺流高速</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-4 h-[2.5px] rounded bg-gradient-to-r from-[#22C55E] via-[#FACC15] to-[#EF4444]" />
                <span>实线官道 · 虚线山道</span>
              </span>
              <span className="font-mono text-[#7D8FA6]">逐段采样</span>
            </div>
          </div>
        </div>
      ) : (
        (renderMode === 'political' || renderMode === 'geo_regions' || renderMode === 'terrain') && (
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
            {layers.routes && (
              <div className="mt-2 pt-1.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-[10px] text-[#94A3B8]">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-7 h-[2.5px] rounded bg-gradient-to-r from-[#22C55E] via-[#FACC15] to-[#EF4444]" />
                  <span>路况 畅→险</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block w-3.5 h-[2.5px] rounded bg-[#38BDF8]" />
                  <span className="text-[#7DD3FC]">水路</span>
                </span>
              </div>
            )}
            {dem.sourceLabel && (
              <div className="mt-1.5 pt-1.5 border-t border-[#1E293B] text-[10px] text-[#94A3B8] max-w-[215px] truncate">
                {dem.sourceLabel}
              </div>
            )}
          </div>
        )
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
          (() => {
            const diff = getCostDifficultyLabel(hoverInfo.cost, hoverInfo.isLand, hoverInfo.isRiver);
            return (
              <>
                <span>
                  {hoverInfo.lon.toFixed(2)}°E, {hoverInfo.lat.toFixed(2)}°N
                </span>
                <span className="text-[#334155]">·</span>
                <span>海拔 {hoverInfo.elev < 0 ? '海面' : `${hoverInfo.elev}m`}</span>
                <span className="text-[#334155]">·</span>
                <span className="flex items-center gap-1.5">
                  <span>
                    阻力 {!hoverInfo.isLand ? '海面' : hoverInfo.isRiver ? '水运' : `${hoverInfo.cost}×`}
                  </span>
                  <span className={`font-sans font-medium ${diff.colorClass}`}>{diff.label}</span>
                </span>
                <span className="text-[#334155]">·</span>
                <span className="text-[#E2E8F0] font-sans">归属：{hoverInfo.ownerName}</span>
                <span className="text-[#334155]">·</span>
                <span className="text-[#CBD5E1] font-sans">地理：{hoverInfo.regionName}</span>
              </>
            );
          })()
        ) : (
          <span className="font-sans">移动鼠标探查 DEM 海拔、通行阻力与地理归属 · 拖拽城池可实时校准</span>
        )}
      </div>

      {/* Bottom-right Zoom & View Controls */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute bottom-3 right-3 flex items-center gap-1 p-1 bg-[#0D141C]/92 border border-[#243040] rounded-md"
      >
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
