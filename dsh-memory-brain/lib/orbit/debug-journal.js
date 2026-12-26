/**
 * 按需调试流水（默认关闭，只有显式 enabled === true 才工作）。
 *
 * 与旧 journal/ 完全分开：这里只写 ROOT/debug-journal/YYYY-MM-DD.jsonl，
 * 旧流水既不读取也不改写。每行只保留排查所需的最小元数据：会话摘要 ID、
 * 事件类型/轮次/序号/步骤/事件时刻、内容字符数合计、规范化的工具名和
 * 结束原因种类。消息正文、工具参数、原始错误文本都不会进入文件。
 *
 * 滚动保留：今天及之前 6 个自然日（共 7 天）；到期清理只针对同时满足
 * “本模块 marker、完整合法 JSONL 格式、合法日历日期文件名、目标位于
 * 物理目录内且是单链接普通文件”的本模块文件。陌生文件、坏文件、链接、
 * 重解析目录一律不碰。写入、追加核验与清理都在同一个目录级共享租约内完成。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { memoryDataDir } from './portable.js'
import { withFileLease } from './file-transaction.js'

const DIRECTORY_NAME = 'debug-journal'
const LEASE_NAME = '.lease'
const VERSION = 1
const MARKER = 'dsh-memory-brain-debug-journal'
const DAY_MS = 24 * 60 * 60 * 1000
const RETAIN_CALENDAR_DAYS = 7
const JOURNAL_NAME = /^(\d{4}-\d{2}-\d{2})\.jsonl$/
const SESSION_DIGEST = /^[a-f0-9]{16}$/
const TOOL_NAME = /^(?!.*(?:sk[-_]|token[-_]|secret[-_]|\d{6}))[A-Za-z][A-Za-z0-9_.-]{0,63}$/i
const EVENT_TYPES = new Set(['user', 'assistant', 'tool', 'turn-end'])
const ALLOWED_KEYS = new Set(['v', 'module', 'session', 't', 'turn', 'seq', 'step', 'at', 'chars', 'name', 'kind'])
const REASON_KINDS = new Set([
  'completed', 'max-tokens', 'aborted', 'error', 'blocked', 'interrupted',
  'cancelled', 'canceled', 'refusal', 'timeout', 'length', 'stop',
])

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isCount = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isTime = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function codedError(code) {
  return Object.assign(new Error(code), { code })
}

function fail(code) {
  throw codedError(code)
}

function samePath(left, right) {
  const a = path.resolve(String(left))
  const b = path.resolve(String(right))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function validNow(now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) return false
  const date = new Date(now)
  if (!Number.isFinite(date.getTime())) return false
  const year = date.getFullYear()
  return year >= 1 && year <= 9999
}

function dayKeyOf(now) {
  const date = new Date(now)
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 把合法日历日期转成 UTC 日序号；非法日期（如 02-30）返回 null。 */
function dateSerialOf(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return Math.floor(date.getTime() / DAY_MS)
}

function sessionDigest(sessionId) {
  let raw
  try {
    raw = typeof sessionId === 'string' ? sessionId : sessionId === null || sessionId === undefined ? '' : String(sessionId)
  } catch {
    return null
  }
  if (!raw.trim()) return null
  // 域分离摘要：只用于把同一会话的调试事件归到一起，不能反推出原始会话 ID。
  return crypto.createHash('sha256').update('dsh-memory-brain/debug-journal\0').update(raw, 'utf8').digest('hex').slice(0, 16)
}

function normalizedToolName(value) {
  if (typeof value !== 'string') return 'unknown'
  let name
  try {
    name = value.normalize('NFKC').trim()
  } catch {
    return 'unknown'
  }
  // 只接受规范化后的标识符字符；夹带空格、引号、换行、标点或正文的“名字”
  // 不尝试抽字符拼回，直接归为 unknown，避免借工具名夹带消息/参数。
  return TOOL_NAME.test(name) ? name : 'unknown'
}

