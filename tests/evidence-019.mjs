// Independent evidence-regression lane for 0.1.9.  The same synthetic fixtures
// run against the published 0.1.7 module in ../memory-core-017 and against
// this copy's module.  No production store, session, profile or installed
// configuration is read.  The first project import is the matching isolate.
//
//   node tests/evidence-019.mjs
//   node tests/evidence-019.mjs --target=017
//   node tests/evidence-019.mjs --no-report
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
const args = process.argv.slice(2)
const target = (args.find((arg) => arg.startsWith('--target='))?.slice(9) || process.env.EVIDENCE_TARGET || '019')
assert.ok(target === '017' || target === '019', `unsupported target ${target}`)
const projectRoot = target === '017' ? realpathSync(resolve(scriptRoot, '..', 'memory-core-017')) : scriptRoot
// Deliberately dynamic: the isolate must select the target store before any
// target business module is loaded.  It also removes its own random directory.
const iso = await import(pathToFileURL(join(projectRoot, 'tests', 'isolate.mjs')).href)
const { home, store, mod } = iso
assert.equal(realpathSync(iso.pkg), join(projectRoot, 'dsh-memory-brain'))
assert.equal(relative(scriptRoot, scriptRoot), '')

// Always use the frozen 019 fixture expectations, including for the 017 lane.
const calibrationPath = join(scriptRoot, 'tests', 'calibration-cases.mjs')
const calibration = await import(pathToFileURL(calibrationPath).href)
const calibrationHash = createHash('sha256').update(readFileSync(calibrationPath)).digest('hex')
assert.equal(calibration.CALIBRATION_CASES.version, 1)
assert.equal(calibration.CALIBRATION_CASES.sessions.length, 5)
assert.equal(calibration.correctionCases.cases.length, 3)
assert.equal(calibration.correctionCases.uncertainties.length, 3)
assert.equal(calibration.visibilityCases.length, 5)

const evidence = await mod('orbit/evidence')
const { modelMemory } = await mod('orbit/model-memory')
const DAY = 86400000
const now = Date.now()
const desktop = Object.freeze({ scope: 'self', chatKey: '' })
const evidenceFile = join(store.ROOT, 'evidence.json')
const evidenceSourcePath = join(projectRoot, 'dsh-memory-brain', 'lib', 'orbit', 'evidence.js')
const evidenceSourceHash = createHash('sha256').update(readFileSync(evidenceSourcePath)).digest('hex')
const norm = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim()

const actorOf = (entry) => entry?.author ?? entry?.speaker ?? entry?.authority
const textOf = (entry) => String(entry?.label ?? entry?.text ?? '')
const rawEvidenceText = () => existsSync(evidenceFile) ? readFileSync(evidenceFile, 'utf8') : ''
const serializedHas = (value, token) => JSON.stringify(value).includes(token)
const answerItems = (answer) => Array.isArray(answer?.items) ? answer.items : []
const preferItems = (answer) => answerItems(answer).filter((item) => item?.kind === 'prefer')
const entryOf = (item) => item?.entry ?? item
const labelOfItem = (item) => textOf(entryOf(item))
const keyOfItem = (item) => entryOf(item)?.key
const preferKeys = (answer) => preferItems(answer).map(keyOfItem).filter(Boolean)
const preferLabels = (answer) => preferItems(answer).map(labelOfItem)
const itemKeys = (answer) => answerItems(answer).map(keyOfItem).filter(Boolean)

function seedAtom(sessionId, turn, text, options = {}) {
  const id = options.id ?? `ep:${sessionId}:${turn}`
  const createdAt = options.createdAt ?? now
  const raw = options.raw ?? text
  const input = {
    id, kind: 'episode', scope: 'self', session: sessionId,
    createdAt, title: `合成证据 ${sessionId} ${turn}`, text, raw,
    gist: text.slice(0, 90), keywords: [], uses: 0,
    lastUsedAt: createdAt, lastEffectiveUseAt: 0,
    source: { originVersion: 16, originScope: 'self', sessionId, turn, ...(options.projectId ? { projectId: options.projectId } : {}) },
    ...(options.extra ?? {}),
  }
  assert.ok(store.insertAtom(input), `synthetic parent insert failed: ${id}`)
  const atom = store.getAtom(id)
  assert.ok(atom && atom.raw === raw && atom.text === text)
  return atom
}

function extract({ sessionId, turn, userLines, userSeq, assistantLines = [], assistantSeq = [], calls = [], time = now, scope = 'self' }) {
  return evidence.extractCandidates({
    sessionId, turn, scope, userLines, userSeq, assistantLines, assistantSeq,
    userText: '', assistantText: '', calls, time,
  })
}

function assertUserCandidates(candidates) {
  for (const candidate of candidates) assert.equal(actorOf(candidate), 'user', `expected user actor: ${JSON.stringify(candidate)}`)
}

const cases = []
const add = (name, requirement, kind, run) => cases.push({ name, requirement, kind, run })

// ---------------------------------------------------------------------------
// M2: same message, two located clauses; both versions remain traceable.
// ---------------------------------------------------------------------------
add('same-message-two-clauses', '同轮同一消息先定金色再改钴蓝：两条可追溯、当前钴蓝', 'baseline-gap', () => {
  const fx = calibration.correctionCases.cases[0]
  const sessionId = fx.sessionId
  const turn = fx.turn
  const projectKey = 'project:ev-same-message'
  seedAtom(sessionId, turn, fx.text, { projectId: projectKey })
  const candidates = extract({ sessionId, turn, userLines: [fx.text], userSeq: [fx.eventSeq] })
  assertUserCandidates(candidates)
  const decisions = candidates.filter((entry) => entry.kind === 'decision')
  assert.equal(decisions.length, 2, 'one located candidate per decisive clause, with no collapsed first-only result')
  const gold = decisions.find((entry) => textOf(entry).includes('金色') && !textOf(entry).includes('钴蓝'))
  const cobalt = decisions.find((entry) => textOf(entry).includes('钴蓝'))
  assert.ok(gold && cobalt, 'both the original and corrected values are present')
  assert.notEqual(gold.key, cobalt.key)
  for (const candidate of decisions) {
    const position = fx.clauses[candidate.clauseIndex]
    assert.ok(position, `clauseIndex ${candidate.clauseIndex} names an actual fixture clause`)
    assert.equal(candidate.messageIndex, 0)
    assert.equal(candidate.seq, fx.eventSeq)
    assert.equal(candidate.clauseStart, position.start)
    assert.equal(candidate.clauseEnd, position.end)
    assert.equal(fx.text.slice(candidate.clauseStart, candidate.clauseEnd), position.text)
    assert.equal(textOf(candidate), position.text, 'located label preserves the original message text verbatim')
  }
  assert.ok(['confirmed', 'superseded'].includes(gold.status))
  assert.equal(cobalt.status, 'confirmed')
  const indexed = evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true })
  assert.ok(indexed.added >= 2, `both clause versions indexed: ${JSON.stringify(indexed)}`)
  const rows = evidence.readEvidence({ scope: 'self', projectKey, query: '定稿色', viewer: desktop, sessionId, now })
  const goldRow = rows.find((entry) => entry.key === gold.key)
  const cobaltRow = rows.find((entry) => entry.key === cobalt.key)
  assert.ok(goldRow && cobaltRow)
  assert.equal(goldRow.status, 'superseded')
  assert.equal(goldRow.isCurrent, false)
  assert.equal(cobaltRow.status, 'confirmed')
  assert.equal(cobaltRow.isCurrent, true)
  assert.equal(cobaltRow.label, fx.expected.currentEvidenceQuote)
  assert.equal(cobaltRow.messageIndex, 0)
  assert.equal(cobaltRow.clauseIndex, 1)
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '定稿色', viewer: desktop, sessionId, now })
  assert.deepEqual(hint.prefer, [cobalt.key])
  assert.ok(hint.history.includes(gold.key))
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '定稿色', currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.deepEqual(preferKeys(answer), [cobalt.key])
  assert.ok(!preferLabels(answer).some((label) => label.includes('先定金色')))
  assert.ok(answerItems(answer).some((item) => item?.kind === 'history' && keyOfItem(item) === gold.key))
})

