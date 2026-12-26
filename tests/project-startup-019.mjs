// Independent startup-failure regression for the 019-r2 project catalog.
// Default run:  node tests/project-startup-019.mjs
//
// Each case is a fresh Node process so isolate.mjs owns a brand-new temporary
// home/store.  Faults exist only for the duration of one call: they replace a
// property on node:fs's default export and restore that exact function in
// finally.  No production hook, installed plugin, profile or real data is used.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const P_ID = 'project:startup-gate'
const P_NAME = '启动闸门样本'
const P_ALIAS = '启动闸门'
const GOAL = '首次写入失败也不得留下启用磁标'
const ONLY_A = '仅由被撤回来源提供的旧目标'
const NEXT_OLD = '先完成启动验证'
const NEXT_NEW = '更新后的下一步只在成功后生效'
const NEXT_LATEST = '再次更新成功后的最新下一步'
const CONSTRAINT = '撤回之后旧内容不再出现'
const CHANGED = '复核时改稿后的普通回忆仍然可用'
const SOURCE = 'note:fixture-startup-gate'
const SOURCE_A = 'note:fixture-startup-a'
const SOURCE_B = 'note:fixture-startup-b'
const REPLACEMENT = 'note:fixture-startup-replacement'
const SOURCE_TEXT = `目标：${GOAL}。\n下一步：${NEXT_OLD}。\n备用下一步：${NEXT_NEW}。\n再次备用：${NEXT_LATEST}。\n约束：${CONSTRAINT}。`
const SOURCE_A_TEXT = `目标：${GOAL}。\n专属：${ONLY_A}。`
const SOURCE_B_TEXT = `下一步：${NEXT_OLD}。\n约束：${CONSTRAINT}。`
const CASES = [
  'first-fsync-failure-then-create',
  'source-recheck-failure-then-create',
  'first-rename-after-marker-blocks',
  'existing-update-failure-preserves-and-recovers',
  'revoked-then-file-loss-never-rebuilds',
  'file-only-missing-marker-blocks',
  'orphan-newer-head',
  'orphan-newer-intent',
  'empty-paired-catalog',
]

if (!process.argv[2]) {
  for (const name of CASES) {
    const run = spawnSync(process.execPath, [SELF, name], {
      cwd: join(SELF, '..'), stdio: 'inherit', timeout: 60000, windowsHide: true,
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    })
    if (run.error || run.status !== 0) {
      console.error(`FAIL ${name}: child status=${run.status} signal=${run.signal} error=${run.error?.message ?? ''}`)
      process.exit(run.status || 1)
    }
  }
  console.log(`PASS project-startup-019: ${CASES.length}/${CASES.length} independent cases; each fixture cleaned by isolate.mjs`)
} else {
  await runChild(process.argv[2])
}

