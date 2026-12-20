// 桌面 / QQ 同源星图的只读投影。视图与配置均不参与授权推断：只认可信配置指定的唯一聊天键。
import { createHash } from 'node:crypto'
import { anchorOf } from './engine.js'
import { getAtom, listAtoms } from './store.js'
import { modelMemory } from './model-memory.js'
import { readTrace } from './trace.js'
import { readHistory } from './heart-history.js'
import { readFileSync } from 'node:fs'
import { heartSelfFile } from './portable.js'
import { sessionBinding, isChatKey } from './chat-map.js'
import { SCOPE_HER, SCOPE_SELF, SINGLE_IDENTITY, scopeOfSession, visibleTo } from './scope.js'
import { verifiedOrigin, sessionIdOfAtomId } from './session-origin.js'

export const ATLAS_VERSION = '0.1.7'
export const ATLAS_DRIVE_KEYS = Object.freeze([
  'attachment', 'intimacy', 'joy', 'curiosity', 'social', 'duty', 'reflection', 'stress', 'fatigue',
])
const field = value => value?.get?.() ?? value
const nameOf = (value, fallback) => {
  if (typeof value !== 'string') return fallback
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return clean || fallback
}

/** Config 的纯读取器；空键、无效键保留到请求期再判 409，双端未绑定仍可启动。 */
export function atlasSettings(config = {}) {
  const mode = field(config?.atlasMode) === 'dual' ? 'dual' : 'desktop'
  const rawChatKey = field(config?.atlasChatKey)
  return {
    mode,
    chatKey: typeof rawChatKey === 'string' ? rawChatKey : '',
    desktopName: nameOf(field(config?.atlasDesktopName), mode === 'dual' ? '桌面助手' : SINGLE_IDENTITY),
    qqName: nameOf(field(config?.atlasQQName), '聊天助手'),
  }
}

/** 稳定、不可反查聊天键的公开行 ID；事件使用同一映射。 */
export function atlasId(id) {
  return createHash('sha256').update('orbit-atlas\0' + String(id)).digest('hex').slice(0, 32)
}

function sessionIdsOf(atom) {
  const ids = new Set()
  for (const sid of [atom?.session, atom?.source?.sessionId, sessionIdOfAtomId(atom?.id)]) {
    if (typeof sid === 'string' && sid) ids.add(sid)
  }
  return ids
}

/** 会话来源以持久化真相为准；进程内已实证的旧采集来源保留，但不以聊天键反推来源。 */
function trustedQQSession(sid, cache) {
  if (cache?.has(sid)) return cache.get(sid)
  const trusted = scopeOfSession(sid) === SCOPE_HER || verifiedOrigin(sid) === 'qq'
  cache?.set(sid, trusted)
  return trusted
}

/** visibleTo 是第一道门；QQ 的无会话孤立条目不看，带会话的每条绑定须完全等于可信键。 */
function visibleAtom(atom, viewer, originCache) {
  if (!visibleTo(atom, viewer)) return false
  if (viewer.scope === SCOPE_HER) {
    const ids = sessionIdsOf(atom)
    if (!ids.size) return false
    for (const sid of ids) {
      if (sessionBinding(sid) !== viewer.chatKey || !trustedQQSession(sid, originCache)) return false
    }
  }
  return true
}

function rowOf(atom, projected) {
  const createdAt = Number(projected.createdAt)
  const anchorAt = Number(anchorOf(atom))
  const level = Number(projected.level)
  return {
    id: atlasId(projected.id),
    kind: typeof projected.kind === 'string' ? projected.kind : '',
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    anchorAt: Number.isFinite(anchorAt) ? anchorAt : 0,
    zone: typeof projected.zone === 'string' ? projected.zone : '',
    level: Number.isFinite(level) ? level : 4,
    pin: Boolean(atom.pin),
    title: typeof projected.title === 'string' ? projected.title : '',
    text: typeof projected.text === 'string' ? projected.text : '',
    keywords: Array.isArray(projected.keywords) ? projected.keywords.map(String) : [],
  }
}

