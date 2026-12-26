/**
 * 项目记忆的证据索引（旁路）。
 *
 * - 从已提交的一轮里按有限规则抽取约束、决策、进度与真实工具产物；
 * - 用户原话、助手提议、未定/否决/冲突分开，只有用户明确当前定稿能成为 prefer；
 * - 每条保留消息序号、消息内 index、子句 UTF-16 offset；同一句/同一轮/跨天改口都留历史；
 * - 正文不复制，读取时回主库核验；计数和访问时间不影响摘要，内容/编辑/权限变化会使旧证据失效；
 * - 同文件写入使用 file-transaction 的短租约和校验替换，损坏的账本不拿空索引覆盖。
 */
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, getAtom } from './store.js'
import { modelMemory } from './model-memory.js'
import { scopeOfAtom, visibleTo } from './scope.js'
import { withFileLease, replaceVerified } from './file-transaction.js'

export const EVIDENCE_SCHEMA = 1
export const EVIDENCE_PATH = join(ROOT, 'evidence.json')
const MAX_ENTRIES = 4000

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const STOP = new Set('这个 那个 一下 我们 你们 他们 现在 之前 然后 所以 但是 因为 如果 可以 需要 已经 还是 就是 什么 怎么 哪些 这里 那里 东西 事情 时候 问题 地方 方案 内容 部分 一个 不要 必须 只能 一律 保持 按着 按照 就用 采用 改成 决定 定稿 最后 留下 做了 写完 改完 跑通 通过 修好 建议 参考 实测 确认 可用 看到 测试 文件 路径 生成 导出 截图 桌面 电脑 今天 昨天'.split(' '))
// 只在「用户原话」里算数的定稿/验收用语；助手说这些不算用户确认。
const USER_CONFIRM = /(就(?:按|用|要)这个|确定|定稿|定了|就这么办|可以了|没问题|都行|采用这个|按这个来|按这版|最终以|最终用|改成|改为|改用|换成|换回|改回|定为|固定成|先定)/
const USER_REJECT = /(不要|不用了?|别(?:再|用)|取消|撤掉|去掉|删掉|不好|不行|不喜欢|算了|先不做|不再用)/
const USER_RUNTIME = /(?:我(?:已经)?(?:在)?(?:手机|电脑|桌面|QQ|app|客户端|浏览器)(?:上|里)?(?:看到|试过|点过|听到|确认|用了|跑过)|我(?:已经)?(?:看到|试过|点过|听到|跑过)|亲自|实测(?:过|可用)|真的(?:能用|好了))/
const USER_OFFLINE = /(测试(通过|全绿|过了)|跑通|单测|离线|本地验证|单元测试)/
const USER_DONE = /(已经(改|写|做|修|加)(好|完|了)|改完了|写完了|做完了|修好了|加上了|已(?:经)?(?:由|经|被).{0,16}(?:复现|记录|完成|交付|实现|修好))/
const USER_PROPOSAL = /(建议|只是建议|仅供参考|可以参考|初步|打算|准备(?:要|做|先|用|改|把|开始|继续)|倾向|提议|我建议|可以考虑|也可以|方案是|先试|试试|试一下|试用|临时)/
const USER_TRIAL = /(临时|暂时|这一轮|这轮|本轮|先试|先试用|试运行|试试|试一下|试验|试用|仅这轮|只这轮)/
const USER_UNCERTAIN = /(不确定|还没(?:有)?(?:确定|敲定|定稿|决定|定下来|定|同意|采纳)|尚未(?:确定|敲定|定稿|决定|采纳)|仍未(?:定|确定|决定|敲定)|未定|待定|要不要|是否(?:要|开启|采用|保留|关闭))/
const USER_CONSTRAINT = /(必须|只能|一定要|不许|禁止|别忘了|记住|一律|绝对不|不能|不得|不可以|不准|务必|应当)/
const USER_POSITIVE_DECISION = /(改成|改为|改用|换成|换回|改回|定为|固定成|采用|采用这个|就按|按这版|保留|重做)/
// 明确项目归属的当前取值。只用于用户自己的陈述，不推测“定了吗/可以定稿吗”。
const USER_ASSIGN = /(?:(?:本|这个|该|我的)?项目|这版|这个方案|定稿色|配色|底色|主色|标题|画面).{0,16}(?:用|使用|采用|定为|改为|是)/
const PLANNED = /(计划|接下来|下一步|打算|准备|待会儿|明天要|以后要|还没|尚未)/
// 产物落点：绝对路径 > 带目录的相对路径 > 光杆文件名。
const ARTIFACT_EXT = 'js|mjs|cjs|ts|tsx|jsx|json|md|css|scss|html|png|jpg|jpeg|pdf|docx|xlsx|pptx|sqlite|bak|yml|yaml'
const ARTIFACT_ABS = /[A-Za-z]:[\\/][^\s，。；;、"'）)]+/
const ARTIFACT_REL = new RegExp(`(?:[\\w.\\-]+[\\\\/])+[\\w.\\-]+\\.(?:${ARTIFACT_EXT})`, 'i')
const ARTIFACT_BARE = new RegExp(`[\\w.\\-]+\\.(?:${ARTIFACT_EXT})`, 'i')
// 明确改口/撤回：只有带这些词的新定稿才有资格替代旧定稿。
const OVERRIDE = /(改成|改为|改用|换成|换回|改回|取代|替代|废掉|作废|取消|不要了|不要用|不用了|不再用|不做了|去掉|删掉|重做|改口|纠正|更正)/
const CORRECTION = /(不对|改口|改成|改为|换成|换回|改回|作废|取代|替代|更正|纠正)/
// Only an elliptical correction ("不对，改成蓝色") may borrow the
// previous subject. An explicitly named new subject has to match on its own.
const FIX_INTRO = /^(?:请)?(?:再)?(?:不对|改口|纠正|更正)(?:一下)?/u
const ELLIPTICAL = /^(?:(?:不对|再?(?:改口|纠正|更正)(?:一下)?|还是|现在|那就|请)[，,:：\s]*)*(?:改成|改为|换成|换回|改用|改回)/u

function norm(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ')
    .replace(/[三3]\s*[dD]/g, '3d')
    .replace(/三维/g, '3d')
    .trim()
}

function hash(value) {
  return createHash('sha1').update(String(value)).digest('hex').slice(0, 12)
}

/** 主题词：从原话取实词，用来判是不是同一件事。 */
export function termsOf(text) {
  const body = norm(text)
  const words = []
  for (const { segment, isWordLike } of segmenter.segment(body)) {
    if (!isWordLike) continue
    if (STOP.has(segment) || segment.length < 2) continue
    words.push(segment)
  }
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

/** 主题键：只做粗分桶；真正的判定走 termOverlap / subjectOverlap。 */
export function subjectKeyOf(text) {
  const terms = termsOf(text).sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, 3)
  return terms.length ? hash(terms.sort().join('|')) : null
}

const WEAK = new Set('定稿 这版 这款 这个 那个 就按 先按 按这 按这个 定了 定了稿 我再 改回 回到 改成 换回 保留 取消 不要 别再 也行 可以了 没问题 都行 一致 照旧'.split(' '))
// 用于「是不是同一个决定」的严格判断：这些词描述的是所有项目/所有决定共有的外壳。
const SUBJECT_GENERIC = new Set([...WEAK, ...'项目 全局 偏好 具体 自己 方案 决定 选择 设置 内容 东西 事情 可以 需要 现在 之前 最终 不对 改口 作废 改为 换成 保留 仍然 只是 建议 纠正 更正 目标 数值 单位 设为 改用 毫秒 秒钟 分钟 小时 个数 字节 像素'.split(' ')])
// A value, a unit and a generic word such as 目标 do not identify a field.
const VALUE_OR_UNIT = /^(?:[+-]?\d+(?:[.,]\d+)?(?:[a-z%]+)?|[μunm]?s|min|hrs?|[kmgt]?i?b|px|[kmg]?hz|fps|dpi|[kcm]?m|kg|mbps)$/iu

/** 宽松主题重叠：用于查询命中，不单独用来合并两个决定。 */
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

/**
 * 同一决定的保守判定。至少共享两个有辨识度的实词，或一个 >=4 字的实词；
 * 同一会话里带明确改口时，允许只共享一个旧取值词（如“金色”）。
 * 单纯都含“项目/定稿/界面/可以”等外壳不算同一决定。
 */
export function subjectOverlap(a, b, { allowSingle = false } = {}) {
  const clean = (list) => [...new Set(list.filter((term) => typeof term === 'string'
    && term.length >= 2 && !SUBJECT_GENERIC.has(term) && !VALUE_OR_UNIT.test(term)))]
  const left = clean(Array.isArray(a) ? a : termsOf(a))
  const right = clean(Array.isArray(b) ? b : termsOf(b))
  const rightSet = new Set(right)
  let shared = 0
  let longShared = 0
  for (const term of left) {
    if (!rightSet.has(term)) continue
    shared += 1
    if (term.length >= 4) longShared += 1
  }
  return longShared >= 1 || shared >= 2 || (allowSingle && shared >= 1)
}

// 疑问句不是结论；带问号的、带吗/呢收尾的先排除。
const QUESTION = /[？?]|(吗|呢|嘛|么|否)[。！!～~]*$/

function commaParts(text) {
  const parts = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch !== '，' && ch !== ',') continue
    if (ch === ',' && /\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '')) continue
    parts.push([start, i])
    start = i + 1
  }
  parts.push([start, text.length])
  return parts
}

