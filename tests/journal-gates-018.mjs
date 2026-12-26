import { home, root, pkg, store, mod, baseline } from './isolate.mjs'
// Independent acceptance for the opt-in debug journal and the main memory paths
// that must keep working while that journal is off, on, switched or reloaded.
//
//   node tests/journal-gates-018.mjs
//
// The first line imports isolate.mjs deliberately. It supplies a fresh random
// home, cleans DSH/MEMORY_BRAIN environment paths, and removes that exact
// directory on exit.
import assert from 'node:assert/strict'
import {
  existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, statSync, writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative, sep } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

assert.equal(baseline, false)
assert.equal(realpathSync(pkg), pkg)
const ROOT = store.ROOT
const DEBUG_DIR = join(ROOT, 'debug-journal')
const OLD_DIR = join(ROOT, 'journal')
const MARKER = 'dsh-memory-brain-debug-journal'
const DAY = 86400000
const BASE = Date.now() - 30000
const { apply, dispose } = await mod('index')
const { appendDebugJournal } = await mod('orbit/debug-journal')
const { ensureDayDigest, dayKeyOf, readDayDigest } = await mod('orbit/digest')
const { backfill } = await mod('orbit/backfill')
const { noteSessionChat } = await mod('orbit/chat-map')
const { headerOrigin } = await mod('orbit/session-origin')

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const sessionDigest = (sid) => createHash('sha256')
  .update('dsh-memory-brain/debug-journal\0').update(String(sid), 'utf8').digest('hex').slice(0, 16)
const pad2 = (n) => String(n).padStart(2, '0')
const localDay = (ms) => {
  const d = new Date(ms)
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
const localNoon = (year, monthIndex, day) => new Date(year, monthIndex, day, 12, 0, 0, 0).getTime()
const jsonLines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
function assertNoWorkLeftovers(dir, label) {
  if (!existsSync(dir)) return
  const found = []
  const walk = (folder, prefix = '') => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(folder, entry.name), rel)
      else if (/\.tmp(?:$|\.)|\.lock(?:$|\.)|\.reap-\d+/i.test(rel)) found.push(rel)
    }
  }
  walk(dir)
  assert.deepEqual(found, [], `${label}: lock/temp leftovers remain`)
}
function snapshotTree(dir) {
  const out = {}
  const walk = (folder, prefix = '') => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = join(folder, entry.name)
      if (entry.isDirectory()) {
        out[rel + '/'] = 'dir'
        walk(full, rel)
      } else {
        out[rel] = sha256(readFileSync(full))
      }
    }
  }
  walk(dir)
  return out
}
const session = (id, preset = 'standard') => ({
  id,
  inheritedEventCount: 0,
  header: {
    id, version: 4, createdAt: BASE - 100000, isSeeded: false,
    agentPreset: preset, delegationDepth: 0, cwd: 'C:\\SYNTHETIC_JOURNAL_PROJECT\\gates',
  },
})
const DESK = session('desk-journal-main-018')
const QQ = session('qq-journal-isolated-018', 'qq-chat')
const ARCHIVE_ID = 'arch-journal-backfill-018'
const ARCHIVE = session(ARCHIVE_ID)
const DIRECT_SID = 'direct-retention-018'

// Header-only synthetic store needed by the old /journal read gate. It is not
// a live capture source for the desk events below; those come from h.run().
const deskSessionDir = join(home, 'sessions', 'synthetic-journal-gates', DESK.id)
mkdirSync(deskSessionDir, { recursive: true })
writeFileSync(
  join(deskSessionDir, 'session.v4.jsonl.zstd'),
  zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', ...DESK.header }) + '\n', 'utf8')),
)

// ---------------------------------------------------------------------------
// 1. Direct debug-journal gates: strict enable, metadata-only, rolling seven
// natural days, and preservation of strangers/corrupt files. These run before
// the real host creates today's file, using a reserved future calendar date.
// ---------------------------------------------------------------------------
assert.equal(existsSync(DEBUG_DIR), false)
for (const enabled of [undefined, false, 0, 1, 'true', {}, []]) {
  assert.deepEqual(appendDebugJournal(enabled, '', null, NaN), { ok: true, skipped: 'disabled', pruned: 0 })
}
assert.equal(existsSync(DEBUG_DIR), false, 'non-true/off calls perform zero journal writes')

const D0_TIME = localNoon(2032, 5, 15) // 2032-06-15 local noon; deliberately synthetic
const D0_KEY = localDay(D0_TIME)
assert.equal(D0_KEY, '2032-06-15')
const dateForOffset = (offset) => {
  const d = new Date(D0_TIME)
  d.setDate(d.getDate() - offset) // local calendar arithmetic, no fixed-ms assumptions
  return localDay(d.getTime())
}
const ownedRow = (sid, extra = {}) => JSON.stringify({
  v: 1, module: MARKER, session: sessionDigest(sid), t: 'user', turn: 1, seq: 1, at: 1, chars: 0, ...extra,
}) + '\n'
const ownedBytes = Buffer.from(ownedRow(DIRECT_SID), 'utf8')
mkdirSync(DEBUG_DIR, { recursive: true }) // direct module pins this same isolated ROOT
assert.equal(realpathSync(DEBUG_DIR), DEBUG_DIR)
// Keep 1..6 days, delete only owned valid single-link regular files at 7+.
for (const age of [1, 2, 3, 4, 5, 6]) writeFileSync(join(DEBUG_DIR, dateForOffset(age) + '.jsonl'), ownedBytes)
const expired7 = dateForOffset(7) + '.jsonl'
const expired9 = dateForOffset(9) + '.jsonl'
writeFileSync(join(DEBUG_DIR, expired7), ownedBytes)
writeFileSync(join(DEBUG_DIR, expired9), ownedBytes)
const futureKey = dateForOffset(-3)
writeFileSync(join(DEBUG_DIR, futureKey + '.jsonl'), ownedBytes)

