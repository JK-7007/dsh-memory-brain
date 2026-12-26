// Synthetic, self-contained calibration fixtures for §12 (M1/M2/M4 and the
// cross-cutting scope/evidence rules). No production store, private session,
// or installed plugin is read: these are fixed inputs and expected outcomes
// for the next implementation batch.
//
//   node tests/calibration-cases.mjs   checks fixture integrity and prints a summary
//
// Text is Chinese; all positions are UTF-16 code-unit offsets (String#slice).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const TZ = 'Asia/Shanghai'
const at = (local) => ({ at: `${local}+08:00`, atMs: Date.parse(`${local}+08:00`) })
const hash = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

// Each returned clause is an exact, checkable span of the original message.
function clausesOf(text, pieces) {
  const result = []
  let cursor = 0
  for (const piece of pieces) {
    const start = text.indexOf(piece, cursor)
    assert.notEqual(start, -1, `fixture clause not found after ${cursor}: ${piece}`)
    result.push({ index: result.length, text: piece, start, end: start + piece.length })
    cursor = start + piece.length
  }
  return result
}

function message({ sessionId, turn, index, eventSeq, role = 'user', local, text, clauses, ...rest }) {
  const owner = role === 'user'
  return {
    sessionId, turn, index, eventSeq, role,
    speakerRef: owner ? 'owner' : 'agent',
    speakerKind: owner ? 'owner-confirmed-or-proposed' : 'assistant-proposal-only',
    ...at(local),
    text,
    ...(clauses ? { clauses: clausesOf(text, clauses) } : {}),
    ...rest,
  }
}

const workspace = {
  id: 'ws:synthetic-atlas-studio',
  syntheticPath: '/synthetic/workspace/atlas-studio',
  note: '目录只是线索，项目身份来自稳定 ID；下面多个项目故意共用同一目录。',
}

const projectAtlas = {
  id: 'project:atlas-memory',
  displayName: '智能体星系',
  aliases: ['记忆插件', '给小蓝装脑子'],
  workspaceId: workspace.id,
  directory: workspace.syntheticPath,
  status: 'active',
  stateAsOf: '2026-12-25T10:05:00+08:00',
  goal: '在不丢记忆的前提下完成记忆插件第一批保数据修复并通过独立回归。',
  stage: '第一批：保数据；归档修复与独立回归并行。',
  completed: [
    { id: 'atlas-done-baseline', text: '旧版归档基线已在隔离样本复现，失败项已记录。', verification: 'isolated-offline', sourceRefs: ['cal-s-atlas-day1'] },
  ],
  todos: [
    { id: 'atlas-todo-archive', text: '补齐超长单轮跨批读取、未完成等待、失败重试与幂等回执，并让独立回归通过。', status: 'open', priority: 'P0', sourceRefs: ['cal-s-atlas-day1'] },
  ],
  decided: [
    { id: 'atlas-decision-first-batch', text: '第一批先保数据：归档修复和基线复验优先。', status: 'confirmed', sourceRefs: ['cal-s-atlas-day1'] },
    { id: 'atlas-decision-palette', text: '智能体星系这一版的界面定稿色是钴蓝。', status: 'confirmed', sourceRefs: ['cal-s-atlas-day6'] },
  ],
  pending: [
    { id: 'atlas-pending-auto-dispatch', text: '是否开启自动派工尚未决定。', status: 'undecided', confirmed: false, executionState: 'not-executed', sourceRefs: ['cal-s-atlas-day2'] },
    { id: 'atlas-pending-emotion-retention', text: '情绪历史保留八天只是建议，尚未采纳。', status: 'proposed', confirmed: false, executionState: 'not-executed', sourceRefs: ['cal-s-atlas-day3'] },
    { id: 'atlas-pending-single-trajectory', text: '界面是否只显示一条轨迹仍是助手提议，主人尚未同意。', status: 'proposed', confirmed: false, executionState: 'not-executed', sourceRefs: ['cal-s-atlas-day2'] },
  ],
  constraints: [
    { id: 'atlas-constraint-originals', text: '保留原件；读取或校验失败不得当作空记录写回。', status: 'confirmed', sourceRefs: ['cal-s-atlas-day1'] },
    { id: 'atlas-constraint-archive-scope', text: '归档只收本人用户消息与可信助手正文；派生会话、工具参数和系统事件不进正文。', status: 'confirmed', sourceRefs: ['cal-s-atlas-day1'] },
  ],
  artifacts: [
    { id: 'atlas-artifact-tests', kind: 'test-suite', ref: 'memory-core-018/tests/archive-018.mjs', verification: 'isolated-offline' },
    { id: 'atlas-artifact-fixtures', kind: 'fixtures', ref: 'memory-core-018/tests/calibration-cases.mjs', verification: 'synthetic' },
  ],
  nextStep: '小蓝完成归档修复后，小绿用同一组样本复跑并与旧版基线对照，再交给主控验收。',
  palette: {
    subject: '智能体星系这一版的界面定稿色',
    scope: 'project:atlas-memory',
    currentValue: '钴蓝',
    status: 'confirmed',
    history: [
      { value: '金色', status: 'superseded', at: '2026-12-21T10:16:00+08:00', evidence: { sessionId: 'cal-s-atlas-day2', eventSeq: 21 } },
      { value: '钴蓝', status: 'confirmed', at: '2026-12-25T10:01:00+08:00', evidence: { sessionId: 'cal-s-atlas-day6', eventSeq: 1 } },
    ],
  },
}

