// Independent, offline acceptance tests for host -> archive ingestion.
//
//   node tests/archive-018.mjs             test the current checkout
//   node tests/archive-018.mjs --baseline  run the same samples against the read-only public 0.1.7 source
//
// Every case gets a fresh random directory under reports/green/. Sessions are
// synthetic; only the archive partitions are real, checksummed disk snapshots.
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const testsDir = dirname(fileURLToPath(import.meta.url))
const copyRoot = realpathSync(dirname(testsDir))
const repoRoot = realpathSync(dirname(copyRoot))
const reportsDir = join(copyRoot, 'reports', 'green')
const baselineMode = process.argv.includes('--baseline')
const targetRoot = baselineMode
  ? join(repoRoot, '记忆测绘-GitHub发布', '01-仓库源码', 'dsh-memory-brain')
  : join(copyRoot, 'dsh-memory-brain')
const targetVersion = JSON.parse(readFileSync(join(targetRoot, 'package.json'), 'utf8')).version
const targetLabel = baselineMode ? `public-${targetVersion}-readonly` : `dev-${targetVersion}-copy`
const source = 'synthetic:archive-018'
const BASE_TIME = Date.parse('2026-12-20T08:00:00.000Z')
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

// Isolate configuration and the session-chat binding map BEFORE importing any
// product module. The random run root is also the only temporary-write area.
mkdirSync(reportsDir, { recursive: true })
const reportsReal = realpathSync(reportsDir)
assert.equal(reportsReal, reportsDir, 'reports/green must not be redirected through a junction/symlink')
const runRoot = realpathSync(mkdtempSync(join(reportsReal, 'run-')))
const runIdentity = statSync(runRoot, { bigint: true })
assert.equal(dirname(runRoot), reportsReal)
assert.equal(runIdentity.isDirectory(), true)
for (const key of Object.keys(process.env)) {
  if (/^(MEMORY_BRAIN_|DSH_|QQ_BRIDGE_|MNEMON_HOME$|HEART_STATE$)/i.test(key)) delete process.env[key]
}
process.env.DSH_HOME = runRoot
process.env.MEMORY_BRAIN_DATA_DIR = join(runRoot, 'memory-data')
process.env.DSH_ROOM_DIR = join(runRoot, 'room')
process.env.DSH_PROFILE_DIR = join(runRoot, 'profile')
process.env.QQ_BRIDGE_ROOT = join(runRoot, 'bridge')

const moduleAt = (root, name) => pathToFileURL(join(root, 'lib', 'orbit', name)).href
const { ingestSessionToArchive } = await import(moduleAt(targetRoot, 'archive-host-ingest.js'))
const { openArchivePartition } = await import(moduleAt(targetRoot, 'archive-store.js'))
const { sessionBinding } = await import(moduleAt(targetRoot, 'chat-map.js'))
assert.equal(sessionBinding('archive-018-main'), '', 'fixture session ids must not be bound to any chat mapping')

// ---------------------------------------------------------------------------
// Synthetic DSH session persistence. It only exposes the read-side contract:
// stat(id) -> {header,eventCount,formatStatus}; open(id,'read') -> handle with
// header, inheritedEventCount, read(offset,limit) -> {events}, close().
// ---------------------------------------------------------------------------
function makeTurn(start, turn, question = `合成问题 ${turn}`, answer = `合成回复 ${turn}`, opts = {}) {
  const { userForm = 'nested', userSource = 'user', reason = 'completed', timeOffset = 0 } = opts
  const message = { content: [{ type: 'text', text: question }], source: { kind: userSource } }
  const body = [
    { type: 'turn/start', data: { turn } },
    { type: 'user/message', data: userForm === 'direct' ? message : { message } },
    { type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: answer }] } } },
    { type: 'turn/end', data: { turn, reason: { kind: reason } } },
  ]
  const events = body.map((item, i) => ({
    ...item, seq: start + i, time: timeOffset + BASE_TIME + (start + i) * 1000,
  }))
  return { events, next: start + events.length }
}

function makeTurns(count, opts = {}) {
  let seq = opts.startSeq ?? 0
  const events = []
  for (let n = 0; n < count; n++) {
    const turn = (opts.firstTurn ?? 1) + n
    const built = makeTurn(seq, turn, opts.question?.(turn), opts.answer?.(turn), opts)
    events.push(...built.events)
    seq = built.next
  }
  return events
}

function makeBackend(id, events = [], opts = {}) {
  assert.equal(sessionBinding(id), '', `synthetic session ${id} must be unbound`)
  return {
    id,
    events,
    header: {
      id, version: 4, createdAt: BASE_TIME, agentPreset: 'standard',
      isSeeded: false, delegationDepth: 0, ...(opts.header ?? {}),
    },
    inheritedEventCount: opts.inheritedEventCount ?? 0,
    readCalls: 0,
    readOffsets: [],
    openHandles: 0,
    closeCalls: 0,
  }
}

function hostFor(backend, opts = {}) {
  const copyHeader = () => structuredClone(backend.header)
  return {
    stat: async (id) => {
      assert.equal(id, backend.id, 'stat must only see the synthetic session')
      return { header: copyHeader(), eventCount: backend.events.length, formatStatus: 'ok' }
    },
    open: async (id, mode) => {
      assert.equal(id, backend.id, 'open must only see the synthetic session')
      assert.equal(mode, 'read', 'archive ingestion must open host sessions read-only')
      let closed = false
      backend.openHandles += 1
      return {
        header: copyHeader(),
        inheritedEventCount: backend.inheritedEventCount,
        read: async (offset, limit) => {
          assert.equal(closed, false, 'read after handle.close()')
          assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset <= backend.events.length, `host offset ${offset}`)
          assert.ok(Number.isSafeInteger(limit) && limit > 0, `host limit ${limit}`)
          backend.readCalls += 1
          backend.readOffsets.push(offset)
          if (opts.failRead?.(offset, limit, backend.readCalls)) throw new Error('injected EIO during host read')
          const pageSize = Math.min(limit, opts.readCap ?? limit)
          return { events: structuredClone(backend.events.slice(offset, offset + pageSize)) }
        },
        close: async () => {
          assert.equal(closed, false, 'host handle.close() called twice')
          closed = true
          backend.openHandles -= 1
          backend.closeCalls += 1
        },
      }
    },
  }
}

// Inject a failure at the durable rename, after the temporary file was written
// and fsync'ed. This is the real partition's atomic-commit boundary.
function injectedIo({ failRenameAt = Number.POSITIVE_INFINITY, corruptReadbackAfterRename = Number.POSITIVE_INFINITY } = {}) {
  const calls = { opens: 0, writes: 0, renames: 0, unlinks: 0, corruptedReadbacks: 0 }
  let corruptNextRead = false
  return {
    calls,
    io: {
      ...fs,
      readFileSync(...args) {
        if (corruptNextRead) {
          corruptNextRead = false
          calls.corruptedReadbacks += 1
          return '{"incomplete":'
        }
        return fs.readFileSync(...args)
      },
      openSync(...args) { calls.opens += 1; return fs.openSync(...args) },
      writeFileSync(...args) { calls.writes += 1; return fs.writeFileSync(...args) },
      renameSync(from, to) {
        calls.renames += 1
        if (calls.renames === failRenameAt) {
          const error = new Error('injected EIO during archive rename')
          error.code = 'EIO'
          throw error
        }
        const result = fs.renameSync(from, to)
        if (calls.renames === corruptReadbackAfterRename) corruptNextRead = true
        return result
      },
      unlinkSync(...args) { calls.unlinks += 1; return fs.unlinkSync(...args) },
    },
  }
}

