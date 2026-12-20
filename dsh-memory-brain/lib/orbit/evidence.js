/**
 * 项目记忆的证据索引（第 1 关 · 旁路）。
 *
 * 只做三件事：
 *   1) 从一轮已提交的对话里，按有限规则抽出「约束 / 决策 / 进度 / 产物」；
 *   2) 每条都带来源（sessionId、turn、seq、作者），并把「用户定稿」和「助手提议」分开；
 *   3) 同一项目同一主题出现明确改口时，把旧条目记为 superseded，历史仍可查。
 *
 * 约束（与《记忆系统升级-DSH严格执行方案》第 1 关一致）：
 *   - 默认关闭：MEMORY_BRAIN_EVIDENCE 未开启时 shadowTurn 直接返回 skipped，不写盘、不参与召回；
 *   - 旁路：不改主记忆库、不改 modelMemory / rankMemories 的输出；
 *   - 只存引用与少量派生字段，不复制 raw 正文；正文一律回主库按保有等级取；
 *   - 不写宿主 Session，不重扫历史。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, getAtom } from './store.js'
import { modelMemory } from './model-memory.js'
import { scopeOfAtom, visibleTo } from './scope.js'

export const EVIDENCE_SCHEMA = 1
export const EVIDENCE_PATH = join(ROOT, 'evidence.json')
const MAX_ENTRIES = 4000

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const STOP = new Set('这个 那个 一下 我们 你们 他们 现在 之前 然后 所以 但是 因为 如果 可以 需要 已经 还是 就是 什么 怎么 哪些 这里 那里 东西 事情 时候 问题 地方 方案 内容 部分 一个 不要 必须 只能 一律 保持 按着 按照 就用 采用 改成 决定 定稿 最后 留下 做了 写完 改完 跑通 通过 修好 建议 参考 实测 确认 可用 看到 测试 文件 路径 生成 导出 截图 桌面 电脑 今天 昨天'.split(' '))
// 只在「用户原话」里算数的定稿/验收用语；助手说这些不算用户确认。
const USER_CONFIRM = /(就(按|用|要)这个|确定|定稿|定了|就这么办|可以了|没问题|都行|采用这个|按这个来|按这版)/
const USER_REJECT = /(不要|别(再|用)|取消|撤掉|去掉|删掉|不好|不行|不喜欢|算了|先不做)/
const USER_RUNTIME = /(我(已经)?(在)?(手机|电脑|桌面|QQ|app|客户端|浏览器)?(上|里)?(看到|试过|点过|听到|确认|用了|跑过)|亲自|实测(过|可用)|真的(能用|好了))/
const USER_OFFLINE = /(测试(通过|全绿|过了)|跑通|单测|离线|本地验证|单元测试)/
const USER_DONE = /(已经(改|写|做|修|加)(好|完|了)|改完了|写完了|做完了|修好了|加上了)/
const USER_PROPOSAL = /(建议|要不要|可以参考|初步|打算|准备|will|方案是|我倾向)/
const USER_CONSTRAINT = /(必须|只能|一定要|不许|禁止|别忘了|记住|一律|绝对不)/
const USER_DECISION = /(改成|改用|换成|定为|就按|采用|保留|取消|去掉|删掉|重做|固定成)/
const PLANNED = /(计划|接下来|下一步|打算|准备|待会儿|明天要|以后要|还没|尚未)/
// 产物落点：绝对路径 > 带目录的相对路径 > 光杆文件名。
// 带目录的必须先匹配，否则「lib/index.js」会被截成「index.js」，回查时定位不到。
const ARTIFACT_EXT = 'js|mjs|cjs|ts|tsx|jsx|json|md|css|scss|html|png|jpg|jpeg|pdf|docx|xlsx|pptx|sqlite|bak|yml|yaml'
const ARTIFACT_ABS = /[A-Za-z]:[\\/][^\s，。；;、"'）)]+/
const ARTIFACT_REL = new RegExp(`(?:[\\w.\\-]+[\\\\/])+[\\w.\\-]+\\.(?:${ARTIFACT_EXT})`, 'i')
const ARTIFACT_BARE = new RegExp(`[\\w.\\-]+\\.(?:${ARTIFACT_EXT})`, 'i')
// 明确改口用语：只有带这些词的新定稿才有资格替代旧定稿。
const OVERRIDE = /(改成|改用|换成|换回|改回|取代|废掉|作废|取消|不要了|去掉|删掉|重做|不再用|不做了)/

function norm(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ')
    // 同一个说法常被写成「3D / 三D / 三维」，先归一，免得同一件事搜不到。
    .replace(/[三3]\s*[dD]/g, '3d')
    .replace(/三维/g, '3d')
    .trim()
}

function hash(value) {
  return createHash('sha1').update(String(value)).digest('hex').slice(0, 12)
}

/**
 * 主题词：从原话取实词，用来判「是不是同一件事」。
 * Intl.Segmenter 对中文常把词切得太碎（蓝/白/群岛），所以先按标点切成短语，
 * 短语本身也当一个词，避免「蓝白群岛」和「蓝白」被当成两件事。
 */