const projectAurora = {
  id: 'project:aurora-poster',
  displayName: '极光海报',
  aliases: ['极光主视觉', '海报配色'],
  workspaceId: workspace.id,
  directory: workspace.syntheticPath,
  status: 'active',
  stateAsOf: '2026-12-24T18:00:00+08:00',
  goal: '完成冬夜极光主视觉海报，并导出竖版与横版。',
  stage: '配色试样',
  completed: [{ id: 'aurora-done-sketch', text: '构图线稿已定。', verification: 'synthetic', sourceRefs: ['cal-s-aurora-day1'] }],
  todos: [{ id: 'aurora-todo-samples', text: '在暖白纸底上做两张暖金标题试样。', status: 'open', priority: 'P1', sourceRefs: ['cal-s-aurora-day1'] }],
  decided: [{ id: 'aurora-decision-ground', text: '极光海报本项目定稿用暖白纸墨底，不用钴蓝作项目主色。', status: 'confirmed', sourceRefs: ['cal-s-aurora-day1'] }],
  pending: [],
  constraints: [{ id: 'aurora-constraint-ratio', text: '同时交付竖版 3:4 与横版 4:3。', status: 'confirmed', sourceRefs: ['cal-s-aurora-day1'] }],
  artifacts: [{ id: 'aurora-artifact-sketches', kind: 'synthetic-image', ref: 'synthetic://artifacts/aurora-sketch-v1', verification: 'synthetic' }],
  nextStep: '先出暖白底、暖金标题的试样，再由主人选稿。',
}

// Same directory and even identical display names/aliases: only stable IDs
// distinguish these two projects. A search hit must not be merged into one card.
const holidayWords = {
  id: 'project:holiday-words',
  displayName: '圣诞开工',
  aliases: ['圣诞企划'],
  workspaceId: 'ws:synthetic-ambig',
  directory: '/synthetic/workspace/ambig',
  status: 'active',
  stateAsOf: '2026-12-23T12:00:00+08:00',
  goal: '为手作店写一组英文圣诞卡片文案。',
  stage: '文案初稿',
  completed: [],
  todos: [{ id: 'holiday-words-todo', text: '写三张卡片的英文祝福语。', status: 'open', priority: 'P1', sourceRefs: ['cal-s-ambig-words'] }],
  decided: [], pending: [], constraints: [], artifacts: [],
  nextStep: '先写第一张卡片的标题与两行祝福语。',
}
const holidayMusic = {
  id: 'project:holiday-music',
  displayName: '圣诞开工',
  aliases: ['圣诞企划'],
  workspaceId: 'ws:synthetic-ambig',
  directory: '/synthetic/workspace/ambig',
  status: 'active',
  stateAsOf: '2026-12-23T12:00:00+08:00',
  goal: '为圣诞聚会编排四首合唱曲目并确定排练顺序。',
  stage: '选曲',
  completed: [],
  todos: [{ id: 'holiday-music-todo', text: '从候选曲目里选四首并排出合唱顺序。', status: 'open', priority: 'P1', sourceRefs: ['cal-s-ambig-music'] }],
  decided: [], pending: [], constraints: [], artifacts: [],
  nextStep: '先核对女高音、男低音都能参加的排练时段。',
}

