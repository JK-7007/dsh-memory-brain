/**
 * 日记与记忆：这两类和人格一起住在恒星核心里，不参与漂移。
 *
 *   <工作区>/日记/YYYY-MM-DD.md   → 按 `## HH:MM` 切成一条条 diary 原子
 *   <工作区>/记忆/*.md            → 每篇一个 memory 原子（长期记忆、人物关系、时间线…）
 *
 * 仅使用显式的导入列表，默认空。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { upsertAtom, listAtoms } from './store.js'
import { cleanText, gistOf, keywordsOf, titleOf } from './text.js'
import { hashish } from './seed.js'
import { IMPORT_WORKSPACES } from './scope.js'

const DIARY_DIR = '日记'
const MEMORY_DIR = '记忆'

function safeDir(path) {
  try {
    return statSync(path).isDirectory() ? path : null
  } catch {
    return null
  }
}

function safeFiles(dir, suffix = '.md') {
  try {
    return readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith(suffix))
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

/** 把一天的日记按 `## HH:MM` 小标题切开；没有小标题就整篇一条 */
function splitSections(text) {
  const lines = String(text).split(/\r?\n/)
  const headDate = (text.match(/^#\s+(\d{4}-\d{2}-\d{2})/m) || [])[1] || ''
  const sections = []
  let current = null
  for (const line of lines) {
    if (/^#\s+/.test(line)) continue
    const stamp = line.match(/^##\s+(\d{1,2}:\d{2})/)
    if (stamp) {
      if (current) sections.push(current)
      current = { time: stamp[1].padStart(5, '0'), body: [] }
      continue
    }
    if (!current) {
      if (line.trim()) {
        current = { time: '', body: [line] }
      }
      continue
    }
    current.body.push(line)
  }
  if (current) sections.push(current)

  return sections
    .map((section) => ({ time: section.time, date: headDate, body: cleanText(section.body.join('\n'), 2000).trim() }))
    .filter((section) => section.body.length >= 8)
}

function diaryAtoms() {
  const out = []
  for (const { workspace, scope } of IMPORT_WORKSPACES) {
    const dir = safeDir(join(workspace, DIARY_DIR))
    if (!dir) continue
    for (const file of safeFiles(dir)) {
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      const fileDate = (String(file).split(/[\\/]/).pop() || '').replace(/\.md$/i, '')
      const sections = splitSections(text)
      sections.forEach((section, index) => {
        const date = section.date || fileDate
        const stamp = section.time ? date + ' ' + section.time : date
        const at = Date.parse(stamp.replace(' ', 'T') + ':00')
        const createdAt = Number.isFinite(at) ? at : Date.now()
        const title = (date.slice(5) || date) + (section.time ? ' · ' + section.time : '') + ' 日记'
        out.push({
          id: 'diary:' + hashish(workspace + '|' + file + '|' + index),
          kind: 'diary',
          scope,
          title,
          text: section.body,
          gist: gistOf(section.body),
          keywords: keywordsOf(section.body),
          createdAt,
          lastUsedAt: createdAt,
          uses: 2,
          importance: 0.72,
          source: { origin: 'diary', file, workspace },
        })
      })
    }
  }
  return out
}

/** 长文件只留头尾：索引在最前、最新记录在最后，中间的老内容不值得整段塞进星图 */
function longBody(text, limit = 3980) {
  const whole = cleanText(text, 200000)
  if (whole.length <= limit) return whole
  const head = Math.floor(limit * 0.35)
  const tail = limit - head - 6
  return whole.slice(0, head) + String.fromCharCode(10) + "……" + String.fromCharCode(10) + whole.slice(-tail)
}

function memoryAtoms() {
  const out = []
  for (const { workspace, scope } of IMPORT_WORKSPACES) {
    const dir = safeDir(join(workspace, MEMORY_DIR))
    if (!dir) continue
    for (const file of safeFiles(dir)) {
      if ((file.split(/[\\/]/).pop() || '').startsWith('00-')) continue
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      const body = longBody(text)
      if (body.length < 20) continue
      const name = (file.split(/[\\/]/).pop() || '').replace(/\.md$/i, '')
      let at = Date.now()
      try {
        at = statSync(file).mtimeMs
      } catch {}
      out.push({
        id: 'memo:' + hashish(workspace + '|' + file),
        kind: 'memory',
        scope,
        title: name,
        text: body,
        gist: gistOf(body),
        keywords: keywordsOf(body),
        createdAt: at,
        lastUsedAt: at,
        uses: 3,
        importance: 0.8,
        source: { origin: 'memory-file', file, workspace },
      })
    }
  }
  return out
}

let lastSync = 0

/**
 * 扫描日记 / 记忆文件，把新的收进库里。
 * 注意：已存在的 atom 不会被覆盖（用户可能在面板里改过）。
 */
export function syncDiary(force = false) {
  const now = Date.now()
  if (!force && now - lastSync < 30000) return null
  lastSync = now

  const known = new Set(listAtoms().map((atom) => atom.id))
  const candidates = [...diaryAtoms(), ...memoryAtoms()]
  let created = 0
  let diaries = 0
  let memories = 0

  for (const atom of candidates) {
    // 已存在的也覆盖一遍：日记和记忆文件才是源头，星图上不该留着旧正文
    const fresh = !known.has(atom.id)
    upsertAtom(atom)
    if (!fresh) continue
    known.add(atom.id)
    created += 1
    if (atom.kind === 'diary') diaries += 1
    else memories += 1
  }

  return { created, diaries, memories }
}

/** 新建一条日记（面板里写的那种），存进核心 */
export function addDiary(text, when = Date.now(), scope = 'self', chatKey = '', session = '') {
  if (!Number.isFinite(new Date(when).getTime())) return null
  const body = cleanText(text, 4000)
  if (body.length < 2) return null
  const date = new Date(when)
  const stamp =
    date.getFullYear() +
    '-' +
    String(date.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(date.getDate()).padStart(2, '0')
  const clock = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  return upsertAtom({
    id: 'diary:' + scope + ':' + hashish([chatKey,session,when,body].join('|')),
    kind: 'diary',
    scope, chatKey, session,
    title: stamp.slice(5) + ' · ' + clock + ' 日记',
    text: body,
    gist: gistOf(body),
    keywords: keywordsOf(body),
    createdAt: when,
    lastUsedAt: when,
    uses: 2,
    importance: 0.72,
    source: { origin: 'diary-manual', scope, chatKey, sessionId:session, originVersion:16, originScope:scope },
  })
}

/** 新建一条记忆（事实型，长期留着） */
export function addMemory(title, text, when = Date.now(), scope = 'self') {
  if (!Number.isFinite(new Date(when).getTime())) return null
  const body = cleanText(text, 4000)
  if (body.length < 2) return null
  return upsertAtom({
    id: 'memo:' + (scope === 'her' ? 'her:' : '') + hashish('manual|' + when + '|' + body.slice(0, 40)),
    kind: 'memory',
    scope,
    title: titleOf(title || body, 40) || '一条记忆',
    text: body,
    gist: gistOf(body),
    keywords: keywordsOf(body),
    createdAt: when,
    lastUsedAt: when,
    uses: 3,
    importance: 0.8,
    source: { origin: 'memory-manual' },
  })
}
