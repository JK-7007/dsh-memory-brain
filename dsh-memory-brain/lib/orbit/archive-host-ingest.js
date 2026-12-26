// 可信读法的宿主适配器：从 DSH 的 sessionPersistence 读**已落盘**的事件，按回合切，
// 交给 archive-turn-ingest 变行，再交给 archive-store 的 append 落盘。
//
// 硬规矩：
//   1. 只读已落盘、seq 连续的宿主事件；持久化 flush 由调用方在进入这里前完成；
//   2. 从分区自身的 read() 取基线游标；每次 append 后核对 committed 与精确 cursor，
//      不确定就中止，下一次从真实落盘游标重读，不重复写行；
//   3. 只收可信桌面、未绑定聊天映射的普通会话：拒绝派生、QQ、映射失效/冲突、
//      预设冲突或无法确定的来源；
//   4. 未结束回合不可越过其起点推进游标；已结束但非 completed/max-tokens 的回合
//      用 skipped-turn 明确推进；起始与轮间事件只作为排除项推进游标。
//
// 流式读取：每次只保留当前回合的精简批注（工具参数/结果等大对象立即丢弃），
// 不把整个宿主日志留在内存里。
import { compactArchiveEvent, isCompletedArchiveTurn } from './archive-turn-ingest.js'
import { classifyArchiveIngress } from './archive-ingest.js'
import { headerOrigin } from './session-origin.js'
import { sessionBinding } from './chat-map.js'

const PAGE = 256
const SAFE_SESSION = /^[a-zA-Z0-9_-]{1,128}$/
const KIND_OF_EVENT = (type) => type === 'tool/call' || type === 'tool/result' ? 'tool-arguments' : 'internal-prompt'

// 把一串事件按 turn 分组（turn/start 开新组，turn/end 收尾）。
// 保留这个纯工具以兼容旧调用方；ingestSessionToArchive 自身用有界流式状态机。
export function groupEventsByTurn(events) {
  const groups = []
  let current = null
  for (const event of events) {
    const { type, data } = event ?? {}
    if (type === 'turn/start') {
      if (current) groups.push(current)
      current = { turn: Number(data?.turn), events: [event] }
      continue
    }
    if (!current) continue
    current.events.push(event)
    if (type === 'turn/end') {
      groups.push(current)
      current = null
    }
  }
  if (current) groups.push(current)
  return groups
}

const isDerivedHeader = (header) =>
  header?.origin != null || header?.parentSession != null || header?.parentAgentId != null
  || header?.isSeeded !== false || (header?.delegationDepth ?? 0) !== 0

