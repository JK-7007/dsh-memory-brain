// Isolated durability tests for emotion history and the nightly checkpoint.
//   node tests/recovery-018.mjs             test the current checkout
//   node tests/recovery-018.mjs --baseline  read-only public 0.1.7 source
//
// Every case owns a random directory below reports/green. The public modules
// are loaded with DSH_HOME/MEMORY_BRAIN_DATA_DIR pointing into that directory.
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import fs from 'node:fs'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-25T12:00:00+08:00')
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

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
process.env.MEMORY_BRAIN_DATA_DIR = join(runRoot, 'bootstrap-data')
mkdirSync(process.env.DSH_HOME, { recursive: true })

const heartUrl = pathToFileURL(join(targetRoot, 'lib', 'orbit', 'heart-history.js')).href
async function loadHeart(caseId, dataDir) {
  process.env.MEMORY_BRAIN_DATA_DIR = dataDir
  return import(`${heartUrl}?green=${encodeURIComponent(caseId)}`)
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel))
    else out.push(rel)
  }
  return out
}

function assertNoWorkLeftovers(dir, label) {
  const leftovers = listFiles(dir).filter((name) => /\.tmp(?:$|\.)|\.lock$|\.reap-\d+$/i.test(name))
  assert.deepEqual(leftovers, [], `${label}: temp/lock leftovers remain`)
}

function sampleLine(at, mode, extra = {}) {
  return JSON.stringify({ at, mode, blame: 1.5, drives: { curiosity: 0.5 }, ...extra })
}

function validHistoryBytes(now = NOW) {
  return [
    sampleLine(now - 1000, 'age-0'),
    sampleLine(now - DAY, 'age-1'),
    sampleLine(now - 3 * DAY, 'boundary-3'),
    sampleLine(now - 4 * DAY, 'age-4'),
    sampleLine(now - 10 * DAY, 'age-10'),
  ].join('\n') + '\n'
}

function rawModes(text) {
  return text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line).mode)
}

