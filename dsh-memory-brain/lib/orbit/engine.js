/**
 * 记忆的物理：一条记忆原子（atom）在任何时刻的轨道半径、保有率、简化等级。
 *
 * 全部是纯函数 —— 不读盘、不写库，方便离线验收（render-preview / dom-smoke 都直接调）。
 * 给一个「现在」的时间戳（可以传未来时间做时间机器预览），就能算出那一刻的样子。
 */
import * as P from './params.js'

export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value
}

/** 间隔重复加成后的等效使用次数：只用于稳定期（间隔让记忆更耐久，但不让它更「新」） */
export function effectiveUses(atom) {
  const uses = Number(atom?.uses) || 0
  const spaced = Number(atom?.spaced) || 0
  return Math.max(0, uses + P.SPACING_BONUS * spaced)
}

/** 使用饱和度（0..1，对应 LTP 的饱和特性） */
export function useSat(atom) {
  return 1 - Math.exp(-effectiveUses(atom) / P.USE_SAT_K)
}

/**
 * 生命周期锚点：最后一次显式复习。自动召回、注入与回复命中均不续期。
 * 没有有效使用过就退回创建时间 —— 老记录不会因为旧的 echo/mention 加成而被留在安全区。
 */
export function anchorOf(atom) {
  const effective = Number(atom?.lastEffectiveUseAt)
  if (effective > 0) return effective
  const created = Number(atom?.createdAt ?? atom?.eventAt)
  if (created > 0) return created
  return Number(atom?.lastUsedAt) || 0
}

/** 距锚点的年龄（天，1 天 = 24 小时；时钟回拨按 0 算） */
export function ageDays(atom, now = Date.now()) {
  const anchor = anchorOf(atom)
  if (!anchor) return 0
  return Math.max(0, (now - anchor) / P.DAY)
}

/**
 * 稳定期：这条记忆在安全区里还待多久（天）。
 * 硬边界之后它就是分区常量，只留给界面展示；分区本身只由时间决定。
 */
export function stabilityDays(atom) {
  return P.SAFE_DAYS
}

/** 基线轨道：只由使用次数决定，用得越多越靠内（间隔次数不参与，见 effectiveUses） */
export function baseRadius(atom) {
  const uses = Math.max(0, Number(atom?.uses) || 0)
  return P.RBASE_A + P.RBASE_B * Math.exp(-P.RBASE_K * uses)
}

/** 距上次调用多少天 */
export function idleDays(atom, now) {
  const last = Number(atom?.lastUsedAt ?? atom?.createdAt ?? now)
  return Math.max(0, (now - last) / P.DAY)
}

/** 不参与漂移的那几类：人格、记忆、日记、人物 —— 它们住在核心，永远贴近恒星 */
const CORE_KINDS = new Set(['persona', 'memory', 'diary', 'topic', 'person', 'promise'])

/**
 * 不套 30/130 天生命周期的内容：核心类以外，还有知识库和文档原文。
 * 方案 §4 说得很明确 —— 生命周期只适用于新的事件索引，
 * 知识全文、会话文档、日记原件、原有人格/人物/约定都不套这条规则。
 */
const LIFE_EXEMPT_KINDS = new Set([...CORE_KINDS, 'knowledge', 'document'])

export function isLifeExempt(atom) {
  return LIFE_EXEMPT_KINDS.has(String(atom?.kind ?? ''))
}

export function isCoreKind(atom) {
  return CORE_KINDS.has(String(atom?.kind ?? ''))
}

/** 核心里的轨道：一圈贴在恒星边缘的小点，用得越多越靠里 */
export function coreRadius(atom) {
  const uses = Math.max(0, Number(atom?.uses) || 0)
  return 0.3 + 0.09 * Math.exp(-0.06 * uses)
}

/** 这条记忆住在哪条环带上（知识带 / 对话带），返回 [内沿, 外沿] */
export function bandOf(atom) {
  const kind = String(atom?.kind ?? '')
  return P.BANDS[kind] || P.BANDS.default
}

/** 稳定的 [0,1) 伪随机：同一个 id 每次都落在环带里的同一处，不会每帧乱跳 */
function hash01(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 100000) / 100000
}

/**
 * 灰烬只由人工遗忘产生。年龄不再产生灰烬 —— 过龄的进「旧日档案」，
 * 档案里的东西仍然读得到（降级投影 + 显式入口），不是被自动销毁。
 */