async function runChild(name) {
  assert.ok(CASES.includes(name), `unknown case ${name}`)
  const { store, mod, home, pkg } = await import('./isolate.mjs')
  const { workspace } = await import('./calibration-cases.mjs')
  const { createMemoryCore } = await mod('orbit/memory-core')
  const { registerMemoryFeatures } = await mod('index')
  const { attachCapture } = await mod('orbit/capture')
  const { PROJECT_FILE } = await mod('orbit/projects')
  const marker = PROJECT_FILE + '.enabled'
  const now = Date.now() - 60000
  const exists = (path) => fs.existsSync(path)
  const read = (path) => fs.readFileSync(path, 'utf8')

  function makeSession(id) {
    return { id, inheritedEventCount: 0, header: {
      version: 4, id, agentPreset: 'standard', isSeeded: false,
      cwd: workspace.syntheticPath, createdAt: now - 6 * 86400000,
    } }
  }
  const DESK = makeSession('startup-fixture-desktop')

  function makeHarness() {
    let send, ctxText
    const reg = new Map(), end = []
    const ctx = {
      on(name, fn) {
        if (name === 'agent/inbox/claimed') return
        assert.equal(name, 'session/event')
        send = fn
      },
      effect(fn) { const dispose = fn(); if (dispose) end.push(dispose); return dispose },
      tools: { register(t) { assert.ok(!reg.has(t.name)); reg.set(t.name, t); return () => reg.delete(t.name) } },
      systemPrompt: { context(c) { ctxText = c.text; return () => { ctxText = null } } },
    }
    const core = createMemoryCore(ctx, { memoryBudget: 1600 })
    registerMemoryFeatures(ctx, core)
    attachCapture(ctx, core)
    const call = (s, tool, args = {}) => reg.get(tool).execute(args, { agent: { session: s } })
    const project = async (s, args) => JSON.parse(await call(s, 'memory_project', args))
    function start(s, turn, text) {
      let seq = turn * 100
      const emit = (type, data) => send(s, { type, seq: seq++, time: Date.now() + seq, data })
      const user = (body) => emit('user/message', { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: body }] })
      const answer = () => emit('assistant/message', { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '已按核验后的状态处理。' }] }, usage: { inputTokens: 12, outputTokens: 4 } })
      emit('turn/start', { turn })
      user(text)
      return { text: () => ctxText({ session: s }), answer, end(kind = 'completed') { emit('turn/end', { turn, reason: { kind } }) } }
    }
    return { core, call, project, start, close() {
      end.reverse().forEach((fn) => fn())
      core.dispose()
      assert.equal(reg.size, 0)
    } }
  }

  function note(id, text, title) {
    return store.insertAtom({
      id, kind: 'knowledge', text, title, scope: 'self', createdAt: now - 30000, session: DESK.id,
      source: { origin: 'memory_note', sessionId: DESK.id, originVersion: 16, originScope: 'self' },
    })
  }

  const createPayload = (source = SOURCE, fields = { goal: GOAL, next: NEXT_OLD, constraint: CONSTRAINT }) => ({
    action: 'create', name: P_NAME, id: P_ID, aliases: [P_ALIAS], source, fields,
  })

  function ordinaryTurn(h, id, query = `继续${P_NAME}`) {
    const t = h.start(makeSession(id), 1, query)
    const text = t.text()
    t.answer()
    t.end()
    return text
  }

  function assertNoProjectTemps() {
    const prefix = basename(PROJECT_FILE) + '.'
    assert.deepEqual(fs.readdirSync(store.ROOT).filter((entry) => entry.startsWith(prefix) && entry.endsWith('.tmp')), [], 'no staged project temp remains')
  }

  // Only the two files this case intentionally removes may use this helper.
  // Re-check that the destination is still this child's own isolate fixture.
  function removeOwnedSynthetic(path) {
    assert.ok(path === PROJECT_FILE || path === marker, 'only named synthetic project artifacts may be removed')
    assert.equal(fs.realpathSync(home), home, 'isolate home identity')
    assert.equal(fs.realpathSync(join(home, 'memory-brain')), store.ROOT, 'isolate store root identity')
    assert.equal(fs.realpathSync(path), path, 'target resolves to itself, not an external/symlinked file')
    assert.equal(join(home, 'memory-brain', basename(path)), path, 'target is directly inside this isolate store root')
    const info = fs.lstatSync(path, { bigint: true })
    assert.equal(info.isFile(), true, 'target is an ordinary regular file')
    assert.equal(info.isSymbolicLink(), false)
    assert.equal(info.nlink, 1n, 'target has exactly one hard link')
    fs.unlinkSync(path)
    assert.equal(exists(path), false)
  }

  function fieldOf(view, key) {
    assert.equal(view.ok, true, `get view ok: ${JSON.stringify(view)}`)
    return view.fields.find((row) => row.key === key)?.text
  }

  const h = makeHarness()
  let extraHarness = null
  let observations = {}
  try {
    if (name === 'first-fsync-failure-then-create') {
      assert.ok(note(SOURCE, SOURCE_TEXT, '启动闸门合成依据'))
      assert.ok(store.saveNow())
      const original = fs.fsyncSync
      let calls = 0
      let response
      fs.fsyncSync = function (...args) {
        calls += 1
        if (calls === 1) throw Object.assign(new Error('synthetic-first-fsync-failure'), { code: 'EIO' })
        return Reflect.apply(original, fs, args)
      }
      try { response = await h.project(DESK, createPayload(SOURCE)) } finally { fs.fsyncSync = original }
      assert.ok(calls >= 1, 'the real staging fsync was reached')
      assert.equal(response.ok, false, `failed fsync must not report success: ${JSON.stringify(response)}`)
      observations.firstCode = response.code
      assert.equal(exists(PROJECT_FILE), false, 'first fsync failure leaves no catalog')
      assert.equal(exists(marker), false, 'first fsync failure leaves no enabled marker')
      assertNoProjectTemps()
      const ordinary = ordinaryTurn(h, 'startup-fsync-ordinary-recall')
      assert.ok(ordinary.includes('启动闸门合成依据'), `ordinary recent recall remains usable after failed first create: ${ordinary}`)
      const manual = await h.call(DESK, 'memory_recall', { query: GOAL })
      assert.ok(manual.includes(GOAL), `ordinary manual recall still reads the source: ${manual}`)
      assert.equal(exists(PROJECT_FILE), false)
      assert.equal(exists(marker), false)
      const retry = await h.project(DESK, createPayload(SOURCE))
      assert.equal(retry.ok, true, `retry after fault removal can create: ${JSON.stringify(retry)}`)
      assert.equal(retry.revision, 1)
      assert.equal(exists(PROJECT_FILE), true)
      assert.equal(exists(marker), true)
      assert.equal(read(marker), '1\n')
      const continuation = ordinaryTurn(h, 'startup-fsync-after-create')
      assert.ok(continuation.startsWith(`【项目接续 · ${P_NAME}】`), continuation)
      assert.ok(continuation.includes(GOAL) && continuation.includes(NEXT_OLD), continuation)
    } else if (name === 'source-recheck-failure-then-create') {
      assert.ok(note(SOURCE, SOURCE_TEXT, '启动闸门合成依据'))
      assert.ok(store.saveNow())
      const original = fs.fsyncSync
      let calls = 0
      let mutation = null
      let response
      fs.fsyncSync = function (...args) {
        const synced = Reflect.apply(original, fs, args)
        calls += 1
        if (calls === 1) {
          // Real optimistic store edit at the last instant between staging and
          // the source recheck.  The persisted digest now belongs to old text.
          mutation = store.updateAtom(SOURCE, { text: `${SOURCE_TEXT}\n补充：${CHANGED}。` })
        }
        return synced
      }
      try { response = await h.project(DESK, createPayload(SOURCE)) } finally { fs.fsyncSync = original }
      assert.ok(calls >= 1, 'the pre-commit source recheck was reached')
      assert.ok(mutation, 'source atom was actually edited')
      assert.equal(response.ok, false, `changed source must fail commit: ${JSON.stringify(response)}`)
      observations.recheckCode = response.code
      assert.equal(exists(PROJECT_FILE), false, 'failed source recheck leaves no catalog')
      assert.equal(exists(marker), false, 'failed source recheck does not opt in')
      assertNoProjectTemps()
      const ordinary = ordinaryTurn(h, 'startup-recheck-ordinary-recall')
      assert.ok(ordinary.includes('启动闸门合成依据'), `ordinary recent recall remains usable after failed source recheck: ${ordinary}`)
      const manual = await h.call(DESK, 'memory_recall', { query: CHANGED })
      assert.ok(manual.includes(CHANGED), `edited memory remains available to ordinary manual recall: ${manual}`)
      assert.equal(exists(marker), false)
      // Persist the edit, then make a fresh eligible source.  The edited old
      // atom is permanently ineligible for project references by contract.
      assert.ok(note(REPLACEMENT, SOURCE_TEXT, '启动闸门替代合成依据'))
      assert.ok(store.saveNow())
      assert.ok(store.getPersistedAtom(SOURCE)?.editedAt > 0)
      assert.ok(store.getPersistedAtom(REPLACEMENT))
      const retry = await h.project(DESK, createPayload(REPLACEMENT))
      assert.equal(retry.ok, true, `fault gone and fresh valid source can create: ${JSON.stringify(retry)}`)
      assert.equal(retry.revision, 1)
      assert.equal(exists(PROJECT_FILE), true)
      assert.equal(read(marker), '1\n')
      const continuation = ordinaryTurn(h, 'startup-recheck-after-create')
      assert.ok(continuation.startsWith(`【项目接续 · ${P_NAME}】`), continuation)
      assert.ok(continuation.includes(GOAL) && continuation.includes(NEXT_OLD), continuation)
    } else if (name === 'first-rename-after-marker-blocks') {
      assert.ok(note(SOURCE, SOURCE_TEXT, '启动闸门合成依据'))
      assert.ok(store.saveNow())
      const original = fs.renameSync
      let calls = 0
      let response
      fs.renameSync = function (...args) {
        calls += 1
        if (calls === 1) throw Object.assign(new Error('synthetic-first-rename-failure'), { code: 'EIO' })
        return Reflect.apply(original, fs, args)
      }
      try { response = await h.project(DESK, createPayload(SOURCE)) } finally { fs.renameSync = original }
      assert.ok(calls >= 1, 'real publication rename was reached')
      assert.equal(response.ok, false, `interrupted publication must not report success: ${JSON.stringify(response)}`)
      observations.renameCode = response.code
      assert.equal(exists(PROJECT_FILE), false, 'failed rename left no published catalog')
      assert.equal(exists(marker), true, 'durably written marker survives the interrupted publication')
      assert.equal(read(marker), '1\n', 'marker bytes are intact')
      assertNoProjectTemps()
      const list = await h.project(DESK, { action: 'list' })
      assert.equal(list.ok, false, `orphan marker blocks list: ${JSON.stringify(list)}`)
      assert.equal(typeof list.code, 'string')
      observations.listCode = list.code
      const ordinary = ordinaryTurn(h, 'startup-rename-orphan-recall')
      assert.equal(ordinary.includes(GOAL), false, 'no normal recall through one-sided catalog')
      assert.equal(ordinary.includes(NEXT_OLD), false)
      assert.equal(ordinary, '', 'automatic recall fails closed while marker-only')
      const retry = await h.project(DESK, createPayload(SOURCE))
      assert.equal(retry.ok, false, `retry after fault removal must be blocked, not bypass: ${JSON.stringify(retry)}`)
      observations.retryCode = retry.code
      assert.equal(exists(PROJECT_FILE), false, 'blocked retry never creates a replacement catalog')
      assert.equal(exists(marker), true)
      assert.equal(read(marker), '1\n', 'blocked retry never deletes or rewrites the marker')
      const get = await h.project(DESK, { action: 'get', id: P_ID })
      assert.equal(get.ok, false)
      assertNoProjectTemps()
    } else if (name === 'existing-update-failure-preserves-and-recovers') {
      assert.ok(note(SOURCE, SOURCE_TEXT, '启动闸门合成依据'))
      assert.ok(store.saveNow())
      const created = await h.project(DESK, createPayload(SOURCE))
      assert.equal(created.ok, true, JSON.stringify(created))
      assert.equal(created.revision, 1)
      const originalFile = read(PROJECT_FILE)
      const originalMarker = read(marker)
      const beforeText = ordinaryTurn(h, 'startup-existing-before-failure')
      assert.ok(beforeText.includes(NEXT_OLD) && beforeText.includes(GOAL), beforeText)
      assert.equal(fieldOf(await h.project(DESK, { action: 'get', id: P_ID }), 'next'), NEXT_OLD)

      // Existing catalog: an fsync failure must touch only staging, never the
      // already published bytes or the existing enabled marker.
      const originalFsync = fs.fsyncSync
      let fsyncCalls = 0
      let failedFsync
      fs.fsyncSync = function (...args) {
        fsyncCalls += 1
        if (fsyncCalls === 1) throw Object.assign(new Error('synthetic-update-fsync-failure'), { code: 'EIO' })
        return Reflect.apply(originalFsync, fs, args)
      }
      try {
        failedFsync = await h.project(DESK, { action: 'update', id: P_ID, revision: 1, source: SOURCE, fields: { next: NEXT_NEW } })
      } finally { fs.fsyncSync = originalFsync }
      assert.ok(fsyncCalls >= 1)
      assert.equal(failedFsync.ok, false, JSON.stringify(failedFsync))
      observations.updateFsyncCode = failedFsync.code
      assert.equal(read(PROJECT_FILE), originalFile, 'failed update fsync leaves published bytes byte-for-byte unchanged')
      assert.equal(read(marker), originalMarker, 'existing marker is untouched by failed fsync')
      assertNoProjectTemps()
      let view = await h.project(DESK, { action: 'get', id: P_ID })
      assert.equal(view.ok, true)
      assert.equal(view.revision, 1)
      assert.equal(fieldOf(view, 'next'), NEXT_OLD)
      const failedText = ordinaryTurn(h, 'startup-existing-after-fsync-failure')
      assert.ok(failedText.includes(NEXT_OLD) && !failedText.includes(NEXT_NEW), failedText)
      // Same key/revision, no lingering fault: normal update succeeds once.
      const updated = await h.project(DESK, { action: 'update', id: P_ID, revision: 1, source: SOURCE, fields: { next: NEXT_NEW } })
      assert.equal(updated.ok, true, JSON.stringify(updated))
      assert.equal(updated.revision, 2)
      const fileAt2 = read(PROJECT_FILE)
      assert.notEqual(fileAt2, originalFile)
      assert.equal(JSON.parse(fileAt2).cards[0].revision, 2)
      assert.equal(JSON.parse(fileAt2).cards[0].refs.find((r) => r.key === 'next').length, NEXT_NEW.length)
      assert.equal(fileAt2.includes(NEXT_NEW) || fileAt2.includes(NEXT_OLD), false, 'catalog keeps offsets/digests, never quote bodies')
      assert.equal(read(marker), originalMarker)
      view = await h.project(DESK, { action: 'get', id: P_ID })
      assert.equal(view.revision, 2)
      assert.equal(fieldOf(view, 'next'), NEXT_NEW)
      const recoveredText = ordinaryTurn(h, 'startup-existing-after-fsync-recovery')
      assert.ok(recoveredText.includes(NEXT_NEW) && !recoveredText.includes(NEXT_OLD), recoveredText)

      // A rename failure on an already published card also preserves precisely
      // the previous complete revision; clearing the fault permits the retry.
      const originalRename = fs.renameSync
      let renameCalls = 0
      let failedRename
      fs.renameSync = function (...args) {
        renameCalls += 1
        if (renameCalls === 1) throw Object.assign(new Error('synthetic-update-rename-failure'), { code: 'EIO' })
        return Reflect.apply(originalRename, fs, args)
      }
      try {
        failedRename = await h.project(DESK, { action: 'update', id: P_ID, revision: 2, source: SOURCE, fields: { next: NEXT_LATEST } })
      } finally { fs.renameSync = originalRename }
      assert.ok(renameCalls >= 1)
      assert.equal(failedRename.ok, false, JSON.stringify(failedRename))
      observations.updateRenameCode = failedRename.code
      assert.equal(read(PROJECT_FILE), fileAt2, 'failed update rename leaves prior published revision unchanged')
      assert.equal(read(marker), originalMarker)
      assertNoProjectTemps()
      view = await h.project(DESK, { action: 'get', id: P_ID })
      assert.equal(view.revision, 2)
      assert.equal(fieldOf(view, 'next'), NEXT_NEW)
      assert.ok(!fieldOf(view, 'next').includes(NEXT_LATEST))
      const afterRenameFailure = ordinaryTurn(h, 'startup-existing-after-rename-failure')
      assert.ok(afterRenameFailure.includes(NEXT_NEW) && !afterRenameFailure.includes(NEXT_LATEST), afterRenameFailure)
      const finalUpdate = await h.project(DESK, { action: 'update', id: P_ID, revision: 2, source: SOURCE, fields: { next: NEXT_LATEST } })
      assert.equal(finalUpdate.ok, true, JSON.stringify(finalUpdate))
      assert.equal(finalUpdate.revision, 3)
      const finalText = ordinaryTurn(h, 'startup-existing-final')
      assert.ok(finalText.includes(NEXT_LATEST) && !finalText.includes(NEXT_NEW), finalText)
      assert.equal(read(marker), originalMarker)
    } else if (name === 'revoked-then-file-loss-never-rebuilds') {
      assert.ok(note(SOURCE_A, SOURCE_A_TEXT, '启动闸门来源甲'))
      assert.ok(note(SOURCE_B, SOURCE_B_TEXT, '启动闸门来源乙'))
      assert.ok(store.saveNow())
      const created = await h.project(DESK, {
        action: 'create', name: P_NAME, id: P_ID, aliases: [P_ALIAS], source: SOURCE_A,
        fields: { goal: GOAL, pending: ONLY_A },
      })
      // next/constraint are quoted from B; a create carries one source.  Add
      // them in a second explicit edit so both live sources own their refs.
      let rev = created.revision
      assert.equal(created.ok, true, JSON.stringify(created))
      const withB = await h.project(DESK, { action: 'update', id: P_ID, revision: rev, source: SOURCE_B, fields: { next: NEXT_OLD, constraint: CONSTRAINT } })
      assert.equal(withB.ok, true, JSON.stringify(withB))
      rev = withB.revision
      const oldSnapshot = ordinaryTurn(h, 'startup-revoke-old-snapshot')
      assert.ok(oldSnapshot.includes(GOAL) && oldSnapshot.includes(ONLY_A) && oldSnapshot.includes(NEXT_OLD) && oldSnapshot.includes(CONSTRAINT), oldSnapshot)
      const revoked = await h.project(DESK, { action: 'revoke', id: P_ID, revision: rev, source: SOURCE_A })
      assert.equal(revoked.ok, true, JSON.stringify(revoked))
      rev = revoked.revision
      const afterRevoke = ordinaryTurn(h, 'startup-revoke-after')
      assert.equal(afterRevoke.includes(GOAL), false, `revoked goal must not continue: ${afterRevoke}`)
      assert.equal(afterRevoke.includes(ONLY_A), false)
      assert.ok(afterRevoke.includes(NEXT_OLD) && afterRevoke.includes(CONSTRAINT), `unrevoked source still works before loss: ${afterRevoke}`)
      const healthyBytes = read(PROJECT_FILE)
      assert.ok(healthyBytes.includes(SOURCE_A), 'retired source id stays in catalog metadata before file loss')
      const markerBefore = read(marker)
      // Simulate the main project file disappearing after the revocation was
      // durably recorded.  The marker is intentionally left intact.
      removeOwnedSynthetic(PROJECT_FILE)
      assert.equal(exists(PROJECT_FILE), false)
      assert.equal(read(marker), markerBefore)
      // New harness = no old in-memory assembled paragraph/frame can help.
      extraHarness = makeHarness()
      const list = await extraHarness.project(DESK, { action: 'list' })
      assert.equal(list.ok, false, `missing main file with marker blocks list: ${JSON.stringify(list)}`)
      assert.equal(typeof list.code, 'string')
      observations.missingFileCode = list.code
      const recreate = await extraHarness.project(DESK, { action: 'create', ...createPayload(SOURCE_B, { next: NEXT_OLD, constraint: CONSTRAINT }) })
      assert.equal(recreate.ok, false, `must not auto-rebuild or silently reinitialize: ${JSON.stringify(recreate)}`)
      const lostText = ordinaryTurn(extraHarness, 'startup-revoke-after-file-loss')
      assert.equal(lostText.includes(GOAL), false, 'old pre-revoke snapshot never returns')
      assert.equal(lostText.includes(ONLY_A), false)
      assert.equal(lostText.includes(NEXT_OLD), false, 'post-revoke card is not rebuilt from memory either')
      assert.equal(lostText.includes(CONSTRAINT), false)
      assert.equal(lostText, '', 'automatic recall fails closed after catalog loss')
      const manual = await extraHarness.call(DESK, 'memory_recall', { query: ONLY_A })
      assert.equal(manual.includes(ONLY_A), false, 'manual ordinary recall does not resurface revoked text')
      assert.equal(manual.includes(GOAL), false)
      assert.equal(manual.includes(CONSTRAINT), false)
      assert.equal(exists(PROJECT_FILE), false, 'no auto-restored or regenerated project file')
      assert.equal(exists(marker), true, 'the surviving marker is preserved as the stop witness')
      assert.equal(read(marker), markerBefore)
      const retryUpdate = await extraHarness.project(DESK, { action: 'revoke', id: P_ID, revision: rev, source: SOURCE_B })
      assert.equal(retryUpdate.ok, false)
      assert.equal(exists(PROJECT_FILE), false)
      assertNoProjectTemps()
    } else if (name === 'file-only-missing-marker-blocks') {
      assert.ok(note(SOURCE, SOURCE_TEXT, '启动闸门合成依据'))
      assert.ok(store.saveNow())
      const created = await h.project(DESK, createPayload(SOURCE))
      assert.equal(created.ok, true, JSON.stringify(created))
      const fileBefore = read(PROJECT_FILE)
      const markerBefore = read(marker)
      // Simulate partial restore: only the catalog survived, opt-in witness lost.
      removeOwnedSynthetic(marker)
      assert.equal(exists(marker), false)
      const list = await h.project(DESK, { action: 'list' })
      assert.equal(list.ok, false, `catalog without marker fails closed: ${JSON.stringify(list)}`)
      assert.equal(typeof list.code, 'string')
      observations.markerMissingCode = list.code
      const ordinary = ordinaryTurn(h, 'startup-marker-missing-recall')
      assert.equal(ordinary, '', 'ordinary auto recall is blocked when only the catalog survives')
      const manual = await h.call(DESK, 'memory_recall', { query: P_NAME })
      assert.equal(manual.includes(GOAL), false)
      assert.equal(manual.includes(NEXT_OLD), false)
      const retry = await h.project(DESK, createPayload(SOURCE))
      assert.equal(retry.ok, false, `missing marker is not silently recreated: ${JSON.stringify(retry)}`)
      assert.equal(exists(marker), false, 'failed retry did not create the missing witness')
      assert.equal(read(PROJECT_FILE), fileBefore, 'surviving catalog bytes are preserved untouched')
      assertNoProjectTemps()
    } else if (['orphan-newer-head','orphan-newer-intent','empty-paired-catalog'].includes(name)) {
      assert.ok(note(SOURCE, SOURCE_TEXT, P_NAME))
      assert.ok(store.saveNow())
      const files = name === 'empty-paired-catalog'
        ? [[PROJECT_FILE, '{"schema":1,"cards":[]}'], [marker, '1\n']]
        : [[join(store.ROOT, 'project-control.v2.head' + (name === 'orphan-newer-intent' ? '.pending' : '')), 'unrecognized-control']]
      for (const [file, bytes] of files) fs.writeFileSync(file, bytes, { flag: 'wx' })
      assert.equal((await h.project(DESK, {action:'list'})).ok, false)
      assert.equal((await h.project(DESK, createPayload())).ok, false)
      assert.equal(ordinaryTurn(h, 'partial-' + name, '早上好'), '')
      assert.equal(ordinaryTurn(h, 'partial-named-' + name), '')
      const manual = await h.call(DESK, 'memory_recall', { query: P_NAME })
      assert.ok(!manual.includes(P_NAME) && !manual.includes(GOAL))
      for (const [file, bytes] of files) assert.equal(read(file), bytes)
      assert.equal(exists(PROJECT_FILE), name === 'empty-paired-catalog')
      assert.equal(exists(marker), name === 'empty-paired-catalog')
      assertNoProjectTemps()
    } else {
      assert.fail(`unhandled case ${name}`)
    }
    console.log(`PASS ${name} ${JSON.stringify(observations)}`)
  } finally {
    try { extraHarness?.close() } finally { h.close() }
  }
}