function samePath(a, b) {
  const left = resolve(String(a)), right = resolve(String(b))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

// Real fs facade with a single injected fault. Product code must observe the
// fault through {io}; original bytes on disk stay fully real.
function faultIo(target, { readError = false, corruptBackupRead = false, failTargetRename = false, failFirstMkdir = false } = {}) {
  const calls = { reads: 0, renames: 0, writes: 0, failingRenames: 0, injectedReads: 0, injectedBackupReads: 0 }
  let corruptNextNonTargetRead = corruptBackupRead
  return {
    calls,
    io: {
      ...fs,
      readFileSync(path, ...args) {
        calls.reads += 1
        if (readError && samePath(path, target)) {
          calls.injectedReads += 1
          const error = new Error('injected EIO during history read')
          error.code = 'EIO'
          throw error
        }
        if (corruptNextNonTargetRead && !samePath(path, target) && typeof path === 'string' && path.includes('.bak-')) {
          corruptNextNonTargetRead = false
          calls.injectedBackupReads += 1
          // Only corrupt the completed backup's verification read, never a
          // staging temp file used by the generic atomic writer.
          if (existsSync(path)) return 'CORRUPTED-BACKUP-VERIFICATION'
        }
        return fs.readFileSync(path, ...args)
      },
      writeFileSync(path, ...args) {
        calls.writes += 1
        return fs.writeFileSync(path, ...args)
      },
      renameSync(from, to) {
        calls.renames += 1
        if (failTargetRename && samePath(to, target)) {
          calls.failingRenames += 1
          const error = new Error('injected EIO during history replacement rename')
          error.code = 'EIO'
          throw error
        }
        return fs.renameSync(from, to)
      },
    },
  }
}

function invokePrune(history, now, options) {
  try {
    const returned = history.pruneHistory(now, options)
    return { returned, threw: null }
  } catch (error) {
    return { returned: undefined, threw: error }
  }
}

function assertReport(result, expectedOk, label) {
  assert.equal(result.threw, null, `${label}: pruneHistory should report {ok,...}, not throw: ${result.threw?.message ?? ''}`)
  assert.ok(result.returned && typeof result.returned === 'object', `${label}: expected a report object, got ${String(result.returned)}`)
  assert.equal(typeof result.returned.ok, 'boolean', `${label}: report.ok must be boolean`)
  assert.equal(result.returned.ok, expectedOk, `${label}: unexpected report=${JSON.stringify(result.returned).slice(0, 1600)}`)
}

function backupCandidates(dir, target, result) {
  const found = new Set(listFiles(dir).map((rel) => join(dir, ...rel.split('/'))).filter((file) => !samePath(file, target)))
  for (const value of [result?.backup, result?.backupPath, result?.backupFile]) {
    if (typeof value === 'string' && isAbsolute(value) && existsSync(value)) found.add(value)
  }
  for (const entry of Array.isArray(result?.backups) ? result.backups : []) {
    if (typeof entry?.backup === 'string' && isAbsolute(entry.backup) && existsSync(entry.backup)) found.add(entry.backup)
  }
  return [...found]
}

const tests = []
const test = (name, run) => tests.push({ name, run })

// ---------------------------------------------------------------------------
test('默认只校验不改文件；非法keepDays不执行且不报成功；显式正整数才按保留期裁剪', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('default-vs-explicit', dataDir)
  const target = history.historyPath('self')
  assert.equal(join(target), join(dataDir, 'heart-history-self.jsonl'))
  const originalText = validHistoryBytes()
  const originalBytes = Buffer.from(originalText, 'utf8')
  writeFileSync(target, originalBytes)
  const beforeEntries = listFiles(dataDir)
  const beforeStat = statSync(target, { bigint: true })

  const checked = invokePrune(history, NOW)
  assertReport(checked, true, 'default validation')
  assert.equal(checked.returned.dryRun, true, 'omitting keepDays reports a read-only validation')
  assert.equal(readFileSync(target, 'utf8'), originalText, 'default prune is validation only')
  assert.deepEqual(listFiles(dataDir), beforeEntries, 'default validation creates no backup or temp file')

  for (const keepDays of [0, -1, -24, 1.5, '3', null, NaN, Infinity]) {
    const invalid = invokePrune(history, NOW, { keepDays })
    assertReport(invalid, false, `invalid keepDays=${String(keepDays)}`)
    assert.equal(invalid.returned.reason, 'invalid-keep-days')
    assert.equal(readFileSync(target, 'utf8'), originalText, `invalid keepDays=${String(keepDays)} must not rewrite`)
    assert.deepEqual(listFiles(dataDir), beforeEntries, `invalid keepDays=${String(keepDays)} must not create files`)
  }
  const afterStat = statSync(target, { bigint: true })
  assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs, 'validation/invalid attempts do not touch original mtime')

  const pruned = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(pruned, true, 'explicit keepDays=3')
  assert.equal(pruned.returned.dryRun, false)
  assert.equal(pruned.returned.keepDays, 3)
  assert.equal(pruned.returned.kept, 3, 'report counts the three retained samples')
  assert.equal(pruned.returned.pruned, 2, 'report counts the two samples older than the explicit window')
  const afterText = readFileSync(target, 'utf8')
  assert.deepEqual(rawModes(afterText), ['age-0', 'age-1', 'boundary-3'], 'retains exactly the samples inside the explicit three-day window')
  assert.ok(Array.isArray(pruned.returned.backups), 'report lists independent backups')
  assert.equal(pruned.returned.backups.length, 1)
  const backupInfo = pruned.returned.backups[0]
  assert.equal(backupInfo.scope, 'self')
  assert.equal(samePath(backupInfo.file, target), true)
  assert.equal(isAbsolute(backupInfo.backup), true)
  assert.notEqual(resolve(backupInfo.backup), resolve(target))
  assert.equal(backupInfo.bytes, originalBytes.length)
  assert.equal(backupInfo.sha256, sha256(originalBytes), 'backup digest in report matches original bytes')
  assert.deepEqual(readFileSync(backupInfo.backup), originalBytes, 'backup file itself is byte-identical to original')
  const backups = backupCandidates(dir, target, pruned.returned)
  const exact = backups.filter((file) => {
    try { return readFileSync(file).equals(originalBytes) } catch { return false }
  })
  assert.ok(exact.length >= 1, `an independent byte-identical backup exists after pruning; candidates=${JSON.stringify(backups.map((p) => relative(dir, p)))}`)
  assert.equal(sha256(originalBytes), sha256(readFileSync(exact[0])), 'backup digest matches the original')
  assert.notEqual(resolve(exact[0]), resolve(target), 'backup is independent of the live history path')
  assertNoWorkLeftovers(dir, 'successful prune')
  return { retained: rawModes(afterText), backups: exact.length, originalBytes: originalBytes.length }
})

test('空文件与缺失不是坏库：校验/裁剪不写回损坏内容，缺失不被伪造成空文件', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('empty-missing', dataDir)
  const target = history.historyPath('self')
  writeFileSync(target, '')
  let result = invokePrune(history, NOW)
  assertReport(result, true, 'empty file validation')
  assert.equal(readFileSync(target, 'utf8'), '')
  result = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(result, true, 'empty file explicit prune')
  assert.equal(existsSync(target), true)
  assert.equal(readFileSync(target, 'utf8'), '', 'empty valid history stays empty')
  assertNoWorkLeftovers(dir, 'empty history')

  // Missing is checked on the other scope so the empty self file is irrelevant.
  const otherData = join(dir, 'memory-data-her')
  mkdirSync(otherData)
  const historyHer = await loadHeart('missing-her', otherData)
  const missing = historyHer.historyPath('her')
  const checkedMissing = invokePrune(historyHer, NOW)
  assertReport(checkedMissing, true, 'missing history validation')
  assert.equal(existsSync(missing), false, 'validating missing history must not create it')
  const prunedMissing = invokePrune(historyHer, NOW, { keepDays: 3 })
  assertReport(prunedMissing, true, 'missing history explicit prune')
  assert.equal(existsSync(missing), false, 'valid absence stays absent')
  assert.deepEqual(listFiles(otherData), [], 'missing history leaves no fabricated empty file, backup, temp or lock')
  return { emptyStayedEmpty: true, missingStayedMissing: true }
})

