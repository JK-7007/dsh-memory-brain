/**
 * 知识区：独立于记忆星图的「文档 + 版本」存储。
 *
 * 方案 §7.1 / P2 的规矩（别为了省事改掉）：
 *   - 知识键是 (scope, chatKey, docId, version)：每个归属（每个私聊）一个目录，
 *     互相看不到，也不因为命名成 knowledge 就借用旧的跨聊天可见规则。
 *   - 保存**完整正文**、标题、关键词、版本、来源、更新时间和可见范围。
 *   - 有更新就建新版本、指向旧版，**绝不原地把旧结论改成新结论**。
 *   - 搜索永远在服务端做（标题 + 授权全文），只把命中的片段、文档 ID 和版本下发；
 *     客户端不许「先把全部正文下载下来再筛」。
 *   - 知识不参与日常事件过期（30 / 130 天），也不等于公开。
 *   - 旧库不自动迁移：复制 or 猜测归属一律不做，缺省只搜这台机上已经写进来的知识。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { withFileLease, replaceVerified } from './file-transaction.js'
import { join } from 'node:path'
import { ROOT } from './store.js'

export const KNOWLEDGE_VERSION = 1
const CHAT_KEY_RE = /^(?:private|group):[1-9]\d{0,19}$/
const validViewer = (viewer) => viewer != null && typeof viewer === 'object' &&
  viewer.relaxed !== true && viewer.ownerView !== true &&
  ((viewer.scope === 'self' && viewer.chatKey === '') ||
   (viewer.scope === 'her' && typeof viewer.chatKey === 'string' && CHAT_KEY_RE.test(viewer.chatKey)))

function scopeFolder(scope, chatKey) {
  if (scope === 'her') return chatKey ? 'her@' + chatKey.replace(':', '-') : 'her'
  return 'self'
}

function storePath(scope, chatKey) {
  return join(ROOT, 'knowledge', scopeFolder(scope, chatKey), 'store.json')
}

function emptyStore() {
  return { version: KNOWLEDGE_VERSION, docs: [] }
}

const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')
const optionalStrings = (value) => value == null || strings(value)

function validDocs(docs) {
  if (!Array.isArray(docs)) return false
  const ids = new Set()
  for (const doc of docs) {
    if (!doc || typeof doc.id !== 'string' || !doc.id || ids.has(doc.id) ||
      typeof doc.title !== 'string' || !optionalStrings(doc.tags) || !optionalStrings(doc.aliases) ||
      (doc.topic != null && typeof doc.topic !== 'string') || !Array.isArray(doc.versions)) return false
    ids.add(doc.id)
    const versions = new Set()
    for (const item of doc.versions) {
      if (!item || !Number.isSafeInteger(item.version) || item.version < 1 || versions.has(item.version) ||
        typeof item.body !== 'string' || !optionalStrings(item.keywords)) return false
      versions.add(item.version)
    }
  }
  return true
}

function readStore(scope, chatKey) {
  const file = storePath(scope, chatKey)
  // Read once per operation, including pagination: never reuse an mtime-cached grant.
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw?.version === KNOWLEDGE_VERSION && validDocs(raw.docs)) return { store: raw, valid: true }
  } catch (error) {
    if (error?.code === 'ENOENT') return { store: emptyStore(), valid: true }
  }
  return { store: emptyStore(), valid: false }
}

function writeStore(scope, chatKey, store, doc) {
  const file = storePath(scope, chatKey)
  try {
    replaceVerified(file, JSON.stringify(store, null, 1))
    const persisted = readStore(scope, chatKey).store.docs.find((item) => item.id === doc.id)
    return persisted && revisionOf(persisted) === revisionOf(doc) ? persisted : null
  } catch {
    return null
  }
}

/** 归属只由可信绑定决定。relaxed/ownerView 是显示提示，不是跨聊天读取授权。 */
export function visibleDoc(doc, viewer) {
  if (!doc || !validViewer(viewer)) return false
  if (doc.scope === 'self') return viewer.scope === 'self' && doc.chatKey === ''
  return doc.scope === 'her' && viewer.scope === 'her' && typeof doc.chatKey === 'string' &&
    CHAT_KEY_RE.test(doc.chatKey) && doc.chatKey === viewer.chatKey
}

