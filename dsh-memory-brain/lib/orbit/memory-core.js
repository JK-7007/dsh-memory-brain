// Memory Core: one projection, one budget, one dependency-checked paragraph.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { listAtoms, getAtom } from './store.js'
import { modelMemory } from './model-memory.js'
import { visibleTo } from './scope.js'
import { memoryViewer } from './viewer.js'
import { chatKeyOfSession } from './chat-map.js'
import { dayKeyOf, dayStart, digestLine, stripDrafts, worth, sessionParagraph } from './digest.js'
import { readTrace } from './trace.js'
import { clearSearchCache, searchStats } from './recall-search.js'

export const MODES = { minimal: 300, saver: 800, balanced: 1600, deep: 3200 }
const choices = ['auto', ...Object.keys(MODES), 'custom']
const validBudget = n => Number.isInteger(n) && n >= 300 && n <= 3200
// Local linked packages are outside the Desktop ASAR. Use the host's copy of
// Schemastery rather than importing a second Cordis/volatile implementation.
function hostSchema() {
  const roots = [import.meta.url, process.env.DSH_INSTALL_DIR && join(process.env.DSH_INSTALL_DIR, 'package.json'),
    process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'), process.argv[1]]
  for (const root of roots) {
    if (!root || !(root === import.meta.url || isAbsolute(root))) continue
    try { return createRequire(root)('@deepseek-ai/schemastery') } catch {}
  }
}
const S = hostSchema()
export const coreConfig = S && S.object({
  memoryMode: S.union(choices.map(v => S.const(v))).default('auto').volatile(),
  memoryBudget: S.number().min(300).max(3200).step(1).default(1600).volatile(),
  // 星图视图与绑定属于部署配置，不做成网页可改的字段。
  atlasMode: S.union([S.const('desktop'), S.const('dual')]).default('desktop'),
  atlasChatKey: S.string().default(''),
  atlasDesktopName: S.string().default(''),
  atlasQQName: S.string().default(''),
})

// Quarter-token units: approximation for budget decisions, not a billing meter.
export function estimate(text) {
  let units = 0
  for (const ch of String(text || '')) units += ch.codePointAt(0) > 65535 ? 8 : ch.charCodeAt(0) > 127 ? 4 : 1
  return Math.ceil(units / 4)
}
function clip(text, max) {
  const clean = stripDrafts(text)
  return clean.length <= max ? clean : clean.slice(0, max).toWellFormed() + '…'
}
export function effectiveBudget({ mode, budget }, input, windowSize) {
  if (mode !== 'auto') return MODES[mode] || budget
  if (!(input > 0 && windowSize > 0)) return budget
  const fill = input / windowSize
  return Math.min(budget, fill >= 0.88 ? 300 : fill >= 0.70 ? 800 : 3200)
}

const hot = a => a.pin || a.kind === 'persona' || a.kind === 'person'
const recent = (a, b) => b.createdAt - a.createdAt || String(a.id).localeCompare(String(b.id))
const priority = (a, b) => Number(b.kind === 'person') - Number(a.kind === 'person') || b.importance - a.importance || recent(a, b)
const fallback = '【记忆星图】历史仅供参考。细节用 memory_recall，按日用 memory_days；人物印象用 memory_person_note，日记用 memory_diary。'
const roundId = key => createHash('sha256').update(key).digest('hex').slice(0, 20)
const headings = { hot: '【常驻 · 人物与偏好】', today: '【今天 · 近期记录】', history: '【前三个自然日 · 摘要】' }

export function packMemory(atoms, now, budget, track = () => {}) {
  const start = dayStart(dayKeyOf(now)), first = new Date(start)
  first.setDate(first.getDate() - 3)
  const groups = { hot: [], today: [], history: [] }
  for (const a of atoms) {
    if (hot(a)) groups.hot.push(a)
    else if (a.createdAt >= first.getTime() && a.createdAt <= now && (worth(a) || a.kind === 'document')) {
      groups[a.createdAt >= start ? 'today' : 'history'].push(a)
    }
  }
  groups.hot.sort(priority)
  groups.today.sort(recent)
  groups.history.sort((a,b) => Number(b.kind === 'promise') - Number(a.kind === 'promise') || recent(a,b))
  const ids = new Set(), bodies = new Set(), items = [], parts = { hint: estimate(fallback) }
  let text = fallback, duplicates = 0, person = false
  for (const [section, list] of Object.entries(groups)) {
    const pinned = section === 'hot'
    let rows = 0, chunk = ''
    const before = estimate(text)
    for (const a of list) {
      if (rows >= (pinned ? 10 : section === 'today' ? 10 : 30) || budget - estimate(text) < 14) break
      if (!a.id || ids.has(a.id) || (a.kind === 'person' && person)) { duplicates++; continue }
      const body = a.kind === 'person' ? a.impression || a.gist || a.text : a.gist || a.text || a.title
      const identity = stripDrafts(a.kind === 'episode' ? a.text || body : body).normalize('NFKC').trim()
      if (!identity) continue
      if (bodies.has(identity)) { duplicates++; continue }
      let line
      if (pinned) {
        const label = a.kind === 'person' ? clip(a.title || '主人', 18) + '：' : ''
        line = '- ' + label + clip(body, budget <= 300 ? 108 : 220).replace(/^[-*·]\s*/, '')
      } else {
        const date = section === 'history' ? dayKeyOf(a.createdAt).slice(5) + ' ' : ''
        const detail = budget <= 800 ? 40 : 70
        const summary = a.kind === 'document' ? '文档：' + clip(a.title || body, detail) : digestLine(a, detail).replace(/^- /, '')
        line = '- ' + date + summary.toWellFormed()
      }
      const addition = (rows ? '' : '\n' + headings[section]) + '\n' + line
      if (estimate(text + addition) > budget) continue
      // Leave room for prior days, without reserving space when they are empty.
      if (section === 'today' && rows && groups.history.length && estimate(chunk + addition) > budget * 0.38) break
      if (pinned && rows && estimate(chunk + addition) > Math.min(900, budget * 0.6)) continue
      if (a.kind === 'person') person = true
      ids.add(a.id); bodies.add(identity); track(a)
      items.push({ id: a.id, section, tokens: estimate(line) })
      text += addition; chunk += addition; rows++
    }
    parts[section] = estimate(text) - before
  }
  return { text, items, parts, duplicates, tokens: estimate(text), budget }
}

export function recallExcerpt(atom, query, cap) {
  const body = stripDrafts(atom.text || atom.gist || atom.impression)
  if (body.length <= cap) return body
  const index = body.toLowerCase().indexOf(query.trim().toLowerCase())
  const from = Math.min(body.length - cap, Math.max(0, index - Math.floor(cap / 3)))
  return (from ? '…' : '') + body.slice(from, from + cap).toWellFormed() + (from + cap < body.length ? '…' : '')
}

const field = value => value?.get?.() ?? value
const bound = (map, key, value, max = 80) => {
  map.delete(key); map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value)
  return value
}
const desktop = { scope: 'self', chatKey: '' }
const projection = (id, now) => {
  const raw = getAtom(id)
  return raw && visibleTo(raw, desktop) ? modelMemory(raw, now) : null
}
const label = a => clip(a.title || a.gist || a.text || a.kind, 52)
export function createMemoryCore(ctx, config = {}) {
  const sessions = new Map(), frames = new Map()
  const searches = { calls: 0, found: 0, lastMs: null, totalMs: 0 }
  const settings = () => {
    const mode = field(config.memoryMode), budget = field(config.memoryBudget)
    return { mode: choices.includes(mode) ? mode : 'auto', budget: validBudget(budget) ? budget : 1600 }
  }
  const state = sid => bound(sessions, sid, sessions.get(sid) || { trend: [], input: null, key: null, window: null })
  function limitFor(session) {
    const s = state(session.id)
    try {
      const size = session.requestContext?.()?.contextWindow
      if (Number.isFinite(size) && size > 0) s.window = size
    } catch {}
    return effectiveBudget(settings(), s.input, s.window)
  }
  function paragraph(session) {
    const viewer = memoryViewer(session)
    if (!viewer) return ''
    const budget = limitFor(session), { mode } = settings()
    const key = 'core016:' + viewer.scope + ':' + viewer.chatKey + ':' + mode + ':' + budget
    const json = sessionParagraph(key, session.id, (track, now) => {
      const start = new Date(dayStart(dayKeyOf(now))); start.setDate(start.getDate() - 3)
      const projected = listAtoms().filter(a => visibleTo(a, viewer) && (hot(a) || a.createdAt >= +start))
        .map(a => modelMemory(a, now)).filter(Boolean)
      return JSON.stringify(packMemory(projected, now, budget, track))
    }, viewer, {scope:viewer.scope})
    if (!json) return ''
    const { text, ...record } = JSON.parse(json)
    if (typeof text !== 'string' || record.budget !== budget || estimate(text) > budget) return ''
    const s = state(session.id)
    s.plan = { ...record, mode }
    const frame = frames.get(s.key)
    if (frame) frame.plan = s.plan
    return text
  }
  function begin(sid, key) {
    if (!key || chatKeyOfSession(sid)) return
    const s = state(sid)
    s.key = key
    bound(frames, key, { sid, plan: s.plan || null, usage: null }, 40)
  }
  function usage(sid, value, at) {
    const s = sessions.get(sid), frame = s && frames.get(s.key)
    if (!frame || !value) return
    const input = value.inputTokens ?? value.input_tokens ?? value.promptTokens ?? value.prompt_tokens
    const output = value.outputTokens ?? value.output_tokens ?? value.completion_tokens
    if (!Number.isFinite(input) || input < 0) return
    s.input = input
    frame.usage = { at, input, output: Number.isFinite(output) && output >= 0 ? output : null }
    s.trend = [...s.trend.slice(-15), input]
  }
  function measured(sid, elapsed, result) {
    if (chatKeyOfSession(sid)) return
    searches.calls++; searches.found += Number(result.length > 0)
    searches.lastMs = Math.round(elapsed * 100) / 100; searches.totalMs += elapsed
    const frame = frames.get(sessions.get(sid)?.key)
    if (frame) frame.queried = true
  }
  function snapshot(detail = false, trace = false) {
    const now = Date.now(), today = dayStart(dayKeyOf(now))
    const recent = readTrace('self', { limit: 1, origin: 'desktop' })
    const event = recent.events[0]
    const frame = event && frames.get(event.key), s = frame && sessions.get(frame.sid)
    const rows = listAtoms().filter(a => visibleTo(a, desktop) && !a.forgotten)
    const hits = (event?.ids || []).flatMap(id => {
      const a = projection(id, now)
      return a ? [{ id, count: recent.counts[id] || 0, ...(detail && { label: label(a), excerpt: clip(a.text || a.gist, 130) }) }] : []
    })
    const plan = frame?.plan
    const result = {
      ok: true, version: '0.1.7', settings: settings(), total: rows.length,
      atlasMode: field(config.atlasMode) === 'dual' ? 'dual' : 'desktop',
      today: rows.filter(a => a.createdAt >= today && a.createdAt <= now).length,
      writable: !!(ctx.fiber?.entry && ctx.get?.('configEditor') && coreConfig),
      round: event ? { key: roundId(event.key), at: event.at, ended: !!event.endedAt, replied: !!event.repliedAt,
        source: event.source, queried: !!frame?.queried, hits } : null,
      plan: plan ? { tokens: plan.tokens, mode: plan.mode, budget: plan.budget } : null,
    }
    // Keep the existing map animation (including bridge receipts) on the same
    // refresh. Never expose a chat key or a session id to the console.
    if (trace) {
      const { events, counts } = readTrace('self', { limit: 1 })
      const last = events[0]
      const ids = last ? last.ids.filter(id => projection(id, now)) : []
      result.trace = last ? { key: roundId(last.key), origin: last.origin, source: last.source,
        replied: !!last.repliedAt, pending: !last.endedAt && last.source === 'none' &&
          !frames.get(last.key)?.queried, ids, counts: Object.fromEntries(ids.map(id => [id, counts[id] ?? 0])) } : null
    }
    if (detail) {
      Object.assign(result, { usage: frame?.usage || null, trend: s?.trend || [], window: s?.window || null,
        search: { calls: searches.calls, found: searches.found, lastMs: searches.lastMs,
          meanMs: searches.calls ? +(searches.totalMs / searches.calls).toFixed(2) : null, ...searchStats() } })
      if (plan) Object.assign(result.plan, { parts: plan.parts, duplicates: plan.duplicates,
        items: plan.items.flatMap(item => {
          const a = projection(item.id, now)
          return a ? [{ ...item, label: label(a) }] : []
        }) })
    }
    return result
  }
  async function change(input) {
    const error = code => ({ ok: false, error: code })
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['action','mode','budget'].includes(k))) return error('invalid')
    if (input.action === 'clear' && Object.keys(input).length === 1) {
      clearSearchCache()
      return { ok: true, ...searchStats() }
    }
    if (input.action !== 'set' || !choices.includes(input.mode) || ('budget' in input && !validBudget(input.budget))) return error('invalid')
    const budget = input.budget ?? MODES[input.mode] ?? (input.mode === 'auto' ? 1600 : null)
    if (!validBudget(budget) || (MODES[input.mode] && MODES[input.mode] !== budget)) return error('invalid')
    const entry = ctx.fiber?.entry, editor = ctx.get?.('configEditor')
    if (!entry || !editor || !coreConfig) return error('readOnly')
    try {
      await editor.edit(entry, current => ({ ...current, memoryMode: input.mode, memoryBudget: budget }))
      const saved = settings()
      return saved.mode === input.mode && saved.budget === budget ? { ok: true, settings: saved } : error('notApplied')
    } catch { return error('saveFailed') }
  }
  return { settings, limitFor, paragraph, begin, usage, measured, snapshot, change,
    dispose() { sessions.clear(); frames.clear(); clearSearchCache() } }
}
