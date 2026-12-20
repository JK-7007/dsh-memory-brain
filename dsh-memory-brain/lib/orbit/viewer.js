/**
 * 本次模型读取的身份：{ scope, chatKey }。
 *
 * scope 来自宿主会话头（不可变）；chatKey 来自桥接侧的会话映射
 * （qq-bridge 在 saveState 时把 `state.sessions` 同步成 session-chat.json），
 * 不从提示词正文、工具参数或模型自报推断——正文里能出现的东西，群友都能自己打一遍。
 *
 * 拿不到身份就返回 null，调用方按「没有权限」处理——不回退到整个 her。
 */
import { scopeOfRuntimeSession, SCOPE_SELF, CHAT_KEY_RE } from './scope.js'
import { chatKeyOfSession } from './chat-map.js'

export function memoryViewer(session) {
  const scope = scopeOfRuntimeSession(session)
  if (!scope) return null
  if (scope === SCOPE_SELF) return { scope, chatKey: '' }
  const sessionId = typeof session?.id === 'string' ? session.id : ''
  if (!sessionId) return null
  const chatKey = chatKeyOfSession(sessionId)
  if (!CHAT_KEY_RE.test(chatKey)) return null
  return { scope, chatKey }
}

/** 给日志/诊断用：不泄露内部 id，只给出是否已绑定 */
export function viewerSummary(viewer) {
  if (!viewer) return 'none'
  if (viewer.scope === SCOPE_SELF) return 'self'
  if (viewer.relaxed) return 'her:relaxed'
  return viewer.scope + ':' + (viewer.chatKey ? 'bound' : 'unbound')
}
