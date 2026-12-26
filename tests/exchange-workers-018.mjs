// Offline exchange integrity and real multiprocess tests.
//   node tests/exchange-workers-018.mjs             test the current checkout
//   node tests/exchange-workers-018.mjs --baseline  read-only public 0.1.7 source
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const testsDir = dirname(fileURLToPath(import.meta.url))
const copyRoot = realpathSync(dirname(testsDir))
const repoRoot = realpathSync(dirname(copyRoot))
const reportsDir = join(copyRoot, 'reports', 'green')
const baselineMode = process.argv.includes('--baseline')
const targetRoot = baselineMode
  ? join(repoRoot, '记忆测绘-GitHub发布', '01-仓库源码', 'dsh-memory-brain')
  : join(copyRoot, 'dsh-memory-brain')
const targetVersion = JSON.parse(readFileSync(join(targetRoot, 'package.json'), 'utf8')).version
const targetLabel = baselineMode ? `public-${targetVersion}-readonly` : `dev-${targetVersion}-copy`
const workerFile = join(testsDir, 'exchange-child-018.mjs')
const NOW = Date.parse('2026-12-25T12:30:00+08:00')
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

mkdirSync(reportsDir, { recursive: true })
const reportsReal = realpathSync(reportsDir)
assert.equal(reportsReal, reportsDir)
const runRoot = realpathSync(mkdtempSync(join(reportsReal, 'run-')))
const runIdentity = statSync(runRoot, { bigint: true })
assert.equal(dirname(runRoot), reportsReal)
for (const key of Object.keys(process.env)) {
  if (/^(MEMORY_BRAIN_|DSH_|QQ_BRIDGE_|MNEMON_HOME$|HEART_STATE$|GREEN_)/i.test(key)) delete process.env[key]
}
process.env.DSH_HOME = join(runRoot, 'env')
process.env.MEMORY_BRAIN_DATA_DIR = join(runRoot, 'memory-data')
process.env.MEMORY_BRAIN_EXCHANGE_DIR = join(runRoot, 'explicit-exchange')
mkdirSync(process.env.DSH_HOME, { recursive: true })
mkdirSync(process.env.MEMORY_BRAIN_DATA_DIR, { recursive: true })

const targetModule = async (name) => import(pathToFileURL(join(targetRoot, 'lib', 'orbit', name)).href)
const inbox = await targetModule('exchange-inbox.js')
const exchangeRound = await targetModule('exchange-round.js')

function listRelative(dir, prefix = '') {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listRelative(join(dir, entry.name), rel))
    else out.push(rel)
  }
  return out
}

function assertNoWorkLeftovers(dir, label) {
  const leftovers = listRelative(dir).filter((name) => /\.tmp(?:$|\.)|\.lock$|\.reap-\d+$/i.test(name))
  assert.deepEqual(leftovers, [], `${label}: temp/lock leftovers remain`)
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

function validIncoming(key, overrides = {}) {
  return {
    version: 1, key, dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 1000, bundleAt: 900, items: [{ id: `${key}:a`, text: '合成交换内容' }],
    ...overrides,
  }
}

function rawReceipts(root) {
  const file = inbox.exchangePaths(root).receipts
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
}

function ackReceipts(root, key) {
  return rawReceipts(root).filter((row) => row.stage === 'acknowledged' && (!key || row.key === key))
}

function errorText(threw) {
  return threw ? `${threw.code ?? ''} ${threw.message ?? ''}` : ''
}

function samePath(a, b) {
  const left = resolve(String(a)), right = resolve(String(b))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isOutboxSuccess(returned) {
  if (typeof returned === 'string') return returned.length > 0
  return Boolean(returned && (returned.ok === true || returned.status === 'ok' || returned.written === true || returned.idempotent === true))
}

function isOutboxConflict(result) {
  if (result.threw) return /conflict|冲突|exist|不同|mismatch|EEXIST|already/i.test(errorText(result.threw))
  const value = result.value
  if (!value || typeof value !== 'object') return false
  if (value.ok === true) return false
  return value.conflict === true || value.status === 'conflict' || /conflict|冲突|exist|不同|mismatch/i.test(String(value.reason ?? value.error ?? ''))
}

// ---------------------------------------------------------------------------
// Worker IPC lifecycle: every child must exit, including on assertion failure.
// ---------------------------------------------------------------------------
const liveChildren = new Set()

function startWorker(mode, env) {
  const child = fork(workerFile, [mode], {
    env: { ...process.env, GREEN_TARGET_ROOT: targetRoot, ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    serialization: 'json',
  })
  liveChildren.add(child)
  const messages = []
  const waiters = []
  let stderr = ''
  let stdout = ''
  let exitInfo = null
  const exitWaiters = []
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
  child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-4000) })
  child.on('message', (message) => {
    messages.push(message)
    for (let i = 0; i < waiters.length; i++) {
      if (!waiters[i].predicate(message)) continue
      const waiter = waiters.splice(i, 1)[0]
      clearTimeout(waiter.timer)
      waiter.resolve(message)
      break
    }
    if (message?.type === 'fatal') {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(`worker ${mode} fatal: ${JSON.stringify(message)} stderr=${stderr}`))
      }
    }
  })
  child.on('error', (error) => {
    for (const waiter of waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(error) }
  })
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal }
    liveChildren.delete(child)
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(`worker ${mode} exited before ${waiter.label}: code=${code} signal=${signal} stderr=${stderr} stdout=${stdout}`))
    }
    for (const resolve of exitWaiters.splice(0)) resolve(exitInfo)
  })
  const handle = {
    mode, child, messages,
    get exitInfo() { return exitInfo },
    get stderr() { return stderr },
    waitFor(predicate, label, timeoutMs = 15000) {
      const existing = messages.find(predicate)
      if (existing) return Promise.resolve(existing)
      if (exitInfo) return Promise.reject(new Error(`worker ${mode} already exited before ${label}: ${JSON.stringify(exitInfo)} stderr=${stderr}`))
      return new Promise((resolve, reject) => {
        const waiter = { predicate, label, resolve, reject }
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`worker ${mode} timed out waiting for ${label}; messages=${JSON.stringify(messages)} stderr=${stderr}`))
        }, timeoutMs)
        waiters.push(waiter)
      })
    },
    ready(timeoutMs) { return handle.waitFor((m) => m.type === 'ready', 'ready', timeoutMs) },
    result(timeoutMs) { return handle.waitFor((m) => m.type === 'result', 'result', timeoutMs) },
    send(message) { if (!exitInfo) child.send(message) },
    go() { handle.send({ type: 'go' }) },
    async close() {
      if (!exitInfo) {
        try { handle.go() } catch {}
        try { child.disconnect() } catch {}
      }
      if (exitInfo) return exitInfo
      await Promise.race([
        new Promise((resolve) => exitWaiters.push(resolve)),
        new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
      ])
      if (!exitInfo) {
        child.kill()
        await new Promise((resolve) => {
          if (exitInfo) resolve()
          else { child.once('exit', resolve); setTimeout(resolve, 1500) }
        })
      }
      return exitInfo
    },
  }
  return handle
}

