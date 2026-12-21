import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  GitBranch,
  MapPin,
  MousePointer2,
  RotateCcw,
  Shield,
  Upload,
} from 'lucide-react';
import { DataTableView } from './components/DataTableView';
import { IndustryReferenceView } from './components/IndustryReferenceView';
import { InspectorPanel } from './components/InspectorPanel';
import { CameraTarget, MapCanvas } from './components/MapCanvas';
import { SchemaView } from './components/SchemaView';
import {
  ERA_METADATA,
  GEO_REGIONS,
  getSettlementDisplayName,
  INITIAL_CHOKEPOINTS,
  INITIAL_ROUTES,
  INITIAL_SETTLEMENTS,
  isPresetHistoricalChokepoint,
  isPresetHistoricalSettlement,
  PRESET_CHOKEPOINT_COORDS,
  PRESET_SETTLEMENT_COORDS,
} from './data/warringStatesData';
import {
  buildDEMFromRaster,
  decodeUploadedDEMImage,
  generateChinaDEM,
  loadRealChinaSRTM,
  RawElevationRaster,
} from './engine/demGenerator';
import {
  buildGeoRegionGeoJSON,
  buildMasterGeoJSON,
  triggerFileDownload,
} from './engine/exporters';
import {
  getChokepointCameraFocusZoom,
  getTierCameraFocusZoom,
} from './engine/vectorOverlayRenderer';
import {
  computeAllRoutePaths,
  computeVoronoiTerritories,
  detectMajorRiverCrossingForLandRoute,
  evaluateNearestRiverFordSuitability,
  haversineKm,
  isFordSuitabilityBlocked,
} from './engine/voronoiEngine';
import {
  Chokepoint,
  ChokepointFactionId,
  ChokepointKind,
  ChokepointTier,
  EraId,
  FactionId,
  GeoRegionId,
  LayerVisibility,
  MapRenderMode,
  RouteEdge,
  RouteNameSource,
  RouteProfileProbe,
  RouteType,
  SelectedEntity,
  Settlement,
  SettlementTier,
  ToolMode,
  VoronoiConfig,
  WorkspaceTab,
} from './types/mapTypes';

const STORAGE_KEY = 'jiuzhou_slg_workbench_v15';

const INITIAL_TIER_BY_ID = new Map<string, SettlementTier>(
  INITIAL_SETTLEMENTS.map((s) => [s.id, s.tier])
);

const INITIAL_SETTLEMENT_NAME_BY_ERA = new Map<string, Partial<Record<EraId, string>>>(
  INITIAL_SETTLEMENTS.filter((s) => s.nameByEra).map((s) => [s.id, s.nameByEra!])
);

const INITIAL_CHOKEPOINT_TIER_BY_ID = new Map<string, ChokepointTier>(
  INITIAL_CHOKEPOINTS.map((c) => [c.id, c.tier])
);

const INITIAL_CHOKEPOINT_FACTION_BY_ID = new Map<string, Record<EraId, ChokepointFactionId>>(
  INITIAL_CHOKEPOINTS.filter((c) => c.factionByEra).map((c) => [c.id, c.factionByEra!])
);

function normalizeSettlementTier(rawTier: unknown, id?: string): SettlementTier {
  if (rawTier === 'mega' || rawTier === 'large' || rawTier === 'medium' || rawTier === 'small') {
    return rawTier;
  }
  if (id && INITIAL_TIER_BY_ID.has(id)) {
    return INITIAL_TIER_BY_ID.get(id)!;
  }
  if (rawTier === 'imperial') return 'mega';
  if (rawTier === 'capital') return 'large';
  if (rawTier === 'fortress') return 'medium';
  return 'small';
}

function normalizeChokepointKind(rawKind: unknown): ChokepointKind {
  return rawKind === 'river_ford' ? 'river_ford' : 'mountain_pass';
}

function normalizeChokepointTier(rawTier: unknown, id?: string, scaleLevel?: unknown): ChokepointTier {
  if (rawTier === 'large' || rawTier === 'medium' || rawTier === 'small') {
    return rawTier;
  }
  if (id && INITIAL_CHOKEPOINT_TIER_BY_ID.has(id)) {
    return INITIAL_CHOKEPOINT_TIER_BY_ID.get(id)!;
  }
  if (scaleLevel === 2) return 'small';
  return 'medium';
}

const LEGACY_FORD_SNAP_MIGRATIONS: Record<string, { oldLon: number; oldLat: number; lon: number; lat: number }> = {
  pass_maojin: { oldLon: 111.24, oldLat: 34.81, lon: 111.244, lat: 34.807 },
  pass_sanxia: { oldLon: 110.72, oldLat: 30.95, lon: 110.725, lat: 30.976 },
  pass_jingkou: { oldLon: 119.48, oldLat: 32.24, lon: 119.474, lat: 32.225 },
  pass_caishi: { oldLon: 118.48, oldLat: 31.76, lon: 118.522, lat: 31.737 },
  pass_qiantang: { oldLon: 120.34, oldLat: 30.14, lon: 120.437, lat: 30.24 },
};

function sanitizeChokepointsAndRoutes(
  rawChokepoints: Chokepoint[],
  rawRoutes: RouteEdge[],
  options?: { preserveImportedCoords?: boolean }
): { chokepoints: Chokepoint[]; routes: RouteEdge[] } {
  const preserveCoords = Boolean(options?.preserveImportedCoords);
  const chokepoints: Chokepoint[] = rawChokepoints.map((c) => {
    const kind = normalizeChokepointKind(c.kind);
    const tier = normalizeChokepointTier(c.tier, c.id, c.scaleLevel);
    const presetCoords = PRESET_CHOKEPOINT_COORDS.get(c.id);
    const mig = kind === 'river_ford' ? LEGACY_FORD_SNAP_MIGRATIONS[c.id] : undefined;
    const isLegacyPos =
      mig && Math.abs(c.lon - mig.oldLon) < 0.001 && Math.abs(c.lat - mig.oldLat) < 0.001;
    const factionByEra =
      c.factionByEra ??
      INITIAL_CHOKEPOINT_FACTION_BY_ID.get(c.id) ?? {
        pingwang_dongqian: 'neutral',
        sanjia_fenjin: 'neutral',
        zhanguo_qixiong: 'neutral',
      };
    const resolvedLon = preserveCoords
      ? Number.isFinite(c.lon)
        ? c.lon
        : (presetCoords?.lon ?? 112.45)
      : presetCoords
        ? presetCoords.lon
        : isLegacyPos
          ? mig.lon
          : c.lon;
    const resolvedLat = preserveCoords
      ? Number.isFinite(c.lat)
        ? c.lat
        : (presetCoords?.lat ?? 34.62)
      : presetCoords
        ? presetCoords.lat
        : isLegacyPos
          ? mig.lat
          : c.lat;
    return {
      ...c,
      kind,
      tier,
      factionByEra,
      lon: resolvedLon,
      lat: resolvedLat,
      controlsRouteId: kind === 'river_ford' ? undefined : c.controlsRouteId,
    };
  });
  const initialActiveErasById = new Map(
    INITIAL_ROUTES.filter((r) => r.activeEras).map((r) => [r.id, r.activeEras])
  );
  const fordIds = new Set(chokepoints.filter((c) => c.kind === 'river_ford').map((c) => c.id));
  const routes: RouteEdge[] = rawRoutes.map((r) => {
    const cleanIds =
      r.routeType === 'river_way'
        ? []
        : (r.chokepointIds || []).filter((cid) => !fordIds.has(cid));
    const activeEras = r.activeEras ?? initialActiveErasById.get(r.id);
    return { ...r, chokepointIds: cleanIds, activeEras };
  });
  return { chokepoints, routes };
}

interface SavedDraft {
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  era: EraId;
  config: VoronoiConfig;
}

const DEFAULT_VORONOI_CONFIG: VoronoiConfig = {
  mode: 'cost_weighted',
  slopeWeight: 4.5,
  mountainPenalty: 7.5,
  riverPenalty: 3.2,
  usePaleoGeography: true,
};

