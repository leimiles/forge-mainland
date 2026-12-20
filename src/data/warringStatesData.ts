import {
  Chokepoint,
  ChokepointFactionId,
  EraId,
  FactionId,
  FactionInfo,
  GeoBounds,
  GeoRegionId,
  GeoRegionInfo,
  GraphNodeInfo,
  HydraulicLandmark,
  LinearFeature,
  MarshZone,
  RiverBasinId,
  RiverChannelScale,
  RiverCrossRule,
  RiverFleetCapacity,
  RiverFlowRegime,
  RiverReachScale,
  RiverTier,
  RouteEdge,
  Settlement,
  WaterBodyPassability,
  WaterDepthClass,
  WaterNavigationClass,
} from '../types/mapTypes';

export const CHINA_BOUNDS: GeoBounds = {
  lonMin: 102.0,
  lonMax: 123.5,
  latMin: 25.5,
  latMax: 42.0,
};

export const ERA_METADATA: Record<EraId, { label: string; year: string; summary: string }> = {
  pingwang_dongqian: {
    label: '平王东迁',
    year: '前 770 年',
    summary: '犬戎破镐京，周平王东迁洛邑，秦襄公始列诸侯。王室初迁畿内尚存，齐晋秦楚未成霸业，西戎北狄东夷东胡与南方百越环伺四境。',
  },
  sanjia_fenjin: {
    label: '三家分晋',
    year: '前 403 年',
    summary: '周威烈王初命韩、赵、魏为诸侯，赵已并代地，西戎义渠、林胡北狄、辽东东胡与江南百越仍踞四境。',
  },
  zhanguo_qixiong: {
    label: '战国七雄',
    year: '前 260 年',
    summary: '秦灭巴蜀义渠并拔楚郢都，燕拓辽东，楚东迁陈郢，阴山塞外匈奴南逼长城，东南瓯闽百越犹保武夷之外，长平之战一触即发。',
  },
};

/**
 * Historically extant states & frontier peoples for each era slice (strictly filtered by primary annals:
 * 左传 / 史记世家与匈奴列传 / 东越列传 / 竹书纪年 / 资治通鉴 / 华阳国志 / 后汉书·西羌传)
 */
export const ERA_ACTIVE_FACTIONS: Record<EraId, FactionId[]> = {
  // 前 770 年（平王东迁 · 东周开端）：犬戎据关中丰镐，秦襄公始封西陲，晋尚在晋南，楚尚居丹阳，莱夷淮夷与湘赣浙闽百越尚存
  pingwang_dongqian: [
    'zhou',
    'jin',
    'qin',
    'qi',
    'chu',
    'song',
    'lu',
    'zheng',
    'chen',
    'wey',
    'yan',
    'wu',
    'yue',
    'shu',
    'yiqu',
    'beidi',
    'donghu',
    'dongyi',
    'baiyue',
  ],
  // 前 403 年（三家分晋）：陈(前478)、吴(前473)、古代(前457)、莱夷与淮夷已并入齐楚；楚已据长沙，干越与瓯闽百越仍踞赣浙闽
  sanjia_fenjin: [
    'zhou',
    'wei',
    'zhao',
    'han',
    'qin',
    'chu',
    'qi',
    'yan',
    'yue',
    'song',
    'lu',
    'zheng',
    'wey',
    'shu',
    'jin',
    'yiqu',
    'beidi',
    'donghu',
    'baiyue',
  ],
  // 前 260 年（长平之战）：义渠(前272亡于秦)、东胡已东退辽东外；塞外匈奴南逼长城，东南东瓯闽越（百越）犹立于武夷之外
  zhanguo_qixiong: ['qin', 'chu', 'qi', 'zhao', 'wei', 'han', 'yan', 'zhou', 'lu', 'wey', 'xiongnu', 'baiyue'],
};

export const FACTIONS: Record<FactionId, FactionInfo> = {
  // 秦尚黑（水德玄黑）
  qin: { id: 'qin', name: '秦国', shortName: '秦', color: '#3D4654', strokeColor: '#8B9BB4', textColor: '#E2E8F0' },
  // 楚尚赤（祝融火德 / 楚漆朱红）
  chu: { id: 'chu', name: '楚国', shortName: '楚', color: '#A63A32', strokeColor: '#E06C63', textColor: '#FEE2E2' },
  // 齐尚青（东方碧青 / 海青）
  qi: { id: 'qi', name: '齐国', shortName: '齐', color: '#267365', strokeColor: '#4EB5A3', textColor: '#CCFBF1' },
  // 赵（承晋绛脉 · 绛紫，与楚红/秦黑/燕蓝/魏金清晰区分）
  zhao: { id: 'zhao', name: '赵国', shortName: '赵', color: '#7A4B8A', strokeColor: '#B57EC9', textColor: '#F3E8FF' },
  // 魏（中原土德 · 琥珀鎏金）
  wei: { id: 'wei', name: '魏国', shortName: '魏', color: '#A87C2D', strokeColor: '#DFB15B', textColor: '#FEF3C7' },
  // 韩（三晋青铜 · 橄榄苍绿）
  han: { id: 'han', name: '韩国', shortName: '韩', color: '#4F7742', strokeColor: '#82B370', textColor: '#ECFCCB' },
  // 燕（北方玄青 · 靛蓝）
  yan: { id: 'yan', name: '燕国', shortName: '燕', color: '#2F568F', strokeColor: '#6394D8', textColor: '#DBEAFE' },
  // 周王畿（周人尚赤 · 王畿丹金，兼顾尚赤与王室标识且不与楚红混色）
  zhou: { id: 'zhou', name: '周王畿', shortName: '周', color: '#C75B2A', strokeColor: '#F29463', textColor: '#FFEDD5' },
  // 宋（殷商后裔 · 尚白月银）
  song: { id: 'song', name: '宋国', shortName: '宋', color: '#9BA6B2', strokeColor: '#D8E1EB', textColor: '#F8FAFC' },
  // 鲁（松柏青绿）
  lu: { id: 'lu', name: '鲁国', shortName: '鲁', color: '#4B7D54', strokeColor: '#7FB889', textColor: '#DCFCE7' },
  // 巴蜀（三星堆青铜苍翠）
  shu: { id: 'shu', name: '巴蜀', shortName: '蜀', color: '#4E7351', strokeColor: '#82AB85', textColor: '#DCFCE7' },
  // 吴（江南水师湖蓝）
  wu: { id: 'wu', name: '吴国', shortName: '吴', color: '#2B6E8C', strokeColor: '#5BA9CC', textColor: '#E0F2FE' },
  // 越（浙东翠黛青绿）
  yue: { id: 'yue', name: '越国', shortName: '越', color: '#2E7860', strokeColor: '#5CB598', textColor: '#D1FAE5' },
  // 晋（都绛 · 绛紫）
  jin: { id: 'jin', name: '晋国', shortName: '晋', color: '#754A82', strokeColor: '#B27EC2', textColor: '#F3E8FF' },
  // 郑（中原赭金）
  zheng: { id: 'zheng', name: '郑国', shortName: '郑', color: '#9E7735', strokeColor: '#D6AC60', textColor: '#FEF3C7' },
  // 陈（淮北草褐绿）
  chen: { id: 'chen', name: '陈国', shortName: '陈', color: '#637A48', strokeColor: '#95B074', textColor: '#ECFCCB' },
  // 卫（河内灰蓝）
  wey: { id: 'wey', name: '卫国', shortName: '卫', color: '#4C6C8F', strokeColor: '#81A5CC', textColor: '#E0F2FE' },
  // 西戎 · 犬戎与义渠（黄土高原赭陶色）
  yiqu: { id: 'yiqu', name: '西戎', shortName: '西戎', color: '#B0623A', strokeColor: '#E3946B', textColor: '#FFEDD5' },
  // 北狄 · 诸狄与林胡楼烦（塞北苍岩灰褐）
  beidi: { id: 'beidi', name: '北狄', shortName: '北狄', color: '#6E655A', strokeColor: '#A89E91', textColor: '#F5F5F4' },
  // 东胡 · 山戎（东北霜松青灰）
  donghu: { id: 'donghu', name: '东胡', shortName: '东胡', color: '#4B7A78', strokeColor: '#82B8B5', textColor: '#CCFBF1' },
  // 东夷 · 莱夷、莒与淮夷（东海古陶褐黄）
  dongyi: { id: 'dongyi', name: '东夷', shortName: '东夷', color: '#846E42', strokeColor: '#BAA270', textColor: '#FEF3C7' },
  // 匈奴（阴山草原铁锈赤褐）
  xiongnu: { id: 'xiongnu', name: '匈奴', shortName: '匈奴', color: '#8E4438', strokeColor: '#CC7B6E', textColor: '#FEE2E2' },
  // 百越 · 扬越、干越、瓯越与闽越（南方竹青苔绿，与楚朱红、越黛青清晰区分）
  baiyue: { id: 'baiyue', name: '百越', shortName: '百越', color: '#7C8736', strokeColor: '#B5C45E', textColor: '#F7FEE7' },
};

export const GEO_REGIONS: Record<GeoRegionId, GeoRegionInfo> = {
  guanzhong: {
    id: 'guanzhong',
    name: '关中盆地',
    color: '#B58238',
    strokeColor: '#E5B463',
    textColor: '#FEF3C7',
    summary: '渭水冲积沃野，南屏秦岭、东扼函谷，四塞之地。',
  },
  bashu: {
    id: 'bashu',
    name: '巴蜀盆地',
    color: '#5C8A4B',
    strokeColor: '#8FC27A',
    textColor: '#ECFCCB',
    summary: '四周高山环抱之天府盆地，水网丰沛、易守难攻。',
  },
  hanzhong: {
    id: 'hanzhong',
    name: '汉中谷地',
    color: '#3F807A',
    strokeColor: '#6EB8B0',
    textColor: '#CCFBF1',
    summary: '秦岭与大巴山之间的汉水上游盆地，秦蜀楚咽喉。',
  },
  sanjin: {
    id: 'sanjin',
    name: '三晋高原',
    color: '#A85544',
    strokeColor: '#D98270',
    textColor: '#FEE2E2',
    summary: '太行与吕梁之间的汾河谷地与上党高原，表里山河。',
  },
  zhongyuan: {
    id: 'zhongyuan',
    name: '中原腹地',
    color: '#B8943E',
    strokeColor: '#E6C46C',
    textColor: '#FEF9C3',
    summary: '伊洛盆地与黄淮冲积平原核心，四战之冲、礼乐中心。',
  },
  hebei: {
    id: 'hebei',
    name: '河北平原',
    color: '#4B749C',
    strokeColor: '#7EAAD4',
    textColor: '#DBEAFE',
    summary: '太行以东、燕山以南之华北平原北翼，古黄河故道纵贯。',
  },
  liaodong: {
    id: 'liaodong',
    name: '辽东平原',
    color: '#52629A',
    strokeColor: '#8495CC',
    textColor: '#E0E7FF',
    summary: '辽河下游与辽西走廊东端，东北边疆农牧交错带。',
  },
  qilu: {
    id: 'qilu',
    name: '齐鲁海岱',
    color: '#388264',
    strokeColor: '#66B594',
    textColor: '#D1FAE5',
    summary: '泰山沂蒙丘陵与胶东半岛，负海带山、渔盐桑麻富庶。',
  },
  jianghan: {
    id: 'jianghan',
    name: '江汉平原',
    color: '#2D7C96',
    strokeColor: '#5EB2CC',
    textColor: '#CFFAFE',
    summary: '长江中游与汉水南阳盆地，云梦大泽广布，楚国腹心。',
  },
  jianghuai: {
    id: 'jianghuai',
    name: '江淮平原',
    color: '#4D876E',
    strokeColor: '#7EB89E',
    textColor: '#D1FAE5',
    summary: '淮河中下游与颍水流域，连接中原与江南之水陆过渡带。',
  },
  jiangnan: {
    id: 'jiangnan',
    name: '江南吴越',
    color: '#398682',
    strokeColor: '#6BB8B3',
    textColor: '#CCFBF1',
    summary: '太湖流域与钱塘江两岸水乡，吴越泽国、水师纵横。',
  },
  xiangnan: {
    id: 'xiangnan',
    name: '湘南丘陵',
    color: '#607B56',
    strokeColor: '#8FAD83',
    textColor: '#ECFCCB',
    summary: '湘江谷地与江南丘陵，矿产稻作富集之楚南纵深。',
  },
};

/**
 * 依据中国自然山川地理分界（秦岭-大巴山、太行山、黄河龙门峡谷、桐柏-大别山、长江、淮河、山海关）
 * 严格按经纬度坐标实时判定城池所属的自然地理大区，不依赖人工手动指定。
 */
export function inferGeoRegionFromLonLat(lon: number, lat: number): GeoRegionId {
  // 1. 辽东平原：山海关/燕山东端以东、渤海以北
  if (lon >= 119.6 && lat >= 38.6) return 'liaodong';

  // 2. 巴蜀盆地：巫山三峡以西、米仓-大巴山以南
  if (lon <= 109.15 && lat <= 32.35) return 'bashu';

  // 3. 汉中谷地：秦岭主脊与大巴山之间，丹江口以西
  if (lon <= 110.25 && lat > 32.35 && lat <= 33.85) return 'hanzhong';

  // 4. 关中盆地：秦岭以北、黄河龙门-潼关南北峡谷以西
  if (lon <= 110.55 && lat > 33.85) return 'guanzhong';

  // 5. 三晋高原：黄河峡谷以东、太行山脉东北-西南走向脊线以西、中条-南太行崖缘以北
  const taihangRidgeLon = 113.6 + (lat - 35.1) * 0.42;
  if (lon > 110.55 && lon <= taihangRidgeLon && ((lon <= 112.45 && lat >= 34.85) || lat >= 35.35)) {
    return 'sanjin';
  }

  // 6. 齐鲁海岱：济水-黄河下游以东、泗水-淮北分水岭以北、渤海南岸以南
  if (lon >= 115.8 && lat >= 34.65 && lat <= 38.1) return 'qilu';

  // 7. 河北平原：太行山以东、漳河-古黄河故道以北的华北平原北部
  if (lat >= 35.85) return 'hebei';

  // 8. 江南吴越：长江下游以南、太湖-钱塘江流域及皖南浙北丘陵
  if ((lon >= 117.8 && lat <= 32.35) || (lon >= 116.6 && lat <= 31.35)) return 'jiangnan';

  // 9. 湘南丘陵：洞庭湖与长江中游以南、武陵山以东
  if (lat <= 29.75 && lon > 109.15 && lon < 116.6) return 'xiangnan';

  // 10. 江汉平原：秦岭-伏牛山以南、桐柏-大别山以西的汉水与江汉-南阳盆地
  if (lat < 33.85 && lon < 114.15) return 'jianghan';

  // 11. 江淮平原：桐柏-大别山以东、淮河-颍水流域至长江北岸
  if (lon >= 114.15 && ((lon < 116.0 && lat < 34.08) || (lon >= 116.0 && lat < 34.65))) {
    return 'jianghuai';
  }

  // 12. 中原腹地：伊洛盆地、河内与豫东黄淮冲积扇核心区
  return 'zhongyuan';
}

export function getSettlementGeoRegionId(s: Pick<Settlement, 'lon' | 'lat'>): GeoRegionId {
  return inferGeoRegionFromLonLat(s.lon, s.lat);
}

export function getSettlementDisplayName(
  s: Pick<Settlement, 'name' | 'nameByEra'>,
  era: EraId
): string {
  const eraName = s.nameByEra?.[era];
  return eraName && eraName.trim() ? eraName.trim() : s.name;
}