function norm(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '')
}

function terms(text) {
  return String(text ?? '').normalize('NFKC').trim().split(/[\p{P}\p{Z}\s]+/u).map(norm).filter(Boolean)
}

function latestVersion(doc) {
  return (doc.versions || []).reduce((best, item) => (!best || item.version > best.version ? item : best), null)
}

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const privateRecipient = (recipient) => typeof recipient === 'string' && /^private:[1-9]\d{0,19}$/.test(recipient)
const revisionOf = (doc) => digest(doc)
const conflict = () => ({ ok: false, code: 'conflict', error: 'revision conflict' })
const unavailable = () => ({ ok: false, code: 'unavailable', error: 'knowledge store unavailable' })

// This allowlist is the entire shared document projection; no store record is spread into it.
function sharedFields(doc, current) {
  return {
    id: doc.id,
    title: doc.title,
    topic: doc.topic || '',
    tags: doc.tags || [],
    aliases: doc.aliases || [],
    keywords: current.keywords || [],
    version: current.version,
    updatedAt: Number.isSafeInteger(current.createdAt) ? current.createdAt : 0,
  }
}

function projectionFingerprint(doc, current, recipient) {
  return digest(['knowledge-share-v1', recipient, sharedFields(doc, current), current.body])
}

function validGrant(doc, current, now = Date.now()) {
  const grant = doc.share
  const versions = doc.versions || []
  return doc.scope === 'self' && doc.chatKey === '' && current && current === latestVersion(doc) &&
    versions.filter((item) => item.version === current.version).length === 1 && grant &&
    Object.getPrototypeOf(grant) === Object.prototype && privateRecipient(grant.recipient) &&
    Number.isSafeInteger(grant.version) && grant.version === current.version &&
    Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > now &&
    typeof grant.fingerprint === 'string' && grant.fingerprint === projectionFingerprint(doc, current, grant.recipient)
}

function publicDoc(doc) {
  const current = latestVersion(doc)
  return {
    id: doc.id,
    scope: doc.scope,
    chatKey: doc.scope === 'her' ? doc.chatKey : '',
    topic: doc.topic || '',
    title: doc.title || '',
    tags: doc.tags || [],
    aliases: doc.aliases || [],
    createdAt: doc.createdAt || 0,
    updatedAt: current?.createdAt || doc.updatedAt || 0,
    version: current?.version || 0,
    latestVersion: current?.version || 0,
    revision: revisionOf(doc),
    shared: Boolean(validGrant(doc, current)),
    versions: (doc.versions || []).map((item) => ({ version: item.version, createdAt: item.createdAt, source: item.source || '', chars: String(item.body || '').length })),
  }
}

function excerptOf(body, needles) {
  const lines = String(body || '').split('\n').map((line) => line.trim()).filter(Boolean)
  for (const needle of needles) {
    if (!needle) continue
    const line = lines.find((item) => norm(item).includes(needle))
    if (line) return line.slice(0, 160)
  }
  return (lines[0] || '').slice(0, 160)
}

function requireStore(scope, chatKey) {
  const { store, valid } = readStore(scope, chatKey)
  if (!valid) throw new Error('knowledge store unavailable')
  return store
}

