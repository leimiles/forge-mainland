import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Compass, Trash2, Upload, X } from 'lucide-react';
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
  getRouteDisplayName,
  getSettlementDisplayName,
  getSettlementGeoRegionId,
  HISTORICAL_BOOKMARKS,
} from '../data/warringStatesData';
import { sampleElevationAt } from '../engine/demGenerator';
import {
  getChokepointCameraFocusZoom,
  getTierCameraFocusZoom,
} from '../engine/vectorOverlayRenderer';
import {
  computeRouteMetrics,
  getFordsLockingWaterway,
  getLockedWaterwaysForFord,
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
  onJumpCamera: (lon: number, lat: number, zoom: number) => void;
  onExportGeoRegionGeoJSON: (regionId: GeoRegionId) => void;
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
  onJumpCamera,
  onExportGeoRegionGeoJSON,
}) => {
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));

  // Faction inspector collapsible sections (all collapsed by default)
  const [factionEventsOpen, setFactionEventsOpen] = useState(false);
  const [factionCitiesOpen, setFactionCitiesOpen] = useState(false);
  const [factionChokepointsOpen, setFactionChokepointsOpen] = useState(false);
  const [factionNeighborsOpen, setFactionNeighborsOpen] = useState(false);

  const selectedKey = selected ? `${selected.kind}:${selected.id}` : 'none';
  useEffect(() => {
    setFactionEventsOpen(false);
    setFactionCitiesOpen(false);
    setFactionChokepointsOpen(false);
    setFactionNeighborsOpen(false);
  }, [selectedKey, era]);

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
            在左侧地图点击城池、关隘、道路可编辑属性；点击势力疆域或地理区块可查看该时期的史实与地理概况。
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

          <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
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
            <div className="flex flex-col gap-1">
              <span className="text-[#8B9BB0] font-sans">DEM 海拔</span>
              <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
                {elev}m
              </div>
            </div>
          </div>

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
          </div>
        )}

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

          <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
            <div className="flex flex-col gap-1">
              <span className="text-[#8B9BB0] font-sans">经度 °E</span>
              {isFord ? (
                <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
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
              <span className="text-[#8B9BB0] font-sans">纬度 °N</span>
              {isFord ? (
                <div className="px-2 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#CBD5E1]">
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

          {isFord ? (
            <div className="flex flex-col gap-1.5">
              <div className="text-[11px] text-[#7D8FA6]">
                津渡由水系决定，不可拖离水道，可在地图上沿水路航道滑动微调。
              </div>
              <span className="text-[#8B9BB0] mt-1">
                自动锁控的水路航道（{lockedWaterways.length}）
              </span>
              {lockedWaterways.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {lockedWaterways.map((r) => {
                    const a = settlementsById[r.from];
                    const b = settlementsById[r.to];
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onSelect({ kind: 'route', id: r.id })}
                        className="flex items-center justify-between px-2.5 py-1.5 bg-[#0E151E] hover:bg-[#162231] border border-[#1E293B] rounded text-left transition-colors cursor-pointer"
                      >
                        <span className="text-[#38BDF8] font-medium truncate">
                          {getRouteDisplayName(r, settlementsById, era)}
                        </span>
                        <span className="text-[11px] text-[#8B9BB0] shrink-0 ml-2">
                          {a ? getSettlementDisplayName(a, era) : ''} ⇄{' '}
                          {b ? getSettlementDisplayName(b, era) : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="px-2.5 py-2 bg-[#0E151E] border border-[#1E293B] rounded text-[11px] text-[#64748B]">
                  未贴合任何水路航道，可在地图上将其滑至水道曲线上。
                </div>
              )}
            </div>
          ) : (
            <label className="flex flex-col gap-1">
              <span className="text-[#8B9BB0]">锁控的陆路通道</span>
              <select
                value={cp.controlsRouteId || ''}
                onChange={(e) =>
                  onUpdateChokepoint(cp.id, { controlsRouteId: e.target.value || undefined })
                }
                className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
              >
                <option value="">未绑定陆路通道</option>
                {landRoutes.map((r) => {
                  const a = settlementsById[r.from];
                  const b = settlementsById[r.to];
                  if (!a || !b) return null;
                  return (
                    <option key={r.id} value={r.id}>
                      {getRouteDisplayName(r, settlementsById, era)}（
                      {getSettlementDisplayName(a, era)} ⇄ {getSettlementDisplayName(b, era)}）
                    </option>
                  );
                })}
              </select>
            </label>
          )}
        </div>

        {cp.note && (
          <div className="border-t border-[#202B3A] pt-3 text-[11px] text-[#7D8FA6] leading-relaxed">
            {cp.note}
          </div>
        )}
      </aside>
    );
  }

  // Route Inspector
  const route = routes.find((r) => r.id === selected.id);
  if (!route) return null;
  const fromS = settlementsById[route.from];
  const toS = settlementsById[route.to];
  const metrics = computeRouteMetrics(route, settlementsById, dem, config, routePaths?.[route.id]);

  const pairRoutes = routes.filter(
    (r) =>
      (r.from === route.from && r.to === route.to) || (r.from === route.to && r.to === route.from)
  );
  const landTwin = pairRoutes.find((r) => r.routeType !== 'river_way');
  const waterTwin = pairRoutes.find((r) => r.routeType === 'river_way');

  const displayRouteName = getRouteDisplayName(route, settlementsById, era);
  const nameSourceLabel = route.nameSource === 'historical' ? '史籍专名' : '地理通名';

  return (
    <aside className="w-[310px] shrink-0 h-full bg-[#111822] border-l border-[#243040] overflow-y-auto p-4 flex flex-col gap-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] text-[#8B9BB0]">
            {route.routeType === 'river_way' ? '水路航道' : '陆路通道'} ·{' '}
            <span className={route.nameSource === 'historical' ? 'text-[#E5A93B]' : 'text-[#94A3B8]'}>
              {nameSourceLabel}
            </span>
          </div>
          <h2 className="text-base font-semibold text-[#E6EDF3] mt-0.5">
            {displayRouteName}
          </h2>
          <div className="text-xs text-[#7D8FA6] mt-0.5">
            {fromS ? getSettlementDisplayName(fromS, era) : ''} ⇄{' '}
            {toS ? getSettlementDisplayName(toS, era) : ''} ·{' '}
            <span className="font-mono text-[11px]">{route.id}</span>
          </div>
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
          onClick={() => {
            if (landTwin) onSelect({ kind: 'route', id: landTwin.id });
            else onAddCompanionRoute(route.from, route.to, 'official_road');
          }}
          className={`px-2.5 py-1.5 rounded border text-center transition-colors cursor-pointer ${
            landTwin && landTwin.id === route.id
              ? 'bg-[#17281F] border-[#22C55E]/70 text-[#86EFAC] font-medium'
              : landTwin
                ? 'bg-[#0B1117] border-[#243040] text-[#CBD5E1] hover:border-[#22C55E]/50'
                : 'bg-[#0B1117] border-dashed border-[#2A394C] text-[#8B9BB0] hover:text-[#86EFAC] hover:border-[#22C55E]/50'
          }`}
        >
          {landTwin ? '陆路通道' : '+ 补全并行陆路'}
        </button>
        <button
          type="button"
          onClick={() => {
            if (waterTwin) onSelect({ kind: 'route', id: waterTwin.id });
            else onAddCompanionRoute(route.from, route.to, 'river_way');
          }}
          className={`px-2.5 py-1.5 rounded border text-center transition-colors cursor-pointer ${
            waterTwin && waterTwin.id === route.id
              ? 'bg-[#102536] border-[#38BDF8]/70 text-[#7DD3FC] font-medium'
              : waterTwin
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
            {route.routeType === 'river_way'
              ? '水运畅通'
              : `${metrics.maxSegmentCost}× · ${
                  metrics.crossesMountain ? '翻山瓶颈' : metrics.crossesRiver ? '涉水通道' : '平川通途'
                }`}
          </div>
        </div>
      </div>

      {/* Unified Route Difficulty Profile Bar matching the Cost Heatmap & Colored Route */}
      <div className="text-xs flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[#94A3B8]">
          <span>沿途路段阻力分布（同热图标尺）</span>
          {route.routeType === 'river_way' ? (
            <span className="text-[#38BDF8] font-mono">水路 100%</span>
          ) : (
            <span className="font-mono text-[11px] tabular-nums text-[#7D8FA6]">
              绿{Math.round(metrics.difficultyBreakdown.smooth * 100)}% · 黄
              {Math.round(metrics.difficultyBreakdown.moderate * 100)}% · 红
              {Math.round(metrics.difficultyBreakdown.hard * 100)}%
            </span>
          )}
        </div>
        {route.routeType === 'river_way' ? (
          <div className="w-full h-2 rounded overflow-hidden bg-[#38BDF8]" title="水路通航通道" />
        ) : (
          <div className="w-full h-2 rounded overflow-hidden flex bg-[#0B1117]">
            <div
              style={{ width: `${metrics.difficultyBreakdown.smooth * 100}%` }}
              className="bg-[#22C55E]"
              title="畅通平途"
            />
            <div
              style={{ width: `${metrics.difficultyBreakdown.moderate * 100}%` }}
              className="bg-[#FACC15]"
              title="丘陵缓阻"
            />
            <div
              style={{ width: `${metrics.difficultyBreakdown.hard * 100}%` }}
              className="bg-[#EF4444]"
              title="险峻瓶颈"
            />
          </div>
        )}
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

        {route.routeType === 'river_way' ? (
          <div className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">通道类型</span>
            <div className="px-2.5 py-1.5 bg-[#0E151E] border border-[#1E293B] rounded text-[#7DD3FC]">
              水路航道（天然河道 / 人工运河）
            </div>
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">陆路类型</span>
            <select
              value={route.routeType}
              onChange={(e) => onUpdateRoute(route.id, { routeType: e.target.value as RouteType })}
              className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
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
        )}

        {route.routeType === 'river_way' ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[#8B9BB0]">锁控此水道的津渡（自动判定）</span>
            {(() => {
              const lockingFords = getFordsLockingWaterway(route.id, chokepoints, routePaths);
              return lockingFords.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {lockingFords.map((cp) => (
                    <button
                      key={cp.id}
                      type="button"
                      onClick={() => onSelect({ kind: 'chokepoint', id: cp.id })}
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
              );
            })()}
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-[#8B9BB0]">途经关隘卡口</span>
            <select
              value={route.chokepointIds[0] || ''}
              onChange={(e) =>
                onUpdateRoute(route.id, {
                  chokepointIds: e.target.value ? [e.target.value] : [],
                })
              }
              className="px-2 py-1.5 bg-[#0B1117] border border-[#243040] rounded text-[#E6EDF3]"
            >
              <option value="">无阻隔关隘</option>
              {chokepoints
                .filter((cp) => cp.kind !== 'river_ford')
                .map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {cp.name}（{CHOKEPOINT_LABELS[cp.kind]}）
                  </option>
                ))}
            </select>
          </label>
        )}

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
    </aside>
  );
};
