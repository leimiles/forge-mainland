import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Compass, Lock, Trash2, Upload, X } from 'lucide-react';
import {
  FACTION_LIFESPAN_NOTES,
  GEO_REGION_DETAILS,
  getFactionEraProfile,
} from '../data/factionEraProfiles';
import {
  ERA_ACTIVE_FACTIONS,
  ERA_METADATA,
  FACTIONS,
  GEO_REGIONS,
  getChokepointFaction,
  getGraphNodeDisplayName,
  getMarshHydrology,
  getRiverHydrology,
  getRouteDisplayName,
  getSettlementDisplayName,
  getSettlementGeoRegionId,
  HISTORICAL_BOOKMARKS,
  isPresetHistoricalChokepoint,
  isPresetHistoricalSettlement,
  MARSH_ZONES,
  RIVER_BASIN_LABELS,
  RIVER_TIER_LABELS,
  RIVERS,
} from '../data/warringStatesData';
import { sampleElevationAt } from '../engine/demGenerator';
import {
  getChokepointCameraFocusZoom,
  getTierCameraFocusZoom,
} from '../engine/vectorOverlayRenderer';
import {
  closestPointOnLonLatPolyline,
  computeMarshHydrologyMetrics,
  computeRiverHydrologyMetrics,
  computeRouteMetrics,
  computeRouteProfile,
  computeWaterwaySliceMetrics,
  getLockedWaterwaysForFord,
  getRouteLevelLabel,
  gradientToSlopeHex,
  RiverSlopeBand,
  RouteProfileLevel,
} from '../engine/voronoiEngine';
import {
  BorderType,
  Chokepoint,
  ChokepointFactionId,
  ChokepointKind,
  ChokepointTier,
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  RouteEdge,
  RouteNameSource,
  RouteProfileProbe,
  RouteType,
  SelectedEntity,
  Settlement,
  SettlementTier,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

interface InspectorPanelProps {
  selected: SelectedEntity;
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  routePaths?: Record<string, [number, number][]>;
  dem: DEMGrid;
  voronoi: VoronoiResult;
  era: EraId;
  config: VoronoiConfig;
  onSelect: (entity: SelectedEntity) => void;
  onUpdateSettlement: (id: string, patch: Partial<Settlement>) => void;
  onDeleteSettlement: (id: string) => void;
  onUpdateChokepoint: (id: string, patch: Partial<Chokepoint>) => void;
  onDeleteChokepoint: (id: string) => void;
  onUpdateRoute: (id: string, patch: Partial<RouteEdge>) => void;
  onDeleteRoute: (id: string) => void;
  onAddCompanionRoute: (fromId: string, toId: string, routeType: RouteType) => void;
  onSplitRouteAtChokepoint?: (routeId: string, chokepointId: string) => void;
  onJumpCamera: (lon: number, lat: number, zoom: number) => void;
  onExportGeoRegionGeoJSON: (regionId: GeoRegionId) => void;
  onHoverRouteProbe?: (probe: RouteProfileProbe | null) => void;
}

const BORDER_LABELS: Record<BorderType, string> = {
  plain: '平原接壤',
  river: '大河阻隔',
  mountain_ridge: '山脉天险',
  coast: '海岸线',
};

const TIER_LABELS: Record<SettlementTier, string> = {
  mega: '巨型城市',
  large: '大型城市',
  medium: '中型城市',
  small: '小型城市',
};

const TIER_LOD_HINTS: Record<SettlementTier, string> = {
  mega: 'LOD 0 常显（100%+）',
  large: 'LOD 0 常显（100%+）',
  medium: '中段缩放渐显（135%–195%）',
  small: '局部展开显现（225%–295%）',
};

const CHOKEPOINT_LABELS: Record<ChokepointKind, string> = {
  mountain_pass: '关隘',
  river_ford: '津渡',
};

const CHOKEPOINT_TIER_LABELS: Record<ChokepointTier, string> = {
  large: '大型',
  medium: '中型',
  small: '小型',
};

const CHOKEPOINT_TIER_LOD_HINTS: Record<ChokepointTier, string> = {
  large: 'LOD 0 常显（100%+）',
  medium: '中段缩放渐显（135%–195%）',
  small: '局部展开显现（225%–295%）',
};

const ROUTE_TYPE_LABELS: Record<RouteType, string> = {
  official_road: '驰道官道',
  mountain_trail: '山间栈道',
  river_way: '水路航道',
};

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  selected,
  settlements,
  chokepoints,
  routes,
  routePaths,
  dem,
  voronoi,
  era,
  config,
  onSelect,
  onUpdateSettlement,
  onDeleteSettlement,
  onUpdateChokepoint,
  onDeleteChokepoint,
  onUpdateRoute,
  onDeleteRoute,
  onAddCompanionRoute,
  onSplitRouteAtChokepoint,
  onJumpCamera,
  onExportGeoRegionGeoJSON,
  onHoverRouteProbe,
}) => {
  const settlementsById = useMemo(
    () => Object.fromEntries(settlements.map((s) => [s.id, s])),
    [settlements]
  );

  const chokepointsById = useMemo(
    () => Object.fromEntries(chokepoints.map((c) => [c.id, c])),
    [chokepoints]
  );

  // Faction inspector collapsible sections (all collapsed by default)
  const [factionEventsOpen, setFactionEventsOpen] = useState(false);
  const [factionCitiesOpen, setFactionCitiesOpen] = useState(false);
  const [factionChokepointsOpen, setFactionChokepointsOpen] = useState(false);
  const [factionNeighborsOpen, setFactionNeighborsOpen] = useState(false);
  const [hoveredSampleIdx, setHoveredSampleIdx] = useState<number | null>(null);
  const [hoveredSpanIdx, setHoveredSpanIdx] = useState<number | null>(null);

  const selectedKey = selected ? `${selected.kind}:${selected.id}` : 'none';
  useEffect(() => {
    setFactionEventsOpen(false);
    setFactionCitiesOpen(false);
    setFactionChokepointsOpen(false);
    setFactionNeighborsOpen(false);
    setHoveredSampleIdx(null);
    setHoveredSpanIdx(null);
  }, [selectedKey, era]);

  const selectedRoute = useMemo(
    () => (selected?.kind === 'route' ? routes.find((r) => r.id === selected.id) ?? null : null),
    [selected, routes]
  );

  const selectedWaterwaySlice = useMemo(() => {
    if (!selectedRoute || selectedRoute.routeType !== 'river_way') return null;
    return computeWaterwaySliceMetrics(
      selectedRoute,
      settlementsById,
      chokepoints,
      dem,
      config,
      routePaths?.[selectedRoute.id],
      era,
      chokepointsById
    );
  }, [selectedRoute, settlementsById, chokepointsById, chokepoints, dem, config, routePaths, era]);

  const selectedRouteMetrics = useMemo(() => {
    if (!selectedRoute || selectedRoute.routeType === 'river_way') return null;
    return computeRouteMetrics(
      selectedRoute,
      settlementsById,
      dem,
      config,
      routePaths?.[selectedRoute.id],
      chokepointsById
    );
  }, [selectedRoute, settlementsById, chokepointsById, dem, config, routePaths]);

  const selectedRouteProfile = useMemo(() => {
    if (!selectedRoute || selectedRoute.routeType === 'river_way') return null;
    const attachedCps = selectedRoute.chokepointIds
      .map((cid) => chokepoints.find((c) => c.id === cid))
      .filter((c): c is Chokepoint => Boolean(c));
    return computeRouteProfile(
      selectedRoute,
      settlementsById,
      attachedCps,
      dem,
      config,
      routePaths?.[selectedRoute.id],
      chokepointsById
    );
  }, [selectedRoute, settlementsById, chokepointsById, chokepoints, dem, config, routePaths]);

  const selectedRiver = useMemo(
    () => (selected?.kind === 'river' ? RIVERS.find((r) => r.id === selected.id) ?? null : null),
    [selected]
  );

  const selectedRiverMetrics = useMemo(() => {
    if (!selectedRiver) return null;
    return computeRiverHydrologyMetrics(
      selectedRiver,
      dem,
      voronoi,
      settlements,
      chokepoints,
      routes,
      routePaths ?? {}
    );
  }, [selectedRiver, dem, voronoi, settlements, chokepoints, routes, routePaths]);

  const selectedMarsh = useMemo(
    () => (selected?.kind === 'marsh' ? MARSH_ZONES.find((m) => m.id === selected.id) ?? null : null),
    [selected]
  );

  const selectedMarshMetrics = useMemo(() => {
    if (!selectedMarsh) return null;
    return computeMarshHydrologyMetrics(selectedMarsh, dem, voronoi, settlements, chokepoints);
  }, [selectedMarsh, dem, voronoi, settlements, chokepoints]);

  // Empty selection: Dataset overview & Historical Geography Bookmarks
  if (!selected) {
    const totalAdjPairs = Object.values(voronoi.statsById).reduce(
      (sum, st) => sum + st.adjacencies.length,
      0
    );
    const mountainBorders = Object.values(voronoi.statsById).reduce(
      (sum, st) => sum + st.adjacencies.filter((a) => a.borderType === 'mountain_ridge').length,
      0
    );

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-6">
        <div>
          <h2 className="text-sm font-semibold text-[#E6EDF3]">属性与拓扑校准</h2>
          <p className="mt-1.5 text-xs text-[#8B9BB0] leading-relaxed">
            在左侧地图点击城池、关隘、道路、水系或湖泽可检视属性；点击势力疆域或地理区块可查看该时期的史实与地理概况。
          </p>
        </div>

        {/* Quantitative Summary */}
        <div className="border-t border-[#202B3A] pt-4">
          <div className="text-xs font-medium text-[#94A3B8] mb-3">当前演算统计</div>
          <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-xs">
            <div>
              <div className="text-[#64748B]">城池节点</div>
              <div className="text-base font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {settlements.length}
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">关隘津渡</div>
              <div className="text-base font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {chokepoints.length}
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">显式道路边</div>
              <div className="text-base font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {routes.length}
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">Voronoi 耗时</div>
              <div className="text-base font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {voronoi.computeTimeMs} ms
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">自动识别邻接边</div>
              <div className="text-sm font-mono text-[#CBD5E1] tabular-nums mt-0.5">
                {Math.round(totalAdjPairs / 2)} 对
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">山脉阻隔边界</div>
              <div className="text-sm font-mono text-[#D99B26] tabular-nums mt-0.5">
                {Math.round(mountainBorders / 2)} 段
              </div>
            </div>
          </div>
        </div>

        {/* Classic Geography Calibration Bookmarks */}
        <div className="border-t border-[#202B3A] pt-4">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#94A3B8] mb-2.5">
            <Compass className="w-3.5 h-3.5 text-[#D99B26]" />
            <span>经典地理校准样板</span>
          </div>
          <p className="text-[11px] text-[#64748B] mb-3 leading-relaxed">
            点击定位到典型地形锁钥，切换左侧“地形加权 / 欧氏直线 Voronoi”即可直观对比山川阻隔效果。
          </p>
          <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
            {HISTORICAL_BOOKMARKS.map((bm) => (
              <button
                key={bm.id}
                type="button"
                onClick={() => onJumpCamera(bm.lon, bm.lat, bm.zoom)}
                className="py-2.5 px-1 text-left hover:bg-[#172130] transition-colors cursor-pointer"
              >
                <div className="text-xs font-medium text-[#E6EDF3]">{bm.label}</div>
                <div className="text-[11px] text-[#7D8FA6] mt-0.5">{bm.subtitle}</div>
              </button>
            ))}
          </div>
        </div>
      </aside>
    );
  }

  // Faction Era Overview Inspector (点击势力领地 / 势力概况)
  if (selected.kind === 'faction') {
    const faction = FACTIONS[selected.id];
    if (!faction) return null;

    const eraMeta = ERA_METADATA[era];
    const profile = getFactionEraProfile(era, faction.id);
    const memberSettlements = settlements
      .filter((s) => s.factionByEra[era] === faction.id)
      .sort((a, b) => {
        const tierRank: Record<SettlementTier, number> = {
          mega: 0,
          large: 1,
          medium: 2,
          small: 3,
        };
        return tierRank[a.tier] - tierRank[b.tier];
      });
    const memberChokepoints = chokepoints.filter((c) => getChokepointFaction(c, era) === faction.id);

    const totalMapArea = Object.values(voronoi.statsById).reduce(
      (sum, st) => sum + st.areaKm2Approx,
      0
    );
    let totalAreaKm2 = 0;
    let totalPixels = 0;
    let plainW = 0;
    let hillW = 0;
    let mountainW = 0;
    let riverW = 0;

    const regionCounts = new Map<GeoRegionId, number>();
    const neighborFactionBorders = new Map<
      FactionId,
      { borderPixels: number; hasMountainBarrier: boolean; hasRiverBarrier: boolean }
    >();

    for (const s of memberSettlements) {
      const rid = getSettlementGeoRegionId(s);
      regionCounts.set(rid, (regionCounts.get(rid) || 0) + 1);
      const st = voronoi.statsById[s.id];
      if (!st) continue;
      totalAreaKm2 += st.areaKm2Approx;
      totalPixels += st.pixelCount;
      plainW += st.terrainComposition.plain * st.pixelCount;
      hillW += st.terrainComposition.hill * st.pixelCount;
      mountainW += st.terrainComposition.mountain * st.pixelCount;
      riverW += st.terrainComposition.water * st.pixelCount;

      for (const adj of st.adjacencies) {
        const nb = settlementsById[adj.neighborId];
        if (!nb) continue;
        const nbFaction = nb.factionByEra[era];
        if (nbFaction === faction.id) continue;
        const cur = neighborFactionBorders.get(nbFaction) || {
          borderPixels: 0,
          hasMountainBarrier: false,
          hasRiverBarrier: false,
        };
        cur.borderPixels += adj.borderLengthPx;
        if (adj.borderType === 'mountain_ridge') cur.hasMountainBarrier = true;
        if (adj.borderType === 'river') cur.hasRiverBarrier = true;
        neighborFactionBorders.set(nbFaction, cur);
      }
    }

    const areaSharePct = totalMapArea > 0 ? ((totalAreaKm2 / totalMapArea) * 100).toFixed(1) : '0.0';
    const terrainShare =
      totalPixels > 0
        ? {
            plain: Math.round((plainW / totalPixels) * 100),
            hill: Math.round((hillW / totalPixels) * 100),
            mountain: Math.round((mountainW / totalPixels) * 100),
            river: Math.round((riverW / totalPixels) * 100),
          }
        : { plain: 0, hill: 0, mountain: 0, river: 0 };

    const coveredRegions = Array.from(regionCounts.entries()).sort((a, b) => b[1] - a[1]);
    const sortedNeighbors = Array.from(neighborFactionBorders.entries()).sort(
      (a, b) => b[1].borderPixels - a[1].borderPixels
    );

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className="w-1 self-stretch rounded-full shrink-0 mt-0.5"
              style={{ backgroundColor: faction.strokeColor }}
            />
            <div className="min-w-0">
              <div className="text-[11px] text-[#8B9BB0]">
                {eraMeta.label} · {eraMeta.year}
              </div>
              <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{faction.name}</h2>
              <div className="text-[11px] text-[#D99B26] mt-0.5">
                {profile ? profile.status : '本时期未立国或已并灭'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelect(null)}
            title="返回总览"
            className="p-1.5 text-[#7D8FA6] hover:text-[#E6EDF3] hover:bg-[#1B2635] rounded transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Historical Era Profile */}
        {profile ? (
          <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-3 text-xs">
            <div className="text-xs font-medium text-[#94A3B8]">当期史实概况</div>
            <div className="grid grid-cols-1 gap-2 bg-[#0C131B] border border-[#1E293B] rounded p-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[#64748B] shrink-0">当期君主</span>
                <span className="text-[#E6EDF3] text-right">{profile.ruler}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-t border-[#172130] pt-1.5">
                <span className="text-[#64748B] shrink-0">当期都城</span>
                <span className="text-[#CBD5E1] text-right">{profile.capital}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-t border-[#172130] pt-1.5">
                <span className="text-[#64748B] shrink-0">地缘依托</span>
                <span className="text-[#CBD5E1] text-right">{profile.geoBase}</span>
              </div>
            </div>

            <p className="text-[#CBD5E1] leading-relaxed">{profile.summary}</p>
            <div className="text-[10px] text-[#64748B]">考据：{profile.sources}</div>

            <div className="border-t border-[#1D2736] pt-2.5 flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setFactionEventsOpen((v) => !v)}
                className="w-full flex items-center justify-between py-0.5 text-xs font-medium text-[#94A3B8] hover:text-[#E6EDF3] transition-colors cursor-pointer"
              >
                <span>
                  当期标志史事
                  <span className="font-mono tabular-nums text-[11px] text-[#64748B] ml-1.5">
                    ({profile.keyEvents.length})
                  </span>
                </span>
                {factionEventsOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[#7D8FA6]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[#7D8FA6]" />
                )}
              </button>
              {factionEventsOpen && (
                <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
                  {profile.keyEvents.map((ev, i) => (
                    <div key={i} className="py-1.5 text-[11px] text-[#94A3B8] leading-relaxed">
                      {ev}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-2 text-xs">
            <div className="text-xs font-medium text-[#94A3B8]">存续考据</div>
            <p className="text-[#94A3B8] leading-relaxed">{FACTION_LIFESPAN_NOTES[faction.id]}</p>
          </div>
        )}

        {/* Live Spatial Territory Metrics */}
        <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-3">
          <div className="text-xs font-medium text-[#94A3B8]">当前舆图实测疆域</div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="text-[#64748B]">实控城池</div>
              <div className="text-sm font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {memberSettlements.length} 座
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">演算疆域面积</div>
              <div className="text-sm font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {totalAreaKm2.toLocaleString()} km²
                <span className="text-[10px] text-[#7D8FA6] font-normal ml-1">
                  ({areaSharePct}%)
                </span>
              </div>
            </div>
          </div>

          {totalPixels > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between text-[11px] text-[#8B9BB0]">
                <span>疆域地形构成</span>
                <span className="font-mono tabular-nums text-[#CBD5E1]">
                  平原 {terrainShare.plain}% · 山地 {terrainShare.mountain}%
                </span>
              </div>
              <div className="h-2 w-full rounded-sm overflow-hidden flex bg-[#0B1117]">
                <div
                  style={{ width: `${terrainShare.plain}%` }}
                  className="bg-[#5A7B56]"
                  title={`平原 ${terrainShare.plain}%`}
                />
                <div
                  style={{ width: `${terrainShare.hill}%` }}
                  className="bg-[#A3854F]"
                  title={`丘陵 ${terrainShare.hill}%`}
                />
                <div
                  style={{ width: `${terrainShare.mountain}%` }}
                  className="bg-[#8A5A44]"
                  title={`山地 ${terrainShare.mountain}%`}
                />
                <div
                  style={{ width: `${terrainShare.river}%` }}
                  className="bg-[#3B82A6]"
                  title={`水泽 ${terrainShare.river}%`}
                />
              </div>
            </div>
          )}

          {coveredRegions.length > 0 && (
            <div className="flex flex-col gap-1.5 pt-0.5">
              <div className="text-[11px] text-[#64748B]">所跨自然地理区块</div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {coveredRegions.map(([rid, cnt]) => (
                  <button
                    key={rid}
                    type="button"
                    onClick={() => onSelect({ kind: 'geoRegion', id: rid })}
                    className="text-[#CBD5E1] hover:text-[#F5D38E] transition-colors cursor-pointer"
                  >
                    {GEO_REGIONS[rid].name}
                    <span className="text-[10px] text-[#64748B] font-mono tabular-nums ml-0.5">
                      ({cnt})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Controlled Settlements (Collapsible, default collapsed) */}
        <div className="border-t border-[#202B3A] pt-3.5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setFactionCitiesOpen((v) => !v)}
            className="w-full flex items-center justify-between py-0.5 text-xs font-medium text-[#94A3B8] hover:text-[#E6EDF3] transition-colors cursor-pointer"
          >
            <span>
              本时期所辖城池
              <span className="font-mono tabular-nums text-[11px] text-[#64748B] ml-1.5">
                ({memberSettlements.length})
              </span>
            </span>
            {factionCitiesOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#7D8FA6]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#7D8FA6]" />
            )}
          </button>
          {factionCitiesOpen &&
            (memberSettlements.length === 0 ? (
              <div className="text-[11px] text-[#64748B]">当前剧本切片中该势力无在图城池。</div>
            ) : (
              <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
                {memberSettlements.map((s) => {
                  const stStats = voronoi.statsById[s.id];
                  const rid = getSettlementGeoRegionId(s);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        onSelect({ kind: 'settlement', id: s.id });
                        onJumpCamera(s.lon, s.lat, getTierCameraFocusZoom(s.tier));
                      }}
                      className="py-2 px-1 flex items-center justify-between text-xs hover:bg-[#172130] transition-colors cursor-pointer text-left"
                    >
                      <div className="min-w-0">
                        <span className="text-[#E6EDF3] font-medium">
                          {getSettlementDisplayName(s, era)}
                        </span>
                        <span className="text-[10px] text-[#7D8FA6] ml-1.5">
                          {TIER_LABELS[s.tier]} · {GEO_REGIONS[rid].name}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                        {stStats ? `${stStats.areaKm2Approx.toLocaleString()} km²` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
        </div>

        {/* Controlled Chokepoints (Collapsible, default collapsed) */}
        <div className="border-t border-[#202B3A] pt-3.5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setFactionChokepointsOpen((v) => !v)}
            className="w-full flex items-center justify-between py-0.5 text-xs font-medium text-[#94A3B8] hover:text-[#E6EDF3] transition-colors cursor-pointer"
          >
            <span>
              本时期所辖关隘津渡
              <span className="font-mono tabular-nums text-[11px] text-[#64748B] ml-1.5">
                ({memberChokepoints.length})
              </span>
            </span>
            {factionChokepointsOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#7D8FA6]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#7D8FA6]" />
            )}
          </button>
          {factionChokepointsOpen &&
            (memberChokepoints.length === 0 ? (
              <div className="text-[11px] text-[#64748B]">当前剧本切片中该势力无所辖关津。</div>
            ) : (
              <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
                {memberChokepoints.map((cp) => (
                  <button
                    key={cp.id}
                    type="button"
                    onClick={() => {
                      onSelect({ kind: 'chokepoint', id: cp.id });
                      onJumpCamera(cp.lon, cp.lat, getChokepointCameraFocusZoom(cp.tier));
                    }}
                    className="py-2 px-1 flex items-center justify-between text-xs hover:bg-[#172130] transition-colors cursor-pointer text-left"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="inline-block w-2 h-2 rotate-45 shrink-0"
                        style={{
                          backgroundColor: cp.kind === 'river_ford' ? '#38BDF8' : '#E07A5F',
                        }}
                      />
                      <span className="text-[#E6EDF3] font-medium truncate">{cp.name}</span>
                    </div>
                    <span className="text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                      {CHOKEPOINT_TIER_LABELS[cp.tier ?? 'medium']}
                      {CHOKEPOINT_LABELS[cp.kind]}
                    </span>
                  </button>
                ))}
              </div>
            ))}
        </div>

        {/* Neighboring Factions (Collapsible, default collapsed) */}
        {sortedNeighbors.length > 0 && (
          <div className="border-t border-[#202B3A] pt-3.5 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setFactionNeighborsOpen((v) => !v)}
              className="w-full flex items-center justify-between py-0.5 text-xs font-medium text-[#94A3B8] hover:text-[#E6EDF3] transition-colors cursor-pointer"
            >
              <span>
                接壤邻国
                <span className="font-mono tabular-nums text-[11px] text-[#64748B] ml-1.5">
                  ({sortedNeighbors.length})
                </span>
              </span>
              {factionNeighborsOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-[#7D8FA6]" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[#7D8FA6]" />
              )}
            </button>
            {factionNeighborsOpen && (
              <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
                {sortedNeighbors.map(([nfid, info]) => {
                  const nf = FACTIONS[nfid];
                  return (
                    <button
                      key={nfid}
                      type="button"
                      onClick={() => onSelect({ kind: 'faction', id: nfid })}
                      className="py-2 px-1 flex items-center justify-between text-xs hover:bg-[#172130] transition-colors cursor-pointer text-left"
                    >
                      <span className="flex items-center gap-2 text-[#E6EDF3]">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: nf.strokeColor }}
                        />
                        <span>{nf.name}</span>
                      </span>
                      <span className="text-[11px] text-[#7D8FA6]">
                        {info.hasMountainBarrier
                          ? '山脉阻隔'
                          : info.hasRiverBarrier
                            ? '河泽分界'
                            : '平原接壤'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </aside>
    );
  }

  // Geographic Macro-Region Overview Inspector (点击自然地理区块)
  if (selected.kind === 'geoRegion') {
    const region = GEO_REGIONS[selected.id];
    const detail = GEO_REGION_DETAILS[selected.id];
    if (!region || !detail) return null;

    const regionSettlements = settlements.filter((s) => getSettlementGeoRegionId(s) === region.id);
    const totalMapArea = Object.values(voronoi.statsById).reduce(
      (sum, st) => sum + st.areaKm2Approx,
      0
    );
    let totalAreaKm2 = 0;
    let totalPixels = 0;
    let plainW = 0;
    let hillW = 0;
    let mountainW = 0;
    let riverW = 0;
    let farmW = 0;
    let cavW = 0;
    let defW = 0;
    let totalRiverKm = 0;
    let totalCoastKm = 0;
    let minElev = Infinity;
    let maxElev = -Infinity;

    const factionCounts = new Map<FactionId, number>();
    const neighborRegions = new Map<GeoRegionId, number>();

    for (const s of regionSettlements) {
      const fid = s.factionByEra[era];
      factionCounts.set(fid, (factionCounts.get(fid) || 0) + 1);

      const e = sampleElevationAt(dem, s.lon, s.lat);
      if (e < minElev) minElev = e;
      if (e > maxElev) maxElev = e;

      const st = voronoi.statsById[s.id];
      if (!st) continue;
      totalAreaKm2 += st.areaKm2Approx;
      totalPixels += st.pixelCount;
      plainW += st.terrainComposition.plain * st.pixelCount;
      hillW += st.terrainComposition.hill * st.pixelCount;
      mountainW += st.terrainComposition.mountain * st.pixelCount;
      riverW += st.terrainComposition.water * st.pixelCount;
      if (st.derivedMetrics) {
        farmW += st.derivedMetrics.farmingSuitability * st.pixelCount;
        cavW += st.derivedMetrics.cavalrySuitability * st.pixelCount;
        defW += st.derivedMetrics.defenseRuggedness * st.pixelCount;
        totalRiverKm += st.derivedMetrics.navigableRiverKm;
        totalCoastKm += st.derivedMetrics.coastlineKm;
      }

      for (const adj of st.adjacencies) {
        const nb = settlementsById[adj.neighborId];
        if (!nb) continue;
        const nbRid = getSettlementGeoRegionId(nb);
        if (nbRid === region.id) continue;
        neighborRegions.set(nbRid, (neighborRegions.get(nbRid) || 0) + adj.borderLengthPx);
      }
    }

    const areaSharePct = totalMapArea > 0 ? ((totalAreaKm2 / totalMapArea) * 100).toFixed(1) : '0.0';
    const terrainShare =
      totalPixels > 0
        ? {
            plain: Math.round((plainW / totalPixels) * 100),
            hill: Math.round((hillW / totalPixels) * 100),
            mountain: Math.round((mountainW / totalPixels) * 100),
            river: Math.round((riverW / totalPixels) * 100),
          }
        : { plain: 0, hill: 0, mountain: 0, river: 0 };
    const regionDerived = {
      farming: totalPixels > 0 ? Math.round(farmW / totalPixels) : 0,
      cavalry: totalPixels > 0 ? Math.round(cavW / totalPixels) : 0,
      defense: totalPixels > 0 ? Math.round(defW / totalPixels) : 0,
      riverKm: Math.round(totalRiverKm),
      coastKm: Math.round(totalCoastKm),
    };

    const sortedFactions = Array.from(factionCounts.entries()).sort((a, b) => b[1] - a[1]);
    const sortedNeighborRegions = Array.from(neighborRegions.entries()).sort((a, b) => b[1] - a[1]);

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className="w-1 self-stretch rounded-full shrink-0 mt-0.5"
              style={{ backgroundColor: region.strokeColor }}
            />
            <div className="min-w-0">
              <div className="text-[11px] text-[#8B9BB0]">自然地理大区 · 山川恒定分区</div>
              <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{region.name}</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelect(null)}
            title="返回总览"
            className="p-1.5 text-[#7D8FA6] hover:text-[#E6EDF3] hover:bg-[#1B2635] rounded transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <p className="text-xs text-[#CBD5E1] leading-relaxed">{region.summary}</p>

        <button
          type="button"
          onClick={() => onExportGeoRegionGeoJSON(region.id)}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-[#D99B26] hover:bg-[#E5A93B] text-[#0B1117] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>导出该区域 GeoJson</span>
        </button>

        {/* Physical Geography Profile */}
        <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-2.5 text-xs">
          <div className="text-xs font-medium text-[#94A3B8]">山川形胜与地理格局</div>
          <div className="flex flex-col gap-2 bg-[#0C131B] border border-[#1E293B] rounded p-2.5">
            <div>
              <div className="text-[11px] text-[#64748B]">自然疆界</div>
              <div className="text-[#CBD5E1] mt-0.5 leading-relaxed">{detail.boundaries}</div>
            </div>
            <div className="border-t border-[#172130] pt-1.5">
              <div className="text-[11px] text-[#64748B]">主干水系</div>
              <div className="text-[#CBD5E1] mt-0.5 leading-relaxed">{detail.watershed}</div>
            </div>
            <div className="border-t border-[#172130] pt-1.5">
              <div className="text-[11px] text-[#64748B]">锁钥关津</div>
              <div className="text-[#E5A93B] mt-0.5">{detail.keyPasses.join(' · ')}</div>
            </div>
          </div>
          <p className="text-[#94A3B8] leading-relaxed">{detail.strategicRole}</p>
        </div>

        {/* Quantitative Geography Summary */}
        <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-3">
          <div className="text-xs font-medium text-[#94A3B8]">本区实时统计</div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="text-[#64748B]">区内城池</div>
              <div className="text-sm font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {regionSettlements.length} 座
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">区域面积</div>
              <div className="text-sm font-mono font-semibold text-[#E6EDF3] tabular-nums mt-0.5">
                {totalAreaKm2.toLocaleString()} km²
                <span className="text-[10px] text-[#7D8FA6] font-normal ml-1">
                  ({areaSharePct}%)
                </span>
              </div>
            </div>
            {regionSettlements.length > 0 && (
              <div className="col-span-2">
                <div className="text-[#64748B]">城池海拔区间</div>
                <div className="text-xs font-mono text-[#CBD5E1] tabular-nums mt-0.5">
                  {minElev === maxElev ? `${minElev}m` : `${minElev}m – ${maxElev}m`}
                </div>
              </div>
            )}
          </div>

          {totalPixels > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between text-[11px] text-[#8B9BB0]">
                <span>地形占比</span>
                <span className="font-mono tabular-nums text-[#CBD5E1]">
                  平原 {terrainShare.plain}% · 山地 {terrainShare.mountain}%
                </span>
              </div>
              <div className="h-2 w-full rounded-sm overflow-hidden flex bg-[#0B1117]">
                <div style={{ width: `${terrainShare.plain}%` }} className="bg-[#5A7B56]" />
                <div style={{ width: `${terrainShare.hill}%` }} className="bg-[#A3854F]" />
                <div style={{ width: `${terrainShare.mountain}%` }} className="bg-[#8A5A44]" />
                <div style={{ width: `${terrainShare.river}%` }} className="bg-[#3B82A6]" />
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-[10px] font-sans text-[#64748B]">农耕适宜</div>
                  <div className="text-[#CBD5E1] mt-0.5">{regionDerived.farming}</div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-[#64748B]">骑兵适宜</div>
                  <div className="text-[#CBD5E1] mt-0.5">{regionDerived.cavalry}</div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-[#64748B]">防御崎岖</div>
                  <div className="text-[#CBD5E1] mt-0.5">{regionDerived.defense}</div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono tabular-nums text-[#8B9BB0]">
                <span>境内水系 {regionDerived.riverKm.toLocaleString()} km</span>
                <span>
                  海岸线 {regionDerived.coastKm > 0 ? `${regionDerived.coastKm.toLocaleString()} km` : '内陆'}
                </span>
              </div>
            </div>
          )}

          {sortedFactions.length > 0 && (
            <div className="flex flex-col gap-1.5 pt-0.5">
              <div className="text-[11px] text-[#64748B]">
                {ERA_METADATA[era].label}（{ERA_METADATA[era].year}）割据势力
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {sortedFactions.map(([fid, cnt]) => (
                  <button
                    key={fid}
                    type="button"
                    onClick={() => onSelect({ kind: 'faction', id: fid })}
                    className="flex items-center gap-1.5 text-[#E6EDF3] hover:text-[#F5D38E] transition-colors cursor-pointer"
                  >
                    <span
                      className="w-2 h-2 rounded-xs shrink-0"
                      style={{ backgroundColor: FACTIONS[fid].strokeColor }}
                    />
                    <span>{FACTIONS[fid].name}</span>
                    <span className="text-[10px] text-[#64748B] font-mono tabular-nums">
                      ({cnt})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Settlements in this Region */}
        <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-2">
          <div className="text-xs font-medium text-[#94A3B8]">
            区内城池 ({regionSettlements.length})
          </div>
          <div className="flex flex-col divide-y divide-[#1D2736] border-y border-[#1D2736]">
            {regionSettlements.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  onSelect({ kind: 'settlement', id: s.id });
                  onJumpCamera(s.lon, s.lat, getTierCameraFocusZoom(s.tier));
                }}
                className="py-2 px-1 flex items-center justify-between text-xs hover:bg-[#172130] transition-colors cursor-pointer text-left"
              >
                <div className="min-w-0">
                  <span className="text-[#E6EDF3] font-medium">
                    {getSettlementDisplayName(s, era)}
                  </span>
                  <span className="text-[10px] text-[#7D8FA6] ml-1.5">{TIER_LABELS[s.tier]}</span>
                </div>
                <span className="text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                  {FACTIONS[s.factionByEra[era]].name} · {sampleElevationAt(dem, s.lon, s.lat)}m
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Neighboring GeoRegions */}
        {sortedNeighborRegions.length > 0 && (
          <div className="border-t border-[#202B3A] pt-4 flex flex-col gap-2">
            <div className="text-xs font-medium text-[#94A3B8]">毗邻地理区块</div>
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs">
              {sortedNeighborRegions.map(([nrid]) => (
                <button
                  key={nrid}
                  type="button"
                  onClick={() => onSelect({ kind: 'geoRegion', id: nrid })}
                  className="text-[#CBD5E1] hover:text-[#F5D38E] transition-colors cursor-pointer"
                >
                  {GEO_REGIONS[nrid].name}
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>
    );
  }

  // Settlement Inspector
  if (selected.kind === 'settlement') {
    const st = settlementsById[selected.id];
    if (!st) return null;
    const stats = voronoi.statsById[st.id];
    const elev = sampleElevationAt(dem, st.lon, st.lat);
    const activeFaction = st.factionByEra[era];
    const displayName = getSettlementDisplayName(st, era);

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] text-[#8B9BB0]">
              {TIER_LABELS[st.tier]} · <span className="font-mono">{st.id}</span>
            </div>
            <div className="flex items-baseline gap-2 mt-0.5">
              <h2 className="text-base font-semibold text-[#E6EDF3]">{displayName}</h2>
              {displayName !== st.name && (
                <span className="text-[11px] text-[#7D8FA6]">战国通名：{st.name}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteSettlement(st.id)}
            title="删除城池"
            className="p-1.5 text-[#7D8FA6] hover:text-[#F87171] hover:bg-[#1E293B] rounded transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        {/* Editable Basic Fields */}
        <div className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">当期古地名</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => {
                  const val = e.target.value;
                  if (st.nameByEra) {
                    onUpdateSettlement(st.id, {
                      nameByEra: { ...st.nameByEra, [era]: val },
                    });
                  } else {
                    onUpdateSettlement(st.id, { name: val });
                  }
                }}
                className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">城池规模</span>
              <select
                value={st.tier}
                onChange={(e) =>
                  onUpdateSettlement(st.id, { tier: e.target.value as SettlementTier })
                }
                className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              >
                {Object.entries(TIER_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="text-[11px] text-[#7D8FA6] -mt-1">
            LOD 显示策略：{TIER_LOD_HINTS[st.tier]}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">今地考据参考</span>
            <input
              type="text"
              value={st.modernRef}
              onChange={(e) => onUpdateSettlement(st.id, { modernRef: e.target.value })}
              className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-[#8B9BB0]">当前时期势力</span>
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'faction', id: activeFaction })}
                  className="text-[10px] text-[#D99B26] hover:text-[#F5D38E] cursor-pointer"
                >
                  势力概况
                </button>
              </div>
              <select
                value={activeFaction}
                title={`按「${ERA_METADATA[era].label} (${ERA_METADATA[era].year})」史实存续势力过滤`}
                onChange={(e) =>
                  onUpdateSettlement(st.id, {
                    factionByEra: {
                      ...st.factionByEra,
                      [era]: e.target.value as FactionId,
                    },
                  })
                }
                className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              >
                {(ERA_ACTIVE_FACTIONS[era].includes(activeFaction)
                  ? ERA_ACTIVE_FACTIONS[era]
                  : [...ERA_ACTIVE_FACTIONS[era], activeFaction]
                ).map((fid) => {
                  const f = FACTIONS[fid];
                  return (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  );
                })}
              </select>
            </label>

            <div
              className="flex flex-col gap-1"
              title="按当前经纬度与自然山川分界自动判定，拖动或修改坐标后实时更新"
            >
              <div className="flex items-center justify-between">
                <span className="text-[#8B9BB0]">所属地理区块</span>
                <button
                  type="button"
                  onClick={() =>
                    onSelect({ kind: 'geoRegion', id: getSettlementGeoRegionId(st) })
                  }
                  className="text-[10px] text-[#D99B26] hover:text-[#F5D38E] cursor-pointer"
                >
                  大区概况
                </button>
              </div>
              <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
                {GEO_REGIONS[getSettlementGeoRegionId(st)].name}
              </div>
            </div>
          </div>

          {(() => {
            const isHistoricalLocked = isPresetHistoricalSettlement(st.id);
            return (
              <div className="flex flex-col gap-1.5">
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  {isHistoricalLocked ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <span className="text-[#8B9BB0] font-sans flex items-center gap-1">
                          经度 °E
                          <Lock className="w-2.5 h-2.5 text-[#64748B]" />
                        </span>
                        <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#94A3B8] select-all">
                          {st.lon.toFixed(2)}
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[#8B9BB0] font-sans flex items-center gap-1">
                          纬度 °N
                          <Lock className="w-2.5 h-2.5 text-[#64748B]" />
                        </span>
                        <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#94A3B8] select-all">
                          {st.lat.toFixed(2)}
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <label className="flex flex-col gap-1">
                        <span className="text-[#8B9BB0] font-sans">经度 °E</span>
                        <input
                          type="number"
                          step="0.05"
                          value={st.lon}
                          onChange={(e) =>
                            onUpdateSettlement(st.id, { lon: Number(e.target.value) || st.lon })
                          }
                          className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[#8B9BB0] font-sans">纬度 °N</span>
                        <input
                          type="number"
                          step="0.05"
                          value={st.lat}
                          onChange={(e) =>
                            onUpdateSettlement(st.id, { lat: Number(e.target.value) || st.lat })
                          }
                          className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
                        />
                      </label>
                    </>
                  )}
                  <div className="flex flex-col gap-1">
                    <span className="text-[#8B9BB0] font-sans">DEM 海拔</span>
                    <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
                      {elev}m
                    </div>
                  </div>
                </div>
                <div className="text-[11px] text-[#64748B] flex items-center gap-1">
                  {isHistoricalLocked ? (
                    <>
                      <Lock className="w-3 h-3 shrink-0 text-[#64748B]" />
                      <span>史实坐标已锁定（源于历史考据，不可拖拽或修改；仅新增自定义城池可调位）</span>
                    </>
                  ) : (
                    <span>自定义城池：支持画布直接拖拽或手动调整经纬度</span>
                  )}
                </div>
              </div>
            );
          })()}

          <label className="flex flex-col gap-1.5 pt-1">
            <div className="flex justify-between">
              <span className="text-[#8B9BB0]">Voronoi 疆域辐射权重</span>
              <span className="font-mono text-[#E5A93B] tabular-nums">
                {st.voronoiWeight.toFixed(2)}×
              </span>
            </div>
            <input
              type="range"
              min={0.55}
              max={1.85}
              step={0.05}
              value={st.voronoiWeight}
              onChange={(e) =>
                onUpdateSettlement(st.id, { voronoiWeight: Number(e.target.value) })
              }
              className="w-full"
            />
          </label>
        </div>

        {/* DEM Derived Territory Composition */}
        {stats && (
          <div className="border-t border-[#202B3A] pt-4 text-xs">
            <div className="flex items-center justify-between mb-1">
              <span className="font-medium text-[#94A3B8]">DEM 辖区地貌统计</span>
              <span className="font-mono text-[#CBD5E1] tabular-nums">
                约 {stats.areaKm2Approx.toLocaleString()} km²
              </span>
            </div>
            <div className="text-[10px] text-[#64748B] mb-2">
              9km 局部起伏度口径（平原 &lt;85m · 丘陵 85–300m · 山地 &gt;300m）
            </div>
            <div className="w-full h-2 rounded overflow-hidden flex bg-[#0B1117]">
              <div
                style={{ width: `${stats.terrainComposition.plain * 100}%` }}
                className="bg-[#4D8B68]"
                title="平原"
              />
              <div
                style={{ width: `${stats.terrainComposition.hill * 100}%` }}
                className="bg-[#B39356]"
                title="丘陵"
              />
              <div
                style={{ width: `${stats.terrainComposition.mountain * 100}%` }}
                className="bg-[#8C6D53]"
                title="山地"
              />
              <div
                style={{ width: `${stats.terrainComposition.water * 100}%` }}
                className="bg-[#3B82A8]"
                title="水泽"
              />
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-[11px] font-mono tabular-nums text-[#8B9BB0]">
              <span>平原 {Math.round(stats.terrainComposition.plain * 100)}%</span>
              <span>丘陵 {Math.round(stats.terrainComposition.hill * 100)}%</span>
              <span>山地 {Math.round(stats.terrainComposition.mountain * 100)}%</span>
              <span>水泽 {Math.round(stats.terrainComposition.water * 100)}%</span>
            </div>
            <div className="mt-2 text-[11px] text-[#64748B] font-mono tabular-nums">
              均海拔 {stats.avgElevationM}m · 最高海拔 {stats.maxElevationM}m · 顶点{' '}
              {stats.polygonCoords.length}
            </div>

            {stats.derivedMetrics && (
              <div className="mt-3.5 pt-3 border-t border-[#1B2432] flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#94A3B8]">战略地形派生指标</span>
                  <span className="text-[10px] font-mono text-[#64748B] tabular-nums">
                    TRI {stats.derivedMetrics.avgTriM}m
                  </span>
                </div>

                {[
                  {
                    label: '农耕适宜度',
                    val: stats.derivedMetrics.farmingSuitability,
                    color: '#4D8B68',
                  },
                  {
                    label: '骑兵适宜度',
                    val: stats.derivedMetrics.cavalrySuitability,
                    color: '#D99B26',
                  },
                  {
                    label: '防御崎岖度',
                    val: stats.derivedMetrics.defenseRuggedness,
                    color: '#B87352',
                  },
                ].map((row) => (
                  <div key={row.label} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#8B9BB0]">{row.label}</span>
                      <span className="font-mono tabular-nums text-[#CBD5E1]">{row.val} / 100</span>
                    </div>
                    <div className="w-full h-1.5 rounded-sm bg-[#0B1117] overflow-hidden">
                      <div
                        className="h-full rounded-sm"
                        style={{ width: `${row.val}%`, backgroundColor: row.color }}
                      />
                    </div>
                  </div>
                ))}

                <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#16202D]">
                  <div>
                    <div className="text-[10px] text-[#64748B]">境内水系里程</div>
                    <div className="text-xs font-mono tabular-nums text-[#CBD5E1] mt-0.5">
                      {stats.derivedMetrics.navigableRiverKm.toLocaleString()} km
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#64748B]">
                      密度 {stats.derivedMetrics.riverDensityPer1000Km2} km/千km²
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#64748B]">有效海岸线</div>
                    <div className="text-xs font-mono tabular-nums text-[#CBD5E1] mt-0.5">
                      {stats.derivedMetrics.isCoastal
                        ? `${stats.derivedMetrics.coastlineKm.toLocaleString()} km`
                        : '内陆无海岸'}
                    </div>
                    <div className="text-[10px] text-[#64748B]">
                      {stats.derivedMetrics.isCoastal ? '临海港域' : '内陆腹地'}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Direct Incident Strategic Routes (Unified Settlement / Pass / Ford Graph) */}
        {(() => {
          const incidentRoutes = routes.filter((r) => r.from === st.id || r.to === st.id);
          if (incidentRoutes.length === 0) return null;
          return (
            <div className="border-t border-[#202B3A] pt-4 text-xs">
              <div className="font-medium text-[#94A3B8] mb-2">
                直连战略通道 ({incidentRoutes.length})
              </div>
              <div className="flex flex-col gap-1">
                {incidentRoutes.map((r) => {
                  const otherId = r.from === st.id ? r.to : r.from;
                  const otherCp = chokepointsById[otherId];
                  const otherName = getGraphNodeDisplayName(otherId, settlementsById, chokepointsById, era);
                  const isWater = r.routeType === 'river_way';
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => onSelect({ kind: 'route', id: r.id })}
                      className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                    >
                      <span
                        className={`font-medium truncate ${
                          isWater ? 'text-[#7DD3FC]' : 'text-[#E6EDF3]'
                        }`}
                      >
                        {getRouteDisplayName(r, settlementsById, era, chokepointsById)}
                      </span>
                      <span className="text-[11px] shrink-0 ml-2 flex items-center gap-1">
                        <span className="text-[#64748B]">→</span>
                        <span
                          className={
                            otherCp
                              ? otherCp.kind === 'river_ford'
                                ? 'text-[#38BDF8]'
                                : 'text-[#E07A5F]'
                              : 'text-[#CBD5E1]'
                          }
                        >
                          {otherName}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* Auto-detected Voronoi Adjacencies */}
        {stats && (
          <div className="border-t border-[#202B3A] pt-4 text-xs">
            <div className="font-medium text-[#94A3B8] mb-2">
              自动识别邻接疆域 ({stats.adjacencies.length})
            </div>
            <div className="flex flex-col divide-y divide-[#1B2432]">
              {stats.adjacencies.map((adj) => {
                const neighbor = settlementsById[adj.neighborId];
                if (!neighbor) return null;
                return (
                  <button
                    key={adj.neighborId}
                    type="button"
                    onClick={() => onSelect({ kind: 'settlement', id: neighbor.id })}
                    className="py-2 flex items-center justify-between text-left hover:bg-[#172130] px-1 transition-colors cursor-pointer"
                  >
                    <div>
                      <span className="text-[#E6EDF3] font-medium">
                        {getSettlementDisplayName(neighbor, era)}
                      </span>
                      <span className="text-[#64748B] mx-1.5">·</span>
                      <span
                        className={
                          adj.borderType === 'mountain_ridge'
                            ? 'text-[#D99B26]'
                            : adj.borderType === 'river'
                              ? 'text-[#60A5FA]'
                              : 'text-[#8B9BB0]'
                        }
                      >
                        {BORDER_LABELS[adj.borderType]}
                      </span>
                    </div>
                    <span
                      className={`text-[11px] font-medium ${
                        adj.linkedRouteId && adj.linkedWaterRouteId
                          ? 'text-[#7DD3FC]'
                          : adj.linkedWaterRouteId
                            ? 'text-[#38BDF8]'
                            : adj.linkedRouteId
                              ? 'text-[#86EFAC]'
                              : 'text-[#64748B]'
                      }`}
                    >
                      {adj.linkedRouteId && adj.linkedWaterRouteId
                        ? '陆+水'
                        : adj.linkedWaterRouteId
                          ? '水路'
                          : adj.linkedRouteId
                            ? '陆路'
                            : '仅接壤'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {st.note && (
          <div className="border-t border-[#202B3A] pt-3 text-[11px] text-[#7D8FA6] leading-relaxed">
            {st.note}
          </div>
        )}
      </aside>
    );
  }

  // Chokepoint Inspector
  if (selected.kind === 'chokepoint') {
    const cp = chokepoints.find((c) => c.id === selected.id);
    if (!cp) return null;
    const elev = sampleElevationAt(dem, cp.lon, cp.lat);
    const cpTier: ChokepointTier = cp.tier ?? 'medium';
    const isFord = cp.kind === 'river_ford';
    const lockedWaterways = isFord ? getLockedWaterwaysForFord(cp, routes, routePaths) : [];
    const landRoutes = routes.filter((r) => r.routeType !== 'river_way');

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] text-[#8B9BB0]">
              {CHOKEPOINT_TIER_LABELS[cpTier]}
              {isFord ? '津渡' : '关隘'} · <span className="font-mono">{cp.id}</span>
            </div>
            <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{cp.name}</h2>
          </div>
          <button
            type="button"
            onClick={() => onDeleteChokepoint(cp.id)}
            title={isFord ? '删除津渡' : '删除关隘'}
            className="p-1.5 text-[#7D8FA6] hover:text-[#F87171] hover:bg-[#1E293B] rounded transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">{isFord ? '津渡名称' : '关隘名称'}</span>
            <input
              type="text"
              value={cp.name}
              onChange={(e) => onUpdateChokepoint(cp.id, { name: e.target.value })}
              className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">节点性质</span>
              <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1] flex items-center gap-1.5">
                <span
                  className="inline-block w-2 h-2 rotate-45 shrink-0"
                  style={{ backgroundColor: isFord ? '#38BDF8' : '#E07A5F' }}
                />
                <span>{isFord ? '津渡（附着水道）' : '关隘（陆路卡口）'}</span>
              </div>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">规模等级</span>
              <select
                value={cpTier}
                onChange={(e) =>
                  onUpdateChokepoint(cp.id, { tier: e.target.value as ChokepointTier })
                }
                className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              >
                {Object.entries(CHOKEPOINT_TIER_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="text-[11px] text-[#7D8FA6] -mt-1">
            LOD 显示策略：{CHOKEPOINT_TIER_LOD_HINTS[cpTier]}
          </div>

          {(() => {
            const cpFaction = getChokepointFaction(cp, era);
            const activeIds = ERA_ACTIVE_FACTIONS[era];
            const factionOptions: FactionId[] =
              cpFaction !== 'neutral' && !activeIds.includes(cpFaction)
                ? [...activeIds, cpFaction]
                : activeIds;
            const currentByEra: Record<EraId, ChokepointFactionId> = cp.factionByEra ?? {
              pingwang_dongqian: 'neutral',
              sanjia_fenjin: 'neutral',
              zhanguo_qixiong: 'neutral',
            };
            return (
              <label className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[#8B9BB0]">当前时期势力归属</span>
                  {cpFaction !== 'neutral' && (
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'faction', id: cpFaction })}
                      className="text-[10px] text-[#D99B26] hover:text-[#F5D38E] cursor-pointer"
                    >
                      势力概况
                    </button>
                  )}
                </div>
                <select
                  value={cpFaction}
                  title={`按「${ERA_METADATA[era].label} (${ERA_METADATA[era].year})」史实存续势力过滤`}
                  onChange={(e) =>
                    onUpdateChokepoint(cp.id, {
                      factionByEra: {
                        ...currentByEra,
                        [era]: e.target.value as ChokepointFactionId,
                      },
                    })
                  }
                  className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
                >
                  <option value="neutral">中立 / 无主</option>
                  {factionOptions.map((fid) => {
                    const f = FACTIONS[fid];
                    return (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    );
                  })}
                </select>
              </label>
            );
          })()}

          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">今地考据</span>
            <input
              type="text"
              value={cp.modernRef}
              onChange={(e) => onUpdateChokepoint(cp.id, { modernRef: e.target.value })}
              className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            />
          </label>

          {(() => {
            const isHistoricalLocked = isPresetHistoricalChokepoint(cp.id);
            const coordsReadOnly = isFord || isHistoricalLocked;
            return (
              <div className="flex flex-col gap-1.5">
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="flex flex-col gap-1">
                    <span className="text-[#8B9BB0] font-sans flex items-center gap-1">
                      经度 °E
                      {isHistoricalLocked && <Lock className="w-2.5 h-2.5 text-[#64748B]" />}
                    </span>
                    {coordsReadOnly ? (
                      <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#94A3B8] select-all">
                        {cp.lon.toFixed(3)}
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.05"
                        value={cp.lon}
                        onChange={(e) => onUpdateChokepoint(cp.id, { lon: Number(e.target.value) || cp.lon })}
                        className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
                      />
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-[#8B9BB0] font-sans flex items-center gap-1">
                      纬度 °N
                      {isHistoricalLocked && <Lock className="w-2.5 h-2.5 text-[#64748B]" />}
                    </span>
                    {coordsReadOnly ? (
                      <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#94A3B8] select-all">
                        {cp.lat.toFixed(3)}
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.05"
                        value={cp.lat}
                        onChange={(e) => onUpdateChokepoint(cp.id, { lat: Number(e.target.value) || cp.lat })}
                        className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
                      />
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-[#8B9BB0] font-sans">DEM 海拔</span>
                    <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
                      {elev}m
                    </div>
                  </div>
                </div>
                {isHistoricalLocked ? (
                  <div className="text-[11px] text-[#64748B] flex items-center gap-1">
                    <Lock className="w-3 h-3 shrink-0 text-[#64748B]" />
                    <span>
                      {isFord
                        ? '史实津渡坐标已锁定（源于历史考据，不可拖拽或修改；仅新增自定义津渡可沿水道微调）'
                        : '史实关隘坐标已锁定（源于历史考据，不可拖拽或修改；仅新增自定义关隘可调位）'}
                    </span>
                  </div>
                ) : !isFord ? (
                  <div className="text-[11px] text-[#64748B]">
                    自定义关隘：支持画布直接拖拽或手动调整经纬度
                  </div>
                ) : null}
              </div>
            );
          })()}

          {(() => {
            const connectedRoutes = routes.filter((r) => r.from === cp.id || r.to === cp.id);
            const splittableRoutes = onSplitRouteAtChokepoint
              ? routes.filter((r) => {
                  if (r.routeType === 'river_way') return false;
                  if (r.from === cp.id || r.to === cp.id) return false;
                  const pts = routePaths?.[r.id];
                  if (!pts || pts.length < 2) return false;
                  return closestPointOnLonLatPolyline(cp.lon, cp.lat, pts).distKm <= 35;
                })
              : [];

            return (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[#8B9BB0]">
                    直连路段（{connectedRoutes.length}）
                  </span>
                  {connectedRoutes.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      {connectedRoutes.map((r) => {
                        const otherId = r.from === cp.id ? r.to : r.from;
                        const otherName = getGraphNodeDisplayName(
                          otherId,
                          settlementsById,
                          chokepointsById,
                          era
                        );
                        const isWater = r.routeType === 'river_way';
                        return (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => onSelect({ kind: 'route', id: r.id })}
                            className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                          >
                            <span
                              className={`font-medium truncate ${
                                isWater ? 'text-[#38BDF8]' : 'text-[#E6EDF3]'
                              }`}
                            >
                              {getRouteDisplayName(r, settlementsById, era, chokepointsById)}
                            </span>
                            <span className="text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                              通 {otherName}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-2.5 py-2 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                      暂未直连路段：可切换顶部「连线建道」工具直接从此节点连向周边城池、关隘或津渡。
                    </div>
                  )}
                </div>

                {splittableRoutes.length > 0 && onSplitRouteAtChokepoint && (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[#8B9BB0]">途经附近的未拆分陆路</span>
                    <div className="flex flex-col gap-1">
                      {splittableRoutes.map((r) => (
                        <div
                          key={r.id}
                          className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] border border-[#243040] rounded gap-2"
                        >
                          <span className="text-[#CBD5E1] truncate">
                            {getRouteDisplayName(r, settlementsById, era, chokepointsById)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onSplitRouteAtChokepoint(r.id, cp.id)}
                            className="px-2 py-0.5 text-[11px] bg-[#1E293B] hover:bg-[#D99B26]/20 text-[#F5D38E] border border-[#D99B26]/40 rounded shrink-0 cursor-pointer transition-colors"
                          >
                            按此点拆分
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {isFord && (
                  <div className="flex flex-col gap-1.5">
                    {!isPresetHistoricalChokepoint(cp.id) && (
                      <div className="text-[11px] text-[#7D8FA6]">
                        自定义津渡由水系决定，不可拖离水道，可在地图上沿水路航道滑动微调。
                      </div>
                    )}
                    <span className="text-[#8B9BB0]">
                      沿水路锁控的航道（{lockedWaterways.length}）
                    </span>
                    {lockedWaterways.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        {lockedWaterways.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => onSelect({ kind: 'route', id: r.id })}
                            className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                          >
                            <span className="text-[#38BDF8] font-medium truncate">
                              {getRouteDisplayName(r, settlementsById, era, chokepointsById)}
                            </span>
                            <span className="text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                              {getGraphNodeDisplayName(r.from, settlementsById, chokepointsById, era)} ⇄{' '}
                              {getGraphNodeDisplayName(r.to, settlementsById, chokepointsById, era)}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="px-2.5 py-2 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                        当前河段暂无叠加水路航道，仍可作为陆路过河津渡使用。
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {cp.note && (
          <div className="border-t border-[#202B3A] pt-3 text-[11px] text-[#7D8FA6] leading-relaxed">
            {cp.note}
          </div>
        )}
      </aside>
    );
  }

  // Natural River Hydrology Inspector (Pure objective geographic primitives)
  if (selected.kind === 'river' && selectedRiver && selectedRiverMetrics) {
    const river = selectedRiver;
    const rm = selectedRiverMetrics;
    const hydro = getRiverHydrology(river);
    const midPt = river.points[Math.floor(river.points.length / 2)] ?? river.points[0];
    const tierAccent =
      hydro.riverTier === 'major_barrier'
        ? '#38BDF8'
        : hydro.riverTier === 'canal'
          ? '#2DD4BF'
          : hydro.riverTier === 'regional_trunk'
            ? '#60A5FA'
            : '#94A3B8';

    const isCanal = hydro.riverTier === 'canal';
    const slopeToProbeLevel = (b: RiverSlopeBand): RouteProfileProbe['level'] =>
      b === 'low' ? 'water_smooth' : b === 'medium' ? 'water_moderate' : 'water_hard';

    const fullRiverCoords: [number, number][] = rm.samples.map((s) => [s.lon, s.lat]);
    const fullRiverSegColors: string[] = rm.samples.slice(0, -1).map((s, idx) => {
      const next = rm.samples[idx + 1];
      return gradientToSlopeHex(isCanal ? 0 : (s.gradientMPerKm + next.gradientMPerKm) * 0.5);
    });

    const svgW = 268;
    const svgH = 82;
    const padL = 4;
    const padR = 4;
    const padT = 12;
    const padB = 12;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const maxScaleElev = Math.max(160, rm.highElevM * 1.15);
    const totalKm = Math.max(1, rm.lengthKm);
    const xOf = (km: number) => padL + (km / totalKm) * plotW;
    const yOf = (elev: number) => padT + plotH - (Math.max(0, elev) / maxScaleElev) * plotH;

    const areaPath =
      rm.samples.length >= 2
        ? [
            `M ${xOf(rm.samples[0].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
            ...rm.samples.map((s) => `L ${xOf(s.distKm).toFixed(1)} ${yOf(s.elevM).toFixed(1)}`),
            `L ${xOf(rm.samples[rm.samples.length - 1].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
            'Z',
          ].join(' ')
        : '';

    const activeSample =
      hoveredSampleIdx !== null && rm.samples[hoveredSampleIdx]
        ? rm.samples[hoveredSampleIdx]
        : null;
    const activeReach =
      hoveredSpanIdx !== null && rm.reaches[hoveredSpanIdx] ? rm.reaches[hoveredSpanIdx] : null;

    const handleRiverSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
      if (rm.samples.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const idx = Math.round(relX * (rm.samples.length - 1));
      if (idx === hoveredSampleIdx && hoveredSpanIdx === null) return;
      const s = rm.samples[idx];
      setHoveredSampleIdx(idx);
      setHoveredSpanIdx(null);
      if (s && onHoverRouteProbe) {
        onHoverRouteProbe({
          targetKind: 'river',
          routeId: river.id,
          lon: s.lon,
          lat: s.lat,
          distKm: s.distKm,
          elevM: s.elevM,
          cost: 0,
          level: slopeToProbeLevel(s.slopeBand),
          label: `坡降 ${s.gradientMPerKm}m/km`,
          colorHex: gradientToSlopeHex(isCanal ? 0 : s.gradientMPerKm),
          spanCoords: fullRiverCoords,
          spanColors: fullRiverSegColors,
        });
      }
    };

    const handleClearRiverProbe = () => {
      setHoveredSampleIdx(null);
      setHoveredSpanIdx(null);
      onHoverRouteProbe?.(null);
    };

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] flex items-center gap-1.5" style={{ color: tierAccent }}>
              <span>{RIVER_TIER_LABELS[hydro.riverTier]}</span>
              <span className="text-[#475569]">·</span>
              <span className="text-[#8B9BB0]">{RIVER_BASIN_LABELS[hydro.basin]}</span>
            </div>
            <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{river.name}</h2>
            <div className="text-[11px] text-[#7D8FA6] mt-0.5">
              {river.paleoOnly
                ? '先秦古河道（古地理模式）'
                : river.modernOnly
                  ? '现代对照河道'
                  : '古今稳定水系'}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {midPt && (
              <button
                type="button"
                onClick={() => onJumpCamera(midPt[0], midPt[1], 2.15)}
                className="p-1.5 text-[#8B9BB0] hover:text-[#E5A93B] cursor-pointer"
                title="定位至此河段"
              >
                <Compass className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onSelect(null)}
              className="p-1.5 text-[#8B9BB0] hover:text-[#E6EDF3] cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Pure Objective Geographic KPIs */}
        <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#202B3A] py-3 font-mono tabular-nums">
          <div>
            <div className="text-[#64748B] font-sans">实测里程</div>
            <div className="text-sm text-[#E6EDF3] mt-0.5">{rm.lengthKm} km</div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">河道等级</div>
            <div className="text-[13px] text-[#7DD3FC] font-sans mt-0.5">
              {RIVER_TIER_LABELS[hydro.riverTier]}
            </div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">源尾海拔落差</div>
            <div className="text-sm text-[#CBD5E1] mt-0.5">
              {rm.highElevM}→{rm.lowElevM}m
            </div>
            <div className="text-[10px] text-[#64748B] mt-0.5">总降 {rm.elevationDropM}m</div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">沿程坡降</div>
            <div className="text-sm text-[#E5A93B] mt-0.5">{rm.avgGradientMPerKm} m/km</div>
            <div className="text-[10px] text-[#7D8FA6] mt-0.5">
              峰值 {rm.maxGradientMPerKm} m/km
            </div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">估算河宽范围</div>
            <div className="text-sm text-[#CBD5E1] mt-0.5">
              {rm.minWidthM}–{rm.maxWidthM}m
            </div>
            <div className="text-[10px] text-[#64748B] font-sans mt-0.5">
              {rm.wideKm > 0 ? `宽河段约 ${rm.wideKm} km` : '全线窄浅可直跨'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">宜建津渡里程</div>
            <div className="text-sm text-[#2DD4BF] mt-0.5">
              {rm.wideKm > 0 ? `${rm.suitableFordKm} km` : '无需津渡'}
            </div>
            <div className="text-[10px] text-[#64748B] font-sans mt-0.5">
              {rm.wideKm > 0
                ? `占宽河段 ${Math.round((rm.suitableFordKm / Math.max(1, rm.wideKm)) * 100)}%`
                : '陆路可徒涉或架桥'}
            </div>
          </div>
        </div>

        {/* Interactive Longitudinal Elevation & Slope Gradient Profile (Upstream -> Downstream) */}
        <div className="text-xs flex flex-col gap-2">
          <div className="flex items-center justify-between text-[#94A3B8] gap-1">
            <span className="font-medium shrink-0">沿程海拔与坡降剖面</span>
            <span className="font-mono text-[10px] tabular-nums text-[#7D8FA6] truncate">
              低{Math.round(rm.slopeBreakdown.low * 100)}% · 中
              {Math.round(rm.slopeBreakdown.medium * 100)}% · 陡
              {Math.round(rm.slopeBreakdown.steep * 100)}%
              {rm.slopeBreakdown.extreme > 0
                ? ` · 极${Math.round(rm.slopeBreakdown.extreme * 100)}%`
                : ''}
            </span>
          </div>

          <div className="bg-[#0B1117] border border-[#1E293B] rounded p-2 flex flex-col gap-1.5">
            {/* Live hover telemetry strip — fixed single-line height prevents layout-shift hover oscillation */}
            <div className="flex items-center justify-between text-[11px] h-[18px] leading-[18px] gap-2 overflow-hidden whitespace-nowrap">
              {activeSample ? (
                <>
                  <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                    {Math.round(activeSample.distKm)}km · 海拔{activeSample.elevM}m
                  </span>
                  <span
                    className="font-mono tabular-nums font-medium shrink-0"
                    style={{
                      color: gradientToSlopeHex(isCanal ? 0 : activeSample.gradientMPerKm),
                    }}
                  >
                    坡降 {activeSample.gradientMPerKm}m/km
                  </span>
                </>
              ) : activeReach ? (
                <>
                  <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                    {activeReach.startKm}–{activeReach.endKm}km
                  </span>
                  <span
                    className="font-mono tabular-nums font-medium shrink-0"
                    style={{
                      color: gradientToSlopeHex(isCanal ? 0 : activeReach.avgGradientMPerKm),
                    }}
                  >
                    降{activeReach.dropM}m · 坡{activeReach.avgGradientMPerKm}m/km
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[#7D8FA6] truncate min-w-0">
                    悬停剖面或河段可联动定位地图
                  </span>
                  <span className="font-mono tabular-nums text-[#64748B] shrink-0">
                    源 {rm.highElevM}m
                  </span>
                </>
              )}
            </div>

            {/* River Longitudinal Profile SVG */}
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full h-[82px] select-none cursor-crosshair overflow-visible"
              onMouseMove={handleRiverSvgMove}
              onMouseLeave={handleClearRiverProbe}
            >
              <defs>
                <linearGradient id="riverElevFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#0B1117" stopOpacity="0.04" />
                </linearGradient>
              </defs>

              <line
                x1={padL}
                y1={padT + plotH * 0.5}
                x2={svgW - padR}
                y2={padT + plotH * 0.5}
                stroke="#1E293B"
                strokeDasharray="2 3"
                strokeWidth="1"
              />

              {activeReach && (
                <rect
                  x={xOf(activeReach.startKm)}
                  y={padT}
                  width={Math.max(3, xOf(activeReach.endKm) - xOf(activeReach.startKm))}
                  height={plotH}
                  fill={gradientToSlopeHex(isCanal ? 0 : activeReach.avgGradientMPerKm)}
                  fillOpacity="0.16"
                />
              )}

              {areaPath && <path d={areaPath} fill="url(#riverElevFill)" />}

              {/* Continuous gradient elevation curve by objective local slope gradient */}
              {rm.samples.slice(0, -1).map((s, idx) => {
                const next = rm.samples[idx + 1];
                return (
                  <line
                    key={idx}
                    x1={xOf(s.distKm)}
                    y1={yOf(s.elevM)}
                    x2={xOf(next.distKm)}
                    y2={yOf(next.elevM)}
                    stroke={fullRiverSegColors[idx]}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                );
              })}

              {/* Bottom continuous sequential slope gradient ribbon */}
              {rm.samples.slice(0, -1).map((s, idx) => {
                const next = rm.samples[idx + 1];
                const midKm = (s.distKm + next.distKm) * 0.5;
                const inActive =
                  !activeReach || (midKm >= activeReach.startKm && midKm <= activeReach.endKm);
                const x1 = xOf(s.distKm);
                const x2 = xOf(next.distKm);
                return (
                  <rect
                    key={idx}
                    x={x1}
                    y={svgH - 7}
                    width={Math.max(1.5, x2 - x1 + 0.5)}
                    height="5"
                    fill={fullRiverSegColors[idx]}
                    fillOpacity={inActive ? 0.94 : 0.28}
                  />
                );
              })}

              {/* Projected river fords along the longitudinal profile */}
              {rm.fordPins.map((fp) => {
                const cx = xOf(fp.distKm);
                const cy = yOf(fp.elevM);
                return (
                  <g key={fp.id}>
                    <line
                      x1={cx}
                      y1={cy}
                      x2={cx}
                      y2={padT + plotH}
                      stroke="#38BDF8"
                      strokeOpacity="0.45"
                      strokeDasharray="2 2"
                      strokeWidth="1"
                    />
                    <polygon
                      points={`${cx},${cy - 3.5} ${cx + 3.5},${cy} ${cx},${cy + 3.5} ${cx - 3.5},${cy}`}
                      fill="#38BDF8"
                      stroke="#090F16"
                      strokeWidth="1"
                    />
                  </g>
                );
              })}

              {/* Active vertical crosshair probe */}
              {activeSample && (
                <g>
                  <line
                    x1={xOf(activeSample.distKm)}
                    y1={padT}
                    x2={xOf(activeSample.distKm)}
                    y2={padT + plotH}
                    stroke="#F8FAFC"
                    strokeOpacity="0.55"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                  <circle
                    cx={xOf(activeSample.distKm)}
                    cy={yOf(activeSample.elevM)}
                    r="3.5"
                    fill={gradientToSlopeHex(isCanal ? 0 : activeSample.gradientMPerKm)}
                    stroke="#F8FAFC"
                    strokeWidth="1.2"
                  />
                </g>
              )}
            </svg>

            <div className="flex items-center justify-between text-[10px] text-[#64748B]">
              <span>上游源头（0 km）</span>
              <span>下游汇口（{rm.lengthKm} km）</span>
            </div>
          </div>

          {/* Pure Objective Elevation & Gradient Reach List */}
          <div className="flex flex-col gap-1" onMouseLeave={handleClearRiverProbe}>
            {rm.reaches.map((rc) => {
              const isActive = hoveredSpanIdx === rc.index;
              const col = gradientToSlopeHex(isCanal ? 0 : rc.avgGradientMPerKm);
              return (
                <button
                  key={rc.index}
                  type="button"
                  onMouseEnter={() => {
                    setHoveredSampleIdx(null);
                    setHoveredSpanIdx(rc.index);
                    onHoverRouteProbe?.({
                      targetKind: 'river',
                      routeId: river.id,
                      lon: rc.midLon,
                      lat: rc.midLat,
                      distKm: Math.round((rc.startKm + rc.endKm) / 2),
                      elevM: rc.midElevM,
                      cost: 0,
                      level: slopeToProbeLevel(rc.slopeBand),
                      label: `坡降 ${rc.avgGradientMPerKm}m/km`,
                      colorHex: col,
                      spanCoords: rc.coords,
                      spanColors: rc.segmentColors,
                    });
                  }}
                  onClick={() => onJumpCamera(rc.midLon, rc.midLat, 2.5)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-left transition-colors cursor-pointer font-mono tabular-nums ${
                    isActive
                      ? 'bg-[#162231] border-[#38BDF8]/60'
                      : 'bg-[#0E151E] hover:bg-[#14202E] border-[#1E293B]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: col }}
                    />
                    <span className="text-[11px] text-[#E6EDF3] shrink-0">
                      {rc.startKm}–{rc.endKm} km
                    </span>
                    <span className="text-[10px] text-[#64748B] truncate">
                      {rc.startElevM}→{rc.endElevM}m
                    </span>
                  </div>
                  <span className="text-[11px] shrink-0 whitespace-nowrap" style={{ color: col }}>
                    {rc.avgGradientMPerKm} m/km
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* River Fords along this River */}
        <div className="flex flex-col gap-1.5 text-xs border-t border-[#202B3A] pt-3">
          <div className="flex items-center justify-between text-[#94A3B8]">
            <span>沿河已设津渡</span>
            <span className="font-mono text-[11px] text-[#64748B]">{rm.nearbyFords.length} 处</span>
          </div>
          {rm.nearbyFords.length > 0 ? (
            <div className="flex flex-col gap-1">
              {rm.nearbyFords.map((cp) => (
                <button
                  key={cp.id}
                  type="button"
                  onClick={() => {
                    onSelect({ kind: 'chokepoint', id: cp.id });
                    onJumpCamera(cp.lon, cp.lat, getChokepointCameraFocusZoom(cp.tier));
                  }}
                  className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                >
                  <span className="text-[#38BDF8] font-medium">{cp.name}</span>
                  <span className="text-[11px] text-[#8B9BB0]">
                    {CHOKEPOINT_TIER_LABELS[cp.tier]}津渡
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
              沿河暂无津渡节点
            </div>
          )}
        </div>

        {/* Overlapping Manual Waterway Routes */}
        {rm.overlappingWaterRoutes.length > 0 && (
          <div className="flex flex-col gap-1.5 text-xs border-t border-[#202B3A] pt-3">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>沿线关联水路航道</span>
              <span className="font-mono text-[11px] text-[#64748B]">
                {rm.overlappingWaterRoutes.length} 条
              </span>
            </div>
            <div className="flex flex-col gap-1">
              {rm.overlappingWaterRoutes.map((rt) => (
                <button
                  key={rt.id}
                  type="button"
                  onClick={() => onSelect({ kind: 'route', id: rt.id })}
                  className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                >
                  <span className="text-[#7DD3FC] truncate">
                    {getRouteDisplayName(rt, settlementsById, era, chokepointsById)}
                  </span>
                  <span className="text-[10px] text-[#64748B] shrink-0 ml-2">查看剖面</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Traversed Settlement Territories */}
        {rm.traversedSettlementIds.length > 0 && (
          <div className="flex flex-col gap-1.5 text-xs border-t border-[#202B3A] pt-3">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>流经城邑领地</span>
              <span className="font-mono text-[11px] text-[#64748B]">
                {rm.traversedSettlementIds.length} 城
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {rm.traversedSettlementIds.map((sid) => {
                const st = settlementsById[sid];
                if (!st) return null;
                return (
                  <button
                    key={sid}
                    type="button"
                    onClick={() => {
                      onSelect({ kind: 'settlement', id: sid });
                      onJumpCamera(st.lon, st.lat, getTierCameraFocusZoom(st.tier));
                    }}
                    className="px-2 py-1 bg-[#0E151E] hover:bg-[#182332] border border-[#1E293B] rounded text-[11px] text-[#CBD5E1] transition-colors cursor-pointer"
                  >
                    {getSettlementDisplayName(st, era)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {hydro.note && (
          <div className="border-t border-[#202B3A] pt-3 text-[11px] text-[#7D8FA6] leading-relaxed">
            {hydro.note}
          </div>
        )}
      </aside>
    );
  }

  // Natural Lake / Marsh Inspector
  if (selected.kind === 'marsh' && selectedMarsh && selectedMarshMetrics) {
    const marsh = selectedMarsh;
    const mm = selectedMarshMetrics;
    const hydro = getMarshHydrology(marsh);
    const isLake = marsh.kind === 'lake';

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] flex items-center gap-1.5 text-[#38BDF8]">
              <span>{isLake ? '湖泊' : '沼泽'}</span>
              <span className="text-[#475569]">·</span>
              <span className="text-[#8B9BB0]">{RIVER_BASIN_LABELS[hydro.basin]}</span>
            </div>
            <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{marsh.name}</h2>
            <div className="text-[11px] text-[#7D8FA6] mt-0.5">
              {marsh.paleoOnly ? '先秦古大泽（仅古地理模式显现）' : '古今延续大型水域'}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onJumpCamera(marsh.lon, marsh.lat, 2.4)}
              className="p-1.5 text-[#8B9BB0] hover:text-[#E5A93B] cursor-pointer"
              title="定位至此水域"
            >
              <Compass className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onSelect(null)}
              className="p-1.5 text-[#8B9BB0] hover:text-[#E6EDF3] cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Pure Objective Lake / Marsh KPIs */}
        <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#202B3A] py-3 font-mono tabular-nums">
          <div>
            <div className="text-[#64748B] font-sans">实测面积</div>
            <div className="text-sm text-[#E6EDF3] mt-0.5">{mm.areaKm2.toLocaleString()} km²</div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">岸线周长</div>
            <div className="text-sm text-[#7DD3FC] mt-0.5">{mm.perimeterKm} km</div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">水域形态</div>
            <div className="text-[13px] text-[#CBD5E1] font-sans mt-0.5">
              {isLake ? '湖泊' : '沼泽'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">所属流域</div>
            <div className="text-[13px] text-[#CBD5E1] font-sans mt-0.5">
              {RIVER_BASIN_LABELS[hydro.basin]}
            </div>
          </div>
        </div>

        {/* Adjacent Settlements */}
        {mm.adjacentSettlementIds.length > 0 && (
          <div className="flex flex-col gap-1.5 text-xs border-t border-[#202B3A] pt-3">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>毗邻城邑领地</span>
              <span className="font-mono text-[11px] text-[#64748B]">
                {mm.adjacentSettlementIds.length} 城
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {mm.adjacentSettlementIds.map((sid) => {
                const st = settlementsById[sid];
                if (!st) return null;
                return (
                  <button
                    key={sid}
                    type="button"
                    onClick={() => {
                      onSelect({ kind: 'settlement', id: sid });
                      onJumpCamera(st.lon, st.lat, getTierCameraFocusZoom(st.tier));
                    }}
                    className="px-2 py-1 bg-[#0E151E] hover:bg-[#182332] border border-[#1E293B] rounded text-[11px] text-[#CBD5E1] transition-colors cursor-pointer"
                  >
                    {getSettlementDisplayName(st, era)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Nearby Fords */}
        {mm.nearbyFords.length > 0 && (
          <div className="flex flex-col gap-1.5 text-xs border-t border-[#202B3A] pt-3">
            <span className="text-[#94A3B8]">周边重要津渡</span>
            <div className="flex flex-col gap-1">
              {mm.nearbyFords.map((cp) => (
                <button
                  key={cp.id}
                  type="button"
                  onClick={() => {
                    onSelect({ kind: 'chokepoint', id: cp.id });
                    onJumpCamera(cp.lon, cp.lat, getChokepointCameraFocusZoom(cp.tier));
                  }}
                  className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                >
                  <span className="text-[#38BDF8] font-medium">{cp.name}</span>
                  <span className="text-[11px] text-[#8B9BB0]">
                    {CHOKEPOINT_TIER_LABELS[cp.tier]}津渡
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {hydro.note && (
          <div className="border-t border-[#202B3A] pt-3 text-[11px] text-[#7D8FA6] leading-relaxed">
            {hydro.note}
          </div>
        )}
      </aside>
    );
  }

  // Route Inspector (Waterway vs Land)
  const route = selectedRoute;
  if (!route) return null;
  const fromS = settlementsById[route.from];
  const toS = settlementsById[route.to];
  const fromCp = chokepointsById[route.from];
  const toCp = chokepointsById[route.to];
  const fromNodeName = getGraphNodeDisplayName(route.from, settlementsById, chokepointsById, era);
  const toNodeName = getGraphNodeDisplayName(route.to, settlementsById, chokepointsById, era);

  const pairRoutes = routes.filter(
    (r) =>
      (r.from === route.from && r.to === route.to) || (r.from === route.to && r.to === route.from)
  );
  const landTwin = pairRoutes.find((r) => r.routeType !== 'river_way');
  const waterTwin = pairRoutes.find((r) => r.routeType === 'river_way');

  const displayRouteName = getRouteDisplayName(route, settlementsById, era, chokepointsById);
  const nameSourceLabel = route.nameSource === 'historical' ? '史籍专名' : '地理通名';

  // Waterway Inspector (Lightweight topological edge + objective hydrology slice inherited from underlying rivers/lakes)
  if (route.routeType === 'river_way' && selectedWaterwaySlice) {
    const ws = selectedWaterwaySlice;
    const downstreamFromName = ws.downstreamFromId
      ? getGraphNodeDisplayName(ws.downstreamFromId, settlementsById, chokepointsById, era)
      : null;
    const downstreamToName = ws.downstreamToId
      ? getGraphNodeDisplayName(ws.downstreamToId, settlementsById, chokepointsById, era)
      : null;

    const slopeToProbeLevel = (b: RiverSlopeBand): RouteProfileProbe['level'] =>
      b === 'low' ? 'water_smooth' : b === 'medium' ? 'water_moderate' : 'water_hard';

    const fullCoords: [number, number][] = ws.samples.map((s) => [s.lon, s.lat]);
    const fullSegColors: string[] = ws.samples.slice(0, -1).map((s, idx) => {
      const next = ws.samples[idx + 1];
      const g =
        s.isCanal && next.isCanal ? 0 : (s.gradientMPerKm + next.gradientMPerKm) * 0.5;
      return gradientToSlopeHex(g);
    });

    const svgW = 268;
    const svgH = 82;
    const padL = 4;
    const padR = 4;
    const padT = 12;
    const padB = 12;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const maxScaleElev = Math.max(160, ws.highElevM * 1.15);
    const totalKm = Math.max(1, ws.lengthKm);
    const xOf = (km: number) => padL + (km / totalKm) * plotW;
    const yOf = (elev: number) => padT + plotH - (Math.max(0, elev) / maxScaleElev) * plotH;

    const areaPath =
      ws.samples.length >= 2
        ? [
            `M ${xOf(ws.samples[0].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
            ...ws.samples.map((s) => `L ${xOf(s.distKm).toFixed(1)} ${yOf(s.elevM).toFixed(1)}`),
            `L ${xOf(ws.samples[ws.samples.length - 1].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
            'Z',
          ].join(' ')
        : '';

    const activeSample =
      hoveredSampleIdx !== null && ws.samples[hoveredSampleIdx]
        ? ws.samples[hoveredSampleIdx]
        : null;
    const activeReach =
      hoveredSpanIdx !== null && ws.reaches[hoveredSpanIdx] ? ws.reaches[hoveredSpanIdx] : null;

    const handleWaterwaySvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
      if (ws.samples.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const idx = Math.round(relX * (ws.samples.length - 1));
      if (idx === hoveredSampleIdx && hoveredSpanIdx === null) return;
      const s = ws.samples[idx];
      setHoveredSampleIdx(idx);
      setHoveredSpanIdx(null);
      if (s && onHoverRouteProbe) {
        onHoverRouteProbe({
          targetKind: 'waterway',
          routeId: route.id,
          lon: s.lon,
          lat: s.lat,
          distKm: s.distKm,
          elevM: s.elevM,
          cost: 0,
          level: slopeToProbeLevel(s.slopeBand),
          label: `坡降 ${s.gradientMPerKm}m/km`,
          subtitle: s.riverName ?? s.marshName ?? undefined,
          colorHex: gradientToSlopeHex(s.isCanal ? 0 : s.gradientMPerKm),
          spanCoords: fullCoords,
          spanColors: fullSegColors,
        });
      }
    };

    const handleClearWaterwayProbe = () => {
      setHoveredSampleIdx(null);
      setHoveredSpanIdx(null);
      onHoverRouteProbe?.(null);
    };

    return (
      <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] text-[#7DD3FC]">
              水路航道 ·{' '}
              <span className={route.nameSource === 'historical' ? 'text-[#E5A93B]' : 'text-[#94A3B8]'}>
                {nameSourceLabel}
              </span>
            </div>
            <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">{displayRouteName}</h2>
            <div className="text-xs text-[#7D8FA6] mt-1 flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  fromS
                    ? onSelect({ kind: 'settlement', id: fromS.id })
                    : fromCp
                      ? onSelect({ kind: 'chokepoint', id: fromCp.id })
                      : undefined
                }
                className="hover:underline cursor-pointer text-[#CBD5E1]"
              >
                {fromNodeName}
              </button>
              <span>⇄</span>
              <button
                type="button"
                onClick={() =>
                  toS
                    ? onSelect({ kind: 'settlement', id: toS.id })
                    : toCp
                      ? onSelect({ kind: 'chokepoint', id: toCp.id })
                      : undefined
                }
                className="hover:underline cursor-pointer text-[#CBD5E1]"
              >
                {toNodeName}
              </button>
            </div>
            <div className="font-mono text-[10px] text-[#586A80] mt-0.5">{route.id}</div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteRoute(route.id)}
            title="删除当前水路航道"
            className="p-1.5 text-[#7D8FA6] hover:text-[#F87171] hover:bg-[#1E293B] rounded transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        {/* Dual-Channel (Land + Water) Switcher */}
        <div className="grid grid-cols-2 gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => {
              if (landTwin) onSelect({ kind: 'route', id: landTwin.id });
              else onAddCompanionRoute(route.from, route.to, 'official_road');
            }}
            className={`px-2.5 py-1.5 rounded border text-center transition-colors cursor-pointer ${
              landTwin
                ? 'bg-[#0B1117] border-[#243040] text-[#CBD5E1] hover:border-[#22C55E]/50'
                : 'bg-[#0B1117] border-dashed border-[#2A394C] text-[#8B9BB0] hover:text-[#86EFAC] hover:border-[#22C55E]/50'
            }`}
          >
            {landTwin ? '陆路通道' : '+ 补全并行陆路'}
          </button>
          <button
            type="button"
            className="px-2.5 py-1.5 rounded border text-center bg-[#102536] border-[#38BDF8]/70 text-[#7DD3FC] font-medium cursor-default"
          >
            水路航道
          </button>
        </div>

        {/* Objective Hydrology Slice KPIs (100% consistent with Natural Rivers & Lakes) */}
        <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#202B3A] py-3 font-mono tabular-nums">
          <div>
            <div className="text-[#64748B] font-sans">航段里程</div>
            <div className="text-sm text-[#E6EDF3] mt-0.5">{ws.lengthKm} km</div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">顺流方向与落差</div>
            {ws.flowDirection === 'flat' ? (
              <>
                <div className="text-[13px] text-[#2DD4BF] font-sans mt-0.5">平水双向</div>
                <div className="text-[10px] text-[#64748B] mt-0.5">
                  海拔 {ws.fromElevM}→{ws.toElevM}m
                </div>
              </>
            ) : (
              <>
                <div className="text-[13px] text-[#7DD3FC] font-sans mt-0.5 truncate">
                  {downstreamFromName}→{downstreamToName}
                </div>
                <div className="text-[10px] text-[#64748B] mt-0.5">
                  顺流降 {ws.elevationDropM}m（{ws.fromElevM}→{ws.toElevM}m）
                </div>
              </>
            )}
          </div>
          <div>
            <div className="text-[#64748B] font-sans">沿程坡降</div>
            <div className="text-sm text-[#E5A93B] mt-0.5">{ws.avgGradientMPerKm} m/km</div>
            <div className="text-[10px] text-[#7D8FA6] mt-0.5">
              峰值 {ws.maxGradientMPerKm} m/km
            </div>
          </div>
          <div>
            <div className="text-[#64748B] font-sans">航道瓶颈</div>
            {ws.bottleneckWidthMinM !== null ? (
              <>
                <div className="text-sm text-[#CBD5E1] mt-0.5">
                  {ws.bottleneckWidthMinM}–{ws.bottleneckWidthMaxM}m
                </div>
                <div className="text-[10px] text-[#64748B] font-sans mt-0.5 truncate">
                  {ws.bottleneckRiverTier ? RIVER_TIER_LABELS[ws.bottleneckRiverTier] : '河道'}
                  {ws.bottleneckRiverName ? ` · ${ws.bottleneckRiverName}` : ''}
                </div>
              </>
            ) : ws.hasLakeSegment ? (
              <>
                <div className="text-[13px] text-[#7DD3FC] font-sans mt-0.5">湖面开阔</div>
                <div className="text-[10px] text-[#64748B] font-sans mt-0.5">纯湖泊航段</div>
              </>
            ) : (
              <>
                <div className="text-sm text-[#64748B] mt-0.5">—</div>
                <div className="text-[10px] text-[#64748B] font-sans mt-0.5">未绑定水系</div>
              </>
            )}
          </div>
        </div>

        {/* Minimal Editable Route Metadata */}
        <div className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-2 flex flex-col gap-1">
              <span className="text-[#8B9BB0]">航道正式名称</span>
              <input
                type="text"
                value={route.name || ''}
                placeholder={displayRouteName}
                onChange={(e) => onUpdateRoute(route.id, { name: e.target.value })}
                className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">命名依据</span>
              <select
                value={route.nameSource || 'geographic'}
                onChange={(e) =>
                  onUpdateRoute(route.id, { nameSource: e.target.value as RouteNameSource })
                }
                className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
              >
                <option value="historical">史籍专名</option>
                <option value="geographic">地理通名</option>
              </select>
            </label>
          </div>

          {/* Referenced Underlying Rivers & Lakes/Marshes (Single Source of Truth) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[#8B9BB0]">
              <span>依托水系与湖泽（同源引用）</span>
              <span className="font-mono text-[10px] text-[#64748B]">
                {ws.viaRivers.length + ws.viaMarshes.length} 处
              </span>
            </div>
            {ws.viaRivers.length > 0 || ws.viaMarshes.length > 0 ? (
              <div className="flex flex-col gap-1">
                {ws.viaRivers.map((rv) => {
                  const rawRiver = RIVERS.find((x) => x.id === rv.id);
                  const midPt = rawRiver?.points[Math.floor(rawRiver.points.length / 2)];
                  return (
                    <button
                      key={rv.id}
                      type="button"
                      onClick={() => {
                        onSelect({ kind: 'river', id: rv.id });
                        if (midPt) onJumpCamera(midPt[0], midPt[1], 2.1);
                      }}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 truncate">
                        <span className="text-[#7DD3FC] font-medium">{rv.name}</span>
                        <span className="text-[10px] text-[#64748B] ml-1.5">
                          {RIVER_TIER_LABELS[rv.riverTier]}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                        {rv.minWidthM > 0 ? `${rv.minWidthM}–${rv.maxWidthM}m · ` : ''}
                        约{rv.overlapKm}km
                      </span>
                    </button>
                  );
                })}
                {ws.viaMarshes.map((ms) => {
                  const rawMarsh = MARSH_ZONES.find((x) => x.id === ms.id);
                  return (
                    <button
                      key={ms.id}
                      type="button"
                      onClick={() => {
                        onSelect({ kind: 'marsh', id: ms.id });
                        if (rawMarsh) onJumpCamera(rawMarsh.lon, rawMarsh.lat, 2.4);
                      }}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 truncate">
                        <span className="text-[#38BDF8] font-medium">{ms.name}</span>
                        <span className="text-[10px] text-[#64748B] ml-1.5">
                          {ms.kind === 'lake' ? '湖泊' : '沼泽'}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-[#94A3B8] shrink-0">
                        约{ms.overlapKm}km
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                当前航线未紧贴已建档河湖中轴线
              </div>
            )}
          </div>

          {/* Locking Fords along this Waterway */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[#8B9BB0]">锁控此水道的津渡（自动判定）</span>
            {ws.lockingFords.length > 0 ? (
              <div className="flex flex-col gap-1">
                {ws.lockingFords.map((cp) => (
                  <button
                    key={cp.id}
                    type="button"
                    onClick={() => {
                      onSelect({ kind: 'chokepoint', id: cp.id });
                      onJumpCamera(cp.lon, cp.lat, getChokepointCameraFocusZoom(cp.tier));
                    }}
                    className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                  >
                    <span className="text-[#38BDF8] font-medium">{cp.name}</span>
                    <span className="text-[11px] text-[#8B9BB0]">
                      {CHOKEPOINT_TIER_LABELS[cp.tier ?? 'medium']}津渡
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                沿线暂无津渡锁控（可在水道上直接点选放置津渡）
              </div>
            )}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">地理备注</span>
            <input
              type="text"
              value={route.note || ''}
              placeholder="例如：鸿沟漕道、三峡舟师干线..."
              onChange={(e) => onUpdateRoute(route.id, { note: e.target.value })}
              className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
            />
          </label>
        </div>

        {/* Interactive Longitudinal Elevation & Slope Gradient Profile (Unified with Natural Rivers) */}
        <div className="text-xs flex flex-col gap-2 pt-3 border-t border-[#202B3A]">
          <div className="flex items-center justify-between text-[#94A3B8] gap-1">
            <span className="font-medium shrink-0">沿程海拔与坡降剖面</span>
            <span className="font-mono text-[10px] tabular-nums text-[#7D8FA6] truncate">
              低{Math.round(ws.slopeBreakdown.low * 100)}% · 中
              {Math.round(ws.slopeBreakdown.medium * 100)}% · 陡
              {Math.round(ws.slopeBreakdown.steep * 100)}%
              {ws.slopeBreakdown.extreme > 0
                ? ` · 极${Math.round(ws.slopeBreakdown.extreme * 100)}%`
                : ''}
            </span>
          </div>

          <div className="bg-[#0B1117] border border-[#1E293B] rounded p-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] h-[18px] leading-[18px] gap-2 overflow-hidden whitespace-nowrap">
              {activeSample ? (
                <>
                  <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                    {Math.round(activeSample.distKm)}km · 海拔{activeSample.elevM}m
                    {activeSample.widthM ? ` · 宽${activeSample.widthM}m` : ''}
                  </span>
                  <span
                    className="font-mono tabular-nums font-medium shrink-0"
                    style={{
                      color: gradientToSlopeHex(
                        activeSample.isCanal ? 0 : activeSample.gradientMPerKm
                      ),
                    }}
                  >
                    坡降 {activeSample.gradientMPerKm}m/km
                  </span>
                </>
              ) : activeReach ? (
                <>
                  <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                    {activeReach.startKm}–{activeReach.endKm}km
                  </span>
                  <span
                    className="font-mono tabular-nums font-medium shrink-0"
                    style={{ color: gradientToSlopeHex(activeReach.avgGradientMPerKm) }}
                  >
                    {activeReach.elevDeltaM <= 0 ? '降' : '升'}
                    {activeReach.dropM}m · 坡{activeReach.avgGradientMPerKm}m/km
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[#7D8FA6] truncate min-w-0">
                    悬停剖面或分段可联动定位地图
                  </span>
                  <span className="font-mono tabular-nums text-[#64748B] shrink-0">
                    {ws.fromElevM}→{ws.toElevM}m
                  </span>
                </>
              )}
            </div>

            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full h-[82px] select-none cursor-crosshair overflow-visible"
              onMouseMove={handleWaterwaySvgMove}
              onMouseLeave={handleClearWaterwayProbe}
            >
              <defs>
                <linearGradient id="waterwayElevFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#0B1117" stopOpacity="0.04" />
                </linearGradient>
              </defs>

              <line
                x1={padL}
                y1={padT + plotH * 0.5}
                x2={svgW - padR}
                y2={padT + plotH * 0.5}
                stroke="#1E293B"
                strokeDasharray="2 3"
                strokeWidth="1"
              />

              {activeReach && (
                <rect
                  x={xOf(activeReach.startKm)}
                  y={padT}
                  width={Math.max(3, xOf(activeReach.endKm) - xOf(activeReach.startKm))}
                  height={plotH}
                  fill={gradientToSlopeHex(activeReach.avgGradientMPerKm)}
                  fillOpacity="0.16"
                />
              )}

              {areaPath && <path d={areaPath} fill="url(#waterwayElevFill)" />}

              {ws.samples.slice(0, -1).map((s, idx) => {
                const next = ws.samples[idx + 1];
                return (
                  <line
                    key={idx}
                    x1={xOf(s.distKm)}
                    y1={yOf(s.elevM)}
                    x2={xOf(next.distKm)}
                    y2={yOf(next.elevM)}
                    stroke={fullSegColors[idx]}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                  />
                );
              })}

              {ws.samples.slice(0, -1).map((s, idx) => {
                const next = ws.samples[idx + 1];
                const midKm = (s.distKm + next.distKm) * 0.5;
                const inActive =
                  !activeReach || (midKm >= activeReach.startKm && midKm <= activeReach.endKm);
                const x1 = xOf(s.distKm);
                const x2 = xOf(next.distKm);
                return (
                  <rect
                    key={idx}
                    x={x1}
                    y={svgH - 7}
                    width={Math.max(1.5, x2 - x1 + 0.5)}
                    height="5"
                    fill={fullSegColors[idx]}
                    fillOpacity={inActive ? 0.94 : 0.28}
                  />
                );
              })}

              {ws.fordPins.map((fp) => {
                const cx = xOf(fp.distKm);
                const cy = yOf(fp.elevM);
                return (
                  <g key={fp.id}>
                    <line
                      x1={cx}
                      y1={cy}
                      x2={cx}
                      y2={padT + plotH}
                      stroke="#38BDF8"
                      strokeOpacity="0.45"
                      strokeDasharray="2 2"
                      strokeWidth="1"
                    />
                    <polygon
                      points={`${cx},${cy - 3.5} ${cx + 3.5},${cy} ${cx},${cy + 3.5} ${cx - 3.5},${cy}`}
                      fill="#38BDF8"
                      stroke="#090F16"
                      strokeWidth="1"
                    />
                  </g>
                );
              })}

              {activeSample && (
                <g>
                  <line
                    x1={xOf(activeSample.distKm)}
                    y1={padT}
                    x2={xOf(activeSample.distKm)}
                    y2={padT + plotH}
                    stroke="#F8FAFC"
                    strokeOpacity="0.55"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                  <circle
                    cx={xOf(activeSample.distKm)}
                    cy={yOf(activeSample.elevM)}
                    r="3.5"
                    fill={gradientToSlopeHex(
                      activeSample.isCanal ? 0 : activeSample.gradientMPerKm
                    )}
                    stroke="#F8FAFC"
                    strokeWidth="1.2"
                  />
                </g>
              )}
            </svg>

            <div className="flex items-center justify-between text-[10px] text-[#64748B]">
              <span className="truncate max-w-[120px]">{fromNodeName}（0 km）</span>
              <span className="truncate max-w-[120px] text-right">
                {toNodeName}（{ws.lengthKm} km）
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1" onMouseLeave={handleClearWaterwayProbe}>
            {ws.reaches.map((rc) => {
              const isActive = hoveredSpanIdx === rc.index;
              const col = gradientToSlopeHex(rc.avgGradientMPerKm);
              return (
                <button
                  key={rc.index}
                  type="button"
                  onMouseEnter={() => {
                    setHoveredSampleIdx(null);
                    setHoveredSpanIdx(rc.index);
                    onHoverRouteProbe?.({
                      targetKind: 'waterway',
                      routeId: route.id,
                      lon: rc.midLon,
                      lat: rc.midLat,
                      distKm: Math.round((rc.startKm + rc.endKm) / 2),
                      elevM: rc.midElevM,
                      cost: 0,
                      level: slopeToProbeLevel(rc.slopeBand),
                      label: `坡降 ${rc.avgGradientMPerKm}m/km`,
                      colorHex: col,
                      spanCoords: rc.coords,
                      spanColors: rc.segmentColors,
                    });
                  }}
                  onClick={() => onJumpCamera(rc.midLon, rc.midLat, 2.5)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-left transition-colors cursor-pointer font-mono tabular-nums ${
                    isActive
                      ? 'bg-[#162231] border-[#38BDF8]/60'
                      : 'bg-[#0E151E] hover:bg-[#14202E] border-[#1E293B]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: col }}
                    />
                    <span className="text-[11px] text-[#E6EDF3] shrink-0">
                      {rc.startKm}–{rc.endKm} km
                    </span>
                    <span className="text-[10px] text-[#64748B] truncate">
                      {rc.startElevM}→{rc.endElevM}m
                    </span>
                  </div>
                  <span className="text-[11px] shrink-0 whitespace-nowrap" style={{ color: col }}>
                    {rc.avgGradientMPerKm} m/km
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </aside>
    );
  }

  // Land Route Inspector
  if (!selectedRouteMetrics || !selectedRouteProfile) return null;
  const metrics = selectedRouteMetrics;

  return (
    <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] text-[#8B9BB0]">
            陆路通道 ·{' '}
            <span className={route.nameSource === 'historical' ? 'text-[#E5A93B]' : 'text-[#94A3B8]'}>
              {nameSourceLabel}
            </span>
          </div>
          <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">
            {displayRouteName}
          </h2>
          <div className="text-xs text-[#7D8FA6] mt-1 flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() =>
                fromS
                  ? onSelect({ kind: 'settlement', id: fromS.id })
                  : fromCp
                    ? onSelect({ kind: 'chokepoint', id: fromCp.id })
                    : undefined
              }
              className="hover:underline cursor-pointer"
              style={{
                color: fromCp
                  ? fromCp.kind === 'river_ford'
                    ? '#38BDF8'
                    : '#E07A5F'
                  : '#CBD5E1',
              }}
            >
              {fromNodeName}
            </button>
            <span>⇄</span>
            <button
              type="button"
              onClick={() =>
                toS
                  ? onSelect({ kind: 'settlement', id: toS.id })
                  : toCp
                    ? onSelect({ kind: 'chokepoint', id: toCp.id })
                    : undefined
              }
              className="hover:underline cursor-pointer"
              style={{
                color: toCp
                  ? toCp.kind === 'river_ford'
                    ? '#38BDF8'
                    : '#E07A5F'
                  : '#CBD5E1',
              }}
            >
              {toNodeName}
            </button>
          </div>
          <div className="font-mono text-[10px] text-[#586A80] mt-0.5">{route.id}</div>
        </div>
        <button
          type="button"
          onClick={() => onDeleteRoute(route.id)}
          title="删除当前通道"
          className="p-1.5 text-[#7D8FA6] hover:text-[#F87171] hover:bg-[#1E293B] rounded transition-colors cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {/* Dual-Channel (Land + Water) Switcher & Companion Creator */}
      <div className="grid grid-cols-2 gap-1.5 text-xs">
        <button
          type="button"
          className="px-2.5 py-1.5 rounded border text-center bg-[#17281F] border-[#22C55E]/70 text-[#86EFAC] font-medium cursor-default"
        >
          陆路通道
        </button>
        <button
          type="button"
          onClick={() => {
            if (waterTwin) onSelect({ kind: 'route', id: waterTwin.id });
            else onAddCompanionRoute(route.from, route.to, 'river_way');
          }}
          className={`px-2.5 py-1.5 rounded border text-center transition-colors cursor-pointer ${
            waterTwin
              ? 'bg-[#0B1117] border-[#243040] text-[#CBD5E1] hover:border-[#38BDF8]/50'
              : 'bg-[#0B1117] border-dashed border-[#2A394C] text-[#8B9BB0] hover:text-[#7DD3FC] hover:border-[#38BDF8]/50'
          }`}
        >
          {waterTwin ? '水路航道' : '+ 叠加并行水路'}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#202B3A] py-3 font-mono tabular-nums">
        <div>
          <div className="text-[#64748B] font-sans">测地距离</div>
          <div className="text-sm text-[#E6EDF3] mt-0.5">{metrics.distanceKm} km</div>
        </div>
        <div>
          <div className="text-[#64748B] font-sans">地形通行指数</div>
          <div className="text-sm text-[#E5A93B] mt-0.5">{metrics.traversalIndex.toFixed(2)}×</div>
        </div>
        <div>
          <div className="text-[#64748B] font-sans">沿途最高海拔</div>
          <div className="text-sm text-[#CBD5E1] mt-0.5">{metrics.maxElevationM} m</div>
        </div>
        <div>
          <div className="text-[#64748B] font-sans">峰值阻力 / 判定</div>
          <div className="text-sm text-[#CBD5E1] font-sans mt-0.5">
            {`${metrics.maxSegmentCost}× · ${
              metrics.crossesMountain ? '翻山瓶颈' : metrics.crossesRiver ? '涉水通道' : '平川通途'
            }`}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 text-xs">
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-[#8B9BB0]">通道正式名称</span>
            <input
              type="text"
              value={route.name || ''}
              placeholder={displayRouteName}
              onChange={(e) => onUpdateRoute(route.id, { name: e.target.value })}
              className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">命名依据</span>
            <select
              value={route.nameSource || 'geographic'}
              onChange={(e) =>
                onUpdateRoute(route.id, { nameSource: e.target.value as RouteNameSource })
              }
              className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
            >
              <option value="historical">史籍专名</option>
              <option value="geographic">地理通名</option>
            </select>
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[#8B9BB0]">陆路类型</span>
          <select
            value={route.routeType}
            onChange={(e) => onUpdateRoute(route.id, { routeType: e.target.value as RouteType })}
            className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
          >
            {Object.entries(ROUTE_TYPE_LABELS)
              .filter(([k]) => k !== 'river_way')
              .map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
          </select>
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-[#8B9BB0]">沿线可插入拆分的关隘 / 津渡</span>
          {(() => {
            const pts = routePaths?.[route.id];
            const nearbyCps =
              pts && pts.length >= 2 && onSplitRouteAtChokepoint
                ? chokepoints
                    .filter((cp) => cp.id !== route.from && cp.id !== route.to)
                    .map((cp) => ({
                      cp,
                      distKm: closestPointOnLonLatPolyline(cp.lon, cp.lat, pts).distKm,
                    }))
                    .filter((x) => x.distKm <= 45)
                    .sort((a, b) => a.distKm - b.distKm)
                    .slice(0, 4)
                : [];

            return nearbyCps.length > 0 && onSplitRouteAtChokepoint ? (
              <div className="flex flex-col gap-1">
                {nearbyCps.map(({ cp, distKm }) => (
                  <div
                    key={cp.id}
                    className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded gap-2"
                  >
                    <div className="truncate">
                      <span
                        className={
                          cp.kind === 'river_ford'
                            ? 'text-[#38BDF8] font-medium'
                            : 'text-[#E07A5F] font-medium'
                        }
                      >
                        {cp.name}
                      </span>
                      <span className="text-[10px] text-[#64748B] ml-1.5 font-mono">
                        {Math.round(distKm)}km
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSplitRouteAtChokepoint(route.id, cp.id)}
                      className="px-2 py-0.5 text-[11px] bg-[#1E293B] hover:bg-[#D99B26]/20 text-[#F5D38E] border border-[#D99B26]/40 rounded shrink-0 cursor-pointer transition-colors"
                    >
                      插入拆分
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                本段已为独立路段（沿线 45 km 内无未拆分的关隘或津渡）
              </div>
            );
          })()}
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[#8B9BB0]">地理备注</span>
          <input
            type="text"
            value={route.note || ''}
            placeholder="例如：崤函古道、陈仓栈道..."
            onChange={(e) => onUpdateRoute(route.id, { note: e.target.value })}
            className="px-2.5 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
          />
        </label>
      </div>

      {/* Interactive Sequential Along-Route Elevation & Resistance Profile (Start -> End) */}
      {(() => {
        const fromLabel = fromNodeName || '起点';
        const toLabel = toNodeName || '终点';
        const profile = selectedRouteProfile;
        const isWaterLevel = (lvl: RouteProfileLevel) =>
          lvl === 'water_smooth' || lvl === 'water_moderate' || lvl === 'water_hard';
        const levelColor = (lvl: RouteProfileLevel) =>
          lvl === 'water_smooth'
            ? '#38BDF8'
            : lvl === 'water_moderate'
              ? '#F59E0B'
              : lvl === 'water_hard'
                ? '#F97316'
                : lvl === 'hard'
                  ? '#EF4444'
                  : lvl === 'moderate'
                    ? '#F59E0B'
                    : '#22C55E';

        const svgW = 268;
        const svgH = 82;
        const padL = 4;
        const padR = 4;
        const padT = 12;
        const padB = 12;
        const plotW = svgW - padL - padR;
        const plotH = svgH - padT - padB;
        const maxScaleElev = Math.max(220, profile.maxElevM * 1.15);
        const totalKm = Math.max(1, profile.totalKm);
        const xOf = (km: number) => padL + (km / totalKm) * plotW;
        const yOf = (elev: number) => padT + plotH - (Math.max(0, elev) / maxScaleElev) * plotH;

        const areaPath =
          profile.samples.length >= 2
            ? [
                `M ${xOf(profile.samples[0].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
                ...profile.samples.map(
                  (s) => `L ${xOf(s.distKm).toFixed(1)} ${yOf(s.elevM).toFixed(1)}`
                ),
                `L ${xOf(profile.samples[profile.samples.length - 1].distKm).toFixed(1)} ${(padT + plotH).toFixed(1)}`,
                'Z',
              ].join(' ')
            : '';

        const activeSample =
          hoveredSampleIdx !== null && profile.samples[hoveredSampleIdx]
            ? profile.samples[hoveredSampleIdx]
            : null;
        const activeSpan =
          hoveredSpanIdx !== null && profile.spans[hoveredSpanIdx]
            ? profile.spans[hoveredSpanIdx]
            : null;

        const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
          if (profile.samples.length === 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          const idx = Math.round(relX * (profile.samples.length - 1));
          if (idx === hoveredSampleIdx && hoveredSpanIdx === null) return;
          const s = profile.samples[idx];
          setHoveredSampleIdx(idx);
          setHoveredSpanIdx(null);
          if (s && onHoverRouteProbe) {
            onHoverRouteProbe({
              routeId: route.id,
              lon: s.lon,
              lat: s.lat,
              distKm: s.distKm,
              elevM: s.elevM,
              cost: s.cost,
              level: s.level,
              label: getRouteLevelLabel(s.level, s.isRiver),
            });
          }
        };

        const handleClearProbe = () => {
          setHoveredSampleIdx(null);
          setHoveredSpanIdx(null);
          onHoverRouteProbe?.(null);
        };

        return (
          <div className="text-xs flex flex-col gap-2 pt-3 border-t border-[#202B3A]">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>沿程地形与阻力剖面</span>
              {route.routeType === 'river_way' ? (
                <span className="font-mono text-[11px] tabular-nums text-[#7D8FA6]">
                  缓{Math.round(metrics.difficultyBreakdown.smooth * 100)}% · 急
                  {Math.round(metrics.difficultyBreakdown.moderate * 100)}% · 险
                  {Math.round(metrics.difficultyBreakdown.hard * 100)}%
                </span>
              ) : (
                <span className="font-mono text-[11px] tabular-nums text-[#7D8FA6]">
                  绿{Math.round(metrics.difficultyBreakdown.smooth * 100)}% · 黄
                  {Math.round(metrics.difficultyBreakdown.moderate * 100)}% · 红
                  {Math.round(metrics.difficultyBreakdown.hard * 100)}%
                </span>
              )}
            </div>

            <div className="bg-[#0B1117] border border-[#1E293B] rounded p-2 flex flex-col gap-1.5">
              {/* Live hover telemetry strip — fixed single-line height prevents layout-shift hover oscillation */}
              <div className="flex items-center justify-between gap-2 text-[11px] h-[18px] leading-[18px] overflow-hidden whitespace-nowrap">
                {activeSample ? (
                  <>
                    <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                      距{fromLabel} {Math.round(activeSample.distKm)}km · {activeSample.elevM}m
                    </span>
                    <span
                      className="font-mono tabular-nums font-medium shrink-0"
                      style={{ color: levelColor(activeSample.level) }}
                    >
                      {`${
                        isWaterLevel(activeSample.level)
                          ? activeSample.cost.toFixed(2)
                          : activeSample.cost.toFixed(1)
                      }× ${getRouteLevelLabel(activeSample.level, activeSample.isRiver)}`}
                    </span>
                  </>
                ) : activeSpan ? (
                  <>
                    <span className="font-mono tabular-nums text-[#E6EDF3] truncate min-w-0">
                      {activeSpan.startKm}–{activeSpan.endKm}km
                    </span>
                    <span
                      className="font-mono tabular-nums font-medium shrink-0"
                      style={{ color: levelColor(activeSpan.level) }}
                    >
                      {isWaterLevel(activeSpan.level)
                        ? `均${activeSpan.avgCost.toFixed(2)}× · 峰${activeSpan.maxCost.toFixed(2)}×`
                        : `均${activeSpan.avgCost.toFixed(1)}× · 峰${activeSpan.maxCost}×`}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[#7D8FA6] truncate min-w-0">
                      悬停剖面或分段可联动定位地图
                    </span>
                    <span className="font-mono tabular-nums text-[#64748B] shrink-0">
                      峰 {profile.maxElevM}m
                    </span>
                  </>
                )}
              </div>

              {/* Sequential Elevation + Per-Segment Resistance SVG */}
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                className="w-full h-[82px] select-none cursor-crosshair overflow-visible"
                onMouseMove={handleSvgMove}
                onMouseLeave={handleClearProbe}
              >
                <defs>
                  <linearGradient id="routeElevFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#94A3B8" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#0B1117" stopOpacity="0.04" />
                  </linearGradient>
                </defs>

                {/* Subtle altitude reference line */}
                <line
                  x1={padL}
                  y1={padT + plotH * 0.5}
                  x2={svgW - padR}
                  y2={padT + plotH * 0.5}
                  stroke="#1E293B"
                  strokeDasharray="2 3"
                  strokeWidth="1"
                />

                {/* Hovered span band highlight */}
                {activeSpan && (
                  <rect
                    x={xOf(activeSpan.startKm)}
                    y={padT}
                    width={Math.max(3, xOf(activeSpan.endKm) - xOf(activeSpan.startKm))}
                    height={plotH}
                    fill={levelColor(activeSpan.level)}
                    fillOpacity="0.16"
                  />
                )}

                {/* Elevation silhouette fill */}
                {areaPath && <path d={areaPath} fill="url(#routeElevFill)" />}

                {/* Per-segment color-coded elevation line */}
                {profile.samples.slice(0, -1).map((s, idx) => {
                  const next = profile.samples[idx + 1];
                  const segLevel: RouteProfileLevel =
                    s.level === 'water_hard' || next.level === 'water_hard'
                      ? 'water_hard'
                      : s.level === 'water_moderate' || next.level === 'water_moderate'
                        ? 'water_moderate'
                        : s.level === 'hard' || next.level === 'hard'
                          ? 'hard'
                          : s.level === 'moderate' || next.level === 'moderate'
                            ? 'moderate'
                            : s.level;
                  const col = levelColor(segLevel);
                  return (
                    <line
                      key={idx}
                      x1={xOf(s.distKm)}
                      y1={yOf(s.elevM)}
                      x2={xOf(next.distKm)}
                      y2={yOf(next.elevM)}
                      stroke={col}
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  );
                })}

                {/* Bottom sequential resistance ribbon (Start -> End true order) */}
                {profile.spans.map((sp) => (
                  <rect
                    key={sp.index}
                    x={xOf(sp.startKm)}
                    y={svgH - 7}
                    width={Math.max(2, xOf(sp.endKm) - xOf(sp.startKm))}
                    height="5"
                    rx="1"
                    fill={levelColor(sp.level)}
                    fillOpacity={hoveredSpanIdx === null || hoveredSpanIdx === sp.index ? 0.92 : 0.35}
                  />
                ))}

                {/* Attached Chokepoints / Fords projected on exact km */}
                {profile.chokepoints.map((cpPin) => {
                  const cx = xOf(cpPin.distKm);
                  const cy = yOf(cpPin.elevM);
                  const pinCol = cpPin.kind === 'river_ford' ? '#38BDF8' : '#F59E0B';
                  return (
                    <g key={cpPin.id}>
                      <line
                        x1={cx}
                        y1={cy}
                        x2={cx}
                        y2={padT + plotH}
                        stroke={pinCol}
                        strokeOpacity="0.45"
                        strokeDasharray="2 2"
                        strokeWidth="1"
                      />
                      <polygon
                        points={`${cx},${cy - 4} ${cx + 3.5},${cy} ${cx},${cy + 4} ${cx - 3.5},${cy}`}
                        fill="#0B1117"
                        stroke={pinCol}
                        strokeWidth="1.3"
                      />
                      <text
                        x={Math.max(20, Math.min(svgW - 20, cx))}
                        y={Math.max(9, cy - 6)}
                        textAnchor="middle"
                        fill={pinCol}
                        fontSize="8.5"
                      >
                        {cpPin.name}
                      </text>
                    </g>
                  );
                })}

                {/* Active hover vertical crosshair + dot */}
                {activeSample && (
                  <g>
                    <line
                      x1={xOf(activeSample.distKm)}
                      y1={padT}
                      x2={xOf(activeSample.distKm)}
                      y2={svgH - 2}
                      stroke="#E2E8F0"
                      strokeOpacity="0.7"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={xOf(activeSample.distKm)}
                      cy={yOf(activeSample.elevM)}
                      r="3.5"
                      fill={levelColor(activeSample.level)}
                      stroke="#F8FAFC"
                      strokeWidth="1.5"
                    />
                  </g>
                )}
              </svg>

              {/* Start -> End Axis Labels */}
              <div className="flex items-center justify-between text-[10px] text-[#7D8FA6]">
                <span className="truncate max-w-[115px]">{fromLabel}（0 km）</span>
                <span className="truncate max-w-[115px] text-right">
                  {toLabel}（{profile.totalKm} km）
                </span>
              </div>
            </div>

            {/* Ordered Start -> End Contiguous Terrain Spans */}
            {profile.spans.length > 0 && (
              <div className="flex flex-col gap-1" onMouseLeave={handleClearProbe}>
                {profile.spans.map((sp) => {
                  const isActive = hoveredSpanIdx === sp.index;
                  const col = levelColor(sp.level);
                  return (
                    <div
                      key={sp.index}
                      onMouseEnter={() => {
                        setHoveredSpanIdx(sp.index);
                        setHoveredSampleIdx(null);
                        onHoverRouteProbe?.({
                          routeId: route.id,
                          lon: sp.midLon,
                          lat: sp.midLat,
                          distKm: sp.midDistKm,
                          elevM: sp.midElevM,
                          cost: sp.avgCost,
                          level: sp.level,
                          label: sp.label,
                          spanCoords: sp.coords,
                        });
                      }}
                      className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#16202D] border-[#475569] text-[#F1F5F9]'
                          : 'bg-[#0E151E] border-[#1A2433] text-[#CBD5E1] hover:border-[#334155]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: col }}
                        />
                        <span className="font-mono tabular-nums text-[#94A3B8] shrink-0">
                          {sp.startKm}–{sp.endKm}km
                        </span>
                        <span className="truncate">{sp.label}</span>
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-[#8B9BB0] shrink-0 ml-2">
                        {isWaterLevel(sp.level)
                          ? `${sp.avgCost.toFixed(2)}× · 顶${sp.maxElevM}m`
                          : `${sp.avgCost.toFixed(1)}× · 顶${sp.maxElevM}m`}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}
    </aside>
  );
};
