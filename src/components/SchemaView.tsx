import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Copy, Download, Upload } from 'lucide-react';
import { HISTORICAL_AND_GEO_SOURCES } from '../data/factionEraProfiles';
import { GEO_REGIONS } from '../data/warringStatesData';
import {
  buildEngineRuntimeJSON,
  buildGeoRegionGeoJSON,
  buildGeoRegionRasterManifest,
  buildMasterGeoJSON,
  buildParadoxFormat,
  renderCostFieldGrayscaleDataUrl,
  renderCostHeatmapDataUrl,
  renderDemHeightmapDataUrl,
  renderProvinceIdBitmapDataUrl,
  triggerDataUrlDownload,
  triggerFileDownload,
} from '../engine/exporters';
import {
  encodeHeightmap16Png,
  encodeHeightmapR16,
  renderBiomeSplatmapDataUrl,
  renderHeightmap16PreviewDataUrl,
  renderNormalMapOpenGLDataUrl,
  renderRiverFlowmapOpenGLDataUrl,
  renderSlopeMapDataUrl,
  renderWaterMaskDataUrl,
  triggerBinaryDownload,
} from '../engine/terrain3dExporters';
import {
  Chokepoint,
  DEMGrid,
  EraId,
  GeoRegionId,
  RouteEdge,
  Settlement,
  VoronoiConfig,
  VoronoiResult,
} from '../types/mapTypes';

interface SchemaViewProps {
  settlements: Settlement[];
  chokepoints: Chokepoint[];
  routes: RouteEdge[];
  routePaths: Record<string, [number, number][]>;
  dem: DEMGrid;
  voronoi: VoronoiResult;
  era: EraId;
  config: VoronoiConfig;
  onImportGeoJSON: (raw: string) => { ok: boolean; message: string };
}

type FormatKey = 'geojson' | 'paradox' | 'engine' | 'raster_regions';
type GeoFilterKey =
  | 'all'
  | 'settlement'
  | 'chokepoint'
  | 'route'
  | 'territory'
  | 'river'
  | 'marsh'
  | 'mountain_ridge';

const PREVIEW_CHAR_LIMIT = 140_000;