// ---------------------------------------------------------------------------
// M2: same turn, two user messages with an assistant acknowledgement between.
// ---------------------------------------------------------------------------
add('same-turn-two-messages', '同轮不同用户消息按 messageIndex/seq 定位；助手附和不是替代', 'baseline-gap', () => {
  const fx = calibration.correctionCases.cases[1]
  const [first, ack, second] = fx.messages
  const sessionId = fx.sessionId
  const turn = fx.turn
  const projectKey = 'project:ev-same-turn'
  const wholeText = fx.messages.map((message) => message.text).join('\n')
  seedAtom(sessionId, turn, wholeText, { projectId: projectKey })
  const candidates = extract({
    sessionId, turn,
    userLines: [first.text, second.text], userSeq: [first.eventSeq, second.eventSeq],
    assistantLines: [ack.text], assistantSeq: [ack.eventSeq],
  })
  const userDecisions = candidates.filter((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.equal(userDecisions.length, 2, 'must scan every user message, not stop at the first')
  const gold = userDecisions.find((entry) => textOf(entry).includes('金色'))
  const cobalt = userDecisions.find((entry) => textOf(entry).includes('钴蓝'))
  assert.ok(gold && cobalt)
  for (const [candidate, original, index, eventSeq] of [
    [gold, first.text, 0, first.eventSeq],
    [cobalt, second.text, 1, second.eventSeq],
  ]) {
    assert.equal(actorOf(candidate), 'user')
    assert.equal(candidate.messageIndex, index)
    assert.equal(candidate.seq, eventSeq)
    assert.equal(candidate.clauseIndex, 0)
    assert.ok(Number.isSafeInteger(candidate.clauseStart) && Number.isSafeInteger(candidate.clauseEnd))
    assert.ok(candidate.clauseStart >= 0 && candidate.clauseEnd <= original.length && candidate.clauseEnd > candidate.clauseStart)
    const actual = original.slice(candidate.clauseStart, candidate.clauseEnd)
    assert.ok(actual.includes(index === 0 ? '金色' : '钴蓝'), `located assertion span: ${actual}`)
    assert.equal(textOf(candidate), actual)
  }
  assert.ok(['confirmed', 'superseded'].includes(gold.status))
  assert.equal(cobalt.status, 'confirmed')
  assert.ok(!candidates.some((entry) => actorOf(entry) === 'assistant' && entry.status === 'confirmed'), 'assistant acknowledgement never becomes confirmed')
  assert.ok(!candidates.some((entry) => actorOf(entry) === 'assistant' && textOf(entry).includes('先记下金色') && entry.kind === 'decision'))
  const indexed = evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true })
  assert.ok(indexed.added >= 2)
  const rows = evidence.readEvidence({ scope: 'self', projectKey, query: '定稿色', viewer: desktop, sessionId, now })
  const goldRow = rows.find((entry) => entry.key === gold.key)
  const cobaltRow = rows.find((entry) => entry.key === cobalt.key)
  assert.ok(goldRow && cobaltRow)
  assert.equal(goldRow.status, 'superseded')
  assert.equal(goldRow.isCurrent, false)
  assert.equal(cobaltRow.status, 'confirmed')
  assert.equal(cobaltRow.isCurrent, true)
  assert.equal(cobaltRow.messageIndex, 1)
  assert.equal(cobaltRow.seq, second.eventSeq)
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '定稿色', viewer: desktop, sessionId, now })
  assert.ok(hint.prefer.includes(cobalt.key))
  assert.ok(!hint.prefer.includes(gold.key))
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '定稿色', currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.ok(preferKeys(answer).includes(cobalt.key))
  assert.ok(!preferKeys(answer).includes(gold.key))
  assert.deepEqual(preferLabels(answer), ['改口：不用金色了，这版定稿色改为钴蓝。'])
})

