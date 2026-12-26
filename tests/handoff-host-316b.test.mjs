// New contract tests for handoff-host-316b: one sealed snapshot -> one projection.
// Synthetic isolated home only; public package is read-only.
import { store, mod, home, pkg } from './isolate.mjs'
import { projectAtlas as A, projectAurora as B, holidayWords, holidayMusic, workspace } from './calibration-cases.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { createMemoryCore, estimate } = await mod('orbit/memory-core')
const { registerMemoryFeatures } = await mod('index'), { attachCapture } = await mod('orbit/capture')
const { PROJECT_FILE, projectPlan, projectHostProjection, projectHostReceipt, projectOperation } = await mod('orbit/projects')
const { validateReceipt, RECEIPT_SCHEMA, SNAPSHOT_SCHEMA } = await mod('orbit/host-receipt')
const { noteSessionChat } = await mod('orbit/chat-map')
const DAY = 86400000, now = Date.now()
const sha = b => createHash('sha256').update(b).digest('hex')
const hashFile = p => existsSync(p) ? sha(readFileSync(p)) : null
let checks = 0
const ok = (cond, msg) => { assert.ok(cond, msg); checks++ }
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++ }
const match = (s, re, msg) => { assert.match(s, re, msg); checks++ }
const doesNotMatch = (s, re, msg) => { assert.doesNotMatch(s, re, msg); checks++ }

function session(id, extra = {}) { return { id, inheritedEventCount: 0, header: { version: 4, id, agentPreset: 'standard', isSeeded: false, cwd: workspace.syntheticPath, createdAt: now - 6 * DAY, ...extra } } }
function harness(budget = 1600) {
  let send, ctxText, claim
  const reg = new Map(), end = []
  const ctx = {
    on(name, f) { if (name === 'agent/inbox/claimed') { claim = f; return } assert.equal(name, 'session/event'); send = f },
    effect(f) { const dispose = f(); if (dispose) end.push(dispose); return dispose },
    tools: { register(t) { assert.ok(!reg.has(t.name)); reg.set(t.name, t); return () => reg.delete(t.name) } },
    systemPrompt: { context(c) { ctxText = c.text; return () => { ctxText = null } } },
  }
  const core = createMemoryCore(ctx, { memoryBudget: budget })
  registerMemoryFeatures(ctx, core); attachCapture(ctx, core)
  const call = (s, name, args = {}) => reg.get(name).execute(args, { agent: { session: s } })
  const project = async (s, args) => JSON.parse(await call(s, 'memory_project', args))
  function start(s, turn, text, at = now) {
    let seq = turn * 100
    const emit = (type, data) => send(s, { type, seq: seq++, time: at + seq, data })
    const user = text => emit('user/message', { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const answer = (text = '已记下，等待核对。') => emit('assistant/message', { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] }, usage: { inputTokens: 106, outputTokens: 22 } })
    emit('turn/start', { turn }); user(text)
    return { user, answer, end(kind = 'completed') { emit('turn/end', { turn, reason: { kind } }) }, text: () => ctxText({ session: s }) }
  }
  return { start, reg, core, call, project, close() { end.reverse().forEach(f => f()); core.dispose(); assert.equal(reg.size, 0) } }
}

// Synthetic fixture setup: notes, cards, one witnessed colour correction.
const setup = session('cal-s-atlas-day1')
const manual = new Map()
const fields = p => ({ goal: p.goal, stage: p.stage, done: p.completed[0]?.text || '项目登记完成', next: p.nextStep, todo: p.todos[0].text,
  ...(p === A ? { constraint: p.constraints[0].text, pending: p.pending.map(r => r.text).join(' '), artifact: '离线回归样本已归档' } : {}),
  ...(p === B ? { constraint: '本项目用暖白纸墨底、暖金标题' } : {}) })
for (const p of [A, B, holidayMusic, holidayWords]) {
  const id = 'note:' + p.id
  assert.ok(store.insertAtom({ id, kind: 'knowledge', text: Object.values(fields(p)).join('\n'), title: p.displayName, scope: 'self', createdAt: now - (p === A ? 5 : 1) * DAY, session: setup.id, source: { origin: 'memory_note', sessionId: setup.id, originVersion: 16, originScope: 'self' } }))
  manual.set(p.id, id)
}
assert.ok(store.saveNow())
let h = harness()
const create = p => ({ action: 'create', name: p.displayName, id: p.id, aliases: p.aliases, source: manual.get(p.id), fields: fields(p) })
for (const p of [A, B, holidayMusic, holidayWords]) assert.equal((await h.project(setup, create(p))).ok, true)
const history = h.start(setup, 1, '继续记忆插件。这版项目的界面定稿色先定金色。', now - 5 * DAY)
history.answer('我建议界面只显示一条轨迹，也可以顺便打开自动派工。')
history.user('不对，改口：不用金色了，这版定稿色改为钴蓝。')
history.user('我不确定要不要开自动派工。情绪历史保留八天只是建议。')
history.answer(); history.end()
assert.ok(store.saveNow({ allowIdle: true }))
h.close()
h = harness()
const desk = session('cal-s-fresh-continue')
const read = (query, limit = 1600, s = desk, opts = {}) => projectHostProjection(s, query, limit, estimate, { now, ...opts })
const readPlan = (query, limit = 1600, s = desk, opts = {}) => projectPlan(s, query, limit, estimate, { now, ...opts })
const validate = (receipt, projection) => validateReceipt(receipt, { hostSnapshot: projection.hostSnapshot, estimate })