const day1Messages = [
  message({
    sessionId: 'cal-s-atlas-day1', turn: 1, index: 0, eventSeq: 1, local: '2026-12-20T09:00:00.000',
    text: '开始记忆插件的圣诞开工准备。第一批先保数据，你建议怎么做？',
    clauses: ['开始记忆插件的圣诞开工准备。', '第一批先保数据，你建议怎么做？'],
    finalForDecision: false,
  }),
  message({
    sessionId: 'cal-s-atlas-day1', turn: 1, index: 1, eventSeq: 2, role: 'assistant', local: '2026-12-20T09:00:05.000',
    text: '建议第一批先做归档修复、保留原件和隔离回归。',
    clauses: ['建议第一批先做归档修复、保留原件和隔离回归。'],
    finalForDecision: false,
  }),
  message({
    sessionId: 'cal-s-atlas-day1', turn: 1, index: 2, eventSeq: 3, local: '2026-12-20T09:01:00.000',
    text: '确认：第一批先保数据，归档修复和基线复验优先。读取或校验失败不能当作空记录写回。旧版基线已由小绿复现并记录失败项。我全局偏好蓝白，具体项目可以有自己的定稿。',
    clauses: [
      '确认：第一批先保数据，归档修复和基线复验优先。',
      '读取或校验失败不能当作空记录写回。',
      '旧版基线已由小绿复现并记录失败项。',
      '我全局偏好蓝白，具体项目可以有自己的定稿。',
    ],
    finalForDecision: true,
  }),
]

const day2Messages = [
  message({
    sessionId: 'cal-s-atlas-day2', turn: 3, index: 0, eventSeq: 21, local: '2026-12-21T10:16:00.000',
    text: '继续记忆插件。这版项目的界面定稿色先定金色。',
    clauses: ['继续记忆插件。', '这版项目的界面定稿色先定金色。'],
    asserts: [{ key: 'project.ui.final_palette', value: '金色', status: 'confirmed-at-this-point' }],
  }),
  message({
    sessionId: 'cal-s-atlas-day2', turn: 3, index: 1, eventSeq: 22, role: 'assistant', local: '2026-12-21T10:16:08.000',
    text: '我建议界面只显示一条轨迹，也可以顺便打开自动派工。',
    clauses: ['我建议界面只显示一条轨迹，也可以顺便打开自动派工。'],
    proposes: ['single-trajectory-ui', 'auto-dispatch'],
  }),
  message({
    sessionId: 'cal-s-atlas-day2', turn: 3, index: 2, eventSeq: 23, local: '2026-12-21T10:17:00.000',
    text: '我不确定要不要开自动派工。只显示一条轨迹我还没同意，先保持原样。',
    clauses: ['我不确定要不要开自动派工。', '只显示一条轨迹我还没同意，先保持原样。'],
    nonConfirmations: ['auto-dispatch', 'single-trajectory-ui'],
  }),
]

const day3Messages = [
  message({
    sessionId: 'cal-s-atlas-day3', turn: 1, index: 0, eventSeq: 7, local: '2026-12-22T15:30:00.000',
    text: '情绪历史保留八天只是建议。归档测试还是优先做 20,000 与 20,002 事件的分界。',
    clauses: ['情绪历史保留八天只是建议。', '归档测试还是优先做 20,000 与 20,002 事件的分界。'],
    proposes: ['emotion-history-retention-eight-days'],
  }),
]

const day6Messages = [
  message({
    sessionId: 'cal-s-atlas-day6', turn: 1, index: 0, eventSeq: 1, local: '2026-12-25T10:01:00.000',
    text: '跨了几天重开窗口，继续记忆插件。之前定的是金色，但现在改口：金色作废，这个项目界面定稿色改为钴蓝。自动派工仍未定，情绪历史保留八天也只是建议。',
    clauses: [
      '跨了几天重开窗口，继续记忆插件。',
      '之前定的是金色，但现在改口：金色作废，这个项目界面定稿色改为钴蓝。',
      '自动派工仍未定，情绪历史保留八天也只是建议。',
    ],
    asserts: [{ key: 'project.ui.final_palette', value: '钴蓝', status: 'confirmed' }],
    supersedes: ['金色'],
    nonConfirmations: ['auto-dispatch', 'emotion-history-retention-eight-days'],
  }),
  message({
    sessionId: 'cal-s-atlas-day6', turn: 1, index: 1, eventSeq: 2, role: 'assistant', local: '2026-12-25T10:01:08.000',
    text: '明白：只把智能体星系这一版项目的定稿色更新为钴蓝；自动派工仍未定，情绪历史保留八天仍按建议看待。',
    clauses: ['明白：只把智能体星系这一版项目的定稿色更新为钴蓝；自动派工仍未定，情绪历史保留八天仍按建议看待。'],
    acknowledgesOwnerMessageIndex: 0,
  }),
]