// These cues qualify the assertion itself, not just the first word. Silence
// is preferable to turning a third-party quote/conditional into a new fact.
const REPORT = /(?:转述|据说|据称|听说|提到|传闻|声称|原话|举例|例如|假设|示例|引用|翻译|照抄|复述|写着|写道|说过|表示|说(?:[,:：]|.{0,20}(?:定稿|采用|确定|改为|改成|这版|必须|只能|不要))|[他她它]们?(?:刚才|之前|昨天)?(?:说|称|要求|决定)|[“”‘’「」『』"`]|^\s*(?:>|'))/u
const CONDITIONAL = /(?:如果|假如|假使|要是|一旦|除非|前提是|条件是|倘若|若(?!干)|只要|待.{0,18}(?:通过|验收|确认|批准|完成)|等.{0,24}(?:以后|之后|再|才)|(?:通过|确认|验收|批准|同意|完成)后(?:才|再|就)|再决定|视情况|有可能|也许|或许|可能会|万一|的话[,，])/u
const ASKING = /(?:怎么|为何|为什么|如何|哪种|哪个|什么颜色|是不是|是否|能否|要不要|可不可以|可否|有没有|能不能|该不该|不清楚|不知道|还记得|告诉我|我想知道|请问)/u
const NEGATIVE = /(?:不(?:是|要|许|得|能|准|再|打算|必|会|愿意|想|应该|可以|同意|予以|需要|确定|计划|去|用|采[用纳]|保留|改[为成回用]|换[成回]|选|定[稿为])|没(?:有)?(?:决定|选|采[用纳]|确认|确定|同意|定稿|改为|说|要求)|未(?:曾|予|经)?(?:采[用纳]|确认|决定|同意|确定|定稿|改为)|禁止|别(?:再|用|把|改|定|采|选|换|动|保留)|无需|放弃|取消|作废|撤回(?!测试|演练|功能)|撤销|否决|弃用|请勿|而非)/u
const assertsDecision = part => USER_CONFIRM.test(part) || USER_POSITIVE_DECISION.test(part) || USER_ASSIGN.test(part)
const ABANDON = /(?:作废|废掉|撤回(?!测试|演练|功能)|撤销|取消|算了|收回|不算数?|别改了?|不要改了|当我没说|不生效|无效|先不定|不采[用纳]|暂缓|不执行|别执行)/u
// A retraction of the just-written sentence is not a rejection of the
// previous published value. A subsequent explicit replacement can still win.
const RETRACT_PREVIOUS = /^(?:不对[,，\s]*)?(?:(?:刚才|刚刚|上面|前面)?(?:这|上|前)(?:一)?(?:句|条|段|项)(?:话|决定|定稿)?(?:先)?(?:作废|撤回|撤销|取消|不算数?|无效)|(?:撤回|撤销|收回|取消)(?:刚才|刚刚)?(?:这|上|前)(?:一)?(?:句|条|段|项)(?:话|决定|定稿)?|(?:还是)?算了|当我没说)[吧了。.!！\s]*$/u
const REPORT_START = /(?:转述|原话|转发|摘录|引文|引用|以下是示例|举例|例如|示例|仅供参考|照抄|写道|[他她它]们?说|(?:同事|助手|别人|领导|客户|对方|小[\p{Script=Han}])(?:说|要求|表示|提到|决定)|说(?:道)?\s*[:：]).{0,40}[:：]/u
const REPORT_END = /^(?:以上为?(?:引文|转述|原话|示例)|(?:转述|引用|引文|原话|示例|摘录)结束)[。.!！\s]*$/u
// A named speaker followed by an attribution verb does not need a colon.
// Apply the same rule to reported project switches and to captured assertions.
const THIRD_PARTY = /(?:[他她它]们?|同事|助手|别人|领导|老板|客户|客服|对方|甲方|乙方|经理|主管|老师|同学|队友|朋友|小[\p{Script=Han}])(?:们)?\s*(?:(?:也|还|又|刚才|刚刚|之前|昨天|今天|曾经|已经|明确|反复|在会上|刚|曾|已)\s*){0,3}(?:说|要求|表示|提到|决定|通知|建议|坚持|希望|让|吩咐|指定|指示|提出|确认|宣布|主张|称|提议|想要)/u
export const reportedDirective = text => THIRD_PARTY.test(text)

function assertion(line) {
  const parts = commaParts(line).map(([a,b])=>line.slice(a,b).trim()).filter(Boolean)
  let positive = false, negative = false, constraint = false, abandoned = false
  for (const part of parts) {
    if (NEGATIVE.test(part) || USER_REJECT.test(part) || ABANDON.test(part)) {
      if (positive || constraint || ABANDON.test(part) && assertsDecision(part)) abandoned = true
      negative = true
      // A plain rejection followed by a replacement is handled by the next
      // clause. A negated directive in the same clause cannot name a winner.
      if (/(?:不许|禁止|不得|不能|不准|不可以)/u.test(part)) constraint = true
      continue
    }
    if (USER_CONSTRAINT.test(part) && !/(?:定稿|最终以|定为|定了)/u.test(part)) constraint = true
    else if (assertsDecision(part)) { positive = true; abandoned = false }
  }
  if (abandoned || RETRACT_PREVIOUS.test(line)) return null
  if (positive) return { kind:'decision', status:'confirmed', polarity:'positive' }
  if (constraint) return { kind:'constraint', status:'confirmed', polarity:'positive' }
  if (negative) return { kind:'decision', status:'rejected', polarity:'negative' }
  return null
}

/** 从一句用户原话判类型与状态；返回 null 表示不值得索引。 */
export function classifyUserLine(text) {
  const line = norm(text)
  if (line.length < 4 || line.length > 600) return null
  if (QUESTION.test(line) || REPORT.test(line) || reportedDirective(line)) return null
  if (USER_UNCERTAIN.test(line)) return { kind: 'decision', status: 'undecided', polarity: 'neutral' }
  if (USER_PROPOSAL.test(line)) {
    return { kind: 'decision', status: 'proposed', polarity: 'neutral', ...(USER_TRIAL.test(line) ? { temporary: true } : {}) }
  }
  // 临时试验哪怕字面含“定稿/确定”，也只停留在提议态，永远不进入持久 prefer。
  if (USER_TRIAL.test(line)) return { kind: 'decision', status: 'proposed', polarity: 'neutral', temporary: true }
  if (CONDITIONAL.test(line) || ASKING.test(line)) return null
  if (USER_RUNTIME.test(line)) return { kind: 'progress', status: 'runtime_verified', polarity: 'positive' }
  if (USER_OFFLINE.test(line)) return { kind: 'progress', status: 'offline_tested', polarity: 'neutral' }
  if (USER_DONE.test(line)) return { kind: 'progress', status: 'implemented', polarity: 'neutral' }
  return assertion(line)
}

/** 助手只有提议资格；文本里自称测试通过/已实现不产生执行证据，也不产生 prefer。 */
export function classifyAssistantLine(text) {
  const line = norm(text)
  if (line.length < 8 || line.length > 900) return null
  if (QUESTION.test(line)) return null
  if (USER_PROPOSAL.test(line) || /(方案|建议|可以这样|我倾向|初步|可以考虑|也可以)/.test(line)) {
    return { kind: 'decision', status: 'proposed', polarity: 'neutral', authorAuthority: 'assistant-proposal-only' }
  }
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

/** 稳定的 project:<id>。允许 4–60 位字母数字、连字符、下划线、点；尾部不得是分隔符。 */
export function isStableProjectKey(value) {
  return typeof value === 'string' && /^project:[A-Za-z0-9](?:[A-Za-z0-9._-]{2,58}[A-Za-z0-9])$/.test(value)
}

function emptyIndex(scope, projectKey) {
  return { schema: EVIDENCE_SCHEMA, scope, projectKey, entries: [], updatedAt: Date.now() }
}

function emptyLedger() {
  return { schema: EVIDENCE_SCHEMA, buckets: {}, updatedAt: Date.now() }
}

function validLedger(parsed) {
  return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && parsed.schema === EVIDENCE_SCHEMA && parsed.buckets && typeof parsed.buckets === 'object'
    && !Array.isArray(parsed.buckets))
}

function readLedgerForRead() {
  try {
    const parsed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'))
    return validLedger(parsed) ? parsed : null
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyLedger()
    return null
  }
}

// 只在写租约内调用：缺失是唯一允许从空账本开始的情形；空文件/坏 JSON/未知版本/坏桶等一律拒绝覆盖。
function readLedgerStrict() {
  let raw
  try {
    raw = readFileSync(EVIDENCE_PATH, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyLedger()
    throw new Error('evidence-unreadable', { cause: error })
  }
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) { throw new Error('evidence-corrupt', { cause: error }) }
  if (!validLedger(parsed)) throw new Error('evidence-corrupt')
  return parsed
}

function bucketOf(ledger, scope, projectKey, strict = false) {
  const bucket = ledger.buckets[`${scope}:${projectKey}`]
  if (bucket === undefined) return emptyIndex(scope, projectKey)
  if (!bucket || typeof bucket !== 'object' || !Array.isArray(bucket.entries)) {
    if (strict) throw new Error('evidence-corrupt')
    return emptyIndex(scope, projectKey)
  }
  return { ...bucket, scope, projectKey, entries: bucket.entries }
}

function readIndex(scope, projectKey) {
  const ledger = readLedgerForRead()
  return ledger ? bucketOf(ledger, scope, projectKey) : emptyIndex(scope, projectKey)
}

function writeBucket(ledger, index, now, beforeRename) {
  ledger.buckets[`${index.scope}:${index.projectKey}`] = {
    scope: index.scope,
    projectKey: index.projectKey,
    entries: index.entries.slice(-MAX_ENTRIES),
    updatedAt: now,
  }
  ledger.updatedAt = now
  replaceVerified(EVIDENCE_PATH, JSON.stringify(ledger), {beforeRename})
}

export function evidenceEnabled() {
  const value = String(process.env.MEMORY_BRAIN_EVIDENCE ?? '').toLowerCase()
  return value === 'on' || value === '1' || value === 'true' || value === 'shadow'
}

function trimSpan(raw, start, end) {
  while (start < end && /\s/.test(raw[start])) start += 1
  while (end > start && /\s/.test(raw[end - 1])) end -= 1
  return { start, end, text: raw.slice(start, end) }
}

/**
 * 一条消息切成带原始 UTF-16 offset 的短语。优先按句号/分号/换行等断句；
 * 一逗号隔开的两项如果各自都是“未定/建议/临时”，分开保留，不能只留第一项。
 */
function clausesOfMessage(raw) {
  const out = []
  // Protect literal entities, !=, !== and unary !. Keep offsets in the original
  // UTF-16 string. Ignore quotes across sentence boundaries, not only the line
  // on which a quote opened. An unclosed quote never creates a witness.
  const close = new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['"','"'],["'","'"],['`','`']])
  const ranges=[]
  let start=0, quoted=false
  const stack=[]
  const boundary=end=>{
    if(!quoted && !stack.length && end>start)ranges.push([start,end])
    start=end;quoted=stack.length>0
  }
  const entity=/&(?:[a-zA-Z][a-zA-Z0-9]{1,30}|#\d{1,7}|#[xX][a-fA-F0-9]{1,6});/y
  for(let i=0;i<raw.length;i++){
    const ch=raw[i]
    if(ch==='&'){
      entity.lastIndex=i
      if(entity.test(raw)){i=entity.lastIndex-1;continue}
    }
    if(ch==="'" && /[a-zA-Z]/.test(raw[i-1]??'') && /[a-zA-Z]/.test(raw[i+1]??''))continue
    if(ch===stack.at(-1)){stack.pop();continue}
    if(close.has(ch)){stack.push(close.get(ch));quoted=true;continue}
    if(ch==='!' && /[=!(\[$_a-zA-Z0-9]/.test(raw[i+1]??''))continue
    if(/[。；;！!？?\r\n]/u.test(ch)){
      while(/[。；;！!？?]/u.test(raw[i+1]??'') && !(raw[i+1]==='!' && /[=!(\[$_a-zA-Z0-9]/.test(raw[i+2]??'')))i++
      boundary(i+1)
    }
  }
  boundary(raw.length)
  let reported=false, conditional=false, previous=null
  for (const [a0,b0] of ranges) {
    const full = trimSpan(raw,a0,b0)
    if (!full.text) continue
    const line=norm(full.text)
    // A colon can introduce a *block* (not just one sentence). A newline
    // or a second bullet does not make the quoted speaker the owner.
    if (REPORT_END.test(line)) { reported=false;conditional=false;previous=null;continue }
    if (reported || REPORT_START.test(line) || /(?:说|表示|写着|称)\s*:/u.test(line) ||
        reportedDirective(line) && !/[。!?;]$/u.test(line)) {
      reported=true;previous=null;continue
    }
    if (conditional || CONDITIONAL.test(line) && !/[。!?;]$/u.test(line)) {
      conditional=!/[。!?;]$/u.test(line);previous=null;continue
    }
    if (RETRACT_PREVIOUS.test(line)) {
      if (previous && out.at(-1)===previous && !raw.slice(previous.end,full.start).trim())out.pop()
      previous=null;continue
    }
    previous=null
    const parts = []
    for (const [a, b] of commaParts(full.text)) {
      const part = trimSpan(full.text, a, b)
      if (part.text) parts.push({ ...part, start: full.start + part.start, end: full.start + part.end })
    }
    if (parts.length > 1) {
      const verdicts = parts.map((part) => ({ part, verdict: classifyUserLine(part.text) }))
      const pending = verdicts.filter(({ verdict }) => verdict && (verdict.status === 'proposed' || verdict.status === 'undecided'))
      const mixedPending = pending.some(({ verdict }) => verdict.status === 'proposed')
        && pending.some(({ verdict }) => verdict.status === 'undecided')
      if (mixedPending && pending.length >= 2 && pending.length === verdicts.filter(({ verdict }) => verdict).length) {
        for (const { part, verdict } of pending) out.push({ ...part, verdict })
        continue
      }
    }
    const verdict = classifyUserLine(full.text)
    if (verdict) { previous={...full,verdict};out.push(previous) }
  }
  return out
}

/**
 * 从一轮缓冲抽候选。每条用户/助手消息独立带 seq；消息内逐句/逐分句保留偏移。
 * 助手的提议与用户的未定/确认分开；只有真实成功调用能产生 artifact。
 */
export function extractCandidates({
  sessionId, turn, scope, userLines = null, assistantLines = null,
  userText = '', assistantText = '', time, userSeq = null, assistantSeq = null, calls = [],
} = {}) {
  const out = []
  const at = Number(time) || Date.now()
  const push = (entry) => {
    if (!entry) return null
    // 超过 160 字的决定句不能被截掉右半截后还冒充“定稿”：否定、条件或改口可能就在后半句。
    if (entry.author === 'user' && (entry.kind === 'decision' || entry.kind === 'constraint')
      && (entry.status === 'confirmed' || entry.status === 'rejected') && String(entry.label ?? '').length > 160) return null
    const subjectKey = subjectKeyOf(entry.label) || (entry.author==='user' && ELLIPTICAL.test(entry.label) ? hash(entry.label) : null)
    if (!subjectKey) return null
    if (entry.kind === 'progress' && entry.status === 'pending_verification' && !entry.artifact) return null
    const key = hash([sessionId, turn, entry.author, entry.kind, subjectKey, entry.status, entry.artifact ?? '', entry.seq ?? '', entry.messageIndex ?? 0, entry.clauseIndex ?? 0, entry.clauseStart ?? -1, entry.clauseEnd ?? -1].join('|'))
    const item = {
      key,
      scope,
      sessionId: String(sessionId),
      turn: Number(turn),
      seq: Number.isSafeInteger(entry.seq) ? entry.seq : null,
      messageIndex: Number.isSafeInteger(entry.messageIndex) ? entry.messageIndex : 0,
      clauseIndex: Number.isSafeInteger(entry.clauseIndex) ? entry.clauseIndex : 0,
      clauseStart: Number.isSafeInteger(entry.clauseStart) ? entry.clauseStart : null,
      clauseEnd: Number.isSafeInteger(entry.clauseEnd) ? entry.clauseEnd : null,
      author: entry.author,
      kind: entry.kind,
      status: entry.status,
      polarity: entry.polarity ?? 'neutral',
      subjectKey,
      terms: termsOf(entry.label),
      artifact: entry.artifact ?? null,
      callId: entry.callId ?? null,
      artifactVerified: entry.artifactVerified === true,
      label: entry.label.slice(0, 160),
      at,
      ...(entry.temporary ? { temporary: true } : {}),
      ...(entry.executionStatus ? { executionStatus: entry.executionStatus } : {}),
      ...(entry.entryStatus ? { entryStatus: entry.entryStatus } : {}),
      ...(entry.authorAuthority ? { authority: entry.authorAuthority } : {}),
    }
    out.push(item)
    return item
  }
  const messagePairs = (lines, text, seq) => {
    if (Array.isArray(lines) && lines.length) {
      return lines.map((line, index) => ({ text: line, seq: Array.isArray(seq) ? seq[index] : seq, messageIndex: index }))
    }
    // Only userLines/assistantLines supplies real event boundaries. Breaking a
    // single event on newlines would drop attribution and corrupt offsets.
    return [{text:String(text ?? ''),seq:Array.isArray(seq)?null:seq,messageIndex:0}]
  }
  for (const pair of messagePairs(userLines, userText, userSeq)) {
    if (typeof pair.text !== 'string') continue
    const clauses = clausesOfMessage(pair.text)
    for (let i = 0; i < clauses.length; i += 1) {
      const clause = clauses[i]
      push({
        ...clause.verdict,
        author: 'user',
        label: clause.text,
        seq: pair.seq,
        messageIndex: pair.messageIndex,
        clauseIndex: i,
        clauseStart: clause.start,
        clauseEnd: clause.end,
      })
    }
  }
  for (const pair of messagePairs(assistantLines, assistantText, assistantSeq)) {
    if (typeof pair.text !== 'string') continue
    let clauseIndex = 0
    const sentence = /[^。；;！!？?\r\n]+[。；;！!？?]*/g
    for (const hit of pair.text.matchAll(sentence)) {
      const span = trimSpan(pair.text, hit.index, hit.index + hit[0].length)
      if (!span.text) continue
      const verdict = classifyAssistantLine(span.text)
      if (!verdict) continue
      push({
        ...verdict,
        author: 'assistant',
        label: span.text,
        seq: pair.seq,
        messageIndex: pair.messageIndex,
        clauseIndex: clauseIndex++,
        clauseStart: span.start,
        clauseEnd: span.end,
      })
    }
  }
  // Do not retire anything at extraction time. Only the leased writer knows
  // which candidates actually survived source, span and visibility checks.
  // 产物证据：只有「调用 + 成功结果 + 明确路径」才算真执行过；助手自述不算。
  const verified = (Array.isArray(calls) ? calls : [])
    .filter((call) => call && call.ok === true && Number.isSafeInteger(call.seq) && call.path)
  if (verified.length) {
    const call = verified[0]
    push({
      kind: 'artifact',
      status: 'implemented',
      polarity: 'neutral',
      author: 'tool',
      label: norm('写入 ' + call.path),
      seq: call.seq,
      messageIndex: 0,
      clauseIndex: 0,
      clauseStart: 0,
      clauseEnd: norm('写入 ' + call.path).length,
      artifact: call.path,
      callId: call.callId,
      artifactVerified: true,
      executionStatus: 'implemented',
    })
  }
  return out
}

/**
 * 把候选写进索引。同一 key 幂等；old confirmed/rejected 只与真正同一决定的新定稿
 * 发生替代/冲突；助手提议、未定、临时试验不进入这个替代循环。
 */
function viewerOf({ scope, viewer, sessionId } = {}) {
  if (scope !== 'self' || !viewer || typeof viewer !== 'object') return null
  if (viewer.scope !== 'self' || viewer.chatKey !== '' || viewer.relaxed || viewer.ownerView) return null
  if (sessionId != null && sessionId !== '' && typeof sessionId !== 'string') return null
  if (viewer.sessionId != null && (typeof viewer.sessionId !== 'string' || !viewer.sessionId
    || sessionId && viewer.sessionId !== sessionId)) return null
  return { scope: 'self', chatKey: '', sessionId: viewer.sessionId || (typeof sessionId === 'string' && sessionId) || null }
}

function validCallerSessionId(value) {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 普通读取保留旧 sessionId 窄化。只有四项同时成立才启用跨会话白名单：
 * 稳定 project: 键 + 显式可信桌面 viewer + 有效调用方 sessionId + Array 白名单（[] 也有效，结果为空）。
 */
function resolveAccess({ scope, viewer, sessionId, currentProject, allowedSourceIds, legacyWithoutViewer = false } = {}) {
  if (scope !== 'self') return null
  const owner = viewer ? viewerOf({ scope, viewer, sessionId })
    : legacyWithoutViewer ? viewerOf({ scope, viewer: { scope: 'self', chatKey: '' }, sessionId }) : null
  if (!owner) return null
  const explicitDesktop = Boolean(viewer && typeof viewer === 'object')
  const whitelistMode = explicitDesktop && isStableProjectKey(currentProject)
    && validCallerSessionId(sessionId) && Array.isArray(allowedSourceIds)
  if (!whitelistMode) return { owner, whitelist: null, sourceOwner: owner }
  const allowed = new Set(allowedSourceIds.filter((id) => typeof id === 'string' && id.length > 0))
  const sourceOwner = viewerOf({ scope: 'self', viewer: { scope: 'self', chatKey: '' } })
  return { owner, whitelist: allowed, sourceOwner }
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

// 次数、最近访问/有效访问、spaced、usage 流水仅记录使用行为，不属于内容版本或权限。
const ACCESS_MUTABLE = new Set(['uses', 'lastUsedAt', 'lastEffectiveUseAt', 'spaced', 'usage'])

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value)
    return encoded === undefined ? 'null' : encoded
  }
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']'
  return '{' + Object.keys(value).filter((key) => value[key] !== undefined).sort()
    .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

function sourceDigest(atom) {
  if (!atom || typeof atom !== 'object') return null
  const versioned = {}
  for (const key of Object.keys(atom).sort()) {
    if (ACCESS_MUTABLE.has(key)) continue
    versioned[key] = atom[key]
  }
  return createHash('sha256').update(canonicalJson(versioned)).digest('hex')
}

// 旧版摘要按固定数组计算，保留原样仅用于精确、保守的兼容验证；命中后由 scrubEvidence 升级。
function legacySourceDigest(atom) {
  const source = atom.source && typeof atom.source === 'object' ? atom.source : {}
  return createHash('sha256').update(JSON.stringify([
    atom.id, atom.kind, atom.title, atom.text, atom.gist, atom.raw, atom.keywords,
    atom.createdAt, atom.lastUsedAt, atom.lastEffectiveUseAt, atom.eventAt, atom.uses,
    atom.forgotten, atom.editedAt, atom.scope, atom.chatKey, atom.session, source,
  ])).digest('hex')
}

// A cleaned paragraph is not source text. In a captured project only an exact
// span of a committed user event can authorize a user quote. Re-segment that
// WHOLE event when checking old rows: an exact substring ending at '!' is not
// necessarily a statement boundary. No second copy or persistent cache.
function userEvent(atom,entry) {
  const src=atom.source, spans=src?.userSpans
  if (!Array.isArray(spans) || src.originVersion!==16 || src.originScope!=='self' ||
      atom.kind!=='episode' || !isStableProjectKey(src.projectId) || (entry.projectKey&&src.projectId!==entry.projectKey) ||
      !Number.isSafeInteger(entry.messageIndex) || entry.messageIndex<0 || !Number.isSafeInteger(entry.seq) ||
      typeof atom.raw!=='string' || !atom.raw.startsWith('主人说：')) return null
  const span=spans[entry.messageIndex]
  if (!span || span.seq!==entry.seq || !Number.isSafeInteger(span.start) || span.start<'主人说：'.length ||
      !Number.isSafeInteger(span.length) || span.length<=0 || span.start+span.length>atom.raw.length ||
      !Number.isSafeInteger(entry.clauseStart) || !Number.isSafeInteger(entry.clauseEnd) ||
      entry.clauseStart<0 || entry.clauseEnd<=entry.clauseStart || entry.clauseEnd>span.length) return null
  const text=atom.raw.slice(span.start,span.start+span.length)
  return text.slice(entry.clauseStart,entry.clauseEnd)===entry.label ? text : null
}

function stillAsserted(atom,entry) {
  if (entry.author!=='user' || !entry.label || !['decision','constraint','progress'].includes(entry.kind) ||
      !['confirmed','rejected','runtime_verified','implemented','offline_tested'].includes(entry.status))return true
  const captured=atom.source?.userSpans!=null
  if(!captured){
    // Legacy progress rows carry no signed-off decision. Preserve their older
    // vocabulary; they can never be selected by confirmedPreference().
    if(entry.kind==='progress')return true
    const v=classifyUserLine(entry.label)
    return !!v && v.kind===entry.kind && v.status===entry.status && v.polarity===entry.polarity
  }
  const raw=userEvent(atom,entry)
  if(raw===null)return false
  return clausesOfMessage(raw).some(c=>c.start===entry.clauseStart && c.end===entry.clauseEnd &&
    c.verdict.kind===entry.kind && c.verdict.status===entry.status && c.verdict.polarity===entry.polarity)
}

/** 当前父原子必须存在、同一桌面来源且保有投影可读；编辑/删除/权限变化直接影响来源有效性。 */
function currentEvidence(entry, viewer, now) {
  const atom = parentOf(entry, viewer)
  if (!atom) return { atom: null, memory: null, digest: null, sourceMatches: false, digestKind: null, readable: false, level: -1, keepLabel: false }
  const memory = modelMemory(atom, now)
  const digest = sourceDigest(atom)
  const legacy = legacySourceDigest(atom)
  const toolArtifact = entry.kind === 'artifact' && entry.author === 'tool' && entry.artifactVerified === true
    && typeof entry.artifact === 'string' && entry.artifact.length > 0
    && typeof entry.callId === 'string' && entry.callId.length > 0
  // 摘要只证明父原子没变，不证明账本里的摘录没被替换。除工具产物外，存下来的
  // 每一条非空 label 都必须仍能在当前完整原子原文中找到；伪造/改写 label 不生效。
  const capturedUser=entry.author==='user' && atom.source?.userSpans!=null
  const backed=typeof entry.label==='string' && !!entry.label && (capturedUser
    ? userEvent(atom,entry)!==null : norm(atom.text).includes(norm(entry.label)))
  const labelGrounded = !entry.label || toolArtifact || backed
  let sourceMatches = false
  let digestKind = null
  if (memory && typeof digest === 'string') {
    if (typeof entry.sourceDigest === 'string' && entry.sourceDigest) {
      if (entry.sourceDigest === digest) { sourceMatches = true; digestKind = 'current' }
      else if (entry.sourceDigest === legacy) { sourceMatches = true; digestKind = 'legacy-digest' }
    } else {
      // 老账本没存摘要：必须同时符合旧来源字段、当前桌面源、同轮号且原句仍在可见正文中。
      const sourceLinked = Boolean((entry.sourceSession ?? entry.sessionId) === entry.sessionId
        && (entry.sourceTurn ?? entry.turn) === entry.turn
        && (atom.session ?? atom.source?.sessionId) === entry.sessionId
        && (atom.source?.turn ?? entry.turn) === entry.turn)
      const labelBacked = backed
      // 工具产物候选的 label 是派生说明（“写入 路径”），不要求原文包含它；它的证据是
      // 采集器配对成功的 callId + seq + 明确 artifact 路径，之后仍由新摘要逐字段核验。
      sourceMatches = Boolean(sourceLinked && (labelBacked || toolArtifact))
      if (sourceMatches) digestKind = 'legacy-fields'
    }
  }
  if (!labelGrounded) { sourceMatches = false; digestKind = null }
  const readable = Boolean(memory && sourceMatches)
  const level = readable ? memory.level : -1
  const keepLabel = readable && level === 0
  return { atom, memory, digest, sourceMatches, digestKind, readable, level, keepLabel }
}

const episodeId = e => `ep:${e.sessionId}:${e.turn}`
const assertedStatus = e => e.polarity==='positive'?'confirmed':e.polarity==='negative'?'rejected':null
const shortChange = e => e.author==='user' && e.kind==='decision' && e.polarity==='positive' && ELLIPTICAL.test(e.label)

// A search result can be incomplete. Only an explicit, permanent retirement in
// the catalog can dissolve an existing conflict; a narrower query cannot. Never
// promote an already superseded decision. Do not rewrite history during reads.
function effectiveStatus(e,known,catalog) {
  if(e.status!=='conflict' || !(catalog?.explicitRevoked instanceof Set) || !Array.isArray(e.conflictWith) ||
      !e.conflictWith.length || e.supersededBy || e.kind!=='decision' || e.author!=='user')return e.status
  const revoked=e.conflictWith.every(key=>{
    const peer=known.get(key)
    return peer && peer!==e && peer.author==='user' && peer.kind==='decision' && peer.scope===e.scope &&
      peer.projectKey===e.projectKey && Array.isArray(peer.conflictWith) && peer.conflictWith.includes(e.key) &&
      catalog.explicitRevoked.has(episodeId(peer))
  })
  return revoked ? assertedStatus(e)??'conflict' : 'conflict'
}

// Ignore only whitespace or a single exact project address at a turn boundary.
// Do not use clauseIndex as evidence of adjacency: unclassified text has no index.
function addressOnly(prefix,catalog) {
  const key=s=>norm(s).replace(/\s+/gu,'').toLowerCase()
  const s=key(prefix)
  if(!s)return true
  const name=/^(?:继续|接着做|接续|恢复)([^。!?;]+)[。!;]$/u.exec(s)?.[1]
  return name!==undefined && catalog?.names?.some(n=>key(n)===name)===true
}
function nearby(old,entry,oldAtom,atom,catalog) {
  if(old.sessionId!==entry.sessionId || old.polarity!=='positive')return false
  const sameTurn=old.turn===entry.turn, sameMessage=sameTurn && old.messageIndex===entry.messageIndex
  if(sameMessage ? old.seq!==entry.seq : old.seq>=entry.seq)return false
  if(!sameTurn && (old.turn+1!==entry.turn || entry.messageIndex!==0 || !FIX_INTRO.test(entry.label)))return false
  if(sameTurn && !sameMessage && old.messageIndex+1!==entry.messageIndex)return false
  if(!atom.source?.userSpans && !oldAtom.source?.userSpans){
    // Legacy non-catalog evidence has no event map. Never borrow across turns.
    return sameTurn && (sameMessage ? old.clauseIndex+1===entry.clauseIndex : !entry.clauseIndex)
  }
  const a=userEvent(oldAtom,old), b=userEvent(atom,entry)
  if(a===null || b===null)return false
  if(sameMessage)return old.clauseEnd<=entry.clauseStart && !b.slice(old.clauseEnd,entry.clauseStart).trim()
  if(a.slice(old.clauseEnd).trim())return false
  if(!sameTurn && old.messageIndex!==oldAtom.source.userSpans.length-1)return false
  const prefix=b.slice(0,entry.clauseStart)
  return sameTurn ? !prefix.trim() : addressOnly(prefix,catalog)
}

// Extract the exact field only (not its stale value) from a grounded assertion.
// An unknown syntax is not a license to attach the entire previous sentence.
function subjectOf(old,atom){
  const label=old.label, span=atom.source?.userSpans?.[old.messageIndex]
  if(!span || !label)return null
  // In “原来的 5 ms 作废，定稿：LATENCY 改为 8 ms” only the
  // explicitly labelled replacement names a field. Keep the whole quote.
  const lead=/^(?:[^，,。；;\n]{1,96}(?:作废|撤回|取消|撤销)\s*[,，]\s*(?=(?:最终定稿|定稿|更正|纠正|改口|确定)\s*[:：]))?(?:(?:最终定稿|定稿|更正|纠正|改口|确定)\s*[:：,，]\s*)?/u.exec(label)[0]
  // Prefer explicit operators to weak 用/是 (which may be part of 备用标题).
  // Digits, dots and dashes belong to an identifier until a real separator.
  const rest=label.slice(lead.length)
  const m=/^([\p{Script=Han}A-Za-z_][\p{Script=Han}A-Za-z0-9_.-]{0,31}?)(?=\s*(?:先定|(?:定稿)?(?:改为|改成|改用|改回|定为|确定为|换成|换回|固定成|采用|使用)|目标\s*[-+]?\d|[≠=<>≥≤!：:])|\s+[-+]?\d)/u.exec(rest)
    ?? /^([\p{Script=Han}A-Za-z_][\p{Script=Han}A-Za-z0-9_.-]{0,31})(?=\s*(?:用|是))/u.exec(rest)
  if(!m || m[1].length<2 || SUBJECT_GENERIC.has(m[1]) || VALUE_OR_UNIT.test(m[1]))return null
  const text=m[1],offset=span.start+old.clauseStart+lead.length
  if(atom.raw?.slice(offset,offset+text.length)!==text)return null
  return {source:atom.id,seq:old.seq,offset,length:text.length,text}
}

// The ledger stores one opaque link, never a cross-turn copy of a subject. Bind
// each hop to the actual span, its inverse link and the caller's full live scope.
function linkedSubject(entry,atom,known,lookup,catalog){
  let child=entry, target=atom
  for(let depth=0;depth<16;depth++){
    const old=known.get(child.antecedentKey)
    if(!old || old===child || old.scope!==child.scope || old.projectKey!==child.projectKey ||
       old.author!=='user' || old.kind!=='decision' || old.temporary || old.status!=='superseded' ||
       old.supersededBy!==child.key || child.supersedes?.length!==1 || child.supersedes[0]!==old.key ||
       old.polarity!=='positive' || old.sessionId!==child.sessionId)return null
    const source=lookup(old)
    if(!source || !stillAsserted(source,{...old,status:'confirmed'}) || !nearby(old,child,source,target,catalog))return null
    if(!shortChange(old))return subjectOf(old,source)
    child=old;target=source
  }
  return null
}
function targets(active,entry,override,atom,catalog) {
  const local=active.filter(r=>r.old.sessionId===entry.sessionId && r.status==='confirmed')
  const near=local.filter(r=>nearby(r.old,entry,r.atom,atom,catalog))
  const sameTurn=near.filter(r=>r.old.turn===entry.turn)
  const pool=sameTurn.length?sameTurn:near
  if(override && shortChange(entry)) {
    if(pool.length!==1)return null
    const row=pool[0]
    if(row.old.turn!==entry.turn && local.filter(r=>r.old.turn===row.old.turn).length!==1)return null
    if(atom.source?.userSpans && !row.subject)return null
    return pool
  }
  const name=subjectOf(entry,atom)?.text
  // A shared value (BLUE), unit or qualifier cannot merge two known keys.
  // Apply this to the single-word correction fallback as well as strong hits.
  const same=(r,allowSingle=false)=>name && r.subject ? name===r.subject.text
    : subjectOverlap(r.terms,entry.terms,{allowSingle})
  const direct=r=>same(r,true)
  const strong=active.filter(r=>same(r))
  if(strong.length || !override || !CORRECTION.test(entry.label))return strong
  // A named correction can refer to an earlier subject, not just the last one.
  const explicit=local.filter(r=>r.old.turn===entry.turn && direct(r))
  if(explicit.length)return explicit.length===1?explicit:[]
  const previous=local.filter(r=>r.old.turn+1===entry.turn && r.old.seq<entry.seq && FIX_INTRO.test(entry.label) && direct(r))
  return previous.length===1?previous:[]
}

export function indexCandidates(candidates, { scope, projectKey, now = Date.now(), viewer = null, sessionId = null, projectBound = false, window = null } = {}) {
  if (!scope || !projectKey || !Array.isArray(candidates) || !candidates.length) return { added: 0, superseded: 0 }
  if (projectBound === true && !isStableProjectKey(projectKey)) return { added: 0, superseded: 0 }
  // project: 是主控绑定后的新命名空间；旧开关/缺省调用不能把旧桶规则套进来。
  if (projectBound !== true && typeof projectKey === 'string' && projectKey.startsWith('project:')) return { added: 0, superseded: 0 }
  const explicitViewer = Boolean(viewer)
  const owner = viewer ? viewerOf({ scope, viewer, sessionId })
    : scope === 'self'
      ? { scope: 'self', chatKey: '', sessionId: typeof sessionId === 'string' && sessionId ? sessionId : null }
      : null
  if (!owner || (sessionId && candidates.some((c) => c.sessionId !== sessionId))) return { added: 0, superseded: 0 }
  const defaultNow = Date.now()
  return withFileLease(EVIDENCE_PATH, () => {
    const ledger = readLedgerStrict()
    const index = bucketOf(ledger, scope, projectKey, true)
    const known = new Map(index.entries.filter((entry) => entry && typeof entry.key === 'string').map((entry) => [entry.key, entry]))
    const checkAt=Math.max(now,defaultNow), witnessed=new Map()
    const visible=(atom,record)=>{
      if (projectBound && atom.source?.projectId!==projectKey)return false
      // Captured project episodes must always pass through the catalog gate.
      if (!window)return !projectBound || atom.source?.userSpans==null
      if (!window.allowed.has(atom.id) || !Array.isArray(atom.source?.userSpans))return false
      witnessed.set(atom.id,sourceDigest(atom))
      return true
    }
    const linkedAtom=old=>{
      if(window && !window.allowed.has(episodeId(old)))return null
      const live=currentEvidence(old,{scope:'self',chatKey:''},checkAt)
      return live.keepLabel && visible(live.atom,old) ? live.atom : null
    }
    const liveDecision=old=>{
      if (!old || old.scope!==scope || old.projectKey!==projectKey || old.author!=='user' || old.kind!=='decision' ||
          old.temporary || !old.label || old.supersededBy || !['confirmed','rejected','conflict'].includes(old.status))return []
      const atom=linkedAtom(old), original=assertedStatus(old)
      if (!atom || !original || old.status!=='conflict' && old.status!==original || !stillAsserted(atom,{...old,status:original}))return []
      const status=effectiveStatus(old,known,window?.catalog)
      const linked=shortChange(old) && atom.source?.userSpans!=null
      const subject=linked?linkedSubject(old,atom,known,linkedAtom,window?.catalog):subjectOf(old,atom)
      if(linked && !subject)return []
      // Derived keywords from an older classifier are not proof of a shared subject.
      return [{old,status,atom,subject,terms:termsOf(linked?subject.text:old.label)}]
    }
    const recheck=()=>{
      if (!window.valid())return false
      for (const [id,digest] of witnessed) {
        const atom=getAtom(id)
        if (!atom || !window.eligible(atom) || sourceDigest(atom)!==digest)return false
      }
      return window.valid()
    }
    let added = 0
    let superseded = 0
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue
      if (known.has(candidate.key)) continue
      if (!Number.isSafeInteger(candidate.seq) || candidate.scope !== 'self' || !candidate.sessionId || !Number.isSafeInteger(candidate.turn)) continue
      const candidateViewer = explicitViewer ? owner : { ...owner, sessionId: candidate.sessionId }
      const live = currentEvidence(candidate, candidateViewer, Math.max(now, defaultNow))
      if (!live.readable || !live.atom || candidate.sessionId !== live.atom.session && candidate.sessionId !== (live.atom.source?.sessionId ?? candidate.sessionId)) continue
      if (projectBound === true && live.level !== 0) continue
      if (!visible(live.atom,candidate)) continue
      if (!stillAsserted(live.atom,candidate)) continue
      const entry = {
        ...candidate,
        scope,
        projectKey,
        seq: candidate.seq,
        messageIndex: Number.isSafeInteger(candidate.messageIndex) ? candidate.messageIndex : 0,
        clauseIndex: Number.isSafeInteger(candidate.clauseIndex) ? candidate.clauseIndex : 0,
        clauseStart: Number.isSafeInteger(candidate.clauseStart) ? candidate.clauseStart : null,
        clauseEnd: Number.isSafeInteger(candidate.clauseEnd) ? candidate.clauseEnd : null,
        addedAt: now,
        sourceSession: live.atom.session || live.atom.source?.sessionId || candidate.sessionId,
        sourceTurn: live.atom.source?.turn ?? candidate.turn,
        sourceDigest: live.digest,
        terms: termsOf(candidate.label), supersedes: [], conflictWith: [],
      }
      const decisional = entry.kind === 'decision' && entry.author === 'user' && entry.polarity !== 'negative'
        && entry.status === 'confirmed'
      const rejected = entry.kind === 'decision' && entry.author === 'user' && entry.status === 'rejected'
      if (decisional || rejected) {
        const override = rejected || OVERRIDE.test(entry.label)
        const matches=targets(index.entries.flatMap(liveDecision),entry,override,live.atom,window?.catalog)
        if (matches===null)continue
        if (shortChange(entry) && live.atom.source?.userSpans) {
          if(matches.length!==1 || !matches[0].subject)continue
          entry.antecedentKey=matches[0].old.key
          if(matches[0].old.antecedentKey){
            // The new inverse link is not installed yet. Cap before mutating.
            let hops=1,parent=matches[0].old
            while(parent?.antecedentKey && hops<=16){parent=known.get(parent.antecedentKey);hops++}
            if(hops>16)continue
          }
        }
        for (const {old,terms} of matches) {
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
          if (!entry.supersedes.includes(old.key)) entry.supersedes.push(old.key)
          // Do not copy text from another source, which might later be revoked.
          if (!entry.antecedentKey && old.sessionId===entry.sessionId && old.turn===entry.turn)entry.contextTerms=[...new Set([...(entry.contextTerms??[]),...terms,norm(old.label)])]
          superseded += 1
        }
      }
      known.set(entry.key, entry)
      index.entries.push(entry)
      added += 1
    }
    index.updatedAt = now
    if (added || superseded) {
      index.projectKey = projectKey
      index.scope = scope
      writeBucket(ledger, index, now, window?recheck:undefined)
    } else {
      // 保持 index.scope/projectKey 与桶身份一致，仅用于返回前的逻辑，不写盘。
      index.scope = scope
      index.projectKey = projectKey
    }
    return { added, superseded }
  })
}

function redactEntry(entry, now = Date.now()) {
  const hasResidue = Boolean(entry.label || entry.subjectKey || (Array.isArray(entry.terms) && entry.terms.length)
    || entry.contextTerms !== undefined || entry.artifact || entry.callId || entry.artifactVerified === true
    || Object.prototype.hasOwnProperty.call(entry, 'executionStatus'))
  if (!hasResidue) return false
  entry.label = ''
  entry.terms = []
  entry.subjectKey = null
  // contextTerms 可能含改口前整句（原文衍生）；产物路径、调用号与执行态同样不能留在降级账本里。
  delete entry.contextTerms
  entry.artifact = null
  entry.callId = null
  entry.artifactVerified = false
  delete entry.executionStatus
  entry.redacted = true
  entry.redactedAt = now
  return true
}

function matchingTerms(entry) {
  return [
    ...(Array.isArray(entry.terms) ? entry.terms : termsOf(entry.label)),
    ...(Array.isArray(entry.contextTerms) ? entry.contextTerms : []),
  ]
}

function entryMatchesQuery(entry, query) {
  const q = norm(query)
  if (!q) return true
  const hay = [entry.label, ...(Array.isArray(entry.contextTerms) ? entry.contextTerms : [])]
    .map(norm).filter((text) => text.length >= 2)
  if (hay.some((text) => text.includes(q) || (q.length > text.length && q.includes(text)))) return true
  return termOverlap(matchingTerms(entry), q)
}

function collectEvidence({ scope, projectKey, subjectKey = null, query = null, access, sessionId = null, now = Date.now() }) {
  const index = readIndex(scope, projectKey)
  const known=new Map(index.entries.filter(e=>e && typeof e.key==='string').map(e=>[e.key,e]))
  const lookup=e=>{
    if (!e || typeof e!=='object' || e.scope!==scope || e.projectKey!==projectKey) return null
    if(access.whitelist ? !access.whitelist.has(episodeId(e)) : sessionId && e.sessionId!==sessionId)return null
    const live=currentEvidence(e,access.whitelist?access.sourceOwner:access.owner,now)
    return !access.whitelist || live.atom?.source?.projectId===projectKey ? live : null
  }
  const linkedAtom=e=>{const live=lookup(e);return live?.keepLabel?live.atom:null}
  return index.entries.flatMap((stored) => {
    const live=lookup(stored)
    if(!live)return []
    const entry={...stored,status:effectiveStatus(stored,known,access.catalog)}
    delete entry.subject
    if(entry.status!==stored.status)entry.conflictWith=[]
    if (!live.readable || (live.keepLabel && !stillAsserted(live.atom,entry))) return []
    const keepTerms = live.keepLabel
    let subject=null
    if(keepTerms && shortChange(entry) && live.atom.source?.userSpans) {
      subject=linkedSubject(entry,live.atom,known,linkedAtom,access.catalog)
      if(!subject)return []
    }
    const storedSubjectKey = keepTerms ? subjectKeyOf(entry.label) : null
    if (subjectKey && storedSubjectKey !== subjectKey) return []
    const terms = keepTerms ? termsOf(entry.label) : []
    // 只采信仍能在当前原文中逐项找到的上下文词；账本被改写或来源降级时不能靠旧词命中。
    const sourceText = typeof live.atom.text === 'string' ? norm(live.atom.text) : ''
    const contextTerms = subject ? [...new Set([subject.text,...termsOf(subject.text)])] : keepTerms && Array.isArray(entry.contextTerms)
      ? entry.contextTerms.filter((term) => typeof term === 'string' && term.length > 0 && sourceText.includes(norm(term)))
      : []
    let effective
    if (keepTerms) {
      effective = { ...entry, ...(subject?{subject}:{}), label: entry.label ?? '', terms, contextTerms, subjectKey: storedSubjectKey }
    } else {
      // 未 scrub 的旧账本也要投影为无原文的元数据，不能把旧 label/上下文/产物字段带出去。
      const {
        contextTerms: _context, artifact: _artifact, callId: _callId,
        artifactVerified: _verified, executionStatus: _execution, ...metadata
      } = entry
      effective = { ...metadata, label: '', terms: [], contextTerms: [], subjectKey: null, redacted: true }
    }
    if (!subjectKey && query && !entryMatchesQuery({ ...effective, terms }, query)) return []
    return [{
      ...effective,
      label: keepTerms ? (entry.label ?? '') : '',
      terms,
      contextTerms,
      sourceDigest: live.digest ?? '',
      sourceValid: live.readable,
      sourceAtomId: live.atom.id,
      sourceProjectId: live.atom.source?.projectId ?? null,
      source: { projectId: live.atom.source?.projectId ?? null },
      level: live.level,
      isCurrent: entry.status !== 'superseded' && entry.status !== 'conflict',
      readable: live.readable,
    }]
  })
}

/** 读某个项目下的条目；正文不在这里，调用方必须带当前身份回主库核验。 */
export function readEvidence({
  scope, projectKey, subjectKey = null, query = null, viewer = null, sessionId = null,
  currentProject = null, allowedSourceIds = null, now = Date.now(), catalog = null,
} = {}) {
  if (!scope || !projectKey || !viewer) return []
  const authorized = currentProject == null ? projectKey : currentProject
  if (authorized !== projectKey) return []
  const access = resolveAccess({ scope, viewer, sessionId, currentProject: authorized, allowedSourceIds })
  if (!access) return []
  if(access.whitelist)access.catalog=catalog
  return collectEvidence({ scope, projectKey, subjectKey, query, access, sessionId, now })
}

/**
 * 把已失效或已编辑父记忆的摘录从盘上抹掉（保留引用与身份，供历史与冲突判断）。
 * 旧摘要只做精确/保守验证；核验通过后升级为新摘要，之后计数变化不再使证据失效。
 */
export function scrubEvidence({ scope, projectKey, viewer = null, sessionId = null, now = Date.now() } = {}) {
  if (!scope || !projectKey) return { scrubbed: 0 }
  const owner = viewer ? viewerOf({ scope, viewer, sessionId })
    : scope === 'self' ? viewerOf({ scope, viewer: { scope: 'self', chatKey: '' }, sessionId }) : null
  if (!owner) return { scrubbed: 0 }
  return withFileLease(EVIDENCE_PATH, () => {
    const ledger = readLedgerStrict()
    const index = bucketOf(ledger, scope, projectKey, true)
    let scrubbed = 0
    let changed = false
    for (const entry of index.entries) {
      if (!entry || typeof entry !== 'object') continue
      if (sessionId && entry.sessionId !== sessionId) continue
      const live = currentEvidence(entry, owner, now)
      if (!live.keepLabel && entry.label) { if (redactEntry(entry, now)) { scrubbed += 1; changed = true } }
      if (live.readable && live.sourceMatches && live.atom && (typeof entry.sourceDigest !== 'string' || entry.sourceDigest !== live.digest)) {
        entry.sourceDigest = live.digest
        entry.sourceSession = live.atom.session || live.atom.source?.sessionId || entry.sessionId
        entry.sourceTurn = live.atom.source?.turn ?? entry.turn
        changed = true
      }
    }
    if (changed) writeBucket(ledger, index, now)
    return { scrubbed }
  })
}

function looseMatches(entries, query) {
  const words = termsOf(query).filter((term) => term.length >= 2 && !WEAK.has(term) && !SUBJECT_GENERIC.has(term))
  return entries.filter((entry) => {
    const terms = matchingTerms(entry)
    return words.some((word) => terms.some((term) => term.includes(word) || word.includes(term)))
  })
}

function confirmedPreference(entry) {
  return entry.author === 'user' && entry.status === 'confirmed' && entry.polarity !== 'negative'
    && (entry.kind === 'decision' || entry.kind === 'constraint')
}

function orderOf(entry) {
  return [Number(entry.at) || 0, Number(entry.seq) || 0, Number(entry.messageIndex) || 0, Number(entry.clauseStart) || 0, Number(entry.addedAt) || 0]
}
function newestFirst(a, b) {
  const left = orderOf(a), right = orderOf(b)
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return right[i] - left[i]
  return String(a.key ?? '').localeCompare(String(b.key ?? ''))
}

function hintWithAccess({ scope, projectKey, query, access, sessionId = null, now = Date.now() } = {}) {
  const empty = { prefer: [], reject: [], history: [], proposed: [], undecided: [], executed: [], gaps: ['no_evidence'], matched: 0 }
  if (scope !== 'self' || !access || typeof projectKey !== 'string' || !projectKey) return empty
  const rawEntries = readIndex(scope, projectKey).entries
  const eligible = rawEntries.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false
    if (access.whitelist) {
      const parent = parentOf(entry, access.sourceOwner)
      return Boolean(parent && access.whitelist.has(parent.id) && parent.source?.projectId === projectKey)
    }
    return !sessionId || entry.sessionId === sessionId
  })
  const unreadable = eligible.filter((entry) => {
    const live = currentEvidence(entry, access.whitelist ? access.sourceOwner : access.owner, now)
    return !live.readable || live.level !== 0
  }).length
  const all = collectEvidence({ scope, projectKey, access, sessionId, now })
  if (!all.length) return { ...empty, gaps: unreadable > 0 ? ['no_subject_match', 'parent_unreadable'] : ['no_evidence'] }
  const visible = all.filter((entry) => entry.readable && entry.level === 0 && entry.label)
  const same = visible.filter((entry) => entryMatchesQuery(entry, query))
  const scopeEntries = (same.length ? same : looseMatches(visible, query)).slice().sort(newestFirst)
  const active = scopeEntries.filter((entry) => entry.isCurrent)
  const current = active.filter((entry) => entry.polarity !== 'negative')
  const prefer = current.filter(confirmedPreference)
  const reject = active.filter((entry) => entry.status === 'rejected' && entry.author === 'user')
  const history = scopeEntries.filter((entry) => !entry.isCurrent)
  const proposed = current.filter((entry) => entry.status === 'proposed' || entry.temporary === true)
  const undecided = current.filter((entry) => entry.status === 'undecided')
  const executed = current.filter((entry) => entry.kind === 'artifact'
    || (entry.kind === 'progress' && ['implemented', 'offline_tested', 'runtime_verified'].includes(entry.status)))
  const gaps = []
  if (!scopeEntries.length) gaps.push('no_subject_match')
  const decisional = scopeEntries.filter((entry) => entry.kind === 'decision' || entry.kind === 'constraint')
  if (decisional.length && !prefer.length && !reject.length && history.some((entry) => entry.status === 'superseded' || entry.status === 'conflict')) gaps.push('superseded_or_conflict')
  if (reject.length && !prefer.length) gaps.push('rejected_only')
  if (scopeEntries.some((entry) => entry.status === 'conflict')) gaps.push('conflict')
  if (proposed.length && !prefer.length) gaps.push('proposal_not_confirmed')
  if (undecided.length && !prefer.length) gaps.push('undecided')
  if (scopeEntries.some((entry) => entry.kind === 'progress' && entry.status !== 'runtime_verified')) gaps.push('verification_pending')
  if (!same.length && scopeEntries.length) gaps.push('loose_only')
  if (unreadable > 0) gaps.push('parent_unreadable')
  return {
    prefer: prefer.map((entry) => entry.key),
    reject: reject.map((entry) => entry.key),
    history: history.map((entry) => entry.key),
    proposed: proposed.map((entry) => entry.key),
    undecided: undecided.map((entry) => entry.key),
    executed: executed.map((entry) => entry.key),
    gaps,
    matched: scopeEntries.length,
  }
}

/**
 * 给查询算证据状态。prefer 只采信用户当前明确 confirmed 的决策/约束；
 * 助手的提议、用户的未定/临时试验、冲突、否决和实际执行分别列出，互不冒充。
 */
export function evidenceHint({
  scope, projectKey, query, viewer = null, sessionId = null,
  currentProject = null, allowedSourceIds = null, now = Date.now(),
} = {}) {
  const empty = { prefer: [], reject: [], history: [], proposed: [], undecided: [], executed: [], gaps: ['no_evidence'], matched: 0 }
  if (scope !== 'self' || projectKey && typeof projectKey !== 'string') return empty
  if (!projectKey) return empty
  const authorized = currentProject == null ? projectKey : currentProject
  if (authorized !== projectKey) return empty
  const access = resolveAccess({ scope, viewer, sessionId, currentProject: authorized, allowedSourceIds, legacyWithoutViewer: true })
  if (!access) return empty
  return hintWithAccess({ scope, projectKey, query, access, sessionId, now })
}

/** 召回增强开关：默认关闭；打开后只在既有结果后追加证据状态，不改排序。 */
export function evidenceRecallEnabled() {
  const value = String(process.env.MEMORY_BRAIN_EVIDENCE_RECALL ?? '').toLowerCase()
  return value === 'on' || value === '1' || value === 'true'
}

function readAllBuckets() {
  const ledger = readLedgerForRead()
  if (!ledger) return []
  return Object.values(ledger.buckets).filter((bucket) => bucket && Array.isArray(bucket.entries))
}

/**
 * 跨项目/跨会话证据说明。普通调用保留旧 sessionId 窄化；同项目换窗只有在
 * 明确 project: 键、可信桌面 viewer、有效 caller sessionId 和显式 Array 白名单
 * 四项同时成立时才允许，并且先过滤再排序截取。空数组总管零条。
 */
export function evidenceAnswer({
  scope, query, currentProject = null, viewer = null, sessionId = null, urlChatKey = '',
  allowedSourceIds = null, now = Date.now(), catalog = null,
} = {}) {
  const denied = { items: [], gaps: ['no_evidence'], projects: 0 }
  if (!scope || typeof currentProject === 'string' && !currentProject || urlChatKey) return denied
  if (currentProject != null && typeof currentProject !== 'string') return denied
  const access = resolveAccess({ scope, viewer, sessionId, currentProject, allowedSourceIds, legacyWithoutViewer: true })
  if (!access) return denied
  if(access.whitelist)access.catalog=catalog
  const buckets = readAllBuckets()
    .filter((bucket) => bucket.scope === 'self' && bucket.scope === scope)
    .filter((bucket) => !currentProject || bucket.projectKey === currentProject)
  const items = []
  const gaps = new Set()
  let projects = 0
  for (const bucket of buckets) {
    // 白名单模式下先把可核验的允许来源过滤出来；没有一条允许来源就不算一个项目，
    // 且不让被截掉/被禁用的第四条影响 hint。
    let allowedLive = false
    if (access.whitelist) {
      allowedLive = collectEvidence({ scope, projectKey: bucket.projectKey, access, now }).length > 0
      if (!allowedLive) continue
    }
    projects += 1
    const hint = hintWithAccess({ scope, projectKey: bucket.projectKey, query, access, sessionId, now })
    hint.gaps.forEach((gap) => gaps.add(gap))
    const visible = new Map(collectEvidence({ scope, projectKey: bucket.projectKey, query: null, access, now }).map((entry) => [entry.key, entry]))
    const pick = (keys, kind) => keys.slice(0, 3).forEach((key) => {
      const entry = visible.get(key)
      if (entry) items.push({ projectKey: bucket.projectKey, kind, entry })
    })
    pick(hint.prefer, 'prefer')
    pick(hint.reject, 'reject')
    pick(hint.history, 'history')
    pick(hint.proposed, 'proposed')
    pick(hint.undecided, 'undecided')
    pick(hint.executed, 'executed')
  }
  if (!projects) gaps.add('no_evidence')
  return { items, gaps: [...gaps], projects }
}

/** 采集侧入口：普通模式仍受旧开关约束；projectBound=true 只给主控已核验的稳定 project: 键开绿灯。 */
export function shadowTurn({
  sessionId, turn, scope, projectKey,
  userLines = null, assistantLines = null, userText = '', assistantText = '',
  time, userSeq = null, assistantSeq = null, calls = [], viewer = null, projectBound = false, window = null,
} = {}) {
  const reservedProject = typeof projectKey === 'string' && projectKey.startsWith('project:')
  if (projectBound === true) {
    if (!isStableProjectKey(projectKey)) return { skipped: 'project' }
  } else {
    // 新命名空间必须由主控绑定并显式 projectBound:true；旧环境开关不能自动放行。
    if (reservedProject) return { skipped: 'project' }
    if (!evidenceEnabled()) return { skipped: 'disabled' }
  }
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
    const alive = candidates.filter((candidate) => {
      const live = currentEvidence(candidate, owner, now)
      if (!live.readable) return false
      if (projectBound === true) return live.level === 0 && live.atom?.source?.projectId === projectKey
      return true
    })
    if (!alive.length) return projectBound === true ? { added: 0, superseded: 0, skipped: 'binding' } : { added: 0, superseded: 0 }
    try { scrubEvidence({ scope, projectKey, viewer: owner, sessionId, now }) } catch {}
    return indexCandidates(alive, { scope, projectKey, now, viewer: owner, sessionId, projectBound: projectBound === true, window })
  } catch (error) {
    console.warn('[memory-brain] 证据索引写入失败：', error?.message ?? error)
    return { skipped: 'error' }
  }
}

export function evidenceExists() {
  return existsSync(EVIDENCE_PATH)
}
