import {
  CHINA_BOUNDS,
  ERA_METADATA,
  FACTIONS,
  GEO_REGIONS,
  getSettlementGeoRegionId,
} from '../data/warringStatesData';
import {
  Chokepoint,
  DEMGrid,
  EraId,
  RouteEdge,
  Settlement,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';
import { lonLatToGrid, sampleElevationAt } from './demGenerator';
import { computeRouteMetrics, computeRoutePath } from './voronoiEngine';

function toGamePos(lon: number, lat: number): [number, number] {
  const x = ((lon - CHINA_BOUNDS.lonMin) / (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin)) * 1000;
  const y = ((CHINA_BOUNDS.latMax - lat) / (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin)) * 800;
  return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

/**
 * 1. Standard GeoJSON FeatureCollection (QGIS / WebGIS / Procedural Pipeline Master Data)
 */
export function buildMasterGeoJSON(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig
) {
  const settlementsById = Object.fromEntries(settlements.map((s) => [s.id, s]));
  const chokepointsById = Object.fromEntries(chokepoints.map((c) => [c.id, c]));

  const settlementFeatures = settlements.map((s) => {
    const elev = sampleElevationAt(dem, s.lon, s.lat);
    return {
      type: 'Feature',
      id: s.id,
      geometry: {
        type: 'Point',
        coordinates: [Number(s.lon.toFixed(4)), Number(s.lat.toFixed(4)), elev],
      },
      properties: {
        feature_type: 'settlement',
        name: s.name,
        modern_ref: s.modernRef,
        tier: s.tier,
        faction_active: s.factionByEra[era],
        faction_history: s.factionByEra,
        geo_region_id: getSettlementGeoRegionId(s),
        geo_region_name: GEO_REGIONS[getSettlementGeoRegionId(s)].name,
        voronoi_weight: s.voronoiWeight,
        base_arable: s.baseArable,
        game_pos: toGamePos(s.lon, s.lat),
        province_rgb: s.provinceRgb,
        territory_id: `terr_${s.id.replace(/^city_/, '')}`,
        note: s.note || '',
      },
    };
  });

  const chokepointFeatures = chokepoints.map((c) => {
    const elev = sampleElevationAt(dem, c.lon, c.lat);
    return {
      type: 'Feature',
      id: c.id,
      geometry: {
        type: 'Point',
        coordinates: [Number(c.lon.toFixed(4)), Number(c.lat.toFixed(4)), elev],
      },
      properties: {
        feature_type: 'chokepoint',
        kind: c.kind,
        name: c.name,
        modern_ref: c.modernRef,
        defense_bonus: c.defenseBonus,
        controls_route_id: c.controlsRouteId || null,
        game_pos: toGamePos(c.lon, c.lat),
        note: c.note || '',
      },
    };
  });

  const routeFeatures = routes
    .filter((r) => settlementsById[r.from] && settlementsById[r.to])
    .map((r) => {
      const pathCoords = computeRoutePath(r, settlementsById, chokepointsById, dem, config);
      const metrics = computeRouteMetrics(r, settlementsById, dem, config, pathCoords);

      return {
        type: 'Feature',
        id: r.id,
        geometry: {
          type: 'LineString',
          coordinates: pathCoords,
        },
        properties: {
          feature_type: 'route',
          from: r.from,
          to: r.to,
          route_type: r.routeType,
          via_chokepoints: r.chokepointIds,
          distance_km: metrics.distanceKm,
          travel_days_est: metrics.travelCost,
          max_elevation_m: metrics.maxElevationM,
          crosses_mountain: metrics.crossesMountain,
          crosses_river: metrics.crossesRiver,
          note: r.note || '',
        },
      };
    });

  const territoryFeatures = settlements.map((s) => {
    const stats = voronoi.statsById[s.id];
    return {
      type: 'Feature',
      id: `terr_${s.id.replace(/^city_/, '')}`,
      geometry: {
        type: 'Polygon',
        coordinates: stats && stats.polygonCoords.length >= 4 ? [stats.polygonCoords] : [],
      },
      properties: {
        feature_type: 'territory',
        settlement_id: s.id,
        settlement_name: s.name,
        faction_active: s.factionByEra[era],
        geo_region_id: getSettlementGeoRegionId(s),
        geo_region_name: GEO_REGIONS[getSettlementGeoRegionId(s)].name,
        generation_method: config.mode,
        area_km2_approx: stats?.areaKm2Approx ?? 0,
        avg_elevation_m: stats?.avgElevationM ?? 0,
        terrain_composition: stats?.terrainComposition ?? { plain: 0, hill: 0, mountain: 0, water: 0 },
        adjacency: (stats?.adjacencies ?? []).map((adj) => ({
          neighbor_settlement_id: adj.neighborId,
          border_type: adj.borderType,
          passable_directly: adj.passableWithoutChokepoint,
          linked_route_id: adj.linkedRouteId || null,
        })),
      },
    };
  });

  return {
    type: 'FeatureCollection',
    metadata: {
      project: 'Spring_Autumn_Warring_States_SLG',
      era_id: era,
      era_label: `${ERA_METADATA[era].label} (${ERA_METADATA[era].year})`,
      crs: 'EPSG:4326',
      bounds: CHINA_BOUNDS,
      voronoi_config: config,
      counts: {
        settlements: settlements.length,
        chokepoints: chokepoints.length,
        routes: routeFeatures.length,
        territories: territoryFeatures.length,
      },
    },
    features: [
      ...settlementFeatures,
      ...chokepointFeatures,
      ...routeFeatures,
      ...territoryFeatures,
    ],
  };
}

/**
 * 2. Paradox Clausewitz-style Export (definition.csv + adjacencies.csv)
 */
export function buildParadoxFormat(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  voronoi: VoronoiResult,
  era: EraId
): { definitionCsv: string; adjacenciesCsv: string } {
  const idToNum = new Map<string, number>();
  const defLines = ['province;red;green;blue;x;x;faction_era;terrain_primary'];

  settlements.forEach((s, idx) => {
    const pid = idx + 1;
    idToNum.set(s.id, pid);
    const stats = voronoi.statsById[s.id];
    const tc = stats?.terrainComposition;
    let primaryTerrain = 'plains';
    if (tc) {
      if (tc.mountain >= 0.35) primaryTerrain = 'mountains';
      else if (tc.hill >= 0.35) primaryTerrain = 'hills';
      else if (tc.water >= 0.22) primaryTerrain = 'marsh';
    }
    const [r, g, b] = s.provinceRgb;
    defLines.push(
      `${pid};${r};${g};${b};${s.name};x;${FACTIONS[s.factionByEra[era]].id};${primaryTerrain}`
    );
  });

  const cpById = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
  const adjLines = ['From;To;Type;Through;start_x;start_y;stop_x;stop_y;Comment'];
  for (const r of routes) {
    const fromPid = idToNum.get(r.from);
    const toPid = idToNum.get(r.to);
    if (!fromPid || !toPid) continue;
    const cp = r.chokepointIds[0] ? cpById[r.chokepointIds[0]] : null;
    const type =
      r.routeType === 'river_way'
        ? 'river_crossing'
        : r.chokepointIds.length > 0
          ? 'chokepoint_pass'
          : 'land_corridor';
    adjLines.push(
      `${fromPid};${toPid};${type};${cp ? cp.id : -1};-1;-1;-1;-1;${cp ? `${cp.name} (${r.note || r.routeType})` : r.note || r.routeType}`
    );
  }

  return {
    definitionCsv: defLines.join('\n'),
    adjacenciesCsv: adjLines.join('\n'),
  };
}

/**
 * 3. Compact SLG Engine Runtime Graph JSON (Unity / Unreal / Godot)
 */
export function buildEngineRuntimeJSON(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  routes: RouteEdge[],
  dem: DEMGrid,
  voronoi: VoronoiResult,
  era: EraId,
  config: VoronoiConfig
) {
  const sMap = Object.fromEntries(settlements.map((s) => [s.id, s]));

  return {
    schema: 'slg_world_runtime_v1',
    era,
    coordinateSystem: {
      width: 1000,
      height: 800,
      sourceBounds: CHINA_BOUNDS,
    },
    nodes: settlements.map((s, idx) => ({
      uid: idx + 1,
      id: s.id,
      name: s.name,
      tier: s.tier,
      owner: s.factionByEra[era],
      pos: toGamePos(s.lon, s.lat),
      elevM: sampleElevationAt(dem, s.lon, s.lat),
      arable: s.baseArable,
      areaKm2: voronoi.statsById[s.id]?.areaKm2Approx ?? 0,
      terrain: voronoi.statsById[s.id]?.terrainComposition,
    })),
    chokepoints: chokepoints.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      pos: toGamePos(c.lon, c.lat),
      defenseMult: c.defenseBonus,
      locksEdge: c.controlsRouteId || null,
    })),
    edges: routes
      .filter((r) => sMap[r.from] && sMap[r.to])
      .map((r) => {
        const cpMap = Object.fromEntries(chokepoints.map((c) => [c.id, c]));
        const pathCoords = computeRoutePath(r, sMap, cpMap, dem, config);
        const m = computeRouteMetrics(r, sMap, dem, config, pathCoords);
        return {
          id: r.id,
          from: r.from,
          to: r.to,
          kind: r.routeType,
          distKm: m.distanceKm,
          marchDays: m.travelCost,
          chokepoints: r.chokepointIds,
          pathGamePos: pathCoords.map(([lo, la]) => toGamePos(lo, la)),
        };
      }),
  };
}