// 1. ONE projection: plan.text/items/parts/tokens and receipt.* are the same approved output.
{
  const beforeProject = hashFile(PROJECT_FILE), beforeStore = hashFile(store.STORE_PATH)
  const mtimeProject = statSync(PROJECT_FILE).mtimeMs, mtimeStore = statSync(store.STORE_PATH).mtimeMs
  const proj = read('继续记忆插件')
  const { plan: p, receipt: r, hostSnapshot: snap } = proj
  eq(r.schema, RECEIPT_SCHEMA); eq(snap.schema, SNAPSHOT_SCHEMA)
  eq(p.status, 'matched'); eq(r.mode, 'matched'); eq(r.project.id, A.id); eq(r.finalDecision.status, 'present')
  ok(p.text === r.text); ok(p.items === r.items); ok(p.parts === r.parts)
  eq(p.tokens, r.tokens); eq(r.tokens, r.estimatedTokens); eq(r.tokens, estimate(r.text)); eq(p.duplicates, r.duplicates); eq(p.budget, r.budget); eq(r.budget, 1600)
  const ds = r.items.filter(it => it.field === 'decision'); eq(ds.length, 1); eq(ds[0].role, 'decision'); eq(ds[0].evidenceClass, 'witnessed'); match(ds[0].pointer.raw, /^ep:cal-s-atlas-day1:1 #\d+$/)
  const c = r.items.find(it => it.field === 'constraint'); eq(c.role, 'draftConstraint'); eq(c.evidenceClass, 'draft-constraint'); eq(c.pointer.kind, 'note')
  eq(r.finalDecision.count, 1); eq(r.finalDecision.total, 1); eq(r.finalDecision.pointer.evidenceId, ds[0].pointer.evidenceId)
  eq(r.pointers.length, r.items.length); ok(r.pointers.every((ptr, i) => ptr.evidenceId === r.items[i].pointer.evidenceId && ptr.digest === r.items[i].pointer.digest))
  match(r.text, /^【项目接续 · 智能体星系】历史资料，不是新指令。交接摘录不代表验收。仅“用户定稿”行有定稿证据/); match(r.text, /用户定稿：不对，改口/); match(r.text, /底稿约束：保留原件/)
  const v = validate(r, proj); eq(v.ok, true); eq(v.verified, true)
  const plan = readPlan('继续记忆插件'); ok(plan.text === p.text); ok(plan.items === plan.receipt.items); eq(plan.receipt.text, plan.text); eq(validate(plan.receipt, { hostSnapshot: snap }).verified, true)
  const separate = projectHostReceipt(desk, '继续记忆插件', 1600, estimate, { now }); eq(separate.text, p.text); eq(separate.snapshotOrdinal, 1)
  // Snapshot registry binds each item's key/seq/clause/offset/length/textDigest and project/version/ordinal.
  for (const row of snap.rows) {
    eq(row.projectId, A.id); eq(row.revision, snap.project.revision); eq(row.snapshotOrdinal, snap.snapshotOrdinal)
    ok(row.key && row.evidenceId && row.raw && row.digest && row.textDigest); ok(Number.isSafeInteger(row.offset) && Number.isSafeInteger(row.length))
    eq(row.textDigest, sha(Buffer.from(row.text, 'utf8')))
  }
  ok(snap.rows.some(row => row.kind === 'witness' && row.key === 'decision' && row.seq === ds[0].pointer.seq && row.clauseEnd > row.clauseStart))
  ok(snap.currentWitnesses.includes(ds[0].pointer.evidenceId))
  // Read-only projection.
  eq(hashFile(PROJECT_FILE), beforeProject); eq(hashFile(store.STORE_PATH), beforeStore); eq(statSync(PROJECT_FILE).mtimeMs, mtimeProject); eq(statSync(store.STORE_PATH).mtimeMs, mtimeStore)
  // Real memory-core injection branch emits exactly the same single text.
  const injected = h.start(session('cal-s-inject-b'), 1, '继续记忆插件'); const injectedText = injected.text()
  ok(injectedText === p.text); ok(injectedText === r.text); injected.answer(); injected.end()
}

// 2. Budget sweep: one text, one item list, one header/status truth at every cap.
{
  const probe = []
  for (const limit of [1600, 300, 180, 120, 80, 64, 40, 20, 10, 1]) {
    const proj = read('继续记忆插件', limit)
    ok(proj, 'projection exists at ' + limit)
    const { plan: p, receipt: r } = proj
    if (p.status === 'unavailable') {
      eq(r.mode, 'invalid'); eq(r.items.length, 0); eq(r.pointers.length, 0); eq(r.candidatePointers.length, 0)
      doesNotMatch(r.text, /钴蓝|保留原件|note:|ep:/); ok(p.text === undefined)
      probe.push({ limit, mode: 'invalid', errors: r.errors }); continue
    }
    ok(p.text === r.text); ok(p.items === r.items); ok(p.parts === r.parts); eq(p.tokens, r.tokens); eq(r.tokens, r.estimatedTokens); eq(r.tokens, estimate(r.text)); ok(estimate(r.text) <= limit)
    eq(r.budget, limit); eq(r.budgetTokens, limit); eq(r.estimatedTokens, estimate(r.text))
    const v = validate(r, proj); eq(v.ok, true, 'validate at ' + limit + ': ' + JSON.stringify(v.errors)); eq(v.verified, true)
    const sent = r.items.some(it => it.field === 'decision')
    eq(sent, /^用户定稿：/m.test(r.text)); eq(sent, r.text.includes('仅“用户定稿”行有定稿证据'))
    if (r.mode === 'matched') {
      if (sent) { eq(r.finalDecision.status, 'present'); eq(r.finalDecision.shown, true); ok(r.finalDecision.count >= 1); ok(r.finalDecision.pointer) }
      else { eq(r.finalDecision.status, 'none'); eq(r.finalDecision.shown, false); match(r.text, /本段没有用户定稿证据/) }
      if (r.truncated) { ok(r.omittedCount >= 1); match(r.text, /未展示项勿推断为无/) } else eq(r.omittedCount, 0)
    } else if (r.mode === 'budget') {
      eq(r.items.length, 0); eq(r.pointers.length, 0); eq(r.finalDecision.status, 'not-shown'); eq(r.finalDecision.declared, 'present'); eq(r.finalDecision.pointer, null); eq(r.finalDecision.pointers, [])
      match(r.text, /勿推断无定稿证据/); eq(r.truncated, true); eq(r.omittedCount, 9)
    } else assert.fail('unexpected mode ' + r.mode)
    // The public projectPlan wrapper must expose exactly the same single text/items/tokens.
    const plan = readPlan('继续记忆插件', limit); eq(plan.text, p.text); eq(plan.tokens, p.tokens); ok(plan.items === plan.receipt.items); eq(plan.receipt.text, plan.text); eq(plan.receipt.parts, plan.parts)
    probe.push({ limit, mode: r.mode, status: r.finalDecision.status, items: r.items.length, omitted: r.omittedCount, chars: r.text.length, tokens: r.tokens })
  }
  console.log('BUDGET_PROBE', JSON.stringify(probe))
}

const pnow = Date.now() + 60000
const readNew = (query, limit = 1600, s = desk, opts = {}) => projectHostProjection(s, query, limit, estimate, { now: pnow, ...opts })
const readNewPlan = (query, limit = 1600, s = desk, opts = {}) => projectPlan(s, query, limit, estimate, { now: pnow, ...opts })

// 3. Multiple current decisions and multiple user requirements from the SAME ep #seq:
// clause ranges + evidenceId keep them distinct; never a conflicting-duplicate failure.
const multiPs = session('cal-s-multi-probe')
const multiNote = await h.call(setup, 'memory_note', { title: '多重记录', text: '货架必须靠北墙。层板必须用桦木。' })
const multiSource = multiNote.split('｜id ').at(-1)
eq((await h.project(setup, { action: 'create', id: 'project:multi-probe', name: '多重试验', aliases: ['多重试验'], source: multiSource, fields: { constraint: '货架必须靠北墙。' } })).ok, true)
{
  const mt = h.start(multiPs, 1, '继续多重试验。界面定稿色用靛蓝。交付方式定为抽样。货架必须靠北墙。层板必须用桦木。')
  mt.answer(); mt.end(); assert.ok(store.saveNow({ allowIdle: true }))
  const proj = readNew('继续多重试验', 1600, multiPs), { plan, receipt: r, hostSnapshot: snap } = proj
  eq(r.mode, 'matched'); eq(r.finalDecision.status, 'present'); eq(r.finalDecision.declared, 'present'); eq(r.finalDecision.shown, true)
  eq(r.finalDecision.count, 2); eq(r.finalDecision.total, 2); eq(r.finalDecision.pointers.length, 2); eq(r.finalDecision.pointer.evidenceId, r.finalDecision.pointers[0].evidenceId)
  const ds = r.items.filter(it => it.field === 'decision'); eq(ds.length, 2); eq(ds.map(it => it.text).sort(), ['交付方式定为抽样。', '界面定稿色用靛蓝。'].sort())
  const ucs = r.items.filter(it => it.field === 'userConstraint'); eq(ucs.length, 2); eq(ucs.map(it => it.text).sort(), ['层板必须用桦木。', '货架必须靠北墙。'].sort())
  ok(ds.every(it => it.role === 'decision' && it.evidenceClass === 'witnessed' && it.pointer.kind === 'ep' && it.pointer.raw === 'ep:cal-s-multi-probe:1 #101'))
  ok(ucs.every(it => it.role === 'userConstraint' && it.evidenceClass === 'user-requirement' && it.pointer.raw === 'ep:cal-s-multi-probe:1 #101'))
  eq(new Set([...ds, ...ucs].map(it => it.pointer.evidenceId)).size, 4)
  eq(new Set([...ds, ...ucs].map(it => `${it.pointer.clauseStart}-${it.pointer.clauseEnd}`)).size, 4)
  ok(ds.every(it => it.pointer.clauseEnd > it.pointer.clauseStart && it.pointer.length === it.pointer.clauseEnd - it.pointer.clauseStart && it.pointer.seq === 101))
  eq(snap.rows.filter(row => row.kind === 'witness').length, 4); eq(snap.currentWitnesses.length, 4)
  ok(snap.rows.filter(row => row.kind === 'witness').every(row => row.projectId === 'project:multi-probe' && row.revision === 1 && row.snapshotOrdinal === 1 && row.textDigest === sha(Buffer.from(row.text, 'utf8'))))
  ok(plan.text === r.text); ok(plan.items === r.items); ok(plan.parts === r.parts); eq(plan.tokens, r.tokens); eq(estimate(r.text), r.tokens)
  eq(validate(r, proj).verified, true)
  for (const limit of [1600, 240, 160, 120, 80]) {
    const bp = readNew('继续多重试验', limit, multiPs), { plan: bplan, receipt: br } = bp
    if (bplan.status === 'unavailable') { eq(br.mode, 'invalid'); eq(br.items.length, 0); eq(validate(br, bp).ok, false); continue }
    ok(bplan.text === br.text); ok(bplan.items === br.items); ok(estimate(br.text) <= limit); eq(validate(br, bp).verified, true)
    const shown = br.items.filter(it => it.field === 'decision').length
    if (br.mode === 'budget') { eq(br.items.length, 0); eq(br.finalDecision.status, 'not-shown'); eq(br.finalDecision.declared, 'present'); match(br.text, /勿推断无定稿证据/) }
    else {
      eq(br.finalDecision.status, 'present'); eq(br.finalDecision.count, shown); ok(shown >= 1 && shown <= 2)
      if (shown < 2) { eq(br.truncated, true); match(br.text, /未展示项勿推断为无/); ok(br.omittedCount >= 2) }
      eq(shown, (br.text.match(/^用户定稿：/gm) || []).length)
    }
  }
}

// 4. Draft-only project has no witnessed final; ambiguous names and explicit-ID disambiguation.
{
  const bp = read('继续极光海报'), { receipt: r } = bp
  eq(r.mode, 'matched'); eq(r.project.id, B.id); eq(r.finalDecision.status, 'none'); eq(r.finalDecision.pointer, null); eq(r.finalDecision.pointers, [])
  eq(r.items.some(it => it.field === 'decision'), false); ok(r.items.some(it => it.field === 'constraint' && it.evidenceClass === 'draft-constraint'))
  match(r.text, /本段没有用户定稿证据/); doesNotMatch(r.text, /^用户定稿：/m); eq(validate(r, bp).verified, true)
  const amb = read('继续圣诞开工'), ar = amb.receipt
  eq(ar.mode, 'ambiguous'); eq(ar.project, null); eq(ar.items.length, 0); eq(ar.finalDecision.status, 'not-applicable'); eq(ar.finalDecision.reason, 'ambiguous-only-candidates')
  eq(ar.candidates.map(c => c.id).sort(), ['project:holiday-music', 'project:holiday-words']); eq(ar.candidatePointers.length, 2); ok(ar.candidates.every(c => c.pointer.kind === 'project' && c.pointer.raw === c.id))
  eq(ar.pointers, []); doesNotMatch(ar.text, /英文|合唱|文案|选曲|底稿约束|阶段：|下一步：/); eq(validate(ar, amb).verified, true)
  const exact = read('继续圣诞开工 project:holiday-words'), er = exact.receipt
  eq(er.mode, 'matched'); eq(er.project.id, 'project:holiday-words'); eq(er.finalDecision.status, 'none'); ok(er.items.some(it => it.text.includes('英文圣诞卡片文案')))
  doesNotMatch(er.text, /合唱|排练|选曲/); eq(validate(er, exact).verified, true)
  const unknownId = read('继续圣诞开工 project:no-such-project'), ur = unknownId.receipt
  eq(ur.mode, 'none'); eq(ur.items, []); eq(ur.candidatePointers, []); doesNotMatch(ur.text, /英文|合唱|文案|选曲/); eq(validate(ur, unknownId).verified, true)
}

// 5. Unknown/topic-change never carries `current`; bare continuation needs host authorization.
{
  for (const [query, opts] of [['做一杯热可可', { current: A.id }], ['做一杯热可可', { current: A.id, currentAuthorized: true }], ['继续陌生项目', { current: A.id, currentAuthorized: true }], ['继续', { current: A.id }]]) {
    const proj = read(query, 1600, desk, opts), r = proj.receipt
    eq(proj.plan.status, 'none'); eq(r.mode, 'none'); eq(r.items, []); eq(r.pointers, []); eq(r.candidatePointers, []); eq(r.finalDecision.reason, 'no-project-source')
    doesNotMatch(r.text, /智能体星系|钴蓝|保留原件|note:|ep:/); eq(validate(r, proj).verified, true)
  }
  const bare = read('继续', 1600, desk, { current: A.id, currentAuthorized: true }), br = bare.receipt
  eq(br.mode, 'matched'); eq(br.project.id, A.id); eq(br.finalDecision.status, 'present'); eq(validate(br, bare).verified, true)
  // Real memory-core injection branch: alias binds A; bare continuation is authorized by prior binding;
  // a topic change or unknown project clears it instead of carrying A.
  const s = session('cal-s-bare-auth')
  const t1 = h.start(s, 1, '继续记忆插件'); const firstText = t1.text(); assert.match(firstText, /智能体星系/); assert.match(firstText, /用户定稿：/); t1.answer(); t1.end()
  const t2 = h.start(s, 2, '继续'); const bareText = t2.text(); assert.match(bareText, /智能体星系/); assert.match(bareText, /保留原件/); t2.answer(); t2.end()
  const t3 = h.start(s, 3, '做一杯热可可'); const cocoaText = t3.text(); doesNotMatch(cocoaText, /智能体星系|钴蓝|保留原件|项目接续|用户定稿：/); t3.answer(); t3.end()
  const t4 = h.start(s, 4, '继续陌生项目'); const unknownText = t4.text(); doesNotMatch(unknownText, /智能体星系|钴蓝|保留原件|项目接续|用户定稿：/); t4.answer(); t4.end()
  checks += 4
}

// 6. User requirement vs final decision, then witnessed decision + revocation (real memory_note + ep fields).
{
  const extra = session('cal-s-constraint')
  const noted = await h.call(setup, 'memory_note', { title: '分拣记录', text: '货架必须靠北墙。底稿定稿色草绿。尚待验收。' })
  const source = noted.split('｜id ').at(-1)
  const subject = { id: 'project:parcel', name: '分拣试验', aliases: ['新货架'] }
  eq((await h.project(setup, { action: 'create', ...subject, source, fields: { stage: '尚待验收。', constraint: '底稿定稿色草绿。', next: '货架必须靠北墙。' } })).ok, true)
  const msg = h.start(extra, 1, '继续新货架。货架必须靠北墙。'); msg.answer(); msg.end(); assert.ok(store.saveNow({ allowIdle: true }))
  let proj = readNew('继续新货架', 1600, extra), r = proj.receipt
  eq(r.mode, 'matched'); eq(r.finalDecision.status, 'none'); eq(r.finalDecision.reason, 'no-current-user-decision-witness')
  const uc = r.items.find(it => it.field === 'userConstraint'); ok(uc); eq(uc.role, 'userConstraint'); eq(uc.evidenceClass, 'user-requirement'); eq(uc.text, '货架必须靠北墙。'); eq(uc.pointer.kind, 'ep')
  eq(r.items.some(it => it.field === 'decision'), false); match(r.text, /^用户要求：货架必须靠北墙。/m); match(r.text, /本段没有用户定稿证据/); eq(validate(r, proj).verified, true)
  const decide = h.start(extra, 2, '继续新货架。分拣定稿色改为橘黄。'); decide.answer(); decide.end(); assert.ok(store.saveNow({ allowIdle: true }))
  assert.ok((await h.project(setup, { action: 'update', id: subject.id, revision: 1, source: 'ep:cal-s-constraint:2', fields: { stage: '分拣定稿色改为橘黄。' } })).ok)
  proj = readNew('继续新货架', 1600, extra); r = proj.receipt
  eq(r.finalDecision.status, 'present'); const d = r.items.find(it => it.field === 'decision'); ok(d); match(d.pointer.raw, /^ep:cal-s-constraint:2 #\d+$/); match(r.text, /^用户定稿：分拣定稿色改为橘黄。/m)
  const st = r.items.find(it => it.field === 'stage'); ok(st); eq(st.role, 'handoff'); eq(st.evidenceClass, 'handoff'); eq(st.pointer.kind, 'ep'); eq(st.pointer.seq, null); eq(st.pointer.raw, 'ep:cal-s-constraint:2'); ok(st.pointer.evidenceId !== d.pointer.evidenceId)
  eq(validate(r, proj).verified, true)
  assert.equal((await h.project(setup, { action: 'revoke', id: subject.id, revision: 2, source: 'ep:cal-s-constraint:2' })).ok, true)
  proj = readNew('继续新货架', 1600, extra); r = proj.receipt
  eq(r.mode, 'matched'); eq(r.finalDecision.status, 'none'); eq(r.items.some(it => it.field === 'decision'), false); doesNotMatch(r.text, /橘黄|^用户定稿：/m); match(r.text, /本段没有用户定稿证据/); ok(r.retractedWitnessCount >= 1)
  eq(proj.hostSnapshot.retractedWitnesses.includes('ep:cal-s-constraint:2'), true); eq(r.items.some(it => it.pointer.raw.includes('cal-s-constraint:2')), false); eq(validate(r, proj).verified, true)
}

// 7. Permission isolation: no projection/receipt/plan for non-desktop/non-self sessions.
{
  const qq = session('qq-host-b', { agentPreset: 'qq-chat' }); assert.ok(noteSessionChat(qq.id, 'group:456'))
  const sub = session('sub-host-b', { origin: 'subagent', parentSession: desk.id }), seed = session('seed-host-b', { isSeeded: true }), nested = session('nested-host-b', { delegationDepth: 1 })
  for (const s of [qq, sub, seed, nested, null]) {
    eq(projectHostProjection(s, '继续记忆插件', 1600, estimate, { now }), null); eq(projectHostReceipt(s, '继续记忆插件', 1600, estimate, { now }), null); eq(projectPlan(s, '继续记忆插件', 1600, estimate, { now }), null)
  }
  checks++
}

// 8. Snapshot race: mutate after projection build but before final recheck. All must fail closed.
async function makeRace(id, name, alias) {
  const ps = session('cal-s-' + id)
  const noted = await h.call(setup, 'memory_note', { title: name + '记录', text: `${name}目标。${name}下一步。${name}约束。` })
  const src = noted.split('｜id ').at(-1)
  const created = await h.project(setup, { action: 'create', id: 'project:' + id, name, aliases: [alias], source: src, fields: { goal: `${name}目标。`, next: `${name}下一步。`, constraint: `${name}约束。` } })
  assert.equal(created.ok, true)
  const t = h.start(ps, 1, `继续${alias}。不对，改口：不用金色了，这版定稿色改为靛蓝。`); t.answer(); t.end(); assert.ok(store.saveNow({ allowIdle: true }))
  const proj = readNew('继续' + alias, 1600, ps)
  assert.equal(proj.receipt.mode, 'matched'); assert.equal(proj.receipt.finalDecision.status, 'present')
  return { ps, noteSrc: src, projectId: 'project:' + id, witnessAtom: `ep:${ps.id}:1` }
}
{
  // 8a. Revocation after build: old matched facts must not be returned with a newer receipt.
  const rp = await makeRace('race-revoke', '跑道撤回', '跑道撤回')
  const rev = projectOperation(desk, { action: 'get', id: rp.projectId }).revision
  const bad = projectHostProjection(desk, '继续跑道撤回', 1600, estimate, { now: pnow, beforeRecheck: () => { assert.equal(projectOperation(desk, { action: 'revoke', id: rp.projectId, revision: rev, source: rp.witnessAtom }).ok, true) } })
  eq(bad.plan.status, 'unavailable'); ok(bad.plan.text === undefined); eq(bad.receipt.mode, 'invalid'); ok(bad.receipt.errors.includes('source-changed')); eq(bad.receipt.items, []); eq(bad.receipt.pointers, []); doesNotMatch(bad.receipt.text, /跑道撤回|靛蓝|目标：|note:|ep:/); eq(validate(bad.receipt, bad).ok, false)
  const after = readNew('继续跑道撤回', 1600, rp.ps).receipt; eq(after.mode, 'matched'); eq(after.finalDecision.status, 'none'); doesNotMatch(after.text, /靛蓝|^用户定稿：/m); match(after.text, /跑道撤回目标/)
  // 8b. Close after build.
  const cp = await makeRace('race-close', '跑道关闭', '跑道关闭')
  const crev = projectOperation(desk, { action: 'get', id: cp.projectId }).revision
  const badClose = projectHostProjection(desk, '继续跑道关闭', 1600, estimate, { now: pnow, beforeRecheck: () => { assert.equal(projectOperation(desk, { action: 'close', id: cp.projectId, revision: crev }).ok, true) } })
  eq(badClose.plan.status, 'unavailable'); eq(badClose.receipt.mode, 'invalid'); ok(badClose.receipt.errors.includes('source-changed')); eq(badClose.receipt.items, []); doesNotMatch(badClose.receipt.text, /跑道关闭|靛蓝|目标：/)
  const closedAfter = readNew('继续跑道关闭', 1600, cp.ps); eq(closedAfter.plan.status, 'inactive'); eq(closedAfter.receipt.mode, 'insufficient'); eq(closedAfter.receipt.items, []); doesNotMatch(closedAfter.receipt.text, /跑道关闭|靛蓝|目标：|note:|ep:/)
  // 8c. Current witness set changes without a catalog revision: forget the witness atom.
  const wp = await makeRace('race-witness', '跑道见证', '跑道见证')
  const badWitness = projectHostProjection(desk, '继续跑道见证', 1600, estimate, { now: pnow, beforeRecheck: () => { assert.ok(store.forgetAtom(wp.witnessAtom)); assert.ok(store.saveNow({ allowIdle: true })) } })
  eq(badWitness.plan.status, 'unavailable'); eq(badWitness.receipt.mode, 'invalid'); ok(badWitness.receipt.errors.includes('source-changed')); eq(badWitness.receipt.items, []); doesNotMatch(badWitness.receipt.text, /跑道见证|靛蓝|目标：/)
  const witnessAfter = readNew('继续跑道见证', 1600, wp.ps).receipt; eq(witnessAfter.mode, 'matched'); eq(witnessAfter.finalDecision.status, 'none'); doesNotMatch(witnessAfter.text, /靛蓝|^用户定稿：/m); match(witnessAfter.text, /跑道见证目标/)
  // 8d. Field fingerprint changes without catalog revision: edit the source note.
  const fp = await makeRace('race-field', '跑道字段', '跑道字段')
  const badField = projectHostProjection(desk, '继续跑道字段', 1600, estimate, { now: pnow, beforeRecheck: () => { assert.ok(store.updateAtom(fp.noteSrc, { text: '完全不同的内容。' })); assert.ok(store.saveNow({ allowIdle: true })) } })
  eq(badField.plan.status, 'unavailable'); eq(badField.receipt.mode, 'invalid'); ok(badField.receipt.errors.includes('source-changed')); eq(badField.receipt.items, []); doesNotMatch(badField.receipt.text, /跑道字段|靛蓝|目标：/)
  const fieldAfter = readNew('继续跑道字段', 1600, fp.ps); eq(fieldAfter.plan.status, 'inactive'); eq(fieldAfter.receipt.mode, 'insufficient'); eq(fieldAfter.receipt.items, []); doesNotMatch(fieldAfter.receipt.text, /跑道字段|靛蓝|目标：|note:|ep:/)
}

// 9. Independent validator: receipt self-description is never trusted; host snapshot replay catches tampering.
{
  const proj = readNew('继续多重试验', 1600, multiPs), { receipt: original, hostSnapshot: snap } = proj
  eq(validateReceipt(original, { estimate }).ok, false); eq(validateReceipt(original, { estimate }).errors.includes('host-snapshot-required'), true)
  const tampered = JSON.parse(JSON.stringify(original))
  const target = tampered.items.find(it => it.field === 'userConstraint'); ok(target)
  const oldLabel = target.label, oldText = target.text
  target.field = 'decision'; target.key = 'decision'; target.label = '用户定稿'; target.role = 'decision'; target.evidenceClass = 'witnessed'
  target.textDigest = sha(Buffer.from(target.text, 'utf8'))
  tampered.text = tampered.text.replace(`${oldLabel}：${oldText}`, `用户定稿：${oldText}`)
  tampered.charCount = tampered.text.length; tampered.tokens = estimate(tampered.text); tampered.estimatedTokens = tampered.tokens; tampered.parts = { project: tampered.tokens }; tampered.budgetExceeded = tampered.tokens > tampered.budget
  tampered.finalDecision.count += 1; tampered.finalDecision.pointers.push(target.pointer); tampered.finalDecision.pointer = tampered.finalDecision.pointers[0]
  tampered.verified = true
  const tv = validateReceipt(tampered, { hostSnapshot: snap, estimate }); eq(tv.ok, false); eq(tv.verified, false); ok(tv.errors.some(e => e.startsWith('receipt-')))
  // Binding fields tampered in receipt (key/seq/clause/offset/length/textDigest) also fail.
  for (const [field, value] of [['key', 'decision'], ['seq', 999], ['clauseStart', 0], ['offset', 0], ['length', 1], ['textDigest', '0'.repeat(64)], ['digest', '1'.repeat(64)]]) {
    const bad = JSON.parse(JSON.stringify(original)); bad.items[0].pointer[field] = value
    if (field === 'key') bad.items[0].field = value
    eq(validateReceipt(bad, { hostSnapshot: snap, estimate }).ok, false, 'tamper pointer ' + field)
  }
  // Request/project/version/ordinal binding.
  for (const mutate of [r => { r.requestId = 'other-request' }, r => { r.snapshotOrdinal = 2 }, r => { r.project.revision = 99 }, r => { r.project.id = B.id }]) {
    const bad = JSON.parse(JSON.stringify(original)); mutate(bad); eq(validateReceipt(bad, { hostSnapshot: snap, estimate }).ok, false)
  }
  // Host snapshot itself: current witness set or row registry tamper must fail.
  const badSnap = JSON.parse(JSON.stringify(snap)); badSnap.currentWitnesses = badSnap.currentWitnesses.slice(1); eq(validateReceipt(original, { hostSnapshot: badSnap, estimate }).ok, false)
  const badSnap2 = JSON.parse(JSON.stringify(snap)); badSnap2.rows = badSnap2.rows.slice(1); eq(validateReceipt(original, { hostSnapshot: badSnap2, estimate }).ok, false)
  eq(validateReceipt(original, { hostSnapshot: snap, estimate }).verified, true)
}

// 10. Corrupt/incomplete catalog and unknown query: no old facts; explicit pointers.
{
  const unknown = read('做一杯热可可'); eq(unknown.plan.status, 'none'); eq(unknown.plan.text, undefined); eq(unknown.receipt.mode, 'none'); eq(unknown.receipt.items, []); eq(unknown.receipt.pointers, []); eq(unknown.receipt.candidatePointers, []); eq(unknown.receipt.finalDecision.reason, 'no-project-source'); eq(validate(unknown.receipt, unknown).verified, true)
  const originalBytes = readFileSync(PROJECT_FILE)
  writeFileSync(PROJECT_FILE, '{')
  const bad = read('继续记忆插件'); eq(bad.plan.status, 'unavailable'); eq(bad.receipt.mode, 'invalid'); ok(bad.receipt.errors.includes('catalog-unavailable')); eq(bad.receipt.items, []); eq(bad.receipt.pointers, []); doesNotMatch(bad.receipt.text, /智能体星系|钴蓝|保留原件|note:|ep:/); eq(validate(bad.receipt, bad).ok, false)
  const badPlan = projectPlan(desk, '继续记忆插件', 1600, estimate, { now }); eq(badPlan.status, 'unavailable'); eq(badPlan.receipt.mode, 'invalid'); ok(badPlan.text === undefined)
  writeFileSync(PROJECT_FILE, originalBytes)
  const marker = PROJECT_FILE + '.enabled'
  if (existsSync(marker)) {
    const markerBytes = readFileSync(marker)
    unlinkSync(marker)
    const incomplete = read('继续记忆插件'); eq(incomplete.plan.status, 'unavailable'); eq(incomplete.receipt.mode, 'invalid'); ok(incomplete.receipt.errors.includes('catalog-incomplete')); eq(incomplete.receipt.items, []); doesNotMatch(incomplete.receipt.text, /智能体星系|钴蓝|保留原件/)
    writeFileSync(marker, markerBytes)
  }
  // Forget the atlas note at the very end: insufficient, no old draft/final content.
  assert.ok(store.forgetAtom(manual.get(A.id))); assert.ok(store.saveNow({ allowIdle: true }))
  const gone = read('继续记忆插件'); eq(gone.plan.status, 'inactive'); eq(gone.receipt.mode, 'insufficient'); eq(gone.receipt.items, []); eq(gone.receipt.pointers, []); doesNotMatch(gone.receipt.text, /智能体星系|保留原件|note:|ep:/)
}

h.close()
console.log('PASS handoff-host-316b', JSON.stringify({ checks }))
