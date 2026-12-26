import { join } from 'node:path'
import { desktopGrant } from './archive-desktop-prod.js'
import { openSessionPartition, sessionDirOf } from './archive-partitions.js'
import { ingestSessionToArchive } from './archive-host-ingest.js'
import { sessionBinding } from './chat-map.js'
import { withFileLease } from './file-transaction.js'

const allowed = new Set(['source', 'sessionId', 'from', 'maxTurns', 'drain'])
const failure = (status, reason) => ({ ok: false, status, reason })
const unavailable = () => failure('unavailable', 'storage')
const denied = () => failure('denied', 'admission')
export const archiveHttpStatus = result => ({ok:200, invalid:400, skipped:409, denied:403, busy:409})[result?.status] ?? 503

// A read handle does not control a live writer's buffers. Freeze the visible
// prefix BEFORE the service-wide durability barrier; never include a message
// appended after the barrier. Backends without eventCount flush each read page.
function durableReader(api, current) {
  let boundary
  return {
    async stat(id) {
      const snapshot = await api.stat(id)
      boundary = snapshot?.eventCount
      if (boundary !== undefined && (!Number.isSafeInteger(boundary) || boundary < 0)) throw Error('bad-boundary')
      if (snapshot && snapshot.formatStatus !== 'migration-required' && boundary !== undefined) await api.flush()
      if (!current()) throw Error('admission-changed')
      return snapshot
    },
    async open(id, access) {
      if (access !== 'read' || !current()) throw Error('read-only')
      const handle = await api.open(id, 'read')
      return {
        id: handle.id, header: handle.header, inheritedEventCount: handle.inheritedEventCount, access: handle.access,
        close: () => handle.close(),
        async read(offset = 0, length = 256) {
          if (!current()) throw Error('admission-changed')
          if (boundary !== undefined && offset >= boundary) return { events: [] }
          const size = boundary === undefined ? length : Math.min(length, boundary - offset)
          const result = await handle.read(offset, size)
          if (!Array.isArray(result?.events) || result.events.length > size ||
              (boundary !== undefined && !result.events.length && size > 0)) throw Error('invalid-page')
          if (boundary === undefined && result.events.length) await api.flush()
          if (!current()) throw Error('admission-changed')
          return result
        },
      }
    },
  }
}

// Explicit owner operation only. No background import. A single request normally
// reads one batch; drain:true follows confirmed cursors, with a bounded yield.
export async function dispatchArchiveImport({ root, body, service, owner }) {
  if (!owner()) return denied()
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.has(k))) return failure('invalid','body')
  const { sessionId, source, maxTurns = 200, drain = false } = body
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) || /^(?:con|nul|prn|aux|com\d|lpt\d)$/i.test(sessionId) ||
      !Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 200 || typeof drain !== 'boolean') return failure('invalid','parameters')
  const grant = desktopGrant(root)
  if (source !== 'desktop' || !grant || sessionBinding(sessionId) !== '') return denied()
  // from is a time filter, not an offset. Letting a request choose it can
  // advance a cursor past content permanently. Only accept the configured one.
  if (Object.hasOwn(body,'from') && body.from !== grant.from) return failure('invalid','from')
  try {
    const api = service()
    if (!api?.stat || !api?.open || typeof api.flush !== 'function') return unavailable()
    const current = () => {
      const live = service()
      return owner() && !!live && (api.identity ? live.identity === api.identity : live === api) &&
        desktopGrant(root)?.revision === grant.revision && sessionBinding(sessionId) === ''
    }
    const file = join(sessionDirOf(root, source, sessionId), 'ingest')
    return await withFileLease(file, async () => {
      if (!current()) return denied()
      const binding = { kind: 'desktop-standard-v1', sessionId, from: grant.from }
      const partition = openSessionPartition(root, source, sessionId, { binding })
      const report = { ok:true, status:'ok', sessionId, turns:0, archived:0, skipped:0, batches:0,
        cursor:partition.read().cursor, hasMore:false, waiting:false }
      do {
        const result = await ingestSessionToArchive({ persistence:durableReader(api,current), partition, source, sessionId,
          from:grant.from, maxTurns, beforeCommit:current })
        if (!current() || result.status === 'denied') return denied()
        if (result.status !== 'ok') {
          const status = ['skipped','invalid'].includes(result.status) ? result.status : 'unavailable'
          return { ...failure(status, status === 'unavailable' ? 'unconfirmed' : 'session'), cursor:result.cursor }
        }
        if (!Number.isSafeInteger(result.cursor) || result.cursor < report.cursor ||
            (result.hasMore && (result.waiting || result.cursor === report.cursor)) ||
            result.cursor !== partition.read().cursor) return unavailable()
        report.batches++
        for (const k of ['turns','archived','skipped']) report[k] += result[k]
        for (const k of ['cursor','hasMore','waiting']) report[k] = result[k]
      } while (drain && report.hasMore && report.batches < 8)
      return report
    }, { waitMs:0 })
  } catch (error) { return error?.code === 'EBUSY' ? failure('busy','retry') : unavailable() }
}
