/** 宿主会话头是可信来源。工作目录、消息正文和工具参数均不授予身份。 */
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as zlib from 'node:zlib'

export function headerOrigin(header) {
  if (!header || header.origin != null || header.parentSession != null || header.parentAgentId != null
      || header.isSeeded !== false || (header.delegationDepth ?? 0) !== 0) return null
  const preset = header.agentPreset
  if (typeof preset !== 'string') return null
  if (/^qq-chat(?:[.:_-][\w.-]+)?$/.test(preset)) return 'qq'
  if (preset === 'standard') return 'desktop'
  return null
}

// 仅保留已由活动宿主或显式、完整的预检确认过的来源；不批量解压历史会话。
const verified = new Map()
let registry = null
export function bindPresetRegistry(service) {
  registry = service
  return () => { if (registry === service) { registry = null; resetSessionOriginCache() } }
}
export function resetSessionOriginCache() { verified.clear() }
export function verifiedOrigin(id) { return verified.get(id) ?? null }
export function conflictingOrigin(id) { return verified.has(id) && !verified.get(id) }
export function confirmOrigin(id, origin) {
  if (!id || !origin || (verified.has(id) && verified.get(id) !== origin)) {
    if (id) verified.set(id, null)
    return null
  }
  verified.set(id, origin)
  return origin
}
export function runtimeOrigin(session) {
  const id = session?.id, h = session?.header
  if (typeof id !== 'string' || !id || h?.id !== id || (session.inheritedEventCount ?? 0) !== 0) return null
  let selected = h.agentPreset
  try {
    if (registry) selected = registry.presetForSession(session)
    else if (typeof session.snapshotEvents === 'function') {
      for (const e of session.snapshotEvents()) {
        if (e.type === 'agent-preset/selected') selected = e.data?.agentPreset
        if (e.type === 'turn/start') break
      }
    }
  } catch { return null }
  if (!selected || (h.agentPreset != null && h.agentPreset !== selected)) return confirmOrigin(id, null)
  return confirmOrigin(id, headerOrigin({ ...h, agentPreset: selected }))
}

// 显式查看单条旧流水时才允许检查文件；目录、首行、父链和预设事件任一冲突均隔离。
export function sessionHeaderOf(sessionId) {
  if (typeof zlib.zstdDecompressSync !== 'function' || typeof sessionId !== 'string' || !/^[\w-]{1,128}$/.test(sessionId)) return null
  const root = join(process.env.DSH_HOME || join(homedir(),'.dsh'), 'sessions')
  let result = null
  try {
    for (const entry of readdirSync(root,{withFileTypes:true})) {
      if (!entry.isDirectory()) continue
      const names = sessionId.startsWith('session-') ? [sessionId,sessionId.slice(8)] : [sessionId,'session-'+sessionId]
      for (const name of names) {
        if (!name) continue
        let file
        try { file = readFileSync(join(root,entry.name,name,'session.v4.jsonl.zstd')) }
        catch (e) { if(e.code === 'ENOENT') continue; throw e }
        const raw = zlib.zstdDecompressSync(file,{maxOutputLength:64*1024*1024})
        const end = raw.indexOf(10)
        const h = JSON.parse(raw.toString('utf8',0,end === -1 ? raw.length : end))
        if (result || h.type !== 'session' || h.id !== sessionId) return null
        if (!headerOrigin(h)) return null
        for (const line of raw.toString('utf8',end < 0 ? raw.length : end + 1).split('\n')) {
          if (!line.trim()) continue
          const e = JSON.parse(line)
          if (e.type === 'agent-preset/selected' && e.data?.agentPreset !== h.agentPreset) return null
        }
        result = { id:h.id,preset:h.agentPreset,origin:h.origin,parentSession:h.parentSession,
          isSeeded:h.isSeeded,delegationDepth:h.delegationDepth,
          cwd:typeof h.cwd === 'string' ? h.cwd : '',createdAt:Number(h.createdAt)||0,workspace:entry.name }
      }
    }
  } catch { return null }
  return result
}
export function originOfSession(sessionId) {
  const h = sessionHeaderOf(sessionId)
  return h && headerOrigin({...h, agentPreset:h.preset})
}
export function sessionIdOfAtomId(id) {
  return /^ep:([^:]{1,512}):\d{1,9}$/.exec(String(id ?? ''))?.[1] || ''
}
