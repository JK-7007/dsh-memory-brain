import fs from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { heartHistoryDir } from './portable.js'
import { withFileLease as withLease, replaceVerified } from './file-transaction.js'
import { sessionBinding, isChatKey } from './chat-map.js'
import { runtimeOrigin, conflictingOrigin } from './session-origin.js'
import { DRIVES } from './heart.js'

/**
 * 心境的体检记录：每隔几分钟采一次样。前端默认看最近 7 天，不自动删除旧样本。
 * 一颗心一个文件：heart-history-self.jsonl / heart-history-her.jsonl
 *
 * 写入与裁剪都必须拿到目标文件自己的短租约。裁剪默认只做只读校验；只有调用方
 * 明确给出正整数 keepDays 才清理过期行，并且先把原件完整备份、读回核验，再
 * 以可回读验证的原子替换落盘。读取或校验失败绝不当作空文件写回。
 */

const DIR = heartHistoryDir()
const FILES = {
  self: join(DIR, 'heart-history-self.jsonl'),
  her: join(DIR, 'heart-history-her.jsonl'),
}
const SCOPES = ['self', 'her']

const SAMPLE_GAP_MS = 5 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const lastWrite = Object.create(null)

export function historyPath(scope) {
  return FILES[scope] || FILES.self
}

// An explicitly chat-local bridge sample, never a copy of the shared QQ
// personality. A remapped session must not carry samples to its new chat.
const samplePartition = (chatKey, sid) => sha256(JSON.stringify(['qq-heart-v1', chatKey, sid]))
const sampleFile = partition => join(DIR, `heart-history-chat-${partition}.jsonl`)
function chatRow(source, partition) {
  if (source?.partition !== partition || !Number.isSafeInteger(source.at) || source.at <= 0) return null
  const drives = {}
  for (const key of DRIVES) {
    const v = source.drives?.[key]
    if (!Number.isFinite(v) || v < 0 || v > 100) return null
    drives[key] = v
  }
  return { at:source.at, drives }
}

// Host bridge only. No key, path or viewer from client/tool input. Recheck
// source and binding after acquiring the lease. Preserve malformed originals.
export function recordChatSample(session, heart, now = Date.now()) {
  try {
    const sid = session?.id
    if (typeof sid !== 'string' || !sid || sid.length > 512 || runtimeOrigin(session) !== 'qq') return false
    const key = sessionBinding(sid)
    if (!isChatKey(key)) return false
    const partition = samplePartition(key, sid), path = sampleFile(partition)
    const row = chatRow({at:now, drives:heart?.drives, partition}, partition)
    if (!row || now > Date.now() + 60000) return false
    const current = () => session.id === sid && !conflictingOrigin(sid) && runtimeOrigin(session) === 'qq' && sessionBinding(sid) === key
    return withLease(path, () => {
      if (!current()) return false
      const prior = readOriginal(fs,path), text = prior ? new TextDecoder('utf-8',{fatal:true}).decode(prior) : ''
      let last = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        const old = chatRow(JSON.parse(line),partition)
        if (!old || old.at <= last) return false
        last = old.at
      }
      if (last && now - last < SAMPLE_GAP_MS) return false
      const bytes = (text && !text.endsWith('\n') ? '\n' : '') + JSON.stringify({partition,...row}) + '\n'
      replaceVerified(path, Buffer.concat([prior ?? Buffer.alloc(0), Buffer.from(bytes)]), {beforeRename:()=>{
        const live = readOriginal(fs,path)
        return current() && (prior ? prior.equals(live ?? Buffer.alloc(0)) && live !== null : live === null)
      }})
      return current()
    }, {waitMs:200})
  } catch { return false }
}

// Pass only session IDs already proven to have a visible row in this atlas.
// A global heart or a different session is never a fallback for a missing file.
export function readChatHistory(chatKey, visibleSessions, now = Date.now()) {
  if (!isChatKey(chatKey) || !(visibleSessions instanceof Set) || !Number.isFinite(now)) return []
  const result = []
  for (const sid of visibleSessions) {
    if (!sid || conflictingOrigin(sid) || sessionBinding(sid) !== chatKey) continue
    const partition = samplePartition(chatKey,sid)
    const entries = parseLines(sampleFile(partition),now - 7*DAY_MS)
    if (sessionBinding(sid) !== chatKey) return []
    for (const entry of entries) {
      const row = chatRow(entry,partition)
      if (row && row.at <= now) result.push(row)
    }
  }
  result.sort((a,b)=>a.at-b.at)
  if (result.length <= 400) return result
  return Array.from({length:400},(_,n)=>result[Math.round((result.length-1)*n/399)])
}

