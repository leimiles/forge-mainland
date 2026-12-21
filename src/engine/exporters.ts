import {
  FACTION_LIFESPAN_NOTES,
  GEO_REGION_DETAILS,
  getFactionEraProfile,
  HISTORICAL_AND_GEO_SOURCES,
} from '../data/factionEraProfiles';
import {
  CHINA_BOUNDS,
  ERA_ACTIVE_FACTIONS,
  ERA_METADATA,
  FACTIONS,
  GEO_REGIONS,
  getChokepointFaction,
  getMarshHydrology,
  getRiverHydrology,
  getRouteDisplayName,
  getSettlementDisplayName,
  getSettlementGeoRegionId,
  HISTORICAL_HYDRAULICS,
  inferGeoRegionFromLonLat,
  MARSH_ZONES,
  MOUNTAIN_RIDGES,
  RIVER_BASIN_LABELS,
  RIVER_TIER_LABELS,
  RIVERS,
} from '../data/warringStatesData';
import {
  Chokepoint,
  DEMGrid,
  EraId,
  FactionId,
  GeoRegionId,
  MarshZone,
  RouteEdge,
  Settlement,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';
import { gridToLonLat, sampleElevationAt } from './demGenerator';
import { build3DRasterManifestEntries } from './terrain3dExporters';
import {
  computeAllRoutePaths,
  computeMarshHydrologyMetrics,
  computeRiverHydrologyMetrics,
  computeRouteMetrics,
  computeRoutePath,
  computeWaterwaySliceMetrics,
  costToTrafficRgb,
  evaluateLandTraversalCost,
  getFordsLockingWaterway,
  getLockedWaterwaysForFord,
  getWaterbodyKindAtLonLat,
  sampleHDTraversalCostAt,
} from './voronoiEngine';

function toGamePos(lon: number, lat: number): [number, number] {
  const x = ((lon - CHINA_BOUNDS.lonMin) / (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin)) * 1000;
  const y = ((CHINA_BOUNDS.latMax - lat) / (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin)) * 800;
  return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

function sanitizeCsvField(val: string): string {
  return val.replace(/[\r\n;]+/g, ' ').trim();
}

/**
 * Return a closed RFC 7946 GeoJSON polygon ring directly from MarshZone's shoreline vertices
 */
function marshToPolygonRing(marsh: MarshZone): [number, number][] {
  const ring: [number, number][] = marsh.polygon.map(([lon, lat]) => [
    Number(lon.toFixed(4)),
    Number(lat.toFixed(4)),
  ]);
  if (ring.length > 0) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
  }
  return ring;
}

/**
 * Sample per-segment traversal cost along a land route polyline (one value per consecutive segment)
 */
function computeLandRouteSegmentCosts(
  pathCoords: [number, number][],
  dem: DEMGrid,
  config: VoronoiConfig
): { segmentCosts: number[]; avgSegmentCost: number } {
  if (pathCoords.length < 2) {
    return { segmentCosts: [], avgSegmentCost: 1.0 };
  }

  const segmentCosts: number[] = [];
  let sum = 0;

  for (let i = 0; i < pathCoords.length - 1; i++) {
    const [lon1, lat1] = pathCoords[i];
    const [lon2, lat2] = pathCoords[i + 1];
    const midLon = (lon1 + lon2) * 0.5;
    const midLat = (lat1 + lat2) * 0.5;
    const sample = sampleHDTraversalCostAt(dem, config, midLon, midLat, {
      includeRiverCrossingPenalty: true,
      riverPenaltyScale: 0.45,
    });
    const c = Number(Math.min(12, Math.max(1, sample.cost)).toFixed(2));
    segmentCosts.push(c);
    sum += c;
  }

  const avgSegmentCost = Number((sum / Math.max(1, segmentCosts.length)).toFixed(2));
  return { segmentCosts, avgSegmentCost };
}

function isRouteActiveInEra(route: RouteEdge, era: EraId): boolean {
  return !route.activeEras || route.activeEras.includes(era);
}

function getActiveNaturalFeatures(usePaleoGeography: boolean, era?: EraId) {
  const rivers = RIVERS.filter((r) => {
    if (r.paleoOnly && !usePaleoGeography) return false;
    if (r.modernOnly && usePaleoGeography) return false;
    if (era && r.activeEras && !r.activeEras.includes(era)) return false;
    return true;
  });
  const marshes = MARSH_ZONES.filter((m) => !m.paleoOnly || usePaleoGeography);
  const mountainRidges = MOUNTAIN_RIDGES;
  return { rivers, marshes, mountainRidges };
}

export interface GeoRegionAggregate {
  id: GeoRegionId;
  name: string;
  color: string;
  summary: string;
  boundaries: string;
  watershed: string;
  key_passes: string[];
  strategic_role: string;
  settlement_ids: string[];
  settlement_names: string[];
  settlement_count: number;
  area_km2_approx: number;
  avg_elevation_m: number;
  terrain_composition: {
    plain: number;
    hill: number;
    mountain: number;
    water: number;
  };
  derived_metrics: {
    farming_suitability: number;
    cavalry_suitability: number;
    defense_ruggedness: number;
    avg_tri_m: number;
    navigable_river_km: number;
    river_density_per_1000km2: number;
    coastline_km: number;
    is_coastal: boolean;
  };
  internal_route_ids: string[];
  cross_region_route_ids: string[];
}

export interface EraFactionAggregate {
  id: FactionId;
  name: string;
  short_name: string;
  color: string;
  stroke_color: string;
  profile: {
    ruler: string;
    capital: string;
    geo_base: string;
    status: string;
    summary: string;
    key_events: string[];
    sources: string;
  } | null;
  lifespan_note: string;
  settlement_ids: string[];
  settlement_names: string[];
  settlement_count: number;
  area_km2_approx: number;
  area_share_pct: number;
  terrain_composition: {
    plain: number;
    hill: number;
    mountain: number;
    water: number;
  };
  geo_region_ids: GeoRegionId[];
  neighbor_faction_ids: FactionId[];
}

export function buildGeoRegionAggregates(
  settlements: Settlement[],
  routes: RouteEdge[],
  voronoi: VoronoiResult,
  chokepoints?: Chokepoint[]
): GeoRegionAggregate[] {
  const regionIds = Object.keys(GEO_REGIONS) as GeoRegionId[];
  const settlementRegionMap = new Map<string, GeoRegionId>();
  const nodeRegionMap = new Map<string, GeoRegionId>();
  for (const s of settlements) {
    const rid = getSettlementGeoRegionId(s);
    settlementRegionMap.set(s.id, rid);
    nodeRegionMap.set(s.id, rid);
  }
  if (chokepoints) {
    for (const c of chokepoints) {
      nodeRegionMap.set(c.id, inferGeoRegionFromLonLat(c.lon, c.lat));
    }
  }

  return regionIds.map((regionId) => {
    const info = GEO_REGIONS[regionId];
    const detail = GEO_REGION_DETAILS[regionId];
    const members = settlements.filter((s) => settlementRegionMap.get(s.id) === regionId);

    let totalArea = 0;
    let weightedElev = 0;
    let wPlain = 0;
    let wHill = 0;
    let wMountain = 0;
    let wWater = 0;
    let wFarm = 0;
    let wCav = 0;
    let wDef = 0;
    let wTri = 0;
    let totalRiverKm = 0;
    let totalCoastKm = 0;

    for (const s of members) {
      const st = voronoi.statsById[s.id];
      const area = st?.areaKm2Approx ?? 0;
      totalArea += area;
      weightedElev += (st?.avgElevationM ?? 0) * area;
      if (st?.terrainComposition) {
        wPlain += st.terrainComposition.plain * area;
        wHill += st.terrainComposition.hill * area;
        wMountain += st.terrainComposition.mountain * area;
        wWater += st.terrainComposition.water * area;
      }
      if (st?.derivedMetrics) {
        wFarm += st.derivedMetrics.farmingSuitability * area;
        wCav += st.derivedMetrics.cavalrySuitability * area;
        wDef += st.derivedMetrics.defenseRuggedness * area;
        wTri += st.derivedMetrics.avgTriM * area;
        totalRiverKm += st.derivedMetrics.navigableRiverKm;
        totalCoastKm += st.derivedMetrics.coastlineKm;
      }
    }

    const denom = Math.max(1, totalArea);
    const internalRoutes: string[] = [];
    const crossRoutes: string[] = [];

    for (const r of routes) {
      const rf = nodeRegionMap.get(r.from);
      const rt = nodeRegionMap.get(r.to);
      if (!rf || !rt) continue;
      if (rf === regionId && rt === regionId) {
        internalRoutes.push(r.id);
      } else if (rf === regionId || rt === regionId) {
        crossRoutes.push(r.id);
      }
    }

    return {
      id: regionId,
      name: info.name,
      color: info.color,
      summary: info.summary,
      boundaries: detail.boundaries,
      watershed: detail.watershed,
      key_passes: detail.keyPasses,
      strategic_role: detail.strategicRole,
      settlement_ids: members.map((m) => m.id),
      settlement_names: members.map((m) => m.name),
      settlement_count: members.length,
      area_km2_approx: Math.round(totalArea),
      avg_elevation_m: totalArea > 0 ? Math.round(weightedElev / denom) : 0,
      terrain_composition: {
        plain: Number((wPlain / denom).toFixed(2)),
        hill: Number((wHill / denom).toFixed(2)),
        mountain: Number((wMountain / denom).toFixed(2)),
        water: Number((wWater / denom).toFixed(2)),
      },
      derived_metrics: {
        farming_suitability: totalArea > 0 ? Math.round(wFarm / denom) : 0,
        cavalry_suitability: totalArea > 0 ? Math.round(wCav / denom) : 0,
        defense_ruggedness: totalArea > 0 ? Math.round(wDef / denom) : 0,
        avg_tri_m: totalArea > 0 ? Math.round(wTri / denom) : 0,
        navigable_river_km: Math.round(totalRiverKm),
        river_density_per_1000km2: Number(((totalRiverKm / denom) * 1000).toFixed(1)),
        coastline_km: Math.round(totalCoastKm),
        is_coastal: totalCoastKm >= 15,
      },
      internal_route_ids: internalRoutes,
      cross_region_route_ids: crossRoutes,
    };
  });
}

export function buildEraFactionAggregates(
  settlements: Settlement[],
  voronoi: VoronoiResult,
  era: EraId
): EraFactionAggregate[] {
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const totalMapArea = Object.values(voronoi.statsById).reduce(
    (sum, st) => sum + st.areaKm2Approx,
    0
  );

  // Include all historically extant factions for this era + any custom-assigned faction on the map
  const orderedIds: FactionId[] = [...ERA_ACTIVE_FACTIONS[era]];
  for (const s of settlements) {
    const fid = s.factionByEra[era];
    if (!orderedIds.includes(fid)) orderedIds.push(fid);
  }

  return orderedIds.map((fid) => {
    const info = FACTIONS[fid];
    const prof = getFactionEraProfile(era, fid);
    const members = settlements.filter((s) => s.factionByEra[era] === fid);

    let totalArea = 0;
    let wPlain = 0;
    let wHill = 0;
    let wMountain = 0;
    let wWater = 0;
    const regionCounts = new Map<GeoRegionId, number>();
    const neighborSet = new Set<FactionId>();

    for (const s of members) {
      const rid = getSettlementGeoRegionId(s);
      regionCounts.set(rid, (regionCounts.get(rid) || 0) + 1);
      const st = voronoi.statsById[s.id];
      if (!st) continue;
      const area = st.areaKm2Approx;
      totalArea += area;
      wPlain += st.terrainComposition.plain * area;
      wHill += st.terrainComposition.hill * area;
      wMountain += st.terrainComposition.mountain * area;
      wWater += st.terrainComposition.water * area;

      for (const adj of st.adjacencies) {
        const nb = settlementsById[adj.neighborId];
        if (!nb) continue;
        const nbFid = nb.factionByEra[era];
        if (nbFid !== fid) neighborSet.add(nbFid);
      }
    }

    const denom = Math.max(1, totalArea);
    const geoRegionIds = Array.from(regionCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([rid]) => rid);

    return {
      id: fid,
      name: info.name,
      short_name: info.shortName,
      color: info.color,
      stroke_color: info.strokeColor,
      profile: prof
        ? {
            ruler: prof.ruler,
            capital: prof.capital,
            geo_base: prof.geoBase,
            status: prof.status,
            summary: prof.summary,
            key_events: prof.keyEvents,
            sources: prof.sources,
          }
        : null,
      lifespan_note: FACTION_LIFESPAN_NOTES[fid],
      settlement_ids: members.map((m) => m.id),
      settlement_names: members.map((m) => m.name),
      settlement_count: members.length,
      area_km2_approx: Math.round(totalArea),
      area_share_pct: totalMapArea > 0 ? Number(((totalArea / totalMapArea) * 100).toFixed(1)) : 0,
      terrain_composition: {
        plain: Number((wPlain / denom).toFixed(2)),
        hill: Number((wHill / denom).toFixed(2)),
        mountain: Number((wMountain / denom).toFixed(2)),
        water: Number((wWater / denom).toFixed(2)),
      },
      geo_region_ids: geoRegionIds,
      neighbor_faction_ids: Array.from(neighborSet),
    };
  });
}

/**
 * 1. Complete Standard GeoJSON FeatureCollection
 * Includes settlements, chokepoints, dual-channel routes (with per-segment traversal costs),
 * Voronoi territories, rivers, historical marshes, mountain ridges, and 12 macro-region metadata.
 */
export function buildMasterGeoJSON(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig,
  precomputedRoutePaths?: Record<string, [number, number][]>
) {
  const activeRoutes = routes.filter((r) => isRouteActiveInEra(r, era));
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const chokepointsById = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
  const { rivers, marshes, mountainRidges } = getActiveNaturalFeatures(
    config.usePaleoGeography,
    era
  );
  const geoRegions = buildGeoRegionAggregates(settlements, activeRoutes, voronoi, chokepoints);
  const eraFactions = buildEraFactionAggregates(settlements, voronoi, era);

  const settlementFeatures = settlements.map((s) => {
    const elev = sampleElevationAt(dem, s.lon, s.lat);
    const regionId = getSettlementGeoRegionId(s);
    return {
      type: 'Feature',
      id: s.id,
      geometry: {
        type: 'Point',
        coordinates: [Number(s.lon.toFixed(4)), Number(s.lat.toFixed(4)), elev],
      },
      properties: {
        feature_type: 'settlement',
        scale_level: s.scaleLevel ?? 1,
        name: getSettlementDisplayName(s, era),
        base_name: s.name,
        name_by_era: s.nameByEra ?? null,
        modern_ref: s.modernRef,
        tier: s.tier,
        faction_active: s.factionByEra[era],
        faction_history: s.factionByEra,
        geo_region_id: regionId,
        geo_region_name: GEO_REGIONS[regionId].name,
        voronoi_weight: s.voronoiWeight,
        game_pos: toGamePos(s.lon, s.lat),
        province_rgb: s.provinceRgb,
        territory_id: `terr_${s.id.replace(/^city_/, '')}`,
        note: s.note || '',
      },
    };
  });

  const allRoutePaths =
    precomputedRoutePaths ?? computeAllRoutePaths(activeRoutes, settlements, chokepoints, dem, config);

  const chokepointFeatures = chokepoints.map((c) => {
    const elev = sampleElevationAt(dem, c.lon, c.lat);
    const isFord = c.kind === 'river_ford';
    const cpFactionId = getChokepointFaction(c, era);
    const cpFactionName = cpFactionId === 'neutral' ? '中立 / 无主' : FACTIONS[cpFactionId].name;
    const lockedWaterwayIds = isFord
      ? getLockedWaterwaysForFord(c, activeRoutes, allRoutePaths).map((r) => r.id)
      : [];
    return {
      type: 'Feature',
      id: c.id,
      geometry: {
        type: 'Point',
        coordinates: [Number(c.lon.toFixed(4)), Number(c.lat.toFixed(4)), elev],
      },
      properties: {
        feature_type: 'chokepoint',
        scale_level: c.scaleLevel ?? 1,
        tier: c.tier ?? 'medium',
        kind: c.kind,
        name: c.name,
        modern_ref: c.modernRef,
        faction_id: cpFactionId,
        faction_name: cpFactionName,
        faction_by_era: c.factionByEra ?? {
          pingwang_dongqian: 'neutral',
          sanjia_fenjin: 'neutral',
          zhanguo_qixiong: 'neutral',
        },
        controls_route_id: isFord ? null : c.controlsRouteId || null,
        connected_route_ids: activeRoutes
          .filter((r) => r.from === c.id || r.to === c.id)
          .map((r) => r.id),
        locked_waterways: lockedWaterwayIds,
        game_pos: toGamePos(c.lon, c.lat),
        note: c.note || '',
      },
    };
  });

  const resolveNodeKind = (id: string): 'settlement' | 'mountain_pass' | 'river_ford' =>
    settlementsById[id] ? 'settlement' : chokepointsById[id].kind;

  const routeFeatures = activeRoutes
    .filter(
      (r) =>
        (Boolean(settlementsById[r.from]) || Boolean(chokepointsById[r.from])) &&
        (Boolean(settlementsById[r.to]) || Boolean(chokepointsById[r.to]))
    )
    .map((r) => {
      const pathCoords =
        allRoutePaths[r.id] || computeRoutePath(r, settlementsById, chokepointsById, dem, config);

      if (r.routeType === 'river_way') {
        const ws = computeWaterwaySliceMetrics(
          r,
          settlementsById,
          chokepoints,
          dem,
          config,
          pathCoords,
          era,
          chokepointsById
        );
        const lockingFordIds = ws.lockingFords.map((cp) => cp.id);
        return {
          type: 'Feature',
          id: r.id,
          geometry: {
            type: 'LineString',
            coordinates: pathCoords,
          },
          properties: {
            feature_type: 'route',
            scale_level: r.scaleLevel ?? 1,
            name: getRouteDisplayName(r, settlementsById, era, chokepointsById),
            name_source: r.nameSource || 'geographic',
            channel: 'waterway',
            from: r.from,
            to: r.to,
            from_node_type: resolveNodeKind(r.from),
            to_node_type: resolveNodeKind(r.to),
            route_type: r.routeType,
            active_eras: r.activeEras ?? null,
            via_rivers: ws.viaRivers.map((rv) => rv.id),
            via_marshes: ws.viaMarshes.map((ms) => ms.id),
            locking_fords: lockingFordIds,
            via_chokepoints: lockingFordIds,
            distance_km: ws.lengthKm,
            flow_direction: ws.flowDirection,
            downstream_from: ws.downstreamFromId,
            downstream_to: ws.downstreamToId,
            from_elev_m: ws.fromElevM,
            to_elev_m: ws.toElevM,
            elevation_drop_m: ws.elevationDropM,
            avg_gradient_m_per_km: ws.avgGradientMPerKm,
            max_gradient_m_per_km: ws.maxGradientMPerKm,
            slope_breakdown: ws.slopeBreakdown,
            bottleneck_width_min_m: ws.bottleneckWidthMinM,
            bottleneck_width_max_m: ws.bottleneckWidthMaxM,
            bottleneck_river_id: ws.bottleneckRiverId,
            bottleneck_river_tier: ws.bottleneckRiverTier,
            has_canal_segment: ws.hasCanalSegment,
            has_lake_segment: ws.hasLakeSegment,
            note: r.note || '',
          },
        };
      }

      const metrics = computeRouteMetrics(
        r,
        settlementsById,
        dem,
        config,
        pathCoords,
        chokepointsById
      );
      const { segmentCosts, avgSegmentCost } = computeLandRouteSegmentCosts(pathCoords, dem, config);

      return {
        type: 'Feature',
        id: r.id,
        geometry: {
          type: 'LineString',
          coordinates: pathCoords,
        },
        properties: {
          feature_type: 'route',
          scale_level: r.scaleLevel ?? 1,
          name: getRouteDisplayName(r, settlementsById, era, chokepointsById),
          name_source: r.nameSource || 'geographic',
          channel: 'land',
          from: r.from,
          to: r.to,
          from_node_type: resolveNodeKind(r.from),
          to_node_type: resolveNodeKind(r.to),
          route_type: r.routeType,
          active_eras: r.activeEras ?? null,
          via_chokepoints: r.chokepointIds,
          distance_km: metrics.distanceKm,
          traversal_index: metrics.traversalIndex,
          effective_cost_km: metrics.effectiveCostKm,
          max_elevation_m: metrics.maxElevationM,
          avg_segment_cost: avgSegmentCost,
          max_segment_cost: metrics.maxSegmentCost,
          difficulty_breakdown: metrics.difficultyBreakdown,
          segment_costs: segmentCosts,
          crosses_mountain: metrics.crossesMountain,
          crosses_river: metrics.crossesRiver,
          note: r.note || '',
        },
      };
    });

  const territoryFeatures = settlements.map((s) => {
    const stats = voronoi.statsById[s.id];
    const regionId = getSettlementGeoRegionId(s);
    return {
      type: 'Feature',
      id: `terr_${s.id.replace(/^city_/, '')}`,
      geometry: {
        type: 'Polygon',
        coordinates: stats && stats.polygonCoords.length >= 4 ? [stats.polygonCoords] : [],
      },
      properties: {
        feature_type: 'territory',
        scale_level: s.scaleLevel ?? 1,
        settlement_id: s.id,
        settlement_name: getSettlementDisplayName(s, era),
        faction_active: s.factionByEra[era],
        geo_region_id: regionId,
        geo_region_name: GEO_REGIONS[regionId].name,
        generation_method: config.mode,
        area_km2_approx: stats?.areaKm2Approx ?? 0,
        total_voronoi_area_km2: stats?.totalVoronoiAreaKm2 ?? stats?.areaKm2Approx ?? 0,
        avg_elevation_m: stats?.avgElevationM ?? 0,
        max_elevation_m: stats?.maxElevationM ?? 0,
        terrain_composition: stats?.terrainComposition ?? { plain: 0, hill: 0, mountain: 0, water: 0 },
        derived_metrics: stats?.derivedMetrics
          ? {
              farming_suitability: stats.derivedMetrics.farmingSuitability,
              cavalry_suitability: stats.derivedMetrics.cavalrySuitability,
              defense_ruggedness: stats.derivedMetrics.defenseRuggedness,
              avg_tri_m: stats.derivedMetrics.avgTriM,
              navigable_river_km: stats.derivedMetrics.navigableRiverKm,
              river_density_per_1000km2: stats.derivedMetrics.riverDensityPer1000Km2,
              coastline_km: stats.derivedMetrics.coastlineKm,
              is_coastal: stats.derivedMetrics.isCoastal,
            }
          : null,
        adjacency: (stats?.adjacencies ?? []).map((adj) => ({
          neighbor_settlement_id: adj.neighborId,
          border_type: adj.borderType,
          passable_directly: adj.passableWithoutChokepoint,
          linked_route_id: adj.linkedRouteId || null,
          via_chokepoint_id: adj.viaChokepointId || null,
          linked_water_route_id: adj.linkedWaterRouteId || null,
        })),
      },
    };
  });

  const riverFeatures = rivers.map((rv) => {
    const hydro = getRiverHydrology(rv);
    const hm = computeRiverHydrologyMetrics(
      rv,
      dem,
      voronoi,
      settlements,
      chokepoints,
      activeRoutes,
      allRoutePaths
    );
    return {
      type: 'Feature',
      id: rv.id,
      geometry: {
        type: 'LineString',
        coordinates: rv.points.map(([lo, la]) => [Number(lo.toFixed(4)), Number(la.toFixed(4))]),
      },
      properties: {
        feature_type: 'river',
        name: rv.name,
        river_tier: hydro.riverTier,
        river_tier_label: RIVER_TIER_LABELS[hydro.riverTier],
        basin: hydro.basin,
        basin_label: RIVER_BASIN_LABELS[hydro.basin],
        active_eras: rv.activeEras ?? null,
        length_km: hm.lengthKm,
        high_elev_m: hm.highElevM,
        low_elev_m: hm.lowElevM,
        elevation_drop_m: hm.elevationDropM,
        avg_gradient_m_per_km: hm.avgGradientMPerKm,
        max_gradient_m_per_km: hm.maxGradientMPerKm,
        estimated_width_min_m: hm.minWidthM,
        estimated_width_max_m: hm.maxWidthM,
        wide_channel_km: hm.wideKm,
        suitable_ford_km: hm.suitableFordKm,
        slope_breakdown: hm.slopeBreakdown,
        reaches: hm.reaches.map((rc) => ({
          index: rc.index,
          start_km: rc.startKm,
          end_km: rc.endKm,
          length_km: rc.lengthKm,
          start_elev_m: rc.startElevM,
          end_elev_m: rc.endElevM,
          elevation_drop_m: rc.dropM,
          avg_gradient_m_per_km: rc.avgGradientMPerKm,
          slope_band: rc.slopeBand,
        })),
        nearby_fords: hm.nearbyFords.map((cp) => cp.id),
        paleo_only: Boolean(rv.paleoOnly),
        modern_only: Boolean(rv.modernOnly),
        note: hydro.note,
      },
    };
  });

  const marshFeatures = marshes.map((m) => {
    const hydro = getMarshHydrology(m);
    const mm = computeMarshHydrologyMetrics(m, dem, voronoi, settlements, chokepoints);
    return {
      type: 'Feature',
      id: m.id,
      geometry: {
        type: 'Polygon',
        coordinates: [marshToPolygonRing(m)],
      },
      properties: {
        feature_type: 'marsh',
        water_kind: m.kind,
        name: m.name,
        basin: hydro.basin,
        basin_label: RIVER_BASIN_LABELS[hydro.basin],
        area_km2: mm.areaKm2,
        perimeter_km: mm.perimeterKm,
        paleo_only: m.paleoOnly,
        center: [Number(m.lon.toFixed(4)), Number(m.lat.toFixed(4))],
        note: hydro.note,
      },
    };
  });

  const mountainFeatures = mountainRidges.map((mt) => ({
    type: 'Feature',
    id: mt.id,
    geometry: {
      type: 'LineString',
      coordinates: mt.points.map(([lo, la]) => [Number(lo.toFixed(4)), Number(la.toFixed(4))]),
    },
    properties: {
      feature_type: 'mountain_ridge',
      name: mt.name,
      width_km: mt.widthKm,
      barrier_strength: mt.barrierStrength,
    },
  }));

  const hydraulicFeatures = HISTORICAL_HYDRAULICS.filter((h) => h.activeEras.includes(era)).map((h) => ({
    type: 'Feature',
    id: h.id,
    geometry: {
      type: 'Point',
      coordinates: [Number(h.lon.toFixed(4)), Number(h.lat.toFixed(4))],
    },
    properties: {
      feature_type: 'hydraulic_project',
      name: h.name,
      short_label: h.shortLabel,
      built_period: h.builtPeriod,
      builder: h.builder,
      note: h.note,
    },
  }));

  return {
    type: 'FeatureCollection',
    metadata: {
      project: 'Spring_Autumn_Warring_States_SLG',
      schema_version: '2.3',
      era_id: era,
      era_label: `${ERA_METADATA[era].label} (${ERA_METADATA[era].year})`,
      era_summary: ERA_METADATA[era].summary,
      crs: 'EPSG:4326',
      bounds: CHINA_BOUNDS,
      dem_resolution: {
        hd_width: dem.hdVisual?.width ?? dem.width,
        hd_height: dem.hdVisual?.height ?? dem.height,
        voronoi_width: dem.width,
        voronoi_height: dem.height,
        source: dem.sourceLabel || 'SRTM + GMTED2010',
      },
      terrain_classification: {
        standard: 'Hammond_USGS_CAS_LocalRelief_9km',
        plain_relief_lt_m: 85,
        hill_relief_m: [85, 300],
        mountain_relief_gt_m: 300,
        alpine_wasteland_excl_m: 2800,
        area_projection: 'cosine_latitude_geodesic',
      },
      routing_rules: {
        unified_node_types: ['settlement', 'mountain_pass', 'river_ford'],
        wide_river_ford_threshold_m: 180,
        open_lake_land_passable: false,
        marsh_land_barrier: 'high_impedance',
        era_scoped_canals: true,
        waterway_hydrology_model: 'single_source_river_marsh_slice',
      },
      data_sources_and_methodology: HISTORICAL_AND_GEO_SOURCES,
      voronoi_config: config,
      factions: eraFactions,
      geo_regions: geoRegions,
      counts: {
        settlements: settlementFeatures.length,
        chokepoints: chokepointFeatures.length,
        routes: routeFeatures.length,
        territories: territoryFeatures.length,
        rivers: riverFeatures.length,
        marshes: marshFeatures.length,
        mountain_ridges: mountainFeatures.length,
        hydraulic_projects: hydraulicFeatures.length,
        active_factions: eraFactions.length,
        geo_regions: geoRegions.length,
      },
    },
    features: [
      ...settlementFeatures,
      ...chokepointFeatures,
      ...routeFeatures,
      ...territoryFeatures,
      ...riverFeatures,
      ...marshFeatures,
      ...mountainFeatures,
      ...hydraulicFeatures,
    ],
  };
}

interface LonLatBox {
  lonMin: number;
  lonMax: number;
  latMin: number;
  latMax: number;
}

function pointInBox(lon: number, lat: number, box: LonLatBox): boolean {
  return lon >= box.lonMin && lon <= box.lonMax && lat >= box.latMin && lat <= box.latMax;
}

function coordsIntersectBox(coords: [number, number][], box: LonLatBox): boolean {
  if (coords.length === 0) return false;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    if (pointInBox(lon, lat, box)) return true;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  // Quick bounding-box overlap check for long segments passing directly across the region
  if (maxLon < box.lonMin || minLon > box.lonMax || maxLat < box.latMin || minLat > box.latMax) {
    return false;
  }
  // Sample midpoints of segments spanning the region box
  for (let i = 0; i < coords.length - 1; i++) {
    const [x0, y0] = coords[i];
    const [x1, y1] = coords[i + 1];
    const segMinX = Math.min(x0, x1);
    const segMaxX = Math.max(x0, x1);
    const segMinY = Math.min(y0, y1);
    const segMaxY = Math.max(y0, y1);
    if (segMaxX < box.lonMin || segMinX > box.lonMax || segMaxY < box.latMin || segMinY > box.latMax) {
      continue;
    }
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.25));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (pointInBox(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, box)) return true;
    }
  }
  return false;
}