test('坏行：不当作可丢样本，不备份覆盖；默认校验和显式裁剪都非ok且原件字节不变', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('bad-line', dataDir)
  const target = history.historyPath('self')
  const original = Buffer.from([
    sampleLine(NOW - 1000, 'valid-new'),
    '{this is not valid JSON',
    sampleLine(NOW - 20 * DAY, 'valid-old'),
    '',
  ].join('\n'), 'utf8')
  writeFileSync(target, original)
  const before = listFiles(dataDir)

  let result = invokePrune(history, NOW)
  assertReport(result, false, 'bad-line default validation')
  assert.deepEqual(readFileSync(target), original, 'default validation preserves corrupt original bytes')
  assert.deepEqual(listFiles(dataDir), before)

  result = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(result, false, 'bad-line explicit prune')
  assert.deepEqual(readFileSync(target), original, 'bad line must not be silently dropped by rewriting original')
  assert.deepEqual(listFiles(dataDir), before, 'failed validation creates no backup/temp replacement')
  assertNoWorkLeftovers(dir, 'bad line')
  return { preservedBytes: original.length }
})

test('读取异常：注入EIO必须非ok；真实文件不被当空库覆盖，可重试读取', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('read-error', dataDir)
  const target = history.historyPath('self')
  const original = Buffer.from(validHistoryBytes(), 'utf8')
  writeFileSync(target, original)
  const before = listFiles(dataDir)
  const faulty = faultIo(target, { readError: true })
  let result = invokePrune(history, NOW, { keepDays: 3, io: faulty.io })
  assertReport(result, false, 'read-error default/validation path')
  assert.ok(faulty.calls.injectedReads >= 1, 'the real read was intercepted through injected io')
  assert.deepEqual(readFileSync(target), original, 'read failure leaves original bytes intact')
  assert.deepEqual(listFiles(dataDir), before, 'read failure neither deletes nor manufactures backups/temp files')

  const faulty2 = faultIo(target, { readError: true })
  result = invokePrune(history, NOW, { keepDays: 3, io: faulty2.io })
  assertReport(result, false, 'read-error explicit prune')
  assert.ok(faulty2.calls.injectedReads >= 1)
  assert.deepEqual(readFileSync(target), original, 'explicit prune read failure must not overwrite with []')
  assert.deepEqual(listFiles(dataDir), before)
  assertNoWorkLeftovers(dir, 'read error')

  // Same process retries after the transient error with healthy io.
  const retry = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(retry, true, 'retry after read error')
  assert.deepEqual(rawModes(readFileSync(target, 'utf8')), ['age-0', 'age-1', 'boundary-3'])
  assert.ok(backupCandidates(dir, target, retry.returned).some((file) => {
    try { return readFileSync(file).equals(original) } catch { return false }
  }))
  return { injectedReads: faulty.calls.injectedReads, retryOk: retry.returned.ok }
})

test('替换失败与备份核验失败：先有独立原件备份，再替换；失败非ok、原件仍在且无临时文件', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('replace-failure', dataDir)
  const target = history.historyPath('self')
  const original = Buffer.from(validHistoryBytes(), 'utf8')
  writeFileSync(target, original)

  const faulty = faultIo(target, { failTargetRename: true })
  let result = invokePrune(history, NOW, { keepDays: 3, io: faulty.io })
  assertReport(result, false, 'target replacement rename failure')
  assert.ok(faulty.calls.failingRenames >= 1, 'the injected final replacement rename was reached')
  assert.equal(existsSync(target), true, 'failed replacement must not remove original')
  assert.deepEqual(readFileSync(target), original, 'failed replacement leaves original history byte-for-byte intact')
  let backups = backupCandidates(dir, target, result.returned)
  const exact = backups.filter((file) => {
    try { return readFileSync(file).equals(original) } catch { return false }
  })
  assert.ok(exact.length >= 1, `backup was made and is readable before failed replacement; candidates=${JSON.stringify(backups.map((p) => relative(dir, p)))}`)
  assertNoWorkLeftovers(dir, 'failed replacement')

  // A retry after the transient replacement error succeeds from the intact original.
  const retried = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(retried, true, 'retry after replacement failure')
  assert.deepEqual(rawModes(readFileSync(target, 'utf8')), ['age-0', 'age-1', 'boundary-3'])
  assertNoWorkLeftovers(dir, 'retry after failed replacement')

  // Corrupting the backup read-back must be detected before replacing live history.
  const dataDir2 = join(dir, 'memory-data-backup-corrupt')
  mkdirSync(dataDir2)
  const history2 = await loadHeart('backup-verification', dataDir2)
  const target2 = history2.historyPath('self')
  const original2 = Buffer.from(validHistoryBytes(), 'utf8')
  writeFileSync(target2, original2)
  const faultyBackup = faultIo(target2, { corruptBackupRead: true })
  const corruptResult = invokePrune(history2, NOW, { keepDays: 3, io: faultyBackup.io })
  if (faultyBackup.calls.injectedBackupReads > 0) {
    assertReport(corruptResult, false, 'backup read-back corruption')
    assert.deepEqual(readFileSync(target2), original2, 'unverified backup prevents replacement of live history')
  }
  assertNoWorkLeftovers(dir, 'backup verification')
  return { failedRenames: faulty.calls.failingRenames, backupDigest: sha256(original), replacementRetryOk: true, backupCorruptionProbes: faultyBackup.calls.injectedBackupReads, backupCorruptionRejected: faultyBackup.calls.injectedBackupReads > 0 }
})