export function isDust(atom, now = Date.now()) {
  return !isCoreKind(atom) && Boolean(atom?.forgotten)
}

/** 旧日档案：过了 ARCHIVE_DAYS 的事件类记忆，日常召回和主图都不再出现 */
export function inArchive(atom, now = Date.now()) {
  return !isLifeExempt(atom) && !isDust(atom, now) && ageDays(atom, now) >= P.ARCHIVE_DAYS
}

/**
 * 消散区里的视觉位置：从安全区外沿线性走到旧日档案例，再按有效使用次数往中心挪一点。
 * 这段只影响画在哪儿，分区与权限由 zoneOf(atom) 按时间决定。
 */
function dissipateRadius(atom, now) {
  const age = ageDays(atom, now)
  const span = Math.max(1, P.ARCHIVE_DAYS - P.SAFE_DAYS)
  const out = clamp((age - P.SAFE_DAYS) / span, 0, 1)
  const drift = P.R_SAFE + (P.R_OUT - P.R_SAFE) * Math.pow(out, P.DRIFT_POW)
  const n = effectiveUses(atom)
  const slack = drift - P.R_SAFE
  if (slack <= 0) return drift
  const pulled = slack / (1 + n / P.VISUAL_USE_K)
  return P.R_SAFE + pulled
}

/**
 * 视觉半径（画在哪儿）：只读有效使用次数、年龄与稳定 id 槽位。
 * 与分区、可读等级解耦；不是读取权限，也不作为文本降级的输入。
 */
export function visualRadius(atom, now = Date.now()) {
  if (isCoreKind(atom)) return coreRadius(atom)
  // 灰烬停在外圈，等人工处理（拉回来或删掉），不再随时间变化。
  if (isDust(atom, now)) {
    return P.R_OUT + 0.35 + 0.9 * hash01(String(atom?.id ?? ''))
  }
  // 知识全文与文档原文不套生命周期：它们各自有独立的知识区入口，不进 30/130 天的分区。
  if (isLifeExempt(atom)) {
    const band = bandOf(atom)
    const slot = 0.12 + 0.8 * hash01(String(atom?.id ?? ''))
    return band[0] + (band[1] - band[0]) * slot
  }
  const age = ageDays(atom, now)
  // 硬边界：满旧日档案线的直接停在外圈，不再随时间继续外移
  if (age >= P.ARCHIVE_DAYS) {
    return P.R_OUT + 0.35 + 0.9 * hash01(String(atom?.id ?? ''))
  }
  // 过了安全区：进消散区，越老越往外
  if (age >= P.SAFE_DAYS) return dissipateRadius(atom, now)
  // 安全区内：每个 id 有自己的固定落点，年龄越大越往外
  const band = bandOf(atom)
  const slot = 0.12 + 0.8 * hash01(String(atom?.id ?? ''))
  const pos = clamp(slot + (1 - slot) * (age / P.SAFE_DAYS), 0, 1)
  return band[0] + (band[1] - band[0]) * pos
}

/** 兼容导出：旧调用仍可拿到同一条视觉半径。 */
export function orbitRadius(atom, now = Date.now()) {
  return visualRadius(atom, now)
}

/**
 * 连续保有率：锚点年龄 0→1；[0,30] 线性降到 k，[30,130] 从同一个 k 线性降到 0。
 * 两段在 30 天相接而不重置；与显示半径、uses、importance 无关。
 */
export function retention(atom, now = Date.now()) {
  if (isDust(atom, now)) return 0
  if (isLifeExempt(atom)) return 1
  const age = ageDays(atom, now)
  if (age <= P.SAFE_DAYS) return clamp(1 - (1 - P.RETENTION_K) * (age / P.SAFE_DAYS), 0, 1)
  const span = Math.max(1, P.ARCHIVE_DAYS - P.SAFE_DAYS)
  return clamp(P.RETENTION_K * (1 - (age - P.SAFE_DAYS) / span), 0, 1)
}

/**
 * 分区只由时间决定（方案 §4）：核心 / 安全区 / 消散区 / 旧日档案 / 灰烬。
 * 知识全文与文档原文不套这条规则，按各自的分区走（知识区 / 文档岛）。
 */
