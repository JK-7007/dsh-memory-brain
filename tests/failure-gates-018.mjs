// End-to-end acceptance for the 0.1.8 failure ledger and its real host wiring.
//
//   node tests/failure-gates-018.mjs
//
// isolate.mjs is the first import: every path below belongs to its random
// test-016-* home and is removed, with identity checks, on process exit.
import { home, root, store, mod, baseline } from './isolate.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'

assert.equal(baseline, false)
assert.equal(dirname(realpathSync(home)), root)
assert.equal(store.ROOT, join(home, 'memory-brain'))

const { apply, dispose } = await mod('index')
const { recordMaintenance } = await mod('orbit/failures')
const { resetSessionOriginCache, verifiedOrigin, runtimeOrigin, originOfSession } = await mod('orbit/session-origin')
const { scopeOfSession } = await mod('orbit/scope')
const { atlasId } = await mod('orbit/atlas')
const { forgetAtom, removeAtom, getAtom, isRemoved, listAtoms, saveNow } = store

const GROUP_A = 'group:941001'
const GROUP_B = 'group:942002'
const DESKTOP_ID = 'failure-desk-main-018'
const SOURCE_ID = 'failure-source-desk-018'
const QQ_ID = 'failure-qq-main-018'
const QQ_UNBOUND_ID = 'failure-qq-unbound-018'
const mapPath = join(store.ROOT, 'session-chat.json')
const ledgerDir = join(store.ROOT, 'failures')
const clockBase = Date.now() - 300000
let tick = 0

mkdirSync(store.ROOT, { recursive: true })
assert.equal(realpathSync(store.ROOT), store.ROOT)
assert.equal(existsSync(join(home, '..', 'orbit.json')), false)

const header = (id, preset, cwd) => ({
  id, version: 4, createdAt: clockBase - 100000, isSeeded: false,
  agentPreset: preset, delegationDepth: 0, ...(cwd ? { cwd } : {}),
})
const DESKTOP = {
  id: DESKTOP_ID, inheritedEventCount: 0,
  header: header(DESKTOP_ID, 'standard', 'C:\\SYNTHETIC_FAILURE_PROJECT\\green-cwd'),
}
const SOURCE_SESSION = {
  id: SOURCE_ID, inheritedEventCount: 0,
  header: header(SOURCE_ID, 'standard', 'C:\\SYNTHETIC_FAILURE_PROJECT\\source-cwd'),
}
const QQ = { id: QQ_ID, inheritedEventCount: 0, header: header(QQ_ID, 'qq-chat', 'C:\\SYNTHETIC_FAILURE_PROJECT\\qq-cwd') }
const QQ_UNBOUND = { id: QQ_UNBOUND_ID, inheritedEventCount: 0, header: header(QQ_UNBOUND_ID, 'qq-chat') }

function writeMap(mapping) {
  const bytes = JSON.stringify(mapping)
  const temp = join(store.ROOT, `session-chat-map-${randomUUID()}.tmp`)
  writeFileSync(temp, bytes, 'utf8')
  renameSync(temp, mapPath)
}
function seedSession(session) {
  const dir = join(home, 'sessions', 'synthetic-failure-gate', session.id)
  mkdirSync(dir, { recursive: true })
  const rows = [
    { type: 'session', ...session.header },
    { type: 'agent-preset/selected', data: { agentPreset: session.header.agentPreset } },
    { type: 'turn/start', data: { turn: 1 } },
  ]
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(rows.map((x) => JSON.stringify(x)).join('\n') + '\n')))
}
writeMap({ [QQ_ID]: GROUP_A })
for (const s of [DESKTOP, SOURCE_SESSION, QQ, QQ_UNBOUND]) seedSession(s)
resetSessionOriginCache()
assert.equal(originOfSession(QQ_ID), 'qq')
assert.equal(originOfSession(DESKTOP_ID), 'desktop')

// ---------------------------------------------------------------------------
// Real plugin harness. It supplies only the host registries apply() injects;
// no failure function is imported as a shortcut around the public interfaces.
// ---------------------------------------------------------------------------
function harness() {
  const reg = new Map(), routes = new Map(), listeners = new Map(), hooks = new Map(), http = new Map(), off = []
  let closed = 0, httpAdmit = null
  const attach = (box, id, val) => {
    assert.equal(box.has(id), false, `duplicate registration: ${String(id)}`)
    box.set(id, val)
    return () => box.delete(id)
  }
  const ctx = {
    get(name) {
      return { agentPresets: { presetForSession: (s) => s?.header?.agentPreset } }[name]
    },
    connection: {
      admit: (req) => httpAdmit?.(req),
      fetch: { register: (r) => attach(routes, r.path, r) },
    },
    webServer: { register: (t) => attach(http, t.path, t) },
    effect(f) { const stop = f(); if (stop) off.push(stop); return stop },
    on(k, f) { off.push(attach(listeners, k, f)) },
    tools: { register: (t) => attach(reg, t.name, t) },
    systemPrompt: { context: (t) => attach(hooks, t.name, t) },
    waterfall: (_k, _req, _res, f) => f(),
  }
  const run = (session, event) => listeners.get('session/event')(session, event)
  const tool = async (session, name, args = {}) => reg.get(name).execute(args, { agent: { session } })
  const close = async () => {
    for (const stop of off.reverse()) await stop()
    for (const bag of [reg, routes, listeners, hooks, http]) assert.equal(bag.size, 0, 'every host registration was disposed')
    closed += 1
  }
  return {
    ctx, reg, routes, listeners, hooks, http, run, tool, close,
    closed: () => closed,
    httpAdmit(fn) { httpAdmit = fn },
  }
}

let h
function start(config) {
  assert.equal(h, undefined, 'dispose the previous owner before restart')
  h = harness()
  apply(h.ctx, config)
  assert.ok(h.routes.has('/api/orbit/failures'), 'exact IPC Fetch route registered')
  assert.ok(h.http.has('/api/orbit'), 'authenticated HTTP prefix registered')
  assert.ok(h.reg.has('memory_failures'), 'memory_failures tool registered')
}
async function stop() {
  assert.ok(h)
  await h.close()
  dispose()
  h = undefined
  assert.equal(globalThis.__dshMemoryBrainOwner, undefined)
}