async function raceWorkers(count, mode, env) {
  const handles = Array.from({ length: count }, () => startWorker(mode, env))
  try {
    await Promise.all(handles.map((handle) => handle.ready()))
    for (const handle of handles) handle.go()
    return await Promise.all(handles.map((handle) => handle.result()))
  } finally {
    await Promise.all(handles.map((handle) => handle.close()))
  }
}

const tests = []
const test = (name, run) => tests.push({ name, run })

// ---------------------------------------------------------------------------
test('入箱三一致：文件名、key、入站方向不符均不确认，不推进任何水位', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.inbox, { recursive: true })
  const good = validIncoming('pkg-good', { at: 1000, bundleAt: 900 })
  writeJson(join(p.inbox, 'pkg-good.json'), good)
  // All of these sort before or around the good package and must not consume
  // its acknowledgement, create an acknowledged receipt, or move watermarks.
  writeJson(join(p.inbox, 'a-wrong-direction.json'), validIncoming('a-wrong-direction', { dir: 'dsh->qq', bundleAt: 99999, at: 99999 }))
  writeJson(join(p.inbox, 'b-unknown-direction.json'), validIncoming('b-unknown-direction', { dir: 'elsewhere', bundleAt: 88888, at: 88888 }))
  writeJson(join(p.inbox, 'c-name-mismatch.json'), validIncoming('different-payload-key', { bundleAt: 77777, at: 77777 }))
  writeJson(join(p.inbox, 'pkg-claimed.json'), validIncoming('another-claimed-key', { bundleAt: 66666, at: 66666 }))
  writeJson(join(p.inbox, 'e-unsafe-name.json'), validIncoming('../escape', { bundleAt: 55555, at: 55555 }))

  const report = exchangeRound.runExchangeRound({ root, now: NOW, enabled: true, limit: 12 })
  assert.equal(report.errors?.length ?? 0, 0, `round should still process the valid package without errors; report=${JSON.stringify(report)}`)
  assert.equal(report.taken, 1, 'only the valid package is taken for acknowledgement')
  assert.equal(report.acknowledged, 1, 'only the matching qq->dsh package is acknowledged')
  assert.equal(report.rejected, 5, 'all five malformed/wrong-direction packages are counted as rejected, not taken or errored')
  const acked = ackReceipts(root)
  assert.equal(acked.length, 1)
  assert.equal(acked[0].key, 'pkg-good')
  assert.equal(acked[0].dir, 'qq->dsh')
  assert.equal(acked[0].items, 1)
  assert.equal(acked[0].bundleAt, 900, 'receipt stores bundleAt, not acknowledgement wall-clock')
  for (const bad of ['a-wrong-direction', 'b-unknown-direction', 'different-payload-key', 'another-claimed-key', '../escape']) {
    assert.equal(ackReceipts(root, bad).length, 0, `invalid package ${bad} must not be acknowledged`)
  }
  const marks = inbox.readWatermarks(p.watermarks)
  assert.deepEqual(marks, { 'qq->dsh': 900 }, 'wrong directions must not advance qq->dsh, dsh->qq or any foreign mark')
  assert.equal(existsSync(join(p.outbox, 'elsewhere')), false)
  assertNoWorkLeftovers(root, 'three-way consistency')

  const receiptCount = rawReceipts(root).length
  const again = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true, limit: 12 })
  assert.equal(again.acknowledged, 0, 'same valid key/package is not acknowledged twice')
  assert.equal(rawReceipts(root).length, receiptCount, 'replay creates no additional accepted receipt')
  assert.deepEqual(inbox.readWatermarks(p.watermarks), marks)
  return { acknowledged: report.acknowledged, receiptsAfterReplay: rawReceipts(root).length }
})

