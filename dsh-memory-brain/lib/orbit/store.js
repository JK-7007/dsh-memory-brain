/**
 * 记忆星的仓库：一条记忆 = 一颗行星（atom），落盘在 ~/.dsh/memory-brain/orbit.json。
 * 历史 journal/<sessionId>.jsonl 保留只读，调试流水单独存储，默认关闭。
 *
 * 写盘是「脏了就延时合并写」，不阻塞对话；崩溃最多丢最后几百毫秒。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, statSync, linkSync, unlinkSync } from 'node:fs'
import { appendDebugJournal } from './debug-journal.js'
import { isDeepStrictEqual } from 'node:util'
import { memoryDataDir } from './portable.js'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import * as P from './params.js'
import { scopeOfAtom, chatKeyOfAtom } from './scope.js'
import { isCoreKind, isDust } from './engine.js'

export const ROOT = memoryDataDir()
export const STORE_PATH = join(ROOT, 'orbit.json')
export const JOURNAL_DIR = join(ROOT, 'journal')
/** 原话单独存成小文件：主库只留索引，否则 300 条 × 2 万字会把 orbit.json 拖到十几 MB */
export const RAW_DIR = join(ROOT, 'raw')

const LOCK_PATH = STORE_PATH + '.lock'
const state = {
  loaded: false,
  atoms: new Map(),
  relations: new Map(),
  tombstones: new Set(),
  pending: [],
  timer: null,
  diskRevision: null,
  lockBusy: false,
}
const waitWord = new Int32Array(new SharedArrayBuffer(4))

function emptySnapshot() {
  return { payload: {}, atoms: new Map(), relations: new Map(), tombstones: new Set(), removed: new Map() }
}

function safeName(id) {
  return String(id).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
}

function rawPath(id) {
  return join(RAW_DIR, 'v16', createHash('sha256').update(id,'utf16le').digest('hex') + '.txt')
}