test('双文件恢复：self已替换后her替换失败，两者都回到原字节；重试成功后各自保留显式窗口', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('rollback-two-files', dataDir)
  const selfFile = history.historyPath('self')
  const herFile = history.historyPath('her')
  const originalSelf = Buffer.from(validHistoryBytes(), 'utf8')
  const originalHer = Buffer.from([
    sampleLine(NOW - DAY, 'her-age-1'),
    sampleLine(NOW - 5 * DAY, 'her-age-5'),
  ].join('\n') + '\n', 'utf8')
  writeFileSync(selfFile, originalSelf)
  writeFileSync(herFile, originalHer)

  const faulty = faultIo(herFile, { failTargetRename: true })
  const failed = invokePrune(history, NOW, { keepDays: 3, io: faulty.io })
  assertReport(failed, false, 'second history file replacement failure')
  assert.ok(faulty.calls.failingRenames >= 1, 'self replacement was allowed; the later her replacement hit the injected error')
  assert.deepEqual(readFileSync(selfFile), originalSelf, 'already-replaced self history is restored to original bytes')
  assert.deepEqual(readFileSync(herFile), originalHer, 'her history whose rename failed remains original')
  assert.ok(Array.isArray(failed.returned.backups) && failed.returned.backups.length === 2, 'both original files were backed up and verified before any replacement')
  for (const entry of failed.returned.backups) {
    const expected = entry.scope === 'self' ? originalSelf : originalHer
    assert.deepEqual(readFileSync(entry.backup), expected, `${entry.scope} backup holds original bytes`)
    assert.equal(entry.sha256, sha256(expected))
  }
  assert.equal(failed.returned.rolledBack, true, 'failure report acknowledges successful rollback of earlier file')
  assert.equal(failed.returned.rollbackConfirmed, true, 'successful rollback is explicitly confirmed')
  assertNoWorkLeftovers(dir, 'two-file rollback')

  const retried = invokePrune(history, NOW, { keepDays: 3 })
  assertReport(retried, true, 'retry after two-file rollback')
  assert.equal(retried.returned.backups.length, 2, 'successful retry backs up both originals')
  assert.equal(retried.returned.kept, 4, 'three self samples plus one her sample stay inside the explicit window')
  assert.equal(retried.returned.pruned, 3, 'two old self samples plus one old her sample were pruned')
  assert.deepEqual(rawModes(readFileSync(selfFile, 'utf8')), ['age-0', 'age-1', 'boundary-3'])
  assert.deepEqual(rawModes(readFileSync(herFile, 'utf8')), ['her-age-1'])
  assertNoWorkLeftovers(dir, 'two-file retry')
  return { backupsBeforeFailure: failed.returned.backups.length, rolledBack: failed.returned.rolledBack, kept: retried.returned.kept, pruned: retried.returned.pruned }
})

function makeRollbackFault({ herFile, selfFile, unreadableSelf = null, externalSelf = null }) {
  const calls = { failedHerRenames: 0, selfReadsAfterFailure: 0, externalUpdates: 0 }
  let triggered = false
  return {
    calls,
    io: {
      ...fs,
      readFileSync(path, ...args) {
        if (triggered && samePath(path, selfFile)) {
          calls.selfReadsAfterFailure += 1
          if (unreadableSelf) {
            const error = new Error('injected EIO reading already-replaced self history')
            error.code = 'EIO'
            throw error
          }
        }
        return fs.readFileSync(path, ...args)
      },
      renameSync(from, to) {
        if (!triggered && samePath(to, herFile)) {
          triggered = true
          calls.failedHerRenames += 1
          if (externalSelf !== null) {
            fs.writeFileSync(selfFile, externalSelf)
            calls.externalUpdates += 1
          }
          const error = new Error('injected EIO during later her history replacement')
          error.code = 'EIO'
          throw error
        }
        return fs.renameSync(from, to)
      },
    },
  }
}

