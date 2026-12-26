// Independent, isolated verification for the failure-review sheet.
//
//   node tests/sheet-r3.mjs
//   node tests/sheet-r3.mjs --client path/to/candidate/client.js
//
// isolate.mjs is the first import. It owns a random test-016-* home under the
// current release root and removes it on exit. No installed profile, GUI, private
// store or real user data is touched.
//
// Two layers, kept explicitly separate:
//   A. HOST  - real registerOrbitRoutes over an isolated synthetic store.
//   B. CLIENT - pure functions and read-only retry with real isolated routes
//      executed in node:vm, plus source-wiring checks.
//      No DOM, React, fake page or browser screenshot is fabricated here.
import { home, root, store, mod, baseline, pkg } from './isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
assert.equal(realpathSync(join(HERE, '..')), root)
const DEFAULT_CLIENT = join(pkg, 'lib', 'client.js')
const argv = process.argv.slice(2)

function argValue(name) {
  const i = argv.indexOf(name)
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1]
  const pref = argv.find(a => a.startsWith(name + '='))
  return pref ? pref.slice(name.length + 1) : undefined
}

// ---------------------------------------------------------------------------
// Child mode: prove a fresh process has a different display generation and
// rejects the parent's old generation. Runs only when explicitly spawned.
// ---------------------------------------------------------------------------
if (argv.includes('--child-generation')) {
  const oldGen = argValue('--old-generation') || ''
  const { registerOrbitRoutes } = await mod('index')
  const routes = new Map(), http = new Map(), off = []
  const ctx = {
    effect(f) { const stop = f(); if (stop) off.push(stop); return stop },
    connection: { admit: () => null, fetch: { register: r => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
    webServer: { register: t => { http.set(t.path, t); return () => http.delete(t.path) } },
    waterfall: (_k, _req, _res, f) => f(),
  }
  registerOrbitRoutes(ctx, { config: { atlasMode: 'dual', atlasChatKey: 'group:941001', atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' } })
  const get = async (path, headers = {}) => {
    const res = await routes.get(path.split('?')[0]).fetch(new Request('http://127.0.0.1:54641' + path, { headers }))
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }
  const atlas = await get('/api/orbit/atlas?view=desktop')
  const stale = await get('/api/orbit/failures?view=desktop', { 'x-memory-generation': oldGen })
  const fresh = await get('/api/orbit/failures?view=desktop', { 'x-memory-generation': atlas.json.generation })
  for (const stop of off.reverse()) await stop()
  console.log(JSON.stringify({
    generation: atlas.json.generation,
    staleStatus: stale.status, staleCode: stale.json?.code, staleHasItems: Object.hasOwn(stale.json || {}, 'items'),
    freshStatus: fresh.status, freshGeneration: fresh.json?.generation, freshTotal: fresh.json?.stats?.total,
  }))
  process.exit(0)
}

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.message || error) })
  }
}
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const hex32 = /^[a-f0-9]{32}$/
const zeroStats = { total: 0, unique: 0, repeated: 0, verified: 0, cancelled: 0, byKind: { tool: 0, turn: 0, memory: 0, pitfall: 0 } }

assert.equal(baseline, false)
assert.equal(dirname(realpathSync(home)), root)
assert.equal(store.ROOT, join(home, 'memory-brain'))

const { registerOrbitRoutes } = await mod('index')
const { recordMaintenance } = await mod('orbit/failures')

// ---------------------------------------------------------------------------
// Real host harness: supplies only the registries registerOrbitRoutes uses.
// ---------------------------------------------------------------------------
function harness() {
  const routes = new Map(), http = new Map(), off = []
  let httpAdmit = null
  const attach = (box, key, val) => {
    assert.equal(box.has(key), false, `duplicate registration ${key}`)
    box.set(key, val)
    return () => box.delete(key)
  }
  const ctx = {
    effect(f) { const stop = f(); if (stop) off.push(stop); return stop },
    connection: { admit: req => httpAdmit?.(req), fetch: { register: r => attach(routes, r.path, r) } },
    webServer: { register: t => attach(http, t.path, t) },
    waterfall: (_k, _req, _res, f) => f(),
  }
  return {
    ctx, routes, http,
    setAdmit(fn) { httpAdmit = fn },
    async close() {
      for (const stop of off.reverse()) await stop()
      assert.equal(routes.size, 0, 'all exact routes disposed')
      assert.equal(http.size, 0, 'all prefix routes disposed')
    },
  }
}

let host
function startHost(config) {
  assert.equal(host, undefined, 'dispose the previous host first')
  host = harness()
  registerOrbitRoutes(host.ctx, { config })
  assert.ok(host.routes.has('/api/orbit/atlas'))
  assert.ok(host.routes.has('/api/orbit/failures'))
  assert.ok(host.http.has('/api/orbit'))
}
async function stopHost() {
  assert.ok(host)
  await host.close()
  host = undefined
}

function readRes(res) {
  const text = res.body ?? ''
  return {
    status: res.statusCode, headers: res.headers, body: text,
    json: text ? JSON.parse(text) : null,
  }
}

async function exact(path, { method = 'GET', headers = {}, body } = {}) {
  const route = host.routes.get(path.split('?')[0])
  assert.ok(route, `exact route registered for ${path}`)
  const raw = body === undefined ? undefined : JSON.stringify(body)
  const response = await route.fetch(new Request('http://127.0.0.1:54641' + path, {
    method, headers, ...(raw !== undefined ? { body: raw } : {}),
  }))
  const text = await response.text()
  return { status: response.status, headers: Object.fromEntries(response.headers), body: text, json: text ? JSON.parse(text) : null }
}

async function prefix(path, { method = 'GET', headers = {}, body, peerKind = 'owner', admit = true } = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body)
  const req = {
    method, url: path, headers: { ...headers }, aborted: false, destroyed: false,
    on(event, fn) {
      if (event === 'data' && raw !== undefined) fn(raw)
      if (event === 'end') fn()
      return this
    },
    destroy() {},
  }
  const res = {
    statusCode: 200, headers: {}, destroyed: false,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v) },
    end(text) { this.body = text },
  }
  const peer = peerKind ? { id: 'synthetic-owner-peer', principal: { kind: peerKind } } : null
  host.setAdmit(candidate => admit && candidate === req && peer ? { peer } : null)
  await host.http.get('/api/orbit').handler(req, res, peer)
  host.setAdmit(null)
  return readRes(res)
}

const atlas = (view, opts = {}) => exact('/api/orbit/atlas?view=' + encodeURIComponent(view), opts)
function failuresPath(view, extra = '') {
  return '/api/orbit/failures?view=' + encodeURIComponent(view) + (extra ? '&' + extra : '')
}
function failures(view, { gen, extra = '', ...opts } = {}) {
  const headers = { ...(opts.headers || {}) }
  if (gen !== undefined) headers['x-memory-generation'] = gen
  return exact(failuresPath(view, extra), { ...opts, headers })
}
function postFailures(view, body, { gen, contentType = 'application/json', ...opts } = {}) {
  const headers = { 'content-type': contentType, ...(opts.headers || {}) }
  if (gen !== undefined) headers['x-memory-generation'] = gen
  return exact(failuresPath(view), { ...opts, method: 'POST', headers, body })
}