// Recipient is supplied separately by a trusted caller. Neither viewer flags nor
// options are authority. Only the exact her chat can see its native and shared docs.
function* visibleEntries(viewer, recipient, sharedOnly = false) {
  if (!validViewer(viewer)) return
  const ids = new Set()
  for (const { docs } of sharedOnly ? [] : [requireStore(viewer.scope, viewer.chatKey)]) {
    for (const doc of docs) {
      if (!visibleDoc(doc, viewer)) continue
      const current = latestVersion(doc)
      if (!current) continue
      ids.add(doc.id)
      yield { doc, current, shared: false }
    }
  }
  if (viewer.scope !== 'her' || !privateRecipient(viewer.chatKey) || viewer.chatKey !== recipient) return
  const { store, valid } = readStore('self', '')
  if (!valid) return
  const now = Date.now()
  for (const doc of store.docs) {
    if (ids.has(doc.id) || doc.scope !== 'self' || doc.chatKey !== '' || doc.share?.recipient !== recipient) continue
    const current = latestVersion(doc)
    if (validGrant(doc, current, now)) yield { doc, current, shared: true }
  }
}

function entryMeta({ doc, current, shared }) {
  return shared ? sharedFields(doc, current) : publicDoc(doc)
}

/** 这台机子上该归属的全部可见文档（只读）。 */
export function listDocuments(viewer, { topic = '', limit = 100 } = {}, recipient) {
  return [...visibleEntries(viewer, recipient)]
    .filter(({ doc }) => !topic || doc.topic === topic)
    .sort((a, b) => (b.current?.createdAt || b.doc.updatedAt || 0) - (a.current?.createdAt || a.doc.updatedAt || 0) || a.doc.id.localeCompare(b.doc.id))
    .slice(0, Math.max(1, Math.min(500, limit)))
    .map(entryMeta)
}