test('acknowledge：bundleAt优先于at/now，水位按方向取最大、不倒退；错方向零确认', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  const ack1 = inbox.acknowledge(root, {
    key: 'water-a', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 1000, bundleAt: 700, items: [{}],
  }, { now: NOW })
  assert.ok(ack1, 'valid ack')
  assert.equal(ack1.bundleAt, 700, 'bundleAt copied to receipt')
  assert.equal(ack1.at, NOW, 'receipt write time stays independent')
  assert.equal(inbox.readWatermarks(p.watermarks)['qq->dsh'], 700, 'bundleAt beats larger at/now')

  const ack2 = inbox.acknowledge(root, {
    key: 'water-b', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 9000, bundleAt: 600, items: [],
  }, { now: NOW + 1000 })
  assert.ok(ack2)
  assert.equal(inbox.readWatermarks(p.watermarks)['qq->dsh'], 700, 'an older bundle never moves the watermark backwards')

  const ack3 = inbox.acknowledge(root, {
    key: 'water-c', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 800, items: [],
  }, { now: NOW + 2000 })
  assert.ok(ack3)
  assert.equal(inbox.readWatermarks(p.watermarks)['qq->dsh'], 800, 'missing bundleAt falls back to bundle at, not receipt now')

  const ack4 = inbox.acknowledge(root, {
    key: 'water-d', dir: 'dsh->qq', day: '2026-12-25', slot: '12:30',
    at: 500, bundleAt: 450, items: [],
  }, { now: NOW + 3000 })
  assert.ok(ack4)
  assert.deepEqual(inbox.readWatermarks(p.watermarks), { 'qq->dsh': 800, 'dsh->qq': 450 }, 'directions are independent maxima')

  const ack5 = inbox.acknowledge(root, {
    key: 'water-e', dir: 'dsh->qq', at: 300, bundleAt: 300, items: [],
  }, { now: NOW + 4000 })
  assert.ok(ack5)
  assert.equal(inbox.readWatermarks(p.watermarks)['dsh->qq'], 450, 'other direction also never regresses')

  const receiptsBefore = rawReceipts(root).length
  const marksBefore = inbox.readWatermarks(p.watermarks)
  for (const bad of [
    { key: 'wrong-dir', dir: 'bad', at: 99999, bundleAt: 99999, items: [] },
    { key: 'missing-dir', at: 99999, bundleAt: 99999, items: [] },
    { key: '', dir: 'qq->dsh', at: 99999, bundleAt: 99999 },
    { key: '../unsafe', dir: 'qq->dsh', at: 99999, bundleAt: 99999, items: [] },
    { key: 'bad-at', dir: 'qq->dsh', at: NaN, bundleAt: 99999, items: [] },
    { key: 'bad-bundle-at', dir: 'qq->dsh', at: 99999, bundleAt: NaN, items: [] },
  ]) {
    const result = inbox.acknowledge(root, bad, { now: NOW + 5000 })
    assert.ok(result == null || result === false || result?.ok === false, `invalid acknowledgement rejected: ${JSON.stringify(bad)}`)
  }
  assert.equal(rawReceipts(root).length, receiptsBefore, 'invalid directions/keys leave no acknowledged receipt row')
  assert.deepEqual(inbox.readWatermarks(p.watermarks), marksBefore, 'invalid acknowledgement leaves watermarks unchanged')
  assertNoWorkLeftovers(root, 'acknowledge watermarks')
  return { marks: marksBefore, receipts: receiptsBefore }
})

test('回执已落盘但水位更新失败：不报假成功、原件保留；下一轮从持久ack回执恢复水位且不重复确认', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  const failWatermarkIo = {
    renameSync(from, to) {
      if (samePath(to, p.watermarks)) {
        const error = new Error('injected EIO during watermark rename')
        error.code = 'EIO'
        throw error
      }
      return fs.renameSync(from, to)
    },
  }
  const bundle = {
    version: 1, key: 'water-fail', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 1000, bundleAt: 820, items: [{ id: 'wf-1', text: '水位恢复样本' }],
  }
  const detail = inbox.acknowledgeDetailed(root, bundle, { now: NOW, io: failWatermarkIo })
  assert.equal(detail.ok, false, 'watermark failure must not be reported as full success')
  assert.equal(detail.created, true, 'acknowledged receipt was already durably appended')
  assert.equal(detail.watermarkOk, false)
  assert.equal(detail.reason, 'watermark-failed')
  let acked = ackReceipts(root, 'water-fail')
  assert.equal(acked.length, 1)
  assert.equal(acked[0].bundleAt, 820)
  assert.deepEqual(inbox.readWatermarks(p.watermarks), {}, 'failed watermark update leaves no advanced/corrupt watermark')
  assertNoWorkLeftovers(root, 'failed watermark update')

  const repaired = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true })
  assert.equal(repaired.errors?.length ?? 0, 0, `watermark repair should succeed; report=${JSON.stringify(repaired)}`)
  assert.equal(repaired.acknowledged, 0, 'existing acknowledged receipt is not acknowledged again')
  acked = ackReceipts(root, 'water-fail')
  assert.equal(acked.length, 1, 'durable receipt log still has exactly one acknowledged row')
  assert.deepEqual(inbox.readWatermarks(p.watermarks), { 'qq->dsh': 820 }, 'next round repairs the watermark from the durable acknowledged receipt')
  assertNoWorkLeftovers(root, 'repaired watermark')
  return { createdBeforeFailure: detail.created, repairedMarks: inbox.readWatermarks(p.watermarks) }
})

test('回执日志损坏：非ok记错误、不把坏日志当空覆盖、不追加确认、不推进水位、收件仍在', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.inbox, { recursive: true })
  mkdirSync(p.base, { recursive: true })
  const corruptBytes = Buffer.from('{"version":1,"key":"partially-written"\n{"stage":"acknowledged"\n', 'utf8')
  const originalWatermarks = Buffer.from(JSON.stringify({ version: 1, watermarks: { 'qq->dsh': 111, 'dsh->qq': 222 } }, null, 2), 'utf8')
  writeFileSync(p.receipts, corruptBytes)
  writeFileSync(p.watermarks, originalWatermarks)
  const packageFile = join(p.inbox, 'still-pending.json')
  writeJson(packageFile, validIncoming('still-pending', { at: 2000, bundleAt: 1500 }))

  const report = exchangeRound.runExchangeRound({ root, now: NOW, enabled: true })
  assert.equal(report.acknowledged, 0, 'corrupt receipt log prevents acknowledgement')
  assert.ok((report.errors?.length ?? 0) >= 1, 'corruption is reported as an error for retry, not silently repaired as empty')
  assert.deepEqual(readFileSync(p.receipts), corruptBytes, 'corrupt receipt log bytes are never overwritten or appended while unknown')
  assert.deepEqual(readFileSync(p.watermarks), originalWatermarks, 'existing watermark bytes are preserved when receipt state is unreadable')
  assert.deepEqual(JSON.parse(readFileSync(packageFile, 'utf8')), validIncoming('still-pending', { at: 2000, bundleAt: 1500 }), 'unconfirmed inbox package remains intact for retry')
  assertNoWorkLeftovers(root, 'corrupt receipts')
  return { reportedErrors: report.errors.length, ack: report.acknowledged }
})

