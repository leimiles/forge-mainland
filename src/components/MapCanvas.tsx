import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, Minus, Mountain, Plus } from 'lucide-react';
import {
  CHINA_BOUNDS,
  FACTIONS,
  GEO_REGIONS,
  getGraphNodeDisplayName,
  getRouteDisplayName,
  getSettlementDisplayName,
  getSettlementGeoRegionId,
  inferGeoRegionFromLonLat,
  isPresetHistoricalChokepoint,
  isPresetHistoricalSettlement,
} from '../data/warringStatesData';
import { getActiveRivers, getCoastlinePoints, lonLatToGrid } from '../engine/demGenerator';
import { GpuMapRenderer } from '../engine/gpuMapRenderer';
import {
  buildBatchedVectorPaths,
  ClippedRiverRenderItem,
  drawVectorOverlay,
  FactionLabelItem,
  GeoRegionLabelItem,
  hitTestVectorScene,
  hitTestVectorSceneCandidates,
  lonLatToWorld,
  MAX_ZOOM,
  snapScreenToVisibleWaterway,
  VectorRouteRenderItem,
  VectorSceneState,
  WORLD_H,
  WORLD_W,
  worldToLonLat,
} from '../engine/vectorOverlayRenderer';
import {
  costToRouteHex,
  evaluateNearestRiverFordSuitability,
  FORD_REQUIRED_WIDTH_M,
  getCachedRiverFordProfile,
  getCostDifficultyLabel,
  getFordSuitabilityLabel,
  projectPointToWaterways,
  sampleHDTraversalCostAt,
  WATERWAY_HEX,
} from '../engine/voronoiEngine';
import {
  Chokepoint,
  ChokepointKind,
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  LayerVisibility,
  MapRenderMode,
  RouteEdge,
  RouteProfileProbe,
  SelectedEntity,
  Settlement,
  ToolMode,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

export { lonLatToWorld, worldToLonLat };

const MIN_ZOOM = 1.0;

interface CameraState {
  zoom: number;
  panX: number;
  panY: number;
  baseScale: number;
  width: number;
  height: number;
  rectLeft: number;
  rectTop: number;
  initialized: boolean;
}

/**
 * Keeps the map canvas permanently locked and stable relative to the viewport:
 * - Never shrinks below 100% (MIN_ZOOM = 1.0)
 * - Centers cleanly on any axis that fits inside the viewport
 * - Strictly clamps to exact map edges on any axis larger than the viewport (zero drift / void)
 */
function clampCamera(cam: CameraState) {
  cam.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom));
  const scale = cam.baseScale * cam.zoom;
  const mapW = WORLD_W * scale;
  const mapH = WORLD_H * scale;

  if (mapW <= cam.width) {
    cam.panX = (cam.width - mapW) * 0.5;
  } else {
    cam.panX = Math.max(cam.width - mapW, Math.min(0, cam.panX));
  }

  if (mapH <= cam.height) {
    cam.panY = (cam.height - mapH) * 0.5;
  } else {
    cam.panY = Math.max(cam.height - mapH, Math.min(0, cam.panY));
  }
}

function canPanCamera(cam: CameraState): boolean {
  const scale = cam.baseScale * cam.zoom;
  return WORLD_W * scale > cam.width + 0.5 || WORLD_H * scale > cam.height + 0.5;
}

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
  routeProfileProbe?: RouteProfileProbe | null;
  cameraTarget: CameraTarget | null;
  onSelect: (entity: SelectedEntity) => void;
  onMoveSettlement: (id: string, lon: number, lat: number) => void;
  onMoveChokepoint: (id: string, lon: number, lat: number) => void;
  onFinishMoveNode?: (kind: 'settlement' | 'chokepoint', id: string, lon: number, lat: number) => void;
  onAddSettlement: (lon: number, lat: number) => void;
  onAddChokepoint: (lon: number, lat: number, kind: ChokepointKind) => void;
  onToggleRoute: (fromId: string, toId: string) => void;
}

interface HoverTelemetry {
  lon: number;
  lat: number;
  elev: number;
  ownerName: string;
  regionName: string;
  cost: number;
  isLand: boolean;
  isRiver: boolean;
}

interface CursorTelemetryHandle {
  update: (info: HoverTelemetry | null) => void;
}