// `io` 可以传完整 fs facade，也可以只覆盖需要注入失败的方法；其余回退到真 fs。
function resolveIo(io) {
  if (!io || io === fs) return fs
  // fs 的默认导出带只读访问器，不能拿它当原型再赋值；Proxy 只读转发，缺的方法回退真 fs。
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function readOriginal(io, file) {
  try {
    return asBuffer(io.readFileSync(file))
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/** 严格读取：返回每一行的原始文本与解析结果；任何非空坏行都算校验失败。 */
function inspectHistory(bytes) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { ok: false }
  }
  const lines = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let item
    try {
      item = JSON.parse(line)
    } catch {
      return { ok: false }
    }
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.at !== 'number' || !Number.isFinite(item.at)) {
      return { ok: false }
    }
    lines.push({ at: item.at, line })
  }
  return { ok: true, lines }
}

function failure(reason, extra = {}) {
  return { ok: false, reason, dryRun: false, kept: 0, pruned: 0, backups: [], ...extra }
}

/** 记一条；同一分钟内的重复调用会被吞掉，避免刷屏 */
export function recordSample(scope, heart, now = Date.now(), { file, io } = {}) {
  const key = FILES[scope] ? scope : 'self'
  const target = file || FILES[key]
  if (typeof target !== 'string' || !target) return false
  if (typeof now !== 'number' || !Number.isFinite(now)) return false
  if (now - (lastWrite[target] || 0) < SAMPLE_GAP_MS) return false
  const realIo = resolveIo(io)
  const line = JSON.stringify({
    at: now,
    mode: heart?.mode || 'calm',
    blame: Math.round((Number(heart?.blame) || 0) * 10) / 10,
    drives: heart?.drives || {},
  })
  try {
    withLease(target, () => {
      realIo.mkdirSync(dirname(target), { recursive: true })
      realIo.appendFileSync(target, line + '\n', 'utf8')
    }, { waitMs: 200, io: realIo })
  } catch {
    // 锁忙或写入失败都不能推进节流窗口，否则紧接着的合法重试会被误吞。
    return false
  }
  lastWrite[target] = now
  return true
}

function parseLines(file, since) {
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const item = JSON.parse(line)
      if (!Number.isFinite(item.at) || item.at < since) continue
      out.push(item)
    } catch {
      // 坏行跳过
    }
  }
  return out
}

/** 读最近 days 天的采样，按时间升序 */
export function readHistory(scope, days = 7, now = Date.now()) {
  const since = now - Math.max(1, Number(days) || 7) * DAY_MS
  const samples = parseLines(historyPath(scope), since)
  samples.sort((a, b) => a.at - b.at)
  // 太密的时候抽稀到最多 400 个点，前端画线够用
  if (samples.length > 400) {
    const step = Math.ceil(samples.length / 400)
    return samples.filter((_, index) => index % step === 0)
  }
  return samples
}

/**
 * 清理过期采样。
 * - 不传 keepDays：只读校验两个历史文件，不创建、不备份、不改写任何文件。
 * - keepDays 不是正整数：直接拒绝，不触碰文件。
 * - 显式正整数：在文件锁内重新读取→校验→备份并核验→原子替换。
 * 返回值始终为 {ok, reason?...}；预期内失败用 ok:false 报告，不抛出。
 */
