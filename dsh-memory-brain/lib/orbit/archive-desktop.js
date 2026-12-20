import { createHash } from 'node:crypto'
import { createArchiveProjection } from './archive-projection.js'

// Desktop-only service. resolveGrant returns a trusted current grant or null;
// the requested source is solely a selector, never authority.
export function createDesktopArchive({ resolveGrant, openPartition }) {
  function grant(reader, source) {
    if (reader?.kind !== 'desktop-owner' || typeof source !== 'string' || !source) return null
    const value = resolveGrant(reader, source)
    return value?.enabled !== false && value?.source === source && typeof value.version === 'string' && value.version ? value.version : null
  }
  return async function query(reader, options = {}) {
    const { source, mode = 'dialogue', id, version, offset = 0, limit = 30 } = options
    if (!['dialogue', 'events', 'read'].includes(mode) || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 60 || (mode === 'read' && typeof id !== 'string')) return { status: 'invalid' }
    try {
      const initial = grant(reader, source)
      if (!initial) return { status: 'denied' }
      const snapshot = await openPartition(source).read()
      if (grant(reader, source) !== initial) return { status: 'denied' }
      if (snapshot?.source !== source || !Array.isArray(snapshot.rows) || !Array.isArray(snapshot.cards)) return { status: 'unavailable' }
      if (!Number.isSafeInteger(snapshot.cursor)) return { status: 'unavailable' }
      // A restore/rebuild can retain the cursor while replacing its contents.
      const rows = snapshot.rows.filter(row => row?.source === source)
      const cards = snapshot.cards.filter(card => card?.source === source)
      const revision = createHash('sha256').update(JSON.stringify([rows, cards])).digest('hex')
      const pageVersion = createHash('sha256').update(JSON.stringify([
        initial, snapshot.cursor, revision, source, mode, id ?? null, limit,
        options.query ?? null, options.day ?? null, options.speaker ?? null,
      ])).digest('hex')
      if ((offset > 0 || version !== undefined) && version !== pageVersion) return { status: 'stale' }
      const projection = createArchiveProjection((_, candidate) => candidate === source)
      if (mode === 'read') {
        const item = projection.readDialogue(reader, rows, id)
        if (!item) return { status: 'not-found' }
        const { text, ...metadata } = item
        if (text === null) return { status: 'ok', version: pageVersion, item: { ...metadata, text }, nextOffset: null }
        const chars = Array.from(text)
        const end = Math.min(chars.length, offset + 4000)
        return { status: 'ok', version: pageVersion, item: { ...metadata, text: chars.slice(offset, end).join('') }, nextOffset: end < chars.length ? end : null }
      }
      const items = mode === 'events'
        ? projection.listEvents(reader, rows, cards, options)
        : projection.searchDialogue(reader, rows, options)
      return { status: 'ok', version: pageVersion, total: items.length, items: items.slice(offset, offset + limit),
        nextOffset: offset + limit < items.length ? offset + limit : null }
    } catch { return { status: 'unavailable' } }
  }
}
