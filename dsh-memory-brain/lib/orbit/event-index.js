/**
 * 事件索引：把某一天记下的事拆成「可以单独追问」的词条。
 *
 * 和日结的分工：
 *   - 日结是给人读的时间线，每天一千来字，装不下的只能砍。
 *   - 索引是给检索用的扁平表，被日结砍掉的条目这里都在。
 *
 * 三条硬约束（和日结一致）：
 *   - 稳定 ID：同一个来源原子算出来的 ID 永远一样，重跑、重建都不变。
 *   - 按来源去重：按 atomId 去重，不按文案相似度合并——相似的两件事是两件事。
 *   - 不续命：生成索引、读索引都不碰原子的 uses / lastEffectiveUseAt，
 *     索引只是投影，不能让记忆因为「被索引过」就活得更久。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAtom, ROOT } from './store.js'
import { scopeOfAtom, visibleTo, SPEAKER_PATTERN, isChatKey } from './scope.js'
import { modelMemory } from './model-memory.js'
import { atomsOfDay, classifyForDigest, dayKeyOf, dayStart, stripDrafts, worth } from './digest.js'

const INDEX_DIR = join(ROOT, 'event-index')
const EVENT_INDEX_VERSION = 5
const replyMark = new RegExp(SPEAKER_PATTERN + '回答：')
const speakerMark = new RegExp('(^|\\s)' + SPEAKER_PATTERN + '说?：', 'g')

/** 稳定 ID：只由来源原子决定，和文案、时间、跑几次都无关 */
function eventId(atomId) {
  return 'evt_' + createHash('sha256').update(String(atomId)).digest('hex').slice(0, 16)
}

const pad = (n) => (n < 10 ? '0' + n : String(n))
function hmOf(ms) {
  const d = new Date(ms)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** 内部字段名被当成关键词灌进索引时会污染检索（搜 unreadCount 命中一堆无关事） */
const JUNK_KEYWORD = /^(thinking|unreadcount|readthroughseq|sessionid|chatkey|tool_?call|system|assistant|user|reasoning|token|prompt|openai|json)$/i
const isGoodKeyword = (word) => {
  const text = String(word || '').trim()
  if (!text || text.length < 2) return false
  if (JUNK_KEYWORD.test(text)) return false
  if (/^[A-Za-z]+$/.test(text) && /[a-z][A-Z]/.test(text)) return false // 驼峰：内部字段名
  return true
}

/** 一条原子怎么变成词条：标题给人看，gist 给检索用，keywords 给精确词用 */
function entryOf(atom, day) {
  const at = Number(atom.createdAt) || 0
  // thinking 这类内部草稿不是「说过的话」，进索引会污染全文检索
  const raw = stripDrafts(String(atom.text || '').replace(/\s+/g, ' ').trim())
  // 正文形如「主人：…\n\n桌面助手回答：…」或「主人说：… | 聊天助手回答：…」：
  // 问句和回答分开取，只留问句会让「后来怎么定的」这类检索查不到结论。
  const cut = replyMark.exec(raw)
  const askPart = cut ? raw.slice(0, cut.index) : raw
  const replied = cut ? raw.slice(cut.index + cut[0].length).trim() : ''
  // 「主人：」是每条记录的固定前缀，不是内容；留在标题里会让每条都像同一件事。
  const asked = askPart
    .replace(/(^|\s)主人[说]?：/g, '$1')
    .replace(speakerMark, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const title = String(atom.title || atom.gist || asked || raw)
    .replace(/(^|\s)主人[说]?：/g, '$1')
    .replace(/\s+/g, ' ').trim().slice(0, 120)
  const gist = ((asked && replied ? asked + ' → ' : '') + (replied || asked)).slice(0, 240)
  const own = (Array.isArray(atom.keywords) ? atom.keywords : []).map((x) => String(x).trim()).filter(isGoodKeyword)
  const latin = ((title + ' ' + gist).match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) || []).filter(isGoodKeyword)
  return {
    id: eventId(atom.id),
    day,
    at,
    time: at ? hmOf(at) : '',
    scope: String(atom.scope || ''),
    chatKey: String(atom.chatKey || ''),
    kind: String(atom.kind || ''),
    section: classifyForDigest(atom),
    source: String(atom.id),
    title,
    gist,
    keywords: [...new Set([...own, ...latin.slice(0, 6)])].slice(0, 10),
    version: EVENT_INDEX_VERSION,
  }
}

function validDay(key) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(key)) && dayKeyOf(dayStart(key)) === key
}

