/**
 * sessionId → 聊天键（private:<uin> / group:<gid>）。
 *
 * 这张表只有一个来源：桥接侧的会话映射。qq-bridge 在写 `state/sessions.json`
 * 时把 key → sessionId 同步成这里（见 qq-bridge/src/session-chat-sync.js）。
 *
 * 早期版本从唤醒提示词里的【会话键】行读取，那样「正文里出现过的东西」就能
 * 决定归属——群友复述一句就能改别人看得到什么。现在正文只作为提示词内容，
 * 不再参与身份判定。
 *
 * 落盘是为了让工具调用（同一进程的另一条路径，甚至另一个进程）能查到；
 * 读不到就当作未知，未知的 QQ 会话看不到任何 QQ 记忆（fail-closed）。
 */
import { mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { memoryDataDir } from './portable.js'
export const CHAT_KEY_RE = /^(private|group):[1-9]\d{0,19}$/
export const isChatKey = value => typeof value === 'string' && CHAT_KEY_RE.test(value)
const ROOT = memoryDataDir()

const FILE = join(ROOT, 'session-chat.json')
const KEEP = 400

let cache, revision
const stamp = () => {
  const s = statSync(FILE, {bigint:true,throwIfNoEntry:false})
  return s ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':') : 'missing'
}

function load() {
  // 必须每次比一下 mtime：采集器可能写在另一个进程里（宿主派生会话），
  // 只信第一次读到的内存副本会让「先问后登记」的那个进程永远看不见映射。
  try {
    const rev = stamp()
    if (cache && rev === revision) return cache
    const raw = rev === 'missing' ? {} : JSON.parse(readFileSync(FILE,'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || rev !== stamp()) return null
    revision = rev
    cache = Object.assign(Object.create(null), raw)
    return cache
  } catch { cache = null; return null }
}

function persist(map) {
  try {
    mkdirSync(ROOT, { recursive: true })
    const keys = Object.keys(map).slice(-KEEP)
    const slim = Object.create(null)
    for (const k of keys) slim[k] = map[k]
    const temp = FILE + '.' + process.pid + '.tmp'
    writeFileSync(temp, JSON.stringify(slim), 'utf8')
    renameSync(temp, FILE)
    cache = null
    return true
  } catch { return false }
}

/**
 * 登记一次映射。返回是否有变化。
 *
 * 一个会话只能属于一个聊天：已经绑过就拒绝改写（返回 false），不做「后写的赢」。
 * 同一 sessionId 被两个聊天认领，说明桥接侧状态异常，这时让这个会话保持
 * 未绑定（未绑定看不到任何 QQ 记忆），比错着看别人的安全。
 *
 * 正常路径不经过这里：桥接在写 sessions.json 时直接把权威映射同步成
 * session-chat.json（见 qq-bridge/src/session-chat-sync.js）。
 */
export function noteSessionChat(sessionId, chatKey) {
  const sid = String(sessionId ?? '')
  if (!sid || !isChatKey(chatKey)) return false
  const map = load()
  if (!map || map[sid] === chatKey) return false
  if (Object.hasOwn(map,sid)) { persist({...map,[sid]:null}); return false }
  return persist({...map,[sid]:chatKey})
}

/** 查某会话的聊天键；未知返回 '' */
export function chatKeyOfSession(sessionId) {
  const sid = String(sessionId ?? '')
  if (!sid) return ''
  const value = load()?.[sid]
  return isChatKey(value) ? value : ''
}

/** 仅供测试/诊断：当前登记了几条 */
export function chatMapSize() {
  return Object.values(load() || {}).filter(isChatKey).length
}

// A malformed entry is not an unbound desktop session.
export function sessionBinding(sid) {
  const map = load()
  if (!map) return null
  if (!Object.hasOwn(map,sid)) return ''
  return isChatKey(map[sid]) ? map[sid] : null
}

// Host-only input to the atlas generation marker. Never project the session list.
export function boundSessionIds(key) {
  const map = load()
  if (!map || !isChatKey(key)) return null
  return Object.keys(map).filter(id => map[id] === key).sort()
}
