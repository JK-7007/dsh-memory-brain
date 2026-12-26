// 每个会话一个分区。
//
// 为什么要按会话分开：分区的游标是**单调**的（`prepareArchiveBatch` 要求 seq 从 cursor+1 连续），
// 这本来是为「一条连续的事件流」设计的。但 DSH 的 seq 是**每个会话各自从 0 开始**的，
// 一个分区里塞两个会话，第二个会话的事件全都 `seq <= cursor`，会被当「旧事件」整段跳过 ——
// 结果是第一个会话灌进去了，后面每一个都静默 0 条。线上就这么空过一整轮。
//
// 所以目录按 `<root>/sessions/<source>/<sessionId>/` 分，一个会话一个分区、一条独立的游标；
// 读的时候把所有分区合并成一份，对上层（桌面查询）仍然只有「一个来源」这个概念。
import fs from 'node:fs'
import path from 'node:path'
import { openArchivePartition } from './archive-store.js'

const SAFE = /^[a-zA-Z0-9_-]{1,128}$/

export function sessionDirOf(root, source, sessionId) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('explicit archive root required')
  if (!SAFE.test(String(source ?? '')) || !SAFE.test(String(sessionId ?? ''))) return ''
  return path.join(root, 'sessions', source, sessionId)
}

/** 取（必要时创建）一个会话自己的分区。openArchivePartition 不会建目录，append 会静默失败。 */
export function openSessionPartition(root, source, sessionId, { io = fs, binding } = {}) {
  const dir = sessionDirOf(root, source, sessionId)
  if (!dir) throw new TypeError('explicit session partition required')
  io.mkdirSync(dir, { recursive: true })
  return openArchivePartition(dir, source, { io, binding })
}

function listSessionDirs(root, source, io) {
  const base = path.join(root, 'sessions', source)
  let names = []
  try { names = io.readdirSync(base) } catch (error) { if (error.code !== 'ENOENT') throw error }
  return names.filter((name) => SAFE.test(name)).sort()
}

/**
 * 把某个来源下所有会话分区合并成一份快照。
 * 任何分区读坏了就整份 unavailable —— 半个归档比没有归档更糟（看上去像「这段没聊过」）。
 */
export function readSourceArchive({ root, source, io = fs, allowSession } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('explicit archive root required')
  if (!SAFE.test(String(source ?? ''))) throw new TypeError('explicit source required')
  const rows = []
  const cards = []
  let cursor = -1
  for (const sessionId of listSessionDirs(root, source, io)) {
    const snapshot = openArchivePartition(sessionDirOf(root, source, sessionId), source, { io }).read()
    if (!Array.isArray(snapshot.rows) || !Array.isArray(snapshot.cards)) throw new Error('invalid archive snapshot')
    if (allowSession && !allowSession(sessionId, snapshot)) continue
    for (const row of snapshot.rows) rows.push(row)
    for (const card of snapshot.cards) cards.push(card)
    if (Number.isSafeInteger(snapshot.cursor) && snapshot.cursor > cursor) cursor = snapshot.cursor
  }
  return { version: 1, source, cursor, rows, cards }
}

/** 桌面读接口只需要 read()；给出与会话分区同形状的只读适配器。 */
export function openSourceArchive({ root, source, io = fs, allowSession } = {}) {
  return { read: () => readSourceArchive({ root, source, io, allowSession }) }
}
