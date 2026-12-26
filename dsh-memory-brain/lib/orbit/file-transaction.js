// Locks are per destination, never global to the profile. All cooperating writers
// use a hard link to a complete PID record; no age-based stealing of a live lock.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute } from 'node:path'

const wait = new Int32Array(new SharedArrayBuffer(4))
const tempFor = path => `${path}.${process.pid}-${randomUUID()}.tmp`
function remove(io, path) {
  try { io.unlinkSync(path) } catch (e) { if (e.code !== 'ENOENT') throw e }
}
function link(io, a, b) {
  try { io.linkSync(a, b); return true } catch (e) { if (e.code !== 'EEXIST') throw e; return false }
}
function owner(io, path) {
  try { return Number(io.readFileSync(path, 'utf8')) } catch (e) {
    // Windows can report access denied when the owner just unlinked the PID
    // file. Only retry acquisition, never the transaction or release callback.
    if (e.code === 'ENOENT' || (process.platform === 'win32' && ['EPERM','EACCES'].includes(e.code) && e.path === path)) return 0
    throw e
  }
}
function acquire(io, token, lock) {
  if (link(io, token, lock)) return true
  const pid = owner(io, lock)
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return false } catch (e) { if (e.code !== 'ESRCH') return false }
  const recovery = `${lock}.reap-${pid}`
  if (!link(io, token, recovery)) return false
  try {
    if (owner(io, lock) !== pid) return false
    remove(io, lock)
    return link(io, token, lock)
  } finally { remove(io, recovery) }
}

// Short synchronous updates may wait briefly. For async imports use waitMs:0:
// letting the caller retry is preferable to blocking a writer's own event loop.
export function withFileLease(file, run, { waitMs = 120, io = fs } = {}) {
  if (!isAbsolute(file) || !Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 2000) throw Error('invalid-lease')
  const lock = file + '.lock', token = tempFor(lock)
  io.mkdirSync(dirname(lock), { recursive: true })
  const fd = io.openSync(token,'wx',0o600)
  try {
    try { io.writeFileSync(fd,String(process.pid)) } finally { io.closeSync(fd) }
  } catch(e) { remove(io,token);throw e }
  let locked = false, deferred = false
  function release() {
    try { if (locked) remove(io, lock) } finally { remove(io, token) }
  }
  try {
    const deadline = performance.now() + waitMs
    while (!(locked = acquire(io, token, lock))) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) throw Object.assign(Error('writer-busy'), {code:'EBUSY'})
      Atomics.wait(wait, 0, 0, Math.min(remaining, 6))
    }
    const result = run()
    if (typeof result?.then === 'function') {
      deferred = true
      return Promise.resolve(result).finally(release)
    }
    return result
  } finally { if (!deferred) release() }
}

// Call inside the lease for read/modify/write. A failed readback is an
// uncertain commit, not proof that rename failed. Retry by stable key.
export function replaceVerified(file, data, { io = fs, beforeRename } = {}) {
  if (!isAbsolute(file)) throw Error('absolute-path-required')
  const tmp = tempFor(file), bytes = Buffer.from(data)
  const fd = io.openSync(tmp, 'wx', 0o600)
  try {
    try { io.writeFileSync(fd, bytes); io.fsyncSync(fd) } finally { io.closeSync(fd) }
    if (!bytes.equals(io.readFileSync(tmp))) throw Error('staging-mismatch')
    if (beforeRename && beforeRename() !== true) throw Error('destination-changed')
    io.renameSync(tmp, file)
    if (!bytes.equals(io.readFileSync(file))) throw Error('unconfirmed')
  } finally { remove(io, tmp) }
}