const DEFAULT_LAYERS: LayerVisibility = {
  settlements: true,
  passes: true,
  fords: true,
  landRoutes: true,
  waterRoutes: true,
  rivers: true,
  mountains: false,
  contours: false,
};

function loadInitialState(): SavedDraft {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedDraft>;
      if (
        Array.isArray(parsed.settlements) &&
        parsed.settlements.length > 0 &&
        Array.isArray(parsed.chokepoints) &&
        Array.isArray(parsed.routes)
      ) {
        const sanitized = sanitizeChokepointsAndRoutes(parsed.chokepoints, parsed.routes);
        return {
          settlements: parsed.settlements.map((s) => {
            const presetCoords = PRESET_SETTLEMENT_COORDS.get(s.id);
            return {
              ...s,
              lon: presetCoords ? presetCoords.lon : s.lon,
              lat: presetCoords ? presetCoords.lat : s.lat,
              tier: normalizeSettlementTier(s.tier, s.id),
              nameByEra: s.nameByEra ?? INITIAL_SETTLEMENT_NAME_BY_ERA.get(s.id),
            };
          }),
          chokepoints: sanitized.chokepoints,
          routes: sanitized.routes,
          era:
            parsed.era && parsed.era in ERA_METADATA
              ? parsed.era
              : 'sanjia_fenjin',
          config: { ...DEFAULT_VORONOI_CONFIG, ...(parsed.config || {}) },
        };
      }
    }
  } catch {
    // Fallback to curated historical defaults
  }
  return {
    settlements: INITIAL_SETTLEMENTS,
    chokepoints: INITIAL_CHOKEPOINTS,
    routes: INITIAL_ROUTES,
    era: 'sanjia_fenjin',
    config: DEFAULT_VORONOI_CONFIG,
  };
}

function randomDistinctRgb(seed: number): [number, number, number] {
  const r = 60 + ((seed * 73) % 165);
  const g = 65 + ((seed * 131) % 160);
  const b = 70 + ((seed * 197) % 155);
  return [r, g, b];
}

export default function App() {
  const [bootStatus, setBootStatus] = useState<'loading' | 'ready'>('loading');
  const [initialSrtmRaster, setInitialSrtmRaster] = useState<RawElevationRaster | null>(null);

  useEffect(() => {
    let active = true;
    const timeoutId = window.setTimeout(() => {
      if (active) setBootStatus('ready');
    }, 3500);
    loadRealChinaSRTM()
      .then((raster) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        setInitialSrtmRaster(raster);
        setBootStatus('ready');
      })
      .catch(() => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        setBootStatus('ready');
      });
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
    };
  }, []);

  if (bootStatus === 'loading') {
    return (
      <div className="h-screen w-screen bg-[#0B1117] text-[#E6EDF3] flex flex-col items-center justify-center gap-3 select-none">
        <div className="h-7 w-7 rounded-full border-2 border-[#D99B26]/30 border-t-[#D99B26] animate-spin" />
        <div className="text-xs tracking-wide text-[#9FB0C3]">正在载入九州实测高程底图…</div>
      </div>
    );
  }

  return <WorkbenchApp initialSrtmRaster={initialSrtmRaster} />;
}

