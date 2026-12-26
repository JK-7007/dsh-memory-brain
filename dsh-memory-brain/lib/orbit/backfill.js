// Read through DSH's current-format persistence service; never guess from file names.
import { randomUUID } from 'node:crypto'
import { makeEpisode, projectKeyOfSession } from './capture.js'
import { recordFailures } from './failures.js'
import { sessionBinding } from './chat-map.js'
import { createTurnCollector } from './turn-capture.js'
import { scopeOfHeader } from './scope.js'
import { confirmOrigin } from './session-origin.js'
import { getAtom, getPersistedAtom, insertAtom, saveNow } from './store.js'

const PAGE = 256
const MAX_EVENTS = 10000
export async function backfill(persistence, { scope, sessionIds, apply = false, admit = () => true } = {}) {
  const ids = Array.isArray(sessionIds) ? [...new Set(sessionIds)] : []
  if (!['self', 'her'].includes(scope) || !ids.length || ids.length > 12 || ids.some((id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
    throw new TypeError('explicit scope and 1–12 session IDs required')
  }
  if (!persistence?.stat || !persistence?.open) throw new Error('session persistence service unavailable')
  const results = [], incidentBatches = [], guards = []
  const failure = reason => ({ok:false,dryRun:!apply,reason,results})
  const missing = new Map()
  for (const id of ids) {
    if (!admit()) return failure('denied')
    let handle
    const candidates = [], batches = []
    const report = { id, turns: 0, existing: 0, candidates: 0, created: 0, skipped: 0, incidentCandidates:0, incidentsAdded:0 }
    results.push(report)
    try {
      const snapshot = await persistence.stat(id)
      const header = snapshot?.header
      const viewer = {scope,chatKey:sessionBinding(id)}
      if (scopeOfHeader(id, header) !== scope) { report.reason = 'not-in-scope'; continue }
      if (snapshot.formatStatus === 'migration-required') { report.reason = 'migration-required'; continue }
      if (snapshot.eventCount!==undefined && (!Number.isSafeInteger(snapshot.eventCount)||snapshot.eventCount<0)) throw Error('invalid-boundary')
      if (snapshot.eventCount > MAX_EVENTS) { report.reason = 'event-limit'; continue }
      handle = await persistence.open(id, 'read')
      if (!admit()) return failure('denied')
      if ((handle.id!==undefined&&handle.id!==id)||(handle.access!==undefined&&handle.access!=='read')) throw Error('changed-session')
      if (scopeOfHeader(id, handle.header) !== scope || handle.header.agentPreset !== header.agentPreset) { report.reason = 'not-in-scope'; continue }
      if (handle.inheritedEventCount !== 0 || handle.header.isSeeded || handle.header.origin === 'subagent') { report.reason = 'derived-session'; continue }
      const collector = createTurnCollector()
      let offset = 0
      let exhausted = false
      while (offset <= MAX_EVENTS) {
        const size=Math.min(PAGE, MAX_EVENTS + 1 - offset, (snapshot.eventCount??Infinity)-offset)
        if (!size) { exhausted=true;break }
        const { events } = await handle.read(offset, size)
        if (!admit()) return failure('denied')
        if (!Array.isArray(events)||events.length>size||(!events.length&&offset<snapshot.eventCount)) throw Error('incomplete-page')
        if (!events.length) { exhausted = true; break }
        if (offset + events.length > MAX_EVENTS) break
        for (const event of events) {
          if (event.seq !== offset++) throw new Error('non-contiguous persisted events')
          if (event.type === 'agent-preset/selected' && event.data?.agentPreset !== header.agentPreset) throw new Error('preset conflict')
          const row = collector.accept(event)
          if (row?.type !== 'end' && row?.type !== 'incidents') continue
          const episode = row.type === 'end' && row.endedAt > 0 && makeEpisode(id, row.turn, row.buffer, row.endedAt, scope)
          if (row.buffer.incidents?.length) batches.push({turn:row.turn,incidents:row.buffer.incidents,linked:!!episode})
          if (row.type !== 'end') continue
          report.turns++
          if (!episode) { report.skipped++; continue }
          if (getAtom(episode.id)) { report.existing++; continue }
          candidates.push(episode)
        }
      }
      if (!exhausted) { report.reason = 'event-limit'; continue }
      if (apply && typeof persistence.flush==='function') await persistence.flush()
      if (!admit()) return failure('denied')
      if (viewer.chatKey!==sessionBinding(id) || scopeOfHeader(id,header)!==scope) { report.reason='not-in-scope';continue }
      if (report.turns || batches.length) guards.push({id,viewer,header,report})
      if (batches.length) {
        report.incidentCandidates=batches.reduce((n,row)=>n+row.incidents.length,0)
        incidentBatches.push({viewer,id,batches,cwd:projectKeyOfSession({header}),report})
      }
    } catch { report.reason = 'read-failed'; continue }
    finally { if (handle) { try { await handle.close() } catch { report.reason='read-failed' } } }
    report.candidates = candidates.length
    for (const episode of candidates) missing.set(episode.id, { report, episode })
  }
  if (results.some(r=>r.reason==='read-failed')) return failure('read-failed')
  // Ownership and bindings can change while opening another selected session.
  // Recheck the entire read set just before any synchronous commit.
  if (!admit()) return failure('denied')
  for (const {id,viewer,header,report} of guards) {
    if (viewer.chatKey!==sessionBinding(id)||scopeOfHeader(id,header)!==scope) return failure('denied')
    if (apply && !confirmOrigin(id,scope==='self'?'desktop':'qq')) { report.reason='origin-conflict';return failure('denied') }
  }
  const queued = new Set()
  if (apply) {
    const run = randomUUID()
    for (const { episode, report } of missing.values()) {
      episode.source.backfillRun = run
      if (insertAtom(episode)) queued.add(episode.id)
      else report.skipped++
    }
    if (queued.size && !saveNow()) return failure('save-pending')
    for (const [id, { report, episode }] of missing) {
      if (!queued.has(id)) continue
      const stored = getPersistedAtom(id)
      if (stored?.source?.backfillRun !== episode.source.backfillRun || !episode.source.backfillRun) return failure('save-unconfirmed')
      report.created++
    }
    for (const {viewer,id,batches,cwd,report} of incidentBatches) {
      const receipt=recordFailures(viewer,id,batches,cwd)
      if (!receipt.ok) { report.incidentError=receipt.code;continue }
      report.incidentsAdded=receipt.added
    }
    if (results.some(r=>r.incidentError)) return {ok:false,dryRun:false,reason:'incidents-unconfirmed',results}
  }
  return { ok: true, dryRun: !apply, results }
}
