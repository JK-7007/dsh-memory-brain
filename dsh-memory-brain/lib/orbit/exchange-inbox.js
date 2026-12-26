/**
 * 12:30 记忆交流的收件端（DSH 这一侧）。
 *
 * 桥接那边负责「把她那边的增量整理成一份包」并投递；这边负责三件事：
 *
 *   1. 收：把投递过来的包读出来（`exchange/inbox/*.json`），同一份只收一次（按 key 去重）；
 *   2. 回执：收下之后往共享回执日志追加一条 `acknowledged` —— 对方看到回执才敢把水位前移；
 *   3. 出：桌面这一侧的增量也整理成一份包放进 `exchange/outbox/dsh-to-qq/`，等对方来取。
 *
 * 为什么双方共用一份回执日志：两个进程在同一台机器、同一个 DSH_HOME 下跑，
 * 共用一份比各自维护一份再对账简单得多，也不会出现「两边都说自己收到了」的假绿灯。
 *
 * 边界（和方案一致）：
 *   · 只读写 `exchange/` 这一棵树，不碰主库、不碰日结；
 *   · 包坏了就当没收到，记一条 `rejected` 回执，绝不半吞；
 *   · 收件箱只按 key 去重，不做语义合并 —— 语义是人在读的时候做的。
 *
 * 0.1.8 起，回执追加、水位更新和出站落盘都在各自目标文件的短租约内完成；
 * 回执先落盘，水位随后按已确认回执推进。中途失败留下的已确认回执可在下一轮
 * 重放时恢复水位，不会重复确认，也不会悄悄倒退或覆盖未知状态。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { withFileLease as withLease, replaceVerified } from './file-transaction.js'

export const EXCHANGE_DIR_NAME = 'exchange'
export const EXCHANGE_VERSION = 1
export const DIRS = ['dsh->qq', 'qq->dsh']
/** 收件箱里最多留多少份包（按天算，一个月足够回看）。 */
export const INBOX_KEEP = 60

const INCOMING_DIR = 'qq->dsh'
const SAFE_KEY = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const CONTENT_DIGEST = /^[a-f0-9]{64}$/

const sha = (text) => crypto.createHash('sha256').update(String(text)).digest('hex')
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isSafeKey = (value) => typeof value === 'string' && SAFE_KEY.test(value) && !value.endsWith('.')
// 交换协议里的时间都是毫秒时间戳：不接收数字字符串、NaN、Infinity 或小数。
const isTime = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isPositiveTime = (value) => isTime(value) && value > 0
const isDigest = (value) => typeof value === 'string' && CONTENT_DIGEST.test(value)

// JSON 规范化：对象键递归排序，数组顺序与值原样保留，undefined 按 JSON.stringify 语义处理。
function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map((item) => stableJson(item === undefined ? null : item)).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}'
  }
  const text = JSON.stringify(value)
  return text === undefined ? 'null' : text
}

function contentOf(bundle) {
  return {
    version: bundle?.version === undefined || bundle?.version === null ? EXCHANGE_VERSION : bundle.version,
    key: bundle?.key,
    dir: bundle?.dir,
    day: typeof bundle?.day === 'string' ? bundle.day : '',
    slot: typeof bundle?.slot === 'string' ? bundle.slot : '',
    at: bundle?.at,
    bundleAt: bundle?.bundleAt === undefined || bundle?.bundleAt === null ? 0 : bundle.bundleAt,
    items: Array.isArray(bundle?.items) ? bundle.items : [],
    text: typeof bundle?.text === 'string' ? bundle.text : '',
    truncated: bundle?.truncated === true,
  }
}

function bundleDigest(bundle) {
  return sha(stableJson(contentOf(bundle)))
}

function rejectedReceiptKey(name, rawFingerprint) {
  return 'bad:' + sha(String(name) + '\0' + String(rawFingerprint)).slice(0, 16)
}

function resolveIo(io) {
  if (!io || io === fs) return fs
  return new Proxy(io, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if (value !== undefined) return typeof value === 'function' ? value.bind(target) : value
      const fallback = fs[prop]
      return typeof fallback === 'function' ? fallback.bind(fs) : fallback
    },
  })
}

function asBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
}

function errorText(error) {
  return String(error?.message ?? error)
}

export function exchangePaths(root) {
  const base = path.join(root, EXCHANGE_DIR_NAME)
  return {
    base,
    inbox: path.join(base, 'inbox'),
    outbox: path.join(base, 'outbox'),
    receipts: path.join(base, 'receipts.jsonl'),
    watermarks: path.join(base, 'watermarks.json'),
  }
}

