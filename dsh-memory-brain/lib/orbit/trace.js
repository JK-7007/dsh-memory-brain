/**
 * 检索轨迹：记录「这一轮真的检索到了哪几条记忆」，以及每条记忆被检索了多少次。
 *
 * 只收稳定 ID 和轮次键：正文、查询词、提示词、QQ 号一律不进这里，
 * 也不进诊断日志。轨迹事件只在内存里短存（重启即清空），计数单独落盘到 recalls-counts，
 * 供面板显示「被检索过几次」；同时真的被检索进上下文的那几条会记一次唤回（uses+1），
 * 所以卡片上的「调用次数」会随着检索往上走，但不会让已经散去的记忆复活。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ROOT, touchAtom, getAtom } from './store.js'
import { sessionBinding, isChatKey } from './chat-map.js'
import { visibleTo } from './scope.js'
import { modelMemory } from './model-memory.js'

function valid(sid,scope,chatKey) {
  return !!sid && (scope === 'self' ? chatKey === '' : scope === 'her' && isChatKey(chatKey))
    && sessionBinding(sid) === chatKey
}
function roundId(scope,chatKey,sid,turn) {
  return createHash('sha256').update(JSON.stringify([scope,chatKey,sid,turn])).digest('hex').slice(0,32)
}
function revision(id,scope,chatKey) {
  const a = getAtom(id)
  const live = visibleTo(a,{scope,chatKey}) && modelMemory(a)
  if (!live) return null
  return createHash('sha256').update(JSON.stringify([a.editedAt,live.level,live.title,live.text,live.impression,live.keywords])).digest('hex')
}

const COUNTS_PATH = join(ROOT, 'recall-counts.json')
// 桥接侧写、插件侧领：聊天键 → 这一轮真正拼进提示词的命中 ID。
// 只有 turn/start（提示词确实被接受）才领取，领取即删除，重投不会重复计数。
const PENDING_PATH = join(ROOT, 'recall-pending.json')
// 桥接真的把某条消息发出去之后写这里（聊天键 → 时间戳）。
// 只有它能让轨迹右端点亮：模型跑完一轮不等于回复已经到了对方手机上。
const SENT_PATH = join(ROOT, 'recall-sent.json')
// 自动检索记唤回的最小间隔：防止一天里被反复捞取把 uses 和轨道半径一起冲爆。
const AUTO_TOUCH_GAP = 6 * 60 * 60 * 1000
// atomId -> 上次自动记唤回的时间（只在内存里，重启后重新计时即可）
const autoTouched = new Map()
const EVENT_KEEP = 40
const SEEN_KEEP = 4000

/** 内存里的轨迹事件：scope -> 最近的若干轮 */
const events = new Map()
/** 去重键 -> 1（只保留最近 SEEN_KEEP 条，防止无限长） */
const seen = new Map()
/** sessionId -> 当前轮次（由 capture 在 turn/start 时写入，用于同一轮内对齐） */
const turns = new Map()
/** atomId -> 接入后累计被检索次数；本进程内的写入也先记这里 */
let counts = new Map()
let loaded = false
let dirty = false

function load() {
  if (loaded) return
  loaded = true
  try {
    const raw = JSON.parse(readFileSync(COUNTS_PATH, 'utf8'))
    if (raw && typeof raw.counts === 'object' && raw.counts) {
      counts = new Map(Object.entries(raw.counts).filter(([, v]) => Number.isFinite(Number(v))))
    }
    if (raw && Array.isArray(raw.seen)) for (const key of raw.seen) seen.set(key, 1)
  } catch {}
}

function snapshotSeen() {
  while (seen.size > SEEN_KEEP) {
    const oldest = seen.keys().next()
    if (oldest.done) break
    seen.delete(oldest.value)
  }
  return Array.from(seen.keys())
}

