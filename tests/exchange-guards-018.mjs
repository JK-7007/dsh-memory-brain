// Independent regression suite for exchange archive guards and receipt rollback.
//
//   node tests/exchange-guards-018.mjs
//   node tests/exchange-guards-018.mjs --baseline   (read-only public 0.1.7 source)
//
// Only synthetic packages are used. Every runtime write lives in one random
// run-* directory below reports/green. The runner verifies the directory's
// absolute path, parent and file identity before recursively removing it.
import assert from 'node:assert/strict'
import {
  appendFileSync as nativeAppend, existsSync, linkSync as nativeLink, lstatSync,
  mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { spawn } from 'node:child_process'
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
const NOW = Date.parse('2026-12-25T12:30:00+08:00')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

mkdirSync(reportsDir, { recursive: true })
const reportsReal = realpathSync(reportsDir)
assert.equal(reportsReal, reportsDir)
const runRoot = realpathSync(mkdtempSync(join(reportsReal, 'run-')))
const runIdentity = statSync(runRoot, { bigint: true })
assert.equal(dirname(runRoot), reportsReal)
for (const key of Object.keys(process.env)) {
  if (/^(MEMORY_BRAIN_|DSH_|QQ_BRIDGE_|MNEMON_HOME$|HEART_STATE$|GREEN_|GUARD_)/i.test(key)) delete process.env[key]
}
process.env.DSH_HOME = join(runRoot, 'env')
process.env.MEMORY_BRAIN_DATA_DIR = join(runRoot, 'memory-data')
process.env.MEMORY_BRAIN_EXCHANGE_DIR = join(runRoot, 'explicit-exchange')
mkdirSync(process.env.DSH_HOME, { recursive: true })
mkdirSync(process.env.MEMORY_BRAIN_DATA_DIR, { recursive: true })

const targetModule = async (name) => import(pathToFileURL(join(targetRoot, 'lib', 'orbit', name)).href)
const inbox = await targetModule('exchange-inbox.js')
const exchangeRound = await targetModule('exchange-round.js')

function samePath(a, b) {
  const left = resolve(String(a)), right = resolve(String(b))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}
function ioError(code, message) {
  return Object.assign(new Error(message), { code })
}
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
  const leftovers = listRelative(dir).filter((name) => /\.tmp(?:$|\.)|\.lock(?:$|\.)|\.reap-\d+/i.test(name))
  assert.deepEqual(leftovers, [], `${label}: temp/lock leftovers remain`)
}
function caughtBy(fn) {
  try { fn(); return null } catch (error) { return error }
}
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}
function validIncoming(key, overrides = {}) {
  return {
    version: 1, key, dir: 'qq->dsh', day: '2026-12-25', slot: '12:30',
    at: 1000, bundleAt: 900, items: [{ id: `${key}:a`, text: '合成归档守卫样本' }],
    ...overrides,
  }
}
function placeIncoming(root, key, overrides = {}) {
  const p = inbox.exchangePaths(root)
  mkdirSync(p.inbox, { recursive: true })
  const payload = validIncoming(key, overrides)
  const bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8')
  const file = join(p.inbox, `${key}.json`)
  writeFileSync(file, bytes)
  return { p, payload, bytes, file, name: `${key}.json`, dest: join(p.inbox, 'old', `${key}.json`) }
}
function confirmByRound(root, count = 1, now = NOW) {
  const report = exchangeRound.runExchangeRound({ root, now, enabled: true })
  assert.equal(report.errors?.length ?? 0, 0, `normal round errors: ${JSON.stringify(report)}`)
  assert.equal(report.acknowledged, count, `round should acknowledge ${count} real package(s): ${JSON.stringify(report)}`)
  return report
}

// ---------------------------------------------------------------------------
// Archive guards: old targets are never replaced, including when the competing
// writer appears only after the advisory pre-check.
// ---------------------------------------------------------------------------
const tests = []
const test = (name, run) => tests.push({ name, run })

test('正常对照：真实确认后归档，移出 inbox、old 字节与回执/水位保持', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-normal')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  assert.equal(existsSync(fx.dest), false)

  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000 })
  assert.equal(result.archived, 1, `ordinary confirmed package archives: ${JSON.stringify(result)}`)
  assert.equal(existsSync(fx.file), false, 'successfully archived inbox entry is moved out')
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.dest), fx.bytes, 'old contents are byte-for-byte the confirmed package')
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore, 'archiving does not rewrite the acknowledged receipt')
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore, 'archiving does not move watermarks')
  const again = inbox.archiveInbox(root, { keep: 0, now: NOW + 2000 })
  assert.equal(again.archived, 0)
  assert.deepEqual(readFileSync(fx.dest), fx.bytes)
  assertNoWorkLeftovers(root, 'normal archive')
})