function openPartition(dir, io) {
  return io ? openArchivePartition(dir, source, { io }) : openArchivePartition(dir, source)
}

function diskState(dir) {
  // Always a newly opened instance: assertions concern the durable snapshot,
  // never an in-memory cursor held by the writer that just returned.
  return openPartition(dir).read()
}

async function ingestOnce({ dir, backend, io, extra = {} }) {
  return ingestSessionToArchive({
    persistence: hostFor(backend), partition: openPartition(dir, io?.io),
    source, sessionId: backend.id, ...extra,
  })
}

function noTemporaryFiles(dir) {
  const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], 'failed commit must clean its temporary files')
}

function observedResult(result) {
  if (!result || typeof result !== 'object') return { value: result }
  return Object.fromEntries(['status', 'sessionId', 'turns', 'archived', 'skipped', 'cursor', 'hasMore', 'waiting', 'reason']
    .filter((key) => Object.hasOwn(result, key)).map((key) => [key, result[key]]))
}

function failWithResult(message, result) {
  const error = new Error(`${message}; observed=${JSON.stringify(observedResult(result))}`)
  error.observed = observedResult(result)
  throw error
}

function assertOkShape(result, label) {
  if (!result || typeof result !== 'object') failWithResult(`${label}: result must be an object`, result)
  if (result.status !== 'ok') failWithResult(`${label}: expected status ok, got ${JSON.stringify(result?.status)} (${result?.reason ?? ''})`, result)
  const missing = ['turns', 'archived', 'skipped', 'cursor'].filter((key) => !Number.isSafeInteger(result[key]))
  if (missing.length) failWithResult(`${label}: missing/non-integer required fields: ${missing.join(', ')}`, result)
  for (const key of ['turns', 'archived', 'skipped', 'cursor']) {
    assert.ok(Number.isSafeInteger(result[key]), `${label}: ${key} must be a safe integer, got ${String(result[key])}`)
  }
  assert.ok(result.turns >= 0 && result.archived >= 0 && result.skipped >= 0, `${label}: counters must be non-negative`)
  assert.ok(result.cursor >= -1, `${label}: cursor must be >= -1`)
  if (typeof result.hasMore !== 'boolean' || typeof result.waiting !== 'boolean') {
    failWithResult(`${label}: hasMore and waiting must be booleans`, result)
  }
}

function assertReportMatchesDisk(result, dir, label) {
  const state = diskState(dir)
  assert.equal(result.cursor, state.cursor, `${label}: reported cursor must equal the durable cursor`)
  assert.ok(result.archived <= state.rows.length, `${label}: archived cannot exceed durable rows`)
  return state
}

function assertRows(state, expected, label) {
  assert.equal(state.version, 1, `${label}: partition version`)
  assert.equal(state.source, source, `${label}: partition source`)
  assert.equal(state.rows.length, expected.length, `${label}: row count`)
  const ids = state.rows.map((row) => row.id)
  assert.equal(new Set(ids).size, ids.length, `${label}: duplicate row ids`)
  const byId = new Map(state.rows.map((row) => [row.id, row]))
  for (const item of expected) {
    const labelId = item.sessionId ? `${item.sessionId}:${item.seq}` : `seq ${item.seq}`
    const row = item.sessionId ? byId.get(`${item.sessionId}:${item.seq}`) : state.rows.find((candidate) => candidate.seq === item.seq)
    assert.ok(row, `${label}: missing row ${labelId}`)
    if (item.sessionId) assert.equal(row.id, `${item.sessionId}:${item.seq}`, `${label}: stable row id`)
    assert.equal(row.seq, item.seq, `${label}: seq of ${labelId}`)
    assert.equal(row.source, source, `${label}: source of ${labelId}`)
    assert.equal(row.speakerRef, item.role === 'user' ? 'owner' : 'agent', `${label}: speaker of ${labelId}`)
    assert.equal(row.evidence, item.role === 'user' ? 'host-user' : 'host-agent', `${label}: evidence of ${labelId}`)
    assert.equal(row.text, item.text, `${label}: text of ${labelId}`)
    assert.equal(row.at, BASE_TIME + item.seq * 1000, `${label}: host timestamp of ${labelId}`)
  }
}

function bodyExpectations(events) {
  const expected = []
  for (const event of events) {
    if (event.type === 'user/message') {
      const data = event.data?.message ?? event.data
      if (data?.source?.kind === 'user' && data.content?.[0]?.type === 'text') {
        expected.push({ seq: event.seq, role: 'user', text: data.content[0].text })
      }
    } else if (event.type === 'assistant/message' && !event.data?.interrupted) {
      const text = event.data?.message?.content?.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
      if (text) expected.push({ seq: event.seq, role: 'assistant', text })
    }
  }
  return expected
}

const tests = []
const test = (name, run) => tests.push({ name, run })

// ---------------------------------------------------------------------------
test('205轮完整对话：默认400+10，重开、重放不丢不重', async ({ dir }) => {
  const sid = 'archive-018-main'
  const events = makeTurns(205)
  const backend = makeBackend(sid, events)
  const allExpected = bodyExpectations(events)
  assert.equal(allExpected.length, 410)

  const first = await ingestOnce({ dir, backend })
  assertOkShape(first, 'first batch')
  assert.equal(first.archived, 400, 'first batch archives exactly 200 turns × 2 messages')
  assert.equal(first.hasMore, true, 'first batch must advertise the remaining five turns')
  assert.equal(first.waiting, false)
  assert.equal(first.cursor, 4 * 200 - 1)
  let state = assertReportMatchesDisk(first, dir, 'first batch')
  assert.equal(state.cursor, first.cursor)
  assertRows(state, allExpected.slice(0, 400), 'after first batch')
  assert.equal(backend.openHandles, 0, 'first batch must close its host handle')

  // The first response may have been lost, or the process reopened. A fresh
  // writer/host begins from durable cursor 799, never rewrites the first 400,
  // and picks up exactly the five remaining turns.
  const second = await ingestOnce({ dir, backend })
  assertOkShape(second, 'reopen after lost response')
  assert.equal(second.archived, 10, 'continuation archives only the five remaining turns')
  assert.equal(second.hasMore, false)
  assert.equal(second.waiting, false)
  assert.equal(second.cursor, 4 * 205 - 1)
  state = assertReportMatchesDisk(second, dir, 'reopen after lost response')
  assert.equal(state.cursor, second.cursor)
  assertRows(state, allExpected, 'after continuation')
  assert.equal(backend.openHandles, 0)

  const finalReplay = await ingestOnce({ dir, backend })
  assertOkShape(finalReplay, 'final replay')
  assert.equal(finalReplay.archived, 0, 'repeating after completion writes no rows')
  assert.equal(finalReplay.hasMore, false)
  assert.equal(finalReplay.waiting, false)
  assert.equal(finalReplay.cursor, state.cursor)
  assertRows(assertReportMatchesDisk(finalReplay, dir, 'final replay'), allExpected, 'after final replay')
  return { batches: [first.archived, second.archived, finalReplay.archived], totalRows: state.rows.length }
})