const protectedFiles = new Map()
const keepBytes = (name, bytes) => {
  writeFileSync(join(DEBUG_DIR, name), bytes)
  protectedFiles.set(name, Buffer.from(bytes))
}
keepBytes('2032-02-30.jsonl', ownedBytes) // filename lexically date-like, calendar-invalid
keepBytes('stranger.jsonl', Buffer.from('plain stranger, never ours\n'))
keepBytes(dateForOffset(8) + '.jsonl', Buffer.from('{"foreign":"valid-looking JSON but no marker"}\n'))
keepBytes(dateForOffset(10) + '.jsonl', ownedBytes.subarray(0, Math.max(1, ownedBytes.length - 9))) // truncated own-looking
keepBytes(dateForOffset(11) + '.jsonl', Buffer.from(JSON.stringify({
  v: 1, module: MARKER, session: sessionDigest(DIRECT_SID), t: 'user', turn: 1, seq: 1, at: 1, chars: 0,
}) + '\r\n', 'utf8')) // CRLF not emitted by this module
keepBytes(dateForOffset(12) + '.jsonl', Buffer.from(ownedRow(DIRECT_SID, { unexpected: 'field' }), 'utf8'))
keepBytes('notes-2032-01-01.jsonl', ownedBytes) // name does not match YYYY-MM-DD.jsonl
const directoryLike = join(DEBUG_DIR, dateForOffset(14) + '.jsonl')
mkdirSync(directoryLike)
const hardName = dateForOffset(13) + '.jsonl'
const hardPath = join(DEBUG_DIR, hardName)
const hardOutside = join(home, 'outside-hardlink-for-prune-018')
writeFileSync(hardPath, ownedBytes)
linkSync(hardPath, hardOutside)
assert.equal(lstatSync(hardPath).nlink, 2)
assert.equal(lstatSync(directoryLike).isDirectory(), true)

const directArgs = 'DIRECT_ARGUMENT_TEXT_MUST_ONLY_COUNT'
const directText = 'DIRECT_MESSAGE_TEXT_MUST_ONLY_COUNT'
const directRecord = {
  t: 'turn-end', turn: 4, seq: 9, step: 2, at: D0_TIME,
  text: directText, args: directArgs,
  reason: { kind: ' MAX-TOKENS ', message: 'DIRECT_ERROR_MESSAGE_MUST_NOT_PERSIST' },
  name: 'MUST_NOT_BE_PRESENT_ON_TURN_END', extra: 'DIRECT_EXTRA_MUST_NOT_PERSIST',
}
const retention = appendDebugJournal(true, DIRECT_SID, directRecord, D0_TIME)
assert.equal(retention.ok, true, `retention control write failed: ${JSON.stringify(retention)}`)
assert.equal(retention.date, D0_KEY)
assert.equal(retention.written, 1)
assert.equal(retention.file, join(DEBUG_DIR, D0_KEY + '.jsonl'))
assert.equal(retention.pruned, 2, `only 7+ calendar-day owned files expire: ${JSON.stringify(retention)}`)
assert.deepEqual(retention.prunedFiles, [expired9, expired7], 'oldest-first deterministic pruning list')
assert.equal(existsSync(join(DEBUG_DIR, expired7)), false)
assert.equal(existsSync(join(DEBUG_DIR, expired9)), false)
for (const age of [1, 2, 3, 4, 5, 6]) {
  assert.deepEqual(readFileSync(join(DEBUG_DIR, dateForOffset(age) + '.jsonl')), ownedBytes, `age ${age} stays within seven natural days`)
}
assert.deepEqual(readFileSync(join(DEBUG_DIR, futureKey + '.jsonl')), ownedBytes, 'future-dated journal is not expired')
for (const [name, bytes] of protectedFiles) {
  assert.equal(existsSync(join(DEBUG_DIR, name)), true, `${name} is retained`)
  assert.deepEqual(readFileSync(join(DEBUG_DIR, name)), bytes, `${name} is byte-identical after pruning`)
}
assert.equal(lstatSync(directoryLike).isDirectory(), true)
assert.equal(lstatSync(hardPath).nlink, 2)
assert.deepEqual(readFileSync(hardPath), ownedBytes)
assert.deepEqual(readFileSync(hardOutside), ownedBytes)
const expectedDirectRow = {
  v: 1, module: MARKER, session: sessionDigest(DIRECT_SID), t: 'turn-end',
  turn: 4, seq: 9, step: 2, at: D0_TIME, chars: directText.length + directArgs.length, kind: 'max-tokens',
}
assert.deepEqual(jsonLines(retention.file), [expectedDirectRow], 'only whitelisted normalized metadata is persisted')
const directRaw = readFileSync(retention.file, 'utf8')
for (const forbidden of [directText, directArgs, 'DIRECT_ERROR_MESSAGE_MUST_NOT_PERSIST', 'DIRECT_EXTRA_MUST_NOT_PERSIST', DIRECT_SID]) {
  assert.equal(directRaw.includes(forbidden), false, `direct journal leaked ${forbidden}`)
}
assert.doesNotMatch(directRaw, /\r/, 'module emits LF, not CRLF')
assertNoWorkLeftovers(DEBUG_DIR, 'retention write')