const configA = { atlasMode: 'dual', atlasChatKey: GROUP_A, atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' }
const configB = { atlasMode: 'dual', atlasChatKey: GROUP_B, atlasDesktopName: '合成桌面', atlasQQName: '合成 QQ' }
start(configA)
assert.equal(verifiedOrigin(QQ_ID), null, 'no runtime trust is preloaded before the host verifies a session')
assert.equal(runtimeOrigin(DESKTOP), 'desktop')
assert.equal(runtimeOrigin(QQ), 'qq')
assert.equal(scopeOfSession(QQ_ID), 'her')
assert.equal(scopeOfSession(DESKTOP_ID), 'self')

// Real exact-Fetch IPC and real HTTP-prefix adaptation of the same route.
async function api(view, { rawMode = 'exact', method = 'GET', extraQuery = '', body, contentType = 'application/json', omitView = false } = {}) {
  const pieces = []
  if (!omitView) pieces.push('view=' + encodeURIComponent(view))
  if (extraQuery) pieces.push(extraQuery)
  const full = '/api/orbit/failures' + (pieces.length ? '?' + pieces.join('&') : '')
  const rawBody = method === 'POST' ? JSON.stringify(body ?? {}) : method === 'PUT' ? '{"x":1}' : undefined
  const headers = method === 'POST' ? { 'content-type': contentType } : {}
  if (rawMode === 'exact') {
    const reg = h.routes.get('/api/orbit/failures')
    assert.ok(reg)
    const response = await reg.fetch(new Request('http://127.0.0.1:54641' + full, {
      method, headers, ...(rawBody !== undefined ? { body: rawBody } : {}),
    }))
    const text = await response.text()
    return { status: response.status, headers: Object.fromEntries(response.headers), body: text, json: text ? JSON.parse(text) : null }
  }
  const req = {
    method, url: full, headers, aborted: false, destroyed: false,
    on(event, fn) {
      if (event === 'data' && rawBody !== undefined) fn(rawBody)
      if (event === 'end' && rawBody !== undefined) fn()
      return this
    },
    destroy() {},
  }
  const res = {
    statusCode: 200, headers: {}, destroyed: false,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v) },
    end(text) { this.body = text },
  }
  const peer = rawMode === 'prefix' ? { id: 'synthetic-owner-peer', principal: { kind: 'owner' } } : null
  h.httpAdmit((candidate) => candidate === req && peer ? { peer } : null)
  await h.http.get('/api/orbit').handler(req, res, peer)
  h.httpAdmit(null)
  const text = res.body ?? ''
  return { status: res.statusCode, headers: res.headers, body: text, json: text ? JSON.parse(text) : null }
}

async function getOk(view, options = {}) {
  const r = await api(view, options)
  assert.equal(r.status, 200, `${view} ${options.rawMode ?? 'exact'} GET: ${r.body}`)
  assert.equal(r.json?.ok, true, r.body)
  assert.equal(r.json.view, view)
  assert.equal(r.headers['cache-control'], 'no-store', 'failure data is never cacheable')
  assert.match(r.headers['content-type'] ?? '', /^application\/json\b/i)
  return r.json
}
async function post(view, body, options = {}) {
  return api(view, { ...options, method: 'POST', body })
}
async function toolCall(session, args) {
  const raw = await h.tool(session, 'memory_failures', args)
  return typeof raw === 'string' ? JSON.parse(raw) : raw
}

