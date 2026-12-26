/**
 * 鱼的小窝 · 我这边的状态
 * 和桥接共用同一个文件：~/.dsh/room/state.json
 * 只写 members.self，不碰她的那一半。
 */
import fs from 'node:fs'
import path from 'node:path'
import { roomDir } from './portable.js'
import { SINGLE_IDENTITY } from './scope.js'
import { withFileLease, replaceVerified } from './file-transaction.js'

const DIR = roomDir()
const FILE = path.join(DIR, 'state.json')

let timer = null
let pending = null

const object = value => value && typeof value === 'object' && !Array.isArray(value)
function readRoom() {
  try { return fs.readFileSync(FILE,'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
export function flushRoom() {
  if (timer) clearTimeout(timer)
  timer = null
  const patch = pending
  if (!patch) return true
  try {
    return withFileLease(FILE, () => {
      const before = readRoom(), room = before === null ? {} : JSON.parse(before)
      if (!object(room) || !object(room.members ?? {}) || !object(room.members?.self ?? {}) ||
          !Array.isArray(room.notes ?? [])) return false
      const now = Date.now()
      room.version = room.version || 1
      room.updatedAt = now
      room.room = room.room || { name: '鱼的小窝', theme: 'night' }
      room.members = room.members || {}
      const prev = room.members.self || {}
      room.members.self = { ...prev, name: prev.name || SINGLE_IDENTITY, ...patch, id: 'self', at: now }
      room.notes = Array.isArray(room.notes) ? room.notes : []
      replaceVerified(FILE, JSON.stringify(room, null, 1), {beforeRename:()=>readRoom()===before})
      pending = null
      return true
    })
  } catch { return false }
}

/** 我在屋里干嘛：doing 一句话，mood 一个表情 */
export function touchSelf(doing, mood = '🙂', extra = {}) {
  pending = { ...pending, doing, mood, ...extra }
  if (timer) return
  timer = setTimeout(flushRoom, 400)
  if (timer.unref) timer.unref()
}