export function termsOf(text) {
  const body = norm(text)
  const words = []
  for (const { segment, isWordLike } of segmenter.segment(body)) {
    if (!isWordLike) continue
    if (STOP.has(segment) || segment.length < 2) continue
    words.push(segment)
  }
  // 相邻的单字拼回短语（最多 4 个），英文/数字串保持原样。
  const glued = []
  let run = ''
  for (const { segment, isWordLike } of segmenter.segment(body)) {
    const single = isWordLike && segment.length === 1 && /^\p{Script=Han}$/u.test(segment)
    if (single) {
      run += segment
      if (run.length >= 4) { glued.push(run); run = '' }
      continue
    }
    if (run.length >= 2) glued.push(run)
    run = ''
  }
  if (run.length >= 2) glued.push(run)
  return [...new Set([...words, ...glued])].slice(0, 16)
}

/** 主题键：只做粗分桶（同主题通常同桶），真正的判定走 termOverlap。 */
export function subjectKeyOf(text) {
  const terms = termsOf(text).sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, 3)
  return terms.length ? hash(terms.sort().join('|')) : null
}

// 决策用语本身不构成「同一件事」的证据：任何两条定稿都共用「定稿/这版/就按」。
const WEAK = new Set('定稿 这版 这款 这个 那个 就按 先按 按这 按这个 定了 定了稿 我再 改回 回到 改成 换回 保留 取消 不要 别再 也行 可以了 没问题 都行 一致 照旧'.split(' '))

/**
 * 两段话是否在说同一件事。
 * 中文分词常把同一句话切出不同碎词，所以既要看共用实词，
 * 也要看两边是否出现同一个 2 字以上的汉字串（「蓝白」「群岛」）。
 * 决策用语（定稿/这版/就按）不算证据。宁可少替代，也不许把不同话题误合成一件事。
 */
export function termOverlap(a, b) {
  const clean = (list) => list.filter((term) => !WEAK.has(term))
  const left = clean(Array.isArray(a) ? a : termsOf(a))
  const right = clean(Array.isArray(b) ? b : termsOf(b))
  const rightSet = new Set(right)
  let shared = 0
  let longShared = 0
  for (const term of new Set(left)) {
    if (!rightSet.has(term)) continue
    shared += 1
    if (term.length >= 4) longShared += 1
  }
  if (shared >= 2 || longShared >= 1) return true
  // 回退：两边共有的 2 字以上汉字子串
  const han = (list) => list.filter((term) => /^\p{Script=Han}{2,}$/u.test(term))
  const leftHan = han(left)
  const rightHan = han(right)
  for (const word of leftHan) {
    for (let size = Math.min(4, word.length); size >= 2; size -= 1) {
      for (let start = 0; start + size <= word.length; start += 1) {
        const piece = word.slice(start, start + size)
        if (WEAK.has(piece)) continue
        if (rightHan.some((other) => other.includes(piece))) return true
      }
    }
  }
  return false
}

// 疑问句不是结论：问「定了吗」不等于「定了」。带问号的、带「吗/呢」收尾的一律先排除。
const QUESTION = /[？?]|(吗|呢|嘛|么|否)[。！!～~]*$/
// 「还没确定 / 不确定 / 没定」是明确的未定状态，绝不能被当成定稿。
const UNSET = /(还没|尚未|没有|不太|不确定|没|未)(确定|敲定|定稿|决定|定下来|定)/