test('old 同名异内容：外来 old 与 inbox 原件都保留；同轮其他真包仍正常归档', async ({ dir }) => {
  const root = join(dir, 'brain')
  const collision = placeIncoming(root, 'a-old-collision')
  const normal = placeIncoming(root, 'z-still-archives')
  confirmByRound(root, 2)
  const foreignOld = Buffer.from('OUTSIDE_OLD_TARGET_BYTES_MUST_NEVER_BE_REPLACED\n', 'utf8')
  mkdirSync(dirname(collision.dest), { recursive: true })
  writeFileSync(collision.dest, foreignOld)
  const receiptsBefore = readFileSync(collision.p.receipts)
  const marksBefore = readFileSync(collision.p.watermarks)
  const oldStat = lstatSync(collision.dest, { bigint: true })

  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000 })
  assert.equal(result.archived, 1, `only the non-colliding confirmed package archives: ${JSON.stringify(result)}`)
  assert.equal(existsSync(collision.file), true, 'colliding inbox original remains in place')
  assert.deepEqual(readFileSync(collision.file), collision.bytes, 'colliding inbox bytes unchanged')
  assert.equal(existsSync(collision.dest), true)
  assert.deepEqual(readFileSync(collision.dest), foreignOld, 'pre-existing foreign old bytes unchanged')
  const oldAfter = lstatSync(collision.dest, { bigint: true })
  assert.equal(oldAfter.ino, oldStat.ino, 'foreign old pathname was not replaced by another file')
  assert.equal(oldAfter.isFile(), true)
  assert.equal(existsSync(normal.file), false, 'unrelated eligible package is still archived')
  assert.deepEqual(readFileSync(normal.dest), normal.bytes)
  assert.deepEqual(readFileSync(collision.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(collision.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'old different-content collision')
})

test('old 同名同字节：仍保留两份原件，不把已存在目标当成本次归档成功', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-same-old')
  confirmByRound(root, 1)
  mkdirSync(dirname(fx.dest), { recursive: true })
  writeFileSync(fx.dest, fx.bytes)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)

  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000 })
  assert.equal(result.archived, 0, 'EEXIST is not silently counted as newly archived')
  assert.equal(existsSync(fx.file), true)
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assert.deepEqual(readFileSync(fx.dest), fx.bytes)
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'old identical collision')
})

test('排他创建：检查后外来写入抢先占 old 目标，链接 EEXIST，旧目标与原件均保留', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-race-target')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  const foreignOld = Buffer.from('FOREIGN_TARGET_APPEARS_BETWEEN_CHECK_AND_CREATE\n', 'utf8')
  let raced = false
  let exclusiveAttempts = 0

  // Simulate the foreign winner immediately before the archive's real exclusive
  // hard-link operation. EEXIST must be treated as "not archived", preserving both.
  const io = {
    linkSync(from, to) {
      if (samePath(from, fx.file) && samePath(to, fx.dest)) {
        exclusiveAttempts += 1
        if (!raced) {
          raced = true
          mkdirSync(dirname(fx.dest), { recursive: true })
          writeFileSync(fx.dest, foreignOld)
        }
      }
      return nativeLink(from, to)
    },
  }

  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(raced, true, 'fault injection must reach the exclusive archive create')
  assert.equal(exclusiveAttempts, 1, 'exactly one exclusive create attempt for this package')
  assert.equal(result.archived, 0, 'losing the exclusive create is not success')
  assert.equal(existsSync(fx.file), true, 'inbox original survives EEXIST')
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.dest), foreignOld, 'competing writer bytes survive untouched')
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'foreign target wins exclusive create')
})

test('归档读回 old 失败：硬链已建立但读不清，不删 inbox、不撤归档副本，留两边原件', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-old-unreadable')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  let failedReadback = false
  const io = {
    readFileSync(file, ...args) {
      if (samePath(file, fx.dest) && !failedReadback) {
        failedReadback = true
        throw ioError('EIO', 'injected-old-readback-EIO')
      }
      return readFileSync(file, ...args)
    },
  }
  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(failedReadback, true, 'fault injection reached archive readback')
  assert.equal(result.archived, 0, 'unconfirmed readback never reports archived')
  assert.equal(existsSync(fx.file), true, 'inbox original is not unlinked')
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assert.equal(existsSync(fx.dest), true, 'created archive link is preserved, not rolled back blindly')
  assert.deepEqual(readFileSync(fx.dest), fx.bytes)
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'unreadable old readback')
})