export function pruneHistory(now = Date.now(), { keepDays, io } = {}) {
  const dryRun = keepDays === undefined
  if (!dryRun && !(Number.isSafeInteger(keepDays) && keepDays > 0)) {
    return failure('invalid-keep-days', { dryRun: false })
  }
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    return failure('invalid-now', { dryRun })
  }
  const realIo = resolveIo(io)
  const cutoff = dryRun ? null : now - keepDays * DAY_MS

  try {
    const run = () => {
      // 1) 先只读校验全部文件。任一文件读取/解析失败都整体中止，绝不覆盖。
      const plans = []
      for (const scope of SCOPES) {
        const file = FILES[scope]
        let original
        try {
          original = readOriginal(realIo, file)
        } catch (error) {
          return failure('read-failed', { dryRun, scope, file, error: String(error?.message ?? error) })
        }
        if (original === null) {
          plans.push({ scope, file, existed: false, original: null, lines: [], keptLines: [], prunedCount: 0 })
          continue
        }
        const inspected = inspectHistory(original)
        if (!inspected.ok) {
          return failure('corrupt-history', { dryRun, scope, file })
        }
        let keptLines = inspected.lines
        let prunedCount = 0
        if (!dryRun) {
          keptLines = inspected.lines.filter((sample) => sample.at >= cutoff)
          prunedCount = inspected.lines.length - keptLines.length
        }
        const nextBytes = prunedCount > 0
          ? Buffer.from(keptLines.map((sample) => sample.line).join('\n') + (keptLines.length ? '\n' : ''), 'utf8')
          : null
        plans.push({ scope, file, existed: true, original, lines: inspected.lines, keptLines, prunedCount, nextBytes })
      }

      const totalKept = plans.reduce((sum, plan) => sum + plan.keptLines.length, 0)
      const totalPruned = plans.reduce((sum, plan) => sum + plan.prunedCount, 0)
      if (dryRun) {
        return {
          ok: true, dryRun: true, keepDays: null, kept: totalKept, pruned: 0, backups: [],
          files: plans.map((plan) => ({
            scope: plan.scope, file: plan.file, existed: plan.existed,
            samples: plan.lines.length, kept: plan.keptLines.length, pruned: 0,
          })),
        }
      }
      if (totalPruned === 0) {
        return {
          ok: true, dryRun: false, keepDays, kept: totalKept, pruned: 0, backups: [],
          files: plans.map((plan) => ({
            scope: plan.scope, file: plan.file, existed: plan.existed,
            samples: plan.lines.length, kept: plan.keptLines.length, pruned: 0,
          })),
        }
      }

      // 2) 先备份所有要改写的原件，并逐个读回核验；备份没成功前不动原件。
      const backups = []
      for (const plan of plans) {
        if (!plan.nextBytes) continue
        const backup = `${plan.file}.bak-${Math.trunc(now)}-${process.pid}-${randomUUID().slice(0, 8)}`
        try {
          replaceVerified(backup, plan.original, {
            io: realIo,
            beforeRename: () => {
              try {
                realIo.readFileSync(backup)
                return false
              } catch (error) {
                return error?.code === 'ENOENT'
              }
            },
          })
          const check = asBuffer(realIo.readFileSync(backup))
          if (!check.equals(plan.original)) throw new Error('backup-mismatch')
          plan.backup = backup
          plan.backupSha256 = sha256(plan.original)
          backups.push({
            scope: plan.scope, file: plan.file, path: backup, backup,
            bytes: plan.original.length, sha256: plan.backupSha256,
          })
        } catch (error) {
          return failure('backup-failed', {
            scope: plan.scope, file: plan.file, error: String(error?.message ?? error),
            backups, kept: 0, pruned: 0,
          })
        }
      }

      // 3) 逐个替换。替换前确认目标仍是我们刚读取并备份的那份字节；
      //    后段失败时用已经核验的备份还原前段，绝不把半成功报成成功。
      const applied = []
      for (const plan of plans) {
        if (!plan.nextBytes) continue
        try {
          replaceVerified(plan.file, plan.nextBytes, {
            io: realIo,
            beforeRename: () => {
              try {
                return asBuffer(realIo.readFileSync(plan.file)).equals(plan.original)
              } catch {
                return false
              }
            },
          })
          applied.push(plan)
        } catch (error) {
          const rollbackErrors = []
          // 只还原本进程确实写过、且当下仍能读回并逐字节等于“次版”的文件。
          // 读不清或当前已被外来写入改成别的字节时绝不覆盖，同时明确报告回滚未确认。
          for (const done of [...applied, plan]) {
            let current
            try {
              current = asBuffer(realIo.readFileSync(done.file))
            } catch (readError) {
              rollbackErrors.push({ file: done.file, error: 'rollback-unreadable: ' + String(readError?.message ?? readError) })
              continue
            }
            if (current.equals(done.original)) continue
            if (!current.equals(done.nextBytes)) {
              rollbackErrors.push({ file: done.file, error: 'rollback-unconfirmed: target changed externally' })
              continue
            }
            try {
              replaceVerified(done.file, done.original, {
                io: realIo,
                beforeRename: () => {
                  try { return asBuffer(realIo.readFileSync(done.file)).equals(done.nextBytes) }
                  catch { return false }
                },
              })
            } catch (rollbackError) {
              rollbackErrors.push({ file: done.file, error: 'rollback-failed: ' + String(rollbackError?.message ?? rollbackError) })
            }
          }
          return failure('replace-failed', {
            scope: plan.scope, file: plan.file, error: String(error?.message ?? error),
            backups, rolledBack: rollbackErrors.length === 0, rollbackConfirmed: rollbackErrors.length === 0,
            rollbackErrors, kept: 0, pruned: 0,
          })
        }
      }

      return {
        ok: true, dryRun: false, keepDays, kept: totalKept, pruned: totalPruned, backups,
        files: plans.map((plan) => ({
          scope: plan.scope, file: plan.file, existed: plan.existed,
          samples: plan.lines.length, kept: plan.keptLines.length, pruned: plan.prunedCount,
          ...(plan.backup ? { backup: plan.backup } : {}),
        })),
      }
    }

    // 默认只校验时不申请任何租约（withFileLease 会创建锁文件，属于写盘）。
    if (dryRun) return run()
    // 两个目标文件按固定顺序拿锁，避免多进程交叉等待；锁忙也作为失败报告并保持原件。
    return withLease(FILES.self, () => withLease(FILES.her, run, { waitMs: 300, io: realIo }), { waitMs: 300, io: realIo })
  } catch (error) {
    return failure(error?.code === 'EBUSY' ? 'lock-busy' : 'prune-failed', { dryRun, error: String(error?.message ?? error) })
  }
}

/** 取某个时间点的心情（不晚于该时刻的最近一条） */
export function sampleAt(scope, at, days = 7, now = Date.now()) {
  const samples = readHistory(scope, days, now)
  if (!samples.length) return null
  let pick = samples[0]
  for (const sample of samples) {
    if (sample.at <= at) pick = sample
    else break
  }
  return pick
}
