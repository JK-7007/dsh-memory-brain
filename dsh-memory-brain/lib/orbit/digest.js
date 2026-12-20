/**
 * 日结（digest）：把某一天的原子压成一段人类可读的时间线。
 *
 * 三层关系：
 *   L0 原话 —— raw/<id>.txt、journal/<sessionId>.jsonl，永远不动
 *   L1 完整日结 —— memory_days 按当前保有率现算，结果落盘到 digest/<scope>/<YYYY-MM-DD>.md
 *   L2 会话快照 —— 前三天各取重点；当天冻结，来源退化或撤出时重算
 *
 * 为什么要日结：三天里 200+ 条 episode，正文十几万字，全塞进提示词是自杀；
 * 只给 7 行又等于没记。取中间：每天按重要度挑十来条，保住「那天发生了什么」的骨架，
 * 细节靠 memory_recall / memory_days 现取。
 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAtom, listAtoms, ROOT } from './store.js'
import { modelMemory } from './model-memory.js'
import { scopeOfAtom, visibleTo, SINGLE_IDENTITY, SPEAKER_PATTERN, isChatKey } from './scope.js'

/**
 * 一条原子是否进这次模型视图。
 * 给了 viewer 就按 (scope, chatKey) 判定；只给 scope 时退回旧的按角色过滤。
 */
function allows(atom, viewer, scope) {
  return validViewer(scope, viewer) && visibleTo(atom, viewer)
}

function validScope(scope) {
  return scope === 'self' || scope === 'her' || scope === 'all'
}

function validDay(key) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(key)) && dayKeyOf(dayStart(key)) === key
}

function validViewer(scope, viewer) {
  if (!viewer || !['self', 'her'].includes(scope) || viewer.scope !== scope || viewer.relaxed || viewer.ownerView) return false
  if (scope === 'self') return !viewer.chatKey
  return isChatKey(viewer.chatKey)
}

function identityKey(scope, viewer) {
  const chat = scope === 'her' ? String(viewer?.chatKey || '') : ''
  return createHash('sha256').update(JSON.stringify([scope, chat])).digest('hex')
}

const DAY = 86400000
const DIGEST_DIR = join(ROOT, 'digest')
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const pad = (n) => (n < 10 ? '0' + n : String(n))