test('旧 acknowledged 无 bundleAt/basis：receipt.at 永不冒充取包时刻推水位；合法新回执仍可恢复', async ({ dir }) => {
  const root = join(dir, 'legacy-basis')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const validWatermarks = Buffer.from(JSON.stringify({ version: 1, watermarks: { 'qq->dsh': 500, 'dsh->qq': 300 } }, null, 2), 'utf8')
  const legacyRows = [
    {
      version: 1, key: 'legacy-at-only', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
      stage: 'acknowledged', items: 1, at: NOW, note: 'legacy receipt has write time only',
    },
    {
      version: 1, key: 'legacy-zero-basis', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
      stage: 'acknowledged', items: 1, at: NOW - 50, bundleAt: 0, basis: 0, note: 'no positive bundle basis',
    },
  ]
  const legacyBytes = Buffer.from(legacyRows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  writeFileSync(p.watermarks, validWatermarks)
  writeFileSync(p.receipts, legacyBytes)

  const repaired = inbox.repairWatermarks(root)
  assert.equal(repaired.ok, false, `legacy acknowledged receipts with no provable bundle basis must not report repair success: ${JSON.stringify(repaired)}`)
  assert.match(`${repaired.reason ?? ''} ${repaired.error ?? ''}`, /missing-basis|basis/i, 'failure explains the missing bundle basis')
  assert.deepEqual(readFileSync(p.watermarks), validWatermarks, 'valid watermark bytes remain exactly unchanged')
  assert.deepEqual(inbox.readWatermarks(p.watermarks), { 'qq->dsh': 500, 'dsh->qq': 300 }, 'receipt.at does not advance qq->dsh, and other direction is untouched')
  assert.deepEqual(readFileSync(p.receipts), legacyBytes, 'legacy acknowledgements stay durably intact for audit')
  assertNoWorkLeftovers(root, 'legacy basis repair')

  const report = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true })
  assert.equal(report.acknowledged, 0)
  assert.ok((report.errors?.length ?? 0) >= 1, 'round surfaces the unprovable legacy watermark state for retry/operator attention')
  assert.deepEqual(readFileSync(p.watermarks), validWatermarks, 'round also never rewrites watermarks from receipt.at')
  assert.deepEqual(readFileSync(p.receipts), legacyBytes)
  assert.deepEqual(inbox.readWatermarks(p.watermarks), { 'qq->dsh': 500, 'dsh->qq': 300 })
  assertNoWorkLeftovers(root, 'legacy basis round')

  // Positive control: a newly written acknowledged receipt carries a proven
  // bundleAt/basis and can still repair its direction without touching the older one.
  const freshRoot = join(dir, 'fresh-basis')
  const freshPaths = inbox.exchangePaths(freshRoot)
  mkdirSync(freshPaths.base, { recursive: true })
  const freshWatermarks = Buffer.from(JSON.stringify({ version: 1, watermarks: { 'qq->dsh': 500, 'dsh->qq': 300 } }, null, 2), 'utf8')
  writeFileSync(freshPaths.watermarks, freshWatermarks)
  const freshRow = {
    version: 1, key: 'provable-new', dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    stage: 'acknowledged', items: 1, at: NOW, bundleAt: 820, basis: 820,
    contentDigest: 'b'.repeat(64), note: '',
  }
  writeFileSync(freshPaths.receipts, JSON.stringify(freshRow) + '\n', 'utf8')
  const freshRepaired = inbox.repairWatermarks(freshRoot)
  assert.equal(freshRepaired.ok, true, `positive control with proven bundleAt/basis should repair: ${JSON.stringify(freshRepaired)}`)
  assert.deepEqual(inbox.readWatermarks(freshPaths.watermarks), { 'qq->dsh': 820, 'dsh->qq': 300 })
  assertNoWorkLeftovers(freshRoot, 'fresh basis repair')
  return { legacyFailure: repaired.reason ?? repaired.error, legacyMarks: { 'qq->dsh': 500, 'dsh->qq': 300 }, freshMarks: inbox.readWatermarks(freshPaths.watermarks) }
})