function normalizedKind(record) {
  let raw
  try {
    if (isObject(record.reason) && record.reason.kind !== undefined) raw = record.reason.kind
    else if (typeof record.reason === 'string') raw = record.reason
    else if (record.kind !== undefined) raw = record.kind
  } catch {
    raw = undefined
  }
  if (typeof raw !== 'string') return 'unknown'
  try {
    const kind = raw.normalize('NFKC').trim().toLowerCase()
    return REASON_KINDS.has(kind) ? kind : 'other'
  } catch {
    return 'other'
  }
}

function countCharacters(record) {
  let total = 0
  try {
    if (typeof record.text === 'string') total += record.text.length
    if (typeof record.args === 'string') total += record.args.length
  } catch { /* 读取异常时不复制任何原文，只报告 0 */ }
  return Number.isSafeInteger(total) && total >= 0 ? total : 0
}

/** 构造唯一允许落盘的行；绝不展开 record，也不携带未知字段。 */
function buildEntry(sessionId, record) {
  if (!isObject(record)) return null
  let type
  try { type = record.t } catch { return null }
  if (typeof type !== 'string' || !EVENT_TYPES.has(type)) return null
  const session = sessionDigest(sessionId)
  if (!session) return null
  const row = { v: VERSION, module: MARKER, session, t: type }
  for (const field of ['turn', 'seq', 'step']) {
    let value
    try { value = record[field] } catch { value = undefined }
    if (isCount(value)) row[field] = value
  }
  try {
    if (isTime(record.at)) row.at = record.at
  } catch { /* 无效事件时间不落 */ }
  row.chars = countCharacters(record)
  if (type === 'tool') row.name = normalizedToolName(record.name)
  if (type === 'turn-end') row.kind = normalizedKind(record)
  return row
}

function validOwnedRow(row) {
  if (!isObject(row)) return false
  for (const key of Object.keys(row)) if (!ALLOWED_KEYS.has(key)) return false
  if (row.v !== VERSION || row.module !== MARKER) return false
  if (typeof row.session !== 'string' || !SESSION_DIGEST.test(row.session)) return false
  if (!EVENT_TYPES.has(row.t)) return false
  for (const field of ['turn', 'seq', 'step']) {
    if (hasOwn(row, field) && !isCount(row[field])) return false
  }
  if (hasOwn(row, 'at') && !isTime(row.at)) return false
  if (!isCount(row.chars)) return false
  if (row.t === 'tool') {
    if (typeof row.name !== 'string' || !TOOL_NAME.test(row.name)) return false
  } else if (hasOwn(row, 'name')) return false
  if (row.t === 'turn-end') {
    if (typeof row.kind !== 'string' || !(REASON_KINDS.has(row.kind) || row.kind === 'other' || row.kind === 'unknown')) return false
  } else if (hasOwn(row, 'kind')) return false
  return true
}

/** 只有每一非空行都是本模块当前格式，文件才可被认作本模块流水。 */
function isOwnedJournalBytes(bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return false }
  let rows = 0
  for (const line of text.split('\n')) {
    if (line === '') continue
    if (line.endsWith('\r')) return false
    let row
    try { row = JSON.parse(line) } catch { return false }
    if (!validOwnedRow(row)) return false
    rows += 1
  }
  return rows > 0
}