const CursorTelemetryBar = React.memo(
  React.forwardRef<CursorTelemetryHandle>((_, ref) => {
    const [info, setInfo] = useState<HoverTelemetry | null>(null);
    useImperativeHandle(ref, () => ({ update: setInfo }), []);

    return (
      <div className="absolute bottom-3 left-3 flex items-center gap-3 px-3 py-1.5 bg-[#0D141C]/90 border border-[#243040] rounded-md text-xs text-[#94A3B8] font-mono tabular-nums pointer-events-none">
        {info ? (
          (() => {
            const diff = getCostDifficultyLabel(info.cost, info.isLand, info.isRiver);
            return (
              <>
                <span>
                  {info.lon.toFixed(2)}°E, {info.lat.toFixed(2)}°N
                </span>
                <span className="text-[#334155]">·</span>
                <span>海拔 {info.elev < 0 ? '海面' : `${info.elev}m`}</span>
                <span className="text-[#334155]">·</span>
                <span className="flex items-center gap-1.5">
                  <span>
                    阻力 {!info.isLand ? '海面' : info.isRiver ? '水运' : `${info.cost}×`}
                  </span>
                  <span className={`font-sans font-medium ${diff.colorClass}`}>{diff.label}</span>
                </span>
                <span className="text-[#334155]">·</span>
                <span className="text-[#E2E8F0] font-sans">归属：{info.ownerName}</span>
                <span className="text-[#334155]">·</span>
                <span className="text-[#CBD5E1] font-sans">地理：{info.regionName}</span>
              </>
            );
          })()
        ) : (
          <span className="font-sans">移动鼠标探查 DEM 海拔、通行阻力与地理归属 · 史实点位已锁定，自定义点位可拖拽</span>
        )}
      </div>
    );
  })
);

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
  routeProfileProbe,
  cameraTarget,
  onSelect,
  onMoveSettlement,
  onMoveChokepoint,
  onFinishMoveNode,
  onAddSettlement,
  onAddChokepoint,
  onToggleRoute,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const vectorCanvasRef = useRef<HTMLCanvasElement>(null);
  const gpuRendererRef = useRef<GpuMapRenderer | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const telemetryRef = useRef<CursorTelemetryHandle>(null);

  // Only React state needed for UI overlays (pan/zoom/hover trigger 0 MapCanvas re-renders!)
  const [connectStartId, setConnectStartId] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [profileLat, setProfileLat] = useState(31.0);

  // Live camera & cached rect refs (60-120fps viewport-space GPU + Retina 2D rendering, zero layout reflows)
  const cameraRef = useRef<CameraState>({
    zoom: MIN_ZOOM,
    panX: 0,
    panY: 0,
    baseScale: 1,
    width: WORLD_W,
    height: WORLD_H,
    rectLeft: 0,
    rectTop: 0,
    initialized: false,
  });
  const hoveredRouteIdRef = useRef<string | null>(null);
  const hoveredWaterFeatureRef = useRef<{ kind: 'river' | 'marsh'; id: string } | null>(null);
  const placementPreviewRef = useRef<{
    wx: number;
    wy: number;
    kind: ChokepointKind;
    blockedReason?: string;
    widthM?: number;
    riverName?: string;
  } | null>(null);
  const frameRafRef = useRef<number | null>(null);
  const pendingWheelRef = useRef<{ factor: number; clientX: number; clientY: number } | null>(null);
  const wheelActiveUntilRef = useRef(0);
  const hoverRafRef = useRef<number | null>(null);
  const pendingHoverClientRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragMoveRef = useRef<{
    type: 'settlement' | 'chokepoint';
    id: string;
    lon: number;
    lat: number;
  } | null>(null);
  const isInteractingRef = useRef(false);

  const dragStateRef = useRef<{
    type: 'pan' | 'settlement' | 'chokepoint' | null;
    id?: string;
    lastLon?: number;
    lastLat?: number;
    pendingClickHits?: Array<
      | { kind: 'route'; id: string }
      | { kind: 'river'; id: string }
      | { kind: 'marsh'; id: string }
    >;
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

  const settlementsById = useMemo(
    () => Object.fromEntries(settlements.map((s) => [s.id, s])),
    [settlements]
  );

  const chokepointsById = useMemo(
    () => Object.fromEntries(chokepoints.map((c) => [c.id, c])),
    [chokepoints]
  );

  // Precompute unified per-segment difficulty-colored route geometry & label anchors in world coords
  const routeItems = useMemo<VectorRouteRenderItem[]>(() => {
    const items: VectorRouteRenderItem[] = [];

    const computeLabelAnchor = (pts: [number, number][], perpShift = 0) => {
      if (pts.length < 2) {
        return { labelX: 0, labelY: 0, labelAngleRad: 0, worldLen: 0 };
      }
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

      const back = pts[Math.max(0, segIdx - 1)];
      const fwd = pts[Math.min(pts.length - 1, segIdx + 2)];
      const dx = fwd[0] - back[0];
      const dy = fwd[1] - back[1];
      const dLen = Math.hypot(dx, dy) || 1;
      let angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angleDeg > 90) angleDeg -= 180;
      if (angleDeg < -90) angleDeg += 180;
      angleDeg = Math.max(-52, Math.min(52, angleDeg));

      if (perpShift !== 0) {
        const nx = -dy / dLen;
        const ny = dx / dLen;
        mx += nx * perpShift;
        my += ny * perpShift;
      }

      return {
        labelX: mx,
        labelY: my,
        labelAngleRad: (angleDeg * Math.PI) / 180,
        worldLen: total,
      };
    };

    const computeBounds = (pts: [number, number][]) => {
      let minWx = Infinity;
      let maxWx = -Infinity;
      let minWy = Infinity;
      let maxWy = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const [wx, wy] = pts[i];
        if (wx < minWx) minWx = wx;
        if (wx > maxWx) maxWx = wx;
        if (wy < minWy) minWy = wy;
        if (wy > maxWy) maxWy = wy;
      }
      return { minWx, maxWx, minWy, maxWy };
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

    const waterWorldByPair = new Map<string, [number, number][]>();

    // First pass: waterways stay 100% locked to exact river centerlines (zero twisting/crossing!)
    for (const route of routes) {
      if (route.routeType !== 'river_way') continue;
      const a = settlementsById[route.from] ?? chokepointsById[route.from];
      const b = settlementsById[route.to] ?? chokepointsById[route.to];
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
      waterWorldByPair.set(pairKeyOf(route.from, route.to), worldPts);

      const anchor = computeLabelAnchor(worldPts, 6.2);
      const bounds = computeBounds(worldPts);
      items.push({
        id: route.id,
        route,
        worldPts,
        segments: [{ pts: worldPts, color: WATERWAY_HEX }],
        displayName: getRouteDisplayName(route, settlementsById, era, chokepointsById),
        ...anchor,
        ...bounds,
      });
    }

    // Second pass: land roads (gently offset onto riverbank where overlapping their twin waterway)
    for (const route of routes) {
      if (route.routeType === 'river_way') continue;
      const a = settlementsById[route.from] ?? chokepointsById[route.from];
      const b = settlementsById[route.to] ?? chokepointsById[route.to];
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
      const twinWater = waterWorldByPair.get(pairKeyOf(route.from, route.to));
      const dirSign = route.from < route.to ? 1 : -1;

      const worldPts: [number, number][] = baseWorld.map(([wx, wy], i) => {
        if (!twinWater || i === 0 || i === baseWorld.length - 1) return [wx, wy];
        let minD = Infinity;
        let nearX = wx;
        let nearY = wy;
        for (let j = 0; j < twinWater.length; j++) {
          const d = Math.hypot(wx - twinWater[j][0], wy - twinWater[j][1]);
          if (d < minD) {
            minD = d;
            nearX = twinWater[j][0];
            nearY = twinWater[j][1];
          }
        }
        if (minD >= 3.8) return [wx, wy];
        const endTaper = Math.min(1, i / 4, (baseWorld.length - 1 - i) / 4);
        const shift = 2.0 * (1 - minD / 3.8) * endTaper;
        // Push strictly outward on whichever bank the land road ALREADY occupies; never cross the river!
        if (minD > 0.35) {
          return [wx + ((wx - nearX) / minD) * shift, wy + ((wy - nearY) / minD) * shift];
        }
        const prev = baseWorld[Math.max(0, i - 2)];
        const next = baseWorld[Math.min(baseWorld.length - 1, i + 2)];
        const tx = next[0] - prev[0];
        const ty = next[1] - prev[1];
        const len = Math.hypot(tx, ty) || 1;
        return [wx + (-ty / len) * shift * dirSign, wy + (tx / len) * shift * dirSign];
      });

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

      const smoothCosts = rawCosts.map((c, idx) => {
        const prev = rawCosts[Math.max(0, idx - 1)];
        const next = rawCosts[Math.min(rawCosts.length - 1, idx + 1)];
        const avg = prev * 0.22 + c * 0.56 + next * 0.22;
        return Math.max(avg, c * 0.86);
      });

      const segments: { pts: [number, number][]; color: string }[] = [];
      let curColor = '';
      let curCoords: [number, number][] = [];

      const flush = () => {
        if (curCoords.length >= 2) {
          segments.push({ pts: curCoords, color: curColor });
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
      const bounds = computeBounds(worldPts);
      items.push({
        id: route.id,
        route,
        worldPts,
        segments,
        displayName: getRouteDisplayName(route, settlementsById, era, chokepointsById),
        ...anchor,
        ...bounds,
      });
    }

    return items;
  }, [routes, routePaths, settlementsById, chokepointsById, dem, config, era]);

  // Coastline-clipped rivers pre-projected to world coordinates (canals filtered by active era)
  const clippedRivers = useMemo<ClippedRiverRenderItem[]>(() => {
    const rawRivers = getActiveRivers(config.usePaleoGeography, era);
    const mask = dem.hdVisual ?? dem;
    const isLandAt = (lon: number, lat: number) => {
      const [gx, gy] = lonLatToGrid(lon, lat, mask.width, mask.height, dem.bounds);
      const ix = Math.max(0, Math.min(mask.width - 1, Math.round(gx)));
      const iy = Math.max(0, Math.min(mask.height - 1, Math.round(gy)));
      return mask.isLand[iy * mask.width + ix] === 1;
    };

    return rawRivers.map((river) => {
      const runs: [number, number][][] = [];
      let current: [number, number][] = [];

      for (let i = 0; i < river.points.length - 1; i++) {
        const [lo0, la0] = river.points[i];
        const [lo1, la1] = river.points[i + 1];
        const dist = Math.hypot(lo1 - lo0, la1 - la0);
        const steps = Math.max(1, Math.ceil(dist / 0.04));
        for (let k = i === 0 ? 0 : 1; k <= steps; k++) {
          const t = k / steps;
          const lo = lo0 + (lo1 - lo0) * t;
          const la = la0 + (la1 - la0) * t;
          if (isLandAt(lo, la)) {
            current.push([lo, la]);
          } else if (current.length >= 2) {
            runs.push(current);
            current = [];
          } else {
            current = [];
          }
        }
      }
      if (current.length >= 2) runs.push(current);

      const finalRuns = runs.length > 0 ? runs : [river.points];
      const mainRun = finalRuns.reduce(
        (best, cur) => (cur.length > best.length ? cur : best),
        finalRuns[0]
      );

      const worldRuns = finalRuns.map((run) => run.map(([lo, la]) => lonLatToWorld(lo, la)));
      const isTrunk = river.id.includes('yellow') || river.id.includes('yangtze');
      const isSecondary = !isTrunk && river.barrierStrength >= 0.45;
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

      const anchorRatios = isTrunk ? [0.34, 0.84] : [0.5];
      const anchors: { wx: number; wy: number; angleRad: number }[] = [];
      if (mainRun.length >= 2) {
        for (const ratio of anchorRatios) {
          const pIdx = Math.max(
            1,
            Math.min(mainRun.length - 2, Math.round((mainRun.length - 1) * ratio))
          );
          const prev = mainRun[Math.max(0, pIdx - 1)];
          const curr = mainRun[pIdx];
          const next = mainRun[Math.min(mainRun.length - 1, pIdx + 1)] ?? curr;
          const [px, py] = lonLatToWorld(prev[0], prev[1]);
          const [cx, cy] = lonLatToWorld(curr[0], curr[1]);
          const [nx, ny] = lonLatToWorld(next[0], next[1]);
          let angleDeg = (Math.atan2(ny - py, nx - px) * 180) / Math.PI;
          if (angleDeg > 90) angleDeg -= 180;
          if (angleDeg < -90) angleDeg += 180;
          angleDeg = Math.max(-55, Math.min(55, angleDeg));
          anchors.push({ wx: cx, wy: cy, angleRad: (angleDeg * Math.PI) / 180 });
        }
      }

      return { river, worldRuns, anchors, shortLabel, isTrunk, isSecondary };
    });
  }, [config.usePaleoGeography, era, dem]);

  const coastWorldPts = useMemo<[number, number][]>(() => {
    return getCoastlinePoints(config.usePaleoGeography).map(([lon, lat]) =>
      lonLatToWorld(lon, lat)
    );
  }, [config.usePaleoGeography]);

  // Pre-build world-space Path2D batches ONCE (collapses 800 stroke calls -> ~16 GPU-backed Path2D calls/frame!)
  const batchedPaths = useMemo(
    () => buildBatchedVectorPaths(routeItems, clippedRivers, coastWorldPts),
    [routeItems, clippedRivers, coastWorldPts]
  );

  // Compute largest contiguous territory centroid for each active faction
  const factionLabels = useMemo<FactionLabelItem[]>(() => {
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

    const results: FactionLabelItem[] = [];
    const UNIFORM_FACTION_FONT_SIZE = 15.5;
    for (const [fid, comp] of bestByFaction.entries()) {
      if (comp.count < 40) continue;
      const gx = comp.sumX / comp.count;
      const gy = comp.sumY / comp.count;
      const wx = (gx / (width - 1)) * WORLD_W;
      const wy = (gy / (height - 1)) * WORLD_H;
      const info = FACTIONS[fid];
      results.push({
        factionId: fid,
        name: info.name,
        x: wx,
        y: wy,
        fontSize: UNIFORM_FACTION_FONT_SIZE,
        color: info.textColor,
      });
    }

    return results;
  }, [voronoi, settlements, era]);

  // Compute largest contiguous territory centroid for each Geographic Macro-Region
  const geoRegionLabels = useMemo<GeoRegionLabelItem[]>(() => {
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

    const results: GeoRegionLabelItem[] = [];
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

  // Sample West-to-East DEM elevation profile along selected latitude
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

  // Always-fresh scene snapshot ref so rAF render & pointer hit-tests never hold stale closures
  const fordHighlightRuns = useMemo(() => {
    if (toolMode !== 'add_chokepoint') return null;
    const rivers = getActiveRivers(config.usePaleoGeography, era);
    const suitable: [number, number][][] = [];
    const unsuitable: [number, number][][] = [];
    for (const rv of rivers) {
      if (rv.points.length < 2) continue;
      const prof = getCachedRiverFordProfile(rv, dem, config.usePaleoGeography);
      if (prof.maxWidthM < FORD_REQUIRED_WIDTH_M) continue;
      for (const run of prof.suitableRuns) {
        if (run.length >= 2) suitable.push(run.map(([lo, la]) => lonLatToWorld(lo, la)));
      }
      for (const u of prof.unsuitableWideRuns) {
        if (u.coords.length >= 2) unsuitable.push(u.coords.map(([lo, la]) => lonLatToWorld(lo, la)));
      }
    }
    return { suitable, unsuitable };
  }, [toolMode, dem, config.usePaleoGeography, era]);

  const scenePropsRef = useRef({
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
    fordHighlightRuns,
    era,
    config,
    layers,
    renderMode,
    toolMode,
    selected,
    routeProfileProbe,
    connectStartId,
    showProfile,
    profileLat,
  });
  scenePropsRef.current = {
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
    fordHighlightRuns,
    era,
    config,
    layers,
    renderMode,
    toolMode,
    selected,
    routeProfileProbe,
    connectStartId,
    showProfile,
    profileLat,
  };

  const buildVectorSceneState = useCallback((): VectorSceneState => {
    const cam = cameraRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const s = scenePropsRef.current;
    return {
      viewportW: cam.width,
      viewportH: cam.height,
      dpr,
      panX: cam.panX,
      panY: cam.panY,
      scale: cam.baseScale * cam.zoom,
      zoom: cam.zoom,
      dem: s.dem,
      voronoi: s.voronoi,
      settlements: s.settlements,
      chokepoints: s.chokepoints,
      routes: s.routes,
      routeItems: s.routeItems,
      clippedRivers: s.clippedRivers,
      batchedPaths: s.batchedPaths,
      factionLabels: s.factionLabels,
      geoRegionLabels: s.geoRegionLabels,
      era: s.era,
      config: s.config,
      layers: s.layers,
      renderMode: s.renderMode,
      toolMode: s.toolMode,
      selected: s.selected,
      connectStartId: s.connectStartId,
      hoveredRouteId: hoveredRouteIdRef.current,
      hoveredWaterFeature: hoveredWaterFeatureRef.current,
      placementPreview: placementPreviewRef.current,
      fordHighlightRuns: s.fordHighlightRuns,
      routeProfileProbe: s.routeProfileProbe,
      showProfile: s.showProfile,
      profileLat: s.profileLat,
    };
  }, []);

  // Unified single-vsync frame executor: applies any coalesced wheel zoom + renders GPU & Retina 2D ONCE per frame
  const renderNow = useCallback(() => {
    const cam = cameraRef.current;
    if (cam.width <= 0 || cam.height <= 0) return;

    // Apply coalesced wheel delta inside the exact same rAF frame (zero double-rendering!)
    const pendingWheel = pendingWheelRef.current;
    if (pendingWheel) {
      pendingWheelRef.current = null;
      const oldScale = cam.baseScale * cam.zoom;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom * pendingWheel.factor));
      if (nextZoom !== cam.zoom) {
        const newScale = cam.baseScale * nextZoom;
        const mx = pendingWheel.clientX - cam.rectLeft;
        const my = pendingWheel.clientY - cam.rectTop;
        const wx = (mx - cam.panX) / oldScale;
        const wy = (my - cam.panY) / oldScale;

        cam.zoom = nextZoom;
        cam.panX = mx - wx * newScale;
        cam.panY = my - wy * newScale;
      }
    }

    // Always enforce strict viewport clamping so the map never drifts or exposes void
    clampCamera(cam);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const scale = cam.baseScale * cam.zoom;
    const s = scenePropsRef.current;

    // 1. Hardware GPU viewport-space pass (WebGPU or WebGL2, 1-tap pre-baked bicubic DEM + crisp Voronoi)
    if (gpuRendererRef.current) {
      try {
        gpuRendererRef.current.render({
          viewportW: cam.width,
          viewportH: cam.height,
          dpr,
          panX: cam.panX,
          panY: cam.panY,
          scale,
          worldW: WORLD_W,
          worldH: WORLD_H,
          renderMode: s.renderMode,
          showSettlements: s.layers.settlements,
          showRivers: s.layers.rivers,
          showContours: s.layers.contours,
          zoom: cam.zoom,
          config: s.config,
          hasSelectedSettlement: s.selected?.kind === 'settlement',
          hasSelectedFaction: s.selected?.kind === 'faction',
          hasSelectedRegion: s.selected?.kind === 'geoRegion',
        });
      } catch {
        // Ignore transient GPU context/swapchain error
      }
    }

    // 2. Full-Retina viewport-space 2D Path2D-batched & Sprite-Atlas overlay pass (<1ms)
    if (vectorCanvasRef.current) {
      try {
        drawVectorOverlay(vectorCanvasRef.current, buildVectorSceneState());
      } catch (err) {
        console.error('[MapCanvas] drawVectorOverlay error:', err);
      }
    }

    // 3. Direct DOM update for zoom % label (0 React re-renders across entire 100%-800% range)
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
    }
  }, [buildVectorSceneState]);

  const scheduleFrame = useCallback(() => {
    if (frameRafRef.current !== null) return;
    frameRafRef.current = window.requestAnimationFrame(() => {
      frameRafRef.current = null;
      renderNow();
    });
  }, [renderNow]);

  // Initialize WebGPU / WebGL2 hardware renderer once on mount with automatic GPU context-loss recovery
  useEffect(() => {
    const canvas = gpuCanvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let activeRenderer: GpuMapRenderer | null = null;
    let recoveryTimer: number | null = null;
    let recoveryAttempts = 0;
    const MAX_RECOVERY_ATTEMPTS = 4;

    const mountRenderer = () => {
      if (cancelled) return;
      if (activeRenderer) {
        activeRenderer.dispose(false);
        activeRenderer = null;
        gpuRendererRef.current = null;
      }

      const renderer = new GpuMapRenderer(canvas, {
        onContextLost: () => {
          if (cancelled || recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) return;
          // WebGPU device.lost needs explicit re-init; WebGL2 waits for webglcontextrestored (or fallback retry)
          if (renderer.backend === 'none') {
            recoveryAttempts++;
            if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
            recoveryTimer = window.setTimeout(() => {
              recoveryTimer = null;
              mountRenderer();
            }, 320);
          }
        },
        onContextRestored: () => {
          if (cancelled || recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) return;
          recoveryAttempts++;
          mountRenderer();
        },
      });
      activeRenderer = renderer;
      gpuRendererRef.current = renderer;

      renderer
        .init()
        .then((backend) => {
          if (cancelled || activeRenderer !== renderer) return;
          if (backend === 'none') return;
          const s = scenePropsRef.current;
          renderer.uploadDEM(s.dem);
          renderer.uploadVoronoiGrid(s.voronoi, s.settlements, s.era);
          renderer.uploadPalette(s.settlements, s.era, s.selected);
          scheduleFrame();
        })
        .catch(() => {
          // Keep 2D vector overlay responsive even if GPU backend init fails
          scheduleFrame();
        });
    };

    mountRenderer();

    return () => {
      cancelled = true;
      if (recoveryTimer !== null) {
        window.clearTimeout(recoveryTimer);
        recoveryTimer = null;
      }
      if (activeRenderer) {
        activeRenderer.dispose(true);
        activeRenderer = null;
      }
      gpuRendererRef.current = null;
      if (frameRafRef.current !== null) {
        window.cancelAnimationFrame(frameRafRef.current);
        frameRafRef.current = null;
      }
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (vectorCanvasRef.current) {
        vectorCanvasRef.current.width = 0;
        vectorCanvasRef.current.height = 0;
      }
    };
  }, [scheduleFrame]);

  // Upload & GPU-bake 2x Catmull-Rom DEM once whenever DEM changes
  useEffect(() => {
    const r = gpuRendererRef.current;
    if (!r || r.backend === 'none') return;
    r.uploadDEM(dem);
    scheduleFrame();
  }, [dem, scheduleFrame]);

  // Upload Voronoi ownership grid ONLY when territory topology or era changes (NOT on selection clicks!)
  useEffect(() => {
    const r = gpuRendererRef.current;
    if (!r || r.backend === 'none') return;
    r.uploadVoronoiGrid(voronoi, settlements, era);
    scheduleFrame();
  }, [voronoi, settlements, era, scheduleFrame]);

  // Upload 4KB selection/color palette (<0.05ms) when selection or era changes
  useEffect(() => {
    const r = gpuRendererRef.current;
    if (!r || r.backend === 'none') return;
    r.uploadPalette(settlements, era, selected);
    scheduleFrame();
  }, [settlements, era, selected, scheduleFrame]);

  // Redraw vector & GPU frame whenever visual state changes
  useEffect(() => {
    if (toolMode !== 'add_chokepoint') {
      placementPreviewRef.current = null;
    }
    scheduleFrame();
  }, [
    batchedPaths,
    factionLabels,
    geoRegionLabels,
    chokepoints,
    config,
    layers,
    renderMode,
    toolMode,
    connectStartId,
    routeProfileProbe,
    showProfile,
    profileLat,
    scheduleFrame,
  ]);

  // Track container dimensions cleanly across window maximize / minimize / restore / drag resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      // Ignore 0x0 (e.g. minimized window or hidden tab)
      if (rect.width <= 1 || rect.height <= 1) return;
      const cam = cameraRef.current;
      const nextBaseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
      cam.rectLeft = rect.left;
      cam.rectTop = rect.top;

      if (!cam.initialized || cam.zoom <= MIN_ZOOM) {
        cam.initialized = true;
        cam.width = rect.width;
        cam.height = rect.height;
        cam.baseScale = nextBaseScale;
        cam.zoom = MIN_ZOOM;
        clampCamera(cam);
      } else {
        const oldScale = cam.baseScale * cam.zoom;
        const centerWx = (cam.width / 2 - cam.panX) / oldScale;
        const centerWy = (cam.height / 2 - cam.panY) / oldScale;
        cam.width = rect.width;
        cam.height = rect.height;
        cam.baseScale = nextBaseScale;
        const newScale = nextBaseScale * cam.zoom;
        cam.panX = rect.width / 2 - centerWx * newScale;
        cam.panY = rect.height / 2 - centerWy * newScale;
        clampCamera(cam);
      }
      scheduleFrame();
    };

    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    window.addEventListener('resize', syncSize, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncSize);
      if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
    };
  }, [scheduleFrame]);

  // Smooth jump to camera bookmark / selected table row / GeoRegion detail view
  useEffect(() => {
    if (!cameraTarget || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const nextBaseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    const [wx, wy] = lonLatToWorld(cameraTarget.lon, cameraTarget.lat);
    const cam = cameraRef.current;
    cam.rectLeft = rect.left;
    cam.rectTop = rect.top;
    cam.width = rect.width;
    cam.height = rect.height;
    cam.baseScale = nextBaseScale;
    cam.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cameraTarget.zoom));
    const scale = nextBaseScale * cam.zoom;
    cam.panX = rect.width / 2 - wx * scale;
    cam.panY = rect.height / 2 - wy * scale;
    cam.initialized = true;
    clampCamera(cam);
    scheduleFrame();
  }, [cameraTarget, scheduleFrame]);

  // Native non-passive wheel listener: zero-layout-reflow, single-rAF coalesced cursor-anchored zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      let deltaPx = e.deltaY;
      if (e.deltaMode === 1) deltaPx *= 18;
      else if (e.deltaMode === 2) deltaPx *= 300;
      const clamped = Math.max(-140, Math.min(140, deltaPx));
      const factor = Math.exp(-clamped * (e.ctrlKey ? 0.006 : 0.0024));

      const now = performance.now();
      if (now >= wheelActiveUntilRef.current) {
        const r = el.getBoundingClientRect();
        cameraRef.current.rectLeft = r.left;
        cameraRef.current.rectTop = r.top;
      }
      wheelActiveUntilRef.current = now + 140;
      if (pendingWheelRef.current) {
        pendingWheelRef.current.factor *= factor;
        pendingWheelRef.current.clientX = e.clientX;
        pendingWheelRef.current.clientY = e.clientY;
      } else {
        pendingWheelRef.current = { factor, clientX: e.clientX, clientY: e.clientY };
      }
      scheduleFrame();
    };

    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [scheduleFrame]);

  const clientToLocal = (clientX: number, clientY: number): [number, number] => {
    const cam = cameraRef.current;
    return [clientX - cam.rectLeft, clientY - cam.rectTop];
  };

  const clientToWorld = (clientX: number, clientY: number): [number, number] => {
    const cam = cameraRef.current;
    const scale = cam.baseScale * cam.zoom;
    return [(clientX - cam.rectLeft - cam.panX) / scale, (clientY - cam.rectTop - cam.panY) / scale];
  };

  // Unified pointer handlers powered by <0.15ms pure-math spatial hit testing
  const handlePointerDownCanvas = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (containerRef.current) {
      const r = containerRef.current.getBoundingClientRect();
      cameraRef.current.rectLeft = r.left;
      cameraRef.current.rectTop = r.top;
    }

    if (toolMode === 'add_settlement' || toolMode === 'add_chokepoint') {
      const [sx, sy] = clientToLocal(e.clientX, e.clientY);
      const [wx, wy] = clientToWorld(e.clientX, e.clientY);
      const [lon, lat] = worldToLonLat(wx, wy);
      if (
        lon >= CHINA_BOUNDS.lonMin &&
        lon <= CHINA_BOUNDS.lonMax &&
        lat >= CHINA_BOUNDS.latMin &&
        lat <= CHINA_BOUNDS.latMax
      ) {
        if (toolMode === 'add_settlement') {
          onAddSettlement(lon, lat);
        } else {
          const scene = buildVectorSceneState();
          const pxPerKm = (cameraRef.current.baseScale * cameraRef.current.zoom) / 2.2;
          const snapDistKm = Math.max(12, Math.min(26, 16 / Math.max(0.4, pxPerKm)));
          const riverEval = evaluateNearestRiverFordSuitability(
            lon,
            lat,
            dem,
            config.usePaleoGeography,
            snapDistKm
          );
          const waterSnap = snapScreenToVisibleWaterway(sx, sy, scene, 14);
          placementPreviewRef.current = null;
          if (riverEval && riverEval.estimatedWidthM >= FORD_REQUIRED_WIDTH_M) {
            onAddChokepoint(
              Number(riverEval.snappedLon.toFixed(4)),
              Number(riverEval.snappedLat.toFixed(4)),
              'river_ford'
            );
          } else if (waterSnap) {
            onAddChokepoint(
              Number(waterSnap.lon.toFixed(4)),
              Number(waterSnap.lat.toFixed(4)),
              'river_ford'
            );
          } else {
            onAddChokepoint(Number(lon.toFixed(3)), Number(lat.toFixed(3)), 'mountain_pass');
          }
        }
      }
      return;
    }

    const [sx, sy] = clientToLocal(e.clientX, e.clientY);
    const candidates = hitTestVectorSceneCandidates(sx, sy, buildVectorSceneState());
    const topHit = candidates[0] ?? null;

    if (topHit) {
      if (topHit.kind === 'settlement') {
        if (toolMode === 'connect_route') {
          if (!connectStartId) {
            setConnectStartId(topHit.id);
            onSelect({ kind: 'settlement', id: topHit.id });
          } else if (connectStartId === topHit.id) {
            setConnectStartId(null);
          } else {
            onToggleRoute(connectStartId, topHit.id);
            setConnectStartId(null);
          }
          return;
        }
        onSelect({ kind: 'settlement', id: topHit.id });
        if (toolMode === 'select' && !isPresetHistoricalSettlement(topHit.id)) {
          dragStateRef.current = {
            type: 'settlement',
            id: topHit.id,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startPanX: cameraRef.current.panX,
            startPanY: cameraRef.current.panY,
            moved: false,
          };
          isInteractingRef.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
        return;
      }

      if (topHit.kind === 'chokepoint') {
        if (toolMode === 'connect_route') {
          if (!connectStartId) {
            setConnectStartId(topHit.id);
            onSelect({ kind: 'chokepoint', id: topHit.id });
          } else if (connectStartId === topHit.id) {
            setConnectStartId(null);
          } else {
            onToggleRoute(connectStartId, topHit.id);
            setConnectStartId(null);
          }
          return;
        }
        onSelect({ kind: 'chokepoint', id: topHit.id });
        if (toolMode === 'select' && !isPresetHistoricalChokepoint(topHit.id)) {
          dragStateRef.current = {
            type: 'chokepoint',
            id: topHit.id,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startPanX: cameraRef.current.panX,
            startPanY: cameraRef.current.panY,
            moved: false,
          };
          isInteractingRef.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
        return;
      }
    }

    // Unified click-to-select + drag-to-pan for routes, natural rivers, lakes/marshes, and open territory.
    // Cursor stays unchanged until movement exceeds the 5px drag threshold so crisp clicks never flicker to grabbing.
    const pendingClickHits = candidates.filter(
      (
        c
      ): c is
        | { kind: 'route'; id: string }
        | { kind: 'river'; id: string }
        | { kind: 'marsh'; id: string } =>
        c.kind === 'route' || c.kind === 'river' || c.kind === 'marsh'
    );

    dragStateRef.current = {
      type: 'pan',
      pendingClickHits: pendingClickHits.length > 0 ? pendingClickHits : undefined,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: cameraRef.current.panX,
      startPanY: cameraRef.current.panY,
      moved: false,
    };
    isInteractingRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;

    if (drag.type) {
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;

      if (drag.type === 'pan') {
        if (!drag.moved) {
          if (Math.hypot(dx, dy) <= 5) return;
          drag.moved = true;
          // Rebase start anchor at threshold crossing so panning begins smoothly without a 5px jump
          drag.startClientX = e.clientX;
          drag.startClientY = e.clientY;
          drag.startPanX = cameraRef.current.panX;
          drag.startPanY = cameraRef.current.panY;
          if (containerRef.current && canPanCamera(cameraRef.current)) {
            containerRef.current.style.cursor = 'grabbing';
          }
          return;
        }
        const cam = cameraRef.current;
        const rawPanX = drag.startPanX + dx;
        const rawPanY = drag.startPanY + dy;
        cam.panX = rawPanX;
        cam.panY = rawPanY;
        clampCamera(cam);
        if (cam.panX !== rawPanX) {
          drag.startPanX = cam.panX;
          drag.startClientX = e.clientX;
        }
        if (cam.panY !== rawPanY) {
          drag.startPanY = cam.panY;
          drag.startClientY = e.clientY;
        }
        scheduleFrame();
        return;
      }

      if (Math.hypot(dx, dy) > 3) drag.moved = true;

      const [wx, wy] = clientToWorld(e.clientX, e.clientY);
      const [lon, lat] = worldToLonLat(wx, wy);
      if (drag.type === 'settlement' && drag.id && !isPresetHistoricalSettlement(drag.id)) {
        const clampedLon = Math.max(CHINA_BOUNDS.lonMin + 0.2, Math.min(CHINA_BOUNDS.lonMax - 0.2, lon));
        const clampedLat = Math.max(CHINA_BOUNDS.latMin + 0.2, Math.min(CHINA_BOUNDS.latMax - 0.2, lat));
        const nextLon = Number(clampedLon.toFixed(3));
        const nextLat = Number(clampedLat.toFixed(3));
        drag.lastLon = nextLon;
        drag.lastLat = nextLat;
        pendingDragMoveRef.current = {
          type: 'settlement',
          id: drag.id,
          lon: nextLon,
          lat: nextLat,
        };
      } else if (drag.type === 'chokepoint' && drag.id && !isPresetHistoricalChokepoint(drag.id)) {
        const draggedCp = chokepoints.find((c) => c.id === drag.id);
        if (draggedCp?.kind === 'river_ford') {
          // 津渡不可自由拖拽，只能沿连通水路航道曲线平滑滑动
          const snapped = projectPointToWaterways(lon, lat, routes, routePaths);
          if (snapped) {
            const nextLon = Number(snapped.lon.toFixed(4));
            const nextLat = Number(snapped.lat.toFixed(4));
            drag.lastLon = nextLon;
            drag.lastLat = nextLat;
            pendingDragMoveRef.current = {
              type: 'chokepoint',
              id: drag.id,
              lon: nextLon,
              lat: nextLat,
            };
          }
        } else {
          const clampedLon = Math.max(CHINA_BOUNDS.lonMin + 0.2, Math.min(CHINA_BOUNDS.lonMax - 0.2, lon));
          const clampedLat = Math.max(CHINA_BOUNDS.latMin + 0.2, Math.min(CHINA_BOUNDS.latMax - 0.2, lat));
          const nextLon = Number(clampedLon.toFixed(3));
          const nextLat = Number(clampedLat.toFixed(3));
          drag.lastLon = nextLon;
          drag.lastLat = nextLat;
          pendingDragMoveRef.current = {
            type: 'chokepoint',
            id: drag.id,
            lon: nextLon,
            lat: nextLat,
          };
        }
      }
      if (pendingDragMoveRef.current && dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          const pending = pendingDragMoveRef.current;
          pendingDragMoveRef.current = null;
          if (!pending) return;
          if (pending.type === 'settlement') {
            onMoveSettlement(pending.id, pending.lon, pending.lat);
          } else {
            onMoveChokepoint(pending.id, pending.lon, pending.lat);
          }
        });
      }
      return;
    }

    // Throttle hover hit-testing + bottom-left telemetry via rAF (skip during active pan/wheel!)
    if (performance.now() < wheelActiveUntilRef.current) return;
    pendingHoverClientRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (hoverRafRef.current === null) {
      hoverRafRef.current = window.requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const pt = pendingHoverClientRef.current;
        if (
          !pt ||
          isInteractingRef.current ||
          performance.now() < wheelActiveUntilRef.current ||
          !containerRef.current
        ) {
          return;
        }

        const [sx, sy] = clientToLocal(pt.clientX, pt.clientY);
        const scene = buildVectorSceneState();
        const hit = hitTestVectorScene(sx, sy, scene);

        // Update route & natural river/lake hover highlights directly without React state
        const nextHoverRoute = hit?.kind === 'route' ? hit.id : null;
        const nextHoverWater =
          hit && (hit.kind === 'river' || hit.kind === 'marsh') ? hit : null;
        const prevWater = hoveredWaterFeatureRef.current;
        const waterChanged =
          (prevWater?.kind ?? null) !== (nextHoverWater?.kind ?? null) ||
          (prevWater?.id ?? null) !== (nextHoverWater?.id ?? null);
        if (nextHoverRoute !== hoveredRouteIdRef.current || waterChanged) {
          hoveredRouteIdRef.current = nextHoverRoute;
          hoveredWaterFeatureRef.current = nextHoverWater;
          scheduleFrame();
        }

        // Update cursor directly via DOM style
        if (toolMode === 'add_settlement' || toolMode === 'add_chokepoint') {
          containerRef.current.style.cursor = 'crosshair';
        } else if (toolMode === 'connect_route' || hit !== null) {
          containerRef.current.style.cursor = 'pointer';
        } else {
          containerRef.current.style.cursor = canPanCamera(cameraRef.current) ? 'grab' : 'default';
        }

        // Update isolated bottom-left cursor telemetry bar
        const [wx, wy] = clientToWorld(pt.clientX, pt.clientY);
        const [lon, lat] = worldToLonLat(wx, wy);

        // Live snap preview when placing 关隘 / 津渡
        if (toolMode === 'add_chokepoint') {
          const inBounds =
            lon >= CHINA_BOUNDS.lonMin &&
            lon <= CHINA_BOUNDS.lonMax &&
            lat >= CHINA_BOUNDS.latMin &&
            lat <= CHINA_BOUNDS.latMax;
          if (inBounds) {
            const pxPerKm = (cameraRef.current.baseScale * cameraRef.current.zoom) / 2.2;
            const snapDistKm = Math.max(12, Math.min(26, 16 / Math.max(0.4, pxPerKm)));
            const riverEval = evaluateNearestRiverFordSuitability(
              lon,
              lat,
              dem,
              config.usePaleoGeography,
              snapDistKm
            );
            const snap = snapScreenToVisibleWaterway(sx, sy, scene, 14);
            if (riverEval && riverEval.estimatedWidthM >= FORD_REQUIRED_WIDTH_M) {
              const [rwx, rwy] = lonLatToWorld(riverEval.snappedLon, riverEval.snappedLat);
              placementPreviewRef.current = {
                wx: rwx,
                wy: rwy,
                kind: 'river_ford',
                widthM: riverEval.estimatedWidthM,
                riverName: riverEval.river.name,
                blockedReason:
                  riverEval.suitability === 'suitable'
                    ? undefined
                    : getFordSuitabilityLabel(riverEval.suitability),
              };
            } else if (snap) {
              placementPreviewRef.current = {
                wx: snap.wx,
                wy: snap.wy,
                kind: 'river_ford',
                widthM: riverEval?.estimatedWidthM,
                riverName: riverEval?.river.name,
              };
            } else {
              placementPreviewRef.current = {
                wx,
                wy,
                kind: 'mountain_pass',
                widthM: riverEval ? riverEval.estimatedWidthM : undefined,
              };
            }
          } else {
            placementPreviewRef.current = null;
          }
          scheduleFrame();
        } else if (placementPreviewRef.current !== null) {
          placementPreviewRef.current = null;
          scheduleFrame();
        }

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

          telemetryRef.current?.update({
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
          telemetryRef.current?.update(null);
        }
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const pending = pendingDragMoveRef.current;
    pendingDragMoveRef.current = null;
    if (pending) {
      if (pending.type === 'settlement') {
        onMoveSettlement(pending.id, pending.lon, pending.lat);
      } else {
        onMoveChokepoint(pending.id, pending.lon, pending.lat);
      }
    }
    const drag = dragStateRef.current;
    if (
      (drag.type === 'settlement' || drag.type === 'chokepoint') &&
      drag.id &&
      drag.moved &&
      onFinishMoveNode
    ) {
      const finalLon = pending ? pending.lon : drag.lastLon;
      const finalLat = pending ? pending.lat : drag.lastLat;
      if (finalLon !== undefined && finalLat !== undefined) {
        onFinishMoveNode(drag.type, drag.id, finalLon, finalLat);
      }
    }
    drag.lastLon = undefined;
    drag.lastLat = undefined;
    isInteractingRef.current = false;
    if (containerRef.current && drag.type === 'pan') {
      const overInteractive = !drag.moved && Boolean(drag.pendingClickHits?.length);
      containerRef.current.style.cursor = overInteractive
        ? 'pointer'
        : canPanCamera(cameraRef.current)
          ? 'grab'
          : 'default';
    }

    if (drag.type === 'pan' && !drag.moved && toolMode === 'select') {
      if (drag.pendingClickHits && drag.pendingClickHits.length > 0) {
        const hits = drag.pendingClickHits;
        const currentIdx = selected
          ? hits.findIndex((h) => h.kind === selected.kind && h.id === selected.id)
          : -1;
        const nextHit =
          hits.length > 1 && currentIdx >= 0
            ? hits[(currentIdx + 1) % hits.length]
            : hits[0];
        onSelect(nextHit);
        dragStateRef.current.type = null;
        dragStateRef.current.pendingClickHits = undefined;
        return;
      }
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

  const resetView = () => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cam = cameraRef.current;
    cam.rectLeft = rect.left;
    cam.rectTop = rect.top;
    cam.width = rect.width;
    cam.height = rect.height;
    cam.baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    cam.zoom = MIN_ZOOM;
    clampCamera(cam);
    scheduleFrame();
  };

  const adjustZoom = (mult: number) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cam = cameraRef.current;
    cam.rectLeft = rect.left;
    cam.rectTop = rect.top;
    cam.width = rect.width;
    cam.height = rect.height;
    cam.baseScale = Math.min(rect.width / WORLD_W, rect.height / WORLD_H);
    const oldScale = cam.baseScale * cam.zoom;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom * mult));
    const newScale = cam.baseScale * nextZoom;
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const wx = (cx - cam.panX) / oldScale;
    const wy = (cy - cam.panY) / oldScale;
    cam.zoom = nextZoom;
    cam.panX = cx - wx * newScale;
    cam.panY = cy - wy * newScale;
    clampCamera(cam);
    scheduleFrame();
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDownCanvas}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        if (dragRafRef.current !== null) {
          window.cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = null;
        }
        pendingDragMoveRef.current = null;
        isInteractingRef.current = false;
        dragStateRef.current.type = null;
      }}
      onPointerLeave={() => {
        telemetryRef.current?.update(null);
        let needsRedraw = false;
        if (hoveredRouteIdRef.current !== null) {
          hoveredRouteIdRef.current = null;
          needsRedraw = true;
        }
        if (hoveredWaterFeatureRef.current !== null) {
          hoveredWaterFeatureRef.current = null;
          needsRedraw = true;
        }
        if (placementPreviewRef.current !== null) {
          placementPreviewRef.current = null;
          needsRedraw = true;
        }
        if (needsRedraw) scheduleFrame();
      }}
      className="relative flex-1 h-full overflow-hidden bg-[#090F16] select-none cursor-default"
      style={{ contain: 'layout style' }}
    >
      {/* Layer 1: Native WebGPU (with WebGL2 fallback) Full-Retina Viewport Shader Canvas */}
      <canvas
        ref={gpuCanvasRef}
        className="absolute inset-0 w-full h-full block pointer-events-none"
      />

      {/* Layer 2: Full-Retina Viewport-Space 2D Vector & Cartographic Typography Overlay */}
      <canvas
        ref={vectorCanvasRef}
        className="absolute inset-0 w-full h-full block pointer-events-none"
      />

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
            {(layers.landRoutes || layers.waterRoutes) && (
              <div className="mt-2 pt-1.5 border-t border-[#1E293B] flex items-center justify-between gap-2 text-[10px] text-[#94A3B8]">
                {layers.landRoutes && (
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block w-7 h-[2.5px] rounded bg-gradient-to-r from-[#22C55E] via-[#FACC15] to-[#EF4444]" />
                    <span>陆路 畅→险</span>
                  </span>
                )}
                {layers.waterRoutes && (
                  <span className="flex items-center gap-1">
                    <span className="inline-block w-3.5 h-[2.5px] rounded bg-[#38BDF8]" />
                    <span className="text-[#7DD3FC]">水路</span>
                  </span>
                )}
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

      {/* Top-Right Overlay: Elevation Cross-Section */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        className="absolute top-3 right-3 flex flex-col items-end gap-2 pointer-events-auto"
      >
        <div className="w-[290px] bg-[#0D141C]/92 border border-[#243040] rounded-md shadow-lg overflow-hidden">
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
      </div>

      {/* Mode Hint Banner when placing nodes or connecting routes */}
      {toolMode !== 'select' && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-[#111822]/95 border border-[#D99B26]/50 rounded-md text-xs text-[#F5D38E] shadow-lg pointer-events-none">
          {toolMode === 'add_settlement' && '点击陆地任意位置添加新城池，Voronoi 疆域将实时重算'}
          {toolMode === 'add_chokepoint' &&
            '青绿高亮为宽河宜渡段（点击放置津渡），红虚线为急流/峡谷/沼泽不宜建渡，其余陆地放置关隘'}
          {toolMode === 'connect_route' &&
            (connectStartId
              ? `已选「${getGraphNodeDisplayName(connectStartId, settlementsById, chokepointsById, era)}」：请点击绿环标出的城池 / 关隘 / 津渡建路或断路（大河阻隔须经津渡分段）`
              : '点击起点城池、关隘或津渡：支持相邻节点沿真实地形寻路建道，跨大河陆路须经津渡')}
        </div>
      )}

      {/* Bottom-left Isolated Cartographic Cursor Telemetry */}
      <CursorTelemetryBar ref={telemetryRef} />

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
        <span
          ref={zoomLabelRef}
          className="px-1.5 text-[11px] font-mono tabular-nums text-[#94A3B8] min-w-[38px] text-center"
        >
          100%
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