test('归档最终核对：inbox 被外来原子替换，不删新主人的字节；旧归档仍是原确认包', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-source-replaced')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  const foreignSource = Buffer.from('OUTSIDE_REPLACEMENT_OF_INBOX_ORIGINAL_KEEP_ME\n', 'utf8')
  let sourceReads = 0
  let replaced = false
  const io = {
    readFileSync(file, ...args) {
      if (samePath(file, fx.file)) {
        sourceReads += 1
        if (sourceReads === 3) {
          // initial scan=1, inside-lease source snapshot=2, final source check=3
          const incomingTemp = fx.file + '.outside-writer'
          writeFileSync(incomingTemp, foreignSource)
          try { renameSync(incomingTemp, fx.file) }
          catch {
            unlinkSync(fx.file)
            renameSync(incomingTemp, fx.file)
          }
          replaced = true
          return readFileSync(file, ...args)
        }
      }
      return readFileSync(file, ...args)
    },
  }
  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(replaced, true, 'foreign replacement happened at the final source recheck')
  assert.equal(result.archived, 0, 'foreign replacement stops the move')
  assert.equal(existsSync(fx.file), true)
  assert.deepEqual(readFileSync(fx.file), foreignSource, 'new foreign inbox bytes are never deleted or overwritten')
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.dest), fx.bytes, 'archive hard link still holds original acknowledged bytes')
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'foreign inbox replacement')
})

test('归档最终核对：old 被外来写入替换，不移走 inbox、不回滚外来目标', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-dest-replaced')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  const foreignDest = Buffer.from('OUTSIDE_REPLACEMENT_OF_ARCHIVE_TARGET_KEEP_ME\n', 'utf8')
  let destReads = 0
  let replaced = false
  const io = {
    readFileSync(file, ...args) {
      if (samePath(file, fx.dest)) {
        destReads += 1
        if (destReads === 2) {
          // first readback after our link, then final archive recheck
          const outgoing = fx.dest + '.outside-writer'
          writeFileSync(outgoing, foreignDest)
          try { renameSync(outgoing, fx.dest) }
          catch {
            unlinkSync(fx.dest)
            renameSync(outgoing, fx.dest)
          }
          replaced = true
          return readFileSync(file, ...args)
        }
      }
      return readFileSync(file, ...args)
    },
  }
  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(replaced, true, 'foreign replacement happened at the final archive recheck')
  assert.equal(result.archived, 0)
  assert.equal(existsSync(fx.file), true)
  assert.deepEqual(readFileSync(fx.file), fx.bytes, 'original inbox bytes remain')
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.dest), foreignDest, 'foreign archive target bytes remain, never rolled back')
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'foreign archive target replacement')
})

test('归档移出原件失败：old 与 inbox 两份原件保留，不报 archived', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-unlink-fails')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  let injected = false
  const io = {
    unlinkSync(file) {
      if (samePath(file, fx.file) && !injected) {
        injected = true
        throw ioError('EIO', 'injected-unlink-original-EIO')
      }
      return unlinkSync(file)
    },
  }
  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(injected, true, 'fault injection reached removal of the verified inbox original')
  assert.equal(result.archived, 0, 'failed original removal is not reported as archived')
  assert.equal(existsSync(fx.file), true)
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assert.equal(existsSync(fx.dest), true)
  assert.deepEqual(readFileSync(fx.dest), fx.bytes)
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'original unlink failure')
})

test('归档持锁重读源不可读：不建 old 副本、不动 inbox 原件、不报成功', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-source-unreadable')
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  const originalBytes = Buffer.from(fx.bytes)
  let sourceReads = 0
  let failed = false
  const io = {
    readFileSync(file, ...args) {
      if (samePath(file, fx.file)) {
        sourceReads += 1
        if (sourceReads === 2) {
          failed = true
          throw ioError('EACCES', 'injected-source-reread-EACCES')
        }
      }
      return readFileSync(file, ...args)
    },
  }
  const result = inbox.archiveInbox(root, { keep: 0, now: NOW + 1000, io })
  assert.equal(failed, true, 'fault injection reached the in-lease source reread')
  assert.equal(result.archived, 0)
  assert.equal(existsSync(fx.file), true)
  assert.deepEqual(readFileSync(fx.file), originalBytes)
  assert.equal(existsSync(fx.dest), false, 'no archive link is created when source cannot be reread')
  assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
  assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
  assertNoWorkLeftovers(root, 'source reread unreadable')
})

