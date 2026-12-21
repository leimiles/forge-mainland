import React, { useMemo, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import {
  ERA_ACTIVE_FACTIONS,
  FACTIONS,
  getChokepointFaction,
  getGraphNodeDisplayName,
  getRouteDisplayName,
  getSettlementDisplayName,
} from '../data/warringStatesData';
import { sampleElevationAt } from '../engine/demGenerator';
import {
  computeRouteMetrics,
  computeWaterwaySliceMetrics,
  getLockedWaterwaysForFord,
} from '../engine/voronoiEngine';
import {
  Chokepoint,
  ChokepointFactionId,
  ChokepointTier,
  DEMGrid,
  EraId,
  FactionId,
  RouteEdge,
  Settlement,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

interface DataTableViewProps {
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  routePaths: Record<string, [number, number][]>;
  dem: DEMGrid;
  voronoi: VoronoiResult;
  era: EraId;
  config: VoronoiConfig;
  onJumpToSettlement: (id: string) => void;
  onJumpToChokepoint: (id: string) => void;
  onJumpToRoute: (id: string) => void;
}

type TableSubTab = 'settlements' | 'chokepoints' | 'routes';

export const DataTableView: React.FC<DataTableViewProps> = ({
  settlements,
  chokepoints,
  routes,
  routePaths,
  dem,
  voronoi,
  era,
  config,
  onJumpToSettlement,
  onJumpToChokepoint,
  onJumpToRoute,
}) => {
  const [subTab, setSubTab] = useState<TableSubTab>('settlements');
  const [query, setQuery] = useState('');
  const [factionFilter, setFactionFilter] = useState<ChokepointFactionId | 'all'>('all');

  const settlementsById = useMemo(
    () => Object.fromEntries(settlements.map((s) => [s.id, s])),
    [settlements]
  );

  const chokepointsById = useMemo(
    () => Object.fromEntries(chokepoints.map((c) => [c.id, c])),
    [chokepoints]
  );

  const activeFactions = useMemo(() => {
    const present = new Set<FactionId>();
    settlements.forEach((s) => present.add(s.factionByEra[era]));
    chokepoints.forEach((c) => {
      const f = getChokepointFaction(c, era);
      if (f !== 'neutral') present.add(f);
    });
    const ordered = ERA_ACTIVE_FACTIONS[era].filter((fid) => present.has(fid));
    for (const fid of present) {
      if (!ordered.includes(fid)) ordered.push(fid);
    }
    return ordered;
  }, [settlements, chokepoints, era]);

  const effectiveFactionFilter: ChokepointFactionId | 'all' =
    factionFilter !== 'all' &&
    factionFilter !== 'neutral' &&
    !activeFactions.includes(factionFilter)
      ? 'all'
      : subTab === 'settlements' && factionFilter === 'neutral'
        ? 'all'
        : factionFilter;

  const filteredSettlements = useMemo(() => {
    const q = query.trim().toLowerCase();
    return settlements.filter((s) => {
      if (effectiveFactionFilter !== 'all' && s.factionByEra[era] !== effectiveFactionFilter) {
        return false;
      }
      if (!q) return true;
      const eraName = getSettlementDisplayName(s, era).toLowerCase();
      return (
        eraName.includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.modernRef.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q)
      );
    });
  }, [settlements, query, effectiveFactionFilter, era]);

  const filteredChokepoints = useMemo(() => {
    const q = query.trim().toLowerCase();
    return chokepoints.filter((c) => {
      if (effectiveFactionFilter !== 'all' && getChokepointFaction(c, era) !== effectiveFactionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.modernRef.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
      );
    });
  }, [chokepoints, query, effectiveFactionFilter, era]);

  const filteredRoutes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return routes.filter((r) => {
      const a = settlementsById[r.from] ?? chokepointsById[r.from];
      const b = settlementsById[r.to] ?? chokepointsById[r.to];
      if (!a || !b) return false;
      if (!q) return true;
      const aName = getGraphNodeDisplayName(r.from, settlementsById, chokepointsById, era);
      const bName = getGraphNodeDisplayName(r.to, settlementsById, chokepointsById, era);
      return (
        getRouteDisplayName(r, settlementsById, era, chokepointsById).toLowerCase().includes(q) ||
        aName.toLowerCase().includes(q) ||
        bName.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        b.name.toLowerCase().includes(q) ||
        (r.note || '').toLowerCase().includes(q)
      );
    });
  }, [routes, query, settlementsById, chokepointsById, era]);

  return (
    <div className="flex-1 h-full flex flex-col overflow-hidden bg-[#0B1117]">
      {/* Filter Toolbar */}
      <div className="px-6 py-3.5 border-b border-[#202B3A] bg-[#0E151E] flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-1 p-1 bg-[#090F16] border border-[#202B3A] rounded-md">
          {(
            [
              ['settlements', `城池 (${settlements.length})`],
              ['chokepoints', `关隘津渡 (${chokepoints.length})`],
              ['routes', `战略道路 (${routes.length})`],
            ] as [TableSubTab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3 py-1.5 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                subTab === key
                  ? 'bg-[#1D2A3A] text-[#F5D38E] font-medium'
                  : 'text-[#8B9BB0] hover:text-[#E6EDF3]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {(subTab === 'settlements' || subTab === 'chokepoints') && (
            <select
              value={effectiveFactionFilter}
              onChange={(e) => setFactionFilter(e.target.value as ChokepointFactionId | 'all')}
              className="px-2.5 py-1.5 text-xs bg-[#090F16] border border-[#243040] rounded text-[#CBD5E1] focus:outline-none focus:border-[#D99B26]"
            >
              <option value="all">全部诸侯势力</option>
              {subTab === 'chokepoints' && <option value="neutral">中立 / 无主</option>}
              {activeFactions.map((fid) => (
                <option key={fid} value={fid}>
                  {FACTIONS[fid].name}
                </option>
              ))}
            </select>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="检索古地名、今地参考或 ID..."
              className="pl-8 pr-3 py-1.5 w-60 text-xs bg-[#090F16] border border-[#243040] rounded text-[#E6EDF3] placeholder-[#586A80] focus:outline-none focus:border-[#D99B26]"
            />
          </div>
        </div>
      </div>

      {/* High-Density Data Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        <div className="border border-[#202B3A] rounded-md overflow-hidden bg-[#111822]">
          {subTab === 'settlements' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0E151E] border-b border-[#202B3A] text-[#8B9BB0]">
                  <th className="py-2.5 px-3.5 font-medium">城池名称</th>
                  <th className="py-2.5 px-3 font-medium">今地参考</th>
                  <th className="py-2.5 px-3 font-medium">归属</th>
                  <th className="py-2.5 px-3 font-medium text-right">经纬度</th>
                  <th className="py-2.5 px-3 font-medium text-right">DEM 海拔</th>
                  <th className="py-2.5 px-3 font-medium text-right">辐射权重</th>
                  <th className="py-2.5 px-3 font-medium text-right">辖区面积</th>
                  <th className="py-2.5 px-3 font-medium text-right">平原 / 山地</th>
                  <th className="py-2.5 px-3 font-medium text-right">邻接数</th>
                  <th className="py-2.5 px-3.5 font-medium text-right">定位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2432]">
                {filteredSettlements.map((st) => {
                  const stats = voronoi.statsById[st.id];
                  const faction = FACTIONS[st.factionByEra[era]];
                  const elev = sampleElevationAt(dem, st.lon, st.lat);
                  return (
                    <tr
                      key={st.id}
                      onClick={() => onJumpToSettlement(st.id)}
                      className="hover:bg-[#172231] transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-3.5 font-medium text-[#E6EDF3]">
                        {getSettlementDisplayName(st, era)}
                        {getSettlementDisplayName(st, era) !== st.name && (
                          <span className="ml-1.5 text-[11px] text-[#7D8FA6]">({st.name})</span>
                        )}
                        <span className="ml-2 font-mono text-[11px] text-[#586A80]">{st.id}</span>
                      </td>
                      <td className="py-2.5 px-3 text-[#94A3B8]">{st.modernRef}</td>
                      <td className="py-2.5 px-3 text-[#CBD5E1]">{faction.name}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#94A3B8]">
                        {st.lon.toFixed(2)}°E, {st.lat.toFixed(2)}°N
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {elev} m
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#E5A93B]">
                        {st.voronoiWeight.toFixed(2)}×
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {(stats?.areaKm2Approx ?? 0).toLocaleString()} km²
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#8B9BB0]">
                        {Math.round((stats?.terrainComposition.plain ?? 0) * 100)}% /{' '}
                        {Math.round((stats?.terrainComposition.mountain ?? 0) * 100)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {stats?.adjacencies.length ?? 0}
                      </td>
                      <td className="py-2.5 px-3.5 text-right">
                        <span className="inline-flex items-center gap-1 text-[#D99B26] hover:underline">
                          <MapPin className="w-3 h-3" />
                          <span>校准</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'chokepoints' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0E151E] border-b border-[#202B3A] text-[#8B9BB0]">
                  <th className="py-2.5 px-3.5 font-medium">关隘 / 津渡</th>
                  <th className="py-2.5 px-3 font-medium">归属</th>
                  <th className="py-2.5 px-3 font-medium">类型</th>
                  <th className="py-2.5 px-3 font-medium">规模</th>
                  <th className="py-2.5 px-3 font-medium">今地考据</th>
                  <th className="py-2.5 px-3 font-medium text-right">经纬度</th>
                  <th className="py-2.5 px-3 font-medium text-right">海拔</th>
                  <th className="py-2.5 px-3 font-medium">锁控通道</th>
                  <th className="py-2.5 px-3.5 font-medium text-right">定位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2432]">
                {filteredChokepoints.map((cp) => {
                  const elev = sampleElevationAt(dem, cp.lon, cp.lat);
                  const isFord = cp.kind === 'river_ford';
                  const cpFactionId = getChokepointFaction(cp, era);
                  const cpFaction = cpFactionId === 'neutral' ? null : FACTIONS[cpFactionId];
                  const connected = routes.filter((r) => r.from === cp.id || r.to === cp.id);
                  const locked = isFord ? getLockedWaterwaysForFord(cp, routes, routePaths) : [];
                  const combinedLabels: string[] = [];
                  if (connected.length > 0) {
                    combinedLabels.push(
                      connected
                        .map((r) => getRouteDisplayName(r, settlementsById, era, chokepointsById))
                        .join('、')
                    );
                  }
                  if (locked.length > 0) {
                    combinedLabels.push(
                      `锁控水路：${locked
                        .map((r) => getRouteDisplayName(r, settlementsById, era, chokepointsById))
                        .join('、')}`
                    );
                  }
                  const routeLabel = combinedLabels.length > 0 ? combinedLabels.join(' · ') : '未连线';
                  const tier: ChokepointTier = cp.tier ?? 'medium';
                  const tierLabel = tier === 'large' ? '大型' : tier === 'medium' ? '中型' : '小型';
                  const tierColor =
                    tier === 'large'
                      ? 'text-[#F5D38E]'
                      : tier === 'medium'
                        ? 'text-[#CBD5E1]'
                        : 'text-[#8B9BB0]';
                  return (
                    <tr
                      key={cp.id}
                      onClick={() => onJumpToChokepoint(cp.id)}
                      className="hover:bg-[#172231] transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-3.5 font-medium text-[#E6EDF3]">{cp.name}</td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{ backgroundColor: cpFaction ? cpFaction.color : '#64748B' }}
                          />
                          <span className={cpFaction ? 'text-[#CBD5E1]' : 'text-[#64748B]'}>
                            {cpFaction ? cpFaction.name : '中立'}
                          </span>
                        </span>
                      </td>
                      <td className={`py-2.5 px-3 ${isFord ? 'text-[#38BDF8]' : 'text-[#E07A5F]'}`}>
                        {isFord ? '津渡' : '关隘'}
                      </td>
                      <td className={`py-2.5 px-3 font-medium ${tierColor}`}>{tierLabel}</td>
                      <td className="py-2.5 px-3 text-[#94A3B8]">{cp.modernRef}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#94A3B8]">
                        {cp.lon.toFixed(2)}°E, {cp.lat.toFixed(2)}°N
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {elev} m
                      </td>
                      <td className="py-2.5 px-3 text-[#CBD5E1]">{routeLabel}</td>
                      <td className="py-2.5 px-3.5 text-right">
                        <span className="inline-flex items-center gap-1 text-[#D99B26]">
                          <MapPin className="w-3 h-3" />
                          <span>校准</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'routes' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0E151E] border-b border-[#202B3A] text-[#8B9BB0]">
                  <th className="py-2.5 px-3.5 font-medium">通道名称</th>
                  <th className="py-2.5 px-3 font-medium">起止节点</th>
                  <th className="py-2.5 px-3 font-medium">类型 / 依据</th>
                  <th className="py-2.5 px-3 font-medium">关联津渡 / 卡口</th>
                  <th className="py-2.5 px-3 font-medium text-right">测地距离</th>
                  <th className="py-2.5 px-3 font-medium text-right">通行指数 / 坡降</th>
                  <th className="py-2.5 px-3 font-medium text-right">最高海拔 / 落差</th>
                  <th className="py-2.5 px-3 font-medium">考据备注</th>
                  <th className="py-2.5 px-3.5 font-medium text-right">定位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2432]">
                {filteredRoutes.map((r) => {
                  const aName = getGraphNodeDisplayName(r.from, settlementsById, chokepointsById, era);
                  const bName = getGraphNodeDisplayName(r.to, settlementsById, chokepointsById, era);
                  const isWater = r.routeType === 'river_way';
                  const ws = isWater
                    ? computeWaterwaySliceMetrics(
                        r,
                        settlementsById,
                        chokepoints,
                        dem,
                        config,
                        routePaths[r.id],
                        era,
                        chokepointsById
                      )
                    : null;
                  const m = !isWater
                    ? computeRouteMetrics(
                        r,
                        settlementsById,
                        dem,
                        config,
                        routePaths[r.id],
                        chokepointsById
                      )
                    : null;
                  const routeName = getRouteDisplayName(r, settlementsById, era, chokepointsById);
                  const cpNames = isWater
                    ? (ws?.lockingFords ?? []).map((cp) => cp.name).join('、')
                    : [
                        chokepointsById[r.from]?.name,
                        chokepointsById[r.to]?.name,
                        ...r.chokepointIds.map((cid) => chokepointsById[cid]?.name),
                      ]
                        .filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx)
                        .join('、');
                  const waterRefNames = ws
                    ? [
                        ...ws.viaRivers.map((rv) => rv.name),
                        ...ws.viaMarshes.map((ms) => ms.name),
                      ].join('·')
                    : '';
                  return (
                    <tr
                      key={r.id}
                      onClick={() => onJumpToRoute(r.id)}
                      className="hover:bg-[#172231] transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-3.5 font-medium text-[#E6EDF3]">
                        <span className={isWater ? 'text-[#7DD3FC]' : 'text-[#E6EDF3]'}>
                          {routeName}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[#CBD5E1]">
                        {aName} ⇄ {bName}
                      </td>
                      <td className="py-2.5 px-3 text-[#94A3B8]">
                        <span>
                          {r.routeType === 'official_road'
                            ? '官道'
                            : r.routeType === 'mountain_trail'
                              ? '山道'
                              : '水路'}
                        </span>
                        <span className="mx-1 text-[#475569]">·</span>
                        <span
                          className={
                            r.nameSource === 'historical' ? 'text-[#E5A93B]' : 'text-[#7D8FA6]'
                          }
                        >
                          {r.nameSource === 'historical' ? '史籍专名' : '地理通名'}
                        </span>
                        {isWater && waterRefNames && (
                          <div className="text-[10px] text-[#64748B] truncate max-w-[160px] mt-0.5">
                            {waterRefNames}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[#E5A93B]">{cpNames || '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {isWater ? ws!.lengthKm : m!.distanceKm} km
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {isWater ? (
                          <span className="text-[#7DD3FC]">{ws!.avgGradientMPerKm} m/km</span>
                        ) : (
                          `${m!.traversalIndex.toFixed(2)}×`
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#94A3B8]">
                        {isWater ? (
                          <span>
                            {ws!.flowDirection === 'flat' ? '平水' : `降 ${ws!.elevationDropM} m`}
                            {ws!.bottleneckWidthMinM ? ` · 窄${ws!.bottleneckWidthMinM}m` : ''}
                          </span>
                        ) : (
                          `${m!.maxElevationM} m`
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[#7D8FA6]">{r.note || '—'}</td>
                      <td className="py-2.5 px-3.5 text-right">
                        <span className="inline-flex items-center gap-1 text-[#D99B26]">
                          <MapPin className="w-3 h-3" />
                          <span>查看</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
