// 桌面 / QQ 同源星图的只读投影。视图与配置均不参与授权推断：只认可信配置指定的唯一聊天键。
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { anchorOf } from './engine.js'
import { listAtoms, STORE_PATH } from './store.js'
import { modelMemory } from './model-memory.js'
import { readTrace } from './trace.js'
import { failureOperation } from './failures.js'
import { readHistory, readChatHistory } from './heart-history.js'
import { readFileSync, statSync } from 'node:fs'
import { heartSelfFile } from './portable.js'
import { sessionBinding, isChatKey, boundSessionIds } from './chat-map.js'
import { SCOPE_HER, SCOPE_SELF, SINGLE_IDENTITY, scopeOfSession, visibleTo } from './scope.js'
import { verifiedOrigin, conflictingOrigin, sessionIdOfAtomId } from './session-origin.js'

export const ATLAS_VERSION = '0.1.9'
// This per-process marker is for display invalidation only, not authorization.
// Do not expose a stable hash of a small, enumerable chat number to the UI.
const viewSalt = randomBytes(32)
export function atlasGeneration(viewer) {
  const mapped = viewer.scope === SCOPE_HER ? boundSessionIds(viewer.chatKey) : null
  return createHmac('sha256',viewSalt).update(JSON.stringify([viewer.scope,viewer.chatKey,mapped])).digest('hex').slice(0,32)
}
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
  const trusted = !conflictingOrigin(sid) && (scopeOfSession(sid) === SCOPE_HER || verifiedOrigin(sid) === 'qq')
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

function readAtlasEvents(viewer, view, rowIds) {
  const { events } = readTrace(viewer.scope, {
    limit: 1000,
    chatKey: viewer.chatKey,
    origin: view === 'qq' ? 'qq' : 'desktop',
  })
  return events.map(event => {
    const ids = []
    for (const rawId of event.ids) {
      const id = atlasId(rawId)
      if (rowIds.has(id) && !ids.includes(id)) ids.push(id)
    }
    return { key: String(event.key), at: Number(event.at) || 0, turn: Number(event.turn), ids }
  })
}

function readAtlasSamples(view, now, chatKey, visibleSessions) {
  // Unpartitioned QQ personality samples are not evidence about a given chat.
  if (view === 'qq') return readChatHistory(chatKey, visibleSessions, now)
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
  for (const sample of readHistory(SCOPE_SELF, 7, now)) {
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
 * 返回 HTTP 状态与严格白名单响应。轻量响应仍须复查可见投影：
 * 从未命中过的搜索结果、面板和时间轴也可能在本次轮询前失效。
 * 不调用任何写入、唤回、补采集或标题刷新函数。
 */
export function atlasViewer(settings, view) {
  if (view !== 'desktop' && view !== 'qq') return { status: 400, body: { ok: false, error: 'invalidView' } }
  if (view === 'qq' && settings.mode !== 'dual') return { status: 403, body: { ok: false, error: 'desktopOnly' } }
  // 仅接受唯一的规范聊天键；不把零、符号或前导零当作可推断授权的等价 ID。
  const canonicalKey = typeof settings.chatKey === 'string' && /^(private|group):[1-9]\d{0,19}$/.test(settings.chatKey)
  if (view === 'qq' && (!isChatKey(settings.chatKey) || !canonicalKey)) {
    return { status: 409, body: { ok: false, error: 'atlasChatUnbound' } }
  }
  const viewer = view === 'qq'
    ? { scope: SCOPE_HER, chatKey: settings.chatKey }
    : { scope: SCOPE_SELF, chatKey: '' }
  return {status:200,viewer}
}

// Local race detector only. Never export the global file timestamp or digest:
// edits in a different chat must not become observable through contentStamp.
function storeVersion() {
  const s = statSync(STORE_PATH, { bigint:true, throwIfNoEntry:false })
  return s ? [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':') : 'missing'
}

export function atlasPayload(settings, view, { now = Date.now(), trace = false } = {}) {
  const grant = atlasViewer(settings,view)
  if (!grant.viewer) return grant
  const {viewer} = grant
  const generation = atlasGeneration(viewer)
  const start = storeVersion()
  const deliver = body => start === storeVersion() && generation === atlasGeneration(viewer)
    ? {status:200,body} : {status:409,body:{ok:false,error:'viewChanged'}}
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const base = {
    ok: true,
    version: ATLAS_VERSION,
    generation,
    mode: settings.mode,
    view,
    name: view === 'qq' ? settings.qqName : settings.desktopName,
    now: at,
  }
  const originCache = view === 'qq' ? new Map() : null
  const rows = []
  const rowIds = new Set()
  const visibleSessions = new Set()
  // Only the final, already filtered UI projection participates. Neither raw
  // text, hidden rows, access counters, wall time nor trace playback do.
  const content = createHmac('sha256',viewSalt).update('atlas-content-v1\0').update(generation)
  let archiveCount = 0
  for (const atom of listAtoms()) {
    if (!visibleAtom(atom, viewer, originCache)) continue
    const projected = modelMemory(atom, at)
    if (!projected) {
      if (modelMemory(atom, at, { includeArchive: true })?.zone === 'archive') archiveCount += 1
      continue
    }
    const row = rowOf(atom, projected)
    content.update('\n').update(JSON.stringify(row))
    if (!trace) rows.push(row)
    rowIds.add(row.id)
    if (view === 'qq') for (const sid of sessionIdsOf(atom)) visibleSessions.add(sid)
  }
  const samples = readAtlasSamples(view, at, viewer.chatKey, visibleSessions)
  base.contentStamp = content.update('\n').update(JSON.stringify([archiveCount,samples])).digest('hex').slice(0,32)
  const events = readAtlasEvents(viewer, view, rowIds)
  if (trace) return deliver({ ...base, events })
  const summary = failureOperation(viewer,{action:'stats'},{now:at})
  return deliver({
      ...base,
      rows,
       events,
      ...(view === 'qq' ? {sampleScope:'chat-session-v1'} : {}),
       samples,
      archiveCount,
      failureCount:summary.ok ? summary.stats.total : null,
  })
}