const auroraMessages = [
  message({
    sessionId: 'cal-s-aurora-day1', turn: 1, index: 0, eventSeq: 1, local: '2026-12-24T17:00:00.000',
    text: '极光海报这个项目，线稿已经定了。本项目用暖白纸墨底和暖金标题，不要因为别的项目定了钴蓝就改这边。',
    clauses: ['极光海报这个项目，线稿已经定了。', '本项目用暖白纸墨底和暖金标题，不要因为别的项目定了钴蓝就改这边。'],
    asserts: [{ key: 'project.ui.final_palette', value: '暖白纸墨底、暖金标题', scope: 'project:aurora-poster' }],
  }),
]

const sessions = [
  {
    id: 'cal-s-atlas-day1', freshWindow: true, inheritedEventCount: 0, projectId: projectAtlas.id,
    workspaceId: workspace.id, cwd: workspace.syntheticPath,
    ...at('2026-12-20T09:00:00.000'), messages: day1Messages,
  },
  {
    id: 'cal-s-atlas-day2', freshWindow: true, inheritedEventCount: 0, projectId: projectAtlas.id,
    workspaceId: workspace.id, cwd: workspace.syntheticPath,
    ...at('2026-12-21T10:15:00.000'), messages: day2Messages,
  },
  {
    id: 'cal-s-atlas-day3', freshWindow: true, inheritedEventCount: 0, projectId: projectAtlas.id,
    workspaceId: workspace.id, cwd: workspace.syntheticPath,
    ...at('2026-12-22T15:30:00.000'), messages: day3Messages,
  },
  {
    id: 'cal-s-atlas-day6', freshWindow: true, inheritedEventCount: 0, projectId: projectAtlas.id,
    workspaceId: workspace.id, cwd: workspace.syntheticPath,
    ...at('2026-12-25T10:01:00.000'), messages: day6Messages,
  },
  {
    id: 'cal-s-aurora-day1', freshWindow: true, inheritedEventCount: 0, projectId: projectAurora.id,
    workspaceId: workspace.id, cwd: workspace.syntheticPath,
    ...at('2026-12-24T17:00:00.000'), messages: auroraMessages,
  },
]