test('首批提交后重放：200轮时重复请求为0；宿主随后追加5轮只写10', async ({ dir }) => {
  const sid = 'archive-018-replay-first'
  const first200 = makeTurns(200)
  const more5 = makeTurns(5, { startSeq: first200.length, firstTurn: 201 })
  const backend = makeBackend(sid, first200.slice())
  const first = await ingestOnce({ dir, backend })
  assertOkShape(first, 'first complete 200-turn batch')
  assert.equal(first.archived, 400)
  assert.equal(first.hasMore, false, 'the host currently contains only 200 complete turns')
  assert.equal(first.waiting, false)
  assert.equal(first.cursor, 799)
  let state = assertReportMatchesDisk(first, dir, 'first complete 200-turn batch')
  assertRows(state, bodyExpectations(first200), 'first complete 200-turn batch')

  // This is a literal replay of the same request while the host still has
  // exactly the same 200 turns: nothing new may be written.
  const replayed = await ingestOnce({ dir, backend })
  assertOkShape(replayed, 'literal replay of first 200-turn batch')
  assert.equal(replayed.archived, 0, 'first batch replay writes zero rows')
  assert.equal(replayed.hasMore, false)
  assert.equal(replayed.waiting, false)
  assert.equal(replayed.cursor, 799)
  state = assertReportMatchesDisk(replayed, dir, 'literal replay of first 200-turn batch')
  assertRows(state, bodyExpectations(first200), 'literal replay of first 200-turn batch')

  // Now the host process appends five more complete turns. A reopened reader
  // must pick up only these ten messages, with no duplicate from the replay.
  backend.events.push(...more5)
  const continued = await ingestOnce({ dir, backend })
  assertOkShape(continued, 'host appended five turns')
  assert.equal(continued.archived, 10, 'only the appended turns are written')
  assert.equal(continued.hasMore, false)
  assert.equal(continued.waiting, false)
  assert.equal(continued.cursor, 819)
  state = assertReportMatchesDisk(continued, dir, 'host appended five turns')
  assertRows(state, bodyExpectations([...first200, ...more5]), 'host appended five turns')

  const finalReplay = await ingestOnce({ dir, backend })
  assertOkShape(finalReplay, 'replay after appended turns')
  assert.equal(finalReplay.archived, 0)
  assert.equal(finalReplay.cursor, 819)
  state = assertReportMatchesDisk(finalReplay, dir, 'replay after appended turns')
  assertRows(state, bodyExpectations([...first200, ...more5]), 'replay after appended turns')
  assert.equal(state.rows.length, 410)
  return { first: first.archived, literalReplay: replayed.archived, afterHostAppend: continued.archived, finalReplay: finalReplay.archived }
})

test('恰好200轮：取完后的hasMore为false', async ({ dir }) => {
  const sid = 'archive-018-exact'
  const events = makeTurns(200)
  const backend = makeBackend(sid, events)
  const result = await ingestOnce({ dir, backend })
  assertOkShape(result, 'exactly maxTurns')
  assert.equal(result.archived, 400)
  assert.equal(result.hasMore, false, 'no off-by-one phantom batch after an exact maxTurns boundary')
  assert.equal(result.waiting, false)
  assert.equal(result.cursor, events.at(-1).seq)
  const state = assertReportMatchesDisk(result, dir, 'exactly maxTurns')
  assertRows(state, bodyExpectations(events), 'exactly maxTurns')
  assert.equal(backend.openHandles, 0)
  return { rows: state.rows.length, cursor: state.cursor }
})

test('前缀、轮间和尾部系统事件：游标连续，系统事件不入正文', async ({ dir }) => {
  const sid = 'archive-018-interval'
  const event = (seq, type, data) => ({ seq, type, data, time: BASE_TIME + seq * 1000 })
  const first = makeTurn(2, 1, '第一轮正文', '第一轮回复')
  const second = makeTurn(8, 2, '第二轮正文（直接data）', '第二轮回复', { userForm: 'direct' })
  const events = [
    event(0, 'permission/preset', { agentPreset: 'standard' }),
    event(1, 'sandbox/mode', { mode: 'workspace-write' }),
    ...first.events,
    event(6, 'approval/policy', { name: '不进入正文' }),
    event(7, 'tool/call', { turn: 1, name: 'synthetic.tool', arguments: { secret: '工具参数不能成为归档正文' } }),
    ...second.events,
    event(12, 'session/title', { title: '尾部系统事件' }),
  ]
  assert.equal(events.length, 13)
  const backend = makeBackend(sid, events)
  const result = await ingestOnce({ dir, backend })
  assertOkShape(result, 'interleaved events')
  assert.equal(result.archived, 4)
  assert.equal(result.cursor, 12, 'cursor advances over leading, between-turn and trailing system events')
  assert.equal(result.hasMore, false)
  assert.equal(result.waiting, false)
  const state = assertReportMatchesDisk(result, dir, 'interleaved events')
  assertRows(state, [
    { sessionId: sid, seq: 3, role: 'user', text: '第一轮正文' },
    { sessionId: sid, seq: 4, role: 'assistant', text: '第一轮回复' },
    { sessionId: sid, seq: 9, role: 'user', text: '第二轮正文（直接data）' },
    { sessionId: sid, seq: 10, role: 'assistant', text: '第二轮回复' },
  ], 'interleaved events')
  assert.ok(state.rows.every((row) => !row.text.includes('工具参数')), 'tool arguments must not leak into rows')
  assert.equal(backend.openHandles, 0)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, 'interleaved replay')
  assert.equal(replay.archived, 0)
  assert.equal(replay.cursor, 12)
  assertRows(assertReportMatchesDisk(replay, dir, 'interleaved replay'), state.rows.map((row) => ({
    sessionId: sid, seq: row.seq, role: row.speakerRef === 'owner' ? 'user' : 'assistant', text: row.text,
  })), 'interleaved replay')
  return { rows: state.rows.length, cursor: state.cursor, excludedEvents: 9 }
})

test('未完成回合：先等待且不污染游标；宿主补上turn/end后只收录新回合', async ({ dir }) => {
  const sid = 'archive-018-waiting'
  const first = makeTurn(0, 1, '已经结束的问题', '已经结束的回答')
  const partial = makeTurn(4, 2, '还在聊的问题', '先出现的回复，但回合尚未结束')
  // Keep start, user, assistant; the turn/end is appended later.
  const events = [...first.events, ...partial.events.slice(0, 3)]
  assert.equal(events.length, 7)
  const backend = makeBackend(sid, events)

  const wait = await ingestOnce({ dir, backend })
  assertOkShape(wait, 'waiting on live turn')
  assert.equal(wait.waiting, true, 'open turn sets waiting')
  assert.equal(wait.hasMore, false, 'open turn is not a next batch')
  assert.equal(wait.archived, 2, 'the completed preceding turn is still archived')
  assert.equal(wait.cursor, 3, 'cursor must stay at the last safely completed turn boundary')
  let state = assertReportMatchesDisk(wait, dir, 'waiting on live turn')
  assert.equal(state.cursor, 3)
  assertRows(state, bodyExpectations(first.events), 'waiting on live turn')
  assert.equal(backend.openHandles, 0)

  const waitReplay = await ingestOnce({ dir, backend })
  assertOkShape(waitReplay, 'waiting replay')
  assert.equal(waitReplay.archived, 0)
  assert.equal(waitReplay.waiting, true)
  assert.equal(waitReplay.hasMore, false)
  assert.equal(waitReplay.cursor, 3)
  assertRows(assertReportMatchesDisk(waitReplay, dir, 'waiting replay'), bodyExpectations(first.events), 'waiting replay')

  const end = {
    type: 'turn/end', seq: 7, time: BASE_TIME + 7000,
    data: { turn: 2, reason: { kind: 'completed' } },
  }
  backend.events.push(end)
  const finish = await ingestOnce({ dir, backend })
  assertOkShape(finish, 'finished live turn')
  assert.equal(finish.waiting, false)
  assert.equal(finish.hasMore, false)
  assert.equal(finish.archived, 2, 'only the newly completed turn is new')
  assert.equal(finish.cursor, 7)
  state = assertReportMatchesDisk(finish, dir, 'finished live turn')
  assertRows(state, bodyExpectations(backend.events), 'finished live turn')
  assert.equal(state.rows.length, 4)

  const finalReplay = await ingestOnce({ dir, backend })
  assertOkShape(finalReplay, 'finished replay')
  assert.equal(finalReplay.archived, 0)
  assert.equal(finalReplay.waiting, false)
  assert.equal(finalReplay.cursor, 7)
  assertRows(assertReportMatchesDisk(finalReplay, dir, 'finished replay'), bodyExpectations(backend.events), 'finished replay')
  return { duringWait: wait.archived, afterEnd: finish.archived, rows: 4 }
})

