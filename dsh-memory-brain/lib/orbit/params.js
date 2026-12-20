/**
 * 恒星记忆体系的物理参数。所有数字集中在这里，改完刷新页面即可（数据层按 mtime 热重载）。
 *
 * 单位：距离用「世界单位」，1 个单位 ≈ 屏幕上恒星半径的若干倍；时间用毫秒。
 */

export const DAY = 86400000

// ---- 轨道几何
/** 恒星核：人格与性格粒子所在，不参与衰减 */
export const R_CORE = 0.4
/** 安全区外沿：只作轨道几何 / 旧展示接口的半径基准；可读等级改由寿命曲线决定 */
export const R_SAFE = 1.55

// ---- 分层轨道：不同种类的记忆各占一条环带，环带内部按「快要忘了」的程度往外挪。
// 不这么分的话，几百条同龄记忆会挤在同一个半径上，看起来就是一根项链。
/** 知识带（文档、技能、人物等）与对话带的半径区间 */
export const BANDS = {
  document: [0.5, 1.0],
  episode: [1.05, 1.5],
  default: [0.5, 1.0],
}
/** 遗忘边界：r > R_OUT 完全消散，只剩暗尘 */
export const R_OUT = 4.2

// ---- 生命周期（硬边界：分区只由时间决定，使用不算在里头）
/**
 * 安全区边界（天）：age < SAFE_DAYS 在安全区，可读短摘要 / 关键词 / 有效来源。
 * 分区唯一由时间决定 —— 用得再多、再重要，也不能把老记录留在安全区。
 */
export const SAFE_DAYS = 30
/** 旧日档案边界（天）：age ≥ ARCHIVE_DAYS 离开主图和日常召回，只能从旧日档案入口显式读降级投影 */
export const ARCHIVE_DAYS = 130
/**
 * M16.2 保有率曲线：第 0 天 1 → 第 30 天同一个锚点 k → 第 130 天 0。
 * 两段各自线性连续，第 30 天两侧共用 k，不再从 0 重新起算。
 */
export const RETENTION_K = 0.5
/**
 * 可读投影的年龄边界（天）：原文 / 摘要 / 关键词 / 残影。
 * 摘要在 age=30 即生效；k/2 在第二段线性曲线上恰为两端的年龄中点 80；
 * 归档从 130 天起只给残影。视觉半径、使用次数、重要度都不参与这套判定。
 */
export const READABLE_DAYS = [SAFE_DAYS, (SAFE_DAYS + ARCHIVE_DAYS) / 2, ARCHIVE_DAYS]
/** 可读降级对应的保有率参考门槛（摘要 k、关键词 k/2、残影 0） */
export const READABLE_THRESHOLDS = [RETENTION_K, RETENTION_K / 2, 0]
/** 检索热度随时间冷却的半衰期（天）；热度只用于排序，不影响寿命与可读等级 */
export const HEAT_HALF_DAYS = 7
/** 手工遗忘（灰烬）不再有天数字段：只有 forgotten 标记会进灰烬 */
export const DUST_DAYS = ARCHIVE_DAYS
/** 零使用、零重要性的记忆从「刚用过」到「进档案」的天数（旧口径，只留给文档表展示） */
export const BASE_DAYS = ARCHIVE_DAYS
/** 使用饱和常数：uses≈4 时饱和度到 0.63 */
export const USE_SAT_K = 4
/** 使用次数对稳定期天数的权重（只供展示参考，不再参与分区） */
export const USE_SAT_W = 1.5
/** importance 对稳定期天数的权重（只供展示参考，不再参与分区） */
export const IMP_W = 1.2
/** 漂移曲线指数：>1 表示先慢后快（前期几乎不动，后期加速溃散） */
export const DRIFT_POW = 1.35
/** 消散区里每多算一次有效使用，视觉位置往中心挪的系数（仅视觉，不参与权限与分区） */
export const VISUAL_USE_K = 4
/** 基线轨道：rBase = RBASE_A + RBASE_B * exp(-RBASE_K * uses) */
export const RBASE_A = 0.3
export const RBASE_B = 0.75
export const RBASE_K = 0.09
/** 间隔重复的额外等效使用次数（每次 ≥1 天的间隔 +0.15）——只加到稳定期 S，不改变基线轨道 */
export const SPACING_BONUS = 0.15

// ---- 简化等级名称；LEVEL_BANDS / levelOf 仅保留给旧视觉调用，不再用来决定可读等级
export const LEVEL_BANDS = [R_SAFE, 2.0, 2.9, R_OUT]
export const LEVEL_NAMES = ['原文', '摘要', '关键词', '残影', '消散']
/** L1 摘要保留的字数 */
export const GIST_CHARS = 140
/** L3 残影保留的关键词个数 */
export const SHADOW_WORDS = 2
/** 单条记忆入库时最多保留的字数（这是给人看的正文，会被清洗/截断） */
export const MAX_TEXT = 4000
/** 原话单独存一份，不参与清洗，只掐一个安全上限——她要「翻原话」时读的是这一栏 */
export const MAX_RAW = 20000
/** 判断「这一轮提到了某条老记忆」时用来比对的前缀字数（标题太长，全串几乎永不命中） */
export const MENTION_PREFIX = 12
/** usage 记录保留条数 */
export const USAGE_KEEP = 50

// ---- 渲染用的时间机器档位（天）
export const TIME_TRAVEL_DAYS = [0, 50, 100, 200, 400]

export const ZONES = [
  { id: 'core', label: '人格核', en: 'persona core', inner: 0, outer: R_CORE, color: '#ffd479' },
  { id: 'safe', label: '安全区', en: 'safe zone', inner: R_CORE, outer: R_SAFE, color: '#7bf0d0' },
  { id: 'dissipating', label: '消散区', en: 'dissipating', inner: R_SAFE, outer: R_OUT, color: '#ff9f7a' },
  { id: 'archive', label: '旧日档案', en: 'archive', inner: R_OUT, outer: R_OUT + 1.4, color: '#8b93b8' },
  { id: 'dust', label: '遗忘灰烬', en: 'forgotten dust', inner: R_OUT, outer: R_OUT + 1.4, color: '#8b93b8' },
]