/** 从一句用户原话判类型与状态；返回 null 表示不值得索引。 */
export function classifyUserLine(text) {
  const line = norm(text)
  if (line.length < 6 || line.length > 600) return null
  // 先排除问句：否则「地图结构已经定稿了吗？」会因为有「定稿」被判成 confirmed。
  if (QUESTION.test(line)) return null
  // 再排除「还没定」：这类句子只能算进度待验，且没有产物时会被丢弃，绝不会进「当前定稿」。
  if (UNSET.test(line)) return { kind: 'progress', status: 'pending_verification', polarity: 'neutral' }
  if (PLANNED.test(line) && !USER_CONFIRM.test(line)) return { kind: 'progress', status: 'pending_verification', polarity: 'neutral' }
  if (USER_RUNTIME.test(line)) return { kind: 'progress', status: 'runtime_verified', polarity: 'positive' }
  if (USER_OFFLINE.test(line)) return { kind: 'progress', status: 'offline_tested', polarity: 'neutral' }
  if (USER_DONE.test(line)) return { kind: 'progress', status: 'implemented', polarity: 'neutral' }
  // 一句话里同时有「不要 X」和「按 Y 定稿」时，定稿才是结论；只有单纯否定才算撤销。
  if (USER_CONFIRM.test(line)) return { kind: 'decision', status: 'confirmed', polarity: 'positive' }
  if (USER_REJECT.test(line)) {
    return { kind: 'decision', status: 'rejected', polarity: 'negative' }
  }
  if (USER_DECISION.test(line)) return { kind: 'decision', status: 'confirmed', polarity: 'positive' }
  if (USER_CONSTRAINT.test(line)) return { kind: 'constraint', status: 'confirmed', polarity: 'positive' }
  if (USER_PROPOSAL.test(line)) return { kind: 'decision', status: 'proposed', polarity: 'neutral' }
  return null
}

/** 助手只有「提议 / 进度」资格，永远不产生 confirmed 的约束或决策。 */
export function classifyAssistantLine(text) {
  const line = norm(text)
  if (line.length < 8 || line.length > 900) return null
  // 助手的问句只是提问，不构成任何状态。
  if (QUESTION.test(line)) return null
  if (USER_RUNTIME.test(line)) return null
  if (PLANNED.test(line)) return { kind: 'progress', status: 'pending_verification', polarity: 'neutral' }
  if (USER_OFFLINE.test(line)) return { kind: 'progress', status: 'offline_tested', polarity: 'neutral' }
  if (USER_PROPOSAL.test(line) || /(方案|建议|可以这样|我倾向|初步)/.test(line)) return { kind: 'decision', status: 'proposed', polarity: 'neutral' }
  return null
}

function artifactOf(text) {
  const body = String(text ?? '')
  for (const pattern of [ARTIFACT_ABS, ARTIFACT_REL, ARTIFACT_BARE]) {
    const hit = pattern.exec(body)
    if (hit) return hit[0]
  }
  return null
}

function emptyIndex(scope, projectKey) {
  return { schema: EVIDENCE_SCHEMA, scope, projectKey, entries: [], updatedAt: Date.now() }
}

function readIndex(scope, projectKey) {
  try {
    const parsed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'))
    if (parsed?.schema !== EVIDENCE_SCHEMA) return emptyIndex(scope, projectKey)
    const bucket = parsed?.buckets?.[`${scope}:${projectKey}`]
    return bucket?.entries ? { ...bucket, scope, projectKey } : emptyIndex(scope, projectKey)
  } catch {
    return emptyIndex(scope, projectKey)
  }
}

function writeIndex(index) {
  const key = `${index.scope}:${index.projectKey}`
  let all = { schema: EVIDENCE_SCHEMA, buckets: {}, updatedAt: Date.now() }
  try {
    const parsed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'))
    if (parsed?.schema === EVIDENCE_SCHEMA && parsed.buckets) all = parsed
  } catch {}
  all.buckets[key] = {
    scope: index.scope,
    projectKey: index.projectKey,
    entries: index.entries.slice(-MAX_ENTRIES),
    updatedAt: Date.now(),
  }
  all.updatedAt = Date.now()
  mkdirSync(ROOT, { recursive: true })
  const tmp = `${EVIDENCE_PATH}.${process.pid}-${hash(String(Date.now()))}.tmp`
  writeFileSync(tmp, JSON.stringify(all), { encoding: 'utf8', flag: 'wx' })
  try {
    renameSync(tmp, EVIDENCE_PATH)
  } catch (error) {
    try { unlinkSync(tmp) } catch {}
    throw error
  }
}

export function evidenceEnabled() {
  const value = String(process.env.MEMORY_BRAIN_EVIDENCE ?? '').toLowerCase()
  return value === 'on' || value === '1' || value === 'true' || value === 'shadow'
}

/**
 * 从一轮的原始缓冲里抽候选。只看原始用户原话（source.kind==='user' 已由 turn-capture 保证）
 * 和助手最终回复，不看提示词外壳。
 *
 * 两处坐标必须对得上：
 *   - 每条消息各带自己的 seq（userLines/assistantLines 与 seq 一一对应），
 *     不能把整轮拼接后统一挂最后一条——那会把「说定稿的那句」指到别的消息上；
 *   - 产物证据只认「同回合、同 callId 的成功调用」，纯文本里出现路径不算执行过。
 */