// A same-day bad/foreign target blocks append (no truncation, no append, no overwrite).
const badTargets = [
  ['corrupt-json', Buffer.from('{not-json\n{"still":"foreign"}\n', 'utf8')],
  ['valid-looking-foreign', Buffer.from('{"foreign":true,"text":"keep me"}\n', 'utf8')],
  ['own-line-plus-corruption', Buffer.concat([ownedBytes, Buffer.from('{truncated', 'utf8')])],
  ['own-line-plus-unknown-key', Buffer.from(ownedRow(DIRECT_SID, { leak: 'unknown' }), 'utf8')],
]
let badIndex = 0
for (const [label, bytes] of badTargets) {
  const when = localNoon(2033, 0, 10 + badIndex++)
  const key = localDay(when)
  const file = join(DEBUG_DIR, key + '.jsonl')
  writeFileSync(file, bytes)
  const before = snapshotTree(DEBUG_DIR)
  const receipt = appendDebugJournal(true, DIRECT_SID, { t: 'user', turn: 5, seq: 1, at: when, text: 'should not append', args: '' }, when)
  assert.equal(receipt.ok, false, `${label}: bad target is refused`)
  assert.equal(receipt.reason, 'unsafe-target', `${label}: reason names unsafe target`)
  assert.equal(receipt.pruned, 0)
  assert.deepEqual(readFileSync(file), bytes, `${label}: corrupt/foreign bytes untouched`)
  assert.deepEqual(snapshotTree(DEBUG_DIR), before, `${label}: no other journal file changed`)
  assertNoWorkLeftovers(DEBUG_DIR, label)
}
{
  const when = localNoon(2033, 1, 10)
  const file = join(DEBUG_DIR, localDay(when) + '.jsonl')
  mkdirSync(file)
  const receipt = appendDebugJournal(true, DIRECT_SID, { t: 'user', turn: 5, seq: 1, at: when }, when)
  assert.equal(receipt.ok, false)
  assert.equal(receipt.reason, 'unsafe-target')
  assert.equal(lstatSync(file).isDirectory(), true, 'date-named directory is never replaced by a file')
}
{
  const when = localNoon(2033, 2, 10)
  const file = join(DEBUG_DIR, localDay(when) + '.jsonl')
  const outside = join(home, 'outside-hardlink-for-append-018')
  writeFileSync(file, ownedBytes)
  linkSync(file, outside)
  const receipt = appendDebugJournal(true, DIRECT_SID, { t: 'user', turn: 5, seq: 1, at: when }, when)
  assert.equal(receipt.ok, false, 'hard-linked target is not treated as our single-link journal')
  assert.equal(receipt.reason, 'unsafe-target')
  assert.deepEqual(readFileSync(file), ownedBytes)
  assert.deepEqual(readFileSync(outside), ownedBytes)
  assert.equal(lstatSync(file).nlink, 2)
}
assertNoWorkLeftovers(DEBUG_DIR, 'direct gates')
assert.equal(existsSync(OLD_DIR), false, 'the new debug directory never creates or writes legacy journal/')

// Skipped/invalid direct records do not touch the accepted file or create junk.
{
  const before = readFileSync(retention.file)
  assert.deepEqual(appendDebugJournal(true, DIRECT_SID, { t: 'user' }, NaN), { ok: false, reason: 'invalid-now', pruned: 0 })
  assert.deepEqual(appendDebugJournal(true, '   ', { t: 'user' }, D0_TIME), { ok: true, skipped: 'invalid-session', pruned: 0 })
  assert.deepEqual(appendDebugJournal(true, DIRECT_SID, { t: 'not-a-type' }, D0_TIME), { ok: true, skipped: 'invalid-record', pruned: 0 })
  assert.deepEqual(appendDebugJournal(true, DIRECT_SID, null, D0_TIME), { ok: true, skipped: 'invalid-record', pruned: 0 })
  assert.deepEqual(readFileSync(retention.file), before)
}

// ---------------------------------------------------------------------------
// 2. Seed the old restricted journal. New appends default to disabled and never
// rewrite this historical file.
// ---------------------------------------------------------------------------
const OLD_USER = '旧流水里的第一句：青铜灯塔的交接记录。'
const OLD_ASSISTANT = '旧流水里的回答：已将青铜灯塔交接写入历史。'
const oldRows = [
  { version: 0, t: 'user', turn: 1, text: OLD_USER },
  { version: 0, t: 'assistant', turn: 1, text: OLD_ASSISTANT },
  { version: 0, t: 'tool', turn: 1, name: 'read_file', text: 'tool line is restricted from HTTP' },
  { version: 0, t: 'user', turn: 999, text: '旧流水里没有对应现存记忆的轮次' },
]
mkdirSync(OLD_DIR, { recursive: true })
const oldFile = join(OLD_DIR, DESK.id + '.jsonl')
const oldBytes = Buffer.from(oldRows.map((row) => JSON.stringify(row)).join('\n') + '\n{broken-old-line\n', 'utf8')
writeFileSync(oldFile, oldBytes)
const oldStamp = statSync(oldFile, { bigint: true })
const assertOldUntouched = (label) => {
  assert.deepEqual(readFileSync(oldFile), oldBytes, `${label}: legacy journal bytes unchanged`)
  const now = statSync(oldFile, { bigint: true })
  assert.equal(now.ino, oldStamp.ino, `${label}: legacy journal inode unchanged`)
  assert.equal(now.mtimeMs, oldStamp.mtimeMs, `${label}: legacy journal mtime unchanged`)
}
assert.deepEqual(store.appendJournal(DESK, { t: 'user', turn: 1, text: 'legacy signature must now default off' }), { ok: true, skipped: 'disabled', pruned: 0 })
assert.deepEqual(store.appendJournal(DESK, { t: 'user', turn: 1, text: 'truthy non-boolean is still off' }, 'true'), { ok: true, skipped: 'disabled', pruned: 0 })
assertOldUntouched('legacy default-off calls')
assert.equal(store.readJournal(DESK.id).length, 4, 'legacy reader skips malformed lines and still reads old data')
assert.deepEqual(store.readJournal(DESK.id).map((r) => r.t), ['user', 'assistant', 'tool', 'user'])
assert.deepEqual(store.readJournal(DESK.id, 2), [oldRows[3]], 'limit slices the recent tail; malformed line is dropped')
assert.equal(store.journalStat(DESK.id).exists, true)
assert.equal(store.journalStat(DESK.id).bytes, oldBytes.length)