// Index files are disposable projections. The revision is over the actual
// rendered fields, including absence/degradation, not just the presence of IDs.
function digestOf(projected, op) {
  return createHash('sha256').update(op).update('\0').update(JSON.stringify(projected)).digest('hex')
}

function identityKey(scope, viewer) {
  const chat = scope === 'her' ? String(viewer?.chatKey || '') : ''
  return createHash('sha256').update(JSON.stringify([scope, chat])).digest('hex')
}

function fileOf(key, { scope, viewer }) {
  return join(INDEX_DIR, identityKey(scope, viewer), String(key) + '.jsonl')
}

function metaOf(key, { scope, viewer }) {
  return join(INDEX_DIR, identityKey(scope, viewer), String(key) + '.meta.json')
}

function sourceRevision(key, scope, viewer, now) {
  return createHash('sha256').update(JSON.stringify(atomsOfDay(key, scope, now, viewer).map((a) => digestOf(a, key + ':source')))).digest('hex')
}

function readable(key, { scope, viewer, now }) {
  if (!validDay(key) || !validViewer(scope, viewer)) return null
  return buildDayIndex(key, { scope, viewer, now })
}

function validViewer(scope, viewer) {
  if (!viewer || !['self', 'her'].includes(scope) || viewer.scope !== scope || viewer.relaxed || viewer.ownerView) return false
  if (scope === 'self') return !viewer.chatKey
  return isChatKey(viewer.chatKey)
}

function keyOfAtom(atom) {
  return dayKeyOf(Number(atom.createdAt) || 0)
}

/**
 * 生成某天的事件索引（纯函数，不落盘）。
 * 和日结用同一份 atomsOfDay，权限也走同一套 visibleTo，所以不会越权。
 */
export function buildDayIndex(key, { scope = 'self', viewer = null, now = Date.now() } = {}) {
  if (!validDay(key) || !validViewer(scope, viewer)) return { key, scope, atoms: 0, entries: [] }
  const atoms = atomsOfDay(key, scope, now, viewer)
  const seen = new Set()
  const entries = []
  for (const atom of atoms) {
    if (!atom?.id || atom.forgotten || keyOfAtom(atom) !== key) continue
    if (seen.has(atom.id)) continue
    // 索引和日结用同一个「值不值得记」，否则会出现「日结说没有、索引里一堆早安」。
    if (!worth(atom)) continue
    seen.add(atom.id)
    entries.push(entryOf(atom, key))
  }
  entries.sort((a, b) => a.at - b.at || a.source.localeCompare(b.source))
  return { key, scope, atoms: atoms.length, entries }
}

/**
 * 落盘 + 幂等读回。
 * 判据是条目指纹：源没变就不重写文件（省 IO，也不让 mtime 每轮都变）；
 * 源变了就整份重写——索引是投影，没有「增量合并」的必要，也不会因此续命。
 */