export function zoneOf(atom, now = Date.now()) {
  if (isCoreKind(atom)) return 'core'
  if (isDust(atom, now)) return 'dust'
  if (isLifeExempt(atom)) return 'safe'
  const age = ageDays(atom, now)
  if (age < P.SAFE_DAYS) return 'safe'
  if (age < P.ARCHIVE_DAYS) return 'dissipating'
  return 'archive'
}

/**
 * 可读等级：0 原文 / 1 摘要 / 2 关键词 / 3 残影 / 4 不可读。
 * 普通记忆按锚点年龄决定，不按半径；30 天进入摘要，80 天进入关键词，
 * 旧日起只给残影。核心、知识、文档保持原文；手动遗忘的灰烬独立清空。
 */
export function readableLevelOf(atom, now = Date.now()) {
  if (isCoreKind(atom)) return 0
  if (isDust(atom, now)) return 4
  if (isLifeExempt(atom)) return 0
  const age = ageDays(atom, now)
  if (age < P.READABLE_DAYS[0]) return 0
  if (age < P.READABLE_DAYS[1]) return 1
  if (age < P.READABLE_DAYS[2]) return 2
  return 3
}

/** 旧视觉阈值兼容：仅回答“这个像素半径落在哪个带”，不是可读权限。 */
export function levelOf(radius) {
  const bands = P.LEVEL_BANDS
  if (radius <= bands[0]) return 0
  if (radius <= bands[1]) return 1
  if (radius <= bands[2]) return 2
  if (radius <= bands[3]) return 3
  return 4
}

/** 按等级把内容缩水：原文 → 摘要 → 关键词 → 残影 → 空 */
export function simplify(atom, level) {
  const text = String(atom?.text ?? '')
  const gist = String(atom?.gist ?? '')
  const keywords = Array.isArray(atom?.keywords) ? atom.keywords : []
  if (level <= 0) return text
  if (level === 1) return gist.slice(0, P.GIST_CHARS) || keywords.join(' · ') || '…'
  if (level === 2) return keywords.join(' · ') || '…'
  if (level === 3) {
    const head = keywords.slice(0, P.SHADOW_WORDS).join(' · ')
    return head ? head + ' …' : '…'
  }
  return ''
}

/**
 * 排序热度（[0,1)）：只由短时活跃度和使用饱和决定，供将来排序适配器选用。
 * 时钟回拨按 0 空闲处理；不读盘、不改任何计数器，也不决定分区、保有率或可读等级。
 */
export function heatOf(atom, now = Date.now()) {
  const uses = Math.max(0, Number(atom?.uses) || 0)
  if (!uses) return 0
  const last = Math.max(0, Number(atom?.lastUsedAt) || Number(atom?.createdAt) || 0)
  const idle = last > 0 ? Math.max(0, now - last) / P.DAY : 0
  return useSat(atom) * Math.pow(0.5, idle / P.HEAT_HALF_DAYS)
}

/** 一条记忆在这一刻的完整状态（客户端只拿这份，不再自己算） */
export function stateOf(atom, now = Date.now()) {
  const radius = visualRadius(atom, now)
  const level = readableLevelOf(atom, now)
  const zone = zoneOf(atom, now)
  return {
    id: atom.id,
    kind: atom.kind,
    title: atom.title ?? '',
    radius: Number(radius.toFixed(4)),
    retention: Number(retention(atom, now).toFixed(4)),
    heat: Number(heatOf(atom, now).toFixed(4)),
    level,
    levelName: P.LEVEL_NAMES[level] ?? '消散',
    zone,
    text: simplify(atom, level),
    textLength: String(atom?.text ?? '').length,
    uses: Number(atom?.uses) || 0,
    spaced: Number(atom?.spaced) || 0,
    importance: Number(atom?.importance ?? 0.5),
    stabilityDays: Math.round(stabilityDays(atom)),
    idleDays: Math.round(idleDays(atom, now)),
    ageDays: Math.round(ageDays(atom, now) * 10) / 10,
    anchorAt: anchorOf(atom) || null,
    lastEffectiveUseAt: Number(atom?.lastEffectiveUseAt) || 0,
    createdAt: atom.createdAt ?? null,
    lastUsedAt: atom.lastUsedAt ?? null,
    forgotten: Boolean(atom?.forgotten),
    source: atom.source ?? {},
    keywords: Array.isArray(atom?.keywords) ? atom.keywords.slice(0, 8) : [],
  }
}