// ---------------------------------------------------------------------------
// M1/M2: cross-day replacement, explicit whitelist in a new window, stable
// project IDs despite shared directory, and all fail-closed visibility cases.
// ---------------------------------------------------------------------------
add('cross-day-window-project-visibility', '跨天改口后仅同项目同 owner 白名单可接续；空/伪造/不同项目/窄会话不泄漏', 'baseline-gap', () => {
  const fx = calibration.correctionCases.cases[2]
  const priorSession = calibration.sessions.find((item) => item.id === fx.priorSessionId)
  const currentSession = calibration.sessions.find((item) => item.id === fx.currentSessionId)
  const priorMessage = priorSession.messages[0]
  const currentMessage = currentSession.messages[0]
  const atlasKey = fx.expected.scope
  assert.equal(atlasKey, calibration.projectAtlas.id)
  assert.equal(atlasKey, 'project:atlas-memory')
  const prior = seedAtom(priorSession.id, priorMessage.turn, priorMessage.text, { createdAt: now - 5 * DAY, projectId: atlasKey })
  const current = seedAtom(currentSession.id, currentMessage.turn, currentMessage.text, { createdAt: now - 1000, projectId: atlasKey })
  // The fixtures intentionally share a synthetic directory but have distinct IDs.
  assert.equal(calibration.projectAtlas.workspaceId, calibration.projectAurora.workspaceId)
  assert.equal(calibration.projectAtlas.directory, calibration.projectAurora.directory)
  assert.notEqual(calibration.projectAtlas.id, calibration.projectAurora.id)

  const priorCandidates = extract({
    sessionId: priorSession.id, turn: priorMessage.turn,
    userLines: [priorMessage.text], userSeq: [priorMessage.eventSeq],
  })
  assertUserCandidates(priorCandidates)
  const priorGold = priorCandidates.find((entry) => entry.kind === 'decision' && textOf(entry).includes('金色'))
  assert.ok(priorGold)
  assert.equal(priorGold.status, 'confirmed')
  const indexedPrior = evidence.indexCandidates(priorCandidates, {
    scope: 'self', projectKey: atlasKey, now, viewer: desktop, sessionId: priorSession.id, projectBound: true,
  })
  assert.ok(indexedPrior.added >= 1)

  const currentCandidates = extract({
    sessionId: currentSession.id, turn: currentMessage.turn,
    userLines: [currentMessage.text], userSeq: [currentMessage.eventSeq],
  })
  assertUserCandidates(currentCandidates)
  const currentCobalt = currentCandidates.find((entry) => entry.kind === 'decision'
    && entry.status === 'confirmed' && textOf(entry).includes('钴蓝') && textOf(entry).includes('改为钴蓝'))
  assert.ok(currentCobalt, 'explicit correction produces a confirmed cobalt candidate')
  const nonconfirming = currentCandidates.filter((entry) => /自动派工|情绪历史/.test(textOf(entry)))
  assert.ok(nonconfirming.length >= 2, 'pending / proposal clauses in the same long message are not discarded')
  assert.ok(nonconfirming.every((entry) => entry.author === 'user' ? ['undecided', 'proposed'].includes(entry.status) : ['proposed', 'undecided'].includes(entry.status)))
  const indexedCurrent = evidence.indexCandidates(currentCandidates, {
    scope: 'self', projectKey: atlasKey, now, viewer: desktop, sessionId: currentSession.id, projectBound: true,
  })
  assert.ok(indexedCurrent.added >= 1)

  const priorRows = evidence.readEvidence({ scope: 'self', projectKey: atlasKey, query: '界面定稿色', viewer: desktop, sessionId: priorSession.id, now })
  const currentRows = evidence.readEvidence({ scope: 'self', projectKey: atlasKey, query: '界面定稿色', viewer: desktop, sessionId: currentSession.id, now })
  const priorRow = priorRows.find((entry) => entry.key === priorGold.key)
  const currentRow = currentRows.find((entry) => entry.key === currentCobalt.key)
  assert.ok(priorRow && currentRow)
  assert.equal(priorRow.status, 'superseded')
  assert.equal(priorRow.isCurrent, false)
  assert.equal(currentRow.status, 'confirmed')
  assert.equal(currentRow.isCurrent, true)
  assert.equal(currentRow.sessionId, currentSession.id)
  assert.equal(priorRow.sessionId, priorSession.id)
  // Neither cross-window lookup without the new authorization nor the ordinary
  // session-narrowed reader silently widens access.
  assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey: atlasKey, query: '界面定稿色', viewer: desktop, sessionId: 'cal-s-query-day6', now }), [])
  const narrowHint = evidence.evidenceHint({ scope: 'self', projectKey: atlasKey, query: '界面定稿色', viewer: desktop, sessionId: 'cal-s-query-day6', now })
  assert.deepEqual(narrowHint.prefer, [])
  const narrowAnswer = evidence.evidenceAnswer({ scope: 'self', query: '界面定稿色', currentProject: atlasKey, viewer: desktop, sessionId: 'cal-s-query-day6', now })
  assert.equal(answerItems(narrowAnswer).length, 0, 'without allowedSourceIds the ordinary caller-session narrowing remains')
  assert.ok(!serializedHas(narrowAnswer, '钴蓝'))

  const askAtlas = (allowedSourceIds, more = {}) => evidence.evidenceAnswer({
    scope: 'self', query: '界面定稿色', currentProject: atlasKey,
    viewer: desktop, sessionId: 'cal-s-query-day6', allowedSourceIds, now, ...more,
  })
  const allowed = askAtlas([prior.id, current.id])
  assert.deepEqual(preferKeys(allowed), [currentCobalt.key], 'same-owner same-project whitelisted new window sees the latest confirmed version')
  assert.equal(preferItems(allowed).length, 1)
  const preferredEntry = entryOf(preferItems(allowed)[0])
  assert.equal(preferredEntry.projectKey, atlasKey)
  assert.equal(preferredEntry.status, 'confirmed')
  assert.equal(preferredEntry.sessionId, currentSession.id)
  assert.ok(allowed.items.some((item) => item.kind === 'history' && keyOfItem(item) === priorGold.key), 'explicit superseded history stays traceable when its source is whitelisted')
  assert.ok(!preferKeys(allowed).includes(priorGold.key), 'superseded gold is never promoted')

  for (const [label, list] of [
    ['empty list', []],
    ['undefined', undefined],
    ['null', null],
    ['non-array', current.id],
    ['evidence key instead of source atom id', [currentCobalt.key]],
    ['forged source atom id', ['ep:cal-s-query-day6:999']],
    ['other type entries', [42, null, { id: current.id }]],
  ]) {
    const denied = askAtlas(list)
    assert.equal(answerItems(denied).length, 0, `${label}: no result may cross the window`)
    assert.ok(!serializedHas(denied, '钴蓝') && !serializedHas(denied, '金色'), `${label}: no old or new value leaked`)
  }
  const onlyPrior = askAtlas([prior.id])
  assert.equal(preferItems(onlyPrior).length, 0, 'an allowed superseded source must not be resurrected as the current answer')
  assert.ok(!itemKeys(onlyPrior).includes(currentCobalt.key))
  assert.ok(!serializedHas(onlyPrior, '钴蓝'))
  const onlyCurrent = askAtlas([current.id])
  assert.ok(preferKeys(onlyCurrent).includes(currentCobalt.key))
  assert.ok(onlyCurrent.items.every((item) => entryOf(item)?.key !== priorGold.key), 'disallowed old source returns neither prefer nor history')
  // Ordinary no-session legacy projection remains available.
  const legacyAll = evidence.evidenceAnswer({ scope: 'self', query: '界面定稿色', currentProject: atlasKey, viewer: desktop, now })
  assert.ok(preferKeys(legacyAll).includes(currentCobalt.key))
  assert.ok(!preferKeys(legacyAll).includes(priorGold.key))
  assert.ok(legacyAll.items.some((item) => keyOfItem(item) === priorGold.key))

  // A different stable project ID in the same synthetic directory owns its
  // own evidence bucket. Its warm-white value must not be overwritten by atlas.
  const auroraKey = calibration.projectAurora.id
  assert.equal(auroraKey, 'project:aurora-poster')
  const auroraText = '极光海报本项目界面定稿色用暖白纸墨和暖金标题。'
  const aurora = seedAtom('ev-aurora', 1, auroraText, { createdAt: now - 1000, projectId: auroraKey })
  const auroraCandidates = extract({ sessionId: 'ev-aurora', turn: 1, userLines: [auroraText], userSeq: [7] })
  const auroraWarm = auroraCandidates.find((entry) => actorOf(entry) === 'user' && textOf(entry).includes('暖白纸墨'))
  assert.ok(auroraWarm && auroraWarm.status === 'confirmed')
  assert.ok(evidence.indexCandidates(auroraCandidates, { scope: 'self', projectKey: auroraKey, now, viewer: desktop, sessionId: 'ev-aurora', projectBound: true }).added >= 1)
  const askAurora = (allowedSourceIds) => evidence.evidenceAnswer({
    scope: 'self', query: '界面定稿色', currentProject: auroraKey,
    viewer: desktop, sessionId: 'ev-aurora-reader', allowedSourceIds, now,
  })
  const auroraOwn = askAurora([aurora.id, prior.id, current.id])
  assert.ok(preferKeys(auroraOwn).includes(auroraWarm.key))
  assert.ok(auroraOwn.items.every((item) => entryOf(item)?.projectKey === auroraKey && entryOf(item)?.sessionId === 'ev-aurora'))
  assert.ok(!serializedHas(auroraOwn, '钴蓝') && !serializedHas(auroraOwn, '金色'))
  assert.ok(preferLabels(auroraOwn).some((label) => label.includes('暖白纸墨')))
  const atlasWithExtraProject = askAtlas([prior.id, current.id, aurora.id])
  assert.deepEqual(preferKeys(atlasWithExtraProject), [currentCobalt.key])
  assert.ok(atlasWithExtraProject.items.every((item) => entryOf(item)?.projectKey === atlasKey))
  assert.ok(!serializedHas(atlasWithExtraProject, '暖白纸墨') && !serializedHas(atlasWithExtraProject, '极光海报'))
  const auroraWithOnlyAtlas = askAurora([prior.id, current.id])
  assert.equal(answerItems(auroraWithOnlyAtlas).length, 0, 'different project is denied even when its source IDs are in the list')
  assert.ok(!serializedHas(auroraWithOnlyAtlas, '钴蓝') && !serializedHas(auroraWithOnlyAtlas, '暖白'))
  const displayNameAlias = evidence.evidenceAnswer({
    scope: 'self', query: '界面定稿色', currentProject: calibration.projectAurora.displayName,
    viewer: desktop, sessionId: 'ev-aurora-reader', allowedSourceIds: [aurora.id], now,
  })
  assert.equal(answerItems(displayNameAlias).length, 0, 'display names / aliases never substitute for a stable project ID')
})

