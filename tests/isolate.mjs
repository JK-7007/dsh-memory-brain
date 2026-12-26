// First import for every integration test: isolate disk, room, sessions and bridge before loading code.
import assert from 'node:assert/strict'
import { realpathSync, mkdtempSync, mkdirSync, statSync, rmSync, existsSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'))
const home = realpathSync(mkdtempSync(join(root, 'test-016-')))
assert.equal(dirname(home), root)
assert.match(basename(home), /^test-016-[a-zA-Z0-9]+$/)
const original = statSync(home, {bigint:true})
for (const key of Object.keys(process.env)) if (/^(MEMORY_BRAIN_|DSH_|QQ_BRIDGE_|MNEMON_HOME$|HEART_STATE$)/i.test(key)) delete process.env[key]
process.env.DSH_HOME = home
for (const [k,sub] of Object.entries({DSH_ROOM_DIR:'房间 room',QQ_BRIDGE_ROOT:'桥接 bridge',DSH_PROFILE_DIR:'profile'})) {
  const dir = join(home,sub)
  mkdirSync(dir); assert.equal(realpathSync(dir),dir); process.env[k]=dir
}
const baseline = false // Only the public release is tested here.
if (!baseline && basename(process.argv[1] || '') === 'integration.mjs') process.env.MEMORY_BRAIN_DISPLAY_NAME = '星[图]+(甲)'
const pkg = join(root, 'dsh-memory-brain')
assert.equal(realpathSync(pkg),pkg)
assert.ok(!existsSync(join(home,'memory-brain')))
const cleanup = ()=>{
  const path = realpathSync(home), st = statSync(path,{bigint:true})
  assert.equal(path,home);assert.equal(dirname(path),root);assert.equal(st.ino,original.ino);assert.equal(st.dev,original.dev)
  rmSync(path,{recursive:true,force:false})
}
const mod = name => import(pathToFileURL(join(pkg,'lib',name+'.js')).href)
// Register after the store's exit flush, or a pending save can recreate an already removed test root.
const store = await mod('orbit/store').finally(()=>process.once('exit',cleanup))
assert.equal(store.ROOT,join(home,'memory-brain'))
assert.equal(store.STORE_PATH,join(home,'memory-brain','orbit.json'))
export { home, root, pkg, store, mod, baseline }