/** 只落盘计数与去重键。失败不抛：轨迹功能不能把聊天拖下水。 */
function save() {
  if (!dirty) return
  try {
    mkdirSync(ROOT, { recursive: true })
    const body = JSON.stringify({ version: 1, updatedAt: Date.now(), counts: Object.fromEntries(counts), seen: snapshotSeen() })
    const tmp = COUNTS_PATH + '.tmp'
    writeFileSync(tmp, body)
    renameSync(tmp, COUNTS_PATH)
    dirty = false
  } catch {}
}

export function setCurrentTurn(sessionId, turn) {
  const id = String(sessionId ?? '')
  if (!id) return
  if (Number.isSafeInteger(turn) && turn >= 0) turns.set(id, turn)
  else turns.delete(id)
}

export function currentTurn(sessionId) {
  return turns.get(String(sessionId ?? '')) ?? null
}

export function recallCountOf(id) {
  load()
  return counts.get(String(id ?? '')) ?? 0
}

/**
 * 记一轮检索。ids 必须是真正随结果交付的那批（调用方已过滤可见性）。
 * 同一轮里重复调用只累加新出现的 ID —— 自动关联和多次工具调用取并集。
 * 拿不到可信轮次键就不记，绝不按时间或正文去猜。
 */
/** 同一条记忆在 AUTO_TOUCH_GAP 内只自动记一次唤回 */
function autoGapOk(id, at) {
  const last = autoTouched.get(id) || 0
  if (at - last < AUTO_TOUCH_GAP) return false
  autoTouched.set(id, at)
  return true
}

export function noteRecall({ sessionId, scope, chatKey = '', turn, source = 'tool', ids = [], at = Date.now() } = {}) {
  load()
  const sid = String(sessionId ?? '')
  const resolved = Number.isSafeInteger(turn) ? turn : currentTurn(sid)
  const cleanScope = scope === 'self' || scope === 'her' ? scope : ''
  if (!valid(sid,cleanScope,chatKey) || !Number.isSafeInteger(resolved)) return null
  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id)))
  const revisions = new Map(unique.map(id => [id,revision(id,scope,chatKey)]))
  if (!unique.length) return null
  const roundKey = roundId(cleanScope,chatKey,sid,resolved)
  const scopeEvents = events.get(cleanScope) ?? []
  let event = scopeEvents.find((item) => item.key === roundKey)
  const added = []
  for (const id of unique) {
    const key = roundKey + '|' + id
    if (!revisions.get(id) || seen.has(key)) continue
    seen.set(key, 1)
    counts.set(id, (counts.get(id) ?? 0) + 1)
    added.push(id)
  }
  if (!added.length) {
    if (!event || !unique.some(id => event.ids.includes(id) && revisions.get(id))) return null
    if (event.source === 'none') event.source = source
    else if (event && source !== event.source) event.source = 'both'
    return null
  }
  dirty = true
  if (!event) {
    event = { sid, revisions:new Map(), key: roundKey, scope: cleanScope, origin: chatKey ? 'qq' : 'desktop', chatKey: chatKey || '', turn: resolved, source, at, ids: [], repliedAt: 0, endedAt: 0 }
    scopeEvents.push(event)
  } else if (event.source === 'none') {
    event.source = source
  } else if (source !== event.source) {
    event.source = 'both'
  }
  // 真的被检索进上下文，就是一次唤回：调用次数要跟着涨（卡片上的数字和星图上的 ×N 对得上）。
  // explicit:false —— 自动检索不能让已经散去的记忆复活，只有人手点「调用一次」才行。
  // 但同一条记忆一天被捞十几次很常见，逐次累加会把轨道半径一路压到最内圈，
  // 所以同一条在 AUTO_TOUCH_GAP 之内只记一次唤回；星图上的 ×N 仍然逐次统计，两个数都对。
  for (const id of added) {
    event.revisions.set(id,revisions.get(id))
    if (!autoGapOk(id, at)) continue
    try { touchAtom(id, 'recall', { explicit: false }) } catch (error) { console.warn('[memory-brain] 记录唤回失败：', error?.message ?? error) }
  }
  event.ids = event.ids.concat(added)
  // 同一轮后到的命中也要能播出来：把开始时间交回调用方，由它决定是否重播。
  events.set(cleanScope, scopeEvents.slice(-EVENT_KEEP))
  save()
  return { key: roundKey, added, ids: event.ids, at: event.at, replay: added.length !== event.ids.length }
}

