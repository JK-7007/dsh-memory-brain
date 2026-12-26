// Isolated, single-writer snapshot adapter. No default data directory or runtime wiring.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { prepareArchiveBatch, commitArchiveBatch } from './archive-commit.js'
import { classifyArchiveRow } from './archive-classify.js'

const digest = text => createHash('sha256').update(text).digest('hex')
const encode = value => { const payload = JSON.stringify(value); return JSON.stringify({ payload, hash: digest(payload) }) }

export function openArchivePartition(directory, source, { io = fs, binding } = {}) {
  if (!path.isAbsolute(directory) || typeof source !== 'string' || !source) throw new TypeError('explicit partition required')
  const file = path.join(directory, `${digest(source)}.json`)
  const empty = () => ({ version: 1, source, cursor: -1, rows: [], cards: [], ...(binding ? { binding } : {}) })
  function read() {
    let text
    try { text = io.readFileSync(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return empty(); throw error }
    const envelope = JSON.parse(text)
    if (typeof envelope.payload !== 'string' || digest(envelope.payload) !== envelope.hash) throw Error('archive integrity mismatch')
    const state = JSON.parse(envelope.payload)
    if (state.version !== 1 || state.source !== source || !Number.isSafeInteger(state.cursor) || state.cursor < -1 ||
        !Array.isArray(state.rows) || !Array.isArray(state.cards)) throw Error('invalid archive snapshot')
    // Pre-018 partitions may have accepted a caller-supplied source without
    // checking session identity. Do not promote them by appending a new row.
    if (binding && (state.binding?.kind !== binding.kind || state.binding.sessionId !== binding.sessionId ||
        state.binding.from !== binding.from)) throw Error('archive binding requires review')
    return state
  }
  function replace(text) {
    const tmp = `${file}.${randomUUID()}.tmp`
    const fd = io.openSync(tmp, 'wx', 0o600)
    try {
      try { io.writeFileSync(fd, text); io.fsyncSync(fd) } finally { io.closeSync(fd) }
      io.renameSync(tmp, file)
    } finally { try { io.unlinkSync(tmp) } catch { /* already renamed, or orphaned temp */ } }
  }
  async function append(events, classify) {
    const state = read()
    const ids = new Set(state.rows.map(row => row.id))
    const batch = prepareArchiveBatch(state.cursor, events, event => {
      const result = classify(event)
      if (result?.status !== 'archive') return result
      const row = result.row
      if (!row || row.source !== source || typeof row.id !== 'string' || !row.id || ids.has(row.id)) {
        throw Error('invalid or duplicate archive row identity')
      }
      ids.add(row.id)
      return result
    })
    // Never persist a prefix ending inside a turn on an unknown disposition or gap.
    if (events.length && batch.cursor < events[events.length - 1].seq) {
      return { status: 'unconfirmed', cursor: state.cursor }
    }
    const next = encode({ ...state, cursor: batch.cursor, rows: [...state.rows, ...batch.rows],
      cards: [...state.cards, ...batch.rows.map(classifyArchiveRow).filter(Boolean)] })
    // Keep replace and readback synchronous within this single writer. Every retry
    // starts with read() rather than trusting a previous in-memory cursor.
    let verified
    return commitArchiveBatch(batch, expected => {
      replace(next)
      if (io.readFileSync(file, 'utf8') === next) verified = expected
    }, () => verified)
  }
  return { read, append }
}