export function extractCandidates({
  sessionId, turn, scope, userLines = null, assistantLines = null,
  userText = '', assistantText = '', time, userSeq = null, assistantSeq = null, calls = [],
} = {}) {
  const out = []
  const push = (entry) => {
    if (!entry) return
    const subjectKey = subjectKeyOf(entry.text)
    if (!subjectKey) return
    if (entry.kind === 'progress' && entry.status === 'pending_verification' && !entry.artifact) return
    out.push({
      key: hash([sessionId, turn, entry.author, entry.kind, subjectKey, entry.status, entry.artifact ?? ''].join('|')),
      scope,
      sessionId: String(sessionId),
      turn: Number(turn),
      // 指不回宿主事件的条目没有资格进索引：seq 必须是真实整数。
      seq: Number.isSafeInteger(entry.seq) ? entry.seq : null,
      author: entry.author,
      kind: entry.kind,
      status: entry.status,
      polarity: entry.polarity ?? 'neutral',
      subjectKey,
      terms: termsOf(entry.text),
      artifact: entry.artifact ?? null,
      callId: entry.callId ?? null,
      artifactVerified: entry.artifactVerified === true,
      label: entry.text.slice(0, 120),
      at: Number(time) || Date.now(),
    })
  }
  // 逐句配对：有 lines 数组就逐条带自己的 seq；退化成整段文本时才用传入的单个 seq。
  const userPairs = Array.isArray(userLines) && userLines.length
    ? userLines.map((text, i) => ({ text, seq: Array.isArray(userSeq) ? userSeq[i] : userSeq }))
    : String(userText ?? '').split(/\n+/).map((text) => ({ text, seq: Array.isArray(userSeq) ? null : userSeq }))
  for (const pair of userPairs) {
    const verdict = classifyUserLine(pair.text)
    if (!verdict) continue
    push({ ...verdict, author: 'user', text: norm(pair.text), seq: pair.seq })
    break
  }
  const assistantPairs = Array.isArray(assistantLines) && assistantLines.length
    ? assistantLines.map((text, i) => ({ text, seq: Array.isArray(assistantSeq) ? assistantSeq[i] : assistantSeq }))
    : String(assistantText ?? '').split(/\n+/).map((text) => ({ text, seq: Array.isArray(assistantSeq) ? null : assistantSeq }))
  for (const pair of assistantPairs) {
    const verdict = classifyAssistantLine(pair.text)
    if (!verdict) continue
    push({ ...verdict, author: 'assistant', text: norm(pair.text), seq: pair.seq })
    break
  }
  // 产物证据：只有「调用 + 同 callId 成功结果 + 明确路径」才算真执行过。
  const verified = (Array.isArray(calls) ? calls : [])
    .filter((call) => call && call.ok === true && Number.isSafeInteger(call.seq) && call.path)
  if (verified.length) {
    const call = verified[0]
    const verdict = { kind: 'artifact', status: 'implemented', polarity: 'neutral' }
    push({
      ...verdict,
      author: 'tool',
      text: norm('写入 ' + call.path),
      seq: call.seq,
      artifact: call.path,
      callId: call.callId,
      artifactVerified: true,
    })
  }
  return out
}

/**
 * 把候选写进索引。规则：
 *   - 同一 key 幂等（重复投递、重放、重启都不重复）；
 *   - 用户的 confirmed 只有在「同主题已被用户确认过」时才会把旧的标成 superseded；
 *   - 两条有效来源冲突且没有改口用语时，两条都留着并标 conflict，不擅自挑一个。
 */
function viewerOf({ scope, viewer, sessionId } = {}) {
  if (scope !== 'self' || !viewer || typeof viewer !== 'object') return null
  if (viewer.scope !== 'self' || viewer.chatKey !== '' || viewer.relaxed || viewer.ownerView) return null
  // A desktop identity is scope + empty chat key. The session is only an
  // optional narrowing; without it, each entry is re-fetched from its own
  // authoritative source session and checked by parentOf().
  if (sessionId != null && sessionId !== '' && typeof sessionId !== 'string') return null
  if (viewer.sessionId != null && (typeof viewer.sessionId !== 'string' || !viewer.sessionId
    || sessionId && viewer.sessionId !== sessionId)) return null
  return { scope: 'self', chatKey: '', sessionId: viewer.sessionId || (typeof sessionId === 'string' && sessionId) || null }
}

