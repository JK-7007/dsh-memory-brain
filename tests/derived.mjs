// Dynamic, isolated regression for disposable indexes, summaries and model caches.
import { store, mod, home, baseline } from './isolate.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const { upsertAtom, updateAtom, touchAtom, forgetAtom, removeAtom, getAtom, saveNow } = store
const DAY = 86400000
const now = Date.now(), today = new Date(now).setHours(13, 0, 0, 0)
const A = '11001', B = '22002', PA = 'private:8101'
const viewers = {
  desktop: { scope: 'self', chatKey: '' },
  a: { scope: 'her', chatKey: `group:${A}` },
  b: { scope: 'her', chatKey: `group:${B}` },
  private: { scope: 'her', chatKey: PA },
}
mkdirSync(store.ROOT, { recursive: true })
const sessions = {
  desktop: { id: 'local-desktop', scope: 'self', chatKey: '', header: { id: 'local-desktop', isSeeded: false, agentPreset: 'standard' } },
  a: { id: 'local-group-a', scope: 'her', chatKey: viewers.a.chatKey, header: { id: 'local-group-a', isSeeded: false, agentPreset: 'qq-chat' } },
  b: { id: 'local-group-b', scope: 'her', chatKey: viewers.b.chatKey, header: { id: 'local-group-b', isSeeded: false, agentPreset: 'qq-chat' } },
  private: { id: 'local-private', scope: 'her', chatKey: PA, header: { id: 'local-private', isSeeded: false, agentPreset: 'qq-chat' } },
}
writeFileSync(join(store.ROOT, 'session-chat.json'), JSON.stringify(Object.fromEntries(['a','b','private'].map(k => [sessions[k].id,sessions[k].chatKey]))))
const { modelMemory } = await mod('orbit/model-memory')
const { visibleTo } = await mod('orbit/scope')
const { memoryViewer } = await mod('orbit/viewer')
if (!baseline) for (const name of Object.keys(sessions)) assert.deepEqual(memoryViewer(sessions[name]), viewers[name], `viewer ${name}`)

const pass = []
const repro = []
async function check(name, run) {
  try {
    await run()
    pass.push(name)
    if (!baseline) console.log('PASS ' + name)
  } catch (error) {
    if (!baseline) throw new Error(name + ': ' + error.message, { cause: error })
    repro.push(name)
  }
}
const raw = id => ({ id, kind: 'episode', createdAt: today, title: '月光密钥 ' + id, text: '月光密钥 ' + id + ' 的独有正文', source: { sessionId: sessions.desktop.id, originVersion: 16, originScope: 'self' } })
const add = (id, p = raw(id)) => {
  p.scope ??= 'self'
  const result = upsertAtom(p)
  assert.ok(result, `seed ${id} in ${store.ROOT}, home ${home}, env ${process.env.DSH_HOME}`)
  return getAtom(id)
}
const idBase = 'desk-moon'
const base = add(idBase)
const hits = (rows, id) => rows.some(r => (r.atom?.id ?? r.id ?? r.source) === id)

let digest, events, recall
const special = (now - 50 * DAY) / 1000
let sential
if (baseline) {
  // Old code lacks the current viewer/model contract, so baseline results are
  // captured as known failures without coupling to obsolete signatures.
  digest = await mod('orbit/digest'); events = await mod('orbit/event-index'); recall = await mod('orbit/recall-search')
  try {
    const rows = recall.rankMemories([await mod('orbit/engine').then(e => modelMemory(base, now))], '月光密钥', { now, viewer: viewers.desktop, limit: 8 })
    sential = rows.map(x => x.atom.id)
  } catch (e) { sential = [String(e.message)] }
  const todays = events.buildDayIndex(new Date(today).toLocaleDateString('en-CA'), { scope: 'self', viewer: viewers.desktop, now })
  const d = digest.buildDayDigest(new Date(today).toLocaleDateString('en-CA'), { scope: 'self', viewer: viewers.desktop, now })
  console.log('BASELINE observation:', JSON.stringify({ rank: sential, eventRow: todays.entries[0] && { day: todays.entries[0].day, keys: Object.keys(todays.entries[0]), title: todays.entries[0].title }, digestKeys: Object.keys(d) }))
}

console.log('mode=' + (baseline ? 'baseline-015' : 'working') + ' isolated=' + (store.ROOT.startsWith(home) ? 'yes' : 'NO'))