/**
 * 1b. Self-contained Single Geographic Macro-Region GeoJSON FeatureCollection
 * Spatial scope is strictly anchored to the fixed physical macro-region (invariant across eras),
 * while settlement/chokepoint active attributes reflect the current era alongside full 3-era history.
 */
export function buildGeoRegionGeoJSON(
  regionId: GeoRegionId,
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig,
  precomputedRoutePaths?: Record<string, [number, number][]>
) {
  const master = buildMasterGeoJSON(
    settlements,
    chokepoints,
    routes,
    dem,
    voronoi,
    era,
    config,
    precomputedRoutePaths
  );

  const regionSettlementIds = new Set(
    settlements.filter((s) => getSettlementGeoRegionId(s) === regionId).map((s) => s.id)
  );
  const regionFactionIds = new Set(
    settlements
      .filter((s) => regionSettlementIds.has(s.id))
      .map((s) => s.factionByEra[era])
  );

  // Compute exact geographic bounding box from regional settlements + Voronoi territory polygons
  let lonMin = Infinity;
  let lonMax = -Infinity;
  let latMin = Infinity;
  let latMax = -Infinity;
  const expandBox = (lon: number, lat: number) => {
    if (lon < lonMin) lonMin = lon;
    if (lon > lonMax) lonMax = lon;
    if (lat < latMin) latMin = lat;
    if (lat > latMax) latMax = lat;
  };

  for (const s of settlements) {
    if (!regionSettlementIds.has(s.id)) continue;
    expandBox(s.lon, s.lat);
    const poly = voronoi.statsById[s.id]?.polygonCoords;
    if (poly) {
      for (const [lo, la] of poly) expandBox(lo, la);
    }
  }

  const pad = 0.35;
  const regionBounds: LonLatBox =
    Number.isFinite(lonMin) && Number.isFinite(latMin)
      ? {
          lonMin: Number(Math.max(CHINA_BOUNDS.lonMin, lonMin - pad).toFixed(4)),
          lonMax: Number(Math.min(CHINA_BOUNDS.lonMax, lonMax + pad).toFixed(4)),
          latMin: Number(Math.max(CHINA_BOUNDS.latMin, latMin - pad).toFixed(4)),
          latMax: Number(Math.min(CHINA_BOUNDS.latMax, latMax + pad).toFixed(4)),
        }
      : { ...CHINA_BOUNDS };

  // Collect regional settlements & territories
  const settlementFeatures = master.features.filter(
    (f) => f.properties.feature_type === 'settlement' && regionSettlementIds.has(String(f.id))
  );
  const territoryFeatures = master.features.filter(
    (f) =>
      f.properties.feature_type === 'territory' &&
      'settlement_id' in f.properties &&
      regionSettlementIds.has(String(f.properties.settlement_id))
  );

  // Determine which chokepoints spatially belong to this region (by Voronoi cell / inferred region)
  const isChokepointInRegion = (lon: number, lat: number): boolean => {
    const gx = Math.max(
      0,
      Math.min(
        voronoi.width - 1,
        Math.round(
          ((lon - dem.bounds.lonMin) / (dem.bounds.lonMax - dem.bounds.lonMin)) * (voronoi.width - 1)
        )
      )
    );
    const gy = Math.max(
      0,
      Math.min(
        voronoi.height - 1,
        Math.round(
          ((dem.bounds.latMax - lat) / (dem.bounds.latMax - dem.bounds.latMin)) * (voronoi.height - 1)
        )
      )
    );
    const ownerIdx = voronoi.ownerIndex[gy * voronoi.width + gx];
    if (ownerIdx >= 0 && settlements[ownerIdx]) {
      return regionSettlementIds.has(settlements[ownerIdx].id);
    }
    return inferGeoRegionFromLonLat(lon, lat) === regionId;
  };

  const regionNodeIds = new Set<string>(regionSettlementIds);
  for (const c of chokepoints) {
    if (isChokepointInRegion(c.lon, c.lat)) {
      regionNodeIds.add(c.id);
    }
  }

  // Collect regional internal routes + cross-region gateway routes (tagged with region_relation)
  const includedRouteIds = new Set<string>();
  const routeReferencedChokepointIds = new Set<string>();
  const routeReferencedRiverIds = new Set<string>();
  const routeReferencedMarshIds = new Set<string>();
  let internalRouteCount = 0;
  let crossRegionRouteCount = 0;

  const routeFeatures = master.features
    .filter((f) => {
      if (f.properties.feature_type !== 'route') return false;
      const p = f.properties as { from: string; to: string };
      return regionNodeIds.has(p.from) || regionNodeIds.has(p.to);
    })
    .map((f) => {
      const p = f.properties as {
        from: string;
        to: string;
        via_chokepoints?: string[];
        via_rivers?: string[];
        via_marshes?: string[];
      };
      const fromIn = regionNodeIds.has(p.from);
      const toIn = regionNodeIds.has(p.to);
      const relation = fromIn && toIn ? 'internal' : 'cross_region';
      if (relation === 'internal') internalRouteCount++;
      else crossRegionRouteCount++;
      includedRouteIds.add(String(f.id));
      routeReferencedChokepointIds.add(p.from);
      routeReferencedChokepointIds.add(p.to);
      if (Array.isArray(p.via_chokepoints)) {
        for (const cid of p.via_chokepoints) routeReferencedChokepointIds.add(cid);
      }
      if (Array.isArray(p.via_rivers)) {
        for (const rid of p.via_rivers) routeReferencedRiverIds.add(rid);
      }
      if (Array.isArray(p.via_marshes)) {
        for (const mid of p.via_marshes) routeReferencedMarshIds.add(mid);
      }
      return {
        ...f,
        properties: {
          ...f.properties,
          region_relation: relation,
          external_endpoint_id: relation === 'cross_region' ? (fromIn ? p.to : p.from) : null,
        },
      };
    });

  const chokepointFeatures = master.features.filter((f) => {
    if (f.properties.feature_type !== 'chokepoint') return false;
    const id = String(f.id);
    const p = f.properties as {
      controls_route_id?: string | null;
      locked_waterways?: string[];
    };
    if (regionNodeIds.has(id) || routeReferencedChokepointIds.has(id)) return true;
    if (p.controls_route_id && includedRouteIds.has(p.controls_route_id)) return true;
    if (Array.isArray(p.locked_waterways) && p.locked_waterways.some((rid) => includedRouteIds.has(rid))) {
      return true;
    }
    return false;
  });

  // Build an exact regional pixel mask from Voronoi territories (dilated by 2 cells so border rivers/ridges stay included)
  const vW = voronoi.width;
  const vH = voronoi.height;
  const baseMask = new Uint8Array(vW * vH);
  for (let i = 0; i < voronoi.ownerIndex.length; i++) {
    const o = voronoi.ownerIndex[i];
    if (o >= 0 && settlements[o] && regionSettlementIds.has(settlements[o].id)) {
      baseMask[i] = 1;
    }
  }
  const dilatedMask = new Uint8Array(vW * vH);
  const dilateR = 2;
  for (let y = 0; y < vH; y++) {
    for (let x = 0; x < vW; x++) {
      if (!baseMask[y * vW + x]) continue;
      const y0 = Math.max(0, y - dilateR);
      const y1 = Math.min(vH - 1, y + dilateR);
      const x0 = Math.max(0, x - dilateR);
      const x1 = Math.min(vW - 1, x + dilateR);
      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * vW;
        for (let nx = x0; nx <= x1; nx++) {
          dilatedMask[row + nx] = 1;
        }
      }
    }
  }

  const lonLatInRegionMask = (lon: number, lat: number): boolean => {
    if (!pointInBox(lon, lat, regionBounds)) return false;
    const gx = Math.max(
      0,
      Math.min(
        vW - 1,
        Math.round(((lon - dem.bounds.lonMin) / (dem.bounds.lonMax - dem.bounds.lonMin)) * (vW - 1))
      )
    );
    const gy = Math.max(
      0,
      Math.min(
        vH - 1,
        Math.round(((dem.bounds.latMax - lat) / (dem.bounds.latMax - dem.bounds.latMin)) * (vH - 1))
      )
    );
    return dilatedMask[gy * vW + gx] === 1;
  };

  const polylineHitsRegionMask = (coords: [number, number][]): boolean => {
    if (!coordsIntersectBox(coords, regionBounds)) return false;
    for (let i = 0; i < coords.length; i++) {
      if (lonLatInRegionMask(coords[i][0], coords[i][1])) return true;
    }
    for (let i = 0; i < coords.length - 1; i++) {
      const [x0, y0] = coords[i];
      const [x1, y1] = coords[i + 1];
      const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.15));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        if (lonLatInRegionMask(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return true;
      }
    }
    return false;
  };

  // Natural geography layers strictly intersecting this region's territory or referenced by regional waterways
  const riverFeatures = master.features.filter((f) => {
    if (f.properties.feature_type !== 'river') return false;
    if (routeReferencedRiverIds.has(String(f.id))) return true;
    const coords = (f.geometry as { coordinates: [number, number][] }).coordinates;
    return polylineHitsRegionMask(coords);
  });

  const marshFeatures = master.features.filter((f) => {
    if (f.properties.feature_type !== 'marsh') return false;
    if (routeReferencedMarshIds.has(String(f.id))) return true;
    const rings = (f.geometry as { coordinates: [number, number][][] }).coordinates;
    const center = (f.properties as { center?: [number, number] }).center;
    if (center && lonLatInRegionMask(center[0], center[1])) return true;
    return rings.length > 0 && polylineHitsRegionMask(rings[0]);
  });

  const mountainFeatures = master.features.filter((f) => {
    if (f.properties.feature_type !== 'mountain_ridge') return false;
    const coords = (f.geometry as { coordinates: [number, number][] }).coordinates;
    return polylineHitsRegionMask(coords);
  });

  const hydraulicFeatures = master.features.filter((f) => {
    if (f.properties.feature_type !== 'hydraulic_project') return false;
    const coords = (f.geometry as { coordinates: number[] }).coordinates;
    return lonLatInRegionMask(coords[0], coords[1]);
  });

  const regionAggregate = master.metadata.geo_regions.find((gr) => gr.id === regionId) ?? null;
  const activeRegionFactions = master.metadata.factions.filter((fac) =>
    regionFactionIds.has(fac.id)
  );

  return {
    type: 'FeatureCollection' as const,
    metadata: {
      ...master.metadata,
      scope: 'geo_region' as const,
      geo_region_id: regionId,
      geo_region_name: GEO_REGIONS[regionId].name,
      bounds: regionBounds,
      national_bounds: CHINA_BOUNDS,
      geo_region: regionAggregate,
      geo_regions: regionAggregate ? [regionAggregate] : [],
      factions: activeRegionFactions,
      counts: {
        settlements: settlementFeatures.length,
        chokepoints: chokepointFeatures.length,
        routes: routeFeatures.length,
        internal_routes: internalRouteCount,
        cross_region_routes: crossRegionRouteCount,
        territories: territoryFeatures.length,
        rivers: riverFeatures.length,
        marshes: marshFeatures.length,
        mountain_ridges: mountainFeatures.length,
        hydraulic_projects: hydraulicFeatures.length,
        active_factions: activeRegionFactions.length,
        geo_regions: 1,
      },
    },
    features: [
      ...settlementFeatures,
      ...chokepointFeatures,
      ...routeFeatures,
      ...territoryFeatures,
      ...riverFeatures,
      ...marshFeatures,
      ...mountainFeatures,
      ...hydraulicFeatures,
    ],
  };
}