test('水位原件结构/值损坏：严格拒绝、不降级空对象、不覆盖原字节，round便报错等待修复', async ({ dir }) => {
  // Let the implementation itself issue one complete modern acknowledged receipt.
  const sourceRoot = join(dir, 'receipt-source')
  const templateBundle = validIncoming('wm-strict', { at: 920, bundleAt: 910, items: [{ id: 'wm-strict:a', text: '严格水位样件' }] })
  const receipt = inbox.acknowledge(sourceRoot, templateBundle, { now: NOW })
  assert.ok(receipt, 'fixture receipt should be acknowledged')
  assert.match(receipt.contentDigest, /^[0-9a-f]{64}$/)
  const receiptBytes = readFileSync(inbox.exchangePaths(sourceRoot).receipts)

  const corruptCases = [
    ['empty-file', ''],
    ['truncated-json', '{"version":1,"watermarks":'],
    ['json-null', 'null'],
    ['json-array', '[]'],
    ['missing-watermarks', '{"version":1}'],
    ['wrong-version-number', '{"version":2,"watermarks":{"qq->dsh":500}}'],
    ['wrong-version-string', '{"version":"1","watermarks":{"qq->dsh":500}}'],
    ['missing-version', '{"watermarks":{"qq->dsh":500}}'],
    ['marks-null', '{"version":1,"watermarks":null}'],
    ['marks-array', '{"version":1,"watermarks":[]}'],
    ['marks-string', '{"version":1,"watermarks":"bad"}'],
    ['value-string', '{"version":1,"watermarks":{"qq->dsh":"910"}}'],
    ['value-zero', '{"version":1,"watermarks":{"qq->dsh":0}}'],
    ['value-negative', '{"version":1,"watermarks":{"qq->dsh":-1}}'],
    ['value-null', '{"version":1,"watermarks":{"qq->dsh":null}}'],
    ['value-boolean', '{"version":1,"watermarks":{"qq->dsh":true}}'],
    ['value-fraction', '{"version":1,"watermarks":{"qq->dsh":1.5}}'],
    ['value-overflow-infinity', '{"version":1,"watermarks":{"qq->dsh":1e999}}'],
    ['value-over-max-safe', '{"version":1,"watermarks":{"qq->dsh":9007199254740992}}'],
    ['unknown-direction', '{"version":1,"watermarks":{"qq->dsh":500,"unexpected-dir":5}}'],
  ]
  for (let i = 0; i < corruptCases.length; i++) {
    const [label, raw] = corruptCases[i]
    const root = join(dir, `corrupt-${String(i).padStart(2, '0')}-${label}`)
    const p = inbox.exchangePaths(root)
    mkdirSync(p.base, { recursive: true })
    const badBytes = Buffer.from(raw, 'utf8')
    writeFileSync(p.watermarks, badBytes)
    writeFileSync(p.receipts, receiptBytes)

    const repaired = inbox.repairWatermarks(root)
    assert.equal(repaired.ok, false, `${label}: repair must fail closed: ${JSON.stringify(repaired)}`)
    assert.deepEqual(readFileSync(p.watermarks), badBytes, `${label}: repair must not replace/rewrite corrupt watermark bytes`)
    const report = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true })
    assert.equal(report.acknowledged, 0, `${label}: no new ack on unreadable watermark state`)
    assert.ok((report.errors?.length ?? 0) >= 1, `${label}: round must report the watermark error: ${JSON.stringify(report)}`)
    assert.deepEqual(readFileSync(p.watermarks), badBytes, `${label}: round must preserve corrupt watermark bytes exactly`)
    let overwriteThrew = null
    try { inbox.writeWatermarks(p.watermarks, { 'qq->dsh': 999 }) } catch (error) { overwriteThrew = error }
    assert.ok(overwriteThrew, `${label}: direct watermark writer must also fail closed on corrupt original`)
    assert.deepEqual(readFileSync(p.watermarks), badBytes, `${label}: direct watermark write never replaces corrupt bytes`)
    assertNoWorkLeftovers(root, `corrupt watermark ${label}`)
  }

  // Canonical positive control through the same repair path.
  const goodRoot = join(dir, 'canonical-control')
  const goodPaths = inbox.exchangePaths(goodRoot)
  mkdirSync(goodPaths.base, { recursive: true })
  const canonical = Buffer.from(JSON.stringify({ version: 1, watermarks: { 'qq->dsh': 500, 'dsh->qq': 300 } }, null, 2), 'utf8')
  writeFileSync(goodPaths.watermarks, canonical)
  writeFileSync(goodPaths.receipts, receiptBytes)
  const goodRepaired = inbox.repairWatermarks(goodRoot)
  assert.equal(goodRepaired.ok, true, `canonical watermark should repair: ${JSON.stringify(goodRepaired)}`)
  assert.deepEqual(inbox.readWatermarks(goodPaths.watermarks), { 'qq->dsh': 910, 'dsh->qq': 300 })
  assertNoWorkLeftovers(goodRoot, 'canonical watermark control')
  return { corruptCasesProtected: corruptCases.length, controlMarks: inbox.readWatermarks(goodPaths.watermarks) }
})