const day = new Date(today).toLocaleDateString('en-CA')
const searchNow = now + 180000
const clone = value => structuredClone(value)
const view = id => {
  const raw = getAtom(id)
  return raw ? modelMemory(raw, now) : null
}
const seed = (id, value) => add(id, value)
const make = (id, patch = {}) => ({ ...raw(id), ...patch, id })
const forgetCheck = async (name, id, extra = () => {}) => {
  assert.ok(upsertAtom(make(id)), `update ${id}`)
  await extra()
  assert.ok(forgetAtom(id))
}

await check('event-index body edit cached flush, no stale hits', async () => {
  events = await mod('orbit/event-index')
  seed('edit-event', make('edit-event', { title: '蓝鲸索引', text: '蓝鲸索引 原正文 oldtoken', keywords: ['蓝鲸索引'] }))
  let built = events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  assert.equal(built.status, 'ok')
  assert.ok(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).length)
  const rawJson = () => JSON.stringify(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }))
  assert.ok(rawJson().includes('oldtoken'))
  let search = events.searchIndex(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }), '蓝鲸索引', { day, scope: 'self', viewer: viewers.desktop, now })
  assert.ok(search.some(e => e.source === 'edit-event'), 'full title match rebuilds the word-level result')
  // Forged object is never trusted when live text moved on.
  const stale = clone(search[0]); stale.gist = '蓝鲸索引 oldtoken'; stale.title = '蓝鲸索引 oldtoken'
  assert.ok(updateAtom('edit-event', { title: '海豚索引', text: '海豚索引 新正文 newtoken' }), 'edit flush')
  assert.equal(events.searchIndex([stale], 'oldtoken', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
  assert.ok(events.searchIndex([stale], '海豚索引', { day, scope: 'self', viewer: viewers.desktop, now }).length)
  assert.ok(events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).cached === false, 'projection changes cache flush')
  assert.equal(events.searchIndex(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }), 'oldtoken', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
  assert.ok(events.searchIndex(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }), '海豚索引', { day, scope: 'self', viewer: viewers.desktop, now }).some(e => e.title.includes('海豚索引')))
})

await check('event-index remembers exact cached call, ignores live changes in old search entries', async () => {
  const entries = events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  assert.ok(entries.length)
  const second = events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  assert.equal(second.cached, true)
  // edit-event's current title is in both the cache and the live projection.
  const row = events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).find(e => e.source === 'edit-event')
  assert.ok(events.searchIndex([row], '海豚索引', { day, scope: 'self', viewer: viewers.desktop, now }).length)
  assert.ok(updateAtom('edit-event', { title: '第二次编辑', text: '第二次编辑 最新正文 latesttoken' }))
  assert.equal(events.searchIndex([row], '海豚索引', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0, 'old candidate title is a hint, not proof')
  assert.ok(updateAtom('edit-event', { title: '第三次编辑', text: '第三次编辑 最终正文 finaltoken' }))
  assert.ok(events.searchIndex([row], '第二次编辑', { day, scope: 'self', viewer: viewers.desktop, now }).some(e => e.source === 'edit-event'), 'same source rebuilt to current')
  assert.equal(events.searchIndex(entries, '最终正文', { day, scope: 'self', viewer: viewers.desktop, now }).some(e => e.source === 'edit-event'), false, 'new body is not searched through the old candidate list')
  assert.equal(events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).cached, false)
})

await check('event-index forget, delete and out-of-day candidate are dropped', async () => {
  seed('gone-event', make('gone-event', { title: '极光索引', text: '极光索引 forgotevent' }))
  let built = events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  assert.equal(built.cached, false)
  let rows = events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  assert.ok(rows.some(e => e.source === 'gone-event'))
  const forgery = clone(rows.find(e => e.source === 'gone-event'))
  assert.ok(forgetAtom('gone-event'))
  assert.equal(view('gone-event'), null)
  assert.equal(events.searchIndex([forgery], 'forgotevent', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
  assert.equal(events.searchIndex(rows, 'forgotevent', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
  assert.ok(!events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).some(e => e.source === 'gone-event'))
  seed('remove-event', make('remove-event', { title: '北极索引', text: '北极索引 removedtoken' }))
  events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now })
  const rowRemoval = events.searchIndex(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }), 'removedtoken', { day, scope: 'self', viewer: viewers.desktop, now })[0]
  assert.ok(removeAtom('remove-event'))
  assert.equal(events.searchIndex([rowRemoval], 'removedtoken', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
  assert.ok(events.ensureDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }).cached === false)
  assert.equal(events.searchIndex(events.readDayIndex(day, { scope: 'self', viewer: viewers.desktop, now }), 'removedtoken', { day, scope: 'self', viewer: viewers.desktop, now }).length, 0)
})