const configA = { atlasMode: 'dual', atlasChatKey: 'group:941001', atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' }
const configB = { atlasMode: 'dual', atlasChatKey: 'group:942002', atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' }

// ===========================================================================
// A. HOST CONTRACT (real registerOrbitRoutes, isolated synthetic store)
// ===========================================================================
startHost(configA)

let gD, gQ
await test('HOST 01: atlas desktop/qq empty, valid distinct generations, failureCount 0', async () => {
  const d = await atlas('desktop')
  assert.equal(d.status, 200, d.body)
  assert.equal(d.json.ok, true)
  assert.equal(d.json.version, '0.1.9')
  assert.equal(d.json.view, 'desktop')
  assert.match(d.json.generation, hex32)
  assert.equal(d.json.failureCount, 0)
  assert.deepEqual(d.json.rows, [])
  gD = d.json.generation
  const q = await atlas('qq')
  assert.equal(q.status, 200, q.body)
  assert.equal(q.json.ok, true)
  assert.equal(q.json.view, 'qq')
  assert.match(q.json.generation, hex32)
  assert.notEqual(q.json.generation, gD, 'desktop and QQ generations are distinct')
  assert.equal(q.json.failureCount, 0)
  gQ = q.json.generation
})

await test('HOST 02: failures empty projection shares atlas generation and is no-store JSON', async () => {
  for (const [view, gen] of [['desktop', gD], ['qq', gQ]]) {
    const r = await failures(view, { gen })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.view, view)
    assert.equal(r.json.generation, gen)
    assert.deepEqual(r.json.stats, zeroStats)
    assert.equal(r.json.matched, 0)
    assert.deepEqual(r.json.items, [])
    assert.equal(r.json.offset, 0)
    assert.match(r.headers['content-type'] ?? '', /^application\/json\b/i)
    assert.equal(r.headers['cache-control'], 'no-store')
    assert.equal(Object.hasOwn(r.json, 'events'), false)
  }
})

await test('HOST 03: exact IPC and owner HTTP prefix return identical empty projection', async () => {
  const ex = await failures('desktop', { gen: gD })
  const pr = await prefix(failuresPath('desktop'), { headers: { 'x-memory-generation': gD } })
  assert.equal(pr.status, 200, pr.body)
  assert.deepEqual(pr.json, ex.json)
})

await test('HOST 04: non-owner / revoked owner / non-owner peer get 403 with no items or stats', async () => {
  const nonOwner = await prefix(failuresPath('desktop'), { peerKind: 'user' })
  assert.equal(nonOwner.status, 403, nonOwner.body)
  assert.equal(nonOwner.json.ok, false)
  assert.equal(Object.hasOwn(nonOwner.json, 'items'), false)
  assert.equal(Object.hasOwn(nonOwner.json, 'stats'), false)
  const noPeer = await prefix(failuresPath('desktop'), { peerKind: null })
  assert.equal(noPeer.status, 403, noPeer.body)
  const revoked = await prefix(failuresPath('desktop'), { peerKind: 'owner', admit: false })
  assert.equal(revoked.status, 403, revoked.body)
  assert.equal(revoked.json.ok, false)
  assert.equal(revoked.json.code, 'denied')
  assert.equal(Object.hasOwn(revoked.json, 'items'), false)
  assert.equal(Object.hasOwn(revoked.json, 'stats'), false)
})

await test('HOST 05: stale generation on GET is 409 viewChanged; missing header is allowed and still returns generation', async () => {
  const stale = await failures('desktop', { gen: 'f'.repeat(32) })
  assert.equal(stale.status, 409, stale.body)
  assert.equal(stale.json.ok, false)
  assert.equal(stale.json.code, 'viewChanged')
  assert.equal(Object.hasOwn(stale.json, 'items'), false)
  assert.equal(Object.hasOwn(stale.json, 'stats'), false)
  const missing = await failures('desktop')
  assert.equal(missing.status, 200, missing.body)
  assert.equal(missing.json.generation, gD)
})

await test('HOST 06: malformed failures requests are rejected without data', async () => {
  for (const [path, status] of [
    ['/api/orbit/failures?view=nope', 400],
    ['/api/orbit/failures?view=desktop&view=desktop', 400],
    ['/api/orbit/failures?view=desktop&unknown=1', 400],
    ['/api/orbit/failures', 400],
    ['/api/orbit/failures?view=desktop&limit=0', 400],
    ['/api/orbit/failures?view=desktop&limit=51', 400],
    ['/api/orbit/failures?view=desktop&offset=-1', 400],
    ['/api/orbit/failures?view=desktop&id=short', 400],
  ]) {
    const r = await exact(path)
    assert.equal(r.status, status, `${path} -> ${r.body}`)
    assert.equal(r.json.ok, false)
    assert.equal(Object.hasOwn(r.json, 'items'), false)
  }
  const put = await exact(failuresPath('desktop'), { method: 'PUT', headers: { 'content-type': 'application/json' } })
  assert.equal(put.status, 405, put.body)
})

const P1_TITLE = '合成踩坑-0001'
const P1_KEY = 'req-sheet-0001'
let p1Id
await test('HOST 07: desktop write-back record returns id and current view/generation; stale generation writes nothing', async () => {
  const r = await postFailures('desktop', { action: 'record', title: P1_TITLE, requestId: P1_KEY }, { gen: gD })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.ok, true)
  assert.match(r.json.id, hex32)
  assert.equal(r.json.unchanged, false)
  assert.equal(r.json.view, 'desktop')
  assert.equal(r.json.generation, gD)
  p1Id = r.json.id
  const stale = await postFailures('desktop', { action: 'record', title: '不应写入的合成踩坑', requestId: 'req-sheet-stale-0001' }, { gen: 'a'.repeat(32) })
  assert.equal(stale.status, 409, stale.body)
  assert.equal(stale.json.code, 'viewChanged')
  const after = await atlas('desktop')
  assert.equal(after.json.failureCount, 1, 'stale write did not change atlas failureCount')
})

await test('HOST 08: real maintenance incidents and 13 pitfalls share one projection; atlas failureCount follows total', async () => {
  assert.deepEqual(recordMaintenance('nightly', 'ERROR'), { ok: true })
  for (let i = 2; i <= 13; i++) {
    const r = await postFailures('desktop', { action: 'record', title: `合成踩坑-${String(i).padStart(4, '0')}`, requestId: `req-sheet-${String(i).padStart(4, '0')}` }, { gen: gD })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.ok, true)
  }
  assert.deepEqual(recordMaintenance('nightly', 'ERROR'), { ok: true })
  const a = await atlas('desktop')
  assert.equal(a.json.failureCount, 15)
  const q = await atlas('qq')
  assert.equal(q.json.failureCount, 0, 'desktop incidents do not leak into QQ failureCount')
  const r = await failures('desktop', { gen: gD })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.stats.total, 15)
  assert.equal(r.json.stats.unique, 14)
  assert.equal(r.json.stats.repeated, 1)
  assert.equal(r.json.stats.verified, 0)
  assert.deepEqual(r.json.stats.byKind, { tool: 0, turn: 0, memory: 2, pitfall: 13 })
  // The ledger projection returns stats.total=15 but matched=14 (one repeated
  // memory group is counted twice in total, once in the grouped list). The
  // client must therefore treat stats.total and matched as different numbers.
  assert.equal(r.json.stats.total, 15)
  assert.equal(r.json.matched, 14, 'matched counts groups, stats.total counts occurrences')
  assert.equal(r.json.items.length, 12)
  assert.equal(r.json.offset, 0)
  assert.equal(r.json.stats.total, a.json.failureCount, 'atlas and failures share the same total')
})

await test('HOST 09: pagination, filter, query and id detail over the real ledger', async () => {
  const page2 = await failures('desktop', { gen: gD, extra: 'offset=12' })
  assert.equal(page2.status, 200, page2.body)
  assert.equal(page2.json.matched, 14)
  assert.equal(page2.json.items.length, 2)
  assert.equal(page2.json.offset, 12)
  const beyond = await failures('desktop', { gen: gD, extra: 'offset=100' })
  assert.equal(beyond.status, 200, beyond.body)
  assert.equal(beyond.json.matched, 14)
  assert.deepEqual(beyond.json.items, [])
  assert.equal(beyond.json.offset, 100)
  const one = await failures('desktop', { gen: gD, extra: 'limit=1&offset=1' })
  assert.equal(one.json.items.length, 1)
  assert.equal(one.json.offset, 1)
  const repeat = await failures('desktop', { gen: gD, extra: 'filter=repeat' })
  assert.equal(repeat.json.matched, 1)
  assert.equal(repeat.json.items[0].name, 'nightly')
  assert.equal(repeat.json.items[0].count, 2)
  const verified = await failures('desktop', { gen: gD, extra: 'filter=verified' })
  assert.equal(verified.json.matched, 0)
  const query = await failures('desktop', { gen: gD, extra: 'query=' + encodeURIComponent(P1_TITLE) })
  assert.equal(query.json.matched, 1)
  assert.equal(query.json.items[0].id, p1Id)
  const detail = await failures('desktop', { gen: gD, extra: 'id=' + p1Id })
  assert.equal(detail.json.matched, 1)
  assert.equal(detail.json.items[0].id, p1Id)
  assert.match(detail.json.items[0].revision, hex32)
  assert.equal(detail.json.items[0].sources.length, 1)
})