function readAtlasEvents(viewer, view, now, rowIds, originCache) {
  const { events } = readTrace(viewer.scope, {
    limit: 1000,
    chatKey: viewer.chatKey,
    origin: view === 'qq' ? 'qq' : 'desktop',
  })
  return events.map(event => {
    const ids = []
    for (const rawId of event.ids) {
      const id = atlasId(rawId)
      const visible = rowIds
        ? rowIds.has(id)
        : (() => {
            const atom = getAtom(rawId)
            return Boolean(atom) && visibleAtom(atom, viewer, originCache) && Boolean(modelMemory(atom, now))
          })()
      if (visible && !ids.includes(id)) ids.push(id)
    }
    return { key: String(event.key), at: Number(event.at) || 0, turn: Number(event.turn), ids }
  })
}

function readAtlasSamples(view, now, { hasQQRows = false } = {}) {
  const scope = view === 'qq' ? SCOPE_HER : SCOPE_SELF
  // QQ 心境无逐聊天存储；只有当前视图确有通过会话绑定检查的可见记录才放出数值。
  if (scope === SCOPE_HER && !hasQQRows) return []
  const project = (source, at) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return null
    const drives = {}
    for (const key of ATLAS_DRIVE_KEYS) {
      const value = source[key]
      // 缺维度或不是有限数值时整条略过，绝不补零冒充真实心情。
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      drives[key] = value
    }
    return Number.isFinite(at) ? { at, drives } : null
  }
  const samples = []
  for (const sample of readHistory(scope, 7, now)) {
    const row = project(sample?.drives, Number(sample?.at))
    if (row) samples.push(row)
  }
  // 桌面可读当前真实数值；只读不采样，缺盘/缺 updatedAt/缺维度都不造点。
  if (view === 'desktop') {
    try {
      const heart = JSON.parse(readFileSync(heartSelfFile(), 'utf8'))
      const at = Number(heart?.updatedAt)
      const when = new Date(at)
      const day = Number.isFinite(at) ? `${when.getFullYear()}-${when.getMonth()}-${when.getDate()}` : ''
      if (Number.isFinite(at) && at > 0 && at <= now
          && !samples.some(sample => {
            const recorded = new Date(sample.at)
            return `${recorded.getFullYear()}-${recorded.getMonth()}-${recorded.getDate()}` === day
          })) {
        const row = project(heart?.drives, at)
        if (row) samples.push(row)
      }
    } catch {}
  }
  samples.sort((a, b) => a.at - b.at)
  return samples
}

/**
 * 返回 HTTP 状态与严格白名单响应。trace 模式不扫描全库，只核对轨迹里出现的可见条目。
 * 不调用任何写入、唤回、补采集或标题刷新函数。
 */
export function atlasPayload(settings, view, { now = Date.now(), trace = false } = {}) {
  if (view !== 'desktop' && view !== 'qq') return { status: 400, body: { ok: false, error: 'invalidView' } }
  if (view === 'qq' && settings.mode !== 'dual') return { status: 403, body: { ok: false, error: 'desktopOnly' } }
  // 仅接受唯一的规范聊天键；不把零、符号或前导零当作可推断授权的等价 ID。
  const canonicalKey = typeof settings.chatKey === 'string' && /^(private|group):[1-9]\d{0,19}$/.test(settings.chatKey)
  if (view === 'qq' && (!isChatKey(settings.chatKey) || !canonicalKey)) {
    return { status: 409, body: { ok: false, error: 'atlasChatUnbound' } }
  }
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const viewer = view === 'qq'
    ? { scope: SCOPE_HER, chatKey: settings.chatKey }
    : { scope: SCOPE_SELF, chatKey: '' }
  const base = {
    ok: true,
    version: ATLAS_VERSION,
    mode: settings.mode,
    view,
    name: view === 'qq' ? settings.qqName : settings.desktopName,
    now: at,
  }
  const originCache = view === 'qq' ? new Map() : null
  if (trace) return { status: 200, body: { ...base, events: readAtlasEvents(viewer, view, at, null, originCache) } }

  const rows = []
  const rowIds = new Set()
  let archiveCount = 0
  for (const atom of listAtoms()) {
    if (!visibleAtom(atom, viewer, originCache)) continue
    const projected = modelMemory(atom, at)
    if (!projected) {
      if (modelMemory(atom, at, { includeArchive: true })?.zone === 'archive') archiveCount += 1
      continue
    }
    const row = rowOf(atom, projected)
    rows.push(row)
    rowIds.add(row.id)
  }
  return {
    status: 200,
    body: {
      ...base,
      rows,
      events: readAtlasEvents(viewer, view, at, rowIds, originCache),
      samples: readAtlasSamples(view, at, { hasQQRows: rows.length > 0 }),
      archiveCount,
    },
  }
}