/** 父原子必须属于同一桌面来源，且本轮原始事件仍对应当前主库记录。 */
function parentOf(entry, viewer) {
  try {
    if (!entry || entry.scope !== 'self' || typeof entry.sessionId !== 'string' || !entry.sessionId
      || !Number.isSafeInteger(entry.turn) || entry.turn < 0 || !viewer) return null

    if (viewer.sessionId && entry.sessionId !== viewer.sessionId || entry.sourceSession != null && entry.sourceSession !== entry.sessionId) return null
    const atom = getAtom(`ep:${entry.sessionId}:${entry.turn}`)
    if (!atom || atom.editedAt || atom.forgotten || scopeOfAtom(atom) !== 'self' || !visibleTo(atom, viewer)) return null
    if (atom.session && atom.session !== entry.sessionId) return null
    if (atom.source?.sessionId && atom.source.sessionId !== entry.sessionId) return null
    if (atom.source?.turn != null && Number(atom.source.turn) !== entry.turn) return null
    if (!atom.raw && !atom.text) return null
    return atom
  } catch { return null }
}

function sourceDigest(atom) {
  const source = atom.source && typeof atom.source === 'object' ? atom.source : {}
  return createHash('sha256').update(JSON.stringify([
    atom.id, atom.kind, atom.title, atom.text, atom.gist, atom.raw, atom.keywords,
    atom.createdAt, atom.lastUsedAt, atom.lastEffectiveUseAt, atom.eventAt, atom.uses,
    atom.forgotten, atom.editedAt, atom.scope, atom.chatKey, atom.session, source,
  ])).digest('hex')
}

/** 当前父原子必须存在、同一桌面来源且保有投影可读；编辑/删除直接影响来源有效性。 */
function currentEvidence(entry, viewer, now) {
  const atom = parentOf(entry, viewer)
  const memory = atom ? modelMemory(atom, now) : null
  const digest = atom ? sourceDigest(atom) : null
  const sourceMatches = Boolean(memory && typeof digest === 'string'
    && (entry.sourceDigest !== undefined && entry.sourceDigest !== null && entry.sourceDigest !== ''
      ? entry.sourceDigest === digest
      : (entry.sourceSession ?? entry.sessionId) === entry.sessionId
        && (entry.sourceTurn ?? entry.turn) === entry.turn
        && (atom.session ?? atom.source?.sessionId) === entry.sessionId
        && (atom.source?.turn ?? entry.turn) === entry.turn
        && typeof entry.label === 'string' && norm(atom.text).includes(norm(entry.label))))
  const readable = Boolean(memory && sourceMatches)
  const level = readable ? memory.level : -1
  const keepLabel = readable && level === 0
  return { atom, memory, digest, sourceMatches, readable, level, keepLabel }
}

export function indexCandidates(candidates, { scope, projectKey, now = Date.now(), viewer = null, sessionId = null } = {}) {
  if (!scope || !projectKey || !Array.isArray(candidates) || !candidates.length) return { added: 0, superseded: 0 }
  // viewer 必传；缺省仅可在同源候选与库逐条对照后视作桌面。带宽松标记不授身份。
  const explicitViewer = Boolean(viewer)
  const owner = viewer ? viewerOf({ scope, viewer, sessionId })
    : scope === 'self'
      ? { scope: 'self', chatKey: '', sessionId: typeof sessionId === 'string' && sessionId ? sessionId : null }
      : null
  if (!owner || (sessionId && candidates.some((c) => c.sessionId !== sessionId))) return { added: 0, superseded: 0 }
  const defaultNow = Date.now()
  const index = readIndex(scope, projectKey)
  const known = new Map(index.entries.map((entry) => [entry.key, entry]))
  let added = 0
  let superseded = 0
  for (const candidate of candidates) {
    // 同一 key 已存在就是重复投递（重放、重启、同轮再投），直接跳过；即使当前记录失效也不复活。
    if (known.has(candidate.key)) continue
    if (!Number.isSafeInteger(candidate.seq) || candidate.scope !== 'self' || !candidate.sessionId || !Number.isSafeInteger(candidate.turn)) continue
    const live = currentEvidence(candidate, explicitViewer ? owner : { ...owner, sessionId: candidate.sessionId }, Math.max(now, defaultNow))
    if (!live.readable || !live.atom || candidate.sessionId !== live.atom.session && candidate.sessionId !== (live.atom.source?.sessionId ?? candidate.sessionId)) continue
    const entry = {
      ...candidate,
      scope,
      projectKey,
      seq: candidate.seq,
      addedAt: now,
      sourceSession: live.atom.session || live.atom.source?.sessionId || candidate.sessionId,
      sourceTurn: live.atom.source?.turn ?? candidate.turn,
      sourceDigest: live.digest,
      supersedes: [],
      conflictWith: [],
    }
    const sameSource = (other) => (other.sessionId === entry.sessionId && other.turn === entry.turn)
      || (other.sourceSession === entry.sourceSession && other.sourceTurn === entry.sourceTurn)
    const decisional = entry.kind === 'decision' && entry.author === 'user'
      && (entry.status === 'confirmed' || entry.status === 'rejected')
    if (decisional) {
      const override = entry.status === 'rejected' || OVERRIDE.test(entry.label)
      for (const old of index.entries) {
        if (old.author !== 'user' || old.kind !== 'decision') continue
        if (old.status === 'superseded') continue
        if (old.status === 'confirmed' && sameSource(old)) continue
        if (!termOverlap(old.terms ?? old.label, entry.terms)) continue
        if (!override) {
          old.status = 'conflict'
          old.conflictWith = [...(old.conflictWith ?? []), entry.key]
          entry.conflictWith.push(old.key)
          entry.status = 'conflict'
          continue
        }
        old.status = 'superseded'
        old.supersededBy = entry.key
        old.supersededAt = now
        entry.supersedes.push(old.key)
        superseded += 1
      }
    }
    known.set(entry.key, entry)
    index.entries.push(entry)
    added += 1
  }
  index.updatedAt = now
  if (added || superseded) writeIndex(index)
  return { added, superseded }
}