// The configured data root itself can be an existing Windows directory junction
// (e.g. after a volume move). Pin its physical location on the first enabled
// write. A second link inside the root, or a later redirection, is not allowed.
let pinnedRoot
function resolveJournalDirectory() {
  let root
  try { root = memoryDataDir() } catch { fail('unsafe-root') }
  if (typeof root !== 'string' || !path.isAbsolute(root)) fail('unsafe-root')

  let rootStat = null
  try { rootStat = fs.lstatSync(root) }
  catch (error) { if (error?.code !== 'ENOENT') fail('unsafe-root') }
  if (rootStat && !rootStat.isDirectory() && !(process.platform==='win32' && rootStat.isSymbolicLink())) fail('unsafe-root')
  if (!rootStat) {
    try { fs.mkdirSync(root, { recursive: true }) } catch { fail('mkdir-failed') }
  }

  const physical=fs.realpathSync(root)
  if (!fs.lstatSync(physical).isDirectory() || (pinnedRoot && !samePath(pinnedRoot,physical))) fail('unsafe-root')
  pinnedRoot=physical
  const dir = path.join(physical, DIRECTORY_NAME)
  let dirStat = null
  try { dirStat = fs.lstatSync(dir) }
  catch (error) { if (error?.code !== 'ENOENT') fail('unsafe-directory') }
  if (dirStat && (!dirStat.isDirectory() || dirStat.isSymbolicLink())) fail('unsafe-directory')
  if (!dirStat) {
    try { fs.mkdirSync(dir, { recursive: false }) } catch (error) {
      // 另一个进程可能已建好；只有随后复核确是物理目录才接受。
      if (error?.code !== 'EEXIST') fail('mkdir-failed')
    }
  }
  let verified
  try { verified = fs.lstatSync(dir) } catch { fail('unsafe-directory') }
  if (!verified.isDirectory() || verified.isSymbolicLink()) fail('unsafe-directory')

  let rootReal
  let dirReal
  try {
    rootReal = fs.realpathSync(root)
    dirReal = fs.realpathSync(dir)
  } catch { fail('unsafe-directory') }
  if (!samePath(rootReal,physical) || !samePath(dirReal, path.join(rootReal, DIRECTORY_NAME))) fail('unsafe-directory')
  return { root, rootReal, dir, dirReal }
}

/** 返回绝对目标并拒绝符号链接、junction/重解析目录逃逸及多链接（硬链接）文件。 */
function inspectRegularChild(dirReal, name) {
  if (typeof name !== 'string' || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    return { ok: false }
  }
  const target = path.resolve(dirReal, name)
  const expected = path.join(dirReal, name)
  if (!path.isAbsolute(target) || !samePath(target, expected) || !samePath(path.dirname(target), dirReal)) {
    return { ok: false }
  }
  let stats
  try { stats = fs.lstatSync(target) } catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, exists: false, target }
    return { ok: false }
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) return { ok: false }
  let real
  try { real = fs.realpathSync(target) } catch { return { ok: false } }
  if (!samePath(real, target)) return { ok: false }
  return { ok: true, exists: true, target, stats }
}

function pruneExpired(dirReal, todaySerial) {
  let entries
  try { entries = fs.readdirSync(dirReal) } catch { return { pruned: 0, prunedFiles: [] } }
  const prunedFiles = []
  for (const name of entries.filter((entry) => JOURNAL_NAME.test(entry)).sort()) {
    const key = name.slice(0, -'.jsonl'.length)
    const serial = dateSerialOf(key)
    if (serial === null) continue
    const age = todaySerial - serial
    // 只清真正过期的过去日期；今天、前 6 天和未来日期都保留。
    if (age < RETAIN_CALENDAR_DAYS) continue

    const first = inspectRegularChild(dirReal, name)
    if (!first.ok || !first.exists) continue
    let bytes
    try { bytes = fs.readFileSync(first.target) } catch { continue }
    if (!isOwnedJournalBytes(bytes)) continue

    // 删除前再次确认绝对目标、仍是同一 inode、仍是单链接普通文件且物理路径未变。
    const final = inspectRegularChild(dirReal, name)
    if (!final.ok || !final.exists || !samePath(final.target, first.target)) continue
    if (final.stats.dev !== first.stats.dev || final.stats.ino !== first.stats.ino || final.stats.size !== first.stats.size || final.stats.ctimeMs !== first.stats.ctimeMs) continue
    const absolute = path.resolve(final.target)
    if (!path.isAbsolute(absolute) || !samePath(path.dirname(absolute), dirReal) || !samePath(absolute, final.target)) continue
    try {
      fs.unlinkSync(absolute)
      prunedFiles.push(name)
    } catch { /* 删不掉就留着，下次再判断 */ }
  }
  return { pruned: prunedFiles.length, prunedFiles }
}

/**
 * @param {unknown} enabled 必须严格等于 true 才启用；其余值零文件操作。
 * @param {unknown} sessionId 只以域分离摘要形式写入，不落原值。
 * @param {object} record 旧 capture 记录形状；只读取白名单元数据，不复制消息/参数/错误。
 * @param {number} now 毫秒时间戳，决定自然日文件名与 7 日滚动窗口。
 * @returns {{ok:boolean, skipped?:string, reason?:string, pruned:number, prunedFiles?:string[], date?:string, file?:string, written?:number}}
 */