/**
 * 一轮开始了，但还没检索到任何东西。
 *
 * 没有它，面板只能一直停在「上一轮」那条轨迹上：看上去像每句话都在显示上一条，
 * 或者像这一轮干脆没连上。写了它，新一句一开始轨迹就先清空，
 * 检索到的命中随后补进同一条记录（同一个轮次键）。
 */
export function noteTurnStart({ sessionId, scope, chatKey = '', turn, at = Date.now() } = {}) {
  load()
  const sid = String(sessionId ?? '')
  const cleanScope = scope === 'self' || scope === 'her' ? scope : ''
  if (!valid(sid,cleanScope,chatKey) || !Number.isSafeInteger(turn)) return null
  const roundKey = roundId(cleanScope,chatKey,sid,turn)
  const scopeEvents = events.get(cleanScope) ?? []
  if (scopeEvents.some((item) => item.key === roundKey)) return roundKey
  scopeEvents.push({ sid, revisions:new Map(), key: roundKey, scope: cleanScope, origin: chatKey ? 'qq' : 'desktop', chatKey: chatKey || '', turn, source: 'none', at, ids: [], repliedAt: 0, endedAt: 0 })
  events.set(cleanScope, scopeEvents.slice(-EVENT_KEEP))
  return roundKey
}

/**
 * 这一轮结束了（不管有没有检索到东西）。
 *
 * 面板靠它区分两件事：还在进行中的空轨迹 = 「正在检索记忆…」；
 * 已经结束还是空的 = 「这一轮没有检索到记忆」。没有这个标记，
 * 就只能靠时间猜，猜早了会把「还在查」说成「没查到」。
 */
export function markTurnEnd({ sessionId, scope, chatKey = '', turn, at = Date.now() } = {}) {
  load()
  const sid = String(sessionId ?? '')
  const cleanScope = scope === 'self' || scope === 'her' ? scope : ''
  if (!valid(sid,cleanScope,chatKey) || !Number.isSafeInteger(turn)) return false
  const roundKey = roundId(cleanScope,chatKey,sid,turn)
  const event = (events.get(cleanScope) ?? []).find((item) => item.key === roundKey)
  if (!event) return false
  event.endedAt = at
  return true
}

/** 这一轮真的把回复发出去了。只有在这之后，轨迹右端才允许点亮。 */
export function noteReply({ sessionId, scope, chatKey = '', turn, at = Date.now() } = {}) {
  const sid = String(sessionId ?? '')
  const cleanScope = scope === 'self' || scope === 'her' ? scope : ''
  if (!valid(sid,cleanScope,chatKey)) return false
  const resolved = Number.isSafeInteger(turn) ? turn : currentTurn(sid)
  if (!Number.isSafeInteger(resolved)) return false
  const roundKey = roundId(cleanScope,chatKey,sid,resolved)
  const event = (events.get(cleanScope) ?? []).find((item) => item.key === roundKey)
  if (!event) return false
  event.repliedAt = at
  return true
}

/** 给当前面板：某一归属下最近的几轮 + 这批命中点的累计次数。
 *  带 chatKey 的调用方只看自己那个聊天；桌面面板（没有 chatKey）默认只看桌面发起的轮次，
 *  要看某个 QQ 会话的轨迹必须显式指定 chatKey —— 绝不把别处的命中画进当前视图。 */
