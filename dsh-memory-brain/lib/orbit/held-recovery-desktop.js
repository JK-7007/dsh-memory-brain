import { openSync, closeSync, fstatSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'

const MAX_BYTES = 2 * 1024 * 1024
const LIMIT = 30
const kinds = new Set(['episode', 'recap', 'exchange', 'person', 'diary', 'promise', 'memory', 'knowledge', 'unknown'])
const scopes = new Set(['her', 'unknown'])
const classifications = new Map([
  ['scope-unknown', ['unknown', 'unclassified']],
  ['chat-unverified', ['her', 'unclassified']],
  ['session-index-corroborated', ['her', 'verified-private']],
])

function readIndex(path, sha256) {
  if (!isAbsolute(path)) throw new Error('absolute artifact path required')
  const fd = openSync(path, 'r')
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BYTES) throw new Error('invalid artifact size')
    const buf = Buffer.alloc(stat.size)
    let filled = 0
    while (filled < buf.length) {
      const n = readSync(fd, buf, filled, buf.length - filled, null)
      if (!n) throw new Error('short artifact read')
      filled += n
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) throw new Error('artifact grew while reading')
    if (createHash('sha256').update(buf).digest('hex') !== sha256) throw new Error('artifact digest mismatch')
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf))
  } finally { closeSync(fd) }
}

export function createHeldRecoveryDesktop({ path, sha256, isExcluded }) {
  if (typeof isExcluded !== 'function') throw new TypeError('exclusion check required')
  return function handleHeldRecovery(req) {
    if (req.method !== 'GET') return { status: 405, body: { ok: false } }
    const query = new URLSearchParams((req.url ?? '').split('?').slice(1).join('?'))
    if ([...query.keys()].some((key) => key !== 'offset') || query.getAll('offset').length > 1) return { status: 400, body: { ok: false } }
    const rawOffset = query.get('offset') ?? '0'
    if (!/^\d{1,6}$/.test(rawOffset)) return { status: 400, body: { ok: false } }
    const offset = Number(rawOffset)
    if (!path || !sha256) return { status: 404, body: { ok: false } }
    try {
      const index = readIndex(path, sha256)
      if (index?.version !== 1 || index.tombstonesExcluded !== true || typeof index.baselineSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(index.baselineSha256) || !Array.isArray(index.rows)) throw new Error('invalid artifact')
      const seen = new Set()
      const rows = []
      for (const row of index.rows) {
        const { id, kind, eventAt, originalScope, status, reason } = row ?? {}
        const expected = classifications.get(reason)
        if (typeof id !== 'string' || !id.trim() || id.length > 512 || seen.has(id)
          || !kinds.has(kind) || !scopes.has(originalScope) || expected?.[0] !== originalScope || expected?.[1] !== status
          || (eventAt !== null && (!Number.isSafeInteger(eventAt) || eventAt <= 0 || eventAt > 8640000000000000))) throw new Error('invalid row')
        seen.add(id)
        const excluded = isExcluded(id)
        if (excluded !== false && excluded !== true) throw new Error('indeterminate exclusions')
        // v1 session-index corroboration proves a route/candidate only, not turn content.
        if (!excluded) rows.push({ kind, eventAt, originalScope, status: 'unclassified' })
      }
      return { status: 200, body: { ok: true, offset, total: rows.length, items: rows.slice(offset, offset + LIMIT) } }
    } catch {
      return { status: 503, body: { ok: false } }
    }
  }
}