test('入站同key同时间异正文：不新增ack、记content-conflict且不归档；旧ack缺摘要同样保守；真原件可归档', async ({ dir }) => {
  const root = join(dir, 'same-key-body')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.inbox, { recursive: true })
  const key = 'same-time-body'
  const original = validIncoming(key, { at: 2000, bundleAt: 1500, items: [{ id: `${key}:a`, text: '原始已确认正文 A' }] })
  const file = join(p.inbox, `${key}.json`)
  writeJson(file, original)

  const first = exchangeRound.runExchangeRound({ root, now: NOW, enabled: true })
  assert.equal(first.errors?.length ?? 0, 0)
  assert.equal(first.taken, 1)
  assert.equal(first.acknowledged, 1)
  assert.equal(ackReceipts(root, key).length, 1)
  const originalAck = structuredClone(ackReceipts(root, key)[0])
  assert.match(originalAck.contentDigest, /^[0-9a-f]{64}$/, 'acknowledged receipt binds full normalized incoming content')
  const marksBefore = inbox.readWatermarks(p.watermarks)
  assert.deepEqual(marksBefore, { 'qq->dsh': 1500 })

  // Same key, dir, day, slot, at and bundleAt, but different body at the same logical time.
  const changed = structuredClone(original)
  changed.items = [{ id: `${key}:a`, text: '同时间被替换的异正文 B' }]
  assert.notDeepEqual(changed, original)
  const changedBytes = Buffer.from(JSON.stringify(changed, null, 2), 'utf8')
  writeFileSync(file, changedBytes)
  const second = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true })
  assert.equal(second.acknowledged, 0, 'changed body under already acknowledged key/time must not be accepted')
  assert.equal(second.taken, 0, 'changed body is not handed forward as the acknowledged package')
  assert.equal(second.rejected, 1, 'same-key content conflict is classified as rejected package')
  assert.equal(second.errors?.length ?? 0, 0, 'conflicting incoming package does not poison valid rounds as an error')
  let acked = ackReceipts(root, key)
  assert.equal(acked.length, 1, 'no second acknowledged receipt for the key')
  assert.deepEqual(acked[0], originalAck, 'the one ack remains bound to original A digest and metadata')
  let conflicts = rawReceipts(root).filter((row) => row.stage === 'rejected' && row.conflictKey === key)
  assert.equal(conflicts.length, 1, 'one rejected conflict receipt records the mutated body')
  assert.equal(conflicts[0].conflict, true)
  assert.match(String(conflicts[0].note), /content-conflict/i)
  assert.match(conflicts[0].contentDigest, /^[0-9a-f]{64}$/)
  assert.notEqual(conflicts[0].contentDigest, originalAck.contentDigest, 'receipt distinguishes body B from acknowledged body A')
  const expectedBadKey = 'bad:' + sha256(`${key}.json\0${sha256(changedBytes)}`).slice(0, 16)
  assert.equal(conflicts[0].key, expectedBadKey, 'rejected key is stable over filename + raw bytes digest')
  assert.deepEqual(inbox.readWatermarks(p.watermarks), marksBefore, 'conflict does not move watermarks')
  assert.deepEqual(readFileSync(file), changedBytes, 'B remains unchanged in inbox for inspection')

  const archived = inbox.archiveInbox(root, { keep: 0, now: NOW + 2000 })
  assert.equal(archived.archived, 0, 'changed body B must not be archived under original A acknowledgement')
  assert.equal(existsSync(join(p.inbox, 'old', `${key}.json`)), false)
  assert.equal(existsSync(file), true)
  assert.deepEqual(readFileSync(file), changedBytes)
  assertNoWorkLeftovers(root, 'same-key changed body archive')

  const replayB = exchangeRound.runExchangeRound({ root, now: NOW + 3000, enabled: true })
  assert.equal(replayB.acknowledged, 0)
  assert.equal(replayB.taken, 0)
  assert.equal(replayB.errors?.length ?? 0, 0)
  assert.equal(ackReceipts(root, key).length, 1)
  conflicts = rawReceipts(root).filter((row) => row.stage === 'rejected' && row.conflictKey === key)
  assert.equal(conflicts.length, 1, 'unchanged conflicting body B does not spam additional rejected rows')
  assert.deepEqual(readFileSync(file), changedBytes)

  // Positive control: the actual acknowledged body A can still be archived.
  const goodRoot = join(dir, 'genuine-archive')
  const goodP = inbox.exchangePaths(goodRoot)
  mkdirSync(goodP.inbox, { recursive: true })
  const goodFile = join(goodP.inbox, `${key}.json`)
  const goodBytes = Buffer.from(JSON.stringify(original, null, 2), 'utf8')
  writeFileSync(goodFile, goodBytes)
  const goodRound = exchangeRound.runExchangeRound({ root: goodRoot, now: NOW, enabled: true })
  assert.equal(goodRound.acknowledged, 1)
  const goodArchive = inbox.archiveInbox(goodRoot, { keep: 0, now: NOW + 2000 })
  assert.equal(goodArchive.archived, 1, 'matching acknowledged digest remains archivable')
  assert.equal(existsSync(goodFile), false)
  assert.deepEqual(readFileSync(join(goodP.inbox, 'old', `${key}.json`)), goodBytes)

  // Legacy acknowledged receipt without contentDigest: cannot prove equality
  // with any inbox body, so neither re-acknowledges nor auto-archives.
  const legacyRoot = join(dir, 'legacy-no-digest')
  const legacyP = inbox.exchangePaths(legacyRoot)
  mkdirSync(legacyP.inbox, { recursive: true })
  mkdirSync(legacyP.base, { recursive: true })
  const legacyKey = 'legacy-content'
  const legacyPayload = validIncoming(legacyKey, { at: 3000, bundleAt: 2500 })
  const legacyFile = join(legacyP.inbox, `${legacyKey}.json`)
  const legacyFileBytes = Buffer.from(JSON.stringify(legacyPayload, null, 2), 'utf8')
  writeFileSync(legacyFile, legacyFileBytes)
  const oldAck = {
    version: 1, key: legacyKey, dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    stage: 'acknowledged', items: 1, at: NOW, bundleAt: 2500, basis: 2500, note: '',
  }
  writeFileSync(legacyP.receipts, JSON.stringify(oldAck) + '\n', 'utf8')
  const oldRound = exchangeRound.runExchangeRound({ root: legacyRoot, now: NOW + 1000, enabled: true })
  assert.equal(oldRound.acknowledged, 0)
  assert.equal(oldRound.taken, 0)
  assert.equal(oldRound.rejected, 1)
  assert.equal(oldRound.errors?.length ?? 0, 0)
  assert.equal(ackReceipts(legacyRoot, legacyKey).length, 1, 'legacy ack row stays the sole acknowledged row')
  assert.equal(Object.hasOwn(ackReceipts(legacyRoot, legacyKey)[0], 'contentDigest'), false, 'legacy ack was not rewritten or silently upgraded')
  const legacyConflicts = rawReceipts(legacyRoot).filter((row) => row.stage === 'rejected' && row.conflictKey === legacyKey)
  assert.equal(legacyConflicts.length, 1)
  assert.equal(legacyConflicts[0].conflict, true)
  assert.match(String(legacyConflicts[0].note), /content-conflict/i)
  const legacyArchive = inbox.archiveInbox(legacyRoot, { keep: 0, now: NOW + 2000 })
  assert.equal(legacyArchive.archived, 0, 'legacy ack without digest never auto-archives an unproven inbox file')
  assert.equal(existsSync(join(legacyP.inbox, 'old', `${legacyKey}.json`)), false)
  assert.deepEqual(readFileSync(legacyFile), legacyFileBytes)
  assertNoWorkLeftovers(root, 'same-key body')
  assertNoWorkLeftovers(legacyRoot, 'legacy no-digest')
  return { ackDigest: originalAck.contentDigest, conflictDigest: conflicts[0].contentDigest, rejectedKey: conflicts[0].key, bStayedInInbox: true, genuineArchived: goodArchive.archived, legacyArchived: legacyArchive.archived }
})