/**
 * 2. Paradox Clausewitz-style Export (definition.csv + adjacencies.csv)
 * Synced with geo_region column, formal route names, name_source, and dual-channel water/land typing.
 */
export function buildParadoxFormat(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  voronoi: VoronoiResult,
  era: EraId,
  dem?: DEMGrid,
  config?: VoronoiConfig,
  precomputedRoutePaths?: Record<string, [number, number][]>
): { definitionCsv: string; adjacenciesCsv: string } {
  const idToNum = new Map<string, number>();
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const defLines = ['province;red;green;blue;name;x;faction_era;geo_region;terrain_primary;scale_level'];

  settlements.forEach((s, idx) => {
    const pid = idx + 1;
    idToNum.set(s.id, pid);
    const stats = voronoi.statsById[s.id];
    const tc = stats?.terrainComposition;
    let primaryTerrain = 'plains';
    if (tc) {
      if (tc.water >= 0.14 && tc.plain >= 0.45) primaryTerrain = 'marsh';
      else if (tc.mountain >= 0.45) primaryTerrain = 'mountains';
      else if (tc.hill >= 0.40) primaryTerrain = 'hills';
      else if (tc.plain >= 0.45) primaryTerrain = 'plains';
      else if (tc.mountain >= tc.hill && tc.mountain >= tc.plain) primaryTerrain = 'mountains';
      else if (tc.hill >= tc.plain) primaryTerrain = 'hills';
    }
    const regionId = getSettlementGeoRegionId(s);
    const [r, g, b] = s.provinceRgb;
    defLines.push(
      `${pid};${r};${g};${b};${sanitizeCsvField(getSettlementDisplayName(s, era))};x;${FACTIONS[s.factionByEra[era]].id};${regionId};${primaryTerrain};${s.scaleLevel ?? 1}`
    );
  });

  const activeRoutes = routes.filter((r) => isRouteActiveInEra(r, era));
  const resolvedRoutePaths =
    precomputedRoutePaths ??
    (dem && config ? computeAllRoutePaths(activeRoutes, settlements, chokepoints, dem, config) : undefined);
  const cpById = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
  const adjLines = ['From;To;Type;Channel;RouteName;NameSource;ScaleLevel;Through;start_x;start_y;stop_x;stop_y;Comment'];
  for (const r of activeRoutes) {
    const fromPid = idToNum.get(r.from);
    const toPid = idToNum.get(r.to);
    const fromValid = Boolean(fromPid || cpById[r.from]);
    const toValid = Boolean(toPid || cpById[r.to]);
    if (!fromValid || !toValid) continue;
    const fromToken = fromPid ? String(fromPid) : r.from;
    const toToken = toPid ? String(toPid) : r.to;
    const isWater = r.routeType === 'river_way';
    const endpointCps = [cpById[r.from], cpById[r.to]].filter((cp): cp is Chokepoint => Boolean(cp));
    const lockingCps = isWater
      ? resolvedRoutePaths
        ? getFordsLockingWaterway(r.id, chokepoints, resolvedRoutePaths)
        : []
      : [
          ...endpointCps,
          ...r.chokepointIds
            .map((cpId) => cpById[cpId])
            .filter((cp): cp is Chokepoint => Boolean(cp) && cp.id !== r.from && cp.id !== r.to),
        ];
    const channel = isWater ? 'waterway' : 'land';
    const type = isWater
      ? 'navigable_waterway'
      : lockingCps.length > 0
        ? 'chokepoint_pass'
        : r.routeType === 'mountain_trail'
          ? 'mountain_corridor'
          : 'land_corridor';
    const displayName = sanitizeCsvField(getRouteDisplayName(r, settlementsById, era, cpById));
    const nameSource = r.nameSource || 'geographic';
    const throughVal = lockingCps.length > 0 ? lockingCps.map((cp) => cp.id).join('|') : '-1';
    const cpNames = lockingCps.map((cp) => cp.name).join('、');
    const comment = sanitizeCsvField(
      cpNames ? `${cpNames} | ${r.note || r.routeType}` : r.note || r.routeType
    );
    adjLines.push(
      `${fromToken};${toToken};${type};${channel};${displayName};${nameSource};${r.scaleLevel ?? 1};${throughVal};-1;-1;-1;-1;${comment}`
    );
  }

  return {
    definitionCsv: defLines.join('\n'),
    adjacenciesCsv: adjLines.join('\n'),
  };
}