test('只有半轮：等待时不写任何事件，结束后完整收录一轮', async ({ dir }) => {
  const sid = 'archive-018-only-open'
  const partial = makeTurn(0, 1, '只有半轮的问题', '只有半轮的回答')
  const backend = makeBackend(sid, partial.events.slice(0, 3))
  const wait = await ingestOnce({ dir, backend })
  assertOkShape(wait, 'only open turn')
  assert.equal(wait.archived, 0)
  assert.equal(wait.waiting, true)
  assert.equal(wait.hasMore, false)
  assert.equal(wait.cursor, -1, 'no boundary in an unfinished turn is safe to commit')
  let state = assertReportMatchesDisk(wait, dir, 'only open turn')
  assert.equal(state.rows.length, 0)
  assert.equal(state.cursor, -1)
  assert.equal(backend.openHandles, 0)

  backend.events.push(partial.events.at(-1))
  const finish = await ingestOnce({ dir, backend })
  assertOkShape(finish, 'only turn completed')
  assert.equal(finish.waiting, false)
  assert.equal(finish.hasMore, false)
  assert.equal(finish.archived, 2)
  assert.equal(finish.cursor, 3)
  state = assertReportMatchesDisk(finish, dir, 'only turn completed')
  assertRows(state, bodyExpectations(backend.events), 'only turn completed')
  return { rows: state.rows.length, cursor: state.cursor }
})

test('20,004事件两轮：跨页读完，归档4条正文且不混入工具填充', async ({ dir }) => {
  const sid = 'archive-018-two-long'
  const events = []
  for (let turn = 1; turn <= 2; turn++) {
    const start = (turn - 1) * 10002
    const at = (seq) => BASE_TIME + seq * 1000
    events.push({ seq: start, type: 'turn/start', time: at(start), data: { turn } })
    events.push({
      seq: start + 1, type: 'user/message', time: at(start + 1),
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: `长回合${turn}：用户正文` }] } },
    })
    for (let i = 0; i < 9998; i++) {
      const seq = start + 2 + i
      events.push({
        seq, time: at(seq), type: i % 2 === 0 ? 'tool/call' : 'tool/result',
        data: { turn, tool: 'synthetic.long', arguments: { marker: `FILLER-${turn}-${i}` }, result: `TOOL-ONLY-${i}` },
      })
    }
    events.push({
      seq: start + 10000, type: 'assistant/message', time: at(start + 10000),
      data: { turn, message: { content: [{ type: 'text', text: `长回合${turn}：助手正文` }] } },
    })
    events.push({ seq: start + 10001, type: 'turn/end', time: at(start + 10001), data: { turn, reason: { kind: 'completed' } } })
  }
  assert.equal(events.length, 20004)
  const backend = makeBackend(sid, events)
  let added = 0
  let calls = 0
  let firstHasMore = null
  let previousCursor = -1
  for (;;) {
    const before = diskState(dir)
    const result = await ingestOnce({ dir, backend })
    calls += 1
    assertOkShape(result, `20,004 event pass ${calls}`)
    const state = assertReportMatchesDisk(result, dir, `20,004 event pass ${calls}`)
    assert.equal(result.archived, state.rows.length - before.rows.length, 'archived counts only new durable rows')
    assert.equal(result.waiting, false, 'both turns are complete')
    if (firstHasMore === null) firstHasMore = result.hasMore
    added += result.archived
    if (!result.hasMore) {
      assert.equal(result.cursor, 20003)
      break
    }
    assert.ok(result.cursor > previousCursor, 'a hasMore=true return must make forward progress')
    previousCursor = result.cursor
    assert.ok(calls < 12, 'unexpectedly many batches for two turns')
    assert.equal(backend.openHandles, 0)
  }
  assert.equal(added, 4, 'both turns archive exactly one user and one assistant message')
  const state = diskState(dir)
  assert.equal(state.cursor, 20003)
  assertRows(state, [
    { sessionId: sid, seq: 1, role: 'user', text: '长回合1：用户正文' },
    { sessionId: sid, seq: 10000, role: 'assistant', text: '长回合1：助手正文' },
    { sessionId: sid, seq: 10003, role: 'user', text: '长回合2：用户正文' },
    { sessionId: sid, seq: 20002, role: 'assistant', text: '长回合2：助手正文' },
  ], '20,004 event final state')
  assert.ok(state.rows.every((row) => !/FILLER|TOOL-ONLY/.test(row.text)), 'tool payloads never become archived text')
  assert.equal(backend.openHandles, 0)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, '20,004 replay')
  assert.equal(replay.archived, 0)
  assert.equal(replay.hasMore, false)
  assert.equal(replay.cursor, 20003)
  return { calls, firstHasMore, rows: state.rows.length, rowsAdded: added }
})

test('单轮20,002事件：跨过20,000上限取到结尾，仅收录2条且无原地重试', async ({ dir }) => {
  const sid = 'archive-018-one-long'
  const at = (seq) => BASE_TIME + seq * 1000
  const events = [
    { seq: 0, type: 'turn/start', time: at(0), data: { turn: 1 } },
    {
      seq: 1, type: 'user/message', time: at(1),
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '超长单轮：用户正文' }] } },
    },
  ]
  for (let i = 0; i < 19998; i++) {
    const seq = 2 + i
    events.push({
      seq, time: at(seq), type: i % 2 === 0 ? 'tool/call' : 'tool/result',
      data: { turn: 1, tool: 'synthetic.long', arguments: { marker: `FILLER-${i}` }, result: `TOOL-ONLY-${i}` },
    })
  }
  events.push({
    seq: 20000, type: 'assistant/message', time: at(20000),
    data: { turn: 1, message: { content: [{ type: 'text', text: '超长单轮：助手正文' }] } },
  })
  events.push({ seq: 20001, type: 'turn/end', time: at(20001), data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(events.length, 20002)
  const backend = makeBackend(sid, events)
  let added = 0
  let calls = 0
  let previousCursor = -1
  let sawHasMore = false
  for (;;) {
    const before = diskState(dir)
    const result = await ingestOnce({ dir, backend })
    calls += 1
    assertOkShape(result, `20,002 event pass ${calls}`)
    const state = assertReportMatchesDisk(result, dir, `20,002 event pass ${calls}`)
    assert.equal(result.archived, state.rows.length - before.rows.length)
    assert.equal(result.waiting, false, 'the turn/end after seq 20,000 was reached')
    added += result.archived
    if (!result.hasMore) {
      assert.equal(result.cursor, 20001)
      break
    }
    sawHasMore = true
    assert.ok(result.cursor > previousCursor, 'hasMore=true must advance the durable cursor, never retry in place')
    previousCursor = result.cursor
    assert.ok(calls < 12, 'unexpectedly many batches for one turn')
    assert.equal(backend.openHandles, 0)
  }
  assert.equal(added, 2)
  assert.ok(backend.readOffsets.some((offset) => offset >= 20000), 'host events at/after seq 20000 must actually be read')
  const state = diskState(dir)
  assert.equal(state.cursor, 20001)
  assertRows(state, [
    { sessionId: sid, seq: 1, role: 'user', text: '超长单轮：用户正文' },
    { sessionId: sid, seq: 20000, role: 'assistant', text: '超长单轮：助手正文' },
  ], '20,002 event final state')
  assert.ok(state.rows.every((row) => !/FILLER|TOOL-ONLY/.test(row.text)))
  assert.equal(backend.openHandles, 0)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, '20,002 replay')
  assert.equal(replay.archived, 0)
  assert.equal(replay.hasMore, false)
  assert.equal(replay.waiting, false)
  assert.equal(replay.cursor, 20001)
  assertRows(assertReportMatchesDisk(replay, dir, '20,002 replay'), [
    { sessionId: sid, seq: 1, role: 'user', text: '超长单轮：用户正文' },
    { sessionId: sid, seq: 20000, role: 'assistant', text: '超长单轮：助手正文' },
  ], '20,002 replay')
  return { calls, sawHasMore, rows: state.rows.length, rowsAdded: added }
})