export const INITIAL_SETTLEMENTS: Settlement[] = [
  // 关中与巴蜀
  {
    id: 'city_xianyang',
    name: '咸阳',
    nameByEra: { pingwang_dongqian: '丰镐', sanjia_fenjin: '泾阳', zhanguo_qixiong: '咸阳' },
    modernRef: '陕西咸阳东北（宗周丰镐 / 秦泾阳故地）',
    lon: 108.76,
    lat: 34.41,
    tier: 'mega',
    voronoiWeight: 1.32,
    factionByEra: { pingwang_dongqian: 'yiqu', sanjia_fenjin: 'qin', zhanguo_qixiong: 'qin' },
    provinceRgb: [94, 114, 140],
    note: '西周丰镐宗周故地，前771年犬戎破镐京占据关中东段，秦文公东伐收复；战国初秦居泾阳—雍城一线（前383年迁栎阳），前350年秦孝公商鞅筑咸阳迁都。',
  },
  {
    id: 'city_yongcheng',
    name: '雍城',
    nameByEra: { pingwang_dongqian: '汧邑', sanjia_fenjin: '雍城', zhanguo_qixiong: '雍城' },
    modernRef: '陕西宝鸡凤翔（近古汧邑）',
    lon: 107.39,
    lat: 34.52,
    tier: 'large',
    voronoiWeight: 1.05,
    factionByEra: { pingwang_dongqian: 'qin', sanjia_fenjin: 'qin', zhanguo_qixiong: 'qin' },
    provinceRgb: [112, 132, 160],
    note: '前770年秦襄公护平王东迁始列诸侯，初居汧邑；前677年秦德公迁都雍城，西控陇右与散关古道。',
  },
  {
    id: 'city_yiqu',
    name: '义渠',
    modernRef: '甘肃庆阳宁县（义渠故城）',
    lon: 107.92,
    lat: 35.50,
    tier: 'medium',
    voronoiWeight: 1.02,
    factionByEra: { pingwang_dongqian: 'yiqu', sanjia_fenjin: 'yiqu', zhanguo_qixiong: 'qin' },
    provinceRgb: [176, 108, 66],
    note: '西戎（犬戎与义渠诸部）盘踞之泾水上游黄土高原；前272年秦宣太后灭义渠，置北地郡。',
  },
  {
    id: 'city_hanzhong',
    name: '汉中',
    nameByEra: { pingwang_dongqian: '南郑', sanjia_fenjin: '南郑', zhanguo_qixiong: '汉中' },
    modernRef: '陕西汉中（南郑）',
    lon: 107.03,
    lat: 33.07,
    tier: 'large',
    voronoiWeight: 1.08,
    factionByEra: { pingwang_dongqian: 'shu', sanjia_fenjin: 'qin', zhanguo_qixiong: 'qin' },
    provinceRgb: [78, 146, 134],
    note: '秦岭与大巴山之间的盆地咽喉（先秦称南郑），东周初为褒国故地与秦蜀交界，前451年秦筑南郑、前387年一度为蜀所夺，前312年秦复取并置汉中郡。',
  },
  {
    id: 'city_chengdu',
    name: '成都',
    modernRef: '四川成都',
    lon: 104.07,
    lat: 30.67,
    tier: 'mega',
    voronoiWeight: 1.38,
    factionByEra: { pingwang_dongqian: 'shu', sanjia_fenjin: 'shu', zhanguo_qixiong: 'qin' },
    provinceRgb: [116, 148, 86],
    note: '古蜀王都，李冰治都江堰后成为秦国“天府”粮仓。',
  },
  {
    id: 'city_jiangzhou',
    name: '江州',
    modernRef: '重庆渝中（巴郡）',
    lon: 106.55,
    lat: 29.56,
    tier: 'large',
    voronoiWeight: 1.2,
    factionByEra: { pingwang_dongqian: 'shu', sanjia_fenjin: 'shu', zhanguo_qixiong: 'qin' },
    provinceRgb: [142, 168, 96],
    note: '巴国重镇，嘉陵江与长江交汇处，顺流可直逼楚西巫郡。',
  },

  // 中原核心（周、郑、韩、魏、卫、宋）
  {
    id: 'city_luoyi',
    name: '洛邑',
    modernRef: '河南洛阳',
    lon: 112.45,
    lat: 34.65,
    tier: 'mega',
    voronoiWeight: 0.92,
    factionByEra: { pingwang_dongqian: 'zhou', sanjia_fenjin: 'zhou', zhanguo_qixiong: 'zhou' },
    provinceRgb: [198, 168, 82],
    note: '前770年周平王东迁于此建立东周王城，位于伊洛盆地，西出函谷、东控虎牢。',
  },
  {
    id: 'city_xinzheng',
    name: '新郑',
    modernRef: '河南新郑',
    lon: 113.74,
    lat: 34.39,
    tier: 'large',
    voronoiWeight: 0.94,
    factionByEra: { pingwang_dongqian: 'zheng', sanjia_fenjin: 'zheng', zhanguo_qixiong: 'han' },
    provinceRgb: [176, 122, 56],
    note: '平王东迁之际郑武公灭郐与东虢定都于此；前375年韩灭郑迁都新郑，地处天下四战之冲。',
  },
  {
    id: 'city_yangzhai',
    name: '阳翟',
    nameByEra: { pingwang_dongqian: '栎邑', sanjia_fenjin: '阳翟', zhanguo_qixiong: '阳翟' },
    modernRef: '河南禹州（夏禹故都 / 郑栎邑）',
    lon: 113.47,
    lat: 34.15,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 0.88,
    factionByEra: { pingwang_dongqian: 'zheng', sanjia_fenjin: 'han', zhanguo_qixiong: 'han' },
    provinceRgb: [132, 166, 98],
    note: '春秋为郑国别都栎邑（《左传》郑厉公居栎）；前408年韩景侯自平阳迁都阳翟，为三家分晋时期韩国国都，前375年灭郑后迁新郑。',
  },
  {
    id: 'city_shangdang',
    name: '上党',
    nameByEra: { pingwang_dongqian: '潞邑', sanjia_fenjin: '上党', zhanguo_qixiong: '上党' },
    modernRef: '山西长治（古赤狄潞氏 / 长子）',
    lon: 113.05,
    lat: 36.13,
    tier: 'medium',
    voronoiWeight: 1.06,
    factionByEra: { pingwang_dongqian: 'beidi', sanjia_fenjin: 'han', zhanguo_qixiong: 'zhao' },
    provinceRgb: [196, 144, 72],
    note: '雄踞太行山脊之巅，“天下之脊”；东周初为赤狄潞氏（潞邑）所据，前594年晋景公灭赤狄入晋，战国成韩赵秦必争之咽喉。',
  },
  {
    id: 'city_jiang',
    name: '绛',
    nameByEra: { pingwang_dongqian: '翼', sanjia_fenjin: '绛', zhanguo_qixiong: '绛' },
    modernRef: '山西侯马—曲沃（晋都翼 / 新田）',
    lon: 111.46,
    lat: 35.62,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 0.78,
    factionByEra: { pingwang_dongqian: 'jin', sanjia_fenjin: 'jin', zhanguo_qixiong: 'qin' },
    provinceRgb: [142, 92, 164],
    note: '晋国世都：平王东迁时晋文侯仇都翼，前585年晋景公迁新田（新绛）；前403年三家分晋后晋公仅余绛、曲沃二邑，前376年绝祀，战国后期入秦河东郡。',
  },
  {
    id: 'city_anyi',
    name: '安邑',
    modernRef: '山西运城夏县',
    lon: 111.12,
    lat: 35.14,
    tier: 'large',
    voronoiWeight: 0.96,
    factionByEra: { pingwang_dongqian: 'jin', sanjia_fenjin: 'wei', zhanguo_qixiong: 'qin' },
    provinceRgb: [128, 102, 178],
    note: '晋南河东腹地，三家分晋后为魏国初都，盐池富饶、西扼蒲津茅津，前286年归秦。',
  },
  {
    id: 'city_daliang',
    name: '大梁',
    nameByEra: { pingwang_dongqian: '启封', sanjia_fenjin: '浚仪', zhanguo_qixiong: '大梁' },
    modernRef: '河南开封（古启封 / 浚仪）',
    lon: 114.35,
    lat: 34.79,
    tier: 'mega',
    voronoiWeight: 1.15,
    factionByEra: { pingwang_dongqian: 'zheng', sanjia_fenjin: 'wei', zhanguo_qixiong: 'wei' },
    provinceRgb: [108, 84, 158],
    note: '古启封、浚仪之地，东周初属郑国（郑庄公置启封）；前361年魏惠王迁都大梁，翌年开鸿沟连通济、淮水系，成中原漕运枢纽。',
  },
  {
    id: 'city_yewang',
    name: '野王',
    nameByEra: { pingwang_dongqian: '温邑', sanjia_fenjin: '野王', zhanguo_qixiong: '野王' },
    modernRef: '河南沁阳（河内温原故地）',
    lon: 112.95,
    lat: 35.09,
    tier: 'small',
    voronoiWeight: 0.86,
    factionByEra: { pingwang_dongqian: 'zhou', sanjia_fenjin: 'han', zhanguo_qixiong: 'qin' },
    provinceRgb: [148, 122, 198],
    note: '太行南麓河内重镇，平王东迁初尚属周王畿温、原之地，三家分晋后入韩成为韩国本土通往太行上党郡的唯一走廊；前262年秦将白起攻拔野王直接引发长平之战。',
  },
  {
    id: 'city_zhaoge',
    name: '朝歌',
    nameByEra: { pingwang_dongqian: '朝歌', sanjia_fenjin: '中牟', zhanguo_qixiong: '朝歌' },
    modernRef: '河南鹤壁淇县（卫都朝歌 / 赵都中牟）',
    lon: 114.20,
    lat: 35.61,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 0.86,
    factionByEra: { pingwang_dongqian: 'wey', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'wei' },
    provinceRgb: [110, 148, 188],
    note: '淇水重镇：前770年卫武公都朝歌（前660年为狄所破）；战国前期前424—前386年赵献侯、烈侯都中牟（今鹤壁西，紧邻朝歌）；战国后期属魏国河内朝歌。',
  },
  {
    id: 'city_puyang',
    name: '濮阳',
    nameByEra: { pingwang_dongqian: '帝丘', sanjia_fenjin: '帝丘', zhanguo_qixiong: '濮阳' },
    modernRef: '河南濮阳西南（古帝丘）',
    lon: 115.03,
    lat: 35.76,
    tier: 'medium',
    voronoiWeight: 0.78,
    factionByEra: { pingwang_dongqian: 'wey', sanjia_fenjin: 'wey', zhanguo_qixiong: 'wey' },
    provinceRgb: [86, 136, 182],
    note: '古帝丘之地，前629年卫成公迁都于此，卫国坚守近四百年；战国称濮阳，前241年秦拔濮阳置东郡。',
  },
  {
    id: 'city_suiyang',
    name: '睢阳',
    modernRef: '河南商丘',
    lon: 115.65,
    lat: 34.41,
    tier: 'large',
    voronoiWeight: 1.04,
    factionByEra: { pingwang_dongqian: 'song', sanjia_fenjin: 'song', zhanguo_qixiong: 'wei' },
    provinceRgb: [152, 134, 102],
    note: '宋国都城，居齐、楚、魏交界之沃野，前286年灭于齐魏楚三分。',
  },

  // 赵国与北疆
  {
    id: 'city_handan',
    name: '邯郸',
    modernRef: '河北邯郸',
    lon: 114.49,
    lat: 36.61,
    tier: 'mega',
    voronoiWeight: 1.18,
    factionByEra: { pingwang_dongqian: 'wey', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'zhao' },
    provinceRgb: [178, 76, 62],
    note: '西周至东周初属卫国北境（卫都朝歌），春秋中后期入晋、战国崛起为赵国都城，西倚太行、东望华北。',
  },
  {
    id: 'city_jinyang',
    name: '晋阳',
    nameByEra: { pingwang_dongqian: '大原', sanjia_fenjin: '晋阳', zhanguo_qixiong: '晋阳' },
    modernRef: '山西太原南（古大原）',
    lon: 112.48,
    lat: 37.71,
    tier: 'large',
    voronoiWeight: 1.2,
    factionByEra: { pingwang_dongqian: 'beidi', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'zhao' },
    provinceRgb: [198, 96, 82],
    note: '古大原之地，东周初为太原之戎与北狄盘踞，前541年晋魏舒败群狄于大原、前497年赵简子筑晋阳城，成赵氏发祥根基。',
  },
  {
    id: 'city_daijun',
    name: '代郡',
    nameByEra: { pingwang_dongqian: '代城', sanjia_fenjin: '代城', zhanguo_qixiong: '代郡' },
    modernRef: '河北蔚县代王城',
    lon: 114.72,
    lat: 39.88,
    tier: 'medium',
    voronoiWeight: 1.24,
    factionByEra: { pingwang_dongqian: 'beidi', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'zhao' },
    provinceRgb: [158, 62, 52],
    note: '春秋为北方狄族古代国都城（代城），前457年赵襄子灭代并入赵，战国赵武灵王后置代郡。',
  },
  {
    id: 'city_yinshan',
    name: '阴山',
    modernRef: '内蒙古呼和浩特北（阴山南麓）',
    lon: 111.18,
    lat: 41.05,
    tier: 'medium',
    voronoiWeight: 1.28,
    factionByEra: { pingwang_dongqian: 'beidi', sanjia_fenjin: 'beidi', zhanguo_qixiong: 'xiongnu' },
    provinceRgb: [132, 92, 76],
    note: '河套北缘与阴山草原牧场，春秋战国前期为北狄林胡、楼烦诸部所居，战国后期演进为匈奴南下前沿。',
  },

  // 燕国与辽东
  {
    id: 'city_ji',
    name: '蓟城',
    modernRef: '北京西城广安门',
    lon: 116.35,
    lat: 39.89,
    tier: 'mega',
    voronoiWeight: 1.25,
    factionByEra: { pingwang_dongqian: 'yan', sanjia_fenjin: 'yan', zhanguo_qixiong: 'yan' },
    provinceRgb: [62, 108, 174],
    note: '燕国上都，北倚燕山居庸，南控华北平原北端。',
  },
  {
    id: 'city_xiadu',
    name: '燕下都',
    nameByEra: { pingwang_dongqian: '武阳', sanjia_fenjin: '燕下都', zhanguo_qixiong: '燕下都' },
    modernRef: '河北易县武阳城',
    lon: 115.53,
    lat: 39.32,
    tier: 'medium',
    voronoiWeight: 1.05,
    factionByEra: { pingwang_dongqian: 'yan', sanjia_fenjin: 'yan', zhanguo_qixiong: 'yan' },
    provinceRgb: [82, 128, 194],
    note: '易水之滨燕国南部重镇，早期称武阳邑，战国营建为燕下都，依易水设防抗衡赵、齐。',
  },
  {
    id: 'city_xiangping',
    name: '襄平',
    nameByEra: { pingwang_dongqian: '东胡部', sanjia_fenjin: '东胡部', zhanguo_qixiong: '襄平' },
    modernRef: '辽宁辽阳',
    lon: 123.16,
    lat: 41.27,
    tier: 'large',
    voronoiWeight: 1.35,
    factionByEra: { pingwang_dongqian: 'donghu', sanjia_fenjin: 'donghu', zhanguo_qixiong: 'yan' },
    provinceRgb: [50, 92, 152],
    note: '春秋战国前期为山戎、东胡活动区，约前300年燕将秦开袭破东胡却地千余里后置辽东郡治襄平。',
  },

  // 齐国、鲁国与东夷
  {
    id: 'city_linzi',
    name: '临淄',
    modernRef: '山东淄博临淄',
    lon: 118.31,
    lat: 36.82,
    tier: 'mega',
    voronoiWeight: 1.26,
    factionByEra: { pingwang_dongqian: 'qi', sanjia_fenjin: 'qi', zhanguo_qixiong: 'qi' },
    provinceRgb: [56, 134, 96],
    note: '齐国都城，东周初齐庄公休养生息之基，后为春秋首霸之都与战国稷下学宫大都会。',
  },
  {
    id: 'city_jimo',
    name: '即墨',
    nameByEra: { pingwang_dongqian: '莱城', sanjia_fenjin: '即墨', zhanguo_qixiong: '即墨' },
    modernRef: '山东平度东南（古莱夷之地）',
    lon: 120.12,
    lat: 36.69,
    tier: 'medium',
    voronoiWeight: 1.18,
    factionByEra: { pingwang_dongqian: 'dongyi', sanjia_fenjin: 'qi', zhanguo_qixiong: 'qi' },
    provinceRgb: [72, 154, 112],
    note: '胶东重镇，东周初属东夷莱国（莱城），前567年齐灵公灭莱拓至胶东；战国田单火牛阵复齐之孤城即墨。',
  },
  {
    id: 'city_liaocheng',
    name: '聊城',
    modernRef: '山东聊城东',
    lon: 116.05,
    lat: 36.45,
    tier: 'small',
    voronoiWeight: 0.98,
    factionByEra: { pingwang_dongqian: 'qi', sanjia_fenjin: 'qi', zhanguo_qixiong: 'qi' },
    provinceRgb: [46, 116, 82],
    note: '齐国西境河济要津，直面赵、魏两翼。',
  },
  {
    id: 'city_qufu',
    name: '曲阜',
    modernRef: '山东曲阜',
    lon: 116.99,
    lat: 35.60,
    tier: 'large',
    voronoiWeight: 1.0,
    factionByEra: { pingwang_dongqian: 'lu', sanjia_fenjin: 'lu', zhanguo_qixiong: 'lu' },
    provinceRgb: [96, 146, 108],
    note: '鲁国都城，坐落泰山南麓、泗水之滨，前256年楚迁鲁君于莒、前249年终为楚所灭。',
  },
  {
    id: 'city_ju',
    name: '莒城',
    modernRef: '山东日照莒县（古莒国）',
    lon: 118.84,
    lat: 35.58,
    tier: 'medium',
    voronoiWeight: 1.02,
    factionByEra: { pingwang_dongqian: 'dongyi', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qi' },
    provinceRgb: [64, 142, 104],
    note: '东周初为东夷古国莒国都城，前431年楚简王灭莒归楚（前403年犹属楚），约前380年代转归田齐，成齐南重镇。',
  },

  // 楚国、陈国、淮夷与吴越
  {
    id: 'city_yingdu',
    name: '郢都',
    nameByEra: { pingwang_dongqian: '古郢', sanjia_fenjin: '郢都', zhanguo_qixiong: '江陵' },
    modernRef: '湖北荆州纪南城',
    lon: 112.19,
    lat: 30.42,
    tier: 'mega',
    voronoiWeight: 1.32,
    factionByEra: { pingwang_dongqian: 'chu', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    provinceRgb: [46, 126, 142],
    note: '东周初楚若敖尚都丹阳（尚未迁郢），前689年楚文王迁都纪南郢都后盛极四百年；前278年为白起所拔，秦置南郡治江陵。',
  },
  {
    id: 'city_wancheng',
    name: '宛城',
    nameByEra: { pingwang_dongqian: '申邑', sanjia_fenjin: '宛城', zhanguo_qixiong: '宛城' },
    modernRef: '河南南阳（东周初申国故地）',
    lon: 112.53,
    lat: 33.00,
    tier: 'large',
    voronoiWeight: 1.12,
    factionByEra: { pingwang_dongqian: 'zhou', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    provinceRgb: [62, 142, 158],
    note: '南阳盆地核心，平王东迁时为周王室南藩申国（申邑，平王母族）；前688年后楚文王灭申邓置宛，成楚北上中原前哨，后入秦南阳郡。',
  },
  {
    id: 'city_chenying',
    name: '陈郢',
    nameByEra: { pingwang_dongqian: '宛丘', sanjia_fenjin: '陈城', zhanguo_qixiong: '陈郢' },
    modernRef: '河南周口淮阳（古宛丘）',
    lon: 114.88,
    lat: 33.73,
    tier: 'medium',
    voronoiWeight: 1.08,
    factionByEra: { pingwang_dongqian: 'chen', sanjia_fenjin: 'chu', zhanguo_qixiong: 'chu' },
    provinceRgb: [38, 112, 128],
    note: '东周初为陈国故都宛丘，前478年楚灭陈置陈县；前278年郢都失陷后楚顷襄王东迁于此，称陈郢。',
  },
  {
    id: 'city_shouchun',
    name: '寿春',
    nameByEra: { pingwang_dongqian: '州来', sanjia_fenjin: '寿春', zhanguo_qixiong: '寿春' },
    modernRef: '安徽淮南寿县（古州来 / 淮夷群舒）',
    lon: 116.78,
    lat: 32.58,
    tier: 'large',
    voronoiWeight: 1.24,
    factionByEra: { pingwang_dongqian: 'dongyi', sanjia_fenjin: 'chu', zhanguo_qixiong: 'chu' },
    provinceRgb: [54, 134, 150],
    note: '淮南重镇，肥水、淮水交汇处，东周初属淮夷州来与群舒六蓼之地，春秋中后期并入楚国称寿春，战国末期为楚最后都城。',
  },
  {
    id: 'city_wujun',
    name: '巫郡',
    nameByEra: { pingwang_dongqian: '丹阳', sanjia_fenjin: '巫郡', zhanguo_qixiong: '巫郡' },
    modernRef: '重庆巫山—湖北秭归（楚初都丹阳）',
    lon: 109.88,
    lat: 31.07,
    tier: 'medium',
    voronoiWeight: 1.06,
    factionByEra: { pingwang_dongqian: 'chu', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    provinceRgb: [72, 152, 166],
    note: '长江三峡咽喉：平王东迁时楚若敖尚都丹阳（今秭归—三峡一带），战国楚置巫郡，前277年入秦。',
  },
  {
    id: 'city_changsha',
    name: '长沙',
    modernRef: '湖南长沙',
    lon: 112.94,
    lat: 28.22,
    tier: 'large',
    voronoiWeight: 1.24,
    factionByEra: { pingwang_dongqian: 'baiyue', sanjia_fenjin: 'chu', zhanguo_qixiong: 'chu' },
    provinceRgb: [34, 102, 118],
    note: '湘江谷地重镇：东周初尚为扬越（百越）与群蛮居地，春秋中后期楚国南拓入湘建置长沙，盛产铜锡稻米。',
  },
  {
    id: 'city_gusu',
    name: '姑苏',
    modernRef: '江苏苏州（吴都）',
    lon: 120.62,
    lat: 31.30,
    tier: 'mega',
    scaleLevel: 1,
    voronoiWeight: 1.0,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [54, 122, 148],
    note: '春秋吴国都城（早期居梅里），枕太湖东岸、控江南水网中枢，前473年入越，战国末为楚春申君封地。',
  },
  {
    id: 'city_kuaiji',
    name: '会稽',
    modernRef: '浙江绍兴（越都）',
    lon: 120.58,
    lat: 30.00,
    tier: 'large',
    scaleLevel: 1,
    voronoiWeight: 1.04,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [68, 134, 120],
    note: '越国世都，背靠会稽山、北濒钱塘江与鉴湖，勾践自此兴师灭吴，后并入楚。',
  },
  // ---- 江南吴越细化城邑（单一真实拓扑 · 按四档城市体量随缩放 LOD 平滑显现） ----
  {
    id: 'city_jinling',
    name: '金陵',
    nameByEra: { pingwang_dongqian: '冶城', sanjia_fenjin: '越城', zhanguo_qixiong: '金陵' },
    modernRef: '江苏南京（古冶城 / 越城）',
    lon: 118.78,
    lat: 32.04,
    tier: 'medium',
    scaleLevel: 2,
    voronoiWeight: 0.96,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [86, 126, 166],
    note: '春秋吴筑冶城、越范蠡筑越城，前333年楚威王灭越后置金陵邑；西扼采石矶，为控扼长江上游入江南之西门户。',
  },
  {
    id: 'city_zhufang',
    name: '朱方',
    modernRef: '江苏镇江丹徒（京口）',
    lon: 119.55,
    lat: 32.16,
    tier: 'medium',
    scaleLevel: 2,
    voronoiWeight: 0.86,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [42, 108, 144],
    note: '春秋吴邑朱方（后称谷阳、丹徒），扼长江京口渡，北渡长江接邗沟直通江淮寿春，为江南第一北门户。',
  },
  {
    id: 'city_meili',
    name: '梅里',
    modernRef: '江苏无锡梅村（吴初都）',
    lon: 120.38,
    lat: 31.56,
    tier: 'small',
    scaleLevel: 2,
    voronoiWeight: 0.78,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [68, 142, 172],
    note: '吴太伯奔吴所立句吴初都，前770年东周初年吴国宗庙核心所在，北接朱方、南连姑苏。',
  },
  {
    id: 'city_wuxing',
    name: '吴兴',
    nameByEra: { pingwang_dongqian: '乌程', sanjia_fenjin: '乌程', zhanguo_qixiong: '菰城' },
    modernRef: '浙江湖州（古乌程 / 菰城）',
    lon: 120.09,
    lat: 30.89,
    tier: 'small',
    scaleLevel: 2,
    voronoiWeight: 0.86,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [64, 150, 146],
    note: '位于太湖南岸与天目山北麓之间，春秋称乌程，为吴越西线拉锯走廊；战国楚春申君筑菰城设防。',
  },
  {
    id: 'city_zuili',
    name: '檇李',
    modernRef: '浙江嘉兴西南（古携李）',
    lon: 120.72,
    lat: 30.72,
    tier: 'small',
    scaleLevel: 2,
    voronoiWeight: 0.82,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [56, 138, 114],
    note: '吴越边界核心古战场，前496年越王勾践大败吴军于此、吴王阖闾伤指而卒，扼苏杭水陆咽喉。',
  },
  {
    id: 'city_guling',
    name: '固陵',
    modernRef: '浙江杭州钱塘—萧山',
    lon: 120.22,
    lat: 30.22,
    tier: 'medium',
    scaleLevel: 2,
    voronoiWeight: 0.86,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [78, 152, 128],
    note: '钱塘江南北津渡要塞（春秋固陵、战国钱唐），北连太湖平原、南屏越都会稽。',
  },
  {
    id: 'city_juzhang',
    name: '句章',
    modernRef: '浙江宁波江北慈城',
    lon: 121.45,
    lat: 29.96,
    tier: 'small',
    scaleLevel: 2,
    voronoiWeight: 0.88,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    provinceRgb: [52, 118, 108],
    note: '越国东海舟师与海防要邑，循姚江—曹娥江直通会稽，控扼宁绍平原东翼与杭州湾南口。',
  },
  // ---- 南方百越（干越、瓯越、闽越）核心据点 ----
  {
    id: 'city_yuzhang',
    name: '豫章',
    modernRef: '江西南昌（古干越）',
    lon: 115.86,
    lat: 28.68,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 1.14,
    factionByEra: { pingwang_dongqian: 'baiyue', sanjia_fenjin: 'baiyue', zhanguo_qixiong: 'chu' },
    provinceRgb: [118, 142, 68],
    note: '赣水下游与彭蠡泽（鄱阳湖）西南门户，春秋至战国前期为干越、扬越（百越）核心，楚悼王吴起南平百越后渐入楚境。',
  },
  {
    id: 'city_dongou',
    name: '东瓯',
    modernRef: '浙江温州（瓯越）',
    lon: 120.66,
    lat: 28.00,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 1.10,
    factionByEra: { pingwang_dongqian: 'baiyue', sanjia_fenjin: 'baiyue', zhanguo_qixiong: 'baiyue' },
    provinceRgb: [136, 154, 74],
    note: '瓯江下游百越（瓯越）重镇；前 306 年楚破越后，越王族南迁浙南与瓯越融合自立东瓯国，至秦汉方入版图。',
  },
  {
    id: 'city_dongye',
    name: '东冶',
    modernRef: '福建福州（闽越）',
    lon: 119.30,
    lat: 26.08,
    tier: 'medium',
    scaleLevel: 1,
    voronoiWeight: 1.16,
    factionByEra: { pingwang_dongqian: 'baiyue', sanjia_fenjin: 'baiyue', zhanguo_qixiong: 'baiyue' },
    provinceRgb: [104, 134, 62],
    note: '武夷山以东闽江下游百越（闽越）都邑，依山面海自成格局，终战国之世独立于七雄之外。',
  },
];

export function getChokepointFaction(cp: Chokepoint, era: EraId): ChokepointFactionId {
  return cp.factionByEra?.[era] ?? 'neutral';
}

export const INITIAL_CHOKEPOINTS: Chokepoint[] = [
  {
    id: 'pass_hangu',
    name: '函谷关',
    modernRef: '河南灵宝王垛村（秦关）',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 110.89,
    lat: 34.56,
    factionByEra: { pingwang_dongqian: 'zhou', sanjia_fenjin: 'wei', zhanguo_qixiong: 'qin' },
    note: '夹于黄河与崤山之间，“车不方轨，马不并辔”，关中东大门。',
  },
  {
    id: 'pass_wuguan',
    name: '武关',
    modernRef: '陕西商洛丹凤武关镇',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 110.61,
    lat: 33.63,
    factionByEra: { pingwang_dongqian: 'neutral', sanjia_fenjin: 'qin', zhanguo_qixiong: 'qin' },
    note: '秦楚蓝田—丹江河谷险塞，秦出南阳必经此关。',
  },
  {
    id: 'pass_sanguan',
    name: '大散关',
    modernRef: '陕西宝鸡西南清姜河秦岭口',
    kind: 'mountain_pass',
    tier: 'medium',
    lon: 107.09,
    lat: 34.22,
    factionByEra: { pingwang_dongqian: 'qin', sanjia_fenjin: 'qin', zhanguo_qixiong: 'qin' },
    note: '翻越秦岭入汉中之陈仓故道要隘。',
  },
  {
    id: 'pass_jianmen',
    name: '剑门关',
    modernRef: '四川广元剑阁',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 105.56,
    lat: 32.21,
    factionByEra: { pingwang_dongqian: 'shu', sanjia_fenjin: 'shu', zhanguo_qixiong: 'qin' },
    note: '金牛道（蜀道）天险，大巴山与剑门山脉唯一大军通道。',
  },
  {
    id: 'pass_jingxing',
    name: '井陉关',
    modernRef: '河北井陉（太行第五陉）',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 114.01,
    lat: 38.03,
    factionByEra: { pingwang_dongqian: 'beidi', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'zhao' },
    note: '太行八陉之一，横穿太行山脉沟通晋阳与河北平原。',
  },
  {
    id: 'pass_juyong',
    name: '居庸关',
    modernRef: '北京昌平西北关沟峡谷',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 116.09,
    lat: 40.27,
    factionByEra: { pingwang_dongqian: 'yan', sanjia_fenjin: 'yan', zhanguo_qixiong: 'yan' },
    note: '燕山军都陉天险，扼守燕国西北与代郡走廊。',
  },
  {
    id: 'pass_hulao',
    name: '虎牢关',
    modernRef: '河南荥阳汜水（成皋）',
    kind: 'mountain_pass',
    tier: 'large',
    lon: 113.21,
    lat: 34.84,
    factionByEra: { pingwang_dongqian: 'zheng', sanjia_fenjin: 'zheng', zhanguo_qixiong: 'han' },
    note: '成皋虎牢天险，北临黄河、南倚嵩山余脉，洛阳东面门户。',
  },
  {
    id: 'pass_pujin',
    name: '蒲津渡',
    modernRef: '山西永济西（临晋渡）',
    kind: 'river_ford',
    tier: 'medium',
    lon: 110.24,
    lat: 34.81,
    factionByEra: { pingwang_dongqian: 'jin', sanjia_fenjin: 'wei', zhanguo_qixiong: 'qin' },
    note: '黄河大拐弯浮桥要津，沟通关中与河东并锁控渭—河—汾水运干线。',
  },
  {
    id: 'pass_maojin',
    name: '茅津渡',
    modernRef: '山西平陆南黄河渡口',
    kind: 'river_ford',
    tier: 'medium',
    lon: 111.244,
    lat: 34.807,
    factionByEra: { pingwang_dongqian: 'jin', sanjia_fenjin: 'wei', zhanguo_qixiong: 'qin' },
    note: '山西平陆南古黄河战略要津，扼守渭黄洛漕运干线，亦为晋南通豫西古渡口。',
  },
  {
    id: 'pass_mengjin',
    name: '孟津渡',
    modernRef: '河南孟津东北古黄河渡口（盟津）',
    kind: 'river_ford',
    tier: 'large',
    lon: 112.73,
    lat: 34.864,
    factionByEra: { pingwang_dongqian: 'zhou', sanjia_fenjin: 'zhou', zhanguo_qixiong: 'qin' },
    note: '周武王会盟诸侯之盟津古渡，洛邑北渡古黄河通河内野王之第一要津。',
  },
  {
    id: 'pass_yanjin',
    name: '延津渡',
    modernRef: '河南延津西南（宿胥口 / 酸枣渡）',
    kind: 'river_ford',
    tier: 'medium',
    lon: 114.198,
    lat: 35.181,
    factionByEra: { pingwang_dongqian: 'zheng', sanjia_fenjin: 'wei', zhanguo_qixiong: 'wei' },
    note: '古黄河与古济水交汇要津，连通大梁、野王与朝歌之黄河北渡枢纽。',
  },
  {
    id: 'pass_baimajin',
    name: '白马津',
    modernRef: '河南滑县北古黄河白马渡口',
    kind: 'river_ford',
    tier: 'medium',
    lon: 114.677,
    lat: 35.682,
    factionByEra: { pingwang_dongqian: 'wey', sanjia_fenjin: 'wei', zhanguo_qixiong: 'wei' },
    note: '春秋战国东郡白马要津，控扼朝歌与帝丘濮阳之间横渡古黄河孔道。',
  },
  {
    id: 'pass_liyangjin',
    name: '黎阳津',
    modernRef: '河南浚县—内黄北古黄河渡口（棘津）',
    kind: 'river_ford',
    tier: 'medium',
    lon: 114.939,
    lat: 36.224,
    factionByEra: { pingwang_dongqian: 'wey', sanjia_fenjin: 'zhao', zhanguo_qixiong: 'zhao' },
    note: '古黄河下游北流主渡口，串联邯郸、濮阳与齐西聊城之魏赵齐交界津渡。',
  },
  {
    id: 'pass_pingyinjin',
    name: '平阴津',
    modernRef: '山东平阴西古济水渡口',
    kind: 'river_ford',
    tier: 'medium',
    lon: 116.35,
    lat: 36.316,
    factionByEra: { pingwang_dongqian: 'qi', sanjia_fenjin: 'qi', zhanguo_qixiong: 'qi' },
    note: '春秋晋齐平阴之役渡济古津，为聊城东渡古济水通临淄、曲阜之关键津渡。',
  },
  {
    id: 'pass_minge',
    name: '冥阨塞',
    modernRef: '河南信阳与湖北广水交界（平靖关）',
    kind: 'mountain_pass',
    tier: 'medium',
    lon: 114.05,
    lat: 31.83,
    factionByEra: { pingwang_dongqian: 'neutral', sanjia_fenjin: 'chu', zhanguo_qixiong: 'chu' },
    note: '义阳三关之一，桐柏山与大别山之间进入江汉平原之锁钥。',
  },
  {
    id: 'pass_huaijin',
    name: '下蔡津',
    modernRef: '安徽凤台—寿县古淮水下蔡渡口（州来津）',
    kind: 'river_ford',
    tier: 'medium',
    lon: 116.72,
    lat: 32.514,
    factionByEra: { pingwang_dongqian: 'dongyi', sanjia_fenjin: 'chu', zhanguo_qixiong: 'chu' },
    note: '春秋战国淮水中游第一要津，东周初属州来淮夷之地，后入楚，与寿春隔淮相望，扼守江淮渡淮孔道。',
  },
  {
    id: 'pass_hanjin',
    name: '汉津',
    modernRef: '湖北襄阳—宜城汉水渡口',
    kind: 'river_ford',
    tier: 'large',
    lon: 112.307,
    lat: 31.75,
    factionByEra: { pingwang_dongqian: 'chu', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    note: '“汉水以为池”之核心津渡，南阳宛城南渡汉水直趋郢都之第一门户。',
  },
  {
    id: 'pass_jinxiang',
    name: '津乡渡',
    modernRef: '湖北荆州枝江—江陵长江古渡',
    kind: 'river_ford',
    tier: 'medium',
    lon: 112.206,
    lat: 30.38,
    factionByEra: { pingwang_dongqian: 'chu', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    note: '楚都纪南城南临长江主渡口，由郢都南渡大江通湘南长沙之战略津渡。',
  },
  {
    id: 'pass_muling',
    name: '穆陵关',
    modernRef: '山东临朐与沂水交界',
    kind: 'mountain_pass',
    tier: 'medium',
    lon: 118.67,
    lat: 36.18,
    factionByEra: { pingwang_dongqian: 'qi', sanjia_fenjin: 'qi', zhanguo_qixiong: 'qi' },
    note: '齐长城南线第一雄关，扼沂蒙山脉南北孔道。',
  },
  {
    id: 'pass_sanxia',
    name: '捍关',
    modernRef: '湖北巴东—秭归长江三峡峡口',
    kind: 'river_ford',
    tier: 'large',
    lon: 110.725,
    lat: 30.976,
    factionByEra: { pingwang_dongqian: 'chu', sanjia_fenjin: 'chu', zhanguo_qixiong: 'qin' },
    note: '楚国为防巴蜀顺江东下所建之三峡江防水塞与峡岸要津。',
  },
  // ---- 江南吴越跨区要津与区内水塞 ----
  {
    id: 'pass_jingkou',
    name: '京口渡',
    modernRef: '江苏镇江北固山渡口',
    kind: 'river_ford',
    tier: 'large',
    scaleLevel: 1,
    lon: 119.474,
    lat: 32.225,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    note: '江淮寿春与邗沟南渡长江入江南吴越之第一门户要津。',
  },
  {
    id: 'pass_caishi',
    name: '采石矶',
    modernRef: '安徽马鞍山采石镇',
    kind: 'river_ford',
    tier: 'medium',
    scaleLevel: 1,
    lon: 118.522,
    lat: 31.737,
    factionByEra: { pingwang_dongqian: 'wu', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    note: '长江下游江面最窄处之一，湘赣彭蠡东下入江南吴越之江防锁钥。',
  },
  {
    id: 'pass_zuili_gate',
    name: '檇李古塞',
    modernRef: '苏嘉交界古吴越陆防线',
    kind: 'mountain_pass',
    tier: 'small',
    scaleLevel: 2,
    lon: 120.75,
    lat: 30.98,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    note: '太湖东岸吴越分界陆路险塞，控扼吴越古道北段。',
  },
  {
    id: 'pass_qiantang',
    name: '固陵江渡',
    modernRef: '浙江杭州萧山钱塘江渡口',
    kind: 'river_ford',
    tier: 'small',
    scaleLevel: 2,
    lon: 120.437,
    lat: 30.24,
    factionByEra: { pingwang_dongqian: 'yue', sanjia_fenjin: 'yue', zhanguo_qixiong: 'chu' },
    note: '横渡浙江（钱塘江）直逼会稽之关键水道津渡。',
  },
];

export function buildGraphNodesById(
  settlements: Settlement[],
  chokepoints: Chokepoint[],
  era?: EraId
): Record<string, GraphNodeInfo> {
  const map: Record<string, GraphNodeInfo> = {};
  for (const s of settlements) {
    map[s.id] = {
      id: s.id,
      kind: 'settlement',
      name: era ? getSettlementDisplayName(s, era) : s.name,
      lon: s.lon,
      lat: s.lat,
      settlement: s,
    };
  }
  for (const cp of chokepoints) {
    map[cp.id] = {
      id: cp.id,
      kind: cp.kind === 'river_ford' ? 'river_ford' : 'mountain_pass',
      name: cp.name,
      lon: cp.lon,
      lat: cp.lat,
      chokepoint: cp,
    };
  }
  return map;
}

export function getGraphNodeDisplayName(
  nodeId: string,
  settlementsById?: Record<string, Settlement>,
  chokepointsById?: Record<string, Chokepoint>,
  era?: EraId
): string {
  const st = settlementsById?.[nodeId];
  if (st) return era ? getSettlementDisplayName(st, era) : st.name;
  const cp = chokepointsById?.[nodeId];
  if (cp) return cp.name;
  return nodeId.replace(/^(city_|pass_)/, '');
}

export function getRouteDisplayName(
  route: RouteEdge,
  settlementsById?: Record<string, Settlement>,
  era?: EraId,
  chokepointsById?: Record<string, Chokepoint>
): string {
  if (route.name && route.name.trim()) return route.name.trim();
  const a = getGraphNodeDisplayName(route.from, settlementsById, chokepointsById, era);
  const b = getGraphNodeDisplayName(route.to, settlementsById, chokepointsById, era);
  const suffix =
    route.routeType === 'river_way'
      ? '水道'
      : route.routeType === 'mountain_trail'
        ? '山道'
        : '官道';
  return `${a.slice(0, 1)}${b.slice(0, 1)}${suffix}`;
}

export const INITIAL_ROUTES: RouteEdge[] = [
  // ================= 关中 · 巴蜀 · 汉中 · 西戎 =================
  { id: 'route_xianyang_yongcheng', name: '渭河西道', nameSource: 'geographic', from: 'city_xianyang', to: 'city_yongcheng', routeType: 'official_road', chokepointIds: [], note: '渭水北岸西行通雍城官道' },
  { id: 'route_xianyang_yiqu', name: '泾水北道', nameSource: 'historical', from: 'city_xianyang', to: 'city_yiqu', routeType: 'official_road', chokepointIds: [], note: '循泾水北上陇东直抵义渠故城，秦直道南段先声' },
  { id: 'route_yongcheng_yiqu', name: '陇东古道', nameSource: 'geographic', from: 'city_yongcheng', to: 'city_yiqu', routeType: 'mountain_trail', chokepointIds: [], note: '由雍城翻越千陇丘陵北通义渠戎地' },
  // 陈仓道（经大散关拆分为统一节点拓扑）
  { id: 'route_yongcheng_sanguan', name: '陈仓道北段', nameSource: 'historical', from: 'city_yongcheng', to: 'pass_sanguan', routeType: 'mountain_trail', chokepointIds: [], note: '《史记》故道北段，由雍城南出抵秦岭大散关' },
  { id: 'route_sanguan_hanzhong', name: '陈仓道南段', nameSource: 'historical', from: 'pass_sanguan', to: 'city_hanzhong', routeType: 'mountain_trail', chokepointIds: [], note: '《史记》故道南段，自大散关翻越秦岭入汉中' },
  { id: 'route_xianyang_hanzhong', name: '褒斜道', nameSource: 'historical', from: 'city_xianyang', to: 'city_hanzhong', routeType: 'mountain_trail', chokepointIds: [], note: '《史记·河渠书》穿越秦岭主栈道' },
  // 金牛蜀道（经剑门关拆分为统一节点拓扑）
  { id: 'route_hanzhong_jianmen', name: '金牛道北段', nameSource: 'historical', from: 'city_hanzhong', to: 'pass_jianmen', routeType: 'mountain_trail', chokepointIds: [], note: '又称石牛道北段，由汉中南越米仓—大巴山抵剑门关' },
  { id: 'route_jianmen_chengdu', name: '金牛道南段', nameSource: 'historical', from: 'pass_jianmen', to: 'city_chengdu', routeType: 'mountain_trail', chokepointIds: [], note: '又称石牛道南段，出剑门关直入成都平原' },

  // 巴蜀—三峡—江汉（水陆双通，三峡陆道经捍关）
  { id: 'route_chengdu_jiangzhou_land', name: '巴蜀盆地驿道', nameSource: 'geographic', from: 'city_chengdu', to: 'city_jiangzhou', routeType: 'official_road', chokepointIds: [], note: '穿川中丘陵直通巴郡江州陆路' },
  { id: 'route_chengdu_jiangzhou_water', name: '岷江—川江水道', nameSource: 'historical', from: 'city_chengdu', to: 'city_jiangzhou', routeType: 'river_way', chokepointIds: [], note: '顺岷江汇长江东下巴郡水运干线' },
  { id: 'route_jiangzhou_wujun_land', name: '巴东沿江陆道', nameSource: 'geographic', from: 'city_jiangzhou', to: 'city_wujun', routeType: 'mountain_trail', chokepointIds: [], note: '川东长江北岸沿江山地古道' },
  { id: 'route_jiangzhou_wujun_water', name: '川江水道', nameSource: 'historical', from: 'city_jiangzhou', to: 'city_wujun', routeType: 'river_way', chokepointIds: [], note: '巴蜀顺长江东下巫峡主航道' },
  { id: 'route_wujun_sanxia_land', name: '三峡西段栈道', nameSource: 'geographic', from: 'city_wujun', to: 'pass_sanxia', routeType: 'mountain_trail', chokepointIds: [], note: '巫郡沿峡岸东抵楚国三峡捍关栈道' },
  { id: 'route_sanxia_yingdu_land', name: '三峡东段陆道', nameSource: 'geographic', from: 'pass_sanxia', to: 'city_yingdu', routeType: 'mountain_trail', chokepointIds: [], note: '出捍关沿夷陵峡口东趋郢都陆路' },
  { id: 'route_wujun_yingdu_water', name: '三峡水道', nameSource: 'historical', from: 'city_wujun', to: 'city_yingdu', routeType: 'river_way', chokepointIds: [], note: '长江三峡黄金水路（秦伐楚舟师干线）' },

  // 关中东出—渭黄汾漕运（崤函古道经函谷关、蒲津官道经蒲津渡、武关道经武关）
  { id: 'route_xianyang_hangu', name: '崤函古道西段', nameSource: 'historical', from: 'city_xianyang', to: 'pass_hangu', routeType: 'official_road', chokepointIds: [], note: '《左传》《史记》关中东出至函谷关第一干道' },
  { id: 'route_hangu_luoyi', name: '崤函古道东段', nameSource: 'historical', from: 'pass_hangu', to: 'city_luoyi', routeType: 'official_road', chokepointIds: [], note: '出函谷关经崤山峡谷东抵周都洛邑' },
  { id: 'route_xianyang_luoyi_water', name: '渭黄洛漕道', nameSource: 'historical', from: 'city_xianyang', to: 'city_luoyi', routeType: 'river_way', chokepointIds: [], note: '渭水—黄河—洛水关东漕运干线' },
  { id: 'route_xianyang_pujin', name: '临晋蒲津道西段', nameSource: 'historical', from: 'city_xianyang', to: 'pass_pujin', routeType: 'official_road', chokepointIds: [], note: '由关中东北抵古黄河蒲津渡口官道' },
  { id: 'route_pujin_anyi', name: '蒲津河东官道', nameSource: 'historical', from: 'pass_pujin', to: 'city_anyi', routeType: 'official_road', chokepointIds: [], note: '东渡蒲津浮桥直入河东安邑' },
  { id: 'route_xianyang_anyi_water', name: '泛舟故道', nameSource: 'historical', from: 'city_xianyang', to: 'city_anyi', routeType: 'river_way', chokepointIds: [], note: '《左传》前647年秦晋“泛舟之役”渭—河—汾航线' },
  { id: 'route_xianyang_wuguan', name: '武关道西段', nameSource: 'historical', from: 'city_xianyang', to: 'pass_wuguan', routeType: 'mountain_trail', chokepointIds: [], note: '由咸阳经蓝田商洛峡谷抵秦楚武关' },
  { id: 'route_wuguan_wancheng', name: '武关道东段', nameSource: 'historical', from: 'pass_wuguan', to: 'city_wancheng', routeType: 'mountain_trail', chokepointIds: [], note: '出武关循丹江河谷东入南阳盆地宛城' },
  { id: 'route_hanzhong_wancheng_land', name: '汉水谷道', nameSource: 'geographic', from: 'city_hanzhong', to: 'city_wancheng', routeType: 'mountain_trail', chokepointIds: [], note: '汉水北岸谷地东通南阳陆路' },
  { id: 'route_hanzhong_wancheng_water', name: '汉水上游水道', nameSource: 'historical', from: 'city_hanzhong', to: 'city_wancheng', routeType: 'river_way', chokepointIds: [], note: '汉中顺汉水东下经淯水（白河）通南阳宛城舟运航线' },

  // ================= 中原与三晋 =================
  // 茅津古道（经茅津渡跨古黄河）
  { id: 'route_anyi_maojin', name: '茅津古道北段', nameSource: 'historical', from: 'city_anyi', to: 'pass_maojin', routeType: 'official_road', chokepointIds: [], note: '由河东安邑南下古黄河茅津渡口' },
  { id: 'route_maojin_luoyi', name: '茅津古道南段', nameSource: 'historical', from: 'pass_maojin', to: 'city_luoyi', routeType: 'official_road', chokepointIds: [], note: '南渡茅津经陕陌直趋周都洛邑' },
  { id: 'route_anyi_luoyi_water', name: '河洛水道', nameSource: 'historical', from: 'city_anyi', to: 'city_luoyi', routeType: 'river_way', chokepointIds: [], note: '黄河晋南至洛阳段漕运' },
  { id: 'route_anyi_jiang', name: '河东汾浍官道', nameSource: 'geographic', from: 'city_anyi', to: 'city_jiang', routeType: 'official_road', chokepointIds: [], note: '晋南河东连接安邑与晋故都翼/绛之主官道' },
  { id: 'route_jiang_jinyang', name: '汾河谷道', nameSource: 'historical', from: 'city_jiang', to: 'city_jinyang', routeType: 'official_road', chokepointIds: [], note: '循汾水纵谷北通大原晋阳主干道' },
  { id: 'route_jiang_shangdang', name: '沁汾太岳山道', nameSource: 'geographic', from: 'city_jiang', to: 'city_shangdang', routeType: 'mountain_trail', chokepointIds: [], note: '由绛城越太岳山与沁水东攀上党高原' },
  { id: 'route_anyi_yewang', name: '轵关陉', nameSource: 'historical', from: 'city_anyi', to: 'city_yewang', routeType: 'mountain_trail', chokepointIds: [], note: '太行八陉第一陉，穿王屋太行通河内' },
  // 虎牢郑洛道（经虎牢关）
  { id: 'route_luoyi_hulao', name: '郑洛道西段', nameSource: 'historical', from: 'city_luoyi', to: 'pass_hulao', routeType: 'official_road', chokepointIds: [], note: '由周都洛邑东出抵成皋虎牢关' },
  { id: 'route_hulao_xinzheng', name: '郑洛道东段', nameSource: 'historical', from: 'pass_hulao', to: 'city_xinzheng', routeType: 'official_road', chokepointIds: [], note: '出虎牢关东南入郑韩新郑平原大道' },
  { id: 'route_luoyi_yangzhai', name: '轘辕关道', nameSource: 'historical', from: 'city_luoyi', to: 'city_yangzhai', routeType: 'mountain_trail', chokepointIds: [], note: '越嵩山轘辕关连通洛邑与韩都阳翟（古栎邑）' },
  // 孟津河内道（经孟津渡跨古黄河）
  { id: 'route_luoyi_mengjin', name: '孟津渡南道', nameSource: 'historical', from: 'city_luoyi', to: 'pass_mengjin', routeType: 'official_road', chokepointIds: [], note: '由洛邑北抵盟津古渡口大道' },
  { id: 'route_mengjin_yewang', name: '孟津河内道', nameSource: 'historical', from: 'pass_mengjin', to: 'city_yewang', routeType: 'official_road', chokepointIds: [], note: '北渡孟津直抵河内野王干道' },
  { id: 'route_luoyi_wancheng', name: '伊阙宛洛道', nameSource: 'historical', from: 'city_luoyi', to: 'city_wancheng', routeType: 'official_road', chokepointIds: [], note: '南出伊阙直下南阳宛城古道' },
  { id: 'route_yewang_shangdang', name: '太行陉', nameSource: 'historical', from: 'city_yewang', to: 'city_shangdang', routeType: 'mountain_trail', chokepointIds: [], note: '太行八陉第二陉，上攀上党高原' },
  // 延津渡枢纽（跨古黄河 / 古济水交汇：连通野王、大梁、朝歌）
  { id: 'route_yewang_yanjin', name: '河内延津道', nameSource: 'geographic', from: 'city_yewang', to: 'pass_yanjin', routeType: 'official_road', chokepointIds: [], note: '由黄河北岸野王东趋延津宿胥口渡口' },
  { id: 'route_daliang_yanjin', name: '大梁延津官道', nameSource: 'historical', from: 'city_daliang', to: 'pass_yanjin', routeType: 'official_road', chokepointIds: [], note: '魏都大梁北抵延津渡口主干道' },
  { id: 'route_yanjin_zhaoge', name: '延津朝歌官道', nameSource: 'historical', from: 'pass_yanjin', to: 'city_zhaoge', routeType: 'official_road', chokepointIds: [], note: '北渡延津直抵卫旧都朝歌中牟' },
  { id: 'route_yewang_zhaoge', name: '太行东麓河内道', nameSource: 'geographic', from: 'city_yewang', to: 'city_zhaoge', routeType: 'official_road', chokepointIds: [], note: '沿太行南东麓由河内温/野王东北通朝歌中牟' },
  { id: 'route_zhaoge_handan', name: '淇漳冀南官道', nameSource: 'geographic', from: 'city_zhaoge', to: 'city_handan', routeType: 'official_road', chokepointIds: [], note: '由朝歌中牟北渡漳水直抵邯郸之太行东麓干道' },
  // 白马津枢纽（跨古黄河：朝歌 ⇄ 白马津 ⇄ 濮阳，且衔接延津 ⇄ 濮阳）
  { id: 'route_zhaoge_baimajin', name: '淇水白马道', nameSource: 'geographic', from: 'city_zhaoge', to: 'pass_baimajin', routeType: 'official_road', chokepointIds: [], note: '朝歌东抵古黄河白马渡口官道' },
  { id: 'route_baimajin_puyang', name: '白马帝丘官道', nameSource: 'historical', from: 'pass_baimajin', to: 'city_puyang', routeType: 'official_road', chokepointIds: [], note: '东渡白马津直入卫新都帝丘濮阳' },
  { id: 'route_yanjin_puyang', name: '延津濮阳官道', nameSource: 'geographic', from: 'pass_yanjin', to: 'city_puyang', routeType: 'official_road', chokepointIds: [], note: '自延津沿古黄河东岸东北通濮阳官道（免二次跨济）' },
  { id: 'route_shangdang_jinyang', name: '上党晋阳道', nameSource: 'geographic', from: 'city_shangdang', to: 'city_jinyang', routeType: 'official_road', chokepointIds: [], note: '沁潞高原北通晋阳干道' },
  { id: 'route_shangdang_handan', name: '滏口陉', nameSource: 'historical', from: 'city_shangdang', to: 'city_handan', routeType: 'mountain_trail', chokepointIds: [], note: '太行八陉第四陉，上党东出邯郸' },
  { id: 'route_xinzheng_daliang', name: '郑梁官道', nameSource: 'geographic', from: 'city_xinzheng', to: 'city_daliang', routeType: 'official_road', chokepointIds: [], note: '新郑至大梁中原核心官道' },
  { id: 'route_xinzheng_yangzhai', name: '郑韩颍水官道', nameSource: 'geographic', from: 'city_xinzheng', to: 'city_yangzhai', routeType: 'official_road', chokepointIds: [], note: '串联新郑与阳翟之郑韩腹心干道' },
  { id: 'route_yangzhai_wancheng', name: '方城夏路', nameSource: 'historical', from: 'city_yangzhai', to: 'city_wancheng', routeType: 'official_road', chokepointIds: [], note: '《左传》方城古道，自阳翟南穿方城隘口直抵南阳宛城' },
  { id: 'route_yangzhai_chenying', name: '颍川宛丘官道', nameSource: 'geographic', from: 'city_yangzhai', to: 'city_chenying', routeType: 'official_road', chokepointIds: [], note: '循颍水东南通陈都宛丘（陈郢）' },
  { id: 'route_xinzheng_chenying', name: '郑陈官道', nameSource: 'geographic', from: 'city_xinzheng', to: 'city_chenying', routeType: 'official_road', chokepointIds: [], note: '新郑东南经许昌通宛丘陈郢' },

  // 鸿沟运河—济水—古黄河水系（水陆双通；跨河陆路经黎阳津；鸿沟系前360年魏惠王开凿，仅战国切片生效）
  { id: 'route_daliang_suiyang', name: '梁宋官道', nameSource: 'geographic', from: 'city_daliang', to: 'city_suiyang', routeType: 'official_road', chokepointIds: [], note: '魏大梁至宋睢阳中原大道' },
  { id: 'route_daliang_suiyang_water', name: '鸿沟运河', nameSource: 'historical', from: 'city_daliang', to: 'city_suiyang', routeType: 'river_way', chokepointIds: [], activeEras: ['zhanguo_qixiong'], note: '《史记·河渠书》前360年魏惠王开凿，战国中原漕运中枢' },
  { id: 'route_puyang_liyangjin', name: '卫北黎阳道', nameSource: 'geographic', from: 'city_puyang', to: 'pass_liyangjin', routeType: 'official_road', chokepointIds: [], note: '由濮阳北抵古黄河黎阳津（棘津）官道' },
  { id: 'route_liyangjin_handan', name: '黎阳邯郸官道', nameSource: 'historical', from: 'pass_liyangjin', to: 'city_handan', routeType: 'official_road', chokepointIds: [], note: '西渡黎阳津北入赵都邯郸平原干道' },
  { id: 'route_liyangjin_liaocheng', name: '黎阳聊城官道', nameSource: 'geographic', from: 'pass_liyangjin', to: 'city_liaocheng', routeType: 'official_road', chokepointIds: [], note: '东渡黎阳津直通齐西重镇聊城' },
  { id: 'route_puyang_liaocheng', name: '卫齐河济道', nameSource: 'geographic', from: 'city_puyang', to: 'city_liaocheng', routeType: 'official_road', chokepointIds: [], note: '濮阳东北通齐西聊城河济平原大道' },
  { id: 'route_daliang_liaocheng_water', name: '古济水漕道', nameSource: 'historical', from: 'city_daliang', to: 'city_liaocheng', routeType: 'river_way', chokepointIds: [], note: '古济水独流入海主漕运干线' },
  { id: 'route_daliang_handan_water', name: '古黄河故道航线', nameSource: 'historical', from: 'city_daliang', to: 'city_handan', routeType: 'river_way', chokepointIds: [], note: '宿胥口北流古黄河下游水运' },
  { id: 'route_suiyang_chenying', name: '宋陈官道', nameSource: 'geographic', from: 'city_suiyang', to: 'city_chenying', routeType: 'official_road', chokepointIds: [], note: '豫东平原连通睢阳与陈郢官道' },
  { id: 'route_suiyang_chenying_water', name: '鸿沟—颍水漕道', nameSource: 'historical', from: 'city_suiyang', to: 'city_chenying', routeType: 'river_way', chokepointIds: [], activeEras: ['zhanguo_qixiong'], note: '前360年鸿沟开凿后南入沙水、颍水支流之漕运干线' },
  { id: 'route_suiyang_qufu', name: '宋鲁官道', nameSource: 'geographic', from: 'city_suiyang', to: 'city_qufu', routeType: 'official_road', chokepointIds: [], note: '睢阳东北通鲁都曲阜大道' },
  { id: 'route_suiyang_qufu_water', name: '泗水漕道', nameSource: 'historical', from: 'city_suiyang', to: 'city_qufu', routeType: 'river_way', chokepointIds: [], note: '《尚书·禹贡》浮于淮泗达于荷' },
  { id: 'route_suiyang_shouchun', name: '淮北大道', nameSource: 'geographic', from: 'city_suiyang', to: 'city_shouchun', routeType: 'official_road', chokepointIds: [], note: '宋地南下淮南寿春陆路' },
  { id: 'route_suiyang_shouchun_water', name: '睢淮漕道', nameSource: 'historical', from: 'city_suiyang', to: 'city_shouchun', routeType: 'river_way', chokepointIds: [], activeEras: ['zhanguo_qixiong'], note: '战国鸿沟—睢水入淮南下寿春航线' },

  // ================= 赵 · 燕 · 齐 =================
  // 井陉道（经井陉关）
  { id: 'route_jinyang_jingxing', name: '井陉道西段', nameSource: 'historical', from: 'city_jinyang', to: 'pass_jingxing', routeType: 'mountain_trail', chokepointIds: [], note: '太行八陉第五陉西段，由晋阳东穿太行抵井陉关' },
  { id: 'route_jingxing_handan', name: '井陉道东段', nameSource: 'historical', from: 'pass_jingxing', to: 'city_handan', routeType: 'mountain_trail', chokepointIds: [], note: '出井陉关东南下河北平原抵赵都邯郸' },
  { id: 'route_jinyang_daijun', name: '雁门代道', nameSource: 'historical', from: 'city_jinyang', to: 'city_daijun', routeType: 'mountain_trail', chokepointIds: [], note: '晋阳北出塞北代郡军事干道' },
  { id: 'route_jinyang_yinshan', name: '勾注出塞道', nameSource: 'historical', from: 'city_jinyang', to: 'city_yinshan', routeType: 'mountain_trail', chokepointIds: [], note: '经勾注山（雁门）北出云中阴山草原古道' },
  { id: 'route_daijun_yinshan', name: '塞北阴山道', nameSource: 'geographic', from: 'city_daijun', to: 'city_yinshan', routeType: 'mountain_trail', chokepointIds: [], note: '沿长城以北桑干—阴山走廊连通代地与河套草原' },
  // 军都陉（经居庸关）
  { id: 'route_daijun_juyong', name: '军都陉西段', nameSource: 'historical', from: 'city_daijun', to: 'pass_juyong', routeType: 'mountain_trail', chokepointIds: [], note: '太行八陉第八陉西段，由代郡东入关沟抵居庸关' },
  { id: 'route_juyong_ji', name: '军都陉东段', nameSource: 'historical', from: 'pass_juyong', to: 'city_ji', routeType: 'mountain_trail', chokepointIds: [], note: '出居庸关南下燕山抵燕上都蓟城' },
  { id: 'route_handan_xiadu', name: '邯燕大道', nameSource: 'geographic', from: 'city_handan', to: 'city_xiadu', routeType: 'official_road', chokepointIds: [], note: '河北平原纵贯赵燕主官道' },
  { id: 'route_xiadu_ji', name: '易水燕都道', nameSource: 'geographic', from: 'city_xiadu', to: 'city_ji', routeType: 'official_road', chokepointIds: [], note: '燕下都北上蓟城畿辅大道' },
  { id: 'route_ji_xiangping', name: '辽西古道', nameSource: 'historical', from: 'city_ji', to: 'city_xiangping', routeType: 'official_road', chokepointIds: [], note: '又称傍海道，经辽西走廊通辽东襄平' },
  // 平阴津枢纽（跨古济水：聊城 ⇄ 平阴津 ⇄ 临淄 / 曲阜）
  { id: 'route_liaocheng_pingyinjin', name: '聊城平阴渡道', nameSource: 'geographic', from: 'city_liaocheng', to: 'pass_pingyinjin', routeType: 'official_road', chokepointIds: [], note: '由聊城东抵古济水平阴渡口官道' },
  { id: 'route_pingyinjin_linzi', name: '平阴临淄官道', nameSource: 'historical', from: 'pass_pingyinjin', to: 'city_linzi', routeType: 'official_road', chokepointIds: [], note: '东渡平阴津直入齐都临淄平原大道' },
  { id: 'route_pingyinjin_qufu', name: '平阴曲阜官道', nameSource: 'geographic', from: 'pass_pingyinjin', to: 'city_qufu', routeType: 'official_road', chokepointIds: [], note: '自平阴津南下泰西平原通鲁都曲阜' },
  { id: 'route_liaocheng_linzi_water', name: '济水入齐漕道', nameSource: 'historical', from: 'city_liaocheng', to: 'city_linzi', routeType: 'river_way', chokepointIds: [], note: '齐国沿古济水盐铁粮运干线' },
  { id: 'route_linzi_jimo', name: '胶东官道', nameSource: 'geographic', from: 'city_linzi', to: 'city_jimo', routeType: 'official_road', chokepointIds: [], note: '临淄东通胶东重镇即墨大道' },
  // 穆陵关道（经穆陵关）
  { id: 'route_linzi_muling', name: '穆陵关道北段', nameSource: 'historical', from: 'city_linzi', to: 'pass_muling', routeType: 'mountain_trail', chokepointIds: [], note: '由齐都临淄南穿沂山抵齐长城穆陵关' },
  { id: 'route_muling_ju', name: '穆陵关道南段', nameSource: 'historical', from: 'pass_muling', to: 'city_ju', routeType: 'mountain_trail', chokepointIds: [], note: '出穆陵关南下沂蒙丘陵直抵莒城' },
  { id: 'route_qufu_ju', name: '鲁莒官道', nameSource: 'geographic', from: 'city_qufu', to: 'city_ju', routeType: 'official_road', chokepointIds: [], note: '曲阜东绕泰沂南麓通莒城官道' },
  { id: 'route_ju_shouchun', name: '沂淮官道', nameSource: 'geographic', from: 'city_ju', to: 'city_shouchun', routeType: 'official_road', chokepointIds: [], note: '鲁南循沂沭河谷南下江淮大道' },

  // ================= 楚 · 江汉 · 江淮 · 江南 · 湘南（水陆双通） =================
  // 襄宛官道（经汉津渡汉水）
  { id: 'route_wancheng_hanjin', name: '宛襄汉津道', nameSource: 'historical', from: 'city_wancheng', to: 'pass_hanjin', routeType: 'official_road', chokepointIds: [], note: '由南阳盆地宛城南抵襄阳汉津渡口' },
  { id: 'route_hanjin_yingdu', name: '汉津郢都官道', nameSource: 'historical', from: 'pass_hanjin', to: 'city_yingdu', routeType: 'official_road', chokepointIds: [], note: '南渡汉津沿江汉西缘直趋楚都郢都' },
  { id: 'route_wancheng_yingdu_water', name: '汉水下游水道', nameSource: 'historical', from: 'city_wancheng', to: 'city_yingdu', routeType: 'river_way', chokepointIds: [], note: '汉水下游舟师直趋江汉干线' },
  // 义阳三关道（上淮窄浅可涉直抵冥阨塞，中淮宽阔段经下蔡津过淮通寿春与京口）
  { id: 'route_chenying_minge', name: '义阳三关道北段', nameSource: 'historical', from: 'city_chenying', to: 'pass_minge', routeType: 'mountain_trail', chokepointIds: [], note: '由陈郢南跨淮水上源浅段入桐柏大别山谷抵冥阨塞' },
  { id: 'route_minge_hanjin', name: '义阳三关道南段', nameSource: 'historical', from: 'pass_minge', to: 'pass_hanjin', routeType: 'mountain_trail', chokepointIds: [], note: '出冥阨塞西行随枣走廊接汉津渡口入郢' },
  { id: 'route_minge_huaijin', name: '柏举大别南道', nameSource: 'historical', from: 'pass_minge', to: 'pass_huaijin', routeType: 'official_road', chokepointIds: [], note: '《左传》前506年吴楚柏举之战大别南麓通道，由冥阨塞东出抵下蔡津' },
  { id: 'route_huaijin_shouchun', name: '下蔡寿春渡道', nameSource: 'historical', from: 'pass_huaijin', to: 'city_shouchun', routeType: 'official_road', chokepointIds: [], note: '北渡淮水下蔡津直通楚东都寿春' },

  { id: 'route_chenying_shouchun_land', name: '淮西官道', nameSource: 'geographic', from: 'city_chenying', to: 'city_shouchun', routeType: 'official_road', chokepointIds: [], note: '陈郢至寿春淮北平原官道' },
  { id: 'route_chenying_shouchun_water', name: '颍淮水道', nameSource: 'historical', from: 'city_chenying', to: 'city_shouchun', routeType: 'river_way', chokepointIds: [], note: '颍水汇淮水直抵寿春漕运干线' },

  // 江湘陆道（经津乡渡跨长江）
  { id: 'route_yingdu_jinxiang', name: '郢都津乡渡道', nameSource: 'historical', from: 'city_yingdu', to: 'pass_jinxiang', routeType: 'official_road', chokepointIds: [], note: '由纪南郢都南出抵长江津乡渡口' },
  { id: 'route_jinxiang_changsha', name: '江湘南陆道', nameSource: 'geographic', from: 'pass_jinxiang', to: 'city_changsha', routeType: 'official_road', chokepointIds: [], note: '南渡津乡渡绕洞庭东岸直抵湘江长沙' },
  { id: 'route_yingdu_changsha_water', name: '江湘洞庭水道', nameSource: 'historical', from: 'city_yingdu', to: 'city_changsha', routeType: 'river_way', chokepointIds: [], note: '长江—洞庭—湘水黄金水运航道' },
  { id: 'route_yingdu_shouchun_water', name: '江淝水道', nameSource: 'historical', from: 'city_yingdu', to: 'city_shouchun', routeType: 'river_way', chokepointIds: [], note: '长江经巢湖—淝水通淮南寿春航道' },

  // ---- 江南吴越统一真实路网（跨江干道经京口渡 / 采石矶 / 固陵江渡串联九城） ----
  { id: 'route_huaijin_jingkou', name: '江淮京口北道', nameSource: 'geographic', scaleLevel: 1, from: 'pass_huaijin', to: 'pass_jingkou', routeType: 'official_road', chokepointIds: [], note: '南渡下蔡津经江淮平原抵长江北岸京口渡' },
  { id: 'route_jingkou_zhufang', name: '京口朱方渡道', nameSource: 'historical', scaleLevel: 1, from: 'pass_jingkou', to: 'city_zhufang', routeType: 'official_road', chokepointIds: [], note: '南渡长江京口渡直入江南门户朱方' },
  { id: 'route_shouchun_zhufang_water', name: '邗沟—京口水道', nameSource: 'historical', scaleLevel: 1, from: 'city_shouchun', to: 'city_zhufang', routeType: 'river_way', chokepointIds: [], activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'], note: '《左传》前486年吴王夫差开邗沟沟通淮水与长江京口' },

  { id: 'route_changsha_yuzhang_land', name: '湘赣丘陵古道', nameSource: 'geographic', scaleLevel: 1, from: 'city_changsha', to: 'city_yuzhang', routeType: 'mountain_trail', chokepointIds: [], note: '越罗霄—幕阜丘陵连通长沙与赣水豫章（古干越）之湘赣陆道' },
  { id: 'route_yingdu_yuzhang_water', name: '江汉—彭蠡水道', nameSource: 'historical', scaleLevel: 1, from: 'city_yingdu', to: 'city_yuzhang', routeType: 'river_way', chokepointIds: [], note: '长江中游顺流过彭蠡泽入赣水直抵豫章舟师航道' },
  { id: 'route_yuzhang_caishi', name: '赣皖采石西道', nameSource: 'geographic', scaleLevel: 1, from: 'city_yuzhang', to: 'pass_caishi', routeType: 'mountain_trail', chokepointIds: [], note: '自豫章沿皖南丘陵东北出抵长江采石矶要津' },
  { id: 'route_caishi_jinling', name: '采石金陵官道', nameSource: 'historical', scaleLevel: 1, from: 'pass_caishi', to: 'city_jinling', routeType: 'official_road', chokepointIds: [], note: '由采石矶东北直抵江南西门户金陵' },
  { id: 'route_yuzhang_jinling_water', name: '彭蠡—长江采石水道', nameSource: 'historical', scaleLevel: 1, from: 'city_yuzhang', to: 'city_jinling', routeType: 'river_way', chokepointIds: [], note: '赣水—彭蠡泽—长江顺流过采石矶直抵金陵主航道' },

  // 江南吴越主干廊道（一级常显，保证全景下干道连续贯通）
  { id: 'route_jinling_zhufang_land', name: '宁镇官道', nameSource: 'geographic', scaleLevel: 1, from: 'city_jinling', to: 'city_zhufang', routeType: 'official_road', chokepointIds: [], note: '沿宁镇丘陵北麓东通朱方京口，串联西门户与北门户' },
  { id: 'route_jinling_zhufang_water', name: '长江宁镇水道', nameSource: 'historical', scaleLevel: 1, from: 'city_jinling', to: 'city_zhufang', routeType: 'river_way', chokepointIds: [], note: '长江下游黄金主航道，直连金陵与京口朱方' },

  { id: 'route_zhufang_meili_land', name: '丹徒—梅里驿道', nameSource: 'geographic', scaleLevel: 1, from: 'city_zhufang', to: 'city_meili', routeType: 'official_road', chokepointIds: [], note: '自京口朱方东南下常州、梅里官道' },
  { id: 'route_zhufang_meili_water', name: '江南古运河北段', nameSource: 'historical', scaleLevel: 1, from: 'city_zhufang', to: 'city_meili', routeType: 'river_way', chokepointIds: [], activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'], note: '春秋晚期吴越开浚贯通京口至梅里之江南古运河段' },

  { id: 'route_meili_gusu_land', name: '梅里—姑苏官道', nameSource: 'geographic', scaleLevel: 1, from: 'city_meili', to: 'city_gusu', routeType: 'official_road', chokepointIds: [], note: '吴国旧都梅里至新都姑苏畿辅干道' },
  { id: 'route_meili_gusu_water', name: '太湖北岸水道', nameSource: 'historical', scaleLevel: 1, from: 'city_meili', to: 'city_gusu', routeType: 'river_way', chokepointIds: [], note: '循太湖北岸与胥溪水网直抵姑苏城下' },

  // 吴越古道北段（经檇李古塞拆分为统一节点拓扑）
  { id: 'route_gusu_zuili_gate', name: '吴越古道北段', nameSource: 'historical', scaleLevel: 1, from: 'city_gusu', to: 'pass_zuili_gate', routeType: 'official_road', chokepointIds: [], note: '姑苏南出抵太湖东岸檇李古塞官道' },
  { id: 'route_zuili_gate_zuili', name: '檇李古塞南道', nameSource: 'historical', scaleLevel: 1, from: 'pass_zuili_gate', to: 'city_zuili', routeType: 'official_road', chokepointIds: [], note: '出檇李古塞直入嘉兴檇李战场' },
  { id: 'route_gusu_zuili_water', name: '江南古运河中段', nameSource: 'historical', scaleLevel: 1, from: 'city_gusu', to: 'city_zuili', routeType: 'river_way', chokepointIds: [], activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'], note: '春秋末吴越疏浚之太湖东岸苏嘉舟师主航道' },

  // 吴越古道中南段（经固陵江渡横渡钱塘江）
  { id: 'route_zuili_qiantang', name: '吴越古道中段', nameSource: 'historical', scaleLevel: 1, from: 'city_zuili', to: 'pass_qiantang', routeType: 'official_road', chokepointIds: [], note: '循杭嘉湖平原南抵钱塘固陵江渡北岸' },
  { id: 'route_qiantang_guling', name: '固陵渡南道', nameSource: 'historical', scaleLevel: 1, from: 'pass_qiantang', to: 'city_guling', routeType: 'official_road', chokepointIds: [], note: '南渡固陵江渡直抵钱塘固陵要塞' },
  { id: 'route_zuili_guling_water', name: '杭嘉湖水道', nameSource: 'historical', scaleLevel: 1, from: 'city_zuili', to: 'city_guling', routeType: 'river_way', chokepointIds: [], note: '太湖水网连通钱塘江口内河航线' },

  { id: 'route_guling_kuaiji_land', name: '吴越古道南段', nameSource: 'historical', scaleLevel: 1, from: 'city_guling', to: 'city_kuaiji', routeType: 'official_road', chokepointIds: [], note: '自固陵循萧绍平原东抵越都会稽官道' },
  { id: 'route_guling_kuaiji_water', name: '钱塘—鉴湖水道', nameSource: 'historical', scaleLevel: 1, from: 'city_guling', to: 'city_kuaiji', routeType: 'river_way', chokepointIds: [], note: '横渡钱塘江入鉴湖直通会稽主航道' },

  // 江南吴越二级支路（缩放 LOD 拉近时无缝浮现）
  { id: 'route_jinling_wuxing_land', name: '茅山—吴兴山道', nameSource: 'geographic', scaleLevel: 2, from: 'city_jinling', to: 'city_wuxing', routeType: 'mountain_trail', chokepointIds: [], note: '绕茅山与宜溧山地南下吴兴，太湖西线奇兵走廊' },
  { id: 'route_gusu_wuxing_water', name: '太湖横渡航道', nameSource: 'historical', scaleLevel: 2, from: 'city_gusu', to: 'city_wuxing', routeType: 'river_way', chokepointIds: [], note: '吴越水师横渡太湖直插乌程乌镇之高速水路' },
  { id: 'route_wuxing_zuili_land', name: '湖嘉平原道', nameSource: 'geographic', scaleLevel: 2, from: 'city_wuxing', to: 'city_zuili', routeType: 'official_road', chokepointIds: [], note: '太湖南岸横穿杭嘉湖水乡连接吴兴与檇李' },
  { id: 'route_wuxing_qiantang', name: '天目东麓古道', nameSource: 'geographic', scaleLevel: 2, from: 'city_wuxing', to: 'pass_qiantang', routeType: 'mountain_trail', chokepointIds: [], note: '沿天目山东麓与苕溪谷地南抵固陵江渡，可绕开檇李防线' },
  { id: 'route_kuaiji_juzhang_land', name: '宁绍官道', nameSource: 'geographic', scaleLevel: 2, from: 'city_kuaiji', to: 'city_juzhang', routeType: 'official_road', chokepointIds: [], note: '循会稽山北麓东通句章之浙东主干陆道' },
  { id: 'route_kuaiji_juzhang_water', name: '曹娥江—姚江水道', nameSource: 'historical', scaleLevel: 2, from: 'city_kuaiji', to: 'city_juzhang', routeType: 'river_way', chokepointIds: [], note: '浙东运河前身，连通会稽与句章舟师良港' },

  // ---- 东南百越（赣浙闽）山海廊道 ----
  { id: 'route_kuaiji_dongou_land', name: '浙南瓯越山道', nameSource: 'geographic', scaleLevel: 1, from: 'city_kuaiji', to: 'city_dongou', routeType: 'mountain_trail', chokepointIds: [], note: '越会稽山与括苍山地南下瓯江东瓯之浙南古道' },
  { id: 'route_yuzhang_dongou_land', name: '赣浙丘陵道', nameSource: 'geographic', scaleLevel: 1, from: 'city_yuzhang', to: 'city_dongou', routeType: 'mountain_trail', chokepointIds: [], note: '自赣东北穿怀玉—仙霞岭丘陵东通瓯越古道' },
  { id: 'route_dongou_dongye_land', name: '瓯闽沿海古道', nameSource: 'geographic', scaleLevel: 1, from: 'city_dongou', to: 'city_dongye', routeType: 'mountain_trail', chokepointIds: [], note: '循浙南闽东滨海山谷串联东瓯与闽越东冶' },
  { id: 'route_yuzhang_dongye_land', name: '武夷闽赣古道', nameSource: 'geographic', scaleLevel: 1, from: 'city_yuzhang', to: 'city_dongye', routeType: 'mountain_trail', chokepointIds: [], note: '穿武夷山隘沟通赣鄱与闽江下游东冶之百越通道' },
];

export const RIVERS: LinearFeature[] = [
  {
    id: 'river_yellow_paleo',
    name: '古黄河（宿胥口北流故道）',
    kind: 'river',
    paleoOnly: true,
    widthKm: 18,
    barrierStrength: 1.0,
    points: [
      [103.85, 36.08],
      [104.33, 36.46],
      [104.84, 37.13],
      [105.29, 37.49],
      [105.74, 37.55],
      [106.22, 38.10],
      [106.49, 38.63],
      [106.78, 39.22],
      [106.72, 39.86],
      [107.05, 40.48],
      [107.86, 40.83],
      [108.85, 40.59],
      [109.80, 40.45],
      [110.73, 40.33],
      [111.30, 40.15],
      [111.15, 39.42],
      [110.97, 38.81],
      [110.64, 38.19],
      [110.61, 37.40],
      [110.40, 36.70],
      [110.52, 35.87],
      [110.37, 35.20],
      [110.19, 34.76],
      [110.34, 34.61],
      [110.68, 34.71],
      [110.94, 34.76],
      [111.27, 34.82],
      [111.66, 35.00],
      [112.17, 35.00],
      [112.65, 34.85],
      [113.18, 35.02],
      [113.75, 35.05],
      [114.29, 35.23],
      [114.65, 35.64],
      [114.86, 36.02],
      [115.10, 36.70],
      [115.31, 37.28],
      [115.55, 37.63],
      [116.17, 38.25],
      [116.59, 38.75],
      [117.19, 38.92],
    ],
  },
  {
    id: 'river_yellow_modern',
    name: '现代黄河河道',
    kind: 'river',
    modernOnly: true,
    widthKm: 16,
    barrierStrength: 1.0,
    points: [
      [103.85, 36.08],
      [104.33, 36.46],
      [104.84, 37.13],
      [105.29, 37.49],
      [105.74, 37.55],
      [106.22, 38.10],
      [106.49, 38.63],
      [106.78, 39.22],
      [106.72, 39.86],
      [107.05, 40.48],
      [107.86, 40.83],
      [108.85, 40.59],
      [109.80, 40.45],
      [110.73, 40.33],
      [111.30, 40.15],
      [111.15, 39.42],
      [110.97, 38.81],
      [110.64, 38.19],
      [110.61, 37.40],
      [110.40, 36.70],
      [110.52, 35.87],
      [110.37, 35.20],
      [110.19, 34.76],
      [110.34, 34.61],
      [110.68, 34.71],
      [110.94, 34.76],
      [111.27, 34.82],
      [111.66, 35.00],
      [112.17, 35.00],
      [112.65, 34.85],
      [113.18, 35.02],
      [113.75, 35.05],
      [114.44, 35.00],
      [115.10, 35.20],
      [115.61, 35.67],
      [116.02, 36.14],
      [116.47, 36.55],
      [117.07, 36.72],
      [117.67, 36.99],
      [118.33, 37.37],
      [119.07, 37.78],
    ],
  },
  {
    id: 'river_wei',
    name: '渭水',
    kind: 'river',
    widthKm: 10,
    barrierStrength: 0.45,
    points: [
      [105.71, 34.67],
      [106.34, 34.53],
      [106.81, 34.38],
      [107.23, 34.35],
      [107.89, 34.23],
      [108.55, 34.23],
      [109.00, 34.44],
      [109.60, 34.56],
      [110.34, 34.61],
    ],
  },
  {
    id: 'river_fen',
    name: '汾水',
    kind: 'river',
    widthKm: 9,
    barrierStrength: 0.35,
    points: [
      [112.53, 37.66],
      [112.11, 37.22],
      [111.75, 36.93],
      [111.63, 36.26],
      [111.42, 35.96],
      [111.15, 35.58],
      [110.76, 35.49],
      [110.40, 35.32],
    ],
  },
  {
    id: 'river_yangtze',
    name: '长江（江水）',
    kind: 'river',
    widthKm: 20,
    barrierStrength: 1.15,
    points: [
      [103.44, 28.67],
      [104.24, 28.67],
      [104.54, 28.81],
      [105.35, 28.81],
      [106.13, 29.16],
      [106.66, 29.57],
      [107.35, 29.75],
      [108.10, 30.34],
      [108.40, 30.83],
      [109.06, 30.95],
      [109.54, 31.04],
      [109.86, 31.07],
      [110.31, 31.10],
      [110.70, 30.98],
      [111.03, 30.83],
      [111.27, 30.75],
      [111.81, 30.42],
      [112.26, 30.37],
      [112.94, 29.87],
      [113.18, 29.52],
      [113.75, 29.87],
      [114.35, 30.66],
      [115.01, 30.13],
      [115.58, 29.93],
      [116.14, 29.63],
      [116.80, 30.13],
      [117.13, 30.51],
      [117.73, 30.92],
      [118.27, 31.30],
      [118.69, 32.06],
      [119.46, 32.27],
      [120.30, 31.98],
      [120.93, 31.86],
      [121.74, 31.54],
    ],
  },
  {
    id: 'river_han',
    name: '汉水',
    kind: 'river',
    widthKm: 11,
    barrierStrength: 0.55,
    points: [
      [107.11, 33.06],
      [107.74, 33.00],
      [108.31, 32.97],
      [108.67, 32.80],
      [109.03, 32.71],
      [109.60, 32.91],
      [110.07, 32.86],
      [110.85, 32.83],
      [111.54, 32.48],
      [111.78, 32.12],
      [112.17, 31.98],
      [112.44, 31.42],
      [112.56, 31.21],
      [113.00, 30.60],
      [113.63, 30.45],
      [114.35, 30.66],
    ],
  },
  {
    id: 'river_huai',
    name: '淮水',
    kind: 'river',
    widthKm: 12,
    barrierStrength: 0.65,
    points: [
      [113.48, 32.33],
      [114.20, 32.27],
      [114.89, 32.24],
      [115.64, 32.50],
      [116.32, 32.50],
      [116.86, 32.53],
      [117.43, 32.97],
      [118.18, 32.89],
      [118.84, 33.27],
      [119.58, 33.82],
      [120.09, 34.26],
    ],
  },
  {
    id: 'river_ji',
    name: '古济水',
    kind: 'river',
    paleoOnly: true,
    widthKm: 10,
    barrierStrength: 0.5,
    points: [
      [113.39, 35.00],
      [114.23, 35.08],
      [114.89, 35.20],
      [115.73, 35.26],
      [116.17, 35.61],
      [116.29, 36.20],
      [116.65, 36.67],
      [117.25, 36.87],
      [117.85, 37.16],
      [118.42, 37.28],
    ],
  },
  {
    id: 'river_luo',
    name: '洛水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [110.61, 34.03],
      [111.15, 34.12],
      [111.75, 34.41],
      [112.50, 34.67],
      [113.06, 34.85],
    ],
  },
  {
    id: 'river_jing',
    name: '泾水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [106.81, 35.49],
      [107.50, 35.23],
      [108.22, 34.94],
      [108.76, 34.53],
      [109.06, 34.47],
    ],
  },
  {
    id: 'river_min',
    name: '岷江',
    kind: 'river',
    widthKm: 10,
    barrierStrength: 0.45,
    points: [
      [103.67, 30.95],
      [103.82, 30.45],
      [103.82, 29.98],
      [103.76, 29.52],
      [104.12, 29.08],
      [104.54, 28.81],
    ],
  },
  {
    id: 'river_jialing',
    name: '嘉陵江',
    kind: 'river',
    widthKm: 10,
    barrierStrength: 0.45,
    points: [
      [105.80, 32.42],
      [106.01, 31.63],
      [106.13, 30.83],
      [106.22, 30.16],
      [106.58, 29.60],
    ],
  },
  {
    id: 'river_xiang',
    name: '湘水',
    kind: 'river',
    widthKm: 11,
    barrierStrength: 0.5,
    points: [
      [111.60, 26.38],
      [112.20, 26.97],
      [112.62, 27.40],
      [112.88, 27.84],
      [112.88, 28.34],
      [112.91, 28.99],
      [113.18, 29.52],
    ],
  },
  {
    id: 'river_gan',
    name: '赣水',
    kind: 'river',
    widthKm: 11,
    barrierStrength: 0.5,
    points: [
      [114.92, 26.00],
      [114.92, 26.70],
      [115.04, 27.20],
      [115.46, 28.02],
      [115.84, 28.67],
      [116.11, 29.19],
    ],
  },
  {
    id: 'river_si',
    name: '泗水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [117.25, 35.70],
      [116.89, 35.52],
      [116.62, 35.26],
      [117.22, 34.56],
      [117.61, 34.12],
      [118.24, 33.68],
      [118.84, 33.27],
    ],
  },
  {
    id: 'river_ying',
    name: '颍水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [113.27, 34.29],
      [113.90, 34.00],
      [114.47, 33.71],
      [114.98, 33.50],
      [115.70, 32.94],
      [116.50, 32.59],
    ],
  },
  {
    id: 'river_zhang',
    name: '漳水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [113.21, 36.52],
      [113.81, 36.34],
      [114.41, 36.37],
      [114.98, 36.55],
      [115.19, 36.90],
    ],
  },
  {
    id: 'river_yishui',
    name: '易水',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.3,
    points: [
      [115.10, 39.42],
      [115.61, 39.25],
      [116.20, 39.10],
      [116.86, 39.07],
    ],
  },
  {
    id: 'river_zhejiang',
    name: '浙江（钱塘）',
    kind: 'river',
    widthKm: 10,
    barrierStrength: 0.5,
    points: [
      [119.31, 29.52],
      [119.76, 29.87],
      [120.18, 30.22],
      [120.66, 30.34],
    ],
  },
  {
    id: 'river_liao',
    name: '辽水',
    kind: 'river',
    widthKm: 9,
    barrierStrength: 0.35,
    points: [
      [123.32, 41.85],
      [122.90, 41.41],
      [122.66, 41.09],
      [122.18, 40.80],
    ],
  },
  // ---- 先秦关键支流与人工运河（消除跨陆折返与麻花航线） ----
  {
    id: 'river_su',
    name: '涑水',
    kind: 'river',
    widthKm: 6,
    barrierStrength: 0.22,
    points: [
      [111.12, 35.14],
      [110.72, 35.02],
      [110.28, 34.81],
    ],
  },
  {
    id: 'river_yu',
    name: '淯水（白河）',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.25,
    points: [
      [112.53, 33.00],
      [112.46, 32.68],
      [112.34, 32.32],
      [112.17, 31.98],
    ],
  },
  {
    id: 'river_honggou',
    name: '鸿沟—汴水',
    kind: 'river',
    activeEras: ['zhanguo_qixiong'],
    widthKm: 7,
    barrierStrength: 0.25,
    points: [
      [114.23, 35.08],
      [114.35, 34.79],
      [114.98, 34.60],
      [115.65, 34.41],
      [116.45, 34.28],
      [117.22, 34.20],
      [117.61, 34.12],
    ],
  },
  {
    id: 'river_heshui',
    name: '荷水',
    kind: 'river',
    widthKm: 6,
    barrierStrength: 0.22,
    points: [
      [115.65, 34.41],
      [116.18, 34.84],
      [116.62, 35.26],
    ],
  },
  {
    id: 'river_guo',
    name: '涡水',
    kind: 'river',
    widthKm: 6.5,
    barrierStrength: 0.24,
    points: [
      [115.65, 34.41],
      [115.82, 33.86],
      [116.25, 33.36],
      [116.68, 32.92],
      [116.86, 32.53],
    ],
  },
  {
    id: 'river_shaying',
    name: '沙水（鸿沟支渠）',
    kind: 'river',
    activeEras: ['zhanguo_qixiong'],
    widthKm: 6,
    barrierStrength: 0.22,
    points: [
      [115.65, 34.41],
      [115.28, 34.06],
      [114.88, 33.73],
      [114.98, 33.50],
    ],
  },
  {
    id: 'river_feishui',
    name: '巢湖—淝水',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.26,
    points: [
      [117.73, 30.92],
      [117.80, 31.28],
      [117.50, 31.60],
      [117.20, 31.96],
      [116.86, 32.53],
    ],
  },
  {
    id: 'river_hangou',
    name: '邗沟',
    kind: 'river',
    activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'],
    widthKm: 6.5,
    barrierStrength: 0.25,
    points: [
      [118.84, 33.27],
      [119.16, 32.92],
      [119.38, 32.56],
      [119.46, 32.27],
    ],
  },
  // ---- 江南吴越区域细化水系（缩放 LOD 拉近时显现） ----
  {
    id: 'river_jiangnan_canal',
    name: '江南古运河',
    kind: 'river',
    activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'],
    scaleLevel: 2,
    widthKm: 5,
    barrierStrength: 0.34,
    points: [
      [119.52, 32.18],
      [119.95, 31.82],
      [120.36, 31.56],
      [120.62, 31.30],
      [120.68, 30.98],
      [120.72, 30.72],
      [120.48, 30.46],
      [120.22, 30.24],
    ],
  },
  {
    id: 'river_tiaoxi',
    name: '东苕溪',
    kind: 'river',
    scaleLevel: 2,
    widthKm: 4.5,
    barrierStrength: 0.32,
    points: [
      [119.62, 30.32],
      [119.92, 30.60],
      [120.09, 30.89],
      [120.18, 31.08],
    ],
  },
  {
    id: 'river_caoe',
    name: '曹娥江—姚江',
    kind: 'river',
    scaleLevel: 2,
    widthKm: 5,
    barrierStrength: 0.35,
    points: [
      [120.82, 29.45],
      [120.78, 29.82],
      [120.58, 30.00],
      [121.02, 30.02],
      [121.45, 29.96],
      [121.66, 29.94],
    ],
  },
  // ---- 三切片重大史事河谷水系（赵灭代 / 长平之战 / 秦出武关 / 楚西黔中） ----
  {
    id: 'river_sanggan',
    name: '桑干河',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.42,
    points: [
      [112.88, 39.52],
      [113.72, 39.84],
      [114.58, 39.96],
      [115.38, 40.24],
      [115.86, 40.06],
      [116.22, 39.86],
    ],
  },
  {
    id: 'river_hutuo',
    name: '滹沱河',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.42,
    points: [
      [113.38, 38.92],
      [112.92, 38.52],
      [113.52, 38.28],
      [114.18, 38.18],
      [114.86, 38.15],
      [115.55, 38.22],
      [116.17, 38.25],
    ],
  },
  {
    id: 'river_qinshui',
    name: '沁水',
    kind: 'river',
    widthKm: 6.5,
    barrierStrength: 0.38,
    points: [
      [112.32, 36.68],
      [112.26, 36.18],
      [112.34, 35.68],
      [112.58, 35.28],
      [112.95, 35.09],
      [113.18, 35.02],
    ],
  },
  {
    id: 'river_danjiang',
    name: '丹江',
    kind: 'river',
    widthKm: 6.5,
    barrierStrength: 0.38,
    points: [
      [109.95, 33.86],
      [110.52, 33.58],
      [111.08, 33.2],
      [111.44, 32.82],
      [111.54, 32.48],
    ],
  },
  {
    id: 'river_yuan',
    name: '沅水',
    kind: 'river',
    widthKm: 9,
    barrierStrength: 0.48,
    points: [
      [109.78, 27.65],
      [110.35, 28.18],
      [110.95, 28.58],
      [111.62, 28.92],
      [112.22, 29.02],
    ],
  },
  {
    id: 'river_oujiang',
    name: '瓯江',
    kind: 'river',
    widthKm: 7.5,
    barrierStrength: 0.38,
    points: [
      [119.12, 28.07],
      [119.52, 28.22],
      [119.92, 28.44],
      [120.29, 28.14],
      [120.52, 28.08],
      [120.66, 28.02],
      [120.84, 27.97],
    ],
  },
  {
    id: 'river_minjiang',
    name: '闽江',
    kind: 'river',
    widthKm: 9,
    barrierStrength: 0.45,
    points: [
      [118.32, 27.04],
      [118.18, 26.64],
      [118.45, 26.42],
      [118.85, 26.22],
      [119.06, 26.21],
      [119.22, 26.12],
      [119.3, 26.06],
      [119.56, 26.08],
    ],
  },
  {
    id: 'river_yishui_lu',
    name: '沂水',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.34,
    points: [
      [118.18, 36.15],
      [118.4, 35.62],
      [118.36, 35.06],
      [118.32, 34.45],
      [118.28, 34.05],
    ],
  },
  {
    id: 'river_shushui',
    name: '沭水',
    kind: 'river',
    widthKm: 6.5,
    barrierStrength: 0.3,
    points: [
      [118.68, 36.12],
      [118.84, 35.58],
      [118.78, 35.05],
      [118.75, 34.48],
      [118.86, 34.12],
    ],
  },
  {
    id: 'river_weishui_qi',
    name: '潍水',
    kind: 'river',
    widthKm: 7,
    barrierStrength: 0.32,
    points: [
      [119.16, 35.65],
      [119.22, 36.1],
      [119.38, 36.55],
      [119.48, 36.95],
      [119.5, 37.06],
    ],
  },
  {
    id: 'river_dagu',
    name: '大沽河',
    kind: 'river',
    widthKm: 6,
    barrierStrength: 0.28,
    points: [
      [120.38, 37.24],
      [120.26, 36.92],
      [120.12, 36.65],
      [120.14, 36.32],
    ],
  },
  {
    id: 'river_wujiang',
    name: '乌江',
    kind: 'river',
    widthKm: 8,
    barrierStrength: 0.44,
    points: [
      [106.95, 27.45],
      [107.65, 27.85],
      [108.25, 28.35],
      [108.16, 29.29],
      [107.76, 29.32],
      [107.38, 29.72],
    ],
  },
];

export const MOUNTAIN_RIDGES: LinearFeature[] = [
  {
    id: 'mtn_qinling',
    name: '秦岭',
    kind: 'mountain',
    widthKm: 65,
    barrierStrength: 1.0,
    points: [
      [105.6, 34.0],
      [106.9, 34.0],
      [107.9, 33.92],
      [109.2, 33.85],
      [110.4, 33.82],
    ],
  },
  {
    id: 'mtn_xiaoshan',
    name: '崤山·伏牛',
    kind: 'mountain',
    widthKm: 48,
    barrierStrength: 0.85,
    points: [
      [110.8, 34.35],
      [111.55, 33.82],
      [112.35, 33.78],
    ],
  },
  {
    id: 'mtn_daba',
    name: '大巴山',
    kind: 'mountain',
    widthKm: 55,
    barrierStrength: 0.95,
    points: [
      [106.2, 32.35],
      [107.7, 32.18],
      [109.1, 31.95],
      [110.3, 31.55],
    ],
  },
  {
    id: 'mtn_taihang',
    name: '太行山',
    kind: 'mountain',
    widthKm: 48,
    barrierStrength: 0.92,
    points: [
      [112.9, 35.35],
      [113.45, 36.35],
      [113.62, 37.35],
      [114.35, 38.75],
      [115.35, 39.95],
    ],
  },
  {
    id: 'mtn_luliang',
    name: '吕梁山',
    kind: 'mountain',
    widthKm: 46,
    barrierStrength: 0.85,
    points: [
      [110.85, 36.1],
      [111.45, 37.65],
      [112.05, 38.9],
    ],
  },
  {
    id: 'mtn_yanshan',
    name: '燕山',
    kind: 'mountain',
    widthKm: 50,
    barrierStrength: 0.85,
    points: [
      [115.8, 40.35],
      [117.5, 40.58],
      [119.3, 40.45],
    ],
  },
  {
    id: 'mtn_dabie',
    name: '大别山',
    kind: 'mountain',
    widthKm: 45,
    barrierStrength: 0.72,
    points: [
      [114.5, 31.65],
      [115.85, 31.12],
      [116.55, 30.8],
    ],
  },
  {
    id: 'mtn_wushan',
    name: '巫山·武陵',
    kind: 'mountain',
    widthKm: 55,
    barrierStrength: 0.85,
    points: [
      [109.9, 31.0],
      [110.2, 30.15],
      [110.4, 28.8],
    ],
  },
  {
    id: 'mtn_yimeng',
    name: '泰山·沂蒙',
    kind: 'mountain',
    widthKm: 42,
    barrierStrength: 0.55,
    points: [
      [117.1, 36.26],
      [117.75, 36.02],
      [118.6, 35.65],
    ],
  },
  {
    id: 'mtn_wuyi',
    name: '武夷·江南丘陵',
    kind: 'mountain',
    widthKm: 60,
    barrierStrength: 0.65,
    points: [
      [116.2, 26.9],
      [117.75, 27.85],
      [119.3, 28.6],
    ],
  },
  {
    id: 'mtn_helan',
    name: '贺兰山',
    kind: 'mountain',
    widthKm: 36,
    barrierStrength: 0.8,
    points: [
      [105.82, 38.15],
      [105.92, 38.82],
      [106.35, 39.45],
    ],
  },
  // ---- 江南吴越区域细化山脉标注（缩放 LOD 拉近时显现） ----
  {
    id: 'mtn_tianmu',
    name: '天目山脉',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 28,
    barrierStrength: 0.62,
    points: [
      [118.95, 29.95],
      [119.28, 30.25],
      [119.52, 30.52],
      [119.72, 30.78],
    ],
  },
  {
    id: 'mtn_maoshan',
    name: '茅山—宁镇丘陵',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 18,
    barrierStrength: 0.38,
    points: [
      [118.92, 31.62],
      [119.22, 31.82],
      [119.45, 32.02],
    ],
  },
  {
    id: 'mtn_kuaiji',
    name: '会稽山—四明山',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 24,
    barrierStrength: 0.58,
    points: [
      [120.25, 29.55],
      [120.68, 29.68],
      [121.12, 29.74],
      [121.48, 29.62],
    ],
  },
  // ---- 三切片史实锚定名山（平王东迁 / 三家分晋 / 战国七雄） ----
  {
    id: 'mtn_yinshan',
    name: '阴山山脉',
    kind: 'mountain',
    widthKm: 48,
    barrierStrength: 0.78,
    points: [
      [107.35, 41.05],
      [108.95, 41.18],
      [110.55, 41.22],
      [112.25, 41.02],
    ],
  },
  {
    id: 'mtn_qishan_longshan',
    name: '岐山·陇山',
    kind: 'mountain',
    widthKm: 42,
    barrierStrength: 0.72,
    points: [
      [106.28, 35.58],
      [106.68, 35.02],
      [107.18, 34.68],
      [107.68, 34.56],
    ],
  },
  {
    id: 'mtn_zhongtiao',
    name: '中条·王屋山',
    kind: 'mountain',
    widthKm: 32,
    barrierStrength: 0.68,
    points: [
      [110.52, 34.86],
      [111.35, 34.96],
      [112.18, 35.16],
    ],
  },
  {
    id: 'mtn_gouzhu',
    name: '勾注·恒山',
    kind: 'mountain',
    widthKm: 40,
    barrierStrength: 0.78,
    points: [
      [112.62, 39.12],
      [113.45, 39.42],
      [114.22, 39.58],
    ],
  },
  {
    id: 'mtn_tongbai',
    name: '桐柏山',
    kind: 'mountain',
    widthKm: 34,
    barrierStrength: 0.62,
    points: [
      [113.12, 32.56],
      [113.68, 32.28],
      [114.22, 31.92],
    ],
  },
  {
    id: 'mtn_minshan',
    name: '岷山',
    kind: 'mountain',
    widthKm: 52,
    barrierStrength: 0.92,
    points: [
      [103.52, 32.68],
      [103.42, 31.78],
      [103.22, 30.92],
    ],
  },
  {
    id: 'mtn_jingshan',
    name: '荆山',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 32,
    barrierStrength: 0.65,
    points: [
      [110.95, 31.92],
      [111.35, 31.48],
      [111.68, 31.12],
    ],
  },
  {
    id: 'mtn_songshan',
    name: '嵩山',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 26,
    barrierStrength: 0.56,
    points: [
      [112.82, 34.52],
      [113.06, 34.48],
      [113.3, 34.42],
    ],
  },
  {
    id: 'mtn_lishan',
    name: '骊山',
    kind: 'mountain',
    scaleLevel: 2,
    widthKm: 18,
    barrierStrength: 0.42,
    points: [
      [109.16, 34.33],
      [109.28, 34.35],
      [109.42, 34.36],
    ],
  },
];

export const HISTORICAL_HYDRAULICS: HydraulicLandmark[] = [
  {
    id: 'hydraulic_shaopi',
    name: '芍陂（安丰塘）',
    shortLabel: '芍陂',
    lon: 116.75,
    lat: 32.34,
    builtPeriod: '约前 600 年（春秋楚庄王）',
    builder: '楚令尹 孙叔敖',
    activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'],
    note: '《淮南子》《水经注》载孙叔敖引淠水筑陂蓄灌，奠定楚国江淮粮仓之基。',
  },
  {
    id: 'hydraulic_zhangshui_12',
    name: '引漳十二渠（西门豹渠）',
    shortLabel: '引漳十二渠',
    lon: 114.44,
    lat: 36.32,
    builtPeriod: '约前 422—前 400 年（魏文侯）',
    builder: '邺令 西门豹（李悝变法同期）',
    activeEras: ['sanjia_fenjin', 'zhanguo_qixiong'],
    note: '《史记·滑稽列传》载西门豹治邺引漳水灌田，与李悝变法共铸战国初魏国霸业。',
  },
];

export const MARSH_ZONES: MarshZone[] = [
  {
    id: 'marsh_yunmeng',
    name: '云梦泽',
    kind: 'marsh',
    paleoOnly: true,
    lon: 113.18,
    lat: 30.22,
    polygon: [
      [112.48, 30.44],
      [112.68, 30.6],
      [112.96, 30.58],
      [113.16, 30.44],
      [113.42, 30.56],
      [113.74, 30.52],
      [114.04, 30.46],
      [113.94, 30.24],
      [113.76, 30.06],
      [113.54, 29.88],
      [113.3, 29.96],
      [113.06, 29.84],
      [112.82, 29.96],
      [112.66, 30.14],
      [112.52, 30.26],
    ],
  },
  {
    id: 'lake_dongting',
    name: '古洞庭湖',
    kind: 'lake',
    paleoOnly: false,
    lon: 112.78,
    lat: 29.18,
    polygon: [
      [113.12, 29.52],
      [113.21, 29.4],
      [113.12, 29.22],
      [112.98, 29.08],
      [112.96, 28.86],
      [112.8, 28.8],
      [112.64, 28.92],
      [112.42, 28.84],
      [112.16, 28.96],
      [112.24, 29.16],
      [112.46, 29.24],
      [112.66, 29.4],
      [112.9, 29.46],
    ],
  },
  {
    id: 'marsh_pengli',
    name: '彭蠡泽（鄱阳）',
    kind: 'lake',
    paleoOnly: false,
    lon: 116.32,
    lat: 29.04,
    polygon: [
      [116.14, 29.63],
      [116.25, 29.64],
      [116.27, 29.42],
      [116.44, 29.32],
      [116.66, 29.18],
      [116.72, 28.96],
      [116.58, 28.82],
      [116.62, 28.66],
      [116.38, 28.6],
      [116.16, 28.72],
      [116.0, 28.88],
      [115.96, 29.1],
      [116.08, 29.28],
      [116.11, 29.46],
    ],
  },
  {
    id: 'lake_chaohu',
    name: '巢湖',
    kind: 'lake',
    paleoOnly: false,
    lon: 117.54,
    lat: 31.58,
    polygon: [
      [117.24, 31.62],
      [117.34, 31.73],
      [117.5, 31.71],
      [117.58, 31.64],
      [117.74, 31.66],
      [117.86, 31.58],
      [117.78, 31.48],
      [117.6, 31.45],
      [117.46, 31.5],
      [117.32, 31.46],
      [117.22, 31.53],
    ],
  },
  {
    id: 'marsh_xingze',
    name: '荥泽',
    kind: 'marsh',
    paleoOnly: true,
    lon: 113.76,
    lat: 34.89,
    polygon: [
      [113.48, 34.92],
      [113.62, 35.01],
      [113.84, 35.02],
      [114.04, 34.95],
      [114.08, 34.84],
      [113.92, 34.79],
      [113.76, 34.82],
      [113.6, 34.77],
      [113.46, 34.83],
    ],
  },
  {
    id: 'marsh_daye',
    name: '大野泽',
    kind: 'marsh',
    paleoOnly: true,
    lon: 116.16,
    lat: 35.48,
    polygon: [
      [115.86, 35.22],
      [115.82, 35.42],
      [115.96, 35.62],
      [116.14, 35.8],
      [116.36, 35.84],
      [116.46, 35.68],
      [116.36, 35.5],
      [116.48, 35.34],
      [116.34, 35.16],
      [116.12, 35.12],
      [115.98, 35.19],
    ],
  },
  {
    id: 'marsh_julu',
    name: '大陆泽',
    kind: 'marsh',
    paleoOnly: true,
    lon: 115.08,
    lat: 37.4,
    polygon: [
      [114.84, 37.06],
      [114.78, 37.24],
      [114.9, 37.4],
      [114.82, 37.6],
      [114.98, 37.78],
      [115.22, 37.76],
      [115.36, 37.6],
      [115.24, 37.42],
      [115.34, 37.22],
      [115.2, 37.04],
      [115.02, 36.98],
    ],
  },
  {
    id: 'lake_taihu',
    name: '具区（太湖）',
    kind: 'lake',
    paleoOnly: false,
    lon: 120.16,
    lat: 31.22,
    polygon: [
      [119.92, 31.32],
      [120.04, 31.46],
      [120.12, 31.44],
      [120.14, 31.38],
      [120.22, 31.49],
      [120.32, 31.46],
      [120.34, 31.34],
      [120.44, 31.26],
      [120.38, 31.16],
      [120.48, 31.06],
      [120.4, 30.98],
      [120.22, 30.96],
      [120.02, 30.99],
      [119.9, 31.1],
      [119.87, 31.22],
    ],
  },
  {
    id: 'lake_jianhu',
    name: '鉴湖水泽',
    kind: 'lake',
    scaleLevel: 2,
    paleoOnly: false,
    lon: 120.5,
    lat: 29.91,
    polygon: [
      [120.28, 29.94],
      [120.42, 29.97],
      [120.56, 29.96],
      [120.72, 29.95],
      [120.75, 29.89],
      [120.62, 29.86],
      [120.46, 29.87],
      [120.32, 29.89],
    ],
  },
];

export const GEO_REGION_DETAIL_VIEWS: Partial<
  Record<GeoRegionId, { lon: number; lat: number; zoom: number; label: string }>
> = {
  jiangnan: {
    lon: 120.2,
    lat: 30.98,
    zoom: 2.95,
    label: '拉近细览「江南吴越」二级城邑',
  },
};

export const HISTORICAL_BOOKMARKS = [
  {
    id: 'bm_hangu',
    label: '崤函关中门户',
    subtitle: '秦岭与黄河夹峙函谷关',
    lon: 110.6,
    lat: 34.45,
    zoom: 2.35,
  },
  {
    id: 'bm_taihang',
    label: '太行八陉与上党',
    subtitle: '山地阻隔分割晋阳与邯郸',
    lon: 113.6,
    lat: 36.8,
    zoom: 2.25,
  },
  {
    id: 'bm_bashu',
    label: '秦岭大巴与蜀道',
    subtitle: '汉中夹谷与剑门关锁钥',
    lon: 106.3,
    lat: 31.7,
    zoom: 2.15,
  },
  {
    id: 'bm_yunmeng',
    label: '江汉云梦与冥阨塞',
    subtitle: '大别山与云梦大泽拱卫郢都',
    lon: 113.1,
    lat: 30.9,
    zoom: 2.2,
  },
  {
    id: 'bm_jiangnan',
    label: '江南吴越太湖水网',
    subtitle: '无缝放大展开九城四津与吴越古道',
    lon: 120.2,
    lat: 30.98,
    zoom: 2.95,
  },
];

export const PRESET_SETTLEMENT_COORDS = new Map<string, { lon: number; lat: number }>(
  INITIAL_SETTLEMENTS.map((s) => [s.id, { lon: s.lon, lat: s.lat }])
);

export const PRESET_CHOKEPOINT_COORDS = new Map<string, { lon: number; lat: number }>(
  INITIAL_CHOKEPOINTS.map((c) => [c.id, { lon: c.lon, lat: c.lat }])
);

export function isPresetHistoricalSettlement(id: string): boolean {
  return PRESET_SETTLEMENT_COORDS.has(id);
}

export function isPresetHistoricalChokepoint(id: string): boolean {
  return PRESET_CHOKEPOINT_COORDS.has(id);
}

// ============================================================================
// HYDROLOGY METADATA CATALOG (43 RIVERS + 9 LAKES/MARSHES)
// Standard Strahler-style river hierarchy, river basins, crossing rules, and
// Pre-Qin historical geography notes.
// ============================================================================

export const RIVER_TIER_LABELS: Record<RiverTier, string> = {
  major_barrier: '干流大河',
  regional_trunk: '区域河流',
  tributary: '支流',
  canal: '人工运河',
};

export const RIVER_BASIN_LABELS: Record<RiverBasinId, string> = {
  yellow: '黄河水系',
  yangtze: '长江水系',
  huai: '淮河水系',
  ji: '古济水系（独流入海）',
  hai_liao: '海河—辽河水系',
  zhemin: '浙闽独流入海',
  shandong_coastal: '齐鲁沿海诸水',
  canal_link: '跨流域人工运河',
};

export const RIVER_CROSS_RULE_LABELS: Record<RiverCrossRule, string> = {
  ford_required: '必经津渡（禁陆路直跨）',
  fordable: '可涉渡 / 架桥',
};

export const WATER_BODY_PASSABILITY_LABELS: Record<WaterBodyPassability, string> = {
  impassable_lake: '开阔大湖（不可陆穿 · 需绕岸或行船）',
  extreme_marsh: '古泽沼泽（陆军极高阻 · 重兵难行）',
};

export const WATER_DEPTH_CLASS_LABELS: Record<WaterDepthClass, string> = {
  deep_lake: '深水湖盆（5–15m）',
  shallow_lake: '浅水大湖（2–4m）',
  seasonal_marsh: '浅泽漫滩（<2m）',
};

export const WATER_NAVIGATION_CLASS_LABELS: Record<WaterNavigationClass, string> = {
  large_vessel: '大型船队',
  shallow_craft: '轻舟漕船',
  unnavigable: '浅泽难航',
};

export const RIVER_CHANNEL_SCALE_LABELS: Record<RiverChannelScale, string> = {
  great_river: '巨川阔流',
  major_river: '宽阔大河',
  regional_river: '区域河道',
  canal_channel: '人工漕渠',
  tributary_stream: '狭窄溪谷',
};

export const RIVER_NAVIGATION_CLASS_LABELS: Record<WaterNavigationClass, string> = {
  large_vessel: '大型船队',
  shallow_craft: '轻舟漕船',
  unnavigable: '急滩难航',
};

export const RIVER_FLOW_REGIME_LABELS: Record<RiverFlowRegime, string> = {
  calm: '平缓流段',
  moderate: '常流急段',
  rapids: '急流险滩',
};

export const RIVER_REACH_SCALE_LABELS: Record<RiverReachScale, string> = {
  great_waterway: '巨川阔流',
  wide_river: '宽阔大河',
  regional_channel: '区域河道',
  canal_channel: '人工漕渠',
  narrow_stream: '狭窄溪谷',
};

export const RIVER_FLEET_CAPACITY_LABELS: Record<RiverFleetCapacity, string> = {
  large_fleet: '大型船队',
  shallow_craft: '轻舟漕船',
  unnavigable: '难通大舟',
};

export interface RiverHydrologyMeta {
  riverTier: RiverTier;
  basin: RiverBasinId;
  defaultCrossRule: RiverCrossRule;
  navigable: boolean;
  note: string;
}

export interface MarshHydrologyMeta {
  basin: RiverBasinId;
  passability: WaterBodyPassability;
  depthClass: WaterDepthClass;
  navigationClass: WaterNavigationClass;
  navigable: boolean;
  note: string;
}

export const RIVER_HYDROLOGY_META: Record<string, RiverHydrologyMeta> = {
  // 一级天险大河（8条，默认强制必经津渡）
  river_yangtze: {
    riverTier: 'major_barrier',
    basin: 'yangtze',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '《禹贡》称“江水”，先秦华夏南疆第一天险；上游出三峡急滩险峻，荆扬以下江阔水深，大军绝难徒涉，唯赖夏口、采石、京口等巨津渡江。',
  },
  river_yellow_paleo: {
    riverTier: 'major_barrier',
    basin: 'yellow',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '《禹贡》与《山海经》所载先秦大河故道：出孟津过荥阳，于宿胥口折向东北循太行东麓北流入古渤海；水势湍急多沙，南北大军必由蒲津、茅津、孟津、白马等津渡。',
  },
  river_yellow_modern: {
    riverTier: 'major_barrier',
    basin: 'yellow',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '现代黄河下游东流经豫鲁入渤海之河道对照模式；河槽宽阔悬河显著，仍属一级渡江天险。',
  },
  river_han: {
    riverTier: 'major_barrier',
    basin: 'yangtze',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '长江最大支流，发源于汉中、过襄樊南汇长江；“汉水以为池”，为楚国北屏天险与秦楚沿江顺流攻防之黄金通道。',
  },
  river_huai: {
    riverTier: 'major_barrier',
    basin: 'huai',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '古代“四渎”之一（独流入海），横亘中原与江淮之间；中下游河阔泽广，为春秋吴楚争淮与战国楚寿春防线核心天堑。',
  },
  river_wei: {
    riverTier: 'regional_trunk',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '关中八百里秦川主干河道，东出潼关汇黄河；沿岸广筑渭桥与漕渠，为秦国关中核心漕运命脉。',
  },
  river_ji: {
    riverTier: 'major_barrier',
    basin: 'ji',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '古代“四渎”之一，自荥泽出、经大野泽东北穿鲁北平原独流入海；水清河深，为齐国西境天然护城河与中原通齐水运干线。',
  },
  river_zhejiang: {
    riverTier: 'major_barrier',
    basin: 'zhemin',
    defaultCrossRule: 'ford_required',
    navigable: true,
    note: '先秦称“浙江”（钱塘江），潮涌江阔，吴越两国长期隔江对峙，必借固陵、钱塘等津渡方能大举过江。',
  },

  // 二级区域干流（12条）
  river_fen: {
    riverTier: 'regional_trunk',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '三晋腹心河谷动脉，串连晋阳、绛城、安邑，晋秦“泛舟之役”由此转入黄河。',
  },
  river_min: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '成都平原母亲河，秦李冰筑都江堰后化害为利，顺流直通川江。',
  },
  river_jialing: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '巴蜀东北纵贯干流，南汇长江于江州（重庆），沟通汉中与巴地。',
  },
  river_xiang: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '湖湘核心干流，北注古洞庭湖汇长江，为楚国南拓长沙与岭南之主要水路。',
  },
  river_gan: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '江西纵贯干流，经豫章北注彭蠡泽（鄱阳湖），为干越与楚国东南水运要道。',
  },
  river_yuan: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '湘西武陵山地主干河道，流经黔中郡腹地东汇洞庭，楚国经略西南之生命线。',
  },
  river_wujiang: {
    riverTier: 'regional_trunk',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '穿行武陵与大娄山深切峡谷，滩险流急，于涪陵北汇长江，为巴楚东南山地天然屏障。',
  },
  river_liao: {
    riverTier: 'regional_trunk',
    basin: 'hai_liao',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '辽东平原主干河道，燕将秦开拓地置辽东郡后，襄平即依辽水流域而立。',
  },
  river_sanggan: {
    riverTier: 'regional_trunk',
    basin: 'hai_liao',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '代郡盆地至幽燕之山地走廊河谷，出燕山称永定河，为赵、燕北疆与胡骑往来通道。',
  },
  river_hutuo: {
    riverTier: 'regional_trunk',
    basin: 'hai_liao',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '穿太行山出井陉口注河北平原，扼晋阳东出邯郸、中山之要冲。',
  },
  river_oujiang: {
    riverTier: 'regional_trunk',
    basin: 'zhemin',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '浙南山地独流入海主干，下游孕育瓯越（东瓯）平原与良港。',
  },
  river_minjiang: {
    riverTier: 'regional_trunk',
    basin: 'zhemin',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '福建第一大河，穿武夷—戴云山谷东汇东海，下游为闽越都邑东冶所在。',
  },

  // 人工运河（3条）
  river_honggou: {
    riverTier: 'canal',
    basin: 'canal_link',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '魏惠王引黄河水经荥泽、大梁南通淮水支流之战国大运河，首次打通河、济、淮、泗四大水系。',
  },
  river_hangou: {
    riverTier: 'canal',
    basin: 'canal_link',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '前486年吴王夫差开凿，沟通长江与淮水，吴国舟师借此北上争霸中原。',
  },
  river_jiangnan_canal: {
    riverTier: 'canal',
    basin: 'canal_link',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '吴越先后疏浚贯通京口、梅里、姑苏、檇李至钱塘的江南水网主干运河，河平水稳。',
  },

  // 三级中小支流（20条）
  river_luo: {
    riverTier: 'tributary',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '流经东周王畿洛邑，东汇黄河，河洛盆地农耕与漕运核心支流。',
  },
  river_jing: {
    riverTier: 'tributary',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '关中北翼大支流，汇入渭水，战国末郑国渠即引泾水灌溉关中四万顷良田。',
  },
  river_su: {
    riverTier: 'tributary',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '晋南运城盆地内流支流，经安邑西注黄河，水浅易涉。',
  },
  river_qinshui: {
    riverTier: 'tributary',
    basin: 'yellow',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '发源太岳山穿太行南麓入河内怀邑汇黄河，构成上党与河内间山谷走廊。',
  },
  river_si: {
    riverTier: 'tributary',
    basin: 'huai',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '发源泰山南麓，经曲阜、彭城南入淮水，为鲁国与宋楚交通之重要水系。',
  },
  river_ying: {
    riverTier: 'tributary',
    basin: 'huai',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '出嵩山南麓经许、陈（淮阳）南汇淮水，淮河最大北岸支流，利于小舟通航。',
  },
  river_heshui: {
    riverTier: 'tributary',
    basin: 'ji',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '连通古济水、大野泽与泗水之古水系纽带，陶邑（定陶）“天下之中”的水运依托。',
  },
  river_guo: {
    riverTier: 'tributary',
    basin: 'huai',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '鸿沟系南下入淮的重要支流，自商丘、陈东斜穿黄淮平原入淮。',
  },
  river_shaying: {
    riverTier: 'tributary',
    basin: 'huai',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '鸿沟沟通颍水的关键分渠，魏楚运粮船队借此直下淮阳与寿春。',
  },
  river_feishui: {
    riverTier: 'tributary',
    basin: 'huai',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '经寿春沟通淮水与巢湖、长江的江淮枢纽支流，楚国东迁寿春后之水网门户。',
  },
  river_yu: {
    riverTier: 'tributary',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '南阳盆地核心支流（今白河），穿宛城南汇汉水，为南阳通襄樊之天然水路。',
  },
  river_danjiang: {
    riverTier: 'tributary',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '武关谷道所依山间河谷，流经商於之地东南注汉水，秦楚争锋咽喉。',
  },
  river_zhang: {
    riverTier: 'tributary',
    basin: 'hai_liao',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '出上党穿太行至邺城、邯郸南翼，战国西门豹引漳水十二渠灌溉邺地。',
  },
  river_yishui: {
    riverTier: 'tributary',
    basin: 'hai_liao',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '燕下都（易县）南境防线河道，“风萧萧兮易水寒”，燕赵边境标志性水系。',
  },
  river_tiaoxi: {
    riverTier: 'tributary',
    basin: 'yangtze',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '天目山北麓溪流，经吴兴（乌程）北注太湖，吴越西线舟楫水道。',
  },
  river_caoe: {
    riverTier: 'tributary',
    basin: 'zhemin',
    defaultCrossRule: 'fordable',
    navigable: true,
    note: '浙东宁绍平原河网主脉，连通越都会稽与东海良港句章。',
  },
  river_yishui_lu: {
    riverTier: 'tributary',
    basin: 'shandong_coastal',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '发源鲁中沂蒙山地，南流贯通临沂河谷汇泗淮，鲁东南与齐南交通走廊。',
  },
  river_shushui: {
    riverTier: 'tributary',
    basin: 'shandong_coastal',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '流经古莒国（莒城）核心河谷，为莒地农耕命脉。',
  },
  river_weishui_qi: {
    riverTier: 'tributary',
    basin: 'shandong_coastal',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '鲁东胶莱平原西部主河，北入莱州湾，分隔临淄腹地与胶东即墨。',
  },
  river_dagu: {
    riverTier: 'tributary',
    basin: 'shandong_coastal',
    defaultCrossRule: 'fordable',
    navigable: false,
    note: '胶东半岛最大内河，经即墨（古莱城）南注胶州湾，孕育胶东谷地。',
  },
};