function WorkbenchApp({ initialSrtmRaster }: { initialSrtmRaster: RawElevationRaster | null }) {
  const initial = useMemo(() => loadInitialState(), []);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('map');
  const [settlements, setSettlements] = useState<Settlement[]>(initial.settlements);
  const [chokepoints, setChokepoints] = useState<Chokepoint[]>(initial.chokepoints);
  const [routes, setRoutes] = useState<RouteEdge[]>(initial.routes);
  const [era, setEra] = useState<EraId>(initial.era);
  const [config, setConfig] = useState<VoronoiConfig>(initial.config);
  const [layers, setLayers] = useState<LayerVisibility>(DEFAULT_LAYERS);
  const [renderMode, setRenderMode] = useState<MapRenderMode>('political');

  const handleSelectRenderMode = (nextMode: MapRenderMode) => {
    setRenderMode(nextMode);
    setSelected((prev) => {
      if (!prev) return null;
      if (prev.kind === 'faction' && nextMode !== 'political') return null;
      if (prev.kind === 'geoRegion' && nextMode !== 'geo_regions') return null;
      return prev;
    });
  };
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [selected, setSelected] = useState<SelectedEntity>(null);
  const [routeProfileProbe, setRouteProfileProbe] = useState<RouteProfileProbe | null>(null);
  const [cameraTarget, setCameraTarget] = useState<CameraTarget | null>(null);

  useEffect(() => {
    setRouteProfileProbe(null);
  }, [selected]);
  const [toast, setToast] = useState<string | null>(null);
  const [rawDemRaster, setRawDemRaster] = useState<RawElevationRaster | null>(initialSrtmRaster);
  const [isCustomDem, setIsCustomDem] = useState(false);
  const demFileInputRef = useRef<HTMLInputElement>(null);

  const toastTimerRef = useRef<number | null>(null);

  // Persist user calibration edits automatically to localStorage (debounced to avoid 60Hz JSON serialization during drags)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const payload: SavedDraft = {
          settlements,
          chokepoints,
          routes,
          era,
          config,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore storage quota issues
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [settlements, chokepoints, routes, era, config]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (msg: string, durationMs = 2600) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((cur) => (cur === msg ? null : cur));
    }, durationMs);
  };

  // Build China DEM from real SRTM satellite raster (or custom uploaded DEM PNG)
  const dem = useMemo(
    () =>
      rawDemRaster
        ? buildDEMFromRaster(rawDemRaster, config.usePaleoGeography)
        : generateChinaDEM(config.usePaleoGeography),
    [rawDemRaster, config.usePaleoGeography]
  );

  const deferredConfig = useDeferredValue(config);
  const deferredSettlements = useDeferredValue(settlements);
  const effectiveSettlements =
    deferredSettlements.length === settlements.length ? deferredSettlements : settlements;

  const eraActiveRoutes = useMemo(
    () => routes.filter((r) => !r.activeEras || r.activeEras.includes(era)),
    [routes, era]
  );

  // Real-time Cost-Weighted / Euclidean Voronoi computation
  const voronoi = useMemo(
    () => computeVoronoiTerritories(dem, effectiveSettlements, eraActiveRoutes, deferredConfig),
    [dem, effectiveSettlements, eraActiveRoutes, deferredConfig]
  );

  // Include all land passes plus any river ford referenced as a route endpoint so unified nodes get real DEM A* routing,
  // while sliding an unconnected custom ford along a river never triggers unnecessary A* recomputation.
  const routeEndpointIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const r of eraActiveRoutes) {
      s.add(r.from);
      s.add(r.to);
    }
    return s;
  }, [eraActiveRoutes]);
  const routingChokepointKey = chokepoints
    .filter((c) => c.kind !== 'river_ford' || routeEndpointIdSet.has(c.id))
    .map((c) => `${c.id}:${c.lon},${c.lat}`)
    .join('|');
  const chokepointsForRouting = useMemo(
    () => chokepoints.filter((c) => c.kind !== 'river_ford' || routeEndpointIdSet.has(c.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routingChokepointKey]
  );
  const deferredRoutingChokepoints = useDeferredValue(chokepointsForRouting);

  // Real terrain-following least-cost geographic paths for every strategic route (A* on SRTM DEM)
  const routePaths = useMemo(
    () =>
      computeAllRoutePaths(
        eraActiveRoutes,
        effectiveSettlements,
        deferredRoutingChokepoints,
        dem,
        deferredConfig
      ),
    [eraActiveRoutes, effectiveSettlements, deferredRoutingChokepoints, dem, deferredConfig]
  );

  const revalidateRoutesAfterNodeMove = (
    nodeKind: 'settlement' | 'chokepoint',
    nodeId: string,
    nextSettlements: Settlement[],
    nextChokepoints: Chokepoint[]
  ) => {
    const incidentLandRoutes = routes.filter(
      (r) => r.routeType !== 'river_way' && (r.from === nodeId || r.to === nodeId)
    );
    if (incidentLandRoutes.length === 0) return;

    const freshVoronoi =
      nodeKind === 'settlement'
        ? computeVoronoiTerritories(dem, nextSettlements, routes, config)
        : voronoi;

    const getOwnerIn = (lon: number, lat: number): string | null => {
      const gx = Math.max(
        0,
        Math.min(
          freshVoronoi.width - 1,
          Math.round(
            ((lon - dem.bounds.lonMin) / (dem.bounds.lonMax - dem.bounds.lonMin)) *
              (freshVoronoi.width - 1)
          )
        )
      );
      const gy = Math.max(
        0,
        Math.min(
          freshVoronoi.height - 1,
          Math.round(
            ((dem.bounds.latMax - lat) / (dem.bounds.latMax - dem.bounds.latMin)) *
              (freshVoronoi.height - 1)
          )
        )
      );
      const ownerIdx = freshVoronoi.ownerIndex[gy * freshVoronoi.width + gx];
      return ownerIdx >= 0 && nextSettlements[ownerIdx] ? nextSettlements[ownerIdx].id : null;
    };

    const resolveIn = (id: string) => {
      const st = nextSettlements.find((s) => s.id === id);
      if (st) {
        return {
          id: st.id,
          name: getSettlementDisplayName(st, era),
          lon: st.lon,
          lat: st.lat,
          kind: 'settlement' as const,
        };
      }
      const cp = nextChokepoints.find((c) => c.id === id);
      if (cp) {
        return {
          id: cp.id,
          name: cp.name,
          lon: cp.lon,
          lat: cp.lat,
          kind: cp.kind,
        };
      }
      return null;
    };

    const invalidIds = new Set<string>();
    const reasonSummaries: string[] = [];

    for (const r of incidentLandRoutes) {
      const fromNode = resolveIn(r.from);
      const toNode = resolveIn(r.to);
      if (!fromNode || !toNode) continue;

      const reasons: string[] = [];

      // 1. Wide-river crossing guard (fresh DEM path at landed coordinates)
      const crossing = detectMajorRiverCrossingForLandRoute(
        fromNode,
        toNode,
        r.routeType,
        dem,
        config,
        nextChokepoints
      );
      if (crossing.blocked) {
        const riverNames = crossing.blockingCrossings
          .map((bc) => `${bc.river.name.replace(/（.*）/, '')}(约${bc.estimatedWidthM}m)`)
          .join('、');
        reasons.push(`跨宽河「${riverNames}」无津渡`);
      }

      // 2. Voronoi adjacency / node reach rule (mirrors handleToggleRoute)
      const bothSettlements = fromNode.kind === 'settlement' && toNode.kind === 'settlement';
      const fromOwnerId =
        fromNode.kind === 'settlement' ? fromNode.id : getOwnerIn(fromNode.lon, fromNode.lat);
      const toOwnerId =
        toNode.kind === 'settlement' ? toNode.id : getOwnerIn(toNode.lon, toNode.lat);
      const adj =
        fromOwnerId && toOwnerId
          ? freshVoronoi.statsById[fromOwnerId]?.adjacencies.find((a) => a.neighborId === toOwnerId)
          : undefined;
      const sameOrAdjTerritory =
        Boolean(adj) || (fromOwnerId !== null && fromOwnerId === toOwnerId);
      const hasCompanionWaterway = routes.some(
        (other) =>
          other.routeType === 'river_way' &&
          ((other.from === r.from && other.to === r.to) ||
            (other.from === r.to && other.to === r.from))
      );
      const withinNodeReach = haversineKm(fromNode.lon, fromNode.lat, toNode.lon, toNode.lat) <= 220;

      if (bothSettlements) {
        if (!adj && !hasCompanionWaterway) {
          reasons.push('两城疆域已不再相邻');
        }
      } else {
        if (!sameOrAdjTerritory && !withinNodeReach) {
          reasons.push('超出相邻节点直连范围');
        }
      }

      if (reasons.length > 0) {
        invalidIds.add(r.id);
        reasonSummaries.push(`${fromNode.name} ⇄ ${toNode.name}（${reasons.join('，')}）`);
      }
    }

    if (invalidIds.size === 0) return;

    setRoutes((prev) => prev.filter((r) => !invalidIds.has(r.id)));
    if (selected?.kind === 'route' && invalidIds.has(selected.id)) {
      setSelected(null);
    }
    const preview = reasonSummaries.slice(0, 2).join('；');
    const more = reasonSummaries.length > 2 ? ` 等共 ${reasonSummaries.length} 条` : '';
    showToast(`位移后已自动断开失效陆路：${preview}${more}`, 4600);
  };

  // Handlers
  const handleMoveSettlement = (id: string, lon: number, lat: number) => {
    if (isPresetHistoricalSettlement(id)) return;
    setSettlements((prev) => prev.map((s) => (s.id === id ? { ...s, lon, lat } : s)));
  };

  const handleFinishMoveNode = (
    kind: 'settlement' | 'chokepoint',
    id: string,
    lon: number,
    lat: number
  ) => {
    if (kind === 'settlement') {
      if (isPresetHistoricalSettlement(id)) return;
      const nextSettlements = settlements.map((s) => (s.id === id ? { ...s, lon, lat } : s));
      revalidateRoutesAfterNodeMove('settlement', id, nextSettlements, chokepoints);
    } else {
      if (isPresetHistoricalChokepoint(id)) return;
      const nextChokepoints = chokepoints.map((c) => (c.id === id ? { ...c, lon, lat } : c));
      revalidateRoutesAfterNodeMove('chokepoint', id, settlements, nextChokepoints);
    }
  };

  const handleUpdateSettlement = (id: string, patch: Partial<Settlement>) => {
    const safePatch: Partial<Settlement> = isPresetHistoricalSettlement(id)
      ? (() => {
          const { lon: _lockedLon, lat: _lockedLat, ...rest } = patch;
          return rest;
        })()
      : patch;
    const coordChanged = safePatch.lon !== undefined || safePatch.lat !== undefined;
    const nextSettlements = settlements.map((s) => (s.id === id ? { ...s, ...safePatch } : s));
    setSettlements(nextSettlements);
    if (coordChanged) {
      revalidateRoutesAfterNodeMove('settlement', id, nextSettlements, chokepoints);
    }
  };

  const handleDeleteSettlement = (id: string) => {
    setSettlements((prev) => prev.filter((s) => s.id !== id));
    setRoutes((prev) => prev.filter((r) => r.from !== id && r.to !== id));
    setSelected(null);
    showToast('已删除城池及关联通道');
  };

  const handleAddSettlement = (lon: number, lat: number) => {
    const idx = settlements.length + 1;
    const id = `city_custom_${Date.now().toString(36).slice(-4)}`;
    const newCity: Settlement = {
      id,
      name: `新城${idx}`,
      modernRef: '自定义校准点位',
      lon: Number(lon.toFixed(3)),
      lat: Number(lat.toFixed(3)),
      tier: 'medium',
      voronoiWeight: 1.0,
      factionByEra: {
        pingwang_dongqian: 'zhou',
        sanjia_fenjin: 'zhou',
        zhanguo_qixiong: 'qin',
      },
      provinceRgb: randomDistinctRgb(idx + Date.now()),
    };
    setSettlements((prev) => [...prev, newCity]);
    setSelected({ kind: 'settlement', id });
    setToolMode('select');
    showToast(`已新增城池「${newCity.name}」`);
  };

  const handleMoveChokepoint = (id: string, lon: number, lat: number) => {
    if (isPresetHistoricalChokepoint(id)) return;
    setChokepoints((prev) => prev.map((c) => (c.id === id ? { ...c, lon, lat } : c)));
  };

  const handleUpdateChokepoint = (id: string, patch: Partial<Chokepoint>) => {
    const target = chokepoints.find((c) => c.id === id);
    const isFord = target?.kind === 'river_ford';
    const { kind: _ignoredKind, ...safePatch } = patch;
    if (isPresetHistoricalChokepoint(id)) {
      delete safePatch.lon;
      delete safePatch.lat;
    }
    if (isFord) {
      delete safePatch.controlsRouteId;
    }
    const coordChanged = safePatch.lon !== undefined || safePatch.lat !== undefined;
    const nextChokepoints = chokepoints.map((c) => (c.id === id ? { ...c, ...safePatch } : c));
    setChokepoints(nextChokepoints);
    if (!isFord && 'controlsRouteId' in safePatch) {
      setRoutes((prev) =>
        prev.map((r) => {
          const cleaned = r.chokepointIds.filter((cid) => cid !== id);
          if (safePatch.controlsRouteId && r.id === safePatch.controlsRouteId && r.routeType !== 'river_way') {
            return { ...r, chokepointIds: [...cleaned, id] };
          }
          return { ...r, chokepointIds: cleaned };
        })
      );
    }
    if (coordChanged) {
      revalidateRoutesAfterNodeMove('chokepoint', id, settlements, nextChokepoints);
    }
  };

  const resolveGraphNode = (
    id: string
  ): {
    id: string;
    name: string;
    lon: number;
    lat: number;
    kind: 'settlement' | 'mountain_pass' | 'river_ford';
  } | null => {
    const st = settlements.find((s) => s.id === id);
    if (st) {
      return {
        id: st.id,
        name: getSettlementDisplayName(st, era),
        lon: st.lon,
        lat: st.lat,
        kind: 'settlement',
      };
    }
    const cp = chokepoints.find((c) => c.id === id);
    if (cp) {
      return {
        id: cp.id,
        name: cp.name,
        lon: cp.lon,
        lat: cp.lat,
        kind: cp.kind,
      };
    }
    return null;
  };

  const getOwnerSettlementIdAt = (lon: number, lat: number): string | null => {
    const gx = Math.max(
      0,
      Math.min(
        voronoi.width - 1,
        Math.round(((lon - dem.bounds.lonMin) / (dem.bounds.lonMax - dem.bounds.lonMin)) * (voronoi.width - 1))
      )
    );
    const gy = Math.max(
      0,
      Math.min(
        voronoi.height - 1,
        Math.round(((dem.bounds.latMax - lat) / (dem.bounds.latMax - dem.bounds.latMin)) * (voronoi.height - 1))
      )
    );
    const ownerIdx = voronoi.ownerIndex[gy * voronoi.width + gx];
    return ownerIdx >= 0 && settlements[ownerIdx] ? settlements[ownerIdx].id : null;
  };

  const handleDeleteChokepoint = (id: string) => {
    const target = chokepoints.find((c) => c.id === id);
    const incidentCount = routes.filter((r) => r.from === id || r.to === id).length;
    setChokepoints((prev) => prev.filter((c) => c.id !== id));
    setRoutes((prev) =>
      prev
        .filter((r) => r.from !== id && r.to !== id)
        .map((r) => ({ ...r, chokepointIds: r.chokepointIds.filter((cid) => cid !== id) }))
    );
    setSelected(null);
    const baseMsg = target?.kind === 'river_ford' ? '已移除津渡节点' : '已移除关隘节点';
    showToast(incidentCount > 0 ? `${baseMsg}，并清理 ${incidentCount} 条相连路段` : baseMsg);
  };

  const handleAddChokepoint = (lon: number, lat: number, kind: ChokepointKind) => {
    const isFord = kind === 'river_ford';
    let fordRiverInfo: { riverName: string; widthM: number; isOptional: boolean } | null = null;
    if (isFord) {
      const riverEval = evaluateNearestRiverFordSuitability(
        lon,
        lat,
        dem,
        config.usePaleoGeography,
        26,
        era
      );
      if (riverEval) {
        if (isFordSuitabilityBlocked(riverEval.suitability)) {
          showToast(`「${riverEval.river.name}」此处不宜建津渡：${riverEval.reasonText}`);
          return;
        }
        fordRiverInfo = {
          riverName: riverEval.river.name,
          widthM: riverEval.estimatedWidthM,
          isOptional: riverEval.suitability === 'too_narrow',
        };
      }
    }

    const countOfKind = chokepoints.filter((c) => c.kind === kind).length + 1;
    const id = `${isFord ? 'ford' : 'pass'}_custom_${Date.now().toString(36).slice(-4)}`;
    const ownerId = getOwnerSettlementIdAt(lon, lat);
    const ownerSettlement = ownerId ? settlements.find((s) => s.id === ownerId) : undefined;
    const factionByEra: Record<EraId, ChokepointFactionId> = ownerSettlement
      ? { ...ownerSettlement.factionByEra }
      : { pingwang_dongqian: 'neutral', sanjia_fenjin: 'neutral', zhanguo_qixiong: 'neutral' };
    const newNode: Chokepoint = {
      id,
      name: isFord ? `新津渡${countOfKind}` : `新关隘${countOfKind}`,
      modernRef: isFord
        ? fordRiverInfo
          ? `${fordRiverInfo.riverName}自定义渡口（宽约 ${fordRiverInfo.widthM}m）`
          : '自定义江河津渡'
        : '自定义陆路关隘',
      kind,
      tier: 'medium',
      lon: Number(lon.toFixed(isFord ? 4 : 3)),
      lat: Number(lat.toFixed(isFord ? 4 : 3)),
      factionByEra,
    };
    setChokepoints((prev) => [...prev, newNode]);
    setSelected({ kind: 'chokepoint', id });
    setToolMode('select');
    showToast(
      isFord
        ? fordRiverInfo
          ? fordRiverInfo.isOptional
            ? `已沿「${fordRiverInfo.riverName}」（支流/运河约 ${fordRiverInfo.widthM}m，非强制）放置津渡「${newNode.name}」`
            : `已沿「${fordRiverInfo.riverName}」（宽河约 ${fordRiverInfo.widthM}m）放置津渡「${newNode.name}」`
          : `已放置津渡「${newNode.name}」`
        : `已放置关隘「${newNode.name}」`
    );
  };

  const formatCrossingBlockedToast = (
    crossing: ReturnType<typeof detectMajorRiverCrossingForLandRoute>
  ): string => {
    const riverDesc = crossing.blockingCrossings
      .map((bc) => `「${bc.river.name.replace(/（.*）/, '')}」（宽约 ${bc.estimatedWidthM}m）`)
      .join('、');
    const fordHint =
      crossing.suggestedFords.length > 0
        ? `请先连至沿河津渡（推荐：${crossing.suggestedFords.map((f) => f.name).join('、')}），再分段通往对岸`
        : '请先在宜渡宽河段放置津渡节点后再分段连线';
    return `陆路无法直跨宽河段${riverDesc}：${fordHint}`;
  };

  const handleAddCompanionRoute = (fromId: string, toId: string, routeType: RouteType) => {
    const existingSameMode = routes.find(
      (r) =>
        ((r.from === fromId && r.to === toId) || (r.from === toId && r.to === fromId)) &&
        (routeType === 'river_way' ? r.routeType === 'river_way' : r.routeType !== 'river_way')
    );
    if (existingSameMode) {
      setSelected({ kind: 'route', id: existingSameMode.id });
      return;
    }

    const fromNode = resolveGraphNode(fromId);
    const toNode = resolveGraphNode(toId);
    if (!fromNode || !toNode) return;

    if (routeType !== 'river_way') {
      const crossing = detectMajorRiverCrossingForLandRoute(
        fromNode,
        toNode,
        routeType,
        dem,
        config,
        chokepoints
      );
      if (crossing.blocked) {
        showToast(formatCrossingBlockedToast(crossing));
        return;
      }
    }

    const suffix = routeType === 'river_way' ? 'water' : 'land';
    const labelSuffix =
      routeType === 'river_way' ? '水道' : routeType === 'mountain_trail' ? '山道' : '官道';
    const autoName = `${fromNode.name.slice(0, 1)}${toNode.name.slice(0, 1)}${labelSuffix}`;
    const id = `route_${fromId.replace(/^(city|pass|ford)_/, '')}_${toId.replace(/^(city|pass|ford)_/, '')}_${suffix}_${Date.now().toString(36).slice(-3)}`;
    const nextRoute: RouteEdge = {
      id,
      name: autoName,
      nameSource: 'geographic',
      from: fromId,
      to: toId,
      routeType,
      chokepointIds: [],
    };
    setRoutes((prev) => [...prev, nextRoute]);
    setSelected({ kind: 'route', id });
    showToast(
      `已为「${fromNode.name} ⇄ ${toNode.name}」${
        routeType === 'river_way' ? '叠加并行水路（水陆双通）' : '补全并行陆路（水陆双通）'
      }`
    );
  };

  const handleToggleRoute = (fromId: string, toId: string) => {
    const pairRoutes = routes.filter(
      (r) => (r.from === fromId && r.to === toId) || (r.from === toId && r.to === fromId)
    );
    const existingLand = pairRoutes.find((r) => r.routeType !== 'river_way');
    const existingWater = pairRoutes.find((r) => r.routeType === 'river_way');
    const fromNode = resolveGraphNode(fromId);
    const toNode = resolveGraphNode(toId);
    if (!fromNode || !toNode) return;

    // Pure land toggle: None -> Land -> Disconnect Land (never accidentally creates or deletes waterways)
    if (existingLand) {
      setRoutes((prev) => prev.filter((r) => r.id !== existingLand.id));
      if (selected?.kind === 'route' && selected.id === existingLand.id) setSelected(null);
      showToast(
        `已断开「${fromNode.name} ⇄ ${toNode.name}」陆路通道${
          existingWater ? '（并行水路已保留）' : ''
        }`
      );
      return;
    }

    // Adjacency rule:
    // - City <-> City: must share a Voronoi border (or existing waterway)
    // - Pass/Ford involved: owner territories same/adjacent OR within 220km neighbor reach
    const bothSettlements = fromNode.kind === 'settlement' && toNode.kind === 'settlement';
    const fromOwnerId =
      fromNode.kind === 'settlement' ? fromNode.id : getOwnerSettlementIdAt(fromNode.lon, fromNode.lat);
    const toOwnerId =
      toNode.kind === 'settlement' ? toNode.id : getOwnerSettlementIdAt(toNode.lon, toNode.lat);
    const adj =
      fromOwnerId && toOwnerId
        ? voronoi.statsById[fromOwnerId]?.adjacencies.find((a) => a.neighborId === toOwnerId)
        : undefined;
    const sameOrAdjTerritory =
      Boolean(adj) || (fromOwnerId !== null && fromOwnerId === toOwnerId);
    const withinNodeReach = haversineKm(fromNode.lon, fromNode.lat, toNode.lon, toNode.lat) <= 220;

    if (bothSettlements && !adj && !existingWater) {
      showToast(
        `无法跨区建路：「${fromNode.name}」与「${toNode.name}」辖区并不接壤，仅允许相邻辖区直接连线`
      );
      return;
    }
    if (!bothSettlements && !sameOrAdjTerritory && !withinNodeReach && !existingWater) {
      showToast(
        `距离过远：「${fromNode.name}」与「${toNode.name}」不在相邻辖区或邻近范围内，请逐段连接`
      );
      return;
    }

    const inferredType: RouteType =
      fromNode.kind === 'mountain_pass' ||
      toNode.kind === 'mountain_pass' ||
      adj?.borderType === 'mountain_ridge'
        ? 'mountain_trail'
        : 'official_road';

    // Per-reach river-width crossing guard: block crossing wide river reaches (>=180m) unless an endpoint is a river_ford on that river
    const crossing = detectMajorRiverCrossingForLandRoute(
      fromNode,
      toNode,
      inferredType,
      dem,
      config,
      chokepoints
    );
    if (crossing.blocked) {
      showToast(formatCrossingBlockedToast(crossing));
      return;
    }

    const labelSuffix = inferredType === 'mountain_trail' ? '山道' : '官道';
    const autoName = `${fromNode.name.slice(0, 1)}${toNode.name.slice(0, 1)}${labelSuffix}`;

    const id = `route_${fromId.replace(/^(city|pass|ford)_/, '')}_${toId.replace(/^(city|pass|ford)_/, '')}_land_${Date.now().toString(36).slice(-3)}`;
    const nextRoute: RouteEdge = {
      id,
      name: autoName,
      nameSource: 'geographic',
      from: fromId,
      to: toId,
      routeType: inferredType,
      chokepointIds: [],
    };
    setRoutes((prev) => [...prev, nextRoute]);
    setSelected({ kind: 'route', id });
    showToast(
      `已建立「${fromNode.name} ⇄ ${toNode.name}」${
        inferredType === 'mountain_trail' ? '山道陆路' : '官道陆路'
      }${existingWater ? '' : ''}`
    );
  };

  const handleSplitRouteAtChokepoint = (routeId: string, chokepointId: string) => {
    const targetRoute = routes.find((r) => r.id === routeId);
    const cp = chokepoints.find((c) => c.id === chokepointId);
    if (!targetRoute || !cp) return;
    if (targetRoute.from === chokepointId || targetRoute.to === chokepointId) return;

    const fromNode = resolveGraphNode(targetRoute.from);
    const toNode = resolveGraphNode(targetRoute.to);
    if (!fromNode || !toNode) return;

    const baseName = targetRoute.name || `${fromNode.name}${toNode.name}`;
    const isWater = targetRoute.routeType === 'river_way';
    const suffix = isWater ? 'water' : 'land';
    const ts = Date.now().toString(36).slice(-3);

    const hasFirst = routes.some(
      (r) =>
        r.id !== routeId &&
        ((r.from === targetRoute.from && r.to === cp.id) ||
          (r.from === cp.id && r.to === targetRoute.from)) &&
        (isWater ? r.routeType === 'river_way' : r.routeType !== 'river_way')
    );
    const hasSecond = routes.some(
      (r) =>
        r.id !== routeId &&
        ((r.from === cp.id && r.to === targetRoute.to) ||
          (r.from === targetRoute.to && r.to === cp.id)) &&
        (isWater ? r.routeType === 'river_way' : r.routeType !== 'river_way')
    );

    const newEdges: RouteEdge[] = [];
    if (!hasFirst) {
      newEdges.push({
        id: `route_${targetRoute.from.replace(/^(city|pass|ford)_/, '')}_${cp.id.replace(/^(city|pass|ford)_/, '')}_${suffix}_${ts}a`,
        name: `${baseName}（${fromNode.name}—${cp.name}）`,
        nameSource: targetRoute.nameSource ?? 'geographic',
        scaleLevel: targetRoute.scaleLevel,
        from: targetRoute.from,
        to: cp.id,
        routeType: targetRoute.routeType,
        chokepointIds: [],
        note: targetRoute.note,
      });
    }
    if (!hasSecond) {
      newEdges.push({
        id: `route_${cp.id.replace(/^(city|pass|ford)_/, '')}_${targetRoute.to.replace(/^(city|pass|ford)_/, '')}_${suffix}_${ts}b`,
        name: `${baseName}（${cp.name}—${toNode.name}）`,
        nameSource: targetRoute.nameSource ?? 'geographic',
        scaleLevel: targetRoute.scaleLevel,
        from: cp.id,
        to: targetRoute.to,
        routeType: targetRoute.routeType,
        chokepointIds: [],
        note: targetRoute.note,
      });
    }

    setRoutes((prev) => [...prev.filter((r) => r.id !== routeId), ...newEdges]);
    setSelected({ kind: 'chokepoint', id: cp.id });
    showToast(`已按「${cp.name}」拆分路线：${fromNode.name} ⇄ ${cp.name} ⇄ ${toNode.name}`);
  };

  const handleUpdateRoute = (id: string, patch: Partial<RouteEdge>) => {
    setRoutes((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const safePatch = { ...patch };
        if (safePatch.routeType !== undefined) {
          const isWater = r.routeType === 'river_way';
          if (isWater && safePatch.routeType !== 'river_way') {
            delete safePatch.routeType;
          } else if (!isWater && safePatch.routeType === 'river_way') {
            delete safePatch.routeType;
          }
        }
        return { ...r, ...safePatch };
      })
    );
  };

  const handleDeleteRoute = (id: string) => {
    setRoutes((prev) => prev.filter((r) => r.id !== id));
    setSelected(null);
    showToast('已删除通道');
  };

  const handleUploadDEM = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raster = await decodeUploadedDEMImage(file);
      setRawDemRaster(raster);
      setIsCustomDem(true);
      showToast(`已载入自定义海拔底图「${file.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '海拔图解析失败，请确认 PNG 格式有效');
    }
  };

  const handleResetDefaults = () => {
    setSettlements(INITIAL_SETTLEMENTS);
    setChokepoints(INITIAL_CHOKEPOINTS);
    setRoutes(INITIAL_ROUTES);
    setEra('sanjia_fenjin');
    setConfig(DEFAULT_VORONOI_CONFIG);
    setLayers(DEFAULT_LAYERS);
    setRenderMode('political');
    setSelected(null);
    localStorage.removeItem(STORAGE_KEY);
    if (isCustomDem) {
      setIsCustomDem(false);
      loadRealChinaSRTM()
        .then((raster) => setRawDemRaster(raster))
        .catch(() => setRawDemRaster(null));
    }
    showToast('已恢复初始春秋战国校准底图');
  };

  const handleExportMasterGeoJSON = () => {
    const gj = buildMasterGeoJSON(
      settlements,
      chokepoints,
      eraActiveRoutes,
      dem,
      voronoi,
      era,
      config,
      routePaths
    );
    triggerFileDownload(
      `warring_states_${era}_master.geojson`,
      JSON.stringify(gj, null, 2),
      'application/geo+json'
    );
    showToast('已导出标准 GeoJSON 主数据文件');
  };

  const handleExportGeoRegionGeoJSON = (regionId: GeoRegionId) => {
    const gj = buildGeoRegionGeoJSON(
      regionId,
      settlements,
      chokepoints,
      eraActiveRoutes,
      dem,
      voronoi,
      era,
      config,
      routePaths
    );
    const regionName = GEO_REGIONS[regionId].name;
    triggerFileDownload(
      `jiuzhou_${regionId}_${era}.geojson`,
      JSON.stringify(gj, null, 2),
      'application/geo+json'
    );
    showToast(
      `已导出「${regionName}」区域 GeoJSON（${gj.metadata.counts.settlements} 城 · ${gj.metadata.counts.chokepoints} 关津 · ${gj.metadata.counts.routes} 通道）`
    );
  };

  const handleImportGeoJSON = (raw: string): { ok: boolean; message: string } => {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
        return { ok: false, message: '格式不符：需要标准 GeoJSON FeatureCollection。' };
      }
      const nextSettlements: Settlement[] = [];
      const nextChokepoints: Chokepoint[] = [];
      const nextRoutes: RouteEdge[] = [];

      for (const f of parsed.features) {
        const ft = f?.properties?.feature_type;
        if (ft === 'settlement' && f.geometry?.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates;
          const activeF = (f.properties.faction_active || 'zhou') as FactionId;
          const stId = String(f.id || `city_${nextSettlements.length + 1}`);
          const parsedLon = Number(lon);
          const parsedLat = Number(lat);
          nextSettlements.push({
            id: stId,
            name: String(f.properties.base_name || f.properties.name || '未命名城池'),
            nameByEra:
              f.properties.name_by_era && typeof f.properties.name_by_era === 'object'
                ? f.properties.name_by_era
                : INITIAL_SETTLEMENT_NAME_BY_ERA.get(stId),
            modernRef: String(f.properties.modern_ref || ''),
            lon: Number.isFinite(parsedLon) ? parsedLon : (PRESET_SETTLEMENT_COORDS.get(stId)?.lon ?? 112.45),
            lat: Number.isFinite(parsedLat) ? parsedLat : (PRESET_SETTLEMENT_COORDS.get(stId)?.lat ?? 34.62),
            tier: normalizeSettlementTier(
              f.properties.tier,
              String(f.id || `city_${nextSettlements.length + 1}`)
            ),
            voronoiWeight: Number(f.properties.voronoi_weight || 1.0),
            factionByEra:
              f.properties.faction_history && 'pingwang_dongqian' in f.properties.faction_history
                ? f.properties.faction_history
                : f.properties.faction_history && 'fenghuo_zhuhou' in f.properties.faction_history
                  ? {
                      pingwang_dongqian: f.properties.faction_history.fenghuo_zhuhou,
                      sanjia_fenjin: f.properties.faction_history.sanjia_fenjin ?? activeF,
                      zhanguo_qixiong: f.properties.faction_history.zhanguo_qixiong ?? activeF,
                    }
                  : {
                      pingwang_dongqian: activeF,
                      sanjia_fenjin: activeF,
                      zhanguo_qixiong: activeF,
                    },
            provinceRgb: Array.isArray(f.properties.province_rgb)
              ? f.properties.province_rgb
              : randomDistinctRgb(nextSettlements.length + 10),
            scaleLevel: f.properties.scale_level === 2 ? 2 : 1,
            note: f.properties.note || '',
          });
        } else if (ft === 'chokepoint' && f.geometry?.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates;
          const cpId = String(f.id || `pass_${nextChokepoints.length + 1}`);
          const kind = normalizeChokepointKind(f.properties.kind);
          const parsedLon = Number(lon);
          const parsedLat = Number(lat);
          nextChokepoints.push({
            id: cpId,
            name: String(f.properties.name || (kind === 'river_ford' ? '未命名津渡' : '未命名关隘')),
            modernRef: String(f.properties.modern_ref || ''),
            kind,
            tier: normalizeChokepointTier(f.properties.tier, cpId, f.properties.scale_level),
            lon: Number.isFinite(parsedLon) ? parsedLon : (PRESET_CHOKEPOINT_COORDS.get(cpId)?.lon ?? 112.45),
            lat: Number.isFinite(parsedLat) ? parsedLat : (PRESET_CHOKEPOINT_COORDS.get(cpId)?.lat ?? 34.62),
            factionByEra:
              f.properties.faction_by_era && typeof f.properties.faction_by_era === 'object'
                ? f.properties.faction_by_era
                : undefined,
            controlsRouteId:
              kind === 'river_ford' ? undefined : f.properties.controls_route_id || undefined,
            scaleLevel: f.properties.scale_level === 2 ? 2 : 1,
            note: f.properties.note || '',
          });
        } else if (ft === 'route' && f.properties?.from && f.properties?.to) {
          const rawNameSource = f.properties.name_source;
          const nameSource: RouteNameSource | undefined =
            rawNameSource === 'historical' || rawNameSource === 'geographic'
              ? rawNameSource
              : undefined;
          const rawActiveEras = Array.isArray(f.properties.active_eras)
            ? f.properties.active_eras.filter(
                (e: unknown): e is EraId => typeof e === 'string' && e in ERA_METADATA
              )
            : undefined;
          nextRoutes.push({
            id: String(f.id || `route_${nextRoutes.length + 1}`),
            name: typeof f.properties.name === 'string' && f.properties.name.trim()
              ? f.properties.name.trim()
              : undefined,
            nameSource,
            from: String(f.properties.from),
            to: String(f.properties.to),
            routeType: f.properties.route_type || 'official_road',
            chokepointIds: Array.isArray(f.properties.via_chokepoints)
              ? f.properties.via_chokepoints
              : [],
            activeEras: rawActiveEras && rawActiveEras.length > 0 ? rawActiveEras : undefined,
            scaleLevel: f.properties.scale_level === 2 ? 2 : 1,
            note: f.properties.note || '',
          });
        }
      }

      if (nextSettlements.length === 0) {
        return { ok: false, message: '未在文件中检测到 feature_type="settlement" 的城池要素。' };
      }

      const metaEra = parsed.metadata?.era_id;
      if (typeof metaEra === 'string' && metaEra in ERA_METADATA) {
        setEra(metaEra as EraId);
      }
      const metaCfg = parsed.metadata?.voronoi_config;
      if (metaCfg && typeof metaCfg === 'object') {
        setConfig((prev) => ({
          ...prev,
          mode: metaCfg.mode === 'euclidean' ? 'euclidean' : 'cost_weighted',
          slopeWeight: Number.isFinite(Number(metaCfg.slopeWeight))
            ? Number(metaCfg.slopeWeight)
            : prev.slopeWeight,
          mountainPenalty: Number.isFinite(Number(metaCfg.mountainPenalty))
            ? Number(metaCfg.mountainPenalty)
            : prev.mountainPenalty,
          riverPenalty: Number.isFinite(Number(metaCfg.riverPenalty))
            ? Number(metaCfg.riverPenalty)
            : prev.riverPenalty,
          usePaleoGeography:
            typeof metaCfg.usePaleoGeography === 'boolean'
              ? metaCfg.usePaleoGeography
              : prev.usePaleoGeography,
        }));
      }

      const validNodeIds = new Set<string>([
        ...nextSettlements.map((s) => s.id),
        ...nextChokepoints.map((c) => c.id),
      ]);
      const validRoutes = nextRoutes.filter(
        (r) => validNodeIds.has(r.from) && validNodeIds.has(r.to)
      );
      const droppedRoutes = nextRoutes.length - validRoutes.length;
      const sanitized = sanitizeChokepointsAndRoutes(nextChokepoints, validRoutes, {
        preserveImportedCoords: true,
      });
      setSettlements(nextSettlements);
      setChokepoints(sanitized.chokepoints);
      setRoutes(sanitized.routes);
      setSelected({ kind: 'settlement', id: nextSettlements[0].id });
      return {
        ok: true,
        message: `无损导入成功：${nextSettlements.length} 座城池（含地理区块）、${sanitized.chokepoints.length} 处关隘津渡、${sanitized.routes.length} 条水陆通道${droppedRoutes > 0 ? `（已自动过滤 ${droppedRoutes} 条跨区悬空通道）` : '（含正式命名）'}。`,
      };
    } catch {
      return { ok: false, message: 'JSON 解析失败，请确认文件格式有效。' };
    }
  };

  const jumpCamera = (lon: number, lat: number, zoom: number) => {
    setActiveTab('map');
    setCameraTarget({ lon, lat, zoom, nonce: Date.now() });
  };

  const navItems: { key: WorkspaceTab; label: string }[] = [
    { key: 'map', label: '地图校准' },
    { key: 'schema', label: '数据结构' },
    { key: 'table', label: '节点清单' },
    { key: 'industry', label: '行业参考' },
  ];

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#0B1117] text-[#E6EDF3]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-14 shrink-0 px-6 border-b border-[#202B3A] bg-[#0D141C] flex items-center justify-between gap-8">
        {/* Zone 1: Single-element Brand Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('map')}
          className="text-base font-bold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer"
        >
          九州舆图工作台
        </button>

        {/* Zone 2: 4 Clean Single-Line Navigation Links */}
        <nav className="flex items-center gap-7 text-sm font-medium">
          {navItems.map((item) => {
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[#D99B26] text-[#F8FAFC]'
                    : 'border-transparent text-[#8B9BB0] hover:text-[#E6EDF3]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Top-Right Import / Export Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={demFileInputRef}
            type="file"
            accept="image/png,image/webp,image/jpeg"
            onChange={handleUploadDEM}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => demFileInputRef.current?.click()}
            title="导入自定义 DEM 高度图 (PNG/WebP/JPEG)"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#D99B26] hover:bg-[#E5A93B] text-[#0B1117] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导入自定义 DEM</span>
          </button>
          <button
            type="button"
            onClick={handleExportMasterGeoJSON}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#D99B26] hover:bg-[#E5A93B] text-[#0B1117] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导出九州 GeoJson</span>
          </button>
        </div>
      </header>

      {/* Main Content Area: keep Map workspace mounted across tab switches to preserve GPU context & avoid VRAM churn */}
      <div className={activeTab === 'map' ? 'flex-1 flex overflow-hidden' : 'hidden'}>
          {/* Left GIS Calibration Sidebar */}
          <aside className="w-[272px] shrink-0 h-full bg-[#111822] border-r border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
            {/* Editing Tool Mode */}
            <div>
              <div className="text-xs font-medium text-[#94A3B8] mb-2">校准工具</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['select', '选择 / 拖拽', MousePointer2],
                    ['add_settlement', '新增城池', MapPin],
                    ['add_chokepoint', '关隘 / 津渡', Shield],
                    ['connect_route', '连线邻接', GitBranch],
                  ] as const
                ).map(([mode, label, Icon]) => {
                  const active = toolMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setToolMode(mode)}
                      className={`flex items-center gap-1.5 px-2.5 py-2 text-xs rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#1B2838] border-[#D99B26]/80 text-[#F5D38E] font-medium'
                          : 'bg-[#0C131B] border-[#1F2A38] text-[#94A3B8] hover:text-[#E6EDF3]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Historical Era Switcher */}
            <div className="border-t border-[#202B3A] pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-[#94A3B8]">历史剧本切片</span>
                <span className="text-[11px] font-mono text-[#D99B26]">
                  {ERA_METADATA[era].year}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 bg-[#0A1017] border border-[#1E293B] rounded-md">
                {(Object.keys(ERA_METADATA) as EraId[]).map((eid) => (
                  <button
                    key={eid}
                    type="button"
                    onClick={() => setEra(eid)}
                    className={`py-1.5 text-[11px] rounded transition-colors whitespace-nowrap cursor-pointer ${
                      era === eid
                        ? 'bg-[#1D2A3A] text-[#F5D38E] font-medium'
                        : 'text-[#8B9BB0] hover:text-[#E6EDF3]'
                    }`}
                  >
                    {ERA_METADATA[eid].label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-[#64748B] leading-relaxed">
                {ERA_METADATA[era].summary}
              </p>
            </div>

            {/* Voronoi Solver Engine */}
            <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-3">
              <div className="text-xs font-medium text-[#94A3B8]">Voronoi 疆域算法</div>
              <div className="grid grid-cols-2 gap-1 p-1 bg-[#0A1017] border border-[#1E293B] rounded-md">
                <button
                  type="button"
                  onClick={() => setConfig((c) => ({ ...c, mode: 'cost_weighted' }))}
                  className={`py-1.5 text-[11px] rounded transition-colors whitespace-nowrap cursor-pointer ${
                    config.mode === 'cost_weighted'
                      ? 'bg-[#1D2A3A] text-[#F5D38E] font-medium'
                      : 'text-[#8B9BB0] hover:text-[#E6EDF3]'
                  }`}
                >
                  地形加权
                </button>
                <button
                  type="button"
                  onClick={() => setConfig((c) => ({ ...c, mode: 'euclidean' }))}
                  className={`py-1.5 text-[11px] rounded transition-colors whitespace-nowrap cursor-pointer ${
                    config.mode === 'euclidean'
                      ? 'bg-[#1D2A3A] text-[#F5D38E] font-medium'
                      : 'text-[#8B9BB0] hover:text-[#E6EDF3]'
                  }`}
                >
                  欧氏直线对比
                </button>
              </div>

              {config.mode === 'cost_weighted' ? (
                <div className="flex flex-col gap-2.5 text-xs">
                  <label className="flex flex-col gap-1">
                    <div className="flex justify-between">
                      <span className="text-[#8B9BB0]">DEM 坡度阻隔</span>
                      <span className="font-mono text-[#CBD5E1] tabular-nums">
                        {config.slopeWeight.toFixed(1)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={10}
                      step={0.5}
                      value={config.slopeWeight}
                      onChange={(e) =>
                        setConfig((c) => ({ ...c, slopeWeight: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <div className="flex justify-between">
                      <span className="text-[#8B9BB0]">山脉天险惩罚</span>
                      <span className="font-mono text-[#CBD5E1] tabular-nums">
                        {config.mountainPenalty.toFixed(1)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={14}
                      step={0.5}
                      value={config.mountainPenalty}
                      onChange={(e) =>
                        setConfig((c) => ({ ...c, mountainPenalty: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <div className="flex justify-between">
                      <span className="text-[#8B9BB0]">大河渡水阻隔</span>
                      <span className="font-mono text-[#CBD5E1] tabular-nums">
                        {config.riverPenalty.toFixed(1)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={8}
                      step={0.4}
                      value={config.riverPenalty}
                      onChange={(e) =>
                        setConfig((c) => ({ ...c, riverPenalty: Number(e.target.value) }))
                      }
                    />
                  </label>
                </div>
              ) : (
                <p className="text-[11px] text-[#D99B26]/90 leading-relaxed">
                  当前为纯直线欧氏 Voronoi，可观察边界如何无视秦岭、太行山与黄河直接切穿地形。
                </p>
              )}

              <label className="flex items-center justify-between pt-1 text-xs cursor-pointer">
                <span className="text-[#CBD5E1]">古黄河 / 云梦泽古地理覆写</span>
                <input
                  type="checkbox"
                  checked={config.usePaleoGeography}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, usePaleoGeography: e.target.checked }))
                  }
                  className="w-3.5 h-3.5 accent-[#D99B26]"
                />
              </label>
            </div>

            {/* Map View Modes (Paradox-Style Mutually Exclusive着色视角) */}
            <div className="border-t border-[#202B3A] pt-4">
              <div className="text-xs font-medium text-[#94A3B8] mb-2">地图视图</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['political', '政治势力', false],
                    ['geo_regions', '地理大区', false],
                    ['terrain', '纯海拔地貌', false],
                    ['cost', '通行热图', false],
                    ['province_id', '省份 ID 图（引擎栅格）', true],
                  ] as [MapRenderMode, string, boolean][]
                ).map(([m, label, fullSpan]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => handleSelectRenderMode(m)}
                    className={`px-2 py-1.5 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
                      fullSpan ? 'col-span-2' : ''
                    } ${
                      renderMode === m
                        ? 'bg-[#1B2838] border-[#D99B26]/80 text-[#F5D38E] font-medium'
                        : 'bg-[#0C131B] border-[#1F2A38] text-[#8B9BB0] hover:text-[#E6EDF3]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Pure Orthogonal Overlay Layers (Always Enabled Across All Map Modes) */}
            <div className="border-t border-[#202B3A] pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-[#94A3B8]">叠加要素</span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setLayers({
                        settlements: false,
                        passes: false,
                        fords: false,
                        landRoutes: false,
                        waterRoutes: false,
                        rivers: false,
                        mountains: false,
                        contours: false,
                      })
                    }
                    className="text-[#8B9BB0] hover:text-[#F5D38E] transition-colors cursor-pointer"
                  >
                    仅看视图
                  </button>
                  <span className="text-[#334155]">·</span>
                  <button
                    type="button"
                    onClick={() => setLayers(DEFAULT_LAYERS)}
                    className="text-[#8B9BB0] hover:text-[#F5D38E] transition-colors cursor-pointer"
                  >
                    恢复默认
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-y-2 gap-x-2 text-xs text-[#CBD5E1]">
                {(
                  [
                    ['settlements', '城池与辖区'],
                    ['passes', '关隘'],
                    ['fords', '津渡'],
                    ['landRoutes', '陆路通道'],
                    ['waterRoutes', '水路航道'],
                    ['rivers', '水系湖泽'],
                    ['mountains', '山脉标注'],
                    ['contours', '400m 等高线'],
                  ] as [keyof LayerVisibility, string][]
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-1.5 cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={layers[key]}
                      onChange={(e) => setLayers((l) => ({ ...l, [key]: e.target.checked }))}
                      className="w-3.5 h-3.5 accent-[#D99B26]"
                    />
                    <span className="text-[11px] truncate">{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Reset Action */}
            <div className="mt-auto border-t border-[#202B3A] pt-3 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleResetDefaults}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs text-[#8B9BB0] hover:text-[#E6EDF3] hover:bg-[#172130] border border-[#202B3A] rounded transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>重置为默认历史底图</span>
              </button>
            </div>
          </aside>

          {/* Center Interactive Map Canvas */}
          <MapCanvas
            dem={dem}
            voronoi={voronoi}
            settlements={settlements}
            chokepoints={chokepoints}
            routes={eraActiveRoutes}
            routePaths={routePaths}
            era={era}
            config={config}
            layers={layers}
            renderMode={renderMode}
            toolMode={toolMode}
            selected={selected}
            routeProfileProbe={routeProfileProbe}
            cameraTarget={cameraTarget}
            onSelect={setSelected}
            onMoveSettlement={handleMoveSettlement}
            onMoveChokepoint={handleMoveChokepoint}
            onFinishMoveNode={handleFinishMoveNode}
            onAddSettlement={handleAddSettlement}
            onAddChokepoint={handleAddChokepoint}
            onToggleRoute={handleToggleRoute}
          />

          {/* Right Precision Inspector */}
          <InspectorPanel
            selected={selected}
            settlements={settlements}
            chokepoints={chokepoints}
            routes={eraActiveRoutes}
            routePaths={routePaths}
            dem={dem}
            voronoi={voronoi}
            era={era}
            config={config}
            onSelect={setSelected}
            onUpdateSettlement={handleUpdateSettlement}
            onDeleteSettlement={handleDeleteSettlement}
            onUpdateChokepoint={handleUpdateChokepoint}
            onDeleteChokepoint={handleDeleteChokepoint}
            onUpdateRoute={handleUpdateRoute}
            onDeleteRoute={handleDeleteRoute}
            onAddCompanionRoute={handleAddCompanionRoute}
            onSplitRouteAtChokepoint={handleSplitRouteAtChokepoint}
            onJumpCamera={jumpCamera}
            onExportGeoRegionGeoJSON={handleExportGeoRegionGeoJSON}
            onHoverRouteProbe={setRouteProfileProbe}
          />
      </div>

      {activeTab === 'schema' && (
        <SchemaView
          settlements={settlements}
          chokepoints={chokepoints}
          routes={eraActiveRoutes}
          routePaths={routePaths}
          dem={dem}
          voronoi={voronoi}
          era={era}
          config={config}
          onImportGeoJSON={handleImportGeoJSON}
        />
      )}

      {activeTab === 'table' && (
        <DataTableView
          settlements={settlements}
          chokepoints={chokepoints}
          routes={eraActiveRoutes}
          routePaths={routePaths}
          dem={dem}
          voronoi={voronoi}
          era={era}
          config={config}
          onJumpToSettlement={(id) => {
            const st = settlements.find((s) => s.id === id);
            setSelected({ kind: 'settlement', id });
            if (st) jumpCamera(st.lon, st.lat, getTierCameraFocusZoom(st.tier));
          }}
          onJumpToChokepoint={(id) => {
            const cp = chokepoints.find((c) => c.id === id);
            setSelected({ kind: 'chokepoint', id });
            if (cp) jumpCamera(cp.lon, cp.lat, getChokepointCameraFocusZoom(cp.tier));
          }}
          onJumpToRoute={(id) => {
            const r = routes.find((rt) => rt.id === id);
            setSelected({ kind: 'route', id });
            if (r) {
              const a = resolveGraphNode(r.from);
              const b = resolveGraphNode(r.to);
              if (a && b) {
                jumpCamera(
                  (a.lon + b.lon) / 2,
                  (a.lat + b.lat) / 2,
                  (r.scaleLevel ?? 1) === 2 ? 2.7 : 2.0
                );
              }
            }
          }}
        />
      )}

      {activeTab === 'industry' && (
        <IndustryReferenceView
          onTryMode={(mode) => {
            handleSelectRenderMode(mode);
            setActiveTab('map');
          }}
        />
      )}

      {/* Quiet Toast Feedback */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 px-4 py-2 bg-[#162130] border border-[#D99B26]/60 text-xs text-[#F5D38E] rounded-md shadow-xl z-50 pointer-events-none">
          {toast}
        </div>
      )}
    </div>
  );
}