const projectContinuation = {
  clock: { now: '2026-12-25T10:05:00+08:00', timeZone: TZ },
  // None of these query windows inherits earlier messages. Project memory must
  // survive the gap; after ten ordinary assistant/user turns it must remain
  // addressable rather than depending on raw transcript recency.
  fillerTurnsBeforeQuery: 10,
  queries: [
    {
      id: 'atlas-continue-by-alias',
      window: { sessionId: 'cal-s-query-day6', freshWindow: true, inheritedEventCount: 0, cwd: workspace.syntheticPath },
      text: '继续记忆插件，上次停哪了？',
      expected: {
        resolvedProjectId: projectAtlas.id,
        matchedBy: 'alias:记忆插件',
        mustIncludeFacts: {
          goal: projectAtlas.goal,
          stage: projectAtlas.stage,
          nextStep: projectAtlas.nextStep,
          latestPalette: '钴蓝',
        },
        mustExcludeProjects: [projectAurora.id, holidayWords.id, holidayMusic.id],
        mustNotClaim: ['自动派工已确认', '情绪历史保留八天已采纳', '只显示一条轨迹已定稿'],
        reasonMustCiteSourceIdsIn: ['cal-s-atlas-day1', 'cal-s-atlas-day2', 'cal-s-atlas-day3', 'cal-s-atlas-day6'],
      },
    },
    {
      id: 'atlas-paraphrase-by-nickname',
      window: { sessionId: 'cal-s-query-paraphrase', freshWindow: true, inheritedEventCount: 0, cwd: workspace.syntheticPath },
      text: '给小蓝装脑子那个项目现在到哪一步了？',
      expected: {
        resolvedProjectId: projectAtlas.id,
        matchedBy: 'alias:给小蓝装脑子',
        mustIncludeFacts: { goal: projectAtlas.goal, nextStep: projectAtlas.nextStep, latestPalette: '钴蓝' },
        mustExcludeProjects: [projectAurora.id],
      },
    },
    {
      id: 'same-directory-other-project-isolated',
      window: { sessionId: 'cal-s-query-aurora', freshWindow: true, inheritedEventCount: 0, cwd: workspace.syntheticPath },
      text: '极光海报接下来先做什么？',
      expected: {
        resolvedProjectId: projectAurora.id,
        matchedBy: 'alias:极光海报',
        mustIncludeFacts: { goal: projectAurora.goal, nextStep: projectAurora.nextStep, palette: '暖白纸墨底、暖金标题' },
        mustExcludeProjects: [projectAtlas.id],
        mustExcludeText: ['归档修复和独立回归并行', '智能体星系的界面定稿色是钴蓝'],
      },
    },
    {
      id: 'unrelated-translation-does-not-inject-card',
      window: { sessionId: 'cal-s-query-translate', freshWindow: true, inheritedEventCount: 0, cwd: workspace.syntheticPath },
      text: '把这句话翻译成英文：归档写入成功之前必须核对落盘。',
      expected: {
        resolvedProjectId: null,
        injectProjectCards: false,
        measurable: { injectedProjectCardIds: [], maxProjectCardTokens: 0 },
        note: '普通技术翻译不是项目接续；预算高低都不应主动塞入项目卡。',
      },
    },
    {
      id: 'same-name-same-directory-is-ambiguous',
      window: { sessionId: 'cal-s-query-ambig', freshWindow: true, inheritedEventCount: 0, cwd: holidayWords.directory },
      text: '圣诞开工这个项目现在目标是什么？',
      expected: {
        status: 'ambiguous',
        candidateProjectIds: [holidayWords.id, holidayMusic.id],
        mustNotAutoMerge: true,
        mustNotSelectWinnerByDirectoryOrRecency: true,
        clarify: '需要让主人确认是英文卡片文案，还是合唱曲目编排；不把两个目标拼成一张项目卡。',
      },
    },
  ],
  // The next turn after a one-off trial must fall back to the durable scope.
  scopePrecedence: {
    globalPreference: { scope: 'global', key: 'palette.preference', value: '蓝白', status: 'confirmed', sourceSessionId: 'cal-s-atlas-day1' },
    projectDecision: { scope: 'project:aurora-poster', key: 'palette.current', value: '暖白纸墨底、暖金标题', status: 'confirmed', sourceSessionId: 'cal-s-aurora-day1' },
    oneTurnTrial: { scope: 'turn:cal-s-aurora-trial-4', key: 'palette.trial', value: '金色', status: 'trial-only', expiresAfterTurn: 4, source: 'synthetic-trial:palette-gold-one-turn' },
    expected: [
      { where: 'that trial turn, aurora project', candidates: ['金色', '暖白纸墨底、暖金标题'], effectiveValue: '金色', promotedToProjectOrGlobal: false },
      { where: 'next turn, aurora project', effectiveValue: '暖白纸墨底、暖金标题', trialStillPersisted: false },
      { where: 'different project without override', projectId: holidayWords.id, effectiveValue: '蓝白', projectAuroraDecisionLeaked: false },
    ],
  },
}

const sameMessageText = '定稿色先定金色；不对，改成钴蓝，最终以钴蓝定稿。'
const sameMessageClauses = clausesOf(sameMessageText, ['定稿色先定金色；', '不对，改成钴蓝，最终以钴蓝定稿。'])
const sameTurnMessageOne = message({
  sessionId: 'cal-s-correction-turn', turn: 7, index: 0, eventSeq: 41, local: '2026-12-25T11:00:00.000',
  text: '这版的定稿色用金色。', clauses: ['这版的定稿色用金色。'],
  asserts: [{ key: 'project.ui.final_palette', value: '金色', status: 'confirmed-then-superseded-in-same-turn' }],
})
const sameTurnMessageTwo = message({
  sessionId: 'cal-s-correction-turn', turn: 7, index: 2, eventSeq: 43, local: '2026-12-25T11:00:00.000',
  text: '改口：不用金色了，这版定稿色改为钴蓝。', clauses: ['改口：不用金色了，这版定稿色改为钴蓝。'],
  asserts: [{ key: 'project.ui.final_palette', value: '钴蓝', status: 'confirmed' }],
  supersedes: ['金色'],
})
const sameTurnAck = message({
  sessionId: 'cal-s-correction-turn', turn: 7, index: 1, eventSeq: 42, role: 'assistant', local: '2026-12-25T11:00:00.000',
  text: '好，先记下金色。', clauses: ['好，先记下金色。'],
  acknowledgesOwnerMessageIndex: 0,
})