// ---------------------------------------------------------------------------
// Real host harness: apply registers session/event, tools and exact Fetch routes.
// ---------------------------------------------------------------------------
function harness() {
  const reg = new Map(), routes = new Map(), listeners = new Map(), hooks = new Map(), http = new Map(), off = []
  const attach = (bag, id, value) => {
    assert.equal(bag.has(id), false, `duplicate host registration ${String(id)}`)
    bag.set(id, value)
    return () => bag.delete(id)
  }
  const ctx = {
    get(name) {
      return { agentPresets: { presetForSession: (s) => s?.header?.agentPreset } }[name]
    },
    effect(fn) { const stop = fn(); if (stop) off.push(stop); return stop },
    on(kind, fn) { off.push(attach(listeners, kind, fn)) },
    tools: { register: (tool) => attach(reg, tool.name, tool) },
    systemPrompt: { context: (hook) => attach(hooks, hook.name, hook) },
    webServer: { register: (route) => attach(http, route.path, route) },
    connection: { fetch: { register: (route) => attach(routes, route.path, route) } },
    waterfall: (_kind, _request, _response, fallback) => fallback(),
  }
  const run = (s, event) => listeners.get('session/event')(s, event)
  const tool = async (s, name, args = {}) => reg.get(name).execute(args, { agent: { session: s } })
  const get = async (route) => {
    const url = new URL('http://127.0.0.1:54641/api/orbit/' + route)
    const registered = routes.get(url.pathname)
    assert.ok(registered, `exact Fetch route exists: ${url.pathname}`)
    const response = await registered.fetch(new Request(url))
    const text = await response.text()
    return { status: response.status, headers: Object.fromEntries(response.headers), text, json: text ? JSON.parse(text) : null }
  }
  const close = async () => {
    for (const stop of off.reverse()) await disposeResult(stop)
    for (const bag of [reg, routes, listeners, hooks, http]) assert.equal(bag.size, 0)
  }
  return { ctx, reg, routes, listeners, hooks, http, run, tool, get, close }
}
async function disposeResult(value) {
  if (typeof value === 'function') await value()
}

let h
function start(config) {
  assert.equal(h, undefined)
  h = harness()
  apply(h.ctx, config)
  assert.ok(h.listeners.has('session/event'))
  assert.ok(h.routes.has('/api/orbit/journal'))
  assert.ok(h.reg.has('memory_recall') && h.reg.has('memory_read') && h.reg.has('memory_days'))
}
async function stop() {
  assert.ok(h)
  store.saveNow({ allowIdle: true })
  await h.close()
  dispose()
  h = undefined
  assert.equal(globalThis.__dshMemoryBrainOwner, undefined)
}

const seqs = new Map()
let ticks = 0
function emit(s, type, data) {
  const seq = seqs.get(s.id) ?? 0
  seqs.set(s.id, seq + 1)
  const event = { type, seq, time: BASE + (++ticks), data }
  h.run(s, event)
  return event
}
function completedTurn(s, turn, user, assistant) {
  emit(s, 'turn/start', { turn })
  const userEvent = emit(s, 'user/message', { turn, message: { source: { kind: 'user' }, content: [{ type: 'text', text: user }] } })
  const assistantEvent = emit(s, 'assistant/message', { turn, message: { content: [{ type: 'text', text: assistant }] } })
  const endEvent = emit(s, 'turn/end', { turn, reason: { kind: 'completed' } })
  return { userEvent, assistantEvent, endEvent }
}
const activeDebugFile = () => join(DEBUG_DIR, dayKeyOf(BASE) + '.jsonl')
const hasDebugRowsFor = (sid) => existsSync(DEBUG_DIR) && readdirSync(DEBUG_DIR)
  .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
  .some((name) => {
    try { return readFileSync(join(DEBUG_DIR, name), 'utf8').includes(sessionDigest(sid)) } catch { return false }
  })

// ---------------------------------------------------------------------------
// 3. Default off in a real apply: capture, original speech, ordinary recall and
// digest all work; no debug directory/file is touched. Old HTTP read is limited.
// ---------------------------------------------------------------------------
const cfg = { memoryMode: 'auto', memoryBudget: 1600 } // debugJournal intentionally omitted
start(cfg)
assert.ok(noteSessionChat(QQ.id, 'group:1818018'))
assert.equal(headerOrigin(DESK.header), 'desktop')
const userOff = '请记录普通召回标记：琥珀星桥的晨间检查流程。'
const replyOff = '已记录琥珀星桥：每天清晨先核对潮汐表，再检查灯塔镜面。'
completedTurn(DESK, 1, userOff, replyOff)
const ep1 = store.getAtom(`ep:${DESK.id}:1`)
assert.ok(ep1 && ep1.kind === 'episode' && ep1.scope === 'self')
assert.equal(ep1.raw, '主人说：' + userOff + '\n\n助手回答：' + replyOff)
assert.equal(ep1.text, ep1.raw, 'first controlled turn is plain text and fully retained')
assert.equal(hasDebugRowsFor(DESK.id), false, 'omitted debugJournal is off in real host capture')
const beforeOffTree = snapshotTree(DEBUG_DIR)
const recallOff = await h.tool(DESK, 'memory_recall', { query: '琥珀星桥' })
assert.match(recallOff, /【记忆星图命中 1 条】/)
assert.ok(recallOff.includes(ep1.id) && recallOff.includes('琥珀星桥') && recallOff.includes('晨间检查'))
const readOff = await h.tool(DESK, 'memory_read', { id: ep1.id })
assert.ok(readOff.includes(userOff) && readOff.includes(replyOff), 'memory_read returns original words while debug journal is off')

// Old /journal HTTP gate reads only live full user/assistant rows; direct readJournal above is broader.
assert.equal(store.readJournal(QQ.id).length, 0)
assert.equal(store.journalStat(QQ.id).exists, false)
const oldApi = await h.get(`journal?scope=self&session=${DESK.id}&limit=500`)
assert.equal(oldApi.status, 200, oldApi.text)
assert.equal(oldApi.headers['cache-control'], 'no-store')
assert.equal(oldApi.json.ok, true)
assert.deepEqual(oldApi.json.lines, oldRows.slice(0, 2), 'HTTP old-journal reader filters tool/unknown-turn rows, never reads debug-journal')
const badOldSession = await h.get('journal?scope=self&session=../not-a-session')
assert.equal(badOldSession.status, 404)
assert.equal(badOldSession.json.ok, false)
assertOldUntouched('default-off real capture and old restricted reads')

