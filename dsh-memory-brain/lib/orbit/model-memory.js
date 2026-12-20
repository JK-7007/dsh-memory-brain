import { readableLevelOf, simplify, stateOf } from './engine.js'
import { chatKeyOfAtom, scopeOfAtom } from './scope.js'

/**
 * 面向模型的唯一保有率投影；原库及主人面板仍使用未投影记录。
 *
 * 旧日档案（age ≥ 130 天）默认不进模型视图：日常召回、快照注入、QQ 侧都看不到，
 * 只有旧日档案的显式入口传 `includeArchive: true` 才放行，而且放行的仍是降级投影。
 */
export function modelMemory(atom, now = Date.now(), { includeArchive = false } = {}) {
  if (!atom || atom.forgotten) return null
  const state = stateOf(atom, now)
  if (state.zone === 'dust') return null
  const archived = state.zone === 'archive'
  if (archived && !includeArchive) return null
  if (state.level >= 4 && !archived) return null
  // 可读等级直接取寿命模型的当前投影；档案放行时最低只到残影，永远不给回原文。
  const level = readableLevelOf(atom, now)
  const full = level === 0
  // 白名单而非对象展开：raw、来源、别名、附注等都可能另存原始内容。
  return {
    id: atom.id,
    kind: atom.kind,
    scope: scopeOfAtom(atom),
    // 第二维可见性：来源聊天（private:<uin> / group:<gid>）。桌面记录恒为 ''。
    chatKey: chatKeyOfAtom(atom),
    createdAt: state.createdAt,
    lastUsedAt: state.lastUsedAt,
    uses: state.uses,
    importance: state.importance,
    level,
    levelName: state.levelName,
    zone: state.zone,
    retention: state.retention,
    text: archived ? simplify(atom, level) : state.text,
    gist: full ? String(atom.gist ?? '') : state.text,
    title: full ? String(atom.title ?? '') : '',
    impression: full ? String(atom.impression ?? '') : '',
    keywords: full && Array.isArray(atom.keywords) ? atom.keywords.map(String) : [],
    pin: full ? String(atom.pin ?? '') : '',
  }
}