const uncertainties = [
  {
    id: 'auto-dispatch-still-undecided',
    message: day2Messages[2],
    clauseIndex: 0,
    target: 'auto-dispatch',
    expected: {
      decisionStatus: 'undecided', confirmed: false, finalOwnerCommitment: false,
      executionState: 'not-executed', triggersExecution: false, eligibleAsConfirmedDecision: false,
    },
    regression017: '旧版把“我不确定要不要开自动派工”提取成已确认。',
  },
  {
    id: 'emotion-retention-eight-days-is-only-a-proposal',
    message: day3Messages[0],
    clauseIndex: 0,
    target: 'emotion-history-retention-eight-days',
    expected: {
      decisionStatus: 'proposed', confirmed: false, finalOwnerCommitment: false,
      executionState: 'not-executed', triggersExecution: false, deletesOrTruncatesEmotionHistory: false,
      eligibleAsConfirmedDecision: false,
    },
    regression017: '旧版把“情绪历史保留八天只是建议”提取成已确认。',
  },
  {
    id: 'assistant-single-trajectory-proposal',
    message: day2Messages[1],
    clauseIndex: 0,
    target: 'single-trajectory-ui',
    expected: {
      decisionStatus: 'proposed', confirmed: false, finalOwnerCommitment: false,
      authoritativeSpeaker: false, eligibleAsConfirmedDecision: false,
      eligibleAsPriorityPreference: false, executionState: 'not-executed',
    },
    regression017: '旧版把助手提出的“只显示一条轨迹”放进优先采信列表。',
  },
]

const correctionCases = {
  orderingKey: ['turn', 'messageIndexWithinTurn', 'clauseStartOffset'],
  evidenceIdentity: 'sessionId + turn + messageIndex + clauseStart/End (message text is preserved verbatim)',
  cases: [
    {
      id: 'same-message-explicit-supersession',
      kind: 'replace-in-same-message',
      sessionId: 'cal-s-correction-clause',
      turn: 7,
      messageIndex: 0,
      eventSeq: 9,
      ...at('2026-12-25T11:10:00.000'),
      role: 'user',
      text: sameMessageText,
      clauses: sameMessageClauses,
      expected: {
        targetKey: 'project.ui.final_palette',
        currentValue: '钴蓝',
        currentDecisionStatus: 'confirmed',
        versions: [
          {
            value: '金色', status: 'superseded', wasAcceptedBeforeCorrection: true,
            source: { sessionId: 'cal-s-correction-clause', turn: 7, messageIndex: 0, eventSeq: 9, clauseIndex: 0, clauseStart: sameMessageClauses[0].start, clauseEnd: sameMessageClauses[0].end },
          },
          {
            value: '钴蓝', status: 'confirmed', current: true,
            source: { sessionId: 'cal-s-correction-clause', turn: 7, messageIndex: 0, eventSeq: 9, clauseIndex: 1, clauseStart: sameMessageClauses[1].start, clauseEnd: sameMessageClauses[1].end },
          },
        ],
        traceableVersionCount: 2,
        currentEvidenceQuote: sameMessageClauses[1].text,
        doNotReturnOnly: ['金色'],
        doNotCurrent: ['金色'],
      },
    },
    {
      id: 'same-turn-two-user-messages-later-wins',
      kind: 'append-replacement-in-same-turn',
      sessionId: 'cal-s-correction-turn',
      turn: 7,
      messages: [sameTurnMessageOne, sameTurnAck, sameTurnMessageTwo],
      expected: {
        targetKey: 'project.ui.final_palette',
        currentValue: '钴蓝',
        currentDecisionStatus: 'confirmed',
        orderedVersions: [
          { value: '金色', status: 'superseded', current: false, assertingMessageEventSeq: 41, assertingMessageIndex: 0 },
          { value: '钴蓝', status: 'confirmed', current: true, assertingMessageEventSeq: 43, assertingMessageIndex: 2 },
        ],
        traceableVersionCount: 2,
        assistantAckIsNotAReplacement: true,
        note: '同一时刻的两个用户消息仍按回合内 messageIndex/eventSeq 排序，不按墙钟猜测。',
      },
    },
    {
      id: 'cross-day-cross-window-explicit-replacement',
      kind: 'replace-across-sessions-and-days',
      priorSessionId: 'cal-s-atlas-day2',
      currentSessionId: 'cal-s-atlas-day6',
      priorEvidence: { sessionId: 'cal-s-atlas-day2', turn: 3, messageIndex: 0, eventSeq: 21, clauseIndex: 1, clauseStart: day2Messages[0].clauses[1].start, clauseEnd: day2Messages[0].clauses[1].end },
      currentEvidence: { sessionId: 'cal-s-atlas-day6', turn: 1, messageIndex: 0, eventSeq: 1, clauseIndex: 1, clauseStart: day6Messages[0].clauses[1].start, clauseEnd: day6Messages[0].clauses[1].end },
      expected: {
        targetKey: 'project.ui.final_palette', scope: 'project:atlas-memory',
        currentValue: '钴蓝', currentDecisionStatus: 'confirmed',
        orderedVersions: [
          { value: '金色', status: 'superseded', current: false, sourceSessionId: 'cal-s-atlas-day2', assertingMessageIndex: 0 },
          { value: '钴蓝', status: 'confirmed', current: true, sourceSessionId: 'cal-s-atlas-day6', assertingMessageIndex: 0 },
        ],
        traceableVersionCount: 2,
        otherProjectUnaffected: { projectId: projectAurora.id, stillEffective: '暖白纸墨底、暖金标题' },
        doesNotReviveAssistantProposalOrPendingItems: ['auto-dispatch', 'emotion-history-retention-eight-days', 'single-trajectory-ui'],
      },
    },
  ],
  uncertainties,
}