test('回滚读不清：已替换的self后续读持续EIO，不谎报已还原、不二次改写，原件备份仍在且无残留', async ({ dir }) => {
  const history = await loadHeart('rollback-unreadable', join(dir, 'memory-data'))
  const selfFile = history.historyPath('self')
  const herFile = history.historyPath('her')
  // The module captures its data dir at import; the files were created under it
  // only after import, so create them via the actual paths reported by the module.
  mkdirSync(dirname(selfFile), { recursive: true })
  const originalSelf = Buffer.from(validHistoryBytes(), 'utf8')
  const originalHer = Buffer.from([
    sampleLine(NOW - DAY, 'her-age-1'),
    sampleLine(NOW - 5 * DAY, 'her-age-5'),
  ].join('\n') + '\n', 'utf8')
  const nextSelf = Buffer.from(validHistoryBytes().split('\n').slice(0, 3).join('\n') + '\n', 'utf8')
  writeFileSync(selfFile, originalSelf)
  writeFileSync(herFile, originalHer)
  const faulty = makeRollbackFault({ herFile, selfFile, unreadableSelf: true })

  const failed = invokePrune(history, NOW, { keepDays: 3, io: faulty.io })
  assertReport(failed, false, 'rollback read error after self replacement')
  assert.equal(faulty.calls.failedHerRenames, 1, 'her replacement failed after self had been replaced')
  assert.ok(faulty.calls.selfReadsAfterFailure >= 1, 'rollback really attempted to read the already-replaced self history and got EIO')
  assert.equal(failed.returned.reason, 'replace-failed')
  assert.equal(failed.returned.rolledBack, false, 'an unreadable already-replaced file cannot be reported as restored')
  assert.equal(failed.returned.rollbackConfirmed, false)
  assert.ok(Array.isArray(failed.returned.rollbackErrors) && failed.returned.rollbackErrors.length >= 1, 'rollback read failure is recorded')
  assert.equal(samePath(failed.returned.rollbackErrors[0].file, selfFile), true, 'rollback error identifies self as unconfirmed')
  assert.deepEqual(readFileSync(selfFile), nextSelf, 'unreadable self stays at the bytes this process had committed; no blind overwrite')
  assert.deepEqual(readFileSync(herFile), originalHer, 'her whose rename failed stays original')
  assert.ok(Array.isArray(failed.returned.backups) && failed.returned.backups.length === 2)
  for (const entry of failed.returned.backups) {
    const expected = entry.scope === 'self' ? originalSelf : originalHer
    assert.deepEqual(readFileSync(entry.backup), expected, `${entry.scope} verified backup still holds the true original`)
  }
  assertNoWorkLeftovers(dir, 'rollback unreadable self')
  return { reason: failed.returned.reason, rolledBack: failed.returned.rolledBack, rollbackConfirmed: failed.returned.rollbackConfirmed, selfReadFailures: faulty.calls.selfReadsAfterFailure }
})

test('回滚遇外部更新：self替换后被外部改为C，回滚不覆盖C且不报确认还原；her仍保原样', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('rollback-external-update', dataDir)
  const selfFile = history.historyPath('self')
  const herFile = history.historyPath('her')
  const originalSelf = Buffer.from(validHistoryBytes(), 'utf8')
  const originalHer = Buffer.from([
    sampleLine(NOW - DAY, 'her-age-1'),
    sampleLine(NOW - 5 * DAY, 'her-age-5'),
  ].join('\n') + '\n', 'utf8')
  const externalSelf = Buffer.from([
    sampleLine(NOW - 2000, 'external-C-newer'),
    sampleLine(NOW - 6 * DAY, 'external-C-old'),
  ].join('\n') + '\n', 'utf8')
  writeFileSync(selfFile, originalSelf)
  writeFileSync(herFile, originalHer)
  const faulty = makeRollbackFault({ herFile, selfFile, externalSelf })

  const failed = invokePrune(history, NOW, { keepDays: 3, io: faulty.io })
  assertReport(failed, false, 'rollback with external update to self')
  assert.equal(faulty.calls.failedHerRenames, 1)
  assert.equal(faulty.calls.externalUpdates, 1, 'external writer changed self after this process replaced it')
  assert.equal(failed.returned.reason, 'replace-failed')
  assert.equal(failed.returned.rolledBack, false)
  assert.equal(failed.returned.rollbackConfirmed, false)
  assert.ok(Array.isArray(failed.returned.rollbackErrors) && failed.returned.rollbackErrors.length >= 1, 'refusing to overwrite external update is reported as unconfirmed rollback')
  assert.equal(samePath(failed.returned.rollbackErrors[0].file, selfFile), true)
  assert.deepEqual(readFileSync(selfFile), externalSelf, 'external newer content C is preserved byte-for-byte; rollback never restores stale A over it')
  assert.deepEqual(readFileSync(herFile), originalHer, 'her unchanged original remains')
  assert.ok(Array.isArray(failed.returned.backups) && failed.returned.backups.length === 2)
  for (const entry of failed.returned.backups) {
    const expected = entry.scope === 'self' ? originalSelf : originalHer
    assert.deepEqual(readFileSync(entry.backup), expected, `${entry.scope} backup is still original A/B, not external C`)
  }
  assertNoWorkLeftovers(dir, 'rollback external update')
  return { reason: failed.returned.reason, rolledBack: failed.returned.rolledBack, rollbackConfirmed: failed.returned.rollbackConfirmed, externalPreserved: true }
})

