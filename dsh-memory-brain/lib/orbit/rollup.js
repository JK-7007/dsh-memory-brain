/** 只在同一颗星内整理：日记 → 回忆（7 天）→ 记忆（30 天）。 */
import { createHash } from 'node:crypto'
import * as P from './params.js'
import { listAtoms, rollupSourceRevision, upsertAtom } from './store.js'
import { scopeOfAtom, SCOPE_SELF, SCOPE_HER } from './scope.js'

const DAY = 86400000
const ROLLUP_ORIGIN = 'scoped-rollup-v2'

function dayKey(ts) {
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function head(text, n = 90) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n)
}

function byAge(a, b) {
  return (a.createdAt - b.createdAt) || a.id.localeCompare(b.id)
}

/** 日记 → 回忆：按 scope 和周一分桶，来源 ID 不变时不重复刷新。 */
export function rollupDiaries(now = Date.now()) {
  const atoms = listAtoms()
  const previous = new Map(atoms.filter((atom) => atom.kind === 'recap').map((atom) => [atom.id, atom]))
  const weeks = new Map()
  for (const atom of atoms) {
    if (atom.kind !== 'diary' || atom.forgotten || now - atom.createdAt <= 7 * DAY) continue
    const scope = scopeOfAtom(atom)
    // A scope-wide QQ aggregate cannot prove which chat can read its inputs.
    if (scope !== SCOPE_SELF) continue
    const monday = new Date(atom.createdAt)
    monday.setHours(0, 0, 0, 0)
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
    const week = dayKey(monday.getTime())
    const id = `recap:${scope}:${week}`
    if (!weeks.has(id)) weeks.set(id, { scope, week, bucket: [] })
    weeks.get(id).bucket.push(atom)
  }

  let made = 0
  for (const [id, { scope, week, bucket }] of weeks) {
    bucket.sort(byAge)
    const from = bucket.map((atom) => atom.id)
    const revisions = bucket.map(rollupSourceRevision)
    const existing = previous.get(id)
    if (existing?.editedAt || (JSON.stringify(existing?.source?.from) === JSON.stringify(from)
      && JSON.stringify(existing?.source?.revisions) === JSON.stringify(revisions))) continue
    const lines = bucket.map((atom) => '· ' + head(atom.title, 24) + '：' + head(atom.text, 80))
    upsertAtom({
      id,
      kind: 'recap',
      scope,
      title: week + ' 那一周的回忆',
      text: lines.join('\n'),
      gist: head(lines.join(' '), P.GIST_CHARS),
      importance: 0.62,
      createdAt: now,
      lastUsedAt: now,
      uses: 1,
      source: { origin: ROLLUP_ORIGIN, week, from, revisions },
    })
    made += 1
  }
  return { ok: true, recaps: made }
}

/** 回忆 → 记忆：满 30 天后在各自的星内分组，靠新版 provenance 去重。 */
export function rollupRecaps(now = Date.now()) {
  const atoms = listAtoms()
  const covered = new Map([[SCOPE_SELF, new Set()], [SCOPE_HER, new Set()]])
  for (const atom of atoms) {
    if (atom.kind !== 'knowledge' || atom.source?.origin !== ROLLUP_ORIGIN || !Array.isArray(atom.source.from)) continue
    const ids = covered.get(atom.scope)
    if (ids) for (const id of atom.source.from) ids.add(id)
  }

  let made = 0
  for (const [scope, ids] of covered) {
    // QQ recap provenance was historically scope-wide. Do not copy it into a new shared atom.
    if (scope === SCOPE_HER) continue
    const ready = atoms.filter((atom) => atom.kind === 'recap' && atom.scope === scope && !atom.forgotten
      && atom.source?.origin === ROLLUP_ORIGIN && now - atom.createdAt > 30 * DAY && !ids.has(atom.id)).sort(byAge)
    for (let i = 0; i + 1 < ready.length; i += 4) {
      const group = ready.slice(i, i + 4)
      const from = group.map((atom) => atom.id)
      const revisions = group.map(rollupSourceRevision)
      const first = group[0]
      const last = group[group.length - 1]
      const title = dayKey(first.createdAt).slice(5) + ' ~ ' + dayKey(last.createdAt).slice(5) + ' 的总结'
      const text = group.map((atom) => '· ' + head(atom.title, 20) + '：' + head(atom.text, 120)).join('\n')
      const hash = createHash('sha256').update(JSON.stringify([from, revisions])).digest('hex').slice(0, 24)
      upsertAtom({
        id: `know:${scope}:${hash}`,
        kind: 'knowledge',
        scope,
        title,
        text,
        gist: head(text, P.GIST_CHARS),
        importance: 0.7,
        createdAt: now,
        lastUsedAt: now,
        uses: 1,
        source: { origin: ROLLUP_ORIGIN, from, revisions },
      })
      made += 1
    }
  }
  return { ok: true, memories: made }
}

/** 保持旧响应字段；星际自动交换已停用。 */
export function rollupAll(now = Date.now()) {
  const diaries = rollupDiaries(now)
  const recaps = rollupRecaps(now)
  return { ok: true, recaps: diaries.recaps, memories: recaps.memories, exchanged: 0 }
}