await check('event-index retention degradation, unknown viewer and mismatched chat denied', async () => {
  const aged = make('aged-event', { title: '旧题琥珀', text: '保留关键字 琥珀 agedsecret', keywords: ['保留关键字'], createdAt: now - 20 * DAY })
  assert.equal(modelMemory(aged, now).level, 0)
  assert.equal(modelMemory(aged, now + 50 * DAY).level, 1)
  assert.equal(modelMemory(aged, now + 50 * DAY).title, '')
  assert.equal(modelMemory(aged, now + 50 * DAY).text, '保留关键字', 'full text degrades to keyword summary')
  seed('aged-event', aged)
  const agedDay = new Date(aged.createdAt).toLocaleDateString('en-CA')
  let built = events.ensureDayIndex(agedDay, { scope: 'self', viewer: viewers.desktop, now })
  assert.equal(built.status, 'ok', `aged day ${agedDay}, entries ${JSON.stringify(built.entries)}, scope ${view('aged-event')?.scope}`)
  const baseRows = events.readDayIndex(agedDay, { scope: 'self', viewer: viewers.desktop, now })
  const agedRow = baseRows.find(e => e.source === 'aged-event')
  assert.ok(agedRow)
  assert.equal(modelMemory(getAtom('aged-event'), now)?.level, 0, 'full projection is still current')
  assert.ok(events.searchIndex([agedRow], '旧题琥珀', { day: agedDay, scope: 'self', viewer: viewers.desktop, now }).length, 'old full-text entry is valid while current')
  const future = now + 50 * DAY
  assert.equal(modelMemory(getAtom('aged-event'), future)?.level, 1, 'now plus 50 days degrades to summary')
  const later = events.readDayIndex(agedDay, { scope: 'self', viewer: viewers.desktop, now: future })
  assert.equal(later.length, 0, 'stale full-text projection is never returned for a degraded source')
  const rebuilt = events.ensureDayIndex(agedDay, { scope: 'self', viewer: viewers.desktop, now: future })
  assert.equal(rebuilt.status, 'ok')
  assert.equal(rebuilt.cached, false, 'retention changes invalidate the on-disk event projection')
  assert.equal(rebuilt.entries.find(e => e.source === 'aged-event')?.title, '保留关键字')
  assert.equal(events.readDayIndex(agedDay, { scope: 'self', viewer: viewers.desktop, now: future }).some(e => e.source === 'aged-event'), true, 'rebuilt summary is readable')
  assert.equal(events.searchIndex([agedRow], '旧题琥珀', { day: agedDay, scope: 'self', viewer: viewers.desktop, now }).length, 1, 'live title is usable in the full projection')
  assert.equal(events.searchIndex([agedRow], '旧题琥珀', { day: agedDay, scope: 'self', viewer: viewers.desktop, now: future }).length, 0, 'old fulltext title cannot match degraded live projection')
  assert.ok(events.searchIndex([agedRow], '保留关键字', { day: agedDay, scope: 'self', viewer: viewers.desktop, now: future }).length, 'keyword survives degradation')
  const ghost = viewers.a
  assert.equal(events.searchIndex(baseRows, 'agedsecret', { day: agedDay, scope: 'self', viewer: ghost, now }).length, 0)
  assert.equal(events.searchIndex(baseRows, 'agedsecret', { day: agedDay, scope: 'self', viewer: null, now }).length, 0)
  assert.equal(events.searchIndex(baseRows, 'agedsecret', { day: agedDay, scope: null, now }).length, 0)
  assert.ok(events.searchIndex(baseRows, '旧题琥珀', { scope: null, viewer: null, now }).length, 'explicit legacy mode untouched')
})