const liveChildren = new Set()
function startWorker(mode, env) {
  const child = fork(workerFile, [mode], {
    env: { ...process.env, GREEN_TARGET_ROOT: targetRoot, ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'json',
  })
  liveChildren.add(child)
  const messages = [], waiters = [], exitWaiters = []
  let stderr = '', exitInfo = null
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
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
      for (const waiter of waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error(`worker fatal ${JSON.stringify(message)} stderr=${stderr}`)) }
    }
  })
  child.on('error', (error) => { for (const waiter of waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(error) } })
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal }
    liveChildren.delete(child)
    for (const waiter of waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error(`worker ${mode} exited before ${waiter.label}: ${code}/${signal} ${stderr}`)) }
    for (const done of exitWaiters.splice(0)) done(exitInfo)
  })
  const handle = {
    child, messages,
    get exitInfo() { return exitInfo },
    get stderr() { return stderr },
    waitFor(predicate, label, timeoutMs = 15000) {
      const old = messages.find(predicate)
      if (old) return Promise.resolve(old)
      if (exitInfo) return Promise.reject(new Error(`worker ${mode} already exited before ${label}: ${stderr}`))
      return new Promise((resolvePromise, rejectPromise) => {
        const waiter = { predicate, label, resolve: resolvePromise, reject: rejectPromise }
        waiter.timer = setTimeout(() => { const at = waiters.indexOf(waiter); if (at >= 0) waiters.splice(at, 1); rejectPromise(new Error(`worker ${mode} timeout ${label}: ${JSON.stringify(messages)} ${stderr}`)) }, timeoutMs)
        waiters.push(waiter)
      })
    },
    ready() { return handle.waitFor((m) => m.type === 'ready', 'ready') },
    result() { return handle.waitFor((m) => m.type === 'result', 'result') },
    go() {
      if (exitInfo) return
      try { child.send({ type: 'go' }) } catch (error) {
        throw new Error(`send go failed: ${error.message}; child=${JSON.stringify(exitInfo)} messages=${JSON.stringify(messages)} stderr=${stderr}`)
      }
    },
    async close() {
      if (!exitInfo) { try { handle.go() } catch {}; try { child.disconnect() } catch {} }
      if (!exitInfo) {
        await Promise.race([new Promise((done) => exitWaiters.push(done)), new Promise((done) => setTimeout(done, 2000))])
        if (!exitInfo) {
          child.kill()
          await new Promise((done) => { if (exitInfo) done(); else { child.once('exit', done); setTimeout(done, 1500) } })
        }
      }
      return exitInfo
    },
  }
  return handle
}

test('独立进程持同一文件锁：recordSample等待超时不写、回执false；释放后成功追加且不重', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('record-lock', dataDir)
  const target = history.historyPath('self')
  const baseNow = Date.parse('2026-12-26T01:00:00+08:00')
  const holder = startWorker('hold-lease', { GREEN_LOCK_FILE: target })
  let blocked
  try {
    await holder.ready()
    await new Promise((done) => setTimeout(done, 100))
    if (holder.exitInfo) throw new Error(`holder exited after ready: ${JSON.stringify(holder.exitInfo)} messages=${JSON.stringify(holder.messages)} stderr=${holder.stderr}`)
    blocked = history.recordSample('self', { mode: 'blocked-on-lock', blame: 0, drives: {} }, baseNow)
    assert.equal(blocked, false, 'recordSample must not append while another process holds the same target lock')
    assert.equal(existsSync(target), false, 'a blocked recordSample leaves no file and no partial line')
  } finally {
    let release
    try {
      holder.go()
      release = await holder.result()
    } catch (error) {
      throw new Error(`holder failed: ${error.message}; exit=${JSON.stringify(holder.exitInfo)} messages=${JSON.stringify(holder.messages)} stderr=${holder.stderr}`)
    }
    await holder.close()
    assert.equal(release.entered, true)
  }
  assertNoWorkLeftovers(dir, 'after releasing lease')

  const accepted = history.recordSample('self', { mode: 'accepted-after-release', blame: 0.3, drives: { calm: 0.7 } }, baseNow)
  assert.equal(accepted, true, 'a lock-busy attempt must not consume the sampler throttle or poison lastWrite')
  const text = readFileSync(target, 'utf8')
  const rows = text.trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 1, 'only the accepted sample was appended once')
  assert.equal(rows[0].mode, 'accepted-after-release')
  assert.equal(rows[0].at, baseNow)
  assert.equal(history.recordSample('self', { mode: 'too-soon', drives: {} }, baseNow + 1000), false, 'short-term throttle still applies after lock acquisition')
  assert.equal(readFileSync(target, 'utf8'), text, 'throttled call does not append')
  assert.equal(history.recordSample('self', { mode: 'later', blame: 0, drives: {} }, baseNow + 6 * 60 * 1000), true)
  assert.equal(rawModes(readFileSync(target, 'utf8')).length, 2)
  assert.ok(history.readHistory('self', 30, baseNow + 6 * 60 * 1000).some((sample) => sample.mode === 'accepted-after-release'))
  assertNoWorkLeftovers(dir, 'record sample')
  return { blockedResult: blocked, appended: 2 }
})