await test('HOST 10: review -> stale verify conflict -> verify -> withdraw, with counts and errors', async () => {
  const before = (await failures('desktop', { gen: gD, extra: 'id=' + p1Id })).json.items[0]
  const review = await postFailures('desktop', { action: 'review', id: p1Id, revision: before.revision, trigger: '合成触发条件', fix: '合成修复', proof: '合成验证凭据', version: '合成版本' }, { gen: gD })
  assert.equal(review.status, 200, review.body)
  assert.equal(review.json.ok, true)
  assert.equal(review.json.status, 'open')
  const reviewed = (await failures('desktop', { gen: gD, extra: 'id=' + p1Id })).json.items[0]
  assert.notEqual(reviewed.revision, before.revision)
  assert.equal(reviewed.review.fix, '合成修复')
  const stale = await postFailures('desktop', { action: 'verify', id: p1Id, revision: before.revision }, { gen: gD })
  assert.equal(stale.status, 409, stale.body)
  assert.equal(stale.json.ok, false)
  assert.equal(stale.json.code, 'conflict')
  assert.equal(stale.json.view, 'desktop')
  assert.equal(stale.json.generation, gD)
  assert.equal(Object.hasOwn(stale.json, 'items'), false)
  assert.equal((await failures('desktop', { gen: gD, extra: 'id=' + p1Id })).json.items[0].revision, reviewed.revision, 'stale verify changed nothing')
  const verify = await postFailures('desktop', { action: 'verify', id: p1Id, revision: reviewed.revision }, { gen: gD })
  assert.equal(verify.status, 200, verify.body)
  assert.equal(verify.json.status, 'verified')
  const verified = await failures('desktop', { gen: gD, extra: 'id=' + p1Id })
  assert.equal(verified.json.items[0].status, 'verified')
  assert.equal(verified.json.stats.verified, 1)
  assert.equal((await atlas('desktop')).json.failureCount, 15)
  const withdraw = await postFailures('desktop', { action: 'withdraw', id: p1Id, revision: verified.json.items[0].revision }, { gen: gD })
  assert.equal(withdraw.status, 200, withdraw.body)
  assert.equal(withdraw.json.withdrawn, 1)
  const gone = await failures('desktop', { gen: gD, extra: 'id=' + p1Id })
  assert.equal(gone.status, 200, gone.body)
  assert.equal(gone.json.matched, 0)
  assert.deepEqual(gone.json.items, [])
  assert.equal(gone.json.stats.total, 14)
  assert.equal((await atlas('desktop')).json.failureCount, 14)
  const retired = await postFailures('desktop', { action: 'record', title: P1_TITLE, requestId: P1_KEY }, { gen: gD })
  assert.equal(retired.status, 409, retired.body)
  assert.equal(retired.json.code, 'conflict')
})

await test('HOST 11: QQ is read-only; malformed POST bodies rejected without changing ledger', async () => {
  const beforeD = await failures('desktop', { gen: gD })
  const beforeQ = await failures('qq', { gen: gQ })
  const qqPost = await postFailures('qq', { action: 'record', title: 'QQ 不应写入', requestId: 'req-sheet-qq-0001' }, { gen: gQ })
  assert.equal(qqPost.status, 403, qqPost.body)
  assert.equal(qqPost.json.ok, false)
  assert.equal(qqPost.json.code, 'denied')
  assert.deepEqual((await failures('qq', { gen: gQ })).json, beforeQ.json, 'QQ ledger unchanged after denied write')
  assert.deepEqual((await failures('desktop', { gen: gD })).json, beforeD.json, 'desktop ledger unchanged after QQ write attempt')
  const wrongType = await postFailures('desktop', { action: 'record', title: '错误类型', requestId: 'req-sheet-type-0001' }, { gen: gD, contentType: 'text/plain' })
  assert.equal(wrongType.status, 415, wrongType.body)
  const extraKey = await postFailures('desktop', { action: 'record', title: '多余键', requestId: 'req-sheet-extra-0001', unexpected: true }, { gen: gD })
  assert.equal(extraKey.status, 400, extraKey.body)
  const badToken = await postFailures('desktop', { action: 'record', title: '坏请求号', requestId: '短' }, { gen: gD })
  assert.equal(badToken.status, 400, badToken.body)
  assert.deepEqual((await failures('desktop', { gen: gD })).json, beforeD.json, 'rejected POST bodies changed nothing')
})

await test('HOST 12: owner prefix POST works and updates atlas total', async () => {
  const before = (await atlas('desktop')).json.failureCount
  const r = await prefix(failuresPath('desktop'), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-memory-generation': gD },
    body: { action: 'record', title: '前缀通道合成踩坑', requestId: 'req-sheet-prefix-0001' },
  })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.view, 'desktop')
  assert.equal(r.json.generation, gD)
  assert.equal((await atlas('desktop')).json.failureCount, before + 1)
})

await test('HOST 13: QQ rebind changes generation; old generation gets 409 and new generation sees an empty QQ partition', async () => {
  const oldQ = await failures('qq', { gen: gQ })
  assert.equal(oldQ.status, 200)
  await stopHost()
  startHost(configB)
  const a = await atlas('qq')
  assert.equal(a.status, 200, a.body)
  assert.match(a.json.generation, hex32)
  assert.notEqual(a.json.generation, gQ, 'rebind produces a new QQ generation')
  const stale = await failures('qq', { gen: gQ })
  assert.equal(stale.status, 409, stale.body)
  assert.equal(stale.json.code, 'viewChanged')
  assert.equal(Object.hasOwn(stale.json, 'items'), false)
  const fresh = await failures('qq', { gen: a.json.generation })
  assert.equal(fresh.status, 200, fresh.body)
  assert.deepEqual(fresh.json.stats, zeroStats)
  assert.equal(fresh.json.matched, 0)
  assert.equal(fresh.json.generation, a.json.generation)
  const desktop = await atlas('desktop')
  assert.equal(desktop.status, 200, desktop.body)
  gD = desktop.json.generation
})

await test('HOST 14: a fresh process generates a different generation and rejects the previous process generation', async () => {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child-generation', '--old-generation=' + gD], {
    cwd: HERE, encoding: 'utf8', timeout: 60000, windowsHide: true,
  })
  assert.equal(child.status, 0, `child exit ${child.status}: ${child.stderr || child.stdout}`)
  let out
  try { out = JSON.parse(String(child.stdout).trim().split(/\r?\n/).at(-1)) } catch { assert.fail('child output not JSON: ' + child.stdout) }
  assert.match(out.generation, hex32)
  assert.notEqual(out.generation, gD, 'new process has a new display generation')
  assert.equal(out.staleStatus, 409)
  assert.equal(out.staleCode, 'viewChanged')
  assert.equal(out.staleHasItems, false)
  assert.equal(out.freshStatus, 200)
  assert.equal(out.freshGeneration, out.generation)
  assert.equal(out.freshTotal, 0)
})