test('首次写入失败：非ok、零确认行、清理临时文件；重试后不丢不重', async ({ dir }) => {
  const sid = 'archive-018-write-fail'
  const events = makeTurns(4)
  const backend = makeBackend(sid, events)
  const failing = injectedIo({ failRenameAt: 1 })
  const failed = await ingestOnce({ dir, backend, io: failing })
  if (failed?.status === 'ok') failWithResult('an unconfirmed first write must never be reported as success', failed)
  assert.equal(backend.openHandles, 0, 'host handle closes on write failure')
  let state = diskState(dir)
  assert.equal(state.rows.length, 0, 'no row is confirmed after failed first commit')
  assert.equal(state.cursor, -1)
  noTemporaryFiles(dir)
  assert.ok(failing.calls.renames >= 1, 'the injected failure point was reached')

  const retried = await ingestOnce({ dir, backend })
  assertOkShape(retried, 'retry after first write failure')
  assert.equal(retried.archived, 8, 'retry archives all four turns, with no hidden partial write')
  assert.equal(retried.cursor, events.at(-1).seq)
  assert.equal(retried.hasMore, false)
  assert.equal(retried.waiting, false)
  state = assertReportMatchesDisk(retried, dir, 'retry after first write failure')
  assertRows(state, bodyExpectations(events), 'retry after first write failure')
  noTemporaryFiles(dir)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, 'replay after retry')
  assert.equal(replay.archived, 0)
  assert.equal(replay.cursor, state.cursor)
  assertRows(assertReportMatchesDisk(replay, dir, 'replay after retry'), bodyExpectations(events), 'replay after retry')
  return { failedStatus: failed.status ?? null, retryArchived: retried.archived, replayArchived: replay.archived }
})

test('已确认进度遇写失败：原快照保留；后续调用继续读剩余回合', async ({ dir }) => {
  const sid = 'archive-018-resume-after-fail'
  const events = makeTurns(205)
  const backend = makeBackend(sid, events)
  const first = await ingestOnce({ dir, backend })
  assertOkShape(first, 'confirmed first batch')
  assert.equal(first.archived, 400)
  const before = diskState(dir)
  assert.equal(before.rows.length, 400)
  assert.equal(before.cursor, 799)

  const failing = injectedIo({ failRenameAt: 1 })
  const failed = await ingestOnce({ dir, backend, io: failing })
  if (failed?.status === 'ok') failWithResult('a failed continuation must never be reported as success', failed)
  assert.ok(failing.calls.renames >= 1, 'the injected failure point was reached')
  assert.equal(backend.openHandles, 0)
  const afterFail = diskState(dir)
  assert.equal(afterFail.cursor, 799, 'confirmed cursor survives a failed continuation')
  assert.equal(afterFail.rows.length, 400, 'confirmed rows survive a failed continuation')
  assert.deepEqual(afterFail.rows, before.rows)
  noTemporaryFiles(dir)

  const continued = await ingestOnce({ dir, backend })
  assertOkShape(continued, 'continuation after failed commit')
  assert.equal(continued.archived, 10, 'only the five turns not yet on disk are new')
  assert.equal(continued.hasMore, false)
  assert.equal(continued.waiting, false)
  assert.equal(continued.cursor, 819)
  const state = assertReportMatchesDisk(continued, dir, 'continuation after failed commit')
  assertRows(state, bodyExpectations(events), 'continuation after failed commit')
  return { confirmedBeforeFailure: before.rows.length, failedStatus: failed.status ?? null, afterFailureRows: afterFail.rows.length, finalRows: state.rows.length }
})

test('写入已落盘但回执不可读：不报成功；重开核对真实快照后只补余下回合', async ({ dir }) => {
  const sid = 'archive-018-unreadable-receipt'
  const events = makeTurns(4)
  const backend = makeBackend(sid, events)
  const unstable = injectedIo({ corruptReadbackAfterRename: 1 })
  const uncertain = await ingestOnce({ dir, backend, io: unstable })
  if (uncertain?.status === 'ok') failWithResult('unreadable commit read-back must not be reported as success', uncertain)
  assert.ok(unstable.calls.renames >= 1, 'rename succeeded before its read-back was corrupted')
  assert.equal(unstable.calls.corruptedReadbacks, 1, 'exactly one read-back was corrupted')
  assert.equal(backend.openHandles, 0, 'host handle closes on an uncertain append receipt')
  noTemporaryFiles(dir)

  // The rename already made a valid durable prefix. Its size is an
  // implementation batching detail; it must contain whole turns only.
  const expected = bodyExpectations(events)
  let state = diskState(dir)
  const durable = state.rows.length
  assert.ok(durable > 0 && durable < expected.length, 'the injected failure occurred after at least one durable turn and before all four')
  assert.equal(durable % 2, 0, 'durable prefix ends at whole turns')
  assertRows(state, expected.slice(0, durable), 'durable prefix after unreadable receipt')
  assert.equal(state.cursor, 2 * durable - 1, 'durable cursor ends at the last fully archived turn')
  if (Object.hasOwn(uncertain, 'cursor')) assert.equal(uncertain.cursor, state.cursor, 'failure receipt, if present, reports the reconciled durable cursor')
  if (Object.hasOwn(uncertain, 'archived')) assert.equal(uncertain.archived, durable, 'failure receipt, if present, counts only rows actually durable')

  const retried = await ingestOnce({ dir, backend })
  assertOkShape(retried, 'retry after unreadable receipt')
  assert.equal(retried.archived, expected.length - durable, 'retry writes only the turns missing from the reconciled snapshot')
  assert.equal(retried.hasMore, false)
  assert.equal(retried.waiting, false)
  assert.equal(retried.cursor, events.at(-1).seq)
  state = assertReportMatchesDisk(retried, dir, 'retry after unreadable receipt')
  assertRows(state, expected, 'retry after unreadable receipt')
  noTemporaryFiles(dir)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, 'replay after reconciled retry')
  assert.equal(replay.archived, 0)
  assert.equal(replay.cursor, state.cursor)
  assertRows(assertReportMatchesDisk(replay, dir, 'replay after reconciled retry'), expected, 'replay after reconciled retry')
  return { failedStatus: uncertain.status ?? null, durableRowsAfterFailure: durable, retryAdded: retried.archived, finalRows: state.rows.length }
})

