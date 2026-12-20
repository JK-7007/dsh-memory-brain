// Offline evidence selection. Adapters must supply a fresh, trusted lease and
// authorization; this module does not send, inject, or read a production store.
const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const dayOf = at => Number.isFinite(at) && Number.isFinite(new Date(at).getTime()) ? shanghai.format(at) : null

export function createPrivateArchiveRecall({ resolveLease, readPartition, suggestAnchors }) {
  const fields = ['source', 'owner', 'bot', 'session', 'generation', 'grantVersion']
  function valid(lease) {
    return lease?.kind === 'owner-private' && lease.enabled !== false && fields.every(key => typeof lease[key] === 'string' && lease[key])
  }
  function stable(old, current) {
    return valid(current) && fields.every(key => current[key] === old[key])
  }
  const norm = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '')
  return async function recall(trustedIngress, text, expectedLease = null) {
    if (typeof text !== 'string' || text.length > 1000) return { status: 'not-applicable' }
    const date = /^(\d{4}-\d{2}-\d{2})(?:\s*那天)?[，,\s]*/u.exec(text.trim())
    const day = date?.[1]
    if (day && dayOf(Date.parse(day + 'T12:00:00+08:00')) !== day) return { status: 'not-applicable' }
    const match = /^我(?:当时)?说(?:完|过)?[「“]?(.+?)[」”]?(?:之后|以后|后)[，,\s]*(?:你|聊天助手|她)(?:当时|又)?(?:是)?怎么回/u.exec(text.trim().slice(date?.[0].length ?? 0))
    if (!match || norm(match[1]).length < 3) return { status: 'not-applicable' }
    try {
      const original = await resolveLease(trustedIngress)
      if (!valid(original) || (expectedLease && !stable(expectedLease, original))) return { status: 'denied' }
      const lease = Object.freeze(Object.fromEntries(fields.map(key => [key, original[key]])))
      const state = await readPartition(lease.source)
      if (!stable(lease, await resolveLease(trustedIngress))) return { status: 'denied' }
      if (state?.source !== lease.source || !Array.isArray(state.rows)) return { status: 'unavailable' }
      const rows = state.rows.filter(row => row?.source === lease.source && !row.deleted && !row.forgotten &&
        typeof row.text === 'string' && row.text.trim() && Number.isSafeInteger(row.seq) && typeof row.id === 'string')
      const candidates = rows.filter(row => row.evidence === 'qq-owner-ingress' && row.speakerRef === lease.owner && (!day || dayOf(row.at) === day))
      // A substring can invert the premise: 「还没买下来」 contains 「买下来」.
      // Partial matches may be considered by the suggestion adapter, never as proof.
      const literal = value => value.normalize('NFKC').trim().replace(/[。.]+$/u, '').trim()
      const asked = literal(match[1])
      const anchors = candidates.filter(row => literal(row.text) === asked)
      if (!anchors.length && suggestAnchors && candidates.length) {
        // Semantic similarity is a lead, not proof the wording or premise matches.
        // This adapter must be local; no remote fallback or unfiltered input.
        const controller = new AbortController()
        let timer
        try {
          const ids = await Promise.race([
            Promise.resolve().then(() => suggestAnchors(match[1], candidates.map(({ id, text }) => ({ id, text })), controller.signal)),
            new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null) }, 700) }),
          ])
          if (!stable(lease, await resolveLease(trustedIngress))) return { status: 'denied' }
          if (Array.isArray(ids) && candidates.some(row => ids.includes(row.id))) return { status: 'needs-confirmation' }
        } catch {
          if (!stable(lease, await resolveLease(trustedIngress))) return { status: 'denied' }
        } finally { clearTimeout(timer) }
      }
      if (anchors.length !== 1) return { status: anchors.length ? 'ambiguous' : 'not-found' }
      const anchor = anchors[0]
      const replies = rows.filter(row => row.evidence === 'qq-send-readback' && row.speakerRef === lease.bot &&
        row.replyTo === anchor.id && row.seq > anchor.seq).sort((a, b) => a.seq - b.seq)
      if (!replies.length) return { status: 'not-found' }
      const evidence = [anchor, ...replies.slice(0, 2)]
      // A duplicate ID makes the reply edge ambiguous, even if the conflicting
      // row would not itself qualify as an anchor or a readable reply.
      const evidenceIds = new Set(evidence.map(row => row.id))
      const evidenceSeqs = new Set(evidence.map(row => row.seq))
      const seen = new Set()
      const seenSeqs = new Set()
      for (const row of state.rows) {
        if (row?.source !== lease.source) continue
        if (evidenceIds.has(row.id)) {
          if (!row.id || seen.has(row.id)) return { status: 'unavailable' }
          seen.add(row.id)
        }
        if (evidenceSeqs.has(row.seq)) {
          if (seenSeqs.has(row.seq)) return { status: 'unavailable' }
          seenSeqs.add(row.seq)
        }
      }
      return { status: 'evidence', fragments: evidence.map(row => {
        const chars = Array.from(row.text)
        const day = dayOf(row.at)
        return {
          role: row === anchor ? 'owner' : 'fish', text: chars.slice(0, 400).join(''),
          ...(day ? { day } : {}), ...(chars.length > 400 ? { truncated: true } : {}),
        }
      }) }
    } catch { return { status: 'unavailable' } }
  }
}