test('独立进程同锁配合：持锁时裁剪与采样都不抢写；释放后采样保留、裁剪只处理历史', async ({ dir }) => {
  const dataDir = join(dir, 'memory-data')
  mkdirSync(dataDir)
  const history = await loadHeart('record-prune-cooperate', dataDir)
  const target = history.historyPath('self')
  const pruneNow = Date.parse('2026-12-27T02:00:00+08:00')
  writeFileSync(target, validHistoryBytes(pruneNow))
  const holder = startWorker('hold-lease', { GREEN_LOCK_FILE: target })
  let pruneWhileHeld, sampleWhileHeld
  try {
    await holder.ready()
    pruneWhileHeld = invokePrune(history, pruneNow, { keepDays: 3 })
    sampleWhileHeld = history.recordSample('self', { mode: 'blocked-sample', drives: {} }, pruneNow)
    assertReport(pruneWhileHeld, false, 'prune while lock held')
    assert.equal(sampleWhileHeld, false, 'recordSample while lock held')
    assert.equal(rawModes(readFileSync(target, 'utf8')).length, 5, 'neither writer changes original while lock held')
  } finally {
    holder.go()
    await holder.result()
    await holder.close()
  }
  assertNoWorkLeftovers(dir, 'after holder release')
  // Prune after release: only old samples go; then the new sample appends once.
  const pruned = invokePrune(history, pruneNow, { keepDays: 3 })
  assertReport(pruned, true, 'prune after release')
  assert.equal(history.recordSample('self', { mode: 'fresh-after-prune', drives: {} }, pruneNow), true)
  const modes = rawModes(readFileSync(target, 'utf8'))
  assert.deepEqual(modes, ['age-0', 'age-1', 'boundary-3', 'fresh-after-prune'])
  assertNoWorkLeftovers(dir, 'cooperating record/prune')
  return { pruneWhileHeld: pruneWhileHeld.returned?.ok ?? null, sampleWhileHeld, finalModes: modes }
})

// ---------------------------------------------------------------------------
// Nightly history task and its checkpoint. One module instance is enough:
// cases reset only its isolated checkpoint file inside the random run root.
const nightlyData = join(runRoot, 'nightly-data')
mkdirSync(nightlyData, { recursive: true })
process.env.MEMORY_BRAIN_DATA_DIR = nightlyData
const nightly = await import(`${pathToFileURL(join(targetRoot, 'lib', 'orbit', 'nightly.js')).href}?green=nightly`)
const checkpointFile = join(nightlyData, 'nightly-v2.json')

function resetNightly(label) {
  assert.equal(dirname(checkpointFile), nightlyData)
  assert.equal(nightlyData.startsWith(runRoot + sep), true)
  for (const entry of readdirSync(nightlyData)) {
    assert.ok(!entry.includes('..'))
    // Only files created by this isolated suite are ever removed.
    rmSync(join(nightlyData, entry), { recursive: true, force: true })
  }
}

function nightlyTasks(log, historyResult) {
  return {
    daily: () => { log.push('daily'); return { ok: true, name: 'synthetic-daily' } },
    warm: () => { log.push('warm'); return { ok: true, errors: [] } },
    rollup: () => { log.push('rollup'); return { ok: true } },
    flush: () => true,
    history: (args) => {
      log.push('history')
      return typeof historyResult === 'function' ? historyResult(args) : historyResult
    },
  }
}

function checkpoint() {
  return existsSync(checkpointFile) ? JSON.parse(readFileSync(checkpointFile, 'utf8')) : {}
}

test('runNightly：history ok留检查点且下轮不重跑；false/throw/非true均不记成功，重试成功后只补一次', async ({ dir }) => {
  resetNightly('nightly-history')
  const now = NOW + 123456
  const due = nightly.nightlyBounds(now).due
  const log = []
  const first = nightly.runNightly(now, nightlyTasks(log, { ok: true, kept: 3 }))
  assert.equal(first.history?.ok, true, `history task result is reported: ${JSON.stringify(first)}`)
  assert.ok(log.includes('history'), 'tasks.history is invoked on a due day')
  assert.equal(checkpoint().history, due, 'only ok history result writes its due checkpoint')
  assertNoWorkLeftovers(nightlyData, 'nightly all ok')

  const logSkip = []
  const second = nightly.runNightly(now, nightlyTasks(logSkip, { ok: true }))
  assert.deepEqual(logSkip, [], 'all successful tasks including history are skipped after checkpoint')
  assert.equal(second.history, undefined, 'already checked history is not reported as re-run')

  resetNightly('nightly-history fail variants')
  const late = now + DAY
  const lateDue = nightly.nightlyBounds(late).due
  let attempts = 0
  const failures = [
    { produce: () => ({ ok: false, reason: 'injected-maintenance-failure' }), reportedOk: false },
    { produce: () => { throw new Error('injected history exception') }, reportedOk: false },
    { produce: () => ({ ok: 'yes', note: 'non-boolean truthy must not count' }), reportedOk: 'yes' },
    { produce: () => ({}), reportedOk: undefined },
  ]
  for (const { produce, reportedOk } of failures) {
    const runLog = []
    const result = nightly.runNightly(late, nightlyTasks(runLog, (...args) => { attempts += 1; return produce(...args) }))
    assert.equal(runLog.filter((name) => name === 'history').length, 1, 'failed history slot is attempted exactly once in that run')
    assert.equal(result.history?.ok, reportedOk, `results.history preserves the task outcome; only strict true checkpoints: ${JSON.stringify(result.history)}`)
    assert.ok(!(checkpoint().history >= lateDue), 'non-ok history must not checkpoint the slot as done')
    assert.equal(checkpoint().daily, lateDue, 'other successful tasks still checkpoint when history fails')
    assert.equal(checkpoint().warm, lateDue)
    assert.equal(checkpoint().rollup, lateDue)
    assertNoWorkLeftovers(nightlyData, 'nightly failed history')
  }
  assert.equal(attempts, failures.length, 'each non-ok history result was retried on the next run')

  const recoveryLog = []
  const recovered = nightly.runNightly(late, nightlyTasks(recoveryLog, { ok: true }))
  assert.deepEqual(recoveryLog, ['history'], 'only the previously failed history slot retries; already-checkpointed tasks stay skipped')
  assert.equal(recovered.history?.ok, true)
  assert.equal(checkpoint().history, lateDue, 'first ok retry persists the checkpoint')
  assertNoWorkLeftovers(nightlyData, 'nightly recovered')

  const afterRecovery = []
  const replay = nightly.runNightly(late, nightlyTasks(afterRecovery, { ok: true }))
  assert.deepEqual(afterRecovery, [], 'subsequent run does not execute history again after ok checkpoint')
  assert.equal(replay.history, undefined)
  return { due, failedVariants: attempts, recoveredLog: recoveryLog }
})