// ---------------------------------------------------------------------------
// Synthetic host events. Every emitted event is kept for real replay after
// the plugin has been disposed and applied again.
// ---------------------------------------------------------------------------
const emitted = new Map()
const seqBySession = new Map()
function emit(session, type, data) {
  const seq = (seqBySession.get(session.id) ?? 0) + 1
  seqBySession.set(session.id, seq)
  const event = { type, seq, time: clockBase + (++tick), data }
  h.run(session, event)
  if (!emitted.has(session.id)) emitted.set(session.id, [])
  emitted.get(session.id).push(event)
  return event
}
const userData = (turn, text) => ({ turn, message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const assistantData = (turn, text) => ({ turn, message: { content: [{ type: 'text', text }] } })
const callData = (turn, callId, name, args = '{"path":"SYNTHETIC_TOOL_ARG_SECRET"}') => ({ turn, callId, name, arguments: args })
const failResult = (turn, callId, exitCode, errorCode, errorText) => ({
  turn,
  message: { toolCallId: callId, isError: true, content: [{ type: 'text', text: `TOOL_RESULT_SECRET ${errorText}` }] },
  meta: { exitCode },
  error: { code: errorCode, message: errorText, stack: 'ERROR_STACK_SECRET synthetic stack' },
})
const okResult = (turn, callId) => ({
  turn,
  message: { toolCallId: callId, isError: false, content: [{ type: 'text', text: 'ok' }] },
  meta: { exitCode: 0 },
})

const SECRETS = [
  'PROMPT_TOOL_SECRET_018', 'PROMPT_TURN_SECRET_018', 'PROMPT_CANCEL_SECRET_018',
  'PROMPT_QQ_TOOL_SECRET_018', 'PROMPT_QQ_CANCEL_SECRET_018', 'TOOL_ARGS_SECRET', 'TOOL_ARG_SECRET',
  'TOOL_RESULT_SECRET', 'ERROR_MESSAGE_SECRET', 'ERROR_STACK_SECRET', 'ERROR_OBJECT_SECRET',
  'C:\\SYNTHETIC_FAILURE_PROJECT', 'green-cwd', 'qq-cwd', 'source-cwd',
]

// Desktop turn 1 (completed): one failed bash call, then a later successful
// call of the same tool (evidence only; it does not erase the incident), plus
// a tool-level abort that must not be counted as a failure.
emit(DESKTOP, 'turn/start', { turn: 1 })
emit(DESKTOP, 'user/message', userData(1, 'PROMPT_TOOL_SECRET_018 请执行合成检查并说明结果。'))
emit(DESKTOP, 'tool/call', callData(1, 'main-fail-1', 'bash', '{"command":"PROMPT_TOOL_SECRET_018","key":"TOOL_ARGS_SECRET"}'))
emit(DESKTOP, 'tool/result', failResult(1, 'main-fail-1', 2, 'E_SYNTH', 'ERROR_MESSAGE_SECRET_018'))
emit(DESKTOP, 'tool/call', callData(1, 'main-ok-2', 'bash', '{"command":"safe retry"}'))
emit(DESKTOP, 'tool/result', okResult(1, 'main-ok-2'))
emit(DESKTOP, 'tool/call', callData(1, 'main-cancel-3', 'web_fetch', '{"url":"TOOL_ARGS_SECRET"}'))
emit(DESKTOP, 'tool/result', { turn: 1, message: { toolCallId: 'main-cancel-3', isError: true, content: [{ type: 'text', text: 'TOOL_RESULT_SECRET abort' }] }, error: { code: 'ABORT_ERR', message: 'ERROR_MESSAGE_SECRET_018 abort' } })
emit(DESKTOP, 'assistant/message', assistantData(1, '合成检查已经执行，但命令返回错误，随后重试成功。'))
emit(DESKTOP, 'turn/end', { turn: 1, reason: { kind: 'completed' } })

// Desktop turn 2 (completed): recurrence of the same bash/EXIT_2 incident.
emit(DESKTOP, 'turn/start', { turn: 2 })
emit(DESKTOP, 'user/message', userData(2, '再运行一次同一条合成检查以确认问题是否重复。'))
emit(DESKTOP, 'tool/call', callData(2, 'main-fail-4', 'bash', '{"command":"safe"}'))
emit(DESKTOP, 'tool/result', failResult(2, 'main-fail-4', 2, 'E_SYNTH', 'ERROR_MESSAGE_SECRET_018 again'))
emit(DESKTOP, 'tool/call', callData(2, 'main-ok-5', 'bash', '{"command":"safe retry again"}'))
emit(DESKTOP, 'tool/result', okResult(2, 'main-ok-5'))
emit(DESKTOP, 'assistant/message', assistantData(2, '第二次合成检查仍然返回同样的错误，重试后才成功。'))
emit(DESKTOP, 'turn/end', { turn: 2, reason: { kind: 'completed' } })

// Desktop turn 3: terminal model error. No episode may be created.
emit(DESKTOP, 'turn/start', { turn: 3 })
emit(DESKTOP, 'user/message', userData(3, 'PROMPT_TURN_SECRET_018 请继续这次会异常终止的请求。'))
emit(DESKTOP, 'assistant/message', assistantData(3, '尚未完成的合成输出不应成为对话记忆。'))
emit(DESKTOP, 'turn/end', { turn: 3, reason: { kind: 'error', error: { code: 'MODEL_TIMEOUT', message: 'ERROR_OBJECT_SECRET_018' } } })

// Desktop turn 4: the user actively cancelled. Separate counter, no episode.
emit(DESKTOP, 'turn/start', { turn: 4 })
emit(DESKTOP, 'user/message', userData(4, 'PROMPT_CANCEL_SECRET_018 这次由我主动停止。'))
emit(DESKTOP, 'assistant/message', assistantData(4, '用户主动取消之前尚未完成的合成输出。'))
emit(DESKTOP, 'turn/end', { turn: 4, reason: { kind: 'aborted', reason: { kind: 'user' } } })

// QQ session bound to GROUP_A: a failed tool plus error termination, then a
// user cancellation. These are real QQ-origin events, not desktop events forged
// with a QQ-looking prompt.
emit(QQ, 'turn/start', { turn: 1 })
emit(QQ, 'user/message', userData(1, 'PROMPT_QQ_TOOL_SECRET_018 QQ合成请求'))
emit(QQ, 'tool/call', callData(1, 'qq-fail-1', 'qq_lookup', '{"query":"TOOL_ARGS_SECRET"}'))
emit(QQ, 'tool/result', failResult(1, 'qq-fail-1', 1, 'E_QQ', 'ERROR_MESSAGE_SECRET_018 qq'))
emit(QQ, 'assistant/message', assistantData(1, 'QQ尚未发送的半截输出。'))
emit(QQ, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'QQ_SYNTH_FAIL', message: 'ERROR_OBJECT_SECRET_018' } } })
emit(QQ, 'turn/start', { turn: 2 })
emit(QQ, 'user/message', userData(2, 'PROMPT_QQ_CANCEL_SECRET_018 停止'))
emit(QQ, 'turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })

// Terminal failures/cancellation must not enter the conversation store.
assert.equal(getAtom(`ep:${DESKTOP_ID}:3`), null, 'error-terminated desktop turn must not create an episode')
assert.equal(getAtom(`ep:${DESKTOP_ID}:4`), null, 'user-cancelled desktop turn must not create an episode')
assert.equal(getAtom(`ep:${QQ_ID}:1`), null, 'error-terminated QQ turn must not create an episode')
assert.equal(getAtom(`ep:${QQ_ID}:2`), null, 'user-cancelled QQ turn must not create an episode')
assert.ok(getAtom(`ep:${DESKTOP_ID}:1`)?.kind === 'episode', 'the completed turn with a tool incident is still a real conversation episode')
assert.ok(getAtom(`ep:${DESKTOP_ID}:2`)?.kind === 'episode', 'the second completed turn is captured')
assert.equal(saveNow({ allowIdle: true }), true)

// Desktop pitfall through HTTP POST, idempotent replay, and conflict.
const P1_TITLE = '合成踩坑：首次补记'
const P1_KEY = 'req-failure-main-0001'
const p1First = await post('desktop', { action: 'record', title: ` ${P1_TITLE} `, requestId: P1_KEY }, { rawMode: 'exact' })
assert.equal(p1First.status, 200, p1First.body)
assert.equal(p1First.json.ok, true)
assert.equal(p1First.json.unchanged, false)
assert.match(p1First.json.id, /^[0-9a-f]{32}$/)
const P1_ID = p1First.json.id
const p1Again = await post('desktop', { action: 'record', title: P1_TITLE, requestId: P1_KEY }, { rawMode: 'prefix' })
assert.equal(p1Again.status, 200, p1Again.body)
assert.equal(p1Again.json.ok, true)
assert.equal(p1Again.json.unchanged, true, 'same requestId and normalized title is idempotent')
assert.equal(p1Again.json.id, P1_ID)
const p1Conflict = await post('desktop', { action: 'record', title: '同一键但不同的合成标题', requestId: P1_KEY })
assert.equal(p1Conflict.status, 409, p1Conflict.body)
assert.equal(p1Conflict.json.ok, false)
assert.equal(p1Conflict.json.code, 'conflict')

// Tool pitfall and maintenance memory incident.
const P2_TITLE = '工具补记的合成踩坑'
const P2_KEY = 'req-tool-pitfall-0002'
const p2First = await toolCall(DESKTOP, { action: 'record', title: P2_TITLE, requestId: P2_KEY })
assert.equal(p2First.ok, true, JSON.stringify(p2First))
assert.equal(p2First.unchanged, false)
const P2_ID = p2First.id
assert.match(P2_ID, /^[0-9a-f]{32}$/)
assert.deepEqual(await toolCall(DESKTOP, { action: 'record', title: P2_TITLE, requestId: P2_KEY }), { ok: true, id: P2_ID, unchanged: true })
const maintenanceReceipt = recordMaintenance('nightly', 'ERROR')
assert.equal(maintenanceReceipt.ok, true, `maintenance ledger write failed: ${JSON.stringify(maintenanceReceipt)}`)

assert.deepEqual(await getOk('desktop', { rawMode: 'exact' }), await getOk('desktop', { rawMode: 'prefix' }), 'exact IPC and HTTP prefix yield the same desktop projection')
const qExact = await getOk('qq', { rawMode: 'exact' })
assert.deepEqual(qExact, await getOk('qq', { rawMode: 'prefix' }), 'exact IPC and HTTP prefix yield the same QQ projection')

const initialD = await getOk('desktop')
assert.deepEqual(initialD.stats, {
  total: 6, unique: 5, repeated: 1, verified: 0, cancelled: 1,
  byKind: { tool: 2, turn: 1, memory: 1, pitfall: 2 },
}, `initial desktop statistics: ${JSON.stringify(initialD.stats)}`)
assert.equal(initialD.matched, 5)
assert.equal(initialD.items.length, 5)
assert.deepEqual(qExact.stats, {
  total: 2, unique: 2, repeated: 0, verified: 0, cancelled: 1,
  byKind: { tool: 1, turn: 1, memory: 0, pitfall: 0 },
}, `initial QQ statistics: ${JSON.stringify(qExact.stats)}`)
assert.equal(qExact.matched, 2)

const itemById = (payload, id) => payload.items.find((g) => g.id === id)
const gTool0 = initialD.items.find((g) => g.kind === 'tool' && g.name === 'bash')
const gTurn0 = initialD.items.find((g) => g.kind === 'turn')
const gMem = initialD.items.find((g) => g.kind === 'memory' && g.name === 'nightly')
assert.ok(gTool0 && gTurn0 && gMem)
assert.equal(gTool0.code, 'EXIT_2')
assert.equal(gTool0.count, 2)
assert.equal(gTool0.status, 'open')
assert.equal(gTool0.laterSuccess, true, 'evidence records a later successful invocation without erasing failures')
assert.equal(gTool0.review, undefined)
assert.equal(gTurn0.name, 'turn')
assert.equal(gTurn0.code, 'MODEL_TIMEOUT')
assert.equal(gTurn0.count, 1)
assert.equal(gMem.count, 1)
for (const g of [gTool0, gTurn0, gMem]) {
  assert.match(g.id, /^[0-9a-f]{32}$/)
  assert.match(g.revision, /^[0-9a-f]{32}$/)
  assert.ok(Array.isArray(g.sources))
}
assert.equal(gTool0.sources.length, 1, 'list without id exposes only the latest source summary')
assert.equal(gTool0.sources[0].ref, atlasId(`ep:${DESKTOP_ID}:2`), 'linked host source ref is opaque atlas id')
assert.equal(gTurn0.sources.length, 1)
assert.equal(Object.hasOwn(gTurn0.sources[0], 'ref'), false, 'failed turn has no source episode/ref')
assert.deepEqual(qExact.items.map((g) => [g.kind, g.name, g.code]).sort(), [['tool', 'qq_lookup', 'EXIT_1'], ['turn', 'turn', 'QQ_SYNTH_FAIL']].sort())
assert.ok(qExact.items.every((g) => g.count === 1 && g.sources.length === 1 && !g.sources[0].ref))

// The ledger is derived, safe metadata only. In particular no free-form model
// or tool text was persisted, and API responses do not expose session ids.
let desktopLedgerName = null
let qqLedgerName = null
for (const name of readdirSync(ledgerDir).filter((n) => n.endsWith('.json'))) {
  const parsed = JSON.parse(readFileSync(join(ledgerDir, name), 'utf8'))
  if (parsed.events.some((e) => e.sid === DESKTOP_ID)) desktopLedgerName = name
  if (parsed.events.some((e) => e.sid === QQ_ID)) qqLedgerName = name
}
assert.ok(desktopLedgerName, 'desktop failure ledger exists')
const rawDesktopBytes = readFileSync(join(ledgerDir, desktopLedgerName))
assert.ok(qqLedgerName && qqLedgerName !== '')
const rawQqBytes = readFileSync(join(ledgerDir, qqLedgerName))
const allLedgerText = readdirSync(ledgerDir).filter((n) => n.endsWith('.json')).map((n) => readFileSync(join(ledgerDir, n), 'utf8')).join('\n')
for (const secret of SECRETS) assert.equal(allLedgerText.includes(secret), false, `raw failure ledger leaked ${secret}`)
const desktopApiText = JSON.stringify(await getOk('desktop'))
for (const forbidden of [...SECRETS, DESKTOP_ID, `ep:${DESKTOP_ID}`, 'dsh-memory-brain']) {
  assert.equal(desktopApiText.includes(forbidden), false, `desktop API leaked ${forbidden}`)
}
const qqApiText = JSON.stringify(await getOk('qq'))
for (const forbidden of [...SECRETS, QQ_ID, `ep:${QQ_ID}`]) assert.equal(qqApiText.includes(forbidden), false, `QQ API leaked ${forbidden}`)
assert.equal(qqApiText.includes('bash'), false, 'QQ projection does not include desktop incidents')
assert.equal(desktopApiText.includes('qq_lookup'), false, 'desktop projection does not include QQ incidents')
const parsedDesktopLedger = JSON.parse(rawDesktopBytes.toString('utf8'))
const hostAllowed = ['id', 'space', 'sid', 'seq', 'turn', 'at', 'kind', 'name', 'code', 'linked', 'laterSuccess'].sort()
const manualAllowed = ['id', 'space', 'at', 'kind', 'name', 'code'].sort()
for (const row of parsedDesktopLedger.events) {
  assert.deepEqual(Object.keys(row).sort(), ['tool', 'turn', 'cancel'].includes(row.kind) ? hostAllowed : manualAllowed, `unexpected persisted fields for ${row.kind}`)
  if (row.kind === 'tool') {
    assert.equal(row.name, 'bash')
    assert.equal(row.code, 'EXIT_2')
    assert.equal(row.laterSuccess, true)
    assert.equal(row.linked, true)
  }
  if (row.kind === 'turn') assert.equal(row.laterSuccess, false)
}
assert.ok(rawDesktopBytes.toString('utf8').includes(P1_TITLE), 'user-authored short pitfall title is the intended human summary')

// stats action through the desktop tool shares the same projection.
const dToolStats = await toolCall(DESKTOP, { action: 'stats' })
assert.equal(dToolStats.ok, true)
assert.deepEqual(dToolStats.stats, initialD.stats)
const dToolList0 = await toolCall(DESKTOP, { action: 'list', limit: 12 })
assert.equal(dToolList0.ok, true)
assert.equal(dToolList0.view, undefined, 'tool result is the same operation projection without the HTTP view echo')
// The HTTP route additionally maps linked episode ids to opaque atlas ids for
// the UI; the agent tool omits those UI-only refs. All counts/status/metadata
// and the remaining source fields must agree.
assert.match(initialD.generation,/^[a-f0-9]{32}$/)
assert.notEqual(initialD.generation,qExact.generation)
const withoutUiRefs = ({ view, generation, ...payload }) => ({
  ...payload,
  items: payload.items.map((g) => ({ ...g, sources: g.sources.map(({ ref, ...source }) => source) })),
})
assert.deepEqual(dToolList0, withoutUiRefs(initialD), 'desktop tool projection matches HTTP except for UI-only opaque refs')
assert.deepEqual(dToolList0.stats, initialD.stats)
for (const key of ['ok', 'matched', 'offset']) assert.equal(dToolList0[key], initialD[key], `tool vs GET mismatch at ${key}`)
assert.deepEqual(h.reg.get('memory_failures').parameters.properties.action.enum, ['list', 'stats', 'record', 'review', 'withdraw'], 'verify is deliberately not a tool action')

// ---------------------------------------------------------------------------
// Restart, read back from disk, and replay every real host event.
// ---------------------------------------------------------------------------
saveNow({ allowIdle: true })
await stop()
assert.equal(h, undefined)
resetSessionOriginCache()
assert.equal(verifiedOrigin(DESKTOP_ID), null, 'restart clears the in-memory origin cache')
assert.equal(verifiedOrigin(QQ_ID), null)
const beforeRestartLedgers = Object.fromEntries(readdirSync(ledgerDir).filter((n) => n.endsWith('.json')).map((n) => [n, readFileSync(join(ledgerDir, n))]))
start(configA)
assert.deepEqual(await getOk('desktop'), initialD, 'desktop ledger, statistics and groups survive plugin restart')
assert.deepEqual(await getOk('qq'), qExact, 'QQ ledger survives plugin restart')
assert.equal(verifiedOrigin(QQ_ID), null, 'reading a persisted QQ ledger does not fabricate a runtime origin')
for (const [sid, events] of emitted) {
  const session = [DESKTOP, QQ, SOURCE_SESSION, QQ_UNBOUND].find((s) => s.id === sid)
  assert.ok(session)
  for (const event of events) h.run(session, structuredClone(event))
}
saveNow({ allowIdle: true })
for (const [name, bytes] of Object.entries(beforeRestartLedgers)) {
  assert.deepEqual(readFileSync(join(ledgerDir, name)), bytes, `replay must not rewrite or duplicate ledger ${name}`)
}
assert.deepEqual(await getOk('desktop'), initialD, 'exact replay after restart changes no desktop count')
assert.deepEqual(await getOk('qq'), qExact, 'exact replay after restart changes no QQ count')
assert.deepEqual((await toolCall(QQ, { action: 'stats' })).stats, qExact.stats)

// ---------------------------------------------------------------------------
// Review, owner-only manual verification, stale revisions, recurrence.
// ---------------------------------------------------------------------------
const currentDesktop = async () => getOk('desktop')
const currentGroup = async (id) => {
  const payload = await getOk('desktop', { extraQuery: 'id=' + encodeURIComponent(id) })
  assert.equal(payload.matched, payload.items.length)
  return payload.items[0] ?? null
}
const reviewFields = {
  trigger: '合成触发条件：重复提交', excluded: '已排除缓存抖动', version: '合成版本 v0.1.8',
  fix: '修复：先核对输入再重试', proof: '证明：人工复现截图与日志编号', avoid: '避免：同一请求不要重复提交',
}
const afterReview = await post('desktop', { action: 'review', id: gTool0.id, revision: gTool0.revision, ...reviewFields }, { rawMode: 'prefix' })
assert.equal(afterReview.status, 200, afterReview.body)
assert.equal(afterReview.json.ok, true)
assert.equal(afterReview.json.id, gTool0.id)
assert.equal(afterReview.json.status, 'open')
assert.equal(afterReview.json.view, 'desktop')
let gTool1 = await currentGroup(gTool0.id)
assert.equal(gTool1.status, 'open')
assert.equal(gTool1.revision !== gTool0.revision, true)
for (const [k, v] of Object.entries(reviewFields)) assert.equal(gTool1.review[k], v)
assert.deepEqual(Object.keys(gTool1.review).sort(), ['avoid', 'excluded', 'fix', 'proof', 'trigger', 'version'])
assert.equal((await currentDesktop()).stats.verified, 0, 'a proposed review is not a confirmed fix')
const stale = await post('desktop', { action: 'verify', id: gTool0.id, revision: gTool0.revision }, { rawMode: 'prefix' })
assert.equal(stale.status, 409, stale.body)
assert.equal(stale.json.ok, false)
assert.equal(stale.json.code, 'conflict')
assert.equal((await currentGroup(gTool0.id)).revision, gTool1.revision, 'stale write does not alter revision or state')

const toolVerify = await toolCall(DESKTOP, { action: 'verify', id: gTool1.id, revision: gTool1.revision })
assert.deepEqual(toolVerify, { ok: false, code: 'denied' }, 'memory_failures cannot perform human verification even on desktop')
assert.equal((await currentGroup(gTool0.id)).status, 'open')
const evidenceNeeded = await post('desktop', { action: 'verify', id: gMem.id, revision: gMem.revision }, { rawMode: 'prefix' })
assert.equal(evidenceNeeded.status, 400, evidenceNeeded.body)
assert.equal(evidenceNeeded.json.ok, false)
assert.equal(evidenceNeeded.json.code, 'evidence-required')
assert.equal((await currentGroup(gMem.id)).status, 'open')

const verified = await post('desktop', { action: 'verify', id: gTool1.id, revision: gTool1.revision }, { rawMode: 'prefix' })
assert.equal(verified.status, 200, verified.body)
assert.equal(verified.json.ok, true)
assert.equal(verified.json.status, 'verified')
const gTool1v = await currentGroup(gTool0.id)
assert.equal(gTool1v.status, 'verified')
assert.equal(gTool1v.review.fix, reviewFields.fix)
assert.equal(gTool1v.review.proof, reviewFields.proof)
assert.equal((await currentDesktop()).stats.verified, 1)
assert.equal((await getOk('desktop', { extraQuery: 'filter=verified' })).items.some((g) => g.id === gTool0.id), true)
const queryHit = await getOk('desktop', { extraQuery: 'query=' + encodeURIComponent('合成触发条件') })
assert.equal(queryHit.matched, 1)
assert.equal(queryHit.items[0].id, gTool0.id)
const repeatOnly = await getOk('desktop', { extraQuery: 'filter=repeat' })
assert.equal(repeatOnly.items.every((g) => g.count > 1), true)
assert.equal(repeatOnly.items.some((g) => g.id === gTool0.id), true)
const paged = await getOk('desktop', { extraQuery: 'limit=1&offset=1' })
assert.equal(paged.matched, 5)
assert.equal(paged.items.length, 1)
assert.equal(paged.offset, 1)

// Replace already-verified proof on the same incident, then edit only metadata.
// Neither verified proof may be recycled on a subsequent recurrence.
const secondProof='第二份合成证据：独立环境还原，文件数量一致。'
for(const change of [{proof:secondProof},{version:'v2'}]){
  const before=await currentGroup(gTool0.id)
  const updated=await post('desktop',{action:'verify',id:before.id,revision:before.revision,...change})
  assert.equal(updated.status,200,updated.body)
  assert.equal((await currentGroup(gTool0.id)).review.proof,secondProof)
}
// A third real occurrence makes the previously verified group recur; the old
// evidence remains attached to its original occurrence but no longer counts verified.
emit(DESKTOP, 'turn/start', { turn: 5 })
emit(DESKTOP, 'user/message', userData(5, '第三次运行同一个失败检查，确认人工修复后是否复发。'))
emit(DESKTOP, 'tool/call', callData(5, 'main-fail-6', 'bash', '{"command":"safe recurrence"}'))
emit(DESKTOP, 'tool/result', failResult(5, 'main-fail-6', 2, 'E_SYNTH', 'ERROR_MESSAGE_SECRET_018 recurrence'))
emit(DESKTOP, 'assistant/message', assistantData(5, '第三次合成检查再次失败，说明问题已经复发。'))
emit(DESKTOP, 'turn/end', { turn: 5, reason: { kind: 'completed' } })
saveNow({ allowIdle: true })
let gRecur = await currentGroup(gTool0.id)
assert.equal(gRecur.count, 3)
assert.equal(gRecur.status, 'recurred')
assert.equal(gRecur.laterSuccess, false)
assert.equal(gRecur.review.fix, reviewFields.fix)
assert.equal(gRecur.revision !== gTool1v.revision, true)
for (const action of ['review','withdraw']) {
  const edit = await toolCall(DESKTOP, { action, id:gRecur.id, revision:gRecur.revision, fix:'replace past verification' })
  assert.deepEqual(edit, {ok:false,code:'denied'}, 'a recurrence preserves evidence confirmed by the owner')
}
assert.deepEqual(await currentGroup(gTool0.id),gRecur)
let recurStats = (await currentDesktop()).stats
assert.equal(recurStats.total, 7)
assert.equal(recurStats.unique, 5)
assert.equal(recurStats.repeated, 2)
assert.equal(recurStats.verified, 0, 'recurred group no longer counts as verified')
assert.equal((await getOk('desktop', { extraQuery: 'filter=verified' })).items.some((g) => g.id === gTool0.id), false)
assert.equal((await getOk('desktop', { extraQuery: 'filter=open' })).items.some((g) => g.id === gTool0.id), true)
const confirmAgain = extra=>post('desktop', {action:'verify',id:gRecur.id,revision:gRecur.revision,...extra},{rawMode:'prefix'})
for (const extra of [{},{proof:''},{proof:secondProof},{proof:reviewFields.proof},{proof:'  '+reviewFields.proof.replace('：',': ')+'  '}]) {
  const staleProof=await confirmAgain(extra)
  assert.equal(staleProof.status,400);assert.equal(staleProof.json.code,'evidence-required')
  assert.deepEqual(await currentGroup(gRecur.id),gRecur)
}
const reopened=await post('desktop',{action:'review',id:gRecur.id,revision:gRecur.revision,proof:reviewFields.proof})
assert.equal(reopened.status,200)
gRecur=await currentGroup(gRecur.id)
assert.equal(gRecur.review.proof,'');assert.equal(gRecur.status,'open')
assert.equal((await confirmAgain({})).status,400)
assert.equal((await confirmAgain({proof:reviewFields.proof})).status,400)
const reverified = await confirmAgain({proof:'第三次合成事件后重跑两次，均返回完整结果。'})
assert.equal(reverified.status, 200, reverified.body)
assert.equal(reverified.json.status, 'verified')
gRecur = await currentGroup(gTool0.id)
assert.equal(gRecur.status, 'verified')
assert.equal(gRecur.review.proof,'第三次合成事件后重跑两次，均返回完整结果。')
assert.equal(Object.hasOwn(gRecur.review,'priorProofs'),false)
assert.equal(gRecur.count, 3)
// Review projection intentionally never exposes its occurrence anchor.
assert.equal(Object.hasOwn(gRecur.review, 'anchor'), false)
assert.equal(gRecur.review.trigger, reviewFields.trigger)
assert.equal((await currentDesktop()).stats.verified, 1)
assert.equal((await getOk('desktop', { extraQuery: 'id=' + encodeURIComponent(gTool0.id) })).items[0].sources.length, 3)

// Human pitfall: review -> manual verify -> tool cannot withdraw verified -> owner withdraw.
const gP1 = await currentGroup(P1_ID)
assert.equal(gP1.kind, 'pitfall')
assert.equal(gP1.name, P1_TITLE)
assert.equal(gP1.code, 'NOTE')
const p1Review = await post('desktop', { action: 'review', id: P1_ID, revision: gP1.revision, trigger: '人工记坑触发', fix: '人工记坑修复', proof: '人工记坑验证凭据' }, { rawMode: 'prefix' })
assert.equal(p1Review.status, 200, p1Review.body)
assert.equal(p1Review.json.status, 'open')
const p1Current = await currentGroup(P1_ID)
const p1Verify = await post('desktop', { action: 'verify', id: P1_ID, revision: p1Current.revision }, { rawMode: 'prefix' })
assert.equal(p1Verify.status, 200, p1Verify.body)
assert.equal(p1Verify.json.status, 'verified')
const p1Verified = await currentGroup(P1_ID)
const verifiedToolWithdraw = await toolCall(DESKTOP, { action: 'withdraw', id: P1_ID, revision: p1Verified.revision })
assert.deepEqual(verifiedToolWithdraw, { ok: false, code: 'denied' }, 'the tool cannot withdraw an owner-verified conclusion')
assert.equal((await currentGroup(P1_ID)).status, 'verified')
const p1Withdraw = await post('desktop', { action: 'withdraw', id: P1_ID, revision: p1Verified.revision }, { rawMode: 'prefix' })
assert.equal(p1Withdraw.status, 200, p1Withdraw.body)
assert.equal(p1Withdraw.json.ok, true)
assert.equal(p1Withdraw.json.withdrawn, 1)
assert.equal(await currentGroup(P1_ID), null, 'withdrawn pitfall disappears from the projection')
const p1RetiredConflict = await post('desktop', { action: 'record', title: P1_TITLE, requestId: P1_KEY }, { rawMode: 'prefix' })
assert.equal(p1RetiredConflict.status, 409, 'a withdrawn manual requestId stays retired')
assert.equal(p1RetiredConflict.json.code, 'conflict')

// Tool record/review/withdraw allowed on desktop; no verify, even when evidence is complete.
const gP2 = await currentGroup(P2_ID)
assert.equal(gP2.status, 'open')
const p2Review = await toolCall(DESKTOP, { action: 'review', id: P2_ID, revision: gP2.revision, fix: '工具侧复盘修复', proof: '工具侧复盘凭据', trigger: '工具侧触发' })
assert.equal(p2Review.ok, true, JSON.stringify(p2Review))
assert.equal(p2Review.status, 'open')
const gP2b = await currentGroup(P2_ID)
const p2ToolVerify = await toolCall(DESKTOP, { action: 'verify', id: P2_ID, revision: gP2b.revision })
assert.deepEqual(p2ToolVerify, { ok: false, code: 'denied' })
assert.equal((await currentGroup(P2_ID)).status, 'open')
const p2Withdraw = await toolCall(DESKTOP, { action: 'withdraw', id: P2_ID, revision: gP2b.revision })
assert.equal(p2Withdraw.ok, true, JSON.stringify(p2Withdraw))
assert.equal(p2Withdraw.withdrawn, 1)
assert.equal(await currentGroup(P2_ID), null)
const p2Conflict = await toolCall(DESKTOP, { action: 'record', title: P2_TITLE, requestId: P2_KEY })
assert.equal(p2Conflict.ok, false)
assert.equal(p2Conflict.code, 'conflict')
let afterPitfalls = (await currentDesktop()).stats
assert.deepEqual(afterPitfalls, {
  total: 5, unique: 3, repeated: 2, verified: 1, cancelled: 1,
  byKind: { tool: 3, turn: 1, memory: 1, pitfall: 0 },
}, 'after withdrawing both pitfalls only live tool/turn/memory groups remain')

// ---------------------------------------------------------------------------
// QQ is read-only for both HTTP POST and tool mutations; desktop tools work.
// ---------------------------------------------------------------------------
const qCurrent = await getOk('qq')
const qToolList = await toolCall(QQ, { action: 'list', limit: 12 })
assert.equal(qToolList.ok, true)
for (const key of ['ok', 'stats', 'matched', 'items', 'offset']) assert.deepEqual(qToolList[key], qCurrent[key], `QQ tool vs HTTP mismatch at ${key}`)
for (const body of [
  { action: 'record', title: 'QQ 不应记坑', requestId: 'req-qq-denied-0001' },
  { action: 'review', id: qCurrent.items[0].id, revision: qCurrent.items[0].revision, trigger: 'QQ 不应复盘' },
  { action: 'withdraw', id: qCurrent.items[0].id, revision: qCurrent.items[0].revision },
  { action: 'verify', id: qCurrent.items[0].id, revision: qCurrent.items[0].revision, fix: 'x', proof: 'y' },
]) {
  const denied = await toolCall(QQ, body)
  assert.equal(denied.ok, false, `QQ tool ${body.action} must be denied`)
  assert.equal(denied.code, 'denied')
}
const qqHttpPost = await post('qq', { action: 'record', title: 'QQ HTTP 不应记坑', requestId: 'req-qq-http-denied' }, { rawMode: 'prefix' })
assert.equal(qqHttpPost.status, 403, qqHttpPost.body)
assert.equal(qqHttpPost.json.ok, false)
assert.equal(qqHttpPost.json.code, 'denied')
assert.deepEqual(await getOk('qq'), qCurrent, 'all denied QQ writes left QQ projection, ledger and watermark untouched')
assert.deepEqual(readFileSync(join(ledgerDir, qqLedgerName)), rawQqBytes, 'QQ ledger stays byte-identical after denied writes')
const unboundTool = await h.tool(QQ_UNBOUND, 'memory_failures', { action: 'list' })
assert.equal(typeof unboundTool, 'string')
assert.equal(unboundTool.includes('"items"'), false, 'unbound QQ-like session cannot read failures')

// Permission/validation matrix over both transports.
for (const rawMode of ['prefix-nonowner']) {
  for (const view of ['desktop', 'qq']) {
    const denied = await api(view, { rawMode })
    assert.equal(denied.status, 403, denied.body)
    assert.equal(denied.json.ok, false)
    assert.equal(denied.body.includes('bash'), false)
    assert.equal(denied.body.includes('qq_lookup'), false)
  }
}
for (const [view, opts, status] of [
  ['desktop', { rawMode: 'prefix', extraQuery: 'unknown=1' }, 400],
  ['desktop', { rawMode: 'exact', extraQuery: 'view=desktop' }, 400],
  ['qq', { rawMode: 'exact', extraQuery: 'view=qq' }, 400],
  ['none', { rawMode: 'prefix' }, 400],
  ['desktop', { rawMode: 'prefix', omitView: true }, 400],
  ['desktop', { rawMode: 'exact', extraQuery: 'limit=0' }, 400],
  ['desktop', { rawMode: 'exact', extraQuery: 'limit=51' }, 400],
]) {
  const bad = await api(view, opts)
  assert.equal(bad.status, status, `${view} ${JSON.stringify(opts)} -> ${bad.body}`)
  assert.equal(bad.json.ok, false)
  assert.equal(Object.hasOwn(bad.json, 'items'), false)
}
const putDenied = await api('desktop', { method: 'PUT', rawMode: 'prefix' })
assert.equal(putDenied.status, 405, putDenied.body)
assert.equal(putDenied.json.ok, false)
const wrongContentType = await post('desktop', { action: 'list' }, { rawMode: 'prefix', contentType: 'text/plain' })
assert.equal(wrongContentType.status, 415, wrongContentType.body)
assert.equal(wrongContentType.json.ok, false)
const extraBodyKey = await post('desktop', { action: 'record', title: '坏键', requestId: 'req-extra-field-0001', unexpected: true })
assert.equal(extraBodyKey.status, 400, extraBodyKey.body)
assert.equal(extraBodyKey.json.ok, false)
const badToken = await post('desktop', { action: 'record', title: '坏键请求号', requestId: '短' })
assert.equal(badToken.status, 400, badToken.body)
assert.equal(badToken.json.ok, false)

// ---------------------------------------------------------------------------
// Source withdrawal: linked host incidents disappear when their source
// episode is forgotten/removed. The ledger itself remains as an audit trail.
// ---------------------------------------------------------------------------
emit(SOURCE_SESSION, 'turn/start', { turn: 1 })
emit(SOURCE_SESSION, 'user/message', userData(1, '来源撤回案甲：请运行会被忘记来源的检查。'))
emit(SOURCE_SESSION, 'tool/call', callData(1, 'source-fail-1', 'grep_search', '{"path":"safe"}'))
emit(SOURCE_SESSION, 'tool/result', failResult(1, 'source-fail-1', 7, 'E_SRC', 'ERROR_MESSAGE_SECRET_018 source-a'))
emit(SOURCE_SESSION, 'assistant/message', assistantData(1, '来源撤回案甲检查失败，已生成可被撤回的对话星球。'))
emit(SOURCE_SESSION, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
emit(SOURCE_SESSION, 'turn/start', { turn: 2 })
emit(SOURCE_SESSION, 'user/message', userData(2, '来源撤回案乙：请运行会被物理移除来源的检查。'))
emit(SOURCE_SESSION, 'tool/call', callData(2, 'source-fail-2', 'read_many', '{"path":"safe"}'))
emit(SOURCE_SESSION, 'tool/result', failResult(2, 'source-fail-2', 9, 'E_SRC', 'ERROR_MESSAGE_SECRET_018 source-b'))
emit(SOURCE_SESSION, 'assistant/message', assistantData(2, '来源撤回案乙检查失败，已生成另一颗可被移除的对话星球。'))
emit(SOURCE_SESSION, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
saveNow({ allowIdle: true })
let withSources = await currentDesktop()
const gSrcA = withSources.items.find((g) => g.kind === 'tool' && g.name === 'grep_search')
const gSrcB = withSources.items.find((g) => g.kind === 'tool' && g.name === 'read_many')
assert.ok(gSrcA && gSrcB)
assert.deepEqual(withSources.stats, {
  total: 7, unique: 5, repeated: 2, verified: 1, cancelled: 1,
  byKind: { tool: 5, turn: 1, memory: 1, pitfall: 0 },
})
assert.equal(gSrcA.sources[0].ref, atlasId(`ep:${SOURCE_ID}:1`))
assert.equal(gSrcB.sources[0].ref, atlasId(`ep:${SOURCE_ID}:2`))
const ledgerBeforeWithdrawal = readFileSync(join(ledgerDir, desktopLedgerName))

const epA = `ep:${SOURCE_ID}:1`
assert.equal(forgetAtom(epA)?.id, epA)
assert.equal(saveNow({ allowIdle: true }), true)
assert.equal(getAtom(epA)?.forgotten, true)
let afterForget = await currentDesktop()
assert.equal(afterForget.items.some((g) => g.id === gSrcA.id), false, 'forgotten source withdraws its linked tool incident')
assert.equal(afterForget.items.some((g) => g.id === gSrcB.id), true, 'unrelated linked incident remains')
assert.deepEqual(afterForget.stats, {
  total: 6, unique: 4, repeated: 2, verified: 1, cancelled: 1,
  byKind: { tool: 4, turn: 1, memory: 1, pitfall: 0 },
})
const epB = `ep:${SOURCE_ID}:2`
assert.equal(removeAtom(epB), true)
assert.equal(getAtom(epB), null)
assert.equal(isRemoved(epB), true)
let afterRemove = await currentDesktop()
assert.equal(afterRemove.items.some((g) => g.id === gSrcB.id), false, 'removed/tombstoned source withdraws its linked incident')
assert.deepEqual(afterRemove.stats, afterPitfalls)
const ledgerAfterWithdrawal = readFileSync(join(ledgerDir, desktopLedgerName))
assert.deepEqual(ledgerAfterWithdrawal, ledgerBeforeWithdrawal, 'source withdrawal hides the derived projection without rewriting the audit ledger')
saveNow({ allowIdle: true })

// ---------------------------------------------------------------------------
// Rebind the QQ session to another chat. Existing rows are isolated from both
// the old and new view; a new failure under the new binding is visible only there.
// ---------------------------------------------------------------------------
writeMap({ [QQ_ID]: GROUP_B })
assert.equal(scopeOfSession(QQ_ID), 'her')
assert.equal((await mod('orbit/chat-map')).sessionBinding(QQ_ID), GROUP_B)
const qAfterMove = await getOk('qq', { rawMode: 'prefix' })
assert.deepEqual(qAfterMove.stats, {
  total: 0, unique: 0, repeated: 0, verified: 0, cancelled: 0,
  byKind: { tool: 0, turn: 0, memory: 0, pitfall: 0 },
}, 'old QQ GROUP_A rows vanish as soon as the authoritative binding moves')
assert.deepEqual(qAfterMove.items, [])
assert.equal(qAfterMove.matched, 0)
const qToolMoved = await toolCall(QQ, { action: 'list', limit: 12 })
assert.equal(qToolMoved.ok, true)
assert.equal(qToolMoved.stats.total, 0)
assert.deepEqual(qToolMoved.items, [])
assert.deepEqual(readFileSync(join(ledgerDir, qqLedgerName)), rawQqBytes, 'moving the binding never deletes or edits the old QQ ledger')
assert.deepEqual((await getOk('desktop')).stats, afterPitfalls, 'desktop partition is unaffected by QQ rebind')

saveNow({ allowIdle: true })
await stop()
resetSessionOriginCache()
start(configB)
assert.deepEqual((await getOk('qq')).stats, {
  total: 0, unique: 0, repeated: 0, verified: 0, cancelled: 0,
  byKind: { tool: 0, turn: 0, memory: 0, pitfall: 0 },
}, 'a restarted owner configured for GROUP_B cannot read old GROUP_A incidents')
assert.deepEqual((await getOk('qq')).items, [])
// Replaying the withdrawn desktop source events after restart does not resurrect it.
for (const event of emitted.get(SOURCE_ID)) h.run(SOURCE_SESSION, structuredClone(event))
saveNow({ allowIdle: true })
assert.equal((await getOk('desktop')).items.some((g) => g.name === 'grep_search' || g.name === 'read_many'), false, 'replayed withdrawn sources stay hidden')
assert.deepEqual((await getOk('desktop')).stats, afterPitfalls)

// Same QQ session, now authoritatively bound to GROUP_B: new incidents land in
// a new partition and old GROUP_A records remain invisible.
emit(QQ, 'turn/start', { turn: 3 })
emit(QQ, 'user/message', userData(3, 'PROMPT_QQ_TOOL_SECRET_018 新绑定的合成请求'))
emit(QQ, 'tool/call', callData(3, 'qq-b-fail-1', 'qq_bridge_b', '{"query":"TOOL_ARGS_SECRET"}'))
emit(QQ, 'tool/result', failResult(3, 'qq-b-fail-1', 3, 'E_QQ_B', 'ERROR_MESSAGE_SECRET_018 qq-b'))
emit(QQ, 'assistant/message', assistantData(3, '新绑定 QQ 合成失败半截输出。'))
emit(QQ, 'turn/end', { turn: 3, reason: { kind: 'error', error: { code: 'QQ_B_ERROR', message: 'ERROR_OBJECT_SECRET_018' } } })
const qBoundB = await getOk('qq')
assert.deepEqual(qBoundB.stats, {
  total: 2, unique: 2, repeated: 0, verified: 0, cancelled: 0,
  byKind: { tool: 1, turn: 1, memory: 0, pitfall: 0 },
})
assert.deepEqual(qBoundB.items.map((g) => [g.kind, g.name, g.code]).sort(), [['tool', 'qq_bridge_b', 'EXIT_3'], ['turn', 'turn', 'QQ_B_ERROR']].sort())
assert.equal(JSON.stringify(qBoundB).includes('QQ_SYNTH_FAIL'), false, 'old GROUP_A incident name is absent from rebound GROUP_B view')
assert.equal(JSON.stringify(qBoundB).includes('qq_lookup'), false)
assert.deepEqual((await toolCall(QQ, { action: 'stats' })).stats, qBoundB.stats)
const qbTool = await toolCall(QQ, { action: 'list', limit: 12 })
for (const key of ['ok', 'stats', 'matched', 'items', 'offset']) assert.deepEqual(qbTool[key], qBoundB[key])
assert.deepEqual(readFileSync(join(ledgerDir, qqLedgerName)), rawQqBytes, 'old GROUP_A on-disk ledger is still byte-identical after GROUP_B writes')
const ledgerFiles = readdirSync(ledgerDir).filter((n) => n.endsWith('.json'))
assert.equal(ledgerFiles.length, 3, 'desktop, old GROUP_A and new GROUP_B ledgers are separate partitions')
for (const name of ledgerFiles) {
  const parsed = JSON.parse(readFileSync(join(ledgerDir, name), 'utf8'))
  if (name === qqLedgerName) continue
  for (const secret of SECRETS) assert.equal(JSON.stringify(parsed).includes(secret), false, `new ledger ${name} leaked ${secret}`)
}

// ---------------------------------------------------------------------------
// Corrupt ledger on disk: fail closed, never answer from an older snapshot,
// never overwrite the bad bytes, and recover only after explicit repair.
// ---------------------------------------------------------------------------
const desktopLedgerFile = join(ledgerDir, desktopLedgerName)
const healthyDesktop = readFileSync(desktopLedgerFile)
const badBytes = Buffer.from('{"v":1,"partition":"wrong","events":[', 'utf8')
writeFileSync(desktopLedgerFile, badBytes)
const badGetExact = await api('desktop', { rawMode: 'exact' })
const badGetPrefix = await api('desktop', { rawMode: 'prefix' })
assert.equal(badGetExact.status, 503, badGetExact.body)
assert.equal(badGetPrefix.status, 503, badGetPrefix.body)
for (const bad of [badGetExact, badGetPrefix]) {
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.code, 'unavailable')
  assert.equal(Object.hasOwn(bad.json, 'items'), false)
  assert.equal(Object.hasOwn(bad.json, 'stats'), false)
  assert.equal(/bash|MODEL_TIMEOUT|nightly|合成触发/.test(bad.body), false, 'corrupt ledger must not return a cached/old failure projection')
}
const badTool = await toolCall(DESKTOP, { action: 'list', limit: 12 })
assert.deepEqual(badTool, { ok: false, code: 'unavailable' })
const badWrite = await post('desktop', { action: 'record', title: '坏盘时不得覆盖', requestId: 'req-while-corrupt-0001' }, { rawMode: 'prefix' })
assert.equal(badWrite.status, 503, badWrite.body)
assert.equal(badWrite.json.ok, false)
assert.equal(badWrite.json.code, 'unconfirmed')
assert.deepEqual(readFileSync(desktopLedgerFile), badBytes, 'corrupt ledger bytes stay untouched after failed GET/list/write')
assert.equal(qBoundB.stats.total, (await getOk('qq')).stats.total, 'other valid partition stays readable while desktop ledger is corrupt')
// Explicit operator repair restores the previous on-disk bytes; there was no shadow state to leak meanwhile.
writeFileSync(desktopLedgerFile, healthyDesktop)
assert.deepEqual((await getOk('desktop')).stats, afterPitfalls, 'after restoring a valid original ledger the projection returns the persisted live groups only')
assert.deepEqual((await getOk('desktop')).items.some((g) => g.name === 'grep_search' || g.name === 'read_many'), false)

saveNow({ allowIdle: true })
await stop()
console.log(`failure-gates-018: PASS home=${relative(root, home).split(sep).join('/')} desktopKinds=${JSON.stringify(afterPitfalls.byKind)} qqBoundB=${JSON.stringify(qBoundB.stats)}`)