// Old filenames lost punctuation, case and suffixes. An ambiguous sidecar is
// retained as evidence only, including when one of its owners has been removed.
function sidecar(id, owners) {
  const legacy = safeName(id)
  const paths = [rawPath(id)]
  if (owners.get(legacy.toLowerCase()) === id) paths.push(join(RAW_DIR, legacy + '.txt'))
  for (const path of paths) {
    try { return readFileSync(path, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return undefined
}

// Runtime views normalize old data. Persist only fields changed by the queued
// operations, leaving unknown fields, old spellings and absent keys as they were.
function changedFields(saved, before, after) {
  if (!saved || !before) return after
  const out = { ...saved }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(before[key],after[key])) continue
    if (Object.hasOwn(after,key)) out[key] = after[key]
    else delete out[key]
  }
  return out
}

function diskRevision() {
  try {
    const { dev, ino, ctimeNs, mtimeNs, size } = statSync(STORE_PATH, { bigint: true })
    return `${dev}:${ino}:${ctimeNs}:${mtimeNs}:${size}`
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing'
    throw error
  }
}

function readSnapshot(revision) {
  const snapshot = emptySnapshot()
  if (revision === 'missing') return snapshot
  const parsed = JSON.parse(readFileSync(STORE_PATH, 'utf8'))
  if (!parsed || typeof parsed !== 'object') throw new Error('invalid orbit.json')
  const payload = Array.isArray(parsed) ? { atoms: parsed } : parsed
  snapshot.payload = payload
  if (!Array.isArray(payload.atoms) || ['relations','tombstones'].some(k=>Object.hasOwn(payload,k) && !Array.isArray(payload[k]))) throw new Error('invalid orbit collections')
  const owners = new Map(), ids = new Set()
  for (const id of payload.tombstones || []) {
    if (typeof id !== 'string' || !id || snapshot.tombstones.has(id)) throw new Error('invalid or duplicate tombstone')
    snapshot.tombstones.add(id)
  }
  for (const input of payload.atoms) {
    if (typeof input?.id !== 'string' || !input.id || ids.has(input.id) || snapshot.tombstones.has(input.id)) throw new Error('invalid, duplicate or retired atom id')
    ids.add(input.id)
  }
  for (const id of [...ids,...snapshot.tombstones]) {
    const name = safeName(id).toLowerCase()
    owners.set(name,owners.has(name) ? null : id)
  }
  for (const input of payload.atoms) {
    const atom = { ...input, ...normalizeAtom(input) }
    // 保持旧库中的原始副本，不把旧内嵌 raw 迁走或截短。
    if (typeof input.raw === 'string' && input.raw) atom.raw = input.raw
    else {
      const raw = sidecar(atom.id,owners)
      if (raw) atom.raw = raw
    }
    snapshot.atoms.set(atom.id, atom)
  }
  for (const input of Array.isArray(payload.relations) ? payload.relations : []) {
    const rel = normalizeRelation(input)
    if (!rel || rel.from !== input.from || rel.to !== input.to || snapshot.relations.has(relationKey(rel.from,rel.to))
      || snapshot.tombstones.has(rel.from) || snapshot.tombstones.has(rel.to)) throw new Error('invalid, duplicate or retired relation')
    snapshot.relations.set(relationKey(rel.from, rel.to), { ...input, ...rel })
  }
  return snapshot
}

function installSnapshot(snapshot, revision) {
  // 调用方历来持有活引用（例如 promise）；刷新时原位换字段，不留下另一份状态。
  for (const [id, atom] of snapshot.atoms) {
    const existing = state.atoms.get(id)
    if (!existing) continue
    for (const key of Object.keys(existing)) if (!Object.hasOwn(atom, key)) delete existing[key]
    Object.assign(existing, atom)
    snapshot.atoms.set(id, existing)
  }
  state.atoms = snapshot.atoms
  state.relations = snapshot.relations
  state.tombstones = snapshot.tombstones
  state.diskRevision = revision
}

function ensureDirs() {
  try {
    mkdirSync(ROOT, { recursive: true })
    mkdirSync(RAW_DIR, { recursive: true })
    mkdirSync(join(RAW_DIR,'v16'), { recursive: true })
  } catch {}
}

function load() {
  if (!state.loaded) {
    state.loaded = true
    ensureDirs()
  }
  try {
    const revision = diskRevision()
    if (revision === state.diskRevision) return
    const snapshot = readSnapshot(revision)
    // 读取没有拿锁；另一个进程如果正好换了代，下次读取再刷，不缓存错配版本。
    if (revision !== diskRevision()) throw new Error('orbit changed during read')
    for (const operation of state.pending) operation(snapshot)
    installSnapshot(snapshot, revision)
  } catch (error) {
    // A broken replacement must never serve the prior, possibly revoked view.
    installSnapshot(emptySnapshot(),null)
    console.warn('[memory-brain] 记忆库暂不可读，暂停写入并隔离快照')
  }
}

function normalizeAtom(input) {
  const now = Date.now()
  const atom = {
    id: String(input.id),
    kind: String(input.kind ?? 'memory'),
    title: String(input.title ?? '').slice(0, 300),
    // 人物卡按行追加，不能拿一条对话的字数限制裁掉已有笔记或刚追加的一行。
    text: input.kind === 'person' ? String(input.text ?? '') : String(input.text ?? '').slice(0, P.MAX_TEXT),
    // 原话：没被清洗、也没被截到 4000 字，她要「翻原话」时读这一栏
    raw: String(input.raw ?? '').slice(0, P.MAX_RAW),
    gist: String(input.gist ?? '').slice(0, P.GIST_CHARS),
    keywords: Array.isArray(input.keywords) ? input.keywords.slice(0, 12).map(String) : [],
    createdAt: Number(input.createdAt) || now,
    lastUsedAt: Number(input.lastUsedAt) || Number(input.createdAt) || now,
    // 生命周期锚点：只有显式复习才更新它，检索和回复记录独立。
    // 老记录没有这个字段时留 0，engine 的 anchorOf 会退回 createdAt，不会被旧的 uses 留下。
    lastEffectiveUseAt: Number(input.lastEffectiveUseAt) || 0,
    /** 事件本身发生的时间（导入的聊天流水 / 文档时间），派生日结和年龄都认它 */
    eventAt: Number(input.eventAt) || 0,
    uses: Math.max(0, Number(input.uses) || 0),
    spaced: Math.max(0, Number(input.spaced) || 0),
    importance: Math.min(1, Math.max(0, Number(input.importance ?? 0.5))),
    usage: Array.isArray(input.usage) ? input.usage : [],
    source: input.source && typeof input.source === 'object' ? input.source : {},
    forgotten: Boolean(input.forgotten),
    impression: String(input.impression ?? '').slice(0, 600),
    // Unknown and conflicting provenance stays in storage, never relabel on save.
    scope: input.scope,
    // 会话级来源：QQ 的 private:<uin> / group:<gid>。空字符串表示「来源未知」，
    // 未知的记录一律不进别处模型视图（见 scope.js 的 chatKeyOfAtom）。
    chatKey: input.chatKey ?? '',
    session: input.session ?? '',
    editedAt: Number(input.editedAt) || 0,
    // 印象最后一次被重写的时间（0 = 从没写过印象）
    // 老记录没有这个字段：有过印象就先用最后改动时间兜底，避免界面显示「还没写过印象」
    impressionAt: Number(input.impressionAt) || (input.impression ? Number(input.editedAt) || 0 : 0),
    // 约定用到的字段（normalizeAtom 是白名单，漏一个就会被静默丢掉）
    what: String(input.what ?? '').slice(0, 400),
    to: String(input.to ?? '').slice(0, 60),
    dueAt: Number(input.dueAt) || 0,
    dueText: String(input.dueText ?? '').slice(0, 40),
    status: String(input.status ?? 'pending').slice(0, 20),
    note: String(input.note ?? '').slice(0, 600),
    resolvedAt: Number(input.resolvedAt) || 0,
    // 三层整理：日记/回忆被收进哪一级（防止重复归纳）
    rolledInto: String(input.rolledInto ?? '').slice(0, 80),
    // 常驻：带 pin 的记忆会进「热记忆」那一小段注入，不进就只留在星图里可检索
    pin: String(input.pin ?? '').slice(0, 40),
    // 别名：同一个人有好几个叫法（老大 / 主人），建原子时靠它认人，别长出第二颗行星
    aliases: Array.isArray(input.aliases) ? (input.kind === 'person' ? input.aliases.map(String) : input.aliases.slice(0, 8).map((x) => String(x).slice(0, 40))) : [],
  }
  // 没有原话就别留一个空字段：主库要尽量小，raw 一律走 raw/<id>.txt
  if (!atom.raw) delete atom.raw
  if (!atom.pin) delete atom.pin
  if (!atom.aliases.length) delete atom.aliases
  return atom
}

function flushLater() {
  if (state.timer || !state.pending.length) return
  state.timer = setTimeout(() => {
    state.timer = null
    if (!saveNow()) flushLater()
  }, 400)
  state.timer.unref?.()
}

function queue(operation) {
  if (state.diskRevision === null) return null
  const result = operation(state)
  if (result) {
    state.pending.push(operation)
    flushLater()
  }
  return result
}

function discardTemp(path) {
  try { unlinkSync(path) } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[memory-brain] 清理临时文件失败：', error?.message ?? error)
  }
}