function redactEntry(entry, now = Date.now()) {
  if (!entry.label && entry.redacted) return false
  entry.label = ''
  entry.terms = []
  entry.subjectKey = null
  entry.redacted = true
  entry.redactedAt = now
  return true
}

/** 读某个项目下的条目；正文不在这里，调用方必须带当前身份回主库核验。 */
export function readEvidence({ scope, projectKey, subjectKey = null, query = null, viewer = null, sessionId = null, now = Date.now() } = {}) {
  if (!scope || !projectKey || !viewer) return []
  const owner = viewerOf({ scope, viewer, sessionId })
  if (!owner) return []
  const index = readIndex(scope, projectKey)
  let entries = index.entries
  return entries.flatMap((entry) => {
    if (sessionId && entry.sessionId !== sessionId) return []
    const live = currentEvidence(entry, owner, now)
    // 摘要泄露才需要擦除；空白占位与待核验状态都不算可读。
    if (!live.readable && entry.label) return []
    if (subjectKey && entry.subjectKey !== subjectKey) return []
    const effective = { ...entry, label: live.keepLabel ? entry.label : '' }
    const terms = live.keepLabel ? (Array.isArray(entry.terms) ? entry.terms : termsOf(entry.label)) : []
      if (!live.readable) return []
    if (!subjectKey && query && !termOverlap(terms, query)) return []
    return [{
      ...effective,
      label: live.keepLabel ? entry.label : '',
      terms,
      sourceDigest: live.digest ?? '',
      sourceValid: live.readable,
      level: live.level,
      isCurrent: entry.status !== 'superseded' && entry.status !== 'conflict',
      readable: live.readable,
    }]
  })
}

/**
 * 把已失效或已编辑父记忆的摘录从盘上抹掉（保留引用与身份，供历史与冲突判断）。
 * 每次读取后也可执行，避免失效正文在侧索引磁盘上继续存留。
 */
export function scrubEvidence({ scope, projectKey, viewer = null, sessionId = null, now = Date.now() } = {}) {
  if (!scope || !projectKey) return { scrubbed: 0 }
  // Keep the legacy no-viewer projection desktop-only; callers handling QQ
  // or other surfaces pass their exact viewer explicitly.
  const owner = viewer ? viewerOf({ scope, viewer, sessionId })
    : scope === 'self' ? viewerOf({ scope, viewer: { scope: 'self', chatKey: '' }, sessionId }) : null
  if (!owner) return { scrubbed: 0 }
  const index = readIndex(scope, projectKey)
  let scrubbed = 0
  let changed = false
  for (const entry of index.entries) {
    if (sessionId && entry.sessionId !== sessionId) continue
    const live = currentEvidence(entry, owner, now)
    // A degraded projection (level > 0) is not permission to retain the raw
    // evidence label on disk either. Only a current, unredacted level-0 view
    // may keep it; scrub the label and search terms for every other state.
    if (!live.keepLabel && entry.label) { if (redactEntry(entry, now)) { scrubbed += 1; changed = true } }
    if (live.readable && typeof entry.sourceDigest !== 'string') {
      // 旧条目只有在完整核验后才绑定当前摘要，不因查询就当作已认证。
      if (live.keepLabel && live.memory && live.sourceMatches) {
        entry.sourceDigest = live.digest
        entry.sourceSession = live.atom.session || live.atom.source?.sessionId || entry.sessionId
        entry.sourceTurn = live.atom.source?.turn ?? entry.turn
        changed = true
      }
    }
  }
  if (changed) writeIndex(index)
  return { scrubbed }
}

