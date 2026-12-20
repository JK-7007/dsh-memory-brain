import { searchDocuments } from './knowledge.js'

// Internal composition only. Never expose this directly as a tool or HTTP route.
// resolve must read current trusted bridge state, not the event or an old disk mapping.
export function createPrivateKnowledgeLookup(resolve) {
  function identity(lease) {
    if (!lease || typeof lease !== 'object' || typeof resolve !== 'function') return null
    let live
    try { live = resolve() } catch { return null }
    if (!live || typeof live !== 'object') return null
    if (live.expiresAt !== undefined && (!Number.isSafeInteger(live.expiresAt) || live.expiresAt <= Date.now())) return null
    if (!/^private:[1-9]\d{0,19}$/.test(live.chatKey || '') || !live.sessionId || !live.generation || !live.botId) return null
    if (!['chatKey', 'sessionId', 'generation', 'botId'].every(key => live[key] === lease[key])) return null
    return { scope: 'her', chatKey: live.chatKey }
  }
  function search(lease, query) {
    const viewer = identity(lease)
    if (!viewer || typeof query !== 'string' || !query.trim() || query.length > 120) throw new Error('knowledge lookup denied')
    return searchDocuments(viewer, { q: query, limit: 3 }, viewer.chatKey, true)
      .map(({ doc, version, excerpt }) => ({ id: doc.id, title: doc.title, version, excerpt }))
  }
  function verify(lease, query, hits) {
    try { return JSON.stringify(search(lease, query)) === JSON.stringify(hits) }
    catch { return false }
  }
  return { search, verify }
}