test('宿主读取异常：非ok、不确认部分前缀；重试从完整轮次继续', async ({ dir }) => {
  const sid = 'archive-018-read-fail'
  const events = makeTurns(2)
  const backend = makeBackend(sid, events)
  let failedOnce = false
  const firstHost = hostFor(backend, {
    readCap: 2,
    failRead: (offset) => {
      if (offset === 2 && !failedOnce) { failedOnce = true; return true }
      return false
    },
  })
  const failed = await ingestSessionToArchive({
    persistence: firstHost, partition: openPartition(dir), source, sessionId: sid,
  })
  assert.equal(failedOnce, true, 'the injected read failure was reached after a successful first page')
  if (failed?.status === 'ok') failWithResult('host read failure must not report success', failed)
  assert.equal(backend.openHandles, 0, 'host handle closes after read failure')
  let state = diskState(dir)
  assert.equal(state.rows.length, 0)
  assert.equal(state.cursor, -1)
  noTemporaryFiles(dir)

  const retryHost = hostFor(backend, { readCap: 3 })
  const retried = await ingestSessionToArchive({
    persistence: retryHost, partition: openPartition(dir), source, sessionId: sid,
  })
  assertOkShape(retried, 'retry after host read failure')
  assert.equal(retried.archived, 4)
  assert.equal(retried.hasMore, false)
  assert.equal(retried.waiting, false)
  assert.equal(retried.cursor, events.at(-1).seq)
  state = assertReportMatchesDisk(retried, dir, 'retry after host read failure')
  assertRows(state, bodyExpectations(events), 'retry after host read failure')
  assert.equal(backend.openHandles, 0)
  return { failedStatus: failed.status ?? null, retryArchived: retried.archived }
})

test('读取异常发生在已确认整轮之后：保留完整轮、不越过断点；重试只补其余轮次', async ({ dir }) => {
  const sid = 'archive-018-read-fail-after-turn'
  const events = makeTurns(3)
  const backend = makeBackend(sid, events)
  let failedOnce = false
  const firstHost = hostFor(backend, {
    readCap: 4,
    failRead: (offset) => {
      if (offset === 4 && !failedOnce) { failedOnce = true; return true }
      return false
    },
  })
  const failed = await ingestSessionToArchive({
    persistence: firstHost, partition: openPartition(dir), source, sessionId: sid,
  })
  assert.equal(failedOnce, true, 'first complete turn was read before the failure at the next page')
  if (failed?.status === 'ok') failWithResult('host read failure must not report success', failed)
  assert.equal(backend.openHandles, 0)
  let state = diskState(dir)
  // Streaming may already have committed the complete first turn. That is
  // acceptable only as a whole turn with an honest confirmed cursor.
  assert.ok(state.rows.length === 0 || state.rows.length === 2, 'no partial turn may survive a read failure')
  if (state.rows.length === 2) {
    assert.equal(state.cursor, 3, 'confirmed prefix ends exactly at turn one end')
    assertRows(state, bodyExpectations(events).slice(0, 2), 'complete prefix before read failure')
  } else {
    assert.equal(state.cursor, -1)
  }
  if (Object.hasOwn(failed, 'cursor')) assert.equal(failed.cursor, state.cursor, 'failure receipt cursor matches durable snapshot')
  if (Object.hasOwn(failed, 'archived')) assert.equal(failed.archived, state.rows.length, 'failure receipt counts durable rows only')
  noTemporaryFiles(dir)

  const beforeRetry = state.rows.length
  const retryHost = hostFor(backend)
  const retried = await ingestSessionToArchive({
    persistence: retryHost, partition: openPartition(dir), source, sessionId: sid,
  })
  assertOkShape(retried, 'retry after mid-stream read failure')
  assert.equal(retried.archived, 6 - beforeRetry, 'retry archives only complete turns absent from the durable prefix')
  assert.equal(retried.cursor, events.at(-1).seq)
  assert.equal(retried.hasMore, false)
  assert.equal(retried.waiting, false)
  state = assertReportMatchesDisk(retried, dir, 'retry after mid-stream read failure')
  assertRows(state, bodyExpectations(events), 'retry after mid-stream read failure')
  assert.equal(backend.openHandles, 0)

  const replay = await ingestOnce({ dir, backend })
  assertOkShape(replay, 'replay after mid-stream retry')
  assert.equal(replay.archived, 0)
  assert.equal(replay.cursor, state.cursor)
  assertRows(assertReportMatchesDisk(replay, dir, 'replay after mid-stream retry'), bodyExpectations(events), 'replay after mid-stream retry')
  return { failedStatus: failed.status ?? null, completeTurnsAlreadyConfirmed: beforeRetry / 2, retryArchived: retried.archived, finalRows: state.rows.length }
})

test('beforeCommit：同步true可提交；false否决新写且不报成功，已有进度不变', async ({ dir }) => {
  const sid = 'archive-018-before-commit'
  const events = makeTurns(4)
  const backend = makeBackend(sid, events)
  let denied = 0
  const veto = await ingestOnce({ dir, backend, extra: { beforeCommit: () => { denied += 1; return false } } })
  assert.ok(denied >= 1, 'beforeCommit must be called before the first commit')
  if (veto?.status === 'ok') failWithResult('a vetoed write must not report success', veto)
  assert.equal(diskState(dir).rows.length, 0, 'a vetoed first commit writes no rows')
  assert.equal(diskState(dir).cursor, -1)
  assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0, 'a vetoed first commit leaves no partition/temp file')

  let allowed = 0
  const committed = await ingestOnce({
    dir, backend, extra: { maxTurns: 2, beforeCommit: () => { allowed += 1; return true } },
  })
  assert.ok(allowed >= 1, 'beforeCommit must be called on an allowed commit')
  assertOkShape(committed, 'beforeCommit true')
  assert.equal(committed.archived, 4, 'returning true (and only false vetoes) permits normal commit')
  assert.equal(committed.hasMore, true, 'two turns remain for the veto continuation')
  assert.equal(committed.waiting, false)
  const before = diskState(dir)
  assertRows(before, bodyExpectations(events).slice(0, 4), 'beforeCommit true')
  const targetFile = join(dir, `${sha256(source)}.json`)
  assert.equal(existsSync(targetFile), true)
  const bytesBefore = readFileSync(targetFile)

  let deniedAgain = 0
  const vetoAfter = await ingestOnce({ dir, backend, extra: { beforeCommit: () => { deniedAgain += 1; return false } } })
  assert.ok(deniedAgain >= 1, 'beforeCommit runs for a continuation with new turns too')
  if (vetoAfter?.status === 'ok') failWithResult('a vetoed continuation must not report success', vetoAfter)
  assert.deepEqual(readFileSync(targetFile), bytesBefore, 'a veto must leave the durable partition byte-for-byte unchanged')
  assert.deepEqual(diskState(dir).rows, before.rows)
  assert.equal(diskState(dir).cursor, before.cursor)

  const finish = await ingestOnce({ dir, backend })
  assertOkShape(finish, 'continuation after veto')
  assert.equal(finish.archived, 4, 'the vetoed turns are still available exactly once')
  assert.equal(finish.hasMore, false)
  assert.equal(finish.waiting, false)
  const finalState = assertReportMatchesDisk(finish, dir, 'continuation after veto')
  assertRows(finalState, bodyExpectations(events), 'continuation after veto')
  assert.equal(backend.openHandles, 0)
  return { denied, allowed, deniedAgain, rows: finalState.rows.length }
})