export const MARSH_HYDROLOGY_META: Record<string, MarshHydrologyMeta> = {
  marsh_yunmeng: {
    basin: 'yangtze',
    passability: 'extreme_marsh',
    depthClass: 'seasonal_marsh',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '先秦江汉平原浩瀚古大泽，沼泽河汊交错，拱卫楚郢都东南侧翼；后世因泥沙淤积渐次萎缩。',
  },
  lake_dongting: {
    basin: 'yangtze',
    passability: 'impassable_lake',
    depthClass: 'deep_lake',
    navigationClass: 'large_vessel',
    navigable: true,
    note: '长江中游吞吐大湖，汇聚湘、沅诸水，水面开阔不可陆穿，为江汉通长沙水师咽喉。',
  },
  marsh_pengli: {
    basin: 'yangtze',
    passability: 'impassable_lake',
    depthClass: 'deep_lake',
    navigationClass: 'large_vessel',
    navigable: true,
    note: '《禹贡》称“彭蠡既猪”（今鄱阳湖前身），控赣水入江之口，为楚越东南水运枢纽。',
  },
  lake_chaohu: {
    basin: 'yangtze',
    passability: 'impassable_lake',
    depthClass: 'shallow_lake',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '江淮之间天然内陆大湖，北经淝水接寿春、南通长江，为江淮水陆攻防缓冲地。',
  },
  marsh_xingze: {
    basin: 'yellow',
    passability: 'extreme_marsh',
    depthClass: 'seasonal_marsh',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '古黄河与济水、鸿沟交汇蓄水大泽，位于虎牢关以东、大梁以西，后世因黄河淤垫涸灭。',
  },
  marsh_daye: {
    basin: 'ji',
    passability: 'extreme_marsh',
    depthClass: 'seasonal_marsh',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '《禹贡》名泽（今巨野泽故址），古济水与荷水蓄泄枢纽，分隔齐鲁与宋魏平原。',
  },
  marsh_julu: {
    basin: 'hai_liao',
    passability: 'extreme_marsh',
    depthClass: 'seasonal_marsh',
    navigationClass: 'unnavigable',
    navigable: false,
    note: '太行山东麓河北平原古大泽（钜鹿大陆泽），泥淖深广，制约燕赵邯郸一线大军机动。',
  },
  lake_taihu: {
    basin: 'yangtze',
    passability: 'impassable_lake',
    depthClass: 'shallow_lake',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '先秦称“具区”或“震泽”，水面广袤而湖底平浅（均深约2m），姑苏、梅里、吴兴环湖而立，为吴越平底战船操演主战场。',
  },
  lake_jianhu: {
    basin: 'zhemin',
    passability: 'impassable_lake',
    depthClass: 'shallow_lake',
    navigationClass: 'shallow_craft',
    navigable: true,
    note: '会稽山北麓古泻湖水泽，庇护越都会稽腹心并与钱塘江、曹娥江水网相通。',
  },
};