// ---------------------------------------------------------------------------
// Legacy sessionId narrowing and default no-session projection stay intact.
// ---------------------------------------------------------------------------
add('legacy-session-narrowing', '普通 sessionId 仍只读本会话；未传 sessionId 的旧兼容投影保持', 'control', () => {
  const projectKey = 'project:ev-narrow'
  const sidA = 'ev-narrow-a'
  const sidB = 'ev-narrow-b'
  const a = '续接测试界面主色调定稿用松石绿。'
  const b = '改口：续接测试界面主色调定稿改用霁青。'
  seedAtom(sidA, 1, a, { projectId: projectKey })
  seedAtom(sidB, 1, b, { projectId: projectKey })
  const ca = extract({ sessionId: sidA, turn: 1, userLines: [a], userSeq: [1] })
  const cb = extract({ sessionId: sidB, turn: 1, userLines: [b], userSeq: [2] })
  const ga = ca.find((entry) => actorOf(entry) === 'user' && textOf(entry).includes('松石绿'))
  const gb = cb.find((entry) => actorOf(entry) === 'user' && textOf(entry).includes('霁青'))
  assert.ok(ga && gb && ga.status === 'confirmed' && gb.status === 'confirmed')
  assert.ok(evidence.indexCandidates(ca, { scope: 'self', projectKey, now, viewer: desktop, sessionId: sidA, projectBound: true }).added >= 1)
  assert.ok(evidence.indexCandidates(cb, { scope: 'self', projectKey, now, viewer: desktop, sessionId: sidB, projectBound: true }).added >= 1)
  const rowa = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId: sidA, now }).find((entry) => entry.key === ga.key)
  const rowb = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId: sidB, now }).find((entry) => entry.key === gb.key)
  assert.ok(rowa && rowb && rowa.status === 'superseded' && rowb.status === 'confirmed')
  const narrowed = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId: 'ev-narrow-query', now })
  assert.deepEqual(narrowed, [])
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId: 'ev-narrow-query', now })
  assert.deepEqual(hint.prefer, [])
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '界面主色调', currentProject: projectKey, viewer: desktop, sessionId: 'ev-narrow-query', now })
  assert.equal(answerItems(answer).length, 0)
  assert.ok(!serializedHas(answer, '松石绿') && !serializedHas(answer, '霁青'))
  const both = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, now })
  assert.ok(both.some((entry) => entry.key === ga.key && entry.status === 'superseded'))
  assert.ok(both.some((entry) => entry.key === gb.key && entry.status === 'confirmed'))
  const legacy = evidence.evidenceAnswer({ scope: 'self', query: '界面主色调', currentProject: projectKey, viewer: desktop, now })
  assert.deepEqual(preferLabels(legacy).map(norm), [norm(b)], 'only NFKC-equivalent punctuation may differ across the compatibility projection')
  assert.ok(legacy.items.some((item) => item.kind === 'history' && keyOfItem(item) === ga.key))
})

// ---------------------------------------------------------------------------
// Undecided / user proposal / assistant proposal are not commitments.
// ---------------------------------------------------------------------------
add('undecided-and-proposals', '未定不确认、情绪八天只是建议、助手建议只保持提议且不进 prefer', 'baseline-gap', () => {
  const sessionId = 'ev-nonconfirm'
  const projectKey = 'project:ev-nonconfirm'
  const uncertain = calibration.correctionCases.uncertainties[0].message.clauses[0].text
  const proposal = calibration.correctionCases.uncertainties[1].message.clauses[0].text
  const assistantAdvice = calibration.correctionCases.uncertainties[2].message.text
  const wholeText = [proposal, assistantAdvice, uncertain].join('\n')
  seedAtom(sessionId, 1, wholeText, { projectId: projectKey })
  const candidates = extract({
    sessionId, turn: 1, userLines: [uncertain, proposal], userSeq: [51, 52],
    assistantLines: [assistantAdvice], assistantSeq: [53],
  })
  const undecided = candidates.find((entry) => textOf(entry).includes('我不确定要不要开自动派工'))
  const suggested = candidates.find((entry) => actorOf(entry) === 'user' && textOf(entry).includes('情绪历史保留八天'))
  const assistant = candidates.find((entry) => actorOf(entry) === 'assistant' && textOf(entry).includes('我建议界面只显示一条轨迹'))
  assert.ok(undecided, 'uncertainty is recorded as a candidate')
  assert.equal(actorOf(undecided), 'user')
  assert.equal(undecided.status, 'undecided')
  assert.notEqual(undecided.confirmed, true)
  assert.ok(undecided.polarity !== 'positive', 'uncertainty is not a positive commitment')
  assert.equal(undecided.messageIndex, 0)
  assert.equal(undecided.seq, 51)
  assert.ok(suggested && actorOf(suggested) === 'user')
  assert.equal(suggested.status, 'proposed')
  assert.notEqual(suggested.confirmed, true)
  assert.equal(suggested.messageIndex, 1)
  assert.equal(suggested.seq, 52)
  assert.ok(assistant, 'assistant advice remains a traceable proposal')
  assert.equal(actorOf(assistant), 'assistant')
  assert.ok(actorOf(assistant) !== 'user')
  assert.equal(assistant.status, 'proposed')
  assert.notEqual(assistant.confirmed, true)
  assert.equal(assistant.seq, 53)
  assert.ok(!candidates.some((entry) => ['confirmed', 'runtime_verified', 'offline_tested', 'implemented'].includes(entry.status)))
  for (const entry of [undecided, suggested]) {
    assert.equal(entry.artifact ?? null, null)
    assert.notEqual(entry.artifactVerified, true)
  }
  const indexed = evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true })
  assert.ok(indexed.added >= 3, `pending/proposed entries are stored for explanation: ${JSON.stringify(indexed)}`)
  const pendingRows = evidence.readEvidence({ scope: 'self', projectKey, query: '自动派工', viewer: desktop, sessionId, now })
  assert.ok(pendingRows.some((entry) => entry.key === undecided.key && entry.status === 'undecided'))
  const adviceRows = evidence.readEvidence({ scope: 'self', projectKey, query: '只显示一条轨迹', viewer: desktop, sessionId, now })
  assert.ok(adviceRows.some((entry) => entry.key === assistant.key && entry.status === 'proposed' && actorOf(entry) === 'assistant'))
  for (const query of ['自动派工', '情绪历史保留八天', '只显示一条轨迹']) {
    const hint = evidence.evidenceHint({ scope: 'self', projectKey, query, viewer: desktop, sessionId, now })
    for (const entry of [undecided, suggested, assistant]) assert.ok(!hint.prefer.includes(entry.key), `${query}: ${entry.status}/${actorOf(entry)} cannot be a preferred confirmed answer`)
    const answer = evidence.evidenceAnswer({ scope: 'self', query, currentProject: projectKey, viewer: desktop, sessionId, now })
    assert.ok(preferItems(answer).every((item) => {
      const value = entryOf(item)
      return value.status === 'confirmed' && actorOf(value) === 'user' && value.polarity !== 'neutral'
    }), `${query}: prefer contains no proposal or undecided entry`)
    for (const entry of [undecided, suggested, assistant]) assert.ok(!preferKeys(answer).includes(entry.key))
  }
})

