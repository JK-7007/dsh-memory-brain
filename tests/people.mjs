// M16.1 人物匹配回归：只在隔离的合成库上运行。
//   node tests/people.mjs --baseline   复现 015 的「唯一人物误并 / 新卡附赠主人别名」
//   node tests/people.mjs              新版：显式绑定优先、同名歧义不写、稳定匿名 ID、旧别名保留、域隔离、幂等
import { store, mod, home, baseline } from './isolate.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const { memoryViewer } = await mod('orbit/viewer')
const { visibleTo, scopeOfAtom } = await mod('orbit/scope')
const { noteSessionChat } = await mod('orbit/chat-map')
const { registerMemoryFeatures, registerOrbitRoutes } = await mod('index')
const { createMemoryCore } = await mod('orbit/memory-core')

const now = Date.now()
const S = (id, agentPreset = 'standard') => ({ id, header: { id, agentPreset, createdAt: now, version: 4, isSeeded: false, delegationDepth: 0 } })
const desk = S('desk'), qa = S('qq-a', 'qq-chat'), qb = S('qq-b', 'qq-chat'), qp = S('qq-p', 'qq-chat')
mkdirSync(store.ROOT, { recursive: true })

function harness() {
  const handlers = new Map(), routes = new Map(), cleanup = []
  const ctx = {
    get() {}, effect(f) { const off = f(); if (off) cleanup.push(off); return off }, on() {},
    tools: { register(t) { handlers.set(t.name, t); return () => {} } },
    systemPrompt: { context() { return () => {} } },
    webServer: { register() { return () => {} } },
    connection: { fetch: { register(r) { routes.set(r.path, r); return () => {} } } },
    waterfall: (_k, _a, _b, f) => f(),
  }
  const core = createMemoryCore(ctx)
  registerMemoryFeatures(ctx, core)
  registerOrbitRoutes(ctx, { core })
  const tool = (session, name, args = {}) => handlers.get(name).execute(args, { agent: { session } })
  const api = async (route, status = 200, body) => {
    const url = 'http://localhost/api/orbit/' + route
    const res = await routes.get(new URL(url).pathname).fetch(new Request(url, !body ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    assert.equal(res.status, status, route + ' status')
    return res.json()
  }
  const close = async () => { for (const off of cleanup.reverse()) await off(); core.dispose() }
  return { tool, api, close }
}

const T = now - 2 * 24 * 3600 * 1000
const clone = (value) => structuredClone(value)

if (baseline) {
  // ---------- 015 复现：只住着一位主人时，陌生人被并进主人卡 ----------
  writeFileSync(store.STORE_PATH, JSON.stringify({ atoms: [{
    id: 'person:owner-self', kind: 'person', scope: 'self', chatKey: '', title: '主人', aliases: ['主人', '老称呼-self'],
    text: '- 2026-01-02 08:00 原来记下的事：主人喜欢喝茶。', impression: '原先的印象：沉稳',
    createdAt: T, lastUsedAt: T, uses: 4, importance: 0.8, source: { manual: true, kind: 'person' },
  }], relations: [], tombstones: [] }))
  const { tool, close } = harness()
  const r1 = await tool(desk, 'memory_person_note', { name: '小林', note: '初次见面，问了路。', impression: '新朋友，爱提问' })
  assert.match(r1, /^记下了：小林/)
  const merged = clone(store.getAtom('person:owner-self'))
  assert.equal(store.listAtoms().filter((a) => a.kind === 'person').length, 1)
  assert.equal(merged.impression, '新朋友，爱提问')
  assert.ok(merged.text.includes('初次见面，问了路。'))
  assert.ok(merged.aliases.includes('小林'))
  // ---------- 015 复现：已有两位人物时，新角色被附赠写死的「老大」别名 ----------
  store.upsertAtom({ id: 'p-fixture-second', kind: 'person', scope: 'self', title: '阿青', aliases: ['小青'], text: '原有注记', createdAt: T, lastUsedAt: T, uses: 2, importance: 0.8, source: { manual: true, kind: 'person' } })
  const r2 = await tool(desk, 'memory_person_note', { name: '小澄', note: '新朋友。' })
  assert.match(r2, /^记下了：小澄/)
  const polluted = store.listAtoms().find((a) => a.title === '小澄')
  assert.ok(polluted, 'baseline should create a fresh card when the pool has two people')
  assert.ok(polluted.aliases.includes('老大'), 'baseline attaches the hardcoded owner alias')
  assert.ok(!polluted.aliases.includes('小澄') || polluted.aliases.length > 1)
  assert.match(polluted.id, /^person:小澄:/, 'baseline id contains the plaintext name')
  const report = { soleOwnerMerged: merged.id, aliasesOnOwner: merged.aliases, newCardId: polluted.id, aliasesOnNewCard: polluted.aliases }
  await close()
  console.log('REPRO 015:', JSON.stringify(report))
} else {
  // ---------- 新版 ----------
  for (const [session, key] of [[qa, 'group:111'], [qb, 'group:222'], [qp, 'private:111']]) assert.ok(noteSessionChat(session.id, key))
  const people = await mod('orbit/people')
  const config = people.configurePeople({
    owners: [
      { id: 'person:owner-self', name: '主人', aliases: ['主人', '老大', 'BOSS'], scope: 'self' },
      { id: 'person:owner-group-a', name: '老大', aliases: ['老大', '主人', '头儿'], scope: 'her', chatKey: 'group:111' },
    ],
    bindings: [
      { handle: 'QQ:900002', id: 'person:known-group-a' },
      { handle: 'qq:900003', id: 'person:legacy:dup:1' },
      { handle: 'local:owner', id: 'person:owner-self' },
    ],
  })
  assert.equal(config.owners.length, 2)
  assert.equal(config.bindings.length, 3)

  const person = (over) => ({
    kind: 'person', scope: 'self', chatKey: '', title: '', aliases: [], text: '', impression: '',
    createdAt: T, lastUsedAt: T, uses: 2, importance: 0.8, source: { manual: true, kind: 'person' }, ...over,
  })
  const atoms = [
    person({ id: 'person:owner-self', title: '主人', aliases: ['主人', '老称呼-self'], text: '- 2026-01-02 08:00 原来记下的事：主人喜欢喝茶。', impression: '原先的印象：沉稳', uses: 4 }),
    person({ id: 'person:legacy:阿青:abc', title: '阿青', aliases: ['小青', '旧称_阿青'], text: '原有注记：住在东边，喜欢下棋。', impression: '老邻居', uses: 5 }),
    person({ id: 'person:legacy:dup:1', title: '阿宁', aliases: ['宁宁一号'], text: '第一位阿宁的旧注记：喜欢红色。', impression: '第一位阿宁的印象' }),
    person({ id: 'person:legacy:dup:2', title: '阿宁', aliases: ['宁宁二号'], text: '第二位阿宁的旧注记：喜欢蓝色。', impression: '第二位阿宁的印象' }),
    person({ id: 'person:owner-group-a', scope: 'her', chatKey: 'group:111', title: '老大', aliases: ['老大', '阿头'], text: 'A群主人原注记：总在群里答疑。', impression: 'A群里的老大印象', uses: 3, source: { manual: true, kind: 'person', chatKey: 'group:111' } }),
    person({ id: 'person:known-group-a', scope: 'her', chatKey: 'group:111', title: '阿诚', aliases: ['诚哥'], text: '阿诚的旧注记：会修电脑。', impression: '阿诚旧印象', source: { manual: true, kind: 'person', chatKey: 'group:111' } }),
    person({ id: 'person:name-group-a', scope: 'her', chatKey: 'group:111', title: '阿澄', aliases: [], text: '阿澄的旧注记：写诗。', impression: '阿澄旧印象', source: { manual: true, kind: 'person', chatKey: 'group:111' } }),
    // 投影守卫样本：已遗忘的人物（投影为空），以及正文仍在但内容已老化降级的事；两者都不得自动连边
    person({ id: 'person:legacy:forgotten', title: '忘友', aliases: ['故人'], text: '忘友的旧注记。', impression: '忘友', forgotten: true }),
    person({ id: 'person:seed:yuan', title: '阿远', aliases: ['远哥'], text: '阿远的新注记。', impression: '阿远', createdAt: T, lastUsedAt: T, uses: 2, importance: 0.7 }),
    { id: 'ep-self-1', kind: 'episode', scope: 'self', chatKey: '', title: '自聊一', text: '今天小林提到小青，还说起老大和老称呼-self；两个阿宁也来了。', createdAt: T, lastUsedAt: T, uses: 1, importance: 0.5, source: { origin: 'fixture' } },
    { id: 'ep-self-faded-name', kind: 'episode', scope: 'self', chatKey: '', title: '新事提到忘友', text: '这篇新记录只提到忘友和故人，但那张人物卡已经被遗忘，不该连边。', createdAt: T, lastUsedAt: T, uses: 1, importance: 0.5, source: { origin: 'fixture' } },
    { id: 'ep-self-old-text', kind: 'episode', scope: 'self', chatKey: '', title: '旧事提到阿远', text: '这篇旧记录提到阿远和远哥，但正文已不再是可读原文，不该连边。', createdAt: now - 60 * 24 * 3600 * 1000, lastUsedAt: now - 60 * 24 * 3600 * 1000, uses: 1, importance: 0.5, source: { origin: 'fixture' } },
    { id: 'ep-a-1', kind: 'episode', scope: 'her', chatKey: 'group:111', title: 'A群对话', text: '群里小禾说：老大和头儿都在，诚哥也来了。', createdAt: T, lastUsedAt: T, uses: 1, importance: 0.5, source: { origin: 'fixture', chatKey: 'group:111' } },
    { id: 'ep-b-1', kind: 'episode', scope: 'her', chatKey: 'group:222', title: 'B群对话', text: 'B群里也有人叫小禾，还提到老大。', createdAt: T, lastUsedAt: T, uses: 1, importance: 0.5, source: { origin: 'fixture', chatKey: 'group:222' } },
    { id: 'ep-p-1', kind: 'episode', scope: 'her', chatKey: 'private:111', title: '私聊一', text: '私聊里的小禾和老大。', createdAt: T, lastUsedAt: T, uses: 1, importance: 0.5, source: { origin: 'fixture', chatKey: 'private:111' } },
  ]
  const oldRelations = [
    { from: 'ep-self-1', to: 'person:legacy:阿青:abc', kind: 'link', label: '旧边', note: '保留原边', strength: 0.8, updatedAt: 111111 },
    { from: 'ep-b-1', to: 'person:owner-self', kind: 'link', label: '跨域旧边', note: '保留原边', strength: 0.7, updatedAt: 222222 },
  ]
  writeFileSync(store.STORE_PATH, JSON.stringify({ atoms, relations: oldRelations, tombstones: ['retired-person'] }))

  const { tool, api, close } = harness()
  const OWNER = 'person:owner-self', AQING = 'person:legacy:阿青:abc', DUP1 = 'person:legacy:dup:1', DUP2 = 'person:legacy:dup:2'
  const OWNER_A = 'person:owner-group-a', KNOWN_A = 'person:known-group-a', NAME_A = 'person:name-group-a'
  const get = (id) => store.getAtom(id)
  const persons = () => store.listAtoms().filter((a) => a.kind === 'person')
  const titleIs = (title, chatKey) => persons().filter((a) => a.title === title && (chatKey === undefined || a.chatKey === chatKey))
  const episodeStart = Object.fromEntries(['ep-self-1', 'ep-a-1', 'ep-b-1', 'ep-p-1'].map((id) => [id, clone(get(id))]))

  // 1) 可信 viewer 与显式配置的称呼归一
  assert.deepEqual(memoryViewer(desk), { scope: 'self', chatKey: '' })
  assert.deepEqual(memoryViewer(qa), { scope: 'her', chatKey: 'group:111' })
  assert.deepEqual(memoryViewer(qb), { scope: 'her', chatKey: 'group:222' })
  assert.deepEqual(memoryViewer(qp), { scope: 'her', chatKey: 'private:111' })
  assert.equal(memoryViewer(S('qq-unmapped', 'qq-chat')), null)
  assert.equal(people.canonicalPersonName('boss', 'self'), '主人')
  assert.equal(people.canonicalPersonName('主人', 'self'), '主人')
  assert.equal(people.canonicalPersonName('头儿', 'her', 'group:111'), '老大')
  assert.equal(people.canonicalPersonName('头儿', 'her', 'group:222'), '头儿')
  assert.equal(people.canonicalPersonName('陌生人', 'self'), '陌生人')
  // 默认没有任何硬编码姓名
  people.configurePeople({})
  assert.equal(people.canonicalPersonName('boss', 'self'), 'boss')
  assert.equal(people.canonicalPersonName('老大', 'her', 'group:111'), '老大')
  people.configurePeople(config)

  // 2) 只有主人（和旧卡）时，用工具新增「小林」：不落到任何现有卡，也不附赠主人别名
  const ownerStart = clone(get(OWNER))
  const ownerAStart = clone(get(OWNER_A))
  let r = await tool(desk, 'memory_person_note', { name: '小林', note: '初次见面，问了路。', impression: '新朋友，爱提问', importance: 0.6 })
  assert.match(r, /^记下了：小林/)
  assert.match(r, /顺带连上 2 条/, 'desktop tool receipt counts only self-domain new edges (小林 + 主人), never QQ-domain edges')
  assert.ok(store.listRelations().filter((rel) => rel.kind === 'mention').every((rel) => rel.from === 'ep-self-1' && (rel.to === OWNER || rel.to === titleIs('小林')[0].id)), 'desktop tool call must not create edges in any QQ domain')
  assert.deepEqual(get(OWNER), ownerStart, 'owner card must stay byte-for-byte intact')
  assert.deepEqual(get(OWNER_A), ownerAStart)
  let lin = titleIs('小林')[0]
  assert.ok(lin, 'newcomer card created')
  assert.match(lin.id, /^person:p:[0-9a-f]{24}$/)
  assert.ok(!lin.id.includes('小林') && !lin.id.includes('desk'))
  assert.equal(lin.scope, 'self'); assert.equal(lin.chatKey, ''); assert.equal(lin.session, desk.id)
  assert.equal(lin.source.manual, true); assert.equal(lin.source.kind, 'person'); assert.equal(lin.source.sessionId, desk.id)
  assert.equal(lin.source.originVersion, 16); assert.equal(lin.source.originScope, 'self')
  assert.equal(scopeOfAtom(lin), 'self')
  assert.equal(visibleTo(lin, memoryViewer(desk)), true)
  assert.equal(visibleTo(lin, memoryViewer(qa)), false)
  assert.deepEqual(lin.aliases, ['小林'], 'no hardcoded owner alias on a new card')
  assert.equal(lin.impression, '新朋友，爱提问'); assert.equal(lin.importance, 0.6); assert.equal(lin.uses, 1)
  assert.ok(lin.text.includes('初次见面，问了路。'))
  const linId = lin.id
  let persisted = store.getPersistedAtom(linId)
  assert.ok(persisted && persisted.id === linId && persisted.scope === 'self' && persisted.title === '小林')

  // 3) 反复执行：同名命中同一张卡，更新印象不重复建房，原注记、旧别名、createdAt 保留
  const linBefore = clone(lin)
  r = await tool(desk, 'memory_person_note', { name: '小林', impression: '熟悉了：喜欢猫，爱提问' })
  assert.match(r, /^记下了：小林/)
  lin = get(linId)
  assert.equal(lin.impression, '熟悉了：喜欢猫，爱提问')
  assert.equal(lin.text, linBefore.text); assert.deepEqual(lin.aliases, linBefore.aliases)
  assert.equal(lin.createdAt, linBefore.createdAt); assert.equal(lin.id, linId)
  assert.equal(titleIs('小林').length, 1)

  // 4) 旧别名与旧注记保留；稳定 ID 优先，可给已有卡补新别名
  const aqingStart = clone(get(AQING))
  r = await tool(desk, 'memory_person_note', { name: '小青', note: '一起下了一盘棋。', impression: '老邻居，棋友' })
  assert.match(r, /^记下了：阿青/)
  let aq = get(AQING)
  assert.equal(aq.title, '阿青'); assert.equal(aq.id, AQING)
  assert.ok(aq.text.startsWith(aqingStart.text)); assert.ok(aq.text.includes('一起下了一盘棋。'))
  assert.deepEqual(aq.aliases, aqingStart.aliases)
  assert.equal(aq.impression, '老邻居，棋友'); assert.equal(aq.createdAt, aqingStart.createdAt)
  assert.equal(titleIs('阿青').length, 1)
  const aqTextBefore = aq.text
  r = await tool(desk, 'memory_person_note', { id: AQING, name: '青哥', note: '大家现在叫他青哥。' })
  assert.match(r, /^记下了：阿青/)
  aq = get(AQING)
  assert.deepEqual(aq.aliases, ['小青', '旧称_阿青', '青哥'])
  assert.ok(aq.text.startsWith(aqTextBefore) && aq.text.includes('大家现在叫他青哥。'))
  assert.equal(aq.title, '阿青')

  // 5) 同名歧义：工具和面板都不写；显式稳定 ID 只改指定那张卡
  const dup1Start = clone(get(DUP1)), dup2Start = clone(get(DUP2))
  r = await tool(desk, 'memory_person_note', { name: '阿宁', note: '不知道是哪一个', impression: '不确定的印象' })
  assert.match(r, /同名人物不唯一/)
  assert.ok(r.includes(DUP1) && r.includes(DUP2))
  assert.deepEqual(get(DUP1), dup1Start); assert.deepEqual(get(DUP2), dup2Start)
  assert.equal(titleIs('阿宁').length, 2)
  let res = await api('person?scope=self', 409, { name: '阿宁', note: '面板同名', impression: '也不确定' })
  assert.equal(res.ok, false); assert.equal(res.error, 'ambiguous person')
  assert.deepEqual(new Set(res.candidates.map((c) => c.id)), new Set([DUP1, DUP2]))
  assert.deepEqual(get(DUP1), dup1Start); assert.deepEqual(get(DUP2), dup2Start)
  r = await tool(desk, 'memory_person_note', { id: DUP2, name: '阿宁', note: '确认是第二位，一起看了展。', impression: '第二位阿宁：喜欢蓝色和看展' })
  assert.match(r, /^记下了：阿宁/)
  assert.deepEqual(get(DUP1), dup1Start)
  let d2 = get(DUP2)
  assert.ok(d2.text.startsWith(dup2Start.text) && d2.text.includes('确认是第二位'))
  assert.equal(d2.impression, '第二位阿宁：喜欢蓝色和看展'); assert.deepEqual(d2.aliases, dup2Start.aliases)
  res = await api('person?scope=self', 409, { name: '阿宁', note: '面板再次同名' })
  assert.equal(res.error, 'ambiguous person')

  // 6) 显式身份绑定优先于名称（哪怕名字指向另一张卡）；不可见绑定隔离，不回落按名匹配
  const knownStart = clone(get(KNOWN_A)), nameAStart = clone(get(NAME_A))
  r = await tool(qa, 'memory_person_note', { name: '阿澄', identity: 'qq:900002', note: '通过绑定记到阿诚这里。', impression: '阿诚新印象：热心' })
  assert.match(r, /^记下了：阿诚/)
  assert.match(r, /顺带连上 2 条/, 'first A-group tool call links only the two A-group edges already matchable (owner + 阿诚); no desktop edges')
  let known = get(KNOWN_A)
  assert.equal(known.impression, '阿诚新印象：热心'); assert.ok(known.text.startsWith(knownStart.text) && known.text.includes('通过绑定记到阿诚这里。'))
  assert.equal(known.title, '阿诚'); assert.equal(known.id, KNOWN_A)
  assert.deepEqual(get(NAME_A), nameAStart, 'same-name candidate must not be touched when binding wins')
  assert.equal(titleIs('阿诚', 'group:111').length, 1)

  // 7) 群/私聊隔离：三个域各建各的「小禾」，ID 不含明文名、群号或 chatKey
  r = await tool(qa, 'memory_person_note', { name: '小禾', note: 'A群里第一次说话。', impression: 'A群的小禾：爱发猫图' })
  assert.match(r, /^记下了：小禾/)
  assert.match(r, /顺带连上 1 条/, 'new A-group 小禾 receives its one new A-group edge; owner/阿诚 edges were linked by the earlier A-only call')
  const heA = titleIs('小禾', 'group:111')[0]
  assert.ok(heA)
  assert.match(heA.id, /^person:p:[0-9a-f]{24}$/)
  for (const secret of ['小禾', '111', 'group', 'qa']) assert.ok(!heA.id.includes(secret), 'id must not leak ' + secret)
  assert.equal(heA.scope, 'her'); assert.equal(heA.chatKey, 'group:111'); assert.equal(heA.session, qa.id)
  assert.equal(heA.source.sessionId, qa.id); assert.equal(heA.source.chatKey, 'group:111')
  assert.equal(heA.source.originVersion, 16); assert.equal(heA.source.originScope, 'her')
  assert.equal(scopeOfAtom(heA), 'her')
  assert.equal(visibleTo(heA, memoryViewer(qa)), true)
  for (const other of [memoryViewer(qb), memoryViewer(qp), memoryViewer(desk)]) assert.equal(visibleTo(heA, other), false)
  assert.deepEqual(heA.aliases, ['小禾'])
  const heAId = heA.id

  r = await tool(qb, 'memory_person_note', { name: '小禾', impression: 'B群的小禾：喜欢摄影' })
  assert.match(r, /^记下了：小禾/)
  assert.match(r, /顺带连上 1 条/, 'B-group tool receipt excludes already linked A/self edges')
  const heB = titleIs('小禾', 'group:222')[0]
  assert.ok(heB && heB.id !== heAId && !heB.id.includes('小禾') && !heB.id.includes('222'))
  assert.equal(heB.session, qb.id); assert.equal(heB.source.sessionId, qb.id); assert.equal(visibleTo(heB, memoryViewer(qb)), true)
  assert.equal(visibleTo(heB, memoryViewer(qa)), false)
  const heBStart = clone(heB)

  r = await tool(qp, 'memory_person_note', { name: '小禾', note: '私聊里的小禾说了晚安。', impression: '私聊的小禾：夜猫子' })
  assert.match(r, /^记下了：小禾/)
  assert.match(r, /顺带连上 1 条/, 'private-chat tool receipt counts only the private-domain edge')
  const heP = titleIs('小禾', 'private:111')[0]
  assert.ok(heP && ![heAId, heB.id].includes(heP.id) && !heP.id.includes('小禾') && !heP.id.includes('111') && !heP.id.includes('private'))
  assert.equal(heP.session, qp.id); assert.equal(heP.scope, 'her'); assert.equal(visibleTo(heP, memoryViewer(qp)), true)
  assert.equal(titleIs('小禾').length, 3)
  assert.deepEqual(get(heB.id), heBStart)

  // 同域名同称呼反复写：命中 A 群自己的卡，不动 B 群
  const heAText = clone(get(heAId)).text
  r = await tool(qa, 'memory_person_note', { name: '小禾', note: 'A群第二次：分享了猫图。' })
  assert.match(r, /^记下了：小禾/)
  assert.ok(get(heAId).text.startsWith(heAText) && get(heAId).text.includes('分享了猫图'))
  assert.deepEqual(get(heAId).aliases, ['小禾'])
  assert.equal(titleIs('小禾').length, 3); assert.deepEqual(get(heB.id), heBStart)

  // 8) 主人别名只给显式配置的本人：self 与 A 群各自的主人卡互不串写
  r = await tool(desk, 'memory_person_note', { name: 'boss', note: '主人今天又泡了茶。', impression: '沉稳，爱喝茶' })
  assert.match(r, /^记下了：主人/)
  let owner = get(OWNER)
  assert.equal(owner.impression, '沉稳，爱喝茶'); assert.ok(owner.text.startsWith(ownerStart.text) && owner.text.includes('主人今天又泡了茶'))
  assert.deepEqual(owner.aliases, ['主人', '老称呼-self', '老大', 'BOSS'])
  assert.equal(titleIs('boss').length, 0)
  assert.deepEqual(get(OWNER_A), ownerAStart, 'self-domain owner write must not touch QQ owner card')
  let ownerSelfSnap = clone(owner)

  r = await tool(qa, 'memory_person_note', { name: '头儿', note: 'A群里确认了：头儿就是老大。', impression: 'A群里的主人：可靠' })
  assert.match(r, /^记下了：老大/)
  const ownerA = get(OWNER_A)
  assert.equal(ownerA.impression, 'A群里的主人：可靠')
  assert.ok(ownerA.text.startsWith(ownerAStart.text) && ownerA.text.includes('A群里确认了：头儿就是老大。'))
  assert.deepEqual(ownerA.aliases, ['老大', '阿头', '主人', '头儿'])
  assert.equal(titleIs('老大', 'group:111').length, 1)
  assert.deepEqual(get(OWNER), ownerSelfSnap, 'QQ owner write must not touch desktop owner card')
  const ownerASnap = clone(ownerA)

  // B 群没配置主人：主人专属称呼一律隔离，不借用 A 群或桌面主人卡，也不新建卡
  const countBeforeReserved = persons().length
  r = await tool(qb, 'memory_person_note', { name: '老大', note: 'B群有人自称老大。', impression: '不该写入' })
  assert.equal(r, '人物档案暂不可写入。')
  r = await tool(qb, 'memory_person_note', { name: '头儿', impression: '也不该写入' })
  assert.equal(r, '人物档案暂不可写入。')
  assert.equal(persons().length, countBeforeReserved)
  assert.deepEqual(get(OWNER_A), ownerASnap); assert.deepEqual(get(OWNER), ownerSelfSnap)
  assert.equal(titleIs('老大', 'group:222').length, 0)

  // 9) 显式绑定到不可见域的卡：隔离，不写目标也不写同名卡；稳定 ID 优先于同名
  const heABeforeId = clone(get(heAId))
  r = await tool(qa, 'memory_person_note', { name: '小禾', identity: 'qq:900003', note: '不应写入。', impression: '不应写入' })
  assert.equal(r, '人物档案暂不可写入。')
  assert.deepEqual(get(DUP1), dup1Start)
  assert.deepEqual(get(heAId), heABeforeId)
  const knownBeforeId = clone(get(KNOWN_A))
  r = await tool(qa, 'memory_person_note', { name: '禾苗', id: KNOWN_A, note: '用稳定 ID 指定写入。' })
  assert.match(r, /^记下了：阿诚/)
  assert.deepEqual(get(heAId), heABeforeId)
  assert.deepEqual(get(heB.id), heBStart)
  assert.ok(get(KNOWN_A).text.startsWith(knownBeforeId.text) && get(KNOWN_A).text.includes('用稳定 ID 指定写入。'))
  assert.deepEqual(get(KNOWN_A).aliases, ['诚哥', '禾苗'])
  assert.equal(titleIs('禾苗').length, 0)
  r = await tool(qa, 'memory_person_note', { name: '禾苗', impression: '别名回指同一人' })
  assert.match(r, /^记下了：阿诚/)
  assert.equal(get(KNOWN_A).impression, '别名回指同一人'); assert.equal(persons().length, countBeforeReserved)

  // 10) 面板 /person：同一解析器；新 ID 稳定匿名，重复提交不建新卡，原注记/别名保留
  res = await api('person?scope=self', 400, { note: '缺名字' })
  assert.equal(res.error, 'name required')
  await api('person?scope=her', 403, { name: '小禾' })
  res = await api('person?scope=self', 200, { name: '小澄', impression: '面板新人物：安静', note: '第一次在面板登记。', importance: 0.75 })
  assert.equal(res.ok, true)
  let cheng = get(res.node.id)
  assert.ok(cheng)
  assert.match(cheng.id, /^person:p:[0-9a-f]{24}$/)
  assert.ok(!cheng.id.includes('小澄') && !cheng.id.includes('desk'))
  assert.equal(cheng.title, '小澄'); assert.deepEqual(cheng.aliases, ['小澄'])
  assert.equal(cheng.scope, 'self'); assert.equal(cheng.chatKey, ''); assert.equal(cheng.session, '')
  assert.equal(cheng.source.manual, true); assert.equal(cheng.source.kind, 'person')
  assert.equal(scopeOfAtom(cheng), 'self'); assert.equal(visibleTo(cheng, memoryViewer(desk)), true)
  assert.equal(cheng.impression, '面板新人物：安静'); assert.equal(cheng.importance, 0.75)
  assert.ok(cheng.text.includes('第一次在面板登记。'))
  const chengId = cheng.id, chengStart = clone(cheng)
  assert.ok(store.getPersistedAtom(chengId))
  assert.equal(titleIs('小澄').length, 1)
  res = await api('person?scope=self', 200, { name: '小澄', note: '第二次登记：喜欢画画。', impression: '面板新人物：安静，会画画' })
  assert.equal(res.node.id, chengId)
  cheng = get(chengId)
  assert.equal(cheng.impression, '面板新人物：安静，会画画')
  assert.ok(cheng.text.startsWith(chengStart.text) && cheng.text.includes('第二次登记：喜欢画画。'))
  assert.deepEqual(cheng.aliases, ['小澄']); assert.equal(cheng.createdAt, chengStart.createdAt); assert.equal(cheng.id, chengId)
  assert.equal(titleIs('小澄').length, 1)

  // 面板显式 ID 只改指定人物；非主人卡即使提交主人称呼也不写进别名
  const d2PanelBefore = clone(get(DUP2))
  res = await api('person?scope=self', 200, { id: DUP2, name: '宁宁二号', note: '面板里确认第二位阿宁。' })
  assert.equal(res.node.id, DUP2)
  const d2Text = clone(d2PanelBefore.text)
  assert.ok(get(DUP2).text.startsWith(d2Text) && get(DUP2).text.includes('面板里确认第二位阿宁。'))
  assert.deepEqual(get(DUP2).aliases, d2PanelBefore.aliases)
  assert.deepEqual(get(DUP1), dup1Start)

  ownerSelfSnap = clone(get(OWNER))
  res = await api('person?scope=self', 200, { name: 'BOSS', note: '面板也按配置称呼记到主人。' })
  assert.equal(res.node.id, OWNER); assert.equal(res.node.kind, 'person')
  assert.ok(get(OWNER).text.includes('面板也按配置称呼记到主人。'))
  assert.deepEqual(get(OWNER).aliases, ['主人', '老称呼-self', '老大', 'BOSS'])
  assert.equal(titleIs('BOSS').length, 0); assert.equal(titleIs('boss').length, 0)
  ownerSelfSnap = clone(get(OWNER))

  res = await api('person?scope=self', 200, { id: DUP1, name: '老大', note: '面板试图给非主人卡挂主人称呼。', impression: '第一位阿宁：喜欢红色和画画' })
  assert.equal(res.node.id, DUP1)
  const d1 = get(DUP1)
  assert.ok(d1.text.startsWith(dup1Start.text) && d1.text.includes('面板试图给非主人卡挂主人称呼。'))
  assert.equal(d1.impression, '第一位阿宁：喜欢红色和画画')
  assert.deepEqual(d1.aliases, ['宁宁一号'], 'owner alias must not be attached to a non-owner card')
  assert.equal(d1.title, '阿宁')
  assert.deepEqual(get(OWNER), ownerSelfSnap)
  const d1Snap = clone(d1), d2Snap = clone(get(DUP2))

  // 面板也走显式身份绑定：即使 name 与两位「阿宁」重名，仍按绑定写主人卡
  res = await api('person?scope=self', 200, { name: '阿宁', identity: 'LOCAL:OWNER', impression: '面板按显式绑定更新主人印象', note: '绑定优先于同名。' })
  assert.equal(res.node.id, OWNER)
  assert.equal(get(OWNER).impression, '面板按显式绑定更新主人印象')
  assert.ok(get(OWNER).text.includes('绑定优先于同名。'))
  assert.deepEqual(get(OWNER).aliases, ['主人', '老称呼-self', '老大', 'BOSS'])
  assert.deepEqual(get(DUP1), d1Snap); assert.deepEqual(get(DUP2), d2Snap)
  ownerSelfSnap = clone(get(OWNER))

  await api('person?scope=self', 404, { id: 'person:legacy:does-not-exist', name: '不存在' })
  await api('person?scope=self', 404, { id: 'ep-self-1', name: '不是人物' })

  // 11) /edit 接线守卫（供主线接入）：拒绝人物 title 抢占主人称呼/他人姓名，别名只滤主人称呼与他人名
  const vDesk = { scope: 'self', chatKey: '' }
  const ep = get('ep-self-1')
  assert.deepEqual(people.sanitizePersonPatch(ep, { title: '随手一改' }, vDesk), { ok: true, patch: { title: '随手一改' } })
  const d1Atom = get(DUP1)
  assert.deepEqual(people.sanitizePersonPatch(d1Atom, { title: 'boss' }, vDesk), { ok: false, reason: 'owner-alias', patch: { title: 'boss' } })
  assert.equal(people.sanitizePersonPatch(d1Atom, { title: '主人' }, vDesk).reason, 'owner-alias')
  assert.equal(people.sanitizePersonPatch(d1Atom, { title: '小澄' }, vDesk).reason, 'name-conflict')
  assert.equal(people.sanitizePersonPatch(d1Atom, { title: '宁宁二号' }, vDesk).reason, 'name-conflict')
  const sanitized = people.sanitizePersonPatch(d1Atom, { title: '阿宁', aliases: ['宁宁一号', '老大', '头儿', 'BOSS', '小澄', '阿青', '新友'] }, vDesk)
  assert.equal(sanitized.ok, true)
  assert.deepEqual(sanitized.patch.aliases, ['宁宁一号', '新友'])
  assert.deepEqual(people.sanitizePersonPatch(d1Atom, { aliases: ['新友'] }, vDesk).patch.aliases, ['宁宁一号', '新友'], 'omitting an existing alias never deletes it')
  const ownerSan = people.sanitizePersonPatch(get(OWNER), { title: '主人', aliases: ['主人', '老大', 'BOSS', '阿头', '头儿', '新称'] }, vDesk)
  assert.equal(ownerSan.ok, true)
  assert.deepEqual(ownerSan.patch.aliases, ['主人', '老称呼-self', '老大', 'BOSS', '阿头', '新称'])
  assert.equal(people.sanitizePersonPatch(d1Atom, { title: '别的' }, memoryViewer(qb)).reason, 'not-visible')
  assert.equal(people.sanitizePersonPatch(d1Atom, { title: '别的' }, { scope: 'her', chatKey: '', relaxed: true }).reason, 'not-visible')
  // 守卫是纯检查：以上调用都不改库
  assert.deepEqual(get(DUP1), d1Snap); assert.deepEqual(get(OWNER), ownerSelfSnap)
  // 真正走 /edit 路由：拒绝时原卡丝毫不动；允许时提交的别名也要过滤，不能借编辑把主人称呼/他人名字挂上去
  const readRevision = async () => (await api('node?scope=self&id='+encodeURIComponent(DUP1))).node.editRevision
  const expectedRevision = await readRevision()
  assert.match(expectedRevision,/^[a-f0-9]{32}$/)
  res = await api('edit?scope=self', 409, { id: DUP1, expectedRevision, title: 'boss', impression: '不应写入' })
  assert.equal(res.error, 'owner-alias'); assert.deepEqual(get(DUP1), d1Snap)
  res = await api('edit?scope=self', 409, { id: DUP1, expectedRevision, title: '小澄', impression: '不应写入' })
  assert.equal(res.error, 'name-conflict'); assert.deepEqual(get(DUP1), d1Snap)
  res = await api('edit?scope=self', 200, { id: DUP1, expectedRevision, aliases: ['宁宁一号', '老大', '头儿', 'BOSS', '小澄', '阿青', '新友'] })
  assert.equal(res.ok, true)
  assert.deepEqual(get(DUP1).aliases, ['宁宁一号', '新友'], 'route filters reserved/other-person aliases')
  assert.equal(get(DUP1).title, '阿宁'); assert.equal(get(DUP1).text, d1Snap.text); assert.equal(get(DUP1).impression, d1Snap.impression)
  await api('edit?scope=self', 409, { id: DUP1, expectedRevision, aliases: ['旧稿'] })
  res = await api('edit?scope=self', 200, { id: DUP1, expectedRevision:await readRevision(), aliases: ['再次新称'] })
  assert.equal(res.ok, true)
  assert.deepEqual(get(DUP1).aliases, ['宁宁一号', '新友', '再次新称'], 'route only appends allowed aliases and keeps prior ones')

  // 12) 人物连边：只在同一域内、唯一精确称呼才连；别名/主人称呼按域生效；旧边与原文保留、重复执行无变化
  const rels = store.listRelations()
  const findRel = (from, to) => rels.filter((rel) => rel.from === from && rel.to === to)
  const hasMention = (from, to) => findRel(from, to).some((rel) => rel.kind === 'mention')
  assert.ok(hasMention('ep-self-1', linId), 'self episode -> 小林')
  assert.ok(hasMention('ep-self-1', OWNER), 'self episode -> owner via configured alias')
  assert.ok(findRel('ep-self-1', AQING).length === 1, 'legacy link counts as known mention and is never duplicated as a new mention edge')
  assert.equal(findRel('ep-self-1', AQING).length, 1)
  assert.deepEqual(findRel('ep-self-1', AQING)[0], oldRelations[0], 'old edge preserved untouched')
  assert.equal(hasMention('ep-self-1', DUP1), false, 'ambiguous name must not link either card')
  assert.equal(hasMention('ep-self-1', DUP2), false)
  assert.equal(findRel('ep-self-1', OWNER_A).length, 0, 'no cross-domain owner edge')
  assert.equal(findRel('ep-self-1', heAId).length, 0)
  assert.equal(findRel('ep-self-1', heB.id).length, 0)
  assert.equal(findRel('ep-self-faded-name', 'person:legacy:forgotten').length, 0, 'a forgotten person card must not receive automatic mention edges')
  assert.equal(findRel('ep-self-old-text', 'person:seed:yuan').length, 0, 'an aged episode whose full text is no longer readable must not create mention edges, even to a fresh person')

  assert.ok(hasMention('ep-a-1', heAId), 'group A episode -> group A 小禾')
  assert.ok(hasMention('ep-a-1', OWNER_A), 'group A episode -> configured owner A')
  assert.ok(hasMention('ep-a-1', KNOWN_A), 'group A episode -> alias 诚哥')
  assert.equal(findRel('ep-a-1', OWNER).length, 0, 'group A episode must not link desktop owner')
  assert.equal(findRel('ep-a-1', heB.id).length, 0, 'group A episode must not link group B 小禾')
  assert.equal(findRel('ep-a-1', heP.id).length, 0, 'group A episode must not link private 小禾')
  assert.equal(findRel('ep-a-1', AQING).length, 0)

  assert.ok(hasMention('ep-b-1', heB.id), 'group B episode -> group B 小禾')
  assert.equal(findRel('ep-b-1', heAId).length, 0, 'group B episode must not link group A 小禾')
  assert.equal(findRel('ep-b-1', heP.id).length, 0)
  assert.equal(findRel('ep-b-1', OWNER_A).length, 0, 'unconfigured domain must not borrow owner aliases')
  assert.deepEqual(findRel('ep-b-1', OWNER), [oldRelations[1]], 'pre-existing cross-domain edge is kept as is, not rewritten')
  assert.equal(findRel('ep-b-1', OWNER).length, 1)

  assert.ok(hasMention('ep-p-1', heP.id), 'private episode -> private 小禾')
  assert.equal(findRel('ep-p-1', heAId).length, 0); assert.equal(findRel('ep-p-1', heB.id).length, 0)
  assert.equal(findRel('ep-p-1', OWNER_A).length, 0, 'private domain has no configured owner alias')
  assert.equal(findRel('ep-p-1', OWNER).length, 0)

  for (const [id, snapshot] of Object.entries(episodeStart)) assert.deepEqual(get(id), snapshot, 'episode untouched: ' + id)

  // 幂等：再次触发两个 scope 的连边，不新增/改写任何边
  const relSnap = clone(store.listRelations())
  await tool(desk, 'memory_person_note', { name: '小澄', impression: '面板新人物：安静，会画画，也爱笑' })
  await tool(qa, 'memory_person_note', { name: '小禾', impression: 'A群的小禾：爱发猫图和分享日常' })
  await tool(qa, 'memory_person_note', { name: '小禾', note: 'A群第三次：又分享了一张猫图。' })
  assert.deepEqual(store.listRelations(), relSnap, 'mention linking must be idempotent and never rewrite old edges')

  // 13) 落盘：旧卡/旧注记/旧边/墓碑全部保留，新卡归属可经 scopeOfAtom/visibleTo 复核
  assert.ok(store.saveNow({ allowIdle: true }), 'disk flush completed or already idle')
  const disk = JSON.parse(readFileSync(join(home, 'memory-brain', 'orbit.json'), 'utf8'))
  assert.deepEqual(disk.tombstones, ['retired-person'])
  for (const old of atoms.filter((a) => a.kind === 'person')) assert.ok(disk.atoms.some((a) => a.id === old.id), 'old card kept: ' + old.id)
  for (const old of oldRelations) assert.ok(disk.relations.some((rel) => rel.from === old.from && rel.to === old.to && rel.updatedAt === old.updatedAt))
  for (const id of [linId, heAId, heB.id, heP.id, chengId]) {
    const saved = disk.atoms.find((a) => a.id === id)
    assert.ok(saved, 'new card persisted: ' + id)
    assert.equal(scopeOfAtom(saved), saved.scope)
  }
  assert.deepEqual(disk.atoms.find((a) => a.id === OWNER).aliases, ['主人', '老称呼-self', '老大', 'BOSS'])
  assert.deepEqual(disk.atoms.find((a) => a.id === OWNER_A).aliases, ['老大', '阿头', '主人', '头儿'])
  assert.ok(disk.atoms.find((a) => a.id === DUP1).text.startsWith(dup1Start.text))
  assert.ok(disk.atoms.find((a) => a.id === DUP2).text.startsWith(dup2Start.text))

  await close()
  console.log('PASS M16.1 people:', JSON.stringify({
    newIds: { lin: linId, heA: heAId, heB: heB.id, heP: heP.id, cheng: chengId },
    relations: store.listRelations().length,
    checks: ['sole-owner newcomer creates own card', 'no hardcoded owner alias', 'alias/card/notes preserved', 'ambiguous blocked with candidates', 'explicit binding and stable ID priority', 'per-domain isolation', 'reserved owner aliases', 'anonymous stable IDs', 'panel + tool shared resolver', 'edit guard', 'mention linking idempotent', 'persisted'],
  }))
}