/** Windows 文件名不能带 `>`，落盘时换成安全名；逻辑里仍用可读的方向 id。 */
export function dirFolder(dir) {
  if (dir === 'dsh->qq') return 'dsh-to-qq'
  if (dir === 'qq->dsh') return 'qq-to-dsh'
  throw new Error('未知方向：' + dir)
}

/** 回执：追加写，坏行跳过，旧行不删（裁剪另开函数）。 */
export function readReceipts(file, { io } = {}) {
  const realIo = resolveIo(io)
  let text = ''
  try { text = asBuffer(realIo.readFileSync(file)).toString('utf8') } catch { return [] }
  return text.split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line) } catch { return null } })
    .filter((row) => row && typeof row === 'object' && !Array.isArray(row))
}

// 写入路径必须区分“文件不存在”和“文件坏掉/读不到”，不能把后者当空日志覆盖或重复确认。
function readReceiptsStrict(file, io) {
  let text
  try { text = asBuffer(io.readFileSync(file)).toString('utf8') }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { throw new Error('corrupt-receipts') }
    if (!isObject(row)) throw new Error('corrupt-receipts')
    rows.push(row)
  }
  return rows
}

function normalizeReceipt(receipt) {
  const bundleAt = isPositiveTime(receipt?.bundleAt) ? receipt.bundleAt : 0
  const basis = isPositiveTime(receipt?.basis) ? receipt.basis : bundleAt
  const rawItems = receipt?.items
  return {
    version: EXCHANGE_VERSION,
    key: String(receipt?.key || ''),
    dir: String(receipt?.dir || ''),
    day: String(receipt?.day || ''),
    slot: String(receipt?.slot || ''),
    stage: String(receipt?.stage || 'acknowledged'),
    items: Number.isSafeInteger(rawItems) && rawItems >= 0 ? rawItems : 0,
    at: isTime(receipt?.at) ? receipt.at : Date.now(),
    // 包的取包时刻：水位要用它、不是用回执写入时刻。留下它，桥接那边
    // 就能把水位退回到「这批包是什么时候取的」，取包→投递之间的新记忆不会漏。
    bundleAt,
    // 有些旧包只有 at 没有 bundleAt；把当时用于推进水位的基准一并记下，
    // 这样水位写入失败后重放能从持久回执恢复同一个值（而不是误用回执写入时刻）。
    basis,
    // 归一化正文摘要：只用于判断同 key 重放是否还是同一份内容；旧回执没有它时视为未知。
    contentDigest: isDigest(receipt?.contentDigest) ? receipt.contentDigest : '',
    conflict: receipt?.conflict === true,
    conflictKey: typeof receipt?.conflictKey === 'string' ? receipt.conflictKey : '',
    note: String(receipt?.note || '').slice(0, 200),
  }
}

function appendReceiptLocked(file, row, io) {
  io.mkdirSync(path.dirname(file), { recursive: true })
  let before = Buffer.alloc(0)
  let existed = true
  try { before = asBuffer(io.readFileSync(file)) }
  catch (error) { if (error?.code === 'ENOENT') existed = false; else throw error }
  // 旧日志末行可能没有换行：补一个前导换行，避免新行与旧行粘成坏 JSON。
  const prefix = before.length > 0 && before[before.length - 1] !== 0x0a ? '\n' : ''
  const addition = Buffer.from(prefix + JSON.stringify(row) + '\n', 'utf8')
  const expected = Buffer.concat([before, addition])
  // 只有读到的当前字节能逐字节证明是“before + 本次 addition 的非空严格前缀”时，
  // 才撤销本次部分写入。完整写入（可能已落盘只是 fsync/回读报错）、读不清、
  // 被外来内容覆盖/追加/截短，全部保留现场，交回调用方报告失败。
  const restoreOwnPartial = () => {
    let current
    try { current = asBuffer(io.readFileSync(file)) } catch { return false }
    if (current.length <= before.length) return false
    if (!current.subarray(0, before.length).equals(before)) return false
    const extraLength = current.length - before.length
    if (extraLength >= addition.length) return false
    if (!current.subarray(before.length).equals(addition.subarray(0, extraLength))) return false
    // 改回之前重新读取，确认目标仍是刚才证实的同一段本次前缀；读不清或已变化就不动。
    let confirmed
    try { confirmed = asBuffer(io.readFileSync(file)) } catch { return false }
    if (!confirmed.equals(current)) return false
    try {
      if (existed) io.truncateSync(file, before.length)
      else io.unlinkSync(file)
      return true
    } catch { return false /* 撤销不成保留现场；无论如何本次不报成功 */ }
  }
  let skipRestore = false
  try {
    io.appendFileSync(file, addition)
    const fd = io.openSync(file, 'r+')
    try { io.fsyncSync(fd) } finally { io.closeSync(fd) }
    let after
    // 回读本身失败属于“此刻读不清”：不触发任何删除/截断，保留盘上现有字节。
    try { after = asBuffer(io.readFileSync(file)) } catch (error) { skipRestore = true; throw error }
    if (!after.equals(expected)) throw new Error('receipt-unconfirmed')
  } catch (error) {
    if (!skipRestore) restoreOwnPartial()
    throw error
  }
}