// ---------------------------------------------------------------------------
// Execution is grounded in successful tool calls, not prose self-reporting.
// ---------------------------------------------------------------------------
add('execution-claims-vs-tool-evidence', '助手声称测试通过不等于已实现/验证；成功工具调用才生成 artifact', 'baseline-gap', () => {
  const sessionId = 'ev-exec'
  const projectKey = 'project:ev-exec'
  const user = '请检查合成项目实现情况并记录结果。'
  const assistantClaim = '合成助手声称已经实现并测试通过，产物在 memory-core-019/fake-exec-claim.js。'
  const artifactPath = 'memory-core-019/tests/synthetic-exec-artifact.mjs'
  seedAtom(sessionId, 1, `${user}\n${assistantClaim}`, { projectId: projectKey })
  const claimOnly = extract({
    sessionId, turn: 1, userLines: [user], userSeq: [60],
    assistantLines: [assistantClaim], assistantSeq: [61],
  })
  const claimCandidate = claimOnly.find((entry) => textOf(entry).includes('合成助手声称'))
  if (claimCandidate) {
    assert.equal(actorOf(claimCandidate), 'assistant')
    assert.ok(!['implemented', 'runtime_verified', 'offline_tested', 'verified', 'confirmed'].includes(claimCandidate.status), `prose-only status ${claimCandidate.status}`)
    assert.notEqual(claimCandidate.artifactVerified, true)
  }
  assert.ok(!claimOnly.some((entry) => entry.kind === 'artifact'))
  assert.ok(!claimOnly.some((entry) => entry.artifact === 'memory-core-019/fake-exec-claim.js' || entry.artifactVerified === true))
  const rejectedCalls = extract({
    sessionId, turn: 1, userLines: [user], userSeq: [60],
    calls: [
      { seq: 62, callId: 'ev-failed-call', ok: false, path: 'memory-core-019/not-written.js' },
      { seq: 63, callId: 'ev-pathless-call', ok: true },
      { seq: 64, callId: 'ev-nonseq-call', ok: true, path: 'memory-core-019/not-sequenced.js', seq: null },
    ],
  })
  assert.ok(!rejectedCalls.some((entry) => entry.kind === 'artifact' || entry.artifactVerified === true))
  const withTool = extract({
    sessionId, turn: 1, userLines: [user], userSeq: [60],
    assistantLines: [assistantClaim], assistantSeq: [61],
    calls: [{ seq: 72, callId: 'ev-exec-ok', ok: true, path: artifactPath }],
  })
  const toolCandidates = withTool.filter((entry) => entry.kind === 'artifact')
  assert.equal(toolCandidates.length, 1)
  const tool = toolCandidates[0]
  assert.equal(actorOf(tool), 'tool')
  assert.ok(['implemented', 'verified'].includes(tool.status), `successful tool status: ${tool.status}`)
  assert.ok(['implemented', 'verified'].includes(tool.executionStatus), `explicit executionStatus: ${tool.executionStatus}`)
  assert.equal(tool.artifact, artifactPath)
  assert.equal(tool.artifactVerified, true)
  assert.equal(tool.callId, 'ev-exec-ok')
  assert.equal(tool.seq, 72)
  assert.equal(tool.polarity, 'neutral')
  const indexed = evidence.indexCandidates(withTool, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true })
  assert.ok(indexed.added >= 1)
  const rows = evidence.readEvidence({ scope: 'self', projectKey, viewer: desktop, sessionId, now })
  const artifactRow = rows.find((entry) => entry.key === tool.key)
  assert.ok(artifactRow && artifactRow.kind === 'artifact' && artifactRow.artifactVerified === true && artifactRow.artifact === artifactPath)
  assert.ok(['implemented', 'verified'].includes(artifactRow.status))
  assert.ok(['implemented', 'verified'].includes(artifactRow.executionStatus))
  if (claimCandidate) assert.ok(!rows.some((entry) => entry.key === claimCandidate.key && ['implemented', 'offline_tested', 'runtime_verified', 'verified'].includes(entry.status)))
  const toolHint = evidence.evidenceHint({ scope: 'self', projectKey, query: 'synthetic-exec-artifact', viewer: desktop, sessionId, now })
  assert.ok(!toolHint.prefer.includes(tool.key), 'a tool execution artifact is separate from the preferred decision list')
  const claimHint = evidence.evidenceHint({ scope: 'self', projectKey, query: '合成助手声称', viewer: desktop, sessionId, now })
  if (claimCandidate) assert.ok(!claimHint.prefer.includes(claimCandidate.key), 'assistant prose claim cannot be a preferred verified result')
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '合成助手声称', currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.ok(preferLabels(answer).every((label) => !label.includes('fake-exec-claim')))
})

// ---------------------------------------------------------------------------
// Conflict: two explicit owner confirmations, no override wording.
// ---------------------------------------------------------------------------
add('conflicting-confirmed-values', '同主题两个明确确认且无改口词：两边标 conflict，不擅选当前', 'control', () => {
  const sessionId = 'ev-conflict'
  const projectKey = 'project:ev-conflict'
  const a = '项目星图界面主色定稿用琥珀金。'
  const b = '项目星图界面主色定稿用墨玉蓝。'
  seedAtom(sessionId, 1, a, { projectId: projectKey })
  seedAtom(sessionId, 2, b, { projectId: projectKey })
  const ca = extract({ sessionId, turn: 1, userLines: [a], userSeq: [81] })
  const cb = extract({ sessionId, turn: 2, userLines: [b], userSeq: [82] })
  const ga = ca.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  const gb = cb.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.ok(ga && gb && ga.status === 'confirmed' && gb.status === 'confirmed')
  assert.ok(evidence.indexCandidates(ca, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  assert.ok(evidence.indexCandidates(cb, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  const rows = evidence.readEvidence({ scope: 'self', projectKey, query: '项目星图界面主色', viewer: desktop, sessionId, now })
  const rowa = rows.find((entry) => entry.key === ga.key)
  const rowb = rows.find((entry) => entry.key === gb.key)
  assert.ok(rowa && rowb)
  assert.equal(rowa.status, 'conflict')
  assert.equal(rowb.status, 'conflict')
  assert.equal(rowa.isCurrent, false)
  assert.equal(rowb.isCurrent, false)
  assert.ok(Array.isArray(rowb.conflictWith) && rowb.conflictWith.includes(ga.key))
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '项目星图界面主色', viewer: desktop, sessionId, now })
  assert.ok(!hint.prefer.includes(ga.key) && !hint.prefer.includes(gb.key))
  assert.ok(hint.history.includes(ga.key) && hint.history.includes(gb.key))
  assert.ok(hint.gaps.includes('conflict'))
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '项目星图界面主色', currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.equal(preferItems(answer).length, 0)
  assert.ok(!preferLabels(answer).includes('琥珀金') && !preferLabels(answer).includes('墨玉蓝'))
})

// ---------------------------------------------------------------------------
// Recall counters are not evidence identity/content; edits revoke a version.
// ---------------------------------------------------------------------------
add('recall-counts-do-not-invalidate-and-edit-revokes', '召回计数 1→2 不影响有效证据；正文编辑后旧证据失效且盘上不残留标签', 'baseline-gap', () => {
  const sessionId = 'ev-count'
  const turn = 1
  const projectKey = 'project:ev-count'
  const text = '项目计数守恒界面主色调定稿用海松绿。'
  const atom = seedAtom(sessionId, turn, text, { projectId: projectKey })
  const candidates = extract({ sessionId, turn, userLines: [text], userSeq: [71] })
  const candidate = candidates.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.ok(candidate && candidate.status === 'confirmed')
  assert.ok(evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  const first = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now }).find((entry) => entry.key === candidate.key)
  assert.ok(first && first.sourceValid === true && first.label.includes('海松绿'))
  const digestBefore = first.sourceDigest
  assert.ok(typeof digestBefore === 'string' && digestBefore.length > 0)
  assert.equal(atom.uses, 0)
  // A genuine recall touches usage only. It must not modify editedAt or text.
  assert.ok(store.touchAtom(atom.id, 'recall', { now: now + 1000 }))
  const afterTouch = store.getAtom(atom.id)
  assert.equal(afterTouch.uses, 1)
  assert.ok(afterTouch.lastUsedAt >= atom.lastUsedAt)
  assert.ok(!afterTouch.editedAt, 'recall alone is not an edit')
  const second = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 1500 }).find((entry) => entry.key === candidate.key)
  assert.ok(second && second.sourceValid === true && second.readable === true && second.label.includes('海松绿'), 'uses=1 after the first recall still validates')
  assert.equal(second.sourceDigest, digestBefore, 'counter/timestamp changes do not change the content digest')
  assert.equal(store.touchAtom(atom.id, 'recall', { now: now + 2000 }).uses, 2)
  const third = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 2500 }).find((entry) => entry.key === candidate.key)
  assert.ok(third && third.sourceValid === true && third.label.includes('海松绿'), 'uses=2 after the second recall still validates')
  assert.equal(third.sourceDigest, digestBefore)
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 2500 })
  assert.ok(hint.prefer.includes(candidate.key))
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '界面主色调', currentProject: projectKey, viewer: desktop, sessionId, now: now + 2500 })
  assert.ok(preferLabels(answer).some((label) => label.includes('海松绿') && label.includes('定稿')))
  assert.equal(store.getAtom(atom.id).uses, 2, 'reading evidence never increments the parent recall counter')

  // Editing source body invalidates the old evidence and requires re-verification.
  const rewritten = '改写后的正文只描述合成测试的其他内容。'
  assert.ok(store.updateAtom(atom.id, { text: rewritten }))
  const edited = store.getAtom(atom.id)
  assert.ok(edited && edited.editedAt > 0 && edited.text === rewritten)
  const staleRows = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 3000 })
  assert.deepEqual(staleRows, [])
  const staleHint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 3000 })
  assert.ok(!staleHint.prefer.includes(candidate.key))
  const staleAnswer = evidence.evidenceAnswer({ scope: 'self', query: '界面主色调', currentProject: projectKey, viewer: desktop, sessionId, now: now + 3000 })
  assert.equal(answerItems(staleAnswer).length, 0)
  assert.ok(!serializedHas(staleAnswer, '海松绿'))
  evidence.scrubEvidence({ scope: 'self', projectKey, viewer: desktop, sessionId, now: now + 3000 })
  assert.ok(!rawEvidenceText().includes('海松绿'), 'stale label is scrubbed from the side index')
  assert.equal(evidence.indexCandidates(candidates, { scope: 'self', projectKey, now: now + 3000, viewer: desktop, sessionId, projectBound: true }).added, 0, 'replaying old candidates cannot resurrect an edited version')
  assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色调', viewer: desktop, sessionId, now: now + 3000 }), [])
})

