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
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const EXCHANGE_DIR_NAME = 'exchange'
export const EXCHANGE_VERSION = 1
export const DIRS = ['dsh->qq', 'qq->dsh']
/** 收件箱里最多留多少份包（按天算，一个月足够回看）。 */
export const INBOX_KEEP = 60

const sha = (text) => crypto.createHash('sha256').update(String(text)).digest('hex')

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

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

/** 回执：追加写，坏行跳过，旧行不删（裁剪另开函数）。 */
export function readReceipts(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line) } catch { return null } })
    .filter(Boolean)
}

export function appendReceipt(file, receipt) {
  const row = {
    version: EXCHANGE_VERSION,
    key: String(receipt?.key || ''),
    dir: String(receipt?.dir || ''),
    day: String(receipt?.day || ''),
    slot: String(receipt?.slot || ''),
    stage: String(receipt?.stage || 'acknowledged'),
    items: Number(receipt?.items) || 0,
    at: Number(receipt?.at) || Date.now(),
    // 包的取包时刻：水位要用它、不是用 at（回执写入时刻）。留下它，桥接那边
    // 就能把水位退回到「这批包是什么时候取的」，取包→投递之间的新记忆不会漏。
    bundleAt: Number(receipt?.bundleAt) || 0,
    note: String(receipt?.note || '').slice(0, 200),
  }
  if (!row.key) return null
  ensureDir(path.dirname(file))
  fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
  return row
}

export function receiptOf(receipts, key, stage = '') {
  return (receipts || []).filter((r) => r.key === key && (!stage || r.stage === stage)).pop() || null
}

/** 水位：只有拿到回执才前移，且不倒退。 */
export function readWatermarks(file) {
  const raw = readJson(file)
  const out = {}
  for (const dir of DIRS) {
    const at = Number(raw?.watermarks?.[dir])
    if (Number.isFinite(at) && at > 0) out[dir] = at
  }
  return out
}

export function writeWatermarks(file, watermarks) {
  const next = { version: EXCHANGE_VERSION, watermarks: { ...(watermarks || {}) } }
  ensureDir(path.dirname(file))
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return next
}

/**
 * 收件：把收件箱里还没回执过的包读出来。
 * 同一份包只会返回一次；坏包记 `rejected` 回执后也不再重复。
 */
export function drainInbox(root, { now = Date.now(), limit = 12 } = {}) {
  const p = exchangePaths(root)
  let names = []
  try { names = fs.readdirSync(p.inbox) } catch { return { taken: [], rejected: [] } }
  const receipts = readReceipts(p.receipts)
  // 只把「已经收下」或「判为坏包」算收到。桥接投递时会先给同一个 key 写一条
  // `staged`（它那边「投进收件箱了」的记账），如果按 key 一刀切，那条 staged
  // 会把还没被收下的包也一起挡掉 —— 结果就是永远等不到 `acknowledged`。
  const seen = new Set(
    receipts
      .filter((r) => ['acknowledged', 'rejected'].includes(String(r.stage || 'acknowledged')))
      .map((r) => r.key),
  )
  const taken = []
  const rejected = []
  for (const name of names.filter((n) => n.endsWith('.json') && !n.endsWith('.tmp')).sort()) {
    const file = path.join(p.inbox, name)
    const payload = readJson(file)
    if (!payload || !payload.key) {
      // 坏包：记一条 rejected，免得每轮都重试同一颗坏文件。
      // 已经记过的就不再算「这一轮新处理的」，否则日志里会一直报同一颗坏文件。
      const key = 'bad:' + sha(name).slice(0, 16)
      if (!seen.has(key)) {
        appendReceipt(p.receipts, { key, dir: String(payload?.dir || ''), stage: 'rejected', at: now, note: '包读不出来' })
        seen.add(key)
        rejected.push(name)
      }
      continue
    }
    const key = String(payload.key)
    if (seen.has(key)) continue
    taken.push({ key, dir: String(payload.dir || ''), day: String(payload.day || ''), slot: String(payload.slot || ''),
      at: Number(payload.at) || 0, bundleAt: Number(payload.bundleAt) || 0, items: Array.isArray(payload.items) ? payload.items : [],
      text: String(payload.text || ''), truncated: Boolean(payload.truncated) })
    if (taken.length >= limit) break
  }
  return { taken, rejected }
}