const GREAT_RIVER_IDS = new Set([
  'river_yangtze',
  'river_yellow_paleo',
  'river_yellow_modern',
]);

const LARGE_VESSEL_RIVER_IDS = new Set([
  'river_yangtze',
  'river_yellow_paleo',
  'river_yellow_modern',
  'river_han',
  'river_huai',
  'river_ji',
  'river_zhejiang',
]);

function deriveRiverChannelScale(id: string, tier: RiverTier): RiverChannelScale {
  if (GREAT_RIVER_IDS.has(id)) return 'great_river';
  if (tier === 'major_barrier') return 'major_river';
  if (tier === 'regional_trunk') return 'regional_river';
  if (tier === 'canal') return 'canal_channel';
  return 'tributary_stream';
}

function deriveRiverNavigationClass(id: string, navigable: boolean): WaterNavigationClass {
  if (!navigable) return 'unnavigable';
  if (LARGE_VESSEL_RIVER_IDS.has(id)) return 'large_vessel';
  return 'shallow_craft';
}

/**
 * Centripetal Catmull-Rom spline (alpha = 0.5) for natural river polylines.
 * Guarantees C1 smooth organic meanders with zero loops/overshoots while passing
 * strictly through every original historical anchor vertex (so fords & settlements stay locked).
 */
