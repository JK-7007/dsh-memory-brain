/** M16.4 / 0.1.6 portable locations. No host probe, migration, network, or implicit legacy-source scan. */
import { homedir as osHome } from 'node:os'
import { resolve, join } from 'node:path'

export const SOURCES = Object.freeze(['mnemon', 'soul-md', 'bridge'])

export function homeDir(env = process.env) {
  return env.DSH_HOME ? resolve(String(env.DSH_HOME)) : join(osHome(), '.dsh')
}

/** Runtime data stays with DSH_HOME. Explicit file/directory overrides remain available. */
export function memoryDataDir(env = process.env) {
  return env.MEMORY_BRAIN_DATA_DIR ? resolve(String(env.MEMORY_BRAIN_DATA_DIR)) : join(homeDir(env), 'memory-brain')
}

/** Parse a whitelist. Empty means disabled, never "all sources". */
export function importSources(env = process.env, requested) {
  const value = requested == null ? env.MEMORY_BRAIN_IMPORT_SOURCES : requested
  const entries = Array.isArray(value) ? value : String(value || '').split(',')
  return new Set(entries.map(x => String(x).trim().toLowerCase()).filter(x => SOURCES.includes(x)))
}

/** The legacy importer is opt-in. A whitelist (even empty) is authoritative. */
export function isWhitelisted(env = process.env, requested) {
  return requested != null || env.MEMORY_BRAIN_IMPORT_SOURCES != null
}

export function explicitRoot(source, env = process.env, options = {}) {
  if (source === 'mnemon') {
    const root = options.mnemonRoot || env.MNEMON_HOME
    return root ? resolve(root) : null
  }
  if (source === 'soul-md') {
    const root = options.soulRoot || env.MEMORY_BRAIN_SOUL_DIR || env.DSH_SOUL_ROOT
    return root ? resolve(root) : null
  }
  if (source === 'bridge') {
    const root = options.qqBridgeRoot || env.QQ_BRIDGE_ROOT
    return root ? resolve(root) : null
  }
  return null
}

/** Map enabled sources to explicit directories only. No absolute user-machine guesses. */
export function importRoots(env = process.env, options = {}) {
  const requested = options.sources
  const whitelist = importSources(env, requested)
  const gated = isWhitelisted(env, requested)
  const roots = new Map()
  for (const source of SOURCES) {
    if (!gated) continue
    if (!whitelist.has(source)) continue
    const explicit = explicitRoot(source, env, options)
    // The bridge always needs its own configured root; there is no default deployment.
    if (source === 'bridge' && !explicit) continue
    if (!explicit) continue
    const root = explicit
    roots.set(source, root)
  }
  return roots
}

/** Compatibility predicate for callers that only need the bridge opt-in. */
export function bridgeEnabled(env = process.env, options = {}) {
  return importRoots(env, options).has('bridge')
}

export function exportDir(env = process.env) {
  return env.MEMORY_BRAIN_MEMORY_DIR ? resolve(env.MEMORY_BRAIN_MEMORY_DIR) : null
}
export function exchangeRoot(env = process.env, supplied) {
  if (supplied) return resolve(supplied)
  return env.MEMORY_BRAIN_EXCHANGE_DIR ? resolve(env.MEMORY_BRAIN_EXCHANGE_DIR) : null
}
export function roomDir(env = process.env) { return env.DSH_ROOM_DIR ? resolve(env.DSH_ROOM_DIR) : join(homeDir(env), 'room') }
export function heartHistoryDir(env = process.env) { return env.MEMORY_BRAIN_HEART_DIR ? resolve(env.MEMORY_BRAIN_HEART_DIR) : memoryDataDir(env) }
export function heartSelfFile(env = process.env) { return env.MEMORY_BRAIN_SELF_HEART ? resolve(env.MEMORY_BRAIN_SELF_HEART) : join(memoryDataDir(env), 'heart-self.json') }
export function heartFile(env = process.env) { return env.HEART_STATE ? resolve(env.HEART_STATE) : join(memoryDataDir(env), 'heart.json') }
export function isPlainFilename(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' && !/[\\/\0:]/.test(value)
}
