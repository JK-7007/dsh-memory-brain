// Isolated projection: input rows and owner admission come from trusted adapters,
// never from request parameters, model output or displayed speaker prefixes.
const EVIDENCE = new Map([
  ['host-user', 'owner'], ['host-agent', 'dad'], ['qq-owner-ingress', 'owner'],
  ['qq-other-ingress', 'other'], ['qq-send-readback', 'fish'], ['qq-send-accepted', 'fish'],
])
const TOPICS = new Set(['life', 'project', 'decision', 'todo', 'unclassified'])
const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const norm = value => String(value ?? '').normalize('NFKC').toLowerCase().trim()

export function createArchiveProjection(admitSource) {
  function allowedRows(reader, rows) {
    if (reader?.kind !== 'desktop-owner') return []
    return rows.filter(row => row && !row.forgotten && !row.deleted && row.id && row.source &&
      admitSource(reader, row.source) === true)
  }
  function view(row) {
    const at = Number.isFinite(row.at) && Number.isFinite(new Date(row.at).getTime()) ? row.at : null
    return {
      id: row.id, source: row.source, seq: row.seq, day: at === null ? null : shanghai.format(at),
      speaker: EVIDENCE.get(row.evidence) ?? 'unknown', evidence: EVIDENCE.has(row.evidence) ? row.evidence : 'unverified',
      availability: typeof row.text === 'string' ? 'readable' : 'missing',
    }
  }
  return {
    searchDialogue(reader, rows, { query = '', day, speaker } = {}) {
      const term = norm(query)
      const allowed = allowedRows(reader, rows)
      const keyOf = row => JSON.stringify([row.source, row.id])
      const counts = new Map()
      for (const row of allowed) {
        const key = keyOf(row)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return allowed.filter(row => counts.get(keyOf(row)) === 1).map(row => ({ row, item: view(row) }))
        .filter(({ row, item }) => (!day || item.day === day) && (!speaker || item.speaker === speaker) &&
          (!term || norm(row.text).includes(term)))
        .map(({ row, item }) => ({ ...item, excerpt: typeof row.text === 'string' ? Array.from(row.text).slice(0, 160).join('') : null }))
    },
    readDialogue(reader, rows, id) {
      const matches = allowedRows(reader, rows).filter(item => item.id === id)
      const row = matches.length === 1 ? matches[0] : null
      return row ? { ...view(row), text: typeof row.text === 'string' ? row.text : null } : null
    },
    listEvents(reader, rows, cards, filters = {}) {
      const bySource = new Map()
      const matching = new Map()
      for (const item of this.searchDialogue(reader, rows, filters)) {
        if (!matching.has(item.source)) matching.set(item.source, new Set())
        matching.get(item.source).add(item.id)
      }
      for (const row of allowedRows(reader, rows)) {
        if (!bySource.has(row.source)) bySource.set(row.source, new Map())
        const ids = bySource.get(row.source)
        ids.set(row.id, (ids.get(row.id) ?? 0) + 1)
      }
      const cardCounts = new Map()
      for (const card of cards) {
        if (!card || !bySource.has(card.source) || typeof card.id !== 'string' || !card.id) continue
        const key = JSON.stringify([card.source, card.id])
        cardCounts.set(key, (cardCounts.get(key) ?? 0) + 1)
      }
      return cards.flatMap(card => {
        if (!card || typeof card.id !== 'string' || !card.id) return []
        const ids = bySource.get(card.source)
        if (!ids || cardCounts.get(JSON.stringify([card.source, card.id])) !== 1 || !Array.isArray(card.refs) || !card.refs.length ||
            !card.refs.every(id => ids.get(id) === 1) || !card.refs.some(id => matching.get(card.source)?.has(id))) return []
        return [{ id: card.id, source: card.source, topic: TOPICS.has(card.topic) ? card.topic : 'unclassified',
          status: 'candidate', refs: [...new Set(card.refs)] }]
      })
    },
  }
}