/**
 * 3. Complete SLG Engine Runtime Graph JSON (Unity / Unreal / Godot)
 * Includes geoRegions, named dual-channel edges with difficulty breakdowns & per-segment costs,
 * node adjacency index, and natural geography layers in game-space coordinates.
 */
export function buildEngineRuntimeJSON(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig,
  precomputedRoutePaths?: Record<string, [number, number][]>
) {
  const activeRoutes = routes.filter((r) => isRouteActiveInEra(r, era));
  const sMap = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const cpMap = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
  const graphRoutePaths =
    precomputedRoutePaths ?? computeAllRoutePaths(activeRoutes, settlements, chokepoints, dem, config);
  const { rivers, marshes, mountainRidges } = getActiveNaturalFeatures(
    config.usePaleoGeography,
    era
  );
  const geoRegions = buildGeoRegionAggregates(settlements, activeRoutes, voronoi, chokepoints);
  const eraFactions = buildEraFactionAggregates(settlements, voronoi, era);

  return {
    schema: 'slg_world_runtime_v2',
    era,
    eraLabel: `${ERA_METADATA[era].label} (${ERA_METADATA[era].year})`,
    eraSummary: ERA_METADATA[era].summary,
    dataSources: HISTORICAL_AND_GEO_SOURCES,
    coordinateSystem: {
      width: 1000,
      height: 800,
      sourceBounds: CHINA_BOUNDS,
      rasterResolution: {
        width: dem.hdVisual?.width ?? dem.width,
        height: dem.hdVisual?.height ?? dem.height,
      },
    },
    factions: eraFactions.map((f) => ({
      id: f.id,
      name: f.name,
      shortName: f.short_name,
      color: f.color,
      strokeColor: f.stroke_color,
      profile: f.profile
        ? {
            ruler: f.profile.ruler,
            capital: f.profile.capital,
            geoBase: f.profile.geo_base,
            status: f.profile.status,
            summary: f.profile.summary,
            keyEvents: f.profile.key_events,
            sources: f.profile.sources,
          }
        : null,
      lifespanNote: f.lifespan_note,
      settlementIds: f.settlement_ids,
      areaKm2: f.area_km2_approx,
      areaSharePct: f.area_share_pct,
      terrain: f.terrain_composition,
      geoRegionIds: f.geo_region_ids,
      neighborFactionIds: f.neighbor_faction_ids,
    })),
    geoRegions: geoRegions.map((gr) => ({
      id: gr.id,
      name: gr.name,
      color: gr.color,
      summary: gr.summary,
      boundaries: gr.boundaries,
      watershed: gr.watershed,
      keyPasses: gr.key_passes,
      strategicRole: gr.strategic_role,
      settlementIds: gr.settlement_ids,
      areaKm2: gr.area_km2_approx,
      avgElevM: gr.avg_elevation_m,
      derivedMetrics: gr.derived_metrics,
    })),
    nodes: settlements.map((s, idx) => {
      const regionId = getSettlementGeoRegionId(s);
      const st = voronoi.statsById[s.id];
      return {
        uid: idx + 1,
        id: s.id,
        scaleLevel: s.scaleLevel ?? 1,
        name: getSettlementDisplayName(s, era),
        baseName: s.name,
        nameByEra: s.nameByEra ?? null,
        tier: s.tier,
        owner: s.factionByEra[era],
        geoRegionId: regionId,
        geoRegionName: GEO_REGIONS[regionId].name,
        pos: toGamePos(s.lon, s.lat),
        elevM: sampleElevationAt(dem, s.lon, s.lat),
        areaKm2: st?.areaKm2Approx ?? 0,
        terrain: st?.terrainComposition,
        derivedMetrics: st?.derivedMetrics ?? null,
        adjacencies: (st?.adjacencies ?? []).map((adj) => ({
          neighborId: adj.neighborId,
          borderType: adj.borderType,
          passableDirectly: adj.passableWithoutChokepoint,
          landRouteId: adj.linkedRouteId || null,
          viaChokepointId: adj.viaChokepointId || null,
          waterRouteId: adj.linkedWaterRouteId || null,
        })),
      };
    }),
    chokepoints: chokepoints.map((c) => {
      const isFord = c.kind === 'river_ford';
      const cpFactionId = getChokepointFaction(c, era);
      return {
        id: c.id,
        scaleLevel: c.scaleLevel ?? 1,
        tier: c.tier ?? 'medium',
        name: c.name,
        kind: c.kind,
        faction: cpFactionId,
        factionByEra: c.factionByEra ?? {
          pingwang_dongqian: 'neutral',
          sanjia_fenjin: 'neutral',
          zhanguo_qixiong: 'neutral',
        },
        pos: toGamePos(c.lon, c.lat),
        elevM: sampleElevationAt(dem, c.lon, c.lat),
        locksEdge: isFord ? null : c.controlsRouteId || null,
        connectedEdgeIds: activeRoutes
          .filter((r) => r.from === c.id || r.to === c.id)
          .map((r) => r.id),
        locksWaterways: isFord
          ? getLockedWaterwaysForFord(c, activeRoutes, graphRoutePaths).map((r) => r.id)
          : [],
      };
    }),
    edges: activeRoutes
      .filter((r) => (Boolean(sMap[r.from]) || Boolean(cpMap[r.from])) && (Boolean(sMap[r.to]) || Boolean(cpMap[r.to])))
      .map((r) => {
        const pathCoords =
          graphRoutePaths[r.id] || computeRoutePath(r, sMap, cpMap, dem, config);

        if (r.routeType === 'river_way') {
          const ws = computeWaterwaySliceMetrics(
            r,
            sMap,
            chokepoints,
            dem,
            config,
            pathCoords,
            era,
            cpMap
          );
          const lockingFordIds = ws.lockingFords.map((cp) => cp.id);
          return {
            id: r.id,
            scaleLevel: r.scaleLevel ?? 1,
            name: getRouteDisplayName(r, sMap, era, cpMap),
            nameSource: r.nameSource || 'geographic',
            channel: 'waterway' as const,
            from: r.from,
            to: r.to,
            fromNodeType: sMap[r.from] ? 'settlement' : cpMap[r.from].kind,
            toNodeType: sMap[r.to] ? 'settlement' : cpMap[r.to].kind,
            kind: r.routeType,
            activeEras: r.activeEras ?? null,
            distKm: ws.lengthKm,
            viaRivers: ws.viaRivers.map((rv) => rv.id),
            viaMarshes: ws.viaMarshes.map((ms) => ms.id),
            lockingFords: lockingFordIds,
            chokepoints: lockingFordIds,
            flowDirection: ws.flowDirection,
            downstreamFrom: ws.downstreamFromId,
            downstreamTo: ws.downstreamToId,
            fromElevM: ws.fromElevM,
            toElevM: ws.toElevM,
            elevationDropM: ws.elevationDropM,
            avgGradientMPerKm: ws.avgGradientMPerKm,
            maxGradientMPerKm: ws.maxGradientMPerKm,
            slopeBreakdown: ws.slopeBreakdown,
            bottleneckWidthMinM: ws.bottleneckWidthMinM,
            bottleneckWidthMaxM: ws.bottleneckWidthMaxM,
            bottleneckRiverId: ws.bottleneckRiverId,
            bottleneckRiverTier: ws.bottleneckRiverTier,
            hasCanalSegment: ws.hasCanalSegment,
            hasLakeSegment: ws.hasLakeSegment,
            pathGamePos: pathCoords.map(([lo, la]) => toGamePos(lo, la)),
          };
        }

        const m = computeRouteMetrics(r, sMap, dem, config, pathCoords, cpMap);
        const { segmentCosts, avgSegmentCost } = computeLandRouteSegmentCosts(pathCoords, dem, config);
        return {
          id: r.id,
          scaleLevel: r.scaleLevel ?? 1,
          name: getRouteDisplayName(r, sMap, era, cpMap),
          nameSource: r.nameSource || 'geographic',
          channel: 'land' as const,
          from: r.from,
          to: r.to,
          fromNodeType: sMap[r.from] ? 'settlement' : cpMap[r.from].kind,
          toNodeType: sMap[r.to] ? 'settlement' : cpMap[r.to].kind,
          kind: r.routeType,
          activeEras: r.activeEras ?? null,
          distKm: m.distanceKm,
          traversalIndex: m.traversalIndex,
          effectiveCostKm: m.effectiveCostKm,
          avgCost: avgSegmentCost,
          maxCost: m.maxSegmentCost,
          difficultyBreakdown: m.difficultyBreakdown,
          segmentCosts,
          chokepoints: r.chokepointIds,
          pathGamePos: pathCoords.map(([lo, la]) => toGamePos(lo, la)),
        };
      }),
    naturalFeatures: {
      rivers: rivers.map((rv) => {
        const hydro = getRiverHydrology(rv);
        const hm = computeRiverHydrologyMetrics(
          rv,
          dem,
          voronoi,
          settlements,
          chokepoints,
          activeRoutes,
          graphRoutePaths
        );
        return {
          id: rv.id,
          name: rv.name,
          riverTier: hydro.riverTier,
          basin: hydro.basin,
          lengthKm: hm.lengthKm,
          highElevM: hm.highElevM,
          lowElevM: hm.lowElevM,
          elevationDropM: hm.elevationDropM,
          avgGradientMPerKm: hm.avgGradientMPerKm,
          maxGradientMPerKm: hm.maxGradientMPerKm,
          minWidthM: hm.minWidthM,
          maxWidthM: hm.maxWidthM,
          wideKm: hm.wideKm,
          suitableFordKm: hm.suitableFordKm,
          slopeBreakdown: hm.slopeBreakdown,
          reaches: hm.reaches.map((rc) => ({
            index: rc.index,
            startKm: rc.startKm,
            endKm: rc.endKm,
            lengthKm: rc.lengthKm,
            startElevM: rc.startElevM,
            endElevM: rc.endElevM,
            dropM: rc.dropM,
            avgGradientMPerKm: rc.avgGradientMPerKm,
            slopeBand: rc.slopeBand,
          })),
          nearbyFords: hm.nearbyFords.map((cp) => cp.id),
          pathGamePos: rv.points.map(([lo, la]) => toGamePos(lo, la)),
          note: hydro.note,
        };
      }),
      marshes: marshes.map((m) => {
        const hydro = getMarshHydrology(m);
        const mm = computeMarshHydrologyMetrics(m, dem, voronoi, settlements, chokepoints);
        return {
          id: m.id,
          name: m.name,
          kind: m.kind,
          basin: hydro.basin,
          areaKm2: mm.areaKm2,
          perimeterKm: mm.perimeterKm,
          centerGamePos: toGamePos(m.lon, m.lat),
          polygonGamePos: marshToPolygonRing(m).map(([lo, la]) => toGamePos(lo, la)),
          note: hydro.note,
        };
      }),
      mountainRidges: mountainRidges.map((mt) => ({
        id: mt.id,
        name: mt.name,
        barrierStrength: mt.barrierStrength,
        pathGamePos: mt.points.map(([lo, la]) => toGamePos(lo, la)),
      })),
      hydraulicProjects: HISTORICAL_HYDRAULICS.filter((h) => h.activeEras.includes(era)).map((h) => ({
        id: h.id,
        name: h.name,
        builtPeriod: h.builtPeriod,
        builder: h.builder,
        gamePos: toGamePos(h.lon, h.lat),
        note: h.note,
      })),
    },
  };
}