test('事件来源过滤：仅真实用户正文与可信助手正文入档，拦截伪来源、工具与中断内容', async ({ dir }) => {
  const sid = 'archive-018-sources'
  const at = (seq) => BASE_TIME + seq * 1000
  const nested = (kind, text) => ({
    message: { source: kind === undefined ? undefined : { kind }, content: [{ type: 'text', text }] },
  })
  const events = [
    { seq: 0, type: 'turn/start', time: at(0), data: { turn: 1 } },
    { seq: 1, type: 'user/message', time: at(1), data: nested('user', '可信主人正文') },
    { seq: 2, type: 'user/message', time: at(2), data: nested('system', '系统伪正文') },
    { seq: 3, type: 'user/message', time: at(3), data: nested('subagent', '子代理伪正文') },
    { seq: 4, type: 'user/message', time: at(4), data: nested('assistant', '助手伪用户正文') },
    { seq: 5, type: 'user/message', time: at(5), data: nested(undefined, '没有来源的正文') },
    {
      seq: 6, type: 'user/message', time: at(6),
      data: { message: { source: { kind: 'user' }, content: [{ type: 'tool_use', id: 't1', name: 'synthetic', input: { text: '非text块正文' } }] } },
    },
    { seq: 7, type: 'user/message', time: at(7), data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '   \n ' }] } } },
    { seq: 8, type: 'tool/call', time: at(8), data: { turn: 1, name: 'synthetic.tool', arguments: { text: '工具调用正文' } } },
    { seq: 9, type: 'tool/result', time: at(9), data: { turn: 1, name: 'synthetic.tool', result: '工具结果正文' } },
    { seq: 10, type: 'assistant/message', time: at(10), data: { turn: 1, interrupted: true, message: { content: [{ type: 'text', text: '中断的助手半句' }] } } },
    { seq: 11, type: 'assistant/message', time: at(11), data: { turn: 1, message: { content: [{ type: 'text', text: '可信助手正文' }] } } },
    { seq: 12, type: 'internal/notice', time: at(12), data: { text: '内部通知正文' } },
    { seq: 13, type: 'turn/end', time: at(13), data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const backend = makeBackend(sid, events)
  const result = await ingestOnce({ dir, backend })
  assertOkShape(result, 'source filtering')
  assert.equal(result.archived, 2)
  assert.equal(result.cursor, 13, 'excluded events advance the cursor')
  assert.equal(result.hasMore, false)
  assert.equal(result.waiting, false)
  const state = assertReportMatchesDisk(result, dir, 'source filtering')
  assertRows(state, [
    { sessionId: sid, seq: 1, role: 'user', text: '可信主人正文' },
    { sessionId: sid, seq: 11, role: 'assistant', text: '可信助手正文' },
  ], 'source filtering')
  for (const forbidden of ['系统伪正文', '子代理伪正文', '助手伪用户正文', '没有来源的正文', '非text块正文', '工具调用正文', '工具结果正文', '中断的助手半句', '内部通知正文']) {
    assert.ok(state.rows.every((row) => !row.text.includes(forbidden)), `non-source content leaked: ${forbidden}`)
  }
  return { rows: state.rows.length, cursor: state.cursor }
})

test('断序、倒序与缺口：拒绝非ok；不收录断轮内容，修复宿主后只补未确认整轮', async ({ dir, subdir }) => {
  const diagnostic = []
  for (const [label, damage] of [
    ['missing-inside-first-turn', (events) => events.filter((event) => event.seq !== 2)],
    ['swapped-first-turn', (events) => {
      const copy = events.slice()
      ;[copy[1], copy[2]] = [copy[2], copy[1]]
      return copy
    }],
  ]) {
    const caseDir = subdir(label)
    const sid = `archive-018-${label}`
    const valid = makeTurns(2)
    const backend = makeBackend(sid, damage(valid))
    const bad = await ingestOnce({ dir: caseDir, backend })
    if (bad?.status === 'ok') failWithResult(`${label}: broken sequence must not report success`, bad)
    assert.equal(backend.openHandles, 0, `${label}: handle closes on broken sequence`)
    let state = diskState(caseDir)
    assert.equal(state.rows.length, 0, `${label}: no row may come from an unverified first turn`)
    assert.equal(state.cursor, -1, `${label}: no cursor progress`)
    noTemporaryFiles(caseDir)

    backend.events = valid
    const repaired = await ingestOnce({ dir: caseDir, backend })
    assertOkShape(repaired, `${label}: repaired host`)
    assert.equal(repaired.archived, 4, `${label}: once host is contiguous both clean turns archive`)
    assert.equal(repaired.cursor, valid.at(-1).seq)
    assert.equal(repaired.hasMore, false)
    assert.equal(repaired.waiting, false)
    state = assertReportMatchesDisk(repaired, caseDir, `${label}: repaired host`)
    assertRows(state, bodyExpectations(valid), `${label}: repaired host`)
    diagnostic.push({ label, rejectedAs: bad.status })
  }

  // A gap after a complete first turn may keep that confirmed whole turn in a
  // streaming implementation. It must never persist a partial second turn.
  const tailDir = subdir('gap-after-complete-turn')
  const sid = 'archive-018-gap-tail'
  const valid = makeTurns(3)
  const broken = valid.filter((event) => event.seq !== 5)
  const backend = makeBackend(sid, broken)
  const bad = await ingestOnce({ dir: tailDir, backend })
  if (bad?.status === 'ok') failWithResult('gap after first turn must not report success', bad)
  assert.equal(backend.openHandles, 0)
  let state = diskState(tailDir)
  const confirmed = state.rows.length
  assert.ok(confirmed === 0 || confirmed === 2, 'only zero rows or the complete first turn may be confirmed')
  if (confirmed === 2) {
    assert.equal(state.cursor, 3)
    assertRows(state, bodyExpectations(valid).slice(0, 2), 'gap-after-complete-turn prefix')
  } else {
    assert.equal(state.cursor, -1)
  }
  if (Object.hasOwn(bad, 'cursor')) assert.equal(bad.cursor, state.cursor)
  if (Object.hasOwn(bad, 'archived')) assert.equal(bad.archived, confirmed)

  backend.events = valid
  const repaired = await ingestOnce({ dir: tailDir, backend })
  assertOkShape(repaired, 'gap-after-complete-turn repaired')
  assert.equal(repaired.archived, 6 - confirmed, 'retry adds only unconfirmed whole turns')
  assert.equal(repaired.cursor, valid.at(-1).seq)
  assert.equal(repaired.hasMore, false)
  assert.equal(repaired.waiting, false)
  state = assertReportMatchesDisk(repaired, tailDir, 'gap-after-complete-turn repaired')
  assertRows(state, bodyExpectations(valid), 'gap-after-complete-turn repaired')
  const replay = await ingestOnce({ dir: tailDir, backend })
  assertOkShape(replay, 'gap-after-complete-turn replay')
  assert.equal(replay.archived, 0)
  assert.equal(replay.cursor, state.cursor)
  assertRows(assertReportMatchesDisk(replay, tailDir, 'gap-after-complete-turn replay'), bodyExpectations(valid), 'gap-after-complete-turn replay')
  diagnostic.push({ label: 'gap-after-complete-turn', rejectedAs: bad.status, confirmedBeforeRepair: confirmed })
  return { cases: diagnostic, finalRowsPerCase: [4, 4, 6] }
})