await test('HOST 15: unbound / invalid chat key returns 409 atlasChatUnbound; desktop-only mode returns 403 desktopOnly for QQ', async () => {
  await stopHost()
  startHost({ atlasMode: 'dual', atlasChatKey: '', atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' })
  const a = await atlas('qq')
  assert.equal(a.status, 409, a.body)
  assert.equal(a.json.error, 'atlasChatUnbound')
  const f = await failures('qq', { gen: gQ })
  assert.equal(f.status, 409, f.body)
  assert.equal(f.json.code, 'atlasChatUnbound')
  assert.equal((await atlas('desktop')).status, 200, 'desktop remains readable when QQ is unbound')
  await stopHost()
  startHost({ atlasMode: 'desktop', atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' })
  const a2 = await atlas('qq')
  assert.equal(a2.status, 403, a2.body)
  assert.equal(a2.json.error, 'desktopOnly')
  const f2 = await failures('qq', { gen: gQ })
  assert.equal(f2.status, 403, f2.body)
  assert.equal(f2.json.code, 'desktopOnly')
  assert.equal((await atlas('desktop')).status, 200)
  await stopHost()
})

await test('HOST 16: idempotent replay, conflicting reuse and concurrent duplicate writes never duplicate a pitfall', async () => {
  startHost(configA)
  const before = (await atlas('desktop')).json.failureCount
  const key = 'req-sheet-idem-0001'
  const first = await postFailures('desktop', { action: 'record', title: '幂等合成踩坑', requestId: key })
  assert.equal(first.status, 200, first.body)
  assert.equal(first.json.unchanged, false)
  const replay = await postFailures('desktop', { action: 'record', title: ' 幂等合成踩坑 ', requestId: key })
  assert.equal(replay.status, 200, replay.body)
  assert.equal(replay.json.unchanged, true)
  assert.equal(replay.json.id, first.json.id)
  assert.equal((await atlas('desktop')).json.failureCount, before + 1, 'replay did not add an occurrence')
  const conflict = await postFailures('desktop', { action: 'record', title: '同键不同标题', requestId: key })
  assert.equal(conflict.status, 409, conflict.body)
  assert.equal(conflict.json.code, 'conflict')
  assert.equal((await atlas('desktop')).json.failureCount, before + 1)
  const ckey = 'req-sheet-concurrent-0001'
  const [a, b] = await Promise.all([
    postFailures('desktop', { action: 'record', title: '并发合成踩坑', requestId: ckey }),
    postFailures('desktop', { action: 'record', title: '并发合成踩坑', requestId: ckey }),
  ])
  for (const r of [a, b]) assert.ok(r.status === 200 || r.status === 409 || r.status === 503, `unexpected concurrent status ${r.status}: ${r.body}`)
  const okOnes = [a, b].filter(r => r.status === 200)
  assert.ok(okOnes.length >= 1, `at least one concurrent write succeeded: ${a.body} / ${b.body}`)
  const after = await failures('desktop', { gen: (await atlas('desktop')).json.generation, extra: 'query=' + encodeURIComponent('并发合成踩坑') })
  assert.equal(after.json.matched, 1, 'concurrent duplicate produced exactly one group')
  assert.equal(after.json.items[0].count, 1, 'concurrent duplicate produced exactly one occurrence')
  assert.equal((await atlas('desktop')).json.failureCount, before + 2)
})

await test('HOST 17: verify without evidence -> 400 evidence-required; read/write remain consistent', async () => {
  const list = await failures('desktop', { gen: (await atlas('desktop')).json.generation, extra: 'filter=repeat' })
  assert.equal(list.status, 200, list.body)
  assert.ok(list.json.items.length >= 1)
  const mem = list.json.items.find(g => g.kind === 'memory')
  assert.ok(mem, 'a repeated memory incident exists')
  const r = await postFailures('desktop', { action: 'verify', id: mem.id, revision: mem.revision }, { gen: (await atlas('desktop')).json.generation })
  assert.equal(r.status, 400, r.body)
  assert.equal(r.json.ok, false)
  assert.equal(r.json.code, 'evidence-required')
  assert.equal(Object.hasOwn(r.json, 'items'), false)
})

await test('HOST 18: corrupt ledger -> 503 unavailable with no cached rows; explicit repair restores the same projection', async () => {
  const { readdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const dir = join(store.ROOT, 'failures')
  const gen = (await atlas('desktop')).json.generation
  const good = await failures('desktop', { gen })
  assert.equal(good.status, 200, good.body)
  const files = readdirSync(dir).filter(n => n.endsWith('.json'))
  const snapshot = new Map(files.map(n => [n, readFileSync(join(dir, n))]))
  // Corrupt the partition whose totals match the desktop projection (the one with desktop events).
  let desktopFile = null
  for (const [name, bytes] of snapshot) {
    const data = JSON.parse(bytes.toString('utf8'))
    if (data.events.some(e => e.kind === 'pitfall')) desktopFile = name
  }
  assert.ok(desktopFile, 'desktop ledger file found')
  const healthy = snapshot.get(desktopFile)
  const badBytes = Buffer.from('{"v":1,"partition":"wrong","events":[', 'utf8')
  writeFileSync(join(dir, desktopFile), badBytes)
  const bad = await failures('desktop', { gen })
  assert.equal(bad.status, 503, bad.body)
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.code, 'unavailable')
  assert.equal(Object.hasOwn(bad.json, 'items'), false)
  assert.equal(Object.hasOwn(bad.json, 'stats'), false)
  const badPost = await postFailures('desktop', { action: 'record', title: '坏盘不得覆盖', requestId: 'req-sheet-corrupt-0001' }, { gen })
  assert.equal(badPost.status, 503, badPost.body)
  assert.equal(badPost.json.ok, false)
  assert.deepEqual(readFileSync(join(dir, desktopFile)), badBytes, 'corrupt ledger bytes untouched')
  // The atlas failureCount degrades to null, not a stale total.
  const a = await atlas('desktop')
  assert.equal(a.status, 200, a.body)
  assert.equal(a.json.failureCount, null)
  writeFileSync(join(dir, desktopFile), healthy)
  const restored = await failures('desktop', { gen })
  assert.equal(restored.status, 200, restored.body)
  assert.deepEqual(restored.json, good.json, 'after repair the same projection is available again')
})

await test('HOST 19: plugin restart in the same process keeps generation and data; stale header still rejected', async () => {
  const gen = (await atlas('desktop')).json.generation
  const before = await failures('desktop', { gen })
  await stopHost()
  startHost(configA)
  const a = await atlas('desktop')
  assert.equal(a.status, 200, a.body)
  assert.equal(a.json.generation, gen, 'same process salt and config -> same display generation')
  const after = await failures('desktop', { gen })
  assert.equal(after.status, 200, after.body)
  assert.deepEqual(after.json, before.json)
})

// ===========================================================================
// B. CLIENT (pure logic executed in vm + source wiring only; no DOM/React)
// ===========================================================================
const clientArg = argValue('--client')
const clientPath = clientArg ? (isAbsolute(clientArg) ? clientArg : resolve(process.cwd(), clientArg)) : DEFAULT_CLIENT
assert.ok(existsSync(clientPath), `client not found: ${clientPath}`)
const clientSource = readFileSync(clientPath, 'utf8')
const clientInfo = {
  path: clientPath,
  relative: relative(process.cwd(), clientPath).split(sep).join('/'),
  bytes: statSync(clientPath).size,
  sha256: sha256(clientPath),
  role: resolve(clientPath) === resolve(DEFAULT_CLIENT) ? 'local-r3' : 'candidate',
}

// Extract named function declarations without executing the bundle or touching
// any DOM. Only self-contained pure helpers are allowed into the vm context.
function extractFunction(source, name) {
  const re = new RegExp(`function\\s+${name}\\s*\\(`)
  const m = re.exec(source)
  if (!m) throw new Error(`pure function not found: ${name}`)
  const openParen = source.indexOf('(', m.index)
  let depth = 0, i = openParen
  for (; i < source.length; i++) {
    if (source[i] === '(') depth++
    else if (source[i] === ')') { depth--; if (depth === 0) break }
  }
  const openBrace = source.indexOf('{', i)
  if (openBrace < 0) throw new Error(`no body for ${name}`)
  depth = 0
  for (let j = openBrace; j < source.length; j++) {
    if (source[j] === '{') depth++
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(m.index, j + 1) }
  }
  throw new Error(`unbalanced body for ${name}`)
}
function pureContext(names) {
  const defs = names.map(n => extractFunction(clientSource, n)).join('\n')
  const sandbox = Object.create(null)
  vm.createContext(sandbox)
  vm.runInContext(defs, sandbox, { timeout: 1000 })
  return sandbox
}
// Candidate helpers are declared beside validGeneration/matchesView, before
// mountSurvey. Evaluate only that contiguous pure block; never the bundle.
function helperBlockContext() {
  const start = clientSource.indexOf('function validGeneration(')
  const end = clientSource.indexOf('function mountSurvey(', start)
  if (start < 0 || end < 0 || end <= start) throw new Error('pure helper block not found')
  const block = clientSource.slice(start, end)
  const sandbox = Object.assign(Object.create(null), {API:'/api/orbit',AbortController,URLSearchParams,setTimeout,clearTimeout})
  vm.createContext(sandbox)
  vm.runInContext(block, sandbox, { timeout: 1000 })
  return { sandbox, block }
}
function hasHelper(name) {
  try { return typeof helperBlockContext().sandbox[name] === 'function' } catch { return false }
}

await test('CLIENT 01: pure generation/view predicates (validGeneration, matchesView)', async () => {
  const p = pureContext(['validGeneration', 'matchesView'])
  const g = '0123456789abcdef0123456789abcdef'
  assert.equal(p.validGeneration(g), true)
  assert.equal(p.validGeneration(g.toUpperCase()), false)
  assert.equal(p.validGeneration('abc'), false)
  assert.equal(p.validGeneration(null), false)
  assert.equal(p.matchesView({ generation: g, view: 'desktop' }, { generation: g, view: 'desktop' }), true)
  assert.equal(p.matchesView({ generation: g, view: 'desktop' }, { generation: g, view: 'qq' }), false)
  assert.equal(p.matchesView({ generation: g, view: 'desktop' }, { generation: 'f'.repeat(32), view: 'desktop' }), false)
  assert.equal(p.matchesView({ generation: 'bad', view: 'desktop' }, { generation: 'bad', view: 'desktop' }), false)
})

await test('CLIENT 02: pure paging/saving helpers (pageOfIssues, savingReview)', async () => {
  const p = pureContext(['pageOfIssues', 'savingReview'])
  assert.equal(p.pageOfIssues(0, 15), 0)
  assert.equal(p.pageOfIssues(12, 15), 12)
  assert.equal(p.pageOfIssues(24, 15), 12)
  assert.equal(p.pageOfIssues(100, 15), 12)
  assert.equal(p.pageOfIssues(24, 25), 24)
  assert.equal(p.pageOfIssues(12, 13), 12)
  assert.equal(p.pageOfIssues(0, 0), 0)
  assert.equal(p.savingReview({ type: 'failures', busy: true, saving: true }), true)
  assert.equal(p.savingReview({ type: 'failures', busy: true, saving: false }), false)
  assert.equal(p.savingReview({ type: 'detail', busy: true, saving: true }), false)
  assert.equal(p.savingReview(null), false)
})

const G1 = '0123456789abcdef0123456789abcdef'
const G2 = 'fedcba9876543210fedcba9876543210'
const CANDIDATE_MISSING = []
async function candidateTest(name, fn) {
  if (!hasHelper('failureResponse') || !hasHelper('failureInvalidated') || !hasHelper('failureRetryPlan')) {
    CANDIDATE_MISSING.push(name)
    results.push({ name, ok: true, skipped: 'candidate-only helper not present in this client' })
    return
  }
  await test(name, fn)
}

await candidateTest('CLIENT C01: failureResponse classifies 403 / viewChanged / atlasChatUnbound / generation or view mismatch as invalidated', async () => {
  const { sandbox: p } = helperBlockContext()
  const snap = { generation: G1, view: 'desktop' }
  assert.equal(p.failureResponse({ status: 403, ok: false }, { ok: false, code: 'denied' }, snap), 'invalidated')
  assert.equal(p.failureResponse({ status: 403, ok: false }, null, snap), 'invalidated', '403 with empty body')
  assert.equal(p.failureResponse({ status: 409, ok: false }, { ok: false, code: 'viewChanged' }, snap), 'invalidated')
  assert.equal(p.failureResponse({ status: 409, ok: false }, { ok: false, code: 'atlasChatUnbound' }, snap), 'invalidated')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, generation: G2, view: 'desktop' }, snap), 'invalidated', 'other generation')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, generation: G1, view: 'qq' }, snap), 'invalidated', 'other view')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, view: 'desktop' }, snap), 'invalidated', 'missing generation')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, generation: 'bad', view: 'desktop' }, snap), 'invalidated', 'malformed generation')
  assert.equal(p.failureResponse({ status: 200, ok: true }, null, snap), 'invalidated', 'successful response with no JSON projection')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, generation: G1, view: 'desktop' }, { generation: 'bad', view: 'desktop' }), 'invalidated', 'snapshot generation itself invalid')
})

