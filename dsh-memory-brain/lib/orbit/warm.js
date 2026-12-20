/**
 * 预热：把最近几天的日结与事件索引先生成好。
 *
 * 为什么不在「被读的时候才生成」：新会话首轮要读前三天日结，
 * 那一刻如果还要现算三天的日结 + 索引，首轮就慢一拍，而且失败也来不及补。
 * 夜间任务里先算一遍，首轮只是读文件。
 *
 * 三条约束：
 *   - 只写 digest/ 和 event-index/，不碰主库，不动 uses / lastEffectiveUseAt。
 *   - 幂等：已经是当前版本的直接跳过，不重写文件。
 *   - 按聊天分：QQ 那边一个聊天一份，绝不合成一份「整个 her」。
 */
import { listAtoms } from './store.js'
import { scopeOfAtom, chatKeyOfAtom } from './scope.js'
import { dayKeyOf, ensureDayDigest } from './digest.js'
import { ensureDayIndex } from './event-index.js'

const DAY = 86400000

/** 主库里出现过的聊天身份（QQ 私聊/群），用于给自己的每一天各生成一份 */
export function knownChatKeys() {
  const keys = new Set()
  for (const atom of listAtoms()) {
    if (atom.forgotten || scopeOfAtom(atom) !== 'her') continue
    const chat = chatKeyOfAtom(atom)
    if (chat) keys.add(chat)
  }
  return [...keys].sort()
}

/**
 * 生成最近 `days` 天的日结与索引（含今天）。
 * @returns {{days:string[], chats:number, digests:number, indexes:number, errors:string[]}}
 */
export function warmRecent({ now = Date.now(), days = 2, rewrite = false } = {}) {
  const span = Math.min(7, Math.max(1, Number(days) || 2))
  const keys = []
  for (let i = 0; i < span; i++) keys.push(dayKeyOf(now - i * DAY))
  const chats = knownChatKeys()
  const report = { days: keys, chats: chats.length, digests: 0, indexes: 0, errors: [] }

  const one = (key, scope, viewer) => {
    try {
      const d = ensureDayDigest(key, { scope, viewer, now, rewrite })
      if (d.status === 'ok') report.digests++
      else if (d.status === 'error') report.errors.push(key + '/' + scope + ' 日结失败')
      const x = ensureDayIndex(key, { scope, viewer, now, rewrite })
      if (x.status === 'ok') report.indexes++
      else if (x.status === 'error') report.errors.push(key + '/' + scope + ' 索引失败')
    } catch {
      report.errors.push(key + '/' + scope + ' 预热失败')
    }
  }

  for (const key of keys) {
    one(key, 'self', { scope:'self', chatKey:'' })
    for (const chat of chats) one(key, 'her', { scope: 'her', chatKey: chat })
  }
  return report
}