export function appendReceipt(file, receipt, { io } = {}) {
  const row = normalizeReceipt(receipt)
  if (!row.key) return null
  const realIo = resolveIo(io)
  return withLease(file, () => {
    appendReceiptLocked(file, row, realIo)
    return row
  }, { waitMs: 1000, io: realIo })
}

export function receiptOf(receipts, key, stage = '') {
  return (receipts || []).filter((r) => r?.key === key && (!stage || r.stage === stage)).pop() || null
}

function readWatermarksStrict(file, io) {
  let text
  try { text = asBuffer(io.readFileSync(file)).toString('utf8') }
  catch (error) { if (error?.code === 'ENOENT') return {}; throw error }
  let raw
  try { raw = JSON.parse(text) } catch { throw new Error('corrupt-watermarks') }
  if (!isObject(raw) || raw.version !== EXCHANGE_VERSION) throw new Error('corrupt-watermarks')
  const source = raw.watermarks
  if (!isObject(source)) throw new Error('corrupt-watermarks')
  const out = {}
  for (const dir of Object.keys(source)) {
    if (!DIRS.includes(dir)) throw new Error('corrupt-watermarks')
    const at = source[dir]
    // 已写出文件的每个值都必须合法；损坏的单个值不能当作“没写过”被覆盖或抬高。
    if (!isPositiveTime(at)) throw new Error('corrupt-watermarks')
    out[dir] = at
  }
  return out
}

/** 水位：只有拿到回执才前移，且不倒退。 */
export function readWatermarks(file, { io } = {}) {
  try { return readWatermarksStrict(file, resolveIo(io)) } catch { return {} }
}

export function writeWatermarks(file, watermarks, { io } = {}) {
  const realIo = resolveIo(io)
  const source = watermarks && typeof watermarks === 'object' ? watermarks : {}
  const marks = {}
  for (const [dir, at] of Object.entries(source)) {
    if (!DIRS.includes(dir) || !isPositiveTime(at)) throw new Error('invalid-watermark')
    marks[dir] = at
  }
  const next = { version: EXCHANGE_VERSION, watermarks: marks }
  return withLease(file, () => {
    // 已存在但损坏/版本未知的水位文件保持原字节，绝不借“写入”覆盖掉取证线索。
    readWatermarksStrict(file, realIo)
    realIo.mkdirSync(path.dirname(file), { recursive: true })
    replaceVerified(file, JSON.stringify(next, null, 2), { io: realIo })
    const check = readWatermarksStrict(file, realIo)
    if (!isDeepStrictEqual(check, next.watermarks)) throw new Error('watermark-unconfirmed')
    return next
  }, { waitMs: 1000, io: realIo })
}

function effectiveBasis(row) {
  // receipt.at 是确认/写入回执的时刻，不是取包时刻，永不作为水位基准。
  if (isPositiveTime(row?.bundleAt)) return row.bundleAt
  if (isPositiveTime(row?.basis)) return row.basis
  return 0
}