export function readTrace(scope, { limit = 6, chatKey = '', origin = '' } = {}) {
  load()
  const cleanScope = scope === 'self' || scope === 'her' ? scope : ''
  if (!cleanScope) return { ok: true, events: [], counts: {} }
  const wantedChat = String(chatKey || '')
  const wantedOrigin = cleanScope === 'self' ? 'desktop' : 'qq'
  if ((origin && origin !== wantedOrigin) || (cleanScope === 'self' ? wantedChat : !isChatKey(wantedChat))) return { ok:true,events:[],counts:{} }
  const all = events.get(cleanScope) ?? []
  const filtered = all.filter((item) => {
    return item.chatKey === wantedChat && item.origin === wantedOrigin && valid(item.sid,scope,wantedChat)
  })
  const sliced = filtered.slice(-limit)
  const list = sliced.map((item, index) => {
    // QQ 的轮次结束不等于回复已经到了对方手机上（静默回合、发送失败都会 turn/end）。
    // 只有桥接发送成功回执落在**这一轮的时间窗内**（晚于本轮开始、早于下一轮开始）
    // 才算这一轮真的回出去了。只判「晚于本轮开始」会让很久以前那几轮被后来的一次
    // 发送一起点亮——看起来就是「点亮的还是上一句」。
    const nextAt = sliced[index + 1] ? Number(sliced[index + 1].at) : Infinity
    const sentAt = item.chatKey && !item.repliedAt ? readSent(item.chatKey) : 0
    const repliedAt = item.repliedAt || (sentAt > item.at && sentAt < nextAt && sentAt <= Date.now() ? sentAt : 0)
    const ids = item.ids.filter(id => item.revisions.get(id) === revision(id,scope,wantedChat))
    return {
      key: item.key,
      origin: item.origin,
      source: ids.length && ['auto','tool','both'].includes(item.source) ? item.source : 'none',
      turn: item.turn,
      at: item.at,
      repliedAt,
      endedAt: Number(item.endedAt || 0),
      ids,
    }
  })
  const countsOut = {}
  for (const item of list) for (const id of item.ids) countsOut[id] = counts.get(id) ?? 0
  return { ok: true, events: list, counts: countsOut }
}

/** 桥接侧写入的待领取记录：聊天键 → 这一轮实际交付的命中 ID。 */
export function notePending({ chatKey, ids = [], source = 'look' } = {}) {
  const key = String(chatKey ?? '')
  if (!isChatKey(key) || !Array.isArray(ids)) return false
  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id)))
  if (!unique.length) return false
  try {
    mkdirSync(ROOT, { recursive: true })
    const file = PENDING_PATH
    let table = {}
    try { table = JSON.parse(readFileSync(file, 'utf8')) || {} } catch {}
    table[key] = { ids: unique.slice(0, 20), source, at: Date.now() }
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(table))
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

/** 插件侧在 turn/start 领取：领取即删除，重投不会重复计数。 */
export function takePending(chatKey, { maxAge = 10 * 60000, now = Date.now() } = {}) {
  const key = String(chatKey ?? '')
  if (!isChatKey(key)) return null
  try {
    const table = JSON.parse(readFileSync(PENDING_PATH, 'utf8'))
    const entry = table && table[key]
    if (!entry) return null
    delete table[key]
    const tmp = PENDING_PATH + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(table))
    renameSync(tmp, PENDING_PATH)
    // 太旧的不算：提示词可能根本没投出去，别拿它去点亮下一轮
    if (!Number.isFinite(Number(entry.at)) || now < Number(entry.at) || now - Number(entry.at) > maxAge || !Array.isArray(entry.ids)) return null
    return { ...entry, ids: entry.ids.filter(id => typeof id === 'string' && id).slice(0,20) }
  } catch {
    return null
  }
}

/**
 * 读桥接留下的「真的发出去了」回执（聊天键 → 时间戳）。
 * 不删除：同一聊天下一轮还要拿它和这一轮的开始时间比。
 */
export function readSent(chatKey) {
  const key = String(chatKey ?? '')
  if (!isChatKey(key)) return 0
  try {
    const table = JSON.parse(readFileSync(SENT_PATH, 'utf8'))
    const at = table && table[key]
    return Number.isFinite(Number(at)) ? Number(at) : 0
  } catch {
    return 0
  }
}

export function traceSummary() {
  load()
  return { events: Array.from(events.values()).reduce((sum, list) => sum + list.length, 0), counted: counts.size }
}

export function flushTrace() {
  save()
}