/** 收下之后写回执（`acknowledged` 是「我这边真的收到并落盘了」的意思）。 */
export function acknowledge(root, bundle, { now = Date.now() } = {}) {
  const p = exchangePaths(root)
  const dir = String(bundle?.dir || '')
  const key = String(bundle?.key || '')
  if (!key) return null
  const row = appendReceipt(p.receipts, {
    key, dir, day: bundle.day, slot: bundle.slot, stage: 'acknowledged',
    items: (bundle.items || []).length, at: now,
    // 取包时刻（桥接造包时写进 payload.at）：水位跟它走，不跟回执写入时刻走。
    bundleAt: Number(bundle.at) || 0,
  })
  // 水位跟着回执走：同一方向取最大，且优先用「取包时刻」，免得这段新记忆被跳过。
  // 包里有 bundleAt（桥接在 payload 上另存的取包时刻）就用它；老包只有 at，
  // 那个 at 是造包/投递时刻，仍比用回执写入时刻更接近真相。
  const marks = readWatermarks(p.watermarks)
  if (DIRS.includes(dir)) {
    const basis = Number(bundle.bundleAt) || Number(bundle.at) || now
    marks[dir] = Math.max(Number(marks[dir]) || 0, basis)
    writeWatermarks(p.watermarks, marks)
  }
  return row
}

/** 桌面这一侧的出站包（等桥来接）。 */
export function writeOutboxBundle(root, dir, key, payload) {
  const p = exchangePaths(root)
  const folder = path.join(p.outbox, dirFolder(dir))
  ensureDir(folder)
  const file = path.join(folder, key + '.json')
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return file
}

/** 列出某个方向还没被回执过的出站包（桥接取走后会写 staged/acknowledged）。 */
export function listOutbox(root, dir, { now = Date.now() } = {}) {
  const p = exchangePaths(root)
  const folder = path.join(p.outbox, dirFolder(dir))
  let names = []
  try { names = fs.readdirSync(folder) } catch { return [] }
  const receipts = readReceipts(p.receipts)
  const seen = new Set(receipts.map((r) => r.key))
  return names.filter((n) => n.endsWith('.json') && !n.endsWith('.tmp')).sort()
    .map((name) => ({ file: path.join(folder, name), payload: readJson(path.join(folder, name)) }))
    .filter((item) => item.payload && !seen.has(String(item.payload.key || '')))
}

/**
 * 把收件箱里够旧的包挪走（不是删，是归档到 `inbox/old/`）。
 * 只挪已经有回执的：没确认过的包永远不动。
 */
export function archiveInbox(root, { keep = INBOX_KEEP, now = Date.now() } = {}) {
  const p = exchangePaths(root)
  let names = []
  try { names = fs.readdirSync(p.inbox) } catch { return { archived: 0 } }
  const files = names.filter((n) => n.endsWith('.json') && !n.endsWith('.tmp')).sort()
  if (files.length <= keep) return { archived: 0 }
  const receipts = new Set(readReceipts(p.receipts).map((r) => r.key))
  const old = path.join(p.inbox, 'old')
  let archived = 0
  for (const name of files.slice(0, files.length - keep)) {
    const file = path.join(p.inbox, name)
    const payload = readJson(file)
    // 没有回执的包不归档：那等于把它挪出了可见范围。
    if (payload?.key && !receipts.has(String(payload.key))) continue
    ensureDir(old)
    try { fs.renameSync(file, path.join(old, name)); archived += 1 } catch { /* 挪不动就留着 */ }
  }
  return { archived }
}
