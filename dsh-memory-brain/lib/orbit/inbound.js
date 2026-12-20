/**
 * QQ 入站绑定（第 2 关）：把「谁的哪条 QQ 消息」和「哪一轮记忆」钉死。
 *
 * 为什么不靠时间窗、不靠「最新回合」、不靠「首条 user 文本」：
 * 那三种都是猜。桥接投给宿主的是一段**唤醒提示词**，里面除了真人原话还混着
 * 时间、心情、前三天快照、工具说明。按时间找原话（旧 said.jsonl 的做派）会在
 * 并发投递、重试、跨会话时对错人。
 *
 * 真正的关联键有两条，都是宿主自己给的：
 *   1. `user/message.data.source.rpcId` —— 宿主把提交方 mint 的 requestId 原样回显
 *      （宿主 schema 原话：The prompt's `requestId` is the correlation identity:
 *      the Host echoes it as the durable user source's `rpcId`）。
 *   2. 唤醒提示词里的 `【本次消息快照】` —— 桥接自己拼的 JSON，每条消息带
 *      messageId / seq / sender / userId / isOwner，是消息级的，不是窗口级的。
 *
 * 这里只解析第 2 条：它自描述、durable（跟着消息正文一起落盘），不需要让记忆插件
 * 去读另一个程序的私有目录。第 1 条留作将来桥接显式 mint requestId 时的加强。
 */

const SNAPSHOT_HEAD = '【本次消息快照】'
const CHAT_KEY_HEAD = '【会话键】'
import { CHAT_KEY_RE } from './chat-map.js'

/**
 * 唤醒提示词 → 会话键（private:<uin> / group:<gid>）。
 *
 * 桥接在拼提示词时把「这次是哪个聊天」显式写一行；插件只认这一行，
 * 不从正文、工具参数或模型自报推断。没有就是没有，返回 null。
 */
export function readChatKey(promptText) {
  const text = String(promptText ?? '')
  if (!text.includes(CHAT_KEY_HEAD)) return null
  // 只认「整行以此开头」的那一行。群友在消息里打一句「【会话键】group:999」会被
  // 原样带进快照正文，按 indexOf 找第一个就会认成来源聊天——那等于让别人指定归属。
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line.startsWith(CHAT_KEY_HEAD)) continue
    const token = line.slice(CHAT_KEY_HEAD.length).trim().split(/[\s（(]/)[0] ?? ''
    if (CHAT_KEY_RE.test(token)) return token
  }
  return null
}

/** 唤醒提示词 → 快照对象；不是唤醒提示词就返回 null。 */
export function readSnapshot(promptText) {
  const text = String(promptText ?? '')
  const at = text.indexOf(SNAPSHOT_HEAD)
  if (at < 0) return null
  const rest = text.slice(at + SNAPSHOT_HEAD.length)
  const start = rest.indexOf('{')
  if (start < 0) return null
  // 从第一个 { 起做括号配平，末尾的「以上消息已提供…」说明文字不参与解析。
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < rest.length; i += 1) {
    const ch = rest[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(rest.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function cleanWho(value, limit) {
  const text = String(value ?? '').replace(/[\s\u0000-\u001f]+/g, ' ').trim()
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

/**
 * 快照 → 入站消息列表（消息级绑定）。
 * 只取 `messages`（本次未读、真正递进来的），`recent` 是背景不必当成本轮入站。
 */
export function inboundFromSnapshot(snapshot, key) {
  if (!snapshot || !Array.isArray(snapshot.messages)) return []
  const out = []
  for (const raw of snapshot.messages) {
    if (!raw || raw.isSelf === true) continue
    const text = cleanWho(raw.plain ?? raw.text ?? '', 500)
    const messageId = raw.messageId != null ? String(raw.messageId) : null
    const seq = Number.isSafeInteger(raw.seq) && raw.seq > 0 ? raw.seq : null
    // 一条消息至少要有 id 或 seq，否则无法幂等——宁可丢，不要猜。
    if (!messageId && seq === null) continue
    out.push({
      key: String(key || ''),
      messageId,
      seq,
      sender: cleanWho(raw.sender ?? raw.ownerLabel ?? '', 40) || '某人',
      userId: raw.userId != null ? String(raw.userId) : null,
      isOwner: raw.isOwner === true,
      text,
      at: typeof raw.at === 'string' ? raw.at.slice(0, 16) : '',
      ago: typeof raw.ago === 'string' ? raw.ago.slice(0, 8) : '',
    })
  }
  return out
}

/** 同一轮里同一条消息可能因重投出现两次：按 messageId（退化为 seq）幂等。 */
export function dedupeInbound(list) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(list) ? list : []) {
    const id = item?.messageId ?? (item?.seq != null ? `seq:${item.seq}` : null)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(item)
  }
  return out
}

/** 说话人署名：主人 / 某个群友。用来在记忆正文里分清是谁说的。 */
export function speakerOf(item) {
  if (item?.isOwner) return '主人'
  return item?.sender ? `群友${item.sender}` : '某人'
}

/** 入站消息 → 「谁说：什么」的行数组（记忆正文用）。 */
export function inboundLines(list) {
  return dedupeInbound(list)
    .filter((item) => item.text)
    .map((item) => `${speakerOf(item)}：${item.text}`)
}

/** 给 source 用的精简凭据：只留能复查的坐标，不留无关元数据。 */
export function inboundProof(list) {
  return dedupeInbound(list).map((item) => ({
    messageId: item.messageId,
    seq: item.seq,
    sender: item.sender,
    userId: item.userId,
    isOwner: item.isOwner,
  }))
}
