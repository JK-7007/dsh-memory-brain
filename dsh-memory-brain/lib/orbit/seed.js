/**
 * 把「以前那套记忆系统」里的东西接进星图：
 *   - ~/.mnemon/runtime/memories.json  → 人格（target=user）/ 长期记忆（target=memory）
 *   - ~/.mnemon/documents/index.json   → 文档（语义记忆），正文在 ~/.mnemon/documents/active/*.md
 *   - ~/.dsh/soul-md/memory/{core,topics}.md → 人格核心
 *   - ~/.dsh/soul-md/personas/*        → 人格卡
 *
 * 只在库里没有这条 atom 时才导入（用文件 mtime 当「上次使用时间」），已有的一律不覆盖 —— 
 * 因为 uses / usage 是这套系统的资产，不能被一次重新扫描抹掉。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { upsertAtom, listAtoms } from './store.js'
import { cleanText, gistOf, keywordsOf, titleOf } from './text.js'
import * as P from './params.js'
import { importRoots, isPlainFilename } from './portable.js'
import { isChatKey, SINGLE_IDENTITY } from './scope.js'

let activeRoots = new Map()

function readJson(path) {
  try {
    if (!existsSync(path)) return null
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return Date.now()
  }
}

function readText(path, limit = P.MAX_TEXT) {
  try {
    if (!existsSync(path)) return ''
    return cleanText(readFileSync(path, 'utf8'), limit)
  } catch {
    return ''
  }
}

/** 重要度：越新、越常被引用的文档越重要（0..1） */
function importanceOf({ updatedAt, uses, archived }) {
  const ageDays = Math.max(0, (Date.now() - updatedAt) / P.DAY)
  const recency = Math.exp(-ageDays / 240)
  const weight = Math.min(1, 0.25 + recency * 0.55 + Math.min(0.2, (uses - 1) * 0.05))
  return Math.round((archived ? weight * 0.55 : weight) * 100) / 100
}

function docAtoms() {
  const mnemon = activeRoots.get('mnemon')
  if (!mnemon) return []
  const indexPath = join(mnemon, 'documents', 'index.json')
  const index = readJson(indexPath)
  const list = Array.isArray(index) ? index : index?.documents ?? index?.entries ?? []
  if (!Array.isArray(list)) return []

  const out = []
  for (const doc of list) {
    if (!doc?.id || !doc?.title) continue
    if (!isPlainFilename(doc.filename)) continue
    const activePath = join(mnemon, 'documents', 'active', doc.filename)
    const archivedPath = join(mnemon, 'documents', 'archived', doc.filename)
    const path = existsSync(activePath) ? activePath : archivedPath
    const body = readText(path)
    const updatedAt = Date.parse(doc.updatedAt ?? doc.createdAt ?? '') || mtimeOf(path)
    const archived = String(doc.status ?? 'active') !== 'active'
    out.push({
      id: 'doc:' + doc.id,
      kind: 'document',
      scope: 'self',
      title: String(doc.title).slice(0, 240),
      text: body || String(doc.description ?? ''),
      gist: gistOf(doc.description || body, P.GIST_CHARS),
      keywords: keywordsOf(`${doc.title} ${doc.description ?? ''} ${body.slice(0, 800)}`),
      createdAt: Date.parse(doc.createdAt ?? '') || updatedAt,
      lastUsedAt: updatedAt,
      uses: 1,
      importance: importanceOf({ updatedAt, uses: 1, archived }),
      source: {
        docId: doc.id,
        path,
        region: archived ? 'archive' : 'library',
        sessions: Array.isArray(doc.sessionIds) ? doc.sessionIds.slice(0, 4) : [],
        scope: 'self',
      },
    })
  }
  return out
}

function runtimeMemoryAtoms() {
  const mnemon = activeRoots.get('mnemon')
  if (!mnemon) return []
  const data = readJson(join(mnemon, 'runtime', 'memories.json'))
  const entries = Array.isArray(data?.entries) ? data.entries : []
  return entries.map((entry, index) => {
    const content = String(entry?.content ?? '')
    const updatedAt = Date.parse(entry?.updated_at ?? entry?.created_at ?? '') || Date.now()
    const persona = entry?.target === 'user'
    return {
      id: `mem:${persona ? 'persona' : 'memory'}:${index}:${hashish(content)}`,
      kind: persona ? 'persona' : 'memory',
      scope: 'self',
      title: titleOf(content, 70),
      text: content.slice(0, P.MAX_TEXT),
      gist: gistOf(content, P.GIST_CHARS),
      keywords: keywordsOf(content),
      createdAt: Date.parse(entry?.created_at ?? '') || updatedAt,
      lastUsedAt: updatedAt,
      uses: 2,
      importance: persona ? 0.85 : 0.6,
      // 「我这边」的人格条目打上 pin：它们是热记忆的唯一真源，不再依赖 USER.md 那份副本
      pin: persona ? 'hot' : '',
      source: { origin: 'mnemon/runtime', target: entry?.target ?? 'memory', scope: 'self' },
    }
  })
}