function smoothRiverCentripetalCatmullRom(pts: [number, number][]): [number, number][] {
  // Deduplicate near-identical consecutive points first
  const clean: [number, number][] = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) {
      clean.push([p[0], p[1]]);
    }
  }
  const n = clean.length;
  if (n < 3) return clean;

  const lerpPt = (
    a: [number, number],
    b: [number, number],
    t: number
  ): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

  const out: [number, number][] = [clean[0]];
  for (let i = 0; i < n - 1; i++) {
    const p1 = clean[i];
    const p2 = clean[i + 1];
    const p0: [number, number] =
      i > 0 ? clean[i - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    const p3: [number, number] =
      i + 2 < n ? clean[i + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];

    const d01 = Math.max(1e-5, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
    const d12 = Math.max(1e-5, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
    const d23 = Math.max(1e-5, Math.hypot(p3[0] - p2[0], p3[1] - p2[1]));

    const t0 = 0;
    const t1 = t0 + Math.sqrt(d01);
    const t2 = t1 + Math.sqrt(d12);
    const t3 = t2 + Math.sqrt(d23);

    const steps = Math.max(3, Math.min(8, Math.ceil(d12 / 0.16)));
    for (let k = 1; k < steps; k++) {
      const t = t1 + (k / steps) * (t2 - t1);
      const a1 = lerpPt(p0, p1, (t - t0) / (t1 - t0));
      const a2 = lerpPt(p1, p2, (t - t1) / (t2 - t1));
      const a3 = lerpPt(p2, p3, (t - t2) / (t3 - t2));
      const b1 = lerpPt(a1, a2, (t - t0) / (t2 - t0));
      const b2 = lerpPt(a2, a3, (t - t1) / (t3 - t1));
      const c = lerpPt(b1, b2, (t - t1) / (t2 - t1));
      out.push([Number(c[0].toFixed(4)), Number(c[1].toFixed(4))]);
    }
    out.push(p2);
  }
  return out;
}

// Hydrate RIVERS and MARSH_ZONES in-place so all consumers share a single source of truth
for (const r of RIVERS) {
  r.points = smoothRiverCentripetalCatmullRom(r.points);
  const meta = RIVER_HYDROLOGY_META[r.id];
  if (meta) {
    r.riverTier = meta.riverTier;
    r.basin = meta.basin;
    r.defaultCrossRule = meta.defaultCrossRule;
    r.channelScale = deriveRiverChannelScale(r.id, meta.riverTier);
    r.navigationClass = deriveRiverNavigationClass(r.id, meta.navigable);
    r.navigable = meta.navigable;
    r.note = meta.note;
  }
}

for (const m of MARSH_ZONES) {
  const meta = MARSH_HYDROLOGY_META[m.id];
  if (meta) {
    m.basin = meta.basin;
    m.passability = meta.passability;
    m.depthClass = meta.depthClass;
    m.navigationClass = meta.navigationClass;
    m.navigable = meta.navigable;
    m.note = meta.note;
  }
}

export function getRiverHydrology(
  river: LinearFeature
): RiverHydrologyMeta & {
  crossRule: RiverCrossRule;
  channelScale: RiverChannelScale;
  navigationClass: WaterNavigationClass;
} {
  const meta: RiverHydrologyMeta = RIVER_HYDROLOGY_META[river.id] ?? {
    riverTier: river.widthKm >= 10 && river.barrierStrength >= 0.45 ? 'major_barrier' : 'tributary',
    basin: 'yangtze',
    defaultCrossRule: river.widthKm >= 10 && river.barrierStrength >= 0.45 ? 'ford_required' : 'fordable',
    navigable: river.widthKm >= 7,
    note: '',
  };
  return {
    ...meta,
    crossRule: meta.defaultCrossRule,
    channelScale: deriveRiverChannelScale(river.id, meta.riverTier),
    navigationClass: deriveRiverNavigationClass(river.id, meta.navigable),
  };
}

export function getMarshHydrology(marsh: MarshZone): MarshHydrologyMeta {
  return (
    MARSH_HYDROLOGY_META[marsh.id] ?? {
      basin: 'yangtze',
      passability: marsh.kind === 'lake' ? 'impassable_lake' : 'extreme_marsh',
      depthClass: marsh.kind === 'lake' ? 'shallow_lake' : 'seasonal_marsh',
      navigationClass: marsh.kind === 'lake' ? 'shallow_craft' : 'unnavigable',
      navigable: marsh.kind === 'lake',
      note: '',
    }
  );
}


