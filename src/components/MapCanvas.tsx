import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import {
  CHINA_BOUNDS,
  FACTIONS,
  MARSH_ZONES,
  MOUNTAIN_RIDGES,
} from '../data/warringStatesData';
import { getActiveRivers, getCoastlinePoints, lonLatToGrid } from '../engine/demGenerator';
import {
  Chokepoint,
  DEMGrid,
  EraId,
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

function hypsometricColor(elev: number): [number, number, number] {
  if (elev < 0) return [12, 24, 38];
  if (elev < 120) return [42, 62, 54]; // lowland plains
  if (elev < 380) return [58, 76, 58]; // basins / piedmont
  if (elev < 850) return [88, 86, 62]; // hills / loess
  if (elev < 1450) return [114, 96, 72]; // highlands
  if (elev < 2200) return [134, 114, 94]; // high mountains
  return [168, 158, 148]; // alpine ridges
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
  const [hoverInfo, setHoverInfo] = useState<{
    lon: number;
    lat: number;
    elev: number;
    ownerName: string;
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

  // Paint the offscreen 240x188 DEM + Voronoi raster into the rasterCanvas
  useEffect(() => {
    const canvas = rasterCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = dem;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const img = ctx.createImageData(width, height);
    const data = img.data;

    const factionRgbByOwner = settlements.map((s) => hexToRgb(FACTIONS[s.factionByEra[era]].color));
    const selectedOwnerIdx =
      selected?.kind === 'settlement'
        ? settlements.findIndex((s) => s.id === selected.id)
        : -1;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const p = idx * 4;
        const isLand = dem.isLand[idx] === 1;
        const owner = voronoi.ownerIndex[idx];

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
          const [r, g, b] = costHeatmapColor(voronoi.costField[idx]);
          const borderDim = layers.voronoiBorders && voronoi.borderMask[idx] ? 0.55 : 1;
          data[p] = Math.round(r * borderDim);
          data[p + 1] = Math.round(g * borderDim);
          data[p + 2] = Math.round(b * borderDim);
          data[p + 3] = 255;
          continue;
        }

        // Base DEM or Hybrid rendering
        if (!isLand) {
          // Subtle bathymetry tone
          data[p] = 11;
          data[p + 1] = 22;
          data[p + 2] = 35;
          data[p + 3] = 255;
          continue;
        }

        const elev = dem.elevation[idx];
        const shade = dem.hillshade[idx] / 255;
        let [r, g, b] = layers.dem ? hypsometricColor(elev) : [34, 44, 56];

        // Apply Lambertian hillshade modulation
        if (layers.dem) {
          const shadeFactor = 0.58 + shade * 0.68;
          r *= shadeFactor;
          g *= shadeFactor;
          b *= shadeFactor;
        }

        // Contour elevation intervals (every 400m)
        if (layers.contours && x > 0 && y > 0) {
          const band = Math.floor(elev / 400);
          const bandL = Math.floor(dem.elevation[idx - 1] / 400);
          const bandU = Math.floor(dem.elevation[idx - width] / 400);
          if (band !== bandL || band !== bandU) {
            r *= 0.78;
            g *= 0.78;
            b *= 0.78;
          }
        }

        // Blend Faction Voronoi Fill in hybrid mode
        if (renderMode === 'hybrid' && layers.voronoiFill && owner >= 0) {
          const [fr, fg, fb] = factionRgbByOwner[owner];
          const alpha = owner === selectedOwnerIdx ? 0.56 : 0.36;
          r = r * (1 - alpha) + fr * alpha;
          g = g * (1 - alpha) + fg * alpha;
          b = b * (1 - alpha) + fb * alpha;
        }

        // Subtle water/marsh tint on raster if rivers layer is enabled
        if (layers.rivers && dem.isRiver[idx]) {
          r = r * 0.45 + 30 * 0.55;
          g = g * 0.45 + 78 * 0.55;
          b = b * 0.45 + 112 * 0.55;
        }

        // Crisp territory boundary pixel line
        if (layers.voronoiBorders && voronoi.borderMask[idx] && owner >= 0) {
          const isSelectedBorder = owner === selectedOwnerIdx;
          if (isSelectedBorder) {
            r = 232;
            g = 178;
            b = 64;
          } else {
            r = r * 0.42 + 205 * 0.58;
            g = g * 0.42 + 218 * 0.58;
            b = b * 0.42 + 232 * 0.58;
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

  // Precompute optional RTK11-style hex grid lines
  const hexPaths = useMemo(() => {
    if (!layers.hexGrid) return '';
    const r = 18;
    const dx = Math.sqrt(3) * r;
    const dy = 1.5 * r;
    const parts: string[] = [];
    for (let row = 0; row * dy <= WORLD_H + r; row++) {
      for (let col = 0; col * dx <= WORLD_W + r; col++) {
        const cx = col * dx + (row % 2 === 1 ? dx / 2 : 0);
        const cy = row * dy;
        let path = '';
        for (let i = 0; i < 6; i++) {
          const ang = ((60 * i - 30) * Math.PI) / 180;
          const vx = (cx + r * Math.cos(ang)).toFixed(1);
          const vy = (cy + r * Math.sin(ang)).toFixed(1);
          path += i === 0 ? `M${vx},${vy}` : `L${vx},${vy}`;
        }
        parts.push(path + 'Z');
      }
    }
    return parts.join('');
  }, [layers.hexGrid]);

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
      setHoverInfo({
        lon,
        lat,
        elev: Math.round(dem.elevation[idx]),
        ownerName: dem.isLand[idx] ? (owner >= 0 ? settlements[owner].name : '无归属') : '海域',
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

          {/* Coastline Stroke */}
          <polyline
            points={coastPointsStr}
            fill="none"
            stroke="#5C7C99"
            strokeOpacity={0.55}
            strokeWidth={1.1 / Math.sqrt(zoom)}
            className="pointer-events-none"
          />

          {/* Optional RTK11 Hex Grid Reference Overlay */}
          {layers.hexGrid && (
            <path
              d={hexPaths}
              fill="none"
              stroke="#E2E8F0"
              strokeOpacity={0.16}
              strokeWidth={0.65 / Math.sqrt(zoom)}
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

          {/* Major Rivers */}
          {layers.rivers &&
            activeRivers.map((river) => {
              const pts = river.points.map(([lon, lat]) => lonLatToWorld(lon, lat).join(',')).join(' ');
              const isMajor = river.id.includes('yellow') || river.id.includes('yangtze');
              return (
                <polyline
                  key={river.id}
                  points={pts}
                  fill="none"
                  stroke={river.paleoOnly ? '#53A8D8' : '#3C8DBC'}
                  strokeOpacity={isMajor ? 0.85 : 0.6}
                  strokeWidth={(isMajor ? 2.2 : 1.3) / Math.sqrt(zoom)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="pointer-events-none"
                />
              );
            })}

          {/* Mountain Barrier Ridges */}
          {layers.mountains &&
            MOUNTAIN_RIDGES.map((ridge) => {
              const pts = ridge.points.map(([lon, lat]) => lonLatToWorld(lon, lat).join(',')).join(' ');
              const mid = ridge.points[Math.floor(ridge.points.length / 2)];
              const [mx, my] = lonLatToWorld(mid[0], mid[1]);
              return (
                <g key={ridge.id} className="pointer-events-none">
                  <polyline
                    points={pts}
                    fill="none"
                    stroke="#C7A97E"
                    strokeOpacity={0.48}
                    strokeWidth={2.0 / Math.sqrt(zoom)}
                    strokeDasharray="5 4"
                    strokeLinecap="round"
                  />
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

          {/* Topological Adjacency Routes */}
          {layers.routes &&
            routes.map((route) => {
              const a = settlementsById[route.from];
              const b = settlementsById[route.to];
              if (!a || !b) return null;

              const [x1, y1] = lonLatToWorld(a.lon, a.lat);
              const [x2, y2] = lonLatToWorld(b.lon, b.lat);

              // Route through bound chokepoint if present for accurate visual path
              const cp = route.chokepointIds[0]
                ? chokepoints.find((c) => c.id === route.chokepointIds[0])
                : null;
              const d = cp
                ? (() => {
                    const [cx, cy] = lonLatToWorld(cp.lon, cp.lat);
                    return `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`;
                  })()
                : `M${x1},${y1} L${x2},${y2}`;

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
                    strokeOpacity={isSelectedRoute ? 1 : isConnectedToSelected ? 0.92 : 0.44}
                    strokeWidth={
                      (isSelectedRoute ? 2.6 : isConnectedToSelected ? 2.0 : 1.15) / Math.sqrt(zoom)
                    }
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

          {/* Settlements (城池 / 都城) */}
          {layers.settlements &&
            settlements.map((st) => {
              const [x, y] = lonLatToWorld(st.lon, st.lat);
              const faction = FACTIONS[st.factionByEra[era]];
              const isSelected = selected?.kind === 'settlement' && selected.id === st.id;
              const isConnectSource = connectStartId === st.id;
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
                >
                  {(isSelected || isConnectSource) && (
                    <circle
                      r={r + 4.5 / Math.sqrt(zoom)}
                      fill="none"
                      stroke={isConnectSource ? '#38BDF8' : '#F2B84B'}
                      strokeWidth={1.6 / Math.sqrt(zoom)}
                      strokeDasharray={isConnectSource ? '3 2' : undefined}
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
        </svg>
      </div>

      {/* Mode Hint Banner when placing nodes or connecting routes */}
      {toolMode !== 'select' && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-[#111822]/95 border border-[#D99B26]/50 rounded-md text-xs text-[#F5D38E] shadow-lg pointer-events-none">
          {toolMode === 'add_settlement' && '点击陆地任意位置添加新城池，Voronoi 疆域将实时重算'}
          {toolMode === 'add_chokepoint' && '点击山隘或渡口位置放置新关隘'}
          {toolMode === 'connect_route' &&
            (connectStartId
              ? `已选起点「${settlementsById[connectStartId]?.name}」，请点击另一座城池建立或移除邻接边`
              : '依次点击两座城池，建立或移除战略邻接通道')}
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
            <span className="text-[#E2E8F0] font-sans">归属：{hoverInfo.ownerName}</span>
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
