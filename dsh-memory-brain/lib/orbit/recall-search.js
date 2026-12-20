// Search current, projected atoms. A bounded index is only a cache: every hit is
// checked against the live store, the caller's visibility and modelMemory.
import { createHash } from 'node:crypto'
import { getAtom } from './store.js'
import { visibleTo } from './scope.js'
import { modelMemory } from './model-memory.js'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set('之前 以前 前阵子 时候 主要 什么 哪些 怎么 如何 关于 那个 这件 事情 东西 一下 有没有 告诉 想起 回忆 搜索 查找 找到 做过 我们 你们 当时 的 了 呢 啊 吧 是 有 在 做 和 与 我 你 它 他 她 那 这 就 还 说 过 一 些'.split(' '))
const normalize = (value) => String(value ?? '').normalize('NFKC').toLowerCase()
function tokens(text) {
  const terms = []
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike && !stop.has(segment)) terms.push(segment)
  }
  return terms
}
function counts(text) {
  const words = tokens(text)
  const map = new Map()
  for (const word of words) map.set(word, (map.get(word) ?? 0) + 1)
  return { map, size: words.length }
}

// One bounded snapshot of projected fields. Never retain atoms or query results.
const documents = new Map()
const postings = new Map()
let hits = 0, misses = 0, weight = 0
export function searchStats() { return { entries: documents.size, hits, misses } }
export function clearSearchCache() {
  documents.clear()
  postings.clear()
  weight = 0
}

function remove(id, doc) {
  documents.delete(id)
  weight -= doc.weight
  for (const term of doc.terms) {
    const set = postings.get(term)
    set?.delete(doc)
    if (!set.size) postings.delete(term)
  }
}

function clipped(value, max) {
  const text = normalize(value)
  // Detach long backing strings, including when slicing across a surrogate pair.
  return text.length <= max ? text : structuredClone(text.slice(0, max))
}

function sourceOf(atom) {
  return createHash('sha256').update(JSON.stringify([atom.id, atom.kind, atom.scope, atom.chatKey])).digest('hex')
}

function projectionOf(atom) {
  return createHash('sha256').update(JSON.stringify([
    atom.createdAt, atom.lastUsedAt, atom.level, atom.text, atom.gist, atom.title,
    atom.impression, atom.keywords, atom.pin, atom.uses, atom.importance, atom.zone,
  ])).digest('hex')
}

function sameProjection(atom, projected) {
  return projected !== null && sourceOf(atom) === sourceOf(projected) && projectionOf(atom) === projectionOf(projected)
}

function index(atoms) {
  const docs = []
  const seen = new Set()
  for (const atom of atoms) {
    const id = atom.id
    if (seen.has(id)) continue
    seen.add(id)
    const title = clipped(atom.title, 300)
    const keys = clipped(Array.isArray(atom.keywords) ? atom.keywords.join(' ') : '', 400)
    const body = clipped([atom.text || atom.gist, atom.impression].filter(Boolean).join(' '), 4500)
    let doc = documents.get(id)
    if (doc && doc.source === sourceOf(atom) && doc.project === projectionOf(atom) && doc.fields[0].text === title && doc.fields[1].text === keys && doc.fields[2].text === body) {
      hits++
    } else {
      if (doc) remove(id, doc)
      misses++
      const fields = [title, keys, body].map((text) => ({ text, ...counts(text) }))
      const terms = new Set(fields.flatMap(({ map }) => [...map.keys()]))
      const cost = title.length + keys.length + body.length + terms.size * 32
      doc = { fields, length: fields[2].size, terms, weight: cost, indexed: false, source: sourceOf(atom), project: projectionOf(atom) }
      if (typeof id === 'string' && id.length <= 512 && documents.size < 20000 && weight + cost <= 32000000) {
        documents.set(id, doc)
        doc.indexed = true
        weight += cost
        for (const term of terms) {
          if (!postings.has(term)) postings.set(term, new Set())
          postings.get(term).add(doc)
        }
      }
    }
    docs.push({ atom, doc, length: doc.length })
  }
  for (const [id, doc] of documents) if (!seen.has(id)) remove(id, doc)
  return docs
}

export function rankMemories(atoms, query, { limit = 4, now = Date.now(), viewer = null } = {}) {
  const q = normalize(query).trim().slice(0, 256)
  const terms = [...new Set(tokens(q))].slice(0, 24)
  if (!terms.length || !Array.isArray(atoms) || !atoms.length) { clearSearchCache(); return [] }
  const seen = new Set()
  const live = []
  for (const atom of atoms) {
    if (!atom || typeof atom.id !== 'string' || seen.has(atom.id)) continue
    const raw = getAtom(atom.id)
    const current = raw ? modelMemory(raw, now) : null
    // A directly constructed viewer is not an authorization boundary; callers
    // obtain one from memoryViewer or the explicit read-only route identity.
    if (!raw || !viewer || !visibleTo(raw, viewer) || !current || !sameProjection(atom, current)) continue
    seen.add(atom.id)
    live.push(current)
  }
  if (!live.length) { clearSearchCache(); return [] }
  const docs = index(live)
  if (!docs.length) return []
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1
  const frequencies = new Map(terms.map((term) => [term, 0]))
  const lookup = terms.map(term => ({ term, set: postings.get(term), han: /^\p{Script=Han}{2,}$/u.test(term) }))
  const candidates = []
  const zero = [0, 0, 0]
  for (const { atom, doc, length } of docs) {
    const { fields } = doc
    let matches
    for (let i = 0; i < lookup.length; i++) {
      const { term, set, han } = lookup[i]
      // Han substrings may cross token boundaries; also scan uncached overflow.
      if (!(doc.indexed ? set?.has(doc) : doc.terms.has(term)) && !(han && fields.some(f => f.text.includes(term)))) continue
      matches ??= Array(terms.length).fill(zero)
      matches[i] = fields.map(({ map, text }) => map.get(term) ?? (han && text.includes(term) ? 0.55 : 0))
      frequencies.set(term, frequencies.get(term) + 1)
    }
    if (matches) candidates.push({ atom, length, fields, hits: matches })
  }
  return candidates.flatMap(({ atom, fields, hits, length }) => {
    const exact = q.length >= 2 && fields.some(({ text }) => text.includes(q))
    const hitCount = hits.filter((x) => x.some(Boolean)).length
    const meaningful = hits.some((x, i) => x.some(Boolean) && [...terms[i]].length >= 2)
    if (!hitCount || (!exact && terms.length > 1 && (!meaningful || hitCount < Math.max(1, Math.ceil(terms.length * 0.35))))) return []
    const score = hits.reduce((sum, [title, key, body], i) => {
      const tf = title * 3 + key * 2 + body / (0.35 + 0.65 * length / average)
      const df = frequencies.get(terms[i])
      return sum + Math.log1p((docs.length - df + 0.5) / (df + 0.5)) * (2.2 * tf) / (1.2 + tf)
    }, 0) + (exact ? 3 : 0) + 0.05 / (1 + Math.max(0, now - Number(atom.lastUsedAt || atom.createdAt || now)) / 86400000)
    return [{ atom, score }]
  }).sort((a, b) => b.score - a.score || String(a.atom.id).localeCompare(String(b.atom.id)))
    .slice(0, Math.min(8, Math.max(1, Math.trunc(limit) || 4)))
}