// Digest can be generated, replayed by fingerprint, and is served by memory_days.
const viewer = { scope: 'self', chatKey: '' }
const digest1 = ensureDayDigest(dayKeyOf(BASE), { scope: 'self', viewer })
assert.equal(digest1.status, 'ok', JSON.stringify(digest1))
assert.ok(digest1.file && existsSync(digest1.file))
assert.ok(digest1.text.includes('琥珀星桥'), 'daily digest contains the captured turn')
assert.deepEqual(readDayDigest(dayKeyOf(BASE), { scope: 'self', viewer }), digest1.text.trim())
const digest1Bytes = readFileSync(digest1.file)
const digestReplay = ensureDayDigest(dayKeyOf(BASE), { scope: 'self', viewer })
assert.equal(digestReplay.status, 'ok')
assert.equal(digestReplay.cached, true, 'same source fingerprint replays without rewriting')
assert.deepEqual(readFileSync(digest1.file), digest1Bytes)
const daysOff = await h.tool(DESK, 'memory_days', { date: dayKeyOf(BASE) })
assert.ok(daysOff.includes('琥珀星桥') && daysOff.includes('灯塔镜面'), 'memory_days returns the digest while debug journal is off')
assert.deepEqual(readFileSync(digest1.file), digest1Bytes, 'serving digest does not rewrite the file')
assert.deepEqual(snapshotTree(DEBUG_DIR), beforeOffTree, 'recall/read/digest create no debug journal writes')

// ---------------------------------------------------------------------------
// 4. Historical backfill reads only the synthetic DSH persistence service.
// Default-off debug setting is irrelevant; dry run and apply replay are safe.
// ---------------------------------------------------------------------------
const archUser = '星港旧档补录标记：已归档会话的潮汐校准记录。'
const archReply = '旧档中助手确认：星港潮汐校准记录保留在对话历史中。'
const archiveEvents = [
  ['turn/start', { turn: 1 }],
  ['user/message', { turn: 1, message: { source: { kind: 'user' }, content: [{ type: 'text', text: archUser }] } }],
  ['assistant/message', { turn: 1, message: { content: [{ type: 'text', text: archReply }] }, usage: { inputTokens: 77, outputTokens: 19 } }],
  ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
].map(([type, data], seq) => ({ type, data, seq, time: BASE - 5000 + seq }))
let archiveCloseCount = 0
const persistence = {
  stat: async (id) => {
    assert.equal(id, ARCHIVE_ID)
    return { header: ARCHIVE.header, eventCount: archiveEvents.length }
  },
  open: async (id, mode) => {
    assert.equal(id, ARCHIVE_ID)
    assert.equal(mode, 'read')
    return {
      header: ARCHIVE.header,
      inheritedEventCount: 0,
      read: async (offset, count) => ({ events: archiveEvents.slice(offset, offset + count) }),
      close: async () => { archiveCloseCount += 1 },
    }
  },
}
store.saveNow({ allowIdle: true })
const storeBeforeDry = readFileSync(store.STORE_PATH)
const digestBeforeBackfill = readFileSync(digest1.file)
const oldBeforeBackfill = Buffer.from(oldBytes)
const dry = await backfill(persistence, { scope: 'self', sessionIds: [ARCHIVE_ID] })
assert.equal(dry.ok, true)
assert.equal(dry.dryRun, true)
assert.equal(dry.results[0].candidates, 1)
assert.equal(dry.results[0].created, 0)
assert.equal(store.getAtom(`ep:${ARCHIVE_ID}:1`), null)
assert.deepEqual(readFileSync(store.STORE_PATH), storeBeforeDry, 'backfill dry run does not mutate the persisted store')
assert.deepEqual(readFileSync(digest1.file), digestBeforeBackfill, 'dry run leaves digest untouched')
assert.equal(store.readJournal(ARCHIVE_ID).length, 0, 'backfill never treats a journal as source')
assert.equal(store.journalStat(ARCHIVE_ID).exists, false)
const applied = await backfill(persistence, { scope: 'self', sessionIds: [ARCHIVE_ID], apply: true })
assert.equal(applied.ok, true, JSON.stringify(applied))
assert.equal(applied.results[0].created, 1)
assert.equal(applied.results[0].existing, 0)
const epArchive = store.getAtom(`ep:${ARCHIVE_ID}:1`)
assert.ok(epArchive && epArchive.kind === 'episode')
assert.ok(epArchive.source.backfillRun)
assert.ok(epArchive.raw.includes(archUser) && epArchive.raw.includes(archReply))
assert.equal(hasDebugRowsFor(ARCHIVE_ID), false, 'backfill does not emit debug journal rows while off')
const archiveRun = epArchive.source.backfillRun
const archivedRaw = epArchive.raw
const replay = await backfill(persistence, { scope: 'self', sessionIds: [ARCHIVE_ID], apply: true })
assert.equal(replay.ok, true)
assert.equal(replay.results[0].created, 0)
assert.equal(replay.results[0].existing, 1)
assert.equal(replay.results[0].candidates, 0)
assert.equal(store.getAtom(`ep:${ARCHIVE_ID}:1`).source.backfillRun, archiveRun, 'replay preserves original backfill run id')
assert.equal(store.getAtom(`ep:${ARCHIVE_ID}:1`).raw, archivedRaw)
assert.equal(archiveCloseCount, 3, 'dry/apply/replay each close their read handle')
assert.deepEqual(readFileSync(oldFile), oldBeforeBackfill)
const archiveRead = await h.tool(DESK, 'memory_read', { id: `ep:${ARCHIVE_ID}:1` })
assert.ok(archiveRead.includes(archUser) && archiveRead.includes(archReply), 'backfilled original can be read normally')
const archiveRecall = await h.tool(DESK, 'memory_recall', { query: '星港旧档补录标记' })
assert.ok(archiveRecall.includes(`ep:${ARCHIVE_ID}:1`) && archiveRecall.includes('潮汐校准'))
assert.equal(hasDebugRowsFor(ARCHIVE_ID), false)