test('出站包：payload/key/目录一致；同名同内容幂等，同名异内容明确冲突且不覆盖', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  const key = 'out-stable'
  const folder = join(p.outbox, 'dsh-to-qq')
  const file = join(folder, `${key}.json`)
  const payloadA = {
    version: 1, key, dir: 'dsh->qq', day: '2026-12-25', slot: '12:30', at: 1000, bundleAt: 950,
    items: [{ id: 'mem-1', text: '合成出站原件 A' }],
  }
  const first = inbox.writeOutboxBundle(root, 'dsh->qq', key, payloadA)
  assert.ok(isOutboxSuccess(first), `first outbox write succeeds; got ${JSON.stringify(first)}`)
  assert.equal(existsSync(file), true, 'outbox filename is exactly key.json in the direction folder')
  const originalBytes = readFileSync(file)
  assert.deepEqual(JSON.parse(originalBytes.toString('utf8')), payloadA)

  const same = inbox.writeOutboxBundle(root, 'dsh->qq', key, structuredClone(payloadA))
  assert.ok(isOutboxSuccess(same), `same key + same semantic content is idempotent; got ${JSON.stringify(same)}`)
  assert.deepEqual(readFileSync(file), originalBytes, 'idempotent replay does not rewrite/alter the original bytes')

  // JSON object key order is not semantic content.
  const reordered = {
    items: structuredClone(payloadA.items), bundleAt: payloadA.bundleAt, at: payloadA.at,
    slot: payloadA.slot, day: payloadA.day, dir: payloadA.dir, key: payloadA.key, version: payloadA.version,
  }
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(payloadA), 'fixture really has a different textual key order')
  const reorderedResult = inbox.writeOutboxBundle(root, 'dsh->qq', key, reordered)
  assert.ok(isOutboxSuccess(reorderedResult), `same semantic payload with reordered keys is idempotent; got ${JSON.stringify(reorderedResult)}`)
  assert.deepEqual(readFileSync(file), originalBytes, 'reordered-key idempotent replay preserves original bytes')

  const payloadB = structuredClone(payloadA)
  payloadB.items = [{ id: 'mem-1', text: '合成出站异内容 B' }]
  let differentThrew = null
  let differentReturn = null
  try { differentReturn = inbox.writeOutboxBundle(root, 'dsh->qq', key, payloadB) } catch (error) { differentThrew = error }
  const differentResult = { value: differentReturn, threw: differentThrew ? { name: differentThrew.name, message: String(differentThrew.message), code: differentThrew.code } : null }
  assert.ok(differentThrew || (differentReturn && differentReturn.ok === false), `same key/different content is not silent success; got ${JSON.stringify(differentReturn)}`)
  assert.ok(isOutboxConflict(differentResult), `conflict is explicit; got ${JSON.stringify(differentResult)}`)
  assert.deepEqual(readFileSync(file), originalBytes, 'conflict leaves original outbox bytes untouched')

  for (const [label, call] of [
    ['payload-key-mismatch', () => inbox.writeOutboxBundle(root, 'dsh->qq', 'name-a', { ...payloadA, key: 'payload-b' })],
    ['payload-dir-mismatch', () => inbox.writeOutboxBundle(root, 'dsh->qq', 'name-c', { ...payloadA, key: 'name-c', dir: 'qq->dsh' })],
    ['unsafe-key', () => inbox.writeOutboxBundle(root, 'dsh->qq', '../escape', { ...payloadA, key: '../escape' })],
    ['unknown-dir', () => inbox.writeOutboxBundle(root, 'other', 'name-d', { ...payloadA, key: 'name-d', dir: 'other' })],
  ]) {
    let returned = null
    let threw = null
    try { returned = call() } catch (error) { threw = error }
    const rejected = Boolean(threw) || returned === false || (returned && typeof returned === 'object' && returned.ok === false)
    assert.ok(rejected, `${label}: invalid outbox identity must be rejected; got ${JSON.stringify(returned)}`)
  }
  for (const badKey of ['name-a', 'name-c', 'name-d', 'escape']) {
    assert.equal(existsSync(join(folder, `${badKey}.json`)), false, `invalid ${badKey} must not create an outbox file`)
  }
  assert.equal(existsSync(join(p.outbox, 'other')), false)
  assert.equal(existsSync(join(p.base, 'escape.json')), false)
  assert.deepEqual(readdirSync(folder), [`${key}.json`], 'only the valid original package remains in outbox')
  assertNoWorkLeftovers(root, 'outbox sequential')
  return { originalSha256: sha256(originalBytes), differentOutcome: differentThrew ? 'throw' : differentReturn?.status ?? differentReturn?.reason ?? 'ok:false' }
})

test('独立进程：同名同内容并发写全部幂等成功，最终原件完整且无临时/锁残留', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  const folder = join(p.outbox, 'dsh-to-qq')
  const key = 'race-same'
  const payload = {
    version: 1, key, dir: 'dsh->qq', day: '2026-12-25', slot: '12:30', at: 1000, bundleAt: 950,
    items: [{ id: 'm0', text: '同一份正文'.repeat(5000) }],
  }
  const results = await raceWorkers(6, 'outbox-write', {
    GREEN_ROOT: root, GREEN_DIR: 'dsh->qq', GREEN_KEY: key, GREEN_PAYLOAD: JSON.stringify(payload),
  })
  assert.equal(results.length, 6, 'all independent writers returned a result')
  const failures = results.filter((r) => r.threw || !isOutboxSuccess(r.value))
  assert.deepEqual(failures, [], `every same-content writer should be idempotently successful: ${JSON.stringify(failures)}`)
  assert.equal(new Set(results.map((r) => r.pid)).size, 6, 'six distinct OS processes participated')
  const file = join(folder, `${key}.json`)
  assert.equal(existsSync(file), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), payload, 'final package is complete and untorn')
  assert.deepEqual(readdirSync(folder), [`${key}.json`])
  assertNoWorkLeftovers(root, 'same-content concurrent outbox')
  return { processes: results.length, outputBytes: readFileSync(file).length }
})

test('独立进程：同名异内容并发只允许一个赢家，其余明确冲突，原件不被撕裂或覆盖', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  const folder = join(p.outbox, 'dsh-to-qq')
  const key = 'race-different'
  const count = 6
  const payloads = Array.from({ length: count }, (_, i) => ({
    version: 1, key, dir: 'dsh->qq', day: '2026-12-25', slot: '12:30', at: 1000, bundleAt: 950,
    items: [{ id: `writer-${i}`, text: `唯一正文 ${i} ` + '甲'.repeat(2000) + ` 尾部-${i}` }],
  }))
  const handles = payloads.map((payload) => startWorker('outbox-write', {
    GREEN_ROOT: root, GREEN_DIR: 'dsh->qq', GREEN_KEY: key, GREEN_PAYLOAD: JSON.stringify(payload),
  }))
  let results
  try {
    await Promise.all(handles.map((handle) => handle.ready()))
    for (const handle of handles) handle.go()
    results = await Promise.all(handles.map((handle) => handle.result()))
  } finally {
    await Promise.all(handles.map((handle) => handle.close()))
  }
  const file = join(folder, `${key}.json`)
  assert.equal(existsSync(file), true, 'one writer must win')
  const finalText = readFileSync(file, 'utf8')
  const finalPayload = JSON.parse(finalText)
  const winnerIndex = payloads.findIndex((payload) => JSON.stringify(payload.items) === JSON.stringify(finalPayload.items) && payload.key === finalPayload.key && payload.dir === finalPayload.dir)
  assert.ok(winnerIndex >= 0, 'final bytes decode to one complete candidate, never a torn mix')
  assert.deepEqual(finalPayload, payloads[winnerIndex])
  const winners = results.filter((r) => !r.threw && isOutboxSuccess(r.value))
  assert.equal(winners.length, 1, `exactly the process whose payload won may report success; results=${JSON.stringify(results.map((r) => ({ pid: r.pid, value: r.value, threw: r.threw })))}`)
  assert.equal(winners[0].pid, handles[winnerIndex].child.pid, 'winner PID corresponds to the durable payload')
  const losers = results.filter((r) => r !== winners[0])
  for (const loser of losers) {
    assert.ok(isOutboxConflict({ value: loser.value, threw: loser.threw }), `losing writer must report explicit conflict, not silent success: ${JSON.stringify(loser)}`)
  }
  assert.deepEqual(readdirSync(folder), [`${key}.json`], 'no loser leaves a file or temp in the outbox')
  assertNoWorkLeftovers(root, 'different-content concurrent outbox')
  return { processes: results.length, winnerPid: winners[0].pid, loserOutcomes: losers.map((r) => r.threw ? 'throw' : r.value?.status ?? r.value?.reason ?? 'ok:false') }
})