// ---------------------------------------------------------------------------
// Receipt append normal path and injected partial/full write behaviour.
// ---------------------------------------------------------------------------
const receiptFixture = (key, extra = {}) => ({
  version: 1, key, dir: 'qq->dsh', day: '2026-12-25', slot: '12:40',
  stage: 'acknowledged', items: 2, at: NOW + 5000, bundleAt: 800, basis: 800,
  contentDigest: 'a'.repeat(64), ...extra,
})

test('正常回执追加：旧日志无尾换行仍补换行，新行完整且不重写旧字节', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","dir":"qq->dsh","stage":"acknowledged","at":1}', 'utf8')
  writeFileSync(p.receipts, before)
  const row = inbox.appendReceipt(p.receipts, receiptFixture('receipt-normal'))
  assert.ok(row && typeof row === 'object', 'normal append returns its persisted receipt row')
  const expected = Buffer.concat([before, Buffer.from('\n' + JSON.stringify(row) + '\n', 'utf8')])
  assert.deepEqual(readFileSync(p.receipts), expected, 'old bytes are exact prefix; separator/new row exactly once')
  assert.equal(inbox.readReceipts(p.receipts).length, 2)
  assert.equal(inbox.readReceipts(p.receipts).at(-1).key, 'receipt-normal')
  assertNoWorkLeftovers(root, 'normal receipt append')
})

test('半写回执（已有日志）：仅撤本次非空严格前缀，截回 before 并抛错', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","dir":"qq->dsh","stage":"acknowledged","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  let injected = false
  let completeAddition = null
  const io = {
    appendFileSync(file, data, ...rest) {
      if (samePath(file, p.receipts) && !injected) {
        injected = true
        completeAddition = Buffer.from(data)
        const partial = completeAddition.subarray(0, Math.max(1, Math.floor(completeAddition.length / 2)))
        writeFileSync(file, Buffer.concat([before, partial]))
        throw ioError('EIO', 'injected-append-partial-existing')
      }
      return nativeAppend(file, data, ...rest)
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-half-existing'), { io }))
  assert.ok(error, 'partial append must surface as failure')
  assert.match(String(error.message), /injected-append-partial-existing/)
  assert.equal(injected, true, 'fault injection reached receipt append')
  assert.ok(completeAddition && completeAddition.length > 2)
  assert.deepEqual(readFileSync(p.receipts), before, 'only this write’s proven partial prefix is rolled back to exact before')
  assert.equal(inbox.readReceipts(p.receipts).length, 1)
  assertNoWorkLeftovers(root, 'half receipt existing')
})

test('半写回执（新建日志）：撤掉本次非空严格前缀后文件不存在，不留空壳', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  assert.equal(existsSync(p.receipts), false)
  let injected = false
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts) && !injected) {
        injected = true
        const addition = Buffer.from(data)
        writeFileSync(file, addition.subarray(0, Math.max(1, Math.floor(addition.length / 2))))
        throw ioError('EIO', 'injected-append-partial-new')
      }
      throw new Error('unexpected append after injected failure')
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-half-new'), { io }))
  assert.ok(error, 'partial append must not return a row')
  assert.match(String(error.message), /injected-append-partial-new/)
  assert.equal(injected, true)
  assert.equal(existsSync(p.receipts), false, 'only our newly created nonempty strict prefix may be removed')
  assertNoWorkLeftovers(root, 'half receipt new')
})

test('零字节半写/含义不明：新建的空文件也保留，不把空现场当作可删前缀', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  let injected = false
  const io = {
    appendFileSync(file) {
      if (samePath(file, p.receipts) && !injected) {
        injected = true
        writeFileSync(file, Buffer.alloc(0))
        throw ioError('EIO', 'injected-zero-byte-receipt')
      }
      throw new Error('unexpected append after injected zero-byte write')
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-zero-new'), { io }))
  assert.ok(error)
  assert.match(String(error.message), /injected-zero-byte-receipt/)
  assert.equal(existsSync(p.receipts), true, 'empty new target is not a nonempty proven prefix')
  assert.equal(readFileSync(p.receipts).length, 0)
  assertNoWorkLeftovers(root, 'zero byte receipt')
})

test('半写后已有日志被外来覆盖：保留外来字节，不截断、不恢复旧日志', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  const foreign = Buffer.from('{"foreign":"OVERWRITE_DURING_OUR_APPEND_KEEP_EVERY_BYTE","padding":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}\n', 'utf8')
  assert.ok(foreign.length > before.length)
  let injected = false
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts) && !injected) {
        injected = true
        const addition = Buffer.from(data)
        writeFileSync(file, Buffer.concat([before, addition.subarray(0, Math.max(1, Math.floor(addition.length / 3)))]))
        writeFileSync(file, foreign)
        throw ioError('EIO', 'injected-foreign-overwrite-existing')
      }
      throw new Error('unexpected append after injected foreign overwrite')
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-overwritten'), { io }))
  assert.ok(error)
  assert.match(String(error.message), /injected-foreign-overwrite-existing/)
  assert.equal(injected, true)
  assert.deepEqual(readFileSync(p.receipts), foreign, 'foreign replacement is preserved byte-for-byte')
  assertNoWorkLeftovers(root, 'foreign overwrite existing receipt')
})

