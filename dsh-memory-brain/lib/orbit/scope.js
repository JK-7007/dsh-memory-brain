/** 显示名称与数据归属相互独立。未知来源只保留在库里，不据机器路径猜测。 */
import { statSync } from 'node:fs'
import { headerOrigin, runtimeOrigin, verifiedOrigin, originOfSession, sessionIdOfAtomId } from './session-origin.js'
import { sessionBinding, isChatKey, CHAT_KEY_RE } from './chat-map.js'
export { statSync, isChatKey, CHAT_KEY_RE }
export const SCOPE_SELF = 'self'
export const SCOPE_HER = 'her'
export const SINGLE_IDENTITY = process.env.MEMORY_BRAIN_DISPLAY_NAME?.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40) || '助手'
// 兼容旧署名；用户配置的标点只能作为字面量匹配，绝不参与权限判定。
export const SPEAKER_PATTERN = '(?:' + [...new Set([SINGLE_IDENTITY, '助手', '桌面助手', '聊天助手', '旧版助手', '我'])]
  .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'
export const IMPORT_WORKSPACES = Object.freeze([])
export function scopeOfImportWorkspace() { return null }
export function scopeOfWorkspace() { return null }
export function isHerWorkspace() { return false }
export function decodeWorkspace(name) {
  const text = String(name).replace(/^--|--$/g, '').replace(/~([0-9A-Fa-f]{2,6})/g, (_, hex) => String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16))))
  return text.replace(/^([A-Za-z])-/, '$1:\\').replace(/-/g, '\\')
}

function fromOrigin(origin, id) {
  const key = sessionBinding(id)
  if (origin === 'desktop' && key === '') return SCOPE_SELF
  if (origin === 'qq' && isChatKey(key)) return SCOPE_HER
  return null
}
export function scopeOfRuntimeSession(session) {
  const origin = runtimeOrigin(session)
  return origin ? fromOrigin(origin, session.id) : null
}
export function scopeOfHeader(id, header) {
  return id && header?.id === id ? fromOrigin(headerOrigin(header), id) : null
}
// 不遍历所有会话或根据目录名推测来源。仅按明确的 ID 读取相应会话头。
export function sessionScopeMap(ids = []) {
  const map = new Map()
  if (Array.isArray(ids)) for (const id of ids) {
    const scope = scopeOfSession(id)
    if (scope) map.set(id, scope)
  }
  return map
}
export function scopeOfSession(sessionId, fallback = null) {
  return fromOrigin(originOfSession(sessionId), sessionId) ?? fallback
}
export function chatKeyOfAtom(atom) {
  const a = atom?.chatKey, b = atom?.source?.chatKey
  if (a && b && a !== b) return ''
  return isChatKey(a || b) ? a || b : ''
}
export function scopeOfAtom(atom) {
  const s = atom?.scope, src = atom?.source
  if (s !== SCOPE_SELF && s !== SCOPE_HER) return null
  if (src?.scope != null && src.scope !== s) return null
  const fromId = sessionIdOfAtomId(atom.id)
  const sid = atom.session || src?.sessionId || fromId
  if ((src?.sessionId && src.sessionId !== sid) || (fromId && fromId !== sid)) return null
  if (sid && typeof sid !== 'string') return null
  if (src?.originVersion != null && (src.originVersion !== 16 || src.originScope !== s)) return null
  const bound = sid ? sessionBinding(sid) : ''
  if (bound === null) return null
  if (s === SCOPE_SELF) {
    if (atom.chatKey || src?.chatKey || bound || src?.inbound?.length || /^qq-bridge(?:\/|$)/.test(src?.origin || '')) return null
    // 015 的 QQ 采集曾误存 self + 空 chatKey。空映射不等于桌面凭据。
    if (sid && src?.originVersion !== 16 && verifiedOrigin(sid) !== 'desktop') return null
    if (!sid && (src?.origin === 'memory_note' || (atom.kind === 'episode' && src?.kind === 'episode'))) return null
    return s
  }
  const key = chatKeyOfAtom(atom)
  return key && (!bound || bound === key) ? s : null
}
// 旧环境变量保留兼容性，但不再允许放宽隔离。
export function chatIsolationMode() { return 'on' }
export function isChatScopedKind(atom) { return atom?.scope === SCOPE_HER }
export function visibleTo(atom, viewer) {
  if (!viewer || viewer.relaxed || viewer.ownerView || atom?.forgotten) return false
  const scope = scopeOfAtom(atom)
  if (!scope || viewer.scope !== scope) return false
  return scope === SCOPE_SELF ? !viewer.chatKey : isChatKey(viewer.chatKey) && viewer.chatKey === chatKeyOfAtom(atom)
}