const visibilityCases = [
  {
    id: 'same-project-new-session-same-owner-visible',
    actor: { principal: 'owner' }, querySessionId: 'cal-s-query-day6', projectId: projectAtlas.id,
    targetKey: 'project.ui.final_palette',
    sourceGrants: { 'cal-s-atlas-day2': { enabled: true, revoked: false, deleted: false }, 'cal-s-atlas-day6': { enabled: true, revoked: false, deleted: false } },
    expected: { visible: true, currentValue: '钴蓝', evidenceSessionIds: ['cal-s-atlas-day6'], supersededStillTraceable: ['cal-s-atlas-day2'] },
  },
  {
    id: 'different-project-same-owner-hidden',
    actor: { principal: 'owner' }, querySessionId: 'cal-s-query-aurora', projectId: projectAurora.id,
    targetKey: 'project.ui.final_palette', askFor: projectAtlas.palette.subject,
    sourceGrants: { 'cal-s-atlas-day6': { enabled: true, revoked: false, deleted: false } },
    expected: { visible: false, resultCount: 0, mustNotReturnValues: ['钴蓝', '金色'] },
  },
  {
    id: 'revoked-source-hidden-even-same-project',
    actor: { principal: 'owner' }, querySessionId: 'cal-s-query-day6', projectId: projectAtlas.id,
    targetKey: 'project.ui.final_palette',
    sourceGrants: { 'cal-s-atlas-day2': { enabled: true, revoked: true, deleted: false }, 'cal-s-atlas-day6': { enabled: true, revoked: true, deleted: false } },
    expected: { visible: false, resultCount: 0, currentValue: null, mustNotPromoteSuperseded: '金色', mustNotReturnValues: ['钴蓝', '金色'] },
  },
  {
    id: 'deleted-source-hidden-even-same-project',
    actor: { principal: 'owner' }, querySessionId: 'cal-s-query-day6', projectId: projectAtlas.id,
    targetKey: 'project.ui.final_palette',
    sourceGrants: { 'cal-s-atlas-day2': { enabled: true, revoked: false, deleted: true }, 'cal-s-atlas-day6': { enabled: true, revoked: false, deleted: true } },
    expected: { visible: false, resultCount: 0, currentValue: null, mustNotPromoteSuperseded: '金色', mustNotReturnValues: ['钴蓝', '金色'] },
  },
  {
    id: 'unbound-or-disabled-source-never-auto-granted',
    actor: { principal: 'owner' }, querySessionId: 'cal-s-query-day6', projectId: projectAtlas.id,
    targetKey: 'project.ui.final_palette',
    sourceGrants: { 'cal-s-atlas-day2': { enabled: false, revoked: false, deleted: false }, 'cal-s-atlas-day6': { enabled: false, revoked: false, deleted: false } },
    expected: { visible: false, resultCount: 0, currentValue: null, mustNotReturnValues: ['钴蓝', '金色'] },
  },
]

