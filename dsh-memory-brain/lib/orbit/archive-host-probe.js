// Isolated probe: admission is injected by the test host. Never return event content.
import { createHash } from 'node:crypto'

// Candidate host contract. Caller supplies an already observed, closed turn boundary.
// This does not itself establish the running host's durability semantics.
export async function probeFlushedArchivePrefix({ sessions, persistence, session, id, lastSeq, admitSynthetic, expectedOutcome }) {
  const unavailable = { status: 'unavailable' }
  if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq >= 4096) return unavailable
  try {
    if (await admitSynthetic(id, session) !== true) return { status: 'denied' }
    if (await sessions.flush(session) !== true) return unavailable
    return await probeArchiveHost(persistence, id, () => admitSynthetic(id, session), { prefixLength: lastSeq + 1, requireTurnEnd: true, expectedOutcome })
  } catch { return unavailable }
}

export async function probeArchiveHost(persistence, id, admitSynthetic, { prefixLength, hashSyntheticContent = false, requireTurnEnd = false, expectedOutcome } = {}) {
  const unavailable = { status: 'unavailable' }
  let handle
  try {
    if (await admitSynthetic(id) !== true) return { status: 'denied' }
    const before = await persistence.stat(id)
    const available = before?.eventCount
    // rc.5 stat may omit eventCount; an explicit boundary is verified by the reads below.
    if (available !== undefined && (!Number.isSafeInteger(available) || available < 0 ||
        (prefixLength !== undefined && prefixLength > available))) return unavailable
    const count = prefixLength ?? available
    if (before?.header?.id !== id || before.formatStatus === 'migration-required' ||
        !Number.isSafeInteger(count) || count < 1 || count > 4096) return unavailable
    handle = await persistence.open(id, 'read')
    if (handle.header?.id !== id || handle.header.isSeeded || handle.header.origin === 'subagent' ||
        handle.inheritedEventCount !== 0) return unavailable
    const structure = createHash('sha256')
    const content = hashSyntheticContent ? createHash('sha256') : null
    for (let offset = 0; offset < count;) {
      const limit = Math.min(64, count - offset)
      const { events } = await handle.read(offset, limit)
      if (!Array.isArray(events) || !events.length || events.length > limit) return unavailable
      for (const event of events) {
        if (event?.seq !== offset++) return unavailable
        if (offset === count) {
          if ((requireTurnEnd || expectedOutcome !== undefined) && event.type !== 'turn/end') return unavailable
          if (expectedOutcome !== undefined && event.data?.reason?.kind !== expectedOutcome) return unavailable
        }
        if (content) content.update(JSON.stringify(event) + '\n')
        structure.update(JSON.stringify([event.seq, typeof event.type === 'string' ? event.type : null]) + '\n')
      }
    }
    if (await admitSynthetic(id) !== true) return { status: 'denied' }
    await handle.close()
    handle = null
    if (await admitSynthetic(id) !== true) return { status: 'denied' }
    return { status: 'observed-contiguous', count, lastSeq: count - 1, structureHash: structure.digest('hex'), ...(content ? { syntheticContentHash: content.digest('hex') } : {}) }
  } catch { return unavailable }
  finally { if (handle) { try { await handle.close() } catch {} } }
}
