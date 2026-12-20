import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JOURNAL_DIR, getAtom, upsertAtom } from './store.js'

/**
 * 老对话的原话补录。
 *
 * 以前的 episode 只存了清洗过、截到 4000 字的正文；原话（raw）是后来才加的字段，
 * 所以历史记录里是空的。好在 journal/*.jsonl 里按轮次存着当时收发的内容
 * （每段最多 2000 字），足够把「原话」补回一个像样的版本。
 *
 * 只补缺的：已有 raw 且更长的条目不动，重复跑也不会越来越短。
 */
export function hydrateRawFromJournals({ limit = 5000 } = {}) {
  let files = []
  try {
    files = readdirSync(JOURNAL_DIR).filter((name) => name.endsWith('.jsonl'))
  } catch {
    return { ok: true, files: 0, patched: 0, skipped: 0 }
  }

  const buckets = new Map() // `${sessionId}|${turn}` -> { user: [], assistant: [] }
  for (const file of files) {
    const sessionId = file.replace(/\.jsonl$/, '')
    let text = ''
    try {
      text = readFileSync(join(JOURNAL_DIR, file), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let row = null
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (!row || (row.t !== 'user' && row.t !== 'assistant')) continue
      const turn = Number(row.turn)
      if (!Number.isFinite(turn)) continue
      const key = sessionId + '|' + turn
      const bucket = buckets.get(key) ?? { user: [], assistant: [] }
      const body = String(row.text ?? '').trim()
      if (body) bucket[row.t === 'user' ? 'user' : 'assistant'].push(body)
      buckets.set(key, bucket)
    }
  }

  let patched = 0
  let skipped = 0
  let seen = 0
  for (const [key, bucket] of buckets) {
    if (seen >= limit) break
    seen += 1
    const [sessionId, turnText] = key.split('|')
    const id = 'ep:' + sessionId + ':' + turnText
    const atom = getAtom(id)
    if (!atom) {
      skipped += 1
      continue
    }
    const raw = [
      bucket.user.length ? '主人说：' + bucket.user.join('\n') : '',
      bucket.assistant.length ? '我回答：' + bucket.assistant.join('\n') : '',
    ].filter(Boolean).join('\n\n')
    if (!raw) {
      skipped += 1
      continue
    }
    if (String(atom.raw ?? '').length >= raw.length) {
      skipped += 1
      continue
    }
    upsertAtom({ ...atom, raw })
    patched += 1
  }

  return { ok: true, files: files.length, turns: buckets.size, patched, skipped }
}