// ---------------------------------------------------------------------------
// Lifetime degradation hides label/terms but never leaks raw content.
// ---------------------------------------------------------------------------
add('degraded-source-labels', '来源降级后证据不再输出原标签/查询词，侧索引不留旧摘录', 'control', () => {
  const sessionId = 'ev-aging'
  const turn = 1
  const projectKey = 'project:ev-aging'
  const text = '项目降级检查界面主色定稿用晚霞橙。'
  const createdAt = now - 2 * DAY
  const atom = seedAtom(sessionId, turn, text, { createdAt, projectId: projectKey })
  const candidates = extract({ sessionId, turn, userLines: [text], userSeq: [91], time: createdAt })
  const candidate = candidates.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.ok(candidate && candidate.status === 'confirmed')
  assert.ok(evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  assert.ok(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now }).some((entry) => entry.key === candidate.key && entry.level === 0 && entry.label.includes('晚霞橙')))
  const later = createdAt + 80 * DAY
  const archived = modelMemory(atom, later, { includeArchive: true })
  const visibleDaily = modelMemory(atom, later)
  assert.ok(archived && archived.level === 2, 'synthetic source has degraded to summary level at day 80')
  assert.ok(!visibleDaily || visibleDaily.level !== 0, 'the source is not a pristine level-0 memory at day 80')
  const agedRows = evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now: later })
  assert.deepEqual(agedRows, [], 'degraded raw label terms are not served or matched')
  const agedHint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now: later })
  assert.ok(!agedHint.prefer.includes(candidate.key))
  const agedAnswer = evidence.evidenceAnswer({ scope: 'self', query: '界面主色', currentProject: projectKey, viewer: desktop, sessionId, now: later })
  assert.ok(!serializedHas(agedAnswer, '晚霞橙') && !serializedHas(agedAnswer, '项目降级检查'))
  evidence.scrubEvidence({ scope: 'self', projectKey, viewer: desktop, sessionId, now: later })
  assert.ok(!rawEvidenceText().includes('晚霞橙'), 'degraded evidence label is scrubbed from disk')
})

// ---------------------------------------------------------------------------
// Forget hides from evidence readers; deletion is permanent and tombstoned.
// ---------------------------------------------------------------------------
add('forgotten-source-hidden', '遗忘后同项目证据和回答均无结果，不泄漏原标签，不报成当前依据', 'control', () => {
  const sessionId = 'ev-forget'
  const projectKey = 'project:ev-forget'
  const text = '项目遗忘检查界面主色定稿用黛青。'
  const atom = seedAtom(sessionId, 1, text, { projectId: projectKey })
  const candidates = extract({ sessionId, turn: 1, userLines: [text], userSeq: [92] })
  const candidate = candidates.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.ok(candidate && candidate.status === 'confirmed')
  assert.ok(evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  assert.ok(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now }).some((entry) => entry.key === candidate.key))
  assert.ok(store.forgetAtom(atom.id))
  assert.equal(store.getAtom(atom.id).forgotten, true)
  assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now }), [])
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now })
  assert.ok(!hint.prefer.includes(candidate.key))
  assert.ok(hint.gaps.includes('parent_unreadable'))
  const answer = evidence.evidenceAnswer({ scope: 'self', query: '界面主色', currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.equal(answerItems(answer).length, 0)
  assert.ok(!serializedHas(answer, '黛青'))
  evidence.scrubEvidence({ scope: 'self', projectKey, viewer: desktop, sessionId, now })
  assert.ok(!rawEvidenceText().includes('黛青'))
})

add('deleted-source-hidden-and-tombstoned', '删除后白名单也不得复活；删除 ID 保持墓碑，旧证据不泄漏', 'control', () => {
  const sessionId = 'ev-delete'
  const projectKey = 'project:ev-delete'
  const text = '项目删除检查界面主色定稿用紫檀。'
  const atom = seedAtom(sessionId, 1, text, { projectId: projectKey })
  const candidates = extract({ sessionId, turn: 1, userLines: [text], userSeq: [93] })
  const candidate = candidates.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision')
  assert.ok(candidate && candidate.status === 'confirmed')
  assert.ok(evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true }).added >= 1)
  assert.ok(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now }).some((entry) => entry.key === candidate.key))
  assert.ok(store.removeAtom(atom.id))
  assert.equal(store.getAtom(atom.id), null)
  assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now }), [])
  const hint = evidence.evidenceHint({ scope: 'self', projectKey, query: '界面主色', viewer: desktop, sessionId, now })
  assert.ok(!hint.prefer.includes(candidate.key))
  const answer = evidence.evidenceAnswer({
    scope: 'self', query: '界面主色', currentProject: projectKey, viewer: desktop,
    sessionId: 'ev-delete-query', allowedSourceIds: [atom.id], now,
  })
  assert.equal(answerItems(answer).length, 0)
  assert.ok(!serializedHas(answer, '紫檀'))
  assert.equal(store.insertAtom({ ...atom, id: atom.id }), null, 'deleted identity stays tombstoned')
  evidence.scrubEvidence({ scope: 'self', projectKey, viewer: desktop, now })
  assert.ok(!rawEvidenceText().includes('紫檀'))
})

// ---------------------------------------------------------------------------
// Revoking/forgetting the current source never promotes the superseded value.
// ---------------------------------------------------------------------------
add('revoked-current-source-not-promoted', '撤回当前来源后，即使旧来源在白名单也不得提升旧值或泄漏撤回值', 'baseline-gap', () => {
  const projectKey = 'project:ev-withdraw'
  const sidA = 'ev-wd-a'
  const sidB = 'ev-wd-b'
  const oldValue = '琥珀青'
  const revokedValue = '翡翠蓝'
  const a = `项目撤回测试界面主色定稿用${oldValue}。`
  const b = `改口：原${oldValue}作废，项目撤回测试界面主色定稿改为${revokedValue}。`
  const atomA = seedAtom(sidA, 1, a, { createdAt: now - 2 * DAY, projectId: projectKey })
  const atomB = seedAtom(sidB, 1, b, { createdAt: now - DAY, projectId: projectKey })
  const ca = extract({ sessionId: sidA, turn: 1, userLines: [a], userSeq: [31] })
  const cb = extract({ sessionId: sidB, turn: 1, userLines: [b], userSeq: [1] })
  const ga = ca.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision' && textOf(entry).includes(oldValue))
  const gb = cb.find((entry) => actorOf(entry) === 'user' && entry.kind === 'decision' && textOf(entry).includes(revokedValue))
  assert.ok(ga && gb && ga.status === 'confirmed' && gb.status === 'confirmed')
  assert.ok(evidence.indexCandidates(ca, { scope: 'self', projectKey, now, viewer: desktop, sessionId: sidA, projectBound: true }).added >= 1)
  assert.ok(evidence.indexCandidates(cb, { scope: 'self', projectKey, now, viewer: desktop, sessionId: sidB, projectBound: true }).added >= 1)
  const before = evidence.evidenceAnswer({
    scope: 'self', query: '撤回测试界面主色', currentProject: projectKey, viewer: desktop,
    sessionId: 'ev-wd-query', allowedSourceIds: [atomA.id, atomB.id], now,
  })
  assert.ok(preferKeys(before).includes(gb.key))
  assert.ok(!preferKeys(before).includes(ga.key))
  assert.ok(store.forgetAtom(atomB.id))
  const rowsA = evidence.readEvidence({ scope: 'self', projectKey, query: '撤回测试界面主色', viewer: desktop, sessionId: sidA, now })
  assert.equal(rowsA.find((entry) => entry.key === ga.key)?.status, 'superseded', 'forgetting the newer source does not rewrite history to confirmed')
  const after = evidence.evidenceAnswer({
    scope: 'self', query: '撤回测试界面主色', currentProject: projectKey, viewer: desktop,
    sessionId: 'ev-wd-query', allowedSourceIds: [atomA.id, atomB.id], now,
  })
  assert.equal(preferItems(after).length, 0)
  assert.ok(!preferKeys(after).includes(ga.key) && !preferKeys(after).includes(gb.key))
  assert.ok(!serializedHas(after, revokedValue), 'revoked source content never leaks through the whitelist')
  assert.ok(after.items.every((item) => entryOf(item)?.status !== 'confirmed'))
})

