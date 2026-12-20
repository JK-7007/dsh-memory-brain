// Run: node --test tests/projection.mjs (also discoverable by node --test).
// No DOM, browser, server, database, or production imports: the real inline JS is compiled in a VM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../ui/projection.inc.js', import.meta.url), 'utf8')
assert.ok(readFileSync(new URL('../dsh-memory-brain/lib/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n').includes(source.replaceAll('\r\n', '\n').trim()), 'projection fixture must match the distributed client')
const DAY = 86400000
const at = Date.UTC(2026, 11, 18, 12) // local 2026-12-18 12:00 in Asia/Shanghai
const named = ['records', 'byId', 'bySource', 'rec', 'newest', 'bandOf', 'rate', 'level', 'DAY', 'anchor', 'ymd', 'md', 'dims', 'moodDays']
const lines = [
  'const clamp = (v,a,b)=>Math.max(a,Math.min(b,v)), pad = (n,d=2)=>String(n).padStart(d,0), round = Math.round, zones = Array(7).fill(null), kinds = ["全部","对话","文档","人物","约定"];',
]
// The harness supplies the compiled scope constants; it never replaces projection state with mocks.
const driveKeys = ['attachment', 'intimacy', 'joy', 'curiosity', 'social', 'duty', 'reflection', 'stress', 'fatigue']
const drives = (value = 50) => Object.fromEntries(driveKeys.map(key => [key, value]))
const row = (id, anchorAt, fields = {}) => ({ id, kind: 'event', createdAt: anchorAt, anchorAt, zone: 'safe', level: 0, pin: false, title: 'text', text: 'body', keywords: ['tag'], ...fields })
function load(snapshot = {}) {
  const full = { ok: true, mode: 'desktop', view: 'desktop', now: at, rows: [], events: [], samples: [], archiveCount: 0, ...snapshot }
  const code = ['(function(snapshot) {', lines.join('\n'), source, `return {${named.join(',')}}`, '})'].join('\n')
  return new vm.Script(code).runInNewContext({}, { timeout: 2000 })(full)
}
const ageAnchor = age => at - age * DAY
const days = 86400000

test('production insertion: no module syntax, stable public fields, empty/closed snapshots', () => {
  assert.doesNotMatch(source, /^\s*(?:import|export)\b/m)
  const out = load()
  assert.deepEqual(Array.from(out.records), [])
  assert.equal(out.rec(1), undefined)
  assert.equal(out.bySource.size, 0)
  assert.equal(out.moodDays.size, 0)
  assert.equal(out.DAY, DAY)
  assert.equal(out.anchor, Date.UTC(2026, 11, 18))
  assert.equal(out.ymd(0), '2026.12.18')
  assert.equal(out.md(1), '12.17')
  assert.deepEqual(Array.from(out.dims), ['依恋', '亲密', '喜悦', '好奇', '社交', '责任', '思考', '压力', '疲惫'])
  for (const closed of [{ ok: false, rows: [row('1', at)], samples: [{ at, drives: drives() }] }, null]) {
    const o = load(closed ?? {})
    if (closed === null) { /* default above is ok; an absent snapshot is exercised below */ }
    assert.equal(o.records.length, 0)
    assert.equal(o.moodDays.size, 0)
  }
  assert.equal(load({ ok: undefined }).records.length, 0)
})

test('record display and text boundaries: preserves source ids, unique stable positive animation ids', () => {
  const rows = [row('9007199254740993', ageAnchor(5), { title: '<b>literal</b>', text: 'a&b', keywords: ['x', 'y'] }), row('abc', ageAnchor(4), { keywords: 'bad' }), row('0', ageAnchor(3))]
  const a = load({ rows }), b = load({ rows: [...rows].reverse() })
  assert.equal(a.records.length, 3)
  assert.equal(a.byId.size, 3)
  for (const r of a.records) {
    assert.ok(Number.isInteger(r.id) && r.id > 0 && r.id <= 0xffffffff)
    assert.match(r.code, /^M[0-9]+$/); assert.equal(r.code, `M${String(a.records.indexOf(r) + 1).padStart(3, '0')}`)
    // VM arrays are NOT host-realm arrays. Compare contents, never prototypes, across the realm.
    assert.equal(a.byId.get(r.id), r)
    assert.equal(b.rec(r.id).sourceId, r.sourceId)
    assert.equal(a.bySource.get(r.sourceId), r)
    if (r.sourceId === '9007199254740993') { assert.equal(r.title, '<b>literal</b>'); assert.equal(r.body, 'a&b'); assert.deepEqual(Array.from(r.tags), ['x', 'y']) }
    else { assert.equal(r.title, 'text'); assert.equal(r.body, 'body'); if (r.sourceId === 'abc') assert.deepEqual(Array.from(r.tags), []); else assert.deepEqual(Array.from(r.tags), ['tag']) }
  }
  assert.equal(new Set(a.records.map(r => r.id)).size, 3)
  for (const r of a.records) assert.equal(typeof r.id === 'number' && b.records.some(q => q.id === r.id), true, `stable ${r.id}`)
  // Reverse order is a new display sequence: rec(id) is numeric; code is display-only and shifts with order.
  assert.equal(a.rec(String(a.records[0].id)), a.records[0])
  assert.equal(a.rec(a.records[0].code), undefined)
  assert.equal(b.rec(b.records[0].code), undefined)
  assert.equal(a.rec(''), undefined)
  assert.equal(a.rec('1e3'), undefined)
  assert.equal(a.rec(true), undefined)
  assert.equal(a.rec(12.5), undefined)
  assert.equal(a.records[0].title, '<b>literal</b>')
  assert.equal(a.records[0].body, 'a&b')
  assert.deepEqual(Array.from(a.records[0].tags), ['x', 'y'])
  assert.deepEqual(Array.from(a.records[1].tags), [])
  assert.equal(a.bySource.get('9007199254740993').sourceId, '9007199254740993')
})

test('ids collision fallback preserves unique valid ints and never merges unrelated rows', () => {
  const rows = Array.from({ length: 200 }, (_, i) => row(`source-${i}`, ageAnchor(3)))
  const out = load({ rows })
  assert.equal(out.records.length, 200)
  assert.equal(new Set(out.records.map(r => r.id)).size, 200)
  assert.equal(new Set(out.records.map(r => r.code)).size, 200)
  for (const r of out.records) { assert.ok(Number.isSafeInteger(r.id) && r.id > 0 && r.id <= 0xffffffff); assert.equal(out.bySource.get(r.sourceId), r) }
})

test('keeps invalid duplicate rows out, never manufactures mood or topics from ordinary rows', () => {
  const out = load({ rows: [row('p', ageAnchor(3), { title: ['bad'], text: null, keywords: [1, null], pin: 'false', level: NaN }), row('p', ageAnchor(24)), null] })
  assert.equal(out.records.length, 1)
  const r = out.records[0]
  assert.match(r.title, /\S/); assert.equal(r.body, '')
  assert.deepEqual(Array.from(r.tags), []); assert.equal(r.pin, true); assert.equal(r.zone, 2); assert.equal(r.date, '2026.12.15')
  assert.equal(r.pinned, false); assert.equal(r.level, 0); assert.equal(r.mood, null)
  assert.equal(r.topic, 'p'); assert.equal(r.project, '')
  for (let i = 0; i < 100; i++) assert.equal(out.moodDays.has(i), false)
})

test('exact official age thresholds: no rounded-day admission, inclusive 30/130 and readable 30/80/130', () => {
  const rows = [row('safe-edge', at - 30 * DAY + 1), row('thirty', at - 30 * DAY), row('eighty', at - 80 * DAY), row('old-edge', at - 130 * DAY + 1), row('archive', at - 130 * DAY), row('new', at + 1)]
  const out = load({ rows })
  const [safe, thirty, eighty, old, archive, future] = out.records
  // natural-day age is creation-based; lifecycle band and readable thresholds use fractional anchor age.
  assert.equal(safe.age, 30); assert.equal(thirty.age, 30); assert.equal(old.age, 130); assert.equal(archive.age, 130); assert.equal(future.age, 0)
  assert.equal(out.bandOf(safe, 0), 1); assert.equal(out.level(safe, 0), '原文')
  assert.equal(out.bandOf(thirty, 0), 2); assert.equal(out.level(thirty, 0), '摘要'); assert.equal(out.rate(thirty, 0), 50)
  assert.equal(out.level(eighty, 0), '关键词'); assert.equal(out.rate(thirty, 50), 25); assert.equal(out.rate(thirty, 100), 0)
  assert.equal(out.bandOf(old, 0), 2); assert.equal(out.level(old, 0), '关键词'); assert.ok(out.rate(old, 0) > 0 && out.rate(old, 0) < 1)
  assert.equal(out.bandOf(archive, 0), 3); assert.equal(out.level(archive, 0), '残影'); assert.equal(out.rate(archive, 0), 0)
  assert.ok(out.rate(safe, 0) > 50 && out.rate(safe, 0) < 63)
  assert.equal(out.rate(future, 0), 100)
  assert.equal(future.age, 0)
  assert.equal(out.rate(thirty, 50), 25)
  assert.ok(out.rate(old, 0) > 0 && out.rate(old, 0) < 1); assert.equal(out.bandOf(old, 0), 2)
  assert.equal(out.bandOf(thirty, 100), 3)
  assert.equal(out.level(thirty, 50), '关键词')
  assert.equal(out.level(thirty, 100), '残影')
})

test('real pin does not prolong ordinary records; core alone exempt, kind includes knowledge/document', () => {
  const rows = [row('pinned-old', ageAnchor(129), { pin: true }), row('tagged-core', ageAnchor(129), { kind: 'memory', pin: true, zone: 'core' }), row('knowledge', ageAnchor(200), { kind: 'knowledge', pin: true }), row('document', ageAnchor(200), { kind: 'document' }), row('core-that-forgot', ageAnchor(200), { kind: 'person', zone: 'dust' }), row('event-that-forgot', ageAnchor(200), { kind: 'event', zone: 'dust' }), row('ordinary-core-zone', ageAnchor(200), { kind: 'event', zone: 'core' })]
  const out = load({ rows })
  const pinned = out.bySource.get('pinned-old'), core = out.bySource.get('tagged-core'), knowledge = out.bySource.get('knowledge'), document = out.bySource.get('document'), stale = out.bySource.get('core-that-forgot')
  assert.equal(pinned.pin, true); assert.equal(pinned.pinned, false)
  assert.equal(out.bandOf(pinned, 0), 2); assert.ok(out.rate(pinned, 0) >= 0 && out.rate(pinned, 0) <= 100); assert.equal(out.level(pinned, 0), '关键词')
  assert.equal(out.bandOf(pinned, 1), 3); assert.equal(out.level(pinned, 1), '残影')
  assert.ok(out.rate(pinned, 2) >= 0 && out.rate(pinned, 2) <= 100); assert.equal(pinned.zone, 1)
  for (const r of [core, knowledge, document]) { assert.equal(out.bandOf(r, 0), 0); assert.equal(out.bandOf(r, 500), 0); assert.equal(out.rate(r, 500), 100); assert.equal(out.level(r, 500), '原文') }
  assert.equal(core.exempt, true); assert.equal(knowledge.exempt, true); assert.equal(document.exempt, true)
  assert.equal(core.pin, true); assert.equal(knowledge.pin, true); assert.equal(document.pin, false)
  assert.equal(knowledge.pinned, true); assert.equal(document.pinned, true); assert.equal(core.pinned, true)
  assert.equal(knowledge.zone, 2); assert.equal(document.zone, 2); assert.equal(core.zone, 6)
  assert.equal(core.core, true); assert.equal(stale.core, true); assert.equal(stale.forgotten, false); assert.equal(stale.zone, 5); assert.equal(out.bandOf(stale, 0), 0)
  assert.equal(out.bySource.get('event-that-forgot').forgotten, true); assert.equal(out.bandOf(out.bySource.get('event-that-forgot'), 0), 3)
  assert.equal(out.bySource.get('ordinary-core-zone').core, false)
})

test('legacy regions separate kind and protected normal records, blue dots only for unexempt age < 3', () => {
  const rows = [row('new', ageAnchor(0)), row('day-before', ageAnchor(2)), row('three', ageAnchor(3)), row('safe', ageAnchor(29)), row('consolidation', ageAnchor(30)), row('person', ageAnchor(400), { kind: 'person', pin: true }), row('promise', ageAnchor(400), { kind: 'promise', pin: true }), row('memory', ageAnchor(400), { kind: 'memory' }), row('diary', ageAnchor(400), { kind: 'diary' }), row('note', ageAnchor(400), { kind: 'note' }), row('doc', ageAnchor(400), { kind: 'document' }), row('fact', ageAnchor(400), { kind: 'knowledge' }), row('topic', ageAnchor(400), { kind: 'topic' })]
  const out = load({ rows }), r = id => out.bySource.get(id)
  assert.equal(r('new').zone, 3); assert.equal(r('new').type, 1); assert.equal(r('day-before').zone, 3); assert.equal(r('three').zone, 2)
  for (const [id, zone, type] of [['person', 5, 3], ['promise', 4, 4], ['memory', 6, 2], ['diary', 6, 2], ['note', 6, 2], ['doc', 2, 2], ['fact', 2, 2], ['three', 2, 1], ['safe',2,1], ['consolidation',1,1]]) { assert.equal(r(id).zone, zone); assert.equal(r(id).type, type); assert.ok(zone >= 0 && zone < 7) }
  assert.equal(out.bandOf(r('person'), 0), 0); assert.equal(out.bandOf(r('memory'), 0), 0)
})

test('newest comparator sorts by age/minutes/id and extrapolation never mutates source', () => {
  const out = load({ rows: [row('a', ageAnchor(2)), row('b', ageAnchor(1))] })
  const sorted = [...out.records].sort(out.newest)
  assert.equal(sorted[0].sourceId, 'b')
  const a = out.records[0], before = JSON.stringify(a)
  out.bandOf(a, 200); out.rate(a, 200); out.level(a, 200)
  assert.equal(JSON.stringify(a), before)
  assert.equal(a.zone, 3)
})

test('midnight, explicit review and unknown dates keep calendar and lifetime separate', () => {
  const now = new Date(2026, 11, 18, 0, 1).getTime(), before = now - 120000
  const out = load({now, rows:[row('late',now,{createdAt:before}),row('review',now,{createdAt:now-90*DAY}),row('undated',0)]})
  const [late,review,unknown] = out.records
  assert.equal(late.date,'2026.12.17');assert.equal(late.time,'23:59');assert.equal(late.age,1)
  assert.equal(review.age,90);assert.equal(review.zone,2);assert.equal(out.bandOf(review,0),1)
  assert.equal(unknown.time,'—');assert.equal(unknown.date,'日期未记录');assert.notEqual(unknown.zone,3)
})

test('daily average uses only complete actual values in fixed axis order; 0 and 100 are real observations', () => {
  const today = new Date(at).setHours(0, 30, 0, 0), previous = today - DAY, missing = today - 2 * DAY, eight = today - 3 * DAY
  const a = drives(); for (const key of driveKeys) a[key] = 100
  const b = drives(0)
  const partial = drives(77); delete partial.fatigue
  const above = drives(101)
  const older = drives(25)
  const samples = [{ at: today, drives: a }, { at: today + 3600000, drives: b }, { at: missing, drives: partial }, { at: missing + 100, drives: above }, { at: today, drives: { ...b, joy: '50' } }, { at: today, drives: { ...b, reflection: NaN } }, { at: today, drives: { ...b, attachment: null } }, { at: today, drives: { attachment: 0, intimacy: 0, joy: 0, curiosity: 0, social: 0, duty: 0, reflection: 0, stress: 100, fatigue: 100 } }, { at: previous, drives: drives(40) }, { at: previous + 100, drives: drives(60) }, { at: eight, drives: drives(20) }, { at: previous + 50, drives: drives(60) }, { at: previous + 1000, drives: drives(60) }, { at: at + 10, drives: drives(60) }, { at: undefined, drives: drives(60) }, { at: at, drives: null }]
  const out = load({ rows: [row('today', ageAnchor(0)), row('old', ageAnchor(5))], samples })
  assert.equal(JSON.stringify([...out.moodDays.keys()].sort((a, b) => b - a)), JSON.stringify([3, 1, 0]))
  assert.equal(JSON.stringify(Array.from(out.moodDays.get(0))), JSON.stringify([40, 40, 40, 40, 40, 40, 40, 65, 65]))
  assert.equal(JSON.stringify(Array.from(out.moodDays.get(1))), JSON.stringify(Array(9).fill(55)))
  assert.equal(JSON.stringify(Array.from(out.moodDays.get(3))), JSON.stringify(Array(9).fill(20)))
  assert.equal(out.moodDays.has(2), false)
  assert.equal(out.bySource.get('today').mood, null, 'no per-record fabricated emotion')
  assert.equal(out.bySource.get('old').mood, null)
  older.fatigue = undefined
  const exact = load({ samples: [{ at: today, drives: drives(0) }, { at: today + 10, drives: drives(100) }] })
  assert.equal(JSON.stringify(Array.from(exact.moodDays.get(0))), JSON.stringify(Array(9).fill(50)))
})

test('local calendar grouping and UTC-midnight anchor support explicit fixed timezone', () => {
  // Run in a child-free VM with the host default timezone. If TZ isn't Asia/Shanghai, use locally
  // constructed dates: these checks remain valid in every fixed local timezone.
  const d = new Date(2026, 11, 18, 23, 59)
  const atLocal = d.getTime()
  const out = load({ now: atLocal, rows: [row('edge', new Date(2026, 11, 15, 23, 59).getTime())], samples: [{ at: new Date(2026, 11, 18, 0, 1).getTime(), drives: drives(11) }, { at: new Date(2026, 11, 17, 23, 59).getTime(), drives: drives(22) }] })
  assert.equal(out.anchor, Date.UTC(2026, 11, 18))
  assert.equal(out.ymd(0), '2026.12.18')
  assert.equal(out.ymd(1), '2026.12.17')
  assert.equal(out.ymd(-1), '2026.12.19')
  assert.equal(out.bySource.get('edge').age, 3); assert.equal(out.bySource.get('edge').date, '2026.12.15')
  const day = out.anchor, rows = [row('creation-date', day + 3600000, { createdAt: day - DAY + 1800000 }), row('anchor-only', day + 1, { createdAt: 0 })]
  const zoned = load({ rows }); assert.equal(zoned.bySource.get('creation-date').age, 1); assert.equal(zoned.bySource.get('creation-date').zone, 3)
  assert.equal(zoned.bySource.get('anchor-only').age, 0); assert.equal(zoned.bySource.get('anchor-only').anchorAt, day + 1)
  assert.ok(out.moodDays.has(0) && out.moodDays.has(1))
  assert.equal(out.moodDays.has(2), false)
})