/**
 * 4. RTK11-style Hex Grid Baked Sample (demonstrates downstream raster/hex baking from calibrated vector data)
 */
export function buildHexBakedSample(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  dem: DEMGrid,
  voronoi: VoronoiResult
) {
  const cols = 32;
  const rows = 24;
  const tiles: Array<{
    q: number;
    r: number;
    lon: number;
    lat: number;
    elev_m: number;
    terrain: string;
    owner_city_id: string | null;
    facility: string | null;
  }> = [];

  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const gx = Math.min(dem.width - 1, Math.round(((q + (r % 2) * 0.5) / cols) * (dem.width - 1)));
      const gy = Math.min(dem.height - 1, Math.round((r / rows) * (dem.height - 1)));
      const idx = gy * dem.width + gx;
      if (!dem.isLand[idx]) continue;

      const ownerIdx = voronoi.ownerIndex[idx];
      const elev = Math.round(dem.elevation[idx]);
      let terrain = 'plain';
      if (dem.isRiver[idx]) terrain = 'river_marsh';
      else if (elev > 1350 || dem.isMountainBarrier[idx] > 140) terrain = 'impassable_peak';
      else if (elev > 700 || dem.isMountainBarrier[idx] > 80) terrain = 'mountain_path';
      else if (elev > 350) terrain = 'hill';

      const lon = Number(
        (CHINA_BOUNDS.lonMin + (gx / (dem.width - 1)) * (CHINA_BOUNDS.lonMax - CHINA_BOUNDS.lonMin)).toFixed(3)
      );
      const lat = Number(
        (CHINA_BOUNDS.latMax - (gy / (dem.height - 1)) * (CHINA_BOUNDS.latMax - CHINA_BOUNDS.latMin)).toFixed(3)
      );

      // Check nearby city or pass
      let facility: string | null = null;
      for (const s of settlements) {
        const [sx, sy] = lonLatToGrid(s.lon, s.lat, dem.width, dem.height, dem.bounds);
        if (Math.hypot(sx - gx, sy - gy) < 4.2) {
          facility = `city:${s.name}`;
          break;
        }
      }
      if (!facility) {
        for (const c of chokepoints) {
          const [cx, cy] = lonLatToGrid(c.lon, c.lat, dem.width, dem.height, dem.bounds);
          if (Math.hypot(cx - gx, cy - gy) < 3.6) {
            facility = `gate:${c.name}`;
            break;
          }
        }
      }

      tiles.push({
        q,
        r,
        lon,
        lat,
        elev_m: elev,
        terrain,
        owner_city_id: ownerIdx >= 0 ? settlements[ownerIdx].id : null,
        facility,
      });
    }
  }

  return {
    schema: 'rtk11_hex_baked_sample_v1',
    grid_spec: { layout: 'pointy_top_odd_r', cols, rows, land_tiles: tiles.length },
    note: '展示校准后的 GeoJSON + DEM 如何作为上游源数据，一键烘焙为《三国志11》风格的六边形战棋网格属性表。',
    sample_tiles: tiles.slice(0, 48),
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
      // Ocean RGB (Paradox style deep sea flat blue)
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
  return canvas.toDataURL('image/png');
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