test('半写后新建日志被外来覆盖或追加：绝不删除目标，保留全部外来字节', async ({ dir }) => {
  for (const kind of ['overwrite', 'append']) {
    const root = join(dir, kind, 'brain')
    const p = inbox.exchangePaths(root)
    mkdirSync(p.base, { recursive: true })
    const foreignOverwrite = Buffer.from('FOREIGN_NEW_OWNER_BYTES_STAY_HERE_NOT_OURS\n', 'utf8')
    const foreignSuffix = Buffer.from('<<FOREIGN_APPEND_AFTER_OUR_PARTIAL>>', 'utf8')
    let injected = false
    let expected = null
    const io = {
      appendFileSync(file, data) {
        if (samePath(file, p.receipts) && !injected) {
          injected = true
          const addition = Buffer.from(data)
          const partial = addition.subarray(0, Math.max(1, Math.floor(addition.length / 2)))
          writeFileSync(file, partial)
          if (kind === 'overwrite') {
            writeFileSync(file, foreignOverwrite)
            expected = foreignOverwrite
          } else {
            nativeAppend(file, foreignSuffix)
            expected = Buffer.concat([partial, foreignSuffix])
          }
          throw ioError('EIO', `injected-new-file-foreign-${kind}`)
        }
        throw new Error('unexpected append after injected foreign mutation')
      },
    }
    const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture(`receipt-new-${kind}`), { io }))
    assert.ok(error, `${kind}: partial write must fail`)
    assert.match(String(error.message), new RegExp(`injected-new-file-foreign-${kind}`))
    assert.equal(injected, true)
    assert.ok(expected && expected.length > 0)
    assert.equal(existsSync(p.receipts), true, `${kind}: foreign-owned new target is not deleted`)
    assert.deepEqual(readFileSync(p.receipts), expected, `${kind}: every foreign byte remains untouched`)
    assertNoWorkLeftovers(root, `foreign ${kind} new receipt`)
  }
})

test('半写撤销复核时不可读：第一次读像本次前缀，第二次 EIO，保留现场不截断', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  let phase = 'before'
  let restoreReads = 0
  let expectedPartial = null
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts)) {
        const addition = Buffer.from(data)
        const partial = addition.subarray(0, Math.max(1, Math.floor(addition.length / 2)))
        expectedPartial = Buffer.concat([before, partial])
        writeFileSync(file, expectedPartial)
        phase = 'partial'
        throw ioError('EIO', 'injected-partial-before-reread-eio')
      }
      throw new Error('unexpected append path')
    },
    readFileSync(file, ...args) {
      if (samePath(file, p.receipts) && phase === 'partial') {
        restoreReads += 1
        if (restoreReads === 2) throw ioError('EIO', 'injected-confirm-reread-EIO')
      }
      return readFileSync(file, ...args)
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-reread-fails'), { io }))
  assert.ok(error)
  assert.match(String(error.message), /injected-partial-before-reread-eio/)
  assert.equal(restoreReads, 2, 'rollback performed its first observation then failed confirmation reread')
  assert.ok(expectedPartial && expectedPartial.length > before.length)
  assert.deepEqual(readFileSync(p.receipts), expectedPartial, 'without a successful confirmation no truncation/delete occurs')
  assertNoWorkLeftovers(root, 'receipt confirmation reread fails')
})

