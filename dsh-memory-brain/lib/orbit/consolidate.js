// Daily diary publishing. The two Markdown destinations acknowledge each source ID independently.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { listAtoms, ROOT, withStoreFileLock } from './store.js'
import { visibleTo, isChatKey, SCOPE_HER } from './scope.js'
import { exportDir } from './portable.js'

const STATE = join(ROOT, 'consolidated.json')
const stamp = (time) => {
  const d = new Date(time)
  const pad = (n) => String(n).padStart(2, '0')
  return { day: `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`, hm: `${pad(d.getHours())}:${pad(d.getMinutes())}` }
}
function loadState() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}
function atomicWrite(path, text) {
  const temp = `${path}.${randomUUID()}.tmp`
  try { writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx' }); renameSync(temp, path) }
  finally { try { unlinkSync(temp) } catch {} }
}
function oneLine(value, limit) {
  const text = String(value ?? '').replace(/^\s*(\d{1,2}\s*月\s*\d{1,2}\s*日[。.，,\s]*)+/, '')
    .replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim()
  return text.length > limit ? text.slice(0, limit) + '…' : text
}
function insertDay(text, day, lines) {
  const sections = [...text.matchAll(/^## (\d{4}-\d{2}-\d{2})\s*$/gm)]
  const index = sections.findIndex((match) => match[1] === day)
  if (index < 0) return text.trimEnd() + `\n\n## ${day}\n\n${lines.join('\n')}\n`
  const end = sections[index + 1]?.index ?? text.length
  return text.slice(0, end).trimEnd() + '\n' + lines.join('\n') + '\n\n' + text.slice(end)
}
function rowsOf(diary) {
  const { day, hm: createdHm } = stamp(diary.createdAt)
  const hm = String(diary.title ?? '').match(/(\d{1,2}:\d{2})/)?.[1] || createdHm
  const full = `${day} ${hm}`
  const marker = `<!-- memory-brain:diary:${createHash('sha256').update(diary.id).digest('hex')} -->`
  const body = diary.text ?? diary.gist
  if (!oneLine(body, 120)) return null
  return { day, marker, timeline: `- ${hm} 她（日记）：${oneLine(body, 120)}`, long: `- ${full} · ${oneLine(body, 160)}\n  <sub>${full} ｜ bot_personal:daily_diary ｜ bot_personal、bot_daily_diary、subjective、日记整理</sub>` }
}
function publish(path, rows, kind) {
  if (!existsSync(path)) return { written: 0, unavailable: true }
  const before = readFileSync(path, 'utf8')
  const pending = rows.filter((row) => !before.includes(row.marker))
  if (!pending.length) return { written: 0, unavailable: false }
  let text = before
  if (kind === 'timeline') {
    const byDay = new Map()
    for (const row of pending) {
      if (!byDay.has(row.day)) byDay.set(row.day, [])
      byDay.get(row.day).push(`${row.timeline} ${row.marker}`)
    }
    for (const [day, lines] of byDay) text = insertDay(text, day, lines)
    text = text.replace(/共\s*(\d+)\s*条/, (_, count) => `共 ${Number(count) + pending.length} 条`)
  } else {
    const entries = pending.map((row) => `${row.long} ${row.marker}`).join('\n') + '\n\n'
    const anchor = '## 她的生活碎片'
    text = text.replace(/## 她的日记（(\d+) 条）/, (_, count) => `## 她的日记（${Number(count) + pending.length} 条）`)
    text = text.includes(anchor) ? text.replace(anchor, () => entries + anchor) : text.trimEnd() + '\n\n' + entries
  }
  atomicWrite(path, text)
  return { written: pending.length, unavailable: false }
}
export function consolidateDay({ now = Date.now(), cutoff = now } = {}) {
  const day = stamp(now).day
  const DIR = exportDir()
  if (!DIR) return { ok: false, skipped: 'no-export-dir', day, diaries: 0, episodes: 0 }
  const chatKey = process.env.MEMORY_BRAIN_EXPORT_CHAT_KEY
  if (!isChatKey(chatKey)) return { ok:false, skipped:'no-export-chat', day, diaries:0, episodes:0 }
  const viewer = {scope:SCOPE_HER, chatKey}
  const binding = createHash('sha256').update(JSON.stringify([DIR,chatKey])).digest('hex')
  const timelinePath = join(DIR, '时间线.md')
  if (!existsSync(timelinePath)) return { ok: false, skipped: 'no-memory-dir', day, diaries: 0, episodes: 0 }
  return withStoreFileLock(STATE + '.lock', () => {
    const state = loadState()
    // Never append another chat to an existing pair of export files. A prior
    // legacy checkpoint without provenance needs a separate offline review.
    if (Object.keys(state).length && state.binding !== binding) {
      return { ok:false, skipped:'export-binding-conflict', day, diaries:0, episodes:0 }
    }
    state.binding = binding
    const atoms = listAtoms().filter((atom) => visibleTo(atom,viewer))
    const diaries = atoms.filter((a) => a.kind === 'diary' && Number(a.createdAt) > 0)
    if (state.version !== 2) {
      // Preserve legacy output at upgrade. Snapshot current IDs, not a permanent date filter:
      // a distinct diary imported later can be picked up even if its creation date is old.
      const legacyAt = Number(state.lastAt) || now - 3 * 86400000
      const legacyIds = new Set(Array.isArray(state.done) ? state.done.map(String) : [])
      for (const diary of diaries) if (diary.createdAt <= legacyAt) legacyIds.add(diary.id)
      state.version = 2
      state.legacyIds = [...legacyIds]
      atomicWrite(STATE, JSON.stringify(state))
    }
    if (!Array.isArray(state.legacyIds)) throw new Error('invalid consolidation checkpoint')
    const baseline = new Set(state.legacyIds)
    const rows = diaries.filter((a) => !baseline.has(a.id) && a.createdAt <= cutoff)
      .sort((a,b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(rowsOf).filter(Boolean)
    const timeline = publish(timelinePath, rows, 'timeline')
    const long = publish(join(DIR, '长期记忆.md'), rows, 'long')
    if (long.unavailable && rows.length) {
      return { ok: false, day, diaries: timeline.written, episodes: 0, timeline, long, skipped: 'long-term-unavailable' }
    }
    const episodes = atoms.filter((a) => a.kind === 'episode' && a.createdAt > Number(state.lastAt || 0) && a.createdAt <= cutoff).length
    atomicWrite(STATE, JSON.stringify({ ...state, lastAt: Math.max(Number(state.lastAt) || 0, cutoff), lastDay: day }))
    return { ok: true, day, diaries: Math.max(timeline.written,long.written), episodes, timeline, long, skipped: timeline.written || long.written ? '' : 'nothing-new' }
  }) ?? { ok: false, skipped: 'busy', day, diaries: 0, episodes: 0 }
}
