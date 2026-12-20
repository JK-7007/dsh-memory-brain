// Candidate categories only; no generated facts, identity or permission changes.
const ORIGINAL = new Set(['host-user', 'host-agent', 'qq-owner-ingress', 'qq-send-readback'])
const RULES = [
  ['decision', /(?:决定|约定|说好了|就按)/u],
  ['todo', /(?:待办|还没|尚未|待确认|记得)/u],
  ['life', /(?:买房|房子买下|搬家|入职|结婚)/u],
  ['project', /(?:项目|上线|部署|验收|发布)/u],
]
const UNCERTAIN = /[？?]|(?:如果|假如|听说|据说|开玩笑|转述|假设|是不是|会不会|以后再说)/u

export function classifyArchiveRow(row) {
  if (!row?.id || !row.source || row.deleted || row.forgotten ||
      typeof row.text !== 'string' || !row.text.trim()) return null
  const text = row.text.normalize('NFKC')
  const matches = ORIGINAL.has(row.evidence) && !UNCERTAIN.test(text)
    ? RULES.filter(([, pattern]) => pattern.test(text)).map(([topic]) => topic) : []
  return {
    id: JSON.stringify(['archive-candidate', row.source, row.id]), source: row.source,
    topic: matches.length === 1 ? matches[0] : 'unclassified', tags: matches,
    refs: [row.id], status: 'candidate',
  }
}