function advanceWatermarks(root, candidates, { io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  const wanted = (candidates || []).filter((candidate) =>
    DIRS.includes(candidate?.dir) && isPositiveTime(candidate?.basis))
  if (!wanted.length) {
    // 即使本轮没有可推进项，也要严格校验现有水位；损坏时报告失败、绝不重写。
    try { return { ok: true, changed: false, marks: readWatermarksStrict(p.watermarks, realIo) } }
    catch (error) { return { ok: false, changed: false, error: errorText(error) } }
  }
  try {
    return withLease(p.watermarks, () => {
      const before = readWatermarksStrict(p.watermarks, realIo)
      const marks = { ...before }
      let changed = false
      for (const candidate of wanted) {
        if (candidate.basis > (marks[candidate.dir] || 0)) {
          marks[candidate.dir] = candidate.basis
          changed = true
        }
      }
      if (!changed) return { ok: true, changed: false, marks: before }
      realIo.mkdirSync(path.dirname(p.watermarks), { recursive: true })
      const next = { version: EXCHANGE_VERSION, watermarks: { ...marks } }
      replaceVerified(p.watermarks, JSON.stringify(next, null, 2), {
        io: realIo,
        beforeRename: () => {
          try { return isDeepStrictEqual(readWatermarksStrict(p.watermarks, realIo), before) }
          catch { return false }
        },
      })
      const check = readWatermarksStrict(p.watermarks, realIo)
      if (!isDeepStrictEqual(check, marks)) throw new Error('watermark-unconfirmed')
      return { ok: true, changed: true, marks: check }
    }, { waitMs: 1000, io: realIo })
  } catch (error) {
    return { ok: false, changed: false, error: errorText(error) }
  }
}

// 已确认回执必须格式、方向、时间都合法；旧回执可以缺 bundleAt/basis/contentDigest，
// 但缺基准时不能被当成“时间 0”或拿 receipt.at 冒充。
function validateAcknowledgedReceipt(row) {
  if (!isObject(row)) return { ok: false, reason: 'invalid-receipt' }
  if (row.version !== EXCHANGE_VERSION) return { ok: false, reason: 'invalid-receipt-version' }
  if (!isSafeKey(row.key)) return { ok: false, reason: 'invalid-receipt-key' }
  if (!DIRS.includes(row.dir)) return { ok: false, reason: 'invalid-receipt-dir' }
  if (!isTime(row.at)) return { ok: false, reason: 'invalid-receipt-at' }
  if (row.bundleAt !== undefined && !isTime(row.bundleAt)) return { ok: false, reason: 'invalid-receipt-bundle-at' }
  if (row.basis !== undefined && !isTime(row.basis)) return { ok: false, reason: 'invalid-receipt-basis' }
  if (row.items !== undefined && !(Number.isSafeInteger(row.items) && row.items >= 0)) return { ok: false, reason: 'invalid-receipt-items' }
  if (row.day !== undefined && typeof row.day !== 'string') return { ok: false, reason: 'invalid-receipt-day' }
  if (row.slot !== undefined && typeof row.slot !== 'string') return { ok: false, reason: 'invalid-receipt-slot' }
  if (row.contentDigest !== undefined && row.contentDigest !== '' && !isDigest(row.contentDigest)) {
    return { ok: false, reason: 'invalid-receipt-digest' }
  }
  return { ok: true }
}

/** 从已落盘的 acknowledged 回执恢复水位（例如上次回执写完但水位写失败）。 */
export function repairWatermarks(root, { io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  let receipts
  try { receipts = readReceiptsStrict(p.receipts, realIo) }
  catch (error) { return { ok: false, changed: false, error: errorText(error) } }
  const candidates = []
  for (const row of receipts.filter((item) => String(item?.stage || 'acknowledged') === 'acknowledged')) {
    const valid = validateAcknowledgedReceipt(row)
    if (!valid.ok) return { ok: false, changed: false, reason: valid.reason, error: valid.reason, marks: readWatermarks(p.watermarks, { io: realIo }) }
    const basis = effectiveBasis(row)
    if (!isPositiveTime(basis)) {
      // 旧回执只有确认时间（或值为负/类型不对）时，水位不可信：保留现状并明确失败。
      return { ok: false, changed: false, reason: 'missing-basis', error: 'missing-basis', marks: readWatermarks(p.watermarks, { io: realIo }) }
    }
    candidates.push({ dir: row.dir, basis })
  }
  return advanceWatermarks(root, candidates, { io: realIo })
}

function validateBundle(bundle) {
  if (!isObject(bundle)) return { ok: false, reason: 'not-object' }
  if (bundle.version !== undefined && bundle.version !== null && bundle.version !== EXCHANGE_VERSION) {
    return { ok: false, reason: 'invalid-version' }
  }
  const key = bundle.key
  if (!isSafeKey(key)) return { ok: false, reason: 'unsafe-key' }
  const dir = bundle.dir
  if (!DIRS.includes(dir)) return { ok: false, reason: 'invalid-dir' }
  if (!isTime(bundle.at)) return { ok: false, reason: 'invalid-at' }
  if (bundle.bundleAt !== undefined && bundle.bundleAt !== null && !isTime(bundle.bundleAt)) {
    return { ok: false, reason: 'invalid-bundle-at' }
  }
  if (bundle.items !== undefined && !Array.isArray(bundle.items)) return { ok: false, reason: 'invalid-items' }
  if (bundle.day !== undefined && bundle.day !== null && typeof bundle.day !== 'string') return { ok: false, reason: 'invalid-day' }
  if (bundle.slot !== undefined && bundle.slot !== null && typeof bundle.slot !== 'string') return { ok: false, reason: 'invalid-slot' }
  if (bundle.text !== undefined && bundle.text !== null && typeof bundle.text !== 'string') return { ok: false, reason: 'invalid-text' }
  if (bundle.truncated !== undefined && bundle.truncated !== null && typeof bundle.truncated !== 'boolean') return { ok: false, reason: 'invalid-truncated' }
  const bundleAt = bundle.bundleAt === undefined || bundle.bundleAt === null ? 0 : bundle.bundleAt
  return { ok: true, key, dir, bundleAt, basis: bundleAt > 0 ? bundleAt : bundle.at, digest: bundleDigest(bundle) }
}

function recordRejected(p, badKey, raw, reason, now, io, extra = {}) {
  return withLease(p.receipts, () => {
    const rows = readReceiptsStrict(p.receipts, io)
    if (rows.some((row) => row?.key === badKey && ['acknowledged', 'rejected'].includes(String(row.stage || 'acknowledged')))) return false
    const row = normalizeReceipt({
      key: badKey,
      dir: typeof raw?.dir === 'string' ? raw.dir : '',
      day: typeof raw?.day === 'string' ? raw.day : '',
      slot: typeof raw?.slot === 'string' ? raw.slot : '',
      stage: 'rejected',
      items: Array.isArray(raw?.items) ? raw.items.length : 0,
      at: isTime(now) ? now : Date.now(),
      bundleAt: 0,
      basis: 0,
      contentDigest: extra.contentDigest,
      conflict: extra.conflict === true,
      conflictKey: extra.conflictKey,
      note: 'invalid package: ' + reason,
    })
    appendReceiptLocked(p.receipts, row, io)
    return true
  }, { waitMs: 1000, io })
}

/**
 * 收件：把收件箱里还没回执过的包读出来。
 * 同一份包只会返回一次；坏包记 `rejected` 回执后也不再重复。
 */
export function drainInbox(root, { now = Date.now(), limit = 12, io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  let names
  try { names = realIo.readdirSync(p.inbox) }
  catch (error) { if (error?.code === 'ENOENT') return { taken: [], rejected: [] }; throw error }
  const receipts = readReceiptsStrict(p.receipts, realIo)
  // 只把「已经收下」或「判为坏包」算收到。桥接投递时会先给同一个 key 写一条
  // `staged`（它那边「投进收件箱了」的记账），如果按 key 一刀切，那条 staged
  // 会把还没被收下的包也一起挡掉 —— 结果就是永远等不到 `acknowledged`。
  const seen = new Set(
    receipts
      .filter((r) => ['acknowledged', 'rejected'].includes(String(r.stage || 'acknowledged')))
      .map((r) => r.key),
  )
  const acknowledgedByKey = new Map()
  for (const row of receipts) {
    if (String(row?.stage || 'acknowledged') === 'acknowledged' && typeof row.key === 'string') acknowledgedByKey.set(row.key, row)
  }
  const max = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 12
  const taken = []
  const rejected = []
  const files = names.filter((n) => typeof n === 'string' && n.endsWith('.json') && !n.endsWith('.tmp')).sort()
  for (const name of files) {
    if (taken.length >= max) break
    const file = path.join(p.inbox, name)
    let rawBytes = null
    try { rawBytes = asBuffer(realIo.readFileSync(file)) } catch (error) { if (error?.code !== 'ENOENT') rawBytes = null }
    let payload = null
    if (rawBytes) {
      try { payload = JSON.parse(rawBytes.toString('utf8')) } catch { payload = null }
    }
    const rawFingerprint = rawBytes ? sha(rawBytes) : 'unreadable'
    const badKey = rejectedReceiptKey(name, rawFingerprint)
    let contentDigest = ''
    if (rawBytes) {
      try { contentDigest = isObject(payload) ? bundleDigest(payload) : sha(rawBytes) } catch { contentDigest = sha(rawBytes) }
    }

    let reason = ''
    let validated = null
    if (!rawBytes) reason = 'unreadable'
    else if (!isObject(payload)) reason = 'invalid-json'
    else {
      validated = validateBundle({ ...payload, dir: payload.dir })
      if (!validated.ok) reason = validated.reason
      else if (validated.dir !== INCOMING_DIR) reason = 'wrong-direction'
      else if (name !== validated.key + '.json') reason = 'name-key-mismatch'
    }
    if (reason) {
      // 坏包：记一条 rejected（以文件名+原件摘要为稳定键，修好后可重新投递），
      // 已经记过的不再重复。坏包留在收件箱，不冒充已确认，也不推进任何水位。
      if (!seen.has(badKey)) {
        const added = recordRejected(p, badKey, payload, reason, isTime(now) ? now : Date.now(), realIo, { contentDigest })
        seen.add(badKey)
        if (added) rejected.push(name)
      }
      continue
    }
    const key = validated.key
    const existing = acknowledgedByKey.get(key)
    if (existing) {
      const existingValid = validateAcknowledgedReceipt(existing)
      const existingDigest = isDigest(existing?.contentDigest) ? existing.contentDigest : null
      if (existingValid.ok && existingDigest && existingDigest === validated.digest && existing.dir === INCOMING_DIR) {
        // 完全相同的规范化正文：真正重放，跳过。旧回执没有摘要时绝不冒充相同。
        continue
      }
      // 同 key 但正文/结构/旧未知摘要：显式拒绝冲突，不能借已确认 key 被静默吞掉或挪走。
      if (!seen.has(badKey)) {
        const added = recordRejected(p, badKey, payload, 'content-conflict', isTime(now) ? now : Date.now(), realIo, {
          contentDigest: validated.digest, conflict: true, conflictKey: key,
        })
        seen.add(badKey)
        if (added) rejected.push(name)
      }
      continue
    }
    const bundle = {
      version: payload.version === undefined || payload.version === null ? EXCHANGE_VERSION : payload.version,
      key, dir: validated.dir,
      day: typeof payload.day === 'string' ? payload.day : '',
      slot: typeof payload.slot === 'string' ? payload.slot : '',
      at: payload.at, bundleAt: validated.bundleAt,
      items: Array.isArray(payload.items) ? payload.items : [],
      text: typeof payload.text === 'string' ? payload.text : '',
      truncated: payload.truncated === true,
    }
    // 给同轮内并发竞争的回执冲突留原始内容指纹（不可枚举，不进入正文摘要/JSON）。
    Object.defineProperty(bundle, '_rawFingerprint', { value: rawFingerprint, enumerable: false })
    taken.push(bundle)
  }
  return { taken, rejected }
}

/**
 * 完整确认并返回内部结果（是否新建回执、水位是否成功），供轮次据此计数。
 * 先落回执再推水位；同 key 的并发重放只在第一次写 acknowledged 回执。
 */
export function acknowledgeDetailed(root, bundle, { now = Date.now(), io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  const validated = validateBundle(bundle)
  if (!validated.ok) return { ok: false, invalid: true, created: false, row: null, reason: validated.reason }
  const writeAt = isTime(now) ? now : Date.now()
  const desired = normalizeReceipt({
    key: validated.key, dir: validated.dir, day: bundle.day, slot: bundle.slot, stage: 'acknowledged',
    items: Array.isArray(bundle.items) ? bundle.items.length : 0, at: writeAt,
    bundleAt: validated.bundleAt, basis: validated.basis, contentDigest: validated.digest,
  })

  let appended
  try {
    appended = withLease(p.receipts, () => {
      const rows = readReceiptsStrict(p.receipts, realIo)
      const existing = rows.filter((row) => row?.key === desired.key && String(row.stage || 'acknowledged') === 'acknowledged').pop()
      if (existing) {
        const existingValid = validateAcknowledgedReceipt(existing)
        const sameDigest = isDigest(existing.contentDigest) && existing.contentDigest === desired.contentDigest
        if (existingValid.ok && existing.dir === desired.dir && sameDigest) {
          // 只有规范化正文摘要完全一致的新格式回执才是幂等重放；
          // 旧回执缺摘要属于“未知”，同时间/同 key 也不能冒充同一内容。
          return { created: false, row: existing }
        }
        const rawFingerprint = typeof bundle._rawFingerprint === 'string'
          ? bundle._rawFingerprint : sha(stableJson(contentOf(bundle)))
        const conflictKey = rejectedReceiptKey(desired.key + '.json', rawFingerprint)
        if (!rows.some((row) => row?.key === conflictKey)) {
          const rejected = normalizeReceipt({
            key: conflictKey, dir: desired.dir, day: desired.day, slot: desired.slot, stage: 'rejected',
            items: desired.items, at: writeAt, bundleAt: 0, basis: 0,
            contentDigest: desired.contentDigest, conflict: true, conflictKey: desired.key,
            note: 'invalid package: content-conflict',
          })
          appendReceiptLocked(p.receipts, rejected, realIo)
        }
        return { conflict: true, row: existing }
      }
      // 同一 key 之前若被拒绝过，不能悄悄改成成功；保留拒绝事实并报告冲突。
      if (rows.some((row) => row?.key === desired.key && row.stage === 'rejected')) return { conflict: true, row: null }
      appendReceiptLocked(p.receipts, desired, realIo)
      return { created: true, row: desired }
    }, { waitMs: 1000, io: realIo })
  } catch (error) {
    return { ok: false, created: false, row: null, reason: 'receipt-failed', error: errorText(error) }
  }
  if (appended.conflict) return { ok: false, created: false, row: null, reason: 'receipt-conflict', error: 'content-conflict' }

  const row = appended.row
  const advanced = advanceWatermarks(root, [{ dir: row.dir, basis: effectiveBasis(row) }], { io: realIo })
  if (!advanced.ok) {
    return { ok: false, created: appended.created, row, watermarkOk: false, reason: 'watermark-failed', error: advanced.error }
  }
  return { ok: true, created: appended.created, row, watermarkOk: true }
}

/** 收下之后写回执（`acknowledged` 是「我这边真的收到并落盘了」的意思）。 */
export function acknowledge(root, bundle, { now = Date.now(), io } = {}) {
  const detail = acknowledgeDetailed(root, bundle, { now, io })
  if (detail.invalid) return null
  if (detail.reason === 'receipt-failed') throw new Error('receipt-failed: ' + detail.error)
  if (detail.reason === 'receipt-conflict') throw Object.assign(new Error('receipt-conflict'), { code: 'ERECEIPTCONFLICT' })
  if (detail.reason === 'watermark-failed') {
    const error = new Error('watermark-failed: ' + detail.error)
    error.row = detail.row
    error.created = detail.created
    throw error
  }
  return detail.row
}

function validateOutbox(dir, key, payload) {
  if (!DIRS.includes(dir)) throw Object.assign(new Error('unknown-dir'), { code: 'EINVALIDDIR' })
  if (!isSafeKey(key)) throw Object.assign(new Error('unsafe-key'), { code: 'EUNSAFEKEY' })
  if (!isObject(payload)) throw Object.assign(new Error('payload-invalid'), { code: 'EINVALIDPAYLOAD' })
  if (payload.key !== key) throw Object.assign(new Error('payload-key-mismatch'), { code: 'EINVALIDPAYLOAD' })
  if (payload.dir !== dir) throw Object.assign(new Error('payload-dir-mismatch'), { code: 'EINVALIDPAYLOAD' })
  if (!isTime(payload.at)) throw Object.assign(new Error('payload-at-invalid'), { code: 'EINVALIDPAYLOAD' })
  if (payload.bundleAt !== undefined && payload.bundleAt !== null && !isTime(payload.bundleAt)) {
    throw Object.assign(new Error('payload-bundle-at-invalid'), { code: 'EINVALIDPAYLOAD' })
  }
}

/** 桌面这一侧的出站包（等桥来接）。同 key 同内容幂等；异内容显式冲突且绝不覆盖原件。 */
export function writeOutboxBundle(root, dir, key, payload, { io } = {}) {
  validateOutbox(dir, key, payload)
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  const folder = path.join(p.outbox, dirFolder(dir))
  const file = path.join(folder, key + '.json')
  return withLease(file, () => {
    let existingBytes = null
    try { existingBytes = asBuffer(realIo.readFileSync(file)) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existingBytes !== null) {
      let existing
      try { existing = JSON.parse(existingBytes.toString('utf8')) } catch { existing = undefined }
      if (existing !== undefined && isDeepStrictEqual(existing, payload)) {
        return { ok: true, status: 'ok', written: false, idempotent: true, file }
      }
      throw Object.assign(new Error('outbox-conflict: same key has different content'), {
        code: 'EOUTBOXCONFLICT', status: 'conflict', conflict: true, file,
      })
    }
    realIo.mkdirSync(folder, { recursive: true })
    replaceVerified(file, JSON.stringify(payload, null, 2), {
      io: realIo,
      beforeRename: () => {
        try { realIo.readFileSync(file); return false }
        catch (error) { return error?.code === 'ENOENT' }
      },
    })
    const written = JSON.parse(asBuffer(realIo.readFileSync(file)).toString('utf8'))
    if (!isDeepStrictEqual(written, payload)) {
      throw Object.assign(new Error('outbox-unconfirmed'), { code: 'EUNCONFIRMED', file })
    }
    return { ok: true, status: 'ok', written: true, idempotent: false, file }
  }, { waitMs: 2000, io: realIo })
}

/** 列出某个方向还没被回执过的出站包（桥接取走后会写 staged/acknowledged）。 */
export function listOutbox(root, dir, { now = Date.now(), io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  const folder = path.join(p.outbox, dirFolder(dir))
  let names = []
  try { names = realIo.readdirSync(folder) } catch { return [] }
  const receipts = readReceipts(p.receipts, { io: realIo })
  const seen = new Set(receipts.map((r) => r.key))
  return names.filter((n) => typeof n === 'string' && n.endsWith('.json') && !n.endsWith('.tmp')).sort()
    .map((name) => {
      let payload = null
      try { payload = JSON.parse(asBuffer(realIo.readFileSync(path.join(folder, name))).toString('utf8')) } catch { payload = null }
      return { file: path.join(folder, name), payload }
    })
    .filter((item) => item.payload && !seen.has(String(item.payload.key || '')))
}

/**
 * 把收件箱里够旧的包挪走（不是删，是归档到 `inbox/old/`）。
 * 只挪已经有 acknowledged 回执、且文件名/key/方向/规范化正文摘要全部一致的包：
 * 未确认、坏包、旧回执无摘要、以及同名被改写过的冲突包永远不动。
 */
export function archiveInbox(root, { keep = INBOX_KEEP, now = Date.now(), io } = {}) {
  const p = exchangePaths(root)
  const realIo = resolveIo(io)
  let names
  try { names = realIo.readdirSync(p.inbox) } catch { return { archived: 0 } }
  const files = names.filter((n) => typeof n === 'string' && n.endsWith('.json') && !n.endsWith('.tmp')).sort()
  if (files.length <= keep) return { archived: 0 }
  const receipts = readReceipts(p.receipts, { io: realIo })
  const acked = new Map()
  for (const row of receipts) {
    if (String(row?.stage || 'acknowledged') === 'acknowledged' && typeof row.key === 'string') acked.set(row.key, row)
  }
  const old = path.join(p.inbox, 'old')
  let archived = 0
  for (const name of files.slice(0, files.length - keep)) {
    const file = path.join(p.inbox, name)
    let initialBytes
    try { initialBytes = asBuffer(realIo.readFileSync(file)) } catch { continue }
    let payload
    try { payload = JSON.parse(initialBytes.toString('utf8')) } catch { continue }
    if (!isObject(payload)) continue
    const validated = validateBundle(payload)
    if (!validated.ok || validated.dir !== INCOMING_DIR || name !== validated.key + '.json') continue
    const ack = acked.get(validated.key)
    if (!ack || !validateAcknowledgedReceipt(ack).ok) continue
    if (ack.dir !== INCOMING_DIR || !isDigest(ack.contentDigest) || ack.contentDigest !== validated.digest) continue
    const dest = path.join(old, name)
    try {
      realIo.mkdirSync(old, { recursive: true })
      realIo.lstatSync(dest)
      // old 已有同名（无论内容是什么）就保留两边，绝不覆盖或借冲突删除原件。
      continue
    } catch (error) {
      if (error?.code !== 'ENOENT') continue
    }
    try {
      // 以 old/name 本身为目标租约，让同一归档目标的并发进程排队；不同包可并行。
      archived += withLease(dest, () => {
        // 持锁后重新读取/校验源，不能用锁外看到的旧内容决定删哪个原件。
        let sourceBytes
        let sourceStat
        try {
          sourceBytes = asBuffer(realIo.readFileSync(file))
          sourceStat = realIo.lstatSync(file, { bigint: true })
        } catch { return 0 }
        if (!sourceBytes.equals(initialBytes) || !sourceStat.isFile() || sourceStat.isSymbolicLink()) return 0
        // linkSync 排他创建 old 目标：同名已存在会 EEXIST，不会像 rename 那样替换。
        // 先确保归档硬链已存在，然后核对内容与 inode，最后才允许移出 inbox 原件。
        try { realIo.linkSync(file, dest) } catch { return 0 }
        let savedBytes
        let savedStat
        try {
          savedBytes = asBuffer(realIo.readFileSync(dest))
          savedStat = realIo.lstatSync(dest, { bigint: true })
        } catch { return 0 /* 读不清就两边都保留 */ }
        if (!savedBytes.equals(sourceBytes) || !savedStat.isFile() || savedStat.isSymbolicLink()) return 0
        if (savedStat.dev !== sourceStat.dev || savedStat.ino !== sourceStat.ino) return 0
        // 移出前再次核对 inbox 原件和 old 归档都仍是同一 inode、同一字节；任何变化都停手。
        try {
          const finalSource = asBuffer(realIo.readFileSync(file))
          const finalSourceStat = realIo.lstatSync(file, { bigint: true })
          const finalSaved = asBuffer(realIo.readFileSync(dest))
          const finalSavedStat = realIo.lstatSync(dest, { bigint: true })
          if (!finalSource.equals(sourceBytes) || !finalSaved.equals(sourceBytes)) return 0
          if (finalSourceStat.dev !== sourceStat.dev || finalSourceStat.ino !== sourceStat.ino) return 0
          if (finalSavedStat.dev !== sourceStat.dev || finalSavedStat.ino !== sourceStat.ino) return 0
          if (!finalSourceStat.isFile() || !finalSavedStat.isFile()) return 0
          realIo.unlinkSync(file)
          return 1
        } catch { return 0 /* 确认或移出失败：原件保留，归档副本也保留 */ }
      }, { waitMs: 1000, io: realIo })
    } catch { /* 租约忙或失败：不把未确认的包算作已归档 */ }
  }
  return { archived }
}