test('半写撤销复核前遭外来改写：旧判断不能用来截断新主人的字节', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  const foreignNow = Buffer.from('{"foreign":"REPLACED_BEFORE_ROLLBACK_CONFIRMATION_MUST_STAY"}\n', 'utf8')
  let phase = 'before'
  let restoreReads = 0
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts)) {
        const addition = Buffer.from(data)
        writeFileSync(file, Buffer.concat([before, addition.subarray(0, Math.max(1, Math.floor(addition.length / 2)))]))
        phase = 'partial'
        throw ioError('EIO', 'injected-partial-before-foreign-change')
      }
      throw new Error('unexpected append path')
    },
    readFileSync(file, ...args) {
      if (samePath(file, p.receipts) && phase === 'partial') {
        restoreReads += 1
        if (restoreReads === 2) {
          writeFileSync(file, foreignNow)
          phase = 'foreign'
        }
      }
      return readFileSync(file, ...args)
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-recheck-foreign'), { io }))
  assert.ok(error)
  assert.match(String(error.message), /injected-partial-before-foreign-change/)
  assert.equal(restoreReads, 2)
  assert.deepEqual(readFileSync(p.receipts), foreignNow, 'second observation differs, so bytes on disk remain untouched')
  assertNoWorkLeftovers(root, 'foreign change before restore confirmation')
})

test('完整回执追加但回读 EIO：保留完整新行，不因读不清而截断或删除', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  let appended = false
  let failedReadback = false
  let written = null
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts)) {
        written = Buffer.from(data)
        writeFileSync(file, Buffer.concat([before, written]))
        appended = true
        return
      }
      throw new Error('unexpected append path')
    },
    readFileSync(file, ...args) {
      if (samePath(file, p.receipts) && appended && !failedReadback) {
        failedReadback = true
        throw ioError('EIO', 'injected-readback-after-complete-append')
      }
      return readFileSync(file, ...args)
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-complete-readback-fails'), { io }))
  assert.ok(error, 'readback failure is reported, never false success')
  assert.match(String(error.message), /injected-readback-after-complete-append/)
  assert.equal(failedReadback, true)
  assert.ok(written && written.length > 2)
  assert.deepEqual(readFileSync(p.receipts), Buffer.concat([before, written]), 'complete new line remains intact; no blind rollback')
  const persisted = inbox.readReceipts(p.receipts)
  assert.equal(persisted.length, 2)
  assert.equal(persisted.at(-1).key, 'receipt-complete-readback-fails')
  assertNoWorkLeftovers(root, 'complete receipt readback failure')
})

test('完整回执写入但 append 回报错误：完整新行保留，不把已写长度误判为半写', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  let written = null
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, p.receipts)) {
        written = Buffer.from(data)
        writeFileSync(file, Buffer.concat([before, written]))
        throw ioError('EIO', 'injected-append-error-after-complete-write')
      }
      throw new Error('unexpected append path')
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-complete-append-throws'), { io }))
  assert.ok(error, 'append error is surfaced as failure')
  assert.match(String(error.message), /injected-append-error-after-complete-write/)
  assert.ok(written && written.length > 2)
  assert.deepEqual(readFileSync(p.receipts), Buffer.concat([before, written]), 'complete addition is not a strict partial prefix')
  assert.equal(inbox.readReceipts(p.receipts).length, 2)
  assert.equal(inbox.readReceipts(p.receipts).at(-1).key, 'receipt-complete-append-throws')
  assertNoWorkLeftovers(root, 'complete append then reported error')
})

test('已有回执不可读：不追加、不把坏读当空日志、不重写原字节', async ({ dir }) => {
  const root = join(dir, 'brain')
  const p = inbox.exchangePaths(root)
  mkdirSync(p.base, { recursive: true })
  const before = Buffer.from('{"version":1,"key":"earlier","stage":"acknowledged","dir":"qq->dsh","at":1}\n', 'utf8')
  writeFileSync(p.receipts, before)
  let reads = 0
  let appendCalls = 0
  const io = {
    readFileSync(file, ...args) {
      if (samePath(file, p.receipts)) {
        reads += 1
        throw ioError('EACCES', 'injected-existing-receipt-unreadable')
      }
      return readFileSync(file, ...args)
    },
    appendFileSync() {
      appendCalls += 1
      throw new Error('append must never be reached when prior bytes are unreadable')
    },
  }
  const error = caughtBy(() => inbox.appendReceipt(p.receipts, receiptFixture('receipt-prior-unreadable'), { io }))
  assert.ok(error, 'unreadable prior receipt log yields failure')
  assert.match(String(error.message), /injected-existing-receipt-unreadable/)
  assert.equal(reads, 1)
  assert.equal(appendCalls, 0, 'no write is attempted without reading the prior log')
  assert.deepEqual(readFileSync(p.receipts), before, 'original bytes remain exact')
  assertNoWorkLeftovers(root, 'unreadable prior receipts')
})