export const SchemaView: React.FC<SchemaViewProps> = ({
  settlements,
  chokepoints,
  routes,
  routePaths,
  dem,
  voronoi,
  era,
  config,
  onImportGeoJSON,
}) => {
  const [activeFormat, setActiveFormat] = useState<FormatKey>('geojson');
  const [geoScope, setGeoScope] = useState<'all' | GeoRegionId>('all');
  const [geoFilter, setGeoFilter] = useState<GeoFilterKey>('all');
  const [showFullPreview, setShowFullPreview] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [copied, setCopied] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setShowFullPreview(false);
  }, [activeFormat, geoScope, geoFilter]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const hdWidth = dem.hdVisual?.width ?? dem.width;
  const hdHeight = dem.hdVisual?.height ?? dem.height;

  // Lazily build ONLY the currently selected schema format (eliminates 4x simultaneous serialization spikes)
  const masterGeoJSON = useMemo(() => {
    if (activeFormat !== 'geojson') return null;
    if (geoScope !== 'all') {
      return buildGeoRegionGeoJSON(
        geoScope,
        settlements,
        chokepoints,
        routes,
        dem,
        voronoi,
        era,
        config,
        routePaths
      );
    }
    return buildMasterGeoJSON(settlements, chokepoints, routes, dem, voronoi, era, config, routePaths);
  }, [activeFormat, geoScope, settlements, chokepoints, routes, dem, voronoi, era, config, routePaths]);

  const paradoxData = useMemo(() => {
    if (activeFormat !== 'paradox') return null;
    return buildParadoxFormat(settlements, chokepoints, routes, voronoi, era, dem, config, routePaths);
  }, [activeFormat, settlements, chokepoints, routes, voronoi, era, dem, config, routePaths]);

  const engineRuntime = useMemo(() => {
    if (activeFormat !== 'engine') return null;
    return buildEngineRuntimeJSON(settlements, chokepoints, routes, dem, voronoi, era, config, routePaths);
  }, [activeFormat, settlements, chokepoints, routes, dem, voronoi, era, config, routePaths]);

  const rasterManifest = useMemo(() => {
    if (activeFormat !== 'raster_regions') return null;
    return buildGeoRegionRasterManifest(settlements, routes, dem, voronoi, era, config, chokepoints);
  }, [activeFormat, settlements, chokepoints, routes, dem, voronoi, era, config]);

  const provincePngUrl = useMemo(() => {
    if (activeFormat !== 'paradox') return '';
    return renderProvinceIdBitmapDataUrl(settlements, voronoi);
  }, [activeFormat, settlements, voronoi]);

  const rasterPreviews = useMemo(() => {
    if (activeFormat !== 'raster_regions') {
      return {
        height16: '',
        waterMask: '',
        biomeSplat: '',
        normalOpenGL: '',
        slopeMap: '',
        flowmapOpenGL: '',
        costHeatmap: '',
        costRaw: '',
        demHeight: '',
      };
    }
    return {
      height16: renderHeightmap16PreviewDataUrl(dem),
      waterMask: renderWaterMaskDataUrl(dem, config, era),
      biomeSplat: renderBiomeSplatmapDataUrl(dem),
      normalOpenGL: renderNormalMapOpenGLDataUrl(dem),
      slopeMap: renderSlopeMapDataUrl(dem),
      flowmapOpenGL: renderRiverFlowmapOpenGLDataUrl(dem, config, era),
      costHeatmap: renderCostHeatmapDataUrl(dem, config),
      costRaw: renderCostFieldGrayscaleDataUrl(dem, config),
      demHeight: renderDemHeightmapDataUrl(dem),
    };
  }, [activeFormat, dem, config, era]);

  const displayedText = useMemo(() => {
    if (activeFormat === 'geojson' && masterGeoJSON) {
      if (geoFilter === 'all') {
        return JSON.stringify(masterGeoJSON, null, 2);
      }
      return JSON.stringify(
        {
          ...masterGeoJSON,
          features: masterGeoJSON.features.filter(
            (f) => f.properties.feature_type === geoFilter
          ),
        },
        null,
        2
      );
    }
    if (activeFormat === 'paradox' && paradoxData) {
      return `# 1. definition.csv (行省/城池 RGB 映射表，含所属地理区块)\n${paradoxData.definitionCsv}\n\n# 2. adjacencies.csv (水陆双通道与统一城池/关隘/津渡节点邻接表；城池用数字省ID，关津用节点ID)\n${paradoxData.adjacenciesCsv}`;
    }
    if (activeFormat === 'engine' && engineRuntime) {
      return JSON.stringify(engineRuntime, null, 2);
    }
    if (rasterManifest) {
      return JSON.stringify(rasterManifest, null, 2);
    }
    return '';
  }, [activeFormat, geoFilter, masterGeoJSON, paradoxData, engineRuntime, rasterManifest]);

  const displayedSizeKb = useMemo(
    () => (new TextEncoder().encode(displayedText).length / 1024).toFixed(1),
    [displayedText]
  );

  const isPreviewTruncated = !showFullPreview && displayedText.length > PREVIEW_CHAR_LIMIT;
  const previewText = isPreviewTruncated
    ? displayedText.slice(0, PREVIEW_CHAR_LIMIT)
    : displayedText;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(displayedText);
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1800);
  };

  const handleDownloadCurrent = () => {
    if (activeFormat === 'geojson' && masterGeoJSON) {
      const filename =
        geoScope === 'all'
          ? `warring_states_${era}_master.geojson`
          : `jiuzhou_${geoScope}_${era}.geojson`;
      triggerFileDownload(
        filename,
        JSON.stringify(masterGeoJSON, null, 2),
        'application/geo+json'
      );
    } else if (activeFormat === 'paradox' && paradoxData) {
      triggerFileDownload('definition.csv', paradoxData.definitionCsv, 'text/csv;charset=utf-8');
      triggerFileDownload('adjacencies.csv', paradoxData.adjacenciesCsv, 'text/csv;charset=utf-8');
    } else if (activeFormat === 'engine' && engineRuntime) {
      triggerFileDownload(
        `slg_runtime_topology_${era}.json`,
        JSON.stringify(engineRuntime, null, 2)
      );
    } else if (rasterManifest) {
      triggerFileDownload(
        `geo_regions_raster_manifest_${era}.json`,
        JSON.stringify(rasterManifest, null, 2)
      );
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const res = onImportGeoJSON(String(reader.result || ''));
      setImportFeedback(res.message);
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = null;
        setImportFeedback(null);
      }, 4500);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const formatCards: { key: FormatKey; title: string; subtitle: string; filename: string }[] = [
    {
      key: 'geojson',
      title: '全量 GeoJSON 主数据',
      subtitle: '含统一城池/关隘/津渡拓扑、水陆双通道（带逐段阻力）、辖区面、河宽宜渡水文、湖泽山脉与 12 大地理区块',
      filename: `warring_states_${era}_master.geojson`,
    },
    {
      key: 'raster_regions',
      title: '3D 建模资产与高清栅格包',
      subtitle: `导出 ${hdWidth}×${hdHeight} Blender 3D 资产（16-bit 高度图/水体掩膜/材质权重/法线/坡度/流向图）及通行阻力热图与大区清单`,
      filename: 'manifest.json + 3D 资产包 (9项)',
    },
    {
      key: 'engine',
      title: 'SLG 引擎运行时拓扑',
      subtitle: '供 Unity / Unreal / Godot 读取的完整图结构，含统一城/关/津节点、双通道难度、河宽宜渡与湖泽水系坐标',
      filename: `slg_runtime_topology_${era}.json`,
    },
    {
      key: 'paradox',
      title: 'Paradox 风格（P 社管线）',
      subtitle: 'provinces.png RGB 索引位图 + 含地理区块的 definition.csv + 含关津节点的 adjacencies.csv',
      filename: 'definition.csv + adjacencies.csv + PNG',
    },
  ];

  const geoFilters: [GeoFilterKey, string][] = [
    ['all', '全部要素'],
    ['settlement', '城池'],
    ['chokepoint', '关隘津渡'],
    ['route', '通道'],
    ['territory', '疆域面'],
    ['river', '河道'],
    ['marsh', '古泽'],
    ['mountain_ridge', '山脉'],
  ];

  return (
    <div className="flex-1 h-full flex overflow-hidden bg-[#0B1117]">
      {/* Left Format Selector */}
      <aside className="w-[300px] shrink-0 h-full bg-[#111822] border-r border-[#243040] p-4 flex flex-col gap-5 overflow-y-auto">
        <div>
          <h2 className="text-sm font-semibold text-[#E6EDF3]">全量结构化导出</h2>
          <p className="mt-1.5 text-xs text-[#8B9BB0] leading-relaxed">
            矢量拓扑、地理区块、自然河山与高清通行热图栅格均由当前地图状态实时编译，支持无损导出与回读。
          </p>
        </div>

        <div className="flex flex-col gap-2">
          {formatCards.map((item) => {
            const active = activeFormat === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveFormat(item.key)}
                className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#172231] border-[#D99B26]/70 text-[#E6EDF3]'
                    : 'bg-[#0E151E] border-[#1F2A38] text-[#94A3B8] hover:border-[#334459]'
                }`}
              >
                <div className="text-xs font-semibold">{item.title}</div>
                <div className="text-[11px] font-mono text-[#D99B26]/90 mt-1 truncate">
                  {item.filename}
                </div>
                <div className="text-[11px] text-[#7D8FA6] mt-1.5 leading-relaxed">
                  {item.subtitle}
                </div>
              </button>
            );
          })}
        </div>

        {/* Lossless GeoJSON Round-trip Import */}
        <div className="mt-auto border-t border-[#202B3A] pt-4">
          <div className="text-xs font-medium text-[#CBD5E1] mb-1.5">导入已有 GeoJSON 校准稿</div>
          <p className="text-[11px] text-[#7D8FA6] mb-3 leading-relaxed">
            无损还原城池、地理区块、关隘、水陆通道正式名称、命名依据与时代校准参数。
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.geojson"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium bg-[#182230] hover:bg-[#213044] border border-[#2C3B4E] rounded-md text-[#E6EDF3] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导入 GeoJSON 文件</span>
          </button>
          {importFeedback && (
            <div className="mt-2 text-[11px] text-[#E5A93B] leading-relaxed">{importFeedback}</div>
          )}
        </div>
      </aside>

      {/* Main Live Code & Raster Inspector */}
      <main className="flex-1 h-full flex flex-col overflow-hidden min-w-0">
        <div className="px-5 py-3 border-b border-[#202B3A] bg-[#0E151E] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0 overflow-x-auto">
            <span className="text-xs font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
              {formatCards.find((f) => f.key === activeFormat)?.title}
            </span>
            {activeFormat === 'geojson' && (
              <>
                <select
                  aria-label="GeoJSON 导出范围"
                  value={geoScope}
                  onChange={(e) => setGeoScope(e.target.value as 'all' | GeoRegionId)}
                  className="px-2 py-1 text-[11px] bg-[#090F16] border border-[#243040] rounded-md text-[#E6EDF3] shrink-0 cursor-pointer focus:outline-none focus:border-[#D99B26]"
                >
                  <option value="all">范围：全国九州（12 大区）</option>
                  {(Object.keys(GEO_REGIONS) as GeoRegionId[]).map((rid) => (
                    <option key={rid} value={rid}>
                      大区：{GEO_REGIONS[rid].name}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1 p-0.5 bg-[#090F16] border border-[#202B3A] rounded-md shrink-0">
                  {geoFilters.map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setGeoFilter(k)}
                      className={`px-2 py-1 text-[11px] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        geoFilter === k
                          ? 'bg-[#1D2A3A] text-[#F5D38E] font-medium'
                          : 'text-[#8B9BB0] hover:text-[#E6EDF3]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-mono text-[#64748B] tabular-nums mr-1 whitespace-nowrap">
              {displayedSizeKb} KB
            </span>
            <button
              type="button"
              onClick={() => setShowSources((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                showSources
                  ? 'bg-[#223145] border-[#D99B26]/60 text-[#F5D38E]'
                  : 'bg-[#182230] hover:bg-[#223145] border-[#2A384A] text-[#CBD5E1]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>史料与数据源考据</span>
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[#4ADE80]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? '已复制' : '复制文本'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadCurrent}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#D99B26] hover:bg-[#E5A93B] text-[#0B1117] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>导出当前文本</span>
            </button>
          </div>
        </div>

        {/* Collapsible Historical & Geospatial Sources Provenance Drawer */}
        {showSources && (
          <div className="px-5 py-3.5 bg-[#0D141D] border-b border-[#202B3A] grid grid-cols-2 gap-4 text-[11px] leading-relaxed shrink-0">
            <div className="space-y-1.5">
              <div className="font-semibold text-[#F5D38E]">传世史料与历史地理图集</div>
              <ul className="space-y-1 text-[#CBD5E1]">
                {HISTORICAL_AND_GEO_SOURCES.historical_texts.map((item) => (
                  <li key={item}>· {item}</li>
                ))}
                {HISTORICAL_AND_GEO_SOURCES.historical_geography_atlases.map((item) => (
                  <li key={item}>· {item}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-1.5">
              <div className="font-semibold text-[#7DD3FC]">真实地理数据源与建模边界说明</div>
              <ul className="space-y-1 text-[#CBD5E1]">
                {HISTORICAL_AND_GEO_SOURCES.geospatial_and_dem_sources.map((item) => (
                  <li key={item}>· {item}</li>
                ))}
                {HISTORICAL_AND_GEO_SOURCES.modeling_notes.map((item) => (
                  <li key={item} className="text-[#94A3B8]">
                    · {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {/* GeoJSON Feature Count Summary Bar */}
        {activeFormat === 'geojson' && masterGeoJSON && (
          <div className="px-5 py-2 bg-[#0C121A] border-b border-[#1D2735] flex items-center gap-2 text-[11px] text-[#8B9BB0] font-mono tabular-nums overflow-x-auto shrink-0">
            <span>城池 {masterGeoJSON.metadata.counts.settlements}</span>
            <span aria-hidden="true">·</span>
            <span>关隘津渡 {masterGeoJSON.metadata.counts.chokepoints}</span>
            <span aria-hidden="true">·</span>
            <span>水陆通道 {masterGeoJSON.metadata.counts.routes}</span>
            <span aria-hidden="true">·</span>
            <span>疆域面 {masterGeoJSON.metadata.counts.territories}</span>
            <span aria-hidden="true">·</span>
            <span>古河道 {masterGeoJSON.metadata.counts.rivers}</span>
            <span aria-hidden="true">·</span>
            <span>古泽 {masterGeoJSON.metadata.counts.marshes}</span>
            <span aria-hidden="true">·</span>
            <span>山脉 {masterGeoJSON.metadata.counts.mountain_ridges}</span>
            <span aria-hidden="true">·</span>
            <span>地理区块 {masterGeoJSON.metadata.counts.geo_regions}</span>
          </div>
        )}

        {/* Blender 3D Terrain Asset Pack + Strategic Analysis Rasters */}
        {activeFormat === 'raster_regions' && (
          <div className="px-5 py-4 bg-[#0D141C] border-b border-[#202B3A] space-y-4 max-h-[50vh] overflow-y-auto shrink-0">
            {/* Group 1: Blender 3D Modeling Asset Pack (OpenGL +Y) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[#F5D38E]">
                  Blender 3D 建模资产包（OpenGL +Y 朝上 · Non-Color · 纯净真实海拔）
                </div>
                <span className="text-[11px] font-mono text-[#64748B]">
                  {hdWidth}×{hdHeight} · EPSG:4326 (100°E–126°E, 25°N–43°N)
                </span>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {/* 1. True 16-bit Heightmap (PNG + .r16) */}
                <div className="flex items-center gap-3 p-3 rounded-md bg-[#111822] border border-[#D99B26]/40 min-w-0">
                  {rasterPreviews.height16 ? (
                    <img
                      src={rasterPreviews.height16}
                      alt="16-bit 高精度高度图"
                      className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16] object-cover"
                    />
                  ) : (
                    <div className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16]" />
                  )}
                  <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[#E6EDF3] truncate">
                      16-bit 高精度高度图
                    </div>
                    <div className="text-[11px] text-[#8B9BB0] leading-snug">
                      纯净 SRTM · 0–6000m (65536 级无台阶，未下挖河床)
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          triggerBinaryDownload(
                            `dem_heightmap_16bit_${hdWidth}x${hdHeight}.png`,
                            encodeHeightmap16Png(dem),
                            'image/png'
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#D99B26] hover:bg-[#E5A93B] text-[#0B1117] rounded transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                        <span>16-bit PNG</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerBinaryDownload(
                            `dem_heightmap_16bit_${hdWidth}x${hdHeight}.r16`,
                            encodeHeightmapR16(dem),
                            'application/octet-stream'
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                        <span>.r16</span>
                      </button>
                    </div>
                  </div>
                </div>

                {[
                  {
                    title: '水体与海陆掩膜',
                    meta: 'R海洋 · G古湖(255)/古沼(140) · B当前时期河网',
                    filename: `water_mask_${era}_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.waterMask,
                  },
                  {
                    title: '地表材质权重图 (Splatmap)',
                    meta: 'R平原 · G丘陵黄土 · B山地裸岩 · 1-RGB高寒雪线',
                    filename: `biome_splatmap_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.biomeSplat,
                  },
                  {
                    title: '切线空间法线图 (Normal)',
                    meta: 'Blender OpenGL (+Y 朝北) · 3×3 Sobel 真实大地间距',
                    filename: `normal_map_opengl_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.normalOpenGL,
                  },
                  {
                    title: '真实坡度图 (Slope)',
                    meta: '线性 0°–25° 灰度 · 驱动陡崖岩石与缓坡植被混合',
                    filename: `slope_map_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.slopeMap,
                  },
                  {
                    title: '河流流向图 (Flowmap)',
                    meta: 'R东向 · G北向(+Y) · B坡降流速 · 顺流方向羽化',
                    filename: `river_flowmap_opengl_${era}_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.flowmapOpenGL,
                  },
                ].map((item) => (
                  <div
                    key={item.filename}
                    className="flex items-center gap-3 p-3 rounded-md bg-[#111822] border border-[#243040] min-w-0"
                  >
                    {item.url ? (
                      <img
                        src={item.url}
                        alt={item.title}
                        className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16] object-cover"
                      />
                    ) : (
                      <div className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16]" />
                    )}
                    <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#E6EDF3] truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-[#8B9BB0] leading-snug">{item.meta}</div>
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => triggerDataUrlDownload(item.filename, item.url)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Upload className="w-3 h-3" />
                          <span>导出 PNG</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Group 2: Strategic Traffic & Legacy 8-bit Rasters */}
            <div className="space-y-2.5 border-t border-[#1E293B] pt-3">
              <div className="text-xs font-medium text-[#94A3B8]">
                战略通行阻力与 8-bit 兼容栅格
              </div>
              <div className="grid grid-cols-3 gap-3">
                {[
                  {
                    title: '高清通行代价热图',
                    meta: `${hdWidth}×${hdHeight} · 绿/黄/红可视化 + 山影水系`,
                    filename: `cost_heatmap_visual_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.costHeatmap,
                  },
                  {
                    title: '引擎阻力灰度图',
                    meta: `${hdWidth}×${hdHeight} · 线性 1.0–8.0 通行阻力`,
                    filename: `cost_field_raw_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.costRaw,
                  },
                  {
                    title: '8-bit DEM 兼容预览图',
                    meta: `${hdWidth}×${hdHeight} · 线性 0–4500m 8-bit 灰度`,
                    filename: `dem_heightmap_${hdWidth}x${hdHeight}.png`,
                    url: rasterPreviews.demHeight,
                  },
                ].map((item) => (
                  <div
                    key={item.filename}
                    className="flex items-center gap-3 p-3 rounded-md bg-[#111822] border border-[#243040] min-w-0"
                  >
                    {item.url ? (
                      <img
                        src={item.url}
                        alt={item.title}
                        className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16] object-cover"
                      />
                    ) : (
                      <div className="w-[92px] h-[72px] shrink-0 rounded border border-[#2C3A4D] bg-[#090F16]" />
                    )}
                    <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#E6EDF3] truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-[#8B9BB0] tabular-nums leading-snug">
                        {item.meta}
                      </div>
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => triggerDataUrlDownload(item.filename, item.url)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Upload className="w-3 h-3" />
                          <span>导出 PNG</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Paradox Province ID Bitmap Preview Banner */}
        {activeFormat === 'paradox' && provincePngUrl && (
          <div className="px-5 py-4 bg-[#0D141C] border-b border-[#202B3A] flex items-center gap-6 shrink-0">
            <img
              src={provincePngUrl}
              alt="Paradox Style Province ID Map"
              className="w-[210px] h-[164px] border border-[#2C3A4D] rounded bg-[#090F16]"
              style={{ imageRendering: 'pixelated' }}
            />
            <div className="flex flex-col gap-2 max-w-xl">
              <div className="text-xs font-semibold text-[#E6EDF3]">
                provinces.png — 无抗锯齿唯一 RGB 索引位图（Clausewitz 引擎标准）
              </div>
              <p className="text-xs text-[#8B9BB0] leading-relaxed">
                Paradox（欧陆风云、十字军之王、维多利亚）核心地图机制：每个城池/省份在位图中拥有唯一的精确 RGB 值，引擎通过读取像素 RGB 与下方 <code className="text-[#CBD5E1]">definition.csv</code>（已含地理区块列）及 <code className="text-[#CBD5E1]">adjacencies.csv</code>（已含水陆通道正式名）对照实现像素级归属查询。
              </p>
              <div>
                <button
                  type="button"
                  onClick={() => triggerDataUrlDownload('provinces.png', provincePngUrl)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>导出 provinces.png ({voronoi.width}×{voronoi.height})</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Code Viewer */}
        <div className="flex-1 overflow-auto p-5 bg-[#090F16]">
          <pre className="text-xs leading-relaxed font-mono text-[#CBD5E1] whitespace-pre select-text">
            {previewText}
          </pre>
          {isPreviewTruncated && (
            <div className="mt-4 p-3 rounded-md bg-[#111822] border border-[#243040] flex items-center justify-between gap-4 text-xs text-[#94A3B8]">
              <span>
                为防止浏览器大文本渲染卡顿与内存飙升，预览已节选前 {(PREVIEW_CHAR_LIMIT / 1000).toFixed(0)}k 字符（复制与导出文件始终包含 100% 完整数据）。
              </span>
              <button
                type="button"
                onClick={() => setShowFullPreview(true)}
                className="px-3 py-1.5 text-xs font-medium bg-[#182230] hover:bg-[#223145] border border-[#2A384A] rounded text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                展开全部文本
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
