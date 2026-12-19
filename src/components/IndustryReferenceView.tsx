import React from 'react';
import { ArrowRight } from 'lucide-react';

interface IndustryReferenceViewProps {
  onTryMode: (mode: 'hybrid' | 'cost' | 'province_id', geoRegions?: boolean) => void;
}

export const IndustryReferenceView: React.FC<IndustryReferenceViewProps> = ({ onTryMode }) => {
  const pipelineStages = [
    {
      num: '01',
      title: '真实 DEM 与古地理覆写',
      input: 'SRTM 90m / GEBCO 高程 + 谭其骧《中国历史地图集》矢量',
      output: 'historical_dem.tif + paleo_rivers.geojson',
      detail:
        '现代高程图不能直接使用：需先覆写春秋战国古黄河故道（北流经巨鹿泽入渤海）、云梦泽、大野泽与古海岸线，并对关中、中原、巴蜀做适度策略性空间拉伸。',
    },
    {
      num: '02',
      title: '城池与关隘锚点校准',
      input: '历史城池点位、关隘津渡、山脉阻隔脊线',
      output: 'anchors_master.geojson（唯一真源）',
      detail:
        '美术建 3D 地形前，策划先在二维地理画布中校准经纬度、辐射权重（voronoi_weight）以及山川阻隔强度，确保咸阳、函谷关、洛邑等战略节点间距合理。',
    },
    {
      num: '03',
      title: '代价加权 Voronoi 与寻路图演算',
      input: '坡度/山脉/河流通行代价栅格 + 城池种子点',
      output: 'territories.geojson + provinces.png + topology_graph.json',
      detail:
        '摒弃直线欧氏 Voronoi，改用多源 Dijkstra 测地线扩散，使疆域边界自动贴合秦岭、太行与江河，自动提取邻接关系并识别“山脉阻隔边界”与“关隘通道”。',
    },
    {
      num: '04',
      title: '引擎资产烘焙（最后一步）',
      input: '定版 GeoJSON + 校准后高度图',
      output: '3D Terrain Mesh / Splatmap / 河流 Spline / NavMesh / Hex Grid',
      detail:
        '逻辑拓扑与玩法平衡在二维数据层验证无误后，再通过程序化脚本（Houdini / Unity / Unreal / Blender）批量生成最终 3D 地形模型与水墨或写实材质。',
    },
  ];

  const studioCases = [
    {
      studio: 'Paradox Interactive（EU4 / CK3 / Victoria 3）',
      architecture: 'RGB 索引位图（provinces.bmp）+ 文本拓扑表',
      files: ['provinces.bmp', 'definition.csv', 'adjacencies.csv', 'heightmap.png', 'rivers.bmp'],
      whyItWorks:
        '全地图用一张无抗锯齿 PNG/BMP 给数千个省份分配唯一 RGB 颜色，引擎启动时扫描像素边界自动生成邻接图，再用 adjacencies.csv 补充海峡、山隘与不可通行边。策划用 Photoshop 或 QGIS 即可直接改疆界。',
      actionLabel: '在工作台预览 P 社 Province ID 视图',
      onAction: () => onTryMode('province_id', false),
    },
    {
      studio: 'Creative Assembly（全面战争：三国）',
      architecture: '区域逻辑掩码 + 连续导航网格（Campaign NavMesh）',
      files: ['region_mask.tga', 'heightmap_16bit.raw', 'terrain_cost_grid', 'settlement_slots.xml'],
      whyItWorks:
        '大地图上军队可自由移动，但底层严格受通行代价热图（坡度、森林、河流浅滩、山谷走廊）约束，从而让玩家在大地图上自然形成“依托函谷关、虎牢关伏击与卡位”的真实战略纵深。',
      actionLabel: '在工作台预览全战通行代价热图',
      onAction: () => onTryMode('cost', false),
    },
    {
      studio: 'P社区域视图 / 率土之滨 · 全面战争州郡大区',
      architecture: '自然地理区块（Geographic Regions / 州郡大区）',
      files: ['region.txt', 'area.txt', 'macro_regions.geojson', 'climate_supply.json'],
      whyItWorks:
        '大战略游戏普遍在“城池/省份”之上抽象一层按山川盆地划分的地理区块（如关中盆地、江汉平原、巴蜀盆地、三晋高原、齐鲁海岱等）。既帮助玩家一眼看懂战略大局，也直接承载大区占领加成、气候粮产与 AI 战略重心。',
      actionLabel: '在工作台预览「地理区块」图层',
      onAction: () => onTryMode('hybrid', true),
    },
  ];

  return (
    <div className="flex-1 h-full overflow-y-auto bg-[#0B1117]">
      <div className="max-w-5xl mx-auto px-8 py-8 flex flex-col gap-10">
        {/* Editorial Intro */}
        <section className="max-w-3xl">
          <h1 className="text-2xl font-semibold text-[#E6EDF3] tracking-tight">
            SLG 大地图的成熟工业生产管线
          </h1>
          <p className="mt-2.5 text-sm text-[#8B9BB0] leading-relaxed">
            无论是 Paradox、Creative Assembly 还是光荣，成熟 SLG 团队都不会一上来在 3D 软件里手雕整张中国地形。核心原则是
            <span className="text-[#E6EDF3] font-medium">「地理矢量与拓扑数据先行，3D 模型作为最终编译产物」</span>
            ——这样策划可以随时微调城池位置、增删关隘或重划疆界，而不必返工美术模型。
          </p>
        </section>

        {/* 4-Stage Pipeline */}
        <section>
          <h2 className="text-sm font-semibold text-[#CBD5E1] mb-4">
            四阶段数据驱动管线（从考据到建模）
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pipelineStages.map((stage) => (
              <div
                key={stage.num}
                className="p-5 bg-[#111822] border border-[#202B3A] rounded-md flex flex-col gap-2.5"
              >
                <div className="flex items-baseline gap-2.5">
                  <span className="text-xs font-mono font-semibold text-[#D99B26]">
                    {stage.num}.
                  </span>
                  <h3 className="text-sm font-semibold text-[#E6EDF3]">{stage.title}</h3>
                </div>
                <p className="text-xs text-[#8B9BB0] leading-relaxed">{stage.detail}</p>
                <div className="mt-auto pt-3 border-t border-[#1C2634] flex flex-col gap-1 text-[11px]">
                  <div className="text-[#64748B]">
                    输入：<span className="text-[#94A3B8]">{stage.input}</span>
                  </div>
                  <div className="text-[#64748B]">
                    输出：<span className="font-mono text-[#CBD5E1]">{stage.output}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Mature Studio Case Studies */}
        <section>
          <h2 className="text-sm font-semibold text-[#CBD5E1] mb-4">
            三大成熟行业案例对照与实践映射
          </h2>
          <div className="flex flex-col divide-y divide-[#202B3A] border border-[#202B3A] rounded-md bg-[#111822]">
            {studioCases.map((item) => (
              <div key={item.studio} className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-5">
                <div className="flex-1 flex flex-col gap-2">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="text-sm font-semibold text-[#E6EDF3]">{item.studio}</h3>
                    <span className="text-xs text-[#D99B26]">{item.architecture}</span>
                  </div>
                  <p className="text-xs text-[#8B9BB0] leading-relaxed">{item.whyItWorks}</p>
                  <div className="text-[11px] text-[#64748B] font-mono pt-1">
                    典型数据文件：{item.files.join(' · ')}
                  </div>
                </div>
                <div className="shrink-0 flex items-center">
                  <button
                    type="button"
                    onClick={item.onAction}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#182230] hover:bg-[#223246] border border-[#2C3B4E] rounded text-[#E6EDF3] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <span>{item.actionLabel}</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#D99B26]" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Practical Recommendation for Indie/Small Teams */}
        <section className="p-5 bg-[#0E151E] border border-[#243040] rounded-md">
          <h2 className="text-sm font-semibold text-[#E6EDF3]">
            给春秋战国独立 SLG 项目的落地建议
          </h2>
          <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-5 text-xs text-[#8B9BB0] leading-relaxed">
            <div>
              <div className="text-[#CBD5E1] font-medium mb-1">1. 先锁死 GeoJSON 真源</div>
              <p>
                用标准 GeoJSON 维护城池、关隘、古水系和邻接表，既能用本工作台快速验证 Voronoi 边界，也能无缝拖入免费开源的 QGIS 叠加真实 SRTM 90m DEM 精细校准。
              </p>
            </div>
            <div>
              <div className="text-[#CBD5E1] font-medium mb-1">2. 用程序化规则跑通玩法</div>
              <p>
                不要急着雕山建城。先直接读取导出的 <code className="text-[#CBD5E1]">slg_runtime_topology.json</code> 和 <code className="text-[#CBD5E1]">provinces.png</code>，在白模/二维地图上把行军、粮道、关隘攻防和 AI 扩张跑通。
              </p>
            </div>
            <div>
              <div className="text-[#CBD5E1] font-medium mb-1">3. 最后再程序化烘焙 3D</div>
              <p>
                玩法定型后，把定版 DEM 高度图导入 Unity Terrain / Unreal Landscape，再按 GeoJSON 中的河流折线自动挖河床、按城池坐标自动摆放 3D 城池 Prefab。
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