export function ensureDayIndex(key, { scope = 'self', viewer = null, now = Date.now(), rewrite = false } = {}) {
  const base = { key: String(key), scope: String(scope), file: '', entries: [], atoms: 0, cached: false }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base.key) || !['self', 'her'].includes(base.scope)) {
    return { ...base, status: 'error', error: 'invalid key or scope' }
  }
  if (dayKeyOf(dayStart(base.key)) !== base.key) return { ...base, status: 'error', error: 'invalid date' }
  if (!validViewer(base.scope, viewer)) {
    return { ...base, status: 'error', error: 'viewer required' }
  }
  let built
  try {
    built = buildDayIndex(base.key, { scope: base.scope, viewer, now })
  } catch (error) {
    return { ...base, status: 'error', error: String(error?.message ?? error) }
  }
  const file = fileOf(base.key, { scope: base.scope, viewer })
  const result = { ...base, file, atoms: built.atoms, entries: built.entries }
  try {
    if (!built.entries.length) {
      const folder = join(INDEX_DIR, identityKey(base.scope, viewer))
      mkdirSync(folder, { recursive: true })
      // Empty is a positive fact about this revision. Keep it so a deleted last
      // record stays empty, while stale JSONL (if any) is never readable.
      const marker = JSON.stringify({ day: base.key, scope: base.scope, version: EVENT_INDEX_VERSION, entries: 0,
        source: sourceRevision(base.key, base.scope, viewer, now), identity: identityKey(base.scope, viewer) })
      const tempMeta = metaOf(base.key, { scope: base.scope, viewer }) + '.' + process.pid + '.tmp'
      writeFileSync(tempMeta, marker, 'utf8')
      renameSync(tempMeta, metaOf(base.key, { scope: base.scope, viewer }))
      rmSync(file, { force: true })
      return { ...result, status: 'empty', file: '' }
    }
    const fingerprint = createHash('sha256')
      .update(built.entries.map((e) => e.id + '|' + e.title + '|' + e.gist + '|' + JSON.stringify(e.keywords) + '|' + e.kind + '|' + e.section).join('\n'))
      .digest('hex').slice(0, 16)
    const text = built.entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    const meta = {
      day: base.key, scope: base.scope, version: EVENT_INDEX_VERSION, fingerprint, entries: built.entries.length,
      source: sourceRevision(base.key, base.scope, viewer, now),
      identity: identityKey(base.scope, viewer),
    }
    if (!rewrite && existsSync(file)) {
      try {
        const old = JSON.parse(readFileSync(metaOf(base.key, { scope: base.scope, viewer }), 'utf8'))
        // 版本也要对上：条目的取词规则改了，旧文件就是过期的，不能因为「源没变」继续用。
        if (old?.fingerprint === fingerprint && old?.version === EVENT_INDEX_VERSION && old?.source === meta.source && old?.day === base.key && old?.scope === base.scope && old?.identity === meta.identity) {
          return { ...result, status: 'ok', cached: true }
        }
      } catch { /* 元数据坏了就当没缓存，重写一份 */ }
    }
    const folder = join(INDEX_DIR, identityKey(base.scope, viewer))
    mkdirSync(folder, { recursive: true })
    // 先写临时文件再改名：中途断电不会留下半份被当成完整索引读。
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
    const tmpMeta = metaOf(base.key, { scope: base.scope, viewer }) + '.' + process.pid + '.tmp'
    writeFileSync(tmpMeta, JSON.stringify(meta), 'utf8')
    renameSync(tmpMeta, metaOf(base.key, { scope: base.scope, viewer }))
    return { ...result, status: 'ok', cached: false }
  } catch (error) {
    return { ...result, status: 'error', error: String(error?.message ?? error) }
  }
}

/** 读已落盘的索引（不重新生成）。没有文件返回空表。 */
export function readDayIndex(key, { scope = 'self', viewer = null, now = Date.now() } = {}) {
  const live = readable(key, { scope, viewer, now })
  if (!live) return []
  const file = fileOf(key, { scope, viewer })
  try {
    if (!existsSync(file)) return []
    const entries = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
    if (!entries.length || entries.length !== live.entries.length) return []
    return entries.every((entry, index) => entry && entry.id === live.entries[index].id
      && JSON.stringify(entry) === JSON.stringify(live.entries[index])) ? live.entries : []
  } catch {
    return []
  }
}

/** 列出已有索引的日期（新到旧）。 */
export function listIndexDays(limit = 14, { scope = 'self', viewer = null, now = Date.now() } = {}) {
  if (!validViewer(scope, viewer)) return []
  const folder = join(INDEX_DIR, identityKey(scope, viewer))
  let names = []
  try {
    names = readdirSync(folder)
  } catch {
    return []
  }
  const result = names
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .map((name) => name.slice(0, 10))
    .sort()
    .reverse()
  return result.filter((key) => readDayIndex(key, { scope, viewer, now }).length).slice(0, Math.max(1, Number(limit) || 14))
}

/* ───────────────────────────── 检索 ─────────────────────────────
 *
 * 词面检索，不是语义检索：中文按二元组切词，英文/型号整词保留。
 * 为什么不叫模型来扩写：多一次模型调用就是多一次 token 和一次延迟，
 * 而且弱匹配最怕的不是漏，是「看起来像找到了」。
 */