function soulAtoms() {
  const out = []
  const soul = activeRoots.get('soul-md')
  if (!soul) return out
  const memoryDir = join(soul, 'memory')
  const files = []
  if (existsSync(join(memoryDir, 'core.md'))) files.push(join(memoryDir, 'core.md'))
  const topicsDir = join(memoryDir, 'topics')
  if (existsSync(topicsDir)) {
    for (const name of readdirSync(topicsDir)) {
      if (name.endsWith('.md')) files.push(join(topicsDir, name))
    }
  }
  for (const file of files) {
    const body = readText(file)
    if (!body) continue
    const isCore = file.endsWith('core.md')
    out.push({
      id: 'soul:' + hashish(file),
      kind: isCore ? 'persona' : 'topic',
      scope: 'self',
      title: isCore ? '人格核心 · 常驻' : '人格话题 · ' + titleOf(body, 24),
      text: body,
      gist: gistOf(body, P.GIST_CHARS),
      keywords: keywordsOf(body),
      createdAt: mtimeOf(file),
      lastUsedAt: mtimeOf(file),
      uses: isCore ? 6 : 2,
      importance: isCore ? 1 : 0.7,
      source: { origin: 'soul-md', path: file, scope: 'self' },
    })
  }

  // global.md 是 soul-md 里真正的「长期约定/决策」日志，但它的文件名不是 core.md / topics/*，
  // 以前这里压根没认它 —— 结果 36KB 全在注入里，星图里搜不到。按二级标题切成一段一个原子。
  const globalPath = join(memoryDir, 'global.md')
  if (existsSync(globalPath)) {
    let whole = ''
    try {
      whole = readFileSync(globalPath, 'utf8')
    } catch {
      whole = ''
    }
    const chunks = whole.split(/\n(?=##\s)/)
    for (const chunk of chunks) {
      const body = chunk.trim()
      if (!body || body.length < 40) continue
      const heading = (body.match(/^##\s+(.+)$/m) || [])[1] || titleOf(body, 30)
      out.push({
        id: 'soul:global:' + hashish(heading),
        kind: 'knowledge',
        scope: 'self',
        title: '全局记忆 · ' + String(heading).slice(0, 60),
        text: cleanText(body, P.MAX_TEXT),
        gist: gistOf(body, P.GIST_CHARS),
        keywords: keywordsOf(body),
        createdAt: mtimeOf(globalPath),
        lastUsedAt: mtimeOf(globalPath),
        uses: 2,
        importance: 0.7,
        source: { origin: 'soul-md/global', path: globalPath, scope: 'self' },
      })
    }
  }

  const personasDir = join(soul, 'personas')
  if (existsSync(personasDir)) {
    for (const name of readdirSync(personasDir)) {
      const file = join(personasDir, name)
      const body = readText(file)
      if (!body) continue
      out.push({
        id: 'persona:' + hashish(name),
        kind: 'persona',
        scope: 'self',
        title: '人格卡 · ' + name.replace(/\.(md|json|txt)$/i, ''),
        text: body,
        gist: gistOf(body, P.GIST_CHARS),
        keywords: keywordsOf(body),
        createdAt: mtimeOf(file),
        lastUsedAt: mtimeOf(file),
        uses: 5,
        importance: 0.95,
        source: { origin: 'soul-md/personas', path: file, scope: 'self' },
      })
    }
  }
  return out
}

/**
 * 她的人格：QQ 那边的角色卡（roles/<角色>.md）。
 * 用户要能在「人格」里直接读到她的提示词，所以整篇收进来。
 */
function herRoleCardAtoms() {
  const root = activeRoots.get('bridge')
  if (!root) return []
  // A role card is chat-owned. Never infer its audience from the machine, the
  // current desktop session, or whichever chat happened to be active last.
  const chatKey = process.env.MEMORY_BRAIN_ROLE_CHAT_KEY
  if (!isChatKey(chatKey)) return []
  let role = String(process.env.MEMORY_BRAIN_BRIDGE_ROLE || SINGLE_IDENTITY).trim().replace(/\.md$/i, '')
  try {
    const current = readJson(join(root, 'state', 'current-role.json')) || {}
    if (current?.role) role = String(current.role).trim().replace(/\.md$/i, '')
  } catch {
    // 读不到就用默认角色名
  }
  if (!isPlainFilename(role) || role === '.md') return []
  const file = join(root, 'roles', role + '.md')
  const body = readText(file)
  if (!body) return []
  return [{
    id: 'persona:her:role:' + chatKey + ':' + hashish(role),
    kind: 'persona',
    scope: 'her',
    chatKey,
    title: role + ' · 角色卡（她的提示词）',
    text: body.slice(0, P.MAX_TEXT),
    gist: gistOf(body, P.GIST_CHARS),
    keywords: keywordsOf(body),
    createdAt: mtimeOf(file),
    lastUsedAt: mtimeOf(file),
    uses: 6,
    importance: 0.95,
    source: { origin: 'qq-bridge/roles', path: file, role, scope: 'her', chatKey },
  }]
}

function selfPersona(known) {
  return known.some((atom) => atom.kind === 'persona' && (atom.source?.scope === 'self'))
}

/** 确定性短哈希，用来生成稳定的 atom id */
export function hashish(text) {
  let hash = 2166136261
  const input = String(text)
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/** 默认人格核：没有 soul 数据时也不能让恒星是空的 */
function fallbackPersona(known) {
  if (known.some((atom) => atom.kind === 'persona')) return []
  return [
    {
      id: 'persona:core:default',
      kind: 'persona',
      title: '人格核心 · 常驻',
      text: '这里存放人设与性格喜好。当前还没有写入 soul-md 的人格卡，可以在人格设置里的 memory/core.md 写入。',
      gist: '这里存放人设与主人的性格喜好。',
      keywords: ['人格核心', '人设', '喜好'],
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      uses: 6,
      importance: 1,
      source: { origin: 'fallback', scope: 'self' },
    },
  ]
}

let lastSync = 0

/**
 * 同步旧记忆系统。force 时忽略 30 秒节流。
 * 返回 { documents, memories, personas, created } 计数。
 */
export function syncSeeds(force = false, options = {}) {
  const now = Date.now()
  if (!force && now - lastSync < 30000) return null
  activeRoots = importRoots(process.env, options)
  if (!activeRoots.size) {
    return Object.freeze({ skipped: 'import-disabled', created: 0, refreshed: 0, pinned: 0, documents: 0, memories: 0, personas: 0 })
  }
  lastSync = now

  const known = new Set(listAtoms().map((atom) => atom.id))
  const candidates = [...docAtoms(), ...runtimeMemoryAtoms(), ...soulAtoms(), ...herRoleCardAtoms()]
  let created = 0
  for (const atom of candidates) {
    if (known.has(atom.id)) continue
    if (upsertAtom(atom)) {
      known.add(atom.id)
      created += 1
    }
  }
  for (const atom of selfPersona(listAtoms()) ? [] : fallbackPersona(listAtoms())) {
    if (upsertAtom(atom)) created += 1
  }
  // 角色卡/人设这类「写在文件里的提示词」要跟着文件变：
  // 用户在 QQ 控制台改完 roles/<角色>.md，人格区里应当马上读到新的那份。
  // 文档不参与这条（合并之后以星图为准），手改过的（editedAt）也不覆盖。
  let refreshed = 0
  for (const atom of candidates) {
    if (atom.kind !== 'persona') continue
    const existing = listAtoms().find((item) => item.id === atom.id)
    if (!existing || existing.editedAt) continue
    if (String(existing.text || '') === String(atom.text || '')) continue
    const saved = upsertAtom({
      ...existing,
      title: atom.title || existing.title,
      text: atom.text,
      gist: atom.gist || existing.gist,
      keywords: atom.keywords?.length ? atom.keywords : existing.keywords,
      source: { ...(existing.source || {}), ...(atom.source || {}) },
    })
    if (saved) refreshed += 1
  }
  // 常驻标记回填：老库里没有 pin 字段，补上（只加不减，清掉要靠面板手动改）
  let pinned = 0
  for (const atom of candidates) {
    if (!atom.pin) continue
    const existing = listAtoms().find((item) => item.id === atom.id)
    if (!existing || existing.pin || existing.editedAt) continue
    if (upsertAtom({ ...existing, pin: atom.pin })) pinned += 1
  }
  // 老的人格原子没带归属：补成「我的」，不然分星时会被算到她那边
  for (const atom of listAtoms()) {
    if (atom.kind !== 'persona') continue
    if (atom.source?.scope === 'self' || atom.source?.scope === 'her') continue
    upsertAtom({ ...atom, source: { ...(atom.source || {}), scope: 'self' } })
  }

  return {
    created,
    refreshed,
    pinned,
    documents: candidates.filter((atom) => atom.kind === 'document').length,
    memories: candidates.filter((atom) => atom.kind === 'memory').length,
    personas: candidates.filter((atom) => atom.kind === 'persona').length,
  }
}