export function dayKeyOf(ms) {
  const d = new Date(ms)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function hmOf(ms) {
  const d = new Date(ms)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/** 某天 00:00:00 的时间戳（本地时区） */
export function dayStart(key) {
  const [y, m, d] = String(key).split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime()
}

const speakerPrefix = new RegExp('^\\s*(?:主人|' + SPEAKER_PATTERN + ')说：')
const replyPrefix = new RegExp('^\\s*' + SPEAKER_PATTERN + '回答：')
const replySeparator = new RegExp('\\n\\n' + SPEAKER_PATTERN + '回答：')
const barePrefix = new RegExp('^\\s*(?:主人|老大|' + SPEAKER_PATTERN + ')[:：]\\s*')
/** 新署名和历史署名都能拆分，但不会按姓名决定记录归属。 */
function stripSpeaker(text) {
  return String(text || '')
    .replace(speakerPrefix, '')
    .replace(replyPrefix, '')
    .trim()
}

/**
 * 从 episode 的 text 里分出「谁说的」和「回答」两半。
 * 老记录的正文只有「我回答：…」（当时没捞到主人原话），这时 said 为空、只留回答。
 */
function splitEpisode(text) {
  const t = String(text || '').trim()
  const m = replySeparator.exec(t)
  if (m) {
    const said = t.slice(0, m.index)
    return {
      said: stripSpeaker(said),
      reply: t.slice(m.index + m[0].length).trim(),
      saidBy: said.startsWith(SINGLE_IDENTITY + '说：') || /^【?(?:桌面助手|旧版助手)/.test(said) ? SINGLE_IDENTITY : '主人',
    }
  }
  if (replyPrefix.test(t)) return { said: '', reply: t.replace(replyPrefix, '').trim(), saidBy: '' }
  return { said: stripSpeaker(t), reply: '', saidBy: '' }
}

/**
 * 去掉 thinking / reasoning 这类内部草稿：它们不是「说过的话」，写进日结会让人读到过程而不是结果。
 *
 * 现实里的标记是不规范的：有 `<thinking …</thinking >`（闭合标签少个 `>`），
 * 也有开头 `<thinking 直接接正文`。所以先按「到闭合标签为止」删，再兜底删残留的开标签，
 * 否则一段草稿会把后面真正那句回复一起吞掉或原样漏出去。
 */
export function stripDrafts(text) {
  return String(text || '')
    .replace(/<thinking\b[\s\S]*?<\/thinking\b\s*>?/gi, ' ')
    .replace(/<reasoning\b[\s\S]*?<\/reasoning\b\s*>?/gi, ' ')
    // 残留的开标签 / 孤立闭合标签：只吃标签本身，绝不能把后面正文一起吞掉
    .replace(/<\/?think(?:ing)?\b[^>]{0,80}>?/gi, ' ')
    .replace(/<\/?reasoning\b[^>]{0,80}>?/gi, ' ')
    .replace(/\[reasoning unavailable\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 去掉助手开场白那种「好的/我看看/已经…」，取第一句有信息量的话 */
function firstMeaningful(text, limit = 64) {
  const flat = stripDrafts(text)
  if (!flat) return ''
  const cut = flat.length > limit ? flat.slice(0, limit) + '…' : flat
  return cut
}

/** 三轮组字符集，用来判断两条是不是在说同一件事 */
function triGrams(text) {
  const flat = String(text || '').replace(/[\s，。！？、,.!?：:；;""''（）()\[\]【】]/g, '')
  const set = new Set()
  for (let i = 0; i + 3 <= flat.length; i++) set.add(flat.slice(i, i + 3))
  return set
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let hit = 0
  for (const item of a) if (b.has(item)) hit += 1
  return hit / (a.size + b.size - hit)
}

const NOISE = /^(在|嗯|好|收到|哦|ok|OK|行|可以|对|是|嗯嗯|好的|知道了|在的)[。！？!.…]*$/

/** 一条原子值不值得进日结 */
export function worth(atom) {
  if (!atom) return false
  if (atom.forgotten) return false
  if (atom.level > 0) return Boolean(atom.text && atom.text !== '…')
  if (atom.kind === 'diary' || atom.kind === 'person' || atom.kind === 'promise') return true
  if (atom.kind === 'exchange') return true
  if (atom.kind === 'memory' || atom.kind === 'recap' || atom.kind === 'knowledge') return true
  if (atom.kind !== 'episode') return false
  const { said } = splitEpisode(atom.text)
  const body = said || String(atom.title || '')
  if (body.length < 6) return false
  if (NOISE.test(body.trim())) return false
  // 只有「桌面助手回答」没有主人说话的（早安/待命那种）不算内容
  if (!said && String(atom.text || '').length < 60) return false
  return true
}

/** 把一条原子压成一行 */
function lineOf(atom, { detail = 44 } = {}) {
  const at = Number(atom.createdAt) || 0
  const when = at ? hmOf(at) : '--:--'
  if (atom.level > 0) {
    return '- ' + when + ' 〔' + atom.levelName + '〕' + firstMeaningful(atom.text, detail)
  }
  if (atom.kind === 'diary') {
    const body = String(atom.text || atom.gist || '').replace(/\s+/g, ' ').trim()
    return '- ' + when + ' 〔日记〕' + firstMeaningful(body, Math.max(detail, 80))
  }
  if (atom.kind === 'person') {
    return '- ' + when + ' 〔人物·' + String(atom.title || '') + '〕' + firstMeaningful(atom.impression || atom.gist, detail)
  }
  if (atom.kind === 'exchange') {
    return '- ' + when + ' 〔对账〕' + firstMeaningful(atom.title || atom.gist, detail)
  }
  if (atom.kind === 'promise') {
    return '- ' + when + ' 〔答应过〕' + firstMeaningful(atom.title || atom.gist, detail)
  }
  if (atom.kind === 'memory' || atom.kind === 'recap') {
    return '- ' + when + ' 〔' + (atom.kind === 'recap' ? '回忆' : '知识') + '〕' + firstMeaningful(atom.title || atom.gist, detail)
  }
  const { said, reply, saidBy } = splitEpisode(atom.text)
  const mine = SINGLE_IDENTITY
  if (said) {
    const head = (saidBy || '主人') + '：' + firstMeaningful(said, detail)
    const tail = reply ? ' → ' + mine + '：' + firstMeaningful(reply, Math.round(detail * 0.8)) : ''
    return '- ' + when + ' ' + head + tail
  }
  // 只有回答没有问句的老记录：直接用回答的第一句，不挂「我回答：」这种废话
  return '- ' + when + ' ' + mine + '：' + firstMeaningful(reply || atom.title, detail)
}

/**
 * 一天的原子（本地时区）。给 viewer 时按会话级可见性过滤。
 *
 * 普通入口不展示旧日档案；只有专门的旧档入口显式传 includeArchive。
 */
export function atomsOfDay(key, scope = 'self', now = Date.now(), viewer = null, { includeArchive = false } = {}) {
  if (!validDay(key)) return []
  const from = dayStart(key)
  return atomsBetween(from, from + DAY, scope, now, viewer, { includeArchive })
}

/** 任意时间窗内的原子，按时间正序。给「后来办完了没有」这类跨天核对用。 */
export function atomsBetween(from, to, scope = 'self', now = Date.now(), viewer = null, { includeArchive = false } = {}) {
  return listAtoms()
    .filter((atom) => {
      const at = Number(atom.createdAt) || 0
      return at >= from && at < to && allows(atom, viewer, scope)
    })
    .map((atom) => modelMemory(atom, now, { includeArchive }))
    .filter(Boolean)
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
}

/**
 * 挑重点：按重要度排序，去掉跟已选内容重复的，最后按时间还原顺序。
 * @returns {Array} 选中的原子
 */
export function pickHighlights(atoms, limit) {
  const pool = atoms.filter(worth).map((atom) => ({
    atom,
    importance: Number(atom.importance) || (atom.kind === 'diary' ? 0.9 : 0.5),
  }))
  pool.sort((a, b) => {
    const kindBoost = (x) => (x.atom.kind === 'diary' ? 0.25 : x.atom.kind === 'promise' ? 0.2 : 0)
    return b.importance + kindBoost(b) - (a.importance + kindBoost(a))
  })
  const kept = []
  const grams = []
  for (const item of pool) {
    if (kept.length >= limit) break
    const g = triGrams(String(item.atom.title || '') + ' ' + String(item.atom.gist || item.atom.text || '').slice(0, 60))
    if (grams.some((prev) => jaccard(prev, g) > 0.55)) continue
    kept.push(item.atom)
    grams.push(g)
  }
  return kept.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
}

/**
 * L1：某天的完整日结（落盘）。
 * @param {string} key YYYY-MM-DD
 * @returns {{key:string, text:string, atoms:number, kept:number}}
 */
export function buildDayDigest(key, { limit = 40, detail = 60, scope = 'self', viewer = null, now = Date.now(), includeArchive = false } = {}) {
  const atoms = atomsOfDay(key, scope, now, viewer, { includeArchive })
  const picked = pickHighlights(atoms, limit)
  const at = dayStart(key)
  const label = key + ' ' + WEEK[new Date(at).getDay()]
  const head = '## ' + label + '（' + atoms.length + ' 条记事）'
  const lines = picked.map((atom) => lineOf(atom, { detail }))
  const text = head + '\n' + (lines.length ? lines.join('\n') : '- （这天没有值得记的事）')
  return { key, text, atoms: atoms.length, kept: picked.length }
}

/* ───────────────────────── 完整日结（四段结构化） ─────────────────────────
 *
 * 和上面 buildDayDigest（清单式，memory_days 的逐年浏览用）不同：
 * 这里产出的是「新会话头三天要读的那一份」，四段固定结构，可以整段进提示词，
 * 也可以单独打开看。两条路线共用同一个 atomsOfDay，区别只在怎么组织。
 *
 * 硬约束：
 *   - 无记录 → status 'empty'，不编内容；生成异常 → status 'error'，两者不能混。
 *   - 幂等：同一 (scope, chatKey, day) 只要源没变，就不重写文件，返回同样的文本。
 *   - 只读授权视图：viewer 走的是同一套 visibleTo，不额外放行。
 */

// v3：分段规则从「关键词猜」换成「先判有没有收尾」，正文一变就得升版本，
// 否则老文件会被当成「已生成」永远不再更新。
const FULL_DIGEST_VERSION = 6
// 预算按「字」算，不是按条。一天 37 条记事压不进 1200 字，就必须真的压——
// 目标 800～1200 字，三天合计才塞得进一次注入。
const DIGEST_BUDGET = 1150
const DIGEST_MIN = 600
const SECTION_CAP = { events: 560, decisions: 340, open: 320, knowledge: 280 }
const SECTION_MAX = { events: 8, decisions: 5, open: 5, knowledge: 5 }
const SECTION_TITLE = { events: '发生的事', decisions: '决定与约定', open: '未完事项', knowledge: '可沉淀的知识' }

/** 归属目录名：桌面 / 某个聊天，互不覆盖 */
function scopeFolder(scope, viewer) {
  return identityKey(scope, viewer)
}

function oneLine(text, limit) {
  const flat = stripDrafts(String(text ?? '').replace(/\s+/g, ' ').trim())
  if (!flat) return ''
  return flat.length > limit ? flat.slice(0, limit) + '…' : flat
}

// 刻意保守：只认明确的说法，宁可漏进「发生的事」，也不要把闲聊硬判成待办。
const KEEP_TODO = /(待办|还没|尚未|回头|晚点|下次|剩下|未完成|待确认|记得|别忘|回头再|还剩|还有多少|没做完|没做|待定)/
const KEEP_DECISION = /(说好|约定|定了|确定|决定|以后都|改成|就按|同意的|批准|那就|就这样|先做|开始做|继续做|不用做|别做|取消|保留)/
// 已经收尾的说法：主人自己说「算了/不搞了」或者助手说「都清完了/都做完了」。
// 这类必须先从「未完」里摘出去，否则每天都会把办完的事重新挂回待办。
const CLOSED_TODO = /^(好|好了|行|可以|没事|嗯)?[，,]?(那)?(就先|先)?(不搞|不算|不管|暂停|不用)了?|已经(做完|完成|搞定|修好|解决|生效|好了)/
const CLOSED_REPLY = /(全部做完了|都做完了|已经生效|已经修好|已经解决|都清了|0 张 open|清完了|没有 open|不需要再|不用再|已处置|处置完|无需再|已经补上|已经接上|已经跑通)/

/**
 * 后面几天（最多七天）里有没有「这件事已经办完」的证据。
 * 只用于给「未完事项」标注状态，不改变条目本身——删掉反而是伪造历史。
 * 跨天查是因为「还没做完」多半在当天说的，办完却常常是第二天。
 */
function closedLater(saidText, after, { scope, viewer, now }) {
  const grams = triGrams(saidText)
  if (grams.size < 6) return ''
  let later
  try {
    later = atomsBetween(after + 1, after + 7 * DAY, scope, now, viewer)
  } catch {
    return ''
  }
  const hit = later.find((atom) => {
    if (atom.kind !== 'episode') return false
    const { said, reply } = splitEpisode(atom.text)
    if (!CLOSED_REPLY.test(String(reply || '').slice(0, 160))) return false
    return jaccard(grams, triGrams(String(said || atom.title || ''))) > 0.5
  })
  return hit ? dayKeyOf(Number(hit.createdAt)) : ''
}

/**
 * 一句「还没做完」的问法：主人问的是进度，不是某件事本身。
 * 回答里如果还有「还剩/剩下/还有」，才算真的还挂着；否则这件事已经收尾。
 */
const ASK_REMAINING = /(还剩|还有多少|剩下|没做完|还有什么没)/

/** 四段归类：发生的事 / 决定与约定 / 未完事项 / 可沉淀的知识 */
export function classifyForDigest(atom) {
  const kind = String(atom.kind || '')
  if (kind === 'promise') return 'decisions'
  if (kind === 'knowledge' || kind === 'memory' || kind === 'recap') return 'knowledge'
  if (kind === 'person' || kind === 'exchange') return 'events'
  if (kind === 'episode') {
    const { said, reply } = splitEpisode(atom.text)
    const saidText = String(said || atom.title || '')
    const replyHead = String(reply || '').slice(0, 120)
    // 顺序要紧：先摘出已收尾的，再判待办。反过来就会把「好了，算了」判成待办。
    if (CLOSED_TODO.test(saidText) || CLOSED_REPLY.test(replyHead)) return 'events'
    if (ASK_REMAINING.test(saidText)) return /(还剩|剩下|还有)/.test(replyHead) ? 'open' : 'events'
    if (KEEP_TODO.test(saidText)) return 'open'
    // 「记得…吧 / 之前说过…」是在追问旧事，多半是没落实的那件，归未完
    if (/(记得|还记得|说过什么|之前说|上次说|是不是说过)/.test(saidText)) return 'open'
    if (KEEP_DECISION.test(saidText)) return 'decisions'
    return 'events'
  }
  const text = String(atom.text || atom.gist || '')
  if (KEEP_TODO.test(text)) return 'open'
  if (KEEP_DECISION.test(text)) return 'decisions'
  return 'events'
}

/**
 * 一条原子压成一行。
 * 日结不是逐字存档——原文都在 raw/ 和 journal/ 里，这里只留骨架。
 */
export function digestLine(atom, detail = 70) {
  const at = Number(atom.createdAt) || 0
  const when = at ? hmOf(at) : '--:--'
  const kind = String(atom.kind || '')
  if (kind === 'diary') return '- ' + when + ' 〔日记〕' + oneLine(atom.text || atom.gist, detail * 2)
  if (kind === 'person') return '- ' + when + ' 〔人物·' + oneLine(atom.title, 16) + '〕' + oneLine(atom.impression || atom.gist, detail)
  if (kind === 'promise' || kind === 'knowledge' || kind === 'memory' || kind === 'recap') {
    return '- ' + when + ' ' + oneLine(atom.title || atom.gist, detail + 20)
  }
  if (kind === 'exchange') return '- ' + when + ' 〔对账〕' + oneLine(atom.title || atom.gist, detail)
  if (atom.level > 0) return '- ' + when + ' 〔' + atom.levelName + '〕' + oneLine(atom.text, detail)
  const { said, reply, saidBy } = splitEpisode(atom.text)
  const mine = SINGLE_IDENTITY
  if (!said) return '- ' + when + ' ' + mine + '：' + oneLine(reply || atom.title, detail)
  // 两头都留一点：只说「主人：…」看不出结果，只说「桌面助手：…」看不出在答什么。
  // 老记录的正文常常已经带了「主人：」，再补一个前缀会变成「主人：主人：…」
  const bare = said.replace(barePrefix, '')
  const head = (saidBy || '主人') + '：' + oneLine(bare || said, Math.round(detail * 0.6))
  const tail = reply ? ' → ' + mine + '：' + oneLine(reply, Math.round(detail * 0.7)) : ''
  return '- ' + when + ' ' + head + tail
}

/**
 * 四段正文。返回的是「内容」而不是「文件」，落盘由 ensureDayDigest 负责。
 * @returns {{status:'ok'|'empty', text:string, atoms:number, kept:number, sections:object}}
 */
export function buildFullDayDigest(key, { scope = 'self', viewer = null, now = Date.now(), includeArchive = false } = {}) {
  const atoms = atomsOfDay(key, scope, now, viewer, { includeArchive })
  const at = dayStart(key)
  const week = WEEK[new Date(at).getDay()]
  if (!atoms.length) {
    return { status: 'empty', text: '', atoms: 0, kept: 0, key, sections: {} }
  }
  // 候选先按时间排好，再在段内合并「同一天又问了一遍」的同一件事，
  // 最后靠预算砍。合并发生在归类之后：同一句话在「未完」和「发生」里不该各留一条。
  const buckets = { events: [], decisions: [], open: [], knowledge: [] }
  for (const atom of atoms.filter(worth)) {
    buckets[classifyForDigest(atom)].push(atom)
  }
  let merged = 0
  for (const list of Object.values(buckets)) list.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
  const mergedBuckets = { events: [], decisions: [], open: [], knowledge: [] }
  for (const section of Object.keys(buckets)) {
    const grams = []
    for (const atom of buckets[section]) {
      // 标题 + 正文开头当指纹：只比「谁在问什么」，不比回答，免得把同一件事的两次进展也吞掉。
      const g = triGrams(String(atom.title || '') + ' ' + String(atom.text || '').slice(0, 80))
      const hit = grams.findIndex((prev) => jaccard(prev, g) > 0.55)
      if (hit >= 0) {
        mergedBuckets[section][hit].repeat += 1
        merged += 1
        continue
      }
      mergedBuckets[section].push({ atom, repeat: 1 })
      grams.push(g)
    }
  }

  const head = '## ' + key + ' ' + week + '（' + atoms.length + ' 条记事）'
  const foot = '> 完整日结 · ' + key + '，按授权范围生成；逐条看用 memory_days ' + key + '，搜关键词用 memory_recall。'
  const lines = []
  let kept = 0
  let used = head.length + foot.length
  const counts = { events: 0, decisions: 0, open: 0, knowledge: 0 }

  // 顺序固定：先决定、再未完、再发生、最后知识——预算不够时先保「能指导接下来动作」的。
  let dropped = 0
  for (const section of ['decisions', 'open', 'events', 'knowledge']) {
    const pool = mergedBuckets[section]
    if (!pool.length) continue
    const room = Math.min(SECTION_CAP[section], DIGEST_BUDGET - used)
    if (room < 60) { dropped += pool.length; continue }
    const chosen = []
    let inner = 0
    for (const item of pool) {
      if (chosen.length >= SECTION_MAX[section]) { dropped += 1; continue }
      // 预算越紧，单行越短，宁可多留一件事也不让一条占满。
      const detail = inner + 120 > room ? 45 : 70
      let suffix = item.repeat > 1 ? '（同话题又提了 ' + (item.repeat - 1) + ' 次）' : ''
      // 「未完事项」里后来已经办完的，就地标一句，别让新会话把它当成还挂着。
      if (section === 'open') {
        const { said } = splitEpisode(item.atom.text)
        const done = closedLater(String(said || item.atom.title || ''), Number(item.atom.createdAt) || 0, { scope, viewer, now })
        if (done) suffix += '（后来在 ' + done + ' 已办完）'
      }
      const line = digestLine(item.atom, detail) + suffix
      if (inner + line.length > room) { dropped += 1; continue }
      chosen.push(line)
      inner += line.length + 1
      // 被合并掉的那些也算「没进日结」的条目，页脚如实报数。
      dropped += item.repeat - 1
    }
    if (!chosen.length) continue
    lines.push('### ' + SECTION_TITLE[section], ...chosen, '')
    kept += chosen.length
    counts[section] = chosen.length
    used += inner + SECTION_TITLE[section].length + 6
  }

  // 一天只有几行也别硬凑字数：短就是短，比编内容强。
  const note = dropped
    ? ['', '> 这天还有 ' + dropped + ' 条没进日结（同话题合并或超预算）；索引里全在，用 memory_days ' + key + ' 看清单。']
    : []
  const body = [head, '', ...lines, ...note, foot].join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { status: 'ok', key, atoms: atoms.length, kept, merged, dropped, sections: counts, text: body, short: body.length < DIGEST_MIN }
}

/**
 * L1 完整日结：幂等落盘 + 读回。
 *
 * 「幂等」不是「跑过一次就永不再跑」——源变了（新记忆进来、补标、收回授权）
 * 必须能重算。判据是正文指纹：一致就不碰文件，省 IO，也不让 mtime 每轮都变。
 *
 * @returns {{status:'ok'|'empty'|'error', key, scope, file, text, atoms, kept, cached, error?}}
 */
export function ensureDayDigest(key, { scope = 'self', viewer = null, now = Date.now(), rewrite = false, includeArchive = false } = {}) {
  const base = { key: String(key), scope: String(scope), file: '', text: '', atoms: 0, kept: 0, cached: false }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base.key) || !['self', 'her'].includes(base.scope)) {
    return { ...base, status: 'error', error: 'invalid key or scope' }
  }
  // 2026-02-31 这种会被 new Date 悄悄滚到 3 月，必须回读确认，否则会写出一份错日期的日结。
  if (dayKeyOf(dayStart(base.key)) !== base.key) return { ...base, status: 'error', error: 'invalid date' }
  if (!validViewer(base.scope, viewer)) return { ...base, status: 'error', error: 'viewer required' }
  let built
  try {
    built = buildFullDayDigest(base.key, { scope: base.scope, viewer, now, includeArchive })
  } catch (error) {
    return { ...base, status: 'error', error: String(error?.message ?? error) }
  }
  const folder = join(DIGEST_DIR, scopeFolder(base.scope, viewer))
  const file = join(folder, base.key + '.md')
  const result = { ...base, file, atoms: built.atoms, kept: built.kept, merged: built.merged ?? 0, dropped: built.dropped ?? 0, sections: built.sections ?? {} }
  const fingerprint = createHash('sha256').update(String(built.text)).digest('hex').slice(0, 16)
  const marker = '<!-- source:' + fingerprint + ' v' + FULL_DIGEST_VERSION + ' -->'
  const body = built.text + '\n\n' + marker + '\n'
  try {
    if (built.status === 'empty') {
      const old = existsSync(file) ? readFileSync(file, 'utf8') : ''
      if (old === marker + '\n') return { ...result, status: 'empty', text: '', cached: true }
      mkdirSync(folder, { recursive: true })
      const tmp = file + '.' + process.pid + '.tmp'
      writeFileSync(tmp, marker + '\n', 'utf8')
      renameSync(tmp, file)
      return { ...result, status: 'empty', text: '', cached: false }
    }
    if (!rewrite && existsSync(file)) {
      if (readFileSync(file, 'utf8').includes(marker)) return { ...result, status: 'ok', text: built.text, cached: true }
    }
    mkdirSync(folder, { recursive: true })
    // 先写临时文件再改名：中途断电不会留下半篇被当成完整日结读。
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, body, 'utf8')
    renameSync(tmp, file)
    return { ...result, status: 'ok', text: built.text, cached: false }
  } catch (error) {
    return { ...result, status: 'error', error: String(error?.message ?? error) }
  }
}

/** 读已落盘的完整日结（不重新生成）。没文件返回 null。 */
export function readDayDigest(key, { scope = 'self', viewer = null } = {}) {
  if (!validDay(key) || !validViewer(scope, viewer)) return null
  const now = arguments[1]?.now ?? Date.now()
  const built = buildFullDayDigest(key, { scope, viewer, now })
  if (built.status !== 'ok') return null
  const fingerprint = createHash('sha256').update(String(built.text)).digest('hex').slice(0, 16)
  const folder = join(DIGEST_DIR, scopeFolder(scope, viewer))
  const file = join(folder, String(key) + '.md')
  try {
    if (!existsSync(file)) return null
    const text = readFileSync(file, 'utf8')
    const marker = '<!-- source:' + fingerprint + ' v' + FULL_DIGEST_VERSION + ' -->'
    if (!text.endsWith('\n\n' + marker + '\n')) return null
    return text.replace(/\n*<!-- source:[^>]*-->\n?$/, '').trim()
  } catch {
    return null
  }
}

/**
 * L1 落盘 + 读缓存（清单式，memory_days 浏览用）
 * 注意：它写的是「按重要度挑几十条」的旧格式，和 ensureDayDigest 的四段完整日结
 * **不是同一个文件**。完整日结走 digest/<scope>/<day>.md，这里为了不覆盖它，
 * 改用 digest/<scope>/<day>.list.md。
 */
export function writeDayDigest(key, { limit = 40, detail = 60, scope = 'self', viewer = null, now = Date.now() } = {}) {
  try {
    if (!validViewer(scope, viewer)) throw new Error('viewer required')
    if (!validDay(key)) throw new Error('invalid date')
    const built = buildDayDigest(key, { limit, detail, scope, viewer, now })
    const folder = join(DIGEST_DIR, 'lists', identityKey(scope, viewer))
    mkdirSync(folder, { recursive: true })
    const file = join(folder, String(key) + '.json')
    writeFileSync(file, JSON.stringify({ key, scope, ...built }))
    return built
  } catch (error) {
    return { key, text: '', atoms: 0, kept: 0, error: String(error?.message ?? error) }
  }
}

/* ───────────────────── 今日交接（换班当天上午已发生的部分） ─────────────────────
 *
 * 为什么不用桥接那份 qq-day-handoff：它是 bridge 的私有状态（sessions.json 里的
 * dayRollup），跨包引内部结构等于把两个插件的升级绑死。这里用同一份原子源现算，
 * 效果一样（今天到此刻的尾段），而且天然带授权过滤。
 *
 * 按字节算上限：交接要进提示词，中文一个字 3 字节，800 字节≈260 字。
 */
const HANDOFF_BYTES = 800
const byteLen = (text) => Buffer.byteLength(String(text), 'utf8')

export function buildTodayHandoff({ scope = 'self', viewer = null, now = Date.now(), maxBytes = HANDOFF_BYTES, track = () => {} } = {}) {
  const key = dayKeyOf(now)
  const atoms = atomsOfDay(key, scope, now, viewer)
  if (!atoms.length) return ''
  for (const atom of atoms) track(atom)
  const usable = atoms.filter(worth)
  if (!usable.length) return ''
  const head = '今天到此刻（' + key + '）还发生了这些：'
  const room = maxBytes - byteLen(head) - 8
  if (room < 80) return ''
  // 从最新往回装：交接的意义是「接上刚才」，不是「从头讲一遍」。
  const picked = []
  let used = 0
  for (let i = usable.length - 1; i >= 0; i--) {
    const line = digestLine(usable[i], 48)
    const cost = byteLen(line) + 1
    if (used + cost > room) break
    picked.unshift(line)
    used += cost
  }
  if (!picked.length) return ''
  // 装不下全部就在开头标一下：下面是从中间截的，别当成完整一天。
  const tailed = picked.length < usable.length
  const body = (tailed ? '…（前面还有 ' + (usable.length - picked.length) + ' 条，用 memory_days ' + key + ' 看全）\n' : '') + picked.join('\n')
  return head + '\n' + body
}

/**
 * L2：新建会话时注入的「前三天完整日结 + 今日交接」。
 *
 * 和旧的 buildSessionDigest 的区别在**内容来源**：那边是从原子里现挑十几条，
 * 这边读的是 ensureDayDigest 落盘的完整日结——同一份材料，只压一次，
 * 看过的人和注入的人看到的是同一段话，不会出现「日结说 A、快照说 B」。
 *
 * 幂等仍然靠外层 sessionSnapshot：同会话同日恒定字符串。
 */
/**
 * 首轮注入的预算。
 *
 * 这个数不是随手定的：一天的完整日结按规格是 800–1200 字，三天最多 3600，
 * 加上抬头和今天的交接（约 400–800 字），要 4400 左右才装得下「三天全文」。
 * 旧值 3400 是按「每天 1000 字以内」算的，日结一分段就必然砍掉一天的最后几段，
 * 于是每次开场都写着「已降级」——预算和执行口径对不上，等于白设。
 */
const SNAPSHOT_BUDGET = 4800

export function buildThreeDayDigest({ scope = 'self', viewer = null, now = Date.now(), days = 3, budget = SNAPSHOT_BUDGET, track = () => {} } = {}) {
  const todayKey = dayKeyOf(now)
  const blocks = []
  let degraded = false
  for (let back = days; back >= 1; back--) {
    const key = dayKeyOf(now - back * DAY)
    const atoms = atomsOfDay(key, scope, now, viewer)
    for (const atom of atoms) track(atom)
    if (!atoms.length) {
      blocks.push({ key, back, text: '', atoms: 0 })
      continue
    }
    const built = ensureDayDigest(key, { scope, viewer, now })
    if (built.status !== 'ok') {
      // 生成失败不能伪装成「这天没记录」——如实说，让人知道该去看日志。
      blocks.push({
        key, back, atoms: atoms.length, failed: true,
        text: '## x\n（这天的日结没生成成功：' + (built.error || built.status) + '。原话没丢，用 memory_days ' + key + ' 直接看。）',
      })
      continue
    }
    blocks.push({ key, back, text: built.text, atoms: atoms.length })
  }
  const handoff = buildTodayHandoff({ scope, viewer, now, track })
  const withContent = blocks.filter((b) => b.text || b.failed)
  if (!withContent.length && !handoff) return ''

  const head = '【前三天 · 完整日结】\n'
    + '下面是最近三个完整自然日的日结，按天压过，不是全文。细节用 memory_days <日期> 取清单、'
    + 'memory_recall 搜关键词、memory_read 读单条。别因为这里没写就当没发生过。'
  const out = []
  let total = head.length
  for (const block of blocks) {
    if (!block.text) continue
    const title = '### ' + (block.back === 1 ? '昨天' : block.back + ' 天前') + '（' + block.key + '，' + block.atoms + ' 条记事）'
    // 去掉日结自己的标题行和页脚，段内小标题降一级：快照里只该有一套层级。
    const body = block.text.split('\n')
      .filter((line) => !line.startsWith('## ') && !line.startsWith('> '))
      .map((line) => (line.startsWith('### ') ? '#' + line : line))
      .join('\n')
      .trim()
    if (!body) continue
    let blockText = title + '\n' + body
    // 整段超预算时按行砍，砍过就明确标注，不许截断还叫完整。
    const room = budget - total - (handoff ? handoff.length + 2 : 0)
    if (blockText.length > room) {
      degraded = true
      const keep = Math.max(200, room)
      const cut = blockText.slice(0, keep)
      const lastNl = cut.lastIndexOf('\n')
      blockText = (lastNl > 100 ? cut.slice(0, lastNl) : cut)
        + '\n…（这一天超出注入预算，已压缩；用 memory_days ' + block.key + ' 看全文）'
    }
    out.push(blockText)
    total += blockText.length + 2
  }
  const tail = handoff ? '\n' + handoff : ''
  return head + '\n' + out.join('\n\n') + tail + '\n【快照结束】共 ' + (total + tail.length) + ' 字' + (degraded ? '（已降级）' : '')
}

/**
 * L2：新建会话时注入的「前三天」旧版（原子现挑）。
 * 保留给还在用旧口径的调用方；新会话快照走 buildThreeDayDigest。
 */
/**
 * 每天挑十几条、每条 45 字左右，三天合计控制在 3400 字以内。
 * 默认不含今天——今天的近况由 seaText 那份短段负责，免得两边重复。
 * @param {{perDay?:number, budget?:number, includeToday?:boolean, todayLimit?:number}} options
 */
export function buildSessionDigest({ perDay = 15, budget = 3400, includeToday = false, todayLimit = 6, scope = 'self', now = Date.now(), track = () => {}, viewer = null } = {}) {
  const todayKey = dayKeyOf(now)
  const sections = []
  const from = includeToday ? 3 : 3
  const to = includeToday ? 0 : 1
  for (let back = from; back >= to; back--) {
    const key = dayKeyOf(now - back * DAY)
    const atoms = atomsOfDay(key, scope, now, viewer)
    if (!atoms.length) continue
    const isToday = key === todayKey
    const picked = pickHighlights(atoms, isToday ? todayLimit : perDay)
    const label = isToday
      ? '今天（' + key + '，截至现在）'
      : back === 1 ? '昨天（' + key + '）' : back + ' 天前（' + key + '）'
    const lines = picked.map((atom) => lineOf(atom, { detail: isToday ? 40 : 45 }))
    if (!lines.length) continue
    sections.push({ key, isToday, label, atoms, picked, lines })
  }
  if (!sections.length) return ''
  // 先写今天以外，超预算就从最早那天开始砍
  const head = '【前三天 · 记忆快照】\n'
    + '这是按天压过的骨架，不是全文。细节用 memory_recall 搜、或 memory_days 取某一天的完整日结、'
    + 'memory_read 读取单条当前保留的内容。别因为这里没写就当没发生过。'
  let total = 0
  const out = []
  for (const section of sections) {
    const block = '### ' + section.label + '（共 ' + section.atoms.length + ' 条记事，这里挑 ' + section.lines.length + ' 条）\n'
      + section.lines.join('\n')
    const room = budget - total
    if (block.length > room && room < 200) continue
    for (const atom of section.atoms) track(atom, true)
    for (const atom of section.picked) track(atom)
    if (block.length > room) {
      out.push(block.slice(0, room) + '\n…（这天还有更多，用 memory_days ' + section.key + ' 取全）')
      total += room
      break
    }
    out.push(block)
    total += block.length
  }
  if (!out.length) return ''
  // 更早的日子：不展开内容，只列日期 + 条数，让模型知道「还有多少没写进来」，
  // 想细看就 memory_days。一段不超过 300 字，换来的是「记忆没断档」的踏实感。
  const earliest = sections.reduce((min, s) => (s.key < min ? s.key : min), sections[0].key)
  const older = listDigestDays(30, scope, now, viewer)
    .filter((key) => key < earliest)
    .slice(0, 10)
    .map((key) => {
      const atoms = atomsOfDay(key, scope, now, viewer)
      for (const atom of atoms) track(atom, true)
      return key.slice(5) + '（' + atoms.length + ' 条）'
    })
  const tail = older.length
    ? '\n【更早】这些天也存着，只是没写进来：' + older.join('、') + '。要就看 memory_days <日期>。'
    : ''
  return head + '\n' + out.join('\n\n') + tail + '\n【快照结束】共 ' + total + ' 字'
}

/**
 * L2 注入用：同一会话同一天返回**同一个字符串**。
 *
 * 这一点很关键——DSH 的 runtime-context 投影只在文本变化时才追加一条 user/message
 * （dsh-agent-loop RuntimeContextProjection.project 里 `if (this.retained?.text === snapshot) return`）。
 * 所以只要我们在一个会话里给出恒定文本，就天然「只注入一次」，之后每轮零成本；
 * 跨天文本变一次，才会重新注入一次。
 */
const SNAPSHOT_CACHE = new Map()
const SNAPSHOT_KEEP = 60
const SNAPSHOT_FILE = join(ROOT, 'session-digest-scoped.json')

// 4：按创建日归属。触碰/召回本身不再使段落失效，保有等级变化仍会失效。
const CACHE_VERSION = 5

// 只比较实际进这一段的字段，普通新增、使用次数和连续保有率变化不破坏去重。
// chatKey 也进哈希：来源聊天变了（补标、纠正）就等于这段内容换了，旧缓存不能复用。
function readableNow(now, days, { scope, viewer }) {
  const from = dayStart(dayKeyOf(now - Math.max(0, Number.isInteger(days) ? days : 3) * DAY))
  const to = dayStart(dayKeyOf(now)) + DAY
  return listAtoms().filter((atom) => {
    const at = Number(atom.createdAt) || 0
    return at >= from && at < to && allows(atom, viewer, scope)
  }).map((atom) => modelMemory(atom, now)).filter(Boolean)
}

function stableProjection(atom) {
  return {
    id: atom.id, kind: atom.kind, scope: atom.scope, chatKey: atom.chatKey, createdAt: atom.createdAt,
    importance: atom.importance, level: atom.level, title: atom.title, text: atom.text, gist: atom.gist,
    impression: atom.impression, keywords: atom.keywords, pin: atom.pin,
  }
}

function cacheEntry(day, render, context, extra = {}) {
  const observed = []
  const track = (atom, countOnly = false) => {
    if (countOnly && observed.some((x) => x.id === atom.id)) return
    observed.push({ id: atom.id, countOnly: Boolean(countOnly), atom: structuredClone(atom) })
  }
  const text = String(render(track) || '')
  return { version: CACHE_VERSION, speaker: SINGLE_IDENTITY, day, text, dependencies: observed.map((dep) => ({ ...dep, atom: stableProjection(dep.atom) })), ...context, ...extra }
}

function cacheMatches(entry, day, now, viewer, rendererKey, days, context = null, extraCheck = null) {
  if (!entry || entry.version !== CACHE_VERSION || entry.speaker !== SINGLE_IDENTITY || entry.day !== day || typeof entry.text !== 'string'
    || !Array.isArray(entry.dependencies) || entry.renderer !== rendererKey || entry.days !== days
    || (context && !isDeepStrictEqual(entry.context, context))) return false
  if (entry.text && !entry.dependencies.length) return false
  if (extraCheck && !extraCheck(entry)) return false
  const current = new Map(readableNow(now, days, { scope: viewer.scope, viewer }).map((atom) => [atom.id, atom]))
  return entry.dependencies.every((dep) => {
    if (!dep || typeof dep.id !== 'string') return false
    const raw = getAtom(dep.id)
    if (!raw || !visibleTo(raw, viewer)) return false
    const latest = modelMemory(raw, now)
    const actual = current.get(dep.id)
    if (!latest || !actual || actual.level !== dep.atom?.level) return false
    return isDeepStrictEqual(stableProjection(latest), dep.atom)
  })
}

function daysOf(entry) {
  return entry?.version === CACHE_VERSION && Number.isInteger(entry.days) && entry.days >= 0 && entry.days <= 3 ? entry.days : 3
}

function loadSnapshotFile() {
  try {
    if (!existsSync(SNAPSHOT_FILE)) return {}
    const raw = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function saveSnapshotFile(map) {
  try {
    mkdirSync(ROOT, { recursive: true })
    const keys = Object.keys(map)
    const trim = keys.slice(Math.max(0, keys.length - SNAPSHOT_KEEP))
    const slim = {}
    for (const k of trim) slim[k] = map[k]
    writeFileSync(SNAPSHOT_FILE, JSON.stringify(slim), 'utf8')
  } catch {
    // 落盘失败不影响注入，内存里那份还够用
  }
}

/**
 * 同会话同一天返回同一个字符串（先查内存，再查盘）。
 * 落盘是为了 DSH 重启后同一个老会话不会突然多出一份新快照。
 */
export function sessionSnapshot(sessionId, scope, viewer = null) {
  if (!sessionId || !validViewer(scope, viewer)) return ''
  // 缓存键带 chatKey：来源聊天变了（换绑、补标）就等于这段内容换了，旧文本不能复用。
  const chat = scope === 'her' ? String(viewer?.chatKey || '') : ''
  const key = 'snapshot:' + scope + ':' + identityKey(scope, viewer) + ':' + String(sessionId)
  const now = Date.now()
  const day = dayKeyOf(now)
  const all = loadSnapshotFile()
  const disk = all[key]
  const rendererKey = 'snapshot-v' + CACHE_VERSION
  const days = daysOf(disk)
  const coverageNow = () => readableNow(now, days, { scope, viewer })
    .filter((atom) => atom.zone !== 'archive').map(stableProjection)
  const extraCheck = (entry) => Array.isArray(entry.coverage) && isDeepStrictEqual(entry.coverage, coverageNow())
  const context = { scope, day, sessionId: String(sessionId), viewer: { scope: viewer.scope, chatKey: chat } }
  const hit = SNAPSHOT_CACHE.get(key)
  if (cacheMatches(hit, day, now, viewer, rendererKey, days, context, extraCheck)) return hit.text
  const useDisk = cacheMatches(disk, day, now, viewer, rendererKey, days, context, extraCheck)
  const entry = useDisk ? disk : cacheEntry(day, (track) => buildThreeDayDigest({ scope, now, track, viewer }), { renderer: rendererKey, days }, { context, coverage: coverageNow() })
  SNAPSHOT_CACHE.delete(key)
  SNAPSHOT_CACHE.set(key, entry)
  if (SNAPSHOT_CACHE.size > SNAPSHOT_KEEP) SNAPSHOT_CACHE.delete(SNAPSHOT_CACHE.keys().next().value)
  if (!useDisk) saveSnapshotFile({ ...all, [key]: entry })
  return entry.text
}

/** 列出有日结的日期（新 → 旧），给 memory_days 用 */
export function listDigestDays(limit = 14, scope = 'self', now = Date.now(), viewer = null) {
  const keys = new Set()
  for (const atom of listAtoms()) {
    if (!allows(atom, viewer, scope)) continue
    const at = Number(atom.createdAt || 0)
    if (at && modelMemory(atom, now)) keys.add(dayKeyOf(at))
  }
  return [...keys].sort().reverse().slice(0, Math.max(1, limit))
}

/**
 * 同一会话同一天只算一次任意「动态段落」。
 *
 * 为什么连「今天的近况」也要冻住：DSH 把**所有 context 段落拼成一个字符串**再和上次比
 * （dsh-agent-loop: `runtimeContext.project(joinContextSections(sections), sections)`）。
 * 只要有一段每轮都变（近况天然每轮都在长），整串就变，于是那一大段快照会跟着被
 * 重新追加进历史——越聊越贵。冻住之后整串恒定，一个会话只注入一次。
 */
const PARA_CACHE = new Map()
const PARA_KEEP = 80
const PARA_FILE = join(ROOT, 'session-para-scoped.json')

function readParaFile() {
  try {
    if (!existsSync(PARA_FILE)) return {}
    const raw = JSON.parse(readFileSync(PARA_FILE, 'utf8'))
    return Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([, value]) => value?.version === CACHE_VERSION))
  } catch {
    return {}
  }
}

function writeParaFile(map) {
  try {
    mkdirSync(ROOT, { recursive: true })
    const keys = Object.keys(map).slice(-PARA_KEEP)
    const slim = {}
    for (const k of keys) slim[k] = map[k]
    writeFileSync(PARA_FILE, JSON.stringify(slim), 'utf8')
  } catch {
    // 落盘失败只影响重启后那一次，忽略
  }
}

export function sessionParagraph(slot, sessionId, build, viewer = null, { scope: expectedScope = null } = {}) {
  if (typeof slot !== 'string' || !slot || typeof build !== 'function' || !validViewer(viewer?.scope, viewer)
    || (expectedScope && expectedScope !== viewer.scope)) return ''
  const scope = viewer.scope
  const chat = String(viewer.chatKey || '')
  const identity = identityKey(scope, viewer)
  const key = 'paragraph:' + identity + ':' + String(slot) + ':' + String(sessionId || 'anon')
  const now = Date.now()
  const day = dayKeyOf(now)
  const all = readParaFile()
  const disk = all[key]
  const rendererKey = 'paragraph-v' + CACHE_VERSION
  const days = daysOf(disk)
  const coverageNow = () => readableNow(now, days, { scope, viewer })
    .filter((atom) => atom.zone !== 'archive').map(stableProjection)
  const extraCheck = (entry) => Array.isArray(entry.coverage) && isDeepStrictEqual(entry.coverage, coverageNow())
  const context = { viewer: { scope, chatKey: chat }, slot, sessionId: String(sessionId || 'anon'), day }
  const hit = PARA_CACHE.get(key)
  if (cacheMatches(hit, day, now, viewer, rendererKey, days, context, extraCheck)) return hit.text
  const useDisk = cacheMatches(disk, day, now, viewer, rendererKey, days, context, extraCheck)
  let entry
  try {
    entry = useDisk ? disk : cacheEntry(day, (track) => build(track, now), { renderer: rendererKey, days }, { context, coverage: coverageNow() })
  } catch {
    // 来源无法确认时，不读旧段落，也不缓存临时失败。
    return ''
  }
  PARA_CACHE.delete(key)
  PARA_CACHE.set(key, entry)
  if (PARA_CACHE.size > PARA_KEEP) PARA_CACHE.delete(PARA_CACHE.keys().next().value)
  if (!useDisk) writeParaFile({ ...all, [key]: entry })
  return entry.text
}