// ---------------------------------------------------------------------------
// A correction retires only the related prior decision in its message;
// temporary trials never become durable; overlong sentences are not clipped
// into apparently authoritative 160-character evidence labels.
// ---------------------------------------------------------------------------
add('correction-nearest-only-temporary-and-overlong', '同句改口不连坐其它决定；临时试用永不confirmed；超160字决定不截断冒充定稿', 'baseline-gap', () => {
  const sessionId = 'ev-scoped-correction'
  const projectKey = 'project:ev-shared-message'
  const independent = '界面定稿色先定金色；发布日确定为周五；后来改口：界面定稿色作废，改用钴蓝。'
  const trial = '这一轮临时用金色定稿，只是本轮试用。'
  const longText = '关于合成项目最终界面的配色。' + '同时保持来源原文完整并且不把截断内容当作结论，'.repeat(8) + '现在定稿用钴蓝。'
  assert.ok(longText.length > 160 && longText.length < 600)
  seedAtom(sessionId, 1, [independent, trial, longText].join('\n'), { projectId: projectKey })
  const candidates = extract({
    sessionId, turn: 1, userLines: [independent, trial, longText], userSeq: [101, 102, 103],
  })
  const independentDecisions = candidates.filter((entry) => entry.author === 'user' && entry.messageIndex === 0 && entry.kind === 'decision')
  assert.equal(independentDecisions.length, 3, 'three independent decisions are extracted separately')
  const paletteGold = independentDecisions.find((entry) => textOf(entry).includes('金色'))
  const releaseDay = independentDecisions.find((entry) => textOf(entry).includes('周五'))
  const paletteBlue = independentDecisions.find((entry) => textOf(entry).includes('钴蓝'))
  assert.ok(paletteGold && releaseDay && paletteBlue)
  assert.ok(['confirmed', 'superseded'].includes(paletteGold.status))
  assert.equal(releaseDay.status, 'confirmed')
  assert.equal(paletteBlue.status, 'confirmed')
  assert.equal(paletteGold.seq, 101)
  assert.equal(releaseDay.seq, 101)
  assert.equal(paletteBlue.seq, 101)
  assert.ok(paletteGold.clauseIndex < releaseDay.clauseIndex && releaseDay.clauseIndex < paletteBlue.clauseIndex)
  assert.equal(independent.slice(paletteGold.clauseStart, paletteGold.clauseEnd), paletteGold.label)
  assert.equal(independent.slice(releaseDay.clauseStart, releaseDay.clauseEnd), releaseDay.label)
  assert.equal(independent.slice(paletteBlue.clauseStart, paletteBlue.clauseEnd), paletteBlue.label)
  const trialCandidates = candidates.filter((entry) => entry.author === 'user' && entry.messageIndex === 1)
  assert.ok(trialCandidates.length >= 1, 'trial clause is retained as a non-authoritative candidate')
  const trialCandidate = trialCandidates[0]
  for (const item of trialCandidates) {
    assert.equal(item.status, 'proposed')
    assert.equal(item.temporary, true)
    assert.notEqual(item.polarity, 'positive')
    assert.equal(item.seq, 102)
  }
  const longCandidates = candidates.filter((entry) => entry.author === 'user' && entry.messageIndex === 2)
  assert.ok(!longCandidates.some((entry) => entry.status === 'confirmed' || entry.polarity === 'positive'), 'an overlong decision sentence never becomes confirmed evidence')
  assert.ok(!candidates.some((entry) => entry.status === 'confirmed' && entry.label?.length === 160 && norm(longText).startsWith(entry.label)))

  const indexed = evidence.indexCandidates(candidates, { scope: 'self', projectKey, now, viewer: desktop, sessionId, projectBound: true })
  assert.ok(indexed.added >= 4, `three independent decisions and the trial are retained: ${JSON.stringify(indexed)}`)
  const rows = evidence.readEvidence({ scope: 'self', projectKey, viewer: desktop, sessionId, now })
  const rowGold = rows.find((entry) => entry.key === paletteGold.key)
  const rowDay = rows.find((entry) => entry.key === releaseDay.key)
  const rowBlue = rows.find((entry) => entry.key === paletteBlue.key)
  const rowTrial = rows.find((entry) => entry.key === trialCandidate.key)
  assert.ok(rowGold && rowDay && rowBlue && rowTrial)
  assert.equal(rowGold.status, 'superseded')
  assert.equal(rowGold.isCurrent, false)
  assert.equal(rowBlue.status, 'confirmed')
  assert.equal(rowBlue.isCurrent, true)
  assert.equal(rowDay.status, 'confirmed', 'the unrelated release-day decision is not collateral damage of the palette correction')
  assert.equal(rowDay.isCurrent, true)
  assert.equal(rowDay.label, '发布日确定为周五；')
  assert.equal(rowTrial.status, 'proposed')
  assert.equal(rowTrial.temporary, true)
  assert.equal(rowTrial.isCurrent, true)
  assert.ok(!rows.some((entry) => entry.messageIndex === 2 && entry.status === 'confirmed'))

  const dayHint = evidence.evidenceHint({ scope: 'self', projectKey, query: releaseDay.label, viewer: desktop, sessionId, now })
  assert.ok(dayHint.prefer.includes(releaseDay.key))
  assert.ok(!dayHint.prefer.includes(paletteGold.key) && !dayHint.prefer.includes(trialCandidate.key))
  const dayAnswer = evidence.evidenceAnswer({ scope: 'self', query: releaseDay.label, currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.ok(preferKeys(dayAnswer).includes(releaseDay.key))
  assert.ok(!preferLabels(dayAnswer).some((label) => label.includes('本轮试用') || label.includes('定稿色')))
  const trialHint = evidence.evidenceHint({ scope: 'self', projectKey, query: trialCandidate.label, viewer: desktop, sessionId, now })
  assert.ok(!trialHint.prefer.includes(trialCandidate.key))
  assert.ok(trialHint.proposed?.includes(trialCandidate.key) || trialHint.undecided?.includes(trialCandidate.key), 'trial may only be listed in a non-authoritative bucket')
  const trialAnswer = evidence.evidenceAnswer({ scope: 'self', query: trialCandidate.label, currentProject: projectKey, viewer: desktop, sessionId, now })
  assert.ok(!preferKeys(trialAnswer).includes(trialCandidate.key))
  assert.ok(preferLabels(trialAnswer).every((label) => !label.includes('本轮试用')))
  const longHint = evidence.evidenceHint({ scope: 'self', projectKey, query: longText, viewer: desktop, sessionId, now })
  assert.ok(!longHint.prefer.some((key) => rows.some((entry) => entry.key === key && entry.messageIndex === 2)))
})

// ---------------------------------------------------------------------------
// Opt-in shadow collector: project-bound keys require projectBound:true;
// ordinary project keys and disabled/identity gates are unchanged.
// ---------------------------------------------------------------------------
add('shadow-project-bound', 'shadowTurn projectBound:true 才允许 project: 键；默认/拒绝路径零写，旧键和身份门禁不变', 'baseline-gap', () => {
  const priorEnv = process.env.MEMORY_BRAIN_EVIDENCE
  try {
    // The legacy shadow flag remains default-off for unbound captures.
    process.env.MEMORY_BRAIN_EVIDENCE = 'off'
    const disabledText = '项目暂停采集定稿用烟灰。'
    seedAtom('ev-shadow-off', 1, disabledText)
    const disabled = evidence.shadowTurn({
      sessionId: 'ev-shadow-off', turn: 1, scope: 'self', projectKey: 'ev-shadow-off-legacy-key',
      userLines: [disabledText], userSeq: [41], time: now, viewer: desktop,
    })
    assert.equal(disabled.skipped, 'disabled')
    assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey: 'ev-shadow-off-legacy-key', viewer: desktop, sessionId: 'ev-shadow-off', now }), [])

    // projectBound:true is the explicit new opt-in: it uses the validated
    // stable project: namespace even when the old shadow switch is off.
    const boundText = '项目绑定采集界面定稿色定稿用月白。'
    const boundSid = 'ev-shadow-bound'
    const boundKey = 'project:ev-shadow-bound'
    seedAtom(boundSid, 1, boundText, { projectId: boundKey })
    const bound = evidence.shadowTurn({
      sessionId: boundSid, turn: 1, scope: 'self', projectKey: boundKey,
      userLines: [boundText], userSeq: [42], time: now, viewer: desktop, projectBound: true,
    })
    assert.equal(bound.skipped, undefined, `project-bound shadow capture succeeds: ${JSON.stringify(bound)}`)
    assert.ok(bound.added >= 1)
    const boundRows = evidence.readEvidence({ scope: 'self', projectKey: boundKey, query: '界面定稿色', viewer: desktop, sessionId: boundSid, now })
    assert.equal(boundRows.length, 1)
    assert.equal(boundRows[0].label, boundText)
    assert.equal(boundRows[0].projectKey, boundKey)
    assert.equal(boundRows[0].status, 'confirmed')
    assert.equal(boundRows[0].author, 'user')
    process.env.MEMORY_BRAIN_EVIDENCE = 'on'

    // project: is a new project-bound key namespace, not a default plain bucket.
    const unboundText = '项目未绑定采集界面定稿色用墨黑。'
    const unboundSid = 'ev-shadow-unbound'
    const unboundKey = 'project:ev-shadow-default-deny'
    seedAtom(unboundSid, 1, unboundText)
    const beforeDenied = rawEvidenceText()
    const missingFlag = evidence.shadowTurn({
      sessionId: unboundSid, turn: 1, scope: 'self', projectKey: unboundKey,
      userLines: [unboundText], userSeq: [43], time: now, viewer: desktop,
    })
    assert.ok(missingFlag.skipped || missingFlag.added === 0, 'missing projectBound never admits a project: key')
    assert.equal(rawEvidenceText(), beforeDenied, 'missing projectBound performs zero evidence writes')
    assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey: unboundKey, viewer: desktop, sessionId: unboundSid, now }), [])
    const explicitFalse = evidence.shadowTurn({
      sessionId: unboundSid, turn: 1, scope: 'self', projectKey: unboundKey,
      userLines: [unboundText], userSeq: [43], time: now, viewer: desktop, projectBound: false,
    })
    assert.ok(explicitFalse.skipped || explicitFalse.added === 0)
    assert.equal(rawEvidenceText(), beforeDenied, 'projectBound:false performs zero evidence writes')

    // Old plain project keys continue to work with default options.
    const legacyText = '旧版采集检查界面定稿用松烟墨。'
    const legacySid = 'ev-shadow-legacy'
    const legacyKey = 'ev-shadow-legacy-key'
    seedAtom(legacySid, 1, legacyText)
    const legacy = evidence.shadowTurn({
      sessionId: legacySid, turn: 1, scope: 'self', projectKey: legacyKey,
      userLines: [legacyText], userSeq: [44], time: now, viewer: desktop,
    })
    assert.equal(legacy.skipped, undefined)
    assert.ok(legacy.added >= 1)
    assert.equal(evidence.readEvidence({ scope: 'self', projectKey: legacyKey, query: '界面定稿', viewer: desktop, sessionId: legacySid, now }).length, 1)

    // The new option does not relax viewer identity or scope restrictions.
    const relaxedText = '身份放宽探测定稿用赤铜。'
    seedAtom('ev-shadow-relaxed', 1, relaxedText, { projectId: 'project:ev-shadow-relaxed' })
    const beforeRelaxed = rawEvidenceText()
    const relaxed = evidence.shadowTurn({
      sessionId: 'ev-shadow-relaxed', turn: 1, scope: 'self', projectKey: 'project:ev-shadow-relaxed',
      userLines: [relaxedText], userSeq: [45], time: now,
      viewer: { scope: 'self', chatKey: '', relaxed: true }, projectBound: true,
    })
    assert.equal(relaxed.skipped, 'scope')
    assert.equal(rawEvidenceText(), beforeRelaxed, 'rejected identity performs zero evidence writes')
    assert.deepEqual(evidence.readEvidence({ scope: 'self', projectKey: 'project:ev-shadow-relaxed', viewer: desktop, now }), [])
  } finally {
    if (priorEnv === undefined) delete process.env.MEMORY_BRAIN_EVIDENCE
    else process.env.MEMORY_BRAIN_EVIDENCE = priorEnv
  }
})