/**
 * 宽松匹配：只用一个有辨识度的实词对齐（「3D」「群岛」），
 * 仅用于把「历史上有这件事、但已经不是当前定稿」找出来给人看，绝不参与当前结论。
 */
function looseMatches(entries, query) {
  const words = termsOf(query).filter((term) => term.length >= 2 && !WEAK.has(term))
  return entries.filter((entry) => {
    const terms = entry.terms ?? termsOf(entry.label)
    return words.some((word) => terms.some((term) => term.includes(word) || word.includes(term)))
  })
}

/**
 * 给查询算「有没有一条当前定稿」。只做旁路提示，不改变 rankMemories 的结果。
 * 返回 { prefer, history, gaps, matched }：
 *   prefer  = 当前有效、可直接采信的条目
 *   history = 同一件事的历史条目（已被替代或冲突），只作解释用
 *   gaps    = 证据不足，需要回查原文或直接说没有
 */
export function evidenceHint({ scope, projectKey, query, viewer = null, sessionId = null, now = Date.now() } = {}) {
  if (scope !== 'self' || projectKey && typeof projectKey !== 'string') return { prefer: [], reject: [], history: [], gaps: ['no_evidence'], matched: 0 }
  const owner = viewer ? viewerOf({ scope, viewer, sessionId }) : scope === 'self' ? viewerOf({ scope, viewer: { scope: 'self', chatKey: '' }, sessionId }) : null
  if (!owner) return { prefer: [], reject: [], history: [], gaps: ['no_evidence'], matched: 0 }
  if (!projectKey) return { prefer: [], reject: [], history: [], gaps: ['no_evidence'], matched: 0 }
  const unreadable = readIndex(scope, projectKey).entries.filter(entry =>
    (!sessionId || entry.sessionId === sessionId) && (() => { const live = currentEvidence(entry, owner, now); return !live.readable || live.level !== 0 })()).length
  const all = readEvidence({ scope, projectKey, viewer: owner, sessionId, now })
  if (!all.length) return { prefer: [], reject: [], history: [], gaps: unreadable > 0 ? ['no_subject_match', 'parent_unreadable'] : ['no_evidence'], matched: 0 }
  // 父记忆不可读的条目已被隔离；readEvidence 的标签只会来自当前未编辑且完整的父原子。
  const visible = all.filter((entry) => entry.readable && entry.level === 0 && entry.label)
  const same = visible.filter((entry) => termOverlap(entry.terms ?? entry.label, query))
  const scopeEntries = same.length ? same : looseMatches(visible, query)
  // 「已经撤销」也是当前结论，但它只能回答「还有没有」，不能当成「当前定稿」。
  const reject = scopeEntries.filter((entry) => entry.isCurrent && (entry.status === 'rejected' || entry.polarity === 'negative'))
  // 可采信 = 当前有效即可；进度类（离线通过 / 已实现）也能答，但会附带 verification_pending 提醒。
  const current = scopeEntries.filter((entry) => entry.isCurrent && entry.polarity !== 'negative')
  const history = scopeEntries.filter((entry) => !entry.isCurrent)
  const gaps = []
  if (!scopeEntries.length) gaps.push('no_subject_match')
  // 只有「命中的是定稿类条目、但全部不是当前有效」才算被替代/冲突；进度类不该背这个锅。
  const decisional = scopeEntries.filter((entry) => entry.kind === 'decision' || entry.kind === 'constraint')
  if (decisional.length && !current.length && !reject.length) gaps.push('superseded_or_conflict')
  // 只剩「撤销」时不是没证据，而是结论就是「已经没有了」——单独标出来，别和缺证据混为一谈。
  if (reject.length && !current.length) gaps.push('rejected_only')
  if (scopeEntries.some((entry) => entry.status === 'conflict')) gaps.push('conflict')
  if (scopeEntries.some((entry) => entry.kind === 'progress' && entry.status !== 'runtime_verified')) gaps.push('verification_pending')
  if (!same.length && scopeEntries.length) gaps.push('loose_only')
  // 有父记忆已经遗忘/删除时，明确报「有依据已失效」，绝不悄悄当成还有。
  if (unreadable > 0) gaps.push('parent_unreadable')
  return {
    prefer: current.map((entry) => entry.key),
    reject: reject.map((entry) => entry.key),
    history: history.map((entry) => entry.key),
    gaps,
    matched: scopeEntries.length,
  }
}