// ---------------------------------------------------------------------------
// 5. Hot toggle true (ordinary boolean): exact metadata rows for real desktop
// events; original code text stays in raw memory but never in the debug file.
// ---------------------------------------------------------------------------
const activeFile = activeDebugFile()
assert.equal(existsSync(activeFile), false, 'synthetic actual-day debug file does not exist before enabling')
cfg.debugJournal = true
const userRich = '关于“碧潮灯塔”，我补充一段原话：\n```js\nconst secretOriginal = "DEVER_RAW_CODE_SECRET_8741";\n```\n链接 [观测记录](https://example.invalid/raw-link-8741) 也要保留。'
const replyRich = '已按碧潮灯塔的原话完成核对，回声编号5193，结论保留原始代码片段。'
const toolArgs = '{"path":"合成目录/星图笔记.md","mode":"read","marker":"HIDDEN_SECRET_ARGUMENT_8742"}'
emit(DESK, 'turn/start', { turn: 2 })
const jUser = emit(DESK, 'user/message', { turn: 2, step: 1, message: { source: { kind: 'user' }, content: [{ type: 'text', text: userRich }] } })
const jTool = emit(DESK, 'tool/call', { turn: 2, step: 2, callId: 'journal-call-2', name: 'read_file', arguments: toolArgs })
emit(DESK, 'tool/result', { turn: 2, step: 2, message: { toolCallId: 'journal-call-2', isError: false, content: [{ type: 'text', text: 'TOOL_RESULT_TEXT_NEVER_IN_DEBUG' }] }, meta: { exitCode: 0 } })
const jAssistant = emit(DESK, 'assistant/message', { turn: 2, step: 3, message: { content: [{ type: 'text', text: replyRich }] } })
const jEnd = emit(DESK, 'turn/end', { turn: 2, reason: { kind: 'completed', detail: 'RAW_REASON_MESSAGE_NEVER_IN_DEBUG' } })
const ep2 = store.getAtom(`ep:${DESK.id}:2`)
assert.ok(ep2 && ep2.kind === 'episode')
assert.ok(ep2.text.includes('[代码]'), 'cleaned display text omits fenced code')
assert.equal(ep2.text.includes('DEVER_RAW_CODE_SECRET_8741'), false)
assert.ok(ep2.raw.includes('DEVER_RAW_CODE_SECRET_8741') && ep2.raw.includes('raw-link-8741'), 'raw speech keeps code and link not present in cleaned text')
assert.equal(existsSync(activeFile), true, 'hot enabled debugJournal creates only the module journal for today')
const expectedHotRows = [
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'user', turn: 2, seq: jUser.seq, step: 1, at: jUser.time, chars: userRich.length },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'tool', turn: 2, seq: jTool.seq, step: 2, at: jTool.time, chars: toolArgs.length, name: 'read_file' },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'assistant', turn: 2, seq: jAssistant.seq, step: 3, at: jAssistant.time, chars: replyRich.length },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'turn-end', turn: 2, seq: jEnd.seq, at: jEnd.time, chars: 0, kind: 'completed' },
]
assert.deepEqual(jsonLines(activeFile), expectedHotRows, 'only user/tool/assistant/end become exact metadata rows; start/result emit none')
const debugAfterHot = readFileSync(activeFile, 'utf8')
for (const forbidden of [
  'DEVER_RAW_CODE_SECRET_8741', 'raw-link-8741', 'HIDDEN_SECRET_ARGUMENT_8742', '合成目录/星图笔记.md',
  'TOOL_RESULT_TEXT_NEVER_IN_DEBUG', replyRich, '碧潮灯塔', '回声编号', 'RAW_REASON_MESSAGE_NEVER_IN_DEBUG', DESK.id, 'journal-call-2',
]) assert.equal(debugAfterHot.includes(forbidden), false, `debug file leaked ${forbidden}`)
assert.ok(debugAfterHot.includes(sessionDigest(DESK.id)) && debugAfterHot.includes(MARKER))
assert.equal(hasDebugRowsFor(ARCHIVE_ID), false, 'existing historical episode is not appended to debug journal')
assertOldUntouched('enabled capture')
const readRich = await h.tool(DESK, 'memory_read', { id: ep2.id })
assert.ok(readRich.includes('DEVER_RAW_CODE_SECRET_8741') && readRich.includes('raw-link-8741') && readRich.includes(replyRich), 'memory_read returns full original code/link while debug is on')
const recallRich = await h.tool(DESK, 'memory_recall', { query: '碧潮灯塔' })
assert.ok(recallRich.includes(ep2.id) && recallRich.includes('原话完成核对'))
assert.equal(recallRich.includes('DEVER_RAW_CODE_SECRET_8741'), false, 'ordinary recall shows cleaned text, not hidden code payload')
const digest2 = ensureDayDigest(dayKeyOf(BASE), { scope: 'self', viewer })
assert.equal(digest2.status, 'ok')
assert.ok(digest2.text.includes('碧潮灯塔') && digest2.text.includes('琥珀星桥'), 'digest updates with the newly captured turn and keeps earlier one')
assert.ok((await h.tool(DESK, 'memory_days', { date: dayKeyOf(BASE) })).includes('碧潮灯塔'))
assertNoWorkLeftovers(DEBUG_DIR, 'hot true capture')

// ---------------------------------------------------------------------------
// 6. Hot toggle back off: no debug append, while live capture/read/recall still work.
// ---------------------------------------------------------------------------
const offBytes = readFileSync(activeFile)
cfg.debugJournal = false
const userOffAgain = '关闭流水后的普通记录：请记住青瓷风铃的维护日是每月第一个周五。'
const replyOffAgain = '已记住青瓷风铃维护安排，普通记忆采集继续进行。'
completedTurn(DESK, 3, userOffAgain, replyOffAgain)
assert.deepEqual(readFileSync(activeFile), offBytes, 'hot false leaves debug journal byte-identical')
const ep3 = store.getAtom(`ep:${DESK.id}:3`)
assert.ok(ep3 && ep3.raw.includes(userOffAgain) && ep3.raw.includes(replyOffAgain))
const read3 = await h.tool(DESK, 'memory_read', { id: ep3.id })
assert.ok(read3.includes(userOffAgain) && read3.includes(replyOffAgain))
assert.ok((await h.tool(DESK, 'memory_recall', { query: '青瓷风铃' })).includes(ep3.id))
assertNoWorkLeftovers(DEBUG_DIR, 'hot false capture')

