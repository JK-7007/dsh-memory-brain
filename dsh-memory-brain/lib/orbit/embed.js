/**
 * 轻量本地「嵌入」：把一句话变成稀疏向量，用余弦比语义相近程度。
 *
 * 不依赖任何外部服务（本机没有 embedding 端点），也不联网：
 *   - 中文：连续的二字组（bigram），外加整串的三字组权重更高一点
 *   - 英文/数字：按词切，词干用简单截断
 * 相似度只用来回答一个问题：「这次说的话，和哪条旧记忆是同一件事？」
 * 所以只需要相对排序稳定，不需要绝对精度。
 */

import { scopeOfAtom } from './scope.js'

const STOP = new Set([
  '的', '了', '是', '我', '你', '他', '她', '它', '们', '在', '有', '和', '就', '都', '也',
  '不', '没', '很', '还', '要', '会', '把', '被', '给', '让', '着', '过', '说', '吗', '呢',
  '吧', '啊', '呀', '哦', '嗯', '这', '那', '个', '上', '下', '里', '来', '去', '好', '对',
])

function isCjk(ch) {
  const code = ch.codePointAt(0)
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
}

/** 切成可比较的碎片 */
export function tokenize(text) {
  const raw = String(text || '').toLowerCase()
  const tokens = new Map() // token -> 次数
  const bump = (key, weight) => {
    if (!key || STOP.has(key)) return
    tokens.set(key, (tokens.get(key) || 0) + weight)
  }

  // 英文/数字词
  for (const word of raw.match(/[a-z0-9_]{2,}/g) || []) {
    bump(word.length > 6 ? word.slice(0, 6) : word, 1)
  }

  // 中文：逐段取二字组
  const segments = raw.match(/[\u3400-\u9fff]+/g) || []
  for (const seg of segments) {
    for (let i = 0; i < seg.length - 1; i += 1) {
      const pair = seg.slice(i, i + 2)
      if (isCjk(pair[0]) && isCjk(pair[1])) bump(pair, 1)
    }
    // 三字组再加一点权重，长词的辨识度更高
    for (let i = 0; i < seg.length - 2; i += 1) bump(seg.slice(i, i + 3), 0.6)
  }
  return tokens
}

/** 稀疏向量：[{key, weight}]，weight 用次线性缩放压一下高频 */
export function vectorize(text) {
  const counts = tokenize(text)
  const vector = []
  for (const [key, count] of counts) {
    vector.push({ key, weight: 1 + Math.log(1 + count) })
  }
  return vector
}

/**
 * 查询覆盖率：query 的权重有多少落在这段文字里。
 * 比余弦更适合「只提了一个词」的短查询——余弦会因为文长而被稀释。
 */
export function coverage(probe, doc) {
  if (!probe || !doc || !probe.length || !doc.length) return 0
  const index = new Map()
  for (const item of doc) index.set(item.key, item.weight)
  let dot = 0
  let norm = 0
  for (const item of probe) {
    norm += item.weight * item.weight
    const hit = index.get(item.key)
    if (hit) dot += item.weight * hit
  }
  if (!norm || !dot) return 0
  return Math.min(1, dot / norm)
}

/** 综合分：覆盖率为主（短查询友好），余弦兜底（长文本细排） */
export function relevance(probe, doc) {
  return 0.65 * coverage(probe, doc) + 0.35 * cosine(probe, doc)
}

/** 余弦相似度 */
export function cosine(a, b) {
  if (!a || !b || !a.length || !b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (const item of a) na += item.weight * item.weight
  for (const item of b) nb += item.weight * item.weight
  const small = a.length <= b.length ? a : b
  const large = small === a ? b : a
  const index = new Map()
  for (const item of large) index.set(item.key, item.weight)
  for (const item of small) {
    const hit = index.get(item.key)
    if (hit) dot += item.weight * hit
  }
  if (!dot) return 0
  return dot / Math.sqrt(na * nb)
}

/** 直接比较两段文字 */
export function similarity(textA, textB) {
  return cosine(vectorize(textA), vectorize(textB))
}

/**
 * 在这堆原子（atom）里找出和 `text` 语义最像的几条。
 * 只比对标题 + 正文前 400 字，够用且快。
 */
export function findEchoes(text, atoms, options = {}) {
  const threshold = options.threshold ?? 0.3
  const limit = options.limit ?? 3
  const scope = options.scope
  const pool = (atoms || []).filter((atom) => {
    if (!atom || atom.forgotten) return false
    if (scope && scopeOfAtom(atom) !== scope) return false
    return true
  })
  const probe = vectorize(text)
  if (!probe.length || !pool.length) return []

  // 文档频率：越少见的词越说明「说的是同一件事」，这一步比纯词频关键
  const docs = pool.map((atom) => vectorize(
    String(atom.title || '') + '\n' + String(atom.raw || atom.text || atom.gist || '').slice(0, 400)
  ))
  const df = new Map()
  for (const vec of docs) {
    for (const key of new Set(vec.map((item) => item.key))) df.set(key, (df.get(key) || 0) + 1)
  }
  const idf = (key) => Math.log((pool.length + 1) / (1 + (df.get(key) || 0))) + 0.2

  const probeMap = new Map()
  const dfCap = Math.max(2, Math.round(pool.length * 0.08))
  for (const item of probe) {
    // 「今天」「什么」这类到处都有的词不算证据：只有当它足够少见时才算一条「提到」
    if ((df.get(item.key) || 0) > dfCap) continue
    probeMap.set(item.key, item.weight)
  }
  if (!probeMap.size) return []

  // BM25：少见词权重高、长文档不占便宜，正好适合「只提了一个词」的短查询
  const k1 = 1.2
  const b = 0.75
  const lens = docs.map((vec) => vec.reduce((sum, item) => sum + item.weight, 0))
  const avgLen = lens.reduce((a, c) => a + c, 0) / Math.max(1, lens.length)

  const scored = []
  for (let i = 0; i < pool.length; i += 1) {
    const vec = docs[i]
    let raw = 0
    for (const item of vec) {
      const qw = probeMap.get(item.key)
      if (!qw) continue
      const f = item.weight
      const denom = f + k1 * (1 - b + (b * lens[i]) / Math.max(1, avgLen))
      raw += idf(item.key) * ((f * (k1 + 1)) / denom) * qw
    }
    if (raw > 0) scored.push({ atom: pool[i], score: raw })
  }
  scored.sort((a, b2) => b2.score - a.score)
  if (!scored.length) return []
  const top = scored[0].score
  return scored
    .filter((item) => item.score >= Math.max(1.2, top * 0.55))
    .slice(0, limit)
}