test('runNightly：history抛错不妨碍其他任务与落盘；同日重试只补history，不留临时或锁文件', async ({ dir }) => {
  resetNightly('nightly-history throw first')
  const now = NOW + 2 * DAY + 777
  const due = nightly.nightlyBounds(now).due
  const log = []
  const failed = nightly.runNightly(now, nightlyTasks(log, () => { throw new Error('injected history exception') }))
  assert.equal(failed.history?.ok, false)
  assert.equal(failed.daily?.ok, true)
  assert.equal(failed.warm?.ok, true)
  assert.equal(failed.rollup?.ok, true)
  assert.deepEqual(log, ['daily', 'warm', 'rollup', 'history'], 'history is attempted and other tasks complete')
  assert.deepEqual({ daily: checkpoint().daily, warm: checkpoint().warm, rollup: checkpoint().rollup }, { daily: due, warm: due, rollup: due })
  assert.ok(!(checkpoint().history >= due))
  assertNoWorkLeftovers(nightlyData, 'nightly history throws')

  const retryLog = []
  const retried = nightly.runNightly(now, nightlyTasks(retryLog, { ok: true }))
  assert.deepEqual(retryLog, ['history'])
  assert.equal(retried.history?.ok, true)
  assert.equal(checkpoint().history, due)
  assert.deepEqual({ daily: checkpoint().daily, warm: checkpoint().warm, rollup: checkpoint().rollup }, { daily: due, warm: due, rollup: due })
  assertNoWorkLeftovers(nightlyData, 'nightly throw retry')
  return { due, retriedOnly: retryLog }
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
      row = { name, ok: false, error: { name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 1800) } }
    } finally {
      row.durationMs = Number((process.hrtime.bigint() - started) / 1000000n)
      try { removeVerified(dir, runRoot, identity, `recovery case ${i + 1}`) } catch (error) {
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
  try { removeVerified(runRoot, reportsReal, runIdentity, 'recovery run root') } catch (error) {
    harnessError = `${harnessError ?? ''}\ncleanup: ${String(error?.message ?? error)}`.trim()
  }
}

const failed = results.filter((row) => !row.ok).length
const report = {
  suite: 'recovery-018',
  mode: baselineMode ? 'baseline-readonly' : 'development-018',
  target: targetLabel,
  targetRelativeToWorkspace: relative(repoRoot, targetRoot).split(sep).join('/'),
  command: baselineMode ? 'node tests/recovery-018.mjs --baseline' : 'node tests/recovery-018.mjs',
  node: process.version,
  finishedAt: new Date().toISOString(),
  sourceDigests: Object.fromEntries(['heart-history.js', 'nightly.js', 'file-transaction.js'].map((name) => {
    const file = join(targetRoot, 'lib', 'orbit', name)
    return [name, existsSync(file) ? sha256(readFileSync(file)) : null]
  })),
  excludedFromThisSuite: ['旧计数/知识库/房间并发（由主控 task-4 独立负责）'],
  summary: { total: results.length, passed: results.length - failed, failed },
  harnessError,
  results,
  notes: ['Only synthetic samples and random temporary directories under reports/green were used.', 'No production history, profile, checkpoint, or private session was inspected.'],
}
const reportPath = join(reportsReal, baselineMode ? 'recovery-old.json' : 'recovery-018.json')
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
process.stdout.write(`\n${report.mode}: ${report.summary.passed}/${report.summary.total} passed on ${targetLabel}\n`)
process.stdout.write(`report: ${relative(copyRoot, reportPath).split(sep).join('/')}\n`)
if (harnessError || failed) process.exitCode = 1