await candidateTest('CLIENT C02: failureResponse returns ok only for matching successful ok payloads; everything else is error', async () => {
  const { sandbox: p } = helperBlockContext()
  const snap = { generation: G1, view: 'desktop' }
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: true, generation: G1, view: 'desktop', items: [], stats: zeroStats, matched: 0 }, snap), 'ok')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: false, code: 'conflict', view: 'desktop', generation: G1 }, snap), 'error', 'logical conflict with matching view is a retryable error, not invalidation')
  assert.equal(p.failureResponse({ status: 409, ok: false }, { ok: false, code: 'conflict' }, snap), 'error')
  assert.equal(p.failureResponse({ status: 409, ok: false }, { ok: false, code: 'busy' }, snap), 'error')
  assert.equal(p.failureResponse({ status: 503, ok: false }, { ok: false, code: 'unavailable' }, snap), 'error')
  assert.equal(p.failureResponse({ status: 500, ok: false }, null, snap), 'error', 'empty error body')
  assert.equal(p.failureResponse({ status: 200, ok: true }, { ok: false, code: 'denied', view: 'desktop', generation: G1 }, snap), 'error')
})

await candidateTest('CLIENT C03: failureInvalidated synchronously drops old result/draft/error/busy/confirm and marks the sheet retryable', async () => {
  const { sandbox: p } = helperBlockContext()
  const d = {
    type: 'failures', busy: true, saving: true, confirm: true, invalidated: false, retryGeneration: G1,
    result: { ok: true, stats: { total: 3 }, matched: 3, items: [{ id: 'old', name: '旧列表', sources: [] }] },
    draft: { trigger: '旧草稿', fix: '不应保留' }, error: 'failRead', id: 'old', query: 'old', filter: 'open', offset: 12,
  }
  p.failureInvalidated(d)
  assert.equal(d.result, null, 'old list is gone immediately')
  assert.equal(d.draft, null, 'old draft is gone immediately')
  assert.equal(d.error, '', 'old error cleared')
  assert.equal(d.busy, false)
  assert.equal(d.confirm, false)
  assert.equal(d.invalidated, true)
  assert.equal(d.retryGeneration, null)
  assert.equal(JSON.stringify(d).includes('旧列表'), false, 'no old list text retained in the state object')
  assert.equal(JSON.stringify(d).includes('旧草稿'), false, 'no old draft text retained in the state object')
  assert.doesNotThrow(() => p.failureInvalidated(null))
  assert.doesNotThrow(() => p.failureInvalidated(undefined))
  assert.doesNotThrow(() => p.failureInvalidated({ type: 'detail', result: { ok: true }, busy: true }))
})