test('端到端半写回执对照：round 报错不确认不推进不归档，原包保留；原生下一轮正常确认', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-round-halfwrite', { at: 1100, bundleAt: 700 })
  let injected = false
  let completeAddition = null
  const io = {
    appendFileSync(file, data) {
      if (samePath(file, fx.p.receipts) && !injected) {
        injected = true
        completeAddition = Buffer.from(data)
        writeFileSync(file, completeAddition.subarray(0, Math.max(1, Math.floor(completeAddition.length / 2))))
        throw ioError('EIO', 'injected-round-receipt-partial')
      }
      throw new Error('unexpected append path')
    },
  }
  const failedRound = exchangeRound.runExchangeRound({ root, now: NOW + 1000, enabled: true, io })
  assert.equal(injected, true, 'round reached the real receipt append')
  assert.ok(completeAddition && completeAddition.length > 2)
  assert.equal(failedRound.taken, 1, 'valid package was drained for acknowledgement')
  assert.equal(failedRound.acknowledged, 0, 'failed receipt append is not reported as acknowledged')
  assert.ok((failedRound.errors?.length ?? 0) >= 1, 'receipt failure is surfaced for retry')
  assert.ok(failedRound.errors.some((line) => /回执失败|receipt/i.test(String(line))), `report names receipt failure: ${JSON.stringify(failedRound.errors)}`)
  assert.equal(failedRound.archived || 0, 0)
  assert.equal(existsSync(fx.p.receipts), false, 'protected new receipt file was only our partial and was withdrawn')
  assert.equal(existsSync(fx.p.watermarks), false, 'no watermark is advanced without an acknowledged receipt')
  assert.equal(existsSync(fx.file), true, 'inbox original remains untouched and untaken')
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assert.equal(existsSync(fx.dest), false, 'unconfirmed package is not archived')
  assertNoWorkLeftovers(root, 'failed half-write round')

  // Same package and same public round entry point, now with the normal filesystem.
  const goodRound = exchangeRound.runExchangeRound({ root, now: NOW + 2000, enabled: true })
  assert.equal(goodRound.errors?.length ?? 0, 0, `normal retry should succeed: ${JSON.stringify(goodRound)}`)
  assert.equal(goodRound.taken, 1, 'no false durable acknowledgement suppressed the retry')
  assert.equal(goodRound.acknowledged, 1)
  assert.equal(inbox.readReceipts(fx.p.receipts).filter((r) => r.stage === 'acknowledged' && r.key === 'guard-round-halfwrite').length, 1)
  assert.deepEqual(inbox.readWatermarks(fx.p.watermarks), { 'qq->dsh': 700 })
  assert.equal(existsSync(fx.file), true, 'one package remains below default keep threshold')
  assert.deepEqual(readFileSync(fx.file), fx.bytes)
  assertNoWorkLeftovers(root, 'successful retry after half-write')
})

