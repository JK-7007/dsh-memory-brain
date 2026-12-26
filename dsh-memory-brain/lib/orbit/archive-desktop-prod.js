import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createArchiveDesktopService } from './archive-desktop-service.js'
import { openSourceArchive } from './archive-partitions.js'
import { sessionBinding } from './chat-map.js'

// 生产用的完整归档入口。这里只做「接线」，不做「导入」：
// 归档内容必须由一个可信的宿主适配器按 committed 序列写进分区（archive-ingest + archive-commit），
// 在那之前本入口一律回 denied —— 有接口、可观测、不假装有数据。
//
// 授权文件落在 <root>/grants.json，默认不存在。格式：
//   { "sources": { "<source>": { "enabled": true, "version": "<任意非空字符串>" } } }
// version 一变，桌面端手里的分页版本号就作废（stale），重建期间不会下发半套内容。
export const GRANT_FILE = 'grants.json'

function readGrants(root, io) {
  let text
  try {
    text = io.readFileSync(join(root, GRANT_FILE), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const parsed = JSON.parse(text)
  const sources = parsed?.sources
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return null
  return sources
}

// 两次 admit 之间判断「还是不是同一个人」。宿主完全可能在每次调用时新建一个 principal 对象，
// 所以不能只比引用；但也不能把「角色相同」当成「人相同」（同一个浏览器的另一个会话就是别人）。
// 取 principal 上**稳定**字段拼指纹：能区分就区分。像序号、随机 ID 这类每次都会变、又不代表人变了
// 的字段必须排除，否则正常刷新都会被误判成「换人」而拒绝。
const VOLATILE_KEYS = /^(?:gen|generation|nonce|token|at|time|ts|expires?|issued?|rev|version|counter|seq|attempt|requestId)$/i
function identityOf(principal) {
  if (!principal || typeof principal !== 'object') return ''
  const parts = []
  for (const key of Object.keys(principal).sort()) {
    if (VOLATILE_KEYS.test(key)) continue
    const value = principal[key]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${String(value)}`)
    }
  }
  return parts.join('\u0000')
}

// 授权表也用于「能不能往这个来源灌归档」：读和写用同一份权威，
// 免得出现「谁都能往一个没人被授权看的来源里写东西」。
export function grantTable(root, io = { readFileSync }) {
  try {
    const sources = readGrants(root, io)
    if (!sources) return null
    const out = Object.create(null)
    for (const [name, entry] of Object.entries(sources)) {
      // The installed reader only proves desktop sessions. A different source
      // requires its own trusted adapter, not another label in the request.
      if (name !== 'desktop' || entry?.enabled !== true || typeof entry.version !== 'string' || !entry.version.trim()) continue
      const from = Object.hasOwn(entry, 'from') ? entry.from : 0
      if (!Number.isSafeInteger(from) || from < 0 || from > 8640000000000000) continue
      out[name] = { enabled: true, version: entry.version, from }
    }
    return out
  } catch {
    return null
  }
}

export function hasGrant(root, source, io = { readFileSync }) {
  if (typeof source !== 'string' || !source) return false
  const table = grantTable(root, io)
  return Boolean(table && table[source])
}

export function desktopGrant(root, io) {
  const entry = grantTable(root, io)?.desktop
  return entry ? { ...entry, revision: JSON.stringify([entry.version, entry.from]) } : null
}

// admit 返回可信 principal（kind 必须为 'owner'）。指纹只用来识别「换了人」，
// 不用来识别「同一个人」：指纹一致才沿用同一个 seat；一个可比字段都没有时退回对象引用比较。
export function createProductionArchiveDesktop({ admit, root, io = { readFileSync } } = {}) {
  if (typeof admit !== 'function') throw new TypeError('explicit admission required')
  if (typeof root !== 'string' || !root) throw new TypeError('explicit archive root required')

  const seats = new WeakMap()
  const resolveGrant = (reader, source) => {
    if (reader?.kind !== 'desktop-owner' || source !== 'desktop') return null
    const entry = desktopGrant(root, io)
    return entry ? { enabled: true, source, version: entry.revision } : null
  }

  const admitFor = async (request) => {
    const principal = await admit(request)
    if (!principal || principal.kind !== 'owner') return null
    const seen = request && typeof request === 'object' ? seats.get(request) : undefined
    const fingerprint = identityOf(principal)
    if (seen && (seen.principal === principal || (fingerprint && fingerprint === seen.fingerprint))) {
      return { kind: 'owner', principal, seat: seen.seat }
    }
    const seat = { fingerprint: fingerprint || `ref:${Math.random().toString(36).slice(2)}` }
    if (request && typeof request === 'object') seats.set(request, { principal, fingerprint, seat })
    return { kind: 'owner', principal, seat }
  }
  const sameAdmission = (a, b) => a?.kind === 'owner' && b?.kind === 'owner' && a.seat === b.seat
  return createArchiveDesktopService({
    admit: admitFor,
    sameAdmission,
    resolveGrant,
    // 读的是「这个来源下所有会话分区合并后的一份」：会话各有一条游标，合并对上层透明。
    // 单独一个会话坏了会让整份 unavailable —— 半个归档比没有更糟，看上去像「这段没聊过」。
    openPartition(source) {
      const grant = desktopGrant(root, io)
      if (!grant) throw Error('source unavailable')
      return openSourceArchive({ root, source, allowSession(id, snapshot) {
        const bound = snapshot.binding
        return bound?.kind === 'desktop-standard-v1' && bound.sessionId === id && bound.from === grant.from &&
          sessionBinding(id) === '' && snapshot.rows.every(row => row?.source === 'desktop' &&
            row.id === `${id}:${row.seq}` && ['host-user','host-agent'].includes(row.evidence) && row.at >= grant.from)
      } })
    },
  })
}