await candidateTest('CLIENT C04: failureRetryPlan allows retry only for an invalidated, non-pending sheet with a valid current generation', async () => {
  const { sandbox: p } = helperBlockContext()
  const d = { type: 'failures', invalidated: true, busy: false }
  assert.deepEqual({ ...p.failureRetryPlan(d, G2) }, { allowed: true, generation: G2 })
  for (const bad of ['', 'abc', G2.toUpperCase(), null, undefined, 123]) {
    const r = p.failureRetryPlan(d, bad)
    assert.equal(r.allowed, false, `generation ${String(bad)} must not be accepted`)
  }
  assert.equal(p.failureRetryPlan({ ...d, invalidated: false }, G2).allowed, false, 'non-invalidated sheet does not take the revalidation path')
  assert.equal(p.failureRetryPlan({ ...d, busy: true }, G2).allowed, false, 'pending request blocks a second retry')
  assert.equal(p.failureRetryPlan(null, G2).allowed, false)
  assert.equal(p.failureRetryPlan(undefined, G2).allowed, false)
  const r = p.failureRetryPlan(d, G2)
  assert.equal(Object.hasOwn(r, 'write'), false, 'retry plan carries no write body')
  assert.equal(Object.hasOwn(r, 'method'), false, 'retry plan carries no POST')
})

// Candidate wiring checks. These only inspect source text; they never execute
// the bundle, and are reported as candidate-only when the helper is absent.
function candidateCheck(name, fn) {
  if (!hasHelper('failureResponse')) {
    CANDIDATE_MISSING.push(name)
    results.push({ name, ok: true, skipped: 'candidate-only wiring not present in this client' })
    return
  }
  sourceCheck(name, fn)
}

candidateCheck('CLIENT C05: list, write and source checks route invalidation to the same notice', () => {
  const start = clientSource.indexOf('async function failureFetch(')
  const end = clientSource.indexOf('function failureAction(', start)
  assert.ok(start > 0 && end > start, 'failureFetch region located')
  const body = clientSource.slice(start, end)
  assert.match(body, /failureResponse\(/, 'uses failureResponse')
  assert.match(body, /res\.json\(\)\.catch\(\(\)=>null\)/, 'non-JSON 403 still reaches the classifier')
  assert.match(body, /verdict==='invalidated'\)return expireReview\(\)/)
  assert.match(body, /!matchesView\(snapshot,live\).*return expireReview\(\)/, 'source link also expires')
  assert.equal(/go\('invalidated'\)/.test(body), false, 'failures never navigate away on invalidation')
  assert.equal(/change\('desktop'\)/.test(body), false, 'failureFetch never forces identity change')
})