/**
 * 4. Geographic Macro-Regions & HD Raster Pack Manifest JSON
 * Replaces deprecated Hex Grid sample with complete 12-region breakdown + PNG raster encoding specs.
 */
export function buildGeoRegionRasterManifest(
  settlements: Settlement[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig,
  chokepoints?: Chokepoint[]
) {
  const activeRoutes = routes.filter((r) => isRouteActiveInEra(r, era));
  const hdW = dem.hdVisual?.width ?? dem.width;
  const hdH = dem.hdVisual?.height ?? dem.height;
  const geoRegions = buildGeoRegionAggregates(settlements, activeRoutes, voronoi, chokepoints);
  const eraFactions = buildEraFactionAggregates(settlements, voronoi, era);

  return {
    schema: 'jiuzhou_geo_regions_and_rasters_v2',
    era_id: era,
    era_label: `${ERA_METADATA[era].label} (${ERA_METADATA[era].year})`,
    era_summary: ERA_METADATA[era].summary,
    data_sources_and_methodology: HISTORICAL_AND_GEO_SOURCES,
    bounds: CHINA_BOUNDS,
    crs: 'EPSG:4326',
    blender_3d_convention: {
      target_dcc: 'Blender (OpenGL +Y Up)',
      color_space_hint: '16-bit 高度图、法线图、坡度图、水体掩膜、材质权重图与流向图在 Blender Image Texture 中均应设为 Non-Color',
      heightmap_carving: 'pure_unmodified_srtm_elevation (未预下挖河床，建议结合 water_mask 在着色器或几何节点中灵活控制河床深度)',
    },
    voronoi_config: config,
    raster_assets: {
      ...build3DRasterManifestEntries(hdW, hdH, era),
      cost_heatmap_visual: {
        filename: `cost_heatmap_visual_${hdW}x${hdH}.png`,
        width: hdW,
        height: hdH,
        description: '720×564 标准化通行代价热图（绿→黄→红通行阻力叠合山体阴影与蓝绿古水系），与道路分段热图严格同源。',
        palette_stops: [
          { cost: 1.0, label: '畅通平原', hex: '#1A8652' },
          { cost: 1.7, label: '平缓微丘', hex: '#68A834' },
          { cost: 2.75, label: '丘陵渡口', hex: '#DAB02A' },
          { cost: 4.2, label: '峻岭险道', hex: '#E06622' },
          { cost: 6.4, label: '绝壁天险', hex: '#CE2A2E' },
        ],
      },
      cost_field_raw: {
        filename: `cost_field_raw_${hdW}x${hdH}.png`,
        width: hdW,
        height: hdH,
        description: '引擎采样用 8-bit 线性阻力灰度图，供 Unity/Unreal/Godot 寻路系统直接按 UV 读取通行代价。',
        encoding: {
          ocean_value: 0,
          land_range_px: [1, 255],
          cost_min: 1.0,
          cost_max: 8.0,
          decode_formula: 'cost = 1.0 + ((pixel - 1) / 254) * 7.0',
        },
      },
      dem_heightmap: {
        filename: `dem_heightmap_${hdW}x${hdH}.png`,
        width: hdW,
        height: hdH,
        description: '8-bit 兼容预览海拔灰度图（3D 建模请优先使用 dem_heightmap_16bit PNG 或 .r16）。',
        encoding: {
          ocean_value: 0,
          land_range_px: [1, 255],
          elevation_min_m: 0,
          elevation_max_m: 4500,
          decode_formula: 'elevation_m = ((pixel - 1) / 254) * 4500',
        },
      },
    },
    factions: eraFactions,
    geo_regions: geoRegions,
  };
}

/**
 * Generates an actual Paradox-style `provinces.png` DataURL bitmap from Voronoi ownerIndex
 */
export function renderProvinceIdBitmapDataUrl(
  settlements: Settlement[],
  voronoi: VoronoiResult
): string {
  const canvas = document.createElement('canvas');
  canvas.width = voronoi.width;
  canvas.height = voronoi.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(voronoi.width, voronoi.height);
  const data = img.data;
  for (let i = 0; i < voronoi.ownerIndex.length; i++) {
    const o = voronoi.ownerIndex[i];
    const p = i * 4;
    if (o < 0) {
      data[p] = 18;
      data[p + 1] = 36;
      data[p + 2] = 62;
      data[p + 3] = 255;
    } else {
      const [r, g, b] = settlements[o].provinceRgb;
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

/**
 * Renders the 720x564 (or DEM resolution) visual HD Traffic Cost Heatmap PNG matching MapCanvas
 */
export function renderCostHeatmapDataUrl(dem: DEMGrid, config: VoronoiConfig): string {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand, hillshade, slope, isRiver, isMountainBarrier } = src;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    if (!isLand[i]) {
      const depthFactor = Math.max(0, Math.min(1, (-elevation[i]) / 120));
      data[p] = Math.round(13 - depthFactor * 5);
      data[p + 1] = Math.round(28 - depthFactor * 9);
      data[p + 2] = Math.round(48 - depthFactor * 14);
      data[p + 3] = 255;
      continue;
    }

    const shade = 0.78 + (hillshade[i] / 255) * 0.42;
    let r: number;
    let g: number;
    let b: number;

    const px = i % width;
    const py = (i - px) / width;
    const [lon, lat] = gridToLonLat(px, py, width, height, dem.bounds);
    const wb = getWaterbodyKindAtLonLat(lon, lat, config.usePaleoGeography);

    if (wb === 'lake') {
      r = 24;
      g = 104;
      b = 178;
    } else if (wb === 'marsh') {
      r = 46;
      g = 136;
      b = 148;
    } else if (isRiver[i]) {
      r = 34;
      g = 128;
      b = 198;
    } else {
      const cost = evaluateLandTraversalCost(
        elevation[i],
        slope[i],
        isMountainBarrier[i] / 255,
        config
      );
      [r, g, b] = costToTrafficRgb(cost, 'raster');
    }

    data[p] = Math.max(0, Math.min(255, Math.round(r * shade)));
    data[p + 1] = Math.max(0, Math.min(255, Math.round(g * shade)));
    data[p + 2] = Math.max(0, Math.min(255, Math.round(b * shade)));
    data[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

/**
 * Renders an 8-bit linear grayscale traversal cost data texture PNG (0=ocean, 1..255 => cost 1.0..8.0)
 */
export function renderCostFieldGrayscaleDataUrl(dem: DEMGrid, config: VoronoiConfig): string {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand, slope, isRiver, isMountainBarrier } = src;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    if (!isLand[i]) {
      data[p] = 0;
      data[p + 1] = 0;
      data[p + 2] = 0;
      data[p + 3] = 255;
      continue;
    }
    const px = i % width;
    const py = (i - px) / width;
    const [lon, lat] = gridToLonLat(px, py, width, height, dem.bounds);
    const wb = getWaterbodyKindAtLonLat(lon, lat, config.usePaleoGeography);

    let cost = evaluateLandTraversalCost(
      elevation[i],
      slope[i],
      isMountainBarrier[i] / 255,
      config
    );
    if (wb === 'lake') {
      cost = 8.0;
    } else if (wb === 'marsh') {
      cost = Math.max(cost, 6.2);
    } else if (isRiver[i]) {
      cost += config.riverPenalty * 0.45;
    }
    const norm = Math.max(0, Math.min(1, (cost - 1.0) / 7.0));
    const v = 1 + Math.round(norm * 254);
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

/**
 * Renders an 8-bit linear grayscale DEM heightmap PNG (0=ocean, 1..255 => elevation 0m..4500m)
 */
export function renderDemHeightmapDataUrl(dem: DEMGrid): string {
  const src = dem.hdVisual ?? dem;
  const { width, height, elevation, isLand } = src;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    if (!isLand[i]) {
      data[p] = 0;
      data[p + 1] = 0;
      data[p + 2] = 0;
      data[p + 3] = 255;
      continue;
    }
    const norm = Math.max(0, Math.min(1, Math.max(0, elevation[i]) / 4500));
    const v = 1 + Math.round(norm * 254);
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

export function triggerFileDownload(filename: string, content: string, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function triggerDataUrlDownload(filename: string, dataUrl: string) {
  if (!dataUrl) return;
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