// ---------------------------------------------------------------------------
// Real multiprocess archive: each worker imports the same target module and
// waits on a file gate, then all call archiveInbox on one confirmed package.
// ---------------------------------------------------------------------------
function startArchiveWorker(root, goFile) {
  const code = [
    "import fs from 'node:fs'",
    "import { pathToFileURL } from 'node:url'",
    "const inbox = await import(pathToFileURL(process.env.GUARD_TARGET).href)",
    "process.stdout.write(JSON.stringify({ type: 'ready', pid: process.pid }) + '\\n')",
    "const wait = new Int32Array(new SharedArrayBuffer(4))",
    "while (!fs.existsSync(process.env.GUARD_GO)) Atomics.wait(wait, 0, 0, 2)",
    "const value = inbox.archiveInbox(process.env.GUARD_ROOT, { keep: 0 })",
    "process.stdout.write(JSON.stringify({ type: 'result', pid: process.pid, value }) + '\\n')",
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '--eval', code], {
    env: {
      ...process.env,
      // The worker converts this native absolute path to one file: URL itself.
      GUARD_TARGET: join(targetRoot, 'lib', 'orbit', 'exchange-inbox.js'),
      GUARD_ROOT: root,
      GUARD_GO: goFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = '', stderr = '', exit = null
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  const closed = new Promise((resolveExit) => {
    child.on('error', (error) => {
      exit = { code: -1, signal: null, error: String(error?.message ?? error) }
      resolveExit(exit)
    })
    child.on('close', (code, signal) => {
      exit = { code, signal }
      resolveExit(exit)
    })
  })
  return {
    child,
    get exit() { return exit },
    get stdout() { return stdout },
    get stderr() { return stderr },
    closed,
  }
}

test('真实多进程并发归档同一确认包：恰一成功，old完整，其余零，无锁/临时残留', async ({ dir }) => {
  const root = join(dir, 'brain')
  const fx = placeIncoming(root, 'guard-concurrent-archive', { at: 1200, bundleAt: 700 })
  confirmByRound(root, 1)
  const receiptsBefore = readFileSync(fx.p.receipts)
  const marksBefore = readFileSync(fx.p.watermarks)
  const goFile = join(dir, 'archive-go.flag')
  const workers = Array.from({ length: 6 }, () => startArchiveWorker(root, goFile))
  try {
    const deadline = Date.now() + 15000
    while (workers.some((w) => !w.exit && !w.stdout.includes('"type":"ready"'))) {
      if (Date.now() > deadline) throw new Error(`archive workers not ready: ${JSON.stringify(workers.map((w) => ({ stdout: w.stdout, stderr: w.stderr })))}`)
      if (workers.some((w) => w.exit && !w.stdout.includes('"type":"ready"'))) {
        throw new Error(`archive worker exited before ready: ${JSON.stringify(workers.map((w) => ({ exit: w.exit, stdout: w.stdout, stderr: w.stderr })))}`)
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 5))
    }
    writeFileSync(goFile, 'go')
    const exits = await Promise.race([
      Promise.all(workers.map((w) => w.closed)),
      new Promise((resolveTimeout) => setTimeout(() => resolveTimeout(null), 15000)),
    ])
    if (!exits) throw new Error('timed out waiting for archive workers to exit')
    assert.equal(exits.length, 6)
    const rows = []
    for (const worker of workers) {
      assert.equal(worker.exit.code, 0, `worker exit0 stderr=${worker.stderr} stdout=${worker.stdout}`)
      const messages = worker.stdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
      const result = messages.find((m) => m.type === 'result')
      assert.ok(result, `worker emitted result: ${worker.stdout}`)
      assert.equal(result.pid, worker.child.pid)
      rows.push(result)
    }
    assert.equal(new Set(rows.map((r) => r.pid)).size, 6, 'six distinct OS processes participated')
    const totalArchived = rows.reduce((sum, row) => sum + Number(row.value?.archived || 0), 0)
    assert.equal(totalArchived, 1, `exactly one archiver owns the move: ${JSON.stringify(rows)}`)
    assert.equal(rows.filter((row) => row.value?.archived === 1).length, 1)
    assert.ok(rows.every((row) => row.value?.archived === 0 || row.value?.archived === 1))
    assert.equal(existsSync(fx.file), false)
    assert.equal(existsSync(fx.dest), true)
    assert.deepEqual(readFileSync(fx.dest), fx.bytes)
    assert.deepEqual(readFileSync(fx.p.receipts), receiptsBefore)
    assert.deepEqual(readFileSync(fx.p.watermarks), marksBefore)
    assertNoWorkLeftovers(root, 'concurrent archive')
  } finally {
    for (const worker of workers) {
      if (!worker.exit) {
        try { worker.child.kill() } catch {}
      }
    }
    await Promise.race([
      Promise.all(workers.map((w) => w.closed)),
      new Promise((resolveDelay) => setTimeout(resolveDelay, 3000)),
    ])
  }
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
      try { removeVerified(dir, runRoot, identity, `guard case ${i + 1}`) } catch (error) {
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
  try { removeVerified(runRoot, reportsReal, runIdentity, 'guard run root') } catch (error) {
    harnessError = `${harnessError ?? ''}\ncleanup: ${String(error?.message ?? error)}`.trim()
  }
}

const failed = results.filter((row) => !row.ok).length
process.stdout.write(`\nexchange-guards-018 ${baselineMode ? 'baseline-readonly' : 'development-018'} on ${targetLabel}: ${results.length - failed}/${results.length} passed\n`)
if (harnessError) process.stdout.write(`harnessError: ${harnessError}\n`)
if (!baselineMode || failed) {
  for (const name of ['exchange-inbox.js', 'file-transaction.js']) {
    const file = join(targetRoot, 'lib', 'orbit', name)
    if (existsSync(file)) process.stdout.write(`  ${name} sha256=${sha256(readFileSync(file))}\n`)
  }
}
if (harnessError || failed) process.exitCode = 1