export function withStoreFileLock(path, callback) {
  ensureDirs()
  const staging = `${path}.${process.pid}-${randomUUID()}.tmp`
  let locked = false
  try {
    locked = acquireLock(staging, path)
    return locked ? callback() : null
  } finally {
    if (locked) discardTemp(path)
    discardTemp(staging)
  }
}

function acquireLock(staging, lockPath = LOCK_PATH) {
  // 先写完整 PID，再用同卷硬链接原子抢锁：另一个进程不会读到半写的锁记录。
  writeFileSync(staging, String(process.pid), { flag: 'wx' })
  try {
    linkSync(staging, lockPath)
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  // 崩溃锁在下次保存时通过 PID 检查后清掉。以该 PID 为恢复锁的索引，避免多个写者误删新锁。
  let pid
  try { pid = Number(readFileSync(lockPath, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return false } catch (error) {
    if (error.code !== 'ESRCH') return false
  }
  const recovery = `${lockPath}.reap-${pid}`
  // 恢复锁同样是完整 PID 记录；若恢复进程崩溃，人工清理恢复文件后可继续。
  try { linkSync(staging, recovery) } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
  try {
    if (Number(readFileSync(lockPath, 'utf8')) !== pid) return false
    unlinkSync(lockPath)
    try { linkSync(staging, lockPath); return true } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  } finally {
    discardTemp(recovery)
  }
}

function preserveRaw(atom, previous, removed = false) {
  if (!atom.raw) return atom
  // 原始副本不可覆写；只有新正文或没有独立副本时才创建文件。
  const path = rawPath(atom.id)
  const originalInline = typeof previous?.raw === 'string' && previous.raw
  if (originalInline && !removed && originalInline === atom.raw) return atom
  try { writeFileSync(path, atom.raw, { encoding: 'utf8', flag: 'wx' }) } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const original = readFileSync(path, 'utf8')
  if (originalInline && originalInline !== original && originalInline !== atom.raw) archiveRaw(atom.id, originalInline)
  if (original === atom.raw) return { ...atom, raw: undefined }
  if (removed) archiveRaw(atom.id, atom.raw)
  return atom
}

function archiveRaw(id, body) {
  const digest = createHash('sha256').update(id).update('\0').update(body).digest('hex')
  try { writeFileSync(join(RAW_DIR, `${digest}.preserved.txt`), body, { encoding: 'utf8', flag: 'wx' }) } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}

export function saveNow({ allowIdle = false } = {}) {
  return flushSnapshot(allowIdle, null)
}

function flushSnapshot(allowIdle, transaction) {
  state.lockBusy = false
  if (!transaction && !state.pending.length) return allowIdle
  ensureDirs()
  const tmp = `${STORE_PATH}.${process.pid}-${randomUUID()}.tmp`
  const staging = tmp + '.lock'
  let locked = false
  try {
    locked = acquireLock(staging)
    if (!locked) {
      state.lockBusy = true
      return false
    }
    const revision = diskRevision()
    const snapshot = readSnapshot(revision)
    const oldAtoms = new Map((Array.isArray(snapshot.payload.atoms) ? snapshot.payload.atoms : [])
      .filter((atom) => atom && typeof atom.id === 'string').map((atom) => [atom.id, atom]))
    const oldRels = new Map((snapshot.payload.relations || []).map(rel=>[relationKey(rel.from,rel.to),rel]))
    const beforeAtoms = structuredClone(snapshot.atoms), beforeRels = structuredClone(snapshot.relations)
    // 将当前进程排队的操作依序重放在最新磁盘版本上，而不是整库或整颗星覆盖。
    for (const operation of state.pending) operation(snapshot)
    // A user edit is never an optimistic queue item. A failed compare, a busy
    // lock or a failed replace must not leave an edit for a future timer.
    if (transaction && !transaction(snapshot, revision)) return false
    for (const [id, atom] of snapshot.removed) preserveRaw(atom, oldAtoms.get(id), true)
    const payload = {
      ...snapshot.payload,
      version: snapshot.payload.version ?? 1,
      updatedAt: Date.now(),
      atoms: [...snapshot.atoms.values()].map((atom) => {
        const previous = oldAtoms.get(atom.id), before = beforeAtoms.get(atom.id)
        const merged = changedFields(previous,before,atom)
        if (before && before.raw === atom.raw) return merged
        return preserveRaw(merged,previous)
      }),
      relations: [...snapshot.relations].map(([key,rel]) => changedFields(oldRels.get(key),beforeRels.get(key),rel)),
      tombstones: [...snapshot.tombstones],
    }
    writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', flag: 'wx' })
    if (diskRevision() !== revision) return false // 未使用同一协议的编辑器写过，稍后重试。
    renameSync(tmp, STORE_PATH)
    state.pending.length = 0
    let nextRevision = null
    try { nextRevision = diskRevision() } catch {}
    installSnapshot(snapshot, nextRevision)
    return true
  } catch (error) {
    console.warn('[memory-brain] 写 orbit.json 失败：', error?.message ?? error)
    return false
  } finally {
    if (locked) discardTemp(LOCK_PATH)
    discardTemp(staging)
    discardTemp(tmp)
  }
}

function saveWithLockWait() {
  const deadline = Date.now() + 1000
  do {
    if (saveNow()) return true
    if (!state.lockBusy || Date.now() >= deadline) return false
    Atomics.wait(waitWord, 0, 0, 15)
  } while (true)
}

/** 进程退出前把没落盘的那点改动写下去：正常关机会走 exit，硬掉电仍然救不回来 */
process.on('exit', () => {
  try { saveWithLockWait() } catch {}
})

export function rollupSourceRevision(atom) {
  return createHash('sha256').update(JSON.stringify([atom.id, atom.title, atom.text, atom.source?.from])).digest('hex')
}

// 旧汇总只在读取层隔离，不删除记录。新版也要逐层检验还在同一颗星的原始来源。
function isVisibleAtom(atom, atoms = state.atoms) {
  if (!atom || atom.kind === 'exchange' || atom.id.startsWith('exchange:')) return false
  if ((atom.kind === 'diary' && atom.source?.origin === 'diary')
    || (atom.kind === 'memory' && atom.source?.origin === 'memory-file')) return scopeOfAtom(atom) !== null
  const recap = atom.id.startsWith('recap:')
  const knowledge = atom.id.startsWith('know:')
  if (!recap && !knowledge) return true
  const scope = atom.scope
  const { origin, from, revisions } = atom.source
  if ((scope !== 'self' && scope !== 'her') || origin !== 'scoped-rollup-v2'
    || atom.kind !== (recap ? 'recap' : 'knowledge')
    || !atom.id.startsWith(`${recap ? 'recap' : 'know'}:${scope}:`)
    || !Array.isArray(from) || !from.length || !Array.isArray(revisions) || from.length !== revisions.length) return false
  return from.every((id, index) => {
    const item = atoms.get(id)
    return item && !item.forgotten && scopeOfAtom(item) === scope && chatKeyOfAtom(item) === chatKeyOfAtom(atom)
      && item.kind === (recap ? 'diary' : 'recap')
      && (recap || (item.id.startsWith('recap:') && isVisibleAtom(item, atoms)))
      && rollupSourceRevision(item) === revisions[index]
  })
}

export function listAtoms() {
  load()
  return [...state.atoms.values()].filter(atom => isVisibleAtom(atom))
}

export function getAtom(id) {
  load()
  const atom = state.atoms.get(id)
  return isVisibleAtom(atom) ? atom : null
}

/** 这个 ID 是不是已经被明确删除（墓碑）。侧索引靠它区分「已删除」和「还没落库」。 */
export function isRemoved(id) {
  load()
  return state.tombstones.has(String(id))
}

// Side indexes must not confuse an unavailable main snapshot with a fresh one.
export function sourceSnapshot() {
  load()
  if (state.diskRevision === null) throw Error('unavailable-source-snapshot')
  return { atoms: new Map([...state.atoms].filter(([,a]) => isVisibleAtom(a))), removed: new Set(state.tombstones) }
}

// A write acknowledgement must not read the optimistic in-memory queue.
export function getPersistedAtom(id) {
  try {
    const parsed = JSON.parse(readFileSync(STORE_PATH, 'utf8'))
    if (Array.isArray(parsed?.tombstones) && parsed.tombstones.includes(id)) return null
    const atoms = Array.isArray(parsed) ? parsed : parsed?.atoms
    return Array.isArray(atoms) ? atoms.find((atom) => atom?.id === id) ?? null : null
  } catch {
    return null
  }
}

export function size() {
  load()
  return state.atoms.size
}

/**
 * 插入或更新一条记忆。已存在时保留 createdAt / uses / usage —— 记忆的内容可以被重新读到，
 * 但「用了多少次」这种历史不会被覆盖。
 */
export function upsertAtom(input) {
  // 调用方可能传入/随后修改活引用；重放时只读取此次调用的快照。
  const incoming = structuredClone(normalizeAtom(input))
  load()
  return queue((snapshot) => applyUpsert(snapshot, incoming))
}

export function insertAtom(input) {
  const incoming = structuredClone(normalizeAtom(input))
  load()
  return queue((snapshot) => snapshot.atoms.has(incoming.id) ? null : applyUpsert(snapshot, incoming))
}

function applyUpsert(snapshot, incoming) {
  if (snapshot.tombstones.has(incoming.id) || !scopeOfAtom(incoming)) return null
  const existing = snapshot.atoms.get(incoming.id)
  if (!existing) {
    const atom = structuredClone(incoming)
    snapshot.atoms.set(atom.id, atom)
    return atom
  }
  if (scopeOfAtom(existing) !== incoming.scope || chatKeyOfAtom(incoming) !== chatKeyOfAtom(existing)
    || (existing.session && incoming.session && existing.session !== incoming.session)) return null
  // 归属已交接（source.owned）之后，显式配置的来源同步
  // 只能补缺、不能覆盖正文与原话，否则在面板里改的内容会被悄悄顶回去。
  if (existing.source && existing.source.owned && !(incoming.source && incoming.source.owned)) {
    return existing
  }
  if (existing.forgotten) return null
  existing.kind = incoming.kind || existing.kind
  if (existing.kind === 'promise' && incoming.kind === 'promise') {
    for (const field of ['what', 'to', 'dueAt', 'dueText', 'status', 'note', 'resolvedAt']) existing[field] = incoming[field]
    existing.lastUsedAt = Math.max(existing.lastUsedAt, incoming.lastUsedAt)
  }
  // 原话只增不减：更长的才算数，避免一次空值把她的记忆抹掉
  if (incoming.raw && String(incoming.raw).length > String(existing.raw || '').length) {
    existing.raw = incoming.raw
  }
  // 扫描器与另一个进程的陈旧拷贝不能回写已手工改过的字段。
  if (existing.kind === 'promise' || !existing.editedAt || incoming.editedAt > existing.editedAt) {
    existing.title = incoming.title || existing.title
    existing.text = incoming.text || existing.text
    existing.gist = incoming.gist || existing.gist
    if (incoming.keywords.length) existing.keywords = [...incoming.keywords]
  }
  existing.source = { ...existing.source, ...incoming.source }
  if (Number.isFinite(incoming.importance)) {
    existing.importance = Math.max(existing.importance, incoming.importance)
  }
  // 常驻标记只加不减：外部同步（seed）能标上，不能替人拆掉
  if (incoming.pin && !existing.pin && !existing.editedAt) existing.pin = incoming.pin
  return existing
}

/**
 * 使用一次记忆。
 *
 * 只有 `explicit: true`（用户主动复习）才算**有效使用**：
 *   · 更新生命周期锚点 lastEffectiveUseAt，消散区/档案里的记录因此回到安全区；
 *   · 涨 uses、写 usage。
 * 隐式的 echo/mention 只做视觉上的强化，不动锚点 —— 否则读到一句无关的话
 * 就能把一条老记录续命，30/130 天硬边界就形同虚设。
 */
export function touchAtom(id, kind = 'recall', { explicit = false, now = Date.now() } = {}) {
  load()
  const at = Number(now) || Date.now()
  // 保留内部旧签名 recall + explicit:true；对外只有面板 manual 可请求复习，
  // 面板还会复核当前可见性，已遗忘记录不会通过该入口恢复。
  if (typeof explicit !== 'boolean' || (explicit && kind !== 'manual' && kind !== 'recall')) return null
  const usageKind = explicit ? 'manual' : String(kind).slice(0, 24)
  return queue((snapshot) => {
    const atom = snapshot.atoms.get(id)
    if (!atom || !scopeOfAtom(atom) || (atom.forgotten && (!explicit || isCoreKind(atom))) || (!explicit && isDust(atom, at))) return null
    const gapDays = Math.max(0, (at - atom.lastUsedAt) / P.DAY)
    atom.uses += 1
    if (gapDays >= 1) atom.spaced += 1
    atom.lastUsedAt = Math.max(at, atom.lastUsedAt)
    if (explicit) atom.lastEffectiveUseAt = Math.max(at, Number(atom.lastEffectiveUseAt) || 0)
    atom.usage = [...atom.usage, { at, kind: usageKind, gapDays: Math.round(gapDays * 10) / 10, effective: explicit }].slice(-Math.max(P.USAGE_KEEP, atom.usage.length))
    atom.forgotten = false
    return atom
  })
}

export function forgetAtom(id) {
  load()
  const now = Date.now()
  return queue((snapshot) => {
    const atom = snapshot.atoms.get(id)
    if (!atom || isCoreKind(atom)) return null
    if (!atom.forgotten) atom.usage = [...atom.usage, { at: now, kind: 'forget' }].slice(-Math.max(P.USAGE_KEEP, atom.usage.length))
    atom.forgotten = true
    return atom
  })
}

function applyRemove(snapshot, id) {
  const existing = snapshot.atoms.get(id)
  if (existing && snapshot.removed) snapshot.removed.set(id, existing)
  snapshot.tombstones.add(id)
  snapshot.atoms.delete(id)
  for (const [key, rel] of snapshot.relations) {
    if (rel.from === id || rel.to === id) snapshot.relations.delete(key)
  }
  return true
}

/** 成功删除才封存 ID；同步、旧进程的待写操作、悬空边都不能把它带回来。 */
export function removeAtom(id) {
  load()
  if (!state.atoms.has(id)) return false
  // 删除是同步事务。内存先不动，直到墓碑落盘；失败后保留先前的待写操作，可重试删除。
  state.pending.push((snapshot) => applyRemove(snapshot, id))
  if (saveWithLockWait()) return true
  state.pending.pop()
  return false
}

/**
 * 关系：一条边把两颗行星连起来。
 * kind = 'relationship'（人物之间：朋友 / 家人 / 同事…）
 *      | 'impression'（人对某个人的印象写在 note 里，边指向那个人）
 *      | 'mention'（一段记忆提到了某个人）
 *      | 'link'（手动连起来的任意两条记忆）
 */
function relationKey(from, to) {
  return JSON.stringify([from, to])
}

function normalizeRelation(input) {
  if (!input || typeof input.from !== 'string' || typeof input.to !== 'string') return null
  if (!input.from || !input.to || input.from === input.to) return null
  const kind = String(input.kind ?? 'link')
  return {
    from: String(input.from).slice(0, 200),
    to: String(input.to).slice(0, 200),
    kind: ['relationship', 'impression', 'mention', 'link'].includes(kind) ? kind : 'link',
    label: String(input.label ?? '').slice(0, 40),
    note: String(input.note ?? '').slice(0, 600),
    strength: Math.min(1, Math.max(0.1, Number(input.strength ?? 0.6))),
    updatedAt: Number(input.updatedAt) || Date.now(),
  }
}

export function listRelations() {
  load()
  return [...state.relations.values()]
}

export function relationsOf(id) {
  load()
  return [...state.relations.values()].filter((rel) => rel.from === id || rel.to === id)
}

/** 两个方向只留一条，重复写就是更新 */
export function upsertRelation(input) {
  load()
  const rel = normalizeRelation(input)
  if (!rel || rel.from !== input.from || rel.to !== input.to) return null
  rel.updatedAt = Date.now()
  const key = relationKey(rel.from, rel.to)
  return queue((snapshot) => {
    const a = snapshot.atoms.get(rel.from), b = snapshot.atoms.get(rel.to)
    if (!a || !b || a.forgotten || b.forgotten || !scopeOfAtom(a) || scopeOfAtom(a) !== scopeOfAtom(b)
        || chatKeyOfAtom(a) !== chatKeyOfAtom(b)) return null
    snapshot.relations.set(key, { ...rel })
    return snapshot.relations.get(key)
  })
}

export function removeRelation(from, to) {
  load()
  const key = relationKey(from, to)
  const reversed = relationKey(to, from)
  return queue((snapshot) => {
    const direct = snapshot.relations.delete(key)
    const reverse = snapshot.relations.delete(reversed)
    return direct || reverse
  })
}

/** 只改一条记忆的内容：不碰 uses / createdAt 这些历史 */
export function updateAtom(id, patch) {
  load()
  const changes = structuredClone(patch)
  const now = Date.now()
  return queue((snapshot) => applyUpdate(snapshot, id, changes, now))
}

// Synchronous, one-shot edit with a lock-time predicate. Do not refresh the
// in-memory copy here: the caller has just validated names against that copy.
export function commitEditIfCurrent(id, patch, admit) {
  const expected = state.diskRevision
  if (!state.loaded || expected === null || typeof admit !== 'function') return {ok:false,error:'unavailable'}
  const changes = structuredClone(patch)
  let conflict = false, applied = null, changed = []
  const committed = flushSnapshot(false, (snapshot, revision) => {
    const entry = snapshot.atoms.get(id)
    if (revision !== expected || !isVisibleAtom(entry, snapshot.atoms) || entry.forgotten || entry.kind==='promise' || admit(entry) !== true) {
      conflict = true
      return false
    }
    const before = structuredClone(entry)
    if (Number.isFinite(changes.importance) && Object.keys(changes).length===1) {
      // A weight is not a rewrite. Keep the raw source and its existing status.
      entry.importance = Math.min(1,Math.max(0,changes.importance))
      applied = entry
    } else applied = applyUpdate(snapshot, id, changes, Math.max(Date.now(), entry.editedAt + 1))
    changed = Object.keys(before).filter(k=>!isDeepStrictEqual(before[k],entry[k]))
    return !!applied
  })
  if (!committed || !applied) return {ok:false,error:conflict?'conflict':state.lockBusy?'busy':'unconfirmed'}
  const saved = getPersistedAtom(id)
  if (!saved || saved.forgotten || (saved.editedAt ?? 0) !== applied.editedAt || changed.some(key=>
    Object.hasOwn(saved,key)!==Object.hasOwn(applied,key) || !isDeepStrictEqual(saved[key],applied[key]))) return {ok:false,error:'unconfirmed'}
  return {ok:true,atom:applied}
}

function applyUpdate(snapshot, id, patch, now) {
  const atom = snapshot.atoms.get(id)
  if (!atom) return null
  const person = atom.kind === 'person'
  if (patch.personDomain && (!person || atom.forgotten || scopeOfAtom(atom) !== patch.personDomain.scope
      || chatKeyOfAtom(atom) !== patch.personDomain.chatKey)) return null
  if (typeof patch.title === 'string' && patch.title.trim()) atom.title = patch.title.trim().slice(0, 300)
  if (person && patch.personDomain && patch.appendNote) {
    // 锁内重放时也从最新版本追加，避免两次补记互相覆盖。
    atom.text = atom.text + (atom.text && !atom.text.endsWith('\n') ? '\n' : '') + patch.appendNote
    atom.gist = atom.text.slice(0, P.GIST_CHARS)
    atom.keywords = []
  } else if (typeof patch.text === 'string') {
    atom.text = person ? patch.text : patch.text.slice(0, P.MAX_TEXT)
    atom.gist = atom.text.slice(0, P.GIST_CHARS)
    atom.keywords = []
    if (patch.title == null && atom.kind === 'episode') atom.title = atom.text.slice(0,60)
  }
  if (typeof patch.impression === 'string') {
    atom.impression = patch.impression.slice(0, 600)
    // 印象单独记一次时间：editedAt 会被 aliases / note 这类小改动顶掉，
    // 分不清「印象换过」和「只是又补了一笔」。
    if (patch.impression) atom.impressionAt = now
  }
  if (Array.isArray(patch.keywords)) atom.keywords = patch.keywords.slice(0, 12).map((k) => String(k).slice(0, 24))
  if (Number.isFinite(patch.importance)) atom.importance = Math.min(1, Math.max(0, Number(patch.importance)))
  if (typeof patch.pin === 'string') {
    const pin = patch.pin.trim().slice(0, 40)
    if (pin) atom.pin = pin
    else delete atom.pin
  }
  if (Array.isArray(patch.aliases)) {
    const prior = person ? [...(atom.aliases || [])] : []
    const names = new Set(prior.map(x => x.trim().slice(0,40).toLowerCase()))
    for (const value of patch.aliases) {
      if (prior.length >= (person ? 64 : 8)) break
      const alias = String(value).trim().slice(0,40)
      if (!alias || names.has(alias.toLowerCase())) continue
      names.add(alias.toLowerCase()); prior.push(alias)
    }
    if (prior.length) atom.aliases = prior
    else delete atom.aliases
  }
  atom.editedAt = Math.max(atom.editedAt, now)
  return atom
}

function journalPath(sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^\w.-]+/g, '_').slice(0, 80)
  return join(JOURNAL_DIR, safe + '.jsonl')
}

/** 旧签名保持可调用。新流水须显式打开，只记白名单元数据。 */
export function appendJournal(sessionId, record, enabled = false) {
  const result = appendDebugJournal(enabled,sessionId,record)
  if (!result.ok) console.warn('[memory-brain] 调试流水未确认：',result.reason)
  return result
}

/** 读某次会话的流水（最近 n 行） */
export function readJournal(sessionId, limit = 200) {
  const path = journalPath(sessionId)
  if (!existsSync(path)) return []
  try {
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export function journalStat(sessionId) {
  const path = journalPath(sessionId)
  if (!existsSync(path)) return { exists: false, bytes: 0, mtime: 0 }
  try {
    const s = statSync(path)
    return { exists: true, bytes: s.size, mtime: s.mtimeMs }
  } catch {
    return { exists: false, bytes: 0, mtime: 0 }
  }
}