test('派生会话与错误身份：拒绝读取和写入（seeded/subagent/inherited/depth/header）', async ({ dir, subdir }) => {
  const variants = [
    ['seeded', { header: { isSeeded: true } }],
    ['origin-subagent', { header: { origin: 'subagent' } }],
    ['inherited', { inheritedEventCount: 1 }],
    ['delegation-depth', { header: { delegationDepth: 1 } }],
  ]
  const results = []
  for (const [label, opts] of variants) {
    const caseDir = subdir(label)
    const sid = `archive-018-derived-${label}`
    const backend = makeBackend(sid, makeTurns(1), opts)
    const result = await ingestOnce({ dir: caseDir, backend })
    if (result?.status === 'ok') failWithResult(`${label}: derived session must not report ok`, result)
    assert.equal(backend.readCalls, 0, `${label}: derived session must be rejected before reading its events`)
    assert.equal(backend.openHandles, 0, `${label}: handle closed`)
    const state = diskState(caseDir)
    assert.equal(state.rows.length, 0, `${label}: no archived rows`)
    assert.equal(state.cursor, -1, `${label}: no cursor progress`)
    assert.equal(readdirSync(caseDir).length, 0, `${label}: no partition/temp file`)
    results.push({ label, status: result.status ?? null })
  }

  // Wrong session identity is also not a grant to read another persisted ID.
  const mismatchDir = subdir('header-mismatch')
  const backend = makeBackend('archive-018-real', makeTurns(1), { header: { id: 'archive-018-other' } })
  const mismatch = await ingestSessionToArchive({
    persistence: hostFor(backend), partition: openPartition(mismatchDir),
    source, sessionId: 'archive-018-real',
  })
  if (mismatch?.status === 'ok') failWithResult('header/session identity mismatch must not report ok', mismatch)
  assert.equal(backend.readCalls, 0, 'mismatched header rejected before opening events')
  assert.equal(backend.openHandles, 0)
  assert.equal(diskState(mismatchDir).rows.length, 0)
  assert.equal(readdirSync(mismatchDir).length, 0)
  results.push({ label: 'header-mismatch', status: mismatch.status ?? null })
  return { rejected: results }
})

test('结束原因：max-tokens收录；中断回合跳过且不卡住其后的完整回合', async ({ dir }) => {
  const sid = 'archive-018-end-reasons'
  const a = makeTurn(0, 1, '上限问题', '达到上限的回复', { reason: 'max-tokens' })
  const b = makeTurn(4, 2, '中断问题', '不应收录的中断回复', { reason: 'interrupted' })
  const c = makeTurn(8, 3, '后续问题', '后续正常回复')
  const events = [...a.events, ...b.events, ...c.events]
  const backend = makeBackend(sid, events)
  const result = await ingestOnce({ dir, backend })
  assertOkShape(result, 'end reasons')
  assert.equal(result.archived, 4, 'max-tokens and the following completed turn archive; interrupted does not')
  assert.equal(result.cursor, events.at(-1).seq, 'an intentionally skipped closed turn cannot block the next turn')
  assert.equal(result.hasMore, false)
  assert.equal(result.waiting, false)
  assert.ok(result.skipped >= 1, 'closed interrupted turn is counted as skipped')
  const state = assertReportMatchesDisk(result, dir, 'end reasons')
  assertRows(state, [
    { sessionId: sid, seq: 1, role: 'user', text: '上限问题' },
    { sessionId: sid, seq: 2, role: 'assistant', text: '达到上限的回复' },
    { sessionId: sid, seq: 9, role: 'user', text: '后续问题' },
    { sessionId: sid, seq: 10, role: 'assistant', text: '后续正常回复' },
  ], 'end reasons')
  assert.ok(state.rows.every((row) => !row.text.includes('中断')), 'interrupted assistant text must not enter archive')
  return { rows: state.rows.length, skipped: result.skipped, cursor: state.cursor }
})

// ---------------------------------------------------------------------------
// Runner, per-case identity checks, and evidence output.
// ---------------------------------------------------------------------------

function removeVerified(path, expectedParent, identity, label) {
  const real = realpathSync(path)
  assert.equal(real, path, `${label}: resolved path changed`)
  assert.equal(dirname(real), expectedParent, `${label}: unexpected parent`)
  const current = statSync(real, { bigint: true })
  assert.equal(current.isDirectory(), true, `${label}: not a directory`)
  assert.equal(current.dev, identity.dev, `${label}: device identity changed`)
  assert.equal(current.ino, identity.ino, `${label}: inode identity changed`)
  rmSync(real, { recursive: true, force: false })
  assert.equal(existsSync(real), false, `${label}: cleanup incomplete`)
}

const results = []
let harnessError = null
try {
  for (let i = 0; i < tests.length; i++) {
    const { name, run } = tests[i]
    const dir = join(runRoot, `${String(i + 1).padStart(2, '0')}-case`)
    mkdirSync(dir)
    const identity = statSync(dir, { bigint: true })
    assert.equal(realpathSync(dir), dir)
    const started = process.hrtime.bigint()
    let row = { name, ok: false }
    try {
      const metrics = await run({
        dir,
        subdir(label) {
          const child = join(dir, label)
          mkdirSync(child)
          assert.equal(realpathSync(child), child)
          return child
        },
      })
      row = { name, ok: true, metrics: metrics ?? null }
    } catch (error) {
      row = {
        name, ok: false,
        error: {
          name: error?.name ?? 'Error', message: String(error?.message ?? error),
          ...(error?.observed ? { observed: error.observed } : {}),
        },
      }
    } finally {
      row.durationMs = Number((process.hrtime.bigint() - started) / 1000000n)
      try {
        removeVerified(dir, runRoot, identity, `case ${i + 1} ${name}`)
      } catch (error) {
        row = { ...row, ok: false, cleanupError: String(error?.message ?? error) }
      }
      results.push(row)
      process.stdout.write(`${row.ok ? 'PASS' : 'FAIL'}  ${name}\n`)
      if (!row.ok) process.stdout.write(`      ${row.error ? `${row.error.name}: ${row.error.message}` : row.cleanupError}\n`)
    }
  }
} catch (error) {
  harnessError = String(error?.stack ?? error)
} finally {
  try {
    removeVerified(runRoot, reportsReal, runIdentity, 'run root')
  } catch (error) {
    harnessError = `${harnessError ?? ''}\ncleanup: ${String(error?.message ?? error)}`.trim()
  }
}

const failed = results.filter((row) => !row.ok).length
const evidenceFiles = ['archive-host-ingest.js', 'archive-turn-ingest.js', 'archive-store.js', 'archive-ingest.js', 'archive-commit.js']
const report = {
  suite: 'archive-018',
  mode: baselineMode ? 'baseline-readonly' : 'development-018',
  target: targetLabel,
  targetRelativeToWorkspace: relative(repoRoot, targetRoot).split(sep).join('/'),
  command: baselineMode ? 'node tests/archive-018.mjs --baseline' : 'node tests/archive-018.mjs',
  node: process.version,
  startedAt: new Date(BASE_TIME).toISOString(),
  finishedAt: new Date().toISOString(),
  sourceDigests: Object.fromEntries(evidenceFiles.map((name) => {
    const path = join(targetRoot, 'lib', 'orbit', name)
    return [name, existsSync(path) ? sha256(readFileSync(path)) : null]
  })),
  summary: { total: results.length, passed: results.length - failed, failed },
  harnessError,
  results,
  notes: [
    'Only synthetic sessions and random temporary partitions under reports/green were used.',
    'Baseline mode imports public 0.1.7 read-only; all partition writes still target the isolated temp directory.',
  ],
}
const reportPath = join(reportsReal, baselineMode ? 'baseline-old.json' : 'green-018.json')
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
process.stdout.write(`\n${report.mode}: ${report.summary.passed}/${report.summary.total} passed on ${targetLabel}\n`)
process.stdout.write(`report: ${relative(copyRoot, reportPath).split(sep).join('/')}\n`)
if (harnessError || failed) process.exitCode = 1