const STOP = new Set([
  '什么', '这个', '那个', '怎么', '是不', '不是', '有没', '没有', '后来', '还是',
  '的时', '时候', '最后', '到底', '一下', '我们', '你们', '他们', '现在', '之前',
  '上次', '那次', '那件', '这件', '事情', '是什', '么样', '怎样', '为什', '什么',
])

function termsOf(query) {
  const raw = String(query || '').replace(/[\s，。！？、,.!?：:；;"'（）()]/g, ' ')
  const parts = new Set()
  for (const seg of raw.split(/\s+/).filter(Boolean)) {
    if (/^[A-Za-z0-9_.-]+$/.test(seg)) { parts.add(seg.toLowerCase()); continue }
    for (let i = 0; i + 2 <= seg.length; i++) {
      const g = seg.slice(i, i + 2)
      if (!STOP.has(g)) parts.add(g)
    }
  }
  return [...parts]
}

/** 「什么没做完 / 还剩多少」这类问法：这是问进度，不是问某件事 */
const ASK_PROGRESS = /(没做完|没做|还剩|还有多少|剩下|没完成|没搞定|未完|待办|拖着|还欠)/

/**
 * 在索引里检索。
 * @param {Array} entries 一条或多天的索引条目
 * @param {string} query
 * @param {{limit?:number, progress?:boolean, day?:string}} options
 */
export function searchIndex(entries, query, { limit = 6, progress = false, day = '', scope = null, viewer = null, now = Date.now() } = {}) {
  const terms = termsOf(query)
  const askProgress = progress || ASK_PROGRESS.test(String(query || ''))
  let pool = Array.isArray(entries) ? (day ? entries.filter((e) => e?.day === day) : entries) : []
  if (viewer !== null || scope !== null) {
    if (!viewer || scope === null) return []
    // Revalidate only the supplied candidates. An entry is a hint, never proof
    // of visibility or a readable projection; a changed/deleted source is dropped.
    if (day) {
      if (!validDay(day)) return []
    }
    const seen = new Set()
    pool = pool.flatMap((entry) => {
      if (!entry || typeof entry.source !== 'string' || typeof entry.day !== 'string' || !validDay(entry.day) || seen.has(entry.source)) return []
      seen.add(entry.source)
      if (day && entry.day !== day) return []
      const raw = getAtom(entry.source)
      if (!raw || !visibleTo(raw, viewer) || scopeOfAtom(raw) !== scope) return []
      const sourceDay = keyOfAtom(raw)
      if (sourceDay !== entry.day || (day && sourceDay !== day)) return []
      const atom = modelMemory(raw, now)
      if (!atom || !worth(atom) || atom.scope !== scope || atom.chatKey !== (scope === 'her' ? viewer.chatKey : '')) return []
      return [entryOf(atom, sourceDay)]
    })
  }
  const scored = []
  for (const entry of pool) {
    const title = String(entry.title || '').toLowerCase()
    const gist = String(entry.gist || '').toLowerCase()
    const kw = (Array.isArray(entry.keywords) ? entry.keywords : []).join(' ').toLowerCase()
    let score = 0
    for (const term of terms) {
      if (title.includes(term)) score += 3
      else if (kw.includes(term)) score += 2
      else if (gist.includes(term)) score += 1
    }
    // 问「还有什么没做完」时，已办完的记录直接降权，没办完的加一条通道。
    if (askProgress) {
      if (entry.section === 'open') score += 8
      else if (entry.kind === 'promise') score += 6
      else if (/(还没|尚未|还剩|剩下|待办|待确认)/.test(title + gist)) score += 5
      else if (/(已办完|都做完了|全部做完了|已经解决|已经修好|清完了)/.test(gist)) score -= 4
    }
    // 「问进度」的门槛高一点，免得把已办完的事也捞上来。
    // 短词（切完只剩一两个二元组）门槛要低：中文两字词在标题里命中一次就是 3 分，
    // 死守 4 分会变成「搜『签约』一条都搜不到」。
    const need = askProgress ? 5 : terms.length <= 2 ? 3 : 4
    if (score >= need) scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score || (Number(b.entry.at) || 0) - (Number(a.entry.at) || 0))
  return scored.slice(0, limit).map((x) => ({ ...x.entry, score: x.score }))
}