test('独立进程：同一收件key并发跑轮次仅一次确认，水位按bundleAt只前移一次', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.inbox, { recursive: true })
  const key = 'race-inbox'
  writeJson(join(p.inbox, `${key}.json`), validIncoming(key, { at: 2000, bundleAt: 1234 }))
  const results = await raceWorkers(6, 'exchange-round', {
    GREEN_ROOT: root, GREEN_NOW: String(NOW), GREEN_LIMIT: '12',
  })
  assert.equal(results.length, 6)
  for (const result of results) assert.equal(result.threw, null, `round must return a report, not throw: ${JSON.stringify(result)}`)
  const totalAck = results.reduce((sum, result) => sum + (Number(result.value?.acknowledged) || 0), 0)
  assert.equal(totalAck, 1, `across six processes exactly one acknowledgement is reported: ${JSON.stringify(results.map((r) => r.value))}`)
  const acked = ackReceipts(root, key)
  assert.equal(acked.length, 1, 'durable receipt log has exactly one acknowledged row for the key')
  assert.equal(acked[0].dir, 'qq->dsh')
  assert.equal(acked[0].bundleAt, 1234)
  assert.deepEqual(inbox.readWatermarks(p.watermarks), { 'qq->dsh': 1234 })
  assertNoWorkLeftovers(root, 'concurrent exchange round')
  return { processes: results.length, totalAcknowledged: totalAck, busyReports: results.filter((r) => (r.value?.errors ?? []).length).length }
})

// ---------------------------------------------------------------------------
function removeVerified(path, expectedParent, identity, label) {
  const real = realpathSync(path)
  assert.equal(real, path, `${label}: path changed`)
  assert.equal(dirname(real), expectedParent, `${label}: unexpected parent`)
  const current = statSync(real, { bigint: true })
  assert.equal(current.isDirectory(), true)
  assert.equal(current.dev, identity.dev, `${label}: device changed`)
  assert.equal(current.ino, identity.ino, `${label}: inode changed`)
  rmSync(real, { recursive: true, force: false })
  assert.equal(existsSync(real), false)
}

const results = []
let harnessError = null
try {
  for (let i = 0; i < tests.length; i++) {
    const { name, run } = tests[i]
    const dir = join(runRoot, `${String(i + 1).padStart(2, '0')}-case`)
    mkdirSync(dir)
    const identity = statSync(dir, { bigint: true })
    const started = process.hrtime.bigint()
    let row = { name, ok: false }
    try {
      row = { name, ok: true, metrics: (await run({ dir })) ?? null }
    } catch (error) {
      row = { name, ok: false, error: { name: error?.name ?? 'Error', message: String(error?.message ?? error) } }
    } finally {
      row.durationMs = Number((process.hrtime.bigint() - started) / 1000000n)
      try { removeVerified(dir, runRoot, identity, `exchange case ${i + 1}`) } catch (error) {
        row = { ...row, ok: false, cleanupError: String(error?.message ?? error) }
      }
      results.push(row)
      process.stdout.write(`${row.ok ? 'PASS' : 'FAIL'}  ${name}\n`)
      if (!row.ok) process.stdout.write(`      ${row.error ? `${row.error.name}: ${row.error.message}` : row.cleanupError}\n`)
    }
  }
} catch (error) {
  harnessError = String(error?.stack ?? error)
} finally {
  for (const child of liveChildren) { try { child.kill() } catch {} }
  try { removeVerified(runRoot, reportsReal, runIdentity, 'exchange run root') } catch (error) {
    harnessError = `${harnessError ?? ''}\ncleanup: ${String(error?.message ?? error)}`.trim()
  }
}

const failed = results.filter((row) => !row.ok).length
const report = {
  suite: 'exchange-workers-018',
  mode: baselineMode ? 'baseline-readonly' : 'development-018',
  target: targetLabel,
  targetRelativeToWorkspace: relative(repoRoot, targetRoot).split(sep).join('/'),
  command: baselineMode ? 'node tests/exchange-workers-018.mjs --baseline' : 'node tests/exchange-workers-018.mjs',
  node: process.version,
  finishedAt: new Date().toISOString(),
  sourceDigests: Object.fromEntries(['exchange-inbox.js', 'exchange-round.js', 'file-transaction.js'].map((name) => {
    const file = join(targetRoot, 'lib', 'orbit', name)
    return [name, existsSync(file) ? sha256(readFileSync(file)) : null]
  })),
  summary: { total: results.length, passed: results.length - failed, failed },
  harnessError,
  results,
  notes: ['Only synthetic packages and random temporary roots under reports/green were used.', 'Multiprocess cases fork six distinct Node processes and gather results over IPC.'],
}
const reportPath = join(reportsReal, baselineMode ? 'exchange-old.json' : 'exchange-018.json')
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
process.stdout.write(`\n${report.mode}: ${report.summary.passed}/${report.summary.total} passed on ${targetLabel}\n`)
process.stdout.write(`report: ${relative(copyRoot, reportPath).split(sep).join('/')}\n`)
if (harnessError || failed) process.exitCode = 1
