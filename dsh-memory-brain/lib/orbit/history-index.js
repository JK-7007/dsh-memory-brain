// Read-only historical search projection. Never attached to model tools or exchange.
import { scopeOfAtom, visibleTo, chatKeyOfAtom, isChatKey } from './scope.js'
import { modelMemory } from './model-memory.js'
import { getAtom, isRemoved } from './store.js'

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

// Only the current, visible parent projection is searchable. The caller's
// already-filtered list is an index hint, never proof of identity or readability.
export function searchHistory(atoms, { scope, viewer, query = '', day = '', offset = 0, limit = 30, now = Date.now() } = {}) {
  if (scope !== 'self' && scope !== 'her') throw new TypeError('invalid history scope')
  const denied = { total: 0, offset: 0, items: [] }
  if (!Array.isArray(atoms) || !viewer || (viewer.scope !== 'self' && viewer.scope !== 'her')
    || viewer.scope !== scope || viewer.relaxed || viewer.ownerView) return denied
  // Exact chat key (not URL text or a broad her view). Unknown desktop chat keys
  // also fail closed, so '' is the sole desktop identity.
  if (scope === 'self' && viewer.chatKey !== '') return denied
  if (scope === 'her' && !isChatKey(viewer.chatKey)) return denied
  const identity = { scope: viewer.scope, chatKey: viewer.chatKey }
  // Support human-written calendar dates without guessing a missing year.
  const normalized = normalize(query).slice(0, 160)
  const dateQuery = /(?<!\d)(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/u.exec(normalized)
  const isoQuery = dateQuery ? null : /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/u.exec(normalized)
  const calendarQuery = dateQuery || isoQuery
  const pad = x => String(x).padStart(2, '0')
  const queryDate = calendarQuery ? `${calendarQuery[1] || ''}-${pad(calendarQuery[2])}-${pad(calendarQuery[3])}` : ''
  const terms = (calendarQuery ? normalized.replace(calendarQuery[0], ' ') : normalized).split(' ').filter(Boolean)
  const start = Number.isSafeInteger(Number(offset)) ? Math.max(0, Number(offset)) : 0
  const requestedLimit = Number(limit)
  const count = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(60, requestedLimit) : 30
  const out = []
  const seen = new Set()
  for (const candidate of atoms) {
    if (!candidate?.id || typeof candidate.id !== 'string') continue
    if (seen.has(candidate.id)) continue
    // Never project a stale, edited, or caller-fabricated snapshot: re-read the
    // live row and apply the exact viewer check again. A deleted row is null.
    let atom
    try { atom = getAtom(candidate.id) } catch { continue }
    if (!atom || atom.forgotten || isRemoved(candidate.id) || atom.editedAt) continue
    seen.add(candidate.id)
    if (scopeOfAtom(atom) !== scope || !visibleTo(atom, identity)) continue
    // A self-chat atom may acquire the current chat binding during provenance checks.
    // Recheck the actual current chat key after resolving the trusted scope.
    if (scope === 'her' && (chatKeyOfAtom(atom) !== identity.chatKey || atom.source?.chatKey && atom.source.chatKey !== identity.chatKey)) continue
    const memory = modelMemory(atom, now, { includeArchive: true })
    // Archive rows may be an explicit read-only history, but only at readable
    // levels 0..3; dust / level 4 are never reintroduced. Never use raw/gist
    // as a fallback for a missing visible projection.
    if (!memory || memory.scope !== scope || memory.chatKey !== identity.chatKey
      || !Number.isInteger(memory.level) || memory.level < 0 || memory.level > 3
      || typeof memory.text !== 'string' || !memory.text.trim()) continue
    const title = normalize(memory.title)
    const keywords = normalize(memory.keywords.join(' '))
    const text = normalize(memory.text)
    let score = 0
    if (!terms.every(term => {
      const points = (title.includes(term) ? 5 : 0) + (keywords.includes(term) ? 3 : 0) + (text.includes(term) ? 1 : 0)
      score += points
      return points > 0
    })) continue
    const eventAt = Number(atom.eventAt)
    const hasEventDate = Number.isFinite(eventAt) && eventAt > 0 && Number.isFinite(new Date(eventAt).getTime())
    const at = hasEventDate ? eventAt : Number(memory.createdAt)
    if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) continue
    const date = dateFormat.format(at)
    if (day && date !== day) continue
    if (queryDate && (queryDate.startsWith('-') ? !date.endsWith(queryDate) : date !== queryDate)) continue
    const matchingLine = terms.length ? memory.text.split(/\r?\n/u).find(line => terms.some(term => normalize(line).includes(term))) : ''
    const excerpt = String(matchingLine ?? '').slice(0, 160)
    if (terms.length && !excerpt && !memory.title && !memory.keywords.length) continue
    out.push({ id: String(atom.id), title: String(memory.title || '未命名记录').slice(0, 120), date, at, score,
      dateBasis: hasEventDate ? 'event' : 'recorded', level: memory.level, full: memory.level === 0,
      kind: atom.kind, speakerStatus: 'unverified', contentKind: 'record', excerpt })
  }
  out.sort((a, b) => b.score - a.score || b.at - a.at || a.id.localeCompare(b.id))
  return { total: out.length, offset: start, items: out.slice(start, start + count) }
}
