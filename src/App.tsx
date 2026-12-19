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
  getSettlementGeoRegionId,
  INITIAL_CHOKEPOINTS,
  INITIAL_ROUTES,
  INITIAL_SETTLEMENTS,
} from './data/warringStatesData';
import {
  buildDEMFromRaster,
  decodeUploadedDEMImage,
  generateChinaDEM,
  loadRealChinaSRTM,
  RawElevationRaster,
} from './engine/demGenerator';
import { buildMasterGeoJSON, triggerFileDownload } from './engine/exporters';
import { computeAllRoutePaths, computeVoronoiTerritories } from './engine/voronoiEngine';
import {
  Chokepoint,
  EraId,
  FactionId,
  GeoRegionId,
  LayerVisibility,
  MapRenderMode,
  RouteEdge,
  RouteNameSource,
  RouteType,
  SelectedEntity,
  Settlement,
  ToolMode,
  VoronoiConfig,
  WorkspaceTab,
} from './types/mapTypes';

const STORAGE_KEY = 'jiuzhou_slg_workbench_v5';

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
  dem: true,
  contours: false,
  rivers: true,
  mountains: false,
  voronoiFill: true,
  voronoiBorders: true,
  settlements: true,
  chokepoints: true,
  routes: true,
  geoRegions: false,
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
        return {
          settlements: parsed.settlements,
          chokepoints: parsed.chokepoints,
          routes: parsed.routes,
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
  const initial = useMemo(() => loadInitialState(), []);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('map');
  const [settlements, setSettlements] = useState<Settlement[]>(initial.settlements);
  const [chokepoints, setChokepoints] = useState<Chokepoint[]>(initial.chokepoints);
  const [routes, setRoutes] = useState<RouteEdge[]>(initial.routes);
  const [era, setEra] = useState<EraId>(initial.era);
  const [config, setConfig] = useState<VoronoiConfig>(initial.config);
  const [layers, setLayers] = useState<LayerVisibility>(DEFAULT_LAYERS);
  const [renderMode, setRenderMode] = useState<MapRenderMode>('hybrid');
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [selected, setSelected] = useState<SelectedEntity>({ kind: 'settlement', id: 'city_xianyang' });
  const [cameraTarget, setCameraTarget] = useState<CameraTarget | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [rawDemRaster, setRawDemRaster] = useState<RawElevationRaster | null>(null);
  const [isCustomDem, setIsCustomDem] = useState(false);
  const demFileInputRef = useRef<HTMLInputElement>(null);

  // Load real bundled NASA SRTM + GMTED2010 China DEM automatically on startup
  useEffect(() => {
    let active = true;
    loadRealChinaSRTM()
      .then((raster) => {
        if (active) setRawDemRaster(raster);
      })
      .catch(() => {
        // Fallback silently to procedural China DEM if asset unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  // Persist user calibration edits automatically to localStorage
  useEffect(() => {
    try {
      const payload: SavedDraft = { settlements, chokepoints, routes, era, config };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota issues
    }
  }, [settlements, chokepoints, routes, era, config]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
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

  // Real-time Cost-Weighted / Euclidean Voronoi computation
  const voronoi = useMemo(
    () => computeVoronoiTerritories(dem, settlements, routes, deferredConfig),
    [dem, settlements, routes, deferredConfig]
  );

  // Real terrain-following least-cost geographic paths for every strategic route (A* on SRTM DEM)
  const routePaths = useMemo(
    () => computeAllRoutePaths(routes, settlements, chokepoints, dem, deferredConfig),
    [routes, settlements, chokepoints, dem, deferredConfig]
  );

  // Handlers
  const handleMoveSettlement = (id: string, lon: number, lat: number) => {
    setSettlements((prev) => prev.map((s) => (s.id === id ? { ...s, lon, lat } : s)));
  };

  const handleUpdateSettlement = (id: string, patch: Partial<Settlement>) => {
    setSettlements((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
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
    // Inherit geographic macro-region from nearest existing settlement
    let nearest = settlements[0];
    let bestDist = Infinity;
    for (const s of settlements) {
      const d = Math.hypot(s.lon - lon, s.lat - lat);
      if (d < bestDist) {
        bestDist = d;
        nearest = s;
      }
    }
    const newCity: Settlement = {
      id,
      name: `新城${idx}`,
      modernRef: '自定义校准点位',
      lon: Number(lon.toFixed(3)),
      lat: Number(lat.toFixed(3)),
      tier: 'town',
      voronoiWeight: 1.0,
      factionByEra: {
        fenghuo_zhuhou: 'zhou',
        sanjia_fenjin: 'zhou',
        zhanguo_qixiong: 'qin',
      },
      geoRegionId: nearest ? getSettlementGeoRegionId(nearest) : 'zhongyuan',
      provinceRgb: randomDistinctRgb(idx + Date.now()),
    };
    setSettlements((prev) => [...prev, newCity]);
    setSelected({ kind: 'settlement', id });
    setToolMode('select');
    showToast(`已新增城池「${newCity.name}」`);
  };

  const handleMoveChokepoint = (id: string, lon: number, lat: number) => {
    setChokepoints((prev) => prev.map((c) => (c.id === id ? { ...c, lon, lat } : c)));
  };

  const handleUpdateChokepoint = (id: string, patch: Partial<Chokepoint>) => {
    setChokepoints((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    if ('controlsRouteId' in patch) {
      setRoutes((prev) =>
        prev.map((r) => {
          const cleaned = r.chokepointIds.filter((cid) => cid !== id);
          if (patch.controlsRouteId && r.id === patch.controlsRouteId) {
            return { ...r, chokepointIds: [...cleaned, id] };
          }
          return { ...r, chokepointIds: cleaned };
        })
      );
    }
  };

  const handleDeleteChokepoint = (id: string) => {
    setChokepoints((prev) => prev.filter((c) => c.id !== id));
    setRoutes((prev) =>
      prev.map((r) => ({ ...r, chokepointIds: r.chokepointIds.filter((cid) => cid !== id) }))
    );
    setSelected(null);
    showToast('已移除关隘节点');
  };

  const handleAddChokepoint = (lon: number, lat: number) => {
    const idx = chokepoints.length + 1;
    const id = `pass_custom_${Date.now().toString(36).slice(-4)}`;
    const newPass: Chokepoint = {
      id,
      name: `新关隘${idx}`,
      modernRef: '自定义关隘点位',
      kind: 'mountain_pass',
      lon: Number(lon.toFixed(3)),
      lat: Number(lat.toFixed(3)),
    };
    setChokepoints((prev) => [...prev, newPass]);
    setSelected({ kind: 'chokepoint', id });
    setToolMode('select');
    showToast(`已放置关隘「${newPass.name}」`);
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

    const fromCity = settlements.find((s) => s.id === fromId);
    const toCity = settlements.find((s) => s.id === toId);
    const suffix = routeType === 'river_way' ? 'water' : 'land';
    const labelSuffix =
      routeType === 'river_way' ? '水道' : routeType === 'mountain_trail' ? '山道' : '官道';
    const autoName = `${(fromCity?.name ?? '').slice(0, 1)}${(toCity?.name ?? '').slice(0, 1)}${labelSuffix}`;
    const id = `route_${fromId.replace('city_', '')}_${toId.replace('city_', '')}_${suffix}_${Date.now().toString(36).slice(-3)}`;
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
      `已为「${fromCity?.name ?? fromId} ⇄ ${toCity?.name ?? toId}」${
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
    const fromCity = settlements.find((s) => s.id === fromId);
    const toCity = settlements.find((s) => s.id === toId);

    // Cycle: None -> Land -> Land + Water (dual channel) -> Disconnect all
    if (existingLand && existingWater) {
      const removeIds = new Set(pairRoutes.map((r) => r.id));
      setRoutes((prev) => prev.filter((r) => !removeIds.has(r.id)));
      if (selected?.kind === 'route' && removeIds.has(selected.id)) setSelected(null);
      showToast(`已断开「${fromCity?.name ?? fromId} ⇄ ${toCity?.name ?? toId}」水陆通道`);
      return;
    }

    if (existingLand && !existingWater) {
      handleAddCompanionRoute(fromId, toId, 'river_way');
      return;
    }

    if (!existingLand && existingWater) {
      const adj = voronoi.statsById[fromId]?.adjacencies.find((a) => a.neighborId === toId);
      const landType: RouteType =
        adj?.borderType === 'mountain_ridge' ? 'mountain_trail' : 'official_road';
      handleAddCompanionRoute(fromId, toId, landType);
      return;
    }

    // Industry-standard SLG adjacency rule: only territories sharing a real Voronoi border can connect directly
    const adj = voronoi.statsById[fromId]?.adjacencies.find((a) => a.neighborId === toId);

    if (!adj) {
      showToast(
        `无法跨区建路：「${fromCity?.name ?? fromId}」与「${toCity?.name ?? toId}」辖区并不接壤，仅允许相邻辖区直接连线`
      );
      return;
    }

    const inferredType: RouteType =
      adj.borderType === 'mountain_ridge' ? 'mountain_trail' : 'official_road';
    const labelSuffix = inferredType === 'mountain_trail' ? '山道' : '官道';
    const autoName = `${(fromCity?.name ?? '').slice(0, 1)}${(toCity?.name ?? '').slice(0, 1)}${labelSuffix}`;

    const id = `route_${fromId.replace('city_', '')}_${toId.replace('city_', '')}_land_${Date.now().toString(36).slice(-3)}`;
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
      `已建立「${fromCity?.name} ⇄ ${toCity?.name}」${
        inferredType === 'mountain_trail' ? '山道陆路' : '官道陆路'
      }（再次点击可叠加并行水路）`
    );
  };

  const handleUpdateRoute = (id: string, patch: Partial<RouteEdge>) => {
    setRoutes((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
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
      showToast(`已载入自定义高程底图「${file.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '高程图解析失败，请确认 PNG 格式有效');
    }
  };

  const handleResetDefaults = () => {
    setSettlements(INITIAL_SETTLEMENTS);
    setChokepoints(INITIAL_CHOKEPOINTS);
    setRoutes(INITIAL_ROUTES);
    setEra('sanjia_fenjin');
    setConfig(DEFAULT_VORONOI_CONFIG);
    setLayers(DEFAULT_LAYERS);
    setRenderMode('hybrid');
    setSelected({ kind: 'settlement', id: 'city_xianyang' });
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
    const gj = buildMasterGeoJSON(settlements, chokepoints, routes, dem, voronoi, era, config);
    triggerFileDownload(
      `warring_states_${era}_master.geojson`,
      JSON.stringify(gj, null, 2),
      'application/geo+json'
    );
    showToast('已导出标准 GeoJSON 主数据文件');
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
          const rawRegionId = f.properties.geo_region_id;
          const validRegionId: GeoRegionId | undefined =
            typeof rawRegionId === 'string' && rawRegionId in GEO_REGIONS
              ? (rawRegionId as GeoRegionId)
              : undefined;
          nextSettlements.push({
            id: String(f.id || `city_${nextSettlements.length + 1}`),
            name: String(f.properties.name || '未命名城池'),
            modernRef: String(f.properties.modern_ref || ''),
            lon: Number(lon),
            lat: Number(lat),
            tier: f.properties.tier || 'town',
            voronoiWeight: Number(f.properties.voronoi_weight || 1.0),
            factionByEra:
              f.properties.faction_history && 'fenghuo_zhuhou' in f.properties.faction_history
                ? f.properties.faction_history
                : {
                    fenghuo_zhuhou: activeF,
                    sanjia_fenjin: activeF,
                    zhanguo_qixiong: activeF,
                  },
            geoRegionId: validRegionId,
            provinceRgb: Array.isArray(f.properties.province_rgb)
              ? f.properties.province_rgb
              : randomDistinctRgb(nextSettlements.length + 10),
            note: f.properties.note || '',
          });
        } else if (ft === 'chokepoint' && f.geometry?.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates;
          nextChokepoints.push({
            id: String(f.id || `pass_${nextChokepoints.length + 1}`),
            name: String(f.properties.name || '未命名关隘'),
            modernRef: String(f.properties.modern_ref || ''),
            kind: f.properties.kind || 'mountain_pass',
            lon: Number(lon),
            lat: Number(lat),
            controlsRouteId: f.properties.controls_route_id || undefined,
            note: f.properties.note || '',
          });
        } else if (ft === 'route' && f.properties?.from && f.properties?.to) {
          const rawNameSource = f.properties.name_source;
          const nameSource: RouteNameSource | undefined =
            rawNameSource === 'historical' || rawNameSource === 'geographic'
              ? rawNameSource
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

      setSettlements(nextSettlements);
      setChokepoints(nextChokepoints);
      setRoutes(nextRoutes);
      setSelected({ kind: 'settlement', id: nextSettlements[0].id });
      return {
        ok: true,
        message: `无损导入成功：${nextSettlements.length} 座城池（含地理区块）、${nextChokepoints.length} 处关隘、${nextRoutes.length} 条水陆通道（含正式命名）。`,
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
            <span>导出 GeoJSON</span>
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'map' && (
        <div className="flex-1 flex overflow-hidden">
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
                    ['add_chokepoint', '新增关隘', Shield],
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

            {/* Base Map Mode (Mutually Exclusive Pixel Base) */}
            <div className="border-t border-[#202B3A] pt-4">
              <div className="text-xs font-medium text-[#94A3B8] mb-2">底图模式</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['hybrid', '彩色地貌'],
                    ['dem', '纯高程地貌'],
                    ['cost', '通行热图'],
                    ['province_id', '省份 ID 图'],
                  ] as [MapRenderMode, string][]
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setRenderMode(m)}
                    className={`px-2 py-1.5 text-[11px] rounded border transition-colors whitespace-nowrap cursor-pointer ${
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

            {/* Overlay Layers (Drawn Above Base Map) */}
            <div className="border-t border-[#202B3A] pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-[#94A3B8]">叠加图层</span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setLayers({
                        dem: true,
                        contours: false,
                        rivers: false,
                        mountains: false,
                        voronoiFill: false,
                        voronoiBorders: false,
                        settlements: false,
                        chokepoints: false,
                        routes: false,
                        geoRegions: false,
                      })
                    }
                    className="text-[#8B9BB0] hover:text-[#F5D38E] transition-colors cursor-pointer"
                  >
                    仅看底图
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
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={layers.settlements}
                    onChange={(e) =>
                      setLayers((l) => ({
                        ...l,
                        settlements: e.target.checked,
                        voronoiBorders: e.target.checked,
                      }))
                    }
                    className="w-3.5 h-3.5 accent-[#D99B26]"
                  />
                  <span className="text-[11px] truncate">城池与辖区</span>
                </label>
                <label
                  title={
                    renderMode !== 'hybrid' ? '仅在「彩色地貌」底图模式下叠加填色' : undefined
                  }
                  className={`flex items-center gap-1.5 select-none ${
                    renderMode === 'hybrid'
                      ? 'cursor-pointer'
                      : 'opacity-40 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={renderMode !== 'hybrid'}
                    checked={layers.voronoiFill}
                    onChange={(e) =>
                      setLayers((l) => ({
                        ...l,
                        voronoiFill: e.target.checked,
                        geoRegions: e.target.checked ? false : l.geoRegions,
                      }))
                    }
                    className="w-3.5 h-3.5 accent-[#D99B26]"
                  />
                  <span className="text-[11px] truncate">势力填色</span>
                </label>
                <label
                  title={
                    renderMode !== 'hybrid' ? '仅在「彩色地貌」底图模式下叠加填色' : undefined
                  }
                  className={`flex items-center gap-1.5 select-none ${
                    renderMode === 'hybrid'
                      ? 'cursor-pointer'
                      : 'opacity-40 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={renderMode !== 'hybrid'}
                    checked={layers.geoRegions}
                    onChange={(e) =>
                      setLayers((l) => ({
                        ...l,
                        geoRegions: e.target.checked,
                        voronoiFill: e.target.checked ? false : l.voronoiFill,
                      }))
                    }
                    className="w-3.5 h-3.5 accent-[#D99B26]"
                  />
                  <span className="text-[11px] truncate">地理区块</span>
                </label>
                {(
                  [
                    ['chokepoints', '关隘津渡', true],
                    ['routes', '水陆通道', true],
                    ['rivers', '水系湖泽', true],
                    ['mountains', '山脉标注', true],
                    ['contours', '400m 等高线', renderMode === 'hybrid' || renderMode === 'dem'],
                  ] as [keyof LayerVisibility, string, boolean][]
                ).map(([key, label, enabled]) => (
                  <label
                    key={key}
                    title={!enabled ? '仅在「彩色地貌 / 纯高程地貌」底图模式下生效' : undefined}
                    className={`flex items-center gap-1.5 select-none ${
                      enabled ? 'cursor-pointer' : 'opacity-40 cursor-not-allowed'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={!enabled}
                      checked={layers[key]}
                      onChange={(e) => setLayers((l) => ({ ...l, [key]: e.target.checked }))}
                      className="w-3.5 h-3.5 accent-[#D99B26]"
                    />
                    <span className="text-[11px] truncate">{label}</span>
                  </label>
                ))}
              </div>
              {renderMode !== 'hybrid' && (
                <p className="mt-2 text-[11px] text-[#7D8FA6] leading-relaxed">
                  当前底图模式下，势力填色与地理区块填色已自动暂停；切回「彩色地貌」即可恢复叠加。
                </p>
              )}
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
            routes={routes}
            routePaths={routePaths}
            era={era}
            config={config}
            layers={layers}
            renderMode={renderMode}
            toolMode={toolMode}
            selected={selected}
            cameraTarget={cameraTarget}
            onSelect={setSelected}
            onMoveSettlement={handleMoveSettlement}
            onMoveChokepoint={handleMoveChokepoint}
            onAddSettlement={handleAddSettlement}
            onAddChokepoint={handleAddChokepoint}
            onToggleRoute={handleToggleRoute}
          />

          {/* Right Precision Inspector */}
          <InspectorPanel
            selected={selected}
            settlements={settlements}
            chokepoints={chokepoints}
            routes={routes}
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
            onJumpCamera={jumpCamera}
          />
        </div>
      )}

      {activeTab === 'schema' && (
        <SchemaView
          settlements={settlements}
          chokepoints={chokepoints}
          routes={routes}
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
          routes={routes}
          routePaths={routePaths}
          dem={dem}
          voronoi={voronoi}
          era={era}
          config={config}
          onJumpToSettlement={(id) => {
            const st = settlements.find((s) => s.id === id);
            setSelected({ kind: 'settlement', id });
            if (st) jumpCamera(st.lon, st.lat, 2.0);
          }}
          onJumpToChokepoint={(id) => {
            const cp = chokepoints.find((c) => c.id === id);
            setSelected({ kind: 'chokepoint', id });
            if (cp) jumpCamera(cp.lon, cp.lat, 2.2);
          }}
          onJumpToRoute={(id) => {
            const r = routes.find((rt) => rt.id === id);
            setSelected({ kind: 'route', id });
            if (r) {
              const a = settlements.find((s) => s.id === r.from);
              const b = settlements.find((s) => s.id === r.to);
              if (a && b) jumpCamera((a.lon + b.lon) / 2, (a.lat + b.lat) / 2, 1.9);
            }
          }}
        />
      )}

      {activeTab === 'industry' && (
        <IndustryReferenceView
          onTryMode={(mode, geoRegions) => {
            setRenderMode(mode);
            if (typeof geoRegions === 'boolean') {
              setLayers((l) => ({
                ...l,
                geoRegions,
                voronoiFill: geoRegions ? false : l.voronoiFill,
              }));
            }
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