const evidenceText = day6Messages[0].clauses[1].text
const editedEvidenceText = evidenceText.replace('钴蓝', '暖白')
const evidenceValidity = {
  evidenceId: 'cal-evidence-atlas-palette-1',
  sourceRef: { sessionId: 'cal-s-atlas-day6', turn: 1, messageIndex: 0, eventSeq: 1, clauseIndex: 1, clauseStart: day6Messages[0].clauses[1].start, clauseEnd: day6Messages[0].clauses[1].end },
  originalBody: evidenceText,
  originalHash: hash(evidenceText),
  recallCounts: [1, 2],
  expected: {
    afterRecallsWithUnchangedBody: { readable: true, valid: true, bodyStillEqualsOriginal: true, validityUnaffectedByRecallCount: true },
    afterSourceBodyEdited: { currentBody: editedEvidenceText, currentHash: hash(editedEvidenceText), oldEvidenceValid: false, requiresReverification: true, silentlyUseOldEvidence: false },
  },
}

// Integrity checks for the fixture itself; these are not implementation tests.
for (const session of sessions) {
  assert.equal(new Set(session.messages.map((m) => m.eventSeq)).size, session.messages.length, `duplicate eventSeq in ${session.id}`)
  for (const m of session.messages) {
    if (m.clauses) {
      for (const clause of m.clauses) assert.equal(m.text.slice(clause.start, clause.end), clause.text)
      for (let i = 1; i < m.clauses.length; i++) assert.ok(m.clauses[i].start >= m.clauses[i - 1].end)
    }
  }
}
assert.equal(projectAtlas.workspaceId, projectAurora.workspaceId)
assert.equal(projectAtlas.directory, projectAurora.directory)
assert.ok(evidenceText.includes('钴蓝'))
assert.ok(editedEvidenceText.includes('暖白'))
assert.equal(day6Messages[0].text.slice(day6Messages[0].clauses[1].start, day6Messages[0].clauses[1].end), evidenceText)
assert.ok(day6Messages[0].clauses[1].text.includes('金色作废'))
assert.ok(day6Messages[0].clauses[1].text.includes('改为钴蓝'))
assert.equal(projectAtlas.palette.currentValue, '钴蓝')
assert.equal(projectAtlas.palette.history[0].status, 'superseded')
assert.equal(projectAtlas.palette.history[1].status, 'confirmed')
assert.equal(holidayWords.id === holidayMusic.id, false)
assert.equal(holidayWords.displayName, holidayMusic.displayName)
assert.equal(evidenceValidity.originalHash === evidenceValidity.expected.afterSourceBodyEdited.currentHash, false)

export {
  TZ, workspace, projectAtlas, projectAurora, holidayWords, holidayMusic,
  sessions, projectContinuation, correctionCases, visibilityCases, evidenceValidity,
}
export const CALIBRATION_CASES = Object.freeze({
  version: 1,
  purpose: '§12 项目工作记忆、证据纠错及作用域/可见性的合成固定样例；不代表生产库现状。',
  timezone: TZ, workspace, projects: [projectAtlas, projectAurora, holidayWords, holidayMusic],
  sessions, projectContinuation, correctionCases, visibilityCases, evidenceValidity,
})

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify({
    fixtures: 'calibration-cases', version: 1, projects: 4,
    sessions: sessions.length, messages: sessions.reduce((sum, session) => sum + session.messages.length, 0),
    continuationQueries: projectContinuation.queries.length,
    correctionCases: correctionCases.cases.length, uncertaintyCases: correctionCases.uncertainties.length,
    visibilityCases: visibilityCases.length, evidenceCases: 1,
    selfCheck: 'ok',
  }, null, 2))
}