const timeOf = (event) => {
  const value = event?.time
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

const validTurnNumber = (value) => Number.isSafeInteger(value) && value >= 0

// 回合之外的事件（起始/轮间/尾随系统记录）只有推进游标的作用。
// 即使形状异常地像 user/message，也不从正文自报为归档行。
const compactOutsideEvent = (event, source) => ({
  seq: event.seq, source, committed: true, turnDisposition: 'ordinary',
  kind: KIND_OF_EVENT(event.type), at: timeOf(event),
})

/**
 * 读一个会话的已落盘事件并归档。
 * @param {object} options
 * @param {object} options.persistence DSH sessionPersistence 服务
 * @param {{read: Function, append: Function}} options.partition 该会话的归档分区
 * @param {string} options.source 归档来源（已由入口鉴权/授权）
 * @param {string} options.sessionId 宿主会话 id
 * @param {number} [options.from=0] 早于此时间的正文行不归档，但事件仍推进游标
 * @param {number} [options.maxTurns=200] 本次最多确认的完整回合数
 * @param {() => boolean} [options.beforeCommit] 每次 append 前的同步授权复核
 * @returns {Promise<{status:string,sessionId:string,turns:number,archived:number,skipped:number,cursor:number,hasMore:boolean,waiting:boolean,reason?:string}>}
 */
export async function ingestSessionToArchive({
  persistence, partition, source, sessionId, from = 0, maxTurns = 200, beforeCommit,
} = {}) {
  const report = {
    status: 'ok', sessionId, turns: 0, archived: 0, skipped: 0,
    cursor: -1, hasMore: false, waiting: false,
  }
  const failed = (status, reason) => ({ ...report, status, reason })

  if (typeof persistence?.stat !== 'function' || typeof persistence?.open !== 'function') {
    return failed('unavailable', 'persistence')
  }
  if (typeof partition?.read !== 'function' || typeof partition?.append !== 'function') {
    return failed('unavailable', 'partition')
  }
  if (typeof source !== 'string' || !source) return failed('invalid', 'source')
  if (typeof sessionId !== 'string' || !SAFE_SESSION.test(sessionId)) return failed('invalid', 'sessionId')
  if (!Number.isFinite(from) || from < 0) return failed('invalid', 'from')
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) return failed('invalid', 'maxTurns')
  if (beforeCommit !== undefined && typeof beforeCommit !== 'function') return failed('invalid', 'beforeCommit')

  // 聊天映射是身份边界：未绑定返回 ''；有聊天键、坏表或读不到都不是桌面会话。
  const bindingRejection = () => {
    let binding
    try { binding = sessionBinding(sessionId) } catch { binding = null }
    if (binding === '') return null
    return typeof binding === 'string' && binding ? 'chat-bound' : 'session-binding'
  }
  const initialBindingFailure = bindingRejection()
  if (initialBindingFailure) return failed('skipped', initialBindingFailure)

  // 查询基线是读取器自己的职责：不信任调用方内存里的旧进度，也不从行数猜测。
  let base
  try { base = partition.read() } catch { return failed('unavailable', 'partition-read') }
  if (!base || !Number.isSafeInteger(base.cursor) || base.cursor < -1 || !Array.isArray(base.rows)) {
    return failed('invalid', 'partition')
  }
  if (base.source !== undefined && base.source !== source) return failed('invalid', 'partition-source')
  const partitionBinding = base.binding
  if (partitionBinding != null && partitionBinding?.kind !== 'desktop-standard-v1') {
    return failed('invalid', 'partition-binding')
  }
  const baselineRowCount = base.rows.length
  let cursor = base.cursor
  report.cursor = cursor

  // append 没有给出确定回执时，以落盘快照校准，供调用方重试且不重复计数。
  const reconcile = () => {
    try {
      const now = partition.read()
      if (now && Number.isSafeInteger(now.cursor) && now.cursor >= -1 && Array.isArray(now.rows)) {
        cursor = now.cursor
        report.cursor = cursor
        report.archived = Math.max(0, now.rows.length - baselineRowCount)
        return true
      }
    } catch { /* 保留上一次已确认的进度 */ }
    return false
  }

  let handle
  try {
    let snapshot
    try { snapshot = await persistence.stat(sessionId) } catch { return failed('unavailable', 'stat') }
    if (!snapshot) return failed('skipped', 'missing')
    if (snapshot.header?.id !== sessionId) return failed('invalid', 'header')
    if (snapshot.formatStatus === 'migration-required') return failed('skipped', 'migration-required')
    if (isDerivedHeader(snapshot.header)) return failed('skipped', 'derived-session')
    if (snapshot.header.agentPreset != null && snapshot.header.agentPreset !== 'standard') {
      return failed('skipped', 'untrusted-source')
    }

    try { handle = await persistence.open(sessionId, 'read') } catch { return failed('unavailable', 'open') }
    if (!handle || typeof handle.read !== 'function' || handle.header?.id !== sessionId
        || (handle.id !== undefined && handle.id !== sessionId)) {
      return failed('invalid', 'header')
    }
    if (handle.inheritedEventCount !== 0 || isDerivedHeader(handle.header)) {
      return failed('skipped', 'derived-session')
    }

    const snapshotPreset = snapshot.header.agentPreset ?? null
    const handlePreset = handle.header.agentPreset ?? null
    if (snapshotPreset !== handlePreset) return failed('skipped', 'agent-preset-conflict')
    if (handlePreset !== null && typeof handlePreset !== 'string') return failed('skipped', 'untrusted-source')
    if (handlePreset !== null && handlePreset !== 'standard') return failed('skipped', 'untrusted-source')

    // 只有 header.agentPreset 缺失时，才允许用首轮前唯一确定的预设事件补齐；
    // 已有的 header 预设仍要核对首轮前事件是否与之冲突。
    let observedPresets = new Set()
    let malformedPresetEvent = false
    const observePresetEvent = (event) => {
      const value = event?.data?.agentPreset
      if (typeof value !== 'string' || !value) malformedPresetEvent = true
      else observedPresets.add(value)
    }
    const identityRejection = () => {
      if (malformedPresetEvent) return 'agent-preset-conflict'
      if (handlePreset !== null) {
        if (observedPresets.size > 1 || (observedPresets.size === 1 && !observedPresets.has(handlePreset))) {
          return 'agent-preset-conflict'
        }
        return headerOrigin({ ...handle.header, agentPreset: handlePreset }) === 'desktop'
          ? null : 'untrusted-source'
      }
      if (observedPresets.size === 0) return 'agent-preset-missing'
      if (observedPresets.size !== 1) return 'agent-preset-conflict'
      const effective = [...observedPresets][0]
      if (effective !== 'standard') return 'untrusted-source'
      return headerOrigin({ ...handle.header, agentPreset: effective }) === 'desktop'
        ? null : 'untrusted-source'
    }

    const grant = { enabled: true, source, from }
    const classify = (event) => classifyArchiveIngress(event, grant)

    const appendBatch = async (batch) => {
      if (!batch.length) return { ok: true }
      const expected = cursor + batch.length
      if (batch[0].seq !== cursor + 1 || batch[batch.length - 1].seq !== expected) {
        reconcile()
        return { ok: false, status: 'error', reason: 'cursor-gap' }
      }
      for (let i = 0; i < batch.length; i += 1) {
        if (batch[i].seq !== cursor + 1 + i) {
          reconcile()
          return { ok: false, status: 'error', reason: 'cursor-gap' }
        }
      }

      let rowsToAdd = 0
      for (const event of batch) if (classify(event)?.status === 'archive') rowsToAdd += 1

      // 这两项检查都必须发生在真正 append 之前，且中间不能有 await。
      if (beforeCommit !== undefined) {
        let allowed = false
        try { allowed = beforeCommit() } catch { allowed = false }
        if (allowed !== true) return { ok: false, status: 'denied', reason: 'beforeCommit' }
      }
      const bindingFailure = bindingRejection()
      if (bindingFailure) return { ok: false, status: 'skipped', reason: bindingFailure }

      let result
      try {
        result = await partition.append(batch, classify)
      } catch {
        reconcile()
        return { ok: false, status: 'error', reason: 'append-failed' }
      }
      if (result?.status !== 'committed') {
        reconcile()
        return { ok: false, status: 'error', reason: 'append-unconfirmed' }
      }
      if (!Number.isSafeInteger(result.cursor) || result.cursor !== expected) {
        reconcile()
        return { ok: false, status: 'error', reason: 'cursor-mismatch' }
      }

      cursor = expected
      report.cursor = cursor
      report.archived += rowsToAdd
      return { ok: true }
    }

    let offset = 0
    let pendingOutside = []
    let active = null
    let firstTurnSeen = false
    let identityResolved = false

    const flushOutside = async () => {
      if (!pendingOutside.length) return { ok: true }
      const batch = pendingOutside
      const result = await appendBatch(batch)
      if (result.ok) pendingOutside = []
      return result
    }

    // 只有带可信绑定且 header 明确 standard 的新分区才允许从 cursor+1 续读。
    // 若游标仍停在首轮前，先核验前缀；若不能证明游标位于回合边界，则回退整段核对。
    const trustedResume = partitionBinding?.kind === 'desktop-standard-v1' && handlePreset === 'standard'
    if (trustedResume && cursor >= 0) {
      let probe
      try { probe = await handle.read(cursor, 1) } catch { return failed('error', 'read') }
      const probeEvents = Array.isArray(probe) ? probe : probe?.events
      if (!Array.isArray(probeEvents)) return failed('invalid', 'page')
      if (!probeEvents.length) return failed('invalid', 'cursor-ahead')
      if (probeEvents[0]?.seq !== cursor) return failed('invalid', 'non-contiguous')
      const cursorEvent = probeEvents[0]
      if (typeof cursorEvent.type !== 'string' || !cursorEvent.type) return failed('invalid', 'event')

      let foundTurn = false
      let scan = 0
      scanPrefix: while (scan <= cursor) {
        let prefixPage
        try { prefixPage = await handle.read(scan, PAGE) } catch { return failed('error', 'read') }
        const prefixEvents = Array.isArray(prefixPage) ? prefixPage : prefixPage?.events
        if (!Array.isArray(prefixEvents)) return failed('invalid', 'page')
        if (!prefixEvents.length) return failed('invalid', 'cursor-ahead')
        if (prefixEvents.length > PAGE) return failed('invalid', 'page')

        for (let j = 0; j < prefixEvents.length && scan <= cursor; j += 1, scan += 1) {
          const event = prefixEvents[j]
          if (!event || typeof event !== 'object' || event.seq !== scan) {
            return failed('invalid', 'non-contiguous')
          }
          if (typeof event.type !== 'string' || !event.type) return failed('invalid', 'event')
          if (event.type === 'agent-preset/selected') {
            observePresetEvent(event)
            const rejection = identityRejection()
            if (rejection) return failed('skipped', rejection)
          } else if (event.type === 'turn/start') {
            if (!validTurnNumber(event.data?.turn)) return failed('invalid', 'turn-start')
            const rejection = identityRejection()
            if (rejection) return failed('skipped', rejection)
            foundTurn = true
            break scanPrefix
          } else if (event.type === 'turn/end') {
            return failed('invalid', 'turn-end')
          }
        }
      }

      firstTurnSeen = foundTurn
      identityResolved = foundTurn
      if (!foundTurn || cursorEvent.type === 'turn/end') {
        offset = cursor + 1
      } else {
        // 没有证据表明 cursor 是回合/系统事件边界：旧式整段重建，仍只提交新事件。
        firstTurnSeen = false
        identityResolved = false
        offset = 0
      }
    }

    // 旧分区（无绑定）从 seq 0 重建完整状态；可信新分区从已确认游标之后续读。
    // 无论哪种方式，都只把 seq > cursor 的事件放进精简批次，确认过的前缀不重复写。
    for (;;) {
      let pageResult
      try { pageResult = await handle.read(offset, PAGE) } catch { return failed('error', 'read') }
      const events = Array.isArray(pageResult) ? pageResult : pageResult?.events
      if (!Array.isArray(events)) return failed('invalid', 'page')
      if (!events.length) break
      if (events.length > PAGE) return failed('invalid', 'page')

      for (let i = 0; i < events.length; i += 1) {
        const event = events[i]
        if (!event || typeof event !== 'object' || event.seq !== offset) {
          return failed('invalid', 'non-contiguous')
        }
        if (typeof event.type !== 'string' || !event.type) return failed('invalid', 'event')
        offset += 1
        const isNew = event.seq > cursor

        if (!active) {
          if (event.type === 'turn/start') {
            if (!validTurnNumber(event.data?.turn)) return failed('invalid', 'turn-start')
            if (!firstTurnSeen) {
              const rejection = identityRejection()
              if (rejection) return failed('skipped', rejection)
              firstTurnSeen = true
              identityResolved = true
            }
            active = { turn: event.data.turn, entries: [] }
            if (isNew) active.entries.push(compactArchiveEvent({ sessionId, source, event }))
            continue
          }

          if (event.type === 'turn/end') return failed('invalid', 'turn-end')
          if (event.type === 'agent-preset/selected') {
            observePresetEvent(event)
            const rejection = identityRejection()
            if (rejection) return failed('skipped', rejection)
          }
          // 首轮之前的事件先不提交，等身份/预设核验完成，避免冲突来源留下半批写入。
          if (isNew) pendingOutside.push(compactOutsideEvent(event, source))
          continue
        }

        if (event.type === 'turn/start') return failed('invalid', 'turn-boundary')
        if (event.type === 'agent-preset/selected') {
          observePresetEvent(event)
          const rejection = identityRejection()
          if (rejection) return failed('skipped', rejection)
        }
        if (event.type === 'turn/end'
            && (!validTurnNumber(event.data?.turn) || event.data.turn !== active.turn)) {
          return failed('invalid', 'turn-mismatch')
        }
        if (isNew) active.entries.push(compactArchiveEvent({ sessionId, source, event }))

        if (event.type === 'turn/end') {
          const entries = active.entries
          const completed = isCompletedArchiveTurn(event.data?.reason)
          active = null

          // 已确认的旧回合（没有新事件）只用于重建状态，不重复计数或提交。
          if (!entries.length) continue

          const annotated = completed
            ? entries
            : entries.map((entry) => ({ ...entry, turnDisposition: 'skipped-turn' }))
          const batch = pendingOutside.length ? [...pendingOutside, ...annotated] : annotated
          pendingOutside = []
          const result = await appendBatch(batch)
          if (!result.ok) return failed(result.status, result.reason)
          report.turns += 1
          if (!completed) report.skipped += 1

          if (report.turns >= maxTurns) {
            if (i + 1 < events.length) {
              report.hasMore = true
            } else {
              let peek
              try { peek = await handle.read(offset, PAGE) } catch { return failed('error', 'read') }
              const nextEvents = Array.isArray(peek) ? peek : peek?.events
              if (!Array.isArray(nextEvents)) return failed('invalid', 'page')
              report.hasMore = nextEvents.length > 0
            }
            report.waiting = false
            return report
          }
        }
      }

      if (!active && identityResolved && pendingOutside.length) {
        const result = await flushOutside()
        if (!result.ok) return failed(result.status, result.reason)
      }
    }

    // 游标必须是日志中真实事件的 seq；超过宿主总量的旧分区游标不能静默接受。
    if (cursor >= offset) return failed('invalid', 'cursor-ahead')

    // 日志结束仍没见到首轮：此时首轮前的全部事件就是预设证据。
    if (!firstTurnSeen) {
      const rejection = identityRejection()
      if (rejection) return failed('skipped', rejection)
      identityResolved = true
    }

    if (active) {
      // 未结束回合的 turn/start 及之后的事件都不提交；只确认回合之前已经完整的进度。
      if (pendingOutside.length) {
        const result = await flushOutside()
        if (!result.ok) return failed(result.status, result.reason)
      }
      report.waiting = true
      report.hasMore = false
      return report
    }

    if (pendingOutside.length) {
      const result = await flushOutside()
      if (!result.ok) return failed(result.status, result.reason)
    }
    report.waiting = false
    report.hasMore = false
    return report
  } catch {
    reconcile()
    return failed('error', 'exception')
  } finally {
    if (handle) { try { await handle.close() } catch { /* 关不掉不影响结果 */ } }
  }
}