/** 主题 = 文档上打的分组，不是独立数据库；点岛只收窄范围，搜索词与主题取交集。 */
export function listTopics(viewer, recipient) {
  const map = new Map()
  for (const { doc } of visibleEntries(viewer, recipient)) {
    const key = doc.topic || 'other'
    const item = map.get(key) || { id: key, name: Object.hasOwn(TOPIC_NAMES, key) ? TOPIC_NAMES[key] : key, count: 0 }
    item.count += 1
    map.set(key, item)
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}

export const TOPIC_NAMES = {
  ops: '运行规程',
  index: '记忆索引',
  ui: '界面规范',
  decisions: '项目结论',
  other: '其他',
}

/**
 * 服务端检索：标题 ×12、标签 ×8、正文 ×3；标题完全一致 +50；已登记问法完全一致 +40。
 * 多词时要求每词都有命中（全部字段里找），避免「词都沾一点」的假命中。
 */
export function searchDocuments(viewer, { q = '', topic = '', limit = 20 } = {}, recipient, sharedOnly = false) {
  const key = norm(q)
  const parts = terms(q)
  const out = []
  for (const entry of visibleEntries(viewer, recipient, sharedOnly)) {
    const { doc, current } = entry
    if (!current || (topic && doc.topic !== topic)) continue
    let score = 0
    let match = '全部文档'
    if (key) {
      const title = norm(doc.title)
      const body = norm(current.body)
      const fields = [[title, 12], [norm((doc.tags || []).join('，')), 8], [norm((current.keywords || []).join('，')), 8], [body, 3]]
      const scoreOf = (needle) => fields.reduce((sum, [text, weight]) => sum + (text.includes(needle) ? weight : 0), 0)
      const alias = (doc.aliases || []).some((item) => norm(item) === key)
      const strict = scoreOf(key)
      const scores = parts.length > 1 ? parts.map(scoreOf) : []
      const multi = scores.length > 0 && scores.every((value) => value > 0)
      if (!alias && !strict && !multi) continue
      score = (alias ? 40 : 0) + (title === key ? 50 : 0) + strict + (multi ? scores.reduce((sum, value) => sum + value, 0) : 0)
      match = alias ? '已登记问法' : title.includes(key) ? '标题命中' : body.includes(key) ? '正文命中' : multi ? '多词命中' : '关键词命中'
    }
    out.push({ entry, score, match })
  }
  return out
    .sort((a, b) => b.score - a.score || b.entry.current.createdAt - a.entry.current.createdAt || a.entry.doc.id.localeCompare(b.entry.doc.id))
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map(({ entry, score, match }) => ({ doc: entryMeta(entry), version: entry.current.version, score, match, excerpt: excerptOf(entry.current.body, [key, ...parts]) }))
}

/**
 * 读全文：默认最新可见版本；指定 version 就只给那一版（旧版不会自动换成最新版）。
 * 分页按字符，offset + chars，避免一次全量下发。
 */
export function readDocument(viewer, id, { version = null, offset = 0, chars = 4000 } = {}, recipient, sharedOnly = false) {
  if (!validViewer(viewer) || typeof id !== 'string' || !id) return null
  const requestedVersion = version == null ? null : Number(version)
  if (requestedVersion != null && !Number.isSafeInteger(requestedVersion)) return null
  let entry
  for (const candidate of visibleEntries(viewer, recipient, sharedOnly)) {
    if (candidate.doc.id === id) { entry = candidate; break }
  }
  if (!entry) return null
  const { doc, current, shared } = entry
  const target = requestedVersion == null ? current : shared
    ? (current?.version === requestedVersion ? current : null)
    : doc.versions.find((item) => item.version === requestedVersion)
  if (!target) return null
  const body = String(target.body || '')
  const size = Math.trunc(Math.max(1, Math.min(20000, Number(chars) || 4000)))
  const start = Math.trunc(Math.max(0, Math.min(body.length, Number(offset) || 0)))
  const boundary = (index) => {
    const code = body.charCodeAt(index)
    const before = body.charCodeAt(index - 1)
    return code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff ? index - 1 : index
  }
  const end = Math.min(start + size, body.length)
  const startAt = boundary(start)
  const endAt = boundary(end)
  const text = body.slice(startAt, endAt)
  return {
    ...entryMeta(entry),
    ...(!shared ? {
      version: target.version,
      source: target.source || '',
      createdAtVersion: target.createdAt || 0,
      keywords: target.keywords || [],
    } : {}),
    offset: startAt,
    requestedOffset: start,
    prevOffset: start > 0 ? Math.max(0, start - size) : null,
    nextOffset: end < body.length ? end : null,
    chars: text.length,
    total: body.length,
    truncated: endAt < body.length,
    text,
  }
}

/** 写入：新正文 = 新版本；旧版本原样留在库里，并指向它（supersedes）。 */
export function saveDocument(viewer, input = {}) {
  if (!validViewer(viewer)) return { ok: false, error: 'valid viewer required' }
  try { return withFileLease(storePath(viewer.scope,viewer.chatKey),()=>saveLocked(viewer,input),{waitMs:700}) }
  catch { return unavailable() }
}
function saveLocked(viewer,input) {
  const scope = viewer.scope
  const title = String(input.title ?? '').trim().slice(0, 120)
  const body = String(input.body ?? '').trim()
  if (!title || !body) return { ok: false, error: 'title and body required' }
  if (body.length > 200000) return { ok: false, error: 'body too long' }
  const now = Date.now()
  const entry = readStore(scope, viewer.chatKey)
  if (!entry.valid) return unavailable()
  const { store } = entry
  const id = String(input.doc ?? input.id ?? '').trim() || 'kb:' + randomUUID()
  let doc = store.docs.find((item) => item.id === id)
  if (input.expectedRevision !== undefined && (!doc || revisionOf(doc) !== input.expectedRevision)) return conflict()
  if (doc && !visibleDoc(doc, { scope, chatKey: viewer.chatKey })) return { ok: false, code: 'not_found', error: 'document not found' }
  if (!doc) {
    doc = {
      id, scope, chatKey: scope === 'her' ? viewer.chatKey : '',
      topic: String(input.topic ?? 'other').trim() || 'other',
      title, tags: [], aliases: [], createdAt: now, updatedAt: now, versions: [],
    }
    store.docs.push(doc)
  }
  const current = latestVersion(doc)
  const topic = String(input.topic ?? doc.topic ?? 'other').trim() || 'other'
  const tags = Array.isArray(input.tags) ? input.tags.map((item) => String(item).slice(0, 40)).slice(0, 20) : doc.tags || []
  const aliases = Array.isArray(input.aliases) ? input.aliases.map((item) => String(item).slice(0, 60)).slice(0, 20) : doc.aliases || []
  const source = String(input.source ?? current?.source ?? '').slice(0, 300)
  const keywords = Array.isArray(input.keywords) ? input.keywords.map((item) => String(item).slice(0, 40)).slice(0, 30) : current?.keywords || []
  if (current && current.body === body && doc.title === title && doc.topic === topic &&
    JSON.stringify([doc.tags || [], doc.aliases || [], current.source || '', current.keywords || []]) === JSON.stringify([tags, aliases, source, keywords])) {
    return { ok: true, unchanged: true, doc: publicDoc(doc) }
  }
  const version = (current?.version || 0) + 1
  Object.assign(doc, { title, topic, tags, aliases, updatedAt: now })
  delete doc.share
  doc.versions.push({ version, body, createdAt: now, source, keywords, supersedes: current?.version || 0 })
  const persisted = writeStore(scope, viewer.chatKey, store, doc)
  return persisted ? { ok: true, doc: publicDoc(persisted), version, supersedes: current?.version || 0 } : unavailable()
}

/** Internal write entry: the owner route must authenticate the desktop caller.
 * Every new grant is explicitly bounded (expiresAt or ttlMs); old grants are never refreshed. */
export function setDocumentShare(viewer, options = {}, recipient) {
  if (!validViewer(viewer) || viewer.scope !== 'self') return { ok: false, code: 'forbidden', error: 'desktop self required' }
  try { return withFileLease(storePath('self',''),()=>shareLocked(options,recipient)) }
  catch { return unavailable() }
}
function shareLocked({doc:id,version,expectedRevision,enabled,expiresAt,ttlMs},recipient) {
  if (typeof id !== 'string' || !id || !Number.isSafeInteger(version) || version < 1 ||
    typeof expectedRevision !== 'string' || !expectedRevision || typeof enabled !== 'boolean') {
    return { ok: false, code: 'invalid', error: 'document, version, revision and enabled required' }
  }
  if (enabled && !privateRecipient(recipient)) return { ok: false, code: 'invalid', error: 'trusted private recipient required' }
  let deadline
  if (enabled) {
    if (expiresAt !== undefined && ttlMs !== undefined) return { ok: false, code: 'invalid', error: 'specify one lifetime' }
    if (ttlMs !== undefined) {
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) return { ok: false, code: 'invalid', error: 'positive ttlMs required' }
      deadline = Date.now() + ttlMs
    } else deadline = expiresAt
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) return { ok: false, code: 'invalid', error: 'future expiresAt or positive ttlMs required' }
  }
  const { store, valid } = readStore('self', '')
  if (!valid) return unavailable()
  const doc = store.docs.find((item) => item.id === id && item.scope === 'self' && !item.chatKey)
  const current = doc && latestVersion(doc)
  if (!current) return { ok: false, code: 'not_found', error: 'document not found' }
  if (version !== current.version || expectedRevision !== revisionOf(doc)) return conflict()
  if (enabled ? doc.share?.recipient === recipient && validGrant(doc, current) : !Object.hasOwn(doc, 'share')) {
    return { ok: true, unchanged: true, doc: publicDoc(doc) }
  }
  if (enabled) doc.share = { recipient, version, fingerprint: projectionFingerprint(doc, current, recipient), expiresAt: deadline }
  else delete doc.share
  // UUID on every explicit transition makes older revisions fail optimistic concurrency.
  doc.shareRevision = randomUUID()
  const persisted = writeStore('self', '', store, doc)
  return persisted ? { ok: true, doc: publicDoc(persisted) } : unavailable()
}

export function knowledgeRoot(scope, chatKey) {
  return join(ROOT, 'knowledge', scopeFolder(scope, chatKey))
}

export function knowledgeExists(scope, chatKey) {
  return existsSync(storePath(scope, chatKey))
}
