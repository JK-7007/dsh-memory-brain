// Read through DSH's current-format persistence service; never guess from file names.
import { randomUUID } from 'node:crypto'
import { makeEpisode } from './capture.js'
import { createTurnCollector } from './turn-capture.js'
import { scopeOfHeader } from './scope.js'
import { confirmOrigin } from './session-origin.js'
import { getAtom, getPersistedAtom, insertAtom, saveNow } from './store.js'

const PAGE = 256
const MAX_EVENTS = 10000
export async function backfill(persistence, { scope, sessionIds, apply = false } = {}) {
  const ids = Array.isArray(sessionIds) ? [...new Set(sessionIds)] : []
  if (!['self', 'her'].includes(scope) || !ids.length || ids.length > 12 || ids.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
    throw new TypeError('explicit scope and 1–12 session IDs required')
  }
  if (!persistence?.stat || !persistence?.open) throw new Error('session persistence service unavailable')
  const results = []
  const missing = new Map()
  for (const id of ids) {
    let handle
    const candidates = []
    const report = { id, turns: 0, existing: 0, candidates: 0, created: 0, skipped: 0 }
    results.push(report)
    try {
      const snapshot = await persistence.stat(id)
      const header = snapshot?.header
      if (scopeOfHeader(id, header) !== scope) { report.reason = 'not-in-scope'; continue }
      if (snapshot.formatStatus === 'migration-required') { report.reason = 'migration-required'; continue }
      if (snapshot.eventCount > MAX_EVENTS) { report.reason = 'event-limit'; continue }
      handle = await persistence.open(id, 'read')
      if (scopeOfHeader(id, handle.header) !== scope || handle.header.agentPreset !== header.agentPreset) { report.reason = 'not-in-scope'; continue }
      if (handle.inheritedEventCount !== 0 || handle.header.isSeeded || handle.header.origin === 'subagent') { report.reason = 'derived-session'; continue }
      const collector = createTurnCollector()
      let offset = 0
      let exhausted = false
      while (offset <= MAX_EVENTS) {
        const { events } = await handle.read(offset, Math.min(PAGE, MAX_EVENTS + 1 - offset))
        if (!events.length) { exhausted = true; break }
        if (offset + events.length > MAX_EVENTS) break
        for (const event of events) {
          if (event.seq !== offset++) throw new Error('non-contiguous persisted events')
          if (event.type === 'agent-preset/selected' && event.data?.agentPreset !== header.agentPreset) throw new Error('preset conflict')
          const row = collector.accept(event)
          if (row?.type !== 'end') continue
          report.turns++
          const episode = row.endedAt > 0 && makeEpisode(id, row.turn, row.buffer, row.endedAt, scope)
          if (!episode) { report.skipped++; continue }
          if (getAtom(episode.id)) { report.existing++; continue }
          candidates.push(episode)
        }
      }
      if (!exhausted) { report.reason = 'event-limit'; continue }
      if (apply && report.turns && !confirmOrigin(id,scope === 'self' ? 'desktop' : 'qq')) { report.reason = 'origin-conflict'; continue }
    } catch { report.reason = 'read-failed'; continue }
    finally { if (handle) { try { await handle.close() } catch {} } }
    report.candidates = candidates.length
    for (const episode of candidates) missing.set(episode.id, { report, episode })
  }
  let queued = 0
  if (apply) {
    const run = randomUUID()
    for (const { episode, report } of missing.values()) {
      episode.source.backfillRun = run
      if (insertAtom(episode)) queued++
      else report.skipped++
    }
    if (queued && !saveNow()) return { ok: false, dryRun: false, reason: 'save-pending', results }
    for (const [id, { report, episode }] of missing) {
      const stored = getPersistedAtom(id)
      if (stored?.source?.backfillRun !== episode.source.backfillRun || !episode.source.backfillRun) continue
      report.created++
    }
  }
  return { ok: true, dryRun: !apply, results }
}