// ---------------------------------------------------------------------------
// 7. Volatile-style getter and unsafe tool identifiers: live switch is observed
// per event; names are normalized or collapsed to unknown, never copied raw.
// ---------------------------------------------------------------------------
const userGetter = '热切换为动态读取后，请继续记录一次工具调用。'
const replyGetter = '动态开关已生效，普通回复仍然保存。'
const unsafeArgs = '{"path":"HIDDEN_SECRET_ARGUMENT_8743","token":"sk-do-not-log-8743"}'
cfg.debugJournal = { get: () => true }
emit(DESK, 'turn/start', { turn: 4 })
const gUser = emit(DESK, 'user/message', { turn: 4, step: 0, message: { source: { kind: 'user' }, content: [{ type: 'text', text: userGetter }] } })
const gTool = emit(DESK, 'tool/call', { turn: 4, step: 1, callId: 'getter-call', name: 'secret-tool sk-123456', arguments: unsafeArgs })
emit(DESK, 'tool/result', { turn: 4, step: 1, message: { toolCallId: 'getter-call', isError: false, content: [{ type: 'text', text: 'ok' }] }, meta: { exitCode: 0 } })
const gAssistant = emit(DESK, 'assistant/message', { turn: 4, step: 2, message: { content: [{ type: 'text', text: replyGetter }] } })
const gEnd = emit(DESK, 'turn/end', { turn: 4, reason: { kind: 'completed' } })
const getterBytes = readFileSync(activeFile, 'utf8')
assert.ok(getterBytes.startsWith(offBytes.toString('utf8')), 'enabled appends preserve prior rows byte-for-byte')
const getterRows = jsonLines(activeFile)
assert.equal(getterRows.length, 8)
assert.deepEqual(getterRows.slice(4), [
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'user', turn: 4, seq: gUser.seq, step: 0, at: gUser.time, chars: userGetter.length },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'tool', turn: 4, seq: gTool.seq, step: 1, at: gTool.time, chars: unsafeArgs.length, name: 'unknown' },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'assistant', turn: 4, seq: gAssistant.seq, step: 2, at: gAssistant.time, chars: replyGetter.length },
  { v: 1, module: MARKER, session: sessionDigest(DESK.id), t: 'turn-end', turn: 4, seq: gEnd.seq, at: gEnd.time, chars: 0, kind: 'completed' },
])
for (const forbidden of ['secret-tool', 'sk-do-not-log', 'sk-123456', 'HIDDEN_SECRET_ARGUMENT_8743', userGetter, replyGetter]) {
  assert.equal(getterBytes.includes(forbidden), false, `dynamic-enabled journal leaked ${forbidden}`)
}
assert.ok(store.getAtom(`ep:${DESK.id}:4`), 'getter-style hot enable still captures normal episode')
assertNoWorkLeftovers(DEBUG_DIR, 'getter hot capture')
const debugBeforeReload = readFileSync(activeFile)

// ---------------------------------------------------------------------------
// 8. Reload with omitted debugJournal: defaults off, sees existing debug rows
// without modifying them, and keeps capture/read/recall alive from disk.
// ---------------------------------------------------------------------------
await stop()
const reloadOff = { memoryMode: 'auto' }
start(reloadOff)
const userReloadOff = '重载后默认关闭流水，请记录橙砂钟楼的参观预约。'
const replyReloadOff = '已记录橙砂钟楼：预约安排在周日十点，普通采集不依赖调试开关。'
completedTurn(DESK, 5, userReloadOff, replyReloadOff)
assert.deepEqual(readFileSync(activeFile), debugBeforeReload, 'reload with default-off does not append existing debug file')
const ep5 = store.getAtom(`ep:${DESK.id}:5`)
assert.ok(ep5 && ep5.raw.includes(userReloadOff) && ep5.raw.includes(replyReloadOff))
assert.ok((await h.tool(DESK, 'memory_recall', { query: '橙砂钟楼' })).includes(ep5.id))
assert.ok((await h.tool(DESK, 'memory_read', { id: ep5.id })).includes(replyReloadOff))
assertOldUntouched('default-off reload')
const oldAfterReload = await h.get(`journal?scope=self&session=${DESK.id}&limit=500`)
assert.equal(oldAfterReload.status, 200)
assert.deepEqual(oldAfterReload.json.lines, oldRows.slice(0, 2), 'old restricted read survives reload and does not point at debug-journal')

// ---------------------------------------------------------------------------
// 9. Reload explicitly enabled: append to the same validated daily file; then
// QQ stays completely out of the debug journal even with debug enabled.
// ---------------------------------------------------------------------------
await stop()
start({ memoryMode: 'auto', debugJournal: true })
const userReloadOn = '显式开启后重载，请记录白银通讯塔的值守安排。'
const replyReloadOn = '已记录白银通讯塔的值守安排，重载后的调试流水继续启用。'
completedTurn(DESK, 6, userReloadOn, replyReloadOn)
const afterReloadOnBytes = readFileSync(activeFile)
assert.ok(afterReloadOnBytes.toString('utf8').startsWith(debugBeforeReload.toString('utf8')), 'restart appends to existing valid own journal without rewriting prefix')
const rowsAfterReloadOn = jsonLines(activeFile)
assert.equal(rowsAfterReloadOn.length, 11, 'simple completed turn contributes user + assistant + turn-end')
assert.deepEqual(rowsAfterReloadOn.slice(8).map((row) => [row.t, row.turn, row.chars, row.kind]), [
  ['user', 6, userReloadOn.length, undefined],
  ['assistant', 6, replyReloadOn.length, undefined],
  ['turn-end', 6, 0, 'completed'],
])
assert.ok(rowsAfterReloadOn.slice(8).every((row) => row.session === sessionDigest(DESK.id) && row.module === MARKER))
assertOldUntouched('enabled reload')