candidateCheck('CLIENT C06: invalidated state renders a retry button in the failures sheet (not a blank body)', () => {
  const start = clientSource.indexOf('function failureBody(')
  const end = clientSource.indexOf('async function failureFetch(', start)
  assert.ok(start > 0 && end > start, 'failureBody region located')
  const body = clientSource.slice(start, end)
  assert.match(body, /d\.invalidated/, 'failureBody branches on invalidated')
  assert.match(body, /failureButton\('retry'|failureButton\('reload'|data-a="failure:(retry|reload)"/, 'retry/reload control rendered')
})

candidateCheck('CLIENT C07: failures panel skips the entry animation while other panels keep it', () => {
  const start = clientSource.indexOf('function paintPanel(')
  const end = clientSource.indexOf('function listBody(', start)
  assert.ok(start > 0 && end > start, 'paintPanel region located')
  const body = clientSource.slice(start, end)
  // Candidate must gate panelEntrance.play() so failures never replays it,
  // while other panel types still reach play().
  assert.match(body, /if\s*\(\s*animate\s*&&\s*d\.type\s*!==\s*'failures'\s*\)\s*panelEntrance\.play\(\)/, 'failures excluded from panel entrance replay')
  assert.match(body, /else\s+inkMotion\.cancel\(\)/, 'non-animated repaint still cancels ink motion')
  const plays = body.match(/panelEntrance\.play\(\)/g) || []
  assert.equal(plays.length, 1, 'panelEntrance.play() still exists for non-failures panels and only at the gated call')
  assert.match(body, /if\(animate&&d\.type!=='failures'\)panelEntrance\.play\(\);else inkMotion\.cancel\(\)/, 'other panel types keep the original entrance animation')
})

candidateCheck('CLIENT C08: retry accepts only a fresh full atlas projection for the same view/mode/name', () => {
  const { sandbox: p } = helperBlockContext()
  assert.equal(typeof p.failureFreshSnapshot, 'function', 'failureFreshSnapshot pure helper present')
  const snap = { view: 'desktop', mode: 'dual', name: '合成桌面', generation: G1 }
  const fresh = {
    ok: true, version: '0.1.9', view: 'desktop', mode: 'dual', name: '合成桌面', generation: G2,
    rows: [], samples: [], events: [], now: 1234567890,
  }
  assert.equal(p.failureFreshSnapshot(snap, fresh), true)
  assert.equal(p.failureFreshSnapshot(snap, { ...fresh, generation: G1 }), true, 'same-process retry keeps the same generation')
  for (const [label, bad] of [
    ['not ok', { ...fresh, ok: false }],
    ['wrong version', { ...fresh, version: '0.1.8' }],
    ['wrong view', { ...fresh, view: 'qq' }],
    ['wrong mode', { ...fresh, mode: 'desktop' }],
    ['wrong name', { ...fresh, name: '别的名字' }],
    ['missing generation', { ...fresh, generation: undefined }],
    ['malformed generation', { ...fresh, generation: 'xyz' }],
    ['missing rows', { ...fresh, rows: undefined }],
    ['missing samples', { ...fresh, samples: undefined }],
    ['missing events', { ...fresh, events: undefined }],
    ['missing now', { ...fresh, now: undefined }],
    ['null payload', null],
    ['undefined payload', undefined],
  ]) assert.equal(p.failureFreshSnapshot(snap, bad), false, `must reject: ${label}`)
  assert.equal(p.failureFreshSnapshot(null, fresh), false)
  assert.equal(p.failureFreshSnapshot(undefined, fresh), false)
})

candidateCheck('CLIENT C09: retry is read-only and rebuilds all indices only after fresh atlas + matching failures', () => {
  const start = clientSource.indexOf('async function failureRetry(')
  const end = clientSource.indexOf('function failurePage(', start)
  assert.ok(start > 0 && end > start, 'failureRetry region located')
  const body = clientSource.slice(start, end)
  assert.match(body, /failureRetryPlan\(d,snapshot\.generation\)/, 'retry goes through failureRetryPlan')
  assert.match(body, /read\(API\+'\/atlas\?view='\+snapshot\.view/, 'first reads fresh atlas for the same view')
  assert.match(body, /failureFreshSnapshot\(snapshot,fresh\)/, 'strictly validates the fresh atlas snapshot')
  assert.match(body, /read\(API\+'\/failures\?'\+params,\{\.\.\.options,headers:\{'x-memory-generation':fresh\.generation\}\}\)/, 'then reads failures with the fresh generation')
  assert.match(body, /failureResponse\(listRes,result,fresh\)!=='ok'/, 'retry result must pass strict view/generation validation')
  assert.equal(/method\s*:\s*'POST'/.test(body), false, 'retry never issues POST')
  assert.equal(/\bbody\s*:/.test(body), false, 'retry never carries a write body')
  assert.doesNotMatch(clientSource, /\bsnapshot\s*=\s*fresh\b/, 'must never rebase a stale record index')
  assert.match(clientSource, /await failureRetry\(d,identity,gate\)\s+if\(!gate\.aborted&&holding&&reads\.current\(ticket\)\)\{install\(fresh,\{result,fromConsole\}\);applied=true\}/)
  assert.match(clientSource, /mountSurvey\(frame,snapshot,go,memo,lifetime.signal,route,holdReview,review\)/)
  assert.equal((body.match(/controller.signal.aborted/g)||[]).length,2)
})

candidateCheck('CLIENT C10: old actions are inert; notice only offers reload or close', () => {
  const start = clientSource.indexOf('function failureAction(')
  const end = clientSource.indexOf('function summaryPanel(', start)
  assert.ok(start > 0 && end > start, 'failureAction region located')
  const body = clientSource.slice(start, end)
  assert.match(body, /if\(d.busy\|\|d.invalidated\|\|signal.aborted\|\|s.panel!==d\)return/)
  const hold=clientSource.slice(clientSource.indexOf('function holdReview('),clientSource.indexOf('function install(snapshot,review)'))
  assert.match(hold,/retry.addEventListener\('click'/);assert.match(hold,/close.addEventListener\('click'/)
  assert.doesNotMatch(hold,/failureFetch|method:|POST|change\('desktop'/)
})

candidateCheck('CLIENT C11: invalidation clears every old projection, preserves console route only, and shows a stable notice', () => {
  const start = clientSource.indexOf('function expireReview(')
  const end = clientSource.indexOf('function failureAction(', start)
  assert.ok(start > 0 && end > start, 'failureFetch region located')
  const fetchBody = clientSource.slice(start, end)
  const invalidateBody=fetchBody.slice(0,fetchBody.indexOf('async function failureFetch('))
  assert.match(invalidateBody,/for\(const item of chain\)failureInvalidated\(item\)/)
  assert.match(invalidateBody,/s.stack.length=0/)
  assert.match(invalidateBody,/holdReview\(\{view,mode,name,generation\},fromConsole\)/)
  assert.match(invalidateBody,/writing\?'failUnconfirmed':'failInvalidated'/)
  assert.match(clientSource,/if\(review.fromConsole\)s.stack.push\(\{type:'console'/)
  assert.match(clientSource,/frame.replaceChildren\(layer\);layer.replaceChildren\(sheet\)/)
  assert.equal(/closePanel\(|go\(|change\(/.test(invalidateBody), false, 'invalidation does not close the sheet, rebuild the survey or change identity')
  assert.match(invalidateBody, /paintPanel\(\)/, 'repaints the same sheet without animate=true')
  assert.equal(/paintPanel\(true\)/.test(fetchBody), false, 'failureFetch never replays the entrance animation on success, error or invalidation')
  const retryStart = clientSource.indexOf('async function failureRetry(')
  const retryEnd = clientSource.indexOf('function failurePage(', retryStart)
  const retryBody = clientSource.slice(retryStart, retryEnd)
  assert.equal(/paintPanel\(true\)/.test(retryBody), false, 'failureRetry never replays the entrance animation')
})

candidateCheck('CLIENT C12: poll freezes an open review, ignores late responses, and disposes its handlers',()=>{
  assert.match(clientSource,/if\(owner.expireReview\(\)\)return/)
  assert.match(clientSource,/if\(!expireReview\(\)\)go\('invalidated'\)/)
  assert.match(clientSource,/!disposed&&!signal\.aborted&&drawing===owner&&reads\.current\(ticket\)\)owner\.update\(response\)/)
  assert.match(clientSource,/if\(disposed\|\|signal\.aborted\|\|drawing!==owner\|\|!reads\.current\(ticket\)\)return/)
  assert.match(clientSource,/drawing===owner\)next=setTimeout\(poll,5500\)/)
  assert.match(clientSource,/lifetime\?\.abort\(\);drawing\?\.stop\(\);drawing=null/)
  assert.match(clientSource,/s.panel.busy\|\|s.panel.draft\|\|e.detail>1/)
})

const expiredSheet=()=>({type:'failures',invalidated:true,busy:false})
const sameDesktop={view:'desktop',mode:'dual',name:configA.atlasDesktopName,generation:G1}
const asFetch=(url,opts)=>host.routes.get(url.split('?')[0]).fetch(new Request('http://127.0.0.1:54641'+url,opts))
await candidateTest('CLIENT C13: execute retry against the actual test Host, GET only, counts unchanged',async()=>{
  const {sandbox:p}=helperBlockContext(),calls=[]
  const before=await failures('desktop'),d=expiredSheet()
  const {fresh,result}=await p.failureRetry(d,sameDesktop,new AbortController().signal,async(url,o)=>{
    assert.equal(o.method??'GET','GET');assert.equal(o.body,undefined);assert.equal(o.cache,'no-store')
    if(calls.length)assert.equal(o.headers['x-memory-generation'],before.json.generation)
    calls.push(url);return asFetch(url,o)
  })
  assert.deepEqual(calls,['/api/orbit/atlas?view=desktop','/api/orbit/failures?view=desktop'])
  assert.equal(result.generation,fresh.generation);assert.equal(result.stats.total,fresh.failureCount)
  assert.deepEqual(result,before.json);assert.equal(d.busy,false)
  assert.deepEqual((await failures('desktop')).json,before.json)
})
await candidateTest('CLIENT C14: same display name does not allow cross-binding QQ continuation',async()=>{
  const {sandbox:p}=helperBlockContext(),live=(await atlas('qq')).json
  const stale={...live,generation:G1},seen=[]
  await assert.rejects(p.failureRetry(expiredSheet(),stale,new AbortController().signal,(url,o)=>{
    seen.push(url);return asFetch(url,o)
  }),/viewChanged/)
  assert.deepEqual(seen,['/api/orbit/atlas?view=qq'])
  const {result}=await p.failureRetry(expiredSheet(),live,new AbortController().signal,asFetch)
  assert.equal(result.view,'qq');assert.equal(result.stats.total,0)
})
await candidateTest('CLIENT C15: cancellation on either response and double retry are ignored',async()=>{
  const {sandbox:p}=helperBlockContext()
  for(const limit of [1,2]){
    const gate=new AbortController(),d=expiredSheet();let calls=0
    const inFlight=p.failureRetry(d,sameDesktop,gate.signal,async(url,o)=>{
      const r=await asFetch(url,o);if(++calls===limit)gate.abort();return r
    })
    await assert.rejects(p.failureRetry(d,sameDesktop,gate.signal,asFetch),/inactive/)
    await assert.rejects(inFlight,/viewChanged/);assert.equal(calls,limit);assert.equal(d.busy,false)
  }
})
await candidateTest('CLIENT C16: malformed pages and changed view on second read cannot be installed',async()=>{
  const {sandbox:p}=helperBlockContext(),good=(await failures('desktop')).json
  for(const bad of [null,{...good,stats:{total:99}},{...good,items:[{}]},{...good,offset:12},{...good,view:'qq'},{...good,generation:G1}]){
    const gate=new AbortController(),d=expiredSheet()
    await assert.rejects(p.failureRetry(d,sameDesktop,gate.signal,(url,o)=>url.includes('/atlas?')?asFetch(url,o):Promise.resolve(Response.json(bad))),/viewChanged/)
    assert.equal(d.busy,false);assert.equal(d.invalidated,true)
  }
})
await candidateTest('CLIENT C17: timed read aborts a stalled transport and rejects cancelled work',async()=>{
  const {sandbox:p}=helperBlockContext(),gate=new AbortController()
  let child
  const hanging=s=>{child=s;return new Promise(()=>{})}
  await assert.rejects(p.timedAtlasRead(gate.signal,hanging,15),/timeout/);assert.equal(child.aborted,true)
  assert.equal(await p.timedAtlasRead(gate.signal,async()=>42,1000),42)
  const pending=p.timedAtlasRead(gate.signal,hanging,2000);gate.abort()
  await assert.rejects(pending,/timeout/);assert.equal(child.aborted,true)
  await assert.rejects(p.timedAtlasRead(gate.signal,hanging,2000),/inactive/)
})
await candidateTest('CLIENT C18: past proof remains read-only when editing a recurrence',async()=>{
  const {sandbox:p}=helperBlockContext(),review={fix:'fix',proof:'old proof'}
  assert.equal(p.reviewDraft({status:'recurred',review}).proof,'')
  assert.equal(p.reviewDraft({status:'verified',review}).proof,'old proof')
  assert.equal(review.proof,'old proof')
})
candidateCheck('CLIENT C19: hidden chat discards old projection; restore performs full bounded read',()=>{
  const code=clientSource.slice(clientSource.indexOf('function SurveySurface('),clientSource.indexOf('function validGeneration('))
  assert.match(code,/visibilitychange',syncVisibility/);assert.match(code,/ResizeObserver\(syncVisibility\)/)
  assert.match(code,/initial\?\.abort\(\);initial=null;forget\(\)/);assert.match(code,/else void loadAtlas\(\)/)
  assert.match(code,/timedAtlasRead\(lifetime.signal,gate=>request\(true,gate\),8000\)/)
  assert.match(code,/initial===load&&!suspended&&!signal\.aborted&&reads\.current\(ticket\)\)\{install\(snapshot\);applied=true\}/)
  assert.match(code,/reads\.hide\(\)\s*initial\?\.abort\(\);initial=null;forget\(\)/)
  assert.match(code,/reads\.resume\(suspended,holding,initial,drawing,false\)==='load'\)void loadAtlas\(\)/)
})
await candidateTest('CLIENT C20: mixed host versions never re-label personality samples as chat data',async()=>{
  const {sandbox:p}=helperBlockContext(),legacy={view:'qq',samples:[{at:1,drives:{joy:12}}]}
  for(const sampleScope of [undefined,'personality','other','chat-session-v2']){
    assert.equal(p.scopedAtlasSamples({...legacy,sampleScope}).samples.length,0)
  }
  assert.equal(p.scopedAtlasSamples({...legacy,sampleScope:'chat-session-v1'}).samples,legacy.samples)
  assert.equal(p.scopedAtlasSamples({...legacy,view:'desktop'}).samples,legacy.samples)
  assert.match(clientSource,/return trace\?data:scopedAtlasSamples\(data\)/)
  assert.match(clientSource,/return \{fresh:scopedAtlasSamples\(fresh\),result\}/)
})
await stopHost()

function sourceCheck(name, fn) {
  results.push({ name, ok: false, error: '', ...(() => { try { const detail = fn(); return { ok: true, detail } } catch (e) { return { ok: false, error: String(e.message || e) } } })() })
}

sourceCheck('CLIENT S01: graph node and console both open the shared failures sheet', () => {
  assert.match(clientSource, /function failureNode\(\)\{[^}]*btn\('failures'/, 'graph node button data-a=failures')
  assert.match(clientSource, /function summaryPanel\([^)]*\)\{[\s\S]*?btn\('failures'/, 'console summary failures button')
  assert.match(clientSource, /case 'failures':openPanel\(\{type:'failures'/, 'action failures opens failures panel')
})

sourceCheck('CLIENT S02: failures fetch sends view and x-memory-generation from the atlas snapshot', () => {
  const fromSnapshot = /x-memory-generation':snapshot\.generation/.test(clientSource)
  const fromBase = /const base=failureBase\|\|snapshot/.test(clientSource) && /x-memory-generation':base\.generation/.test(clientSource)
  assert.ok(fromSnapshot || fromBase, 'generation header wiring comes from the current snapshot/base')
  assert.match(clientSource, /new URLSearchParams\(\{view:snapshot\.view\}\)/, 'view query wiring')
  assert.match(clientSource, /API\+'\/failures\?'\+params/, 'same-origin failures endpoint')
})

sourceCheck('CLIENT S03: invalidation branch exists for 403/viewChanged/atlasChatUnbound/mismatched response', () => {
  // Original control routes directly to go('invalidated'); the candidate
  // centralizes the same predicate in failureResponse and clears the sheet.
  const original = /if\(res\.status===403\|\|result\?\.code==='viewChanged'\|\|result\?\.code==='atlasChatUnbound'\|\|\(res\.ok&&!matchesView\(snapshot,result\)\)\)return go\('invalidated'\)/.test(clientSource)
  let candidate = false
  if (hasHelper('failureResponse')) {
    const { block } = helperBlockContext()
    candidate = /status===403/.test(block) && /viewChanged/.test(block) && /atlasChatUnbound/.test(block) && /matchesView\(snapshot,result\)/.test(block)
  }
  assert.ok(original || candidate, 'explicit invalidated transition on stale/denied/mismatched response')
})

sourceCheck('CLIENT S04: read/write error states are rendered with a retry control, not a blank body', () => {
  assert.match(clientSource, /role="alert"/, 'error alert rendered')
  assert.match(clientSource, /failureButton\('(reload|retry)'/, 'retry/reload button rendered')
  assert.match(clientSource, /d\.result=null/, 'error/invalidation clears stale result')
})

// Baseline diagnostics: these describe the original source only, not runtime
// symptoms. They are reported separately so a candidate diff is measurable.
const diagnostics = []
function diagnostic(name, fn) {
  try { diagnostics.push({ name, ok: true, detail: fn() }) }
  catch (e) { diagnostics.push({ name, ok: false, error: String(e.message || e) }) }
}
diagnostic('SOURCE D01: does the failures success path still replay panelEntrance?', () => {
  const paintStart = clientSource.indexOf('function paintPanel(')
  const paintEnd = clientSource.indexOf('function listBody(', paintStart)
  const paint = paintStart >= 0 && paintEnd > paintStart ? clientSource.slice(paintStart, paintEnd) : ''
  const originalPlay = /if\(animate\)panelEntrance\.play\(\);else inkMotion\.cancel\(\)/.test(paint)
  const failuresExcluded = /if\s*\(\s*animate\s*&&\s*d\.type\s*!==\s*'failures'\s*\)\s*panelEntrance\.play\(\)/.test(paint)
  return `originalPlay=${originalPlay} failuresExcluded=${failuresExcluded} (source only; runtime visibility depends on theme/entrance)`
})
diagnostic('SOURCE D02: first open loading path', () => {
  const m = /function failureBody\(d\)\{[\s\S]{0,400}?if\(!d\.busy&&!d\.error&&!d\.result&&!d\.draft(?:&&!d\.invalidated)?\)\{([^}]*)\}/.exec(clientSource)
  return m ? `first-call branch: ${m[1].trim().slice(0, 140)}` : 'first-call branch shape changed; inspect manually'
})

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const failed = results.filter(r => !r.ok)
const hostCount = results.filter(r => r.name.startsWith('HOST')).length
const clientCount = results.filter(r => r.name.startsWith('CLIENT')).length
console.log(`\nsheet-test home=${relative(root, home).split(sep).join('/')}`)
console.log(`client role=${clientInfo.role} bytes=${clientInfo.bytes} sha256=${clientInfo.sha256}`)
console.log(`client path=${clientInfo.path}`)
for (const r of results) console.log(`${r.ok ? (r.skipped ? 'SKIP' : 'PASS') : 'FAIL'}  ${r.name}${r.ok ? (r.skipped ? ' :: ' + r.skipped : '') : ' :: ' + r.error}`)
if (diagnostics.length) {
  console.log('\nBaseline source diagnostics (not runtime observations):')
  for (const d of diagnostics) console.log(`${d.ok ? 'NOTE' : 'MISS'}  ${d.name}${d.ok ? ' :: ' + d.detail : ' :: ' + d.error}`)
}
const skipped = results.filter(r => r.skipped).length
console.log(`\nsummary: host ${results.filter(r => r.name.startsWith('HOST') && r.ok).length}/${hostCount}, client ${results.filter(r => r.name.startsWith('CLIENT') && r.ok && !r.skipped).length}/${clientCount-skipped} (candidate-only skipped=${skipped}), failed=${failed.length}`)
if (failed.length || skipped) process.exitCode = 1
