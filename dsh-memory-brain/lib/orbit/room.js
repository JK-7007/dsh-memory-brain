/**
 * 鱼的小窝 · 我这边的状态
 * 和桥接共用同一个文件：~/.dsh/room/state.json
 * 只写 members.self，不碰她的那一半。
 */
import fs from 'node:fs'
import path from 'node:path'
import { roomDir } from './portable.js'
import { SINGLE_IDENTITY } from './scope.js'

const DIR = roomDir()
const FILE = path.join(DIR, 'state.json')

let timer = null
let pending = null

function flush() {
  timer = null
  const patch = pending
  pending = null
  if (!patch) return
  try {
    fs.mkdirSync(DIR, { recursive: true })
    let room = {}
    try { room = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { room = {} }
    const now = Date.now()
    room.version = room.version || 1
    room.updatedAt = now
    room.room = room.room || { name: '鱼的小窝', theme: 'night' }
    room.members = room.members || {}
    const prev = room.members.self || {}
    room.members.self = {
      ...prev,
      id: 'self',
      name: prev.name || SINGLE_IDENTITY,
      ...patch,
      at: now,
    }
    room.notes = Array.isArray(room.notes) ? room.notes : []
    const tmp = FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(room, null, 1))
    fs.renameSync(tmp, FILE)
  } catch { /* 房间写不进去不影响记忆 */ }
}

/** 我在屋里干嘛：doing 一句话，mood 一个表情 */
export function touchSelf(doing, mood = '🙂', extra = {}) {
  pending = { doing, mood, ...extra }
  if (timer) return
  timer = setTimeout(flush, 400)
  if (timer.unref) timer.unref()
}