const treeBeforeQQ = snapshotTree(DEBUG_DIR)
const qqPrompt = '【会话键】group:untrusted-from-text\n【本次消息快照】' + JSON.stringify({
  messages: [{ messageId: 'qq-journal-msg-1', sender: '合成群友青石', text: 'QQ隔离标记：蓝鲸码头的私聊内容只属于群里。' }],
})
const qqReply = 'QQ已回复：蓝鲸码头的记录只保存在对应聊天里。'
completedTurn(QQ, 1, qqPrompt, qqReply)
const epQQ = store.getAtom(`ep:${QQ.id}:1`)
assert.ok(epQQ && epQQ.scope === 'her' && epQQ.chatKey === 'group:1818018', 'QQ normal her-scoped episode capture still works with debug true')
assert.ok(epQQ.raw.includes('蓝鲸码头') && epQQ.raw.includes(qqReply))
assert.equal(hasDebugRowsFor(QQ.id), false, 'QQ session digest never enters any debug journal')
assert.deepEqual(snapshotTree(DEBUG_DIR), treeBeforeQQ, 'QQ turn with debug enabled changes no debug file')
assert.deepEqual(readFileSync(activeFile), afterReloadOnBytes)
const qqRead = await h.tool(QQ, 'memory_read', { id: epQQ.id })
assert.ok(qqRead.includes('蓝鲸码头') && qqRead.includes(qqReply), 'QQ original reading remains on the main memory path')
const qqRecall = await h.tool(QQ, 'memory_recall', { query: '蓝鲸码头' })
assert.ok(qqRecall.includes(epQQ.id) && qqRecall.includes('蓝鲸码头'))
const deskRecallQQ = await h.tool(DESK, 'memory_recall', { query: '蓝鲸码头' })
assert.equal(deskRecallQQ.includes(epQQ.id), false, 'desktop recall stays isolated from QQ memory')
assertNoWorkLeftovers(DEBUG_DIR, 'QQ isolation')

// ---------------------------------------------------------------------------
// 10. Corrupt today's debug target during real capture: no append/overwrite,
// failure is recorded, but main capture/read/recall continue. Restoring the
// exact healthy bytes allows same-process capture to resume.
// ---------------------------------------------------------------------------
const healthyActive = readFileSync(activeFile)
const corruptActive = Buffer.from('{"foreign":"WRITER_MOTHER_BYTES__KEEP_EVEN_IF_BROKEN"}\n{not-complete\n', 'utf8')
writeFileSync(activeFile, corruptActive)
const userBad = '流水目标损坏时，普通记忆仍要记录霜降码头的到访提醒。'
const replyBad = '霜降码头到访提醒已经保存，调试流水失败不影响普通记忆。'
completedTurn(DESK, 7, userBad, replyBad)
const ep7 = store.getAtom(`ep:${DESK.id}:7`)
assert.ok(ep7 && ep7.raw.includes(userBad) && ep7.raw.includes(replyBad), 'capture continues when debug journal target is corrupt')
assert.deepEqual(readFileSync(activeFile), corruptActive, 'corrupt/foreign journal bytes are never overwritten, appended, truncated or deleted')
assert.ok((await h.tool(DESK, 'memory_recall', { query: '霜降码头' })).includes(ep7.id))
assert.ok((await h.tool(DESK, 'memory_read', { id: ep7.id })).includes(replyBad))
let maintenanceHit = false
const failuresDir = join(ROOT, 'failures')
if (existsSync(failuresDir)) {
  for (const name of readdirSync(failuresDir).filter((n) => n.endsWith('.json'))) {
    try {
      const ledger = JSON.parse(readFileSync(join(failuresDir, name), 'utf8'))
      if (ledger.events?.some((row) => row.kind === 'memory' && row.name === 'journal' && row.code === 'WRITE_FAILED')) maintenanceHit = true
    } catch {}
  }
}
assert.equal(maintenanceHit, true, 'failed debug journal writes are reported to maintenance failure ledger')
assertNoWorkLeftovers(DEBUG_DIR, 'corrupt active journal')

writeFileSync(activeFile, healthyActive)
const userRecovered = '修复调试流水后，继续记录暖流港口的维护窗口。'
const replyRecovered = '已记录暖流港口维护窗口，调试流水在修复后恢复。'
completedTurn(DESK, 8, userRecovered, replyRecovered)
const recoveredFile = readFileSync(activeFile)
assert.ok(recoveredFile.toString('utf8').startsWith(healthyActive.toString('utf8')), 'after explicit repair, append preserves all old healthy rows')
const finalRows = jsonLines(activeFile)
assert.equal(finalRows.length, 14, 'recovered turn adds exactly three rows after 11 prior healthy rows')
assert.deepEqual(finalRows.slice(11).map((row) => [row.t, row.turn, row.chars, row.kind]), [
  ['user', 8, userRecovered.length, undefined],
  ['assistant', 8, replyRecovered.length, undefined],
  ['turn-end', 8, 0, 'completed'],
])
for (const forbidden of ['霜降码头', 'WRITE_FAILED', 'FOREIGN', 'foreign', '暖流港口']) {
  assert.equal(recoveredFile.toString('utf8').includes(forbidden), false, `final healthy journal leaked ${forbidden}`)
}
assert.ok(store.getAtom(`ep:${DESK.id}:8`))
assertOldUntouched('corrupt/repair cycle')
assert.equal(readFileSync(oldFile).equals(oldBytes), true)
assert.equal(store.listAtoms().some((a) => a.kind === 'episode' && a.scope === 'her' && a.chatKey === 'group:1818018'), true)
assert.ok(realpathSync(ROOT) === ROOT && dirname(realpathSync(ROOT)) === home)
assertNoWorkLeftovers(DEBUG_DIR, 'final')

await stop()
console.log(`journal-gates-018: PASS home=${relative(root, home).split(sep).join('/')} directDebugFiles=${Object.keys(snapshotTree(DEBUG_DIR)).length} activeRows=${finalRows.length} liveEpisodes=${store.listAtoms().filter((a) => a.kind === 'episode').length}`)