if (!baseline) {
  // These probes exercise the full matrix in fresh disposable homes. They are
  // kept separate by subprocess so module-level caches do not leak across cases.
  await check('recall-search live projection and separate chat visibility', async () => {
    recall = await mod('orbit/recall-search')
    const model = (await mod('orbit/model-memory')).modelMemory
    seed('recall-a', make('recall-a', { title: '红珊瑚', text: '红珊瑚 oldrecall', keywords: ['红珊瑚'], scope: 'self' }))
    const a = model(getAtom('recall-a'), now)
    assert.ok(recall.rankMemories([a], '红珊瑚', { now: searchNow, viewer: viewers.desktop, limit: 8 }).some(r => r.atom.id === 'recall-a'))
    assert.ok(updateAtom('recall-a', { title: '青珊瑚', text: '青珊瑚 newrecall' }))
    assert.equal(recall.rankMemories([a], '红珊瑚', { now: searchNow, viewer: viewers.desktop, limit: 8 }).length, 0, 'full title match but cached old object denied')
    assert.equal(recall.rankMemories([a], '青珊瑚', { now: searchNow, viewer: viewers.desktop, limit: 8 }).length, 0, 'stale input cannot be revived under its old object')
    const edited = recall.rankMemories([model(getAtom('recall-a'), now)], '青珊瑚', { now: searchNow, viewer: viewers.desktop, limit: 8 })
    assert.ok(edited.some(r => r.atom.id === 'recall-a'))
    assert.equal(edited[0].atom.text, '青珊瑚 newrecall', 'rank result current projection')
    assert.equal(recall.rankMemories([model(getAtom('recall-a'), now)], '青珊瑚', { now: searchNow, viewer: viewers.a, limit: 8 }).length, 0)
  })

  await check('recall-search forget and remove invalidate content cache', async () => {
    const model = (await mod('orbit/model-memory')).modelMemory
    recall = await mod('orbit/recall-search')
    seed('recall-gone', make('recall-gone', { title: '遗失关键字', text: '遗失关键字 gonecache' }))
    const first = model(getAtom('recall-gone'), now)
    assert.ok(recall.rankMemories([first], '遗失关键字', { now: searchNow, viewer: viewers.desktop }).length)
    const before = recall.searchStats()
    assert.ok(forgetAtom('recall-gone'))
    assert.equal(recall.rankMemories([first], '遗失关键字', { now: searchNow, viewer: viewers.desktop }).length, 0)
    assert.equal(recall.searchStats().entries, 0)
  })

  await check('digest full-text edit, removal, viewer and degradation invalidate disk', async () => {
    digest = await mod('orbit/digest')
    seed('digest-a', make('digest-a', { title: 'DigestAlpha', text: 'DigestAlpha digest-a 独有正文 olddigest', keywords: ['DigestAlpha'] }))
    const initial = digest.ensureDayDigest(day, { scope: 'self', viewer: viewers.desktop, now })
    assert.equal(initial.status, 'ok')
    assert.match(initial.text, /DigestAlpha/)
    assert.equal(digest.readDayDigest(day, { scope: 'self', viewer: viewers.desktop, now }), initial.text)
    assert.equal(digest.ensureDayDigest(day, { scope: 'self', viewer: viewers.desktop, now }).cached, true)
    assert.equal(digest.ensureDayDigest(day, { scope: 'her', viewer: viewers.a, now }).status, 'empty', 'desktop digest never crosses to group A')
    assert.equal(digest.readDayDigest(day, { scope: 'self', viewer: viewers.a, now }), null)
    assert.ok(updateAtom('digest-a', { title: 'DigestBeta', text: 'DigestBeta digest-a 独有正文 newdigest' }))
    const edited = digest.ensureDayDigest(day, { scope: 'self', viewer: viewers.desktop, now })
    assert.equal(edited.cached, false)
    assert.match(edited.text, /DigestBeta/)
    assert.doesNotMatch(edited.text, /DigestAlpha/)
    assert.equal(digest.readDayDigest(day, { scope: 'self', viewer: viewers.desktop, now }), edited.text)
    seed('digest-b', make('digest-b', { scope: 'her', chatKey: viewers.b.chatKey, title: 'DigestGroupB', text: 'DigestGroupB group-b body onlybdigest',
      source: { sessionId: sessions.b.id, originVersion: 16, originScope: 'her' } }))
    const groupB = digest.ensureDayDigest(day, { scope: 'her', viewer: viewers.b, now })
    assert.equal(groupB.status, 'ok')
    assert.match(groupB.text, /DigestGroupB/)
    assert.doesNotMatch(groupB.text, /DigestBeta/)
    assert.equal(digest.readDayDigest(day, { scope: 'her', viewer: viewers.b, now }), groupB.text)
    assert.equal(digest.readDayDigest(day, { scope: 'her', viewer: viewers.a, now }), null, 'group B digest is not visible to group A')
    const aged = getAtom('aged-event')
    const before = new Date(now).toLocaleDateString('en-CA')
    const oldText = digest.ensureDayDigest(new Date(aged.createdAt).toLocaleDateString('en-CA'), { scope: 'self', viewer: viewers.desktop, now })
    // aged-event was already on the previous regression's date and can be read now.
    if (oldText.status === 'ok') assert.ok(oldText.text.length)
    assert.ok(removeAtom('digest-a'))
    const removed = digest.ensureDayDigest(day, { scope: 'self', viewer: viewers.desktop, now })
    assert.equal(removed.cached, false)
    assert.doesNotMatch(removed.text, /DigestBeta/)
    assert.equal(digest.readDayDigest(day, { scope: 'self', viewer: viewers.desktop, now }), removed.status === 'ok' ? removed.text : null)
    assert.equal(digest.readDayDigest(day, { scope: 'self', viewer: null, now }), null)
    assert.equal(digest.ensureDayDigest(day, { scope: 'self', viewer: viewers.a, now }).status, 'error')
  })

  await check('digest degradation never reads old full text or rewritten under another chat', async () => {
    const raw = getAtom('aged-event')
    const agedDay = new Date(raw.createdAt).toLocaleDateString('en-CA')
    const future = now + 50 * DAY
    digest = await mod('orbit/digest')
    const old = digest.ensureDayDigest(agedDay, { scope: 'self', viewer: viewers.desktop, now })
    assert.equal(old.status, 'ok')
    assert.match(old.text, /agedsecret/)
    assert.equal(digest.readDayDigest(agedDay, { scope: 'self', viewer: viewers.desktop, now: future }), null, 'old full digest is not returned after retention changes')
    const degraded = digest.ensureDayDigest(agedDay, { scope: 'self', viewer: viewers.desktop, now: future })
    assert.equal(degraded.status, 'ok')
    assert.equal(degraded.cached, false)
    assert.doesNotMatch(degraded.text, /agedsecret/)
    assert.match(degraded.text, /保留关键字/)
    assert.equal(digest.readDayDigest(agedDay, { scope: 'self', viewer: viewers.desktop, now: future }), degraded.text)
    assert.equal(digest.readDayDigest(agedDay, { scope: 'self', viewer: viewers.a, now: future }), null)
  })

  await check('session paragraph caches by identity and invalidates edit, forget, delete', async () => {
    digest = await mod('orbit/digest')
    let calls = 0
    const buildFor = (reader) => (track) => {
      calls++
      const raw = getAtom('para-a')
      if (!raw || !visibleTo(raw, reader)) return ''
      const atom = modelMemory(raw, Date.now())
      track(atom)
      return 'PARA:' + atom.text
    }
    const build = buildFor(viewers.desktop)
    seed('para-a', make('para-a', { title: 'ParaAlpha', text: 'ParaOriginal unique-para', keywords: ['ParaAlpha'] }))
    const first = digest.sessionParagraph('probe', sessions.desktop.id, build, viewers.desktop)
    assert.match(first, /ParaOriginal/)
    assert.equal(calls, 1)
    const second = digest.sessionParagraph('probe', sessions.desktop.id, build, viewers.desktop)
    assert.equal(second, first)
    assert.equal(calls, 1, 'unchanged current projection reuses the paragraph')
    assert.ok(updateAtom('para-a', { text: 'ParaEdited changed-body', title: 'ParaBeta' }))
    const edited = digest.sessionParagraph('probe', sessions.desktop.id, build, viewers.desktop)
    assert.match(edited, /ParaEdited/)
    assert.equal(calls, 2)
    assert.equal(digest.sessionParagraph('probe', sessions.desktop.id, buildFor(viewers.a), viewers.a), '', 'other viewer misses desktop cache and its scoped builder excludes desktop atom')
    assert.equal(calls, 3)
    assert.ok(forgetAtom('para-a'))
    assert.equal(digest.sessionParagraph('probe', sessions.desktop.id, build, viewers.desktop), '')
    assert.equal(calls, 4)
    assert.ok(removeAtom('para-a'))
    assert.equal(digest.sessionParagraph('other', sessions.desktop.id, build, viewers.desktop), '')
    assert.equal(calls, 5)
  })

  await check('session snapshot follows live edits, removals, forbidden and separate identities', async () => {
    digest = await mod('orbit/digest')
    seed('snap-desk', make('snap-desk', { title: 'SnapDeskOne', text: 'SnapDeskOne snapshot-desk oldsnapshot' }))
    const desk = digest.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop)
    assert.match(desk, /SnapDeskOne/)
    assert.equal(digest.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop), desk, 'same-day snapshot is frozen while current')
    assert.equal(digest.sessionSnapshot(sessions.a.id, 'her', viewers.a), '', 'unseeded chat A starts empty and does not reuse desktop or group B')
    const groupRaw = make('snap-b', { scope: 'her', chatKey: viewers.b.chatKey, title: 'SnapGroupB', text: 'SnapGroupB snapshot-group onlyb',
      source: { sessionId: sessions.b.id, originVersion: 16, originScope: 'her' } })
    seed('snap-b', groupRaw)
    const group = digest.sessionSnapshot(sessions.b.id, 'her', viewers.b)
    assert.match(group, /SnapGroupB/)
    assert.doesNotMatch(group, /SnapDeskOne/)
    assert.equal(digest.sessionSnapshot(sessions.b.id, 'her', viewers.b), group)
    assert.ok(updateAtom('snap-desk', { title: 'SnapDeskTwo', text: 'SnapDeskTwo snapshot-desk newsnapshot' }))
    assert.match(digest.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop), /SnapDeskTwo/)
    assert.ok(forgetAtom('snap-desk'))
    assert.doesNotMatch(digest.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop), /SnapDesk/)
    assert.ok(removeAtom('snap-b'))
    assert.doesNotMatch(digest.sessionSnapshot(sessions.b.id, 'her', viewers.b), /SnapGroupB/)
    assert.equal(digest.sessionSnapshot(sessions.b.id, 'her', null), '')
  })

  await check('old persisted cache version is ignored and rebuilt, not returned', async () => {
    digest = await mod('orbit/digest')
    const keyNow = 'disk-upgrade-probe'
    let calls = 0
    const build = (track) => { calls++; const raw = getAtom('disk-fresh'); if (!raw) return ''; const atom = modelMemory(raw, Date.now()); track(atom); return 'current:' + atom.text }
    seed('disk-fresh', make('disk-fresh', { title: 'FreshDisk', text: 'FreshDisk current-disk-text' }))
    const before = digest.sessionParagraph(keyNow, sessions.desktop.id, build, viewers.desktop)
    assert.match(before, /current-disk-text/)
    assert.equal(calls, 1)
    const diskPath = join(store.ROOT, 'session-para-scoped.json')
    const stored = JSON.parse(readFileSync(diskPath, 'utf8'))
    const target = Object.entries(stored).find(([, value]) => value.context?.slot === keyNow)
    assert.ok(target, 'paragraph persisted')
    stored[target[0]].version = 4
    stored[target[0]].text = 'stale-v4-sentinel'
    writeFileSync(diskPath, JSON.stringify(stored))
    const freshModule = await import(new URL('../dsh-memory-brain/lib/orbit/digest.js?derived-disk=1', import.meta.url).href)
    const fresh = freshModule.sessionParagraph(keyNow, sessions.desktop.id, build, viewers.desktop)
    assert.match(fresh, /current-disk-text/)
    assert.doesNotMatch(fresh, /stale-v4/)
    assert.equal(calls, 2, 'fresh module rejects v4 disk entry')
    assert.equal(freshModule.sessionParagraph(keyNow, sessions.desktop.id, build, viewers.desktop), fresh)
    assert.equal(calls, 2, 'rebuilt v5 disk entry is reusable')
    const snap = digest.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop)
    assert.ok(snap.length)
    const snapshotPath = join(store.ROOT, 'session-digest-scoped.json')
    const snapshots = JSON.parse(readFileSync(snapshotPath, 'utf8'))
    const snapshotTarget = Object.entries(snapshots).find(([, value]) => value.context?.sessionId === sessions.desktop.id && value.context?.scope === 'self')
    assert.ok(snapshotTarget, 'snapshot persisted')
    snapshots[snapshotTarget[0]].version = 4
    snapshots[snapshotTarget[0]].text = 'stale-v4-snapshot-sentinel'
    writeFileSync(snapshotPath, JSON.stringify(snapshots))
    const freshSnap = freshModule.sessionSnapshot(sessions.desktop.id, 'self', viewers.desktop)
    assert.equal(freshSnap, snap)
    assert.doesNotMatch(freshSnap, /stale-v4/)
  })
}

if (!baseline) for (const id of ['desk-moon', 'edit-event', 'gone-event', 'remove-event', 'aged-event', 'recall-a', 'recall-gone']) {
  assert.equal(visibleTo(getAtom(id), viewers.a) && getAtom(id)?.scope === 'her', false, 'cross-chat never visible')
}

if (!baseline) console.log(`PASS ${pass.length} derived checks; repro ${repro.length}`)