export function appendDebugJournal(enabled, sessionId, record, now = Date.now()) {
  if (enabled !== true) return { ok: true, skipped: 'disabled', pruned: 0 }
  if (!validNow(now)) return { ok: false, reason: 'invalid-now', pruned: 0 }

  const entry = buildEntry(sessionId, record)
  if (!entry) {
    // 空/不可读会话 ID 与缺 t 的无效记录都属于主动跳过，不碰文件系统。
    let session = null
    try { session = sessionDigest(sessionId) } catch { session = null }
    return { ok: true, skipped: session ? 'invalid-record' : 'invalid-session', pruned: 0 }
  }
  const date = dayKeyOf(now)
  const todaySerial = dateSerialOf(date)
  if (todaySerial === null) return { ok: false, reason: 'invalid-now', pruned: 0 }
  const fileName = date + '.jsonl'
  const line = JSON.stringify(entry) + '\n'

  let initial
  try { initial = resolveJournalDirectory() } catch (error) { return { ok: false, reason: error?.code || 'unsafe-directory', pruned: 0 } }

  try {
    return withFileLease(path.join(initial.dirReal, LEASE_NAME), () => {
      // 拿到租约后重新解析：期间的目录替换/链接化会在这里被拒绝。
      const info = resolveJournalDirectory()
      if (!samePath(info.dirReal, initial.dirReal)) fail('unsafe-directory')

      const target = inspectRegularChild(info.dirReal, fileName)
      if (!target.ok) fail('unsafe-target')
      let before = Buffer.alloc(0)
      if (target.exists) {
        try { before = Buffer.from(fs.readFileSync(target.target)) } catch { fail('target-read-failed') }
        // 既有同名文件必须已经是本模块合法格式；陌生/损坏文件绝不追加、绝不覆盖。
        if (!isOwnedJournalBytes(before)) fail('unsafe-target')
      }
      const prefix = before.length > 0 && before[before.length - 1] !== 0x0a ? '\n' : ''
      const addition = Buffer.from(prefix + line, 'utf8')
      const expected = Buffer.concat([before, addition])

      // 写入前最后一次核对绝对目标仍在同一物理目录且仍是单链接普通文件/尚不存在。
      const ready = inspectRegularChild(info.dirReal, fileName)
      if (!ready.ok || ready.exists !== target.exists || !samePath(ready.target, target.target)) fail('unsafe-target')
      if (target.exists && (ready.stats.ino!==target.stats.ino || ready.stats.dev!==target.stats.dev || ready.stats.size!==target.stats.size || ready.stats.ctimeMs!==target.stats.ctimeMs)) fail('unsafe-target')
      try {
        const fd = fs.openSync(ready.target,ready.exists?'a':'ax',0o600)
        try {
          const st=fs.fstatSync(fd)
          if (!st.isFile() || st.nlink!==1 || st.size!==before.length || (ready.exists && (st.ino!==ready.stats.ino||st.dev!==ready.stats.dev))) fail('unsafe-target')
          fs.writeFileSync(fd,addition);fs.fsyncSync(fd)
        } finally { fs.closeSync(fd) }
      } catch { fail('write-failed') }
      let after
      try { after = Buffer.from(fs.readFileSync(ready.target)) } catch { fail('unconfirmed') }
      if (!after.equals(expected)) fail('unconfirmed')

      const cleared = pruneExpired(info.dirReal, todaySerial)
      return {
        ok: true, date, file: ready.target, written: 1,
        pruned: cleared.pruned, prunedFiles: cleared.prunedFiles,
      }
    }, { waitMs: 80 })
  } catch (error) {
    const known = new Set([
      'unsafe-root', 'unsafe-directory', 'unsafe-target', 'mkdir-failed',
      'target-read-failed', 'write-failed', 'unconfirmed',
    ])
    const reason = error?.code === 'EBUSY' ? 'writer-busy' : known.has(error?.code) ? error.code : 'write-failed'
    return { ok: false, reason, pruned: 0 }
  }
}
