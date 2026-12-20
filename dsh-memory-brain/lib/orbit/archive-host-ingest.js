// 可信读法的宿主适配器：从 DSH 的 sessionPersistence 读**已落盘**的事件，按回合切，
// 交给 archive-turn-ingest 变行，再交给 archive-store 的 append 落盘。
//
// 三条硬规矩（都是踩过的坑）：
//   1. 只读已落盘事件：先 stat/open，读到非连续 seq 就整段放弃，绝不按文件名或时间猜；
//   2. 只处理已结束回合：turn/end 且 reason 是 completed / max-tokens；
//   3. 拒绝派生会话：isSeeded / origin==='subagent' / inheritedEventCount>0 一律跳过 ——
//      否则子代理的回合会被当成主人跟她说过的话。
import { archiveRowsOfTurn } from './archive-turn-ingest.js'
import { classifyArchiveIngress } from './archive-ingest.js'

const PAGE = 256
const LEAD_KIND = 'internal-prompt'
const KIND_OF_EVENT = (type) => type === 'tool/call' || type === 'tool/result' ? 'tool-arguments' : 'internal-prompt'
const MAX_EVENTS = 20000

// 把一串事件按 turn 分组（turn/start 开新组，turn/end 收尾）。
// 返回 [{ turn, events }]，只含完整组；顺序与 seq 一致。
export function groupEventsByTurn(events) {
  const groups = []
  let current = null
  for (const event of events) {
    const { type, data } = event ?? {}
    if (type === 'turn/start') {
      if (current) groups.push(current) // 上一个没收到 end，也要留出来（下游会判 unfinished）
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

/**
 * 读一个会话的已落盘事件并归档。
 * @returns {{ status, sessionId, turns, archived, skipped, reason? }}
 */
export async function ingestSessionToArchive({ persistence, partition, source, sessionId, from = 0, maxTurns = 200 } = {}) {
  const report = { status: 'ok', sessionId, turns: 0, archived: 0, skipped: 0 }
  if (!persistence?.stat || !persistence?.open) return { ...report, status: 'unavailable', reason: 'persistence' }
  if (!partition?.append) return { ...report, status: 'unavailable', reason: 'partition' }
  if (typeof source !== 'string' || !source) return { ...report, status: 'invalid', reason: 'source' }
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) return { ...report, status: 'invalid', reason: 'sessionId' }
  if (!Number.isFinite(from) || from < 0) return { ...report, status: 'invalid', reason: 'from' }

  let handle
  try {
    const snapshot = await persistence.stat(sessionId)
    if (snapshot?.header?.id !== sessionId) return { ...report, status: 'invalid', reason: 'header' }
    if (snapshot.formatStatus === 'migration-required') return { ...report, status: 'skipped', reason: 'migration-required' }
    handle = await persistence.open(sessionId, 'read')
    if (handle?.header?.id !== sessionId) return { ...report, status: 'invalid', reason: 'header' }
    // 派生会话不进归档：子代理说的话不是她跟主人的对话。
    if (handle.inheritedEventCount !== 0 || handle.header.isSeeded || handle.header.origin === 'subagent') {
      return { ...report, status: 'skipped', reason: 'derived-session' }
    }
    const events = []
    let offset = 0
    for (;;) {
      const { events: page } = await handle.read(offset, Math.min(PAGE, MAX_EVENTS - offset))
      if (!Array.isArray(page) || !page.length) break
      for (const event of page) {
        if (event?.seq !== offset) return { ...report, status: 'invalid', reason: 'non-contiguous' }
        offset += 1
        events.push(event)
      }
      if (events.length >= MAX_EVENTS) break
    }
    const groups = groupEventsByTurn(events)
    report.turns = groups.length
    const grant = { enabled: true, source, from }
    // 第一个回合之前还有不属于任何回合的事件（permission/preset、sandbox/mode、approval/policy…）。
    // 分区的游标必须从 from 开始连续推进，所以这些「回合之前」的事件要和第一个回合一起交进去；
    // 只交回合内事件会从 seq 4 起跳，append 判非连续后永久停在原地（archived 恒为 0）。
    const firstSeq = groups.length ? groups[0].events[0].seq : Number.POSITIVE_INFINITY
    // 这些事件也要带上「已提交 / 来源 / 处置」，否则归档器读到第一条就返回 retry、游标原地不动。
    // 它们是内部指令（权限、沙箱模式…），只会落成 excluded，不会产生任何一行。
    const annotate = (event) => ({
      ...event, source, committed: true, turnDisposition: 'ordinary',
      kind: LEAD_KIND, at: Number(event.time) || 0,
    })
    const lead = events.filter((event) => event.seq < firstSeq).map(annotate)
    let leadPending = lead.slice()
    for (const group of groups.slice(-maxTurns)) {
      const built = archiveRowsOfTurn({ sessionId, turn: group.turn, events: group.events, source, from })
      if (built.status !== 'committed') {
        // 中断/异常的回合不归档，但它的事件仍要推游标：否则一个中断会把后面所有回合挡死。
        // 用 skipped-turn 明确标记「有意不收」，与 private-archive 同样落成 excluded。
        const skippedEvents = group.events.map((event) => ({
          ...annotate(event), turnDisposition: 'skipped-turn', kind: KIND_OF_EVENT(event.type),
        }))
        const skipBatch = leadPending.length ? [...leadPending, ...skippedEvents] : skippedEvents
        leadPending = []
        const skippedResult = await partition.append(skipBatch, (event) => classifyArchiveIngress(event, grant))
        if (skippedResult?.status === 'committed') leadPending = []
        report.skipped += 1
        continue
      }
      // 事件（不是行）交给 append：游标要跨过被排除的事件，否则遇到第一条 tool/call 就永远停住。
      const batch = leadPending.length ? [...leadPending, ...built.events] : built.events
      leadPending = []
      const result = await partition.append(batch, (event) => classifyArchiveIngress(event, grant))
      if (result?.status !== 'committed') { report.skipped += 1; continue }
      report.archived += built.rows.size
    }
    return report
  } catch (error) {
    return { ...report, status: 'error', reason: error?.message ?? 'unknown' }
  } finally {
    if (handle) { try { await handle.close() } catch { /* 关不掉不影响结果 */ } }
  }
}