/** 召回增强开关：默认关闭；打开后只在既有结果后追加「证据状态」，不改排序。 */
export function evidenceRecallEnabled() {
  const value = String(process.env.MEMORY_BRAIN_EVIDENCE_RECALL ?? '').toLowerCase()
  return value === 'on' || value === '1' || value === 'true'
}

function readAllBuckets() {
  try {
    const parsed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'))
    if (parsed?.schema !== EVIDENCE_SCHEMA || !parsed.buckets) return []
    return Object.values(parsed.buckets).filter((bucket) => Array.isArray(bucket?.entries))
  } catch {
    return []
  }
}

/**
 * 跨项目查一遍当前归属的证据状态，给 memory_recall 追加一段说明用。
 * 只回引用与状态（不含摘录正文），并按项目分组，避免把一个项目的定稿当成另一个项目的。
 * currentProject 传入时只答当前项目：在项目 A 里提问，不该把项目 B 的定稿端上来。
 */
export function evidenceAnswer({ scope, query, currentProject = null, viewer = null, sessionId = null, urlChatKey = '', now = Date.now() } = {}) {
  if (!scope || typeof currentProject === 'string' && !currentProject || urlChatKey) return { items: [], gaps: ['no_evidence'], projects: 0 }
  // 证据桶只属于桌面；her、带聊天键或升级标记的身份一律不进入。
  const owner = viewer ? viewerOf({ scope, viewer, sessionId }) : scope === 'self' ? viewerOf({ scope, viewer: { scope: 'self', chatKey: '' }, sessionId }) : null
  if (!owner) return { items: [], gaps: ['no_evidence'], projects: 0 }
  const buckets = readAllBuckets()
    .filter((bucket) => bucket.scope === 'self' && bucket.scope === scope)
    .filter((bucket) => !currentProject || bucket.projectKey === currentProject)
  const items = []
  const gaps = new Set()
  for (const bucket of buckets) {
    const hint = evidenceHint({ scope, projectKey: bucket.projectKey, query, viewer: owner, sessionId, now })
    hint.gaps.forEach((gap) => gaps.add(gap))
    // 只从一次严格验源的投影里取，防止标签、terms 和状态来自不同快照。
    const visible = new Map(readEvidence({ scope, projectKey: bucket.projectKey, viewer: owner, sessionId, now }).map((entry) => [entry.key, entry]))
    const pick = (keys, kind) => keys.slice(0, 3).forEach((key) => {
      const entry = visible.get(key)
      if (entry) items.push({ projectKey: bucket.projectKey, kind, entry })
    })
    pick(hint.prefer, 'prefer')
    pick(hint.reject, 'reject')
    pick(hint.history, 'history')
  }
  if (!buckets.length) gaps.add('no_evidence')
  return { items, gaps: [...gaps], projects: buckets.length }
}

/** 采集侧入口：默认关闭；无 viewer 的旧调用只视为桌面。 */
export function shadowTurn({
  sessionId, turn, scope, projectKey,
  userLines = null, assistantLines = null, userText = '', assistantText = '',
  time, userSeq = null, assistantSeq = null, calls = [], viewer = null,
} = {}) {
  if (!evidenceEnabled()) return { skipped: 'disabled' }
  if (scope !== 'self') return { skipped: 'scope' }
  const owner = viewer ? viewerOf({ scope, viewer, sessionId }) : null
  if (!owner) return { skipped: 'scope' }
  try {
    const candidates = extractCandidates({
      sessionId, turn, scope, userLines, assistantLines, userText, assistantText,
      time, userSeq, assistantSeq, calls,
    })
    if (!candidates.length) return { added: 0, superseded: 0 }
    const now = Number(time) || Date.now()
    // 本轮原子当前仍可读、身份和来源正确才可索引，绝不让仅存在于原始缓冲区的内容写进侧索引。
    const alive = candidates.filter((candidate) => currentEvidence(candidate, owner, now).readable)
    try { scrubEvidence({ scope, projectKey, viewer: owner, sessionId, now }) } catch {}
    if (!alive.length) return { added: 0, superseded: 0 }
    return indexCandidates(alive, { scope, projectKey, now, viewer: owner, sessionId })
  } catch (error) {
    console.warn('[memory-brain] 证据索引写入失败：', error?.message ?? error)
    return { skipped: 'error' }
  }
}

export function evidenceExists() {
  return existsSync(EVIDENCE_PATH)
}