// ---------------------------------------------------------------------------
// Run every named check independently, retaining evidence for both lanes.
// ---------------------------------------------------------------------------
const results = []
for (const item of cases) {
  const started = Date.now()
  try {
    item.run()
    results.push({ name: item.name, requirement: item.requirement, kind: item.kind, status: 'pass', durationMs: Date.now() - started })
  } catch (error) {
    results.push({
      name: item.name, requirement: item.requirement, kind: item.kind, status: 'fail', durationMs: Date.now() - started,
      error: String(error?.message ?? error).slice(0, 2000),
      stack: String(error?.stack ?? '').split('\n').slice(1, 6).join('\n'),
      actual: error?.actual, expected: error?.expected, operator: error?.operator,
    })
  }
}
const oldLane = target === '017'
const passed = results.filter((item) => item.status === 'pass').length
const failed = results.filter((item) => item.status === 'fail')
const gapsReproduced = results.filter((item) => item.kind === 'baseline-gap' && item.status === 'fail')
const unexpectedControlFailures = results.filter((item) => item.kind === 'control' && item.status === 'fail')
const report = {
  suite: 'evidence-019', target, generatedAt: new Date().toISOString(),
  range: 'synthetic-isolated-store', evidenceSourceSha256: evidenceSourceHash,
  calibrationSha256: calibrationHash, fixtureVersion: calibration.CALIBRATION_CASES.version,
  summary: {
    total: results.length, passed, failed: failed.length, baselineGapsReproduced: gapsReproduced.length,
    controlFailures: unexpectedControlFailures.length, allPassed: failed.length === 0,
  },
  cases: results,
}
if (oldLane) {
  report.summary.baselineExpectedFailures = cases.filter((item) => item.kind === 'baseline-gap').map((item) => item.name)
  report.summary.baselineReproduced = gapsReproduced.length > 0 && unexpectedControlFailures.length === 0
} else {
  report.summary.implementationAccepted = failed.length === 0
}
if (!args.includes('--no-report')) {
  const reportDirectory = join(scriptRoot, 'reports', 'green')
  mkdirSync(reportDirectory, { recursive: true })
  const reportPath = join(reportDirectory, oldLane ? 'evidence-017-baseline.json' : 'evidence-019-results.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
}
for (const item of results) console.log(`${item.status === 'pass' ? 'PASS' : 'FAIL'} ${item.name} [${item.kind}]${item.error ? ' — ' + item.error.split('\n')[0] : ''}`)
console.log(`EVIDENCE_TARGET=${target} total=${results.length} passed=${passed} failed=${failed.length} baselineGapsReproduced=${gapsReproduced.length} controlsFailed=${unexpectedControlFailures.length}`)
if (oldLane) {
  // Baseline is successful when every prose/API gap is genuinely reproduced
  // and the already-working controls remain green. All failures are recorded.
  process.exitCode = report.summary.baselineReproduced ? 0 : 1
} else {
  process.exitCode = failed.length === 0 ? 0 : 1
}
